from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from dotenv import load_dotenv

load_dotenv()

from sqlalchemy import text, inspect
from .database import engine, Base
from .routes import activities, sync, training_plan, chat, plans, app_settings, weather_calendar, profile, hrv
from .routes import auth as auth_router

Base.metadata.create_all(bind=engine)

# Safe incremental migrations — run every startup, idempotent
_ps_cols = [c["name"] for c in inspect(engine).get_columns("planned_sessions")]
_act_cols = [c["name"] for c in inspect(engine).get_columns("activities")]
_tables = inspect(engine).get_table_names()

with engine.connect() as _conn:
    # Legacy columns
    if "segments" not in _ps_cols:
        _conn.execute(text("ALTER TABLE planned_sessions ADD COLUMN segments JSON"))
    if "block" not in _ps_cols:
        _conn.execute(text("ALTER TABLE planned_sessions ADD COLUMN block VARCHAR"))
    if "gps_points" not in _act_cols:
        _conn.execute(text("ALTER TABLE activities ADD COLUMN gps_points JSON"))
    if "km_splits" not in _act_cols:
        _conn.execute(text("ALTER TABLE activities ADD COLUMN km_splits JSON"))
    if "coach_note" not in _act_cols:
        _conn.execute(text("ALTER TABLE activities ADD COLUMN coach_note TEXT"))
    if "is_favorite" not in _act_cols:
        _conn.execute(text("ALTER TABLE activities ADD COLUMN is_favorite BOOLEAN NOT NULL DEFAULT 0"))
    if "is_race" not in _act_cols:
        _conn.execute(text("ALTER TABLE activities ADD COLUMN is_race BOOLEAN NOT NULL DEFAULT 0"))
    if "activity_id" not in _ps_cols:
        _conn.execute(text("ALTER TABLE planned_sessions ADD COLUMN activity_id INTEGER REFERENCES activities(id)"))
    if "garmin_workout_id" not in _ps_cols:
        _conn.execute(text("ALTER TABLE planned_sessions ADD COLUMN garmin_workout_id VARCHAR"))
    if "plan_comparison_note" not in _ps_cols:
        _conn.execute(text("ALTER TABLE planned_sessions ADD COLUMN plan_comparison_note TEXT"))

    # Multi-user columns — add user_id to all tables that need it
    if "users" in _tables:
        for tbl, cols_key in [
            ("activities", _act_cols),
            ("planned_sessions", _ps_cols),
        ]:
            if "user_id" not in cols_key:
                _conn.execute(text(f"ALTER TABLE {tbl} ADD COLUMN user_id INTEGER REFERENCES users(id)"))

        _plan_cols = [c["name"] for c in inspect(engine).get_columns("plans")] if "plans" in _tables else []
        if "plans" in _tables and "user_id" not in _plan_cols:
            _conn.execute(text("ALTER TABLE plans ADD COLUMN user_id INTEGER REFERENCES users(id)"))

        _hrv_cols = [c["name"] for c in inspect(engine).get_columns("hrv_days")] if "hrv_days" in _tables else []
        if "hrv_days" in _tables and "user_id" not in _hrv_cols:
            _conn.execute(text("ALTER TABLE hrv_days ADD COLUMN user_id INTEGER REFERENCES users(id)"))
        if "hrv_days" in _tables and "resting_hr" not in _hrv_cols:
            _conn.execute(text("ALTER TABLE hrv_days ADD COLUMN resting_hr INTEGER"))

        _chat_cols = [c["name"] for c in inspect(engine).get_columns("chat_messages")] if "chat_messages" in _tables else []
        if "chat_messages" in _tables and "user_id" not in _chat_cols:
            _conn.execute(text("ALTER TABLE chat_messages ADD COLUMN user_id INTEGER REFERENCES users(id)"))

    # Composite index for per-user activity queries filtered by type and time
    _conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_activities_user_type_time "
        "ON activities (user_id, activity_type, start_time)"
    ))

    _conn.commit()

app = FastAPI(title="Garmin Training Dashboard", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5174", "http://localhost:3000"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth_router.router)
app.include_router(activities.router)
app.include_router(sync.router)
app.include_router(plans.router)
app.include_router(app_settings.router)
app.include_router(weather_calendar.router)
app.include_router(profile.router)
app.include_router(training_plan.router)
app.include_router(chat.router)
app.include_router(hrv.router)


@app.get("/health")
def health():
    return {"status": "ok"}
