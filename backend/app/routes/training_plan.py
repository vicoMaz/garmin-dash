import json
import re
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session
from datetime import datetime
from typing import Optional
from .. import models, schemas
from ..database import get_db
from ..schemas import PlannedSessionUpdate
from ..ai_client import generate_training_plan_stream, compute_plan_confidence
from ..auth import get_current_user
from ..linking import auto_link_same_day, unlink_if_date_mismatch

router = APIRouter(prefix="/training-plan", tags=["training-plan"])


@router.get("", response_model=list[schemas.PlannedSessionOut])
def list_plan(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    if auto_link_same_day(db, current_user.id):
        db.commit()
    return db.query(models.PlannedSession).filter_by(user_id=current_user.id).order_by(models.PlannedSession.date).all()


@router.get("/confidence")
def plan_confidence(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return compute_plan_confidence(db, user_id=current_user.id)


class GenerateRequest(BaseModel):
    objective: str
    target_date: str
    start_date: Optional[str] = None
    target_time: Optional[str] = None
    sessions_per_week: int = 4
    preferred_days: list[str] = ["Tuesday", "Thursday", "Saturday", "Sunday"]
    max_session_min: Optional[int] = None
    constraints: str = ""
    schedule_btw: str = ""
    replace: bool = True


@router.post("/generate")
def generate_plan(req: GenerateRequest, current_user: models.User = Depends(get_current_user)):
    from ..database import SessionLocal
    user_id = current_user.id

    def stream():
        # Open a dedicated session — the request-scoped db session closes
        # before this generator runs, so we need our own.
        save_db = SessionLocal()
        try:
            buffer = ""
            for chunk in generate_training_plan_stream(
                save_db,
                objective=req.objective,
                target_date=req.target_date,
                start_date=req.start_date,
                target_time=req.target_time or "",
                sessions_per_week=req.sessions_per_week,
                preferred_days=req.preferred_days,
                max_session_min=req.max_session_min,
                constraints=req.constraints,
                schedule_btw=req.schedule_btw,
                user_id=user_id,
            ):
                buffer += chunk
                yield chunk

            # Strip thinking content (\x01...\x02) then parse JSON
            text_only = re.sub(r"\x01[^\x02]*", "", buffer)
            split = text_only.find("\x02")
            plan_text = text_only[split + 1:] if split != -1 else text_only

            # Try fenced block first (```json ... ``` or ``` ... ```)
            match = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", plan_text, re.DOTALL)
            if match:
                raw_json = match.group(1)
            else:
                # Fallback: find the outermost { ... } in the plan text
                start = plan_text.find('{')
                end = plan_text.rfind('}')
                if start == -1 or end == -1 or end <= start:
                    yield "\n\n__STATUS__" + json.dumps({"error": "No JSON found in response"})
                    return
                raw_json = plan_text[start:end + 1]

            try:
                plan = json.loads(raw_json)
            except json.JSONDecodeError:
                # JSON was truncated (token limit). Try json-repair if available,
                # otherwise salvage by truncating at the last complete session object.
                try:
                    from json_repair import repair_json
                    plan = json.loads(repair_json(raw_json))
                except Exception:
                    # Manual salvage: keep everything up to the last complete "}," or "}]"
                    last_complete = max(raw_json.rfind('},'), raw_json.rfind('}]'))
                    if last_complete == -1:
                        yield "\n\n__STATUS__" + json.dumps({"error": "JSON truncated and unrecoverable"})
                        return
                    salvaged = raw_json[:last_complete + 1] + ']}}' if raw_json.rfind('},') > raw_json.rfind('}]') else raw_json[:last_complete + 2] + '}'
                    try:
                        plan = json.loads(salvaged)
                    except Exception:
                        yield "\n\n__STATUS__" + json.dumps({"error": "JSON truncated and unrecoverable"})
                        return

            # Collapse same-pace WU/CD segments on easy/long/recovery runs
            _SIMPLE = {"easy", "long", "recovery"}
            for s in plan.get("sessions", []):
                if s.get("session_type") in _SIMPLE:
                    segs = s.get("segments") or []
                    if len(segs) > 1 and len({seg.get("target_pace") for seg in segs}) == 1:
                        total_dist = sum(seg.get("distance_m") or 0 for seg in segs) or None
                        total_dur  = sum(seg.get("duration_min") or 0 for seg in segs) or None
                        s["segments"] = [{
                            "step_type": s.get("session_type"),
                            "distance_m": total_dist,
                            "duration_min": total_dur,
                            "target_pace": segs[0].get("target_pace"),
                            "multiplier": 1,
                            "recovery_min": None,
                        }]

            plan_name = plan.get("plan_name", "AI Plan")
            pz = plan.get("pace_zones")
            if pz:
                existing = save_db.query(models.Plan).filter_by(name=plan_name, user_id=user_id).first()
                if existing:
                    existing.pace_zones = pz
                else:
                    save_db.add(models.Plan(name=plan_name, pace_zones=pz, user_id=user_id))

            if req.replace:
                save_db.query(models.PlannedSession).filter_by(user_id=user_id).delete()
            saved = 0
            for s in plan.get("sessions", []):
                try:
                    dt = datetime.strptime(s["date"], "%Y-%m-%d")
                    save_db.add(models.PlannedSession(
                        date=dt,
                        session_type=s.get("session_type", "easy"),
                        block=s.get("block"),
                        target_distance_km=s.get("target_distance_km"),
                        target_duration_min=s.get("target_duration_min"),
                        target_pace_min_per_km=s.get("target_pace_min_per_km"),
                        notes=s.get("notes"),
                        segments=s.get("segments"),
                        plan_name=plan_name,
                        user_id=user_id,
                    ))
                    saved += 1
                except Exception:
                    pass
            auto_link_same_day(save_db, user_id)
            save_db.commit()
            yield "\n\n__STATUS__" + json.dumps({"sessions": saved, "plan_name": plan_name})
        except Exception as e:
            save_db.rollback()
            yield "\n\n__STATUS__" + json.dumps({"error": str(e)})
        finally:
            save_db.close()

    return StreamingResponse(stream(), media_type="text/plain")


@router.patch("/{session_id}", response_model=schemas.PlannedSessionOut)
def update_session(session_id: int, body: PlannedSessionUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    s = db.query(models.PlannedSession).filter_by(id=session_id, user_id=current_user.id).first()
    if not s:
        raise HTTPException(404, "Session not found")
    updates = body.model_dump(exclude_none=True)
    for field, value in updates.items():
        setattr(s, field, value)
    if "date" in updates:
        unlink_if_date_mismatch(db, s)
        auto_link_same_day(db, current_user.id)
    db.commit()
    db.refresh(s)
    return s


@router.post("/{session_id}/send-to-watch", response_model=schemas.PlannedSessionOut)
def send_to_watch(session_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    s = db.query(models.PlannedSession).filter_by(id=session_id, user_id=current_user.id).first()
    if not s:
        raise HTTPException(404, "Session not found")

    zones = {}
    if s.plan_name:
        plan = db.query(models.Plan).filter_by(name=s.plan_name, user_id=current_user.id).first()
        if plan and plan.pace_zones:
            zones = plan.pace_zones

    from ..garmin_client import get_client, send_workout_to_watch
    try:
        client = get_client(current_user.id, current_user.garmin_email, current_user.garmin_password)
    except Exception as e:
        raise HTTPException(503, f"Garmin not connected: {e}")

    try:
        result = send_workout_to_watch(client, s, zones)
    except Exception as e:
        raise HTTPException(502, f"Failed to send workout to Garmin: {e}")

    s.garmin_workout_id = result["workout_id"]
    db.commit()
    db.refresh(s)
    return s


@router.put("/{session_id}/link")
def link_activity(session_id: int, body: dict, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Link or unlink an activity to a planned session. Send {activity_id: N} or {activity_id: null}."""
    s = db.query(models.PlannedSession).filter_by(id=session_id, user_id=current_user.id).first()
    if not s:
        raise HTTPException(404, "Session not found")
    s.activity_id = body.get("activity_id")   # None = unlink
    s.plan_comparison_note = None
    db.commit()
    return {"session_id": session_id, "activity_id": s.activity_id}


@router.delete("/{session_id}")
def delete_session(session_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    s = db.query(models.PlannedSession).filter_by(id=session_id, user_id=current_user.id).first()
    if not s:
        raise HTTPException(404, "Session not found")
    db.delete(s)
    db.commit()
    return {"deleted": session_id}


@router.delete("")
def clear_plan(plan_name: str | None = None, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    q = db.query(models.PlannedSession).filter_by(user_id=current_user.id)
    if plan_name:
        q = q.filter_by(plan_name=plan_name)
    deleted = q.delete()
    db.commit()
    return {"deleted": deleted}
