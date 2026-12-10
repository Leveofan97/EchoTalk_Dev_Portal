/** Scope ceiling only: actual token, installation state, RBAC and room policy remain server-side. */
export const scopeListKnown = (value: unknown): value is string[] => Array.isArray(value) && value.every(v => typeof v === 'string')
export function installationScopeCeiling(grants: unknown, appScopes: unknown): string[] | null {
  if (!scopeListKnown(grants) || !scopeListKnown(appScopes)) return null
  const allowed = new Set(appScopes)
  return [...new Set(grants.filter(scope => allowed.has(scope)))]
}
export interface ScopedBotEvent { type: string; required_scopes: string[] }
export const filterSelectableEvents = <T extends ScopedBotEvent>(
  events: T[], installationScopes: unknown, appScopes: unknown,
): T[] => {
  const ceiling = installationScopeCeiling(installationScopes, appScopes)
  if (ceiling === null) return []
  const scopes = new Set(ceiling)
  return events.filter(event => Array.isArray(event.required_scopes) && event.required_scopes.every(scope => scopes.has(scope)))
}
export const showDeliveryRetryTime = (status: string): boolean =>
  status === 'pending' || status === 'retry'
