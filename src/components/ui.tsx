import { useId, isValidElement, cloneElement, type ReactNode, type ReactElement, type ButtonHTMLAttributes, type InputHTMLAttributes } from 'react'
import { X, Inbox } from 'lucide-react'
import { AreaChart, Area, ResponsiveContainer } from 'recharts'

// ---------- Button ----------
interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost'
  size?: 'sm' | 'md' | 'lg'
}
export function Button({ variant = 'primary', size = 'md', className = '', ...props }: ButtonProps) {
  const base = 'inline-flex min-h-11 items-center justify-center gap-2 font-medium rounded-lg transition-all duration-150 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100 focus:outline-none focus-visible:ring-4 focus-visible:ring-brand-500/20 active:scale-[0.98] sm:min-h-0'
  const sizes = { sm: 'px-3 py-1.5 text-[13px]', md: 'px-4 py-2 text-sm', lg: 'px-5 py-2.5 text-[15px]' }
  const variants = {
    primary: 'bg-brand-600 text-white shadow-sm hover:bg-brand-700 hover:shadow',
    secondary: 'bg-white text-ink-700 border border-ink-200 shadow-sm hover:bg-ink-50 hover:border-ink-300',
    danger: 'bg-red-600 text-white shadow-sm hover:bg-red-700',
    ghost: 'text-ink-600 hover:bg-ink-100 hover:text-ink-900',
  }
  return <button className={`${base} ${sizes[size]} ${variants[variant]} ${className}`} {...props} />
}

// ---------- Card ----------
export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`bg-white border border-border rounded-2xl shadow-card ${className}`}>{children}</div>
}

export function CardHeader({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-border">
      <h3 className="min-w-0 font-semibold text-ink-900 text-[15px]">{title}</h3>
      {action}
    </div>
  )
}

// ---------- Input / Select / Textarea ----------
const fieldCls = 'w-full h-11 px-3.5 border border-ink-200 rounded-lg text-sm bg-white text-ink-900 placeholder:text-ink-400 shadow-sm focus:outline-none focus:ring-4 focus:ring-brand-500/10 focus:border-brand-500 transition sm:h-10'

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`${fieldCls} ${className}`} {...props} />
}

export function Select({ className = '', children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={`${fieldCls} appearance-none pr-8 ${className}`} {...props}>
      {children}
    </select>
  )
}

export function Textarea({ className = '', ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={`w-full px-3.5 py-2.5 border border-ink-200 rounded-lg text-sm bg-white text-ink-900 placeholder:text-ink-400 shadow-sm focus:outline-none focus:ring-4 focus:ring-brand-500/10 focus:border-brand-500 transition ${className}`}
      {...props}
    />
  )
}

export function Field({ label, children, hint, error }: { label: string; children: ReactNode; hint?: string; error?: string }) {
  const id = useId()
  const child = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, {
        'aria-invalid': error ? true : undefined,
        'aria-describedby': error ? `${id}-err` : hint ? `${id}-hint` : undefined,
      })
    : children
  return (
    <label className="block">
      <span className="block text-[13px] font-medium text-ink-700 mb-1.5">{label}</span>
      {child}
      {hint && <span id={`${id}-hint`} className="block text-xs text-ink-500 mt-1.5">{hint}</span>}
      {error && <span id={`${id}-err`} role="alert" className="block text-xs text-red-600 mt-1.5">{error}</span>}
    </label>
  )
}

// ---------- Badge ----------
const badgeColors: Record<string, string> = {
  paid: 'bg-brand-50 text-brand-700 border-brand-200',
  active: 'bg-brand-50 text-brand-700 border-brand-200',
  completed: 'bg-brand-50 text-brand-700 border-brand-200',
  received: 'bg-brand-50 text-brand-700 border-brand-200',
  partial: 'bg-amber-50 text-amber-700 border-amber-200',
  unpaid: 'bg-red-50 text-red-700 border-red-200',
  failed: 'bg-red-50 text-red-700 border-red-200',
  expired: 'bg-red-50 text-red-700 border-red-200',
  cancelled: 'bg-ink-100 text-ink-600 border-ink-200',
  voided: 'bg-ink-100 text-ink-600 border-ink-200',
  trial: 'bg-sky-50 text-sky-700 border-sky-200',
  past_due: 'bg-amber-50 text-amber-700 border-amber-200',
  invited: 'bg-ink-100 text-ink-600 border-ink-200',
  suspended: 'bg-red-50 text-red-700 border-red-200',
  low: 'bg-red-50 text-red-700 border-red-200',
  ok: 'bg-brand-50 text-brand-700 border-brand-200',
  processing: 'bg-amber-50 text-amber-700 border-amber-200',
  pending: 'bg-amber-50 text-amber-700 border-amber-200',
  sold: 'bg-brand-50 text-brand-700 border-brand-200',
  initial: 'bg-sky-50 text-sky-700 border-sky-200',
  adjustment: 'bg-violet-50 text-violet-700 border-violet-200',
  correction: 'bg-violet-50 text-violet-700 border-violet-200',
  damaged: 'bg-red-50 text-red-700 border-red-200',
  returned: 'bg-teal-50 text-teal-700 border-teal-200',
  transfer_out: 'bg-amber-50 text-amber-700 border-amber-200',
  transfer_in: 'bg-amber-50 text-amber-700 border-amber-200',
}
export function Badge({ value }: { value: string }) {
  const cls = badgeColors[value] ?? 'bg-ink-100 text-ink-700 border-ink-200'
  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border capitalize ${cls}`}>
      <span className="w-1 h-1 rounded-full bg-current opacity-60" />
      {value.replace('_', ' ')}
    </span>
  )
}

// ---------- Modal ----------
export function Modal({ open, onClose, title, children, wide }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean
}) {
  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink-950/50 backdrop-blur-sm" onClick={onClose}>
      <div
        className={`bg-white rounded-2xl shadow-pop w-full ${wide ? 'max-w-3xl' : 'max-w-lg'} max-h-[90dvh] overflow-y-auto overscroll-contain animate-pop-in`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-border sticky top-0 bg-white z-10">
          <h3 className="min-w-0 font-semibold text-ink-900 text-[15px]">{title}</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-ink-100 text-ink-500 transition" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  )
}

// ---------- Empty state ----------
export function EmptyState({ title, message, action }: { title: string; message: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center py-14 px-6 text-center">
      <div className="w-14 h-14 rounded-2xl bg-brand-50 text-brand-600 flex items-center justify-center mb-4">
        <Inbox size={26} />
      </div>
      <h4 className="font-semibold text-ink-900">{title}</h4>
      <p className="text-sm text-ink-500 mt-1.5 max-w-sm leading-relaxed">{message}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  )
}

// ---------- Skeleton ----------
export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse bg-ink-100 rounded-lg ${className}`} />
}

// ---------- Page header ----------
export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3 mb-6">
      <div className="min-w-0 flex-1">
        <h1 className="text-2xl leading-7 font-bold tracking-tight text-ink-900 sm:text-[26px] sm:leading-8">{title}</h1>
        {subtitle && <p className="text-sm text-ink-500 mt-1">{subtitle}</p>}
      </div>
      {action && <div className="max-w-full">{action}</div>}
    </div>
  )
}

// ---------- Stat card (with optional sparkline) ----------
export function StatCard({ label, value, sub, icon, tint = 'bg-brand-50 text-brand-600', spark }: {
  label: string; value: string; sub?: string; icon?: ReactNode; tint?: string; spark?: number[]
}) {
  const gid = 'spark-' + label.replace(/[^a-zA-Z0-9]+/g, '-')
  return (
    <Card className="p-3 sm:p-5 overflow-hidden">
      <div className="flex items-start justify-between gap-2">
        <p className="text-[13px] font-medium text-ink-500">{label}</p>
        {icon && <div className={`w-8 h-8 sm:w-10 sm:h-10 rounded-xl flex items-center justify-center shrink-0 ${tint}`}>{icon}</div>}
      </div>
      <p className="break-words text-xl leading-7 font-bold tracking-tight text-ink-900 mt-1 sm:text-[23px] sm:leading-8">{value}</p>
      {sub && <p className="text-xs text-ink-500 mt-0.5">{sub}</p>}
      {spark && spark.length > 1 && (
        <div className="h-10 mt-2.5 -mb-1">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={spark.map((v, i) => ({ i, v }))} margin={{ top: 2, bottom: 0, left: 0, right: 0 }}>
              <defs>
                <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#239a60" stopOpacity={0.3} />
                  <stop offset="100%" stopColor="#239a60" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <Area type="monotone" dataKey="v" stroke="#075e39" strokeWidth={1.5} fill={`url(#${gid})`} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </Card>
  )
}
