from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session
from .. import models, schemas
from ..database import get_db
from ..ai_client import stream_chat, stream_analyze
from ..auth import get_current_user

router = APIRouter(prefix="/chat", tags=["chat"])


def _get_history(db: Session, user_id: int, activity_id: int | None, session_type: str, limit: int = 20):
    q = db.query(models.ChatMessage).filter_by(user_id=user_id, session_type=session_type)
    if activity_id is not None:
        q = q.filter_by(activity_id=activity_id)
    else:
        q = q.filter(models.ChatMessage.activity_id.is_(None))
    msgs = list(reversed(q.order_by(models.ChatMessage.created_at.desc()).limit(limit).all()))
    return [{"role": m.role, "content": m.content} for m in msgs]


@router.post("")
def chat(req: schemas.ChatRequest, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    session_type = "debrief" if req.activity_id else "general"
    history = _get_history(db, current_user.id, req.activity_id, session_type)
    history.append({"role": "user", "content": req.message})

    db.add(models.ChatMessage(user_id=current_user.id, activity_id=req.activity_id, session_type=session_type, role="user", content=req.message))
    db.commit()

    collected: list[str] = []

    def generate():
        for chunk in stream_chat(db, history, activity_id=req.activity_id, user_id=current_user.id):
            collected.append(chunk)
            yield chunk
        full = "".join(collected)
        db.add(models.ChatMessage(user_id=current_user.id, activity_id=req.activity_id, session_type=session_type, role="assistant", content=full))
        db.commit()

    return StreamingResponse(generate(), media_type="text/plain")


@router.get("/history")
def get_history(activity_id: int | None = None, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    session_type = "debrief" if activity_id else "general"
    q = db.query(models.ChatMessage).filter_by(user_id=current_user.id, session_type=session_type).order_by(models.ChatMessage.created_at)
    if activity_id is not None:
        q = q.filter_by(activity_id=activity_id)
    else:
        q = q.filter(models.ChatMessage.activity_id.is_(None))
    return [schemas.ChatMessageOut.model_validate(m) for m in q.all()]


@router.post("/analyze")
def analyze_metric(req: schemas.AnalyzeRequest, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    def generate():
        yield from stream_analyze(db, req.metric, req.summary, req.messages, user_id=current_user.id)
    return StreamingResponse(generate(), media_type="text/plain")


@router.delete("/history")
def clear_history(activity_id: int | None = None, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    q = db.query(models.ChatMessage).filter_by(user_id=current_user.id)
    if activity_id is not None:
        q = q.filter_by(activity_id=activity_id)
    deleted = q.delete()
    db.commit()
    return {"deleted": deleted}
