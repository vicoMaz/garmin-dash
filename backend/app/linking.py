from datetime import date as _date
from sqlalchemy.orm import Session
from . import models


def auto_link_same_day(db: Session, user_id: int) -> bool:
    """Link any planned session with no linked activity yet to an unclaimed
    run that happened on the same calendar day. Additive only — never
    touches a session that's already linked. Returns True if anything changed
    (caller is responsible for committing).
    """
    sessions = (
        db.query(models.PlannedSession)
        .filter(models.PlannedSession.user_id == user_id, models.PlannedSession.activity_id.is_(None))
        .all()
    )
    if not sessions:
        return False

    activities = (
        db.query(models.Activity)
        .filter(
            models.Activity.user_id == user_id,
            models.Activity.activity_type.in_(models.RUNNING_TYPES),
            models.Activity.start_time.isnot(None),
        )
        .all()
    )
    if not activities:
        return False

    already_linked = {
        aid for (aid,) in db.query(models.PlannedSession.activity_id)
        .filter(models.PlannedSession.user_id == user_id, models.PlannedSession.activity_id.isnot(None))
        .all()
    }
    by_date: dict[_date, list[models.Activity]] = {}
    for a in activities:
        by_date.setdefault(a.start_time.date(), []).append(a)

    changed = False
    for s in sessions:
        match = next((a for a in by_date.get(s.date.date(), []) if a.id not in already_linked), None)
        if match:
            s.activity_id = match.id
            already_linked.add(match.id)
            changed = True
    return changed


def unlink_if_date_mismatch(db: Session, session: models.PlannedSession) -> bool:
    """Unlink a session's activity if it no longer falls on the session's date."""
    if not session.activity_id:
        return False
    act = db.query(models.Activity).filter_by(id=session.activity_id).first()
    if not act or not act.start_time or act.start_time.date() != session.date.date():
        session.activity_id = None
        session.plan_comparison_note = None
        return True
    return False
