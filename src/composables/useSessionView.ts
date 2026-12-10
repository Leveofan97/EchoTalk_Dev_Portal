import { onScopeDispose } from 'vue'
import { useAuthStore } from '@/stores/auth'

// Capture the mounted view's identity, not the identity at the next await.
export function useSessionView() {
  const auth = useAuthStore()
  const epoch = auth.sessionEpoch
  let mounted = true
  onScopeDispose(() => { mounted = false })
  return () => mounted && auth.isAuthenticated && auth.sessionEpoch === epoch
}
