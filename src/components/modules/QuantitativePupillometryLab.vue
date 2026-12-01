<script setup>
/**
 * QuantitativePupillometryLab.vue — Module 1.
 * 60 FPS WebGL2 pupillometer: Stark–Usui curve fit, NPi 0.0–5.0, anisocoria
 * screener and mTBI concussion flags. Five built-in clinical specimens plus a
 * live camera path with a timed 200 ms torch impulse.
 */
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue'
import lensSrc from '../../shaders/pupillometry_scotoma_lens.glsl?raw'
import {
  PUPIL_SPECIMENS,
  FLASH_PROTOCOL,
  CORNEAL_WTW_MM,
  synthesizePupillogram,
  analyzeEye,
  compareBilateral,
  runPupilSpecimen,
  concussionScreen,
  starburstLimbusFit,
  diameterAt,
  velocityTrace,
  PUPIL_ENGINE_META
} from '../../engines/quantitativePupillometryEngine.js'
import { createShaderPass } from '../../engines/glslRuntime.js'
import { drawSeries, prepareCanvas, themeColors } from '../../composables/useOscilloscope.js'
import { useHardwareGatekeeper } from '../../composables/useHardwareGatekeeper.js'
import {
  useNeuroStore,
  pushLive,
  setReport,
  toast,
  isUnlocked
} from '../../composables/useNeuroStore.js'
import { putRecord, STORES } from '../../db/indexedDbNeuroVault.js'
import { fixed, clamp } from '../../engines/mathCore.js'

defineProps({ compact: { type: Boolean, default: false } })
const store = useNeuroStore()
const state = store.state
const hw = useHardwareGatekeeper()

const specimenIndex = ref(0)
const report = ref(runPupilSpecimen(PUPIL_SPECIMENS[0]))
const scanning = ref(false)
const cameraMode = ref(false)
const scanProgress = ref(0)
const cursorT = ref(null)
const liveNpi = ref(4.5)
const flashPulse = ref(0)
const saved = ref(false)
const errorMsg = ref('')

const canvasRef = ref(null)
const videoRef = ref(null)
const lensCanvas = ref(null)
const lensPass = ref(null)
let raf = 0
let scanT0 = 0
let flashTimer = 0
let lensRaf = 0
let redrawRaf = 0

const specimen = computed(() => PUPIL_SPECIMENS[specimenIndex.value])
const screenResult = computed(() => concussionScreen(report.value))
const od = computed(() => report.value.od)
const os = computed(() => report.value.os)
const bilateral = computed(() => report.value.bilateral)
const showRawTau = computed(() => isUnlocked('rawTauConstants'))
const maxSamples = computed(() => report.value.odSamples.length)
const flashTimeS = FLASH_PROTOCOL.baselineMs / 1000

function severityClass(v) {
  return v === 'CRITICAL' || v === 'URGENT' ? 'crit' : v === 'MONITOR' ? 'warn' : 'ok'
}

function flagTone(flag) {
  if (['ABNORMAL_NPI', 'PROLONGED_LATENCY', 'SLOW_MCV'].includes(flag)) return 'chip-crit'
  return 'chip-warn'
}

function applySpecimen(index) {
  specimenIndex.value = index
  report.value = runPupilSpecimen(PUPIL_SPECIMENS[index])
  saved.value = false
  cursorT.value = null
  liveNpi.value = report.value.od.npi
  pushLive({ npiScore: report.value.od.npi, pupilDiameter: report.value.od.d0 })
  setReport('lastPupil', report.value)
  toast(`Specimen loaded: ${PUPIL_SPECIMENS[index].label}`, 'info')
  redraw()
}

/** 1-tap simulator: replay the 8.2 s recording with the torch impulse. */
function runScan() {
  if (scanning.value) return
  if (cameraMode.value && !hw.camLive.value) {
    toast('Camera mode needs the sensor gatekeeper first — using the calibrated simulator', 'warn')
    cameraMode.value = false
  }
  scanning.value = true
  saved.value = false
  scanProgress.value = 0
  scanT0 = performance.now()
  const run = () => {
    const elapsed = performance.now() - scanT0
    const total = FLASH_PROTOCOL.totalMs
    const t = Math.min(elapsed / 1000, total / 1000)
    scanProgress.value = elapsed / total
    const odD = diameterAt(report.value.odSamples, t)
    const osD = diameterAt(report.value.osSamples, t)
    cursorT.value = t
    // Torch impulse envelope: 200 ms step starting at 500 ms
    const inImpulse = elapsed >= FLASH_PROTOCOL.baselineMs && elapsed <= FLASH_PROTOCOL.baselineMs + FLASH_PROTOCOL.impulseMs
    flashPulse.value = inImpulse ? 1 : 0
    pushLive({ pupilDiameter: odD, flashIntensity: inImpulse ? 1 : 0 })
    drawOscilloscope(t, { odD, osD })
    updateLens(odD, inImpulse ? 1 : 0)
    if (elapsed < total) {
      raf = requestAnimationFrame(run)
    } else {
      scanning.value = false
      scanProgress.value = 1
      flashPulse.value = 0
      liveNpi.value = report.value.od.npi
      pushLive({ npiScore: report.value.od.npi, flashIntensity: 0 })
      updateLens(report.value.od.d0, 0)
      if (hw.summary.value.torchSupported) hw.pulseTorch(false)
      persistScan()
    }
  }
  raf = requestAnimationFrame(run)
}

async function persistScan() {
  try {
    await putRecord(STORES.PUPILLOMETRY, {
      specimenId: report.value.specimenId,
      label: report.value.label,
      od: {
        npi: od.value.npi,
        band: od.value.band,
        d0: od.value.d0,
        dMin: od.value.dMin,
        chPercent: od.value.chPercent,
        tauLatMs: od.value.tauLatMs,
        cv: od.value.cv,
        mcv: od.value.mcv,
        dv: od.value.dv,
        t75: od.value.t75
      },
      os: {
        npi: os.value.npi,
        band: os.value.band,
        d0: os.value.d0,
        dMin: os.value.dMin,
        chPercent: os.value.chPercent,
        tauLatMs: os.value.tauLatMs,
        cv: os.value.cv,
        mcv: os.value.mcv,
        dv: os.value.dv,
        t75: os.value.t75
      },
      bilateral: bilateral.value,
      concussion: screenResult.value,
      engine: PUPIL_ENGINE_META.name,
      capturedAt: Date.now()
    })
    saved.value = true
  } catch (err) {
    errorMsg.value = err.message
  }
}

function drawOscilloscope(t = null, live = null) {
  if (!canvasRef.value) return
  const prep = prepareCanvas(canvasRef.value, 190)
  if (!prep) return
  const { ctx, w, h } = prep
  const colors = themeColors()
  const odPoints = report.value.odSamples.map((s) => ({ x: s.t, y: s.d }))
  const osPoints = report.value.osSamples.map((s) => ({ x: s.t, y: s.d }))
  const series = [
    { points: odPoints, color: colors.cyan, width: 1.8, fill: true },
    { points: osPoints, color: colors.violet, width: 1.4, dash: [4, 2] }
  ]
  const markers = [
    { x: flashTimeS, vertical: true, color: colors.amber, label: '200 ms torch' },
    { x: od.value.nadirS ?? flashTimeS + 1, vertical: true, color: colors.crimson, label: 'Dmin' }
  ]
  let cursor = null
  if (t !== null && live) {
    cursor = {
      x: t,
      points: [
        { y: live.odD, color: colors.cyan },
        { y: live.osD, color: colors.violet }
      ],
      label: `${t.toFixed(2)} s · OD ${live.odD.toFixed(2)} / OS ${live.osD.toFixed(2)} mm`
    }
  }
  drawSeries(ctx, w, h, series, {
    colors,
    yDomain: [1.2, 6.6],
    xDomain: [0, FLASH_PROTOCOL.totalMs / 1000],
    yLabel: 'Pupil Ø mm',
    xLabel: 't (s)',
    bands: [{ from: 2.9, to: 4.9, color: colors.emerald, opacity: 0.055, label: 'normocoria 2.9–4.9 mm' }],
    cursor,
    markers: t !== null ? markers : markers.filter((m) => m.x === flashTimeS)
  })
}

function updateLens(diameterMm, flashIntensity) {
  if (!lensPass.value) return
  lensPass.value.setUniforms({
    u_mode: 0,
    u_pupilDiameterMm: diameterMm,
    u_limbusDiameterMm: CORNEAL_WTW_MM,
    u_flashIntensity: flashIntensity,
    u_edgeConfidence: 0.96,
    u_lookOffset: [0.02, -0.01]
  })
}

function initLens() {
  if (!lensCanvas.value) return
  if (lensPass.value) {
    lensPass.value.dispose()
    lensPass.value = null
  }
  const pass = createShaderPass(lensCanvas.value, lensSrc, {
    maxPixelRatio: 1.5,
    fpsCap: 60,
    uniforms: {
      u_mode: 0,
      u_pupilDiameterMm: report.value.od.d0,
      u_limbusDiameterMm: CORNEAL_WTW_MM,
      u_flashIntensity: 0,
      u_edgeConfidence: 0.96,
      u_lookOffset: [0.02, -0.01],
      u_csdProgress: 0,
      u_auraFlickerHz: 10,
      u_scotomaRadius: 0.5
    }
  })
  if (pass.init() === 'running') {
    pass.start()
    lensPass.value = pass
  } else {
    errorMsg.value = pass.error ?? 'lens shader unavailable'
  }
}

function onCanvasPointer(e) {
  const rect = canvasRef.value.getBoundingClientRect()
  const pad = { l: 34, r: 10 }
  const frac = clamp((e.clientX - rect.left - pad.l) / (rect.width - pad.l - pad.r), 0, 1)
  const t = frac * (FLASH_PROTOCOL.totalMs / 1000)
  cursorT.value = t
  drawOscilloscope(t, {
    odD: diameterAt(report.value.odSamples, t),
    osD: diameterAt(report.value.osSamples, t)
  })
  updateLens(diameterAt(report.value.odSamples, t), 0)
}

function redraw() {
  cancelAnimationFrame(redrawRaf)
  redrawRaf = requestAnimationFrame(() => drawOscilloscope(cursorT.value, null))
  if (lensPass.value) updateLens(cursorT.value === null ? report.value.od.d0 : diameterAt(report.value.odSamples, cursorT.value), 0)
}

/** Live camera preview with a timed hardware torch impulse. */
async function toggleCamera() {
  if (cameraMode.value) {
    cameraMode.value = false
    lensPass.value?.start()
    return
  }
  const stream = await hw.requestCamera()
  if (!stream) {
    cameraMode.value = false
    toast('Camera unavailable — simulator remains active', 'warn')
    return
  }
  cameraMode.value = true
  lensPass.value?.stop()
  await nextTick()
  if (videoRef.value) {
    videoRef.value.srcObject = stream
    await videoRef.value.play().catch(() => {})
  }
}

async function torchImpulse() {
  flashPulse.value = 1
  const ok = await hw.pulseTorch(true)
  flashTimer = window.setTimeout(async () => {
    flashPulse.value = 0
    if (ok) await hw.pulseTorch(false)
  }, FLASH_PROTOCOL.impulseMs)
  hw.haptic([25])
}

const starburst = computed(() => starburstLimbusFit(report.value.odSamples, Math.round((cursorT.value ?? 1.2) * 60), 36, 11))
const velocityStats = computed(() => {
  const vel = velocityTrace(report.value.odSamples)
  return { min: Math.min(...vel), max: Math.max(...vel) }
})

function npiColor(npi) {
  return npi >= 3 ? 'var(--accent-emerald)' : npi >= 1 ? 'var(--accent-amber)' : 'var(--accent-crimson)'
}

watch(
  () => state.theme,
  () => nextTick(redraw)
)

onMounted(async () => {
  setReport('lastPupil', report.value)
  pushLive({ npiScore: report.value.od.npi })
  await nextTick()
  drawOscilloscope()
  initLens()
  window.addEventListener('resize', redraw)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  cancelAnimationFrame(redrawRaf)
  window.clearTimeout(flashTimer)
  window.removeEventListener('resize', redraw)
  lensPass.value?.dispose()
})
</script>

<template>
  <div class="module">
    <div class="module-head">
      <div>
        <p class="eyebrow">Module 01 · Oculomotor</p>
        <h2>Quantitative Pupillometry — NPi &amp; Concussion PLR</h2>
        <p class="tiny dim">
          Stark–Usui servomechanism fit at {{ PUPIL_ENGINE_META.samplesPerSecond }} Hz · corneal white-to-white
          {{ CORNEAL_WTW_MM }} mm calibration · NPi 0.0–5.0
        </p>
      </div>
      <div class="head-actions">
        <span class="chip" :class="screenResult.score >= 5 ? 'chip-crit' : screenResult.score >= 3 ? 'chip-warn' : 'chip-ok'">
          <i class="chip-dot"></i>mTBI screen {{ screenResult.score }}/{{ screenResult.maxScore }}
        </span>
        <button class="btn btn-sm" @click="toggleCamera">
          {{ cameraMode ? '◉ Camera off' : '◉ Live camera' }}
        </button>
        <button class="btn btn-sm btn-primary" :disabled="scanning" @click="runScan">
          {{ scanning ? `Scanning ${(scanProgress * 100).toFixed(0)} %` : '▶ Run 8.2 s PLR scan' }}
        </button>
      </div>
    </div>

    <div class="module-body scroll-y">
      <section class="specimens">
        <p class="eyebrow" style="margin-bottom: 6px">1-tap clinical specimens</p>
        <div class="specimen-row">
          <button
            v-for="(spec, i) in PUPIL_SPECIMENS"
            :key="spec.id"
            class="specimen"
            :class="{ active: specimenIndex === i }"
            :data-severity="spec.severity"
            @click="applySpecimen(i)"
          >
            <span class="chip" :class="spec.severity === 'CRITICAL' ? 'chip-crit' : spec.severity === 'ABNORMAL' ? 'chip-warn' : 'chip-ok'">
              {{ spec.severity }}
            </span>
            <strong>{{ spec.label }}</strong>
            <em>{{ spec.clinicalNote }}</em>
          </button>
        </div>
      </section>

      <div class="grid-main">
        <div class="col gap-3">
          <div class="glass-card">
            <div class="card-head">
              <div>
                <p class="eyebrow">Bilateral pupillogram · 60 FPS</p>
                <strong class="small">{{ report.label }}</strong>
              </div>
              <div class="row gap-2">
                <span class="chip chip-info"><i class="chip-dot"></i>OD</span>
                <span class="chip chip-violet"><i class="chip-dot"></i>OS</span>
                <span v-if="saved" class="chip chip-ok">vault ✓</span>
              </div>
            </div>
            <div class="canvas-frame" style="height: 200px">
              <canvas ref="canvasRef" style="height: 200px" @pointermove="onCanvasPointer"></canvas>
              <div class="canvas-overlay">
                <div class="row-between">
                  <span>PLR · {{ CORNEAL_WTW_MM }} mm axis</span>
                  <span>{{ flashPulse ? 'TORCH ON' : 'torch idle' }}</span>
                </div>
              </div>
            </div>
            <div class="progress-line">
              <div class="bar">
                <div class="bar-fill" :style="{ width: `${scanProgress * 100}%` }"></div>
              </div>
              <span class="tiny dim mono">{{ (scanProgress * 100).toFixed(0) }} %</span>
            </div>
          </div>

          <div class="grid-4">
            <div class="glass-card metric-card">
              <p class="metric-label">OD NPi</p>
              <p class="metric-value" :style="{ color: npiColor(od.npi) }">
                {{ od.npi.toFixed(2) }}<span class="metric-unit">/ 5</span>
              </p>
              <p class="tiny dim">{{ od.band }}</p>
            </div>
            <div class="glass-card metric-card">
              <p class="metric-label">OS NPi</p>
              <p class="metric-value" :style="{ color: npiColor(os.npi) }">
                {{ os.npi.toFixed(2) }}<span class="metric-unit">/ 5</span>
              </p>
              <p class="tiny dim">{{ os.band }}</p>
            </div>
            <div class="glass-card metric-card">
              <p class="metric-label">Δ Anisocoria</p>
              <p class="metric-value" :class="bilateral.deltaD0 >= 1 ? 'crit' : bilateral.deltaD0 >= 0.4 ? 'warn' : 'ok'">
                {{ bilateral.deltaD0.toFixed(2) }}<span class="metric-unit">mm</span>
              </p>
              <p class="tiny dim">{{ bilateral.verdict.replaceAll('_', ' ') }}</p>
            </div>
            <div class="glass-card metric-card">
              <p class="metric-label">Δ NPi</p>
              <p class="metric-value" :class="bilateral.deltaNpi >= 0.7 ? 'crit' : 'ok'">
                {{ bilateral.deltaNpi.toFixed(2) }}
              </p>
              <p class="tiny dim">{{ bilateral.icpRisk.replaceAll('_', ' ') }}</p>
            </div>
          </div>

          <div class="glass-card">
            <div class="card-head">
              <p class="eyebrow">7 canonical PLR biometrics — OD / OS</p>
              <span class="chip" :class="`chip-${severityClass(bilateral.severity)}`">{{ bilateral.severity }}</span>
            </div>
            <table class="data-table">
              <thead>
                <tr>
                  <th>Biometric</th>
                  <th class="num">OD</th>
                  <th class="num">OS</th>
                  <th>Normal</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Baseline diameter D₀</td>
                  <td class="num">{{ od.d0.toFixed(2) }} mm</td>
                  <td class="num">{{ os.d0.toFixed(2) }} mm</td>
                  <td class="dim">2.9–4.9 mm</td>
                </tr>
                <tr>
                  <td>Minimum diameter D<sub>min</sub></td>
                  <td class="num">{{ od.dMin.toFixed(2) }} mm</td>
                  <td class="num">{{ os.dMin.toFixed(2) }} mm</td>
                  <td class="dim">&lt; D₀</td>
                </tr>
                <tr>
                  <td>Constriction CH %</td>
                  <td class="num" :class="od.chPercent < 28 ? 'crit' : ''">{{ od.chPercent.toFixed(1) }} %</td>
                  <td class="num" :class="os.chPercent < 28 ? 'crit' : ''">{{ os.chPercent.toFixed(1) }} %</td>
                  <td class="dim">28–45 %</td>
                </tr>
                <tr>
                  <td>Latency τ<sub>lat</sub></td>
                  <td class="num" :class="od.tauLatMs > 250 ? 'crit' : 'ok'">{{ od.tauLatMs.toFixed(0) }} ms</td>
                  <td class="num" :class="os.tauLatMs > 250 ? 'crit' : 'ok'">{{ os.tauLatMs.toFixed(0) }} ms</td>
                  <td class="dim">180–230 ms</td>
                </tr>
                <tr>
                  <td>Avg constriction velocity</td>
                  <td class="num">{{ od.cv.toFixed(2) }} mm/s</td>
                  <td class="num">{{ os.cv.toFixed(2) }} mm/s</td>
                  <td class="dim">&gt; 1.2 mm/s</td>
                </tr>
                <tr>
                  <td>Max constriction velocity MCV</td>
                  <td class="num" :class="od.mcv < 2.5 ? 'crit' : 'ok'">{{ od.mcv.toFixed(2) }} mm/s</td>
                  <td class="num" :class="os.mcv < 2.5 ? 'crit' : 'ok'">{{ os.mcv.toFixed(2) }} mm/s</td>
                  <td class="dim">&gt; 2.50 mm/s</td>
                </tr>
                <tr>
                  <td>Dilation velocity DV</td>
                  <td class="num" :class="od.dv < 0.35 ? 'warn' : 'ok'">{{ od.dv.toFixed(2) }} mm/s</td>
                  <td class="num" :class="os.dv < 0.35 ? 'warn' : 'ok'">{{ os.dv.toFixed(2) }} mm/s</td>
                  <td class="dim">&gt; 0.35 mm/s</td>
                </tr>
                <tr>
                  <td>T<sub>75</sub> redilation</td>
                  <td class="num" :class="od.t75 > 4 ? 'crit' : 'ok'">{{ od.t75.toFixed(2) }} s</td>
                  <td class="num" :class="os.t75 > 4 ? 'crit' : 'ok'">{{ os.t75.toFixed(2) }} s</td>
                  <td class="dim">1.2–3.5 s</td>
                </tr>
                <tr v-if="showRawTau">
                  <td>τ<sub>c</sub> sphincter / τ<sub>d</sub> dilator</td>
                  <td class="num">{{ od.tauC.toFixed(3) }} s</td>
                  <td class="num">{{ os.tauC.toFixed(3) }} s</td>
                  <td class="dim">Pro MD unlock</td>
                </tr>
                <tr v-if="showRawTau">
                  <td>Fit R² (LM damped Gauss–Newton)</td>
                  <td class="num">{{ od.fitR2.toFixed(4) }}</td>
                  <td class="num">{{ os.fitR2.toFixed(4) }}</td>
                  <td class="dim">≥ 0.97 expected</td>
                </tr>
              </tbody>
            </table>
            <p v-if="!showRawTau" class="tiny dim" style="margin-top: 8px">
              Raw τ<sub>c</sub>/τ<sub>d</sub> servomechanism constants are available on the Pro MD tier.
            </p>
          </div>
        </div>

        <div class="col gap-3">
          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">36-ray starburst limbus tracker</p>
            <div class="canvas-frame lens-frame">
              <canvas ref="lensCanvas" style="height: 178px"></canvas>
              <video v-if="cameraMode" ref="videoRef" class="cam-video" muted playsinline autoplay></video>
              <div class="canvas-overlay">
                <span>{{ cameraMode ? 'LIVE CAMERA' : 'SIMULATED LIMBUS' }}</span>
                <span>{{ starburst.pupilDiameterMm.toFixed(2) }} / {{ starburst.limbusDiameterMm.toFixed(2) }} mm</span>
              </div>
            </div>
            <div class="row gap-2" style="margin-top: 8px; flex-wrap: wrap">
              <span class="chip chip-info">conf {{ (starburst.subPixelConfidence * 100).toFixed(1) }}%</span>
              <span class="chip">ecc {{ starburst.ellipseEccentricity.toFixed(3) }}</span>
              <span class="chip">{{ starburst.calibrationMmPerPx }} mm/px</span>
              <button class="btn btn-sm" @click="torchImpulse">☀ Torch impulse 200 ms</button>
            </div>
          </div>

          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">Anisocoria &amp; ICP screener</p>
            <p class="small" style="line-height: 1.45">{{ bilateral.emergency }}</p>
            <div class="divider" style="margin: 9px 0"></div>
            <div class="kv"><span class="dim tiny">Larger pupil</span><strong class="mono small">{{ bilateral.largerSide }} ({{ Math.max(od.d0, os.d0).toFixed(2) }} mm)</strong></div>
            <div class="kv"><span class="dim tiny">Lower NPi</span><strong class="mono small">{{ bilateral.smallerNpiSide }}</strong></div>
            <div class="kv"><span class="dim tiny">PD ratio</span><strong class="mono small">{{ bilateral.pdRatio.toFixed(3) }}</strong></div>
            <div class="kv"><span class="dim tiny">ICP signal</span><strong class="mono small">{{ bilateral.icpRisk.replaceAll('_', ' ') }}</strong></div>
            <div class="divider" style="margin: 9px 0"></div>
            <p class="eyebrow" style="margin-bottom: 5px">Flagged flags</p>
            <div class="row gap-1 wrap">
              <span v-for="flag in [...new Set([...od.flags, ...os.flags])]" :key="flag" class="chip" :class="flagTone(flag)">
                {{ flag.replaceAll('_', ' ') }}
              </span>
              <span v-if="!od.flags.length && !os.flags.length" class="chip chip-ok">all normative</span>
            </div>
          </div>

          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">Concussion (mTBI) screen</p>
            <div class="bar" style="margin-bottom: 8px">
              <div
                class="bar-fill"
                :class="screenResult.score >= 5 ? 'crit' : screenResult.score >= 3 ? 'warn' : 'ok'"
                :style="{ width: `${(screenResult.score / screenResult.maxScore) * 100}%` }"
              ></div>
            </div>
            <ul class="tiny" style="line-height: 1.55">
              <li v-for="c in screenResult.contributors" :key="c">{{ c }}</li>
              <li v-if="!screenResult.contributors.length" class="dim">No autonomic pupillary flag detected.</li>
            </ul>
            <p class="small" style="margin-top: 7px">{{ screenResult.recommendation }}</p>
            <button class="btn btn-sm btn-block" style="margin-top: 8px" @click="persistScan">
              Save specimen to vault
            </button>
          </div>

          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">Engine telemetry</p>
            <div class="kv"><span class="dim tiny">Samples</span><strong class="mono small">{{ maxSamples }} @ 60 Hz</strong></div>
            <div class="kv"><span class="dim tiny">Peak constriction slope</span><strong class="mono small">{{ velocityStats.min.toFixed(2) }} mm/s</strong></div>
            <div class="kv"><span class="dim tiny">Torch envelope</span><strong class="mono small">200 ms step</strong></div>
            <div class="kv"><span class="dim tiny">Fit model</span><strong class="mono small">exp((t/τ)^β)</strong></div>
            <p class="tiny dim" style="margin-top: 7px">{{ PUPIL_ENGINE_META.fitModel }}</p>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.module {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}

.module-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid color-mix(in srgb, var(--text-0) 8%, transparent);
  flex-wrap: wrap;
}
.module-head h2 {
  font-size: 16px;
  margin: 2px 0 3px;
}
.head-actions {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.module-body {
  flex: 1 1 auto;
  min-height: 0;
  padding: 12px 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.specimen-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(186px, 1fr));
  gap: 7px;
}

.specimen {
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-items: flex-start;
  text-align: left;
  padding: 8px 10px;
  border-radius: var(--r-xs);
  background: color-mix(in srgb, var(--bg-0) 42%, transparent);
  border: 1px solid color-mix(in srgb, var(--text-0) 9%, transparent);
  transition: border-color var(--dur-fast), background var(--dur-fast), transform var(--dur-fast);
}
.specimen:hover {
  border-color: color-mix(in srgb, var(--accent-cyan) 48%, transparent);
  transform: translateY(-1px);
}
.specimen.active {
  border-color: color-mix(in srgb, var(--accent-cyan) 72%, transparent);
  background: color-mix(in srgb, var(--accent-cyan) 11%, transparent);
  box-shadow: 0 6px 20px -12px color-mix(in srgb, var(--accent-cyan) 90%, transparent);
}
.specimen strong {
  font-size: 11.5px;
  font-weight: 640;
  line-height: 1.25;
}
.specimen em {
  font-style: normal;
  font-size: 10px;
  color: var(--text-2);
  line-height: 1.35;
}

.grid-main {
  display: grid;
  grid-template-columns: minmax(0, 1.62fr) minmax(288px, 1fr);
  gap: 12px;
  align-items: start;
}

.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}

.progress-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
.progress-line .bar {
  flex: 1;
}

.metric-card {
  padding: 9px 11px;
}

.lens-frame {
  height: 178px;
  position: relative;
}
.cam-video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0.55;
  mix-blend-mode: screen;
  pointer-events: none;
}

.kv {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 2.5px 0;
}

@media (max-width: 1180px) {
  .grid-main {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 640px) {
  .module-head {
    padding: 9px 11px;
  }
  .module-body {
    padding: 9px 10px 16px;
  }
  .module-head h2 {
    font-size: 13.5px;
  }
}
</style>
