from sqlalchemy import Boolean, Column, Integer, String, Float, DateTime, Text, ForeignKey, JSON
from sqlalchemy.orm import relationship
from datetime import datetime
from .database import Base

RUNNING_TYPES = frozenset({
    "running", "trail_running", "treadmill_running",
    "track_running", "ultra_run", "virtual_run", "obstacle_run",
})


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True)
    email = Column(String, unique=True, index=True, nullable=False)
    password_hash = Column(String, nullable=False)
    garmin_email = Column(String, nullable=True)
    garmin_password = Column(String, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class Activity(Base):
    __tablename__ = "activities"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    garmin_id = Column(String, index=True)
    name = Column(String)
    activity_type = Column(String)
    start_time = Column(DateTime, index=True)
    duration_sec = Column(Float)
    distance_m = Column(Float)
    avg_hr = Column(Integer)
    max_hr = Column(Integer)
    avg_pace_sec_per_km = Column(Float)
    calories = Column(Integer)
    elevation_gain_m = Column(Float)
    training_stress = Column(Float)
    aerobic_effect = Column(Float)
    raw_data = Column(JSON)
    gps_points = Column(JSON, nullable=True)
    km_splits = Column(JSON, nullable=True)
    coach_note = Column(Text, nullable=True)
    is_favorite = Column(Boolean, default=False, server_default='0', nullable=False)
    is_race = Column(Boolean, default=False, server_default='0', nullable=False)

    chat_messages = relationship("ChatMessage", back_populates="activity", cascade="all, delete-orphan")

    @property
    def hr_zones(self):
        rd = self.raw_data or {}
        zones = [
            rd.get('hrTimeInZone_1') or 0,
            rd.get('hrTimeInZone_2') or 0,
            rd.get('hrTimeInZone_3') or 0,
            rd.get('hrTimeInZone_4') or 0,
            rd.get('hrTimeInZone_5') or 0,
        ]
        return zones if any(z > 0 for z in zones) else None


class Setting(Base):
    __tablename__ = "settings"
    key   = Column(String, primary_key=True)
    value = Column(String)


class Plan(Base):
    __tablename__ = "plans"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    name = Column(String, nullable=False)
    pace_zones = Column(JSON, nullable=True)


class PlannedSession(Base):
    __tablename__ = "planned_sessions"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    date = Column(DateTime, index=True)
    session_type = Column(String)
    target_distance_km = Column(Float, nullable=True)
    target_duration_min = Column(Float, nullable=True)
    target_pace_min_per_km = Column(String, nullable=True)
    notes = Column(Text, nullable=True)
    plan_name = Column(String, nullable=True)
    block = Column(String, nullable=True)
    segments = Column(JSON, nullable=True)
    activity_id = Column(Integer, ForeignKey("activities.id"), nullable=True)
    garmin_workout_id = Column(String, nullable=True)
    plan_comparison_note = Column(Text, nullable=True)

    linked_activity = relationship("Activity", foreign_keys=[activity_id])


class HrvDay(Base):
    __tablename__ = "hrv_days"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    date = Column(DateTime, index=True)
    weekly_avg = Column(Integer, nullable=True)
    last_night = Column(Integer, nullable=True)
    five_min_high = Column(Integer, nullable=True)
    status = Column(String, nullable=True)
    resting_hr = Column(Integer, nullable=True)


class ChatMessage(Base):
    __tablename__ = "chat_messages"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    activity_id = Column(Integer, ForeignKey("activities.id"), nullable=True)
    session_type = Column(String, default="debrief")
    role = Column(String)
    content = Column(Text)
    created_at = Column(DateTime, default=datetime.utcnow)

    activity = relationship("Activity", back_populates="chat_messages")
