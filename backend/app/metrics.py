import math
from datetime import date, timedelta
from typing import List
from sqlalchemy.orm import Session
from . import models
from .models import RUNNING_TYPES


def compute_training_stress(activity: models.Activity) -> float:
    """Simplified effort score: duration_min * (avg_hr / 100)^2 * 100."""
    if not activity.duration_sec or not activity.avg_hr:
        return 0.0
    duration_min = activity.duration_sec / 60
    hr_ratio = activity.avg_hr / 180.0
    return round(duration_min * (hr_ratio ** 2) * 100, 1)


def compute_ctl_atl_tsb(db: Session, end_date: date = None, days: int = 90, user_id: int | None = None):
    """Return daily CTL, ATL, TSB for the last `days` days."""
    if end_date is None:
        end_date = date.today()
    start_date = end_date - timedelta(days=days)

    query = (
        db.query(models.Activity)
        .filter(models.Activity.activity_type.in_(RUNNING_TYPES))
        .filter(models.Activity.start_time >= start_date)
    )
    if user_id is not None:
        query = query.filter(models.Activity.user_id == user_id)
    activities = query.order_by(models.Activity.start_time).all()

    stress_by_date: dict[date, float] = {}
    for act in activities:
        d = act.start_time.date()
        stress_by_date[d] = stress_by_date.get(d, 0) + (act.training_stress or 0)

    ctl = 0.0
    atl = 0.0
    k_ctl = 1 - math.exp(-1 / 42)
    k_atl = 1 - math.exp(-1 / 7)

    # Warm up from start to give meaningful values
    results = []
    for i in range(days):
        d = start_date + timedelta(days=i)
        stress = stress_by_date.get(d, 0.0)
        ctl = ctl + k_ctl * (stress - ctl)
        atl = atl + k_atl * (stress - atl)
        results.append({
            "date": d.isoformat(),
            "ctl": round(ctl, 1),
            "atl": round(atl, 1),
            "tsb": round(ctl - atl, 1),
            "training_stress": round(stress, 1),
        })

    return results
