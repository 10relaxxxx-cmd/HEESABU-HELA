import { useEffect, useState } from 'react'
import { useLocation, useNavigate, Link } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { ArrowRight, ShieldCheck, Smartphone, CreditCard, CheckCircle2, Loader2, ArrowLeft, Eye, EyeOff, LockKeyhole, Mail, Phone, User, Building2, MapPin, Headphones, BadgeCheck, RefreshCw, WifiOff } from 'lucide-react'
import { Button, Input, Field, Select } from '@/components/ui'
import { api } from '@/lib/api'
import {
  completeSupabaseOnboarding,
  completeSupabaseOnboardingFromMetadata,
  getSupabaseClient,
  isSupabaseAuthEnabled,
  setToken,
} from '@/lib/auth'
import { useToast } from '@/components/Toast'

const phoneRegex = /^(\+?254|0)[17]\d{8}$/

const registerSchema = z.object({
  businessName: z.string().min(2, 'Business name is required'),
  ownerName: z.string().min(2, 'Enter your full name'),
  email: z.string().email('Enter a valid email address'),
  phone: z.string().regex(phoneRegex, 'Enter a valid Kenyan phone (e.g. 0712 345 678)'),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  businessType: z.string(),
  location: z.string().optional(),
})

const loginSchema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
})

type RegisterForm = z.infer<typeof registerSchema>
type LoginForm = z.infer<typeof loginSchema>

const BUSINESS_TYPES = [
  ['supermarket', 'Supermarket'],
  ['retail_shop', 'Retail shop / Duka'],
  ['restaurant', 'Restaurant / Café'],
  ['pharmacy', 'Pharmacy'],
  ['electronics', 'Electronics'],
  ['clothing', 'Clothing & Fashion'],
  ['general_retail', 'General retail'],
  ['other', 'Other'],
]

const BENEFITS = [
  { icon: ShieldCheck, title: '30-day free trial', desc: 'Full access to every feature. No credit card required.' },
  { icon: Smartphone, title: 'M-Pesa billing built in', desc: 'Pay your subscription securely via Daraja STK Push.' },
  { icon: CreditCard, title: 'Sell from day one', desc: 'Point of sale, inventory ledger, credit tracking and reports.' },
]

export function AuthPage({ mode }: { mode: 'register' | 'login' }) {
  const navigate = useNavigate()
  const toast = useToast()
  const [serverError, setServerError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [showPassword, setShowPassword] = useState(false)

  const isRegister = mode === 'register'
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<RegisterForm | LoginForm>({
    resolver: zodResolver(isRegister ? registerSchema : loginSchema),
    defaultValues: isRegister
      ? { businessName: '', ownerName: '', email: '', phone: '', password: '', businessType: 'retail_shop', location: '' }
      : { email: '', password: '' },
  })

  async function onSubmit(values: RegisterForm | LoginForm) {
    setServerError(null)
    setStatusMessage(null)
    try {
      if (isSupabaseAuthEnabled()) {
        const supabase = getSupabaseClient()
        if (isRegister) {
          const v = values as RegisterForm
          const phone = v.phone.replace(/[\s-]/g, '')
          const { data, error } = await supabase.auth.signUp({
            email: v.email.trim().toLowerCase(),
            password: v.password,
            options: {
              emailRedirectTo: `${window.location.origin}/auth/callback`,
              data: {
                full_name: v.ownerName.trim(),
                phone,
                onboarding_business_name: v.businessName.trim(),
                onboarding_business_type: v.businessType,
                onboarding_location: v.location?.trim() ?? '',
              },
            },
          })
          if (error) throw error
          if (!data.user) throw new Error('Supabase Auth did not return a user.')
          if (!data.session) {
            setStatusMessage('Check your email to confirm your account. Your business setup will finish securely after confirmation.')
            return
          }
          await completeSupabaseOnboarding({
            businessName: v.businessName,
            ownerName: v.ownerName,
            email: v.email,
            phone,
            businessType: v.businessType,
            location: v.location,
          })
          toast('success', `${v.businessName} created — your free trial has started!`)
        } else {
          const v = values as LoginForm
          const { data, error } = await supabase.auth.signInWithPassword({
            email: v.email.trim().toLowerCase(),
            password: v.password,
          })
          if (error) throw error
          if (!data.session) throw new Error('Supabase Auth did not create a session.')
          if (data.user.user_metadata.onboarding_business_name) {
            await completeSupabaseOnboardingFromMetadata()
          }
          toast('success', 'Welcome back to HESABU HELA.')
        }
      } else {
        if (isRegister) {
          const v = values as RegisterForm
          const res = await api.post<{ token: string; business: { name: string } }>('/auth/register', {
            businessName: v.businessName,
            ownerName: v.ownerName,
            email: v.email,
            phone: v.phone.replace(/[\s-]/g, ''),
            password: v.password,
            businessType: v.businessType,
            location: v.location || undefined,
          })
          setToken(res.token)
          toast('success', `${res.business.name} created — your free trial has started!`)
        } else {
          const v = values as LoginForm
          const res = await api.post<{ token: string; business: { name: string } }>('/auth/login', {
            email: v.email,
            password: v.password,
          })
          setToken(res.token)
          toast('success', `Welcome back to ${res.business.name}.`)
        }
      }
      navigate('/app', { replace: true })
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Something went wrong. Try again.')
    }
  }

  const f = errors as Record<string, { message?: string }>

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900">
      <header className="h-[68px] bg-white/95 border-b border-slate-100 flex items-center px-4 sm:px-8">
        <Link to="/" className="inline-flex items-center gap-2 text-emerald-700">
          <img src="/logo-icon.png" alt="" className="h-9 w-auto" />
          <span className="hidden sm:block font-extrabold text-[15px] tracking-tight">HESABU HELA</span>
        </Link>
        <div className="ml-auto">
          {isRegister ? (
            <Link to="/signin" className="inline-flex h-10 items-center gap-1.5 px-3 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 rounded-lg">
              <ArrowLeft size={16} /> Back to sign in
            </Link>
          ) : (
            <Link to="/" className="inline-flex h-10 items-center gap-1.5 px-3 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 rounded-lg">
              <ArrowLeft size={16} /> Back to home
            </Link>
          )}
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-5 sm:py-8 lg:grid lg:grid-cols-[40%_60%] lg:gap-10 lg:items-start">
        <aside className="relative overflow-hidden rounded-2xl bg-[#0f172a] text-white p-6 sm:p-8 shadow-xl lg:sticky lg:top-24">
          <div className="absolute -right-16 -top-16 w-56 h-56 rounded-full bg-emerald-500/20 blur-3xl" />
          <div className="relative">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-emerald-300">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                M-Pesa Daraja 2.0 Live
              </span>
              <span className="rounded-full bg-white/5 px-2.5 py-1 text-[10px] font-bold text-white/70">Instant settlements</span>
            </div>
            <h1 className="mt-5 text-3xl sm:text-[40px] leading-[1.12] font-extrabold tracking-tight">
              {isRegister ? 'Build your business.' : 'Welcome back.'}
            </h1>
            <p className="mt-1 text-2xl sm:text-[28px] leading-tight font-extrabold text-emerald-400">
              {isRegister ? 'Own every number.' : 'Pick up where you left off.'}
            </p>
            <p className="mt-3 text-sm sm:text-[15px] leading-relaxed text-slate-300">
              {isRegister
                ? 'Set up your shop in under a minute and get 30 days of full access.'
                : 'Sign in to your dashboard and keep selling.'}
            </p>
            <div className="mt-6 space-y-3">
              {(isRegister ? BENEFITS : [
                { icon: RefreshCw, title: 'Sync every sale', desc: 'Sales stay current across counters and branches.' },
                { icon: WifiOff, title: 'Sell without interruption', desc: 'Fast local operations with reliable server sync.' },
              ]).map((b) => (
                <div key={b.title} className="flex items-center gap-3">
                  <span className="w-9 h-9 rounded-full bg-emerald-500/20 flex items-center justify-center shrink-0">
                    <b.icon size={17} className="text-emerald-300" />
                  </span>
                  <div>
                    <p className="text-sm font-bold">{b.title}</p>
                    <p className="text-xs text-slate-400 mt-0.5">{b.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </aside>

        <div className="mt-5 lg:mt-0">
          <div className="bg-white rounded-2xl border border-slate-100 shadow-[0_12px_30px_rgba(15,23,42,0.08)] p-5 sm:p-8 animate-fade-up">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-2xl sm:text-[30px] leading-tight font-extrabold tracking-tight text-slate-900">
                  {isRegister ? 'Register your business' : 'Sign in'}
                </h2>
                <p className="mt-2 text-sm text-slate-500">
                  {isRegister ? 'Start your 30-day free trial — no card required.' : 'Enter your credentials to open your sales register.'}
                </p>
              </div>
              <span className="hidden sm:inline-flex shrink-0 rounded-full bg-emerald-100 px-3 py-1.5 text-[11px] font-extrabold text-emerald-800">POS v2.4</span>
            </div>

            {serverError && (
              <div className="mt-5 flex items-start gap-2.5 bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-3 text-sm">
                <span className="font-bold">!</span> {serverError}
              </div>
            )}
            {statusMessage && (
              <div className="mt-5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800" role="status">
                {statusMessage}
              </div>
            )}

            <form onSubmit={handleSubmit(onSubmit)} className="mt-6 space-y-4" noValidate>
              {isRegister && (
                <>
                  <Field label="Business name" error={f.businessName?.message}>
                    <div className="relative">
                      <Building2 size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                      <Input className="h-12 pl-10 border-slate-300 bg-slate-50 focus:bg-white" placeholder="e.g. Pwani Fresh Mart" autoComplete="organization" {...register('businessName')} />
                    </div>
                  </Field>
                  <div className="grid sm:grid-cols-2 gap-4">
                    <Field label="Your full name" error={f.ownerName?.message}>
                      <div className="relative">
                        <User size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                        <Input className="h-12 pl-10 border-slate-300 bg-slate-50 focus:bg-white" placeholder="e.g. Asha Mwangi" autoComplete="name" {...register('ownerName')} />
                      </div>
                    </Field>
                    <Field label="Phone (M-Pesa)" error={f.phone?.message}>
                      <div className="relative">
                        <Phone size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                        <Input className="h-12 pl-10 border-slate-300 bg-slate-50 focus:bg-white" placeholder="0712 345 678" inputMode="tel" autoComplete="tel" {...register('phone')} />
                      </div>
                    </Field>
                  </div>
                  <div className="grid sm:grid-cols-2 gap-4">
                    <Field label="Business type">
                      <Select className="h-12 border-slate-300 bg-slate-50 focus:bg-white" {...register('businessType')}>
                        {BUSINESS_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </Select>
                    </Field>
                    <Field label="Location (optional)">
                      <div className="relative">
                        <MapPin size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                        <Input className="h-12 pl-10 border-slate-300 bg-slate-50 focus:bg-white" placeholder="e.g. Mombasa" {...register('location')} />
                      </div>
                    </Field>
                  </div>
                </>
              )}

              <Field label="Email address" error={f.email?.message}>
                <div className="relative">
                  <Mail size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <Input type="email" className="h-12 pl-10 border-slate-300 bg-slate-50 focus:bg-white" placeholder="you@business.co.ke" autoComplete="email" {...register('email')} />
                </div>
              </Field>
              <Field label="Password" error={f.password?.message} hint={isRegister ? 'At least 6 characters.' : undefined}>
                <div className="relative">
                  <LockKeyhole size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <Input type={showPassword ? 'text' : 'password'} className="h-12 pl-10 pr-11 border-slate-300 bg-slate-50 focus:bg-white" placeholder="••••••••" autoComplete={isRegister ? 'new-password' : 'current-password'} {...register('password')} />
                  <button type="button" onClick={() => setShowPassword(!showPassword)} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700" aria-label={showPassword ? 'Hide password' : 'Show password'}>
                    {showPassword ? <EyeOff size={19} /> : <Eye size={19} />}
                  </button>
                </div>
              </Field>

              {!isRegister && (
                <div className="text-right -mt-2">
                  <Link to="/reset-password" className="text-sm font-semibold text-emerald-700 hover:underline">Forgot password?</Link>
                </div>
              )}

              {!isRegister && (
                <div className="flex items-center justify-between gap-3 pt-1">
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input type="checkbox" defaultChecked className="w-4 h-4 rounded accent-emerald-600" />
                    Remember this counter
                  </label>
                  <span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400">
                    <BadgeCheck size={14} className="text-emerald-600" /> 256-bit SSL
                  </span>
                </div>
              )}

              <Button type="submit" className="w-full h-12 !rounded-lg !bg-emerald-700 !text-white text-[15px] hover:!bg-emerald-800 shadow-lg" disabled={isSubmitting}>
                {isSubmitting ? (
                  <><Loader2 size={17} className="animate-spin" /> {isRegister ? 'Creating your business…' : 'Signing in…'}</>
                ) : isRegister ? (
                  <>Start free trial <ArrowRight size={17} /></>
                ) : (
                  <>Sign in to POS <ArrowRight size={17} /></>
                )}
              </Button>
            </form>

            <div className="mt-5 text-center text-sm text-slate-500">
              {isRegister ? (
                <>Already have an account? <Link to="/signin" className="font-bold text-emerald-700 hover:underline">Sign in</Link></>
              ) : (
                <>New to HESABU HELA? <Link to="/signup" className="font-bold text-emerald-700 hover:underline">Register your business</Link></>
              )}
            </div>
            {isRegister && (
              <p className="flex items-center justify-center gap-1.5 text-xs text-slate-400 mt-4">
                <CheckCircle2 size={14} className="text-emerald-600" /> Your data stays private to your business
              </p>
            )}
          </div>

          <div className="mt-4 rounded-xl bg-slate-100 p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-10 h-10 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 shrink-0">
                <Headphones size={20} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-800">Need help?</p>
                <p className="text-xs text-slate-500 truncate">Nairobi Help Desk: 0739 039 346</p>
              </div>
            </div>
            <a href="tel:0739039346" className="shrink-0 inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-2 text-xs font-bold text-emerald-700 shadow-sm">
              <Phone size={14} /> Call Desk
            </a>
          </div>
        </div>
      </main>

      <footer className="py-5 text-center text-[11px] font-semibold text-slate-400 border-t border-slate-100 bg-white">
        © {new Date().getFullYear()} HESABU HELA · biz@kinyua.co.ke · 0739039346
      </footer>
    </div>
  )
}

export function SignupPage() {
  return <AuthPage mode="register" />
}

export function SigninPage() {
  return <AuthPage mode="login" />
}

export function AuthCallbackPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    async function finishAuthentication() {
      try {
        const supabase = getSupabaseClient()
        const query = new URLSearchParams(location.search)
        const code = query.get('code')
        if (code) {
          const { error } = await supabase.auth.exchangeCodeForSession(code)
          if (error) throw error
        }

        const { data, error } = await supabase.auth.getSession()
        if (error) throw error
        if (!data.session) throw new Error('The confirmation link is invalid or has expired.')
        if (query.get('type') === 'recovery') {
          navigate('/reset-password?recovery=1', { replace: true })
          return
        }

        await completeSupabaseOnboardingFromMetadata()
        if (!cancelled) navigate('/app', { replace: true })
      } catch (error) {
        if (!cancelled) {
          setErrorMessage(error instanceof Error ? error.message : 'Account confirmation failed.')
        }
      }
    }

    void finishAuthentication()
    return () => { cancelled = true }
  }, [location.search, navigate])

  return (
    <main className="min-h-screen flex items-center justify-center bg-[#f8fafc] px-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-100 bg-white p-8 text-center shadow-xl">
        <img src="/logo-icon.png" alt="HESABU HELA" className="mx-auto h-12 w-auto" />
        <h1 className="mt-5 text-2xl font-extrabold text-slate-900">Confirming your account</h1>
        {errorMessage ? (
          <>
            <p className="mt-3 text-sm text-red-700">{errorMessage}</p>
            <Link to="/signin" className="mt-5 inline-flex font-bold text-emerald-700 hover:underline">Return to sign in</Link>
          </>
        ) : (
          <p className="mt-3 text-sm text-slate-500">Please wait while we securely finish signing you in.</p>
        )}
      </div>
    </main>
  )
}

export function PasswordResetPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const recovery = new URLSearchParams(location.search).get('recovery') === '1'
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  useEffect(() => {
    if (!recovery || !isSupabaseAuthEnabled()) return
    let cancelled = false
    async function verifyRecoverySession() {
      try {
        const { data, error } = await getSupabaseClient().auth.getSession()
        if (error) throw error
        if (!data.session) throw new Error('This password reset link is invalid or has expired.')
      } catch (error) {
        if (!cancelled) setErrorMessage(error instanceof Error ? error.message : 'Could not verify the reset link.')
      }
    }
    void verifyRecoverySession()
    return () => { cancelled = true }
  }, [recovery])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setStatusMessage(null)
    setErrorMessage(null)
    setIsSubmitting(true)
    try {
      if (!isSupabaseAuthEnabled()) {
        throw new Error('Password reset requires Supabase Auth to be enabled.')
      }
      const supabase = getSupabaseClient()
      if (recovery) {
        if (password.length < 6) throw new Error('Password must be at least 6 characters.')
        if (password !== confirmation) throw new Error('The passwords do not match.')
        const { error } = await supabase.auth.updateUser({ password })
        if (error) throw error
        setStatusMessage('Your password has been updated.')
        navigate('/signin', { replace: true })
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
          redirectTo: `${window.location.origin}/auth/callback?type=recovery`,
        })
        if (error) throw error
        setStatusMessage('If an account exists for that email, a password reset link has been sent.')
      }
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Password reset failed.')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center bg-[#f8fafc] px-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-100 bg-white p-6 sm:p-8 shadow-xl">
        <Link to="/" className="flex items-center justify-center gap-2 text-emerald-700">
          <img src="/logo-icon.png" alt="" className="h-9 w-auto" />
          <span className="font-extrabold tracking-tight">HESABU HELA</span>
        </Link>
        <h1 className="mt-6 text-2xl font-extrabold text-slate-900">{recovery ? 'Choose a new password' : 'Reset your password'}</h1>
        <p className="mt-2 text-sm text-slate-500">
          {recovery ? 'Enter a new password for your account.' : 'We will email you a secure link to reset your password.'}
        </p>
        {errorMessage && <p className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{errorMessage}</p>}
        {statusMessage && <p className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{statusMessage}</p>}
        <form onSubmit={submit} className="mt-5 space-y-4">
          {!recovery ? (
            <Input type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@business.co.ke" />
          ) : (
            <>
              <Input type="password" required minLength={6} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="New password" />
              <Input type="password" required minLength={6} autoComplete="new-password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} placeholder="Confirm new password" />
            </>
          )}
          <Button type="submit" className="w-full h-11 !bg-emerald-700 !text-white" disabled={isSubmitting}>
            {isSubmitting ? 'Please wait…' : recovery ? 'Update password' : 'Send reset link'}
          </Button>
        </form>
        <Link to="/signin" className="mt-5 block text-center text-sm font-bold text-emerald-700 hover:underline">Back to sign in</Link>
      </div>
    </main>
  )
}
