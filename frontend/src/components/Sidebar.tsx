import { NavLink, useLocation } from 'react-router-dom'
import { LandmarkIcon, X } from 'lucide-react'
import { NAV_GROUPS, activeNavPath } from '../lib/nav'

export function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const location = useLocation()
  const currentActivePath = activeNavPath(location.pathname)

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-20 bg-black/30 lg:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-30 flex w-64 shrink-0 flex-col overflow-hidden
          bg-gradient-to-b from-slate-900 via-indigo-950 to-slate-900
          transition-transform lg:translate-x-0
          ${open ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-2">
            <LandmarkIcon className="size-5 text-blue-400" />
            <span className="text-sm font-semibold text-white">
              Tally Financial Reconciliation
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-white/10 lg:hidden"
            aria-label="Close navigation"
          >
            <X className="size-5" />
          </button>
        </div>

        <nav className="relative z-10 flex flex-1 flex-col gap-5 overflow-y-auto p-3">
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              <h2 className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                {group.label}
              </h2>
              <div className="flex flex-col gap-1">
                {group.items.map((item) => {
                  const Icon = item.icon
                  const active = item.path === currentActivePath
                  return (
                    <NavLink
                      key={item.path}
                      to={item.path}
                      onClick={onClose}
                      className={`flex items-center justify-between rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                        active ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className={`size-4 shrink-0 ${active ? 'text-white' : 'text-slate-400'}`} aria-hidden="true" />
                        {item.label}
                      </span>
                      {item.comingSoon && (
                        <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-normal text-slate-400">
                          Soon
                        </span>
                      )}
                    </NavLink>
                  )
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* Purely decorative — no semantic content, hidden from assistive tech. */}
        <svg
          className="pointer-events-none absolute inset-x-0 bottom-0 h-40 w-full opacity-30"
          viewBox="0 0 256 160"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="sidebar-wave" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#6366f1" />
              <stop offset="100%" stopColor="#a855f7" />
            </linearGradient>
          </defs>
          <path
            d="M0 100 C 50 60, 90 140, 140 90 S 220 40, 256 80 V160 H0 Z"
            fill="url(#sidebar-wave)"
          />
          <path
            d="M0 120 C 60 90, 100 150, 150 110 S 210 70, 256 110 V160 H0 Z"
            fill="url(#sidebar-wave)"
            opacity="0.5"
          />
        </svg>
      </aside>
    </>
  )
}
