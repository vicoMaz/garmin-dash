import json
import logging
import os
import subprocess
import sys
import time as _time
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from datetime import date, timedelta, datetime
from .. import models
from ..database import get_db
from ..garmin_client import fetch_activities_chunked, fetch_hrv_for_date, fetch_resting_hr_for_date, parse_activity, reset_client, get_token_dir
from ..metrics import compute_training_stress
from ..auth import get_current_user
from ..linking import auto_link_same_day

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/sync", tags=["sync"])

_BROWSER_AUTH_SCRIPT = Path(__file__).parent.parent.parent / "browser_auth.py"


@router.get("/auth-status")
def auth_status(current_user: models.User = Depends(get_current_user)):
    token_dir = get_token_dir(current_user.id)
    oauth2_file = token_dir / "oauth2_token.json"
    if not oauth2_file.exists():
        return {"status": "missing", "label": "Not connected"}
    try:
        data = json.loads(oauth2_file.read_text())
        now = _time.time()
        refresh_exp = data.get("refresh_token_expires_at", 0)
        access_exp = data.get("expires_at", 0)
        if refresh_exp and now > refresh_exp:
            return {"status": "expired", "label": "Token expired", "expires_at": int(refresh_exp)}
        if refresh_exp:
            days_left = int((refresh_exp - now) / 86400)
            return {"status": "ok", "label": f"Connected · {days_left}d left", "expires_at": int(refresh_exp)}
        if now > access_exp:
            return {"status": "expired", "label": "Token expired"}
        return {"status": "ok", "label": "Connected"}
    except Exception as e:
        return {"status": "error", "label": f"Error: {e}"}


@router.post("/browser-auth")
def run_browser_auth(current_user: models.User = Depends(get_current_user)):
    if not _BROWSER_AUTH_SCRIPT.exists():
        raise HTTPException(status_code=500, detail=f"browser_auth.py not found at {_BROWSER_AUTH_SCRIPT}")
    token_dir = get_token_dir(current_user.id)
    env = {**os.environ, "DISPLAY": ":0", "GARTH_TOKEN_DIR": str(token_dir)}
    try:
        result = subprocess.run(
            [sys.executable, str(_BROWSER_AUTH_SCRIPT)],
            env=env,
            capture_output=True,
            text=True,
            timeout=300,
        )
        output = result.stdout + result.stderr
        if result.returncode != 0:
            raise HTTPException(status_code=502, detail=output[-800:])
        reset_client(current_user.id)
        return {"status": "ok", "output": output[-800:]}
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail="Browser auth timed out after 5 minutes")


def _parse_dt(value) -> datetime | None:
    if value is None or isinstance(value, datetime):
        return value
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
        try:
            return datetime.strptime(value, fmt)
        except (ValueError, TypeError):
            pass
    return value


_NOT_FETCHED = object()


def _upsert_activity(db: Session, raw: dict, user_id: int, *, preloaded=_NOT_FETCHED) -> str:
    parsed = parse_activity(raw)
    garmin_id = parsed.get("garmin_id")
    if not garmin_id:
        return "skip"
    parsed["start_time"] = _parse_dt(parsed.get("start_time"))
    parsed["user_id"] = user_id

    existing = (
        preloaded if preloaded is not _NOT_FETCHED
        else db.query(models.Activity).filter_by(garmin_id=garmin_id, user_id=user_id).first()
    )
    if existing:
        for k, v in parsed.items():
            setattr(existing, k, v)
        existing.training_stress = compute_training_stress(existing)
        return "updated"
    else:
        act = models.Activity(**parsed)
        act.training_stress = compute_training_stress(act)
        db.add(act)
        return "created"


@router.post("")
def sync_activities(
    days: int = 14,
    chunk_days: int = 30,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    if not current_user.garmin_email:
        raise HTTPException(400, "No Garmin credentials set. Add them in Settings.")

    end = date.today() + timedelta(days=1)
    start = end - timedelta(days=days + 1)
    created = 0
    updated = 0

    try:
        raw_list = fetch_activities_chunked(
            start, end,
            user_id=current_user.id,
            garmin_email=current_user.garmin_email,
            garmin_password=current_user.garmin_password,
            chunk_days=chunk_days,
            per_chunk_limit=50,
            progress_cb=lambda cs, ce: logger.info(f"Fetching {cs} → {ce}"),
        )
    except Exception as e:
        msg = str(e)
        if "429" in msg:
            raise HTTPException(status_code=429, detail="Garmin rate-limiting. Wait 30–60 min then try again.")
        raise HTTPException(status_code=502, detail=f"Garmin Connect error: {msg}")

    # Pre-fetch all existing activities by garmin_id to avoid N+1 queries
    garmin_ids = [gid for r in raw_list if (gid := parse_activity(r).get("garmin_id"))]
    existing_map: dict[str, models.Activity] = (
        {a.garmin_id: a for a in db.query(models.Activity).filter(
            models.Activity.user_id == current_user.id,
            models.Activity.garmin_id.in_(garmin_ids),
        ).all()}
        if garmin_ids else {}
    )

    for raw in raw_list:
        gid = parse_activity(raw).get("garmin_id")
        result = _upsert_activity(db, raw, current_user.id, preloaded=existing_map.get(gid))
        if result == "created":
            created += 1
        elif result == "updated":
            updated += 1

    auto_link_same_day(db, current_user.id)
    db.commit()
    return {"synced": created + updated, "created": created, "updated": updated}


@router.post("/hrv")
def sync_hrv(days: int = 30, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    if not current_user.garmin_email:
        raise HTTPException(400, "No Garmin credentials set.")
    end = date.today()
    start = end - timedelta(days=days)
    synced = 0
    cursor = start
    while cursor <= end:
        data = fetch_hrv_for_date(cursor, current_user.id, current_user.garmin_email, current_user.garmin_password)
        resting_hr = fetch_resting_hr_for_date(cursor, current_user.id, current_user.garmin_email, current_user.garmin_password)
        if data or resting_hr is not None:
            summary = (data or {}).get("hrvSummary", {})
            dt = datetime(cursor.year, cursor.month, cursor.day)
            existing = db.query(models.HrvDay).filter_by(date=dt, user_id=current_user.id).first()
            row = existing or models.HrvDay(date=dt, user_id=current_user.id)
            if data:
                row.weekly_avg = summary.get("weeklyAvg")
                row.last_night = summary.get("lastNight")
                row.five_min_high = summary.get("lastFiveMinutesHigh")
                row.status = summary.get("status")
            if resting_hr is not None:
                row.resting_hr = int(resting_hr)
            if not existing:
                db.add(row)
            synced += 1
        cursor += timedelta(days=1)
    db.commit()
    return {"synced": synced}


@router.post("/reset-auth")
def reset_garmin_auth(current_user: models.User = Depends(get_current_user)):
    reset_client(current_user.id)
    return {"status": "auth reset"}
