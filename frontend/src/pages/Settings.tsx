import { useState, useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { RefreshCw, Check, MapPin, Wifi, WifiOff, Loader2 } from 'lucide-react'
import { api } from '../api/client'
import { useCoach } from '../context/coach'
import { useAuth } from '../context/auth'

export default function Settings() {
  const qc = useQueryClient()
  const { user, refreshUser } = useAuth()
  const [days, setDays] = useState(30)
  const [result, setResult] = useState<{ synced: number; created: number; updated: number } | null>(null)
  const { enabled: coachEnabled, setEnabled: setCoachEnabled } = useCoach()
  const [weatherCity, setWeatherCity] = useState('Toulouse')
  const [citySaved, setCitySaved] = useState(false)
  const [authLog, setAuthLog] = useState<string | null>(null)
  const [garminEmail, setGarminEmail] = useState('')
  const [garminPassword, setGarminPassword] = useState('')
  const [credsSaved, setCredsSaved] = useState(false)
  const [credsError, setCredsError] = useState('')

  useEffect(() => {
    api.appSettings.get().then(s => setWeatherCity(s.weather_city))
  }, [])

  const { data: authStatus, refetch: refetchAuth } = useQuery({
    queryKey: ['auth-status'],
    queryFn: api.sync.authStatus,
    refetchInterval: 60_000,
  })

  const connect = useMutation({
    mutationFn: api.sync.browserAuth,
    onSuccess: (data) => {
      setAuthLog(data.output)
      refetchAuth()
      qc.invalidateQueries({ queryKey: ['auth-status'] })
    },
    onError: (e) => setAuthLog(String(e)),
  })

  async function saveCity() {
    await api.appSettings.update({ weather_city: weatherCity })
    setCitySaved(true)
    setTimeout(() => setCitySaved(false), 2000)
  }

  const sync = useMutation({
    mutationFn: () => api.sync.run(days),
    onSuccess: (data) => setResult(data),
  })

  const isOk = authStatus?.status === 'ok'
  const isMissing = !authStatus || authStatus.status === 'missing'
  const dotColor = isOk ? 'bg-green-500' : isMissing ? 'bg-red-500' : 'bg-orange-400'

  async function saveGarminCreds() {
    setCredsError('')
    try {
      await api.auth.updateGarminCreds(garminEmail, garminPassword)
      setCredsSaved(true)
      setGarminPassword('')
      await refreshUser()
      qc.invalidateQueries({ queryKey: ['auth-status'] })
      setTimeout(() => setCredsSaved(false), 2000)
    } catch (e) {
      setCredsError(String(e))
    }
  }

  return (
    <div className="space-y-6 max-w-lg">
      <h1 className="text-xl font-semibold text-gray-100">Settings</h1>

      {/* Garmin credentials */}
      <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-gray-200">Garmin account</h2>
          {user?.has_garmin && (
            <span className="text-xs text-green-400 flex items-center gap-1"><Check size={12} /> Connected</span>
          )}
        </div>
        <p className="text-xs text-gray-400">Your Garmin Connect credentials — stored on the server and used to sync your runs.</p>
        <div className="space-y-2">
          <input
            type="email"
            placeholder="Garmin email"
            value={garminEmail}
            onChange={e => setGarminEmail(e.target.value)}
            className="w-full bg-[#0d1117] border border-[#30363d] rounded px-3 py-2 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]"
          />
          <input
            type="password"
            placeholder="Garmin password"
            value={garminPassword}
            onChange={e => setGarminPassword(e.target.value)}
            className="w-full bg-[#0d1117] border border-[#30363d] rounded px-3 py-2 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]"
          />
        </div>
        {credsError && <p className="text-red-400 text-xs">{credsError}</p>}
        <button
          onClick={saveGarminCreds}
          disabled={!garminEmail || !garminPassword}
          className="flex items-center gap-1.5 px-4 py-2 bg-[#007AC1] text-white text-sm rounded-md hover:bg-[#0069a8] disabled:opacity-40 transition-colors"
        >
          {credsSaved ? <><Check size={13} /> Saved</> : 'Save credentials'}
        </button>
      </div>

      {/* Garmin */}
      <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-gray-200">Garmin Connect</h2>
          <div className="flex items-center gap-2">
            <span className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${dotColor} ${isOk ? 'shadow-[0_0_6px_1px_rgba(34,197,94,0.5)]' : ''}`} />
            <span className={`text-xs ${isOk ? 'text-green-400' : isMissing ? 'text-red-400' : 'text-orange-400'}`}>
              {authStatus?.label ?? 'Checking…'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <button
            onClick={() => { setAuthLog(null); connect.mutate() }}
            disabled={connect.isPending}
            className="flex items-center gap-2 px-4 py-2 bg-[#007AC1] text-white text-sm rounded-md hover:bg-[#0069a8] disabled:opacity-50 transition-colors"
          >
            {connect.isPending
              ? <><Loader2 size={14} className="animate-spin" /> Connecting…</>
              : isOk
              ? <><Wifi size={14} /> Reconnect</>
              : <><WifiOff size={14} /> Connect</>
            }
          </button>

          <select
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="bg-[#0d1117] border border-[#30363d] rounded px-3 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]"
          >
            <option value={7}>7 days</option>
            <option value={30}>30 days</option>
            <option value={60}>60 days</option>
            <option value={90}>90 days</option>
            <option value={180}>6 months</option>
            <option value={365}>1 year</option>
          </select>

          <button
            onClick={() => sync.mutate()}
            disabled={sync.isPending || !isOk}
            title={!isOk ? 'Connect to Garmin first' : undefined}
            className="flex items-center gap-2 px-4 py-2 border border-[#30363d] text-gray-300 text-sm rounded-md hover:bg-white/5 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          >
            <RefreshCw size={14} className={sync.isPending ? 'animate-spin' : ''} />
            {sync.isPending ? 'Syncing…' : 'Sync'}
          </button>
        </div>

        {connect.isPending && (
          <p className="text-xs text-gray-500">Browser window opened — logging in automatically, don't close it.</p>
        )}
        {authLog && (
          <pre className={`text-[11px] rounded p-3 overflow-x-auto whitespace-pre-wrap ${connect.isError ? 'bg-red-950/40 text-red-300' : 'bg-[#0d1117] text-green-300'}`}>
            {authLog}
          </pre>
        )}
        {result && (
          <div className="flex items-center gap-2 text-green-400 text-sm">
            <Check size={14} />
            Synced {result.synced} activities ({result.created} new, {result.updated} updated)
          </div>
        )}
        {sync.isError && (
          <p className="text-red-400 text-sm">Sync error: {String(sync.error)}</p>
        )}
      </div>

      {/* Weather */}
      <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-5 space-y-3">
        <h2 className="text-sm font-semibold text-gray-200">Weather</h2>
        <p className="text-xs text-gray-400">
          City used for the training plan calendar weather forecast (temperature at 8 am).
        </p>
        <div className="flex items-center gap-2">
          <MapPin size={14} className="text-gray-500 flex-shrink-0" />
          <input
            value={weatherCity}
            onChange={e => { setWeatherCity(e.target.value); setCitySaved(false) }}
            onKeyDown={e => e.key === 'Enter' && saveCity()}
            placeholder="Toulouse"
            className="flex-1 bg-[#0d1117] border border-[#30363d] rounded px-3 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1]"
          />
          <button
            onClick={saveCity}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-[#007AC1] text-white text-sm rounded-md hover:bg-[#0069a8] transition-colors"
          >
            {citySaved ? <><Check size={13} /> Saved</> : 'Save'}
          </button>
        </div>
      </div>

      {/* AI Coach toggle */}
      <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-gray-200">AI Coach</h2>
            <p className="text-xs text-gray-400 mt-1">
              Enable the coach chat and run debrief features powered by Claude.
            </p>
          </div>
          <button
            onClick={() => setCoachEnabled(!coachEnabled)}
            className={[
              'relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none',
              coachEnabled ? 'bg-[#007AC1]' : 'bg-[#30363d]',
            ].join(' ')}
            role="switch"
            aria-checked={coachEnabled}
          >
            <span className={[
              'pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow transform transition-transform duration-200',
              coachEnabled ? 'translate-x-5' : 'translate-x-0',
            ].join(' ')} />
          </button>
        </div>
      </div>

      {/* Env setup */}
      <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-5 space-y-3">
        <h2 className="text-sm font-semibold text-gray-200">Environment Setup</h2>
        <p className="text-xs text-gray-400">Create <code className="bg-[#0d1117] px-1 rounded">backend/.env</code> with:</p>
        <pre className="bg-[#0d1117] rounded p-3 text-xs text-green-300 overflow-x-auto">
{`GARMIN_EMAIL=your@email.com
GARMIN_PASSWORD=yourpassword
ANTHROPIC_API_KEY=sk-ant-...
DATABASE_URL=sqlite:///./garmin_dash.db`}
        </pre>
      </div>
    </div>
  )
}
