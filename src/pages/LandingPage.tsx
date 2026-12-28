import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ShoppingCart, Boxes, Users, BarChart3,
  ShieldCheck, Smartphone, Check, ArrowRight, Menu, X,
  CreditCard, Building2, ChevronDown, Phone, Mail,
} from 'lucide-react'
import { api } from '@/lib/api'

interface Plan {
  id: number; name: string; price: number; description?: string
  max_users: number; max_branches: number; features: string[]
}

interface ApiPlan {
  id: number; name: string; description: string; monthly_price_kes: number
  max_users: number; max_branches: number; storage_mb: number; support_level: string
  is_active: number; sort_order: number; features?: string | null
}

const PLAN_DESCRIPTIONS: Record<string, string> = {
  'Mwananchi Starter': 'For retailers managing sales, inventory, and basic reporting from one branch.',
  'Mwananchi Standard': 'For retailers managing customer credit, suppliers, expenses, and advanced reporting.',
  'Mwananchi Business': 'For teams coordinating staff, stock transfers, and operations across up to two branches.',
  'Mwananchi Premium': 'For multi-branch retailers requiring consolidated reports, priority support, and advanced analytics.',
}

const PLAN_FEATURE_LABELS: Record<string, string> = {
  'Cash na M-Pesa sales recording': 'Cash and M-Pesa sales recording',
  'Kila kitu cha Starter': 'Includes all Mwananchi Starter features',
  'Kila kitu cha Standard': 'Includes all Mwananchi Standard features',
  'Stock tracking': 'Inventory tracking',
  'Expenses tracking': 'Expense tracking',
  'Advanced reports': 'Advanced reporting',
  'Multiple branches (limited)': 'Multi-branch access',
  'CSV/PDF exports': 'CSV and PDF exports',
  'POS & sales': 'Point of sale and sales management',
}

function toPlan(p: ApiPlan): Plan {
  let features: string[] = []
  if (p.features) {
    try {
      const parsed = JSON.parse(p.features)
      if (Array.isArray(parsed)) features = parsed.filter((f) => typeof f === 'string')
    } catch { /* corrupt JSON — fall through to generic list */ }
  }
  if (!features.length) features = ['POS & sales', 'Inventory ledger', 'CSV/PDF exports', 'Email support']
  return {
    id: p.id,
    name: p.name,
    price: p.monthly_price_kes,
    description: PLAN_DESCRIPTIONS[p.name] ?? p.description,
    max_users: p.max_users,
    max_branches: p.max_branches,
    features: features.map((feature) => PLAN_FEATURE_LABELS[feature] ?? feature),
  }
}


interface LandingStats {
  businesses: number
  branches: number
}

const FEATURES = [
  { icon: ShoppingCart, title: 'Blazing-fast Point of Sale', desc: 'Barcode scanning on supported devices, touch-friendly product tiles, cash, M-Pesa reference or credit recording, and printable receipts.', tint: 'bg-brand-50 text-brand-700' },
  { icon: Boxes, title: 'Inventory you can trust', desc: 'Stock movements are recorded and validated on the server, with an audit history for your team.', tint: 'bg-sky-50 text-sky-700' },
  { icon: Users, title: 'Customer credit & repayments', desc: 'Track customer balances, record repayments and review outstanding credit.', tint: 'bg-violet-50 text-violet-700' },
  { icon: Smartphone, title: 'Subscription management', desc: 'Manage your plan with server-side payment verification. Live Daraja payments are not currently available.', tint: 'bg-amber-50 text-amber-700' },
  { icon: ShieldCheck, title: 'Business-level access', desc: 'Business data is isolated, with audit history available for key inventory and financial operations.', tint: 'bg-teal-50 text-teal-700' },
  { icon: BarChart3, title: 'Reports that drive decisions', desc: 'Daily sales, best sellers, profit margins, expenses, stock valuation — export to CSV or PDF.', tint: 'bg-rose-50 text-rose-700' },
  { icon: Building2, title: 'Multi-branch ready', desc: 'Manage branch operations and review per-branch or consolidated views, subject to your plan.', tint: 'bg-indigo-50 text-indigo-700' },
  { icon: CreditCard, title: '7-day free trial, no card', desc: 'Try the supported features for 7 days, then choose a plan that fits your business.', tint: 'bg-emerald-50 text-emerald-700' },
]

const FAQS = [
  { q: 'Do I need to install anything?', a: 'No. HESABU HELA runs in any modern browser — laptop, tablet or phone. Use the browser on your preferred device.' },
  { q: 'What happens after my 7-day trial?', a: 'You choose a plan that fits your business. If you do not upgrade, business features are restricted until you renew or contact support.' },
  { q: 'How does subscription payment work?', a: 'Payment options depend on server configuration. The development simulator is not a real M-Pesa payment, and live Daraja payments are currently disabled.' },
  { q: 'Can I run more than one branch?', a: 'Branch access depends on your plan. Review the current plan details above or contact us if you need help choosing.' },
  { q: 'Is my data safe?', a: 'Every record is scoped to your business, financial operations run in database transactions, and all stock movements are audited.' },
]

export function LandingPage() {
  const navigate = useNavigate()
  const [plans, setPlans] = useState<Plan[]>([])
  const [plansLoading, setPlansLoading] = useState(true)
  const [plansError, setPlansError] = useState(false)
  const [stats, setStats] = useState<LandingStats | null>(null)
  const [statsLoading, setStatsLoading] = useState(true)
  const [statsUnavailable, setStatsUnavailable] = useState(false)
  const [openFaq, setOpenFaq] = useState<number | null>(0)
  const [mobileMenu, setMobileMenu] = useState(false)
  const mobileMenuTriggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    api.get<ApiPlan[]>('/plans')
      .then((rows) => {
        if (Array.isArray(rows) && rows.length) setPlans(rows.filter((r) => r.is_active).map(toPlan))
        setPlansLoading(false)
      })
      .catch(() => { setPlansError(true); setPlansLoading(false) })
    // Live figures: recomputed on every page load, so they update themselves
    // as new businesses register and sell. No hardcoded marketing numbers.
    api.get<LandingStats>('/stats')
      .then((data) => {
        const values = data && [data.businesses, data.branches]
        if (values && values.every((value) => typeof value === 'number' && Number.isFinite(value))) {
          setStats(data)
        } else {
          setStatsUnavailable(true)
        }
      })
      .catch(() => { setStatsUnavailable(true) })
      .finally(() => { setStatsLoading(false) })
  }, [])

  useEffect(() => {
    if (!mobileMenu) return

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setMobileMenu(false)
      mobileMenuTriggerRef.current?.focus()
    }

    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [mobileMenu])

  const yearly = (p: Plan) => Math.round(p.price * 10)

  return (
    <div className="min-h-screen bg-white text-ink-900 overflow-x-hidden">
      {/* ── Contact and brand strip ── */}
      <div className="hidden bg-forest text-white/85 text-[13px] md:block">
        <div className="max-w-7xl mx-auto px-5 h-9 flex items-center justify-between gap-4">
          <p className="text-brand-300 font-semibold tracking-wide">Sell · Track · Grow — Web POS System</p>
          <p className="hidden lg:block text-white/70">7-day free trial · No card required</p>
        </div>
      </div>

      {/* ── Nav ── */}
      <header className="sticky top-0 z-50 bg-white/90 backdrop-blur border-b border-border">
        <div className="max-w-7xl mx-auto px-5 h-[68px] flex items-center gap-4">
          <div className="flex items-center gap-2.5">
            <img src="/brand-mark.png" alt="" className="h-9 w-9 rounded-lg" />
            <span className="font-extrabold text-lg tracking-tight text-forest">HESABU <span className="text-brand-600">HELA</span></span>
          </div>
          <nav className="hidden xl:flex items-center gap-6 ml-6 text-[14px] font-medium text-ink-600">
            <a href="#about" className="hover:text-ink-900 transition">About</a>
            <a href="#features" className="hover:text-ink-900 transition">Features</a>
            <a href="#how" className="hover:text-ink-900 transition">How it works</a>
            <a href="#pricing" className="hover:text-ink-900 transition">Pricing</a>
            <a href="#faq" className="hover:text-ink-900 transition">FAQ</a>
          </nav>
          <div className="flex-1" />
          <button onClick={() => navigate('/signin')} className="hidden sm:inline-flex items-center px-5 py-2 text-sm font-semibold text-ink-700 border border-ink-200 rounded-full hover:border-ink-300 hover:bg-ink-50 transition">
            Sign in
          </button>
          <button onClick={() => navigate('/signup')} className="hidden sm:inline-flex items-center gap-1.5 px-5 py-2 text-sm font-bold bg-brand-600 text-white rounded-full shadow-sm hover:bg-brand-700 transition">
            Start free trial
          </button>
          <button ref={mobileMenuTriggerRef} className="xl:hidden p-2 -mr-2" onClick={() => setMobileMenu(!mobileMenu)} aria-label={mobileMenu ? 'Close menu' : 'Open menu'} aria-expanded={mobileMenu} aria-controls="landing-mobile-menu">
            {mobileMenu ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>
        {mobileMenu && (
          <nav id="landing-mobile-menu" aria-label="Mobile main navigation" className="xl:hidden border-t border-border bg-white px-5 py-3 flex flex-col gap-1 animate-fade-up">
            {[['#about', 'About'], ['#features', 'Features'], ['#how', 'How it works'], ['#pricing', 'Pricing'], ['#faq', 'FAQ']].map(([href, label]) => (
              <a key={href} href={href} onClick={() => setMobileMenu(false)} className="px-3 py-2.5 rounded-lg text-sm font-medium text-ink-700 hover:bg-ink-100">{label}</a>
            ))}
            <button onClick={() => { setMobileMenu(false); navigate('/signup') }} className="mt-2 px-3 py-2.5 rounded-lg text-sm font-bold bg-brand-600 text-white text-center">Start free trial</button>
          </nav>
        )}
      </header>

      {/* Hero */}
      <section className="bg-[#eff6f1] border-b border-border">
        <div className="max-w-7xl mx-auto px-5 py-12 sm:py-16 lg:py-20 grid lg:grid-cols-[1fr_0.94fr] gap-10 lg:gap-14 items-center">
          <div className="max-w-xl">
            <p className="text-sm font-semibold text-brand-700 mb-4">Point of sale for Kenyan businesses</p>
            <h1 className="text-[clamp(2.5rem,5vw,4.35rem)] leading-[1.06] font-extrabold tracking-[-0.045em] text-forest">
              Sell with confidence. <span className="text-brand-600">Know your numbers.</span>
            </h1>
            <p className="text-base sm:text-lg text-ink-600 mt-5 leading-relaxed max-w-lg">
              Manage sales, stock, customer credit and expenses in one simple workspace. Spend less time on the books and more time growing your shop.
            </p>
            <div className="flex flex-wrap gap-3 mt-7">
              <button onClick={() => navigate('/signup')} className="inline-flex items-center gap-2 min-h-12 px-6 py-3 bg-brand-600 text-white font-bold rounded-xl shadow-sm hover:bg-brand-700 transition">
                Start your 7-day free trial <ArrowRight size={18} />
              </button>
              <a href="#pricing" className="inline-flex items-center gap-2 min-h-12 px-6 py-3 bg-white border border-brand-200 text-forest font-semibold rounded-xl hover:bg-brand-50 transition">View pricing</a>
            </div>
            <p className="mt-5 flex items-center gap-2 text-sm text-ink-600"><Check size={16} className="text-brand-700" /> No credit card required</p>
          </div>
          <div className="relative min-w-0">
            <img src="/shop-owner.webp" alt="Illustration of a shopkeeper using a tablet at a Kenyan grocery counter" width="1100" height="825" className="w-full aspect-[4/3] lg:aspect-[5/4] object-cover rounded-2xl shadow-lift" fetchPriority="high" />
          </div>
        </div>
      </section>

      {/* ── Social proof strip ── */}
      {!statsUnavailable && (statsLoading || Boolean(stats && stats.businesses > 0 && stats.branches > 0)) && (
        <section className="border-y border-border bg-ink-50/60" aria-label="Live platform activity">
          <div className="max-w-3xl mx-auto px-5 py-8 grid grid-cols-2 gap-6 text-center">
            {statsLoading ? Array.from({ length: 2 }).map((_, i) => (
              <div key={i} aria-hidden="true">
                <div className="h-8 w-24 mx-auto bg-ink-100 rounded animate-pulse" />
                <div className="h-3.5 w-28 mx-auto bg-ink-100 rounded mt-2 animate-pulse" />
              </div>
            )) : stats && [
              [stats.businesses.toLocaleString(), 'businesses'],
              [stats.branches.toLocaleString(), 'branches'],
            ].map(([value, label]) => (
              <div key={label}>
                <p className="text-2xl sm:text-3xl font-extrabold tracking-tight text-ink-900">{value}</p>
                <p className="text-[13px] text-ink-500 mt-1">{label}</p>
              </div>
            ))}
          </div>
          </section>
      )}

      {/* ── About ── */}
      <section id="about" className="max-w-7xl mx-auto px-5 py-20 lg:py-28">
        <div className="grid lg:grid-cols-2 gap-10 lg:gap-14 items-center">
          <div className="bg-forest rounded-2xl p-6 sm:p-8 text-white grid sm:grid-cols-2 gap-4">
            {[
              [ShoppingCart, 'Sell', 'Record each sale.'],
              [Boxes, 'Track stock', 'Know what needs replenishing.'],
              [Users, 'Manage credit', 'Follow customer balances.'],
              [BarChart3, 'Review reports', 'Understand business performance.'],
            ].map(([Icon, title, description]) => {
              const FeatureIcon = Icon as typeof ShoppingCart
              return <div key={String(title)} className="rounded-xl bg-white/10 border border-white/15 p-5">
                <FeatureIcon size={25} className="text-brand-300 mb-3" />
                <p className="font-semibold">{String(title)}</p>
                <p className="text-sm text-white/80 mt-1">{String(description)}</p>
              </div>
            })}
          </div>
          <div>
            <p className="text-[13px] font-bold uppercase tracking-[0.14em] text-brand-600">About HESABU HELA</p>
            <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight mt-3">
              A clearer view of your shop, every day.
            </h2>
            <div className="h-px w-16 bg-brand-600 mt-5" />
            <div className="mt-5 space-y-4 text-[15px] text-ink-600 leading-relaxed">
              <p>
                Keep the daily work of a retail business in one place: ring up sales, track stock, manage customer balances and review expenses.
              </p>
              <p>
                Start with the tools you need today, then use sales and inventory reports to make the next decision with more confidence.
              </p>
            </div>
            <div className="flex flex-wrap gap-3 mt-7">
              <a href="mailto:biz@kinyua.co.ke" className="inline-flex items-center gap-2 px-6 py-3 bg-brand-600 text-white font-bold rounded-full hover:bg-brand-700 transition text-sm">
                Contact us
              </a>
              <a href="#features" className="inline-flex items-center gap-2 px-6 py-3 border border-ink-200 font-semibold rounded-full hover:border-ink-300 hover:bg-ink-50 transition text-sm">
                Explore features
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* ── Values ── */}
      <section className="bg-ink-50 border-y border-border">
        <div className="max-w-7xl mx-auto px-5 py-20 lg:py-24">
          <p className="text-[13px] font-bold uppercase tracking-[0.14em] text-brand-600">Made for everyday retail</p>
          <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight mt-3">The essentials, working together</h2>
          <div className="h-px w-16 bg-brand-600 mt-5" />
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5 mt-12">
            {[
              { icon: ShoppingCart, title: 'Serve customers', desc: 'Record sales, apply discounts and capture cash, card, M-Pesa or credit payments at checkout.' },
              { icon: Boxes, title: 'Keep stock visible', desc: 'Review product quantities and recorded stock movements as your business operates.' },
              { icon: BarChart3, title: 'See the bigger picture', desc: 'Bring sales, expenses and inventory reporting together to help guide your next step.' },
            ].map((value) => (
              <div key={value.title} className="bg-white border border-border rounded-2xl p-6 hover:shadow-lift transition">
                <div className="w-11 h-11 rounded-xl bg-brand-50 text-brand-700 flex items-center justify-center"><value.icon size={20} /></div>
                <h3 className="font-bold text-ink-900 mt-4">{value.title}</h3>
                <p className="text-sm text-ink-500 mt-2 leading-relaxed">{value.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Features ── */}
      <section id="features" className="max-w-7xl mx-auto px-5 py-20 lg:py-28">
        <div className="text-center max-w-2xl mx-auto">
          <p className="text-[13px] font-bold uppercase tracking-[0.14em] text-brand-600">Features</p>
          <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight mt-3">Everything a modern duka needs</h2>
          <p className="text-ink-500 mt-4 text-[16.5px] leading-relaxed">From the first scan at the counter to the monthly P&amp;L — one system, no spreadsheets, no guesswork.</p>
        </div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5 mt-14">
          {FEATURES.map((f) => (
            <div key={f.title} className="group bg-white border border-border rounded-2xl p-6 hover:border-brand-300 hover:shadow-lift hover:-translate-y-1 transition-all duration-200">
              <div className={`w-11 h-11 rounded-xl flex items-center justify-center ${f.tint}`}>
                <f.icon size={21} />
              </div>
              <h3 className="font-bold text-ink-900 mt-4 text-[15px] leading-snug">{f.title}</h3>
              <p className="text-[13.5px] text-ink-500 mt-2 leading-relaxed">{f.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── How it works ── */}
      <section id="how" className="bg-sidebar text-white">
        <div className="max-w-7xl mx-auto px-5 py-20 lg:py-28">
          <div className="text-center max-w-2xl mx-auto">
            <p className="text-[13px] font-bold uppercase tracking-[0.14em] text-brand-400">How it works</p>
            <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight mt-3">Live in three steps</h2>
          </div>
          <div className="grid md:grid-cols-3 gap-8 mt-14">
            {[
              { n: '1', t: 'Add your products', d: 'Create products, set prices and stock levels, and add barcodes for items you scan at checkout.', icon: Boxes },
              { n: '2', t: 'Record opening stock', d: 'Use stock adjustments to enter what you already have on the shelves. Every movement is ledgered from day one.', icon: ShieldCheck },
              { n: '3', t: 'Start selling', d: 'Open the Point of Sale, add items, record cash, card, M-Pesa or credit payments, and provide a receipt.', icon: ShoppingCart },
            ].map((s) => (
              <div key={s.n} className="relative bg-white/5 border border-white/10 rounded-2xl p-7 backdrop-blur">
                <span className="absolute -top-4 left-7 w-9 h-9 rounded-full bg-brand-600 text-white font-extrabold flex items-center justify-center shadow-lift text-sm">{s.n}</span>
                <s.icon size={24} className="text-brand-400 mt-2" />
                <h3 className="font-bold mt-4 text-[16px]">{s.t}</h3>
                <p className="text-[14px] text-white/60 mt-2.5 leading-relaxed">{s.d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Pricing ── */}
      <section id="pricing" className="max-w-7xl mx-auto px-5 py-20 lg:py-28">
        <div className="text-center max-w-2xl mx-auto">
          <p className="text-[13px] font-bold uppercase tracking-[0.14em] text-brand-600">Plans &amp; pricing</p>
          <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight mt-3">Plans for your business operations</h2>
          <p className="text-ink-500 mt-4">Compare monthly prices, included features, and account limits. New accounts receive a 7-day free trial with no card required. Annual prices reflect two months free. Cancel anytime.</p>
        </div>
        {plansLoading ? (
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5 mt-14">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="rounded-2xl p-6 bg-white border border-border animate-pulse">
                <div className="h-4 w-28 bg-ink-100 rounded" />
                <div className="h-9 w-24 bg-ink-100 rounded mt-4" />
                <div className="h-32 bg-ink-50 rounded mt-5" />
                <div className="h-10 bg-brand-50 rounded-lg mt-5" />
              </div>
            ))}
          </div>
        ) : plansError || plans.length === 0 ? (
          <div className="mt-14 rounded-2xl border border-border bg-ink-50 p-10 text-center">
            <p className="font-semibold text-ink-900">Plan details are temporarily unavailable</p>
            <p className="text-sm text-ink-500 mt-1.5">Refresh the page to try again.</p>
          </div>
        ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5 mt-14">
          {plans.map((p) => {
            const popular = p.name.toLowerCase().includes('business')
            const cheapest = p.price === Math.min(...plans.map((x) => x.price))
            return (
              <div key={p.id} className={`relative rounded-2xl p-6 flex flex-col transition-all duration-200 ${popular ? 'bg-sidebar text-white border-2 border-brand-500 shadow-pop lg:-translate-y-2' : 'bg-white border border-border hover:shadow-lift hover:-translate-y-1'}`}>
                {!popular && cheapest && <span className="absolute -top-3.5 left-1/2 -translate-x-1/2 bg-white border border-brand-300 text-brand-700 text-[11px] font-extrabold px-3 py-1 rounded-full shadow-sm tracking-wide">LOWEST MONTHLY PRICE</span>}
                <p className={`font-bold text-[15px] ${popular ? 'text-brand-300' : 'text-ink-900'}`}>{p.name}</p>
                {p.description && <p className={`text-[12.5px] mt-1 ${popular ? 'text-white/55' : 'text-ink-500'}`}>{p.description}</p>}
                <div className="mt-3 flex items-baseline gap-1">
                  <span className={`text-[15px] font-semibold ${popular ? 'text-white/60' : 'text-ink-500'}`}>KES</span>
                  <span className="text-4xl font-extrabold tracking-tight">{p.price.toLocaleString()}</span>
                  <span className={`text-[13px] ${popular ? 'text-white/60' : 'text-ink-500'}`}>/month</span>
                </div>
                <p className={`text-[12px] mt-1.5 ${popular ? 'text-white/50' : 'text-ink-400'}`}>Annual: KES {yearly(p).toLocaleString()}/year (2 months free)</p>
                <div className={`my-5 border-t ${popular ? 'border-white/15' : 'border-border'}`} />
                <ul className="space-y-2.5 flex-1">
                  {p.features.slice(0, 6).map((f) => (
                    <li key={f} className="flex items-start gap-2 text-[13.5px]">
                      <Check size={15} className={`mt-0.5 shrink-0 ${popular ? 'text-brand-400' : 'text-brand-600'}`} />
                      <span className={popular ? 'text-white/80' : 'text-ink-600'}>{f}</span>
                    </li>
                  ))}
                  {p.max_users < 999 && <li className={`flex items-start gap-2 text-[13.5px] ${popular ? 'text-white/80' : 'text-ink-600'}`}><Check size={15} className={`mt-0.5 shrink-0 ${popular ? 'text-brand-400' : 'text-brand-600'}`} />Up to {p.max_users} user{p.max_users === 1 ? '' : 's'}</li>}
                  <li className={`flex items-start gap-2 text-[13.5px] ${popular ? 'text-white/80' : 'text-ink-600'}`}><Check size={15} className={`mt-0.5 shrink-0 ${popular ? 'text-brand-400' : 'text-brand-600'}`} />{p.max_branches >= 999 ? 'Unlimited branches' : `${p.max_branches} branch${p.max_branches === 1 ? '' : 'es'}`}</li>
                </ul>
                <button onClick={() => navigate('/signup')} className={`mt-6 w-full py-3 rounded-xl font-bold text-sm transition ${popular ? 'bg-brand-600 text-white hover:bg-brand-400 shadow-lift' : 'bg-brand-600 text-white hover:bg-brand-700'}`}>
                  Start free trial
                </button>
              </div>
            )
          })}
        </div>
        )}
      </section>

      {/* ── FAQ ── */}
      <section id="faq" className="max-w-3xl mx-auto px-5 py-20 lg:py-28">
        <div className="text-center">
          <p className="text-[13px] font-bold uppercase tracking-[0.14em] text-brand-600">FAQ</p>
          <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight mt-3">Questions, answered</h2>
        </div>
        <div className="mt-12 space-y-3">
          {FAQS.map((f, i) => (
            <div key={f.q} className="border border-border rounded-xl bg-white overflow-hidden">
              <button onClick={() => setOpenFaq(openFaq === i ? null : i)} className="w-full flex items-center justify-between gap-4 px-5 py-4 text-left hover:bg-ink-50/60 transition">
                <span className="font-semibold text-[14.5px] text-ink-900">{f.q}</span>
                <ChevronDown size={17} className={`shrink-0 text-ink-400 transition-transform ${openFaq === i ? 'rotate-180' : ''}`} />
              </button>
              {openFaq === i && (
                <p className="px-5 pb-5 text-[14px] text-ink-500 leading-relaxed animate-fade-up">{f.a}</p>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* ── Final CTA ── */}
      <section className="max-w-7xl mx-auto px-5 pb-20">
        <div className="relative rounded-3xl bg-gradient-to-br from-brand-600 via-brand-700 to-brand-900 text-white p-10 sm:p-14 text-center overflow-hidden">
          <div className="absolute -top-16 -right-16 w-64 h-64 rounded-full bg-white/10 blur-2xl" />
          <div className="absolute -bottom-20 -left-10 w-72 h-72 rounded-full bg-brand-400/20 blur-3xl" />
          <div className="relative">
            <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight">Ready to own every number?</h2>
            <p className="text-white/75 mt-4 max-w-xl mx-auto text-[16px] leading-relaxed">Bring your retail operations together with HESABU HELA. Start with a 7-day free trial — no card required.</p>
            <button onClick={() => navigate('/signup')} className="mt-8 inline-flex items-center gap-2 px-8 py-4 bg-white text-brand-700 font-extrabold rounded-xl shadow-lift hover:shadow-pop transition text-[15px]">
              Open HESABU HELA <ArrowRight size={18} />
            </button>
          </div>
        </div>
      </section>

      {/* ── Footer ── */}
      <footer className="border-t border-border bg-white">
        <div className="max-w-7xl mx-auto px-5 py-14">
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-10">
            <div>
              <div className="flex items-center gap-2.5">
                <img src="/brand-mark.png" alt="" className="h-9 w-9 rounded-lg" />
                <span className="font-extrabold text-lg tracking-tight text-forest">HESABU <span className="text-brand-600">HELA</span></span>
              </div>
              <p className="text-[13.5px] text-ink-500 mt-4 leading-relaxed max-w-xs">The retail management platform built for Kenyan businesses. Run your business. Own every number.</p>
            </div>
            <div>
              <p className="font-bold text-[13px] uppercase tracking-wider text-ink-400">Product</p>
              <ul className="mt-4 space-y-2.5 text-[14px] text-ink-600">
                <li><a href="#features" className="hover:text-brand-600 transition">Features</a></li>
                <li><a href="#pricing" className="hover:text-brand-600 transition">Pricing</a></li>
                <li><button onClick={() => navigate('/app')} className="hover:text-brand-600 transition">Open app</button></li>
              </ul>
            </div>
            <div>
              <p className="font-bold text-[13px] uppercase tracking-wider text-ink-400">Company</p>
              <ul className="mt-4 space-y-2.5 text-[14px] text-ink-600">
                <li><a href="#faq" className="hover:text-brand-600 transition">FAQ</a></li>
              </ul>
            </div>
            <div>
              <p className="font-bold text-[13px] uppercase tracking-wider text-ink-400">Contact</p>
              <ul className="mt-4 space-y-2.5 text-[14px] text-ink-600">
                <li>
                  <a href="tel:0739039346" className="inline-flex items-center gap-2 transition hover:text-brand-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                    <Phone size={15} className="text-brand-600" /> 0739039346
                  </a>
                </li>
                <li>
                  <a href="mailto:biz@kinyua.co.ke" className="inline-flex items-center gap-2 transition hover:text-brand-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                    <Mail size={15} className="text-brand-600" /> biz@kinyua.co.ke
                  </a>
                </li>
              </ul>
            </div>
          </div>
          <div className="mt-12 pt-6 border-t border-border flex flex-col sm:flex-row items-center justify-center gap-3 text-[13px] text-ink-400">
            <p>© {new Date().getFullYear()} HESABU HELA. All rights reserved.</p>
          </div>
        </div>
      </footer>
    </div>
  )
}
