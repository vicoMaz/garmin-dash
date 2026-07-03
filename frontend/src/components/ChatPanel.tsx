import { useState, useRef, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Send, Loader2 } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api, type ChatMessage } from '../api/client'

interface Props {
  activityId?: number
  placeholder?: string
  autoPrompt?: string
}

export default function ChatPanel({ activityId, placeholder = 'Ask your coach...', autoPrompt }: Props) {
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [streamBuf, setStreamBuf] = useState('')
  const bottomRef = useRef<HTMLDivElement>(null)
  const autoFired = useRef(false)
  const qc = useQueryClient()

  const historyKey = ['chat-history', activityId]
  const { data: history = [], isSuccess } = useQuery<ChatMessage[]>({
    queryKey: historyKey,
    queryFn: () => api.chat.history(activityId),
  })

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [history, streamBuf])

  useEffect(() => {
    if (!autoPrompt || !isSuccess || autoFired.current || streaming) return
    if (history.length === 0) {
      autoFired.current = true
      sendMessage(autoPrompt)
    }
  }, [isSuccess, history.length])

  async function sendMessage(msg: string) {
    if (!msg.trim() || streaming) return
    setStreaming(true)
    setStreamBuf('')
    try {
      await api.chat.send(msg, activityId, (chunk) => {
        setStreamBuf((b) => b + chunk)
      })
      await qc.invalidateQueries({ queryKey: historyKey })
    } finally {
      setStreaming(false)
      setStreamBuf('')
    }
  }

  async function send() {
    const msg = input.trim()
    if (!msg) return
    setInput('')
    await sendMessage(msg)
  }

  const messages: { role: string; content: string; id?: number }[] = [...history]
  if (streaming) messages.push({ role: 'assistant', content: streamBuf || '…' })

  return (
    <div className="flex flex-col h-full bg-[#161b22] border border-[#30363d] rounded-lg overflow-hidden">
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.length === 0 && (
          <p className="text-gray-500 text-sm text-center mt-8">
            No messages yet. Start the conversation!
          </p>
        )}
        {messages.map((m, i) => (
          <div key={m.id ?? `stream-${i}`} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div
              className={`max-w-[85%] rounded-lg px-4 py-2 text-sm ${
                m.role === 'user'
                  ? 'bg-[#007AC1] text-white whitespace-pre-wrap'
                  : 'bg-[#21262d] text-gray-200 prose prose-invert prose-sm max-w-none'
              }`}
            >
              {m.role === 'user' ? m.content : (
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    table: ({ children }) => (
                      <div className="overflow-x-auto my-2">
                        <table className="w-full text-xs border-collapse">{children}</table>
                      </div>
                    ),
                    thead: ({ children }) => (
                      <thead className="border-b border-[#30363d]">{children}</thead>
                    ),
                    th: ({ children }) => (
                      <th className="px-3 py-1.5 text-left text-gray-400 font-medium whitespace-nowrap">{children}</th>
                    ),
                    td: ({ children }) => (
                      <td className="px-3 py-1.5 border-t border-[#30363d] text-gray-200">{children}</td>
                    ),
                    tr: ({ children }) => (
                      <tr className="hover:bg-[#161b22] transition-colors">{children}</tr>
                    ),
                  }}
                >
                  {m.content}
                </ReactMarkdown>
              )}
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
      <div className="p-3 border-t border-[#30363d] flex gap-2">
        <input
          className="flex-1 bg-[#0d1117] border border-[#30363d] rounded-md px-3 py-2 text-sm text-gray-200 placeholder-gray-500 focus:outline-none focus:border-[#007AC1]"
          placeholder={placeholder}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && send()}
          disabled={streaming}
        />
        <button
          onClick={send}
          disabled={streaming || !input.trim()}
          className="px-3 py-2 bg-[#007AC1] text-white rounded-md disabled:opacity-40 hover:bg-[#0069a8] transition-colors"
        >
          {streaming ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
        </button>
      </div>
    </div>
  )
}
