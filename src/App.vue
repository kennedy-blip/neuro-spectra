<script setup>
/**
 * App.vue — NEURO-SPECTRA shell.
 * Layer 0: WebGL2 cortical synapse underlay (full viewport).
 * Layer 1: frosted glass workstation deck + header.
 * Layer 2: the five clinical module surfaces.
 * Layer 3: depth-pushed modals (gatekeeper / polyglot / APK / report).
 */
import { onMounted, onBeforeUnmount, computed, ref, watch, shallowRef } from 'vue'
import headerSrc from './shaders/cortical_synapse_underlay.glsl?raw'
import HeaderWorkstation from './components/HeaderWorkstation.vue'
import GooeyNavDock from './components/GooeyNavDock.vue'
import MobileApkFrame from './components/MobileApkFrame.vue'
import HardwareGatekeeperModal from './components/HardwareGatekeeperModal.vue'
import PolyglotAdminModal from './components/PolyglotAdminModal.vue'
import ApkDownloadModal from './components/ApkDownloadModal.vue'
import ClinicalReportModal from './components/ClinicalReportModal.vue'
import QuantitativePupillometryLab from './components/modules/QuantitativePupillometryLab.vue'
import VestibularBppvScat6Lab from './components/modules/VestibularBppvScat6Lab.vue'
import StrokeDysarthriaNihssLab from './components/modules/StrokeDysarthriaNihssLab.vue'
import MigraineCsdCgrpRk4Lab from './components/modules/MigraineCsdCgrpRk4Lab.vue'
import EpilepsyFlashNeuroAuditor from './components/modules/EpilepsyFlashNeuroAuditor.vue'
import {
  useNeuroStore,
  hydrateStore,
  dismissToast,
  openModal,
  closeModal,
  setPointer
} from './composables/useNeuroStore.js'
import { createShaderPass, detectWebGL2 } from './engines/glslRuntime.js'
import { setHardware } from './composables/useNeuroStore.js'

const store = useNeuroStore()
const state = store.state

const underlayCanvas = ref(null)
const pass = shallowRef(null)
const webgl = ref({ supported: false, renderer: 'probing' })
let raf = 0
let t0 = performance.now()
let frames = 0
let fpsMark = performance.now()

const moduleComponent = computed(() => {
  switch (state.activeModule) {
    case 'vestibular':
      return VestibularBppvScat6Lab
    case 'stroke':
      return StrokeDysarthriaNihssLab
    case 'migraine':
      return MigraineCsdCgrpRk4Lab
    case 'auditor':
      return EpilepsyFlashNeuroAuditor
    default:
      return QuantitativePupillometryLab
  }
})

const ecoMode = computed(() => state.theme === 'eco')
const depthPushed = computed(() => state.modalDepthPushed)

const modalComponent = computed(() => {
  switch (state.modal) {
    case 'hardware':
      return HardwareGatekeeperModal
    case 'polyglot':
      return PolyglotAdminModal
    case 'apk':
      return ApkDownloadModal
    case 'report':
      return ClinicalReportModal
    default:
      return null
  }
})

const headerUniforms = computed(() => ({
  u_pupilNpiScore: state.live.npiScore,
  u_csdWaveProgress: state.live.csdWaveProgress,
  u_strokeUrgency: state.live.strokeUrgency,
  u_hazardPulse: state.live.hazardPulse,
  u_pointer: state.pointer,
  u_gyroTilt: state.gyroTilt,
  u_reducedMotion: state.reducedMotion ? 1 : 0
}))

function initUnderlay() {
  webgl.value = detectWebGL2()
  setHardware('webgl2', {
    state: webgl.value.supported ? 'ACTIVE' : 'RESTRICTED',
    detail: webgl.value.supported ? `WebGL2 · ${webgl.value.renderer}` : 'WebGL2 unavailable',
    renderer: webgl.value.renderer
  })
  if (!webgl.value.supported || ecoMode.value) return
  const p = createShaderPass(underlayCanvas.value, headerSrc, {
    maxPixelRatio: 1.35,
    fpsCap: 60,
    uniforms: headerUniforms.value
  })
  const status = p.init()
  if (status === 'running') {
    p.start()
    pass.value = p
  } else {
    setHardware('webgl2', { state: 'RESTRICTED', detail: p.error ?? 'shader init failed' })
  }
}

function loop(now) {
  const p = pass.value
  if (p) {
    p.setUniforms(headerUniforms.value)
    p.setUniforms({ u_time: (now - t0) / 1000 })
    frames += 1
    if (now - fpsMark >= 900) {
      setHardware('webgl2', { fps: Math.round((frames * 1000) / (now - fpsMark)) })
      frames = 0
      fpsMark = now
    }
  }
  raf = requestAnimationFrame(loop)
}

function onPointerMove(e) {
  setPointer(e.clientX / (window.innerWidth || 1), e.clientY / (window.innerHeight || 1))
}

function onKeydown(e) {
  if (e.key === 'Escape' && state.modal) closeModal()
  if (e.key === '1') state.activeModule = 'pupillometry'
  if (e.key === '2') state.activeModule = 'vestibular'
  if (e.key === '3') state.activeModule = 'stroke'
  if (e.key === '4') state.activeModule = 'migraine'
  if (e.key === '5') state.activeModule = 'auditor'
}

watch(
  () => state.modal,
  (value) => {
    if (document?.body) document.body.style.overflow = value ? 'hidden' : ''
  }
)

watch(ecoMode, (isEco) => {
  if (isEco) {
    pass.value?.stop()
    pass.value = null
  } else if (!pass.value) {
    initUnderlay()
  }
})

onMounted(async () => {
  await hydrateStore()
  initUnderlay()
  raf = requestAnimationFrame(loop)
  window.addEventListener('pointermove', onPointerMove, { passive: true })
  window.addEventListener('keydown', onKeydown)
  t0 = performance.now()
})

onBeforeUnmount(() => {
  if (raf) cancelAnimationFrame(raf)
  pass.value?.dispose()
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div class="app-root" :data-theme="state.theme" :data-layout="state.layout">
    <!-- Layer 0: reactive WebGL2 shader underlay -->
    <canvas ref="underlayCanvas" class="underlay-canvas" aria-hidden="true"></canvas>
    <div v-if="ecoMode || !webgl.supported" class="underlay-fallback" aria-hidden="true"></div>
    <div class="ambient-grid" aria-hidden="true"></div>

    <!-- Layer 1: workstation deck -->
    <div class="shell" :class="{ 'depth-pushed': depthPushed }">
      <HeaderWorkstation />

      <main class="workspace" :data-layout="state.layout">
        <template v-if="state.layout === 'desktop'">
          <section class="module-slot glass-deck">
            <component :is="moduleComponent" />
          </section>
          <aside class="rail glass-deck no-print">
            <div class="rail-head">
              <span class="eyebrow">Live clinical bus</span>
              <span class="chip" :class="state.hardware.webgl2.state === 'ACTIVE' ? 'chip-ok' : 'chip-warn'">
                <i class="chip-dot"></i>{{ state.hardware.webgl2.fps || 0 }} FPS
              </span>
            </div>
            <div class="rail-body">
              <div class="rail-row">
                <span class="dim tiny">NPi composite</span>
                <strong class="mono">{{ state.live.npiScore.toFixed(2) }}</strong>
              </div>
              <div class="rail-row">
                <span class="dim tiny">CSD wave</span>
                <strong class="mono">{{ (state.live.csdWaveProgress * 100).toFixed(1) }} %</strong>
              </div>
              <div class="rail-row">
                <span class="dim tiny">Stroke urgency</span>
                <strong class="mono">{{ (state.live.strokeUrgency * 100).toFixed(0) }} %</strong>
              </div>
              <div class="rail-row">
                <span class="dim tiny">Flash hazard</span>
                <strong class="mono">{{ (state.live.hazardPulse * 100).toFixed(0) }} %</strong>
              </div>
              <div class="divider" style="margin: 10px 0"></div>
              <div class="rail-row">
                <span class="dim tiny">Vault outbox</span>
                <strong class="mono">{{ state.vault.counts.OUTBOX ?? 0 }} queued</strong>
              </div>
              <button class="btn btn-sm btn-block" style="margin-top: 8px" @click="openModal('report')">
                Clinical report
              </button>
              <button class="btn btn-sm btn-block" style="margin-top: 6px" @click="openModal('hardware')">
                Sensor gatekeeper
              </button>
            </div>
            <div class="rail-foot">
              <p class="tiny dim">
                Every module runs a deterministic 1-tap specimen, so the full mathematical pipeline is
                testable with no camera, gyroscope or microphone attached.
              </p>
            </div>
          </aside>
        </template>

        <template v-else>
          <MobileApkFrame>
            <component :is="moduleComponent" compact />
          </MobileApkFrame>
        </template>
      </main>

      <GooeyNavDock />
    </div>

    <!-- Layer 3: depth-pushed modals -->
    <component :is="modalComponent" v-if="modalComponent" @close="closeModal" />

    <!-- Toasts -->
    <div class="toast-stack no-print">
      <div
        v-for="toast in state.toasts"
        :key="toast.id"
        class="toast"
        :class="toast.kind"
        role="status"
        @click="dismissToast(toast.id)"
      >
        <span class="chip-dot" :class="toast.kind === 'warn' ? 'pulse-dot' : ''"></span>
        <span>{{ toast.message }}</span>
      </div>
    </div>

    <!-- SVG film grain + gooey dock filter defs -->
    <svg class="film-grain" aria-hidden="true">
      <filter id="neuro-grain">
        <feTurbulence type="fractalNoise" baseFrequency="0.80" numOctaves="3" stitchTiles="stitch" />
        <feColorMatrix type="saturate" values="0" />
      </filter>
      <rect width="100%" height="100%" filter="url(#neuro-grain)" />
    </svg>

    <svg width="0" height="0" style="position: absolute" aria-hidden="true">
      <defs>
        <filter id="neuro-gooey-dock">
          <feGaussianBlur in="SourceGraphic" stdDeviation="9" result="blur" />
          <feColorMatrix
            in="blur"
            mode="matrix"
            values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 21 -9"
            result="goo"
          />
          <feComposite in="SourceGraphic" in2="goo" operator="atop" />
        </filter>
      </defs>
    </svg>
  </div>
</template>

<style scoped>
.app-root {
  position: relative;
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.underlay-canvas {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  height: 100dvh;
  z-index: var(--z-underlay);
  pointer-events: none;
  display: block;
}

.underlay-fallback {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background:
    radial-gradient(70% 55% at 18% 8%, color-mix(in srgb, var(--accent-cyan) 18%, transparent), transparent 70%),
    radial-gradient(60% 50% at 82% 92%, color-mix(in srgb, var(--accent-violet) 16%, transparent), transparent 70%),
    var(--bg-0);
}

.shell {
  position: relative;
  z-index: var(--z-deck);
  display: flex;
  flex-direction: column;
  height: 100vh;
  height: 100dvh;
  padding: 10px 12px 0;
  gap: 10px;
  transition: transform var(--dur-slow) var(--ease-out), filter var(--dur-slow) var(--ease-out),
    border-radius var(--dur-slow) var(--ease-out);
}

.workspace {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  gap: 10px;
  padding-bottom: 74px;
}

.workspace[data-layout='desktop'] {
  grid-template-columns: minmax(0, 1fr) 244px;
}

.workspace[data-layout='mobile'] {
  grid-template-columns: minmax(0, 1fr);
  place-items: center;
  padding-bottom: 78px;
}

.module-slot {
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.rail {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 12px;
  gap: 10px;
}

.rail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.rail-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rail-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}

.rail-foot {
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px solid color-mix(in srgb, var(--text-0) 8%, transparent);
  line-height: 1.45;
}

@media (max-width: 1080px) {
  .workspace[data-layout='desktop'] {
    grid-template-columns: minmax(0, 1fr);
  }
  .rail {
    display: none;
  }
}

@media (max-width: 640px) {
  .shell {
    padding: 6px 6px 0;
    gap: 6px;
  }
  .workspace {
    padding-bottom: 70px;
  }
}
</style>
