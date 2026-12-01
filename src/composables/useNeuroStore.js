/**
 * NEURO-SPECTRA · useNeuroStore.js
 * Single reactive application store: theme, RBAC tier, active module, layout
 * mode, hardware grants, clinical state bridges, modal stack and toasts.
 * Persisted to IndexedDB through indexedDbNeuroVault.js.
 */
import { reactive, computed, watch } from 'vue'
import { getMeta, setMeta, onVaultEvent } from '../db/indexedDbNeuroVault.js'

export const THEMES = [
  {
    id: 'obsidian',
    label: 'Obsidian Neuro-ICU',
    short: 'Obsidian',
    description: 'Deep cortical midnight glass · synaptic cyan · myelin emerald · dendrite violet'
  },
  {
    id: 'daylight',
    label: 'Daylight Sideline Clinic',
    short: 'Daylight',
    description: 'High-luminosity frosted glass for bright stadium sidelines and outpatient clinics'
  },
  {
    id: 'noseda',
    label: '530 nm Noseda Photophobia Shield',
    short: 'Noseda',
    description: 'Narrow-band green: smallest thalamic dura-sensitive signal, no 480 nm ipRGC amplification'
  },
  {
    id: 'eco',
    label: 'Eco-Glass / Low-GPU Fallback',
    short: 'Eco',
    description: 'Blur disabled, shaders throttled, matte high-contrast surfaces for locked 60 FPS'
  }
]

export const RBAC_TIERS = [
  {
    id: 'standard',
    label: 'Patient, Athlete & Caregiver',
    short: 'Standard',
    badge: 'STD',
    unlocks: [
      'All five clinical modules',
      '1-Tap clinical simulators',
      'Concussion pupillometer & guided 3D Epley coach',
      'BE-FAST stroke screener & migraine aura timer',
      'Printable neurology report'
    ]
  },
  {
    id: 'pro',
    label: 'Neurologist / Neuro-Intensivist',
    short: 'Pro MD',
    badge: 'MD',
    unlocks: [
      'Raw Stark–Usui τ_c / τ_d time constants',
      'Custom CSD potassium diffusion coefficients',
      'Full 15-item NIHSS item overrides',
      'Regional Medicare CPT fee-schedule multipliers'
    ]
  },
  {
    id: 'admin',
    label: 'Systems Architect',
    short: 'Admin',
    badge: 'SYS',
    unlocks: [
      'Polyglot Runtime Inspector benchmarks',
      'Repository language audit (0.0 % TypeScript)',
      'Live IndexedDB mutation outbox controls',
      'Dynamic APK bundle synthesis telemetry'
    ]
  }
]

export const MODULES = [
  { id: 'pupillometry', index: 1, label: 'Pupillometry', full: 'Quantitative Pupillometry', icon: 'eye', accent: 'cyan' },
  { id: 'vestibular', index: 2, label: 'Vestibular', full: 'BPPV & vHIT Vestibular', icon: 'gyro', accent: 'violet' },
  { id: 'stroke', index: 3, label: 'Stroke', full: 'Stroke & Dysarthria Triage', icon: 'pulse', accent: 'crimson' },
  { id: 'migraine', index: 4, label: 'Migraine', full: 'Migraine CSD & CGRP', icon: 'aura', accent: 'emerald' },
  { id: 'auditor', index: 5, label: 'Flash & Audit', full: 'Epilepsy Flash & Quote Audit', icon: 'shield', accent: 'amber' }
]

const state = reactive({
  booted: false,
  theme: 'obsidian',
  layout: 'desktop', // 'desktop' | 'mobile'
  rbac: 'standard',
  activeModule: 'pupillometry',
  modal: null, // 'hardware' | 'polyglot' | 'apk' | 'report' | null
  modalDepthPushed: false,
  toasts: [],
  hardware: {
    camera: { state: 'RESTRICTED', detail: 'Awaiting permission request', stream: false },
    torch: { state: 'RESTRICTED', detail: 'Requires camera + torch capability', active: false },
    imu: { state: 'RESTRICTED', detail: 'DeviceMotionEvent not granted', hz: 0 },
    mic: { state: 'RESTRICTED', detail: 'Microphone not granted', stream: false },
    haptics: { state: navigator?.vibrate ? 'RESTRICTED' : 'UNAVAILABLE', detail: 'navigator.vibrate' },
    storage: { state: 'RESTRICTED', detail: 'Persistent storage not requested', persisted: false },
    webgl2: { state: 'RESTRICTED', detail: 'Probing adapter', renderer: 'unknown', fps: 0 }
  },
  live: {
    npiScore: 4.6,
    csdWaveProgress: 0,
    strokeUrgency: 0,
    hazardPulse: 0,
    pupilDiameter: 4.7,
    flashIntensity: 0,
    edgeConfidence: 0.97,
    lookOffset: [0, 0]
  },
  pointer: [0.5, 0.5],
  gyroTilt: [0, 0],
  reducedMotion: false,
  vault: {
    counts: { PUPILLOMETRY: 0, VESTIBULAR: 0, STROKE: 0, MIGRAINE: 0, OUTBOX: 0, META: 0 },
    pending: 0,
    persisted: false,
    quota: 0,
    usage: 0,
    lastEvent: null
  },
  benchmark: {
    js: null,
    rust: null,
    go: null,
    java: null,
    glsl: null,
    ranAt: null
  },
  report: {
    lastPupil: null,
    lastVestibular: null,
    lastStroke: null,
    lastMigraine: null,
    lastFlash: null
  }
})

let toastSeq = 0

export function toast(message, kind = 'info', ttl = 4200) {
  const id = ++toastSeq
  state.toasts.push({ id, message, kind, at: Date.now() })
  if (ttl > 0) {
    setTimeout(() => dismissToast(id), ttl)
  }
  return id
}

export function dismissToast(id) {
  const idx = state.toasts.findIndex((t) => t.id === id)
  if (idx >= 0) state.toasts.splice(idx, 1)
}

export function setTheme(id) {
  if (!THEMES.some((t) => t.id === id)) return
  state.theme = id
  applyThemeToDom()
  setMeta('theme', id).catch(() => {})
  toast(`Theme: ${THEMES.find((t) => t.id === id).label}`, 'theme')
}

export function applyThemeToDom() {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-theme', state.theme)
  document.documentElement.setAttribute('data-motion', state.reducedMotion ? 'reduced' : 'full')
  const meta = document.querySelector('meta[name="theme-color"]')
  const colors = {
    obsidian: '#060b16',
    daylight: '#f8fafc',
    noseda: '#07120a',
    eco: '#0b1220'
  }
  if (meta) meta.setAttribute('content', colors[state.theme] ?? '#060b16')
}

export function setRbac(id) {
  if (!RBAC_TIERS.some((t) => t.id === id)) return
  state.rbac = id
  setMeta('rbac', id).catch(() => {})
  toast(`Role: ${RBAC_TIERS.find((t) => t.id === id).label}`, 'role')
}

export function setLayout(mode) {
  state.layout = mode
  setMeta('layout', mode).catch(() => {})
}

export function setModule(id) {
  if (!MODULES.some((m) => m.id === id)) return
  state.activeModule = id
  setMeta('activeModule', id).catch(() => {})
}

export function openModal(name) {
  state.modal = name
  state.modalDepthPushed = !!name
}

export function closeModal() {
  state.modal = null
  state.modalDepthPushed = false
}

export function isUnlocked(feature) {
  const matrix = {
    rawTauConstants: ['pro', 'admin'],
    csdDiffusionCoefficients: ['pro', 'admin'],
    nihssOverrides: ['pro', 'admin'],
    cptMultipliers: ['pro', 'admin'],
    runtimeInspector: ['admin'],
    repoLanguageAudit: ['admin'],
    outboxControls: ['admin'],
    apkTelemetry: ['admin']
  }
  const allowed = matrix[feature]
  if (!allowed) return true
  return allowed.includes(state.rbac)
}

export function pushLive(patch) {
  Object.assign(state.live, patch)
}

export function setHardware(name, patch) {
  if (!state.hardware[name]) return
  Object.assign(state.hardware[name], patch)
}

export function setPointer(nx, ny) {
  state.pointer = [nx, ny]
}

export function setGyro(beta, gamma) {
  state.gyroTilt = [
    Math.max(-45, Math.min(45, gamma || 0)) / 45,
    Math.max(-90, Math.min(90, beta || 0)) / 90
  ]
}

export function setBenchmark(patch) {
  Object.assign(state.benchmark, patch, { ranAt: Date.now() })
}

export function setReport(key, value) {
  state.report[key] = value
}

export async function hydrateStore() {
  try {
    const [theme, rbac, layout, activeModule, motion] = await Promise.all([
      getMeta('theme', 'obsidian'),
      getMeta('rbac', 'standard'),
      getMeta('layout', 'desktop'),
      getMeta('activeModule', 'pupillometry'),
      getMeta('reducedMotion', false)
    ])
    state.theme = THEMES.some((t) => t.id === theme) ? theme : 'obsidian'
    state.rbac = RBAC_TIERS.some((t) => t.id === rbac) ? rbac : 'standard'
    state.layout = layout === 'mobile' ? 'mobile' : 'desktop'
    state.activeModule = MODULES.some((m) => m.id === activeModule) ? activeModule : 'pupillometry'
    state.reducedMotion = !!motion
  } catch {
    /* first run: defaults */
  }
  if (typeof window !== 'undefined') {
    state.reducedMotion =
      state.reducedMotion || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || false
  }
  applyThemeToDom()
  state.booted = true
  onVaultEvent((event) => {
    state.vault.lastEvent = event
  })
}

export function toggleReducedMotion() {
  state.reducedMotion = !state.reducedMotion
  applyThemeToDom()
  setMeta('reducedMotion', state.reducedMotion).catch(() => {})
}

export function useNeuroStore() {
  const activeTheme = computed(() => THEMES.find((t) => t.id === state.theme) ?? THEMES[0])
  const activeModule = computed(() => MODULES.find((m) => m.id === state.activeModule) ?? MODULES[0])
  const tier = computed(() => RBAC_TIERS.find((t) => t.id === state.rbac) ?? RBAC_TIERS[0])
  const isPro = computed(() => state.rbac === 'pro' || state.rbac === 'admin')
  const isAdmin = computed(() => state.rbac === 'admin')
  const hardwareSummary = computed(() => {
    const entries = Object.entries(state.hardware)
    const active = entries.filter(([, v]) => v.state === 'ACTIVE').length
    return { active, total: entries.length, entries }
  })
  return {
    state,
    activeTheme,
    activeModule,
    tier,
    isPro,
    isAdmin,
    hardwareSummary,
    themes: THEMES,
    tiers: RBAC_TIERS,
    modules: MODULES
  }
}

if (typeof window !== 'undefined') {
  watch(
    () => state.pointer,
    () => {},
    { deep: true }
  )
}
