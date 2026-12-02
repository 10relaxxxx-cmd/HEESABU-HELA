
import { getAccessToken } from '@/lib/auth'

// Local development defaults to /api.
// Production can use VITE_API_URL, e.g. https://api.kinyua.co.ke/api.
const API_BASE_URL = (import.meta.env.VITE_API_URL || '/api').replace(/\/+$/, '')

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await getAccessToken()

  const headers = new Headers(init?.headers)
  headers.set('Content-Type', 'application/json')

  if (token) headers.set('Authorization', `Bearer ${token}`)

  const normalizedPath = path.startsWith('/') ? path : `/${path}`

  const res = await fetch(`${API_BASE_URL}${normalizedPath}`, {
    ...init,
    headers,
    credentials: 'include',
  })

  const data = await res.json().catch(() => ({}))

  if (!res.ok) {
    const body = data as { error?: string; code?: string }
    if (res.status === 403 && body.code?.startsWith('SUBSCRIPTION_') &&
        (window.location.pathname === '/app' || window.location.pathname.startsWith('/app/')) &&
        window.location.pathname !== '/app/subscription' &&
        window.location.pathname !== '/app/support') {
      window.location.assign('/app/subscription')
    }
    throw new Error(
      body.error ?? `Request failed (${res.status})`
    )
  }

  return data as T
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body ?? {}) }),
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
}
