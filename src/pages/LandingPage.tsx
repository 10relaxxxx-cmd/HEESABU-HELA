import { useEffect, useState } from 'react'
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
    description: p.description,
    max_users: p.max_users,
    max_branches: p.max_branches,
    features,
  }
}


interface LandingStats {
  businesses: number
  products: number
  branches: number
  sales30d: number
  todaySales: number
  lowStock: number
  latestSale: number | null
}

function fmtCompact(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B`
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`
  if (n >= 1e4) return `${(n / 1e3).toFixed(0)}K`
  return Math.round(n).toLocaleString()
}

const FEATURES = [
  { icon: ShoppingCart, title: 'Blazing-fast Point of Sale', desc: 'Barcode scanning, touch-friendly product tiles, split payments (Cash · M-Pesa · credit) and printable receipts.', tint: 'bg-brand-50 text-brand-700' },
  { icon: Boxes, title: 'Inventory you can trust', desc: 'Every stock change is recorded in an audit ledger. Negative stock is blocked by the server, never the browser.', tint: 'bg-sky-50 text-sky-700' },
  { icon: Users, title: 'Customer credit & dunning', desc: 'Track who owes what, record repayments, and keep every shilling accounted for.', tint: 'bg-violet-50 text-violet-700' },
  { icon: Smartphone, title: 'M-Pesa billing built in', desc: 'Subscription payments via Daraja STK Push — validated server-side, never trusted from the frontend.', tint: 'bg-amber-50 text-amber-700' },
  { icon: ShieldCheck, title: 'Business isolation & audit logs', desc: 'Multi-tenant by design: every row belongs to one business, every financial action is logged.', tint: 'bg-teal-50 text-teal-700' },
  { icon: BarChart3, title: 'Reports that drive decisions', desc: 'Daily sales, best sellers, profit margins, expenses, stock valuation — export to CSV or PDF.', tint: 'bg-rose-50 text-rose-700' },
  { icon: Building2, title: 'Multi-branch ready', desc: 'Run Nakuru, Mombasa and Kisumu from one account. Consolidated and per-branch views.', tint: 'bg-indigo-50 text-indigo-700' },
  { icon: CreditCard, title: '30-day free trial, no card', desc: 'Full access to every feature for 30 days. Upgrade only when you are convinced.', tint: 'bg-emerald-50 text-emerald-700' },
]

const FAQS = [
  { q: 'Do I need to install anything?', a: 'No. HESABU HELA runs in any modern browser — laptop, tablet or phone. You can also install it to your home screen for a native-like experience.' },
  { q: 'What happens after my 30-day trial?', a: 'You choose a plan that fits your business. If you do not upgrade, your data stays safe and you can continue with limited access until you are ready.' },
  { q: 'How does M-Pesa payment work?', a: 'Subscription payments use Safaricom Daraja STK Push. You approve the payment on your phone — the activation happens only after the payment is verified on our servers.' },
  { q: 'Can I run more than one branch?', a: 'Yes. Mwananchi Business and Premium plans support multiple branches with per-branch and consolidated reporting. Starter and Standard run a single branch.' },
  { q: 'Is my data safe?', a: 'Every record is scoped to your business, financial operations run in database transactions, and all stock movements are audited.' },
]

export function LandingPage() {
  const navigate = useNavigate()
  const [plans, setPlans] = useState<Plan[]>([])
  const [plansLoading, setPlansLoading] = useState(true)
  const [plansError, setPlansError] = useState(false)
  const [stats, setStats] = useState<LandingStats | null>(null)
  const [openFaq, setOpenFaq] = useState<number | null>(0)
  const [mobileMenu, setMobileMenu] = useState(false)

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
      .then((d) => { if (d && typeof d.businesses === 'number') setStats(d) })
      .catch(() => { /* strip hidden when unavailable — never show fake figures */ })
  }, [])

  const yearly = (p: Plan) => Math.round(p.price * 10)

  return (
    <div className="min-h-screen bg-white text-ink-900 overflow-x-hidden">
      {/* ── Nav ── */}
      <header className="sticky top-0 z-50 bg-white/85 backdrop-blur border-b border-border">
        <div className="max-w-7xl mx-auto px-5 h-[68px] flex items-center gap-4">
          <div className="flex items-center gap-2.5">
            <img src="/logo-icon.png" alt="" className="h-9 w-auto" />
            <span className="font-extrabold text-lg tracking-tight text-forest">HESABU <span className="text-brand-600">HELA</span></span>
          </div>
          <nav className="hidden lg:flex items-center gap-7 ml-8 text-[14px] font-medium text-ink-600">
            <a href="#features" className="hover:text-ink-900 transition">Features</a>
            <a href="#how" className="hover:text-ink-900 transition">How it works</a>
            <a href="#pricing" className="hover:text-ink-900 transition">Pricing</a>
            <a href="#faq" className="hover:text-ink-900 transition">FAQ</a>
          </nav>
          <div className="flex-1" />
          <button onClick={() => navigate('/signin')} className="hidden sm:inline-flex items-center px-4 py-2 text-sm font-semibold text-ink-700 hover:bg-ink-100 rounded-lg transition">
            Sign in
          </button>
          <button onClick={() => navigate('/signup')} className="hidden sm:inline-flex items-center gap-1.5 px-4 py-2 text-sm font-bold bg-brand-600 text-white rounded-lg shadow-sm hover:bg-brand-700 transition">
            Start free trial
          </button>
          <button className="lg:hidden p-2 -mr-2" onClick={() => setMobileMenu(!mobileMenu)} aria-label="Menu">
            {mobileMenu ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>
        {mobileMenu && (
          <nav className="lg:hidden border-t border-border bg-white px-5 py-3 flex flex-col gap-1 animate-fade-up">
            {[['#features', 'Features'], ['#how', 'How it works'], ['#pricing', 'Pricing'], ['#faq', 'FAQ']].map(([href, label]) => (
              <a key={href} href={href} onClick={() => setMobileMenu(false)} className="px-3 py-2.5 rounded-lg text-sm font-medium text-ink-700 hover:bg-ink-100">{label}</a>
            ))}
          </nav>
        )}
      </header>

      {/* ── Hero ── */}
      <section className="relative">
        <div className="absolute inset-0 bg-gradient-to-b from-brand-50/80 via-white to-white pointer-events-none" />
        <div className="absolute -top-24 -right-24 w-96 h-96 rounded-full bg-brand-200/40 blur-3xl pointer-events-none" />
        <div className="absolute top-40 -left-32 w-80 h-80 rounded-full bg-emerald-100 blur-3xl pointer-events-none" />

        <div className="relative max-w-7xl mx-auto px-5 pt-20 pb-16 lg:pt-28 lg:pb-24 grid lg:grid-cols-2 gap-14 items-center">
          <div className="animate-fade-up">
            <h1 className="text-4xl sm:text-5xl lg:text-[56px] leading-[1.08] font-extrabold tracking-tight mt-5">
              Run your shop like a <span className="text-brand-600">machine.</span>
            </h1>
            <p className="text-lg text-ink-500 mt-5 max-w-xl leading-relaxed">
              HESABU HELA is the all-in-one retail management platform for Kenya — point of sale,
              inventory, customer credit, suppliers, expenses and real-time reports, in one dashboard.
            </p>
            <div className="flex flex-wrap gap-3 mt-8">
              <button onClick={() => navigate('/signup')} className="inline-flex items-center gap-2 px-6 py-3.5 bg-brand-600 text-white font-bold rounded-xl shadow-lift hover:bg-brand-700 transition text-[15px]">
                Start your 30-day free trial <ArrowRight size={17} />
              </button>
              <a href="#features" className="inline-flex items-center gap-2 px-6 py-3.5 bg-white border border-ink-200 font-semibold rounded-xl hover:border-ink-300 hover:shadow-sm transition text-[15px]">
                See features
              </a>
            </div>
            <div className="flex items-center gap-5 mt-9 text-[13px] text-ink-500">
              <span className="flex items-center gap-1.5"><Check size={15} className="text-brand-600" /> No credit card required</span>
              <span className="flex items-center gap-1.5"><Check size={15} className="text-brand-600" /> Setup in minutes</span>
              <span className="flex items-center gap-1.5"><Check size={15} className="text-brand-600" /> Cancel anytime</span>
            </div>
          </div>

          {/* Hero product mock */}
          <div className="relative animate-pop-in hidden lg:block">
            <div className="rounded-2xl border border-border bg-white shadow-pop overflow-hidden">
              <div className="flex items-center gap-1.5 px-4 h-9 border-b border-border bg-ink-50">
                <span className="w-2.5 h-2.5 rounded-full bg-red-400" /><span className="w-2.5 h-2.5 rounded-full bg-amber-400" /><span className="w-2.5 h-2.5 rounded-full bg-brand-400" />
                <span className="ml-3 text-[11px] text-ink-400 font-medium">app.hesabuhela.co.ke/app</span>
              </div>
              <div className="grid grid-cols-[130px_1fr] min-h-[340px]">
                <div className="bg-sidebar p-3 space-y-1.5">
                  <div className="flex items-center gap-1.5 mb-3">
                    <div className="w-5 h-5 rounded bg-gradient-to-br from-brand-400 to-brand-600" />
                    <span className="text-[10px] font-bold text-white">HESABU HELA</span>
                  </div>
                  {['Overview', 'Point of Sale', 'Products', 'Inventory', 'Sales', 'Customers', 'Reports'].map((l, i) => (
                    <div key={l} className={`text-[9px] px-2 py-1.5 rounded-md ${i === 0 ? 'bg-brand-500/15 text-brand-300 font-semibold' : 'text-white/50'}`}>{l}</div>
                  ))}
                </div>
                <div className="p-4 bg-[#f9fafb]">
                  <div className="grid grid-cols-3 gap-2.5 mb-3">
                    {(stats
                      ? [['Today sales', `KES ${fmtCompact(stats.todaySales)}`], ['Revenue 30d', `KES ${fmtCompact(stats.sales30d)}`], ['Low stock', `${stats.lowStock} item${stats.lowStock === 1 ? '' : 's'}`]]
                      : [['Today sales', '—'], ['Revenue 30d', '—'], ['Low stock', '—']]
                    ).map(([l, v]) => (
                      <div key={l} className="bg-white border border-border rounded-lg p-2.5 shadow-card">
                        <p className="text-[8px] text-ink-500">{l}</p>
                        <p className="text-[13px] font-bold mt-0.5">{v}</p>
                      </div>
                    ))}
                  </div>
                  <div className="bg-white border border-border rounded-lg p-3 shadow-card h-36 flex items-end gap-1.5">
                    {[35, 55, 42, 70, 58, 88, 64, 92, 76, 96, 82, 100].map((h, i) => (
                      <div key={i} className="flex-1 rounded-t bg-gradient-to-t from-brand-500 to-brand-300" style={{ height: `${h}%` }} />
                    ))}
                  </div>
                </div>
              </div>
            </div>
            {stats && stats.latestSale != null && (
              <div className="absolute -bottom-5 -left-5 bg-white border border-border rounded-xl shadow-pop p-3 flex items-center gap-2.5 animate-fade-up" style={{ animationDelay: '0.3s' }}>
                <div className="w-9 h-9 rounded-full bg-brand-100 text-brand-700 flex items-center"><Check size={17} /></div>
                <div><p className="text-[12px] font-bold leading-tight">Sale completed</p><p className="text-[10px] text-ink-500">KES {stats.latestSale.toLocaleString()}</p></div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ── Social proof strip ── */}
      <section className="border-y border-border bg-ink-50/60">
        <div className="max-w-7xl mx-auto px-5 py-8 grid grid-cols-2 md:grid-cols-4 gap-6 text-center">
          {stats ? [
            [stats.businesses.toLocaleString(), 'active shops'],
            [`KES ${fmtCompact(stats.sales30d)}`, 'processed in 30 days'],
            [stats.branches.toLocaleString(), 'branches running'],
            [stats.products.toLocaleString(), 'products tracked'],
          ].map(([v, l]) => (
            <div key={l}>
              <p className="text-2xl sm:text-3xl font-extrabold tracking-tight text-ink-900">{v}</p>
              <p className="text-[13px] text-ink-500 mt-1">{l}</p>
            </div>
          )) : Array.from({ length: 4 }).map((_, i) => (
            <div key={i}>
              <div className="h-8 w-24 mx-auto bg-ink-100 rounded animate-pulse" />
              <div className="h-3.5 w-28 mx-auto bg-ink-100 rounded mt-2 animate-pulse" />
            </div>
          ))}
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
              { n: '1', t: 'Add your products', d: 'Import your catalogue or type products in. Set prices, stock levels and barcodes — the system generates SKUs for you.', icon: Boxes },
              { n: '2', t: 'Record opening stock', d: 'Use stock adjustments to enter what you already have on the shelves. Every movement is ledgered from day one.', icon: ShieldCheck },
              { n: '3', t: 'Start selling', d: 'Open the Point of Sale, scan or tap products, take Cash, M-Pesa or credit. Receipts print instantly.', icon: ShoppingCart },
            ].map((s) => (
              <div key={s.n} className="relative bg-white/5 border border-white/10 rounded-2xl p-7 backdrop-blur">
                <span className="absolute -top-4 left-7 w-9 h-9 rounded-full bg-brand-500 text-white font-extrabold flex items-center justify-center shadow-lift text-sm">{s.n}</span>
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
          <p className="text-[13px] font-bold uppercase tracking-[0.14em] text-brand-600">Pricing</p>
          <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight mt-3">Simple plans that grow with you</h2>
          <p className="text-ink-500 mt-4">Every plan starts with a 30-day free trial. Prices in KES, billed monthly — cancel anytime.</p>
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
            <p className="font-semibold text-ink-900">Plans are temporarily unavailable</p>
            <p className="text-sm text-ink-500 mt-1.5">Please refresh the page in a moment — your 30-day free trial still applies either way.</p>
          </div>
        ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5 mt-14">
          {plans.map((p) => {
            const popular = p.name.toLowerCase().includes('business')
            const cheapest = p.price === Math.min(...plans.map((x) => x.price))
            return (
              <div key={p.id} className={`relative rounded-2xl p-6 flex flex-col transition-all duration-200 ${popular ? 'bg-sidebar text-white border-2 border-brand-500 shadow-pop lg:-translate-y-2' : 'bg-white border border-border hover:shadow-lift hover:-translate-y-1'}`}>
                {popular && <span className="absolute -top-3.5 left-1/2 -translate-x-1/2 bg-brand-500 text-white text-[11px] font-extrabold px-3 py-1 rounded-full shadow-sm tracking-wide">MOST POPULAR</span>}
                {!popular && cheapest && <span className="absolute -top-3.5 left-1/2 -translate-x-1/2 bg-white border border-brand-300 text-brand-700 text-[11px] font-extrabold px-3 py-1 rounded-full shadow-sm tracking-wide">BEI NAFUU ZAIDI</span>}
                <p className={`font-bold text-[15px] ${popular ? 'text-brand-300' : 'text-ink-900'}`}>{p.name}</p>
                {p.description && <p className={`text-[12.5px] mt-1 ${popular ? 'text-white/55' : 'text-ink-500'}`}>{p.description}</p>}
                <div className="mt-3 flex items-baseline gap-1">
                  <span className={`text-[15px] font-semibold ${popular ? 'text-white/60' : 'text-ink-500'}`}>KES</span>
                  <span className="text-4xl font-extrabold tracking-tight">{p.price.toLocaleString()}</span>
                  <span className={`text-[13px] ${popular ? 'text-white/60' : 'text-ink-500'}`}>/mo</span>
                </div>
                <p className={`text-[12px] mt-1.5 ${popular ? 'text-white/50' : 'text-ink-400'}`}>or KES {yearly(p).toLocaleString()}/year — 2 months free</p>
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
                <button onClick={() => navigate('/signup')} className={`mt-6 w-full py-3 rounded-xl font-bold text-sm transition ${popular ? 'bg-brand-500 text-white hover:bg-brand-400 shadow-lift' : 'bg-brand-600 text-white hover:bg-brand-700'}`}>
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
            <p className="text-white/75 mt-4 max-w-xl mx-auto text-[16px] leading-relaxed">Join Kenyan retailers running smarter with HESABU HELA. Free for 30 days — no card, no commitment.</p>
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
                <img src="/logo-icon.png" alt="" className="h-9 w-auto" />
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
                <li className="flex items-center gap-2"><Phone size={15} className="text-brand-600" /> 0739039346</li>
                <li className="flex items-center gap-2"><Mail size={15} className="text-brand-600" /> biz@kinyua.co.ke</li>
              </ul>
            </div>
          </div>
          <div className="mt-12 pt-6 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-3 text-[13px] text-ink-400">
            <p>© {new Date().getFullYear()} HESABU HELA. All rights reserved.</p>
            <p>Made with <span className="text-red-500">♥</span> in Kenya · KES</p>
          </div>
        </div>
      </footer>
    </div>
  )
}
