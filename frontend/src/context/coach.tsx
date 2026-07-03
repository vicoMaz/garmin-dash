import { createContext, useContext, useState } from 'react'

interface CoachCtx {
  enabled: boolean
  setEnabled: (v: boolean) => void
}

const CoachContext = createContext<CoachCtx>({ enabled: true, setEnabled: () => {} })

export function CoachProvider({ children }: { children: React.ReactNode }) {
  const [enabled, setEnabledState] = useState(
    () => localStorage.getItem('coachEnabled') !== 'false'
  )

  function setEnabled(v: boolean) {
    setEnabledState(v)
    localStorage.setItem('coachEnabled', String(v))
  }

  return <CoachContext.Provider value={{ enabled, setEnabled }}>{children}</CoachContext.Provider>
}

export const useCoach = () => useContext(CoachContext)
