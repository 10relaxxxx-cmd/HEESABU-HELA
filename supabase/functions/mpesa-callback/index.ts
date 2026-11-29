// Supabase Edge Function: mpesa-callback
// Accepts only callbacks carrying the configured shared secret. Successful
// payment and subscription changes are committed by one service-role RPC.

import { createClient } from 'jsr:@supabase/supabase-js@2'

function response(status: number, body = '{}') {
  return new Response(body, { status, headers: { 'Content-Type': 'application/json' } })
}

function secretMatches(expected: string, provided: string | null) {
  if (provided === null) return false
  const expectedBytes = new TextEncoder().encode(expected)
  const providedBytes = new TextEncoder().encode(provided)
  if (expectedBytes.length !== providedBytes.length) return false
  let difference = 0
  for (let index = 0; index < expectedBytes.length; index += 1) {
    difference |= expectedBytes[index] ^ providedBytes[index]
  }
  return difference === 0
}

function darajaBase() {
  return Deno.env.get('DARAJA_ENV') === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke'
}

async function verifyDarajaPayment(checkoutRequestId: string) {
  const consumerKey = Deno.env.get('DARAJA_CONSUMER_KEY')
  const consumerSecret = Deno.env.get('DARAJA_CONSUMER_SECRET')
  const shortCode = Deno.env.get('DARAJA_SHORT_CODE')
  const passkey = Deno.env.get('DARAJA_PASSKEY')
  if (!consumerKey || !consumerSecret || !shortCode || !passkey) {
    throw new Error('Daraja verification credentials are not configured')
  }

  const tokenRes = await fetch(`${darajaBase()}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${btoa(`${consumerKey}:${consumerSecret}`)}` },
  })
  if (!tokenRes.ok) throw new Error(`Daraja OAuth failed (${tokenRes.status})`)
  const token = await tokenRes.json()
  if (!token.access_token) throw new Error('Daraja authentication failed')

  const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14)
  const password = btoa(shortCode + passkey + timestamp)
  const queryRes = await fetch(`${darajaBase()}/mpesa/stkpushquery/v1/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      BusinessShortCode: shortCode,
      Password: password,
      Timestamp: timestamp,
      CheckoutRequestID: checkoutRequestId,
    }),
  })
  if (!queryRes.ok) throw new Error(`Daraja STK query failed (${queryRes.status})`)
  const query = await queryRes.json()
  return query.ResponseCode === '0' && Number(query.ResultCode) === 0
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return response(405)

  const callbackSecret = Deno.env.get('DARAJA_CALLBACK_SECRET')
  if (!callbackSecret || callbackSecret.length < 32) {
    console.error('DARAJA_CALLBACK_SECRET is missing or too short')
    return response(503)
  }
  const suppliedSecret = new URL(req.url).searchParams.get('secret')
  if (!secretMatches(callbackSecret, suppliedSecret)) return response(401)

  try {
    const body = await req.json()
    const callback = body?.Body?.stkCallback
    if (!callback || typeof callback !== 'object' || Array.isArray(callback)) return response(400)

    const checkoutId = typeof callback.CheckoutRequestID === 'string'
      ? callback.CheckoutRequestID.trim()
      : ''
    const validResultCode = typeof callback.ResultCode === 'number' ||
      (typeof callback.ResultCode === 'string' && /^-?\d+$/.test(callback.ResultCode.trim()))
    const resultCode = Number(callback.ResultCode)
    if (!checkoutId || !validResultCode || !Number.isSafeInteger(resultCode)) {
      return response(400)
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !serviceKey) {
      console.error('Supabase service configuration is incomplete')
      return response(503)
    }
    const admin = createClient(supabaseUrl, serviceKey)

    const { data: payment, error: paymentError } = await admin.from('payment_transactions')
      .select('*').eq('mpesa_checkout_request_id', checkoutId).maybeSingle()
    if (paymentError) {
      console.error('Could not load callback payment', paymentError.message)
      return response(503)
    }
    if (!payment) return response(503)

    if (payment.status === 'completed' || payment.status === 'failed') return response(200)
    const merchantRequestId = typeof callback.MerchantRequestID === 'string'
      ? callback.MerchantRequestID.trim()
      : ''
    if (!merchantRequestId || !payment.mpesa_merchant_request_id ||
      payment.mpesa_merchant_request_id !== merchantRequestId) {
      return response(400)
    }

    if (resultCode !== 0) {
      const { error } = await admin.from('payment_transactions')
        .update({ status: 'failed', raw_callback: body })
        .eq('id', payment.id).in('status', ['pending', 'processing'])
      if (error) {
        console.error('Could not record failed payment callback', error.message)
        return response(503)
      }
      return response(200)
    }

    const items = callback.CallbackMetadata?.Item
    if (!Array.isArray(items)) return response(400)
    const amountValue = items.find((item: { Name?: string }) => item?.Name === 'Amount')?.Value
    const receiptValue = items.find((item: { Name?: string }) => item?.Name === 'MpesaReceiptNumber')?.Value
    const validAmount = typeof amountValue === 'number' ||
      (typeof amountValue === 'string' && amountValue.trim() !== '')
    const paidAmount = Number(amountValue)
    const receipt = typeof receiptValue === 'string' ? receiptValue.trim() : ''
    if (!validAmount || !Number.isSafeInteger(paidAmount) || paidAmount <= 0 || !receipt) return response(400)

    if (!await verifyDarajaPayment(checkoutId)) return response(503)

    const { data: completed, error: completionError } = await admin.rpc('complete_mpesa_payment', {
      p_checkout_request_id: checkoutId,
      p_amount_kes: paidAmount,
      p_receipt: receipt,
      p_raw_callback: body,
    })
    if (completionError) {
      console.error('Atomic payment completion failed', completionError.message)
      return response(503)
    }
    if (!completed) {
      // The database function records a verified amount mismatch as failed.
      return response(200)
    }
    return response(200)
  } catch (error) {
    console.error('Invalid or unprocessable M-Pesa callback', error)
    return response(503)
  }
})
