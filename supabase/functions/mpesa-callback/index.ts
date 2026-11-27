// Supabase Edge Function: mpesa-callback
// Receives Daraja STK Push callbacks and activates subscriptions.
//
// Deploy:  supabase functions deploy mpesa-callback --no-verify-jwt
// Set DARAJA_CALLBACK_URL to:
//   https://<project-ref>.supabase.co/functions/v1/mpesa-callback
//
// Security: this endpoint is public (Safaricom calls it), so the callback is
// validated by matching the CheckoutRequestID + amount against the pending
// payment_transactions row created by mpesa-stk-push. Activation happens here
// and ONLY here — idempotent via the payment row status.

import { createClient } from 'jsr:@supabase/supabase-js@2'

Deno.serve(async (req) => {
  try {
    const body = await req.json()
    const callback = body?.Body?.stkCallback
    if (!callback) return new Response('{}', { status: 200 })

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const admin = createClient(supabaseUrl, serviceKey)

    const checkoutId = callback.CheckoutRequestID
    const resultCode = callback.ResultCode
    const metadata = callback.CallbackMetadata?.Item ?? []

    const meta = Object.fromEntries(metadata.map((i: { Key: string; Value: unknown }) => [i.Key, i.Value]))

    const { data: payment } = await admin.from('payment_transactions')
      .select('*').eq('mpesa_checkout_request_id', checkoutId).maybeSingle()

    if (!payment) {
      console.warn('Callback for unknown checkout:', checkoutId)
      return new Response('{}', { status: 200 })
    }

    // Idempotency: already processed.
    if (payment.status === 'completed' || payment.status === 'failed') {
      return new Response('{}', { status: 200 })
    }

    if (resultCode === 0) {
      // Validate amount matches what we charged.
      const paidAmount = Number(meta.Amount ?? 0)
      if (paidAmount !== Number(payment.amount_kes)) {
        console.error('Amount mismatch', { paidAmount, expected: payment.amount_kes })
        await admin.from('payment_transactions').update({ status: 'failed', raw_callback: body }).eq('id', payment.id)
        return new Response('{}', { status: 200 })
      }

      await admin.from('payment_transactions').update({
        status: 'completed',
        mpesa_receipt_number: meta.MpesaReceiptNumber ?? null,
        raw_callback: body,
      }).eq('id', payment.id)

      // Activate / renew the subscription for one billing period.
      const now = new Date()
      const periodEnd = new Date(now)
      periodEnd.setMonth(periodEnd.getMonth() + 1)

      await admin.from('subscriptions').update({
        plan_id: payment.plan_id,
        status: 'active',
        current_period_start: now.toISOString(),
        current_period_end: periodEnd.toISOString(),
      }).eq('id', payment.subscription_id)

      // Notify business owners.
      const { data: owners } = await admin.from('business_members')
        .select('user_id').eq('business_id', payment.business_id).eq('role', 'owner').eq('status', 'active')
      for (const o of owners ?? []) {
        await admin.from('notifications').insert({
          business_id: payment.business_id,
          user_id: o.user_id,
          type: 'payment_confirmation',
          title: 'Subscription payment confirmed',
          message: `M-Pesa receipt ${meta.MpesaReceiptNumber ?? ''} — your subscription is active until ${periodEnd.toLocaleDateString('en-KE')}.`,
        })
      }
    } else {
      await admin.from('payment_transactions').update({
        status: 'failed',
        raw_callback: body,
      }).eq('id', payment.id)
    }

    return new Response('{}', { status: 200 })
  } catch (err) {
    console.error(err)
    return new Response('{}', { status: 200 })
  }
})
