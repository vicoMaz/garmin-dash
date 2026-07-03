import { useState, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { startOfWeek, addDays, format, getMonth } from 'date-fns'
import { api } from '../api/client'
import ChartPanel from './ChartPanel'

// ── constants ─────────────────────────────────────────────────────────────────

const CELL = 14       // cell size + gap
const SZ = 12         // actual cell width/height
const LEFT = 22       // left margin for day labels
const TOP = 18        // top margin for month labels
const BAR_MAX = 60    // km = full bar height
const BAR_H = 36      // pixel height of bar section
const GAP = 4         // gap between grid and bars
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']

// monochromatic blue palette — matches app's #007AC1 base
function cellColor(km: number): string {
  if (km === 0) return '#0d1117'
  if (km < 3)   return '#051e2e'
  if (km < 7)   return '#083352'
  if (km < 12)  return '#0a5280'
  if (km < 18)  return '#007AC1'
  return '#33a8e8'
}

function barColor(wkKm: number): string {
  if (wkKm === 0)  return '#161b22'
  if (wkKm < 15)   return '#1c2f40'
  if (wkKm < 30)   return '#083352'
  if (wkKm < 45)   return '#007AC1'
  return '#33a8e8'
}

// ── component ─────────────────────────────────────────────────────────────────

export default function YearHeatmap() {
  const containerRef = useRef<HTMLDivElement>(null)
  const [tooltip, setTooltip] = useState<{ x: number; y: number; text: string } | null>(null)

  const { data: calData = [] } = useQuery({
    queryKey: ['calendar'],
    queryFn: () => api.activities.calendar(),
  })

  const byDate: Record<string, number> = {}
  for (const d of calData) byDate[d.date] = d.km

  const today = new Date()
  const todayStr = format(today, 'yyyy-MM-dd')
  const thisMonday = startOfWeek(today, { weekStartsOn: 1 })
  const gridStart = addDays(thisMonday, -51 * 7)

  type Cell = { date: Date; dateStr: string; km: number; future: boolean }
  const weeks: Cell[][] = []
  const weekTotals: number[] = []
  const monthLabels: { col: number; label: string }[] = []
  let lastMonth = -1

  for (let w = 0; w < 52; w++) {
    const week: Cell[] = []
    let total = 0
    for (let d = 0; d < 7; d++) {
      const date = addDays(gridStart, w * 7 + d)
      const dateStr = format(date, 'yyyy-MM-dd')
      const future = dateStr > todayStr
      const km = future ? 0 : (byDate[dateStr] ?? 0)
      week.push({ date, dateStr, km, future })
      total += km
    }
    weeks.push(week)
    weekTotals.push(Math.round(total * 10) / 10)

    const mo = getMonth(week[0].date)
    if (mo !== lastMonth) {
      monthLabels.push({ col: w, label: MONTHS[mo] })
      lastMonth = mo
    }
  }

  const GRID_H = 7 * CELL
  const BAR_TOP = TOP + GRID_H + GAP
  const SVG_H = BAR_TOP + BAR_H + 12
  const SVG_W = LEFT + 52 * CELL + 28

  function yBar(km: number) {
    return BAR_TOP + BAR_H - Math.min(km / BAR_MAX, 1) * BAR_H
  }

  function onEnter(e: React.MouseEvent, text: string) {
    const box = containerRef.current?.getBoundingClientRect()
    if (!box) return
    setTooltip({ x: e.clientX - box.left, y: e.clientY - box.top, text })
  }

  const weeksAbove15 = weekTotals.filter(k => k >= 15).length
  const weeksAbove30 = weekTotals.filter(k => k >= 30).length
  const weeksAbove50 = weekTotals.filter(k => k >= 50).length
  const peak = Math.max(...weekTotals, 0)
  const recent4 = weekTotals.slice(-4).reduce((a, b) => a + b, 0) / 4

  function buildSummary() {
    return (
      `Year heatmap (52 weeks). Peak week: ${peak.toFixed(0)} km. ` +
      `Weeks ≥15 km: ${weeksAbove15}/52. Weeks ≥30 km: ${weeksAbove30}/52. Weeks >50 km: ${weeksAbove50}/52. ` +
      `Last 4-week avg: ${recent4.toFixed(0)} km/week.`
    )
  }

  return (
    <ChartPanel title="Yearly Training — heatmap" metric="weekly_distance" buildSummary={buildSummary}>
      <div ref={containerRef} className="relative select-none" onMouseLeave={() => setTooltip(null)}>
        <svg
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          width="100%"
          style={{ height: 'auto', display: 'block' }}
          preserveAspectRatio="xMinYMid meet"
        >

          {/* month labels */}
          {monthLabels.map(({ col, label }) => (
            <text key={label + col} x={LEFT + col * CELL} y={TOP - 5} fill="#4b5563" fontSize={9}>
              {label}
            </text>
          ))}

          {/* day-of-week labels */}
          {['M', '', 'W', '', 'F', '', 'S'].map((lbl, i) =>
            lbl ? (
              <text key={i} x={0} y={TOP + i * CELL + SZ - 1} fill="#4b5563" fontSize={9}>
                {lbl}
              </text>
            ) : null
          )}

          {/* heatmap cells */}
          {weeks.map((week, w) =>
            week.map((cell, d) => (
              <rect
                key={`c-${w}-${d}`}
                x={LEFT + w * CELL}
                y={TOP + d * CELL}
                width={SZ}
                height={SZ}
                rx={2}
                fill={cell.future ? '#0d1117' : cellColor(cell.km)}
                onMouseEnter={e =>
                  onEnter(e,
                    `${format(cell.date, 'EEE MMM d yyyy')}  ·  ${
                      cell.future ? 'future' : cell.km > 0 ? `${cell.km.toFixed(1)} km` : 'rest'
                    }`
                  )
                }
              />
            ))
          )}

          {/* reference lines */}
          {([15, 50] as const).map(km => (
            <g key={km}>
              <line
                x1={LEFT} y1={yBar(km)}
                x2={LEFT + 52 * CELL} y2={yBar(km)}
                stroke="#21262d" strokeDasharray="3 3" strokeWidth={0.8}
              />
              <text x={LEFT + 52 * CELL + 4} y={yBar(km) + 3} fill="#374151" fontSize={8}>
                {km}km
              </text>
            </g>
          ))}

          {/* weekly total bars */}
          {weekTotals.map((total, w) => {
            const h = Math.min(total / BAR_MAX, 1) * BAR_H
            return (
              <rect
                key={`b-${w}`}
                x={LEFT + w * CELL}
                y={BAR_TOP + BAR_H - Math.max(h, total > 0 ? 1 : 0)}
                width={SZ}
                height={Math.max(h, total > 0 ? 1 : 0)}
                rx={1}
                fill={barColor(total)}
                onMouseEnter={e =>
                  onEnter(e, `Week of ${format(weeks[w][0].date, 'MMM d')}  ·  ${total.toFixed(0)} km`)
                }
              />
            )
          })}
        </svg>

        {tooltip && (
          <div
            className="absolute z-10 pointer-events-none bg-[#1c2128] border border-[#30363d] rounded px-2 py-1 text-xs text-gray-200 whitespace-nowrap -translate-x-1/2"
            style={{ left: tooltip.x, top: tooltip.y - 38 }}
          >
            {tooltip.text}
          </div>
        )}

        {/* legend */}
        <div className="flex items-center gap-2 mt-2 text-xs text-gray-500">
          <span>0</span>
          {['#0d1117','#051e2e','#083352','#0a5280','#007AC1','#33a8e8'].map(c => (
            <div key={c} style={{ background: c }} className="w-3 h-3 rounded-sm border border-white/5 shrink-0" />
          ))}
          <span>20+ km/day</span>
        </div>
      </div>
    </ChartPanel>
  )
}
