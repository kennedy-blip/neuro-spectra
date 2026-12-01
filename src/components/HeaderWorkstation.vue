<script setup>
/**
 * HeaderWorkstation.vue — brand, live sensor pills, theme switcher, RBAC tier
 * selector, Desktop/Mobile layout toggle and the one-tap APK button.
 */
import { computed, ref } from 'vue'
import {
  useNeuroStore,
  setTheme,
  setRbac,
  setLayout,
  openModal,
  toggleReducedMotion,
  toast
} from '../composables/useNeuroStore.js'

const store = useNeuroStore()
const state = store.state
const themeOpen = ref(false)
const roleOpen = ref(false)

const hardwarePills = computed(() => [
  { id: 'camera', label: 'Camera', icon: '◉', s: state.hardware.camera.state },
  { id: 'torch', label: 'Torch', icon: '☀', s: state.hardware.torch.state },
  { id: 'imu', label: 'IMU', icon: '⟳', s: state.hardware.imu.state },
  { id: 'mic', label: 'Mic', icon: '◍', s: state.hardware.mic.state },
  { id: 'storage', label: 'Vault', icon: '▤', s: state.hardware.storage.state }
])

const pillClass = (s) =>
  s === 'ACTIVE' ? 'chip-ok' : s === 'SIMULATOR ACTIVE' ? 'chip-warn' : s === 'UNAVAILABLE' ? 'chip-crit' : 'chip'

function chooseTheme(id) {
  setTheme(id)
  themeOpen.value = false
}

function chooseRole(id) {
  setRbac(id)
  roleOpen.value = false
  if (id === 'admin') toast('Admin unlocked: polyglot runtime inspector + outbox controls', 'role')
}

function switchLayout(mode) {
  setLayout(mode)
  toast(mode === 'mobile' ? 'Mobile APK frame preview' : 'Full-screen clinical workstation', 'layout')
}
</script>

<template>
  <header class="hdr glass-deck no-print">
    <div class="brand">
      <svg class="brand-mark" viewBox="0 0 40 40" aria-hidden="true">
        <defs>
          <linearGradient id="brand-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="var(--accent-cyan)" />
            <stop offset="55%" stop-color="var(--accent-violet)" />
            <stop offset="100%" stop-color="var(--accent-emerald)" />
          </linearGradient>
        </defs>
        <circle cx="20" cy="20" r="17" fill="none" stroke="url(#brand-grad)" stroke-width="1.4" opacity="0.85" />
        <circle cx="20" cy="20" r="8.4" fill="none" stroke="url(#brand-grad)" stroke-width="1.1" opacity="0.6" />
        <circle cx="20" cy="20" r="4.1" fill="url(#brand-grad)" />
        <path d="M20 3v6M20 31v6M3 20h6M31 20h6" stroke="url(#brand-grad)" stroke-width="1.2" opacity="0.7" />
        <path d="M9 27c4-9 8-1 11-6s6 3 11-4" fill="none" stroke="url(#brand-grad)" stroke-width="1.3" opacity="0.9" />
      </svg>
      <div class="brand-text">
        <h1>NEURO<span>·</span>SPECTRA</h1>
        <p class="tiny dim">
          Quantitative Pupillometry · Vestibular · Stroke Triage · Migraine CSD · Flash Safety
        </p>
      </div>
    </div>

    <div class="pills" role="status" aria-label="Sensor readiness">
      <span v-for="pill in hardwarePills" :key="pill.id" class="chip" :class="pillClass(pill.s)" :title="state.hardware[pill.id].detail">
        <span aria-hidden="true">{{ pill.icon }}</span>
        <span class="pill-label">{{ pill.label }}</span>
      </span>
      <button class="btn btn-sm btn-ghost" @click="openModal('hardware')">Gatekeeper</button>
    </div>

    <div class="controls">
      <div class="seg" role="group" aria-label="Layout">
        <button
          class="seg-btn"
          :data-active="state.layout === 'desktop'"
          @click="switchLayout('desktop')"
        >
          <span aria-hidden="true">▣</span> Desktop Workstation
        </button>
        <button class="seg-btn" :data-active="state.layout === 'mobile'" @click="switchLayout('mobile')">
          <span aria-hidden="true">▤</span> Mobile APK Frame
        </button>
      </div>

      <div class="menu-wrap">
        <button class="btn btn-sm" :aria-expanded="themeOpen" @click="themeOpen = !themeOpen">
          <span class="swatch" :data-theme-swatch="state.theme"></span>
          {{ store.activeTheme.value.short }}
        </button>
        <div v-if="themeOpen" class="menu glass-card" @mouseleave="themeOpen = false">
          <button
            v-for="theme in store.themes"
            :key="theme.id"
            class="menu-item"
            :data-active="state.theme === theme.id"
            @click="chooseTheme(theme.id)"
          >
            <span class="swatch" :data-theme-swatch="theme.id"></span>
            <span>
              <strong>{{ theme.label }}</strong>
              <em class="tiny dim">{{ theme.description }}</em>
            </span>
          </button>
          <div class="divider"></div>
          <button class="menu-item" @click="toggleReducedMotion">
            <span class="swatch" data-theme-swatch="eco"></span>
            <span>
              <strong>Reduced motion</strong>
              <em class="tiny dim">{{ state.reducedMotion ? 'On — shaders throttled' : 'Off — full motion' }}</em>
            </span>
          </button>
        </div>
      </div>

      <div class="menu-wrap">
        <button class="btn btn-sm" :aria-expanded="roleOpen" @click="roleOpen = !roleOpen">
          <span class="chip" style="padding: 1px 6px">{{ store.tier.value.badge }}</span>
          {{ store.tier.value.short }}
        </button>
        <div v-if="roleOpen" class="menu glass-card menu-wide" @mouseleave="roleOpen = false">
          <button
            v-for="tier in store.tiers"
            :key="tier.id"
            class="menu-item"
            :data-active="state.rbac === tier.id"
            @click="chooseRole(tier.id)"
          >
            <span class="chip" :class="tier.id === 'admin' ? 'chip-crit' : tier.id === 'pro' ? 'chip-info' : 'chip-ok'">
              {{ tier.badge }}
            </span>
            <span>
              <strong>{{ tier.label }}</strong>
              <em class="tiny dim">{{ tier.unlocks.join(' · ') }}</em>
            </span>
          </button>
        </div>
      </div>

      <button
        v-if="state.rbac === 'admin'"
        class="btn btn-sm btn-ghost"
        @click="openModal('polyglot')"
        title="Polyglot runtime inspector"
      >
        ⌗ Runtime
      </button>

      <button class="btn btn-sm btn-primary" @click="openModal('apk')">
        <span aria-hidden="true">⬇</span> APK
      </button>
    </div>
  </header>
</template>

<style scoped>
.hdr {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 14px;
  border-radius: var(--r-lg);
  flex-wrap: wrap;
  row-gap: 8px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.brand-mark {
  width: 34px;
  height: 34px;
  flex: 0 0 auto;
  filter: drop-shadow(0 0 10px color-mix(in srgb, var(--accent-cyan) 45%, transparent));
}

.brand-text h1 {
  font-size: 15.5px;
  letter-spacing: 0.06em;
  font-weight: 720;
  white-space: nowrap;
}
.brand-text h1 span {
  color: var(--accent-cyan);
  margin: 0 1px;
}
.brand-text p {
  font-size: 9.5px;
  letter-spacing: 0.02em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 46vw;
}

.pills {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-left: auto;
}

.pill-label {
  font-size: 9.5px;
  letter-spacing: 0.05em;
}

.controls {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.seg {
  display: flex;
  gap: 2px;
  padding: 3px;
  border-radius: var(--r-pill);
  background: color-mix(in srgb, var(--bg-0) 55%, transparent);
  border: 1px solid color-mix(in srgb, var(--text-0) 9%, transparent);
}

.seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  border-radius: var(--r-pill);
  font-size: 11px;
  font-weight: 620;
  color: var(--text-1);
  white-space: nowrap;
  transition: color var(--dur-fast), background var(--dur-fast);
}
.seg-btn[data-active='true'] {
  color: var(--text-0);
  background: color-mix(in srgb, var(--accent-cyan) 24%, transparent);
  box-shadow: 0 2px 10px -4px color-mix(in srgb, var(--accent-cyan) 75%, transparent);
}

.menu-wrap {
  position: relative;
}

.menu {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 80;
  width: 300px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  animation: modal-in 180ms var(--ease-out);
  background: var(--glass-bg-hi);
}
.menu-wide {
  width: 380px;
}

.menu-item {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 7px 9px;
  border-radius: var(--r-xs);
  text-align: left;
  color: var(--text-1);
  transition: background var(--dur-fast), color var(--dur-fast);
}
.menu-item:hover,
.menu-item[data-active='true'] {
  background: color-mix(in srgb, var(--accent-cyan) 13%, transparent);
  color: var(--text-0);
}
.menu-item strong {
  display: block;
  font-size: 11.5px;
  font-weight: 640;
}
.menu-item em {
  display: block;
  font-style: normal;
  line-height: 1.35;
  margin-top: 2px;
}

.swatch {
  width: 13px;
  height: 13px;
  border-radius: 4px;
  flex: 0 0 auto;
  margin-top: 2px;
  border: 1px solid color-mix(in srgb, var(--text-0) 25%, transparent);
}
.swatch[data-theme-swatch='obsidian'] {
  background: linear-gradient(135deg, #060b16, #06b6d4 70%, #8b5cf6);
}
.swatch[data-theme-swatch='daylight'] {
  background: linear-gradient(135deg, #ffffff, #0284c7 70%, #4f46e5);
}
.swatch[data-theme-swatch='noseda'] {
  background: linear-gradient(135deg, #07120a, #7ee787 70%, #3fb950);
}
.swatch[data-theme-swatch='eco'] {
  background: linear-gradient(135deg, #0b1220, #22b8d6 70%, #6f7f99);
}

@media (max-width: 1180px) {
  .brand-text p {
    display: none;
  }
  .pill-label {
    display: none;
  }
}

@media (max-width: 860px) {
  .seg-btn {
    font-size: 10px;
    padding: 4px 8px;
  }
  .seg-btn span {
    display: none;
  }
}

@media (max-width: 640px) {
  .hdr {
    padding: 7px 9px;
    gap: 8px;
  }
  .brand-mark {
    width: 27px;
    height: 27px;
  }
  .brand-text h1 {
    font-size: 13px;
  }
  .pills {
    order: 3;
    width: 100%;
    margin-left: 0;
    justify-content: flex-start;
  }
  .controls {
    margin-left: auto;
  }
  .menu,
  .menu-wide {
    width: min(92vw, 360px);
    right: -8px;
  }
}
</style>
