<script setup>
/**
 * VestibularBppvScat6Lab.vue — Module 2.
 * 3D quaternion semicircular-canal otoconia solver, guided Epley / Lempert
 * barbecue-roll coach with ±12° gating and 30 s settling timers, nystagmus
 * differential matrix, vHIT VOR gain, VOMS provocation and SCAT6 / Maddocks.
 */
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick, reactive } from 'vue'
import {
  EPLEY_STEPS,
  LEMPERT_STEPS,
  EPLEY_TOLERANCE_DEG,
  EPLEY_DWELL_FRACTION,
  SETTLE_SECONDS,
  createEpleyState,
  epleyTick,
  simulateHeadTrace,
  headError,
  canalStateFromEuler,
  NYSTAGMUS_PATTERNS,
  nystagmusTrace,
  classifyNystagmus,
  VOMS_ITEMS,
  VOMS_NPC_ABNORMAL_CM,
  scoreVoms,
  SCAT6_SYMPTOMS,
  scoreScat6,
  MADDOCKS_QUESTIONS,
  MADDOCKS_MONTHS,
  scoreMaddocks,
  buildVestibularSession
} from '../../engines/vestibularBppvScat6Engine.js'
import {
  CANAL_PLANES,
  canalGravityProjections,
  otoconiaAngularVelocity,
  stokesCoefficient,
  vhitGain,
  OTOCONIA_CONSTANTS
} from '../../engines/rustNeuroBridge.js'
import { quat } from '../../engines/mathCore.js'
import {
  prepareCanvas,
  themeColors,
  drawSeries,
  drawWireframe,
  canalArcPoints,
  pointAlong
} from '../../composables/useOscilloscope.js'
import { useHardwareGatekeeper } from '../../composables/useHardwareGatekeeper.js'
import { useNeuroStore, pushLive, setReport, toast } from '../../composables/useNeuroStore.js'
import { putRecord, STORES } from '../../db/indexedDbNeuroVault.js'
import { fixed, clamp, round } from '../../engines/mathCore.js'

defineProps({ compact: { type: Boolean, default: false } })
const store = useNeuroStore()
const state = store.state
const hw = useHardwareGatekeeper()

const tab = ref('epley')
const maneuver = ref('epley')
const canalKey = ref('rightPosterior')
const epley = ref(createEpleyState('epley'))
const simulated = ref(true)
const liveEuler = reactive({ alpha: 45, beta: -20, gamma: 45 })
const channel = ref('alpha')
const canvasRef = ref(null)
const nystagmusCanvas = ref(null)
const vhitCanvas = ref(null)
const coef = stokesCoefficient()

let raf = 0
let lastT = 0
let traceIdx = 0
let trace = simulateHeadTrace('epley', 96, { seed: 4242, jitterDeg: 4.0 })
// The simulated patient does not follow a canned timeline — the operator drives
// the maneuver and the virtual patient aligns to the CURRENT step after a short
// reaction lag, exactly like a coached subject.
const patient = reactive({ alpha: 45, beta: -20, gamma: 45 })
const GUIDE_SECONDS = 60
const guide = ref({ elapsed: 0, speed: 1, running: false, aligned: false })
let alignClock = 0
let rngState = 0x9e3779b9

function seededNoise(amp) {
  rngState = (rngState * 1664525 + 1013904223) >>> 0
  return ((rngState / 4294967296) * 2 - 1) * amp
}

/** Move the virtual patient toward a target euler with a 1.2 s alignment lag. */
function alignPatient(target, dt) {
  const lag = 1.2
  const k = clamp(dt / lag, 0, 1)
  patient.alpha += (target.alpha - patient.alpha) * k
  patient.beta += (target.beta - patient.beta) * k
  patient.gamma += (target.gamma - patient.gamma) * k
}

let lastStepIndex = 0
const steps = computed(() => (maneuver.value === 'lempert' ? LEMPERT_STEPS : EPLEY_STEPS))
const step = computed(() => steps.value[clamp(epley.value.stepIndex, 0, steps.value.length - 1)])
const canal = computed(() => canalKey.value)

const gravity = computed(() => {
  const q = quat.fromEuler(liveEuler.alpha, liveEuler.beta, liveEuler.gamma)
  return canalGravityProjections(q)
})

const canalProjections = computed(() => gravity.value.canals)

const selectedCanal = computed(() => canalProjections.value[canalKey.value])

/** Otoconia arc geometry in world space for the wireframe. */
const canalArcs = computed(() => {
  const arc = canalArcPoints(1.0, 22, 60, 'xy')
  const arcH = canalArcPoints(0.86, -18, 60, 'xz')
  return { posterior: arc, horizontal: arcH }
})

const otoconiaPos = computed(() => pointAlong(canalArcs.value.posterior, clamp(epley.value.phi / 270, 0, 1)))

const angularVelocity = computed(() =>
  otoconiaAngularVelocity(epley.value.phi, selectedCanal.value?.tiltDeg ?? 0, coef)
)

/* ---------------- nystagmus ---------------- */
const nystagmusId = ref('posterior-canalithiasis')
const nystagmusPattern = computed(() => NYSTAGMUS_PATTERNS.find((p) => p.id === nystagmusId.value))
const nystagmusSamples = computed(() => nystagmusTrace(nystagmusPattern.value, 30, 60))
const classified = computed(() =>
  classifyNystagmus({
    direction: nystagmusId.value.startsWith('horizontal') ? 'horizontal' : 'vertical',
    latencyS: nystagmusId.value === 'central-downbeat' ? 0 : 4,
    durationS: nystagmusPattern.value.durationS,
    torsional: nystagmusId.value === 'posterior-canalithiasis',
    verticalOnly: nystagmusId.value === 'central-downbeat',
    beatsTowardGround: nystagmusId.value === 'horizontal-geotropic'
  })
)

/* ---------------- vHIT ---------------- */
const vhitHead = ref([120, 260, 180, 90, -60, -140, -190, -100])
const vhitEye = ref([116, 248, 176, 95, -55, -128, -172, -96])
const vhitResult = computed(() => vhitGain(vhitHead.value, vhitEye.value))
const vhitPreset = ref('normal')
const VHIT_PRESETS = {
  normal: { head: [120, 260, 180, 90, -60, -140, -190, -100], eye: [116, 248, 176, 95, -55, -128, -172, -96] },
  'left-deficit': { head: [-120, -250, -210, -140, 40, 120, 170, 60], eye: [-70, -150, -128, -86, 38, 114, 168, 58] },
  'catchup-saccades': { head: [140, 280, 200, 100], eye: [40, 90, 60, 30] }
}
function loadVhit(id) {
  vhitPreset.value = id
  vhitHead.value = VHIT_PRESETS[id].head
  vhitEye.value = VHIT_PRESETS[id].eye
  drawVhit()
}

/* ---------------- VOMS + SCAT6 + Maddocks ---------------- */
const vomsBaseline = ref(1)
const vomsRatings = reactive({})
const vomsNpc = ref(4.5)
const vomsResult = computed(() => scoreVoms(vomsBaseline.value, vomsRatings, vomsNpc.value))

const scatSeverities = reactive({})
const scatResult = computed(() => scoreScat6(scatSeverities))
function loadScatPreset(kind) {
  for (const s of SCAT6_SYMPTOMS) delete scatSeverities[s.id]
  const presets = {
    clear: {},
    moderate: { headache: 3, dizziness: 3, fog: 2, concentrate: 2, fatigue: 2, light: 1, noise: 1 },
    severe: { headache: 5, pressure: 4, neck: 3, nausea: 2, dizziness: 5, blurred: 3, balance: 4, light: 4, noise: 3, slowed: 4, fog: 4, concentrate: 5, memory: 3, fatigue: 4, confusion: 2, drowsy: 3, emotion: 2, irritable: 3, sad: 2, nervous: 3, sleep: 3, dontlook: 4 }
  }
  Object.assign(scatSeverities, presets[kind] ?? {})
}

const maddocks = reactive({
  venue: true,
  half: true,
  scorer: false,
  lastWin: true,
  monthIndex: 5,
  countdownCorrect: false
})
const maddocksResult = computed(() => scoreMaddocks({ ...maddocks }))
function loadMaddocksPreset(kind) {
  const presets = {
    intact: { venue: true, half: true, scorer: true, lastWin: true, monthIndex: 5, countdownCorrect: true },
    concussed: { venue: true, half: false, scorer: true, lastWin: false, monthIndex: 5, countdownCorrect: false }
  }
  Object.assign(maddocks, presets[kind])
}

/* ---------------- animation loop ---------------- */
function frame(now) {
  if (!lastT) lastT = now
  const dt = Math.min((now - lastT) / 1000, 0.05)
  lastT = now

  if (simulated.value) {
    if (guide.value.running) {
      guide.value.elapsed = Math.min(GUIDE_SECONDS, guide.value.elapsed + dt * guide.value.speed)
      if (guide.value.elapsed >= GUIDE_SECONDS) {
        guide.value.running = false
        guide.value.elapsed = 0
      }
    }
    alignPatient(step.value.targets, dt)
    const jitterScale = 1.6
    liveEuler.alpha = patient.alpha + seededNoise(jitterScale)
    liveEuler.beta = patient.beta + seededNoise(jitterScale)
    liveEuler.gamma = patient.gamma + seededNoise(jitterScale)
    traceIdx = Math.round(guide.value.elapsed * 20) % trace.length
  } else {
    const sample = hw.hw.imuSample
    liveEuler.alpha = sample.alpha
    liveEuler.beta = sample.beta
    liveEuler.gamma = sample.gamma
  }

  // Advance the maneuver: 1× in live mode, 1× in simulation
  epley.value = epleyTick(epley.value, { ...liveEuler }, dt)
  guide.value.aligned = epley.value.wellPositioned
  if (simulated.value && epley.value.stepIndex !== lastStepIndex) {
    if (epley.value.stepIndex > lastStepIndex) hw.haptic(steps.value[epley.value.stepIndex - 1]?.haptic ?? [40, 60, 40])
    lastStepIndex = epley.value.stepIndex
  }
  pushLive({ gyroTilt: [liveEuler.gamma / 45, liveEuler.beta / 90] })
  if (epley.value.completed && !savedSession.value) {
    savedSession.value = true
    persistSession()
  }
  drawScene()
  raf = requestAnimationFrame(frame)
}

function drawScene() {
  if (!canvasRef.value) return
  const prep = prepareCanvas(canvasRef.value, 250)
  if (!prep) return
  const { ctx, w, h } = prep
  const colors = themeColors()
  const yaw = (liveEuler.gamma * Math.PI) / 180
  const pitch = (-liveEuler.beta * Math.PI) / 180 + 0.34

  // Head reference axes
  const axes = [
    { points: [{ x: 0, y: 0, z: 0 }, { x: 1.25, y: 0, z: 0 }], color: colors.crimson, width: 1, opacity: 0.5 },
    { points: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 1.25, z: 0 }], color: colors.emerald, width: 1, opacity: 0.5 },
    { points: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1.25 }], color: colors.cyan, width: 1, opacity: 0.5 }
  ]
  // Posterior + horizontal canal arcs
  const posteriorArc = {
    points: canalArcs.value.posterior,
    color: canalKey.value.includes('Posterior') || canalKey.value.includes('posterior') ? colors.amber : colors.cyan,
    width: 2.2,
    glow: true,
    opacity: 0.92
  }
  const horizontalArc = { points: canalArcs.value.horizontal, color: colors.violet, width: 1.5, opacity: 0.55, dash: [4, 3] }
  // Utricle ellipsoid hint
  const utriclePts = []
  for (let i = 0; i <= 28; i++) {
    const a = (i / 28) * Math.PI * 2
    utriclePts.push({ x: 0.34 * Math.cos(a), y: -0.95 + 0.16 * Math.sin(a) * 0.6, z: 0.34 * Math.sin(a) })
  }
  const utricle = { points: utriclePts, color: colors.emerald, width: 1.2, opacity: 0.5 }
  // Ampulla marker at arc start
  const ampulla = { points: [canalArcs.value.posterior[0], canalArcs.value.posterior[2]], color: colors.crimson, width: 3.4, opacity: 0.9 }
  // Gravity vector
  const gHead = gravity.value.gravityHead
  const grav = {
    points: [{ x: 0, y: 0, z: 0 }, { x: gHead[0] * 1.15, y: gHead[1] * 1.15, z: gHead[2] * 1.15 }],
    color: colors.amber,
    width: 1.6,
    opacity: 0.75,
    dash: [5, 4]
  }
  // Debris trail
  const trail = []
  for (let i = 0; i <= 24; i++) trail.push(pointAlong(canalArcs.value.posterior, (epley.value.phi / 270) * (i / 24)))
  const trailSeg = { points: trail, color: colors.crimson, width: 2.4, opacity: 0.85, glow: true }

  const proj = drawWireframe(ctx, w, h, [...axes, horizontalArc, utricle, posteriorArc, grav, ampulla, trailSeg], yaw, pitch, { colors, scale: 0.66 })

  // Otoconia cluster (golden) projected through the same camera
  const scale = proj.s
  const op = otoconiaPos.value
  const yw = Math.cos(yaw)
  const sy = Math.sin(yaw)
  const cp = Math.cos(pitch)
  const sp = Math.sin(pitch)
  const x1 = op.x * yw - op.z * sy
  const z1 = op.x * sy + op.z * yw
  const y1 = op.y * cp - z1 * sp
  const z2 = op.y * sp + z1 * cp
  const persp = 1 / (1 + z2 * 0.0022)
  const px = proj.cx + x1 * scale * persp
  const py = proj.cy + y1 * scale * persp

  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + epley.value.phi * 0.06
    const r = 3.4 + (i % 3) * 1.5
    ctx.save()
    ctx.beginPath()
    ctx.arc(px + Math.cos(a) * r, py + Math.sin(a) * r, 1.9 + (i % 2) * 0.7, 0, Math.PI * 2)
    ctx.fillStyle = '#f7c948'
    ctx.shadowColor = '#f7c948'
    ctx.shadowBlur = 9
    ctx.fill()
    ctx.restore()
  }

  // HUD text
  ctx.save()
  ctx.font = '9px ui-monospace, monospace'
  ctx.fillStyle = colors.dim
  ctx.fillText(`φ ${epley.value.phi.toFixed(1)}° / 270°`, 8, 14)
  ctx.fillText(`settle ${(epley.value.settlingProgress * 100).toFixed(0)} %`, 8, 26)
  ctx.fillText(`θ err ${epley.value.error.angleDeg.toFixed(1)}° (tol ±${EPLEY_TOLERANCE_DEG}°)`, 8, 38)
  ctx.fillText(`v ${angularVelocity.value.toFixed(2)} °/s`, 8, 50)
  ctx.restore()
}

function drawChannelChart() {
  if (!canvasRef.value) return
  // channel trace uses the same canvas region? We keep a dedicated chart below.
}

/* ---------------- 6-channel head trace chart ---------------- */
const traceCanvas = ref(null)
function drawTrace() {
  if (!traceCanvas.value) return
  const prep = prepareCanvas(traceCanvas.value, 110)
  if (!prep) return
  const { ctx, w, h } = prep
  const colors = themeColors()
  const pick = (fn) => trace.filter((_, i) => i % 6 === 0).map((s) => ({ x: s.t, y: fn(s) }))
  drawSeries(
    ctx,
    w,
    h,
    [
      { points: pick((s) => s.alpha), color: colors.cyan, width: 1.4 },
      { points: pick((s) => s.beta), color: colors.violet, width: 1.4 },
      { points: pick((s) => s.gamma), color: colors.emerald, width: 1.4 }
    ],
    { colors, yDomain: [-180, 180], yLabel: 'deg', xLabel: 's', grid: true, divisions: 4 }
  )
  // live cursor
  const now = guide.value.elapsed
  ctx.save()
  ctx.strokeStyle = colors.amber
  ctx.setLineDash([3, 3])
  ctx.beginPath()
  const px = 34 + ((now / trace[trace.length - 1].t) * (w - 44))
  ctx.moveTo(px, 10)
  ctx.lineTo(px, h - 20)
  ctx.stroke()
  ctx.restore()
}

function drawNystagmus() {
  if (!nystagmusCanvas.value) return
  const prep = prepareCanvas(nystagmusCanvas.value, 120)
  if (!prep) return
  const { ctx, w, h } = prep
  const colors = themeColors()
  const pts = nystagmusSamples.value.map((s) => ({ x: s.t, y: s.velocity }))
  drawSeries(ctx, w, h, [{ points: pts, color: nystagmusPattern.value.redFlag ? colors.crimson : colors.cyan, width: 1.5, fill: true }], {
    colors,
    yDomain: [0, 14],
    yLabel: 'deg/s',
    xLabel: 's',
    grid: true
  })
}

function drawVhit() {
  if (!vhitCanvas.value) return
  const prep = prepareCanvas(vhitCanvas.value, 130)
  if (!prep) return
  const { ctx, w, h } = prep
  const colors = themeColors()
  const n = vhitHead.value.length
  const headPts = vhitHead.value.map((v, i) => ({ x: i, y: v }))
  const eyePts = vhitEye.value.map((v, i) => ({ x: i, y: v }))
  drawSeries(
    ctx,
    w,
    h,
    [
      { points: headPts, color: colors.amber, width: 1.6 },
      { points: eyePts, color: colors.cyan, width: 1.6 }
    ],
    { colors, yDomain: [-320, 320], yLabel: 'deg/s', xLabel: 'impulse', grid: true }
  )
  ctx.save()
  ctx.font = '10px ui-monospace, monospace'
  ctx.fillStyle = vhitResult.value.classification === 'NORMAL' ? colors.emerald : colors.crimson
  ctx.fillText(`gain ${vhitResult.value.gain.toFixed(3)} · ${vhitResult.value.pattern}`, 40, 16)
  ctx.restore()
}

const savedSession = ref(false)

async function persistSession() {
  try {
    await putRecord(
      STORES.VESTIBULAR,
      buildVestibularSession({
        specimenId: `epley-${maneuver.value}`,
        epley: epley.value,
        canalKey: canalKey.value,
        voms: vomsResult.value,
        scat6: scatResult.value,
        maddocks: maddocksResult.value,
        vhit: vhitResult.value
      })
    )
    toast('Vestibular session written to the vault', 'ok')
  } catch (err) {
    toast(`Vault write failed: ${err.message}`, 'warn')
  }
}

function resetManeuver(kind = maneuver.value) {
  maneuver.value = kind
  epley.value = createEpleyState(kind)
  trace = simulateHeadTrace(kind, 96, { seed: kind === 'lempert' ? 9191 : 4242, jitterDeg: 4.0 })
  traceIdx = 0
  lastStepIndex = 0
  guide.value.elapsed = 0
  guide.value.running = false
  const first = (kind === 'lempert' ? LEMPERT_STEPS : EPLEY_STEPS)[0].targets
  Object.assign(patient, first)
  savedSession.value = false
  toast(`${kind === 'lempert' ? 'Lempert barbecue roll' : 'Epley maneuver'} restarted`, 'info')
}

async function toggleLive() {
  if (simulated.value) {
    const ok = await hw.requestImu()
    if (ok) {
      simulated.value = false
      toast('Live 200 Hz IMU tracking engaged', 'ok')
    } else {
      toast('No motion sensor — synthetic 200 Hz trace stays active', 'warn')
    }
  } else {
    simulated.value = true
    toast('Simulated head trace restored', 'info')
  }
}

function hapticStep() {
  hw.haptic(step.value.haptic)
}

function toggleGuide() {
  guide.value.running = !guide.value.running
  if (guide.value.running) hw.haptic([25, 35, 25])
}

function alignNow() {
  Object.assign(patient, step.value.targets)
  guide.value.running = false
  hw.haptic([20])
}

function stepPrompt() {
  return `Step ${epley.value.stepIndex + 1}: ${step.value.title}`
}

watch(tab, async (t) => {
  await nextTick()
  if (t === 'nystagmus') drawNystagmus()
  if (t === 'vhit') drawVhit()
  if (t === 'epley') drawTrace()
})

watch(maneuver, async () => {
  await nextTick()
  drawTrace()
})

onMounted(async () => {
  await nextTick()
  drawTrace()
  drawNystagmus()
  drawVhit()
  raf = requestAnimationFrame(frame)
  setReport('lastVestibular', { epley: epley.value, canal: canalKey.value, voms: vomsResult.value, scat6: scatResult.value, maddocks: maddocksResult.value, vhit: vhitResult.value })
  window.addEventListener('resize', drawTrace)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  window.removeEventListener('resize', drawTrace)
})
</script>

<template>
  <div class="module">
    <div class="module-head">
      <div>
        <p class="eyebrow">Module 02 · Vestibular</p>
        <h2>3D IMU Canalith Repositioning &amp; vHIT / VOMS / SCAT6</h2>
        <p class="tiny dim">
          Quaternion Stokes-drag otoconia · ρ<sub>c</sub> {{ OTOCONIA_CONSTANTS.rhoC }} g/cm³ · r
          {{ (OTOCONIA_CONSTANTS.rC * 10000).toFixed(0) }} µm · coefficient {{ coef.toFixed(5) }} rad/s
        </p>
      </div>
      <div class="head-actions">
        <span class="chip" :class="simulated ? 'chip-warn' : 'chip-ok'">
          <i class="chip-dot"></i>{{ simulated ? 'SIMULATOR ACTIVE' : `IMU ${hw.hw.imuHz || 60} Hz` }}
        </span>
        <button class="btn btn-sm" @click="toggleLive">{{ simulated ? '⟳ Use live IMU' : '◌ Back to simulator' }}</button>
        <button class="btn btn-sm btn-primary" @click="resetManeuver(maneuver)">↺ Restart maneuver</button>
      </div>
    </div>

    <div class="module-body scroll-y">
      <div class="tabs">
        <button class="tab" :data-active="tab === 'epley'" @click="tab = 'epley'">Epley / Lempert coach</button>
        <button class="tab" :data-active="tab === 'nystagmus'" @click="tab = 'nystagmus'">Nystagmus matrix</button>
        <button class="tab" :data-active="tab === 'vhit'" @click="tab = 'vhit'">vHIT VOR gain</button>
        <button class="tab" :data-active="tab === 'voms'" @click="tab = 'voms'">VOMS</button>
        <button class="tab" :data-active="tab === 'scat6'" @click="tab = 'scat6'">SCAT6 &amp; Maddocks</button>
      </div>

      <!-- EPLEY -->
      <section v-if="tab === 'epley'" class="grid-epley">
        <div class="col gap-3">
          <div class="glass-card">
            <div class="card-head">
              <div>
                <p class="eyebrow">Membranous labyrinth · otoconia transit</p>
                <strong class="small">Step {{ epley.stepIndex + 1 }} / {{ steps.length }} — {{ step.title }}</strong>
              </div>
              <div class="row gap-1">
                <button class="btn btn-sm" :data-active="maneuver === 'epley'" @click="resetManeuver('epley')">Epley</button>
                <button class="btn btn-sm" :data-active="maneuver === 'lempert'" @click="resetManeuver('lempert')">Lempert</button>
              </div>
            </div>
            <div class="canvas-frame" style="height: 250px">
              <canvas ref="canvasRef" style="height: 250px"></canvas>
              <div class="canvas-overlay">
                <span>{{ selectedCanal?.label }} · θ {{ selectedCanal?.tiltDeg?.toFixed(1) }}°</span>
                <span>{{ epley.warning }}</span>
              </div>
            </div>
            <div class="progress-line">
              <div class="bar">
                <div class="bar-fill ok" :style="{ width: `${epley.settlingProgress * 100}%` }"></div>
              </div>
              <span class="tile tiny dim mono">{{ (epley.settlingProgress * 100).toFixed(0) }} % settled</span>
            </div>
            <div class="row gap-2 wrap" style="margin-top: 8px">
              <span class="chip" :class="epley.wellPositioned ? 'chip-ok' : 'chip-crit'">
                angle {{ epley.error.angleDeg.toFixed(1) }}° / ±{{ EPLEY_TOLERANCE_DEG }}°
              </span>
              <span class="chip" :class="epley.settled ? 'chip-ok' : 'chip-warn'">
                φ {{ epley.phi.toFixed(1) }}° / {{ epley.canalTarget }}°
              </span>
              <span class="chip chip-info">hold {{ epley.holdSeconds.toFixed(1) }} / {{ epley.requiredHoldSeconds }} s</span>
              <button class="btn btn-sm" @click="hapticStep">⌁ Haptic chime</button>
            </div>

            <div v-if="simulated" class="guide-panel">
              <div class="row gap-2 wrap" style="margin-bottom: 6px">
                <button class="btn btn-sm" :class="{ 'btn-primary': !guide.running }" @click="toggleGuide">
                  {{ guide.running ? '❙❙ Pause guided patient' : guide.elapsed > 0 ? '▶ Resume guided patient' : '▶ Run guided patient' }}
                </button>
                <button class="btn btn-sm" @click="alignNow">⇱ Snap patient to target</button>
                <label class="speed">
                  <span class="tiny dim">speed</span>
                  <input v-model.number="guide.speed" type="range" min="0.5" max="3" step="0.5" />
                  <span class="mono tiny">{{ guide.speed }}×</span>
                </label>
                <span class="chip" :class="guide.aligned ? 'chip-ok' : 'chip-warn'" style="margin-left: auto">
                  {{ guide.aligned ? 'ALIGNED' : 'OFF-AXIS' }}
                </span>
              </div>
              <div class="bar">
                <div class="bar-fill" :style="{ width: `${(guide.elapsed / 60) * 100}%` }"></div>
              </div>
              <p class="tiny dim" style="margin-top: 5px">
                The virtual patient lags the target plane by ≈1.2 s. Drive the maneuver yourself by dragging the
                sliders below, or let the guided patient perform it while you score alignment.
              </p>
              <div class="guide-sliders">
                <label v-for="axis in ['alpha', 'beta', 'gamma']" :key="axis" class="slider-row">
                  <span class="mono tiny">{{ axis }}</span>
                  <input
                    v-model.number="patient[axis]"
                    type="range"
                    :min="axis === 'gamma' ? 0 : -180"
                    :max="axis === 'gamma' ? 180 : axis === 'beta' ? 90 : 180"
                    step="1"
                    @input="guide.running = false"
                  />
                  <span class="mono tiny">{{ patient[axis].toFixed(0) }}°</span>
                </label>
              </div>
            </div>
          </div>

          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">200 Hz head orientation trace</p>
            <div class="canvas-frame" style="height: 110px">
              <canvas ref="traceCanvas" style="height: 110px"></canvas>
            </div>
            <div class="row gap-2 wrap" style="margin-top: 7px">
              <span class="chip chip-info">α {{ liveEuler.alpha.toFixed(0) }}°</span>
              <span class="chip chip-violet">β {{ liveEuler.beta.toFixed(0) }}°</span>
              <span class="chip chip-ok">γ {{ liveEuler.gamma.toFixed(0) }}°</span>
              <span class="chip">q [{{ quat.fromEuler(liveEuler.alpha, liveEuler.beta, liveEuler.gamma).map((v) => v.toFixed(2)).join(', ') }}]</span>
            </div>
          </div>
        </div>

        <div class="col gap-3">
          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">Guided {{ maneuver === 'lempert' ? 'barbecue roll' : 'Epley' }} sequence</p>
            <ol class="step-list">
              <li v-for="(s, i) in steps" :key="s.id" :class="{ done: i < epley.stepIndex, active: i === epley.stepIndex }">
                <span class="step-num">{{ i + 1 }}</span>
                <span>
                  <strong class="tiny">{{ s.title }}</strong>
                  <em class="tiny dim">{{ s.instruction }}</em>
                </span>
              </li>
            </ol>
            <p class="tiny dim" style="margin-top: 8px">
              Each stage unlocks only when the head has spent {{ EPLEY_DWELL_FRACTION * 100 }} % of the
              {{ SETTLE_SECONDS }} s settling time inside ±{{ EPLEY_TOLERANCE_DEG }}° of the target plane
              <em>and</em> the otoconia cluster has traversed 45 % of the canal quadrant. Leaving the corridor pauses
              the dwell — re-alignment resumes it.
            </p>
          </div>

          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">Canal gravity projection</p>
            <table class="data-table">
              <thead>
                <tr><th>Canal</th><th class="num">Out-of-plane</th><th class="num">θ tilt</th><th class="num">Drive</th></tr>
              </thead>
              <tbody>
                <tr
                  v-for="(proj, key) in canalProjections"
                  :key="key"
                  :class="{ 'row-active': key === canalKey }"
                  @click="canalKey = key"
                  style="cursor: pointer"
                >
                  <td>{{ proj.label.replace(' Canal', '') }}</td>
                  <td class="num">{{ proj.outOfPlane.toFixed(1) }}°</td>
                  <td class="num">{{ proj.tiltDeg.toFixed(1) }}°</td>
                  <td class="num">{{ (proj.migrationDrive * 100).toFixed(0) }} %</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">Stokes-drag solver</p>
            <div class="kv"><span class="dim tiny">Angular velocity</span><strong class="mono small">{{ angularVelocity.toFixed(3) }} °/s</strong></div>
            <div class="kv"><span class="dim tiny">Cupular deflection</span><strong class="mono small">{{ epley.cupularDeflectionPercent.toFixed(1) }} %</strong></div>
            <div class="kv"><span class="dim tiny">Arc coordinate φ</span><strong class="mono small">{{ epley.phi.toFixed(1) }}°</strong></div>
            <div class="kv"><span class="dim tiny">Complete</span><strong class="mono small">{{ epley.completed ? 'YES' : 'in progress' }}</strong></div>
            <button class="btn btn-sm btn-block" style="margin-top: 7px" @click="persistSession">Save session to vault</button>
          </div>
        </div>
      </section>

      <!-- NYSTAGMUS -->
      <section v-else-if="tab === 'nystagmus'" class="col gap-3">
        <div class="glass-card">
          <div class="card-head">
            <p class="eyebrow">Nystagmus differential matrix</p>
            <span class="chip" :class="nystagmusPattern.redFlag ? 'chip-crit' : 'chip-info'">
              {{ nystagmusPattern.redFlag ? 'CENTRAL RED FLAG' : 'PERIPHERAL' }}
            </span>
          </div>
          <div class="specimen-row">
            <button
              v-for="p in NYSTAGMUS_PATTERNS"
              :key="p.id"
              class="specimen"
              :class="{ active: nystagmusId === p.id }"
              @click="nystagmusId = p.id; drawNystagmus()"
            >
              <span class="chip" :class="p.redFlag ? 'chip-crit' : 'chip-ok'">{{ p.redFlag ? 'CENTRAL' : 'PERIPHERAL' }}</span>
              <strong>{{ p.label }}</strong>
              <em>{{ p.direction }} · latency {{ p.latencyS }} · {{ p.fatigability }}</em>
            </button>
          </div>
          <div class="canvas-frame" style="height: 130px; margin-top: 10px">
            <canvas ref="nystagmusCanvas" style="height: 130px"></canvas>
          </div>
          <table class="data-table" style="margin-top: 10px">
            <tbody>
              <tr><td class="dim">Beat direction</td><td>{{ nystagmusPattern.direction }}</td></tr>
              <tr><td class="dim">Latency / duration</td><td>{{ nystagmusPattern.latencyS }} · {{ nystagmusPattern.durationS }} s</td></tr>
              <tr><td class="dim">Fatigability</td><td>{{ nystagmusPattern.fatigability }}</td></tr>
              <tr><td class="dim">Localisation</td><td>{{ nystagmusPattern.localizes }}</td></tr>
              <tr><td class="dim">Algorithmic classification</td><td><strong>{{ classified.label }}</strong></td></tr>
            </tbody>
          </table>
          <p class="tiny" :class="nystagmusPattern.redFlag ? 'crit' : 'dim'" style="margin-top: 8px">
            <strong v-if="nystagmusPattern.redFlag">Red flag:</strong>
            Pure vertical downbeating nystagmus with zero latency and no fatigability localises to the
            cervicomedullary junction, cerebellar flocculus or tonsillar ectopia — image the brain, do not
            perform canalith repositioning.
          </p>
        </div>
      </section>

      <!-- VHIT -->
      <section v-else-if="tab === 'vhit'" class="col gap-3">
        <div class="glass-card">
          <div class="card-head">
            <p class="eyebrow">Head-impulse vestibular-ocular reflex gain</p>
            <span class="chip" :class="vhitResult.classification === 'NORMAL' ? 'chip-ok' : 'chip-crit'">
              {{ vhitResult.classification }}
            </span>
          </div>
          <div class="row gap-1 wrap">
            <button class="btn btn-sm" :data-active="vhitPreset === 'normal'" @click="loadVhit('normal')">Normal gain</button>
            <button class="btn btn-sm" :data-active="vhitPreset === 'left-deficit'" @click="loadVhit('left-deficit')">Left peripheral deficit</button>
            <button class="btn btn-sm" :data-active="vhitPreset === 'catchup-saccades'" @click="loadVhit('catchup-saccades')">Covert catch-up saccades</button>
          </div>
          <div class="canvas-frame" style="height: 130px; margin-top: 10px">
            <canvas ref="vhitCanvas" style="height: 130px"></canvas>
          </div>
          <div class="grid-4" style="margin-top: 10px">
            <div class="metric-card glass-panel">
              <p class="metric-label">VOR Gain</p>
              <p class="metric-value" :class="vhitResult.gain < 0.75 ? 'crit' : 'ok'">{{ vhitResult.gain.toFixed(3) }}</p>
              <p class="tiny dim">normal 0.85–1.05</p>
            </div>
            <div class="metric-card glass-panel">
              <p class="metric-label">Saccades</p>
              <p class="metric-value">{{ vhitResult.saccadeCount }}</p>
              <p class="tiny dim">{{ vhitResult.pattern.replaceAll('_', ' ') }}</p>
            </div>
            <div class="metric-card glass-panel">
              <p class="metric-label">Classification</p>
              <p class="metric-value" style="font-size: 13px">{{ vhitResult.classification.replaceAll('_', ' ') }}</p>
              <p class="tiny dim">≤0.75 = peripheral hypofunction</p>
            </div>
            <div class="metric-card glass-panel">
              <p class="metric-label">Bithermal caloric cross-check</p>
              <p class="metric-value" style="font-size: 13px">
                {{ vhitResult.gain < 0.75 ? 'Unilateral weakness expected' : 'Symmetric' }}
              </p>
            </div>
          </div>
        </div>
      </section>

      <!-- VOMS -->
      <section v-else-if="tab === 'voms'" class="col gap-3">
        <div class="glass-card">
          <div class="card-head">
            <p class="eyebrow">Vestibular / ocular motor screening</p>
            <div class="row gap-2">
              <span class="chip" :class="vomsResult.screen === 'POSITIVE_VESTIBULAR_OCULAR' ? 'chip-crit' : 'chip-ok'">
                {{ vomsResult.screen.replaceAll('_', ' ') }}
              </span>
              <span class="chip chip-info">Δ +{{ vomsResult.totalDelta }}</span>
            </div>
          </div>
          <div class="grid-2" style="align-items: start">
            <div>
              <label class="field" style="margin-bottom: 8px">
                <span class="field-label">Baseline symptom rating (0–10)</span>
                <input v-model.number="vomsBaseline" class="input" type="number" min="0" max="10" />
              </label>
              <div v-for="item in VOMS_ITEMS.filter((i) => i.id !== 'npc')" :key="item.id" class="voms-row">
                <span class="tiny">{{ item.label }}</span>
                <input
                  v-model.number="vomsRatings[item.id]"
                  type="range"
                  min="0"
                  max="10"
                  step="1"
                  class="voms-slider"
                />
                <strong class="mono tiny">{{ vomsRatings[item.id] ?? 0 }}</strong>
              </div>
            </div>
            <div>
              <label class="field" style="margin-bottom: 8px">
                <span class="field-label">Near point of convergence (cm)</span>
                <input v-model.number="vomsNpc" class="input" type="number" min="0" max="60" step="0.5" />
              </label>
              <p class="tiny dim" :class="vomsNpc >= VOMS_NPC_ABNORMAL_CM ? 'crit' : ''">
                Abnormal ≥ {{ VOMS_NPC_ABNORMAL_CM }} cm — convergence insufficiency flags
                {{ vomsNpc >= VOMS_NPC_ABNORMAL_CM ? 'present' : 'absent' }}.
              </p>
              <table class="data-table" style="margin-top: 10px">
                <thead>
                  <tr><th>Item</th><th class="num">Rating</th><th class="num">Δ</th><th>Flag</th></tr>
                </thead>
                <tbody>
                  <tr v-for="i in vomsResult.items" :key="i.id">
                    <td>{{ i.label }}</td>
                    <td class="num">{{ i.id === 'npc' ? `${i.value} cm` : i.value }}</td>
                    <td class="num">{{ i.delta > 0 ? '+' : '' }}{{ i.delta }}</td>
                    <td>
                      <span class="chip" :class="i.positive ? 'chip-crit' : 'chip-ok'">{{ i.positive ? 'POS' : '—' }}</span>
                    </td>
                  </tr>
                </tbody>
              </table>
              <p class="small" style="margin-top: 8px">{{ vomsResult.recommendation }}</p>
            </div>
          </div>
        </div>
      </section>

      <!-- SCAT6 -->
      <section v-else class="col gap-3">
        <div class="glass-card">
          <div class="card-head">
            <p class="eyebrow">SCAT6 symptom severity (0–132)</p>
            <div class="row gap-2">
              <span class="chip chip-info mono">{{ scatResult.total }} / 132</span>
              <span class="chip" :class="scatResult.severityBand === 'SEVERE' ? 'chip-crit' : scatResult.severityBand === 'MODERATE' ? 'chip-warn' : 'chip-ok'">
                {{ scatResult.severityBand }}
              </span>
              <span class="chip">{{ scatResult.symptomCount }} / 22 symptoms</span>
            </div>
          </div>
          <div class="row gap-1 wrap" style="margin-bottom: 8px">
            <button class="btn btn-sm" @click="loadScatPreset('clear')">Clear</button>
            <button class="btn btn-sm" @click="loadScatPreset('moderate')">Moderate mTBI</button>
            <button class="btn btn-sm" @click="loadScatPreset('severe')">Severe</button>
          </div>
          <div class="scat-grid">
            <div v-for="s in SCAT6_SYMPTOMS" :key="s.id" class="scat-cell">
              <span class="tiny">{{ s.label }}</span>
              <input v-model.number="scatSeverities[s.id]" type="range" min="0" max="6" step="1" />
              <strong class="mono tiny">{{ scatSeverities[s.id] ?? 0 }}</strong>
            </div>
          </div>
        </div>

        <div class="glass-card">
          <div class="card-head">
            <p class="eyebrow">Maddocks orientation score</p>
            <div class="row gap-2">
              <span class="chip" :class="maddocksResult.abnormal ? 'chip-crit' : 'chip-ok'">{{ maddocksResult.score }} / 5</span>
              <button class="btn btn-sm" @click="loadMaddocksPreset('intact')">Intact</button>
              <button class="btn btn-sm" @click="loadMaddocksPreset('concussed')">Concussed</button>
            </div>
          </div>
          <div class="grid-3">
            <label v-for="q in MADDOCKS_QUESTIONS" :key="q.id" class="field">
              <span class="field-label">{{ q.label }}</span>
              <button class="btn btn-sm" :data-active="maddocks[q.id]" @click="maddocks[q.id] = !maddocks[q.id]">
                {{ maddocks[q.id] ? '✓ Correct' : '✗ Incorrect' }}
              </button>
            </label>
            <label class="field">
              <span class="field-label">Current month</span>
              <select v-model.number="maddocks.monthIndex" class="select">
                <option v-for="(m, i) in MADDOCKS_MONTHS" :key="m" :value="i">{{ m }}</option>
              </select>
            </label>
            <label class="field">
              <span class="field-label">Countdown 1–12 correct?</span>
              <button class="btn btn-sm" :data-active="maddocks.countdownCorrect" @click="maddocks.countdownCorrect = !maddocks.countdownCorrect">
                {{ maddocks.countdownCorrect ? '✓ Correct' : '✗ Incorrect' }}
              </button>
            </label>
          </div>
          <p class="small" style="margin-top: 8px">{{ maddocksResult.interpretation }}</p>
          <button class="btn btn-sm btn-block" style="margin-top: 8px" @click="persistSession">Save full vestibular session</button>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.module { display: flex; flex-direction: column; min-height: 0; height: 100%; }
.module-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid color-mix(in srgb, var(--text-0) 8%, transparent);
  flex-wrap: wrap;
}
.module-head h2 { font-size: 16px; margin: 2px 0 3px; }
.head-actions { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.module-body { flex: 1 1 auto; min-height: 0; padding: 12px 16px 18px; display: flex; flex-direction: column; gap: 12px; }

.grid-epley { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(280px, 1fr); gap: 12px; align-items: start; }
.card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
.progress-line { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.progress-line .bar { flex: 1; }

.step-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 5px; }
.step-list li {
  display: flex;
  gap: 9px;
  padding: 6px 8px;
  border-radius: var(--r-xs);
  border: 1px solid transparent;
  transition: background var(--dur-fast), border-color var(--dur-fast);
}
.step-list li.active { background: color-mix(in srgb, var(--accent-cyan) 12%, transparent); border-color: color-mix(in srgb, var(--accent-cyan) 44%, transparent); }
.step-list li.done { opacity: 0.62; }
.step-list strong { display: block; font-weight: 640; }
.step-list em { font-style: normal; line-height: 1.35; display: block; margin-top: 2px; }
.step-num {
  flex: 0 0 auto;
  width: 17px; height: 17px;
  border-radius: 50%;
  display: grid; place-items: center;
  font-size: 9.5px; font-weight: 700;
  background: color-mix(in srgb, var(--accent-cyan) 24%, transparent);
  color: var(--text-0);
}

.specimen-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 7px; }
.specimen {
  display: flex; flex-direction: column; gap: 4px; align-items: flex-start; text-align: left;
  padding: 8px 10px; border-radius: var(--r-xs);
  background: color-mix(in srgb, var(--bg-0) 42%, transparent);
  border: 1px solid color-mix(in srgb, var(--text-0) 9%, transparent);
}
.specimen.active { border-color: color-mix(in srgb, var(--accent-cyan) 70%, transparent); background: color-mix(in srgb, var(--accent-cyan) 11%, transparent); }
.specimen strong { font-size: 11.5px; font-weight: 640; line-height: 1.25; }
.specimen em { font-style: normal; font-size: 10px; color: var(--text-2); line-height: 1.35; }

.row-active { background: color-mix(in srgb, var(--accent-cyan) 12%, transparent); }
.kv { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 2.5px 0; }

.voms-row { display: grid; grid-template-columns: 1fr 92px 20px; align-items: center; gap: 8px; padding: 2.5px 0; }
.voms-slider { height: 4px; }

.scat-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 5px 12px; }
.scat-cell { display: grid; grid-template-columns: 1fr 58px 14px; align-items: center; gap: 6px; }
.scat-cell input { height: 4px; }

.metric-card { padding: 9px 11px; }

@media (max-width: 1180px) { .grid-epley { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 640px) {
  .module-head { padding: 9px 11px; }
  .module-body { padding: 9px 10px 16px; }
  .module-head h2 { font-size: 13.5px; }
  .voms-row { grid-template-columns: 1fr 70px 18px; }
}
</style>

<style scoped>
.guide-panel {
  margin-top: 9px;
  padding: 8px 9px;
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--bg-0) 46%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent-cyan) 18%, transparent);
}
.guide-sliders { display: flex; flex-direction: column; gap: 3px; margin-top: 6px; }
.slider-row { display: flex; align-items: center; gap: 7px; }
.slider-row .mono:first-child { width: 34px; text-transform: uppercase; color: var(--text-2); }
.slider-row .mono:last-child { width: 40px; text-align: right; color: var(--accent-cyan); }
.slider-row input[type='range'] { flex: 1; accent-color: var(--accent-cyan); height: 14px; }
.speed { display: flex; align-items: center; gap: 5px; }
.speed input[type='range'] { width: 74px; accent-color: var(--accent-violet); height: 14px; }
</style>
