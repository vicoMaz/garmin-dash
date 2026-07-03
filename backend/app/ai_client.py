import os
import anthropic
from datetime import datetime, timedelta
from typing import Iterator
from sqlalchemy.orm import Session
from . import models
from .weather_client import get_forecast_context, get_historical_context

_client: anthropic.Anthropic | None = None


def get_anthropic() -> anthropic.Anthropic:
    global _client
    if _client is None:
        _client = anthropic.Anthropic(api_key=os.getenv("ANTHROPIC_API_KEY"))
    return _client


def _format_activity(act: models.Activity) -> str:
    dist = f"{act.distance_m / 1000:.2f}km" if act.distance_m else "?"
    dur = f"{int(act.duration_sec // 60)}min" if act.duration_sec else "?"
    pace = (
        f"{int(act.avg_pace_sec_per_km // 60)}:{int(act.avg_pace_sec_per_km % 60):02d}/km"
        if act.avg_pace_sec_per_km else "?"
    )
    hr = f"{act.avg_hr}bpm avg" if act.avg_hr else "?"
    ts = f"stress={act.training_stress:.0f}" if act.training_stress else ""
    race_tag = " [RACE]" if getattr(act, "is_race", False) else ""
    return (
        f"- {act.start_time.strftime('%Y-%m-%d')} | {act.activity_type}{race_tag} | "
        f"{dist} in {dur} | pace {pace} | HR {hr} {ts}"
    )


def _format_planned(session: models.PlannedSession) -> str:
    dist = f"{session.target_distance_km}km" if session.target_distance_km else ""
    dur = f"{session.target_duration_min}min" if session.target_duration_min else ""
    pace = f"@ {session.target_pace_min_per_km}/km" if session.target_pace_min_per_km else ""
    notes = f"— {session.notes}" if session.notes else ""
    return (
        f"- {session.date.strftime('%Y-%m-%d')} | {session.session_type} | "
        f"{dist} {dur} {pace} {notes}".strip()
    )


def build_system_prompt(db: Session, activity_id: int | None = None, user_id: int = 0) -> str:
    cutoff = datetime.utcnow() - timedelta(days=28)
    recent = (
        db.query(models.Activity)
        .filter(models.Activity.user_id == user_id, models.Activity.start_time >= cutoff)
        .order_by(models.Activity.start_time.desc())
        .limit(20)
        .all()
    )

    plan = (
        db.query(models.PlannedSession)
        .filter(
            models.PlannedSession.user_id == user_id,
            models.PlannedSession.date >= datetime.utcnow() - timedelta(days=7),
        )
        .order_by(models.PlannedSession.date)
        .limit(30)
        .all()
    )

    activity_section = ""
    weather_str = ""
    debriefed_act = None

    if activity_id:
        debriefed_act = db.query(models.Activity).filter(
            models.Activity.id == activity_id, models.Activity.user_id == user_id
        ).first()
        if debriefed_act:
            dist = f"{debriefed_act.distance_m / 1000:.2f}km" if debriefed_act.distance_m else "?"
            dur = f"{int(debriefed_act.duration_sec // 60)}min" if debriefed_act.duration_sec else "?"
            pace = (
                f"{int(debriefed_act.avg_pace_sec_per_km // 60)}:{int(debriefed_act.avg_pace_sec_per_km % 60):02d}/km"
                if debriefed_act.avg_pace_sec_per_km else "?"
            )
            activity_section = f"""
## Session Being Debriefed
Date: {debriefed_act.start_time.strftime('%Y-%m-%d %H:%M')}
Type: {debriefed_act.activity_type}{' — RACE (marked by Victor as a race, not a training run)' if debriefed_act.is_race else ''}
Name: {debriefed_act.name}
Distance: {dist}
Duration: {dur}
Average pace: {pace}
Average HR: {debriefed_act.avg_hr or '?'} bpm
Max HR: {debriefed_act.max_hr or '?'} bpm
Calories: {debriefed_act.calories or '?'}
Aerobic effect: {debriefed_act.aerobic_effect or '?'}
Training stress: {debriefed_act.training_stress or '?'}
"""
            day = debriefed_act.start_time.date()
            planned = (
                db.query(models.PlannedSession)
                .filter(
                    models.PlannedSession.user_id == user_id,
                    models.PlannedSession.date >= datetime(day.year, day.month, day.day),
                    models.PlannedSession.date < datetime(day.year, day.month, day.day) + timedelta(days=1),
                )
                .first()
            )
            if planned:
                activity_section += f"""
## Planned Session for This Day
Type: {planned.session_type}
Target distance: {planned.target_distance_km or '?'}km
Target duration: {planned.target_duration_min or '?'}min
Target pace: {planned.target_pace_min_per_km or '?'}/km
Notes: {planned.notes or 'none'}
"""
            else:
                activity_section += "\n## Planned Session for This Day\nNo planned session found for this day.\n"

            w = get_historical_context(debriefed_act.start_time.date(), debriefed_act.start_time.hour)
            if w:
                weather_str = f"\n## Weather During This Run\n{w}"
    else:
        w = get_forecast_context()
        if w:
            weather_str = f"\n## Current Weather & 7-Day Forecast\n{w}"

    recent_str = "\n".join(_format_activity(a) for a in recent) or "No recent activities."
    plan_str = "\n".join(_format_planned(s) for s in plan) or "No training plan loaded."

    return f"""You are a smart running and triathlon coach assistant helping Victor analyze his training.
You have access to his Garmin data, training plan, and weather. Be concise, specific, and practical.
When discussing sessions, always reference actual numbers. When making suggestions, explain the rationale briefly.
Victor manually tags select activities as races in the app (distinct from training runs). Sessions marked
"[RACE]" below are races, not workouts — judge their pacing/effort as race performances (e.g. against goal
time or prior PRs), not against training targets, and weigh them heavily when discussing fitness, PRs, or
race readiness. He can also mark activities as favorites, which just means he starred them as notable —
treat that as a personal bookmark, not a race signal.
{activity_section}{weather_str}

## Recent Training (last 28 days)
{recent_str}

## Upcoming Training Plan
{plan_str}

Respond in the same language the user writes in (French or English).
"""


def stream_chat(
    db: Session,
    messages: list[dict],
    activity_id: int | None = None,
    user_id: int = 0,
) -> Iterator[str]:
    system = build_system_prompt(db, activity_id, user_id=user_id)
    client = get_anthropic()

    with client.messages.stream(
        model="claude-sonnet-4-6",
        max_tokens=1024,
        system=system,
        messages=messages,
    ) as stream:
        for text in stream.text_stream:
            yield text


_METRIC_LABELS = {
    "training_load": "Training Load (CTL/ATL/TSB)",
    "weekly_distance": "Weekly Distance",
    "vo2max": "VO2 Max",
    "lactate_threshold": "Lactate Threshold",
    "hrv": "Heart Rate Variability",
    "race_predictor": "Race Predictions",
    "hr_zone_distribution": "Training Intensity Distribution (HR Zones)",
    "aerobic_efficiency": "Aerobic Efficiency Trend",
}


_PLAN_SYSTEM = """\
You are an experienced distance running coach generating a structured training plan.
Output EXACTLY this format — no deviation, no extra prose outside the two sections:

ASSESSMENT
[2-4 sentences. Direct and honest. State current fitness in numbers. If the goal requires \
more improvement than the timeline allows, say so explicitly with the gap in seconds/km. No motivation, no fluff.]

PLAN
```json
{
  "feasible": true,
  "plan_name": "...",
  "warning": null,
  "pace_zones": {
    "easy":      {"min": "M:SS", "max": "M:SS"},
    "tempo":     {"min": "M:SS", "max": "M:SS"},
    "threshold": {"min": "M:SS", "max": "M:SS"},
    "interval":  {"min": "M:SS", "max": "M:SS"},
    "sprint":    {"min": "M:SS", "max": "M:SS"}
  },
  "sessions": [
    {
      "date": "YYYY-MM-DD",
      "session_type": "easy|long|tempo|interval|recovery|race",
      "block": "base|build|peak|taper",
      "target_distance_km": 8.0,
      "target_duration_min": null,
      "target_pace_min_per_km": "<zone_name>",
      "notes": "One sentence instruction.",
      "segments": [
        {"step_type": "warmup|easy|tempo|interval|cooldown|recovery|race",
         "distance_m": 1000, "duration_min": null, "target_pace": "<zone_name>",
         "multiplier": 1, "recovery_min": null}
      ]
    }
  ]
}
```
Rules:
- EVERY session MUST have a segments array — no session may omit it. Easy/long/recovery: [warmup, main, cooldown]. Quality: [warmup, work intervals, cooldown].
- ALL target_pace and target_pace_min_per_km values MUST be a key from pace_zones (e.g. "easy", "tempo", "interval") — never a raw pace string like "5:23".
- Calibrate pace zones from athlete's ACTUAL recent data, not generic tables. Runs tagged "[RACE]" are race
  results, not training paces — weigh them most heavily as evidence of current fitness (they reflect max effort),
  but do not use race pace itself as a training zone.
- Schedule sessions on the preferred weekdays. You may add sessions on other days if the athlete's personal note requests more volume — use judgment.
- Periodize correctly: base → build → peak → taper. Apply 10% weekly volume progression with cutback every 3rd or 4th week.
- If a max session duration was specified, respect it; otherwise choose durations appropriate to the goal.
- feasible must always be true and sessions must always be fully populated — never return an empty sessions array.
- Use min:sec pace format (e.g. "5:23" not "5.38") ONLY inside pace_zones definitions.
"""


def _athlete_context(db: "Session", user_id: int = 0) -> str:
    from datetime import datetime, timedelta
    cutoff8w = datetime.utcnow() - timedelta(weeks=8)
    acts = (
        db.query(models.Activity)
        .filter(models.Activity.user_id == user_id, models.Activity.start_time >= cutoff8w)
        .filter(models.Activity.activity_type == "running")
        .order_by(models.Activity.start_time.desc())
        .limit(40)
        .all()
    )
    if not acts:
        return "No recent running data."

    def _pace(sec):
        if not sec:
            return "?"
        return f"{int(sec//60)}:{int(sec%60):02d}/km"

    lines = []
    for a in acts:
        rd = a.raw_data or {}
        best_km = rd.get("fastestSplit_1000")
        best_km_str = f" | best km {int(best_km//60)}:{int(best_km%60):02d}" if best_km else ""
        race_tag = " [RACE]" if a.is_race else ""
        lines.append(
            f"  {a.start_time.strftime('%Y-%m-%d')}{race_tag} | "
            f"{(a.distance_m or 0)/1000:.1f}km in {int((a.duration_sec or 0)//60)}min | "
            f"pace {_pace(a.avg_pace_sec_per_km)} | HR {a.avg_hr or '?'}bpm"
            f"{best_km_str}"
        )

    # Best paces
    paces = [a.avg_pace_sec_per_km for a in acts if a.avg_pace_sec_per_km]
    best = min(paces) if paces else None
    avg = sum(paces) / len(paces) if paces else None

    # Weekly volume
    by_week: dict = {}
    for a in acts:
        wk = a.start_time.strftime("%Y-W%W")
        by_week[wk] = by_week.get(wk, 0) + (a.distance_m or 0) / 1000
    avg_weekly = sum(by_week.values()) / len(by_week) if by_week else 0

    # LT pace and VO2 max from most recent activities that have them
    perf_lines = []
    for a in acts[:20]:
        rd = a.raw_data or {}
        lt_speed = rd.get("lactateThresholdSpeed")
        lt_bpm = rd.get("lactateThresholdBpm")
        vo2 = rd.get("vO2MaxValue") or rd.get("vo2MaxValue") or rd.get("maxVO2")
        if lt_speed or vo2:
            lt_pace_str = ""
            if lt_speed:
                try:
                    speed = float(lt_speed)
                    for sec_per_km in (round(1000 / speed), round(3600 / speed)):
                        if 120 <= sec_per_km <= 720:
                            lt_pace_str = f"LT pace {_pace(sec_per_km)}"
                            break
                except Exception:
                    pass
            vo2_str = f"VO2max {round(float(vo2), 1)}" if vo2 else ""
            lt_bpm_str = f"LT HR {int(lt_bpm)}bpm" if lt_bpm else ""
            parts = [x for x in [lt_pace_str, lt_bpm_str, vo2_str] if x]
            if parts:
                perf_lines.append(f"  {a.start_time.strftime('%Y-%m-%d')}: {' | '.join(parts)}")
                break  # one recent data point is enough for zone calibration

    perf_section = ("\n\nPERFORMANCE MARKERS:\n" + "\n".join(perf_lines)) if perf_lines else ""

    # Athlete profile (age, weight, height, PRs)
    from .routes.profile import _load as _load_profile
    prof = _load_profile(db)
    prof_parts = []
    if prof.age: prof_parts.append(f"age {prof.age}")
    if prof.weight_kg: prof_parts.append(f"weight {prof.weight_kg}kg")
    if prof.height_cm: prof_parts.append(f"height {prof.height_cm}cm")
    if prof.prs:
        pr_str = ", ".join(f"{p.distance} {p.time}" for p in prof.prs)
        prof_parts.append(f"PRs: {pr_str}")
    prof_section = ("\nATHLETE: " + " | ".join(prof_parts)) if prof_parts else ""

    return (
        f"Recent 8-week avg pace: {_pace(avg)} | best avg: {_pace(best)} | "
        f"avg weekly volume: {avg_weekly:.1f}km"
        f"{prof_section}"
        f"{perf_section}\n\nRecent runs:\n" + "\n".join(lines)
    )


def generate_training_plan_stream(
    db: "Session",
    objective: str,
    target_date: str,
    sessions_per_week: int,
    preferred_days: list[str],
    constraints: str,
    *,
    start_date: "str | None" = None,
    target_time: str = "",
    max_session_min: "int | None" = None,
    schedule_btw: str = "",
    user_id: int = 0,
) -> "Iterator[str]":
    from datetime import date as _date, datetime
    today = _date.today()
    race_dt = datetime.strptime(target_date, "%Y-%m-%d").date()
    weeks_left = max(1, (race_dt - today).days // 7)

    if start_date:
        start = datetime.strptime(start_date, "%Y-%m-%d").date()
    else:
        # First preferred weekday at least 7 days out
        _DAY_IDX = {"monday":0,"tuesday":1,"wednesday":2,"thursday":3,"friday":4,"saturday":5,"sunday":6}
        preferred_idx = sorted(_DAY_IDX[d.lower()] for d in preferred_days if d.lower() in _DAY_IDX)
        earliest = today + __import__("datetime").timedelta(days=7)
        start = earliest
        if preferred_idx:
            for offset in range(7):
                candidate = earliest + __import__("datetime").timedelta(days=offset)
                if candidate.weekday() in preferred_idx:
                    start = candidate
                    break

    athlete_ctx = _athlete_context(db, user_id=user_id)

    duration_line = f"MAX SESSION DURATION: {max_session_min} min\n" if max_session_min else ""
    btw_block = (
        f"\nATHLETE'S PERSONAL NOTE (flexible — apply judgment, override questionnaire where reasonable):\n{schedule_btw}\n"
        if schedule_btw.strip() else ""
    )

    user_msg = f"""Today: {today}  |  Race date: {target_date}  |  Weeks available: {weeks_left}

GOAL: {objective}{f" in {target_time}" if target_time else ""}
SESSIONS PER WEEK: {sessions_per_week} (default — see personal note below if provided)
ALLOWED DAYS (preferred): {", ".join(preferred_days)}
{duration_line}CONSTRAINTS: {constraints or "None"}
{btw_block}
ATHLETE DATA:
{athlete_ctx}

Plan start date: {start}
Generate all sessions from {start} through {target_date}.
Keep JSON compact (no extra whitespace in strings)."""

    client = get_anthropic()
    in_text = False
    with client.messages.stream(
        model="claude-sonnet-4-6",
        max_tokens=32000,
        thinking={"type": "enabled", "budget_tokens": 5000},
        system=_PLAN_SYSTEM,
        messages=[{"role": "user", "content": user_msg}],
    ) as s:
        for event in s:
            if event.type == "content_block_delta":
                delta = event.delta
                if delta.type == "thinking_delta":
                    yield "\x01" + delta.thinking
                elif delta.type == "text_delta":
                    if not in_text:
                        yield "\x02"
                        in_text = True
                    yield delta.text


def compute_plan_confidence(db: "Session", user_id: int = 0) -> dict:
    from datetime import datetime, timedelta
    now = datetime.utcnow()
    window_start = now - timedelta(days=14)

    planned = (
        db.query(models.PlannedSession)
        .filter(models.PlannedSession.user_id == user_id)
        .filter(models.PlannedSession.date >= window_start)
        .filter(models.PlannedSession.date <= now)
        .all()
    )
    if not planned:
        return {"score": None, "label": "No plan", "color": "gray", "details": []}

    # Bulk-fetch all activities in the window — avoids N+1 query per planned session
    activities_in_window = (
        db.query(models.Activity)
        .filter(
            models.Activity.user_id == user_id,
            models.Activity.activity_type.in_(models.RUNNING_TYPES),
            models.Activity.start_time >= window_start,
            models.Activity.start_time <= now,
        )
        .all()
    )
    acts_by_date: dict[str, models.Activity] = {}
    for _a in activities_in_window:
        key = _a.start_time.strftime("%Y-%m-%d")
        if key not in acts_by_date:
            acts_by_date[key] = _a

    completed = 0
    pace_deltas: list[float] = []

    for s in planned:
        act = acts_by_date.get(s.date.strftime("%Y-%m-%d"))
        if not act:
            continue
        completed += 1
        if s.target_pace_min_per_km and act.avg_pace_sec_per_km:
            try:
                parts = s.target_pace_min_per_km.replace("'", ":").split(":")
                target_sec = int(parts[0]) * 60 + int(parts[1])
                pace_deltas.append(act.avg_pace_sec_per_km - target_sec)
            except Exception:
                pass

    total = len(planned)
    completion = completed / total if total else 0
    avg_delta = sum(pace_deltas) / len(pace_deltas) if pace_deltas else 0
    pace_score = max(0.0, 1.0 - abs(avg_delta) / 30)  # -3.3pts per sec/km off target

    score = int(completion * 65 + pace_score * 35)

    if score >= 80:
        label, color = "On Track", "green"
    elif score >= 60:
        label, color = "Slipping", "yellow"
    elif score >= 40:
        label, color = "At Risk", "orange"
    else:
        label, color = "Off Track", "red"

    details = [f"{completed}/{total} sessions done in last 14 days"]
    if pace_deltas:
        sign = "+" if avg_delta > 0 else ""
        details.append(f"Pace vs target: {sign}{avg_delta:.0f}s/km")

    return {"score": score, "label": label, "color": color,
            "details": details, "completed": completed, "total": total}


def generate_coach_note(act: "models.Activity") -> str:
    """Generate a short, honest coach note for an activity. Cached by caller."""
    def _fmt_pace(sec):
        if not sec:
            return "?"
        return f"{int(sec // 60)}:{int(sec % 60):02d}/km"

    dist = f"{act.distance_m / 1000:.1f}km" if act.distance_m else "?"
    dur = f"{int(act.duration_sec // 60)}min" if act.duration_sec else "?"
    pace = _fmt_pace(act.avg_pace_sec_per_km)
    hr_avg = f"{act.avg_hr} bpm" if act.avg_hr else "?"
    hr_max = f"{act.max_hr} bpm" if act.max_hr else "?"
    ele = f"+{act.elevation_gain_m:.0f}m" if act.elevation_gain_m else "?"
    ae = f"{act.aerobic_effect:.1f}/5" if act.aerobic_effect else "?"
    ts = f"{act.training_stress:.0f}" if act.training_stress else "?"

    rd = act.raw_data or {}
    zones_raw = [rd.get(f"hrTimeInZone_{i}", 0) for i in range(1, 6)]
    total_z = sum(zones_raw) or 1
    zones_str = "  ".join(
        f"Z{i+1} {round(z/total_z*100)}%" for i, z in enumerate(zones_raw) if z/total_z > 0.02
    )

    race_line = "\nThis activity is marked as a RACE, not a training run." if act.is_race else ""
    race_instruction = (
        " This was a race — judge it as a performance (pacing execution, effort distribution, result), not as a training stimulus."
        if act.is_race else
        " What did this run specifically build or cost in terms of training adaptation?"
    )

    prompt = f"""Activity: {act.activity_type} — {dist} in {dur} @ {pace} | HR {hr_avg} avg / {hr_max} max | Elevation {ele} | Aerobic effect {ae} | Training stress {ts}
HR zones: {zones_str}{race_line}

Write a 2-sentence coach note.{race_instruction} Be direct, use the numbers, no encouragement, no fluff."""

    client = get_anthropic()
    msg = client.messages.create(
        model="claude-haiku-4-5-20251001",
        max_tokens=120,
        messages=[{"role": "user", "content": prompt}],
    )
    return msg.content[0].text.strip()


def _format_segments_brief(segments: list[dict] | None) -> str:
    if not segments:
        return ""
    parts = []
    for seg in segments:
        bits = []
        dist = seg.get("distance_m")
        if dist:
            bits.append(f"{dist:.0f}m" if dist < 1000 else f"{dist / 1000:.1f}km")
        elif seg.get("duration_min"):
            bits.append(f"{seg['duration_min']}min")
        if seg.get("target_pace"):
            bits.append(f"@ {seg['target_pace']}")
        mult = seg.get("multiplier") or 1
        prefix = f"{mult}x " if mult > 1 else ""
        rec = f" (+{seg['recovery_min']}min recovery between reps)" if seg.get("recovery_min") else ""
        parts.append(f"{prefix}{seg.get('step_type', '')} {' '.join(bits)}{rec}".strip())
    return "; ".join(parts)


def generate_plan_comparison_note(act: "models.Activity", session: "models.PlannedSession") -> str:
    """Generate a short coach comment comparing a planned session to what was actually executed."""
    def _fmt_pace(sec):
        if not sec:
            return "?"
        return f"{int(sec // 60)}:{int(sec % 60):02d}/km"

    target_dist = f"{session.target_distance_km}km" if session.target_distance_km else "?"
    target_dur = f"{session.target_duration_min}min" if session.target_duration_min else "?"
    target_pace = session.target_pace_min_per_km or "?"
    steps_str = _format_segments_brief(session.segments)

    actual_dist = f"{act.distance_m / 1000:.2f}km" if act.distance_m else "?"
    actual_dur = f"{int(act.duration_sec // 60)}min" if act.duration_sec else "?"
    actual_pace = _fmt_pace(act.avg_pace_sec_per_km)
    actual_hr = f"{act.avg_hr} bpm avg / {act.max_hr} bpm max" if act.avg_hr else "?"

    prompt = f"""Planned session: {session.session_type} — target {target_dist} / {target_dur} @ {target_pace}
{f"Workout structure: {steps_str}" if steps_str else ""}
Notes: {session.notes or "none"}

Executed: {actual_dist} in {actual_dur} @ {actual_pace} | HR {actual_hr}

Write a 2-3 sentence coach comment comparing what was planned vs what was actually executed. Be specific and direct about whether the athlete hit the prescribed distance/pace/effort — call out any meaningful gap (ran short/long, too fast/slow, HR too high for the target zone) or confirm it matched. No encouragement, no fluff."""

    client = get_anthropic()
    msg = client.messages.create(
        model="claude-haiku-4-5-20251001",
        max_tokens=150,
        messages=[{"role": "user", "content": prompt}],
    )
    return msg.content[0].text.strip()


def stream_analyze(
    db: Session,
    metric: str,
    summary: str,
    messages: list[dict],
    user_id: int = 0,
) -> Iterator[str]:
    """Streaming metric analysis — supports multi-turn conversation via messages."""
    cutoff = datetime.utcnow() - timedelta(days=28)
    recent = (
        db.query(models.Activity)
        .filter(models.Activity.user_id == user_id, models.Activity.start_time >= cutoff)
        .order_by(models.Activity.start_time.desc())
        .limit(10)
        .all()
    )
    recent_str = "\n".join(_format_activity(a) for a in recent) or "No recent activities."

    label = _METRIC_LABELS.get(metric, metric)
    system = f"""You are a smart running coach helping Victor analyze his {label} data.
Data context (always available): {summary}
Be specific to the numbers. For the initial analysis give 3-5 focused sentences plus one actionable recommendation.
For follow-up questions, be concise and direct.
Respond in the same language the user writes in (French or English).

## Recent Training (last 28 days)
{recent_str}
"""
    # If no history provided, build the opening user message
    if not messages:
        messages = [{"role": "user", "content": f"Analyze my {label} data:\n\n{summary}"}]

    client = get_anthropic()
    with client.messages.stream(
        model="claude-sonnet-4-6",
        max_tokens=768,
        system=system,
        messages=messages,
    ) as stream:
        for text in stream.text_stream:
            yield text
