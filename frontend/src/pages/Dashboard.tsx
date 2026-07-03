import { useQuery } from '@tanstack/react-query'
import {
  AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer,
  BarChart, Bar, Legend, LineChart, Line, ReferenceLine,
} from 'recharts'
import { format, parseISO, differenceInCalendarDays } from 'date-fns'
import { api } from '../api/client'
import type { PerformancePoint, HrvPoint, OfficialLt, HrZoneDistribution, EfficiencyPoint } from '../api/client'
import StatCard from '../components/StatCard'
import ChartPanel from '../components/ChartPanel'
import YearHeatmap from '../components/YearHeatmap'

// ── helpers ──────────────────────────────────────────────────────────────────

function fmtPace(secPerKm: number | null) {
  if (!secPerKm) return '—'
  return `${Math.floor(secPerKm / 60)}:${String(Math.floor(secPerKm % 60)).padStart(2, '0')}/km`
}

function fmtTime(totalSec: number) {
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = Math.round(totalSec % 60)
  if (h > 0) return `${h}h${String(m).padStart(2, '0')}'${String(s).padStart(2, '0')}"`
  return `${m}'${String(s).padStart(2, '0')}"`
}

// Riegel formula: T2 = T1 * (D2/D1)^1.06
function riegel(t1Sec: number, d1m: number, d2m: number) {
  return t1Sec * Math.pow(d2m / d1m, 1.06)
}

// VMA (vVO2Max) from VO2Max: VO2 cost of running ≈ 3.5 ml/kg/min per km/h
function vo2ToVma(vo2max: number): number {
  return vo2max / 3.5
}

function kmhToPace(kmh: number): string {
  return fmtPace(3600 / kmh)
}

const VMA_ZONES: { label: string; pctMin: number; pctMax: number; hrPctMin: number; hrPctMax: number; color: string; bg: string; desc: string }[] = [
  { label: 'Récupération',           pctMin: 55,  pctMax: 65,  hrPctMin: 60, hrPctMax: 70,  color: 'text-gray-300',   bg: 'bg-[#0d1117]',        desc: 'Footing très lent' },
  { label: 'Endurance fondamentale', pctMin: 65,  pctMax: 75,  hrPctMin: 70, hrPctMax: 80,  color: 'text-blue-300',   bg: 'bg-blue-950/30',      desc: 'Aérobie de base' },
  { label: 'Allure marathon',        pctMin: 75,  pctMax: 82,  hrPctMin: 80, hrPctMax: 87,  color: 'text-teal-300',   bg: 'bg-teal-950/30',      desc: 'Seuil aérobie haut' },
  { label: 'Seuil / Semi',           pctMin: 82,  pctMax: 88,  hrPctMin: 87, hrPctMax: 93,  color: 'text-green-300',  bg: 'bg-green-950/30',     desc: 'Lactate threshold' },
  { label: 'Allure 10K',             pctMin: 88,  pctMax: 93,  hrPctMin: 93, hrPctMax: 96,  color: 'text-yellow-300', bg: 'bg-yellow-950/30',    desc: 'Tempo intensif' },
  { label: 'Allure 5K',              pctMin: 93,  pctMax: 97,  hrPctMin: 96, hrPctMax: 98,  color: 'text-orange-300', bg: 'bg-orange-950/30',    desc: 'Sous-VMA' },
  { label: 'VMA (100%)',             pctMin: 97,  pctMax: 103, hrPctMin: 98, hrPctMax: 100, color: 'text-red-300',    bg: 'bg-red-950/30',       desc: 'Intervalles courts' },
  { label: 'Supra-VMA',             pctMin: 105, pctMax: 120, hrPctMin: 100, hrPctMax: 100, color: 'text-purple-300', bg: 'bg-purple-950/30',    desc: 'Anaérobie / vitesse' },
]

const RACE_DISTANCES: { label: string; meters: number }[] = [
  { label: '1K', meters: 1000 },
  { label: '1 mi', meters: 1609 },
  { label: '5K', meters: 5000 },
  { label: '10K', meters: 10000 },
  { label: '15K', meters: 15000 },
  { label: 'Semi (21.1K)', meters: 21097 },
  { label: '30K', meters: 30000 },
  { label: 'Marathon', meters: 42195 },
]

const PR_DISTANCES: Record<string, number> = {
  '1k': 1000, '1km': 1000,
  '1mi': 1609, '1mile': 1609,
  '5k': 5000, '5km': 5000,
  '10k': 10000, '10km': 10000,
  '15k': 15000, '15km': 15000,
  'hm': 21097, 'half': 21097, 'semi': 21097, '21k': 21097, '21.1k': 21097,
  '30k': 30000, '30km': 30000,
  'marathon': 42195, 'm': 42195, '42k': 42195,
}

function parsePrTime(t: string): number {
  const parts = t.split(':').map(Number)
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  return parts[0]
}

const HR_ZONE_META = [
  { zone: 1, label: 'Recovery', color: '#6b7280' },
  { zone: 2, label: 'Easy', color: '#3b82f6' },
  { zone: 3, label: 'Aerobic', color: '#10b981' },
  { zone: 4, label: 'Threshold', color: '#f97316' },
  { zone: 5, label: 'VO2max', color: '#ef4444' },
]

// Consecutive-day run streaks from a sparse (run-days-only) calendar
function computeStreaks(days: { date: string; km: number }[]) {
  if (!days.length) return { current: 0, longest: 0 }
  const dates = [...days].map(d => d.date).sort()
  let longest = 1
  let run = 1
  for (let i = 1; i < dates.length; i++) {
    run = differenceInCalendarDays(parseISO(dates[i]), parseISO(dates[i - 1])) === 1 ? run + 1 : 1
    if (run > longest) longest = run
  }
  const lastDate = parseISO(dates[dates.length - 1])
  let current = 0
  if (differenceInCalendarDays(new Date(), lastDate) <= 1) {
    current = 1
    for (let i = dates.length - 1; i > 0; i--) {
      if (differenceInCalendarDays(parseISO(dates[i]), parseISO(dates[i - 1])) === 1) current += 1
      else break
    }
  }
  return { current, longest }
}

function SectionHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="flex items-baseline gap-2 pt-2">
      <h2 className="text-[11px] font-semibold text-gray-500 uppercase tracking-widest whitespace-nowrap">{title}</h2>
      {subtitle && <span className="text-[11px] text-gray-700 whitespace-nowrap">· {subtitle}</span>}
      <div className="flex-1 h-px bg-[#30363d]" />
    </div>
  )
}

// ── subcomponents ─────────────────────────────────────────────────────────────

function HrvStatus({ status }: { status: string | null }) {
  const colors: Record<string, string> = {
    BALANCED: 'text-green-400',
    UNBALANCED: 'text-red-400',
    POOR: 'text-red-500',
  }
  return (
    <span className={`text-xs font-medium ${colors[status ?? ''] ?? 'text-gray-400'}`}>
      {status ?? '—'}
    </span>
  )
}

function VmaSection({ vo2max, maxHr }: { vo2max: number | null; maxHr: number | null }) {
  if (vo2max === null) {
    return (
      <p className="text-xs text-gray-500 py-4 text-center">
        VMA calculée depuis VO2Max — synchronisez des activités avec données VO2Max pour l'afficher.
      </p>
    )
  }

  const vma = vo2ToVma(vo2max)

  return (
    <div>
      <div className="flex items-baseline gap-3 mb-1">
        <span className="text-2xl font-bold text-purple-300">{vma.toFixed(1)} km/h</span>
        <span className="text-sm text-gray-500">VMA estimée (VO2Max {vo2max.toFixed(1)} ml/kg/min)</span>
      </div>
      {maxHr !== null && (
        <p className="text-xs text-gray-500 mb-4">
          FC max : <span className="text-red-400 font-medium">{maxHr} bpm</span>
          <span className="text-gray-600 ml-2">(mesuré sur vos sorties)</span>
        </p>
      )}
      {maxHr === null && <div className="mb-4" />}

      <div className="grid grid-cols-1 gap-1">
        {VMA_ZONES.map(z => {
          const speedMin = vma * z.pctMin / 100
          const speedMax = vma * z.pctMax / 100
          const hrMin = maxHr ? Math.round(maxHr * z.hrPctMin / 100) : null
          const hrMax = maxHr ? Math.round(maxHr * z.hrPctMax / 100) : null
          const isSupra = z.pctMin >= 105
          return (
            <div key={z.label} className={`grid grid-cols-12 items-center px-3 py-2 rounded text-xs ${z.bg}`}>
              <span className={`col-span-4 font-medium ${z.color}`}>{z.label}</span>
              <span className="col-span-2 text-gray-500">{z.pctMin}–{z.pctMax}%<span className="text-gray-600"> VMA</span></span>
              <span className="col-span-3 font-mono text-gray-200">
                {isSupra ? `< ${kmhToPace(speedMin)}` : `${kmhToPace(speedMax)} – ${kmhToPace(speedMin)}`}
              </span>
              <span className="col-span-3 font-mono text-right">
                {hrMin !== null && hrMax !== null ? (
                  isSupra ? (
                    <span className="text-red-400">&gt; {hrMin} bpm</span>
                  ) : hrMin === hrMax ? (
                    <span className="text-red-300">{hrMin} bpm</span>
                  ) : (
                    <span className="text-red-300">{hrMin}–{hrMax} <span className="text-gray-500">bpm</span></span>
                  )
                ) : (
                  <span className="text-gray-600">{z.hrPctMin}{isSupra ? '+ ' : `–${z.hrPctMax} `}% FC<sub>max</sub></span>
                )}
              </span>
            </div>
          )
        })}
      </div>

      <p className="mt-3 text-xs text-gray-600">
        Allures en min/km · VMA = VO2Max ÷ 3.5 · %FC<sub>max</sub> basé sur la science de l'entraînement
        {maxHr === null && ' · Renseignez votre profil ou synchronisez des activités pour voir les BPM'}
      </p>
    </div>
  )
}

function RacePredictor({ prs }: { prs: { distance: string; time: string }[] }) {
  // Find best PR to use as reference (prefer 10K or 5K)
  const ordered = ['10k', '10km', '5k', '5km', 'hm', 'half', 'marathon', '1k']
  let refSec = 0
  let refMeters = 0
  let refLabel = ''

  for (const key of ordered) {
    const pr = prs.find(p => p.distance.toLowerCase().replace(/\s/g, '') === key)
    if (pr) {
      const meters = PR_DISTANCES[key]
      if (meters) {
        refSec = parsePrTime(pr.time)
        refMeters = meters
        refLabel = `${pr.distance} in ${pr.time}`
        break
      }
    }
  }

  // Fallback: use any PR
  if (!refSec) {
    for (const pr of prs) {
      const key = pr.distance.toLowerCase().replace(/\s/g, '')
      const meters = PR_DISTANCES[key]
      if (meters && pr.time) {
        refSec = parsePrTime(pr.time)
        refMeters = meters
        refLabel = `${pr.distance} in ${pr.time}`
        break
      }
    }
  }

  if (!refSec) {
    return (
      <div className="text-xs text-gray-500 py-4 text-center">
        Add PRs in your Profile to see race predictions.
      </div>
    )
  }

  return (
    <div>
      <p className="text-xs text-gray-500 mb-3">Based on PR: {refLabel}</p>
      <div className="grid grid-cols-2 gap-2">
        {RACE_DISTANCES.map(({ label, meters }) => {
          const predicted = riegel(refSec, refMeters, meters)
          const pace = predicted / (meters / 1000)
          const isRef = Math.abs(meters - refMeters) < 1
          return (
            <div
              key={label}
              className={`flex items-center justify-between px-3 py-2 rounded text-xs
                ${isRef ? 'bg-blue-900/30 border border-blue-800/50' : 'bg-[#0d1117]'}`}
            >
              <span className="text-gray-400 w-24">{label}</span>
              <span className="text-gray-100 font-mono">{fmtTime(predicted)}</span>
              <span className="text-gray-500 font-mono w-20 text-right">{fmtPace(pace)}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function HrZoneBar({ data }: { data: HrZoneDistribution | undefined }) {
  if (!data || data.total_hours === 0) {
    return (
      <p className="text-xs text-gray-500 py-6 text-center">
        No HR zone data in this window yet.
      </p>
    )
  }
  return (
    <div>
      <div className="flex h-4 rounded overflow-hidden mb-3 bg-[#0d1117]">
        {data.zones.map(z => z.pct > 0 && (
          <div
            key={z.zone}
            style={{ width: `${z.pct}%`, background: HR_ZONE_META[z.zone - 1].color }}
            title={`${HR_ZONE_META[z.zone - 1].label}: ${z.pct}%`}
          />
        ))}
      </div>
      <div className="grid grid-cols-5 gap-2">
        {data.zones.map(z => {
          const meta = HR_ZONE_META[z.zone - 1]
          return (
            <div key={z.zone} className="text-center">
              <div className="flex items-center justify-center gap-1 mb-0.5">
                <span className="w-2 h-2 rounded-sm shrink-0" style={{ background: meta.color }} />
                <span className="text-[10px] text-gray-500">Z{z.zone} {meta.label}</span>
              </div>
              <p className="text-sm font-semibold text-gray-200">{z.pct}%</p>
              <p className="text-[10px] text-gray-600">{(z.seconds / 3600).toFixed(1)}h</p>
            </div>
          )
        })}
      </div>
      <p className="mt-3 text-xs text-gray-600">
        {data.total_hours}h total over the last {data.weeks} weeks · a polarized plan spends most of its time in Z1–Z2
      </p>
    </div>
  )
}

function PrTimeline({ prs }: { prs: { distance: string; time: string; date: string | null }[] }) {
  if (!prs.length) {
    return <p className="text-xs text-gray-500 py-4 text-center">No PRs yet — add them in your Profile.</p>
  }
  const dated = [...prs].filter(p => p.date).sort((a, b) => (a.date! < b.date! ? 1 : -1))
  const undated = prs.filter(p => !p.date)
  return (
    <div className="space-y-1.5">
      {[...dated, ...undated].map(pr => (
        <div key={pr.distance} className="flex items-center justify-between px-3 py-2 rounded text-xs bg-[#0d1117]">
          <span className="text-gray-400 w-28">{pr.distance}</span>
          <span className="text-gray-100 font-mono">{pr.time}</span>
          <span className="text-gray-600 font-mono w-24 text-right">
            {pr.date ? format(parseISO(pr.date), 'MMM d, yyyy') : '—'}
          </span>
        </div>
      ))}
    </div>
  )
}

// ── main component ────────────────────────────────────────────────────────────

export default function Dashboard() {
  const { data: metrics = [] } = useQuery({
    queryKey: ['metrics'],
    queryFn: () => api.activities.metrics(90),
  })
  const { data: weekly = [] } = useQuery({
    queryKey: ['weekly'],
    queryFn: () => api.activities.weeklySummary(12),
  })
  const { data: performance = [] } = useQuery({
    queryKey: ['performance'],
    queryFn: () => api.activities.performance(365),
  })
  const { data: hrv = [] } = useQuery({
    queryKey: ['hrv'],
    queryFn: () => api.hrv.list(90),
  })
  const { data: profile } = useQuery({
    queryKey: ['profile'],
    queryFn: () => api.profile.get(),
  })
  const { data: maxHrData } = useQuery({
    queryKey: ['activities', 'max-hr'],
    queryFn: () => api.activities.maxHr(),
    staleTime: 5 * 60 * 1000,
  })
  const { data: officialLt } = useQuery<OfficialLt>({
    queryKey: ['lt-official'],
    queryFn: () => api.activities.ltOfficial(),
    staleTime: 60 * 60 * 1000,
    retry: false,
  })
  const { data: calendar = [] } = useQuery({
    queryKey: ['calendar'],
    queryFn: () => api.activities.calendar(),
  })
  const { data: hrZones } = useQuery<HrZoneDistribution>({
    queryKey: ['hr-zones'],
    queryFn: () => api.activities.hrZones(8),
  })
  const { data: efficiency = [] } = useQuery<EfficiencyPoint[]>({
    queryKey: ['efficiency'],
    queryFn: () => api.activities.efficiency(180),
  })

  // ── derived values ──────────────────────────────────────────────────────────
  const latest = metrics.at(-1)
  const tsbColor = !latest ? 'text-white'
    : latest.tsb > 5 ? 'text-green-400'
    : latest.tsb < -10 ? 'text-red-400'
    : 'text-yellow-400'
  const tsbLabel = !latest ? '—'
    : latest.tsb > 15 ? 'Fresh'
    : latest.tsb > 5 ? 'Optimal'
    : latest.tsb < -20 ? 'Overreaching'
    : latest.tsb < -10 ? 'Tired'
    : 'Neutral'
  const recentWeeks = weekly.slice(-4)
  const avgWeeklyKm = recentWeeks.length
    ? recentWeeks.reduce((s, w) => s + w.total_distance_km, 0) / recentWeeks.length
    : 0
  const chartMetrics = metrics.filter((_, i) => i % 3 === 0)

  // Max HR: empirical from activities, fallback to 220-age
  const effectiveMaxHr = maxHrData?.max_hr ?? (profile?.age ? 220 - profile.age : null)

  // VO2Max derived
  const vo2Points = performance.filter(p => p.vo2_max !== null)
  const latestVo2 = vo2Points.length ? vo2Points[vo2Points.length - 1].vo2_max : null
  const prevVo2 = vo2Points.length >= 2 ? vo2Points[vo2Points.length - 2].vo2_max : null
  const vo2Trend = latestVo2 !== null && prevVo2 !== null
    ? latestVo2 - prevVo2 > 0.4 ? '↑' : latestVo2 - prevVo2 < -0.4 ? '↓' : '→'
    : null
  const vo2TrendColor = vo2Trend === '↑' ? 'text-green-400' : vo2Trend === '↓' ? 'text-red-400' : 'text-gray-500'
  const vo2Color = latestVo2 === null ? 'text-white'
    : latestVo2 >= 55 ? 'text-green-400'
    : latestVo2 >= 45 ? 'text-blue-400'
    : 'text-yellow-400'

  // LT derived — prefer official Garmin values over per-activity estimates
  const ltPoints = performance.filter(p => p.lt_bpm !== null || p.lt_pace_sec_km !== null)
  const latestLt = ltPoints.at(-1)
  // Fallback: fastest (lowest sec/km) pace across all history beats most-recent,
  // since the most-recent activity is often an easy run with cardiac-drift HR at LT BPM.
  const fastestLtPace = ltPoints.reduce<number | null>((best, p) => {
    if (p.lt_pace_sec_km == null) return best
    return best === null || p.lt_pace_sec_km < best ? p.lt_pace_sec_km : best
  }, null)
  const displayLtBpm = officialLt?.lt_bpm ?? latestLt?.lt_bpm ?? null
  const displayLtPace = officialLt?.lt_pace_sec_km ?? fastestLtPace ?? null

  // HRV derived
  const latestHrv = hrv.at(-1)
  const avgHrv = hrv.length
    ? Math.round(hrv.reduce((s, h) => s + (h.weekly_avg ?? 0), 0) / hrv.filter(h => h.weekly_avg).length)
    : null

  // Resting HR — average over the last 7 days with data
  const restingHrLast7 = hrv.slice(-7).filter(h => h.resting_hr != null)
  const avgRestingHr = restingHrLast7.length
    ? Math.round(restingHrLast7.reduce((s, h) => s + h.resting_hr!, 0) / restingHrLast7.length)
    : null

  // Consistency derived
  const streaks = computeStreaks(calendar)

  // ── summary builders for AI analysis ───────────────────────────────────────
  function trainingLoadSummary() {
    if (!latest) return 'No training load data.'
    const min = Math.min(...metrics.map(m => m.ctl))
    const max = Math.max(...metrics.map(m => m.ctl))
    return `Training load over 90 days. CTL range: ${min.toFixed(0)}–${max.toFixed(0)}, current CTL: ${latest.ctl.toFixed(0)}, ATL: ${latest.atl.toFixed(0)}, TSB: ${latest.tsb.toFixed(0)} (${tsbLabel}). ${metrics.at(-7) ? `CTL 7 days ago: ${metrics.at(-7)!.ctl.toFixed(0)}.` : ''}`
  }

  function ltSummary() {
    if (!ltPoints.length && !officialLt?.lt_bpm) return 'No lactate threshold data available yet.'
    const bpms = ltPoints.filter(p => p.lt_bpm).map(p => p.lt_bpm!)
    const paces = ltPoints.filter(p => p.lt_pace_sec_km).map(p => p.lt_pace_sec_km!)
    const officialNote = officialLt?.lt_bpm
      ? `Official Garmin LT: ${officialLt.lt_bpm} bpm${officialLt.lt_pace_sec_km ? ` at ${fmtPace(officialLt.lt_pace_sec_km)}` : ''}.`
      : ''
    return [
      officialNote,
      ltPoints.length ? `Per-activity data over ${ltPoints.length} data points.` : '',
      bpms.length ? `LT HR range: ${Math.min(...bpms)}–${Math.max(...bpms)} bpm.` : '',
      paces.length
        ? `LT pace range: ${fmtPace(Math.min(...paces))} – ${fmtPace(Math.max(...paces))}.`
        : '',
    ].filter(Boolean).join(' ')
  }

  function hrZoneSummary() {
    if (!hrZones || hrZones.total_hours === 0) return 'No HR zone data available yet.'
    const breakdown = hrZones.zones
      .map(z => `Z${z.zone} ${HR_ZONE_META[z.zone - 1].label} ${z.pct}%`)
      .join(', ')
    return `HR zone distribution over the last ${hrZones.weeks} weeks (${hrZones.total_hours}h total training time): ${breakdown}.`
  }

  function efficiencySummary() {
    if (!efficiency.length) return 'No aerobic efficiency data yet — needs runs with HR and pace data over 15min/3km.'
    const vals = efficiency.map(e => e.ef)
    const first = efficiency[0]
    const last = efficiency[efficiency.length - 1]
    const trend = last.ef - first.ef
    return `Aerobic efficiency factor (speed per heartbeat, higher = fitter aerobic base) across ${efficiency.length} runs over ~180 days. Range: ${Math.min(...vals).toFixed(2)}–${Math.max(...vals).toFixed(2)}. First: ${first.ef.toFixed(2)} on ${first.date}, latest: ${last.ef.toFixed(2)} on ${last.date} (${trend >= 0 ? '+' : ''}${trend.toFixed(2)} change).`
  }

  function hrvSummary() {
    if (!hrv.length) return 'No HRV data available. Use the HRV sync button to import data.'
    const avgs = hrv.filter(h => h.weekly_avg).map(h => h.weekly_avg!)
    const statusCounts: Record<string, number> = {}
    hrv.forEach(h => { if (h.status) statusCounts[h.status] = (statusCounts[h.status] ?? 0) + 1 })
    const statusStr = Object.entries(statusCounts).map(([k, v]) => `${k}: ${v} days`).join(', ')
    return `HRV over ${hrv.length} days. Weekly avg range: ${Math.min(...avgs)}–${Math.max(...avgs)}, overall avg: ${avgHrv}. Latest night: ${latestHrv?.last_night ?? '—'}. Status distribution: ${statusStr || 'n/a'}.`
  }

  // ── render ──────────────────────────────────────────────────────────────────
  const tooltipStyle = { background: '#161b22', border: '1px solid #30363d', borderRadius: 6 }
  const tickStyle = { fill: '#6b7280', fontSize: 11 }

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold text-gray-100">Training Dashboard</h1>

      {/* ═══════════════════ TRAINING LOAD ═══════════════════ */}
      <SectionHeader title="Training Load" subtitle="volume, consistency & recovery balance" />

      <YearHeatmap />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard label="Fitness (CTL)" value={latest?.ctl.toFixed(0) ?? '—'} sub="42-day load" color="text-blue-400" />
        <StatCard label="Fatigue (ATL)" value={latest?.atl.toFixed(0) ?? '—'} sub="7-day load" color="text-orange-400" />
        <StatCard label="Form (TSB)" value={latest ? `${latest.tsb > 0 ? '+' : ''}${latest.tsb.toFixed(0)}` : '—'} sub={tsbLabel} color={tsbColor} />
        <StatCard label="Avg Weekly km" value={`${avgWeeklyKm.toFixed(0)} km`} sub="last 4 weeks" />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <StatCard label="Current Streak" value={`${streaks.current} day${streaks.current === 1 ? '' : 's'}`} sub="consecutive run days" color={streaks.current > 0 ? 'text-green-400' : 'text-white'} />
        <StatCard label="Longest Streak" value={`${streaks.longest} day${streaks.longest === 1 ? '' : 's'}`} sub="last 12 months" />
      </div>

      <ChartPanel
        title="Training Load — last 90 days"
        metric="training_load"
        buildSummary={trainingLoadSummary}
      >
        <ResponsiveContainer width="100%" height={220}>
          <AreaChart data={chartMetrics}>
            <defs>
              <linearGradient id="ctl" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
              </linearGradient>
              <linearGradient id="atl" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#f97316" stopOpacity={0.3} />
                <stop offset="95%" stopColor="#f97316" stopOpacity={0} />
              </linearGradient>
            </defs>
            <XAxis dataKey="date" tickFormatter={d => format(parseISO(d), 'MMM d')} tick={tickStyle} axisLine={false} tickLine={false} />
            <YAxis tick={tickStyle} axisLine={false} tickLine={false} />
            <Tooltip contentStyle={tooltipStyle} labelFormatter={d => format(parseISO(d as string), 'MMM d, yyyy')} />
            <Area type="monotone" dataKey="ctl" name="Fitness (CTL)" stroke="#3b82f6" fill="url(#ctl)" strokeWidth={2} />
            <Area type="monotone" dataKey="atl" name="Fatigue (ATL)" stroke="#f97316" fill="url(#atl)" strokeWidth={2} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
          </AreaChart>
        </ResponsiveContainer>
      </ChartPanel>

      {/* ── HR Zone Distribution ── */}
      <ChartPanel
        title="Training Intensity — HR zone distribution (last 8 weeks)"
        metric="hr_zone_distribution"
        buildSummary={hrZoneSummary}
      >
        <HrZoneBar data={hrZones} />
      </ChartPanel>

      {/* ═══════════════════ PERFORMANCE & FITNESS ═══════════════════ */}
      <SectionHeader title="Performance & Fitness" subtitle="VO2 max, lactate threshold, race pace" />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4">
          <p className="text-xs text-gray-400 uppercase tracking-wide">VO2 Max</p>
          <div className="flex items-baseline gap-2 mt-1">
            <p className={`text-2xl font-bold ${vo2Color}`}>
              {latestVo2 !== null ? latestVo2.toFixed(1) : '—'}
            </p>
            {vo2Trend && <span className={`text-lg font-semibold ${vo2TrendColor}`}>{vo2Trend}</span>}
          </div>
          <p className="text-xs text-gray-500 mt-0.5">
            ml/kg/min{prevVo2 && latestVo2 ? ` · prev ${prevVo2.toFixed(1)}` : ''}
          </p>
        </div>
        <StatCard
          label="LT Heart Rate"
          value={displayLtBpm ? `${displayLtBpm} bpm` : '—'}
          sub={displayLtPace ? fmtPace(displayLtPace) : 'lactate threshold'}
        />
        <StatCard
          label="Max HR"
          value={maxHrData?.max_hr ? `${maxHrData.max_hr} bpm` : '—'}
          sub="highest recorded"
          color="text-red-400"
        />
        <StatCard
          label="Resting HR"
          value={avgRestingHr ? `${avgRestingHr} bpm` : '—'}
          sub="avg last 7 days"
          color="text-green-400"
        />
      </div>

      {/* ── VMA & Training Paces ── */}
      <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4">
        <h2 className="text-sm font-medium text-gray-400 mb-4">VMA &amp; Allures d'entraînement</h2>
        <VmaSection vo2max={latestVo2} maxHr={effectiveMaxHr} />
      </div>

      {/* ── Lactate Threshold ── */}
      <ChartPanel
        title="Lactate Threshold — last 12 months"
        metric="lactate_threshold"
        buildSummary={ltSummary}
      >
        {ltPoints.length === 0 ? (
          <p className="text-xs text-gray-500 py-6 text-center">
            No lactate threshold data found. Garmin provides this for some runs with HR data.
          </p>
        ) : (
          <>
            {ltPoints.every(p => p.lt_pace_sec_km === null) && (
              <p className="text-xs text-amber-600 mb-2">LT pace not available — showing HR only.</p>
            )}
            <ResponsiveContainer width="100%" height={200}>
              <LineChart data={ltPoints}>
                <XAxis dataKey="date" tickFormatter={d => format(parseISO(d), 'MMM d')} tick={tickStyle} axisLine={false} tickLine={false} />
                <YAxis yAxisId="bpm" orientation="left" tick={tickStyle} axisLine={false} tickLine={false} unit=" bpm"
                  domain={([min, max]: [number, number]) => {
                    const pad = Math.max(2, (max - min) * 0.15) || 5
                    return [Math.floor(min - pad), Math.ceil(max + pad)]
                  }} />
                {/* Inverted: lower sec/km (faster) renders higher on chart */}
                <YAxis yAxisId="pace" orientation="right" reversed tick={tickStyle} axisLine={false} tickLine={false}
                  tickFormatter={v => fmtPace(v)}
                  domain={([min, max]: [number, number]) => {
                    const pad = Math.max(5, (max - min) * 0.15) || 10
                    return [Math.floor(min - pad), Math.ceil(max + pad)]
                  }} />
                <Tooltip
                  contentStyle={tooltipStyle}
                  labelFormatter={d => format(parseISO(d as string), 'MMM d, yyyy')}
                  formatter={(v: number, name: string) =>
                    name === 'LT Pace' ? [fmtPace(v), name] : [`${v} bpm`, name]
                  }
                />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line yAxisId="bpm" type="monotone" dataKey="lt_bpm" name="LT HR" stroke="#f43f5e" strokeWidth={2} dot={{ fill: '#f43f5e', r: 3 }} connectNulls />
                <Line yAxisId="pace" type="monotone" dataKey="lt_pace_sec_km" name="LT Pace" stroke="#10b981" strokeWidth={2} dot={{ fill: '#10b981', r: 3 }} connectNulls />
              </LineChart>
            </ResponsiveContainer>
          </>
        )}
      </ChartPanel>

      {/* ── Aerobic Efficiency Trend ── */}
      <ChartPanel
        title="Aerobic Efficiency Trend — last 180 days"
        metric="aerobic_efficiency"
        buildSummary={efficiencySummary}
      >
        {efficiency.length === 0 ? (
          <p className="text-xs text-gray-500 py-6 text-center">
            No efficiency data yet — needs runs ≥15min / ≥3km with HR and pace.
          </p>
        ) : (
          <>
            <ResponsiveContainer width="100%" height={200}>
              <LineChart data={efficiency}>
                <XAxis dataKey="date" tickFormatter={d => format(parseISO(d), 'MMM d')} tick={tickStyle} axisLine={false} tickLine={false} />
                <YAxis tick={tickStyle} axisLine={false} tickLine={false} domain={['auto', 'auto']} />
                <Tooltip
                  contentStyle={tooltipStyle}
                  labelFormatter={d => format(parseISO(d as string), 'MMM d, yyyy')}
                  formatter={(v: number, name: string, item: any) => [
                    `${v} ${item.payload.is_race ? '(race)' : ''}`.trim(), name,
                  ]}
                />
                <Line
                  type="monotone"
                  dataKey="ef"
                  name="Efficiency Factor"
                  stroke="#33a8e8"
                  strokeWidth={2}
                  dot={(props: any) => {
                    const { cx, cy, payload, index } = props
                    return (
                      <circle
                        key={`ef-dot-${index}`}
                        cx={cx} cy={cy}
                        r={payload.is_race ? 4 : 2.5}
                        fill={payload.is_race ? '#a855f7' : '#33a8e8'}
                      />
                    )
                  }}
                  connectNulls
                />
              </LineChart>
            </ResponsiveContainer>
            <p className="mt-2 text-xs text-gray-600">
              Speed per heartbeat — rising over time means a stronger aerobic base at the same effort.
              <span className="text-purple-400 ml-1">● races</span>
            </p>
          </>
        )}
      </ChartPanel>

      {/* ── Personal Records ── */}
      <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4">
        <h2 className="text-sm font-medium text-gray-400 mb-4">Personal Records</h2>
        <PrTimeline prs={profile?.prs ?? []} />
      </div>

      {/* ── Race Predictor ── */}
      <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-4">
        <h2 className="text-sm font-medium text-gray-400 mb-4">Race Predictor (Riegel formula)</h2>
        <RacePredictor prs={profile?.prs ?? []} />
      </div>

      {/* ═══════════════════ RECOVERY ═══════════════════ */}
      <SectionHeader title="Recovery" subtitle="heart rate variability" />

      <div className="grid grid-cols-2 gap-4">
        <StatCard
          label="HRV (weekly avg)"
          value={latestHrv?.weekly_avg ? String(latestHrv.weekly_avg) : '—'}
          sub={latestHrv?.status ?? 'no data'}
          color={latestHrv?.status === 'BALANCED' ? 'text-green-400' : 'text-gray-400'}
        />
        <StatCard
          label="HRV last night"
          value={latestHrv?.last_night ? String(latestHrv.last_night) : '—'}
          sub={latestHrv?.date ?? ''}
        />
      </div>

      <ChartPanel
        title="Heart Rate Variability — last 90 days"
        metric="hrv"
        buildSummary={hrvSummary}
      >
        {hrv.length === 0 ? (
          <div className="py-6 text-center space-y-2">
            <p className="text-xs text-gray-500">No HRV data. Sync it from Garmin Connect.</p>
            <button
              onClick={() => api.hrv.sync(30).then(() => window.location.reload())}
              className="text-xs bg-[#0d1117] border border-[#30363d] rounded px-3 py-1.5 text-gray-300 hover:text-white"
            >
              Sync HRV (last 30 days)
            </button>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-4 mb-3">
              <span className="text-xs text-gray-500">
                Latest: <HrvStatus status={latestHrv?.status ?? null} />
              </span>
              <span className="text-xs text-gray-500">90-day avg: <span className="text-gray-300">{avgHrv ?? '—'}</span></span>
            </div>
            <ResponsiveContainer width="100%" height={200}>
              <AreaChart data={hrv}>
                <defs>
                  <linearGradient id="hrv" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
                    <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="hrvNight" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#6366f1" stopOpacity={0.3} />
                    <stop offset="95%" stopColor="#6366f1" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="date" tickFormatter={d => format(parseISO(d), 'MMM d')} tick={tickStyle} axisLine={false} tickLine={false} />
                <YAxis domain={['auto', 'auto']} tick={tickStyle} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={tooltipStyle}
                  labelFormatter={d => format(parseISO(d as string), 'MMM d, yyyy')}
                />
                <Area type="monotone" dataKey="weekly_avg" name="Weekly avg" stroke="#10b981" fill="url(#hrv)" strokeWidth={2} connectNulls />
                <Area type="monotone" dataKey="last_night" name="Last night" stroke="#6366f1" fill="url(#hrvNight)" strokeWidth={1.5} strokeDasharray="4 2" connectNulls />
                <Legend wrapperStyle={{ fontSize: 12 }} />
              </AreaChart>
            </ResponsiveContainer>
          </>
        )}
      </ChartPanel>
    </div>
  )
}
