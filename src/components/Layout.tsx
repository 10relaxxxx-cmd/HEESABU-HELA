import { useEffect, useRef, useState } from 'react'
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  LayoutDashboard, ShoppingCart, Package, Boxes, Tags, ArrowLeftRight, Truck, ShoppingBag,
  Receipt, Users, HandCoins, Wallet, BarChart3, UserCog, Building2, Settings, CreditCard,
  Search, Bell, Menu, X, AlertTriangle, ChevronDown, Crown, Headset,
} from 'lucide-react'
import { useAppStore, isRestricted, daysLeft, trialProgress, subscriptionRestrictionMessage } from '@/store/appStore'
import { useAuth } from '@/hooks/useAuth'
import { AssistantWidget } from '@/components/AssistantWidget'
import { clearToken } from '@/lib/auth'
import { api } from '@/lib/api'
import { useHoverDismiss } from '@/hooks/useHoverDismiss'
import type { AppNotification } from '@/lib/types'

const NAV_SECTIONS = [
  {
    label: 'Sell',
    items: [
      { to: '/app', label: 'Overview', icon: LayoutDashboard, roles: null },
      { to: '/app/pos', label: 'Point of Sale', icon: ShoppingCart, roles: ['owner', 'admin', 'manager', 'cashier'] },
    ],
  },
  {
    label: 'Catalogue',
    items: [
      { to: '/app/products', label: 'Products', icon: Package, roles: ['owner', 'admin', 'manager', 'inventory_manager'] },
      { to: '/app/inventory', label: 'Inventory', icon: Boxes, roles: ['owner', 'admin', 'manager', 'inventory_manager'] },
      { to: '/app/categories', label: 'Categories', icon: Tags, roles: ['owner', 'admin', 'manager', 'inventory_manager'] },
      { to: '/app/adjustments', label: 'Stock Adjustments', icon: ArrowLeftRight, roles: ['owner', 'admin', 'manager', 'inventory_manager'] },
      { to: '/app/transfers', label: 'Transfers', icon: ArrowLeftRight, roles: ['owner', 'admin', 'manager', 'inventory_manager'] },
    ],
  },
  {
    label: 'Operations',
    items: [
      { to: '/app/suppliers', label: 'Suppliers', icon: Truck, roles: ['owner', 'admin', 'manager', 'accountant'] },
      { to: '/app/purchases', label: 'Purchases', icon: ShoppingBag, roles: ['owner', 'admin', 'manager', 'inventory_manager', 'accountant'] },
      { to: '/app/sales', label: 'Sales', icon: Receipt, roles: ['owner', 'admin', 'manager', 'cashier', 'accountant'] },
      { to: '/app/customers', label: 'Customers', icon: Users, roles: ['owner', 'admin', 'manager', 'cashier'] },
      { to: '/app/credit', label: 'Customer Credit', icon: HandCoins, roles: ['owner', 'admin', 'manager', 'accountant'] },
      { to: '/app/expenses', label: 'Expenses', icon: Wallet, roles: ['owner', 'admin', 'manager', 'accountant'] },
    ],
  },
  {
    label: 'Insight & Team',
    items: [
      { to: '/app/reports', label: 'Reports', icon: BarChart3, roles: ['owner', 'admin', 'manager', 'accountant'] },
      { to: '/app/employees', label: 'Employees', icon: UserCog, roles: ['owner', 'admin'] },
      { to: '/app/branches', label: 'Branches', icon: Building2, roles: ['owner', 'admin'] },
    ],
  },
  {
    label: 'System',
    items: [
      { to: '/app/settings', label: 'Settings', icon: Settings, roles: ['owner', 'admin'] },
      { to: '/app/subscription', label: 'Subscription', icon: CreditCard, roles: ['owner', 'admin'] },
      { to: '/app/support', label: '24/7 Support', icon: Headset, roles: null },
    ],
  },
]

export function AppLayout() {
  useAuth()
  const { business, membership, profile, branches, activeBranchId, setActiveBranchId, subscription, restrictionReason, plan, loading } = useAppStore()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const sidebarTriggerRef = useRef<HTMLButtonElement>(null)
  const [notifs, setNotifs] = useState<AppNotification[]>([])
  const [activeHeaderPopover, setActiveHeaderPopover] = useState<{
    name: 'notifications' | 'profile'
    pathname: string
  } | null>(null)
  const [logoutError, setLogoutError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const navigate = useNavigate()
  const location = useLocation()
  const activePopoverName = activeHeaderPopover?.pathname === location.pathname ? activeHeaderPopover.name : null
  const notificationsOpen = activePopoverName === 'notifications'
  const profileOpen = activePopoverName === 'profile'
  const notificationsMenu = useHoverDismiss(notificationsOpen, (open) => {
    setActiveHeaderPopover((active) => open
      ? { name: 'notifications', pathname: location.pathname }
      : active?.name === 'notifications' ? null : active)
  })
  const profileMenu = useHoverDismiss(profileOpen, (open) => {
    setActiveHeaderPopover((active) => open
      ? { name: 'profile', pathname: location.pathname }
      : active?.name === 'profile' ? null : active)
  })

  const role = membership?.role ?? 'cashier'
  const restricted = Boolean(business) && (isRestricted(subscription) || restrictionReason !== null)
  const allowedWhileRestricted = location.pathname === '/app/subscription' || location.pathname === '/app/support'
  const left = daysLeft(subscription)
  const unread = notifs.filter((n) => !n.is_read).length

  useEffect(() => {
    if (!business) return
    api.get<AppNotification[]>('/notifications').then(setNotifs).catch(() => {})
  }, [business])

  useEffect(() => {
    if (!sidebarOpen) return
    function closeSidebarOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setSidebarOpen(false)
      sidebarTriggerRef.current?.focus()
    }
    document.addEventListener('keydown', closeSidebarOnEscape)
    return () => document.removeEventListener('keydown', closeSidebarOnEscape)
  }, [sidebarOpen])

  if (!loading && business?.name === 'Google Business (Onboarding)') {
    return <Navigate to="/business-onboarding" replace />
  }

  if (!loading && business && restricted && !allowedWhileRestricted) {
    return <Navigate to="/app/subscription" replace />
  }

  async function markAllRead() {
    await api.post('/notifications/read-all')
    setNotifs((ns) => ns.map((n) => ({ ...n, is_read: true })))
  }

  const trialPct = trialProgress(subscription)
  const canSearchProducts = !restricted && ['owner', 'admin', 'manager', 'inventory_manager'].includes(role)

  return (
    <div className="min-h-[100dvh] flex bg-[#f6f7f8]">
      {/* Sidebar */}
      <aside id="app-sidebar" className={`fixed inset-y-0 left-0 z-40 w-[260px] bg-sidebar text-white flex flex-col transform transition-transform duration-200 lg:translate-x-0 lg:sticky lg:top-0 lg:h-dvh ${sidebarOpen ? 'translate-x-0 visible' : '-translate-x-full invisible lg:visible'}`}>
        <div className="flex items-center gap-3 px-5 h-[68px] border-b border-white/10 shrink-0">
          <div className="h-10 w-10 rounded-xl bg-white flex items-center justify-center shadow-lift overflow-hidden shrink-0">
            <img src="/brand-mark.png" alt="" className="h-10 w-10 object-contain" />
          </div>
          <div>
            <p className="font-bold text-white leading-tight tracking-tight text-[16px]">HESABU <span className="text-brand-400">HELA</span></p>
            <p className="text-[11px] text-white/50 leading-tight">Sell • Track • Grow</p>
          </div>
          <button className="ml-auto flex h-11 w-11 items-center justify-center text-white/70 hover:text-white lg:hidden" onClick={() => { setSidebarOpen(false); sidebarTriggerRef.current?.focus() }} aria-label="Close menu">
            <X size={20} />
          </button>
        </div>

        <nav aria-label="Workspace navigation" className="sidebar-scroll flex-1 px-3 py-4 overflow-y-auto">
          {NAV_SECTIONS.map((section) => {
            const items = section.items.filter((n) =>
              (!n.roles || n.roles.includes(role)) &&
              (!restricted || n.to === '/app/subscription' || n.to === '/app/support'))
            if (!items.length) return null
            return (
              <div key={section.label} className="mb-5">
                <p className="px-3 pb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-white/65">{section.label}</p>
                <div className="space-y-0.5">
                  {items.map((item) => (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.to === '/app'}
                      onClick={() => setSidebarOpen(false)}
                      className={({ isActive }) =>
                        `flex min-h-11 items-center gap-3 px-3 py-2 rounded-lg text-[13.5px] font-medium transition-all duration-150 ${
                          isActive
                            ? 'bg-brand-500/15 text-brand-300 shadow-[inset_0_0_0_1px_rgba(52,211,153,0.15)]'
                            : 'text-white/80 hover:text-white hover:bg-white/5'
                        }`
                      }
                    >
                      <item.icon size={17} className="shrink-0" />
                      {item.label}
                    </NavLink>
                  ))}
                </div>
              </div>
            )
          })}
        </nav>

        {/* Subscription card */}
        {plan && (
          <div className="px-4 pb-3 shrink-0">
            <button
              onClick={() => navigate('/app/subscription')}
              className="w-full text-left rounded-xl bg-white/5 border border-white/10 p-3.5 hover:bg-white/10 transition"
            >
              <div className="flex items-center gap-2">
                <Crown size={14} className="text-brand-300" />
                <span className="text-[13px] font-semibold text-white">{plan.name} plan</span>
                <span className="ml-auto text-[11px] text-white/50">
                  {subscription?.status === 'trial' && left !== null ? `${left}d left` : subscription?.status}
                </span>
              </div>
              {subscription?.status === 'trial' && (
                <div role="progressbar" aria-label="Trial elapsed" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(trialPct)} className="mt-2.5 h-1.5 rounded-full bg-white/10 overflow-hidden">
                  <div className="h-full bg-brand-400 rounded-full" style={{ width: `${trialPct}%` }} />
                </div>
              )}
              <p className="text-[11px] text-white/65 mt-2">{restricted ? 'Expired — contact support for subscription assistance' : 'Manage plan and subscription status'}</p>
            </button>
          </div>
        )}

        {/* User card */}
        <div className="px-4 py-4 border-t border-white/10 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-full bg-gradient-to-br from-brand-400 to-brand-600 text-white flex items-center justify-center text-sm font-bold">
              {(profile?.full_name ?? 'U').charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-white truncate">{profile?.full_name ?? 'Owner'}</p>
              <p className="text-[11px] text-white/65 capitalize">{role.replace('_', ' ')}</p>
            </div>
          </div>
        </div>
      </aside>

      {sidebarOpen && <div className="fixed inset-0 bg-ink-950/50 z-30 lg:hidden" onClick={() => { setSidebarOpen(false); sidebarTriggerRef.current?.focus() }} />}

      {/* Main */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="h-[68px] bg-white/85 backdrop-blur border-b border-border flex items-center gap-3 px-4 sm:px-6 sticky top-0 z-20">
          <button ref={sidebarTriggerRef} className="lg:hidden flex h-11 w-11 shrink-0 items-center justify-center -ml-2 text-ink-600" onClick={() => setSidebarOpen(true)} aria-label="Open menu" aria-controls="app-sidebar" aria-expanded={sidebarOpen}>
            <Menu size={22} />
          </button>

          <div className="min-w-0">
            <p className="font-bold text-ink-900 truncate tracking-tight">{business?.name ?? 'My Business'}</p>
            <p className="text-xs text-ink-500 truncate capitalize">{location.pathname === '/app/pos' && branches.length > 1 ? branches.find(b => String(b.id) === String(activeBranchId))?.name ?? 'No branch selected' : (business?.business_type ?? '').replace('_', ' ')}</p>
          </div>

          {branches.length > 1 && (
            <div className="relative hidden sm:block ml-2">
              <select
                aria-label="Active branch"
                disabled={location.pathname === "/app/pos"}
                title={location.pathname === "/app/pos" ? "Change branch from Overview before starting a sale" : undefined}
                value={activeBranchId ?? ''}
                onChange={(e) => setActiveBranchId(e.target.value)}
                className="appearance-none pl-3.5 pr-9 py-2 border border-ink-200 rounded-lg text-[13px] font-medium bg-white shadow-sm focus:outline-none focus:ring-4 focus:ring-brand-500/10 focus:border-brand-500"
              >
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
              <ChevronDown size={15} className="absolute right-3 top-3 pointer-events-none text-ink-400" />
            </div>
          )}

          <div className="flex-1" />

          {canSearchProducts && <div className="relative hidden min-w-0 flex-1 md:block md:max-w-40 lg:max-w-72">
            <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && search.trim()) navigate(`/app/products?q=${encodeURIComponent(search.trim())}`) }}
              aria-label="Search catalogue"
              placeholder="Search products…"
              className="w-full h-10 pl-10 pr-12 border border-ink-200 rounded-lg text-sm bg-ink-50/60 focus:bg-white focus:outline-none focus:ring-4 focus:ring-brand-500/10 focus:border-brand-500 transition"
            />
            <kbd className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] font-semibold text-ink-400 bg-white border border-ink-200 rounded px-1.5 py-0.5">↵</kbd>
          </div>}

          <div
            className="relative"
            ref={notificationsMenu.rootRef}
            onPointerEnter={notificationsMenu.onPointerEnter}
            onPointerLeave={notificationsMenu.onPointerLeave}
            onBlur={notificationsMenu.onBlur}
            onKeyDown={notificationsMenu.onKeyDown}
          >
            <button
              ref={notificationsMenu.triggerRef}
              type="button"
              onClick={() => setActiveHeaderPopover(activePopoverName === 'notifications'
                ? null
                : { name: 'notifications', pathname: location.pathname })}
              className="relative flex h-11 w-11 items-center justify-center rounded-lg hover:bg-ink-100 transition"
              aria-label="Notifications"
              aria-haspopup="dialog"
              aria-expanded={notificationsOpen}
              aria-controls="notification-panel"
            >
              <Bell size={19} className="text-ink-600" />
              {unread > 0 && <span className="absolute top-1.5 right-1.5 min-w-4 h-4 px-0.5 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center">{unread}</span>}
            </button>
            {notificationsOpen && (
              <div id="notification-panel" role="dialog" aria-label="Notifications" tabIndex={-1} className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-1rem)] bg-white border border-border rounded-2xl shadow-pop z-50 overflow-hidden animate-pop-in">
                <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border">
                  <p className="font-semibold text-sm text-ink-900">Notifications</p>
                  <div className="flex items-center gap-3">
                    <button onClick={markAllRead} className="text-xs font-medium text-brand-600 hover:underline">Mark all read</button>
                    <button
                      type="button"
                      onClick={notificationsMenu.closeAndFocus}
                      className="flex h-11 w-11 items-center justify-center rounded-lg text-ink-500 hover:bg-ink-100 hover:text-ink-900"
                      aria-label="Close notifications"
                    >
                      <X size={17} />
                    </button>
                  </div>
                </div>
                <div className="max-h-[calc(100dvh-7rem)] overflow-y-auto">
                  {notifs.length === 0 && <p className="px-4 py-8 text-sm text-ink-500 text-center">No notifications yet.</p>}
                  {notifs.map((n) => (
                    <div key={n.id} className={`px-4 py-3 border-b border-border last:border-0 ${n.is_read ? '' : 'bg-brand-50/60'}`}>
                      <p className="text-[13px] font-semibold text-ink-900">{n.title}</p>
                      {n.message && <p className="text-xs text-ink-500 mt-0.5 leading-relaxed">{n.message}</p>}
                      <p className="text-[11px] text-ink-400 mt-1">{new Date(n.created_at).toLocaleString('en-KE')}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div
            className="relative"
            ref={profileMenu.rootRef}
            onPointerEnter={profileMenu.onPointerEnter}
            onPointerLeave={profileMenu.onPointerLeave}
            onBlur={profileMenu.onBlur}
            onKeyDown={profileMenu.onKeyDown}
          >
            <button
              ref={profileMenu.triggerRef}
              onClick={() => setActiveHeaderPopover(activePopoverName === 'profile'
                ? null
                : { name: 'profile', pathname: location.pathname })}
              aria-haspopup="menu"
              aria-expanded={profileOpen}
              aria-controls="profile-menu"
              aria-label={`Account menu for ${profile?.full_name ?? 'user'}`}
              className="flex items-center gap-2 p-1.5 rounded-lg hover:bg-ink-100 transition"
            >
              <div className="w-9 h-9 rounded-full bg-gradient-to-br from-brand-400 to-brand-600 text-white flex items-center justify-center text-sm font-bold ring-2 ring-brand-100">
                {(profile?.full_name ?? 'U').charAt(0).toUpperCase()}
              </div>
              <span className="hidden sm:block text-sm font-semibold text-ink-900 max-w-32 truncate">{profile?.full_name}</span>
            </button>
            {profileOpen && (
              <div id="profile-menu" role="menu" aria-label="Account options" className="absolute right-0 mt-2 w-60 bg-white border border-border rounded-2xl shadow-pop z-50 py-1.5 animate-pop-in">
                <div role="group" aria-label="Signed-in account" className="px-4 py-3 border-b border-border">
                  <p className="text-sm font-semibold text-ink-900">{profile?.full_name}</p>
                  <p className="text-xs text-ink-500 truncate">{profile?.email}</p>
                  <p className="text-xs text-brand-600 font-medium capitalize mt-1">{role.replace('_', ' ')}</p>
                </div>
                <button role="menuitem" className="w-full text-left px-4 py-2 text-sm text-ink-700 hover:bg-ink-50" onClick={() => { setActiveHeaderPopover(null); navigate('/app/settings') }}>Settings</button>
                <button role="menuitem" className="w-full text-left px-4 py-2 text-sm text-ink-700 hover:bg-ink-50" onClick={() => { setActiveHeaderPopover(null); navigate('/app/subscription') }}>Subscription & billing</button>
                {logoutError && <p className="px-4 py-2 text-xs text-red-600">{logoutError}</p>}
                <button
                  role="menuitem"
                  className="w-full text-left px-4 py-2 text-sm text-red-600 hover:bg-red-50 border-t border-border mt-1"
                  onClick={async () => {
                    setLogoutError(null)
                    try {
                      await api.post('/auth/logout')
                      clearToken()
                      useAppStore.getState().reset()
                      window.location.href = '/'
                    } catch (error) {
                      setLogoutError(error instanceof Error ? error.message : 'Sign out failed.')
                    }
                  }}
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
        </header>

        {branches.length > 1 && !restricted && location.pathname !== "/app/pos" && <div className="sm:hidden px-4 py-2 border-b border-border bg-white">
          <label className="flex items-center gap-3 text-xs font-medium text-ink-600">Branch
            <select aria-label="Active branch" value={activeBranchId ?? ''} onChange={e => setActiveBranchId(e.target.value)} className="min-w-0 flex-1 min-h-11 rounded-lg border border-ink-200 px-3 bg-white text-sm text-ink-900">
              {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        </div>}
        {restricted && (
          <div className="bg-red-50 border-b border-red-200 px-4 sm:px-6 py-3 flex items-center gap-2.5 text-sm text-red-700">
            <AlertTriangle size={17} className="shrink-0" />
            <span className="flex-1">{subscriptionRestrictionMessage(restrictionReason)} Your data is safe.</span>
            <button onClick={() => navigate('/app/subscription')} className="font-bold underline underline-offset-2 shrink-0">Renew now</button>
          </div>
        )}

        <main className="min-w-0 flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto animate-fade-up">
          <Outlet />
        </main>
      </div>
      {!restricted && business && profile && ['owner', 'admin', 'manager', 'inventory_manager', 'accountant'].includes(role) && <AssistantWidget checkoutLayout={location.pathname === "/app/pos"} key={`${business.id}:${profile.id}:${role}:${activeBranchId ?? ''}`} role={role} branchId={activeBranchId == null || activeBranchId === '' ? null : Number(activeBranchId)} />}
    </div>
  )
}
