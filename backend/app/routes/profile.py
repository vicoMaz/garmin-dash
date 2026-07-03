import json
from datetime import date as _date
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from pydantic import BaseModel
from typing import Optional
from .. import models
from ..database import get_db
from ..auth import get_current_user

router = APIRouter(prefix="/profile", tags=["profile"])

_DISTANCE_LABELS = {
    "5K": "5K", "10K": "10K",
    "HALF_MARATHON": "Half Marathon", "halfMarathon": "Half Marathon",
    "MARATHON": "Marathon", "marathon": "Marathon",
}


def _sec_to_hhmmss(sec: float) -> str:
    sec = int(sec)
    h, rem = divmod(sec, 3600)
    m, s = divmod(rem, 60)
    if h:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


def _hhmmss_to_sec(time_str: str) -> Optional[float]:
    parts = str(time_str).strip().split(":")
    if not parts or not all(p.isdigit() for p in parts):
        return None
    parts = [int(p) for p in parts]
    if len(parts) == 3:
        h, m, s = parts
    elif len(parts) == 2:
        h, m, s = 0, parts[0], parts[1]
    else:
        return None
    return h * 3600 + m * 60 + s


# Standard race distances checked against the user's activity history to
# auto-detect PRs, ordered as they should appear in the table.
STANDARD_DISTANCES = [
    ("1 Mile", 1609.34),
    ("5K", 5000.0),
    ("10K", 10000.0),
    ("15K", 15000.0),
    ("Half Marathon", 21097.5),
    ("Marathon", 42195.0),
]
_DISTANCE_TOLERANCE = 0.03  # activity distance must be within ±3% of the target


def _scan_for_prs(activities: list, tolerance: float) -> dict[str, tuple[float, Optional[_date]]]:
    best: dict[str, tuple[float, Optional[_date]]] = {}
    for act in activities:
        for label, target_m in STANDARD_DISTANCES:
            lo, hi = target_m * (1 - tolerance), target_m * (1 + tolerance)
            if not (lo <= act.distance_m <= hi):
                continue
            # Normalize to the exact race distance in case the recorded track
            # was slightly long/short.
            time_sec = act.duration_sec * (target_m / act.distance_m)
            cur = best.get(label)
            if cur is None or time_sec < cur[0]:
                best[label] = (time_sec, act.start_time.date() if act.start_time else None)
    return best


def _detect_prs_from_activities(db: Session, user_id: int) -> list["PR"]:
    from ..models import RUNNING_TYPES

    activities = (
        db.query(models.Activity)
        .filter(
            models.Activity.user_id == user_id,
            models.Activity.activity_type.in_(RUNNING_TYPES),
            models.Activity.distance_m.isnot(None),
            models.Activity.duration_sec.isnot(None),
        )
        .all()
    )

    # Training runs are a rough estimate (tight distance tolerance, since we're
    # extrapolating). Activities explicitly marked as races are the authoritative
    # source when one exists for a given distance, so they win regardless.
    best = _scan_for_prs(activities, _DISTANCE_TOLERANCE)
    races = [a for a in activities if a.is_race]
    best.update(_scan_for_prs(races, tolerance=0.05))

    order = [label for label, _ in STANDARD_DISTANCES]
    return [
        PR(distance=label, time=_sec_to_hhmmss(t), date=d.isoformat() if d else None)
        for label, (t, d) in sorted(best.items(), key=lambda kv: order.index(kv[0]))
    ]


class PR(BaseModel):
    distance: str
    time: str
    date: Optional[str] = None


class ProfileData(BaseModel):
    age: Optional[int] = None
    weight_kg: Optional[float] = None
    height_cm: Optional[float] = None
    prs: list[PR] = []


def _profile_key(user_id: int) -> str:
    return f"profile_{user_id}"


def _load(db: Session, user_id: int) -> ProfileData:
    row = db.query(models.Setting).filter_by(key=_profile_key(user_id)).first()
    if not row:
        return ProfileData()
    try:
        return ProfileData(**json.loads(row.value))
    except Exception:
        return ProfileData()


@router.get("", response_model=ProfileData)
def get_profile(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    profile = _load(db, current_user.id)
    if not profile.prs:
        # Nothing saved yet — auto-detect from the user's activity history so
        # the tab isn't empty. Not persisted until the user hits Save.
        profile.prs = _detect_prs_from_activities(db, current_user.id)
    return profile


@router.get("/detect-prs", response_model=ProfileData)
def detect_prs(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Re-scan the activity history for PRs, e.g. after a new race/best effort."""
    return ProfileData(prs=_detect_prs_from_activities(db, current_user.id))


@router.get("/autofill", response_model=ProfileData)
def autofill_profile(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    from ..garmin_client import get_client
    try:
        client = get_client(current_user.id, current_user.garmin_email, current_user.garmin_password)
    except Exception as e:
        raise HTTPException(503, f"Garmin not connected: {e}")

    profile = ProfileData()
    try:
        up = client.get_user_profile()
        user_data = up.get("userData") or {}
        birth = user_data.get("birthDate")
        if birth:
            try:
                by = int(str(birth).split("-")[0])
                profile.age = _date.today().year - by
            except Exception:
                pass
        w = user_data.get("weight")
        if w:
            try:
                profile.weight_kg = round(float(w) / 1000 if float(w) > 500 else float(w), 1)
            except Exception:
                pass
        h = user_data.get("height")
        if h:
            try:
                profile.height_cm = round(float(h), 1)
            except Exception:
                pass
    except Exception:
        pass

    try:
        prs_raw = client.get_personal_record()
        pr_list = []
        for entry in (prs_raw if isinstance(prs_raw, list) else []):
            pr_type = entry.get("activityType") or entry.get("typeId") or ""
            label = _DISTANCE_LABELS.get(str(pr_type))
            if not label:
                continue
            dur = entry.get("value") or entry.get("duration")
            if not dur:
                continue
            try:
                time_str = _sec_to_hhmmss(float(dur))
            except Exception:
                continue
            dt = entry.get("prStartTimeGMT") or entry.get("activityStartDateTimeLocal") or ""
            date_str = str(dt).split("T")[0] if dt else None
            pr_list.append(PR(distance=label, time=time_str, date=date_str))
        if pr_list:
            profile.prs = pr_list
    except Exception:
        pass

    return profile


@router.put("", response_model=ProfileData)
def update_profile(body: ProfileData, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    key = _profile_key(current_user.id)
    row = db.query(models.Setting).filter_by(key=key).first()
    val = body.model_dump_json()
    if row:
        row.value = val
    else:
        db.add(models.Setting(key=key, value=val))
    db.commit()
    return body
