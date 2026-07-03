import { useState, useRef, useEffect } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api } from '../api/client'

type Msg = { role: 'user' | 'assistant'; content: string }

const mdClass = `
  text-xs leading-relaxed
  [&_p]:mt-1 [&_p:first-child]:mt-0
  [&_strong]:text-gray-100 [&_em]:text-gray-200
  [&_ul]:mt-1 [&_ul]:pl-3 [&_ul]:space-y-0.5 [&_li]:marker:text-gray-600
  [&_ol]:mt-1 [&_ol]:pl-3 [&_ol]:space-y-0.5
  [&_h1]:text-sm [&_h1]:font-semibold [&_h1]:text-gray-200 [&_h1]:mt-2
  [&_h2]:text-xs [&_h2]:font-semibold [&_h2]:text-gray-200 [&_h2]:mt-2
  [&_h3]:text-xs [&_h3]:font-medium [&_h3]:text-gray-300 [&_h3]:mt-1
`.trim()

interface ChartPanelProps {
  title: string
  metric: string
  buildSummary: () => string
  children: React.ReactNode
  className?: string
}

export default function ChartPanel({ title, metric, buildSummary, children, className = '' }: ChartPanelProps) {
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<Msg[]>([])     // full thread
  const [pending, setPending] = useState('')               // streaming text
  const [loading, setLoading] = useState(false)
  const [input, setInput] = useState('')
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // Only scroll once when a full message is committed, not on every streaming chunk
  useEffect(() => {
    if (open && messages.length > 1) bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [messages, open])

  async function runStream(thread: Msg[]) {
    setLoading(true)
    setPending('')
    let full = ''
    try {
      await api.chat.analyze(metric, buildSummary(), thread, chunk => {
        full += chunk
        setPending(full)
      })
      setMessages(prev => [...prev, { role: 'assistant', content: full }])
    } finally {
      setPending('')
      setLoading(false)
      setTimeout(() => inputRef.current?.focus(), 50)
    }
  }

  function handleAnalyze() {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    // If we already have a conversation, just re-open it
    if (messages.length > 0) return
    // Fresh analysis: seed with the initial user message
    const seed: Msg = {
      role: 'user',
      content: `Analyze my ${metric} data:\n\n${buildSummary()}`,
    }
    setMessages([seed])
    runStream([seed])
  }

  async function sendFollowUp() {
    const text = input.trim()
    if (!text || loading) return
    setInput('')
    const userMsg: Msg = { role: 'user', content: text }
    const newThread = [...messages, userMsg]
    setMessages(newThread)
    await runStream(newThread)
  }

  function reanalyze() {
    const seed: Msg = {
      role: 'user',
      content: `Analyze my ${metric} data:\n\n${buildSummary()}`,
    }
    setMessages([seed])
    runStream([seed])
  }

  // Display: skip the first (hidden) system-style user message, show the rest
  const displayMsgs = messages.slice(1)
  const hasResponse = displayMsgs.length > 0 || !!pending

  const btnLabel = loading ? 'Analyzing…'
    : open ? 'Close'
    : messages.length > 0 ? '✦ Show analysis'
    : '✦ Analyze'

  return (
    <div className={`bg-[#161b22] border border-[#30363d] rounded-lg p-4 ${className}`}>
      {/* header */}
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-medium text-gray-400">{title}</h2>
        <button
          onClick={handleAnalyze}
          disabled={loading && !open}
          className="text-xs border border-[#30363d] rounded px-2 py-1 transition-colors disabled:opacity-40
            text-blue-400 hover:text-blue-300 hover:border-blue-800"
        >
          {btnLabel}
        </button>
      </div>

      {/* chart */}
      {children}

      {/* analysis panel */}
      {open && (
        <div className="mt-4 pt-4 border-t border-[#30363d] space-y-3">

          {/* conversation thread */}
          {displayMsgs.map((msg, i) =>
            msg.role === 'assistant' ? (
              <div key={i} className={`text-gray-300 ${mdClass}`}>
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
              </div>
            ) : (
              <div key={i} className="flex gap-2 items-start">
                <span className="text-blue-500 text-xs mt-0.5 shrink-0">›</span>
                <p className="text-xs text-blue-300 italic">{msg.content}</p>
              </div>
            )
          )}

          {/* streaming */}
          {pending && (
            <div className={`text-gray-300 ${mdClass}`}>
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{pending}</ReactMarkdown>
            </div>
          )}

          {/* loading placeholder */}
          {loading && !pending && (
            <p className="text-xs text-gray-600 animate-pulse">Analyzing…</p>
          )}

          <div ref={bottomRef} />

          {/* input row — visible once there's an initial response */}
          {hasResponse && !loading && (
            <div className="flex gap-2 items-center pt-1">
              <input
                ref={inputRef}
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendFollowUp() } }}
                placeholder="Ask a follow-up…"
                className="flex-1 bg-[#0d1117] border border-[#30363d] rounded px-3 py-1.5 text-xs
                  text-gray-300 placeholder-gray-600 focus:outline-none focus:border-blue-800 transition-colors"
              />
              <button
                onClick={sendFollowUp}
                disabled={!input.trim()}
                className="text-xs px-3 py-1.5 bg-blue-900/40 border border-blue-800/50 rounded
                  text-blue-300 hover:bg-blue-900/70 disabled:opacity-30 transition-colors"
              >
                Send
              </button>
              <button
                onClick={reanalyze}
                className="text-xs text-gray-600 hover:text-gray-400 transition-colors"
                title="Re-analyze from scratch"
              >
                ↺
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
