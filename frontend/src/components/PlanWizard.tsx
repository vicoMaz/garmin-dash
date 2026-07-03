import { useState, useRef, useEffect } from 'react'
import { X, ChevronRight, ChevronLeft, Loader2, CheckCircle2, AlertTriangle } from 'lucide-react'
import { api } from '../api/client'

type Step = 'objective' | 'date' | 'schedule' | 'constraints' | 'generating'

const OBJECTIVES = [
  { id: '5K', label: '5K' },
  { id: '10K', label: '10K' },
  { id: 'Half-Marathon', label: 'Half Marathon' },
  { id: 'Marathon', label: 'Marathon' },
  { id: 'Custom', label: 'Custom' },
]
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const WEEKDAYS_SHORT = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']

interface Props {
  onClose: () => void
  onDone: (planName: string) => void
}

export default function PlanWizard({ onClose, onDone }: Props) {
  const [step, setStep] = useState<Step>('objective')
  const [objective, setObjective] = useState('10K')
  const [customObj, setCustomObj] = useState('')
  const [targetTime, setTargetTime] = useState('')
  const [targetDate, setTargetDate] = useState('')
  const [startDate, setStartDate] = useState('')
  const [days, setDays] = useState<string[]>(['Tuesday', 'Thursday', 'Saturday', 'Sunday'])

  const [scheduleBtw, setScheduleBtw] = useState('')
  const [constraints, setConstraints] = useState('')

  const [thinkingText, setThinkingText] = useState('')
  const [planText, setPlanText] = useState('')
  const [status, setStatus] = useState<{ sessions?: number; plan_name?: string; error?: string } | null>(null)
  const [elapsed, setElapsed] = useState<number | null>(null)
  const startRef = useRef<number | null>(null)
  const thinkRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (thinkRef.current) thinkRef.current.scrollTop = thinkRef.current.scrollHeight
  }, [thinkingText])

  function toggleDay(d: string) {
    setDays(prev => prev.includes(d) ? prev.filter(x => x !== d) : [...prev, d])
  }

  async function generate() {
    setStep('generating')
    setThinkingText('')
    setPlanText('')
    setStatus(null)
    setElapsed(null)
    startRef.current = Date.now()

    const res = await api.trainingPlan.generate({
      objective: objective === 'Custom' ? customObj : objective,
      target_date: targetDate,
      start_date: startDate || undefined,
      target_time: targetTime || undefined,
      sessions_per_week: days.length,
      preferred_days: days,

      constraints,
      schedule_btw: scheduleBtw,
      replace: true,
    })

    if (!res.body) { setStatus({ error: 'No response body' }); return }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let raw = ''

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      raw += decoder.decode(value)

      // Split on \x02 (transition from thinking → plan text)
      const split = raw.indexOf('\x02')
      if (split === -1) {
        // Still in thinking phase — strip \x01 delimiters
        setThinkingText(raw.replace(/\x01/g, ''))
      } else {
        setThinkingText(raw.slice(0, split).replace(/\x01/g, ''))
        const planRaw = raw.slice(split + 1)

        // Check for __STATUS__ terminal line
        const statusIdx = planRaw.lastIndexOf('\n\n__STATUS__')
        if (statusIdx !== -1) {
          setPlanText(planRaw.slice(0, statusIdx))
          const statusPart = planRaw.slice(statusIdx + '\n\n__STATUS__'.length)
          try {
            setStatus(JSON.parse(statusPart.trim()))
            if (startRef.current) setElapsed(Math.round((Date.now() - startRef.current) / 1000))
          } catch { setStatus({ error: statusPart }) }
          break
        }
        setPlanText(planRaw)
      }
    }
  }

  const canNext =
    step === 'objective' ? (objective !== 'Custom' || customObj.trim().length > 0) :
    step === 'date' ? targetDate.length > 0 :
    step === 'schedule' ? days.length > 0 :
    true

  const steps: Step[] = ['objective', 'date', 'schedule', 'constraints']
  const stepIdx = steps.indexOf(step as any)

  // ─── render steps ──────────────────────────────────────────────────────────

  const renderStep = () => {
    if (step === 'generating') {
      const assessmentMatch = planText.match(/ASSESSMENT\s*\n([\s\S]*?)(?=\n\s*PLAN|$)/)
      const assessment = assessmentMatch ? assessmentMatch[1].trim() : ''
      const isThinking = !planText && !status
      const isWriting = !!planText && !status

      const displayThink = thinkingText

      return (
        <div className="space-y-3">
          {/* Phase label */}
          <div className="flex items-center gap-2 text-xs text-gray-400">
            {status?.error ? (
              <><AlertTriangle size={12} className="text-red-400" /> Generation failed</>
            ) : status ? (
              <><CheckCircle2 size={12} className="text-green-400" /> Plan created — {status.sessions} sessions{elapsed !== null ? ` · ${elapsed}s` : ''}</>
            ) : isWriting ? (
              <><Loader2 size={12} className="animate-spin text-[#007AC1]" /> Writing plan…</>
            ) : (
              <><Loader2 size={12} className="animate-spin text-[#007AC1]" /> Coach is reasoning…</>
            )}
          </div>

          {/* Thinking box — visible while thinking or writing, collapses after done */}
          {(thinkingText || isThinking) && (
            <div className="rounded-lg border border-[#30363d] bg-[#0d1117] overflow-hidden">
              <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-[#30363d]/60">
                <span className="w-1.5 h-1.5 rounded-full bg-[#007AC1]/60 animate-pulse" />
                <span className="text-[10px] text-gray-500 uppercase tracking-wider font-medium">Reasoning</span>
              </div>
              <div
                ref={thinkRef}
                className="px-3 py-2.5 overflow-y-auto text-[11px] text-gray-500 font-mono leading-relaxed whitespace-pre-wrap resize-y"
                style={{ height: 112, minHeight: 56, maxHeight: 480 }}
              >
                {displayThink || ' '}
              </div>
            </div>
          )}

          {/* Assessment */}
          {assessment && (
            <div className="border-l-2 border-[#007AC1]/50 pl-4">
              <p className="text-sm text-gray-300 leading-relaxed whitespace-pre-wrap">{assessment}</p>
            </div>
          )}

          {/* Dots while waiting for first content */}
          {isThinking && !thinkingText && (
            <div className="flex gap-1 py-1">
              {[0,1,2].map(i => (
                <div key={i} className="w-1.5 h-1.5 rounded-full bg-[#007AC1]/40 animate-bounce" style={{ animationDelay: `${i * 0.15}s` }} />
              ))}
            </div>
          )}

          {status?.error && (
            <pre className="text-xs text-red-300 bg-red-950/30 rounded p-3 whitespace-pre-wrap">{status.error}</pre>
          )}

          {status && !status.error && (
            <button
              onClick={() => onDone(status.plan_name || 'AI Plan')}
              className="w-full py-2 bg-[#007AC1] text-white text-sm rounded-md hover:bg-[#0069a8] transition-colors"
            >
              View plan →
            </button>
          )}
        </div>
      )
    }

    if (step === 'objective') return (
      <div className="space-y-4">
        <p className="text-xs text-gray-400">What are you training for?</p>
        <div className="flex flex-wrap gap-2">
          {OBJECTIVES.map(o => (
            <button key={o.id} onClick={() => setObjective(o.id)}
              className={`px-4 py-2 rounded-md text-sm border transition-colors ${objective === o.id ? 'bg-[#007AC1] border-[#007AC1] text-white' : 'border-[#30363d] text-gray-300 hover:border-[#007AC1]/50'}`}>
              {o.label}
            </button>
          ))}
        </div>
        {objective === 'Custom' && (
          <input value={customObj} onChange={e => setCustomObj(e.target.value)}
            placeholder="e.g. 15K trail race"
            className="w-full bg-[#0d1117] border border-[#30363d] rounded px-3 py-2 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]" />
        )}
        <div>
          <label className="text-xs text-gray-400 block mb-1">Goal time <span className="text-gray-600">(optional)</span></label>
          <input value={targetTime} onChange={e => setTargetTime(e.target.value)}
            placeholder="e.g. 45:00 or 1:45:00"
            className="w-full bg-[#0d1117] border border-[#30363d] rounded px-3 py-2 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]" />
        </div>
      </div>
    )

    if (step === 'date') return (
      <div className="space-y-4">
        <div>
          <p className="text-xs text-gray-400 mb-1">Race date</p>
          <input type="date" value={targetDate} onChange={e => setTargetDate(e.target.value)}
            min={new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10)}
            className="w-full bg-[#0d1117] border border-[#30363d] rounded px-3 py-2 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]" />
          {targetDate && (() => {
            const weeks = Math.floor((new Date(targetDate).getTime() - Date.now()) / (7 * 86400000))
            const warn = weeks < 6
            return (
              <p className={`text-xs mt-1 ${warn ? 'text-orange-400' : 'text-gray-500'}`}>
                {warn ? '⚠ ' : ''}{weeks} weeks until race day
              </p>
            )
          })()}
        </div>
        <div>
          <p className="text-xs text-gray-400 mb-1">Plan start date <span className="text-gray-600">(optional — leave blank to auto-select)</span></p>
          <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)}
            min={new Date(Date.now() + 1 * 86400000).toISOString().slice(0, 10)}
            max={targetDate || undefined}
            className="w-full bg-[#0d1117] border border-[#30363d] rounded px-3 py-2 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]" />
        </div>
      </div>
    )

    if (step === 'schedule') return (
      <div className="space-y-5">
        <div>
          <p className="text-xs text-gray-400 mb-2">Training days</p>
          <div className="flex gap-1.5">
            {WEEKDAYS.map((d, i) => (
              <button key={d} onClick={() => toggleDay(d)}
                className={`w-8 h-8 rounded text-xs border transition-colors ${days.includes(d) ? 'bg-[#007AC1] border-[#007AC1] text-white' : 'border-[#30363d] text-gray-400 hover:border-[#007AC1]/50'}`}>
                {WEEKDAYS_SHORT[i]}
              </button>
            ))}
          </div>
          {days.length > 0 && (
            <p className="text-xs text-gray-500 mt-1">{days.length} session{days.length !== 1 ? 's' : ''}/week</p>
          )}
        </div>
        <div>
          <p className="text-xs text-gray-400 mb-1.5">By the way… <span className="text-gray-600">(optional)</span></p>
          <input
            value={scheduleBtw}
            onChange={e => setScheduleBtw(e.target.value)}
            placeholder="e.g. I can tolerate a 4th session during peak training"
            className="w-full bg-[#0d1117] border border-[#30363d] rounded px-3 py-2 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]"
          />
        </div>
      </div>
    )

    if (step === 'constraints') return (
      <div className="space-y-3">
        <p className="text-xs text-gray-400">
          Any injuries, physical limitations, or preferences the coach should know about?
        </p>
        <textarea
          value={constraints}
          onChange={e => setConstraints(e.target.value)}
          rows={4}
          placeholder="e.g. Mild left knee issue, no back-to-back hard days, no hills on Wednesdays…"
          className="w-full bg-[#0d1117] border border-[#30363d] rounded px-3 py-2 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1] resize-none"
        />
        <div className="bg-[#0d1117] rounded-lg p-3 space-y-1 text-xs text-gray-500">
          <div><span className="text-gray-400">Goal:</span> {objective === 'Custom' ? customObj : objective}{targetTime ? ` in ${targetTime}` : ''}</div>
          <div><span className="text-gray-400">Race date:</span> {targetDate}</div>
          <div><span className="text-gray-400">Schedule:</span> {days.map(d => d.slice(0, 3)).join(', ')}</div>
          {scheduleBtw && <div><span className="text-gray-400">Note:</span> {scheduleBtw}</div>}
        </div>
      </div>
    )
  }

  const STEP_LABELS_UI: Record<string, string> = {
    objective: 'Objective', date: 'Race Date', schedule: 'Schedule', constraints: 'Constraints'
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="bg-[#161b22] border border-[#30363d] rounded-xl w-full max-w-md mx-4 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-[#30363d]">
          <div>
            <h2 className="text-sm font-semibold text-gray-100">Create Training Plan</h2>
            {step !== 'generating' && (
              <div className="flex gap-1 mt-2">
                {steps.map((s, i) => (
                  <div key={s} className={`h-1 rounded-full transition-all ${i <= stepIdx ? 'bg-[#007AC1]' : 'bg-[#30363d]'} ${i === stepIdx ? 'w-6' : 'w-3'}`} />
                ))}
              </div>
            )}
          </div>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-300 transition-colors">
            <X size={16} />
          </button>
        </div>

        {/* Step label */}
        {step !== 'generating' && (
          <div className="px-5 pt-4 text-xs font-medium text-[#007AC1] uppercase tracking-wider">
            {stepIdx + 1} / {steps.length} — {STEP_LABELS_UI[step]}
          </div>
        )}

        {/* Content */}
        <div className="px-5 py-4 min-h-[200px]">
          {renderStep()}
        </div>

        {/* Footer nav */}
        {step !== 'generating' && (
          <div className="flex items-center justify-between px-5 pb-5">
            <button
              onClick={() => {
                if (stepIdx === 0) onClose()
                else setStep(steps[stepIdx - 1])
              }}
              className="flex items-center gap-1 text-sm text-gray-400 hover:text-gray-200 transition-colors"
            >
              <ChevronLeft size={14} />
              {stepIdx === 0 ? 'Cancel' : 'Back'}
            </button>

            {stepIdx < steps.length - 1 ? (
              <button
                onClick={() => setStep(steps[stepIdx + 1])}
                disabled={!canNext}
                className="flex items-center gap-1 px-4 py-2 bg-[#007AC1] text-white text-sm rounded-md hover:bg-[#0069a8] disabled:opacity-40 transition-colors"
              >
                Next <ChevronRight size={14} />
              </button>
            ) : (
              <button
                onClick={generate}
                className="flex items-center gap-2 px-4 py-2 bg-[#007AC1] text-white text-sm rounded-md hover:bg-[#0069a8] transition-colors"
              >
                <Loader2 size={14} className="opacity-0" />
                Generate Plan
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
