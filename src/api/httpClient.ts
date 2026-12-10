/** Transport contract, independent of Vue/Pinia. Does not mutate authentication state. */
export type ApiAuth =
  | { mode: 'none' }
  | { mode: 'user'; token?: string }
  | { mode: 'bot'; token: string }

type JsonObject = Record<string, unknown>

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH'
  headers?: Record<string, string>
  body?: unknown
  timeout?: number
  auth?: ApiAuth
}

export interface ApiResponse<T = unknown, M = JsonObject> {
  data?: T
  meta?: M
  error?: string
  status: number
  code?: string
  details?: JsonObject
  traceId?: string
  retryAfterSec?: number
  requires2FA?: boolean
  userId?: string
  message?: string
}

interface HttpClientConfig {
  baseUrl: string
  getUserToken: () => string | null | undefined
  fetcher?: typeof fetch
}

const asObject = (value: unknown): JsonObject | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, 1000) : undefined

const seconds = (value: unknown): number | undefined => {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined
}

const retryAfter = (headers: Headers, body?: JsonObject, details?: JsonObject) => {
  const header = headers.get('Retry-After')
  if (header) {
    const delta = seconds(header)
    if (delta !== undefined) return delta
    // HTTP-date (not arbitrary numeric or locale-specific strings).
    if (/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), /i.test(header)) {
      const date = Date.parse(header)
      if (Number.isFinite(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000))
    }
  }
  return (
    seconds(body?.retry_after_sec) ??
    seconds(body?.retry_after_seconds) ??
    seconds(details?.retry_after_sec) ??
    seconds(details?.retry_after_seconds)
  )
}

const normalizeError = (response: Response, body: unknown): ApiResponse<never, never> => {
  const root = asObject(body)
  const nested = asObject(root?.error)
  const details = asObject(nested?.details) ?? asObject(root?.details)
  const code = text(nested?.code) ?? text(root?.code)
  const traceId =
    text(nested?.trace_id) ?? text(root?.trace_id) ?? text(response.headers.get('X-Request-ID'))
  const hint = retryAfter(response.headers, root, details)
  const message =
    response.status >= 500
      ? `Сервер временно недоступен (HTTP ${response.status})`
      : (text(nested?.message) ??
        text(root?.error) ??
        text(root?.message) ??
        `HTTP error! status: ${response.status}`)

  return {
    status: response.status,
    error: message,
    ...(code ? { code } : {}),
    ...(details ? { details } : {}),
    ...(traceId ? { traceId } : {}),
    ...(hint !== undefined ? { retryAfterSec: hint } : {}),
  }
}

const invalidResponse = (response: Response): ApiResponse<never, never> => {
  const traceId = text(response.headers.get('X-Request-ID'))
  return {
    status: response.status,
    code: 'invalid_response',
    error: 'Сервер вернул некорректный ответ',
    ...(traceId ? { traceId } : {}),
  }
}

export const createHttpClient = ({ baseUrl, getUserToken, fetcher = fetch }: HttpClientConfig) => {
  return async <T = unknown, M = JsonObject>(
    endpoint: string,
    options: ApiRequestOptions = {},
  ): Promise<ApiResponse<T, M>> => {
    const { method = 'GET', headers = {}, body, timeout = 15000, auth = { mode: 'user' } } = options
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeout)

    try {
      // Only paths on the configured API origin. Never forward a token on redirects.
      if (
        !endpoint.startsWith('/') ||
        endpoint.startsWith('//') ||
        endpoint.includes('\\') ||
        [...endpoint].some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127)
      ) {
        return { status: 0, code: 'invalid_endpoint', error: 'Некорректный путь API' }
      }
      const base = new URL(baseUrl)
      if (
        !['http:', 'https:'].includes(base.protocol) ||
        (base.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) ||
        base.username || base.password || base.search || base.hash || base.pathname !== '/'
      ) {
        return { status: 0, code: 'invalid_api_config', error: 'Некорректная конфигурация API' }
      }
      const url = new URL(endpoint, base)
      if (url.origin !== base.origin || url.username || url.password || url.hash) {
        return { status: 0, code: 'invalid_endpoint', error: 'Некорректный путь API' }
      }

      const finalHeaders = new Headers(headers)
      // Authorization has a single owner: auth mode, never a caller header.
      if (finalHeaders.has('Authorization')) {
        return { status: 0, code: 'invalid_auth_header', error: 'Используйте явный режим авторизации API' }
      }
      if (auth.mode !== 'none') {
        const token = auth.mode === 'user' ? auth.token ?? getUserToken() : auth.token
        if (!token?.trim()) {
          return { status: 401, code: 'authentication_required', error: 'Требуется авторизация' }
        }
        finalHeaders.set('Authorization', auth.mode === 'bot' ? `Bearer ${token}` : token)
      }
      finalHeaders.set('Accept', 'application/json')
      const hasBody = body !== undefined && body !== null
      const isFormData = typeof FormData !== 'undefined' && body instanceof FormData
      if (isFormData) {
        finalHeaders.delete('Content-Type') // Browser must generate the multipart boundary.
      } else if (hasBody) {
        finalHeaders.set('Content-Type', 'application/json')
      }

      const response = await fetcher(url.toString(), {
        method,
        headers: finalHeaders,
        body: hasBody ? (isFormData ? body : JSON.stringify(body)) : null,
        signal: controller.signal,
        credentials: 'omit', // Current backend authenticates by Authorization, not cookies.
        cache: 'no-store', // Do not reuse protected snapshots after authorization changes.
        redirect: 'error',
      })
      if (controller.signal.aborted) throw new Error('timeout')
      if (response.status === 204) return { status: 204 }

      let parsed: unknown
      try {
        parsed = await response.json()
      } catch (error: unknown) {
        if (controller.signal.aborted) throw error
        if (!(error instanceof SyntaxError)) throw error
        return response.ok ? invalidResponse(response) : normalizeError(response, undefined)
      }
      if (controller.signal.aborted) throw new Error('timeout')

      const root = asObject(parsed)
      if (!response.ok) {
        const result = normalizeError(response, parsed)
        // Login's 401 challenge is not a revoked session. Keep its existing UI contract.
        if (
          endpoint === '/login' &&
          method === 'POST' &&
          auth.mode === 'none' &&
          response.status === 401 &&
          root?.requires2FA === true
        ) {
          const id = root.userId
          const validId =
            (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) ||
            (typeof id === 'string' && /^[1-9]\d*$/.test(id))
          if (validId) {
            return { ...result, requires2FA: true, userId: String(id) }
          }
        }
        return result
      }

      const traceId = text(response.headers.get('X-Request-ID'))
      const common = { status: response.status, ...(traceId ? { traceId } : {}) }
      if (Array.isArray(parsed)) return { ...common, data: parsed as T }
      if (!root) return invalidResponse(response)
      if (Object.prototype.hasOwnProperty.call(root, 'data')) {
        const meta = asObject(root.meta)
        return { ...common, data: root.data as T, ...(meta ? { meta: meta as M } : {}) }
      }
      // Preserve the old numeric-key/status list envelope for legacy consumers.
      const numericKeys = Object.keys(root).filter((key) => /^(0|[1-9]\d*)$/.test(key))
      if (numericKeys.length && Object.prototype.hasOwnProperty.call(root, 'status')) {
        return {
          ...common,
          data: numericKeys.sort((a, b) => Number(a) - Number(b)).map((key) => root[key]) as T,
        }
      }
      return { ...common, data: root as T }
    } catch {
      // Never log raw fetch errors, URLs, response bodies, or request credentials.
      return controller.signal.aborted
        ? { status: 0, code: 'timeout', error: 'timeout' }
        : { status: 0, code: 'network_error', error: 'Ошибка сети. Сервер не отвечает' }
    } finally {
      // Covers headers AND body consumption, including malformed JSON and early returns.
      clearTimeout(timeoutId)
    }
  }
}
