// Disabled legacy endpoint. Active M-Pesa callbacks are handled by Express.
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
}

Deno.serve((req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers })
  return new Response(
    JSON.stringify({ error: 'This legacy Supabase callback is disabled. Use the Express API.' }),
    { status: 410, headers },
  )
})
