// stores/bots.ts
import { ref, computed, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { defineStore } from 'pinia'
import { botsApi } from '@/api/bots'
import { errorMessage } from '@/utils/errorMessage'
import { replayPage } from '@/utils/installationRequests'
import type {
  BotApp,
  BotSummary,
  UpdateBotPayload,
  BotCredential,
  CreateBotPayload,
  ServerForInstall,
} from '@/types'
import type {
  BotAvailableScope,
  BotInstallation,
  BotCommand,
} from '@/api/bots'

export const useBotsStore = defineStore('bots', () => {
  // State
  const bots = ref<BotSummary[]>([])
  const currentBot = ref<BotApp | null>(null)
  const currentBotCredentials = ref<BotCredential[]>([])
  const currentBotInstallations = ref<BotInstallation[]>([])
  const currentBotCommands = ref<BotCommand[]>([])

  const isLoading = ref(false)
  const error = ref<string | null>(null)


  const availableScopes = ref<BotAvailableScope[]>([])

  const serversForInstall = ref<ServerForInstall[]>([])
  const isInstalling = ref(false)

  const authStore = useAuthStore()
  const isCurrent = (epoch: number) => authStore.isAuthenticated && authStore.sessionEpoch === epoch
  const requireCurrent = (epoch: number) => {
    if (!isCurrent(epoch)) throw new Error('Контекст сессии изменился')
  }
  const reset = () => {
    bots.value = []
    currentBot.value = null
    currentBotCredentials.value = []
    currentBotInstallations.value = []
    currentBotCommands.value = []
    isLoading.value = false
    error.value = null
    availableScopes.value = []
    serversForInstall.value = []
    isInstalling.value = false
  }
  watch(() => authStore.sessionEpoch, reset, { flush: 'sync' })

  // Getters
  const activeBotsCount = computed(() => bots.value.filter((b) => b.status === 'active').length)

  // Actions
  const fetchBots = async () => {
    const epoch = authStore.sessionEpoch
    if (!isCurrent(epoch)) return
    isLoading.value = true
    error.value = null

    try {
      const response = await botsApi.getMyBots()
      requireCurrent(epoch)

      if (response.error) {
        error.value = response.error
        bots.value = []
        return
      }

      const botsData = Array.isArray(response.data)
        ? response.data
        : Array.isArray(response)
          ? response
          : []

      bots.value = botsData
    } catch (e: unknown) {
      if (!isCurrent(epoch)) return
      error.value = errorMessage(e, 'Failed to load bots')
      bots.value = []
    } finally {
      if (isCurrent(epoch)) isLoading.value = false
    }
  }

  const createBot = async (payload: CreateBotPayload) => {
    const epoch = authStore.sessionEpoch
    if (!isCurrent(epoch)) return null
    isLoading.value = true
    error.value = null

    try {
      const response = await botsApi.createBot(payload)
      requireCurrent(epoch)

      if (response.error) {
        error.value = response.error
        return null
      }

      const newBot = response.data
      if (!newBot?.id) {
        error.value = 'Сервер не вернул созданного бота'
        return null
      }

      bots.value.unshift(newBot)
      return newBot
    } catch (e: unknown) {
      if (!isCurrent(epoch)) return null
      error.value = errorMessage(e, 'Failed to create bot')
      return null
    } finally {
      if (isCurrent(epoch)) isLoading.value = false
    }
  }

  const fetchBotDetails = async (botId: string | number) => {
    const epoch = authStore.sessionEpoch
    if (!isCurrent(epoch)) return null
    isLoading.value = true
    error.value = null

    try {
      const response = await botsApi.getBot(botId)
      requireCurrent(epoch)

      if (response.error) {
        error.value = response.error
        return null
      }

      if (!response.data) {
        error.value = 'Сервер не вернул данные бота'
        return null
      }
      currentBot.value = response.data
      return response.data
    } catch (err: unknown) {
      if (!isCurrent(epoch)) return null
      error.value = errorMessage(err)
      return null
    } finally {
      if (isCurrent(epoch)) isLoading.value = false
    }
  }

  const fetchInstallationEvents = async (
    installationId: string | number,
    afterSeq = 0,
    limit = 50,
  ) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    const response = await botsApi.getInstallationEvents(installationId, afterSeq, limit)
    requireCurrent(epoch)
    if (response.error) throw new Error(response.error)

    return replayPage(response.data, response.meta, afterSeq, limit)
  }

  const fetchInstallationWebhook = async (installationId: string | number) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    try {
      const response = await botsApi.getInstallationWebhook(installationId)
      requireCurrent(epoch)
      if (response.error) {
        throw new Error(response.error)
      }
      if (!response.data || String(response.data.installation_id) !== String(installationId)) throw new Error('Сервер не вернул настройки выбранной установки')
      return response.data
    } catch (err: unknown) {
      requireCurrent(epoch)
      throw err
    }
  }

  const updateInstallationWebhook = async (
    installationId: string | number,
    payload: {
      webhook_url: string
      command_base_url: string
      event_delivery: 'webhook' | 'websocket'
      subscribed_events: string[]
      enabled: boolean
    },
  ) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    try {
      const response = await botsApi.updateInstallationWebhook(installationId, payload)
      requireCurrent(epoch)
      if (response.error) {
        throw new Error(response.error)
      }
      if (!response.data || String(response.data.installation_id) !== String(installationId)) throw new Error('Сервер не вернул настройки выбранной установки')
      return response.data
    } catch (err: unknown) {
      requireCurrent(epoch)
      throw err
    }
  }

  const rotateInstallationWebhookSecret = async (installationId: string | number) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    try {
      const response = await botsApi.rotateInstallationWebhookSecret(installationId)
      requireCurrent(epoch)
      if (response.error) {
        throw new Error(response.error)
      }
      if (!response.data || String(response.data.installation_id) !== String(installationId)) throw new Error('Некорректный ответ ротации секрета')
      return response.data.secret || null
    } catch (err: unknown) {
      requireCurrent(epoch)
      throw err
    }
  }

  const fetchInstallationDeliveries = async (installationId: string | number, limit = 20) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    try {
      const response = await botsApi.getInstallationDeliveries(installationId, limit)
      requireCurrent(epoch)
      if (response.error) {
        throw new Error(response.error)
      }
      if (!Array.isArray(response.data) || response.data.some(row => String(row.installation_id) !== String(installationId))) throw new Error('Некорректный список доставок')
      return response.data
    } catch (err: unknown) {
      requireCurrent(epoch)
      throw err
    }
  }

  const fetchDeliveryAttempts = async (installationId: string | number, deliveryId: string) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    try {
      const response = await botsApi.getDeliveryAttempts(installationId, deliveryId)
      requireCurrent(epoch)
      if (response.error) {
        throw new Error(response.error)
      }

      if (!Array.isArray(response.data) || response.data.some(row => row.delivery_id !== deliveryId)) throw new Error('Некорректный список попыток доставки')
      return response.data
    } catch (err: unknown) {
      requireCurrent(epoch)
      throw err
    }
  }

  // PUT and publish return summary/partial DTOs, not the complete detail.
  const reloadSavedBot = async (botId: string | number, epoch: number) => {
    requireCurrent(epoch)
    const response = await botsApi.getBot(botId)
    requireCurrent(epoch)
    if (response.error || !response.data || String(response.data.id) !== String(botId)) {
      if (currentBot.value && String(currentBot.value.id) === String(botId)) currentBot.value = null
      throw new Error('Изменения сохранены, но не удалось загрузить актуальные данные. Обновите страницу.')
    }
    const detail = response.data
    // Keep detail-only data out of the list and never replace another selected bot.
    const { id, owner_id, name, description, avatar_url, is_public, status, scopes, oauth_start_url, created_at, updated_at, redirect_uris } = detail
    const summary: BotSummary = { id, owner_id, name, description, avatar_url, is_public, status, scopes, oauth_start_url, created_at, updated_at, redirect_uris }
    const idx = bots.value.findIndex((b) => String(b.id) === String(botId))
    if (idx !== -1) bots.value.splice(idx, 1, summary)
    if (currentBot.value && String(currentBot.value.id) === String(botId)) currentBot.value = detail
    return detail
  }

  const updateBot = async (
    botId: string | number,
    updates: UpdateBotPayload,
  ) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    isLoading.value = true
    error.value = null

    try {
      const response = await botsApi.updateBot(botId, updates)
      requireCurrent(epoch)

      if (response.error) {
        error.value = response.error
        throw new Error(response.error)
      }

      const updated = response.data
      if (!updated) {
        throw new Error('Сервер не вернул обновлённого бота')
      }
      if (String(updated.id) !== String(botId)) throw new Error('Сервер вернул другого бота')
      return await reloadSavedBot(botId, epoch)
    } catch (err: unknown) {
      requireCurrent(epoch)
      error.value = errorMessage(err)
      throw err
    } finally {
      if (isCurrent(epoch)) isLoading.value = false
    }
  }

  const deleteBot = async (botId: string | number) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    error.value = null

    try {
      const response = await botsApi.deleteBot(botId)
      requireCurrent(epoch)

      if (response.error) {
        error.value = response.error
        throw new Error(response.error)
      }

      bots.value = bots.value.filter((b) => String(b.id) !== String(botId))
      if (currentBot.value && String(currentBot.value.id) === String(botId)) {
        currentBot.value = null
      }
    } catch (err: unknown) {
      requireCurrent(epoch)
      error.value = errorMessage(err)
      throw err
    }
  }

  // Credentials
  const createCredential = async (
    botId: string | number,
    type: 'secret' | 'public_key' = 'secret',
  ) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    try {
      const response = await botsApi.createCredentials(botId, type)
      requireCurrent(epoch)

      if (response.error) {
        throw new Error(response.error)
      }

      const newCred = response.data
      if (!newCred?.client_id || !newCred.client_secret || !newCred.created_at) {
        throw new Error('Некорректный ответ сервера при создании ключа')
      }

      // В списке хранится только открытая часть credential (без client_secret).
      const credentialForList: BotCredential = {
        id: Date.now(), // Временный ID до следующего запроса списка
        client_id: newCred.client_id,
        type,
        is_active: true,
        created_at: newCred.created_at,
      }

      // Добавляем в начало списка
      currentBotCredentials.value.unshift(credentialForList)

      // Возвращаем полный ответ (с секретом), чтобы показать пользователю
      return newCred
    } catch (err: unknown) {
      requireCurrent(epoch)
      error.value = errorMessage(err)
      throw err
    }
  }

  const fetchBotCredentials = async (botId: string | number) => {
    const epoch = authStore.sessionEpoch
    if (!isCurrent(epoch)) return []
    try {
      const response = await botsApi.getCredentials(botId)
      requireCurrent(epoch)

      if (response.error) {
        throw new Error(response.error)
      }

      // Это массив BotCredential (без секретов!)
      currentBotCredentials.value = response.data || []
      return currentBotCredentials.value
    } catch (err: unknown) {
      if (!isCurrent(epoch)) return []
      error.value = errorMessage(err)
      return []
    }
  }

  const rotateCredentials = async (botId: string | number, expectedClientId?: string) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    try {
      const response = await botsApi.rotateCredentials(botId, expectedClientId)
      requireCurrent(epoch)

      if (response.error) {
        throw new Error(response.error)
      }

      const credential = response.data
      if (!credential?.client_id || !credential.client_secret || !credential.created_at) {
        throw new Error('Некорректный ответ сервера при ротации ключа')
      }

      // Секрет не помещается в Pinia store. Возвращаем его вызывающему компоненту.
      await fetchBotCredentials(botId)
      requireCurrent(epoch)
      return credential
    } catch (err: unknown) {
      requireCurrent(epoch)
      error.value = errorMessage(err)
      throw err
    }
  }

  // Installations
  const fetchBotInstallations = async (botId: string | number) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    try {
      const response = await botsApi.getInstallations(botId)
      requireCurrent(epoch)

      if (response.error) {
        throw new Error(response.error)
      }

      if (!Array.isArray(response.data)) throw new Error('Сервер не вернул список установок')
      currentBotInstallations.value = response.data
      return currentBotInstallations.value
    } catch (err: unknown) {
      requireCurrent(epoch)
      error.value = errorMessage(err)
      throw err
    }
  }

  const publishBot = async (botId: string | number) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    isLoading.value = true
    error.value = null

    try {
      const response = await botsApi.publishBot(botId)
      requireCurrent(epoch)

      if (response.error) {
        error.value = response.error
        throw new Error(response.error)
      }

      const updated = response.data
      if (!updated || String(updated.id) !== String(botId) || updated.status !== 'active' || typeof updated.is_public !== 'boolean') {
        throw new Error('Сервер не подтвердил активацию бота')
      }
      return await reloadSavedBot(botId, epoch)
    } catch (err: unknown) {
      requireCurrent(epoch)
      error.value = errorMessage(err)
      throw err
    } finally {
      if (isCurrent(epoch)) isLoading.value = false
    }
  }

  const revokeInstallation = async (installation: BotInstallation) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    try {
      const response = await botsApi.revokeInstallation(installation)
      requireCurrent(epoch)

      if (response.error) {
        throw new Error(response.error)
      }

      currentBotInstallations.value = currentBotInstallations.value.map((item) =>
        item.id === installation.id ? { ...item, status: 'revoked' } : item,
      )
    } catch (err: unknown) {
      requireCurrent(epoch)
      error.value = errorMessage(err)
      throw err
    }
  }

  // Getters
  const availableServers = computed(() => serversForInstall.value.filter((s) => !s.has_bot))

  // Actions
  const fetchServersForInstall = async (botId: string | number) => {
    const epoch = authStore.sessionEpoch
    if (!isCurrent(epoch)) return []
    try {
      const response = await botsApi.getServersForInstall(botId)
      requireCurrent(epoch)
      if (response.error) {
        error.value = response.error
        return []
      }
      serversForInstall.value = response.data || []
      return serversForInstall.value
    } catch (err: unknown) {
      if (!isCurrent(epoch)) return []
      error.value = errorMessage(err)
      return []
    }
  }

  const authorizeBotInstallation = async (data: {
    bot_id: number
    server_id: number
    scopes: string[]
    state: string
    redirect_uri: string
    code_challenge: string
    code_challenge_method: 'S256'
  }) => {
    const epoch = authStore.sessionEpoch
    if (!isCurrent(epoch)) return null
    isInstalling.value = true
    error.value = null

    try {
      const response = await botsApi.authorizeBot(data)
      requireCurrent(epoch)
      if (response.error) {
        error.value = response.error
        return null
      }
      return response.data
    } catch (err: unknown) {
      if (!isCurrent(epoch)) return null
      error.value = errorMessage(err)
      return null
    } finally {
      if (isCurrent(epoch)) isInstalling.value = false
    }
  }

  const fetchAvailableScopes = async () => {
    const epoch = authStore.sessionEpoch
    if (!isCurrent(epoch)) return []
    const response = await botsApi.getAvailableScopes()
    if (!isCurrent(epoch)) return []
    if (response.error) {
      error.value = response.error
      return []
    }

    availableScopes.value = response.data || []
    return availableScopes.value
  }

  const fetchBotCommands = async (botId: string | number) => {
    const epoch = authStore.sessionEpoch
    if (!isCurrent(epoch)) return []
    try {
      const response = await botsApi.getCommands(botId)
      requireCurrent(epoch)

      if (response.error) {
        throw new Error(response.error)
      }

      currentBotCommands.value = response.data || []
      return currentBotCommands.value
    } catch (err: unknown) {
      if (!isCurrent(epoch)) return []
      error.value = errorMessage(err)
      return []
    }
  }

  const createBotCommand = async (
    botId: string | number,
    payload: {
      name: string
      description: string
      is_enabled: boolean
    },
  ) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    try {
      const response = await botsApi.createCommand(botId, payload)
      requireCurrent(epoch)

      if (response.error) {
        throw new Error(response.error)
      }

      const created = response.data || response
      if (created) {
        currentBotCommands.value.unshift(created as BotCommand)
      }

      return created as BotCommand
    } catch (err: unknown) {
      requireCurrent(epoch)
      error.value = errorMessage(err)
      throw err
    }
  }

  const updateBotCommand = async (
    botId: string | number,
    commandId: string | number,
    payload: {
      name?: string
      description?: string
      is_enabled?: boolean
    },
  ) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    try {
      const response = await botsApi.updateCommand(botId, commandId, payload)
      requireCurrent(epoch)

      if (response.error) {
        throw new Error(response.error)
      }

      const updated = response.data || response

      const index = currentBotCommands.value.findIndex((cmd) => cmd.id === Number(commandId))
      if (index !== -1) {
        currentBotCommands.value[index] = updated as BotCommand
      } else {
        await fetchBotCommands(botId)
        requireCurrent(epoch)
      }

      return updated as BotCommand
    } catch (err: unknown) {
      requireCurrent(epoch)
      error.value = errorMessage(err)
      throw err
    }
  }

  const deleteBotCommand = async (botId: string | number, commandId: string | number) => {
    const epoch = authStore.sessionEpoch
    requireCurrent(epoch)
    try {
      const response = await botsApi.deleteCommand(botId, commandId)
      requireCurrent(epoch)

      if (response.error) {
        throw new Error(response.error)
      }

      currentBotCommands.value = currentBotCommands.value.filter(
        (cmd) => cmd.id !== Number(commandId),
      )
    } catch (err: unknown) {
      requireCurrent(epoch)
      error.value = errorMessage(err)
      throw err
    }
  }

  const toggleBotCommand = async (
    botId: string | number,
    commandId: string | number,
    isEnabled: boolean,
  ) => {
    return updateBotCommand(botId, commandId, { is_enabled: isEnabled })
  }


  const clearError = () => {
    error.value = null
  }

  return {
    // State
    bots,
    currentBot,
    currentBotCredentials,
    currentBotInstallations,
    isLoading,
    error,
    availableScopes,
    currentBotCommands,
    // Getters
    activeBotsCount,
    // Actions
    fetchBots,
    clearError,
    createBot,
    fetchBotDetails,
    updateBot,
    publishBot,
    deleteBot,
    fetchBotCredentials,
    createCredential,
    rotateCredentials,
    fetchBotInstallations,
    revokeInstallation,
    serversForInstall,
    availableServers,
    fetchAvailableScopes,
    isInstalling,
    fetchServersForInstall,
    authorizeBotInstallation,
    fetchInstallationWebhook,
    updateInstallationWebhook,
    rotateInstallationWebhookSecret,
    fetchInstallationDeliveries,
    fetchDeliveryAttempts,
    fetchBotCommands,
    createBotCommand,
    updateBotCommand,
    deleteBotCommand,
    toggleBotCommand,
    fetchInstallationEvents,
  }
})
