import json
import urllib.request
import urllib.parse
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from .. import models
from ..database import get_db

router = APIRouter(prefix="/weather-calendar", tags=["weather-calendar"])

DEFAULT_CITY = "Toulouse"


def _geocode(city: str) -> tuple[float, float]:
    url = (
        "https://geocoding-api.open-meteo.com/v1/search"
        f"?name={urllib.parse.quote(city)}&count=1&language=en&format=json"
    )
    try:
        with urllib.request.urlopen(url, timeout=6) as r:
            data = json.loads(r.read())
        res = data.get("results", [])
        if res:
            return float(res[0]["latitude"]), float(res[0]["longitude"])
    except Exception:
        pass
    return 43.6047, 1.4442  # Toulouse fallback


def _get_or_geocode(db: Session, city: str) -> tuple[float, float]:
    lat_key = f"city_lat_{city}"
    lon_key = f"city_lon_{city}"
    lat_row = db.query(models.Setting).filter_by(key=lat_key).first()
    lon_row = db.query(models.Setting).filter_by(key=lon_key).first()
    if lat_row and lon_row:
        return float(lat_row.value), float(lon_row.value)
    lat, lon = _geocode(city)
    for key, val in [(lat_key, str(lat)), (lon_key, str(lon))]:
        row = db.query(models.Setting).filter_by(key=key).first()
        if row:
            row.value = val
        else:
            db.add(models.Setting(key=key, value=val))
    db.commit()
    return lat, lon


def _fetch_hourly(lat: float, lon: float) -> dict[str, dict]:
    """Fetch temp + precipitation at 8am for past 7 days + next 16 days."""
    url = (
        f"https://api.open-meteo.com/v1/forecast"
        f"?latitude={lat}&longitude={lon}"
        f"&hourly=temperature_2m,precipitation,precipitation_probability,weathercode"
        f"&past_days=7&forecast_days=16"
        f"&timezone=auto"
    )
    try:
        with urllib.request.urlopen(url, timeout=8) as r:
            data = json.loads(r.read())
    except Exception:
        return {}

    hourly = data.get("hourly", {})
    times   = hourly.get("time", [])
    temps   = hourly.get("temperature_2m", [])
    precip  = hourly.get("precipitation", [])
    prob    = hourly.get("precipitation_probability", [])

    result: dict[str, dict] = {}
    for i, t in enumerate(times):
        if t.endswith("T08:00"):
            day = t[:10]
            temp = temps[i] if i < len(temps) else None
            rain_mm  = precip[i] if i < len(precip) else 0
            rain_pct = prob[i]   if i < len(prob)    else 0
            result[day] = {
                "temp_8am": round(temp) if temp is not None else None,
                "will_rain": bool(rain_mm and rain_mm > 0.1) or bool(rain_pct and rain_pct >= 30),
            }
    return result


@router.get("")
def get_calendar_weather(db: Session = Depends(get_db)):
    city_row = db.query(models.Setting).filter_by(key="weather_city").first()
    city = city_row.value if city_row else DEFAULT_CITY
    lat, lon = _get_or_geocode(db, city)
    return _fetch_hourly(lat, lon)
