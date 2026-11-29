import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const KEY = 'hh_token'
const AUTH_PROVIDER = import.meta.env.VITE_AUTH_PROVIDER ?? 'sqlite'
let supabase: SupabaseClient | null = null

export interface OnboardingDetails {
  businessName: string
  ownerName: string
  email: string
  phone: string
  businessType: string
  location?: string
}

export function isSupabaseAuthEnabled(): boolean {
  return AUTH_PROVIDER === 'supabase'
}

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseAuthEnabled()) {
    throw new Error('Supabase Auth is not enabled. Set VITE_AUTH_PROVIDER=supabase to use it.')
  }
  if (supabase) return supabase

  const url = import.meta.env.VITE_SUPABASE_URL
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY
  if (!url || !anonKey || url.includes('your-project-ref') || anonKey === 'your-anon-public-key') {
    throw new Error('Configure VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY before enabling Supabase Auth.')
  }

  supabase = createClient(url, anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  })
  return supabase
}

export async function getAccessToken(): Promise<string | null> {
  if (!isSupabaseAuthEnabled()) return getToken()
  const { data, error } = await getSupabaseClient().auth.getSession()
  if (error) throw error
  return data.session?.access_token ?? null
}

export async function completeSupabaseOnboarding(details: OnboardingDetails): Promise<void> {
  const client = getSupabaseClient()
  const { data: userData, error: userError } = await client.auth.getUser()
  if (userError) throw userError
  if (!userData.user) throw new Error('Sign in before completing business setup.')

  const { data: existingMemberships, error: membershipError } = await client
    .from('business_members')
    .select('id')
    .eq('user_id', userData.user.id)
    .eq('status', 'active')
    .limit(1)
  if (membershipError) throw membershipError
  if (existingMemberships?.length) return

  const { data: plans, error: plansError } = await client
    .from('plans')
    .select('id, name, monthly_price_kes, sort_order')
    .eq('is_active', true)
    .order('sort_order')
  if (plansError) throw plansError
  const plan = plans?.find((item) => item.name === 'Mwananchi Business' || item.name === 'Business')
    ?? [...(plans ?? [])].sort((a, b) => a.monthly_price_kes - b.monthly_price_kes)[0]
  if (!plan) throw new Error('No active subscription plans are configured.')

  const { error } = await client.rpc('complete_onboarding', {
    p_business_name: details.businessName.trim(),
    p_business_type: details.businessType,
    p_phone: details.phone || null,
    p_email: details.email.trim().toLowerCase(),
    p_location: details.location?.trim() || null,
    p_currency: 'KES',
    p_plan_id: plan.id,
    p_branch_count: 1,
  })
  if (error) throw error
}

export async function completeSupabaseOnboardingFromMetadata(): Promise<boolean> {
  const client = getSupabaseClient()
  const { data, error } = await client.auth.getUser()
  if (error) throw error
  if (!data.user) throw new Error('No authenticated Supabase user was found.')

  const metadata = data.user.user_metadata
  const businessName = metadata.onboarding_business_name
  const ownerName = metadata.full_name
  const businessType = metadata.onboarding_business_type
  if (typeof businessName !== 'string' || typeof ownerName !== 'string' || typeof businessType !== 'string') {
    return false
  }

  await completeSupabaseOnboarding({
    businessName,
    ownerName,
    email: data.user.email ?? '',
    phone: typeof metadata.phone === 'string' ? metadata.phone : '',
    businessType,
    location: typeof metadata.onboarding_location === 'string' ? metadata.onboarding_location : '',
  })
  return true
}

export async function signOut(): Promise<void> {
  if (isSupabaseAuthEnabled()) {
    const { error } = await getSupabaseClient().auth.signOut()
    if (error) throw error
  } else {
    clearToken()
  }
}

export function getToken(): string | null {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

export function setToken(token: string): void {
  try {
    localStorage.setItem(KEY, token)
  } catch {
    /* private mode */
  }
}

export function clearToken(): void {
  try {
    localStorage.removeItem(KEY)
  } catch {
    /* private mode */
  }
}
