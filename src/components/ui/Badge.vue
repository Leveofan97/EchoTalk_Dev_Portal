<template>
  <span :class="['badge', `badge--${variant}`]">
    <slot />
  </span>
</template>

<script setup lang="ts">
interface Props {
  variant?: 'default' | 'success' | 'warning' | 'danger' | 'info'
}

withDefaults(defineProps<Props>(), {
  variant: 'default'
})
</script>

<style scoped>
.badge {
  display: inline-flex;
  align-items: center;
  padding: 0.25rem 0.75rem;
  border-radius: 20px;
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.badge--default {
  background: var(--bg-tertiary);
  color: var(--text-secondary);
}

.badge--success {
  background: rgba(34, 197, 94, 0.15);
  color: var(--success);
}

.badge--warning {
  background: rgba(234, 179, 8, 0.15);
  color: var(--warning);
}

.badge--danger {
  background: rgba(239, 68, 68, 0.15);
  color: var(--danger);
}

.badge--info {
  background: rgba(59, 130, 246, 0.15);
  color: var(--info);
}

/* EchoTalk 2.0 — Developer Portal */
.badge { padding: 3px 8px; border-radius: 6px; font-size: 12px; letter-spacing: 0; text-transform: none; max-width: 100%; overflow-wrap: anywhere; }
.badge--success { color: var(--success); background: color-mix(in srgb, var(--success) 9%, var(--bg-secondary)); }
.badge--warning { color: var(--warning); background: color-mix(in srgb, var(--warning) 9%, var(--bg-secondary)); }
.badge--danger { color: var(--danger); background: color-mix(in srgb, var(--danger) 9%, var(--bg-secondary)); }
.badge--info { color: var(--info); background: color-mix(in srgb, var(--info) 9%, var(--bg-secondary)); }
</style>
