import {
  type LucideIcon,
  LandmarkIcon,
  LayoutDashboard,
  Link2,
  Download,
  Camera,
  BarChart3,
  Scale,
  BookOpen,
  CheckCircle2,
  FileText,
  RefreshCw,
  History,
} from 'lucide-react'

export interface NavItem {
  path: string
  label: string
  icon: LucideIcon
  /** True for pages not yet implemented. */
  comingSoon?: boolean
}

export interface NavGroup {
  label: string
  items: NavItem[]
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Overview',
    items: [{ path: '/', label: 'Dashboard', icon: LayoutDashboard }],
  },
  {
    label: 'Data Management',
    items: [
      { path: '/tally-connection', label: 'Tally Connection', icon: Link2 },
      { path: '/extract', label: 'Data Extraction', icon: Download },
      { path: '/reports', label: 'Extraction Snapshots', icon: Camera },
    ],
  },
  {
    label: 'Financial Reports',
    items: [
      { path: '/reports/pl', label: 'Profit & Loss', icon: BarChart3 },
      { path: '/reports/bs', label: 'Balance Sheet', icon: Scale },
      { path: '/chart-of-accounts', label: 'Chart of Accounts', icon: BookOpen },
    ],
  },
  {
    label: 'Analysis',
    items: [
      { path: '/validation', label: 'Validation', icon: CheckCircle2 },
      { path: '/vouchers', label: 'Voucher Viewer', icon: FileText },
      { path: '/reconciliation', label: 'Reconciliation', icon: RefreshCw },
      { path: '/history', label: 'Validation History', icon: History },
    ],
  },
]

/** Flat list of every nav item, in display order. Kept for code that needs to enumerate all items (e.g. ComingSoon routing). */
export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((group) => group.items)

export function pageTitle(pathname: string): string {
  const exact = NAV_ITEMS.find((item) => item.path === pathname)
  if (exact) return exact.label
  if (pathname.startsWith('/reports/')) return 'Financial Report'
  if (pathname.startsWith('/chart-of-accounts/ledgers/')) return 'Ledger Detail'
  if (pathname.startsWith('/chart-of-accounts/')) return 'Chart of Accounts'
  if (pathname.startsWith('/vouchers/')) return 'Voucher Detail'
  return 'Tally Financial Reconciliation'
}

/** Icon counterpart to pageTitle, shown next to it in the header bar. Mirrors the same fallback
 *  structure, splitting the generic "Financial Report" prefix by report type where possible. */
export function pageIcon(pathname: string): LucideIcon {
  const exact = NAV_ITEMS.find((item) => item.path === pathname)
  if (exact) return exact.icon
  if (pathname.startsWith('/reports/pl/')) return BarChart3
  if (pathname.startsWith('/reports/bs/')) return Scale
  if (pathname.startsWith('/reports/')) return Camera
  if (pathname.startsWith('/chart-of-accounts/')) return BookOpen
  if (pathname.startsWith('/vouchers/')) return FileText
  return LandmarkIcon
}

/** Whether `itemPath` owns `pathname` as a prefix; `/` only owns itself, since otherwise it'd match every route. */
function isPrefixMatch(itemPath: string, pathname: string): boolean {
  if (itemPath === '/') return pathname === '/'
  return pathname === itemPath || pathname.startsWith(`${itemPath}/`)
}

/** The nav item to highlight for a location; when several prefix-match, the longest (most specific) path wins. */
export function activeNavPath(pathname: string): string | null {
  const matches = NAV_ITEMS.filter((item) => isPrefixMatch(item.path, pathname))
  if (matches.length === 0) return null
  return matches.reduce((best, item) => (item.path.length > best.path.length ? item : best)).path
}
