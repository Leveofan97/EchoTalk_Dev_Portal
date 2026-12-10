import { useAuthStore } from '@/stores/auth'
import { createHttpClient } from './httpClient'
import { createSessionHttpFence } from '@/utils/sessionLifecycle'
import type { ApiRequestOptions, ApiResponse } from './httpClient'

export type { ApiAuth, ApiRequestOptions, ApiResponse } from './httpClient'

const protocol = import.meta.env.VITE_HTTP_PROTOCOL || 'https'
const domain = import.meta.env.VITE_API_DOMAIN || 'jiechotalk.ru'
// An explicitly empty port means the standard HTTP(S) port.
const port = import.meta.env.VITE_API_PORT ?? '8443'
const apiDomainUrl = `${protocol}://${domain}${port ? `:${port}` : ''}`

const transport = createHttpClient({
  baseUrl: apiDomainUrl,
  getUserToken: () => useAuthStore().session?.token,
})

export const makeApiRequest = <T = unknown, M = Record<string, unknown>>(
  endpoint: string, options: ApiRequestOptions = {},
): Promise<ApiResponse<T, M>> => {
  // Public and bot-token requests need no Pinia session context.
  if (options.auth && options.auth.mode !== 'user') return transport<T, M>(endpoint, options)
  const auth = useAuthStore()
  const fenced = createSessionHttpFence({
    snapshot: () => ({ epoch: auth.sessionEpoch, token: auth.token }),
    reject: auth.invalidateSession,
  })
  return fenced<T, M>((requestOptions) => transport<T, M>(endpoint, requestOptions), options)
}

export const api = {
  get: <T, M = Record<string, unknown>>(endpoint: string, options?: Omit<ApiRequestOptions, 'method'>) =>
    makeApiRequest<T, M>(endpoint, { ...options, method: 'GET' }),

  post: <T>(endpoint: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>) =>
    makeApiRequest<T>(endpoint, { ...options, method: 'POST', body }),

  put: <T>(endpoint: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>) =>
    makeApiRequest<T>(endpoint, { ...options, method: 'PUT', body }),

  delete: <T>(endpoint: string, options?: Omit<ApiRequestOptions, 'method'>) =>
    makeApiRequest<T>(endpoint, { ...options, method: 'DELETE' }),
}
