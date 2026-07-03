import os
import time
import threading
import logging
import xml.etree.ElementTree as ET
from garminconnect import Garmin
from datetime import date, timedelta
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

_clients: dict[int, Garmin] = {}  # user_id → Garmin client
_BASE_TOKEN_DIR = Path(__file__).parent.parent / ".garth_tokens"
_CALL_DELAY = 2.0
_GPS_LOCK = threading.Lock()


def get_token_dir(user_id: int) -> Path:
    d = _BASE_TOKEN_DIR / str(user_id)
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_client(user_id: int, garmin_email: str | None = None, garmin_password: str | None = None) -> Garmin:
    if user_id in _clients:
        return _clients[user_id]

    email = garmin_email or os.getenv("GARMIN_EMAIL")
    password = garmin_password or os.getenv("GARMIN_PASSWORD")
    if not email or not password:
        raise ValueError("Garmin credentials not set. Add them in Settings.")

    token_dir = get_token_dir(user_id)
    client = Garmin(email=email, password=password)

    oauth1 = token_dir / "oauth1_token.json"
    oauth2 = token_dir / "oauth2_token.json"
    if oauth1.exists() and oauth2.exists():
        try:
            client.login(str(token_dir))
            logger.info(f"Garmin user {user_id}: logged in via cached tokens")
            _clients[user_id] = client
            return client
        except Exception as e:
            logger.warning(f"Garmin user {user_id}: cached tokens failed ({e}), re-authenticating")

    logger.info(f"Garmin user {user_id}: fresh login")
    client.login()
    client.garth.dump(str(token_dir))
    _clients[user_id] = client
    return client


def reset_client(user_id: int | None = None):
    if user_id is not None:
        _clients.pop(user_id, None)
    else:
        _clients.clear()


def fetch_activities_range(
    start_date: date,
    end_date: date,
    user_id: int = 0,
    garmin_email: str | None = None,
    garmin_password: str | None = None,
    limit: int = 50,
) -> list[dict]:
    client = get_client(user_id, garmin_email, garmin_password)
    time.sleep(_CALL_DELAY)
    raw = client.get_activities_by_date(start_date.isoformat(), end_date.isoformat(), activitytype=None)
    return raw[:limit]


def fetch_activities_chunked(
    start_date: date,
    end_date: date,
    user_id: int = 0,
    garmin_email: str | None = None,
    garmin_password: str | None = None,
    chunk_days: int = 30,
    per_chunk_limit: int = 50,
    progress_cb=None,
) -> list[dict]:
    all_activities: list[dict] = []
    seen_ids: set[str] = set()
    cursor = start_date
    while cursor <= end_date:
        chunk_end = min(cursor + timedelta(days=chunk_days - 1), end_date)
        if progress_cb:
            progress_cb(cursor, chunk_end)
        try:
            chunk = fetch_activities_range(cursor, chunk_end, user_id=user_id, garmin_email=garmin_email, garmin_password=garmin_password, limit=per_chunk_limit)
            for act in chunk:
                aid = str(act.get("activityId", ""))
                if aid and aid not in seen_ids:
                    seen_ids.add(aid)
                    all_activities.append(act)
        except Exception as e:
            logger.error(f"Garmin: chunk {cursor}→{chunk_end} failed: {e}")
            raise
        cursor = chunk_end + timedelta(days=1)
        if cursor <= end_date:
            time.sleep(_CALL_DELAY)
    return all_activities


def fetch_hrv_for_date(target_date: date, user_id: int = 0, garmin_email: str | None = None, garmin_password: str | None = None) -> dict | None:
    client = get_client(user_id, garmin_email, garmin_password)
    time.sleep(_CALL_DELAY)
    try:
        return client.get_hrv_data(target_date.isoformat())
    except Exception as e:
        logger.warning(f"HRV fetch failed for {target_date}: {e}")
        return None


def fetch_resting_hr_for_date(target_date: date, user_id: int = 0, garmin_email: str | None = None, garmin_password: str | None = None) -> float | None:
    client = get_client(user_id, garmin_email, garmin_password)
    time.sleep(_CALL_DELAY)
    try:
        data = client.get_rhr_day(target_date.isoformat())
        entries = (data.get("allMetrics") or {}).get("metricsMap", {}).get("WELLNESS_RESTING_HEART_RATE") or []
        return float(entries[0]["value"]) if entries and entries[0].get("value") is not None else None
    except Exception as e:
        logger.warning(f"Resting HR fetch failed for {target_date}: {e}")
        return None


def _parse_gpx_points(raw_bytes: bytes) -> list[dict]:
    NS_GPX = 'http://www.topografix.com/GPX/1/1'
    NS_EXT = 'http://www.garmin.com/xmlschemas/TrackPointExtension/v1'
    from datetime import datetime as _dt
    root = ET.fromstring(raw_bytes)
    pts = []
    for tp in root.iter(f'{{{NS_GPX}}}trkpt'):
        ele_el = tp.find(f'{{{NS_GPX}}}ele')
        time_el = tp.find(f'{{{NS_GPX}}}time')
        hr_el = tp.find(f'.//{{{NS_EXT}}}hr')
        cad_el = tp.find(f'.//{{{NS_EXT}}}cad')
        t = None
        if time_el is not None and time_el.text:
            try:
                t = _dt.fromisoformat(time_el.text.replace('Z', '+00:00')).timestamp()
            except Exception:
                pass
        pts.append({
            'lat': float(tp.get('lat')),
            'lon': float(tp.get('lon')),
            'ele': float(ele_el.text) if ele_el is not None and ele_el.text else None,
            't': t,
            'hr': int(hr_el.text) if hr_el is not None and hr_el.text else None,
            'cad': int(cad_el.text) * 2 if cad_el is not None and cad_el.text else None,
        })
    return pts


def _haversine(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    import math
    R = 6371000.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    return 2 * R * math.asin(math.sqrt(a))


def fetch_activity_gps(garmin_id: str, user_id: int = 0, garmin_email: str | None = None, garmin_password: str | None = None, max_points: int = 80) -> list[dict] | None:
    """Fetch simplified GPS track. Serialized with a lock to avoid Garmin rate-limiting."""
    with _GPS_LOCK:
        time.sleep(_CALL_DELAY)
        try:
            client = get_client(user_id, garmin_email, garmin_password)
            raw = client.download_activity(int(garmin_id), dl_fmt=client.ActivityDownloadFormat.GPX)
            all_pts = _parse_gpx_points(raw)
            if not all_pts:
                return None
            step = max(1, len(all_pts) // max_points)
            sampled = all_pts[::step][:max_points]
            return [{'lat': p['lat'], 'lng': p['lon']} for p in sampled]
        except Exception as e:
            logger.warning(f"GPS fetch failed for {garmin_id}: {e}")
            return None


def fetch_activity_km_splits(garmin_id: str, user_id: int = 0, garmin_email: str | None = None, garmin_password: str | None = None) -> dict | None:
    """Fetch and compute per-km splits + elevation profile from the GPX track."""
    with _GPS_LOCK:
        time.sleep(_CALL_DELAY)
        try:
            client = get_client(user_id, garmin_email, garmin_password)
            raw = client.download_activity(int(garmin_id), dl_fmt=client.ActivityDownloadFormat.GPX)
            pts = _parse_gpx_points(raw)
        except Exception as e:
            logger.warning(f"GPX download failed for {garmin_id}: {e}")
            return None

    if len(pts) < 2:
        return None

    # Cumulative distances
    cum = [0.0]
    for i in range(1, len(pts)):
        cum.append(cum[-1] + _haversine(pts[i-1]['lat'], pts[i-1]['lon'], pts[i]['lat'], pts[i]['lon']))

    # Fine-grained track — elevation, HR, smoothed pace, cadence (up to 200 points)
    step = max(1, len(pts) // 200)
    smooth = max(5, step * 4)   # window for pace smoothing (~60-120 raw points)
    elevation = []
    for i in range(0, len(pts), step):
        j0 = max(0, i - smooth)
        j1 = min(len(pts) - 1, i + smooth)
        d0, d1 = cum[j0], cum[j1]
        t0, t1 = pts[j0].get('t'), pts[j1].get('t')
        pace = None
        if t0 and t1 and t1 > t0 and (d1 - d0) > 10:
            p = round((t1 - t0) * 1000 / (d1 - d0))
            if 120 <= p <= 900:  # 2:00–15:00/km sanity check
                pace = p
        elevation.append({
            'd': round(cum[i] / 1000, 3),
            'e': round(pts[i]['ele'], 1) if pts[i].get('ele') is not None else None,
            'hr': pts[i].get('hr'),
            'pace': pace,
            'cad': pts[i].get('cad'),
        })

    # Per-km splits
    splits = []
    km_num = 1
    seg_start = 0

    for i in range(1, len(pts)):
        if cum[i] < km_num * 1000:
            continue

        seg = pts[seg_start:i + 1]
        seg_dist = cum[i] - cum[seg_start]

        pace_sec = None
        t0, t1 = seg[0].get('t'), seg[-1].get('t')
        if t0 and t1 and t1 > t0 and seg_dist > 0:
            pace_sec = int((t1 - t0) * 1000 / seg_dist)

        hrs = [p['hr'] for p in seg if p.get('hr')]
        cads = [p['cad'] for p in seg if p.get('cad')]
        eles = [p['ele'] for p in seg if p.get('ele') is not None]

        ele_gain = round(sum(max(0, eles[j] - eles[j-1]) for j in range(1, len(eles))), 1) if len(eles) >= 2 else None
        ele_loss = round(sum(max(0, eles[j-1] - eles[j]) for j in range(1, len(eles))), 1) if len(eles) >= 2 else None

        splits.append({
            'km': km_num,
            'pace_sec': pace_sec,
            'avg_hr': int(sum(hrs) / len(hrs)) if hrs else None,
            'avg_cad': int(sum(cads) / len(cads)) if cads else None,
            'ele_gain': ele_gain,
            'ele_loss': ele_loss,
        })

        seg_start = i
        km_num += 1

    # Last partial km (if > 200m)
    if seg_start < len(pts) - 1 and (cum[-1] - cum[seg_start]) > 200:
        seg = pts[seg_start:]
        seg_dist = cum[-1] - cum[seg_start]
        pace_sec = None
        t0, t1 = seg[0].get('t'), seg[-1].get('t')
        if t0 and t1 and t1 > t0 and seg_dist > 0:
            pace_sec = int((t1 - t0) * 1000 / seg_dist)
        hrs = [p['hr'] for p in seg if p.get('hr')]
        cads = [p['cad'] for p in seg if p.get('cad')]
        eles = [p['ele'] for p in seg if p.get('ele') is not None]
        ele_gain = round(sum(max(0, eles[j] - eles[j-1]) for j in range(1, len(eles))), 1) if len(eles) >= 2 else None
        splits.append({
            'km': round(cum[-1] / 1000, 2),
            'pace_sec': pace_sec,
            'avg_hr': int(sum(hrs) / len(hrs)) if hrs else None,
            'avg_cad': int(sum(cads) / len(cads)) if cads else None,
            'ele_gain': ele_gain,
            'partial': True,
        })

    return {'splits': splits, 'elevation': elevation}


def fetch_activity_detail(garmin_id: str, user_id: int = 0, garmin_email: str | None = None, garmin_password: str | None = None) -> dict:
    client = get_client(user_id, garmin_email, garmin_password)
    return client.get_activity(garmin_id)


def fetch_official_lt(user_id: int = 0, garmin_email: str | None = None, garmin_password: str | None = None) -> dict:
    """Fetch official LT HR and pace from the Garmin user profile (same source as the Connect app)."""
    client = get_client(user_id, garmin_email, garmin_password)
    time.sleep(_CALL_DELAY)
    profile = client.get_user_profile()
    user_data = profile.get("userData", {}) if isinstance(profile, dict) else {}

    lt_speed_raw = user_data.get("lactateThresholdSpeed")
    lt_hr_raw = user_data.get("lactateThresholdHeartRate")

    lt_pace = None
    if lt_speed_raw is not None:
        speed = float(lt_speed_raw)
        if speed > 0:
            lt_pace = _speed_to_pace_sec_km(speed)

    return {
        "lt_bpm": int(float(lt_hr_raw)) if lt_hr_raw is not None else None,
        "lt_pace_sec_km": lt_pace,
        "raw_speed": float(lt_speed_raw) if lt_speed_raw is not None else None,
    }


def _speed_to_pace_sec_km(speed: float) -> int | None:
    """Convert a Garmin lactateThresholdSpeed value to sec/km.

    Garmin stores this field in dm/s (decimeters per second):
      0.397 dm/s × 10 = 3.97 m/s = 14.3 km/h = 4:12/km  → 100 / 0.397 = 252 sec/km

    Fallbacks handle m/s, mph, and km/h in case the unit ever differs.
    Valid LT range: 3:20–8:20/km (200–500 sec/km).
    """
    candidates = (
        round(100 / speed),                 # dm/s → sec/km  (Garmin's actual unit)
        round(1000 / speed),                # m/s → sec/km
        round(3600 / (speed * 1.60934)),    # mph → sec/km
        round(3600 / speed),                # km/h → sec/km
    )
    for sec_per_km in candidates:
        if 200 <= sec_per_km <= 500:
            return sec_per_km
    return None


def parse_activity(raw: dict) -> dict:
    avg_pace = None
    if raw.get("averageSpeed") and raw["averageSpeed"] > 0:
        avg_pace = 1000 / raw["averageSpeed"]  # seconds per km

    return {
        "garmin_id": str(raw.get("activityId", "")),
        "name": raw.get("activityName", "Activity"),
        "activity_type": raw.get("activityType", {}).get("typeKey", "unknown"),
        "start_time": raw.get("startTimeLocal"),
        "duration_sec": raw.get("duration"),
        "distance_m": raw.get("distance"),
        "avg_hr": raw.get("averageHR"),
        "max_hr": raw.get("maxHR"),
        "avg_pace_sec_per_km": avg_pace,
        "calories": raw.get("calories"),
        "elevation_gain_m": raw.get("elevationGain"),
        "aerobic_effect": raw.get("aerobicTrainingEffect"),
        "raw_data": raw,
    }


# ─── Structured workout builder (send a planned session to the watch) ──────────

_PASSIVE_STEP_TYPES = {"warmup", "cooldown", "recovery", "rest"}
_GARMIN_STEP_TYPES = {
    "warmup": (1, "warmup"),
    "cooldown": (2, "cooldown"),
    "recovery": (4, "recovery"),
    "rest": (5, "rest"),
}
_DEFAULT_GARMIN_STEP_TYPE = (3, "interval")  # easy/tempo/interval/race → generic work step
_RUNNING_SPORT = {"sportTypeId": 1, "sportTypeKey": "running"}


def _pace_str_to_sec(pace_str: str) -> Optional[float]:
    try:
        parts = [int(p) for p in str(pace_str).strip().split(":")]
    except ValueError:
        return None
    if len(parts) == 2:
        return parts[0] * 60 + parts[1]
    if len(parts) == 3:
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    return None


def _resolve_pace_speed_range(pace_value: Optional[str], zones: dict, fallback_key: Optional[str]) -> Optional[tuple[float, float]]:
    """Resolve a segment's target pace (zone name or literal 'mm:ss') to a
    (min_speed, max_speed) m/s range for Garmin's pace.zone target."""
    zone = None
    if pace_value and pace_value in zones:
        zone = zones[pace_value]
    elif not pace_value and fallback_key and fallback_key in zones:
        zone = zones[fallback_key]

    if zone:
        lo_sec, hi_sec = _pace_str_to_sec(zone.get("min", "")), _pace_str_to_sec(zone.get("max", ""))
    elif pace_value and ":" in pace_value:
        lo_sec = hi_sec = _pace_str_to_sec(pace_value)
    else:
        return None

    if not lo_sec or not hi_sec:
        return None
    slow_pace_sec, fast_pace_sec = max(lo_sec, hi_sec), min(lo_sec, hi_sec)
    return (1000.0 / slow_pace_sec, 1000.0 / fast_pace_sec)  # (min_speed, max_speed)


def _end_condition(distance_m: Optional[float], duration_min: Optional[float]) -> tuple[dict, Optional[float]]:
    if distance_m:
        return {"conditionTypeId": 3, "conditionTypeKey": "distance"}, float(distance_m)
    if duration_min:
        return {"conditionTypeId": 2, "conditionTypeKey": "time"}, float(duration_min) * 60
    return {"conditionTypeId": 1, "conditionTypeKey": "lap.button"}, None


def _build_executable_step(
    step_id: int, step_order: int, step_type_key: str,
    distance_m: Optional[float], duration_min: Optional[float],
    pace_value: Optional[str], zones: dict, fallback_pace_key: Optional[str],
    child_step_id: Optional[int] = None,
) -> dict:
    type_id, type_key = _GARMIN_STEP_TYPES.get(step_type_key, _DEFAULT_GARMIN_STEP_TYPE)
    end_cond, end_value = _end_condition(distance_m, duration_min)

    step: dict = {
        "type": "ExecutableStepDTO",
        "stepId": step_id,
        "stepOrder": step_order,
        "stepType": {"stepTypeId": type_id, "stepTypeKey": type_key},
        "endCondition": end_cond,
    }
    if end_value is not None:
        step["endConditionValue"] = end_value
    if child_step_id is not None:
        step["childStepId"] = child_step_id

    speed_range = _resolve_pace_speed_range(
        pace_value, zones, None if step_type_key in _PASSIVE_STEP_TYPES else fallback_pace_key
    )
    if speed_range:
        step["targetType"] = {"workoutTargetTypeId": 6, "workoutTargetTypeKey": "pace.zone"}
        step["targetValueOne"] = round(speed_range[0], 4)
        step["targetValueTwo"] = round(speed_range[1], 4)
    else:
        step["targetType"] = {"workoutTargetTypeId": 1, "workoutTargetTypeKey": "no.target"}

    return step


def _build_workout_steps(segments: list[dict], zones: dict, session_type: str) -> list[dict]:
    steps = []
    step_id = 1
    for order, seg in enumerate(segments, start=1):
        multiplier = int(seg.get("multiplier") or 1)
        step_type = seg.get("step_type") or session_type
        distance_m = seg.get("distance_m")
        duration_min = seg.get("duration_min")
        pace_value = seg.get("target_pace")
        recovery_min = seg.get("recovery_min")

        if multiplier > 1:
            work_step = _build_executable_step(
                step_id, 1, step_type, distance_m, duration_min, pace_value, zones, session_type, child_step_id=1
            )
            step_id += 1
            children = [work_step]
            if recovery_min:
                children.append(_build_executable_step(
                    step_id, 2, "recovery", None, recovery_min, None, zones, None, child_step_id=2
                ))
                step_id += 1
            steps.append({
                "type": "RepeatGroupDTO",
                "stepId": step_id,
                "stepOrder": order,
                "stepType": {"stepTypeId": 6, "stepTypeKey": "repeat"},
                "numberOfIterations": multiplier,
                "smartRepeat": False,
                "skipLastRestStep": False,
                "workoutSteps": children,
            })
            step_id += 1
        else:
            steps.append(_build_executable_step(
                step_id, order, step_type, distance_m, duration_min, pace_value, zones, session_type
            ))
            step_id += 1
    return steps


def build_garmin_workout(session, zones: dict | None) -> dict:
    """Convert a PlannedSession (+ its plan's pace zones) into a Garmin Connect
    structured workout JSON, ready to POST to /workout-service/workout."""
    zones = zones or {}
    segments = session.segments or [{
        "step_type": session.session_type,
        "distance_m": (session.target_distance_km * 1000) if session.target_distance_km else None,
        "duration_min": session.target_duration_min,
        "target_pace": session.target_pace_min_per_km,
        "multiplier": 1,
        "recovery_min": None,
    }]

    steps = _build_workout_steps(segments, zones, session.session_type)
    name = f"{session.session_type.title()} {session.date.date().isoformat()}"
    if session.plan_name:
        name = f"{session.plan_name}: {name}"

    return {
        "workoutName": name[:100],
        "sportType": _RUNNING_SPORT,
        "workoutSegments": [{
            "segmentOrder": 1,
            "sportType": _RUNNING_SPORT,
            "workoutSteps": steps,
        }],
    }


def send_workout_to_watch(client: Garmin, session, zones: dict | None) -> dict:
    """Create (or replace) a Garmin workout for this session and schedule it
    on the session's date so it syncs to the watch."""
    if getattr(session, "garmin_workout_id", None):
        try:
            client.garth.connectapi(f"/workout-service/workout/{session.garmin_workout_id}", method="DELETE")
        except Exception:
            pass  # already gone or never existed remotely — fine, we're about to recreate it

    workout_json = build_garmin_workout(session, zones)
    created = client.garth.connectapi("/workout-service/workout", method="POST", json=workout_json)
    workout_id = created["workoutId"]
    scheduled_date = session.date.date().isoformat()
    client.garth.connectapi(f"/workout-service/schedule/{workout_id}", method="POST", json={"date": scheduled_date})
    return {"workout_id": str(workout_id), "scheduled_date": scheduled_date}
