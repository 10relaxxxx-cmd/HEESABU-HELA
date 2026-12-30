import https from 'node:https'

// Avoid Undici's WASM HTTP parser on memory-constrained CloudLinux hosts.
// These fixed providers use JSON POSTs; redirects are intentionally not followed.
const hosts = new Set(['api.groq.com', 'api.resend.com'])
const MAX_BODY = 2 * 1024 * 1024

export function createProviderFetch({ request = https.request, fallback = globalThis.fetch } = {}) {
  return async function providerFetch(input, options = {}) {
    const url = new URL(input)
    if (!hosts.has(url.hostname)) return fallback(input, options)
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
      throw new TypeError('Invalid provider HTTPS endpoint.')
    }
    if (options.signal?.aborted) throw options.signal.reason
    return new Promise((resolve, reject) => {
      let req
      let settled = false
      const finish = (error, result) => {
        if (settled) return
        settled = true
        options.signal?.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else resolve(result)
      }
      const onAbort = () => {
        const error = options.signal.reason || new Error('Provider request aborted.')
        finish(error)
        req?.destroy(error)
      }
      const headers = { ...options.headers }
      if (typeof options.body === 'string') headers['Content-Length'] = Buffer.byteLength(options.body)
      try {
        req = request(url, { method: options.method || 'GET', headers, rejectUnauthorized: true }, (res) => {
          let bytes = 0
          const chunks = []
          res.on('error', (error) => finish(error))
          res.on('aborted', () => finish(new Error('Provider response interrupted.')))
          res.on('data', (chunk) => {
            bytes += chunk.length
            if (bytes > MAX_BODY) {
              const error = new Error('Provider response exceeded size limit.')
              finish(error)
              res.destroy(error)
              return
            }
            chunks.push(chunk)
          })
          res.on('end', () => {
            if (res.statusCode >= 300 && res.statusCode < 400) {
              finish(new Error('Provider redirect refused.'))
              return
            }
            const body = Buffer.concat(chunks).toString('utf8')
            finish(null, { ok: res.statusCode >= 200 && res.statusCode < 300,
              status: res.statusCode, json: async () => JSON.parse(body) })
          })
        })
        req.on('error', (error) => finish(error))
        options.signal?.addEventListener('abort', onAbort, { once: true })
        if (options.signal?.aborted) return onAbort()
        req.end(options.body)
      } catch (error) {
        finish(error)
        req?.destroy()
      }
    })
  }
}
export const providerFetch = createProviderFetch()
