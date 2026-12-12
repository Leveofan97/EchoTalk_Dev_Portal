<template>
  <header class="header">
    <div class="container header__container">
      <div class="header__brand">
        <RouterLink to="/" class="logo">
          <img src="/echo.ico" alt="EchoTalk" class="logo__icon-img" />
          <span class="logo__text">EchoTalk <span class="gradient-text">Dev</span></span>
        </RouterLink>
      </div>

      <nav
        id="devportal-main-navigation"
        class="header__nav"
        :class="{ 'header__nav--open': isMobileMenuOpen }"
        aria-label="Основная навигация"
      >
        <RouterLink
          v-for="item in visibleNavItems"
          :key="item.path"
          :to="item.path"
          class="nav-link"
          active-class="nav-link--active"
          @click="isMobileMenuOpen = false"
        >
          <AppIcon :name="item.icon" :size="17" />
          <span>{{ item.label }}</span>
        </RouterLink>
      </nav>

      <div class="header__actions">
        <button
          type="button"
          class="mobile-menu-toggle"
          :aria-expanded="isMobileMenuOpen"
          aria-controls="devportal-main-navigation"
          :aria-label="isMobileMenuOpen ? 'Закрыть меню' : 'Открыть меню'"
          @click="isMobileMenuOpen = !isMobileMenuOpen"
        ><AppIcon :name="isMobileMenuOpen ? 'x' : 'menu'" :size="24" /></button>
        <div class="theme-selector">
          <button
            class="theme-btn"
            type="button"
            aria-label="Выбрать цветовую тему"
            :aria-expanded="showThemeMenu"
            @click="showThemeMenu = !showThemeMenu"
          >
            <span class="theme-btn__dot" :style="{ background: currentThemeColor }"></span>
          </button>

          <Transition name="fade">
            <div v-if="showThemeMenu" class="theme-menu">
              <button
                v-for="theme in themeStore.themes"
                :key="theme.value"
                class="theme-option"
                type="button"
                :aria-pressed="themeStore.currentTheme === theme.value"
                @click="selectTheme(theme.value)"
              >
                <span class="theme-option__dot" :style="{ background: theme.preview }"></span>
                {{ theme.label }}
              </button>
            </div>
          </Transition>
        </div>

        <template v-if="authStore.isAuthenticated">
          <div class="user-menu">
            <img
              v-if="authStore.user?.avatarURL"
              :src="authStore.user.avatarURL"
              class="user-avatar"
              alt="Аватар пользователя"
            />
            <div v-else class="user-avatar user-avatar--placeholder">
              {{ authStore.user?.login?.charAt(0).toUpperCase() }}
            </div>
            <span class="user-name">{{ authStore.user?.login }}</span>
            <Button variant="ghost" size="sm" @click="handleLogout">
              Выйти
            </Button>
          </div>
        </template>
        <template v-else>
          <Button variant="secondary" size="sm" @click="showLoginModal = true">
            Войти
          </Button>
        </template>
      </div>
    </div>

    <div v-if="logoutWarning" class="logout-warning" role="alert">
      Локальный выход выполнен, но сервер не подтвердил отзыв сессии.
      <button type="button" @click="logoutWarning = false" aria-label="Закрыть уведомление">×</button>
    </div>
    <LoginModal
      :is-open="showLoginModal"
      @close="closeLoginModal"
      @success="handleLoginSuccess"
    />
  </header>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { RouterLink, useRouter, useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useThemeStore } from '@/stores/theme'
import Button from '@/components/ui/Button.vue'
import AppIcon from '@/components/ui/AppIcon.vue'
import LoginModal from '@/components/auth/LoginModal.vue'
import type { AppIconName } from '@/utils/appIcons'
import type { Theme } from '@/types'

const authStore = useAuthStore()
const themeStore = useThemeStore()
const router = useRouter()
const route = useRoute()

const showLoginModal = ref(false)
const showThemeMenu = ref(false)
const isMobileMenuOpen = ref(false)

// Все возможные пункты навигации
const allNavItems: { path: string; label: string; icon: AppIconName; public: boolean; requiresAuth?: boolean }[] = [
  { path: '/', label: 'Главная', icon: 'house', public: true },
  { path: '/explore', label: 'Каталог ботов', icon: 'globe', public: true },
  { path: '/dashboard', label: 'Панель разработчика', icon: 'layout-dashboard', public: false, requiresAuth: true },
  { path: '/bots', label: 'Мои боты', icon: 'package', public: false, requiresAuth: true },
  { path: '/docs', label: 'Документация', icon: 'book-open', public: true },
]

// Фильтруем пункты в зависимости от авторизации
const visibleNavItems = computed(() => {
  return allNavItems.filter(item => {
    // Если требуется авторизация — показываем только авторизованным
    if (item.requiresAuth && !authStore.isAuthenticated) {
      return false
    }
    // Остальные показываем всем
    return true
  })
})

watch(() => route.query.login, (value) => {
  if (value === '1' && !authStore.isAuthenticated) showLoginModal.value = true
}, { immediate: true })

watch(() => route.fullPath, () => { isMobileMenuOpen.value = false })
// An automatic restore can finish while the login form is open. Do not interrupt a submitted login.
watch(() => authStore.isAuthenticated, (active) => {
  if (active && !authStore.isLoading) showLoginModal.value = false
}, { flush: 'sync' })

const closeLoginModal = () => {
  showLoginModal.value = false
  // При отмене входа не сохраняем незавершённый сценарий создания/установки бота.
  try { sessionStorage.removeItem('redirect_after_login') } catch { /* unavailable */ }
  if (route.query.login === '1') {
    const query = { ...route.query }
    delete query.login
    void router.replace({ path: route.path, query, hash: route.hash })
  }
}

const currentThemeColor = computed(() => {
  const theme = themeStore.themes.find(t => t.value === themeStore.currentTheme)
  return theme?.preview || '#6366f1'
})

const selectTheme = (theme: Theme) => {
  themeStore.setTheme(theme)
  showThemeMenu.value = false
}

const handleLoginSuccess = () => {
  showLoginModal.value = false

  // Проверяем есть ли куда возвращаться
  let storedRedirect: string | null = null
  try { storedRedirect = sessionStorage.getItem('redirect_after_login') } catch { /* unavailable */ }
  try { sessionStorage.removeItem('redirect_after_login') } catch { /* unavailable */ }

  let redirectPath = '/dashboard'
  if (storedRedirect) {
    try {
      const url = new URL(storedRedirect, window.location.origin)
      if (url.origin === window.location.origin) {
        redirectPath = `${url.pathname}${url.search}${url.hash}`
      }
    } catch {
      // Повреждённый redirect игнорируем.
    }
  }
  router.push(redirectPath)
}

const logoutWarning = ref(false)
watch(() => authStore.sessionEpoch, () => { logoutWarning.value = false })
const handleLogout = async () => {
  isMobileMenuOpen.value = false
  showLoginModal.value = false
  const result = authStore.logout()
  const epoch = authStore.sessionEpoch
  if (!await result && epoch === authStore.sessionEpoch && !authStore.isAuthenticated) {
    logoutWarning.value = true
  }
}
</script>

<style scoped>
.logout-warning {
  position: absolute;
  right: 1rem;
  top: 100%;
  max-width: min(28rem, calc(100vw - 2rem));
  padding: .75rem 1rem;
  color: var(--text-primary);
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: .5rem;
}
.logout-warning button { margin-left: .5rem; color: inherit; background: transparent; border: 0; cursor: pointer; }

/* Стили без изменений */
.header {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 100;
  background: var(--glass);
  backdrop-filter: blur(20px);
  border-bottom: 1px solid var(--border-color);
}

.header__container {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 72px;
}

.logo {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  font-size: 1.5rem;
  font-weight: 800;
  text-decoration: none;
  color: var(--text-primary);
}

.logo__icon-img {
  width: 36px;
  height: 36px;
  border-radius: 8px;
  object-fit: cover;
  box-shadow: 0 2px 8px rgba(99, 102, 241, 0.3);
}

.header__nav {
  display: flex;
  gap: 2rem;
}

.nav-link {
  color: var(--text-secondary);
  font-weight: 500;
  padding: 0.5rem 0;
  position: relative;
  transition: var(--transition);
  text-decoration: none;
}

.nav-link::after {
  content: '';
  position: absolute;
  bottom: 0;
  left: 0;
  width: 0;
  height: 2px;
  background: var(--accent-gradient);
  transition: var(--transition);
}

.nav-link:hover,
.nav-link--active {
  color: var(--text-primary);
}

.nav-link--active::after {
  width: 100%;
}

.header__actions {
  display: flex;
  align-items: center;
  gap: 1rem;
}

.theme-selector {
  position: relative;
}

.theme-btn {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 2px solid var(--border-color);
  background: var(--bg-tertiary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: var(--transition);
}

.theme-btn:hover {
  border-color: var(--accent-primary);
  transform: scale(1.1);
}

.theme-btn__dot {
  width: 16px;
  height: 16px;
  border-radius: 50%;
}

.theme-menu {
  position: absolute;
  top: calc(100% + 0.5rem);
  right: 0;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: var(--border-radius);
  padding: 0.5rem;
  min-width: 180px;
  box-shadow: var(--shadow);
  z-index: 101;
}

.theme-option {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.5rem 0.75rem;
  border-radius: 8px;
  cursor: pointer;
  transition: var(--transition);
  background: none;
  border: none;
  color: var(--text-primary);
  font-size: 0.875rem;
  width: 100%;
  text-align: left;
}

.theme-option:hover {
  background: var(--bg-tertiary);
}

.theme-option__dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
}

.user-menu {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.user-avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  object-fit: cover;
}

.user-avatar--placeholder {
  background: var(--accent-gradient);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 600;
  font-size: 0.875rem;
  color: white;
}

.user-name {
  color: var(--text-secondary);
  font-size: 0.875rem;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s, transform 0.2s;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
  transform: translateY(-10px);
}

/* Мобильная навигация не должна исчезать полностью. */
.mobile-menu-toggle { display: none; }
@media (max-width: 900px) {
  .header__container { gap: .7rem; }
  .header__nav {
    display: none;
    position: absolute;
    top: 72px;
    left: 0;
    right: 0;
    padding: 1rem max(1rem, calc((100vw - 1200px) / 2));
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--border-color);
    box-shadow: var(--shadow);
    flex-direction: column;
    gap: .45rem;
  }
  .header__nav--open { display: flex; }
  .header__nav .nav-link { padding: .7rem .4rem; }
  .mobile-menu-toggle {
    display: inline-flex;
    border: 1px solid var(--border-color);
    border-radius: 8px;
    background: var(--bg-tertiary);
    color: var(--text-primary);
    padding: .45rem .6rem;
    cursor: pointer;
    font: inherit;
    font-size: .85rem;
  }
  .header__actions { gap: .65rem; }
  .user-name { display: none; }
}
@media (max-width: 540px) {
  .logo { font-size: 1.05rem; gap: .4rem; }
  .logo__icon-img { width: 28px; height: 28px; }
  .header__actions { gap: .35rem; }
  .theme-selector { display: none; }
  .user-menu { gap: .3rem; }
  .user-avatar { display: none; }
}

/* EchoTalk 2.0 — Developer Portal */
.header { background: var(--header-glass); backdrop-filter: blur(12px); }
.header__container { gap: 16px; }
.logo { font-size: 18px; gap: 9px; white-space: nowrap; }
.logo__icon-img { box-shadow: var(--shadow-accent); }
.header__nav { gap: 4px; }
.nav-link { display: inline-flex; gap: 7px; align-items: center; padding: 9px 10px; font-size: 13px; border-radius: 8px; white-space: nowrap; }
.nav-link::after { display: none; }
.nav-link:hover,.nav-link--active { background: var(--bg-tertiary); opacity: 1; }
.nav-link--active { box-shadow: inset 0 -2px var(--accent-primary); background: color-mix(in srgb, var(--accent-primary) 9%, var(--bg-secondary)); }
.nav-link--active svg { color: var(--accent-primary); }
.header__actions { gap: 10px; min-width: 0; }
.user-menu { min-width: 0; }
.user-name { max-width: 100px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.user-avatar--placeholder { background: var(--action-gradient); color: var(--action-fg); }
.theme-btn { border-radius: 50%; width: 36px; height: 36px; }
.theme-btn:hover { transform: none; }
.theme-option[aria-pressed="true"] { background: var(--bg-tertiary); box-shadow: inset 2px 0 var(--accent-primary); }
.theme-menu { max-height: calc(100dvh - 88px); overflow-y: auto; }
@media (max-width: 1180px) {
  .header__nav { display: none; position: absolute; top: 72px; left: 0; right: 0; padding: 10px 14px; background: var(--bg-secondary); border-bottom: 1px solid var(--border-color); flex-direction: column; box-shadow: var(--shadow); gap: 4px; max-height: calc(100dvh - 72px); overflow-y: auto; }
  .header__nav--open { display: flex; }
  .mobile-menu-toggle { display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border: 1px solid var(--border-color); border-radius: 8px; background: var(--bg-tertiary); color: var(--text-primary); cursor: pointer; }
  .user-name { display: none; }
}
@media (max-width: 540px) { .logo { font-size: 15px; gap: 5px; } .header__container { gap: 6px; } .header__actions { gap: 5px; } .theme-selector { display: block; } .theme-btn { width: 32px; } .mobile-menu-toggle { width: 32px; } }
@media (max-width: 360px) { .logo__text { font-size: 0; } .logo__text .gradient-text { font-size: 15px; } .header__actions { gap: 4px; } }
</style>
