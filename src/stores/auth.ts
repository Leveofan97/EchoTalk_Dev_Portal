import { ref, computed, reactive, toRefs, onScopeDispose } from 'vue'
import { defineStore } from 'pinia'
import { makeApiRequest } from '@/api/http'
import type { Session, LoginResponse, LoginCredentials } from '@/types/auth'
import { createPasswordLoginFlow } from '@/utils/passwordLoginFlow'
import type { PasswordLoginState } from '@/utils/passwordLoginFlow'
import { createSessionLifecycle, SESSION_KEY, type EndReason } from '@/utils/sessionLifecycle'

const PENDING_2FA_KEY = 'dev-portal-pending-2fa'
function purgeLegacyChallenge() {
  try { localStorage.removeItem(PENDING_2FA_KEY) } catch { /* unavailable */ }
  try { sessionStorage.removeItem(PENDING_2FA_KEY) } catch { /* unavailable */ }
}

export const useAuthStore = defineStore('auth', () => {
  const session = ref<Session | null>(null)
  const sessionEpoch = ref(0)
  const sessionEndReason = ref<EndReason | null>(null)
  const loginState = reactive<PasswordLoginState>({ pending2FA: null, isLoading: false, error: null })
  const { pending2FA, isLoading, error } = toRefs(loginState)
  const isAuthenticated = computed(() => !!session.value?.token && !!session.value?.user)
  const user = computed(() => session.value?.user || null)
  const token = computed(() => session.value?.token || null)

  const lifecycle = createSessionLifecycle({
    getSession: () => session.value,
    setSession: (next) => { session.value = next },
    boundary: (reason) => {
      sessionEndReason.value = reason
      sessionEpoch.value++
      if (reason) cancel2FA()
    },
    storage: (mode) => mode === 'persistent' ? localStorage : sessionStorage,
    refresh: (oldToken) => makeApiRequest<LoginResponse>('/refresh', {
      method: 'POST', auth: { mode: 'user', token: oldToken },
    }),
    revoke: (previous) => {
      const currentToken = previous.token
      return makeApiRequest('/logout', {
        method: 'POST', auth: { mode: 'user', token: currentToken },
        body: { session_id: previous.sessionId },
      })
    },
  })
  const initAuth = () => {
    purgeLegacyChallenge()
    // Legacy cross-tab redirects are not safe to resume under a different account.
    try { localStorage.removeItem('redirect_after_login') } catch { /* unavailable */ }
    return lifecycle.init()
  }
  const loginFlow = createPasswordLoginFlow(
    loginState,
    (body) => makeApiRequest<LoginResponse>('/login', {
      method: 'POST', auth: { mode: 'none' }, body,
    }),
    lifecycle.commit,
  )
  const login = (credentials: LoginCredentials): ReturnType<typeof loginFlow.login> => {
    if (loginState.isLoading || !lifecycle.beginLogin()) return Promise.resolve({ cancelled: true as const })
    return loginFlow.login(credentials)
  }
  const { complete2FA } = loginFlow
  const cancel2FA = () => { loginFlow.cancel(); purgeLegacyChallenge() }
  const invalidateSession = (epoch: number, rejectedToken: string) => lifecycle.reject(epoch, rejectedToken)
  const logout = async () => {
    cancel2FA()
    return lifecycle.logout()
  }
  const onStorage = (event: StorageEvent) => {
    try {
      if (event.storageArea === localStorage && (event.key === SESSION_KEY || event.key === null)) lifecycle.storageChanged()
    } catch { /* storage unavailable */ }
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage)
    onScopeDispose(() => window.removeEventListener('storage', onStorage))
  }
  const clearError = () => { error.value = null }
  return { session, sessionEpoch, sessionEndReason, pending2FA, isLoading, error, isAuthenticated,
    user, token, initAuth, login, complete2FA, cancel2FA, invalidateSession, logout, clearError }
})
