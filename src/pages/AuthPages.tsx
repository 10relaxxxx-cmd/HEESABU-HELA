import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { ArrowRight, ShieldCheck, Smartphone, CreditCard, CheckCircle2, Loader2, ArrowLeft, Eye, EyeOff, LockKeyhole, Mail, Phone, User, Building2, MapPin, Headphones, BadgeCheck, RefreshCw, WifiOff } from 'lucide-react'
import { Button, Input, Field, Select } from '@/components/ui'
import { api } from '@/lib/api'
import { clearToken, setToken } from '@/lib/auth'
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

const googleRegisterSchema = registerSchema.pick({
  businessName: true,
  ownerName: true,
  phone: true,
  businessType: true,
  location: true,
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
  { icon: Smartphone, title: 'Subscription management', desc: 'Manage your plan and monitor subscription status.' },
  { icon: CreditCard, title: 'Sell from day one', desc: 'Point of sale, inventory ledger, credit tracking and reports.' },
]

export function AuthPage({ mode }: { mode: 'register' | 'login' }) {
  const navigate = useNavigate()
  const toast = useToast()
  const [serverError, setServerError] = useState<string | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const [verificationEmail, setVerificationEmail] = useState<string | null>(null)
  const [verificationCode, setVerificationCode] = useState('')
  const [isVerifying, setIsVerifying] = useState(false)
  const [isGoogleLoading, setIsGoogleLoading] = useState(false)

  const isRegister = mode === 'register'
  const {
    register,
    handleSubmit,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<RegisterForm | LoginForm>({
    resolver: zodResolver(isRegister ? registerSchema : loginSchema),
    defaultValues: isRegister
      ? { businessName: '', ownerName: '', email: '', phone: '', password: '', businessType: 'retail_shop', location: '' }
      : { email: '', password: '' },
  })

  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get('google')
    if (!result) return
    window.history.replaceState({}, '', window.location.pathname)
    if (result === 'cancelled') {
      setServerError('Google sign-in was cancelled.')
      return
    }
    if (result !== 'success') {
      setServerError('Google sign-in could not be completed. Try again or use email and password.')
      return
    }

    clearToken()
    setIsGoogleLoading(true)
    void api.get<{ business: { name: string } }>('/auth/google/session')
      .then(({ business }) => {
        toast('success', `Welcome to ${business.name}.`)
        navigate('/app', { replace: true })
      })
      .catch(() => {
        setServerError('Google sign-in could not be completed. Try again or use email and password.')
      })
      .finally(() => setIsGoogleLoading(false))
  }, [navigate, toast])

  async function startGoogleAuth() {
    setServerError(null)
    let body: Record<string, string> = { intent: isRegister ? 'register' : 'login' }
    if (isRegister) {
      const parsed = googleRegisterSchema.safeParse(getValues())
      if (!parsed.success) {
        setServerError(parsed.error.issues[0]?.message ?? 'Enter your business details to continue.')
        return
      }
      body = {
        ...body,
        businessName: parsed.data.businessName,
        ownerName: parsed.data.ownerName,
        phone: parsed.data.phone.replace(/[\s-]/g, ''),
        businessType: parsed.data.businessType,
        location: parsed.data.location ?? '',
      }
    }

    setIsGoogleLoading(true)
    try {
      const { authorizationUrl } = await api.post<{ authorizationUrl: string }>('/auth/google/start', body)
      const googleUrl = new URL(authorizationUrl)
      if (googleUrl.origin !== 'https://accounts.google.com') {
        throw new Error('Invalid Google authorization endpoint.')
      }
      window.location.assign(googleUrl.toString())
    } catch {
      setServerError('Google sign-in is unavailable. Try again or use email and password.')
      setIsGoogleLoading(false)
    }
  }

  async function onSubmit(values: RegisterForm | LoginForm) {
    setServerError(null)
    try {
      if (isRegister) {
        const v = values as RegisterForm
        const res = await api.post<{
          token?: string
          business?: { name: string }
          requiresEmailVerification?: boolean
          email?: string
        }>('/auth/register', {
          businessName: v.businessName,
          ownerName: v.ownerName,
          email: v.email,
          phone: v.phone.replace(/[\s-]/g, ''),
          password: v.password,
          businessType: v.businessType,
          location: v.location || undefined,
        })
        if (res.requiresEmailVerification) {
          setVerificationEmail(res.email ?? v.email)
          setServerError(null)
          toast('success', 'A verification code has been sent to your email.')
          return
        }
        if (!res.token || !res.business) throw new Error('Registration response was incomplete.')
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
      navigate('/app', { replace: true })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong. Try again.'
      setServerError(message)
      if (message.toLowerCase().includes('verify your email')
        || message.toLowerCase().includes('pending email verification')) {
        const v = values as RegisterForm | LoginForm
        setVerificationEmail(v.email)
      }
    }
  }

  async function submitEmailCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!verificationEmail) return
    setServerError(null)
    setIsVerifying(true)
    try {
      const result = await api.post<{ token: string; business: { name: string } }>('/auth/verify-email', {
        email: verificationEmail,
        code: verificationCode,
      })
      setToken(result.token)
      toast('success', `Welcome to ${result.business.name}.`)
      navigate('/app', { replace: true })
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Verification failed. Try again.')
    } finally {
      setIsVerifying(false)
    }
  }

  async function resendEmailCode() {
    if (!verificationEmail) return
    setServerError(null)
    setIsVerifying(true)
    try {
      const result = await api.post<{ message: string }>('/auth/resend-email-otp', { email: verificationEmail })
      setServerError(null)
      toast('success', result.message)
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Could not resend the verification code.')
    } finally {
      setIsVerifying(false)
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
                Subscription billing
              </span>
              <span className="rounded-full bg-white/5 px-2.5 py-1 text-[10px] font-bold text-white/70">Server-confirmed access</span>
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
            {verificationEmail ? (
              <div className="mt-6 space-y-4">
                <p className="text-sm text-slate-600">
                  Enter the six-digit code sent to <strong>{verificationEmail}</strong>. The code expires after 10 minutes.
                </p>
                <form onSubmit={submitEmailCode} className="space-y-4">
                  <Field label="Email verification code">
                    <Input
                      className="h-12 border-slate-300 bg-slate-50 text-center text-lg tracking-[0.4em]"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      value={verificationCode}
                      onChange={(event) => setVerificationCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                      required
                    />
                  </Field>
                  <Button type="submit" className="w-full h-12 !rounded-lg !bg-emerald-700 !text-white" disabled={isVerifying || verificationCode.length !== 6}>
                    {isVerifying ? <><Loader2 size={17} className="animate-spin" /> Checking code…</> : <>Verify email <ArrowRight size={17} /></>}
                  </Button>
                </form>
                <Button type="button" className="w-full" disabled={isVerifying} onClick={resendEmailCode}>
                  Resend verification code
                </Button>
                <button type="button" className="w-full text-sm text-slate-500 hover:text-slate-800" onClick={() => {
                  setVerificationEmail(null)
                  setVerificationCode('')
                  setServerError(null)
                }}>
                  Back to sign in or registration
                </button>
              </div>
            ) : (
            <>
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
            <div className="my-5 flex items-center gap-3 text-xs font-semibold text-slate-400">
              <span className="h-px flex-1 bg-slate-200" />
              or continue with
              <span className="h-px flex-1 bg-slate-200" />
            </div>
            <Button
              type="button"
              className="w-full h-12 !rounded-lg border border-slate-300 !bg-white !text-slate-800 hover:!bg-slate-50"
              disabled={isGoogleLoading || isSubmitting}
              onClick={startGoogleAuth}
            >
              {isGoogleLoading
                ? <><Loader2 size={17} className="animate-spin" /> Connecting to Google…</>
                : <><span className="font-extrabold text-base text-blue-600">G</span> Continue with Google</>}
            </Button>
            </>
            )}

            {!verificationEmail && <div className="mt-5 text-center text-sm text-slate-500">
              {isRegister ? (
                <>Already have an account? <Link to="/signin" className="font-bold text-emerald-700 hover:underline">Sign in</Link></>
              ) : (
                <>New to HESABU HELA? <Link to="/signup" className="font-bold text-emerald-700 hover:underline">Register your business</Link></>
              )}
            </div>}
            {isRegister && !verificationEmail && (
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
