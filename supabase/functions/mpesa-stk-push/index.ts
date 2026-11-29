// Supabase Edge Function: mpesa-stk-push
// Initiates a Daraja STK Push for a subscription payment.
//
// Deploy:  supabase functions deploy mpesa-stk-push
// Secrets (supabase secrets set ...):
//   DARAJA_CONSUMER_KEY, DARAJA_CONSUMER_SECRET,
//   DARAJA_SHORT_CODE, DARAJA_PASSKEY, DARAJA_CALLBACK_URL,
//   DARAJA_CALLBACK_SECRET
//
// Security: uses the service-role key server-side only. Creates an idempotent
// pending payment_transactions row BEFORE calling Daraja. The subscription is
// NEVER activated here — only the mpesa-callback function activates it after
// verifying Safaricom's callback.

import { createClient } from 'jsr:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
}

function darajaBase() {
  return Deno.env.get('DARAJA_ENV') === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke'
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })

  try {
    // --- Authenticate the caller ---
    const authHeader = req.headers.get('Authorization')
    if (!authHeader) return json({ error: 'Missing authorization header' }, 401)

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    })
    const { data: { user }, error: authErr } = await userClient.auth.getUser()
    if (authErr || !user) return json({ error: 'Not authenticated' }, 401)

    const { business_id, plan_id, phone_number } = await req.json()
    if (!business_id || !plan_id || !phone_number) {
      return json({ error: 'business_id, plan_id and phone_number are required' }, 400)
    }

    const admin = createClient(supabaseUrl, serviceKey)

    // --- Verify membership (owner/admin only) ---
    const { data: member } = await admin.from('business_members')
      .select('role').eq('business_id', business_id).eq('user_id', user.id).eq('status', 'active').maybeSingle()
    if (!member || !['owner', 'admin'].includes(member.role)) {
      return json({ error: 'Only business owners or admins can pay for subscriptions' }, 403)
    }

    // --- Load plan (price comes from the DB, never the client) ---
    const { data: plan } = await admin.from('plans').select('*').eq('id', plan_id).eq('is_active', true).single()
    if (!plan) return json({ error: 'Plan not found or inactive' }, 404)

    const { data: sub } = await admin.from('subscriptions').select('id').eq('business_id', business_id).single()
    if (!sub) return json({ error: 'No subscription found for this business' }, 404)

    const consumerKey = Deno.env.get('DARAJA_CONSUMER_KEY')
    const consumerSecret = Deno.env.get('DARAJA_CONSUMER_SECRET')
    const shortCode = Deno.env.get('DARAJA_SHORT_CODE')
    const passkey = Deno.env.get('DARAJA_PASSKEY')
    const callbackUrlSetting = Deno.env.get('DARAJA_CALLBACK_URL')
    const callbackSecret = Deno.env.get('DARAJA_CALLBACK_SECRET')
    if (!consumerKey || !consumerSecret || !shortCode || !passkey ||
      !callbackUrlSetting || !callbackSecret || callbackSecret.length < 32) {
      return json({ error: 'M-Pesa or callback verification is not configured' }, 503)
    }
    const callbackUrl = new URL(callbackUrlSetting)
    if (callbackUrl.protocol !== 'https:') {
      return json({ error: 'M-Pesa callback URL must use HTTPS' }, 503)
    }
    callbackUrl.searchParams.set('secret', callbackSecret)

    // --- Idempotency: reuse a pending payment created in the last 10 minutes ---
    const idempotencyKey = `${business_id}:${plan_id}:${phone_number}:${Math.floor(Date.now() / 600000)}`
    const { data: existing } = await admin.from('payment_transactions')
      .select('id, mpesa_checkout_request_id').eq('idempotency_key', idempotencyKey).in('status', ['pending', 'processing']).maybeSingle()
    if (existing) {
      return json({
        success: true,
        payment_id: existing.id,
        checkout_request_id: existing.mpesa_checkout_request_id,
        deduplicated: true,
      })
    }

    const { data: payment, error: payErr } = await admin.from('payment_transactions').insert({
      business_id,
      subscription_id: sub.id,
      plan_id: plan.id,
      amount_kes: plan.monthly_price_kes,
      method: 'mpesa',
      status: 'pending',
      phone_number,
      idempotency_key: idempotencyKey,
    }).select().single()
    if (payErr) return json({ error: payErr.message }, 500)

    // --- Daraja STK Push ---
    const tokenRes = await fetch(`${darajaBase()}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${btoa(`${consumerKey}:${consumerSecret}`)}` },
    })
    const tokenJson = await tokenRes.json()
    const accessToken = tokenJson.access_token
    if (!accessToken) return json({ error: 'Daraja authentication failed' }, 502)

    const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)
    const password = btoa(shortCode + passkey + timestamp)
    const msisdn = phone_number.replace(/^0/, '254').replace(/^\+/, '')

    const stkRes = await fetch(`${darajaBase()}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        BusinessShortCode: shortCode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: 'CustomerPayBillOnline',
        Amount: plan.monthly_price_kes,
        PartyA: msisdn,
        PartyB: shortCode,
        PhoneNumber: msisdn,
        CallBackURL: callbackUrl.toString(),
        AccountReference: payment.id,
        TransactionDesc: `HESABU HELA ${plan.name} subscription`,
      }),
    })
    const stk = await stkRes.json()

    if (stk.ResponseCode !== '0' || typeof stk.CheckoutRequestID !== 'string' ||
      !stk.CheckoutRequestID || typeof stk.MerchantRequestID !== 'string' || !stk.MerchantRequestID) {
      const { error } = await admin.from('payment_transactions').update({ status: 'failed' })
        .eq('id', payment.id).eq('status', 'pending')
      if (error) {
        console.error('Could not record rejected STK request', error.message)
        return json({ error: 'Could not record M-Pesa payment failure' }, 503)
      }
      return json({ error: stk.ResponseDescription ?? 'STK Push failed' }, 502)
    }

    const { data: updatedPayment, error: updateError } = await admin.from('payment_transactions').update({
      mpesa_checkout_request_id: stk.CheckoutRequestID,
      mpesa_merchant_request_id: stk.MerchantRequestID,
      status: 'processing',
    }).eq('id', payment.id).eq('status', 'pending').select('id').maybeSingle()
    if (updateError || !updatedPayment) {
      console.error('Could not save STK identifiers', updateError?.message ?? 'Payment is no longer pending')
      return json({ error: 'Could not save M-Pesa payment request' }, 503)
    }

    return json({ success: true, payment_id: payment.id, checkout_request_id: stk.CheckoutRequestID })
  } catch (err) {
    console.error(err)
    return json({ error: 'Internal server error' }, 500)
  }
})
