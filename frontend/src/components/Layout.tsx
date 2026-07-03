import { NavLink, useNavigate } from 'react-router-dom'
import { Activity, BarChart2, Calendar, MessageSquare, Settings, User, LogOut } from 'lucide-react'
import clsx from 'clsx'
import { useCoach } from '../context/coach'
import { useAuth } from '../context/auth'

const baseNav = [
  { to: '/', label: 'Dashboard', icon: BarChart2, coachOnly: false },
  { to: '/activities', label: 'Activities', icon: Activity, coachOnly: false },
  { to: '/plan', label: 'Training Plan', icon: Calendar, coachOnly: false },
  { to: '/chat', label: 'Coach Chat', icon: MessageSquare, coachOnly: true },
  { to: '/profile', label: 'Profile', icon: User, coachOnly: false },
  { to: '/settings', label: 'Settings', icon: Settings, coachOnly: false },
]

export default function Layout({ children }: { children: React.ReactNode }) {
  const { enabled: coachEnabled } = useCoach()
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const nav = baseNav.filter(item => !item.coachOnly || coachEnabled)

  function handleLogout() {
    logout()
    navigate('/login')
  }

  return (
    <div className="flex h-screen overflow-hidden">
      <aside className="w-56 flex-shrink-0 bg-[#161b22] border-r border-[#30363d] flex flex-col">
        <div className="px-5 py-4 border-b border-[#30363d]">
          <span className="text-lg font-bold text-[#007AC1]">Garmin</span>
          <span className="text-lg font-light text-gray-300"> Dash</span>
        </div>
        <nav className="flex-1 py-4 space-y-1 px-2">
          {nav.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                clsx(
                  'flex items-center gap-3 px-3 py-2 rounded-md text-sm transition-colors',
                  isActive
                    ? 'bg-[#007AC1]/20 text-[#007AC1]'
                    : 'text-gray-400 hover:text-gray-200 hover:bg-white/5',
                )
              }
            >
              <Icon size={16} />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-[#30363d] px-3 py-3">
          <p className="text-xs text-gray-500 truncate mb-2">{user?.email}</p>
          <button
            onClick={handleLogout}
            className="flex items-center gap-2 text-xs text-gray-400 hover:text-red-400 transition-colors w-full"
          >
            <LogOut size={13} />
            Sign out
          </button>
        </div>
      </aside>
      <main className="flex-1 overflow-y-auto p-6">{children}</main>
    </div>
  )
}
