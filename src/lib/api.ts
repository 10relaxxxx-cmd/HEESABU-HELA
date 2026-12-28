
import { getAccessToken } from '@/lib/auth'

const API_BASE_URL = '/api'

type ApiErrorBody = {
  error?: unknown
  code?: unknown
  email?: unknown
  retryAfterSeconds?: unknown
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string | null
  readonly email: string | null
  readonly retryAfterSeconds: number | null

  constructor(message: string, status: number, body: ApiErrorBody) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = typeof body.code === 'string' ? body.code : null
    this.email = typeof body.email === 'string' ? body.email : null
    this.retryAfterSeconds = typeof body.retryAfterSeconds === 'number'
      && Number.isFinite(body.retryAfterSeconds)
      ? Math.max(0, Math.ceil(body.retryAfterSeconds))
      : null
  }
}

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
    const body = data && typeof data === 'object' ? data as ApiErrorBody : {}
    const code = typeof body.code === 'string' ? body.code : undefined
    if (res.status === 403 && code?.startsWith('SUBSCRIPTION_') &&
        (window.location.pathname === '/app' || window.location.pathname.startsWith('/app/')) &&
        window.location.pathname !== '/app/subscription' &&
        window.location.pathname !== '/app/support') {
      window.location.assign('/app/subscription')
    }
    throw new ApiError(
      typeof body.error === 'string' ? body.error : `Request failed (${res.status})`,
      res.status,
      { ...body, code },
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
