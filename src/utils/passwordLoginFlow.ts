import type { ApiResponse } from '../api/httpClient'
import type { LoginCredentials, LoginResponse } from '../types/auth'

export interface Pending2FA {
  userId: string
  email: string
  remember: boolean
}

export interface PasswordLoginState {
  pending2FA: Pending2FA | null
  isLoading: boolean
  error: string | null
}

export interface PasswordLoginBody {
  email: string
  password: string
  twoFACode: string
  backup_code: string
}

interface LoginResult {
  success?: true
  requires2FA?: true
  cancelled?: true
  error?: string
}

type Credentials = Pick<LoginCredentials, 'email' | 'password' | 'remember'>

// State contains challenge metadata only. Password and codes are provided by the
// open login form, never persisted or retained by this flow between requests.
export function createPasswordLoginFlow(
  state: PasswordLoginState,
  request: (body: PasswordLoginBody) => Promise<ApiResponse<LoginResponse>>,
  commitSession: (data: LoginResponse, remember: boolean) => void,
) {
  let generation = 0

  const fail = (message: string): LoginResult => {
    state.error = message
    return { error: message }
  }

  const cancel = () => {
    generation++
    state.pending2FA = null
    state.isLoading = false
    state.error = null
  }

  const submit = async (
    body: PasswordLoginBody,
    remember: boolean,
    challenge: Pending2FA | null,
  ): Promise<LoginResult> => {
    const attempt = ++generation
    state.isLoading = true
    state.error = null

    try {
      const response = await request(body)
      if (attempt !== generation) return { cancelled: true }

      if (response.status === 401 && response.requires2FA === true) {
        if (challenge || !response.userId || !/^[1-9]\d*$/.test(response.userId)) {
          return fail('Некорректный ответ двухфакторной аутентификации. Попробуйте войти заново.')
        }
        state.pending2FA = { userId: response.userId, email: body.email, remember }
        return { requires2FA: true }
      }
      if (response.error) return fail(response.error)

      const data = response.data
      if (
        response.status !== 200 ||
        !data ||
        typeof data.token !== 'string' || !data.token.trim() ||
        typeof data.sessionId !== 'string' || !data.sessionId.trim() ||
        !Number.isSafeInteger(data.id) || data.id <= 0
      ) {
        return fail('Некорректный ответ сервера при входе')
      }
      if (challenge && String(data.id) !== challenge.userId) {
        state.pending2FA = null
        return fail('Учётная запись изменилась. Войдите заново.')
      }

      commitSession(data, remember)
      state.pending2FA = null
      return { success: true }
    } catch {
      if (attempt !== generation) return { cancelled: true }
      return fail('Произошла ошибка при входе')
    } finally {
      // A late result must not release a newer attempt's loading state.
      if (attempt === generation) state.isLoading = false
    }
  }

  const login = async (credentials: Credentials): Promise<LoginResult> => {
    if (state.isLoading) return { cancelled: true }
    state.pending2FA = null
    const email = credentials.email.trim()
    if (!email || !credentials.password) return fail('Введите email и пароль')
    return submit({ email, password: credentials.password, twoFACode: '', backup_code: '' },
      credentials.remember === true, null)
  }

  const complete2FA = async (password: string, code: string, isBackupCode = false): Promise<LoginResult> => {
    if (state.isLoading) return { cancelled: true }
    const challenge = state.pending2FA
    if (!challenge) return fail('Нет активного запроса 2FA. Войдите заново.')
    if (!password) return fail('Необходимо повторить вход с паролем')
    const value = code.trim()
    if (isBackupCode ? !value || value.length > 128 : !/^\d{6}$/.test(value)) {
      return fail(isBackupCode ? 'Введите резервный код' : 'Введите шестизначный код 2FA')
    }
    // Go Login rechecks the password on every request. userId is only a local
    // consistency check; it is not an authentication credential sent to the API.
    return submit({
      email: challenge.email,
      password,
      twoFACode: isBackupCode ? '' : value,
      backup_code: isBackupCode ? value : '',
    }, challenge.remember, challenge)
  }

  return { login, complete2FA, cancel }
}
