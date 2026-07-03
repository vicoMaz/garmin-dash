import { useState, useMemo, useEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useParams, useNavigate } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { format, parseISO } from 'date-fns'
import { ArrowLeft, MessageSquare, Maximize2, Minimize2, RotateCcw, Trophy, Sparkles } from 'lucide-react'
import {
  ComposedChart, Area, Line, ReferenceArea, ReferenceLine,
  XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, Cell,
  PieChart, Pie, Legend,
  ScatterChart, Scatter, ZAxis,
} from 'recharts'
import { MapContainer, TileLayer, Polyline, CircleMarker, useMap } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import { api, type Activity, type Segment, type PaceZone } from '../api/client'

// ─── Formatters ────────────────────────────────────────────────────────────────

function fmtPace(sec: number | null | undefined) {
  if (!sec) return '—'
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}
function fmtPaceFull(sec: number | null) {
  if (!sec) return '—'
  return `${fmtPace(sec)}/km`
}
function fmtDist(m: number | null) {
  if (!m) return '—'
  return `${(m / 1000).toFixed(2)} km`
}
function fmtDur(sec: number | null) {
  if (!sec) return '—'
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = Math.round(sec % 60)
  return h > 0 ? `${h}h ${m}m` : `${m}m ${s}s`
}

// ─── Route map ─────────────────────────────────────────────────────────────────

function FitBounds({ pts }: { pts: [number, number][] }) {
  const map = useMap()
  useEffect(() => {
    if (pts.length) map.fitBounds(pts, { padding: [16, 16] })
  }, [pts, map])
  return null
}

function RouteMap({ pts }: { pts: { lat: number; lng: number }[] | undefined }) {
  if (!pts?.length) {
    return (
      <div className="h-48 bg-[#0d1117] rounded-lg flex items-center justify-center text-gray-600 text-sm">
        Loading route…
      </div>
    )
  }

  const positions: [number, number][] = pts.map(p => [p.lat, p.lng])
  const start = positions[0]
  const end = positions[positions.length - 1]

  return (
    <div className="rounded-lg overflow-hidden" style={{ height: 220, isolation: 'isolate' }}>
      <MapContainer
        center={start}
        zoom={13}
        style={{ height: '100%', width: '100%', background: '#0d1117' }}
        zoomControl={false}
        attributionControl={false}
      >
        <TileLayer
          url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
          attribution='&copy; <a href="https://carto.com/">CARTO</a>'
        />
        <FitBounds pts={positions} />
        <Polyline positions={positions} color="#007AC1" weight={3} opacity={0.9} />
        <CircleMarker center={start} radius={5} color="#22c55e" fillColor="#22c55e" fillOpacity={1} weight={2} />
        <CircleMarker center={end} radius={5} color="#ef4444" fillColor="#ef4444" fillOpacity={1} weight={2} />
      </MapContainer>
    </div>
  )
}

// ─── Stat card ─────────────────────────────────────────────────────────────────

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-[#161b22] border border-[#30363d] rounded-lg px-4 py-3">
      <div className="text-[10px] text-gray-500 uppercase tracking-wide">{label}</div>
      <div className="text-lg font-semibold text-gray-100 mt-0.5">{value}</div>
    </div>
  )
}

// ─── Section header ─────────────────────────────────────────────────────────────

function SectionHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="flex items-baseline gap-2 pt-2">
      <h2 className="text-[11px] font-semibold text-gray-500 uppercase tracking-widest whitespace-nowrap">{title}</h2>
      {subtitle && <span className="text-[11px] text-gray-700 whitespace-nowrap">· {subtitle}</span>}
      <div className="flex-1 h-px bg-[#30363d]" />
    </div>
  )
}

// ─── Race toggle ────────────────────────────────────────────────────────────────

function RaceButton({ act }: { act: Activity }) {
  const queryClient = useQueryClient()
  const { mutate, isPending } = useMutation({
    mutationFn: () => api.activities.toggleRace(act.id),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ['activity', act.id] })
      const prev = queryClient.getQueryData<Activity>(['activity', act.id])
      queryClient.setQueryData<Activity>(['activity', act.id], old =>
        old ? { ...old, is_race: !old.is_race } : old
      )
      return { prev }
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(['activity', act.id], ctx.prev)
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['activity', act.id] })
      queryClient.invalidateQueries({ queryKey: ['activities'] })
    },
  })

  return (
    <button
      onClick={() => mutate()}
      disabled={isPending}
      className={`flex items-center gap-1.5 px-3 py-2 text-sm rounded-md border transition-colors flex-shrink-0 ${
        act.is_race
          ? 'bg-yellow-400/15 text-yellow-400 border-yellow-400/30'
          : 'bg-transparent text-gray-400 border-[#30363d] hover:text-gray-200 hover:border-[#484f58]'
      }`}
      title={act.is_race ? 'Unmark as race' : 'Mark as race'}
    >
      <Trophy size={14} />
      {act.is_race ? 'Race' : 'Mark as race'}
    </button>
  )
}

// ─── Toggle button ──────────────────────────────────────────────────────────────

function ToggleBtn({ active, color, onClick, children }: {
  active: boolean; color: string; onClick: () => void; children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      className="px-2.5 py-1 rounded text-[11px] font-medium transition-all border"
      style={active
        ? { backgroundColor: `${color}22`, borderColor: `${color}88`, color }
        : { backgroundColor: 'transparent', borderColor: '#30363d', color: '#6b7280' }
      }
    >
      {children}
    </button>
  )
}

// ─── Combined chart tooltip ─────────────────────────────────────────────────────

function MultiTooltip({ active, payload, label, showEle, showHr, showPace }: any) {
  if (!active || !payload?.length) return null
  const v: Record<string, any> = {}
  payload.forEach((p: any) => { v[p.dataKey] = p.value })
  return (
    <div className="bg-[#161b22] border border-[#30363d] rounded px-3 py-2 text-xs space-y-1">
      <div className="text-gray-400 mb-1">{Number(label).toFixed(1)} km</div>
      {showEle && v.ele != null && <div style={{ color: '#007AC1' }}>↑ {v.ele.toFixed(0)} m</div>}
      {showHr && v.hr != null && <div style={{ color: '#ef4444' }}>HR {v.hr} bpm</div>}
      {showPace && v.pace != null && <div style={{ color: '#f59e0b' }}>{fmtPaceFull(v.pace)}</div>}
    </div>
  )
}

function niceTicks(lo: number, hi: number): number[] {
  const range = hi - lo
  const step = range < 0.5 ? 0.05 : range < 1.5 ? 0.1 : range < 3 ? 0.25 : range < 6 ? 0.5 : 1
  const start = Math.ceil(lo / step) * step
  const ticks: number[] = []
  for (let t = start; t <= hi + step * 0.001; t += step) {
    ticks.push(Math.round(t * 10000) / 10000)
  }
  return ticks
}

// ─── Shared zoom hook — scroll to zoom · drag to pan ───────────────────────────

function useZoom() {
  const [expanded, setExpanded] = useState(false)
  const [domain, setDomain] = useState<[number, number] | null>(null)
  const [panning, setPanning] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const panStart = useRef<{ x: number; domain: [number, number] } | null>(null)
  const cfg = useRef({ ml: 0, mr: 0, reversed: false })
  const fullRange = useRef<[number, number]>([0, 1])
  const domainRef = useRef(domain)
  domainRef.current = domain

  function setup(ml: number, mr: number, fullMin: number, fullMax: number, reversed = false) {
    fullRange.current = [fullMin, fullMax]
    cfg.current = { ml, mr, reversed }
  }

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    function onWheel(e: WheelEvent) {
      e.preventDefault()
      const rect = el!.getBoundingClientRect()
      const { ml, mr, reversed } = cfg.current
      const plotW = rect.width - ml - mr
      if (plotW <= 0) return
      const [fullMin, fullMax] = fullRange.current
      const cur = domainRef.current ?? ([fullMin, fullMax] as [number, number])
      const dw = cur[1] - cur[0]
      const fullW = fullMax - fullMin
      const factor = e.deltaY > 0 ? 1.2 : 1 / 1.2
      const newW = Math.max(fullW * 0.05, Math.min(fullW, dw * factor))
      const mouseX = e.clientX - rect.left - ml
      const frac = reversed
        ? 1 - Math.max(0, Math.min(1, mouseX / plotW))
        : Math.max(0, Math.min(1, mouseX / plotW))
      const mouseVal = cur[0] + frac * dw
      let lo = mouseVal - frac * newW
      let hi = mouseVal + (1 - frac) * newW
      if (lo < fullMin) { lo = fullMin; hi = fullMin + newW }
      if (hi > fullMax) { hi = fullMax; lo = fullMax - newW }
      setDomain(newW >= fullW * 0.99 ? null : [lo, hi])
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const handlers = {
    onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
      e.currentTarget.setPointerCapture(e.pointerId)
      const [fullMin, fullMax] = fullRange.current
      const cur = domainRef.current ?? ([fullMin, fullMax] as [number, number])
      panStart.current = { x: e.clientX, domain: [cur[0], cur[1]] }
      setPanning(true)
    },
    onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
      if (!panStart.current) return
      const el = containerRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const { ml, mr, reversed } = cfg.current
      const plotW = rect.width - ml - mr
      if (plotW <= 0 || Math.abs(e.clientX - panStart.current.x) < 2) return
      const dw = panStart.current.domain[1] - panStart.current.domain[0]
      const sign = reversed ? 1 : -1
      const shift = sign * ((e.clientX - panStart.current.x) / plotW) * dw
      const [fullMin, fullMax] = fullRange.current
      let lo = panStart.current.domain[0] + shift
      let hi = panStart.current.domain[1] + shift
      if (lo < fullMin) { lo = fullMin; hi = fullMin + dw }
      if (hi > fullMax) { hi = fullMax; lo = fullMax - dw }
      setDomain([lo, hi])
    },
    onPointerUp() {
      panStart.current = null
      setPanning(false)
    },
  }

  return {
    expanded, setExpanded,
    domain, isZoomed: domain != null, reset: () => setDomain(null),
    containerRef, handlers, setup,
    panning,
  }
}

function FullscreenWrap({ expanded, setExpanded, children }: {
  expanded: boolean
  setExpanded: (v: boolean) => void
  children: React.ReactNode
}) {
  useEffect(() => {
    if (!expanded) return
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') setExpanded(false) }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [expanded, setExpanded])

  if (!expanded) return <>{children}</>

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-6"
      onClick={() => setExpanded(false)}
    >
      <div className="w-full h-full max-w-7xl" onClick={e => e.stopPropagation()}>
        {children}
      </div>
    </div>,
    document.body
  )
}

function ZoomHeader({ title, right, isZoomed, reset, expanded, setExpanded }: {
  title: React.ReactNode
  right?: React.ReactNode
  isZoomed: boolean
  reset: () => void
  expanded: boolean
  setExpanded: (v: boolean) => void
}) {
  return (
    <div className="flex items-center justify-between mb-2 flex-shrink-0">
      <div className="flex items-center gap-2">
        {typeof title === 'string'
          ? <h3 className="text-xs text-gray-400 uppercase tracking-wide">{title}</h3>
          : title}
        {isZoomed && (
          <button onClick={reset} className="flex items-center gap-1 text-[10px] text-gray-500 hover:text-gray-300 border border-[#30363d] rounded px-1.5 py-0.5 transition-colors">
            <RotateCcw size={9} /> reset
          </button>
        )}
      </div>
      <div className="flex items-center gap-1">
        {right}
        <button onClick={() => setExpanded(!expanded)} className="text-gray-500 hover:text-gray-300 transition-colors p-1">
          {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      </div>
    </div>
  )
}

// ─── Target vs actual (linked planned session) ─────────────────────────────────

function paceStrToSec(p: string): number | null {
  const parts = p.split(':').map(Number)
  if (!parts.length || parts.some(Number.isNaN)) return null
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return null
}

type ZoneRange = { paceLo: number; paceHi: number; hrLo: number | null; hrHi: number | null }

function resolveZoneRange(
  paceValue: string | null | undefined,
  zones: Record<string, PaceZone> | null | undefined,
  fallbackKey: string | null
): ZoneRange | null {
  const z = zones || {}
  let zone: PaceZone | undefined
  if (paceValue && z[paceValue]) zone = z[paceValue]
  else if (!paceValue && fallbackKey && z[fallbackKey]) zone = z[fallbackKey]

  if (zone) {
    const lo = paceStrToSec(zone.min), hi = paceStrToSec(zone.max)
    if (lo == null || hi == null) return null
    return {
      paceLo: Math.min(lo, hi), paceHi: Math.max(lo, hi),
      hrLo: zone.hr_min ?? null, hrHi: zone.hr_max ?? null,
    }
  }
  if (paceValue && paceValue.includes(':')) {
    const sec = paceStrToSec(paceValue)
    if (sec == null) return null
    return { paceLo: sec, paceHi: sec, hrLo: null, hrHi: null }
  }
  return null
}

type TargetStep = { startKm: number; endKm: number; label: string; range: ZoneRange }

/** Flatten a planned session's workout steps into a sequence of km ranges with
 * target pace/HR, for overlaying against the actual per-km track. Duration-based
 * steps (e.g. "10 min @ tempo") are projected to distance using their target
 * pace's midpoint, since that's the best estimate available after the fact. */
function buildTargetSteps(
  segments: Segment[] | null,
  sessionType: string,
  fallbackPaceValue: string | null,
  fallbackDistanceKm: number | null,
  fallbackDurationMin: number | null,
  zones: Record<string, PaceZone> | null
): { steps: TargetStep[]; totalKm: number; totalSec: number } {
  const segs: Segment[] = segments && segments.length > 0 ? segments : [{
    step_type: sessionType,
    distance_m: fallbackDistanceKm ? fallbackDistanceKm * 1000 : null,
    duration_min: fallbackDurationMin,
    target_pace: fallbackPaceValue,
    multiplier: 1,
    recovery_min: null,
  }]

  const easyZone = (zones || {})['easy']
  const easyMid = easyZone ? (() => {
    const lo = paceStrToSec(easyZone.min), hi = paceStrToSec(easyZone.max)
    return lo != null && hi != null ? (lo + hi) / 2 : null
  })() : null
  const projectionPace = easyMid ?? 390 // ~6:30/km fallback for un-zoned recovery jogs

  const steps: TargetStep[] = []
  let cursorKm = 0
  let cursorSec = 0
  for (const seg of segs) {
    const mult = seg.multiplier && seg.multiplier > 1 ? seg.multiplier : 1
    const workRange = resolveZoneRange(seg.target_pace, zones, sessionType)
    const recRange = seg.recovery_min ? resolveZoneRange(null, zones, 'recovery') : null

    for (let rep = 0; rep < mult; rep++) {
      let sizeKm: number | null = null
      const projPace = workRange ? (workRange.paceLo + workRange.paceHi) / 2 : projectionPace
      if (seg.distance_m) sizeKm = seg.distance_m / 1000
      else if (seg.duration_min) sizeKm = projPace > 0 ? (seg.duration_min * 60) / projPace : null
      if (sizeKm && sizeKm > 0) {
        if (workRange) steps.push({ startKm: cursorKm, endKm: cursorKm + sizeKm, label: seg.step_type, range: workRange })
        cursorKm += sizeKm
        cursorSec += sizeKm * projPace
      }

      if (seg.recovery_min && rep < mult - 1) {
        const recProjPace = recRange ? (recRange.paceLo + recRange.paceHi) / 2 : projectionPace
        const recKm = recProjPace > 0 ? (seg.recovery_min * 60) / recProjPace : null
        if (recKm && recKm > 0) {
          if (recRange) steps.push({ startKm: cursorKm, endKm: cursorKm + recKm, label: 'recovery', range: recRange })
          cursorKm += recKm
          cursorSec += seg.recovery_min * 60
        }
      }
    }
  }
  return { steps, totalKm: cursorKm, totalSec: cursorSec }
}

function TargetVsActualChart({
  metric, unit, color, steps, data, maxDist,
}: {
  metric: 'pace' | 'hr'
  unit: string
  color: string
  steps: TargetStep[]
  data: { d: number; value: number | null }[]
  maxDist: number
}) {
  const bands = steps
    .map(s => ({ ...s, lo: metric === 'pace' ? s.range.paceLo : s.range.hrLo, hi: metric === 'pace' ? s.range.paceHi : s.range.hrHi }))
    .filter(s => s.lo != null && s.hi != null && s.startKm < maxDist)

  if (bands.length === 0) return null

  const actualValues = data.map(d => d.value).filter((v): v is number => v != null)
  const bandLos = bands.map(b => b.lo as number)
  const bandHis = bands.map(b => b.hi as number)
  const allValues = [...actualValues, ...bandLos, ...bandHis]
  if (allValues.length === 0) return null
  const pad = metric === 'pace' ? 10 : 5
  const yMin = Math.min(...allValues) - pad
  const yMax = Math.max(...allValues) + pad
  const ticks = niceTicks(0, maxDist)

  return (
    <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4" style={{ height: 180 }}>
      <div className="flex items-center justify-between mb-1">
        <h3 className="text-xs text-gray-400 uppercase tracking-wide">{metric === 'pace' ? 'Target vs Actual Pace' : 'Target vs Actual HR'}</h3>
        <div className="flex items-center gap-3 text-[10px] text-gray-500">
          <span className="flex items-center gap-1">
            <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: color, opacity: 0.25, border: `1px dashed ${color}` }} />
            Target
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block w-2.5 h-0.5" style={{ backgroundColor: color }} />
            Actual
          </span>
        </div>
      </div>
      <ResponsiveContainer width="100%" height={130}>
        <ComposedChart data={data} margin={{ top: 4, right: 8, left: 4, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#30363d" vertical={false} />
          <XAxis dataKey="d" type="number" domain={[0, maxDist]} allowDataOverflow ticks={ticks} tick={{ fill: '#6b7280', fontSize: 10 }} tickFormatter={v => `${+Number(v).toFixed(1)}km`} />
          <YAxis
            reversed={metric === 'pace'}
            domain={[yMin, yMax]}
            tick={{ fill: '#6b7280', fontSize: 10 }}
            width={38}
            tickFormatter={v => metric === 'pace' ? fmtPace(v) : `${Math.round(v)}`}
          />
          <Tooltip
            formatter={(v: any) => [metric === 'pace' ? `${fmtPace(v)}/km` : `${Math.round(v)} bpm`, 'Actual']}
            labelFormatter={(l: any) => `${Number(l).toFixed(2)} km`}
            contentStyle={{ background: '#161b22', border: '1px solid #30363d', borderRadius: 6, fontSize: 11 }}
          />
          {bands.map((b, i) => (
            <ReferenceArea key={i} x1={b.startKm} x2={Math.min(b.endKm, maxDist)} y1={b.lo!} y2={b.hi!}
              fill={color} fillOpacity={0.18} stroke={color} strokeOpacity={0.35} strokeDasharray="2 3" />
          ))}
          <Line type="monotone" dataKey="value" stroke={color} strokeWidth={2} dot={false} activeDot={{ r: 3, fill: color }} connectNulls isAnimationActive={false} unit={unit} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  )
}

// ─── Session vs executed sidebar ────────────────────────────────────────────────

function CompareRow({ label, target, actual }: { label: string; target: string; actual: string }) {
  return (
    <tr className="border-t border-[#30363d]/50">
      <td className="py-1.5 text-gray-500">{label}</td>
      <td className="py-1.5 text-right text-gray-300">{target}</td>
      <td className="py-1.5 text-right text-gray-100 font-medium">{actual}</td>
    </tr>
  )
}

function PlanComparisonSidebar({ activityId, act, paceSeries, hrSeries, maxDist }: {
  activityId: number
  act: Activity | undefined
  paceSeries: { d: number; value: number | null }[]
  hrSeries: { d: number; value: number | null }[]
  maxDist: number
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['plan-comparison', activityId],
    queryFn: () => api.activities.planComparison(activityId),
    staleTime: 60 * 1000,
  })
  const { data: plansMeta = [] } = useQuery({
    queryKey: ['plans'],
    queryFn: api.plans.list,
    staleTime: 60 * 1000,
  })

  const session = data?.session ?? null
  const zones = session?.plan_name ? plansMeta.find(p => p.name === session.plan_name)?.pace_zones ?? null : null

  const targetProfile = useMemo(() => {
    if (!session) return null
    return buildTargetSteps(
      session.segments, session.session_type, session.target_pace_min_per_km,
      session.target_distance_km, session.target_duration_min, zones
    )
  }, [session, zones])

  if (!isLoading && !session) return null

  const targetKm = session?.target_distance_km ?? targetProfile?.totalKm ?? null
  const targetSec = session?.target_duration_min ? session.target_duration_min * 60 : targetProfile?.totalSec ?? null
  const targetPaceRange = session ? resolveZoneRange(session.target_pace_min_per_km, zones, session.session_type) : null

  const actualKm = act?.distance_m ? act.distance_m / 1000 : null
  const actualSec = act?.duration_sec ?? null
  const actualPace = act?.avg_pace_sec_per_km ?? null
  const actualHr = act?.avg_hr ?? null

  return (
    <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4 space-y-4">
      <div>
        <h3 className="text-xs text-gray-400 uppercase tracking-wide mb-1">Session vs Executed</h3>
        {session && (
          <p className="text-sm font-medium text-gray-200 capitalize">
            {session.session_type}
            {session.block && <span className="text-gray-500 font-normal"> · {session.block}</span>}
          </p>
        )}
      </div>

      {isLoading ? (
        <p className="text-xs text-gray-600">Loading…</p>
      ) : (
        <>
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[10px] text-gray-500 uppercase">
                <th className="text-left font-normal pb-1.5" />
                <th className="text-right font-normal pb-1.5">Target</th>
                <th className="text-right font-normal pb-1.5">Actual</th>
              </tr>
            </thead>
            <tbody>
              <CompareRow label="Distance"
                target={targetKm ? `${targetKm.toFixed(1)}km` : '—'}
                actual={actualKm ? `${actualKm.toFixed(2)}km` : '—'} />
              <CompareRow label="Duration"
                target={targetSec ? fmtDur(targetSec) : '—'}
                actual={actualSec ? fmtDur(actualSec) : '—'} />
              <CompareRow label="Pace"
                target={targetPaceRange ? (targetPaceRange.paceLo === targetPaceRange.paceHi
                  ? `${fmtPace(targetPaceRange.paceLo)}/km`
                  : `${fmtPace(targetPaceRange.paceLo)}–${fmtPace(targetPaceRange.paceHi)}/km`) : '—'}
                actual={actualPace ? `${fmtPace(actualPace)}/km` : '—'} />
              <CompareRow label="HR"
                target={targetPaceRange?.hrLo != null ? `${targetPaceRange.hrLo}–${targetPaceRange.hrHi} bpm` : '—'}
                actual={actualHr ? `${actualHr} bpm` : '—'} />
            </tbody>
          </table>

          {session?.notes && (
            <p className="text-xs text-gray-500 italic border-t border-[#30363d]/50 pt-3">{session.notes}</p>
          )}

          {targetProfile && targetProfile.steps.length > 0 && (
            <div className="space-y-3 border-t border-[#30363d]/50 pt-3">
              <TargetVsActualChart metric="pace" unit="/km" color="#f59e0b" steps={targetProfile.steps} data={paceSeries} maxDist={maxDist} />
              <TargetVsActualChart metric="hr" unit="bpm" color="#ef4444" steps={targetProfile.steps} data={hrSeries} maxDist={maxDist} />
            </div>
          )}

          <div className="pt-3 border-t border-[#30363d]">
            <div className="flex items-center gap-1.5 mb-1.5 text-[10px] text-gray-500 uppercase tracking-wide">
              <Sparkles size={11} className="text-[#007AC1]" /> Coach comment
            </div>
            {isError ? (
              <p className="text-xs text-gray-600 italic">Coach comment unavailable.</p>
            ) : data?.note ? (
              <p className="text-sm text-gray-300 leading-relaxed">{data.note}</p>
            ) : (
              <p className="text-xs text-gray-600 italic">Generating…</p>
            )}
          </div>
        </>
      )}
    </div>
  )
}

// ─── Combined elevation / HR / pace chart ──────────────────────────────────────

function CombinedChart({ splits, elevation }: { splits: any[]; elevation: any[] }) {
  const [showEle, setShowEle] = useState(true)
  const [showHr, setShowHr] = useState(true)
  const [showPace, setShowPace] = useState(true)
  const zoom = useZoom()

  const chartData = useMemo(() => {
    if (elevation.length > 0) {
      const hasTrackHR = elevation.some((pt: any) => pt.hr != null)
      const hasTrackPace = elevation.some((pt: any) => pt.pace != null)
      return elevation.map((pt: any) => {
        const splitIdx = Math.max(0, Math.min(Math.floor(pt.d), splits.length - 1))
        const s = splits[splitIdx]
        return {
          d: pt.d,
          ele: pt.e ?? null,
          hr: hasTrackHR ? (pt.hr ?? null) : (s?.avg_hr ?? null),
          pace: hasTrackPace ? (pt.pace ?? null) : (s?.pace_sec ?? null),
        }
      })
    }
    return splits.map((s: any) => ({ d: s.km, ele: null, hr: s.avg_hr ?? null, pace: s.pace_sec ?? null }))
  }, [elevation, splits])

  const maxDist = elevation.length > 0
    ? elevation[elevation.length - 1].d
    : splits.length > 0 ? splits[splits.length - 1].km : 0
  const xDomain = zoom.domain ?? ([0, maxDist] as [number, number])
  const kmTicks = niceTicks(xDomain[0], xDomain[1])
  const ml = showEle ? 48 : 8, mr = showHr ? 48 : 8
  zoom.setup(ml, mr, 0, maxDist)

  const height = zoom.expanded ? 'calc(100vh - 140px)' : 160

  return (
    <FullscreenWrap expanded={zoom.expanded} setExpanded={zoom.setExpanded}>
    <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4 h-full flex flex-col">
      <ZoomHeader
        title={
          <div className="flex gap-2">
            <ToggleBtn active={showEle} color="#007AC1" onClick={() => setShowEle(v => !v)}>Elevation</ToggleBtn>
            <ToggleBtn active={showHr} color="#ef4444" onClick={() => setShowHr(v => !v)}>HR</ToggleBtn>
            <ToggleBtn active={showPace} color="#f59e0b" onClick={() => setShowPace(v => !v)}>Pace</ToggleBtn>
          </div>
        }
        isZoomed={zoom.isZoomed} reset={zoom.reset} expanded={zoom.expanded} setExpanded={zoom.setExpanded}
      />
      <div ref={zoom.containerRef} className="flex-1 min-h-0" style={{ position: 'relative', cursor: zoom.panning ? 'grabbing' : 'grab', userSelect: 'none' }} {...zoom.handlers}>
        <ResponsiveContainer width="100%" height={zoom.expanded ? '100%' : height}>
          <ComposedChart data={chartData} margin={{ top: 4, right: mr, left: ml, bottom: 0 }}>
            <defs>
              <linearGradient id="eleGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#007AC1" stopOpacity={0.25} />
                <stop offset="95%" stopColor="#007AC1" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="#30363d" vertical={false} />
            <XAxis dataKey="d" type="number" domain={xDomain} allowDataOverflow ticks={kmTicks} tick={{ fill: '#6b7280', fontSize: 10 }} tickFormatter={v => `${+Number(v).toFixed(2)}km`} />
            <YAxis yAxisId="ele" orientation="left" hide={!showEle} tick={{ fill: '#007AC1', fontSize: 10 }} width={showEle ? 48 : 0} tickFormatter={v => `${v}m`} domain={['auto', 'auto']} />
            <YAxis yAxisId="hr" orientation="right" hide={!showHr} tick={{ fill: '#ef4444', fontSize: 10 }} width={showHr ? 40 : 0} domain={['dataMin - 5', 'dataMax + 5']} />
            <YAxis yAxisId="pace" orientation="right" hide width={0} reversed domain={['dataMin - 10', 'dataMax + 10']} />
            <Tooltip content={<MultiTooltip showEle={showEle} showHr={showHr} showPace={showPace} />} />
            {showEle && <Area yAxisId="ele" type="monotone" dataKey="ele" stroke="#007AC1" strokeWidth={1.5} fill="url(#eleGrad)" dot={false} connectNulls />}
            {showHr && <Line yAxisId="hr" type="monotone" dataKey="hr" stroke="#ef4444" strokeWidth={2} dot={false} activeDot={false} connectNulls isAnimationActive={false} />}
            {showPace && <Line yAxisId="pace" type="monotone" dataKey="pace" stroke="#f59e0b" strokeWidth={1.5} dot={false} activeDot={false} connectNulls isAnimationActive={false} />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
    </FullscreenWrap>
  )
}

// ─── Per-km splits table ────────────────────────────────────────────────────────

const BAR_FASTEST_PACE_SEC = 165 // 2:45/km = full bar
const BAR_SLOWEST_PACE_SEC = 420 // 7:00/km = empty bar

function SplitsTable({ splits, avgPace }: { splits: any[]; avgPace: number }) {

  return (
    <div className="bg-[#161b22] border border-[#30363d] rounded-lg overflow-hidden">
      <div className="px-4 py-3 border-b border-[#30363d]">
        <h3 className="text-xs text-gray-400 uppercase tracking-wide">Per-km splits</h3>
      </div>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-gray-500 border-b border-[#30363d]/50">
            <th className="px-3 py-2 text-left">km</th>
            <th className="px-3 py-2 text-right">Pace</th>
            <th className="px-3 py-2 text-right">HR</th>
            <th className="px-3 py-2 text-right">↑m</th>
            <th className="px-3 py-2 text-right">Cad</th>
            <th className="px-3 py-2 w-24" />
          </tr>
        </thead>
        <tbody>
          {splits.map((s, i) => {
            const faster = s.pace_sec && avgPace && s.pace_sec < avgPace * 0.97
            const slower = s.pace_sec && avgPace && s.pace_sec > avgPace * 1.03
            const barPct = s.pace_sec
              ? Math.max(0, Math.min(100, ((BAR_SLOWEST_PACE_SEC - s.pace_sec) / (BAR_SLOWEST_PACE_SEC - BAR_FASTEST_PACE_SEC)) * 100))
              : 0

            return (
              <tr key={i} className="border-b border-[#30363d]/30 hover:bg-white/[0.02]">
                <td className="px-3 py-2 text-gray-400">
                  {s.partial ? `${((s.km % 1) * 1000).toFixed(0)}m` : s.km}
                </td>
                <td className={`px-3 py-2 text-right font-medium ${faster ? 'text-green-400' : slower ? 'text-red-400' : 'text-gray-200'}`}>
                  {fmtPaceFull(s.pace_sec)}
                </td>
                <td className="px-3 py-2 text-right text-gray-300">{s.avg_hr ?? '—'}</td>
                <td className="px-3 py-2 text-right text-gray-400">{s.ele_gain != null ? `+${s.ele_gain}` : '—'}</td>
                <td className="px-3 py-2 text-right text-gray-400">{s.avg_cad ?? '—'}</td>
                <td className="px-3 py-1">
                  <div className="w-24 bg-[#0d1117] rounded h-5">
                    <div
                      className="h-5 rounded"
                      style={{ width: `${barPct.toFixed(1)}%`, backgroundColor: '#007AC1' }}
                    />
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

// ─── Cadence & step length chart ────────────────────────────────────────────────

function CadTooltip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null
  const v: Record<string, any> = {}
  payload.forEach((p: any) => { v[p.dataKey] = p.value })
  return (
    <div className="bg-[#161b22] border border-[#30363d] rounded px-3 py-2 text-xs space-y-1">
      <div className="text-gray-400 mb-1">km {label}</div>
      {v.cad != null && <div style={{ color: '#a78bfa' }}>{v.cad} spm</div>}
      {v.step != null && <div style={{ color: '#34d399' }}>{v.step.toFixed(2)} m/step</div>}
    </div>
  )
}

// ─── Pace vs HR scatter ────────────────────────────────────────────────────────

const QUARTER_COLORS = ['#60a5fa', '#4ade80', '#facc15', '#f87171']
const QUARTER_LABELS = ['Q1', 'Q2', 'Q3', 'Q4']

function PaceHRTooltip({ active, payload }: any) {
  if (!active || !payload?.length) return null
  const { pace, hr, q } = payload[0].payload
  return (
    <div className="bg-[#161b22] border border-[#30363d] rounded px-3 py-2 text-xs space-y-1">
      <div style={{ color: QUARTER_COLORS[q] }} className="font-medium">{QUARTER_LABELS[q]}</div>
      <div style={{ color: '#f59e0b' }}>{fmtPaceFull(pace)}</div>
      <div style={{ color: '#ef4444' }}>{hr} bpm</div>
    </div>
  )
}

function PaceHRChart({ track, splits, ltBpm, ltPace, ltIsEstimate }: { track: any[]; splits: any[]; ltBpm?: number | null; ltPace?: number | null; ltIsEstimate?: boolean }) {
  const zoom = useZoom()

  const data = useMemo(() => {
    const pts = track.filter(pt => pt.hr != null && pt.pace != null)
    const raw = pts.length > splits.length * 2
      ? pts.map(pt => ({ pace: pt.pace, hr: pt.hr }))
      : splits.filter(s => s.avg_hr != null && s.pace_sec != null && !s.partial)
              .map(s => ({ pace: s.pace_sec, hr: s.avg_hr }))
    return raw.map((d, i) => ({ ...d, q: Math.min(3, Math.floor(i / raw.length * 4)) }))
  }, [track, splits])

  if (data.length < 3) return null

  const paces = data.map(d => d.pace)
  const hrs = data.map(d => d.hr)
  const pMin = Math.min(...paces), pMax = Math.max(...paces)
  const hMin = Math.min(...hrs), hMax = Math.max(...hrs)
  const pPad = (pMax - pMin) * 0.08 || 10
  const hPad = (hMax - hMin) * 0.08 || 5
  const xDomain: [number, number] = zoom.domain ? [zoom.domain[0], zoom.domain[1]] : [pMin - pPad, pMax + pPad]
  zoom.setup(52, 16, pMin - pPad, pMax + pPad, true)

  // Round Y domain to clean integers
  const yLo = Math.floor(hMin - hPad), yHi = Math.ceil(hMax + hPad)
  const yDomain: [number, number] = [yLo, yHi]

  const ltPrefix = ltIsEstimate ? '~' : ''
  // Only show LT lines when they fall within the chart's plotted axis range (padded
  // domain) — not the tighter "did the run actually reach this pace/HR" range, since a
  // run that came close to threshold without quite touching it should still show where
  // threshold sits relative to the data.
  const ltBpmVisible = !!(ltBpm && ltBpm >= yLo && ltBpm <= yHi)
  const ltPaceVisible = !!(ltPace && ltPace >= xDomain[0] && ltPace <= xDomain[1])
  const hasLT = ltBpmVisible && ltPaceVisible

  return (
    <FullscreenWrap expanded={zoom.expanded} setExpanded={zoom.setExpanded}>
    <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4 flex flex-col" style={zoom.expanded ? { height: '100%' } : { height: 272 }}>
      <ZoomHeader
        title="Pace vs HR"
        right={
          <div className="flex items-center gap-3 mr-1">
            {(ltBpm || ltPace) && (
              <span className="flex items-center gap-1 text-[10px] text-orange-400/70 border border-orange-400/30 rounded px-1.5 py-0.5">
                <span className="inline-block w-3 border-t border-dashed border-orange-400/70" />
                {ltIsEstimate ? 'est. LT' : 'LT'}
              </span>
            )}
            <div className="flex gap-2">{QUARTER_LABELS.map((lbl, i) => (<span key={lbl} className="flex items-center gap-1 text-[10px] text-gray-500"><span className="w-2 h-2 rounded-full inline-block" style={{ background: QUARTER_COLORS[i] }} />{lbl}</span>))}</div>
          </div>
        }
        isZoomed={zoom.isZoomed} reset={zoom.reset} expanded={zoom.expanded} setExpanded={zoom.setExpanded}
      />
      <div ref={zoom.containerRef} className="flex-1 min-h-0" style={{ position: 'relative', cursor: zoom.panning ? 'grabbing' : 'grab', userSelect: 'none' }} {...zoom.handlers}>
        <ResponsiveContainer width="100%" height="100%">
          <ScatterChart margin={{ top: 4, right: 16, left: 8, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#30363d" />
            <XAxis type="number" dataKey="pace" name="Pace" domain={xDomain} allowDataOverflow tickFormatter={v => fmtPace(v)} tick={{ fill: '#6b7280', fontSize: 10 }} axisLine={false} tickLine={false} reversed />
            <YAxis type="number" dataKey="hr" name="HR" domain={yDomain} tickCount={5} unit=" bpm" tick={{ fill: '#6b7280', fontSize: 10 }} axisLine={false} tickLine={false} width={52} />
            <ZAxis range={[20, 20]} />
            <Tooltip content={<PaceHRTooltip />} cursor={{ strokeDasharray: '3 3', stroke: '#30363d' }} />
            {/* Quadrant labels — only when both LT lines are visible */}
            {hasLT && <>
              <ReferenceArea x1={xDomain[0]} x2={ltPace!} y1={ltBpm!} y2={yHi} fill="transparent"
                label={{ value: 'Above threshold', position: 'insideTopRight', fill: '#4b5563', fontSize: 9 }} />
              <ReferenceArea x1={ltPace!} x2={xDomain[1]} y1={ltBpm!} y2={yHi} fill="transparent"
                label={{ value: 'Cardiac drift', position: 'insideTopLeft', fill: '#4b5563', fontSize: 9 }} />
              <ReferenceArea x1={xDomain[0]} x2={ltPace!} y1={yLo} y2={ltBpm!} fill="transparent"
                label={{ value: 'Economical', position: 'insideBottomRight', fill: '#4b5563', fontSize: 9 }} />
              <ReferenceArea x1={ltPace!} x2={xDomain[1]} y1={yLo} y2={ltBpm!} fill="transparent"
                label={{ value: 'Aerobic base', position: 'insideBottomLeft', fill: '#4b5563', fontSize: 9 }} />
            </>}
            {/* LT horizontal line (HR) — segment forces full domain width even with reversed axis */}
            {ltBpmVisible && (
              <ReferenceLine segment={[{ x: xDomain[0], y: ltBpm! }, { x: xDomain[1], y: ltBpm! }]}
                stroke="#fb923c" strokeDasharray="5 3" strokeWidth={1.5}
                label={{ value: `${ltPrefix}LT ${ltBpm} bpm`, position: 'insideTopRight', fill: '#fb923c', fontSize: 10 }} />
            )}
            {/* LT vertical line (pace) — only when data reaches LT pace */}
            {ltPaceVisible && (
              <ReferenceLine x={ltPace} stroke="#fb923c" strokeDasharray="5 3" strokeWidth={1.5}
                label={{ value: `${ltPrefix}LT ${fmtPaceFull(ltPace)}`, position: 'insideTopLeft', fill: '#fb923c', fontSize: 10 }} />
            )}
            <Scatter data={data} fillOpacity={0.75}>
              {data.map((d, i) => <Cell key={i} fill={QUARTER_COLORS[d.q]} />)}
            </Scatter>
          </ScatterChart>
        </ResponsiveContainer>
      </div>
    </div>
    </FullscreenWrap>
  )
}

const CAD_ZONE_LOW = 175
const CAD_ZONE_HIGH = 185

function CadenceChart({ splits, track }: { splits: any[]; track: any[] }) {
  const zoom = useZoom()
  const data = useMemo(() => {
    const trackWithCad = track.filter(pt => pt.cad != null && pt.cad > 0)
    if (trackWithCad.length > splits.length * 2) return trackWithCad.map(pt => ({ km: pt.d, cad: pt.cad }))
    return splits.filter(s => s.avg_cad && !s.partial).map(s => ({ km: s.km, cad: s.avg_cad }))
  }, [splits, track])

  if (!data.length) return null

  const maxDist = data[data.length - 1].km
  const xDomain = zoom.domain ?? ([0, maxDist] as [number, number])
  const ticks = niceTicks(xDomain[0], xDomain[1])
  zoom.setup(38, 8, 0, maxDist)

  const cadVals = data.map(d => d.cad)
  const yMin = Math.min(...cadVals, CAD_ZONE_LOW) - 5
  const yMax = Math.max(...cadVals, CAD_ZONE_HIGH) + 5

  return (
    <FullscreenWrap expanded={zoom.expanded} setExpanded={zoom.setExpanded}>
    <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4 h-full flex flex-col">
      <ZoomHeader
        title="Cadence"
        right={<div className="flex items-center gap-1.5 text-[11px] text-gray-500 mr-1"><span className="inline-block w-3 h-2 rounded-sm" style={{ backgroundColor: '#22c55e', opacity: 0.35 }} />{CAD_ZONE_LOW}–{CAD_ZONE_HIGH} spm</div>}
        isZoomed={zoom.isZoomed} reset={zoom.reset} expanded={zoom.expanded} setExpanded={zoom.setExpanded}
      />
      <div ref={zoom.containerRef} className="flex-1 min-h-0" style={{ position: 'relative', cursor: zoom.panning ? 'grabbing' : 'grab', userSelect: 'none' }} {...zoom.handlers}>
        <ResponsiveContainer width="100%" height={zoom.expanded ? '100%' : 140}>
          <ComposedChart data={data} margin={{ top: 4, right: 8, left: 38, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#30363d" vertical={false} />
            <XAxis dataKey="km" type="number" domain={xDomain} allowDataOverflow ticks={ticks} tick={{ fill: '#6b7280', fontSize: 10 }} tickFormatter={v => `${+Number(v).toFixed(2)}km`} />
            <YAxis tick={{ fill: '#6b7280', fontSize: 10 }} domain={[yMin, yMax]} width={38} />
            <ReferenceArea y1={CAD_ZONE_LOW} y2={CAD_ZONE_HIGH} fill="#22c55e" fillOpacity={0.12} stroke="#22c55e" strokeOpacity={0.3} strokeDasharray="4 4" />
            <Tooltip content={<CadTooltip />} />
            <Line dataKey="cad" stroke="none" strokeWidth={0}
              dot={(props: any) => {
                const { cx, cy, payload } = props
                const inZone = payload.cad >= CAD_ZONE_LOW && payload.cad <= CAD_ZONE_HIGH
                return <circle key={`c-${cx}-${cy}`} cx={cx} cy={cy} r={2} fill={inZone ? '#22c55e' : '#a78bfa'} fillOpacity={0.85} />
              }}
              activeDot={{ r: 3 }} isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
    </FullscreenWrap>
  )
}

// ─── HR zone constants (shared) ────────────────────────────────────────────────

const HR_ZONE_PCT = [0, 0.60, 0.70, 0.80, 0.90, 1.01]
const HR_ZONE_NAMES = ['Z1 Recovery', 'Z2 Endurance', 'Z3 Aerobic', 'Z4 Threshold', 'Z5 Max']
const HR_ZONE_COLORS_FILL = ['#60a5fa', '#4ade80', '#facc15', '#fb923c', '#ef4444']

function getHRZone(hr: number, maxHr: number) {
  const pct = hr / maxHr
  for (let i = HR_ZONE_PCT.length - 2; i >= 0; i--) {
    if (pct >= HR_ZONE_PCT[i]) return i
  }
  return 0
}

function HRZoneTooltip({ active, payload, label, maxHr }: any) {
  if (!active || !payload?.length || !maxHr) return null
  const hr = payload[0]?.value
  if (hr == null) return null
  const pct = Math.round(hr / maxHr * 100)
  const zone = getHRZone(hr, maxHr)
  return (
    <div className="bg-[#161b22] border border-[#30363d] rounded px-3 py-2 text-xs space-y-0.5">
      <div className="text-gray-400 mb-1">{Number(label).toFixed(1)} km</div>
      <div className="text-red-400 font-semibold">{hr} bpm</div>
      <div className="text-gray-300">{pct}% max HR</div>
      <div style={{ color: HR_ZONE_COLORS_FILL[zone] }}>{HR_ZONE_NAMES[zone]}</div>
    </div>
  )
}

function HRChart({ track, maxHr, avgHr }: { track: any[]; maxHr: number; avgHr?: number }) {
  const zoom = useZoom()
  const data = useMemo(() => track.filter(pt => pt.hr != null), [track])

  if (!data.length || !maxHr) return null

  const hrValues = data.map(pt => pt.hr)
  const yMin = Math.min(...hrValues) - 5
  const yMax = Math.max(...hrValues) + 5
  const maxDist = data[data.length - 1].d
  const xDomain = zoom.domain ?? ([0, maxDist] as [number, number])
  const ticks = niceTicks(xDomain[0], xDomain[1])
  zoom.setup(38, 8, 0, maxDist)

  return (
    <FullscreenWrap expanded={zoom.expanded} setExpanded={zoom.setExpanded}>
    <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4 flex flex-col" style={zoom.expanded ? { height: '100%' } : { height: 272 }}>
      <ZoomHeader title="Heart Rate" right={avgHr ? <span className="text-xs text-gray-500 mr-1">avg {avgHr} bpm</span> : undefined}
        isZoomed={zoom.isZoomed} reset={zoom.reset} expanded={zoom.expanded} setExpanded={zoom.setExpanded} />
      <div ref={zoom.containerRef} className="flex-1 min-h-0" style={{ position: 'relative', cursor: zoom.panning ? 'grabbing' : 'grab', userSelect: 'none' }} {...zoom.handlers}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 4, right: 8, left: 38, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#30363d" vertical={false} />
            <XAxis dataKey="d" type="number" domain={xDomain} allowDataOverflow ticks={ticks} tick={{ fill: '#6b7280', fontSize: 10 }} tickFormatter={v => `${+Number(v).toFixed(2)}km`} />
            <YAxis tick={{ fill: '#6b7280', fontSize: 10 }} domain={[yMin, yMax]} width={38} />
            {HR_ZONE_NAMES.map((_, i) => (
              <ReferenceArea key={i} y1={Math.max(maxHr * HR_ZONE_PCT[i], yMin)} y2={Math.min(maxHr * HR_ZONE_PCT[i + 1], yMax)}
                fill={HR_ZONE_COLORS_FILL[i]} fillOpacity={0.18} stroke={HR_ZONE_COLORS_FILL[i]} strokeOpacity={0.25} strokeDasharray="2 4" />
            ))}
            <Tooltip content={<HRZoneTooltip maxHr={maxHr} />} />
            <Line type="monotone" dataKey="hr" stroke="#ef4444" strokeWidth={1.5} dot={false} activeDot={{ r: 3, fill: '#ef4444' }} connectNulls isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </div>
    </FullscreenWrap>
  )
}

// ─── Run / Walk timeline ──────────────────────────────────────────────────────

const RW_LABEL: Record<string, string> = { run: 'Course à pied', walk: 'Marche', idle: 'Inactif' }
const RW_COLOR: Record<string, string> = { run: '#60a5fa', walk: '#4ade80', idle: '#fde68a' }

function classifyPt(cad: number | null, pace: number | null): string {
  if (cad !== null) return cad >= 130 ? 'run' : cad >= 50 ? 'walk' : 'idle'
  if (pace !== null) return pace <= 560 ? 'run' : pace <= 860 ? 'walk' : 'idle'
  return 'run'
}

function buildRWSegments(track: { d: number; pace: number | null; cad: number | null }[]) {
  if (!track.length) return { segs: [], total: 0 }

  const elapsed: number[] = [0]
  for (let i = 1; i < track.length; i++) {
    const dKm = track[i].d - track[i - 1].d
    const p = track[i].pace ?? track[i - 1].pace ?? 350
    elapsed.push(elapsed[i - 1] + dKm * p)
  }

  const types = track.map(pt => classifyPt(pt.cad, pt.pace))
  const raw: { type: string; start: number; end: number }[] = []
  let s = 0
  for (let i = 1; i <= track.length; i++) {
    if (i === track.length || types[i] !== types[s]) {
      raw.push({ type: types[s], start: elapsed[s], end: elapsed[i - 1] })
      s = i
    }
  }

  // Merge very short segments (< 15 s) into their neighbor
  const MIN_SEC = 15
  const segs = [...raw]
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < segs.length; i++) {
      if (segs[i].end - segs[i].start < MIN_SEC && segs.length > 1) {
        if (i === 0) {
          segs[1] = { ...segs[1], start: segs[0].start }
        } else {
          segs[i - 1] = { ...segs[i - 1], end: segs[i].end }
        }
        segs.splice(i, 1)
        i--
      }
    }
  }

  return { segs, total: elapsed[elapsed.length - 1] }
}

function fmtElapsed(sec: number): string {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = Math.floor(sec % 60)
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

function RunWalkChart({ elevation }: { elevation: { d: number; e: number | null; hr: number | null; pace: number | null; cad: number | null }[] }) {
  if (!elevation.length) return null
  const hasCad = elevation.some(pt => pt.cad != null)
  const hasPace = elevation.some(pt => pt.pace != null)
  if (!hasCad && !hasPace) return null

  const { segs, total } = buildRWSegments(elevation)
  if (!total || !segs.length) return null

  const sumSec = (type: string) => segs.filter(s => s.type === type).reduce((a, s) => a + s.end - s.start, 0)
  const runSec = sumSec('run')
  const walkSec = sumSec('walk')
  const idleSec = sumSec('idle')

  const VW = 1000
  const LW = 112
  const LANE_H = 30
  const AX_H = 22
  const VH = LANE_H * 3 + AX_H
  const LANES = ['idle', 'walk', 'run']  // rendered top→bottom in SVG

  const xOf = (sec: number) => LW + (sec / total) * (VW - LW)

  const tickSec = total <= 1800 ? 300 : total <= 3600 ? 600 : 900
  const ticks: number[] = []
  for (let t = 0; t <= total; t += tickSec) ticks.push(t)

  return (
    <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4">
      <h3 className="text-xs text-gray-400 uppercase tracking-wide mb-3">Course / Marche</h3>

      <div className="flex gap-8 mb-4">
        <div>
          <p className="text-xl font-bold text-blue-400">{fmtDur(runSec)}</p>
          <p className="text-xs text-gray-500">Temps de course</p>
        </div>
        {walkSec > 0 && (
          <div>
            <p className="text-xl font-bold text-green-400">{fmtDur(walkSec)}</p>
            <p className="text-xs text-gray-500">Temps de marche</p>
          </div>
        )}
        {idleSec > 30 && (
          <div>
            <p className="text-xl font-bold text-yellow-300">{fmtDur(idleSec)}</p>
            <p className="text-xs text-gray-500">Inactif</p>
          </div>
        )}
      </div>

      <svg viewBox={`0 0 ${VW} ${VH}`} className="w-full" style={{ height: VH }}>
        {LANES.map((lane, li) => {
          const y = li * LANE_H
          return (
            <g key={lane}>
              <text x={LW - 8} y={y + LANE_H / 2} textAnchor="end" dominantBaseline="middle" fill="#6b7280" fontSize={10}>
                {RW_LABEL[lane]}
              </text>
              <rect x={LW} y={y + 4} width={VW - LW} height={LANE_H - 8} fill="#0d1117" rx={3} />
              {segs.filter(s => s.type === lane).map((seg, i) => (
                <rect
                  key={i}
                  x={xOf(seg.start)}
                  y={y + 4}
                  width={Math.max(2, xOf(seg.end) - xOf(seg.start))}
                  height={LANE_H - 8}
                  fill={RW_COLOR[lane]}
                  opacity={0.85}
                  rx={2}
                />
              ))}
            </g>
          )
        })}

        <line x1={LW} y1={LANE_H * 3} x2={VW} y2={LANE_H * 3} stroke="#30363d" strokeWidth={1} />
        {ticks.map(t => (
          <g key={t}>
            <line x1={xOf(t)} y1={LANE_H * 3} x2={xOf(t)} y2={LANE_H * 3 + 4} stroke="#4b5563" strokeWidth={1} />
            <text x={xOf(t)} y={LANE_H * 3 + AX_H - 2} textAnchor="middle" fill="#6b7280" fontSize={9}>{fmtElapsed(t)}</text>
          </g>
        ))}
      </svg>

      <div className="flex gap-5 mt-2 justify-center">
        {(['run', 'walk', 'idle'] as const).map(type => (
          <span key={type} className="flex items-center gap-1.5 text-[11px] text-gray-400">
            <span className="w-3 h-3 rounded-sm inline-block" style={{ background: RW_COLOR[type] }} />
            {RW_LABEL[type]}
          </span>
        ))}
      </div>
    </div>
  )
}

// ─── Main page ──────────────────────────────────────────────────────────────────

export default function ActivityDetail() {
  const { id } = useParams<{ id: string }>()
  const actId = Number(id)
  const navigate = useNavigate()

  const { data: act } = useQuery<Activity>({
    queryKey: ['activity', actId],
    queryFn: () => api.activities.get(actId),
  })

  const { data: gps } = useQuery({
    queryKey: ['gps', actId],
    queryFn: () => api.activities.gps(actId),
    staleTime: Infinity,
  })

  const { data: noteData } = useQuery({
    queryKey: ['coach-note', actId],
    queryFn: () => api.activities.coachNote(actId),
    staleTime: Infinity,
  })

  const { data: splitsData, isLoading: splitsLoading } = useQuery({
    queryKey: ['splits', actId],
    queryFn: () => api.activities.splits(actId),
    staleTime: Infinity,
  })

  const { data: perfData } = useQuery({
    queryKey: ['performance'],
    queryFn: () => api.activities.performance(365),
    staleTime: Infinity,
  })

  const { data: planSessions = [] } = useQuery({
    queryKey: ['plan'],
    queryFn: api.trainingPlan.list,
    staleTime: 60 * 1000,
  })
  const linkedSession = useMemo(() => planSessions.find(s => s.activity_id === actId) ?? null, [planSessions, actId])
  const actDate = act?.start_time ? act.start_time.slice(0, 10) : null
  const ltExact = perfData?.find(p => p.activity_id === actId && (p.lt_bpm || p.lt_pace_sec_km))
  const ltEstimated = !ltExact && !!actDate && !!perfData
    ? [...perfData]
        .filter(p => p.date <= actDate && (p.lt_bpm || p.lt_pace_sec_km))
        .sort((a, b) => b.date.localeCompare(a.date))[0] ?? null
    : null
  const ltSource = ltExact ?? ltEstimated
  const ltBpm = ltSource?.lt_bpm ?? null
  const ltPace = ltSource?.lt_pace_sec_km ?? null
  const ltIsEstimate = !ltExact && !!ltEstimated

  const splits = splitsData?.splits ?? []
  const elevation = splitsData?.elevation ?? []
  const avgPace = act?.avg_pace_sec_per_km ?? 0

  const zones = act?.hr_zones
  const totalZone = (zones ?? []).reduce((a, b) => a + b, 0)
  const pieData = zones
    ? zones
        .map((z, i) => ({ name: HR_ZONE_NAMES[i], value: Math.round(z), pct: Math.round((z / totalZone) * 100) }))
        .filter(d => d.pct >= 1)
    : []

  const hasChartData = splits.length > 0 || elevation.length > 0

  const targetMaxDist = elevation.length > 0
    ? elevation[elevation.length - 1].d
    : splits.length > 0 ? splits[splits.length - 1].km : 0

  const paceSeries = useMemo(() => {
    if (elevation.length > 0) return elevation.map((pt: any) => ({ d: pt.d, value: pt.pace ?? null }))
    return splits.map((s: any) => ({ d: s.km, value: s.pace_sec ?? null }))
  }, [elevation, splits])

  const hrSeries = useMemo(() => {
    if (elevation.length > 0) return elevation.map((pt: any) => ({ d: pt.d, value: pt.hr ?? null }))
    return splits.map((s: any) => ({ d: s.km, value: s.avg_hr ?? null }))
  }, [elevation, splits])

  return (
    <div className={linkedSession ? 'grid gap-5 items-start' : ''} style={linkedSession ? { gridTemplateColumns: '1fr 300px' } : undefined}>
    <div className="space-y-5 min-w-0">
      {/* Header */}
      <div className="flex items-start gap-3">
        <button onClick={() => navigate('/activities')} className="mt-0.5 text-gray-400 hover:text-gray-200 transition-colors">
          <ArrowLeft size={18} />
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-semibold text-gray-100 truncate">{act?.name ?? '…'}</h1>
          <p className="text-sm text-gray-400 mt-0.5">
            {act ? format(parseISO(act.start_time), 'EEEE d MMMM yyyy') : ''}
            {act?.activity_type && (
              <span className="ml-2 px-1.5 py-0.5 rounded text-xs bg-blue-500/20 text-blue-300">{act.activity_type}</span>
            )}
          </p>
        </div>
        {act && <RaceButton act={act} />}
        <button
          onClick={() => navigate(`/debrief/${actId}`)}
          className="flex items-center gap-1.5 px-3 py-2 bg-[#007AC1] text-white text-sm rounded-md hover:bg-[#0069a8] transition-colors flex-shrink-0"
        >
          <MessageSquare size={14} />
          Ask AI
        </button>
      </div>

      {/* Summary stats */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-3">
        <Stat label="Distance" value={fmtDist(act?.distance_m ?? null)} />
        <Stat label="Duration" value={fmtDur(act?.duration_sec ?? null)} />
        <Stat label="Avg pace" value={fmtPaceFull(act?.avg_pace_sec_per_km ?? null)} />
        <Stat label="Avg HR" value={act?.avg_hr ? `${act.avg_hr} bpm` : '—'} />
        <Stat label="Elevation" value={act?.elevation_gain_m ? `+${act.elevation_gain_m.toFixed(0)}m` : '—'} />
        <Stat label="Calories" value={act?.calories ? `${act.calories} kcal` : '—'} />
      </div>

      {/* Coach note */}
      {noteData?.note ? (
        <div className="border-l-2 border-[#007AC1]/60 pl-4 py-0.5">
          <p className="text-sm text-gray-300 leading-relaxed">{noteData.note}</p>
        </div>
      ) : (
        <div className="border-l-2 border-[#30363d] pl-4 py-0.5">
          <p className="text-sm text-gray-600 italic">Generating coach note…</p>
        </div>
      )}

      {/* Route map */}
      <RouteMap pts={gps} />

      {/* Charts */}
      {splitsLoading ? (
        <div className="text-gray-500 text-sm py-8 text-center">Computing km splits from GPS data…</div>
      ) : hasChartData ? (
        <div className="space-y-4">
          <SectionHeader title="Overview" subtitle="pace, HR & elevation over the run" />
          <CombinedChart splits={splits} elevation={elevation} />

          <SectionHeader title="Heart Rate" subtitle="zones & effort distribution" />
          <div className="grid grid-cols-[1fr_1fr_240px] gap-4 items-start">
            <HRChart track={elevation} maxHr={act?.max_hr ?? 0} avgHr={act?.avg_hr ?? undefined} />
            <PaceHRChart track={elevation} splits={splits} ltBpm={ltBpm} ltPace={ltPace} ltIsEstimate={ltIsEstimate} />

            {pieData.length > 0 && (
              <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4 flex flex-col" style={{ height: 272 }}>
                <h3 className="text-xs text-gray-400 uppercase tracking-wide mb-2">Time in HR Zones</h3>
                <div className="flex-1 min-h-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={pieData}
                        cx="50%"
                        cy="50%"
                        innerRadius={56}
                        outerRadius={84}
                        paddingAngle={2}
                        dataKey="value"
                        labelLine={false}
                        label={(props: any) => {
                          const { cx, cy, midAngle, outerRadius, pct, name } = props
                          if (pct < 4) return null
                          const RAD = Math.PI / 180
                          const r = outerRadius + 22
                          const x = cx + r * Math.cos(-midAngle * RAD)
                          const y = cy + r * Math.sin(-midAngle * RAD)
                          const zoneIdx = HR_ZONE_NAMES.indexOf(name)
                          const color = HR_ZONE_COLORS_FILL[zoneIdx]
                          const short = name.split(' ')[0]
                          return (
                            <text x={x} y={y} textAnchor="middle" dominantBaseline="central">
                              <tspan x={x} dy="-0.6em" fill={color} fontSize={10} fontWeight={600}>{short}</tspan>
                              <tspan x={x} dy="1.3em" fill="#d1d5db" fontSize={11} fontWeight={700}>{pct}%</tspan>
                            </text>
                          )
                        }}
                      >
                        {pieData.map((_, i) => {
                          const zoneIdx = HR_ZONE_NAMES.indexOf(pieData[i].name)
                          return <Cell key={i} fill={HR_ZONE_COLORS_FILL[zoneIdx]} />
                        })}
                      </Pie>
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}
          </div>

          <SectionHeader title="Pace & Pacing" subtitle="splits" />
          {splits.length > 0 && <SplitsTable splits={splits} avgPace={avgPace} />}

          {splits.length > 0 && (
            <>
              <SectionHeader title="Cadence" subtitle="steps per minute & run/walk breakdown" />
              <CadenceChart splits={splits} track={elevation} />
              <RunWalkChart elevation={elevation} />
            </>
          )}
        </div>
      ) : (
        <div className="text-gray-500 text-sm py-6 text-center">No split data available for this activity.</div>
      )}
    </div>

    {linkedSession && (
      <div className="sticky top-4">
        <PlanComparisonSidebar activityId={actId} act={act} paceSeries={paceSeries} hrSeries={hrSeries} maxDist={targetMaxDist} />
      </div>
    )}
    </div>
  )
}
