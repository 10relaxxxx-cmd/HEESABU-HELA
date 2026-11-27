import { useEffect } from 'react'
import { api } from '@/lib/api'
import { useAppStore } from '@/store/appStore'
import { clearToken } from '@/lib/auth'
import type { Business, Branch, BusinessMember, Subscription, Plan, Profile } from '@/lib/types'

interface Bootstrap {
  business: Business
  branches: Branch[]
  subscription: Subscription | null
  plan: Plan | null
  membership: BusinessMember | null
  profile: Profile | null
}

/** Loads the business context (business, branches, membership, subscription) into the store. */
export function useAuth() {
  useEffect(() => {
    let cancelled = false
    const s = useAppStore.getState()

    api
      .get<Bootstrap>('/bootstrap')
      .then((d) => {
        if (cancelled || !d?.business) return
        s.setBusiness(d.business)
        s.setBranches(d.branches ?? [])
        s.setSubscription(d.subscription ?? null)
        s.setPlan(d.plan ?? null)
        s.setMembership(d.membership ?? null)
        s.setProfile(d.profile ?? null)
        if (s.activeBranchId == null) {
          const def = (d.branches ?? []).find((b) => b.is_default) ?? (d.branches ?? [])[0]
          if (def) s.setActiveBranchId(def.id)
        }
        s.setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        useAppStore.getState().setLoading(false)
        // No valid session (production mode): send the visitor to sign in.
        if (err instanceof Error && /Authentication required/i.test(err.message)) {
          clearToken()
          if (!location.pathname.startsWith('/signin') && !location.pathname.startsWith('/signup')) {
            window.location.href = '/signin'
          }
        }
      })

    return () => {
      cancelled = true
    }
  }, [])
}
