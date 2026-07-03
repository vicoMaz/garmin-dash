import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import {
  format, parseISO, startOfWeek, addDays, addMonths,
  startOfMonth, endOfMonth, isSameMonth, getDay, isToday, differenceInCalendarDays,
} from 'date-fns'
import { ChevronLeft, ChevronRight, Trash2, X, Check, Plus, Settings2, CloudRain, Sun, Link2, Sparkles, Watch, Loader2 } from 'lucide-react'
import { api, type Activity, type PlannedSession, type Segment, type PaceZone, type PlanMeta } from '../api/client'
import PlanWizard from '../components/PlanWizard'

// ─── constants ──────────────────────────────────────────────────────────────

const SESSION_COLORS: Record<string, string> = {
  easy:     'bg-green-500/20  text-green-300  border-green-500/40',
  long:     'bg-blue-500/20   text-blue-300   border-blue-500/40',
  tempo:    'bg-orange-500/20 text-orange-300 border-orange-500/40',
  interval: 'bg-red-500/20    text-red-300    border-red-500/40',
  recovery: 'bg-gray-500/20   text-gray-300   border-gray-500/40',
  race:     'bg-purple-500/20 text-purple-300 border-purple-500/40',
}

const BLOCKS = ['base', 'build', 'peak', 'taper'] as const
type Block = typeof BLOCKS[number]

const BLOCK_STYLES: Record<Block, { bar: string; label: string; dot: string; badge: string }> = {
  base:  { bar: 'bg-cyan-500',   dot: 'bg-cyan-400',   label: 'BASE',  badge: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30' },
  build: { bar: 'bg-orange-500', dot: 'bg-orange-400', label: 'BUILD', badge: 'bg-orange-500/15 text-orange-300 border-orange-500/30' },
  peak:  { bar: 'bg-red-500',    dot: 'bg-red-400',    label: 'PEAK',  badge: 'bg-red-500/15 text-red-300 border-red-500/30' },
  taper: { bar: 'bg-violet-500', dot: 'bg-violet-400', label: 'TAPER', badge: 'bg-violet-500/15 text-violet-300 border-violet-500/30' },
}

const SESSION_TYPES = ['easy', 'long', 'tempo', 'interval', 'recovery', 'race']

const STEP_TYPES = [
  { value: 'warmup',   label: 'Warm-up' },
  { value: 'easy',     label: 'Easy' },
  { value: 'tempo',    label: 'Tempo' },
  { value: 'interval', label: 'Interval' },
  { value: 'cooldown', label: 'Cool-down' },
  { value: 'recovery', label: 'Recovery' },
  { value: 'race',     label: 'Race pace' },
]

const STEP_LABELS: Record<string, string> = {
  warmup: 'WU', cooldown: 'CD', recovery: 'Rec', interval: 'Rep',
  easy: 'Easy', tempo: 'Tempo', race: 'MP',
}

const DAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

const PLAN_PALETTE = [
  '#007AC1', '#22c55e', '#a855f7', '#f97316',
  '#ec4899', '#14b8a6', '#eab308', '#ef4444',
]

const DEFAULT_ZONES: Record<string, PaceZone> = {
  easy:     { min: '5:15', max: '5:40' },
  steady:   { min: '4:25', max: '4:40' },
  tempo:    { min: '3:55', max: '4:00' },
  interval: { min: '3:40', max: '3:55' },
  race:     { min: '4:05', max: '4:05' },
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function dayIdx(date: Date) { return (getDay(date) + 6) % 7 }

function defaultSegment(): Segment {
  return { step_type: 'easy', duration_min: null, distance_m: null, target_pace: null, multiplier: 1, recovery_min: null }
}

function dominantBlock(sessions: PlannedSession[]): Block | null {
  const counts: Partial<Record<Block, number>> = {}
  for (const s of sessions) {
    if (s.block && BLOCKS.includes(s.block as Block)) {
      const b = s.block as Block
      counts[b] = (counts[b] ?? 0) + 1
    }
  }
  const entries = Object.entries(counts) as [Block, number][]
  if (!entries.length) return null
  return entries.reduce((a, b) => (b[1] > a[1] ? b : a))[0]
}

function usePlanColors(planNames: string[]) {
  return useMemo(() => {
    const map: Record<string, string> = {}
    planNames.forEach((name, i) => { map[name] = PLAN_PALETTE[i % PLAN_PALETTE.length] })
    return map
  }, [planNames])
}

type WeekEntry = { weekStart: Date; block: Block | null; showBlockBanner: boolean }

function useMonths(sessions: PlannedSession[], extraDates: string[] = []) {
  return useMemo(() => {
    const sessionDates = sessions.map(s => parseISO(s.date))
    const allDates = [...sessionDates, ...extraDates.map(d => parseISO(d))]
    if (!allDates.length) return []
    const earliest = allDates.reduce((m, d) => (d < m ? d : m))
    const latest   = allDates.reduce((m, d) => (d > m ? d : m))
    const firstMonth = startOfMonth(earliest)
    const lastMonth  = startOfMonth(latest)

    // Build every unique week in the range, sorted chronologically
    const seen = new Set<string>()
    const allWeeks: { weekStart: Date; block: Block | null }[] = []
    let m = firstMonth
    while (m <= lastMonth) {
      const monthEnd = endOfMonth(m)
      let w = startOfWeek(m, { weekStartsOn: 1 })
      while (w <= monthEnd) {
        const wKey = format(w, 'yyyy-MM-dd')
        if (!seen.has(wKey)) {
          seen.add(wKey)
          const weekEnd = addDays(w, 6)
          const weekSessions = sessions.filter(s => {
            const d = parseISO(s.date)
            return d >= w && d <= weekEnd
          })
          allWeeks.push({ weekStart: w, block: dominantBlock(weekSessions) })
        }
        w = addDays(w, 7)
      }
      m = addMonths(m, 1)
    }
    allWeeks.sort((a, b) => (a.weekStart < b.weekStart ? -1 : 1))

    // Annotate block transitions across the full timeline
    const annotated = allWeeks.map((week, i) => ({
      ...week,
      showBlockBanner: week.block !== null && (i === 0 || week.block !== allWeeks[i - 1].block),
    }))

    // Group by month; only show banner in the month where the week actually starts
    const result: { monthStart: Date; weeks: WeekEntry[] }[] = []
    m = firstMonth
    while (m <= lastMonth) {
      const monthEnd = endOfMonth(m)
      const monthWeeks = annotated
        .filter(w => w.weekStart <= monthEnd && addDays(w.weekStart, 6) >= m)
        .map(w => ({
          ...w,
          showBlockBanner: w.showBlockBanner && isSameMonth(w.weekStart, m),
        }))
      result.push({ monthStart: m, weeks: monthWeeks })
      m = addMonths(m, 1)
    }
    return result
  }, [sessions])
}

// ─── pace zones modal ────────────────────────────────────────────────────────

type ZoneRow = { name: string; min: string; max: string; hrMin: string; hrMax: string }

function ZonesModal({ planName, initial, onSave, onClose }: {
  planName: string
  initial: Record<string, PaceZone> | null
  onSave: (zones: Record<string, PaceZone>) => void
  onClose: () => void
}) {
  const [rows, setRows] = useState<ZoneRow[]>(() => {
    const src = initial ?? DEFAULT_ZONES
    return Object.entries(src).map(([name, z]) => ({
      name, min: z.min, max: z.max,
      hrMin: z.hr_min != null ? String(z.hr_min) : '',
      hrMax: z.hr_max != null ? String(z.hr_max) : '',
    }))
  })

  const inp = 'bg-[#0d1117] border border-[#30363d] rounded px-2 py-1 text-xs text-gray-200 focus:outline-none focus:border-[#007AC1] w-full'

  function setRow(i: number, field: keyof ZoneRow, val: string) {
    setRows(r => { const n = [...r]; n[i] = { ...n[i], [field]: val }; return n })
  }

  function handleSave() {
    const zones: Record<string, PaceZone> = {}
    for (const r of rows) {
      if (r.name.trim()) {
        zones[r.name.trim()] = {
          min: r.min, max: r.max,
          hr_min: r.hrMin.trim() ? parseInt(r.hrMin, 10) : null,
          hr_max: r.hrMax.trim() ? parseInt(r.hrMax, 10) : null,
        }
      }
    }
    onSave(zones)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="bg-[#161b22] border border-[#30363d] rounded-xl shadow-2xl w-full max-w-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-gray-100">Pace Zones</h3>
            <p className="text-xs text-gray-500 mt-0.5">{planName}</p>
          </div>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-300"><X size={15} /></button>
        </div>

        <div className="bg-[#0d1117] border border-[#30363d] rounded overflow-hidden">
          <table className="w-full">
            <thead>
              <tr className="border-b border-[#30363d] text-[10px] text-gray-500 uppercase">
                <th className="py-2 px-3 text-left">Zone</th>
                <th className="py-2 px-2 text-left w-20">Min pace</th>
                <th className="py-2 px-2 text-left w-20">Max pace</th>
                <th className="py-2 px-2 text-left w-16">HR min</th>
                <th className="py-2 px-2 text-left w-16">HR max</th>
                <th className="w-7" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className="border-b border-[#30363d]/40 last:border-0">
                  <td className="py-1.5 px-2">
                    <input value={row.name} onChange={e => setRow(i, 'name', e.target.value)}
                      className={inp} placeholder="Zone name" />
                  </td>
                  <td className="py-1.5 px-2">
                    <input value={row.min} onChange={e => setRow(i, 'min', e.target.value)}
                      className={inp} placeholder="5:15" />
                  </td>
                  <td className="py-1.5 px-2">
                    <input value={row.max} onChange={e => setRow(i, 'max', e.target.value)}
                      className={inp} placeholder="5:40" />
                  </td>
                  <td className="py-1.5 px-2">
                    <input type="number" value={row.hrMin} onChange={e => setRow(i, 'hrMin', e.target.value)}
                      className={inp} placeholder="140" />
                  </td>
                  <td className="py-1.5 px-2">
                    <input type="number" value={row.hrMax} onChange={e => setRow(i, 'hrMax', e.target.value)}
                      className={inp} placeholder="155" />
                  </td>
                  <td className="py-1.5 px-1 text-center">
                    <button onClick={() => setRows(r => r.filter((_, j) => j !== i))}
                      className="text-gray-600 hover:text-red-400 transition-colors">
                      <Trash2 size={11} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <button onClick={() => setRows(r => [...r, { name: '', min: '', max: '', hrMin: '', hrMax: '' }])}
          className="flex items-center gap-1 text-xs text-[#007AC1] hover:text-[#0069a8]">
          <Plus size={11} /> Add zone
        </button>

        <div className="flex gap-2 pt-1">
          <button onClick={handleSave}
            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 bg-[#007AC1] text-white text-sm rounded-md hover:bg-[#0069a8] transition-colors">
            <Check size={13} /> Save zones
          </button>
          <button onClick={onClose}
            className="px-3 py-1.5 border border-[#30363d] text-gray-400 text-sm rounded-md hover:text-gray-200">
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── pace display helpers ─────────────────────────────────────────────────────

function fmtPaceSec(secPerKm: number): string {
  const m = Math.floor(secPerKm / 60)
  const s = Math.round(secPerKm % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

// ─── link activity modal ──────────────────────────────────────────────────────

function LinkActivityModal({
  session,
  activities,
  onLink,
  onClose,
}: {
  session: PlannedSession
  activities: Activity[]
  onLink: (activityId: number | null) => void
  onClose: () => void
}) {
  const sessionDate = parseISO(session.date)
  const nearby = activities
    .filter(a => Math.abs(differenceInCalendarDays(parseISO(a.start_time), sessionDate)) <= 3)
    .sort((a, b) =>
      Math.abs(differenceInCalendarDays(parseISO(a.start_time), sessionDate)) -
      Math.abs(differenceInCalendarDays(parseISO(b.start_time), sessionDate))
    )

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="bg-[#161b22] border border-[#30363d] rounded-xl shadow-2xl w-full max-w-sm p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-gray-100">Link execution</h3>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-300"><X size={15} /></button>
        </div>

        {/* planned session summary */}
        <div className="bg-[#0d1117] rounded p-2.5 text-xs text-gray-400">
          <span className="font-medium text-gray-200 capitalize">{session.session_type}</span>
          {' · '}
          <span>{format(sessionDate, 'MMM d')}</span>
          {session.target_distance_km && <span> · {session.target_distance_km} km plan</span>}
        </div>

        {/* unlink if already linked */}
        {session.activity_id && (
          <button onClick={() => onLink(null)}
            className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded border border-red-800/50 text-xs text-red-400 hover:bg-red-900/20 transition-colors">
            <X size={11} /> Remove link
          </button>
        )}

        {/* nearby activities */}
        {nearby.length === 0 ? (
          <p className="text-xs text-gray-500 text-center py-4">No activities found within 3 days.</p>
        ) : (
          <div className="space-y-1 max-h-72 overflow-y-auto">
            {nearby.map(act => {
              const isLinked = act.id === session.activity_id
              const km = act.distance_m ? (act.distance_m / 1000).toFixed(1) : '?'
              const pace = act.avg_pace_sec_per_km ? fmtPaceSec(act.avg_pace_sec_per_km) : null
              const diff = differenceInCalendarDays(parseISO(act.start_time), sessionDate)
              const diffLabel = diff === 0 ? 'same day' : diff > 0 ? `+${diff}d` : `${diff}d`
              return (
                <button key={act.id} onClick={() => onLink(act.id)}
                  className={`w-full text-left rounded p-2 text-xs transition-colors border ${
                    isLinked
                      ? 'bg-green-900/25 border-green-700/50'
                      : 'bg-[#0d1117] border-[#30363d] hover:border-[#007AC1]/50 hover:bg-[#007AC1]/5'
                  }`}>
                  <div className="flex items-center justify-between">
                    <span className={`font-medium ${isLinked ? 'text-green-300' : 'text-gray-200'} truncate mr-2`}>
                      {isLinked && <Check size={10} className="inline mr-1" />}
                      {act.name}
                    </span>
                    <span className={`text-[10px] shrink-0 px-1 rounded border ${
                      diff === 0 ? 'text-blue-400 border-blue-800/50' : 'text-gray-600 border-[#30363d]'
                    }`}>{diffLabel}</span>
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5 text-gray-500">
                    <span>{km} km</span>
                    {pace && <span>· {pace}/km</span>}
                    {act.avg_hr && <span>· {act.avg_hr} bpm</span>}
                  </div>
                </button>
              )
            })}
          </div>
        )}

        <button onClick={onClose} className="w-full text-xs text-gray-600 hover:text-gray-400 py-0.5">Cancel</button>
      </div>
    </div>
  )
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function fmtZoneLabel(name: string, zone: PaceZone) {
  const range = zone.min === zone.max ? zone.min : `${zone.min}–${zone.max}`
  return `${name.charAt(0).toUpperCase() + name.slice(1)}  ${range}/km`
}

function resolvePaceDisplay(value: string | null, zones: Record<string, PaceZone> | null | undefined): string | null {
  if (!value) return null
  if (zones?.[value]) {
    const z = zones[value]
    return z.min === z.max ? `${z.min}/km` : `${z.min}–${z.max}/km`
  }
  return `${value}/km`
}

function PaceSelect({ value, onChange, zones, className }: {
  value: string
  onChange: (v: string) => void
  zones: Record<string, PaceZone> | null | undefined
  className: string
}) {
  const isRawPace = value.includes(':') && !zones?.[value]
  if (!zones || Object.keys(zones).length === 0 || isRawPace) {
    return (
      <input value={value} onChange={e => onChange(e.target.value)} placeholder="4:00"
        className={className} />
    )
  }
  return (
    <select value={value} onChange={e => onChange(e.target.value)} className={className}>
      <option value="">—</option>
      {Object.entries(zones).map(([name, zone]) => (
        <option key={name} value={name}>{fmtZoneLabel(name, zone)}</option>
      ))}
    </select>
  )
}

// ─── segment row in edit modal ────────────────────────────────────────────────

function SegmentRow({ seg, idx, onChange, onDelete, paceZones }: {
  seg: Segment; idx: number
  onChange: (s: Segment) => void; onDelete: () => void
  paceZones: Record<string, PaceZone> | null | undefined
}) {
  const inp = 'bg-[#0d1117] border border-[#30363d] rounded px-1.5 py-1 text-xs text-gray-200 focus:outline-none focus:border-[#007AC1] w-full'
  const set = (field: keyof Segment) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const raw = e.target.value
    const num = ['duration_min', 'distance_m', 'multiplier', 'recovery_min'].includes(field)
    onChange({ ...seg, [field]: num ? (raw === '' ? null : Number(raw)) : raw })
  }
  return (
    <tr className="border-b border-[#30363d]/40 last:border-0">
      <td className="py-1 pl-1 pr-2 text-xs text-gray-500 w-5">{idx + 1}</td>
      <td className="py-1 pr-1 w-24">
        <select value={seg.step_type} onChange={set('step_type')} className={inp}>
          {STEP_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </td>
      <td className="py-1 pr-1 w-16">
        <input type="number" min="0" placeholder="dist m" value={seg.distance_m ?? ''} onChange={set('distance_m')} className={inp} />
      </td>
      <td className="py-1 pr-1 w-14">
        <input type="number" min="0" step="0.5" placeholder="min" value={seg.duration_min ?? ''} onChange={set('duration_min')} className={inp} />
      </td>
      <td className="py-1 pr-1 w-28">
        <PaceSelect
          value={seg.target_pace ?? ''}
          onChange={v => onChange({ ...seg, target_pace: v || null })}
          zones={paceZones}
          className={inp}
        />
      </td>
      <td className="py-1 pr-1 w-10">
        <input type="number" min="1" value={seg.multiplier ?? 1} onChange={set('multiplier')} className={inp} />
      </td>
      <td className="py-1 pr-1 w-14">
        <input type="number" min="0" step="0.5" placeholder="rec'" value={seg.recovery_min ?? ''} onChange={set('recovery_min')} className={inp} />
      </td>
      <td className="py-1 w-6 text-center">
        <button onClick={onDelete} className="text-gray-600 hover:text-red-400 transition-colors">
          <Trash2 size={11} />
        </button>
      </td>
    </tr>
  )
}

// ─── edit modal ───────────────────────────────────────────────────────────────

interface EditState {
  session: PlannedSession
  session_type: string
  block: string
  target_distance_km: string
  target_pace_min_per_km: string
  notes: string
  segments: Segment[]
}

function EditModal({ state, liveSession, paceZones, sending, onSave, onClose, onSendToWatch, onDelete, onLink }: {
  state: EditState
  liveSession: PlannedSession
  paceZones: Record<string, PaceZone> | null | undefined
  sending: boolean
  onSave: (s: EditState) => void
  onClose: () => void
  onSendToWatch: () => void
  onDelete: () => void
  onLink: () => void
}) {
  const [form, setForm] = useState<EditState>(state)
  const setField = (field: keyof EditState) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
      setForm(p => ({ ...p, [field]: e.target.value }))

  function updateSeg(idx: number, seg: Segment) {
    setForm(p => { const segs = [...p.segments]; segs[idx] = seg; return { ...p, segments: segs } })
  }
  function deleteSeg(idx: number) {
    setForm(p => ({ ...p, segments: p.segments.filter((_, i) => i !== idx) }))
  }
  function addSeg() {
    setForm(p => ({ ...p, segments: [...p.segments, defaultSegment()] }))
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="bg-[#161b22] border border-[#30363d] rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-gray-100">Edit Session</h3>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-300"><X size={15} /></button>
        </div>

        <div className="flex gap-2">
          <button onClick={onSendToWatch} disabled={sending}
            className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-sm rounded-md border transition-colors disabled:opacity-50 ${
              liveSession.garmin_workout_id
                ? 'bg-blue-500/15 text-blue-400 border-blue-500/30 hover:bg-blue-500/25'
                : 'border-[#30363d] text-gray-300 hover:text-gray-100 hover:border-[#484f58]'
            }`}>
            {sending ? <Loader2 size={14} className="animate-spin" /> : <Watch size={14} />}
            {liveSession.garmin_workout_id ? 'Re-send to watch' : 'Send to watch'}
          </button>
          <button onClick={onLink}
            className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-sm rounded-md border transition-colors ${
              liveSession.activity_id
                ? 'bg-green-500/15 text-green-400 border-green-500/30 hover:bg-green-500/25'
                : 'border-[#30363d] text-gray-300 hover:text-gray-100 hover:border-[#484f58]'
            }`}>
            <Link2 size={14} /> {liveSession.activity_id ? 'Linked to activity' : 'Link to activity'}
          </button>
          <button onClick={onDelete}
            className="flex items-center justify-center gap-1.5 px-3 py-2 text-sm rounded-md border border-[#30363d] text-gray-400 hover:text-red-400 hover:border-red-500/30 transition-colors">
            <Trash2 size={14} /> Delete
          </button>
        </div>

        <div className="grid grid-cols-4 gap-3">
          <div>
            <label className="text-xs text-gray-400 mb-1 block">Block</label>
            <select value={form.block} onChange={setField('block')}
              className="w-full bg-[#0d1117] border border-[#30363d] rounded px-2 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]">
              <option value="">—</option>
              {BLOCKS.map(b => <option key={b} value={b}>{b.charAt(0).toUpperCase() + b.slice(1)}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs text-gray-400 mb-1 block">Session type</label>
            <select value={form.session_type} onChange={setField('session_type')}
              className="w-full bg-[#0d1117] border border-[#30363d] rounded px-2 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]">
              {SESSION_TYPES.map(t => <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs text-gray-400 mb-1 block">Distance (km)</label>
            <input type="number" step="0.1" min="0" value={form.target_distance_km} onChange={setField('target_distance_km')} placeholder="—"
              className="w-full bg-[#0d1117] border border-[#30363d] rounded px-2 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]" />
          </div>
          <div>
            <label className="text-xs text-gray-400 mb-1 block">Target pace</label>
            <PaceSelect
              value={form.target_pace_min_per_km}
              onChange={v => setForm(p => ({ ...p, target_pace_min_per_km: v }))}
              zones={paceZones}
              className="w-full bg-[#0d1117] border border-[#30363d] rounded px-2 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]"
            />
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <label className="text-xs font-medium text-gray-300">Workout steps</label>
            <button onClick={addSeg} className="flex items-center gap-1 text-xs text-[#007AC1] hover:text-[#0069a8] transition-colors">
              <Plus size={11} /> Add step
            </button>
          </div>
          {form.segments.length === 0 ? (
            <p className="text-xs text-gray-600 text-center py-3 border border-dashed border-[#30363d] rounded">
              No steps yet — click "Add step" to build your workout
            </p>
          ) : (
            <div className="bg-[#0d1117] border border-[#30363d] rounded overflow-hidden">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-[#30363d] text-[10px] text-gray-500 uppercase">
                    <th className="py-1.5 pl-1 pr-2 text-left w-5">#</th>
                    <th className="py-1.5 pr-1 text-left w-24">Step</th>
                    <th className="py-1.5 pr-1 text-left w-16">Dist (m)</th>
                    <th className="py-1.5 pr-1 text-left w-14">Dur (min)</th>
                    <th className="py-1.5 pr-1 text-left w-16">Pace</th>
                    <th className="py-1.5 pr-1 text-left w-10">×</th>
                    <th className="py-1.5 pr-1 text-left w-14">Rec (min)</th>
                    <th className="w-6" />
                  </tr>
                </thead>
                <tbody>
                  {form.segments.map((seg, i) => (
                    <SegmentRow key={i} idx={i} seg={seg}
                      paceZones={paceZones}
                      onChange={(s) => updateSeg(i, s)}
                      onDelete={() => deleteSeg(i)} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div>
          <label className="text-xs text-gray-400 mb-1 block">Notes</label>
          <input value={form.notes} onChange={setField('notes')} placeholder="Optional free-text notes"
            className="w-full bg-[#0d1117] border border-[#30363d] rounded px-2 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]" />
        </div>

        <div className="flex gap-2 pt-1">
          <button onClick={() => onSave(form)}
            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 bg-[#007AC1] text-white text-sm rounded-md hover:bg-[#0069a8] transition-colors">
            <Check size={13} /> Save
          </button>
          <button onClick={onClose}
            className="px-3 py-1.5 border border-[#30363d] text-gray-400 text-sm rounded-md hover:text-gray-200 transition-colors">
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── main component ───────────────────────────────────────────────────────────

export default function TrainingPlan() {
  const navigate = useNavigate()
  const [hiddenPlans, setHiddenPlans] = useState<Set<string>>(new Set())
  const [dragging, setDragging] = useState<PlannedSession | null>(null)
  const [dropCell, setDropCell] = useState<string | null>(null)
  const [editing, setEditing] = useState<EditState | null>(null)
  const [linkingSession, setLinkingSession] = useState<PlannedSession | null>(null)
  const qc = useQueryClient()

  const { data: sessions = [] } = useQuery<PlannedSession[]>({
    queryKey: ['plan'],
    queryFn: api.trainingPlan.list,
  })

  const { data: allActivities = [] } = useQuery<Activity[]>({
    queryKey: ['activities-all'],
    queryFn: () => api.activities.list({ limit: 200 }),
    staleTime: 5 * 60 * 1000,
  })

  const activitiesById = useMemo(
    () => Object.fromEntries(allActivities.map(a => [a.id, a])),
    [allActivities]
  )

  const { data: plansMeta = [] } = useQuery<PlanMeta[]>({
    queryKey: ['plans'],
    queryFn: api.plans.list,
  })

  const { data: weatherByDate = {} } = useQuery<Record<string, { temp_8am: number | null; will_rain: boolean }>>({
    queryKey: ['weather-calendar'],
    queryFn: api.weatherCalendar.get,
    staleTime: 30 * 60 * 1000,
  })

  const planNames = plansMeta.map(p => p.name)
  const plansByName = useMemo(() => Object.fromEntries(plansMeta.map(p => [p.name, p])), [plansMeta])
  const planColors = usePlanColors(planNames)
  const hasMultiplePlans = planNames.length > 1
  const [zonesModal, setZonesModal] = useState<string | null>(null)
  const [showWizard, setShowWizard] = useState(false)

  const { data: confidence } = useQuery({
    queryKey: ['plan-confidence'],
    queryFn: api.trainingPlan.confidence,
    refetchInterval: 5 * 60 * 1000,
    staleTime: 60 * 1000,
  })

  const visibleSessions = useMemo(() =>
    hiddenPlans.size
      ? sessions.filter(s => !s.plan_name || !hiddenPlans.has(s.plan_name))
      : sessions,
    [sessions, hiddenPlans])

  const sessionsByDate = useMemo(() => {
    const map: Record<string, PlannedSession[]> = {}
    for (const s of visibleSessions) {
      const key = s.date.split('T')[0]
      if (!map[key]) map[key] = []
      map[key].push(s)
    }
    return map
  }, [visibleSessions])

  const activityDateStrings = useMemo(() => allActivities.map(a => a.start_time.slice(0, 10)), [allActivities])
  const months = useMonths(sessions, activityDateStrings)

  const [currentMonthIdx, setCurrentMonthIdx] = useState(0)
  const monthInitRef = useRef(false)
  useEffect(() => {
    if (!months.length || monthInitRef.current) return
    monthInitRef.current = true
    const todayStr = format(new Date(), 'yyyy-MM')
    const idx = months.findIndex(m => format(m.monthStart, 'yyyy-MM') === todayStr)
    if (idx >= 0) setCurrentMonthIdx(idx)
  }, [months])

  const activitiesByDate = useMemo(() => {
    const map: Record<string, Activity[]> = {}
    for (const a of allActivities) {
      const key = a.start_time.slice(0, 10)
      if (!map[key]) map[key] = []
      map[key].push(a)
    }
    return map
  }, [allActivities])

  function togglePlan(name: string) {
    setHiddenPlans(prev => {
      const next = new Set(prev)
      next.has(name) ? next.delete(name) : next.add(name)
      return next
    })
  }

  async function deletePlan(name: string) {
    if (!confirm(`Delete all sessions from plan "${name}"?`)) return
    await api.trainingPlan.deleteByPlan(name)
    qc.invalidateQueries({ queryKey: ['plan'] })
    qc.invalidateQueries({ queryKey: ['plans'] })
  }

  async function handleSaveZones(planName: string, zones: Record<string, PaceZone>) {
    await api.plans.upsert(planName, zones)
    setZonesModal(null)
    qc.invalidateQueries({ queryKey: ['plans'] })
  }

  async function handleDrop(weekStart: Date, dayIndex: number) {
    if (!dragging) return
    const newDate = format(addDays(weekStart, dayIndex), 'yyyy-MM-dd')
    const prev = dragging
    setDragging(null); setDropCell(null)
    await api.trainingPlan.patch(prev.id, { date: newDate })
    qc.invalidateQueries({ queryKey: ['plan'] })
  }

  function openEdit(s: PlannedSession) {
    const segments: Segment[] = s.segments ? [...s.segments] : []
    setEditing({
      session: s,
      session_type: s.session_type,
      block: s.block ?? '',
      target_distance_km: s.target_distance_km?.toString() ?? '',
      target_pace_min_per_km: s.target_pace_min_per_km ?? '',
      notes: s.notes ?? '',
      segments,
    })
  }

  async function handleSave(form: EditState) {
    await api.trainingPlan.patch(form.session.id, {
      session_type: form.session_type,
      block: form.block || null,
      target_distance_km: form.target_distance_km ? parseFloat(form.target_distance_km) : null,
      target_pace_min_per_km: form.target_pace_min_per_km || null,
      notes: form.notes || null,
      segments: form.segments.length ? form.segments : null,
    })
    setEditing(null)
    qc.invalidateQueries({ queryKey: ['plan'] })
  }

  async function handleDelete(s: PlannedSession) {
    if (!confirm('Delete this session?')) return
    await api.trainingPlan.deleteOne(s.id)
    setEditing(prev => (prev?.session.id === s.id ? null : prev))
    qc.invalidateQueries({ queryKey: ['plan'] })
  }

  const [sendingId, setSendingId] = useState<number | null>(null)
  async function handleSendToWatch(s: PlannedSession) {
    setSendingId(s.id)
    try {
      await api.trainingPlan.sendToWatch(s.id)
      qc.invalidateQueries({ queryKey: ['plan'] })
    } catch (e: any) {
      alert(e?.message || 'Failed to send workout to your watch. Make sure Garmin is connected in Settings.')
    } finally {
      setSendingId(null)
    }
  }

  async function handleLinkActivity(activityId: number | null) {
    if (!linkingSession) return
    await api.trainingPlan.linkActivity(linkingSession.id, activityId)
    setLinkingSession(null)
    qc.invalidateQueries({ queryKey: ['plan'] })
  }

  return (
    <div className="space-y-4">
      {editing && (
        <EditModal
          state={editing}
          liveSession={sessions.find(s => s.id === editing.session.id) ?? editing.session}
          paceZones={editing.session.plan_name ? plansByName[editing.session.plan_name]?.pace_zones : null}
          sending={sendingId === editing.session.id}
          onSave={handleSave}
          onClose={() => setEditing(null)}
          onSendToWatch={() => handleSendToWatch(editing.session)}
          onDelete={() => handleDelete(editing.session)}
          onLink={() => { setLinkingSession(editing.session); setEditing(null) }}
        />
      )}
      {linkingSession && (
        <LinkActivityModal
          session={linkingSession}
          activities={allActivities}
          onLink={handleLinkActivity}
          onClose={() => setLinkingSession(null)}
        />
      )}

      {showWizard && (
        <PlanWizard
          onClose={() => setShowWizard(false)}
          onDone={() => {
            setShowWizard(false)
            qc.invalidateQueries({ queryKey: ['plan'] })
            qc.invalidateQueries({ queryKey: ['plans'] })
            qc.invalidateQueries({ queryKey: ['plan-confidence'] })
          }}
        />
      )}

      {/* toolbar */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold text-gray-100">Training Plan</h1>
          {confidence?.score != null && (() => {
            const colorMap: Record<string, string> = {
              green: 'bg-green-500/15 border-green-500/30 text-green-300',
              yellow: 'bg-yellow-500/15 border-yellow-500/30 text-yellow-300',
              orange: 'bg-orange-500/15 border-orange-500/30 text-orange-300',
              red: 'bg-red-500/15 border-red-500/30 text-red-300',
            }
            const dotMap: Record<string, string> = {
              green: 'bg-green-400', yellow: 'bg-yellow-400',
              orange: 'bg-orange-400', red: 'bg-red-400',
            }
            const cls = colorMap[confidence.color] ?? colorMap.gray
            const dot = dotMap[confidence.color] ?? 'bg-gray-400'
            return (
              <div title={confidence.details?.join(' · ')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium cursor-default ${cls}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${dot}`} />
                {confidence.label} · {confidence.score}%
                <span className="opacity-50 text-[10px]">{confidence.completed}/{confidence.total}</span>
              </div>
            )
          })()}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowWizard(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-[#007AC1] text-white text-sm rounded-md hover:bg-[#0069a8] transition-colors">
            <Sparkles size={13} /> AI Plan
          </button>
        </div>
      </div>

      {/* plan chips */}
      {plansMeta.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs text-gray-500">Plans:</span>
          {plansMeta.map(plan => {
            const color = planColors[plan.name]
            const hidden = hiddenPlans.has(plan.name)
            const zoneCount = plan.pace_zones ? Object.keys(plan.pace_zones).length : 0
            return (
              <div key={plan.name}
                className={`flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full border text-xs font-medium transition-all ${hidden ? 'opacity-40' : 'opacity-100'}`}
                style={{ borderColor: color + '60', backgroundColor: color + '18', color }}
              >
                <span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ backgroundColor: color }} />
                <button onClick={() => togglePlan(plan.name)} className="hover:opacity-80">
                  {plan.name}
                </button>
                <span className="opacity-40 text-[10px]">{zoneCount > 0 ? `${zoneCount}z` : 'no zones'}</span>
                <button onClick={() => setZonesModal(plan.name)}
                  className="opacity-50 hover:opacity-100 transition-colors p-0.5"
                  title="Edit pace zones">
                  <Settings2 size={11} />
                </button>
                <button onClick={() => deletePlan(plan.name)}
                  className="opacity-40 hover:opacity-100 hover:text-red-400 transition-colors p-0.5"
                  title={`Delete plan "${plan.name}"`}>
                  <X size={10} />
                </button>
              </div>
            )
          })}
        </div>
      )}

      {zonesModal && (
        <ZonesModal
          planName={zonesModal}
          initial={plansByName[zonesModal]?.pace_zones ?? null}
          onSave={(zones) => handleSaveZones(zonesModal, zones)}
          onClose={() => setZonesModal(null)}
        />
      )}

      {/* calendar */}
      {months.length === 0 ? (
        <p className="text-gray-500 text-sm text-center py-16">
          No plan yet — use AI Plan to generate one.
        </p>
      ) : (() => {
        const monthData = months[currentMonthIdx]
        if (!monthData) return null
        const { monthStart, weeks } = monthData

        return (
          <div className="bg-[#161b22] border border-[#30363d] rounded-lg overflow-hidden">
            {/* month header with navigation */}
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-[#30363d] bg-[#0d1117]/40">
              <button
                onClick={() => setCurrentMonthIdx(i => Math.max(0, i - 1))}
                disabled={currentMonthIdx === 0}
                className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-gray-200 disabled:opacity-20 disabled:cursor-not-allowed transition-colors">
                <ChevronLeft size={14} />
              </button>
              <span className="text-sm font-semibold text-gray-200 tracking-wide">
                {format(monthStart, 'MMMM yyyy')}
                <span className="ml-2 text-[10px] font-normal text-gray-600">
                  {currentMonthIdx + 1} / {months.length}
                </span>
              </span>
              <button
                onClick={() => setCurrentMonthIdx(i => Math.min(months.length - 1, i + 1))}
                disabled={currentMonthIdx === months.length - 1}
                className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-gray-200 disabled:opacity-20 disabled:cursor-not-allowed transition-colors">
                <ChevronRight size={14} />
              </button>
            </div>

            {/* day headers */}
            <div className="grid grid-cols-7 border-b border-[#30363d]/60">
              {DAYS_SHORT.map(d => (
                <div key={d} className="py-1.5 text-[10px] font-medium text-gray-500 uppercase text-center">
                  {d}
                </div>
              ))}
            </div>

            {/* week rows */}
            {weeks.map(({ weekStart, block, showBlockBanner }) => {
              const weekKey = format(weekStart, 'yyyy-MM-dd')
              const bStyle = block ? BLOCK_STYLES[block] : null
              const weekEnd = addDays(weekStart, 6)
              const weekKm = visibleSessions
                .filter(s => { const d = parseISO(s.date); return d >= weekStart && d <= weekEnd })
                .reduce((sum, s) => sum + (s.target_distance_km ?? 0), 0)
              const weekActualKm = allActivities
                .filter(a => { const d = parseISO(a.start_time); return d >= weekStart && d <= weekEnd })
                .reduce((sum, a) => sum + (a.distance_m ?? 0) / 1000, 0)
              const weekTotals = (weekKm > 0 || weekActualKm > 0) && (
                <span className="text-[10px] font-mono whitespace-nowrap">
                  {weekKm > 0 && <span className="opacity-60">{weekKm.toFixed(0)}km planned</span>}
                  {weekKm > 0 && weekActualKm > 0 && <span className="opacity-40"> · </span>}
                  {weekActualKm > 0 && <span className="text-green-400 font-semibold">{weekActualKm.toFixed(0)}km done</span>}
                </span>
              )
              return (
                <div key={weekKey}>
                  {/* block transition banner — or plain week totals bar */}
                  {showBlockBanner && bStyle ? (
                    <div className={`flex items-center justify-between px-4 py-1.5 border-b ${bStyle.badge} border-t border-[#30363d]/40`}>
                      <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${bStyle.dot}`} />
                        <span className="text-xs font-bold tracking-widest">{bStyle.label} BLOCK</span>
                      </div>
                      {weekTotals}
                    </div>
                  ) : weekTotals ? (
                    <div className="flex justify-end px-4 py-0.5 border-b border-[#30363d]/20">
                      {weekTotals}
                    </div>
                  ) : null}
                  <div
                    className="grid grid-cols-7 border-b border-[#30363d]/30 last:border-0"
                    style={{ minHeight: 72 }}>
                    {Array.from({ length: 7 }, (_, i) => {
                      const cellDate = addDays(weekStart, i)
                      const inMonth  = isSameMonth(cellDate, monthStart)
                      const cellKey  = `${weekKey}-${i}`
                      const today    = isToday(cellDate)
                      const isDropTgt = dropCell === cellKey && dragging !== null
                      const dateStr  = format(cellDate, 'yyyy-MM-dd')
                      const daySessions = sessionsByDate[dateStr] ?? []
                      const dayActivities = activitiesByDate[dateStr] ?? []
                      const wx = weatherByDate[dateStr]

                      return (
                        <div key={cellKey}
                          className={[
                            'px-1 py-1 border-r border-[#30363d]/20 last:border-r-0 min-h-[72px] transition-colors',
                            !inMonth ? 'bg-[#0d1117]/30' : '',
                            today ? 'bg-[#007AC1]/8 ring-1 ring-inset ring-[#007AC1]/30' : '',
                            isDropTgt ? 'bg-[#007AC1]/15 ring-1 ring-inset ring-[#007AC1]/40' : '',
                          ].join(' ')}
                          onDragOver={(e) => { e.preventDefault(); setDropCell(cellKey) }}
                          onDragLeave={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropCell(null)
                          }}
                          onDrop={() => handleDrop(weekStart, i)}
                        >
                          {/* date row: weather left, date number right */}
                          <div className="flex items-center justify-between mb-0.5">
                            <div className="flex items-center gap-0.5 min-w-0">
                              {wx ? (
                                <>
                                  {wx.will_rain
                                    ? <CloudRain size={9} className="text-blue-400 flex-shrink-0" />
                                    : <Sun size={9} className="text-yellow-400 flex-shrink-0" />
                                  }
                                  {wx.temp_8am !== null && (
                                    <span className="text-[9px] text-gray-500 leading-none">{wx.temp_8am}°</span>
                                  )}
                                </>
                              ) : <span className="w-3" />}
                            </div>
                            {today ? (
                              <span className="flex-shrink-0 w-4 h-4 rounded-full bg-[#007AC1] flex items-center justify-center text-[9px] font-bold text-white">
                                {format(cellDate, 'd')}
                              </span>
                            ) : (
                              <span className={`text-[10px] flex-shrink-0 ${inMonth ? 'text-gray-500' : 'text-gray-700'}`}>
                                {format(cellDate, 'd')}
                              </span>
                            )}
                          </div>

                          <div className="flex flex-col gap-0.5">
                            {/* planned sessions */}
                            {daySessions.map((s) => {
                              const colorCls = SESSION_COLORS[s.session_type] ?? 'bg-gray-500/20 text-gray-300 border-gray-500/40'
                              const planColor = hasMultiplePlans && s.plan_name ? planColors[s.plan_name] : null
                              const segs = s.segments ?? []
                              const planZones = s.plan_name ? plansByName[s.plan_name]?.pace_zones : null
                              const zone = planZones
                                ? (planZones[s.target_pace_min_per_km ?? ''] ?? planZones[s.session_type])
                                : undefined
                              const linkedAct = s.activity_id ? activitiesById[s.activity_id] : null

                              return (
                                <div key={s.id} draggable
                                  onDragStart={() => setDragging(s)}
                                  onDragEnd={() => { setDragging(null); setDropCell(null) }}
                                  onClick={() => openEdit(s)}
                                  className={[
                                    'group relative rounded border px-1.5 py-1 text-[11px] leading-tight cursor-pointer active:cursor-grabbing select-none transition-opacity overflow-hidden',
                                    colorCls,
                                    dragging?.id === s.id ? 'opacity-40' : 'opacity-100',
                                  ].join(' ')}
                                >
                                  {planColor && (
                                    <div className="absolute left-0 top-0 bottom-0 w-0.5"
                                      style={{ backgroundColor: planColor }} />
                                  )}
                                  {linkedAct && (
                                    <div
                                      className="absolute -left-1.5 -top-1.5 w-4 h-4 rounded-full bg-green-500 flex items-center justify-center ring-2 ring-[#0d1117] shadow-sm z-20"
                                      title={`Completed · ${linkedAct.distance_m ? `${(linkedAct.distance_m / 1000).toFixed(1)}km` : linkedAct.name}`}
                                    >
                                      <Check size={10} className="text-white" strokeWidth={3} />
                                    </div>
                                  )}
                                  <div className="absolute top-0.5 right-0.5 hidden group-hover:flex gap-0.5 z-10">
                                    <button onPointerDown={(e) => e.stopPropagation()}
                                      onClick={(e) => { e.stopPropagation(); setLinkingSession(s) }}
                                      className={`p-0.5 rounded hover:bg-white/10 transition-opacity ${s.activity_id ? 'opacity-100 text-green-400' : 'opacity-60 hover:opacity-100'}`}
                                      title="Link to activity">
                                      <Link2 size={9} />
                                    </button>
                                    <button onPointerDown={(e) => e.stopPropagation()}
                                      onClick={(e) => { e.stopPropagation(); handleSendToWatch(s) }}
                                      disabled={sendingId === s.id}
                                      className={`p-0.5 rounded hover:bg-white/10 transition-opacity ${s.garmin_workout_id ? 'opacity-100 text-blue-400' : 'opacity-60 hover:opacity-100'}`}
                                      title={s.garmin_workout_id ? 'Re-send to watch' : 'Send to my watch'}>
                                      {sendingId === s.id ? <Loader2 size={9} className="animate-spin" /> : <Watch size={9} />}
                                    </button>
                                    <button onPointerDown={(e) => e.stopPropagation()}
                                      onClick={(e) => { e.stopPropagation(); handleDelete(s) }}
                                      className="p-0.5 rounded hover:bg-red-500/20 opacity-60 hover:opacity-100 hover:text-red-400 transition-all">
                                      <Trash2 size={9} />
                                    </button>
                                  </div>
                                  <div className="font-semibold capitalize pr-8">{s.session_type}</div>
                                  {zone && (
                                    <div className="text-[9px] opacity-60 font-mono mt-0.5">
                                      {zone.min === zone.max ? zone.min : `${zone.min}–${zone.max}`}
                                      <span className="opacity-70">/km</span>
                                    </div>
                                  )}
                                  {segs.length > 0 ? (
                                    <table className="mt-0.5 w-full border-collapse">
                                      <tbody>
                                        {segs.map((seg, si) => (
                                          <tr key={si} className="border-t border-current/10 first:border-0">
                                            <td className="py-0.5 pr-1 text-[9px] opacity-50 w-3">{si + 1}</td>
                                            <td className="py-0.5 pr-1 text-[10px] font-medium w-8 whitespace-nowrap">
                                              {STEP_LABELS[seg.step_type] ?? seg.step_type}
                                            </td>
                                            <td className="py-0.5 pr-1 text-[10px] opacity-80 whitespace-nowrap">
                                              {seg.distance_m ? `${seg.distance_m}m` : seg.duration_min ? `${seg.duration_min}'` : ''}
                                            </td>
                                            <td className="py-0.5 pr-1 text-[10px] opacity-70 whitespace-nowrap">
                                              {seg.target_pace ? `@${resolvePaceDisplay(seg.target_pace, planZones) ?? seg.target_pace}` : ''}
                                            </td>
                                            <td className="py-0.5 pr-1 text-[10px] opacity-70 whitespace-nowrap">
                                              {(seg.multiplier ?? 1) > 1 ? `×${seg.multiplier}` : ''}
                                            </td>
                                            <td className="py-0.5 text-[10px] opacity-50 whitespace-nowrap">
                                              {seg.recovery_min ? `+${seg.recovery_min}'` : ''}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  ) : (
                                    <>
                                      <table className="mt-0.5 w-full border-collapse">
                                        <tbody>
                                          <tr>
                                            <td className="py-0.5 pr-1 text-[9px] opacity-50 w-3">1</td>
                                            <td className="py-0.5 pr-1 text-[10px] font-medium w-8 whitespace-nowrap capitalize">
                                              {s.session_type === 'long' ? 'LSD' : s.session_type}
                                            </td>
                                            <td className="py-0.5 pr-1 text-[10px] opacity-80 whitespace-nowrap">
                                              {s.target_distance_km ? `${s.target_distance_km}km` : s.target_duration_min ? `${s.target_duration_min}'` : ''}
                                            </td>
                                            <td className="py-0.5 text-[10px] opacity-70 whitespace-nowrap">
                                              {s.target_pace_min_per_km ? `@${resolvePaceDisplay(s.target_pace_min_per_km, planZones) ?? s.target_pace_min_per_km}` : ''}
                                            </td>
                                          </tr>
                                        </tbody>
                                      </table>
                                      {s.notes && (
                                        <div className="mt-0.5 text-[10px] opacity-70 font-mono">{s.notes}</div>
                                      )}
                                    </>
                                  )}
                                  {linkedAct && (
                                    <div className="mt-1 pt-1 border-t border-current/10">
                                      <div className="flex items-center justify-between gap-1">
                                        <div className="flex items-center gap-1 text-[9px] text-green-400 min-w-0">
                                          <Check size={8} className="shrink-0" />
                                          {linkedAct.distance_m && (
                                            <span>{(linkedAct.distance_m / 1000).toFixed(1)} km</span>
                                          )}
                                          {linkedAct.avg_pace_sec_per_km && (
                                            <span>· {fmtPaceSec(linkedAct.avg_pace_sec_per_km)}</span>
                                          )}
                                          {linkedAct.avg_hr && (
                                            <span>· {linkedAct.avg_hr}bpm</span>
                                          )}
                                        </div>
                                        <button
                                          onPointerDown={e => e.stopPropagation()}
                                          onClick={e => { e.stopPropagation(); navigate(`/debrief/${linkedAct.id}`) }}
                                          className="text-[8px] text-[#007AC1] hover:text-[#0069a8] shrink-0 transition-colors">
                                          debrief →
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                  {hasMultiplePlans && s.plan_name && (
                                    <div className="mt-0.5 text-[8px] opacity-50 truncate">{s.plan_name}</div>
                                  )}
                                </div>
                              )
                            })}

                            {/* actual activities for this day */}
                            {dayActivities.map(act => (
                              <button key={act.id}
                                onClick={() => navigate(`/activities/${act.id}`)}
                                className="w-full flex items-center gap-1 text-left rounded border px-1.5 py-0.5 text-[10px] font-medium bg-green-500/10 border-green-500/30 text-green-300 hover:bg-green-500/20 hover:border-green-500/50 transition-colors truncate">
                                <Check size={10} className="text-green-400 shrink-0" strokeWidth={3} />
                                <span className="truncate">
                                  {act.distance_m ? `${(act.distance_m / 1000).toFixed(1)}km` : act.name}
                                  {act.avg_pace_sec_per_km ? ` · ${fmtPaceSec(act.avg_pace_sec_per_km)}` : ''}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        )
      })()}
    </div>
  )
}
