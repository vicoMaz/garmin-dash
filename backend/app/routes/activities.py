from fastapi import APIRouter, Depends, Query, HTTPException
from sqlalchemy.orm import Session, load_only
from datetime import datetime, timedelta
from .. import models, schemas
from ..models import RUNNING_TYPES
from ..database import get_db
from ..metrics import compute_ctl_atl_tsb
from ..garmin_client import fetch_activity_gps, fetch_activity_km_splits, _speed_to_pace_sec_km
from ..ai_client import generate_coach_note, generate_plan_comparison_note
from ..auth import get_current_user

router = APIRouter(prefix="/activities", tags=["activities"])


def _get_or_404(db: Session, model, **kwargs):
    obj = db.query(model).filter_by(**kwargs).first()
    if not obj:
        raise HTTPException(404, f"{model.__name__} not found")
    return obj


@router.get("", response_model=list[schemas.ActivityOut])
def list_activities(
    limit: int = Query(50, le=200),
    offset: int = 0,
    favorites: bool = False,
    races: bool = False,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    q = db.query(models.Activity).filter(
        models.Activity.user_id == current_user.id,
        models.Activity.activity_type.in_(RUNNING_TYPES),
    )
    if favorites:
        q = q.filter(models.Activity.is_favorite == True)
    if races:
        q = q.filter(models.Activity.is_race == True)
    return q.order_by(models.Activity.start_time.desc()).offset(offset).limit(limit).all()


@router.patch("/{activity_id}/favorite", response_model=schemas.ActivityOut)
def toggle_favorite(activity_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    act = _get_or_404(db, models.Activity, id=activity_id, user_id=current_user.id)
    act.is_favorite = not act.is_favorite
    db.commit()
    db.refresh(act)
    return act


@router.patch("/{activity_id}/race", response_model=schemas.ActivityOut)
def toggle_race(activity_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    act = _get_or_404(db, models.Activity, id=activity_id, user_id=current_user.id)
    act.is_race = not act.is_race
    db.commit()
    db.refresh(act)
    return act


@router.get("/max-hr")
def get_max_hr(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    from sqlalchemy import func
    result = db.query(func.max(models.Activity.max_hr)).filter(
        models.Activity.user_id == current_user.id,
        models.Activity.activity_type.in_(RUNNING_TYPES),
        models.Activity.max_hr.isnot(None),
    ).scalar()
    return {"max_hr": int(result) if result else None}


@router.get("/metrics")
def training_metrics(days: int = 90, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return compute_ctl_atl_tsb(db, days=days, user_id=current_user.id)


@router.get("/weekly-summary")
def weekly_summary(weeks: int = 12, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    cutoff = datetime.utcnow() - timedelta(weeks=weeks)
    activities = (
        db.query(models.Activity)
        .options(load_only(
            models.Activity.start_time, models.Activity.distance_m,
            models.Activity.duration_sec, models.Activity.training_stress,
        ))
        .filter(
            models.Activity.user_id == current_user.id,
            models.Activity.activity_type.in_(RUNNING_TYPES),
            models.Activity.start_time >= cutoff,
        )
        .order_by(models.Activity.start_time)
        .all()
    )
    by_week: dict[str, dict] = {}
    for act in activities:
        week_start = act.start_time - timedelta(days=act.start_time.weekday())
        key = week_start.strftime("%Y-%m-%d")
        if key not in by_week:
            by_week[key] = {"week_start": key, "total_distance_km": 0, "total_duration_hours": 0, "session_count": 0, "total_stress": 0}
        by_week[key]["total_distance_km"] += (act.distance_m or 0) / 1000
        by_week[key]["total_duration_hours"] += (act.duration_sec or 0) / 3600
        by_week[key]["session_count"] += 1
        by_week[key]["total_stress"] += act.training_stress or 0
    return [{"week_start": w["week_start"], "total_distance_km": round(w["total_distance_km"], 1), "total_duration_hours": round(w["total_duration_hours"], 1), "session_count": w["session_count"], "avg_training_stress": round(w["total_stress"] / w["session_count"], 1)} for _, w in sorted(by_week.items())]


@router.get("/calendar")
def activity_calendar(days: int = 365, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    cutoff = datetime.utcnow() - timedelta(days=days)
    activities = (
        db.query(models.Activity)
        .options(load_only(models.Activity.start_time, models.Activity.distance_m))
        .filter(
            models.Activity.user_id == current_user.id,
            models.Activity.activity_type.in_(RUNNING_TYPES),
            models.Activity.start_time >= cutoff,
            models.Activity.distance_m > 0,
        )
        .all()
    )
    daily: dict[str, float] = {}
    for act in activities:
        d = act.start_time.date().isoformat()
        daily[d] = daily.get(d, 0.0) + (act.distance_m or 0.0) / 1000
    return [{"date": k, "km": round(v, 1)} for k, v in sorted(daily.items())]


@router.get("/performance")
def performance_metrics(days: int = 365, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    cutoff = datetime.utcnow() - timedelta(days=days)
    activities = (
        db.query(models.Activity)
        .options(load_only(
            models.Activity.id, models.Activity.start_time,
            models.Activity.raw_data, models.Activity.is_race,
        ))
        .filter(
            models.Activity.user_id == current_user.id,
            models.Activity.activity_type.in_(RUNNING_TYPES),
            models.Activity.start_time >= cutoff,
            models.Activity.raw_data.isnot(None),
        )
        .order_by(models.Activity.start_time)
        .all()
    )
    points = []
    for act in activities:
        raw = act.raw_data or {}
        vo2 = raw.get("vO2MaxValue") or raw.get("vo2MaxValue") or raw.get("maxVO2")
        lt_bpm = raw.get("lactateThresholdBpm")
        lt_speed = raw.get("lactateThresholdSpeed")
        if vo2 is not None or lt_bpm is not None:
            lt_pace = None
            if lt_speed and float(lt_speed) > 0:
                lt_pace = _speed_to_pace_sec_km(float(lt_speed))
            points.append({"date": act.start_time.date().isoformat(), "activity_id": act.id, "vo2_max": round(float(vo2), 1) if vo2 is not None else None, "lt_bpm": int(lt_bpm) if lt_bpm is not None else None, "lt_pace_sec_km": lt_pace})
    return points


@router.get("/hr-zones")
def hr_zone_distribution(weeks: int = 8, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    cutoff = datetime.utcnow() - timedelta(weeks=weeks)
    activities = (
        db.query(models.Activity)
        .options(load_only(models.Activity.raw_data))
        .filter(
            models.Activity.user_id == current_user.id,
            models.Activity.activity_type.in_(RUNNING_TYPES),
            models.Activity.start_time >= cutoff,
        )
        .all()
    )
    totals = [0.0] * 5
    for act in activities:
        z = act.hr_zones
        if z:
            for i in range(5):
                totals[i] += z[i] or 0
    total_sec = sum(totals)
    zones = [
        {
            "zone": i + 1,
            "seconds": round(totals[i], 0),
            "pct": round(totals[i] / total_sec * 100, 1) if total_sec else 0,
        }
        for i in range(5)
    ]
    return {"weeks": weeks, "total_hours": round(total_sec / 3600, 1), "zones": zones}


@router.get("/efficiency")
def efficiency_trend(days: int = 180, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Aerobic efficiency factor (speed per heartbeat) over time — a training-derived fitness trend."""
    cutoff = datetime.utcnow() - timedelta(days=days)
    activities = (
        db.query(models.Activity)
        .options(load_only(
            models.Activity.id, models.Activity.start_time, models.Activity.is_race,
            models.Activity.avg_hr, models.Activity.avg_pace_sec_per_km,
        ))
        .filter(
            models.Activity.user_id == current_user.id,
            models.Activity.activity_type.in_(RUNNING_TYPES),
            models.Activity.start_time >= cutoff,
            models.Activity.duration_sec >= 900,
            models.Activity.distance_m >= 3000,
            models.Activity.avg_hr.isnot(None),
            models.Activity.avg_pace_sec_per_km.isnot(None),
        )
        .order_by(models.Activity.start_time)
        .all()
    )
    points = []
    for act in activities:
        speed_kmh = 3600 / act.avg_pace_sec_per_km
        ef = round(speed_kmh / act.avg_hr * 100, 2)
        points.append({
            "date": act.start_time.date().isoformat(),
            "activity_id": act.id,
            "ef": ef,
            "avg_hr": act.avg_hr,
            "avg_pace_sec_per_km": act.avg_pace_sec_per_km,
            "is_race": act.is_race,
        })
    return points


@router.get("/lt-official")
def get_official_lt(current_user: models.User = Depends(get_current_user)):
    from ..garmin_client import fetch_official_lt
    try:
        return fetch_official_lt(current_user.id, current_user.garmin_email, current_user.garmin_password)
    except Exception as e:
        return {"lt_bpm": None, "lt_pace_sec_km": None, "raw_speed": None, "error": str(e)}


@router.get("/{activity_id}/coach-note")
def get_coach_note(activity_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    act = _get_or_404(db, models.Activity, id=activity_id, user_id=current_user.id)
    if act.coach_note:
        return {"note": act.coach_note}
    note = generate_coach_note(act)
    act.coach_note = note
    db.commit()
    return {"note": note}


@router.get("/{activity_id}/plan-comparison")
def get_plan_comparison(activity_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    act = _get_or_404(db, models.Activity, id=activity_id, user_id=current_user.id)
    session = db.query(models.PlannedSession).filter_by(activity_id=activity_id, user_id=current_user.id).first()
    if not session:
        return {"session": None, "note": None}
    if not session.plan_comparison_note:
        session.plan_comparison_note = generate_plan_comparison_note(act, session)
        db.commit()
    return {
        "session": schemas.PlannedSessionOut.model_validate(session).model_dump(mode="json"),
        "note": session.plan_comparison_note,
    }


@router.get("/{activity_id}/splits")
def get_activity_splits(activity_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    act = _get_or_404(db, models.Activity, id=activity_id, user_id=current_user.id)
    if act.km_splits is not None:
        elevation = act.km_splits.get('elevation', [])
        if elevation and 'hr' not in elevation[0]:
            act.km_splits = None
            db.commit()
        elif elevation:
            cad_vals = [pt['cad'] for pt in elevation if pt.get('cad')]
            if cad_vals and max(cad_vals) < 130:
                act.km_splits = None
                db.commit()
    if act.km_splits is not None:
        return act.km_splits
    data = fetch_activity_km_splits(act.garmin_id, current_user.id, current_user.garmin_email, current_user.garmin_password)
    if data is not None:
        act.km_splits = data
        db.commit()
    return data or {}


@router.get("/{activity_id}/gps")
def get_activity_gps(activity_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    act = _get_or_404(db, models.Activity, id=activity_id, user_id=current_user.id)
    if act.gps_points is not None:
        return act.gps_points
    points = fetch_activity_gps(act.garmin_id, current_user.id, current_user.garmin_email, current_user.garmin_password)
    if points is not None:
        act.gps_points = points
        db.commit()
    return points or []


@router.get("/{activity_id}", response_model=schemas.ActivityOut)
def get_activity(activity_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return _get_or_404(db, models.Activity, id=activity_id, user_id=current_user.id)
