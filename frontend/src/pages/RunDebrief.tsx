import { useParams, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { format, parseISO } from 'date-fns'
import { ArrowLeft } from 'lucide-react'
import { api } from '../api/client'
import ChatPanel from '../components/ChatPanel'
import { useCoach } from '../context/coach'

function fmt(sec: number | null, unit: 'pace' | 'dur' | 'dist' | 'hr') {
  if (sec === null || sec === undefined) return '—'
  if (unit === 'pace') {
    const m = Math.floor(sec / 60); const s = Math.round(sec % 60)
    return `${m}:${String(s).padStart(2, '0')}/km`
  }
  if (unit === 'dur') {
    const h = Math.floor(sec / 3600); const m = Math.floor((sec % 3600) / 60)
    return h > 0 ? `${h}h ${m}m` : `${m}m`
  }
  if (unit === 'dist') return `${(sec / 1000).toFixed(2)} km`
  return String(sec)
}

export default function RunDebrief() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const actId = Number(id)
  const { enabled: coachEnabled } = useCoach()

  const { data: act } = useQuery({
    queryKey: ['activity', actId],
    queryFn: () => api.activities.get(actId),
    enabled: !!actId,
  })

  return (
    <div className="flex flex-col h-full space-y-4">
      <div className="flex items-center gap-3">
        <button onClick={() => navigate(-1)} className="text-gray-400 hover:text-gray-200">
          <ArrowLeft size={18} />
        </button>
        <h1 className="text-xl font-semibold text-gray-100">
          {act ? act.name : 'Loading…'}
        </h1>
        {act && (
          <span className="text-sm text-gray-400">
            {format(parseISO(act.start_time), 'EEEE, MMMM d yyyy')}
          </span>
        )}
      </div>

      {act && (
        <div className="grid grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            { label: 'Distance', value: fmt(act.distance_m, 'dist') },
            { label: 'Duration', value: fmt(act.duration_sec, 'dur') },
            { label: 'Avg Pace', value: fmt(act.avg_pace_sec_per_km, 'pace') },
            { label: 'Avg HR', value: act.avg_hr ? `${act.avg_hr} bpm` : '—' },
            { label: 'Max HR', value: act.max_hr ? `${act.max_hr} bpm` : '—' },
            { label: 'Stress', value: act.training_stress?.toFixed(0) ?? '—' },
          ].map(({ label, value }) => (
            <div key={label} className="bg-[#161b22] border border-[#30363d] rounded-lg px-3 py-2 text-center">
              <p className="text-xs text-gray-400">{label}</p>
              <p className="text-base font-semibold text-gray-100 mt-0.5">{value}</p>
            </div>
          ))}
        </div>
      )}

      {coachEnabled ? (
        <div className="flex-1 min-h-0" style={{ height: 'calc(100vh - 280px)' }}>
          <ChatPanel
            activityId={actId}
            placeholder="Ask about this session…"
            autoPrompt="Fais-moi un débrief complet de cette session. Comment s'est-elle passée par rapport à mon entraînement récent ? Y a-t-il des points à surveiller pour les prochaines sorties ?"
          />
        </div>
      ) : (
        <p className="text-gray-500 text-sm text-center py-12">
          AI coach is disabled — enable it in Settings.
        </p>
      )}
    </div>
  )
}
