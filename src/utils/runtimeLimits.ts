// RuntimeLimitsController serializes BotRuntimeLimit directly (Go exported field names).
// Keep the existing backend wire contract and normalize only known fields for the UI.
export function normalizeRuntimeLimits(raw: unknown, installationId: string | number) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Некорректный ответ лимитов')
  const row = raw as Record<string, unknown>
  const number = (key: string): number => {
    const value = row[key]
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Некорректное значение лимита')
    return value
  }
  const boolean = (key: string): boolean => {
    const value = row[key]
    if (typeof value !== 'boolean') throw new Error('Некорректное состояние лимитов')
    return value
  }
  const text = (key: string): string | undefined => typeof row[key] === 'string' ? row[key] as string : undefined
  const id = number('ID')
  const installation_id = number('InstallationID')
  if (!id || !installation_id || String(installation_id) !== String(installationId)) throw new Error('Лимиты относятся к другой установке')
  return {
    id, installation_id, enabled: boolean('Enabled'),
    requests_per_minute: number('RequestsPerMinute'),
    messages_per_minute: number('MessagesPerMinute'),
    interactions_per_minute: number('InteractionsPerMinute'),
    gateway_sessions_per_minute: number('GatewaySessionsPerMinute'),
    gateway_connections_per_minute: number('GatewayConnectionsPerMinute'),
    messages_per_day: number('MessagesPerDay'),
    interactions_per_day: number('InteractionsPerDay'),
    gateway_events_per_day: number('GatewayEventsPerDay'),
    burst_messages_limit: number('BurstMessagesLimit'),
    burst_messages_window_sec: number('BurstMessagesWindowSec'),
    burst_interactions_limit: number('BurstInteractionsLimit'),
    burst_interactions_window_sec: number('BurstInteractionsWindowSec'),
    violation_limit: number('ViolationLimit'),
    violation_window_sec: number('ViolationWindowSec'),
    auto_block_duration_sec: number('AutoBlockDurationSec'),
    blocked_until: text('BlockedUntil') ?? null,
    block_reason: text('BlockReason'),
    created_at: text('CreatedAt'),
    updated_at: text('UpdatedAt'),
  }
}
