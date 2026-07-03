from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session
from datetime import datetime, timedelta
from .. import models
from ..database import get_db
from ..auth import get_current_user

router = APIRouter(prefix="/hrv", tags=["hrv"])


@router.get("")
def get_hrv(days: int = Query(90), db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    cutoff = datetime.utcnow() - timedelta(days=days)
    rows = (
        db.query(models.HrvDay)
        .filter(models.HrvDay.user_id == current_user.id, models.HrvDay.date >= cutoff)
        .order_by(models.HrvDay.date)
        .all()
    )
    return [{"date": r.date.date().isoformat(), "weekly_avg": r.weekly_avg, "last_night": r.last_night, "five_min_high": r.five_min_high, "status": r.status, "resting_hr": r.resting_hr} for r in rows]
