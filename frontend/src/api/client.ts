const BASE = '/api'

function authHeaders(): Record<string, string> {
  const token = localStorage.getItem('garmin_dash_token')
  return token ? { Authorization: `Bearer ${token}` } : {}
}

export interface Activity {
  id: number
  garmin_id: string
  name: string
  activity_type: string
  start_time: string
  duration_sec: number | null
  distance_m: number | null
  avg_hr: number | null
  max_hr: number | null
  avg_pace_sec_per_km: number | null
  calories: number | null
  elevation_gain_m: number | null
  training_stress: number | null
  aerobic_effect: number | null
  hr_zones: number[] | null
  is_favorite: boolean
  is_race: boolean
}

export interface DayMetrics {
  date: string
  ctl: number
  atl: number
  tsb: number
  training_stress: number
}

export interface WeekSummary {
  week_start: string
  total_distance_km: number
  total_duration_hours: number
  session_count: number
  avg_training_stress: number
}

export interface Segment {
  step_type: string
  duration_min: number | null
  distance_m: number | null
  target_pace: string | null
  multiplier: number
  recovery_min: number | null
}

export interface PaceZone {
  min: string
  max: string
  hr_min?: number | null
  hr_max?: number | null
}

export interface PlanMeta {
  name: string
  pace_zones: Record<string, PaceZone> | null
}

export interface PlannedSession {
  id: number
  date: string
  session_type: string
  target_distance_km: number | null
  target_duration_min: number | null
  target_pace_min_per_km: string | null
  notes: string | null
  plan_name: string | null
  block: string | null
  segments: Segment[] | null
  activity_id: number | null
  garmin_workout_id: string | null
}

export interface ChatMessage {
  id: number
  role: 'user' | 'assistant'
  content: string
  created_at: string
}

export interface PerformancePoint {
  date: string
  activity_id: number
  vo2_max: number | null
  lt_bpm: number | null
  lt_pace_sec_km: number | null
}

export interface OfficialLt {
  lt_bpm: number | null
  lt_pace_sec_km: number | null
  raw_speed?: number | null
  error?: string
}

export interface HrvPoint {
  date: string
  weekly_avg: number | null
  last_night: number | null
  five_min_high: number | null
  status: string | null
  resting_hr: number | null
}

export interface HrZoneDistribution {
  weeks: number
  total_hours: number
  zones: { zone: number; seconds: number; pct: number }[]
}

export interface EfficiencyPoint {
  date: string
  activity_id: number
  ef: number
  avg_hr: number
  avg_pace_sec_per_km: number
  is_race: boolean
}

async function get<T>(path: string, params?: Record<string, string | number>): Promise<T> {
  const url = new URL(BASE + path, window.location.origin)
  if (params) Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== null) url.searchParams.set(k, String(v)) })
  const res = await fetch(url, { headers: authHeaders() })
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
  return res.json()
}

async function patch<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(BASE + path, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
  return res.json()
}

async function post<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
  return res.json()
}

async function put<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(BASE + path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
  return res.json()
}

async function del<T>(path: string): Promise<T> {
  const res = await fetch(BASE + path, { method: 'DELETE', headers: authHeaders() })
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
  return res.json()
}

async function drainStream(res: Response, onChunk?: (c: string) => void): Promise<string> {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let full = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    const chunk = decoder.decode(value)
    full += chunk
    onChunk?.(chunk)
  }
  return full
}

export const api = {
  auth: {
    me: () => get<{ id: number; email: string; has_garmin: boolean }>('/auth/me'),
    updateGarminCreds: (garmin_email: string, garmin_password: string) =>
      put<{ status: string }>('/auth/garmin-creds', { garmin_email, garmin_password }),
  },
  activities: {
    list: (params?: { limit?: number; favorites?: boolean; races?: boolean }) =>
      get<Activity[]>('/activities', params as Record<string, string | number>),
    get: (id: number) => get<Activity>(`/activities/${id}`),
    toggleFavorite: (id: number) => patch<Activity>(`/activities/${id}/favorite`, {}),
    toggleRace: (id: number) => patch<Activity>(`/activities/${id}/race`, {}),
    maxHr: () => get<{ max_hr: number | null }>('/activities/max-hr'),
    ltOfficial: () => get<OfficialLt>('/activities/lt-official'),
    metrics: (days = 90) => get<DayMetrics[]>('/activities/metrics', { days }),
    weeklySummary: (weeks = 12) => get<WeekSummary[]>('/activities/weekly-summary', { weeks }),
    performance: (days = 365) => get<PerformancePoint[]>('/activities/performance', { days }),
    calendar: (days = 365) => get<{ date: string; km: number }[]>('/activities/calendar', { days }),
    hrZones: (weeks = 8) => get<HrZoneDistribution>('/activities/hr-zones', { weeks }),
    efficiency: (days = 180) => get<EfficiencyPoint[]>('/activities/efficiency', { days }),
    gps: (id: number) => get<{ lat: number; lng: number }[]>(`/activities/${id}/gps`),
    coachNote: (id: number) => get<{ note: string }>(`/activities/${id}/coach-note`),
    planComparison: (id: number) => get<{ session: PlannedSession | null; note: string | null }>(`/activities/${id}/plan-comparison`),
    splits: (id: number) => get<{
      splits: { km: number; pace_sec: number | null; avg_hr: number | null; avg_cad: number | null; ele_gain: number | null; ele_loss: number | null; partial?: boolean }[];
      elevation: { d: number; e: number | null; hr: number | null; pace: number | null; cad: number | null }[];
    }>(`/activities/${id}/splits`),
  },
  hrv: {
    list: (days = 90) => get<HrvPoint[]>('/hrv', { days }),
    sync: (days = 30) => post<{ synced: number }>('/sync/hrv', { days }),
  },
  sync: {
    run: (days = 30) => post<{ synced: number; created: number; updated: number }>(`/sync?days=${days}`),
    authStatus: () => get<{ status: string; label: string; expires_at?: number }>('/sync/auth-status'),
    browserAuth: () => post<{ status: string; output: string }>('/sync/browser-auth'),
  },
  profile: {
    get: () => get<{ age: number | null; weight_kg: number | null; height_cm: number | null; prs: { distance: string; time: string; date: string | null }[] }>('/profile'),
    autofill: () => get<{ age: number | null; weight_kg: number | null; height_cm: number | null; prs: { distance: string; time: string; date: string | null }[] }>('/profile/autofill'),
    detectPrs: () => get<{ age: number | null; weight_kg: number | null; height_cm: number | null; prs: { distance: string; time: string; date: string | null }[] }>('/profile/detect-prs'),
    update: (body: { age?: number | null; weight_kg?: number | null; height_cm?: number | null; prs?: { distance: string; time: string; date: string | null }[] }) =>
      put('/profile', body),
  },
  appSettings: {
    get: () => get<{ weather_city: string }>('/app-settings'),
    update: (body: { weather_city?: string }) =>
      put<{ weather_city: string }>('/app-settings', body),
  },
  weatherCalendar: {
    get: () => get<Record<string, { temp_8am: number | null; will_rain: boolean }>>('/weather-calendar'),
  },
  plans: {
    list: () => get<PlanMeta[]>('/plans'),
    upsert: (name: string, pace_zones: Record<string, PaceZone> | null) =>
      put<PlanMeta>(`/plans/${encodeURIComponent(name)}`, { pace_zones }),
  },
  trainingPlan: {
    list: () => get<PlannedSession[]>('/training-plan'),
    patch: (id: number, body: Partial<Omit<PlannedSession, 'id' | 'plan_name'>>) =>
      patch<PlannedSession>(`/training-plan/${id}`, body),
    linkActivity: (sessionId: number, activityId: number | null) =>
      put<{ session_id: number; activity_id: number | null }>(`/training-plan/${sessionId}/link`, { activity_id: activityId }),
    deleteOne: (id: number) => del<{ deleted: number }>(`/training-plan/${id}`),
    sendToWatch: (id: number) => post<PlannedSession>(`/training-plan/${id}/send-to-watch`),
    clear: () => del<{ deleted: number }>('/training-plan'),
    deleteByPlan: (plan_name: string) => del<{ deleted: number }>(`/training-plan?plan_name=${encodeURIComponent(plan_name)}`),
    confidence: () => get<{ score: number | null; label: string; color: string; details: string[]; completed: number; total: number }>('/training-plan/confidence'),
    generate: (body: {
      objective: string; target_date: string; start_date?: string; target_time?: string;
      sessions_per_week: number; preferred_days: string[];
      max_session_min?: number; constraints: string; schedule_btw?: string; replace: boolean;
    }) => fetch(`${BASE}/training-plan/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(body),
    }),
  },
  chat: {
    history: (activity_id?: number) =>
      get<ChatMessage[]>('/chat/history', activity_id !== undefined ? { activity_id } : {}),
    send: async (message: string, activity_id?: number, onChunk?: (c: string) => void): Promise<string> => {
      const res = await fetch(`${BASE}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ message, activity_id }),
      })
      if (!res.ok) throw new Error(`${res.status}`)
      return drainStream(res, onChunk)
    },
    analyze: async (
      metric: string,
      summary: string,
      messages: { role: string; content: string }[] = [],
      onChunk?: (c: string) => void,
    ): Promise<string> => {
      const res = await fetch(`${BASE}/chat/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ metric, summary, messages }),
      })
      if (!res.ok) throw new Error(`${res.status}`)
      return drainStream(res, onChunk)
    },
  },
}
