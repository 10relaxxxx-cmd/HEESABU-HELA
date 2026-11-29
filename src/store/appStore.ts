import { create } from 'zustand'
import type { Business, Branch, BusinessMember, Subscription, Plan, Profile, EntityId } from '@/lib/types'

interface AppState {
  profile: Profile | null
  business: Business | null
  membership: BusinessMember | null
  branches: Branch[]
  activeBranchId: EntityId | null
  subscription: Subscription | null
  plan: Plan | null
  loading: boolean
  setProfile: (p: Profile | null) => void
  setBusiness: (b: Business | null) => void
  setMembership: (m: BusinessMember | null) => void
  setBranches: (b: Branch[]) => void
  setActiveBranchId: (id: EntityId | null) => void
  setSubscription: (s: Subscription | null) => void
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
  plan: null,
  loading: true,
  setProfile: (profile) => set({ profile }),
  setBusiness: (business) => set({ business }),
  setMembership: (membership) => set({ membership }),
  setBranches: (branches) => set({ branches }),
  setActiveBranchId: (activeBranchId) => set({ activeBranchId }),
  setSubscription: (subscription) => set({ subscription }),
  setPlan: (plan) => set({ plan }),
  setLoading: (loading) => set({ loading }),
  reset: () =>
    set({
      profile: null, business: null, membership: null, branches: [],
      activeBranchId: null, subscription: null, plan: null, loading: false,
    }),
}))

export function isRestricted(sub: Subscription | null): boolean {
  if (!sub) return false
  if (sub.status === 'expired' || sub.status === 'cancelled') return true
  const end = sub.current_period_end ?? sub.trial_ends_at
  if (end && new Date(end).getTime() < Date.now()) return true
  return false
}

export function daysLeft(sub: Subscription | null): number | null {
  if (!sub) return null
  const end = sub.current_period_end ?? sub.trial_ends_at
  if (!end) return null
  return Math.max(0, Math.ceil((new Date(end).getTime() - Date.now()) / 86400000))
}
