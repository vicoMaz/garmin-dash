from pydantic import BaseModel
from datetime import datetime
from typing import Optional, List


class ActivityOut(BaseModel):
    id: int
    garmin_id: str
    name: str
    activity_type: str
    start_time: datetime
    duration_sec: Optional[float]
    distance_m: Optional[float]
    avg_hr: Optional[int]
    max_hr: Optional[int]
    avg_pace_sec_per_km: Optional[float]
    calories: Optional[int]
    elevation_gain_m: Optional[float]
    training_stress: Optional[float]
    aerobic_effect: Optional[float]
    hr_zones: Optional[List[float]] = None
    is_favorite: bool = False
    is_race: bool = False

    model_config = {"from_attributes": True}


class PlannedSessionOut(BaseModel):
    id: int
    date: datetime
    session_type: str
    target_distance_km: Optional[float]
    target_duration_min: Optional[float]
    target_pace_min_per_km: Optional[str]
    notes: Optional[str]
    plan_name: Optional[str]
    block: Optional[str] = None
    segments: Optional[list] = None
    activity_id: Optional[int] = None
    garmin_workout_id: Optional[str] = None

    model_config = {"from_attributes": True}


class ChatMessageOut(BaseModel):
    id: int
    role: str
    content: str
    created_at: datetime

    model_config = {"from_attributes": True}


class PlannedSessionUpdate(BaseModel):
    date: Optional[datetime] = None
    session_type: Optional[str] = None
    target_distance_km: Optional[float] = None
    target_duration_min: Optional[float] = None
    target_pace_min_per_km: Optional[str] = None
    notes: Optional[str] = None
    block: Optional[str] = None
    segments: Optional[list] = None


class ChatRequest(BaseModel):
    message: str
    activity_id: Optional[int] = None


class TrainingMetrics(BaseModel):
    date: str
    ctl: float
    atl: float
    tsb: float
    training_stress: float


class WeeklySummary(BaseModel):
    week_start: str
    total_distance_km: float
    total_duration_hours: float
    session_count: int
    avg_training_stress: float


class AnalyzeRequest(BaseModel):
    metric: str
    summary: str
    messages: list[dict] = []   # full conversation thread
