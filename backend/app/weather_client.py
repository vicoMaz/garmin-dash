import json
import os
from datetime import date
from urllib.request import urlopen
from urllib.parse import urlencode

WMO_CODES = {
    0: "Clear sky",
    1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast",
    45: "Fog", 48: "Icy fog",
    51: "Light drizzle", 53: "Drizzle", 55: "Heavy drizzle",
    61: "Light rain", 63: "Rain", 65: "Heavy rain",
    71: "Light snow", 73: "Snow", 75: "Heavy snow",
    80: "Light showers", 81: "Rain showers", 82: "Heavy showers",
    95: "Thunderstorm", 96: "Thunderstorm with hail", 99: "Thunderstorm with heavy hail",
}


def _wmo(code) -> str:
    return WMO_CODES.get(int(code), f"code {code}")


def _coords() -> tuple[float, float] | None:
    lat, lon = os.getenv("LOCATION_LAT"), os.getenv("LOCATION_LON")
    if lat and lon:
        return float(lat), float(lon)
    return None


def get_forecast_context() -> str | None:
    """Current conditions + 7-day forecast as a text block."""
    coords = _coords()
    if not coords:
        return None
    lat, lon = coords
    params = urlencode({
        "latitude": lat, "longitude": lon,
        "current": "temperature_2m,weathercode,windspeed_10m,relative_humidity_2m",
        "daily": "weathercode,temperature_2m_max,temperature_2m_min,precipitation_sum,windspeed_10m_max",
        "timezone": "auto",
        "forecast_days": 7,
    })
    try:
        with urlopen(f"https://api.open-meteo.com/v1/forecast?{params}", timeout=5) as r:
            data = json.loads(r.read())
    except Exception:
        return None

    cur = data.get("current", {})
    daily = data.get("daily", {})

    lines = [
        f"Now: {_wmo(cur.get('weathercode', 0))}, "
        f"{cur.get('temperature_2m', '?')}°C, "
        f"wind {cur.get('windspeed_10m', '?')} km/h, "
        f"humidity {cur.get('relative_humidity_2m', '?')}%"
    ]
    for i, d in enumerate(daily.get("time", [])):
        lines.append(
            f"  {d}: {_wmo(daily['weathercode'][i])}, "
            f"{daily['temperature_2m_min'][i]}–{daily['temperature_2m_max'][i]}°C, "
            f"rain {daily['precipitation_sum'][i]} mm, "
            f"wind max {daily['windspeed_10m_max'][i]} km/h"
        )
    return "\n".join(lines)


def get_historical_context(run_date: date, run_hour: int | None = None) -> str | None:
    """Weather conditions at the time of a past run."""
    coords = _coords()
    if not coords:
        return None
    lat, lon = coords
    date_str = run_date.strftime("%Y-%m-%d")
    params = urlencode({
        "latitude": lat, "longitude": lon,
        "start_date": date_str, "end_date": date_str,
        "hourly": "temperature_2m,precipitation,windspeed_10m,weathercode",
        "timezone": "auto",
    })
    try:
        with urlopen(f"https://archive-api.open-meteo.com/v1/archive?{params}", timeout=5) as r:
            data = json.loads(r.read())
    except Exception:
        return None

    hourly = data.get("hourly", {})
    times = hourly.get("time", [])
    temps = hourly.get("temperature_2m", [])
    precips = hourly.get("precipitation", [])
    winds = hourly.get("windspeed_10m", [])
    codes = hourly.get("weathercode", [])

    if run_hour is not None and times:
        target = f"{date_str}T{run_hour:02d}:00"
        idx = next((i for i, t in enumerate(times) if t == target), None)
        if idx is not None and idx < len(temps):
            return (
                f"{_wmo(codes[idx] if codes else 0)}, "
                f"{temps[idx]}°C, "
                f"wind {winds[idx] if idx < len(winds) else '?'} km/h, "
                f"precipitation {precips[idx] if idx < len(precips) else 0} mm"
            )

    # Daily summary fallback
    if temps:
        avg_t = sum(temps) / len(temps)
        total_precip = sum(precips) if precips else 0
        dominant_code = max(set(codes), key=codes.count) if codes else 0
        return (
            f"{_wmo(dominant_code)}, avg {avg_t:.1f}°C, "
            f"total precipitation {total_precip:.1f} mm"
        )
    return None
