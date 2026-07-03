from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from pydantic import BaseModel
from typing import Optional
from .. import models
from ..database import get_db
from ..auth import get_current_user

router = APIRouter(prefix="/app-settings", tags=["app-settings"])

DEFAULTS = {"weather_city": "Toulouse"}


def _key(user_id: int, name: str) -> str:
    return f"{name}_{user_id}"


def _get(db: Session, user_id: int, name: str) -> str:
    row = db.query(models.Setting).filter_by(key=_key(user_id, name)).first()
    return row.value if row else DEFAULTS.get(name, "")


def _set(db: Session, user_id: int, name: str, value: str):
    k = _key(user_id, name)
    row = db.query(models.Setting).filter_by(key=k).first()
    if row:
        row.value = value
    else:
        db.add(models.Setting(key=k, value=value))
    db.commit()


class AppSettingsOut(BaseModel):
    weather_city: str


class AppSettingsUpdate(BaseModel):
    weather_city: Optional[str] = None


@router.get("", response_model=AppSettingsOut)
def get_settings(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return AppSettingsOut(weather_city=_get(db, current_user.id, "weather_city"))


@router.put("", response_model=AppSettingsOut)
def update_settings(body: AppSettingsUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    if body.weather_city is not None:
        _set(db, current_user.id, "weather_city", body.weather_city)
        for row in db.query(models.Setting).filter(
            models.Setting.key.like(f"city_lat_{current_user.id}_%") | models.Setting.key.like(f"city_lon_{current_user.id}_%")
        ).all():
            db.delete(row)
        db.commit()
    return AppSettingsOut(weather_city=_get(db, current_user.id, "weather_city"))
