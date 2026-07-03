import ChatPanel from '../components/ChatPanel'

export default function CoachChat() {
  return (
    <div className="flex flex-col h-full space-y-4" style={{ height: 'calc(100vh - 80px)' }}>
      <h1 className="text-xl font-semibold text-gray-100">Coach Chat</h1>
      <p className="text-sm text-gray-400">
        Ask anything about your training — load, trends, upcoming races, plan adjustments.
      </p>
      <div className="flex-1 min-h-0">
        <ChatPanel placeholder="How is my fitness trending? What should I focus on this week?" />
      </div>
    </div>
  )
}
