import { create } from 'zustand'
import type { Business, Branch, BusinessMember, Subscription, Plan, Profile, EntityId } from '@/lib/types'

interface AppState {
  profile: Profile | null
  business: Business | null
  membership: BusinessMember | null
  branches: Branch[]
  activeBranchId: EntityId | null
  subscription: Subscription | null
  restrictionReason: string | null
  plan: Plan | null
  loading: boolean
  setProfile: (p: Profile | null) => void
  setBusiness: (b: Business | null) => void
  setMembership: (m: BusinessMember | null) => void
  setBranches: (b: Branch[]) => void
  setActiveBranchId: (id: EntityId | null) => void
  setSubscription: (s: Subscription | null) => void
  setRestrictionReason: (reason: string | null) => void
  setPlan: (p: Plan | null) => void
  setLoading: (l: boolean) => void
  reset: () => void
}

export const useAppStore = create<AppState>((set) => ({
  profile: null,
  business: null,
  membership: null,
  branches: [],
  activeBranchId: null,
  subscription: null,
  restrictionReason: null,
  plan: null,
  loading: true,
  setProfile: (profile) => set({ profile }),
  setBusiness: (business) => set({ business }),
  setMembership: (membership) => set({ membership }),
  setBranches: (branches) => set({ branches }),
  setActiveBranchId: (activeBranchId) => set({ activeBranchId }),
  setSubscription: (subscription) => set({ subscription }),
  setRestrictionReason: (restrictionReason) => set({ restrictionReason }),
  setPlan: (plan) => set({ plan }),
  setLoading: (loading) => set({ loading }),
  reset: () =>
    set({
      profile: null, business: null, membership: null, branches: [],
      activeBranchId: null, subscription: null, restrictionReason: null, plan: null, loading: false,
    }),
}))

export function isRestricted(sub: Subscription | null): boolean {
  if (!sub) return true
  const now = Date.now()
  if (sub.status === 'trial') {
    const start = sub.created_at ? Date.parse(sub.created_at) : NaN
    const end = sub.trial_ends_at ? Date.parse(sub.trial_ends_at) : NaN
    return !Number.isFinite(start) || !Number.isFinite(end) || start > now || end <= now || end <= start
  }
  if (sub.status === 'active') {
    const start = sub.current_period_start ? Date.parse(sub.current_period_start) : NaN
    const end = sub.current_period_end ? Date.parse(sub.current_period_end) : NaN
    return !Number.isFinite(start) || !Number.isFinite(end) || start > now || end <= now || end <= start
  }
  return true
}

export function daysLeft(sub: Subscription | null): number | null {
  if (!sub) return null
  const end = sub.current_period_end ?? sub.trial_ends_at
  if (!end) return null
  const endTime = Date.parse(end)
  if (!Number.isFinite(endTime)) return null
  return Math.max(0, Math.ceil((endTime - Date.now()) / 86400000))
}

export function subscriptionRestrictionMessage(reason: string | null): string {
  switch (reason) {
    case 'TRIAL_EXPIRED':
      return 'Your 7-day trial has expired. Choose a plan to restore access.'
    case 'PAYMENT_OVERDUE':
      return 'Your subscription payment is overdue. Renew to restore access.'
    case 'SUBSCRIPTION_CANCELLED':
      return 'Your subscription is cancelled. Choose a plan to restore access.'
    case 'SUBSCRIPTION_INVALID':
    case 'TRIAL_INVALID':
      return 'Your subscription dates could not be verified. Contact support or manage your subscription.'
    case 'NO_SUBSCRIPTION':
      return 'This business needs a subscription before using business features.'
    default:
      return 'Your subscription period has expired. Renew to restore access.'
  }
}

// Derive the UI progress from actual dates, including legacy trials.
export function trialProgress(sub: Subscription | null, now = Date.now()): number {
  if (sub?.status !== 'trial') return 100
  const start = Date.parse(sub.created_at ?? '')
  const end = Date.parse(sub.trial_ends_at ?? '')
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0
  return Math.min(100, Math.max(0, (now - start) / (end - start) * 100))
}
