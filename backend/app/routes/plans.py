from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from typing import Optional
from pydantic import BaseModel
from .. import models
from ..database import get_db
from ..auth import get_current_user

router = APIRouter(prefix="/plans", tags=["plans"])


class PlanOut(BaseModel):
    name: str
    pace_zones: Optional[dict] = None
    model_config = {"from_attributes": True}


class PlanUpsert(BaseModel):
    pace_zones: Optional[dict] = None


@router.get("", response_model=list[PlanOut])
def list_plans(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    session_names = sorted({
        r[0] for r in db.query(models.PlannedSession.plan_name)
        .filter(models.PlannedSession.user_id == current_user.id)
        .distinct().all() if r[0]
    })
    records = {
        p.name: p
        for p in db.query(models.Plan).filter(
            models.Plan.user_id == current_user.id,
            models.Plan.name.in_(session_names),
        ).all()
    }
    return [PlanOut(name=n, pace_zones=records[n].pace_zones if n in records else None) for n in session_names]


@router.put("/{name}", response_model=PlanOut)
def upsert_plan(name: str, body: PlanUpsert, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    plan = db.query(models.Plan).filter_by(name=name, user_id=current_user.id).first()
    if plan:
        plan.pace_zones = body.pace_zones
    else:
        plan = models.Plan(name=name, pace_zones=body.pace_zones, user_id=current_user.id)
        db.add(plan)
    db.commit()
    db.refresh(plan)
    return plan
