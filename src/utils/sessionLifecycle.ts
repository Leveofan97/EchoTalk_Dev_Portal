import type { LoginResponse, Session } from '../types/auth'
import type { ApiResponse, ApiRequestOptions } from '../api/httpClient'

export const SESSION_KEY = 'dev-portal-session'
export const SESSION_STORAGE_KEY = 'dev-portal-session-temp'
const NO_RESTORE_KEY = 'dev-portal-session-no-restore'
export type EndReason = 'logout' | 'expired' | 'storage_changed'
type Mode = 'persistent' | 'temporary'
type Saved = { session: Session; mode: Mode }
type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function sessionFromResponse(data: LoginResponse | undefined): Session | null {
  if (!data || typeof data.token !== 'string' || !data.token.trim() ||
    typeof data.sessionId !== 'string' || !data.sessionId.trim() ||
    !Number.isSafeInteger(data.id) || data.id <= 0) return null
  const { token, sessionId, ...user } = data
  // Keep the established profile DTO; never persist arbitrary extra response fields.
  return { token, sessionId, user: {
    id: user.id, login: user.login, email: user.email, avatarURL: user.avatarURL,
    aboutMe: user.aboutMe, status: user.status, customStatus: user.customStatus,
    locale: user.locale, timezone: user.timezone, pronouns: user.pronouns,
    emailVerified: user.emailVerified, isEnable2FA: user.isEnable2FA, isExternal: user.isExternal,
    createdAt: user.createdAt, activity: user.activity, authProviders: user.authProviders,
    badges: user.badges, accessControl: user.accessControl, telegram: user.telegram,
    unique_code: user.unique_code,
  } }
}

const sameSession = (a: Session | null | undefined, b: Session | null | undefined) =>
  !!a && !!b && a.sessionId === b.sessionId && a.user.id === b.user.id

const parse = (raw: string | null): Session | null => {
  try {
    const s = JSON.parse(raw ?? 'null') as Session | null
    return s && typeof s.token === 'string' && s.token.trim() &&
      typeof s.sessionId === 'string' && s.sessionId.trim() &&
      Number.isSafeInteger(s.user?.id) && s.user.id > 0 ? s : null
  } catch { return null }
}

export const isSessionRejected = (status: number) => status === 401 || status === 440

export function createSessionLifecycle(deps: {
  getSession: () => Session | null
  setSession: (session: Session | null) => void
  boundary: (reason: EndReason | null) => void
  storage: (mode: Mode) => StoragePort
  refresh: (token: string) => Promise<ApiResponse<LoginResponse>>
  revoke: (session: Session) => Promise<ApiResponse<unknown>>
}) {
  let generation = 0
  let mode: Mode | null = null
  let pending: Saved | null = null
  let initialized = false
  let flight: Promise<void> | null = null
  const key = (m: Mode) => m === 'persistent' ? SESSION_KEY : SESSION_STORAGE_KEY
  const read = (m: Mode) => {
    try { return deps.storage(m).getItem(key(m)) } catch { return null }
  }
  const remove = (m: Mode) => {
    try { deps.storage(m).removeItem(key(m)); return true } catch { return false }
  }
  const removeMatching = (m: Mode, s: Session) => {
    if (sameSession(parse(read(m)), s)) remove(m)
  }
  const save = (m: Mode, s: Session) => {
    try { deps.storage(m).setItem(key(m), JSON.stringify(s)); return true } catch { return false }
  }
  const suppressRestore = (suppress: boolean) => {
    try {
      const tab = deps.storage('temporary')
      if (suppress) tab.setItem(NO_RESTORE_KEY, '1')
      else tab.removeItem(NO_RESTORE_KEY)
    } catch { /* browser storage unavailable */ }
  }
  const restoreSuppressed = () => {
    try { return deps.storage('temporary').getItem(NO_RESTORE_KEY) === '1' } catch { return false }
  }
  const choose = (): Saved | null => {
    if (restoreSuppressed()) return null
    // Tab-specific login wins; never fall back to another identity after rejection.
    for (const m of ['temporary', 'persistent'] as const) {
      const raw = read(m)
      if (raw === null) continue
      const s = parse(raw)
      if (s) return { session: s, mode: m }
      remove(m)
      suppressRestore(true)
      return null
    }
    return null
  }
  const advance = (reason: EndReason | null) => {
    generation++
    if (reason) suppressRestore(true)
    pending = null
    flight = null
    initialized = true
    deps.setSession(null)
    mode = null
    deps.boundary(reason)
  }
  const clearOwned = () => {
    const s = deps.getSession() ?? pending?.session
    if (s) {
      removeMatching('persistent', s)
      removeMatching('temporary', s)
    }
    return s
  }
  const init = (): Promise<void> => {
    if (flight) return flight
    if (initialized || deps.getSession()) return Promise.resolve()
    const candidate = pending ?? choose()
    if (pending && !sameSession(parse(read(pending.mode)), pending.session)) {
      advance('storage_changed')
      return Promise.resolve()
    }
    if (!candidate) { initialized = true; return Promise.resolve() }
    pending = candidate
    const attempt = generation
    const restore = async () => {
      try {
        if (attempt !== generation) return
        const result = await deps.refresh(candidate.session.token)
        if (attempt !== generation) return
        // Another tab may have replaced/removed the remembered credential before its event arrives.
        if (!sameSession(parse(read(candidate.mode)), candidate.session)) {
          advance('storage_changed')
          return
        }
        if (isSessionRejected(result.status)) {
          clearOwned()
          advance('expired')
          return
        }
        if (result.error || result.status !== 200) return // transient: no identity fallback
        const next = sessionFromResponse(result.data)
        if (!next || !sameSession(next, candidate.session)) {
          clearOwned()
          advance('expired')
          return
        }
        generation++
        initialized = true
        pending = null
        mode = candidate.mode
        save(mode, next)
        deps.boundary(null)
        deps.setSession(next)
      } catch { /* transient; next explicit init/navigation may retry */ }
      finally {
        // A superseded flight must never clear a newer one.
        if (flight === task) flight = null
      }
    }
    // Defer start so task is assigned even if an injected request throws synchronously.
    const task = Promise.resolve().then(restore)
    flight = task
    return task
  }
  const beginLogin = () => {
    if (deps.getSession()) return false
    // Explicit login supersedes restore in this tab, without deleting another tab’s session.
    suppressRestore(true)
    advance(null)
    return true
  }
  const commit = (data: LoginResponse, remember: boolean) => {
    const next = sessionFromResponse(data)
    if (!next) throw new Error('Некорректная сессия')
    advance(null)
    mode = remember ? 'persistent' : 'temporary'
    const removed = remove(mode === 'persistent' ? 'temporary' : 'persistent')
    const saved = save(mode, next)
    // Do not allow a partially persisted account switch to restore an older identity.
    suppressRestore(!removed || !saved)
    deps.setSession(next)
  }
  const reject = (epoch: number, token: string) => {
    if (epoch !== generation || deps.getSession()?.token !== token) return false
    clearOwned()
    advance('expired')
    return true
  }
  const logout = async () => {
    const previous = clearOwned()
    advance('logout') // synchronous, before network; no late finally can clear a newer account
    if (!previous) return true
    try {
      const result = await deps.revoke(previous)
      return (!result.error && result.status >= 200 && result.status < 300) || result.status === 440
    } catch { return false }
  }
  const storageChanged = () => {
    const active = deps.getSession()
    const candidate = pending?.mode === 'persistent' ? pending.session : null
    const expected = mode === 'persistent' ? active : candidate
    if (!expected || sameSession(parse(read('persistent')), expected)) return false
    // Do not remove the other tab's replacement and never adopt its identity automatically.
    removeMatching('temporary', expected)
    advance('storage_changed')
    return true
  }
  return { init, beginLogin, commit, reject, logout, storageChanged, generation: () => generation }
}

// Only implicit current-user requests participate. Explicit refresh/logout own their lifecycle;
// anonymous 2FA and bot-token failures must not invalidate the portal account.
export function createSessionHttpFence(deps: {
  snapshot: () => { epoch: number; token: string | null }
  reject: (epoch: number, token: string) => boolean
}) {
  return async <T, M>(
    request: (options: ApiRequestOptions) => Promise<ApiResponse<T, M>>,
    options: ApiRequestOptions,
  ): Promise<ApiResponse<T, M>> => {
    if (options.auth && (options.auth.mode !== 'user' || options.auth.token !== undefined)) {
      return request(options)
    }
    const start = deps.snapshot()
    const result = await request({ ...options, auth: { mode: 'user', token: start.token ?? '' } })
    const current = deps.snapshot()
    if (start.epoch !== current.epoch || start.token !== current.token) {
      return { status: 0, code: 'stale_session', error: 'Контекст сессии изменился' }
    }
    if (start.token && isSessionRejected(result.status)) deps.reject(start.epoch, start.token)
    return result
  }
}
