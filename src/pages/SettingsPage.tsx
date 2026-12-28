import { useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Loader2, Save } from 'lucide-react'
import { Card, CardHeader, PageHeader, Button, Input, Select, Field, Textarea } from '@/components/ui'
import { api } from '@/lib/api'
import { useAppStore } from '@/store/appStore'
import { useToast } from '@/components/Toast'

export function SettingsPage() {
  const business = useAppStore((s) => s.business)
  const profile = useAppStore((s) => s.profile)
  const toast = useToast()
  const [searchParams, setSearchParams] = useSearchParams()

  const [bizForm, setBizForm] = useState({
    name: business?.name ?? '',
    phone: business?.phone ?? '',
    email: business?.email ?? '',
    location: business?.location ?? '',
    currency: business?.currency ?? 'KES',
    tax_pin: business?.tax_pin ?? '',
    receipt_footer: business?.receipt_footer ?? 'Thank you for shopping with us!',
    allow_negative_stock: business?.allow_negative_stock ?? false,
  })
  const [profileForm, setProfileForm] = useState({ full_name: profile?.full_name ?? '', phone: profile?.phone ?? '' })
  const [saving, setSaving] = useState(false)
  const [linkingGoogle, setLinkingGoogle] = useState(false)

  useEffect(() => {
    const result = searchParams.get('google')
    if (!result) return
    if (result === 'linked') toast('success', 'Google account linked.')
    else if (result === 'cancelled') toast('error', 'Google account linking was cancelled.')
    else toast('error', 'Google account linking could not be completed.')

    const cleanParams = new URLSearchParams(searchParams)
    cleanParams.delete('google')
    setSearchParams(cleanParams, { replace: true })
  }, [searchParams, setSearchParams, toast])

  async function saveBusiness(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    try {
      await api.put('/settings/business', bizForm)
      toast('success', 'Business settings saved.')
    } catch (err) { toast('error', err instanceof Error ? err.message : 'Could not save.') }
    finally { setSaving(false) }
  }

  async function saveProfile(e: FormEvent) {
    e.preventDefault()
    try {
      await api.put('/settings/profile', profileForm)
      toast('success', 'Profile saved.')
    } catch (err) { toast('error', err instanceof Error ? err.message : 'Could not save.') }
  }

  async function linkGoogleAccount() {
    setLinkingGoogle(true)
    try {
      const { authorizationUrl } = await api.post<{ authorizationUrl: string }>('/auth/google/link/start')
      const googleUrl = new URL(authorizationUrl)
      if (googleUrl.origin !== 'https://accounts.google.com') throw new Error('Invalid Google authorization endpoint.')
      window.location.assign(googleUrl.toString())
    } catch {
      setLinkingGoogle(false)
      toast('error', 'Google account linking is unavailable. Try again later.')
    }
  }

  return (
    <div>
      <PageHeader title="Settings" subtitle="Business profile, tax, receipts and inventory preferences." />

      <div className="grid min-w-0 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader title="Business profile" />
          <form onSubmit={saveBusiness} className="p-5 space-y-4">
            <Field label="Business name"><Input required value={bizForm.name} onChange={(e) => setBizForm({ ...bizForm, name: e.target.value })} /></Field>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Phone"><Input value={bizForm.phone} onChange={(e) => setBizForm({ ...bizForm, phone: e.target.value })} /></Field>
              <Field label="Email"><Input type="email" value={bizForm.email} onChange={(e) => setBizForm({ ...bizForm, email: e.target.value })} /></Field>
            </div>
            <Field label="Physical location"><Input value={bizForm.location} onChange={(e) => setBizForm({ ...bizForm, location: e.target.value })} /></Field>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Currency">
                <Select value={bizForm.currency} onChange={(e) => setBizForm({ ...bizForm, currency: e.target.value })}>
                  <option value="KES">KES — Kenyan Shilling</option>
                  <option value="USD">USD — US Dollar</option>
                  <option value="UGX">UGX — Ugandan Shilling</option>
                  <option value="TZS">TZS — Tanzanian Shilling</option>
                </Select>
              </Field>
              <Field label="Tax PIN (KRA)"><Input value={bizForm.tax_pin} onChange={(e) => setBizForm({ ...bizForm, tax_pin: e.target.value })} placeholder="A012345678X" /></Field>
            </div>
            <Field label="Receipt footer message"><Textarea value={bizForm.receipt_footer} onChange={(e) => setBizForm({ ...bizForm, receipt_footer: e.target.value })} rows={2} /></Field>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={bizForm.allow_negative_stock} onChange={(e) => setBizForm({ ...bizForm, allow_negative_stock: e.target.checked })} className="mt-1 rounded" />
              <span>
                <strong>Allow negative stock</strong>
                <span className="block text-ink-500">When off (recommended), the system blocks sales and adjustments that would take stock below zero.</span>
              </span>
            </label>
            <Button disabled={saving}><Save size={16} /> {saving ? 'Saving…' : 'Save business settings'}</Button>
          </form>
        </Card>

        <Card>
          <CardHeader title="Your profile" />
          <form onSubmit={saveProfile} className="p-5 space-y-4">
            <Field label="Full name"><Input required value={profileForm.full_name} onChange={(e) => setProfileForm({ ...profileForm, full_name: e.target.value })} /></Field>
            <Field label="Phone"><Input value={profileForm.phone} onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })} /></Field>
            <Field label="Email"><Input value={profile?.email ?? ''} disabled /></Field>
            <Button><Save size={16} /> Save profile</Button>
          </form>
          <div className="border-t border-slate-100 p-5">
            <p className="text-sm font-semibold text-slate-800">Google sign-in</p>
            <p className="mt-1 text-xs text-slate-500">Link a verified Google identity to this signed-in account. Accounts are never linked by matching email alone.</p>
            <Button
              type="button"
              className="mt-3"
              disabled={linkingGoogle}
              onClick={linkGoogleAccount}
            >
              {linkingGoogle ? <><Loader2 size={16} className="animate-spin" /> Connecting…</> : 'Link Google account'}
            </Button>
          </div>
        </Card>
      </div>
    </div>
  )
}
