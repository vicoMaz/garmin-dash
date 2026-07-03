import { createContext, useContext, useState, useEffect, ReactNode } from 'react'

const TOKEN_KEY = 'garmin_dash_token'

interface AuthUser {
  id: number
  email: string
  has_garmin: boolean
}

interface AuthContextValue {
  token: string | null
  user: AuthUser | null
  login: (email: string, password: string) => Promise<void>
  register: (email: string, password: string) => Promise<void>
  logout: () => void
  refreshUser: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(TOKEN_KEY))
  const [user, setUser] = useState<AuthUser | null>(null)

  async function fetchMe(t: string) {
    const res = await fetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${t}` },
    })
    if (!res.ok) {
      localStorage.removeItem(TOKEN_KEY)
      setToken(null)
      setUser(null)
      return
    }
    setUser(await res.json())
  }

  useEffect(() => {
    if (token) fetchMe(token)
    else setUser(null)
  }, [token])

  async function login(email: string, password: string) {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || 'Login failed')
    }
    const data = await res.json()
    localStorage.setItem(TOKEN_KEY, data.token)
    setToken(data.token)
    setUser({ id: data.id, email: data.email, has_garmin: false })
  }

  async function register(email: string, password: string) {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.detail || 'Registration failed')
    }
    const data = await res.json()
    localStorage.setItem(TOKEN_KEY, data.token)
    setToken(data.token)
    setUser({ id: data.id, email: data.email, has_garmin: false })
  }

  function logout() {
    localStorage.removeItem(TOKEN_KEY)
    setToken(null)
    setUser(null)
  }

  async function refreshUser() {
    if (token) await fetchMe(token)
  }

  return (
    <AuthContext.Provider value={{ token, user, login, register, logout, refreshUser }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
