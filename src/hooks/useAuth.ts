import { useEffect } from 'react'
import { api } from '@/lib/api'
import { useAppStore } from '@/store/appStore'
import { clearToken, getSupabaseClient, isSupabaseAuthEnabled, signOut } from '@/lib/auth'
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

    async function loadBootstrap() {
      try {
        const d = await api.get<Bootstrap>('/bootstrap')
        if (cancelled) return
        const state = useAppStore.getState()
        if (d?.business) {
          state.setBusiness(d.business)
          state.setBranches(d.branches ?? [])
          state.setSubscription(d.subscription ?? null)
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
          if (isSupabaseAuthEnabled()) {
            void signOut().catch((signOutError) => console.error('Could not clear the expired Supabase session.', signOutError))
          } else {
            clearToken()
          }
          if (!location.pathname.startsWith('/signin') && !location.pathname.startsWith('/signup')) {
            window.location.href = '/signin'
          }
        } else {
          console.error('Could not load the authenticated business context.', error)
          if (isSupabaseAuthEnabled() && location.pathname.startsWith('/app')) {
            window.location.href = '/signin'
          }
        }
      }
    }

    let subscription: { unsubscribe: () => void } | null = null
    try {
      if (isSupabaseAuthEnabled()) {
        subscription = getSupabaseClient().auth.onAuthStateChange((event, session) => {
          if (event === 'SIGNED_OUT') {
            useAppStore.getState().reset()
            if (location.pathname.startsWith('/app')) window.location.href = '/signin'
          } else if (session && (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED')) {
            window.setTimeout(() => { void loadBootstrap() }, 0)
          }
        }).data.subscription
      }
    } catch (error) {
      useAppStore.getState().setLoading(false)
      console.error('Supabase Auth configuration is invalid.', error)
      if (location.pathname.startsWith('/app')) window.location.href = '/signin'
    }

    void loadBootstrap()

    return () => {
      cancelled = true
      subscription?.unsubscribe()
    }
  }, [])
}
