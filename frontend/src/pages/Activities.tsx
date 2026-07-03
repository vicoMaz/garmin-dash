import { useRef, useEffect, useState, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { format, parseISO, differenceInCalendarDays } from 'date-fns'
import { CalendarCheck } from 'lucide-react'
import { api, type Activity, type PlannedSession } from '../api/client'

function formatPace(sec: number | null) {
  if (!sec) return '—'
  const min = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return `${min}:${String(s).padStart(2, '0')}/km`
}

function formatDist(m: number | null) {
  if (!m) return '—'
  return `${(m / 1000).toFixed(2)} km`
}

function formatDur(sec: number | null) {
  if (!sec) return '—'
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}

function naturalDate(iso: string) {
  const d = parseISO(iso)
  const diff = differenceInCalendarDays(new Date(), d)
  if (diff === 0) return `Today · ${format(d, 'h:mm a')}`
  if (diff === 1) return `Yesterday · ${format(d, 'h:mm a')}`
  if (diff < 7) return format(d, `EEEE · h:mm a`)
  return format(d, 'MMM d · EEEE')
}

// Global GPS fetch queue — stagger requests to avoid hammering the backend
const _gpsQueue: (() => void)[] = []
let _gpsBusy = false
function enqueueGps(fn: () => void) {
  _gpsQueue.push(fn)
  if (!_gpsBusy) drainGps()
}
function drainGps() {
  const next = _gpsQueue.shift()
  if (!next) { _gpsBusy = false; return }
  _gpsBusy = true
  next()
}

function MiniMap({ activityId, width = 110, height = 65 }: { activityId: number; width?: number; height?: number }) {
  const W = width, H = height
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const obs = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setVisible(true); obs.disconnect() } }, { rootMargin: '300px' })
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  const { data: pts } = useQuery({
    queryKey: ['gps', activityId],
    queryFn: () => new Promise<{ lat: number; lng: number }[]>((resolve, reject) =>
      enqueueGps(() => api.activities.gps(activityId).then(d => { resolve(d); drainGps() }).catch(e => { reject(e); drainGps() }))
    ),
    enabled: visible,
    staleTime: Infinity,
    gcTime: Infinity,
  })

  if (!pts?.length) {
    return <div ref={ref} style={{ width: W, height: H }} className="flex-shrink-0 rounded bg-[#0d1117]" />
  }

  const lats = pts.map(p => p.lat)
  const lngs = pts.map(p => p.lng)
  const minLat = Math.min(...lats), maxLat = Math.max(...lats)
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs)
  const dLat = maxLat - minLat || 0.0001
  const dLng = maxLng - minLng || 0.0001
  const cosLat = Math.cos((minLat + maxLat) / 2 * Math.PI / 180)
  const scaleX = (W - 8) / (dLng * cosLat)
  const scaleY = (H - 8) / dLat
  const scale = Math.min(scaleX, scaleY)
  const offX = (W - dLng * cosLat * scale) / 2
  const offY = (H - dLat * scale) / 2

  const polyPts = pts.map(p => {
    const x = offX + (p.lng - minLng) * cosLat * scale
    const y = H - offY - (p.lat - minLat) * scale
    return `${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')

  return (
    <div ref={ref} style={{ width: W, height: H }} className="flex-shrink-0 rounded bg-[#0d1117] overflow-hidden">
      <svg width={W} height={H}>
        <polyline points={polyPts} fill="none" stroke="#007AC1" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" opacity="0.9" />
      </svg>
    </div>
  )
}

function Cell({ label, value, primary, align = 'left' }: { label: string; value: string; primary?: boolean; align?: 'left' | 'right' }) {
  return (
    <div className={`flex flex-col gap-0.5 ${align === 'right' ? 'text-right' : ''}`}>
      <span className={`text-sm font-semibold tabular-nums ${primary ? 'text-gray-100' : 'text-gray-300'}`}>{value}</span>
      <span className="text-[10px] text-gray-600 uppercase tracking-wider">{label}</span>
    </div>
  )
}

function StarButton({ act }: { act: Activity }) {
  const queryClient = useQueryClient()
  const { mutate, isPending } = useMutation({
    mutationFn: () => api.activities.toggleFavorite(act.id),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ['activities'] })
      const prev = queryClient.getQueryData<Activity[]>(['activities'])
      queryClient.setQueryData<Activity[]>(['activities'], old =>
        old?.map(a => a.id === act.id ? { ...a, is_favorite: !a.is_favorite } : a)
      )
      return { prev }
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(['activities'], ctx.prev)
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['activities'] })
    },
  })

  return (
    <button
      onClick={e => { e.stopPropagation(); mutate() }}
      disabled={isPending}
      className={`flex-shrink-0 p-1 rounded transition-colors ${act.is_favorite ? 'text-yellow-400 hover:text-yellow-300' : 'text-gray-600 hover:text-gray-400'}`}
      title={act.is_favorite ? 'Remove from favorites' : 'Add to favorites'}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill={act.is_favorite ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
      </svg>
    </button>
  )
}

function RaceButton({ act }: { act: Activity }) {
  const queryClient = useQueryClient()
  const { mutate, isPending } = useMutation({
    mutationFn: () => api.activities.toggleRace(act.id),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ['activities'] })
      const prev = queryClient.getQueryData<Activity[]>(['activities'])
      queryClient.setQueryData<Activity[]>(['activities'], old =>
        old?.map(a => a.id === act.id ? { ...a, is_race: !a.is_race } : a)
      )
      return { prev }
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(['activities'], ctx.prev)
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['activities'] })
    },
  })

  return (
    <button
      onClick={e => { e.stopPropagation(); mutate() }}
      disabled={isPending}
      className={`flex-shrink-0 p-1 rounded transition-colors ${act.is_race ? 'text-purple-400 hover:text-purple-300' : 'text-gray-600 hover:text-gray-400'}`}
      title={act.is_race ? 'Unmark as race' : 'Mark as race'}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill={act.is_race ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
        <path d="M4 22V4c0-.55.45-1 1-1h10l-1.5 4L21 8l-6.5 1L16 13H5" />
      </svg>
    </button>
  )
}

// grid: date | name | dist | pace | time | hr | race | star | arrow
const ROW_GRID = 'grid items-center gap-x-4'
const ROW_COLS = { gridTemplateColumns: '148px minmax(0,1fr) 76px 76px 60px 76px 28px 28px 16px' }

function ActivityRow({ act, linkedSession }: { act: Activity; linkedSession?: PlannedSession }) {
  const navigate = useNavigate()
  return (
    <div
      onClick={() => navigate(`/activities/${act.id}`)}
      style={ROW_COLS}
      className={`${ROW_GRID} border-b border-[#30363d] px-3 py-2.5 hover:bg-[#1c2128] cursor-pointer transition-colors group`}
    >
      <span className="text-xs text-gray-500 tabular-nums">{naturalDate(act.start_time)}</span>
      <div className="flex items-center gap-2 min-w-0">
        <span className="text-sm font-medium text-gray-200 truncate group-hover:text-white transition-colors">{act.name}</span>
        {linkedSession && (
          <span
            className="flex-shrink-0 flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium capitalize bg-[#007AC1]/15 text-[#4db8f0] border border-[#007AC1]/30"
            title={`Linked to planned session: ${linkedSession.session_type}${linkedSession.plan_name ? ` — ${linkedSession.plan_name}` : ''}`}
          >
            <CalendarCheck size={10} />
            {linkedSession.session_type}
          </span>
        )}
      </div>
      <Cell label="Distance" value={formatDist(act.distance_m)} primary />
      <Cell label="Pace" value={formatPace(act.avg_pace_sec_per_km)} />
      <Cell label="Time" value={formatDur(act.duration_sec)} />
      <Cell label="Avg HR" value={act.avg_hr ? `${act.avg_hr} bpm` : '—'} />
      <RaceButton act={act} />
      <StarButton act={act} />
      <span className="text-gray-700 group-hover:text-gray-400 transition-colors text-sm">›</span>
    </div>
  )
}

export default function Activities() {
  const [favOnly, setFavOnly] = useState(false)
  const [raceOnly, setRaceOnly] = useState(false)

  const { data: activities = [], isLoading } = useQuery({
    queryKey: ['activities', { favorites: favOnly, races: raceOnly }],
    queryFn: () => api.activities.list({ limit: 200, favorites: favOnly || undefined, races: raceOnly || undefined }),
  })

  const { data: planSessions = [] } = useQuery({
    queryKey: ['plan'],
    queryFn: api.trainingPlan.list,
    staleTime: 60 * 1000,
  })
  const sessionByActivityId = useMemo(() => {
    const m = new Map<number, PlannedSession>()
    for (const s of planSessions) if (s.activity_id != null) m.set(s.activity_id, s)
    return m
  }, [planSessions])

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-gray-100">Activities</h1>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setRaceOnly(v => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
              raceOnly
                ? 'bg-purple-400/15 text-purple-400 border border-purple-400/30'
                : 'bg-[#161b22] text-gray-400 border border-[#30363d] hover:text-gray-200 hover:border-[#484f58]'
            }`}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill={raceOnly ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
              <path d="M4 22V4c0-.55.45-1 1-1h10l-1.5 4L21 8l-6.5 1L16 13H5" />
            </svg>
            Races
          </button>
          <button
            onClick={() => setFavOnly(v => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
              favOnly
                ? 'bg-yellow-400/15 text-yellow-400 border border-yellow-400/30'
                : 'bg-[#161b22] text-gray-400 border border-[#30363d] hover:text-gray-200 hover:border-[#484f58]'
            }`}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill={favOnly ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
            </svg>
            Favorites
          </button>
        </div>
      </div>

      {isLoading && <p className="text-gray-400 text-sm">Loading…</p>}

      {!isLoading && activities.length > 0 && (
        <div className="bg-[#161b22] border border-[#30363d] rounded-lg overflow-hidden">
          {/* header */}
          <div
            style={ROW_COLS}
            className={`${ROW_GRID} px-3 py-2 border-b border-[#30363d] bg-[#0d1117]`}
          >
            <span className="text-[10px] text-gray-600 uppercase tracking-wider">Date</span>
            <span className="text-[10px] text-gray-600 uppercase tracking-wider">Activity</span>
            <span className="text-[10px] text-gray-600 uppercase tracking-wider">Distance</span>
            <span className="text-[10px] text-gray-600 uppercase tracking-wider">Pace</span>
            <span className="text-[10px] text-gray-600 uppercase tracking-wider">Time</span>
            <span className="text-[10px] text-gray-600 uppercase tracking-wider">Avg HR</span>
            <span />
            <span />
            <span />
          </div>
          {activities.map((act: Activity) => (
            <ActivityRow key={act.id} act={act} linkedSession={sessionByActivityId.get(act.id)} />
          ))}
        </div>
      )}

      {!isLoading && activities.length === 0 && (
        <p className="text-gray-500 text-sm text-center py-12">
          {raceOnly ? 'No races marked yet.' : favOnly ? 'No favorite activities yet. Star some runs!' : 'No activities. Sync from Garmin in Settings.'}
        </p>
      )}
    </div>
  )
}
