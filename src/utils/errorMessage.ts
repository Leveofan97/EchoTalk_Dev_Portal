// Error boundaries receive unknown thrown values. Never stringify arbitrary objects.
export function errorMessage(error: unknown, fallback = 'Не удалось выполнить операцию'): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback
}
