/** View-owned request generations. Session fencing remains in the HTTP layer. */
export function createInstallationRequests(getContext: () => string | null) {
  let generation = 0
  let serial = 0
  const latest = new Map<string, number>()
  const invalidate = () => { generation++; latest.clear() }
  const begin = (channel: string) => {
    const context = getContext()
    const ticket = { context, generation, channel, serial: ++serial }
    latest.set(channel, ticket.serial)
    return ticket
  }
  const current = (ticket: ReturnType<typeof begin>) =>
    ticket.context !== null && ticket.context === getContext() &&
    ticket.generation === generation && latest.get(ticket.channel) === ticket.serial
  return { invalidate, begin, current }
}

export function replayQuery(after: unknown, limit: unknown) {
  // The Go contract uses uint64 JSON numbers. Do not silently round or skip events.
  if (typeof after !== 'number' || !Number.isSafeInteger(after) || after < 0 ||
      typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new Error('after_seq должен быть безопасным целым числом ≥ 0, limit — от 1 до 200')
  }
  return { after, limit }
}

/** Validate the current Go numeric wire contract; reject unsafe uint64 values. */
export function replayPage<T extends { seq: number }>(data: T[] | undefined, meta: unknown, after: number, limit: number) {
  replayQuery(after, limit)
  if (!Array.isArray(data) || !meta || typeof meta !== 'object') throw new Error('Сервер не вернул страницу событий и её метаданные')
  const m = meta as Record<string, unknown>
  const next = m.next_after_seq
  if (m.after_seq !== after || m.limit !== limit || typeof m.has_more !== 'boolean' ||
      typeof next !== 'number' || !Number.isSafeInteger(next) || next < after || data.length > limit) {
    throw new Error('Некорректная страница событий или номер seq вне безопасного диапазона')
  }
  let previous = after
  for (const row of data) {
    if (!row || !Number.isSafeInteger(row.seq) || row.seq <= previous) throw new Error('Некорректная последовательность событий')
    previous = row.seq
  }
  // Backend sets next to the last authorized row, or to after when empty.
  if (next !== previous || (m.has_more && (data.length !== limit || next <= after))) {
    throw new Error('Некорректный курсор страницы событий')
  }
  return { data, meta: { after_seq: after, next_after_seq: next, limit, has_more: m.has_more } }
}
