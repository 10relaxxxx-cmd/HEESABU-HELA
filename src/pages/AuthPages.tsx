import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { ArrowRight, ShieldCheck, Smartphone, CreditCard, CheckCircle2, Loader2, ArrowLeft, Eye, EyeOff, LockKeyhole, Mail, Phone, User, Building2, MapPin, Headphones, RefreshCw, WifiOff } from 'lucide-react'
import { Button, Input, Field, Select } from '@/components/ui'
import { ApiError, api } from '@/lib/api'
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

const loginSchema = z.object({
  email: z.string().trim().min(1, 'Enter your email address or username'),
  password: z.string().min(1, 'Password is required'),
})

type RegisterForm = z.infer<typeof registerSchema>
type LoginForm = z.infer<typeof loginSchema>

const BUSINESS_TYPES = [
  ['supermarket', 'Supermarket'],
  ['retail_shop', 'Retail shop / Duka'],
  ['restaurant', 'Restaurant / Café'],
  ['pharmacy', 'Pharmacy'],
  ['liquor', 'Liquor store'],
  ['repair_shop', 'Repair shop'],
  ['wholesale', 'Wholesale'],
  ['mobile_electronics', 'Mobile & electronics'],
  ['electronics', 'Electronics'],
  ['clothing', 'Clothing & Fashion'],
  ['general_retail', 'General retail'],
  ['other', 'Other'],
]

const BENEFITS = [
  { icon: ShieldCheck, title: '7-day free trial', desc: 'Full access to every feature. No credit card required.' },
  { icon: Smartphone, title: 'Subscription management', desc: 'Manage your plan and monitor subscription status.' },
  { icon: CreditCard, title: 'Sell from day one', desc: 'Point of sale, inventory ledger, credit tracking and reports.' },
]

function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" className="h-[18px] w-[18px]">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.14-3.09-.36-4.55H24v9.02h12.94c-.58 2.96-2.23 5.48-4.7 7.18l7.3 5.67c4.27-3.94 6.74-9.75 6.74-17.32z" />
      <path fill="#FBBC05" d="M10.53 28.59A14.4 14.4 0 0 1 9.76 24c0-1.59.27-3.13.77-4.59l-7.98-6.19A23.99 23.99 0 0 0 0 24c0 3.87.93 7.52 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.91-5.78l-7.3-5.67c-2.02 1.35-4.6 2.15-8.61 2.15-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  )
}

export function AuthPage({ mode }: { mode: 'register' | 'login' }) {
  const navigate = useNavigate()
  const toast = useToast()
  const [serverError, setServerError] = useState<string | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const [verificationEmail, setVerificationEmail] = useState<string | null>(null)
  const [verificationDelivery, setVerificationDelivery] = useState<'sent' | 'failed' | 'required'>('sent')
  const [verificationCode, setVerificationCode] = useState('')
  const [isVerifying, setIsVerifying] = useState(false)
  const [isGoogleLoading, setIsGoogleLoading] = useState(false)
  const [resendSeconds, setResendSeconds] = useState(0)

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
    void api.get<{ business: { name: string }; onboardingRequired: boolean }>('/auth/google/session')
      .then(({ business, onboardingRequired }) => {
        if (onboardingRequired) {
          toast('success', 'Google verified. Complete your business details to continue.')
          navigate('/business-onboarding', { replace: true })
          return
        }
        toast('success', `Welcome to ${business.name}.`)
        navigate('/app', { replace: true })
      })
      .catch(() => {
        setServerError('Google sign-in could not be completed. Try again or use email and password.')
      })
      .finally(() => setIsGoogleLoading(false))
  }, [navigate, toast])

  useEffect(() => {
    if (resendSeconds === 0) return
    const timer = window.setTimeout(() => {
      setResendSeconds((seconds) => Math.max(0, seconds - 1))
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [resendSeconds])

  async function startGoogleAuth() {
    setServerError(null)
    const body: Record<string, string> = { intent: isRegister ? 'register' : 'login' }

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
          setVerificationDelivery('sent')
          setResendSeconds(60)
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
      if (err instanceof ApiError && err.code === 'EMAIL_OTP_DELIVERY_FAILED') {
        setVerificationEmail(err.email ?? values.email)
        setVerificationDelivery('failed')
        setResendSeconds(err.retryAfterSeconds ?? 60)
        setServerError(message)
      } else if (err instanceof ApiError && err.code === 'EMAIL_VERIFICATION_REQUIRED') {
        setVerificationEmail(values.email)
        setVerificationDelivery('required')
        setResendSeconds(0)
        setServerError(null)
      } else {
        setServerError(message)
      }
      if (!(err instanceof ApiError) && (
        message.toLowerCase().includes('verify your email')
        || message.toLowerCase().includes('pending email verification')
      )) {
        const v = values as RegisterForm | LoginForm
        setVerificationEmail(v.email)
        setVerificationDelivery('required')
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
      setVerificationDelivery('sent')
      setResendSeconds(60)
      toast('success', result.message)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not resend the verification code.'
      setServerError(message)
      if (err instanceof ApiError && err.code === 'EMAIL_OTP_DELIVERY_FAILED') {
        setVerificationDelivery('failed')
        setResendSeconds(err.retryAfterSeconds ?? 60)
      } else if (err instanceof ApiError && err.code === 'EMAIL_OTP_RATE_LIMITED') {
        setResendSeconds(err.retryAfterSeconds ?? 60)
      }
    } finally {
      setIsVerifying(false)
    }
  }

  const f = errors as Record<string, { message?: string }>
  const resendLabel = resendSeconds > 0
    ? `Resend available in 0:${String(resendSeconds).padStart(2, '0')}`
    : 'Resend code'

  return (
    <div className="min-h-[100svh] overflow-x-hidden bg-[#f6faf8] text-slate-900 lg:grid lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)]">
      <aside className="relative hidden min-h-[100svh] overflow-hidden bg-[#063e2e] px-10 py-9 text-white lg:flex lg:flex-col lg:justify-between xl:px-16 xl:py-12">
        <div aria-hidden="true" className="pointer-events-none absolute -right-36 -top-32 h-[34rem] w-[34rem] rounded-full bg-emerald-400/15 blur-3xl" />
        <div aria-hidden="true" className="pointer-events-none absolute -bottom-48 -left-40 h-[30rem] w-[30rem] rounded-full border border-emerald-200/10" />
        <div aria-hidden="true" className="pointer-events-none absolute bottom-[-8rem] left-[-6rem] h-[26rem] w-[26rem] rounded-full border border-emerald-200/10" />

        <div className="relative z-10">
          <Link to="/" className="inline-flex items-center gap-3 rounded-xl focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white/30">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white p-1.5 shadow-lg shadow-emerald-950/20">
              <img src="/brand-mark.png" alt="" className="h-full w-full object-contain" />
            </span>
            <span>
              <span className="block text-base font-black tracking-[0.12em] text-white">HELATRAK</span>
              <span className="mt-0.5 block text-[10px] font-semibold tracking-[0.22em] text-emerald-200/80">SELL · TRACK · GROW</span>
            </span>
          </Link>

          <div className="mt-20 max-w-xl xl:mt-24">
            <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200/20 bg-white/[0.07] px-3.5 py-2 text-xs font-semibold text-emerald-100">
              <span className="h-2 w-2 rounded-full bg-emerald-300 shadow-[0_0_14px_rgba(110,231,183,0.8)]" />
              A clearer way to run your business
            </span>
            <h1 className="mt-7 text-[clamp(2.5rem,4.2vw,4.25rem)] font-bold leading-[1.04] tracking-[-0.045em]">
              {isRegister ? 'Start with a clearer picture.' : 'Good to have you back.'}
            </h1>
            <p className="mt-5 max-w-lg text-base leading-7 text-emerald-50/75">
              {isRegister
                ? 'Bring sales, stock and customer balances together in one calm, simple workspace.'
                : 'Pick up where you left off and keep every part of your business moving.'}
            </p>

            <div className="mt-9 space-y-4">
              {(isRegister ? BENEFITS : [
                { icon: RefreshCw, title: 'Stay in sync', desc: 'Keep sales and stock aligned across your team.' },
                { icon: WifiOff, title: 'Keep work moving', desc: 'A straightforward workspace for everyday selling.' },
              ]).map((benefit) => (
                <div key={benefit.title} className="flex items-center gap-3.5">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-100/10 bg-white/[0.08] text-emerald-200">
                    <benefit.icon size={18} />
                  </span>
                  <span>
                    <span className="block text-sm font-semibold text-white">{benefit.title}</span>
                    <span className="mt-0.5 block text-xs leading-5 text-emerald-50/60">{benefit.desc}</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="relative z-10 grid grid-cols-[1fr_auto] items-end gap-8">
          <div className="max-w-md rounded-3xl border border-white/10 bg-white/[0.07] p-5 shadow-2xl shadow-emerald-950/10 backdrop-blur-sm">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-white">Your business, in one view</p>
                <p className="mt-1 text-xs text-emerald-50/60">Sales · Stock · Customers</p>
              </div>
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-300/15 text-emerald-200">
                <CreditCard size={17} />
              </span>
            </div>
            <div aria-hidden="true" className="mt-5 flex h-[4.5rem] items-end gap-2">
              {[34, 52, 43, 68, 56, 82, 70, 96, 76, 100, 84, 94].map((height, index) => (
                <span
                  key={index}
                  className={`flex-1 rounded-t-md ${index === 9 ? 'bg-emerald-200' : 'bg-emerald-100/25'}`}
                  style={{ height: `${height}%` }}
                />
              ))}
            </div>
            <div aria-hidden="true" className="mt-3 flex justify-between border-t border-white/10 pt-3 text-[10px] font-medium text-emerald-50/55">
              <span>Clear records</span><span>Confident decisions</span>
            </div>
          </div>
          <p className="hidden max-w-[9rem] text-right text-xs leading-5 text-emerald-50/55 xl:block">
            Built for the people behind every growing business.
          </p>
        </div>
      </aside>

      <div className="relative min-h-[100svh] overflow-x-hidden lg:flex lg:flex-col lg:items-center lg:justify-center lg:px-8 xl:px-12">
        <div aria-hidden="true" className="pointer-events-none absolute -right-20 top-0 h-56 w-56 rounded-full bg-emerald-100/70 blur-3xl lg:hidden" />
        <header className="relative z-10 bg-gradient-to-br from-[#07543d] via-[#047857] to-[#0b6b4c] px-5 pb-11 pt-5 text-white lg:hidden">
          <div aria-hidden="true" className="pointer-events-none absolute -right-12 -top-24 h-64 w-64 rounded-full border border-white/10" />
          <div aria-hidden="true" className="pointer-events-none absolute -right-2 -top-16 h-48 w-48 rounded-full border border-white/10" />
          <div className="relative flex items-center justify-between gap-3">
            <Link to="/" className="inline-flex items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white/30">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white p-1 shadow-md">
                <img src="/brand-mark.png" alt="" className="h-full w-full object-contain" />
              </span>
              <span className="text-sm font-black tracking-[0.1em]">HELATRAK</span>
            </Link>
            <Link to="/" className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-white/85 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white/30">
              <ArrowLeft size={15} /> Home
            </Link>
          </div>
          <div className="relative mt-7 max-w-md">
            <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-emerald-100/75">
              {isRegister ? 'Make room to grow' : 'Your business is in good hands'}
            </p>
            <h1 className="mt-2 text-[1.75rem] font-bold leading-tight tracking-[-0.035em]">
              {isRegister ? 'Start with a clearer picture.' : 'Welcome back.'}
            </h1>
            <p className="mt-2 max-w-sm text-sm leading-5 text-emerald-50/75">
              {isRegister ? 'Sales, stock and customer balances — together at last.' : 'Sign in and keep your business moving.'}
            </p>
          </div>
        </header>

        <main className="relative z-10 mx-auto w-full max-w-[540px] px-4 pb-6 sm:px-6 lg:mx-0 lg:max-w-none lg:px-0 lg:py-10">
          <div className="-mt-5 sm:-mt-6 lg:mt-0">
            <div className="mb-5 hidden justify-end lg:flex">
              <Link to="/" className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-slate-500 transition hover:bg-emerald-50 hover:text-emerald-800 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/20">
                <ArrowLeft size={16} /> Back to home
              </Link>
            </div>
            <section className="rounded-[1.65rem] border border-slate-200/80 bg-white p-5 shadow-[0_20px_60px_rgba(15,55,39,0.10)] sm:p-8 lg:p-9">
              <div className="mb-6">
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-700">
                  {verificationEmail ? 'Email verification' : isRegister ? 'Create your workspace' : 'Secure sign in'}
                </p>
                <h2 className="mt-2 text-[1.7rem] font-bold leading-tight tracking-[-0.04em] text-slate-950 sm:text-3xl">
                  {verificationEmail ? 'Check your inbox' : isRegister ? 'Register your business' : 'Welcome back'}
                </h2>
                <p className="mt-2 text-sm leading-6 text-slate-500">
                  {verificationEmail
                    ? verificationDelivery === 'failed'
                      ? 'Your account is pending verification, but the code could not be delivered. You are not signed in.'
                      : verificationDelivery === 'required'
                        ? 'Your account is not verified yet. Enter your six-digit code or request another one.'
                        : 'A six-digit code was sent to your email. Enter it below to verify your account.'
                    : isRegister
                      ? 'Start your 7-day free trial. No card required.'
                      : 'Sign in to your HELATRAK workspace.'}
                </p>
              </div>

              {serverError && (
                <div role="alert" aria-live="polite" className="mb-5 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm leading-5 text-red-800">
                  <span className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-red-100 text-xs font-bold">!</span>
                  <span>{serverError}</span>
                </div>
              )}

              {verificationEmail ? (
                <div>
                  <div className="mb-5 rounded-xl border border-emerald-100 bg-emerald-50/70 px-4 py-3.5">
                    <div className="flex items-start gap-3">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-emerald-700 shadow-sm">
                        <Mail size={18} />
                      </span>
                      <p className="min-w-0 pt-0.5 text-sm leading-5 text-emerald-950">
                        {verificationDelivery === 'failed' ? 'We could not deliver a code to ' : 'We sent a code to '}
                        <strong className="break-all font-semibold">{verificationEmail}</strong>.
                        <span className="mt-1 block text-xs text-emerald-800/75">
                          {verificationDelivery === 'failed'
                            ? 'Your account remains unverified. Request a fresh code when the resend timer allows.'
                            : 'The code expires in 10 minutes.'}
                        </span>
                      </p>
                    </div>
                  </div>
                  <form onSubmit={submitEmailCode} className="space-y-4">
                    <Field label="Six-digit verification code">
                      <Input
                        className="!h-14 border-slate-200 bg-slate-50 text-center text-2xl font-semibold tracking-[0.65em] focus-visible:border-emerald-600 focus-visible:bg-white focus-visible:ring-4 focus-visible:ring-emerald-600/15"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9]{6}"
                        maxLength={6}
                        value={verificationCode}
                        onChange={(event) => setVerificationCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                        aria-label="Six-digit email verification code"
                        required
                      />
                    </Field>
                    <Button type="submit" className="h-12 w-full !rounded-xl !bg-emerald-700 !text-white shadow-md shadow-emerald-900/10 transition hover:!bg-emerald-800 focus-visible:!ring-4 focus-visible:!ring-emerald-700/20" disabled={isVerifying || verificationCode.length !== 6}>
                      {isVerifying ? <><Loader2 size={17} className="animate-spin" /> Checking code…</> : <>Verify email <ArrowRight size={17} /></>}
                    </Button>
                  </form>
                  <button
                    type="button"
                    className="mt-4 min-h-11 w-full rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 transition hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-800 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/15 disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={isVerifying || resendSeconds > 0}
                    onClick={resendEmailCode}
                  >
                    {isVerifying ? 'Sending code…' : resendLabel}
                  </button>
                  <button
                    type="button"
                    className="mt-2 min-h-10 w-full rounded-lg px-3 text-sm font-medium text-slate-500 transition hover:text-emerald-800 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/15"
                    onClick={() => {
                      setVerificationEmail(null)
                      setVerificationDelivery('sent')
                      setVerificationCode('')
                      setResendSeconds(0)
                      setServerError(null)
                    }}
                  >
                    Back to sign in or registration
                  </button>
                </div>
              ) : (
                <>
                  <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
                    {isRegister && (
                      <>
                        <Field label="Business name" error={f.businessName?.message}>
                          <div className="relative">
                            <Building2 aria-hidden="true" size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                            <Input className="!h-12 rounded-xl border-slate-200 bg-slate-50 pl-10 focus-visible:border-emerald-600 focus-visible:bg-white focus-visible:ring-4 focus-visible:ring-emerald-600/15" placeholder="e.g. Pwani Fresh Mart" autoComplete="organization" {...register('businessName')} />
                          </div>
                        </Field>
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <Field label="Your full name" error={f.ownerName?.message}>
                            <div className="relative">
                              <User aria-hidden="true" size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                              <Input className="!h-12 rounded-xl border-slate-200 bg-slate-50 pl-10 focus-visible:border-emerald-600 focus-visible:bg-white focus-visible:ring-4 focus-visible:ring-emerald-600/15" placeholder="e.g. Asha Mwangi" autoComplete="name" {...register('ownerName')} />
                            </div>
                          </Field>
                          <Field label="Phone (M-Pesa)" error={f.phone?.message}>
                            <div className="relative">
                              <Phone aria-hidden="true" size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                              <Input className="!h-12 rounded-xl border-slate-200 bg-slate-50 pl-10 focus-visible:border-emerald-600 focus-visible:bg-white focus-visible:ring-4 focus-visible:ring-emerald-600/15" placeholder="0712 345 678" inputMode="tel" autoComplete="tel" {...register('phone')} />
                            </div>
                          </Field>
                        </div>
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                          <Field label="Business type">
                            <Select className="!h-12 rounded-xl border-slate-200 bg-slate-50 focus-visible:border-emerald-600 focus-visible:bg-white focus-visible:ring-4 focus-visible:ring-emerald-600/15" {...register('businessType')}>
                              {BUSINESS_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                            </Select>
                          </Field>
                          <Field label="Location (optional)">
                            <div className="relative">
                              <MapPin aria-hidden="true" size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                              <Input className="!h-12 rounded-xl border-slate-200 bg-slate-50 pl-10 focus-visible:border-emerald-600 focus-visible:bg-white focus-visible:ring-4 focus-visible:ring-emerald-600/15" placeholder="e.g. Mombasa" autoComplete="address-level2" {...register('location')} />
                            </div>
                          </Field>
                        </div>
                      </>
                    )}

                    <Field label={isRegister ? 'Email address' : 'Email address or username'} error={f.email?.message}>
                      <div className="relative">
                        <Mail aria-hidden="true" size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                        <Input type={isRegister ? 'email' : 'text'} className="!h-12 rounded-xl border-slate-200 bg-slate-50 pl-10 focus-visible:border-emerald-600 focus-visible:bg-white focus-visible:ring-4 focus-visible:ring-emerald-600/15" placeholder={isRegister ? 'you@business.co.ke' : 'admin or you@business.co.ke'} autoComplete={isRegister ? 'email' : 'username'} {...register('email')} />
                      </div>
                    </Field>
                    <Field label="Password" error={f.password?.message} hint={isRegister ? 'Use at least 6 characters.' : undefined}>
                      <div className="relative">
                        <LockKeyhole aria-hidden="true" size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                        <Input type={showPassword ? 'text' : 'password'} className="!h-12 rounded-xl border-slate-200 bg-slate-50 pl-10 pr-12 focus-visible:border-emerald-600 focus-visible:bg-white focus-visible:ring-4 focus-visible:ring-emerald-600/15" placeholder="Enter your password" autoComplete={isRegister ? 'new-password' : 'current-password'} {...register('password')} />
                        <button type="button" onClick={() => setShowPassword(!showPassword)} className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition hover:bg-emerald-50 hover:text-emerald-800 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/15" aria-label={showPassword ? 'Hide password' : 'Show password'}>
                          {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                        </button>
                      </div>
                    </Field>

                    {!isRegister && (
                      <div className="flex items-center gap-2 pt-0.5 text-xs text-slate-500">
                        <ShieldCheck aria-hidden="true" size={16} className="shrink-0 text-emerald-700" />
                        <span>Your sign-in is protected by a secure session.</span>
                      </div>
                    )}

                    <Button type="submit" className="h-12 w-full !rounded-xl !bg-emerald-700 !text-[15px] !font-semibold !text-white shadow-md shadow-emerald-900/10 transition hover:!bg-emerald-800 focus-visible:!ring-4 focus-visible:!ring-emerald-700/20" disabled={isSubmitting || isGoogleLoading}>
                      {isSubmitting ? (
                        <><Loader2 size={17} className="animate-spin" /> {isRegister ? 'Creating your business…' : 'Signing in…'}</>
                      ) : isRegister ? (
                        <>Create your account <ArrowRight size={17} /></>
                      ) : (
                        <>Sign in <ArrowRight size={17} /></>
                      )}
                    </Button>
                  </form>
                  <div className="my-5 flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                    <span className="h-px flex-1 bg-slate-200" />
                    or continue with
                    <span className="h-px flex-1 bg-slate-200" />
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    className="h-12 w-full !rounded-xl !border-slate-200 !text-sm !font-semibold text-slate-700 transition hover:!border-slate-300 hover:!bg-slate-50 focus-visible:!ring-4 focus-visible:!ring-emerald-700/15"
                    disabled={isGoogleLoading || isSubmitting}
                    onClick={startGoogleAuth}
                  >
                    {isGoogleLoading
                      ? <><Loader2 size={17} className="animate-spin" /> Connecting to Google…</>
                      : <><GoogleMark /> Continue with Google</>}
                  </Button>
                </>
              )}

              {!verificationEmail && (
                <div className="mt-6 border-t border-slate-100 pt-5 text-center text-sm text-slate-500">
                  {isRegister ? (
                    <>Already have an account? <Link to="/signin" className="font-semibold text-emerald-800 underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/15">Sign in</Link></>
                  ) : (
                    <>New to HELATRAK? <Link to="/signup" className="font-semibold text-emerald-800 underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/15">Register your business</Link></>
                  )}
                </div>
              )}
              {isRegister && !verificationEmail && (
                <p className="mt-4 flex items-center justify-center gap-1.5 text-center text-xs leading-5 text-slate-500">
                  <CheckCircle2 size={15} className="shrink-0 text-emerald-700" />
                  Your information stays private to your business.
                </p>
              )}
            </section>

            <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white/80 px-4 py-3 shadow-sm sm:px-5">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-800">
                  <Headphones size={19} />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-800">Need a hand?</p>
                  <p className="truncate text-xs text-slate-500">Nairobi Help Desk · 0739 039 346</p>
                </div>
              </div>
              <a href="tel:0739039346" className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl bg-emerald-50 px-3 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-emerald-600/20">
                <Phone size={14} /> Call
              </a>
            </div>
            <p className="mt-5 pb-2 text-center text-[11px] font-medium text-slate-400">
              © {new Date().getFullYear()} HELATRAK · <a href="mailto:biz@kinyua.co.ke" className="underline-offset-2 hover:text-emerald-800 hover:underline">biz@kinyua.co.ke</a>
            </p>
          </div>
        </main>
      </div>
    </div>
  )
}

export function BusinessOnboardingPage() {
  const navigate = useNavigate()
  const toast = useToast()
  const [loadingSession, setLoadingSession] = useState(true)
  const [saving, setSaving] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const [form, setForm] = useState({
    businessName: '',
    phone: '',
  })

  useEffect(() => {
    clearToken()
    void api.get<{
      step: 'onboarding' | 'verification'
      email: string
      phone?: string | null
    }>('/auth/google/registration')
      .then((registration) => {
        setEmail(registration.email)
        if (registration.step === 'verification') {
          navigate('/google-email-verification', { replace: true })
          return
        }
        if (registration.phone) setForm((current) => ({ ...current, phone: registration.phone ?? '' }))
      })
      .catch((err) => setServerError(err instanceof Error
        ? err.message
        : 'Google registration could not be loaded. Start again with Google.'))
      .finally(() => setLoadingSession(false))
  }, [navigate])

  async function submitOnboarding(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setServerError(null)
    if (!phoneRegex.test(form.phone.replace(/[\s-]/g, ''))) {
      setServerError('Enter a valid Kenyan phone number (e.g. 0712 345 678).')
      return
    }
    setSaving(true)
    try {
      await api.post('/auth/google/onboarding', {
        businessName: form.businessName,
        phone: form.phone.replace(/[\s-]/g, ''),
      })
      toast('success', `A verification code was sent to ${email}.`)
      navigate('/google-email-verification', { replace: true })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EMAIL_OTP_DELIVERY_FAILED') {
        toast('error', 'Business details saved, but the verification email could not be delivered.')
        navigate('/google-email-verification?delivery=failed', { replace: true })
      } else {
        setServerError(err instanceof Error ? err.message : 'Could not save business details.')
      }
    } finally {
      setSaving(false)
    }
  }

  if (loadingSession) {
    return (
      <div className="flex min-h-[100svh] items-center justify-center bg-[#f6faf8]">
        <Loader2 className="animate-spin text-emerald-700" aria-label="Loading" />
      </div>
    )
  }

  return (
    <div className="flex min-h-[100svh] items-center justify-center bg-[#f6faf8] px-4 py-10">
      <main className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-900/5 sm:p-8">
        <h1 className="text-2xl font-bold text-slate-900">Complete your business details</h1>
        <p className="mt-2 text-sm text-slate-500">
          Your Google identity is verified. Enter your business name and Kenyan phone number. We will email a six-digit verification code to <strong className="break-all">{email}</strong>. You cannot access the application until your email is verified.
        </p>
        {serverError && <div className="mt-5 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{serverError}</div>}
        <form onSubmit={submitOnboarding} className="mt-6 space-y-4">
          <Field label="Business name">
            <Input required minLength={2} maxLength={191} value={form.businessName} onChange={(e) => setForm({ ...form, businessName: e.target.value })} placeholder="e.g. Pwani Fresh Mart" />
          </Field>
          <Field label="Phone number">
            <Input
              required
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              placeholder="0712 345 678"
              inputMode="tel"
              autoComplete="tel"
            />
          </Field>
          <Button type="submit" disabled={saving || loadingSession || !email} className="h-12 w-full !rounded-xl !bg-emerald-700 !text-white">
            {saving ? <><Loader2 size={17} className="animate-spin" /> Saving details…</> : <>Save and verify email <ArrowRight size={17} /></>}
          </Button>
        </form>
      </main>
    </div>
  )
}

export function GoogleEmailVerificationPage() {
  const navigate = useNavigate()
  const toast = useToast()
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [resendSeconds, setResendSeconds] = useState(0)
  const [deliveryFailed, setDeliveryFailed] = useState(
    () => new URLSearchParams(window.location.search).get('delivery') === 'failed'
  )

  useEffect(() => {
    clearToken()
    const timer = window.setTimeout(() => {
      void api.get<{
        step: 'onboarding' | 'verification'
        email: string
        retryAfterSeconds?: number
      }>('/auth/google/registration')
        .then((registration) => {
          setEmail(registration.email)
          if (registration.step === 'onboarding') {
            navigate('/business-onboarding', { replace: true })
          }
          setResendSeconds(registration.retryAfterSeconds ?? 0)
          window.history.replaceState({}, '', window.location.pathname)
        })
        .catch((err) => setError(err instanceof Error
          ? err.message
          : 'Google email verification could not be loaded. Start again with Google.'))
        .finally(() => setLoading(false))
    }, 0)
    return () => window.clearTimeout(timer)
  }, [navigate])

  useEffect(() => {
    if (resendSeconds === 0) return
    const timer = window.setTimeout(() => setResendSeconds((seconds) => Math.max(0, seconds - 1)), 1000)
    return () => window.clearTimeout(timer)
  }, [resendSeconds])

  async function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const result = await api.post<{ token: string; business: { name: string } }>('/auth/google/verify-email', { code })
      setToken(result.token)
      toast('success', `Email verified. Welcome to ${result.business.name}.`)
      navigate('/app', { replace: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The verification code could not be checked.')
    } finally {
      setBusy(false)
    }
  }

  async function resendCode() {
    setError(null)
    setBusy(true)
    try {
      const result = await api.post<{ message: string }>('/auth/google/resend-email-otp')
      setDeliveryFailed(false)
      setResendSeconds(60)
      toast('success', result.message)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend the verification code.')
      if (err instanceof ApiError && err.code === 'EMAIL_OTP_RATE_LIMITED') {
        setResendSeconds(err.retryAfterSeconds ?? 60)
      } else if (err instanceof ApiError && err.code === 'EMAIL_OTP_DELIVERY_FAILED') {
        setDeliveryFailed(true)
        setResendSeconds(err.retryAfterSeconds ?? 60)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-[100svh] items-center justify-center bg-[#f6faf8] px-4 py-10">
      <main className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-900/5 sm:p-8">
        <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-800">
          <Mail size={22} />
        </div>
        <h1 className="text-2xl font-bold text-slate-900">Verify your email</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          {loading
            ? 'Loading your Google registration…'
            : <>Enter the six-digit code sent to <strong className="break-all">{email}</strong>. The code expires in 10 minutes. Do not share it with anyone.</>}
        </p>
        {deliveryFailed && (
          <div role="alert" className="mt-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Your business details are saved, but the verification email could not be delivered. You are not signed in; request a new code when the cooldown ends.
          </div>
        )}
        {error && <div role="alert" className="mt-5 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>}
        <form onSubmit={verifyCode} className="mt-6 space-y-4">
          <Field label="Six-digit verification code">
            <Input
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              className="!h-14 text-center text-2xl font-semibold tracking-[0.65em]"
            />
          </Field>
          <Button type="submit" disabled={loading || busy || code.length !== 6 || !email} className="h-12 w-full !rounded-xl !bg-emerald-700 !text-white">
            {busy ? <><Loader2 size={17} className="animate-spin" /> Checking code…</> : <>Verify and continue <ArrowRight size={17} /></>}
          </Button>
        </form>
        <Button
          type="button"
          variant="secondary"
          className="mt-3 h-12 w-full !rounded-xl"
          disabled={loading || busy || resendSeconds > 0 || !email}
          onClick={resendCode}
        >
          {resendSeconds > 0
            ? `Resend available in 0:${String(resendSeconds).padStart(2, '0')}`
            : 'Resend verification code'}
        </Button>
        <Link to="/signin" className="mt-5 block text-center text-sm font-medium text-emerald-800 underline-offset-4 hover:underline">
          Return to sign in
        </Link>
      </main>
    </div>
  )
}

export function SignupPage() {
  return <AuthPage mode="register" />
}

export function SigninPage() {
  return <AuthPage mode="login" />
}
