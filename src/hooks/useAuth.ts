import { useEffect } from 'react'
import { api } from '@/lib/api'
import { useAppStore } from '@/store/appStore'
import { clearToken } from '@/lib/auth'
import type { Business, Branch, BusinessMember, Subscription, Plan, Profile } from '@/lib/types'

interface Bootstrap {
  business: Business
  branches: Branch[]
  subscription: Subscription | null
  restrictionReason: string | null
  restricted: boolean
  plan: Plan | null
  membership: BusinessMember | null
  profile: Profile | null
}

/** Loads the business context (business, branches, membership, subscription) into the store. */
export function useAuth() {
  useEffect(() => {
    let cancelled = false

    async function loadBootstrap() {
      try {
        const d = await api.get<Bootstrap>('/bootstrap')
        if (cancelled) return
        const state = useAppStore.getState()
        if (d?.business) {
          state.setBusiness(d.business)
          state.setBranches(d.branches ?? [])
          state.setSubscription(d.subscription ?? null)
          state.setRestrictionReason(d.restrictionReason ?? null)
          state.setPlan(d.plan ?? null)
          state.setMembership(d.membership ?? null)
          state.setProfile(d.profile ?? null)
          if (state.activeBranchId == null) {
            const def = (d.branches ?? []).find((b) => b.is_default) ?? (d.branches ?? [])[0]
            if (def) state.setActiveBranchId(def.id)
          }
        }
        state.setLoading(false)
      } catch (error) {
        if (cancelled) return
        useAppStore.getState().setLoading(false)
        if (error instanceof Error && /Authentication required/i.test(error.message)) {
          clearToken()
          if (!location.pathname.startsWith('/signin') && !location.pathname.startsWith('/signup')) {
            window.location.href = '/signin'
          }
        } else {
          console.error('Could not load the authenticated business context.', error)
        }
      }
    }

    void loadBootstrap()

    return () => {
      cancelled = true
    }
  }, [])
}
