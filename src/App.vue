<template>
  <div class="app">
    <Header />

    <main class="main">
      <RouterView v-slot="{ Component, route }">
        <component
          :is="Component"
          v-if="!route.meta.requiresAuth || authStore.isAuthenticated"
          :key="`${authStore.sessionEpoch}:${String(route.name)}:${String(route.params.id ?? '')}`"
        />
      </RouterView>
    </main>

    <footer class="footer">
      <div class="container">
        <div class="footer__content">
          <div class="footer__brand">
            <img src="/echo.ico" alt="EchoTalk" class="footer__logo" />
            <span>EchoTalk Dev Portal</span>
          </div>
          <p class="footer__copy">© 2026 EchoTalk. Все права защищены.</p>
        </div>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { onMounted, watch } from 'vue'
import { RouterView, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useToastStore } from '@/stores/toast'
import { useThemeStore } from '@/stores/theme'
import Header from '@/components/layout/Header.vue'

const themeStore = useThemeStore()
const authStore = useAuthStore()
const toastStore = useToastStore()
const router = useRouter()

watch(() => authStore.sessionEpoch, () => {
  toastStore.toasts = []
}, { flush: 'sync' })

watch(() => authStore.sessionEpoch, () => {
  const reason = authStore.sessionEndReason
  if (!reason || authStore.isAuthenticated) return
  // Do not carry private route IDs from the ended account into the next login.
  try { sessionStorage.removeItem('redirect_after_login') } catch { /* unavailable */ }
  if (router.currentRoute.value.meta.requiresAuth) {
    void router.replace({ name: 'home', ...(reason === 'logout' ? {} : { query: { login: '1' } }) })
  }
})

onMounted(() => {
  themeStore.initTheme()
  void authStore.initAuth()
})
</script>

<style scoped>
.app {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}

.main {
  flex: 1;
}

.footer {
  padding: 2rem 0;
  border-top: 1px solid var(--border-color);
  background: var(--bg-secondary);
}

.footer__content {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.footer__brand {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  font-weight: 700;
}

.footer__logo {
  width: 28px;
  height: 28px;
  border-radius: 6px;
  object-fit: cover;
}

.footer__copy {
  color: var(--text-muted);
  font-size: 0.875rem;
  margin: 0;
}

@media (max-width: 768px) {
  .footer__content {
    flex-direction: column;
    gap: 1rem;
    text-align: center;
  }
}

/* EchoTalk 2.0 — Developer Portal */
.main { min-width: 0; }
.footer { padding: 18px 0; }
.footer__brand { font-size: 13px; }
.footer__copy { font-size: 12px; }
</style>
