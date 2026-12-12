import { ref, computed } from 'vue'
import { defineStore } from 'pinia'
import type { Theme } from '@/types'

export const useThemeStore = defineStore('theme', () => {
  const currentTheme = ref<Theme>('darkNight')
  const isDark = computed(() => {
    return ['darkNight', 'retroGame', 'cosmicNeon', 'goldDust', 'deepDepth', 'purpleDragon']
      .includes(currentTheme.value)
  })

  const setTheme = (theme: Theme) => {
    currentTheme.value = theme
    document.documentElement.setAttribute('data-theme', theme)
    localStorage.setItem('dev-portal-theme', theme)
  }

  const initTheme = () => {
    const saved = localStorage.getItem('dev-portal-theme') as Theme
    if (saved) {
      setTheme(saved)
    }
  }

  const themes: { value: Theme; label: string; preview: string }[] = [
    { value: 'darkNight', label: 'Dark Night', preview: 'linear-gradient(135deg, #a5abff, #d0a6ff)' },
    { value: 'lightDay', label: 'Light Day', preview: 'linear-gradient(135deg, #4242ae, #713ba5)' },
    { value: 'retroGame', label: 'Retro Game', preview: 'linear-gradient(135deg, #f1a0f4, #73f0cf)' },
    { value: 'cosmicNeon', label: 'Cosmic Neon', preview: 'linear-gradient(135deg, #75e5d6, #f5a1d5)' },
    { value: 'goldDust', label: 'Gold Dust', preview: 'linear-gradient(135deg, #e9c66d, #f6e0b0)' },
    { value: 'deepDepth', label: 'Deep Depth', preview: 'linear-gradient(135deg, #75d8f6, #b0eae7)' },
    { value: 'purpleDragon', label: 'Purple Dragon', preview: 'linear-gradient(135deg, #d9a8ff, #f2b1d7)' },
    { value: 'softWarm', label: 'Soft Warm', preview: 'linear-gradient(135deg, #a14130, #815423)' },
  ]

  return {
    currentTheme,
    isDark,
    themes,
    setTheme,
    initTheme
  }
})
