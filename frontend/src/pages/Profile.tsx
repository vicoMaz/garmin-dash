import { useState, useEffect } from 'react'
import { Plus, Trash2, Check, Trophy, RefreshCw, Loader2, Search } from 'lucide-react'
import { api } from '../api/client'

type PR = { distance: string; time: string; date: string }

const COMMON_DISTANCES = ['1 mile', '5K', '10K', '15K', 'Half Marathon', 'Marathon']

const inp = 'bg-[#0d1117] border border-[#30363d] rounded px-3 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1] w-full'
const inpSm = 'bg-[#0d1117] border border-[#30363d] rounded px-2 py-1 text-sm text-gray-200 focus:outline-none focus:border-[#007AC1] w-full'

function emptyPR(): PR { return { distance: '', time: '', date: '' } }

function timeToSec(t: string): number | null {
  const parts = t.split(':').map(Number)
  if (!parts.length || parts.some(n => Number.isNaN(n))) return null
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  return null
}

export default function Profile() {
  const [age, setAge] = useState('')
  const [weight, setWeight] = useState('')
  const [height, setHeight] = useState('')
  const [prs, setPrs] = useState<PR[]>([])
  const [saved, setSaved] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [filling, setFilling] = useState(false)
  const [fillMsg, setFillMsg] = useState('')
  const [detecting, setDetecting] = useState(false)
  const [detectMsg, setDetectMsg] = useState('')

  useEffect(() => {
    api.profile.get().then(data => {
      setAge(data.age?.toString() ?? '')
      setWeight(data.weight_kg?.toString() ?? '')
      setHeight(data.height_cm?.toString() ?? '')
      setPrs(data.prs.map(p => ({ ...p, date: p.date ?? '' })))
      setLoaded(true)
    })
  }, [])

  async function autofill() {
    setFilling(true)
    setFillMsg('')
    try {
      const data = await api.profile.autofill()
      if (data.age) setAge(data.age.toString())
      if (data.weight_kg) setWeight(data.weight_kg.toString())
      if (data.height_cm) setHeight(data.height_cm.toString())
      if (data.prs?.length) setPrs(data.prs.map(p => ({ ...p, date: p.date ?? '' })))
      setFillMsg('Filled from Garmin')
      setTimeout(() => setFillMsg(''), 3000)
    } catch (e) {
      setFillMsg('Could not fetch from Garmin')
    } finally {
      setFilling(false)
    }
  }

  async function detectFromActivities() {
    setDetecting(true)
    setDetectMsg('')
    try {
      const data = await api.profile.detectPrs()
      setPrs(prev => {
        const merged = [...prev]
        for (const p of data.prs) {
          const idx = merged.findIndex(m => m.distance.trim().toLowerCase() === p.distance.trim().toLowerCase())
          if (idx === -1) {
            merged.push({ ...p, date: p.date ?? '' })
            continue
          }
          const existingSec = timeToSec(merged[idx].time)
          const detectedSec = timeToSec(p.time)
          if (existingSec == null || (detectedSec != null && detectedSec < existingSec)) {
            merged[idx] = { ...merged[idx], time: p.time, date: p.date ?? merged[idx].date }
          }
        }
        return merged
      })
      setDetectMsg(data.prs.length ? 'Updated from activities' : 'No matching activities found')
      setTimeout(() => setDetectMsg(''), 3000)
    } catch (e) {
      setDetectMsg('Could not scan activities')
    } finally {
      setDetecting(false)
    }
  }

  function setPR(i: number, field: keyof PR, val: string) {
    setPrs(prev => { const next = [...prev]; next[i] = { ...next[i], [field]: val }; return next })
  }
  function addPR() { setPrs(prev => [...prev, emptyPR()]) }
  function removePR(i: number) { setPrs(prev => prev.filter((_, j) => j !== i)) }

  async function handleSave() {
    await api.profile.update({
      age: age ? parseInt(age) : null,
      weight_kg: weight ? parseFloat(weight) : null,
      height_cm: height ? parseFloat(height) : null,
      prs: prs.filter(p => p.distance || p.time).map(p => ({ ...p, date: p.date || null })),
    })
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
  }

  if (!loaded) return <div className="text-gray-500 text-sm p-4">Loading…</div>

  return (
    <div className="space-y-6 max-w-xl">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-gray-100">Profile</h1>
        <div className="flex items-center gap-2">
          {(detectMsg || fillMsg) && (
            <span className={`text-xs ${(detectMsg || fillMsg).startsWith('Could') ? 'text-red-400' : 'text-green-400'}`}>
              {detectMsg || fillMsg}
            </span>
          )}
          <button
            onClick={detectFromActivities}
            disabled={detecting}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-[#30363d] text-gray-400 rounded-md hover:text-gray-200 hover:border-gray-500 transition-colors disabled:opacity-40"
          >
            {detecting
              ? <><Loader2 size={13} className="animate-spin" /> Scanning…</>
              : <><Search size={13} /> Detect from activities</>}
          </button>
          <button
            onClick={autofill}
            disabled={filling}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-[#30363d] text-gray-400 rounded-md hover:text-gray-200 hover:border-gray-500 transition-colors disabled:opacity-40"
          >
            {filling
              ? <><Loader2 size={13} className="animate-spin" /> Fetching…</>
              : <><RefreshCw size={13} /> Fill from Garmin</>}
          </button>
        </div>
      </div>

      {/* Basic info */}
      <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-5 space-y-4">
        <h2 className="text-sm font-semibold text-gray-200">Personal Info</h2>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <label className="text-xs text-gray-400 mb-1.5 block">Age</label>
            <input
              type="number" min="1" max="120"
              value={age}
              onChange={e => setAge(e.target.value)}
              placeholder="—"
              className={inp}
            />
          </div>
          <div>
            <label className="text-xs text-gray-400 mb-1.5 block">Weight (kg)</label>
            <input
              type="number" min="30" max="200" step="0.1"
              value={weight}
              onChange={e => setWeight(e.target.value)}
              placeholder="—"
              className={inp}
            />
          </div>
          <div>
            <label className="text-xs text-gray-400 mb-1.5 block">Height (cm)</label>
            <input
              type="number" min="100" max="230" step="0.1"
              value={height}
              onChange={e => setHeight(e.target.value)}
              placeholder="—"
              className={inp}
            />
          </div>
        </div>
      </div>

      {/* Personal records */}
      <div className="bg-[#161b22] border border-[#30363d] rounded-lg p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Trophy size={14} className="text-yellow-400" />
          <h2 className="text-sm font-semibold text-gray-200">Personal Records</h2>
        </div>

        <div className="space-y-2">
          {prs.length > 0 && (
            <div className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2 px-1">
              <span className="text-[10px] text-gray-500 uppercase font-medium">Distance</span>
              <span className="text-[10px] text-gray-500 uppercase font-medium">Time</span>
              <span className="text-[10px] text-gray-500 uppercase font-medium">Date</span>
              <span className="w-6" />
            </div>
          )}

          {prs.map((pr, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2 items-center">
              <div className="relative">
                <input
                  list={`dist-list-${i}`}
                  value={pr.distance}
                  onChange={e => setPR(i, 'distance', e.target.value)}
                  placeholder="5K"
                  className={inpSm}
                />
                <datalist id={`dist-list-${i}`}>
                  {COMMON_DISTANCES.map(d => <option key={d} value={d} />)}
                </datalist>
              </div>

              <input
                value={pr.time}
                onChange={e => setPR(i, 'time', e.target.value)}
                placeholder="18:30"
                className={inpSm}
              />

              <input
                type="date"
                value={pr.date}
                onChange={e => setPR(i, 'date', e.target.value)}
                className={inpSm + ' text-gray-400'}
              />

              <button
                onClick={() => removePR(i)}
                className="text-gray-600 hover:text-red-400 transition-colors p-1"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}

          <button
            onClick={addPR}
            className="flex items-center gap-1.5 text-xs text-[#007AC1] hover:text-[#0069a8] transition-colors py-1"
          >
            <Plus size={12} /> Add PR
          </button>
        </div>
      </div>

      {/* Save */}
      <button
        onClick={handleSave}
        className="flex items-center gap-2 px-5 py-2 bg-[#007AC1] text-white text-sm rounded-md hover:bg-[#0069a8] transition-colors"
      >
        {saved ? <><Check size={14} /> Saved</> : 'Save profile'}
      </button>
    </div>
  )
}
