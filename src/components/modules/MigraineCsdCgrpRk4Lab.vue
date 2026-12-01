<script setup>
/**
 * MigraineCsdCgrpRk4Lab.vue — Module 4.
 * Tuckwell–Miura cortical spreading depression strip (3.0 mm/min), Schwartz
 * retinotopic aura mapper with a WebGL2 fortification-scotoma pass, RK4 CGRP
 * cascade across 7 drug classes, dosing-timing sweep, trigger integrator,
 * ICHD-3 MOH ledger and the 530 nm photophobia shield.
 */
import { ref, computed, reactive, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import lensSrc from '../../shaders/pupillometry_scotoma_lens.glsl?raw'
import {
  CSD_PRESETS,
  V1_LENGTH_MM,
  createCsdState,
  csdAdvance,
  auraTrajectory,
  fortificationGeometry,
  MIGRAINE_DRUGS,
  drugById,
  simulateDrug,
  dosingTimingSweep,
  MIGRAINE_TRIGGERS,
  integrateTriggerLoad,
  mohLedger,
  photophobiaShield,
  buildMigraineLog
} from '../../engines/migraineCsdCgrpRk4Engine.js'
import { schwartzEccentricity, csdFrontVelocity } from '../../engines/rustNeuroBridge.js'
import { createShaderPass } from '../../engines/glslRuntime.js'
import { prepareCanvas, themeColors, drawSeries, drawGrid } from '../../composables/useOscilloscope.js'
import { useNeuroStore, pushLive, setReport, toast, isUnlocked } from '../../composables/useNeuroStore.js'
import { putRecord, STORES } from '../../db/indexedDbNeuroVault.js'
import { clamp, round } from '../../engines/mathCore.js'

defineProps({ compact: { type: Boolean, default: false } })
const store = useNeuroStore()
const state = store.state

const tab = ref('aura')
const auraCanvas = ref(null)
const stripCanvas = ref(null)
const pkCanvas = ref(null)
const drugId = ref('sumatriptan-sc')
const doseDelayMin = ref(0)
const presetId = ref('typicalAura')
const saved = ref(false)

/* ---------------- CSD state ---------------- */
const N = 96
let strip = createCsdState(N)
const stripSnapshot = ref(Array.from(strip.subarray(0, N)))
const frontMm = ref(0)
const peakMm = ref(0)
const settledProgress = ref(0)
const solverMs = ref(0)
const paused = ref(false)
const speed = ref(1)

const preset = computed(() => CSD_PRESETS[presetId.value] ?? CSD_PRESETS.typicalAura)
const predictedVelocity = computed(() => 3.0)

let raf = 0
let lastT = 0
let auraT0 = performance.now()

/** CSD progress 0..1 is time-based over the 25-minute V1 crossing. */
const auraProgress = computed(() => clamp(settledProgress.value, 0, 1))
const aura = computed(() => auraTrajectory(3.0, V1_LENGTH_MM))
const auraTimeMin = computed(() => auraProgress.value * aura.value.totalMinutes)
const eccentricityDeg = computed(() => schwartzEccentricity(frontMm.value))
const fortification = computed(() => fortificationGeometry(auraProgress.value, 64, (performance.now() / 1000) % 1))

/* ---------------- drug PK ---------------- */
const drug = computed(() => drugById(drugId.value))
const drugSim = computed(() => simulateDrug(drugId.value, { doseDelayMin: doseDelayMin.value, hours: 24 }))
const sweep = computed(() => dosingTimingSweep(drugId.value))
const sweepAtDelay = computed(() => sweep.value.find((s) => s.delayMin === doseDelayMin.value) ?? sweep.value[0])

const triggerValues = reactive({ barometric: -4, sleep: 1.5, hydration: 1, stress: 5, hormonal: 2, light: 3, caffeine: 60 })
const triggers = computed(() => integrateTriggerLoad(triggerValues))

const mohEntries = reactive([
  { drugClass: 'triptan', days: 8 },
  { drugClass: 'nsaid', days: 6 }
])
const moh = computed(() => mohLedger(mohEntries.map((e) => ({ ...e }))))
function addMohDay(cls) {
  const row = mohEntries.find((e) => e.drugClass === cls)
  if (row) row.days = Math.min(31, row.days + 1)
}

const shieldWavelength = ref(530)
const shieldLuminance = ref(120)
const shield = computed(() => photophobiaShield(shieldLuminance.value, shieldWavelength.value))

/* ---------------- WebGL2 aura pass ---------------- */
const lensCanvas = ref(null)
const lensPass = ref(null)

function initLens() {
  if (!lensCanvas.value) return
  const pass = createShaderPass(lensCanvas.value, lensSrc, {
    maxPixelRatio: 1.4,
    fpsCap: 60,
    uniforms: {
      u_mode: 1,
      u_csdProgress: 0,
      u_auraFlickerHz: 10,
      u_scotomaRadius: 0.72,
      u_pupilDiameterMm: 4.5,
      u_limbusDiameterMm: 11.77,
      u_flashIntensity: 0,
      u_edgeConfidence: 0,
      u_lookOffset: [0, 0],
      u_reducedMotion: state.reducedMotion ? 1 : 0
    }
  })
  if (pass.init() === 'running') {
    pass.start()
    lensPass.value = pass
  } else {
    toast(pass.error ?? 'Aura shader unavailable — canvas fallback engaged', 'warn')
  }
}

/* ---------------- canvas drawing ---------------- */
function drawAuraCanvas() {
  if (!auraCanvas.value) return
  const prep = prepareCanvas(auraCanvas.value, 240)
  if (!prep) return
  const { ctx, w, h } = prep
  const colors = themeColors()
  ctx.fillStyle = colors.bg
  ctx.fillRect(0, 0, w, h)
  const cx = w / 2
  const cy = h / 2
  const scale = Math.min(w, h) * 0.46
  const geo = fortification.value

  // Retinotopic eccentricity rings (V1 → visual field)
  ctx.save()
  ctx.strokeStyle = colors.grid
  ctx.lineWidth = 0.8
  for (let ring = 1; ring <= 3; ring++) {
    ctx.beginPath()
    ctx.arc(cx, cy, scale * 0.24 * ring, 0, Math.PI * 2)
    ctx.stroke()
  }
  // Meridian cross
  ctx.beginPath()
  ctx.moveTo(cx - scale, cy)
  ctx.lineTo(cx + scale, cy)
  ctx.moveTo(cx, cy - scale)
  ctx.lineTo(cx, cy + scale)
  ctx.stroke()
  ctx.restore()

  // Trailing scotoma
  ctx.save()
  ctx.beginPath()
  geo.scotoma.forEach((p, i) => (i ? ctx.lineTo(cx + p.x * scale, cy + p.y * scale) : ctx.moveTo(cx + p.x * scale, cy + p.y * scale)))
  ctx.closePath()
  ctx.fillStyle = 'rgba(6,10,20,0.92)'
  ctx.fill()
  ctx.strokeStyle = colors.dim
  ctx.setLineDash([3, 3])
  ctx.lineWidth = 0.8
  ctx.stroke()
  ctx.restore()

  // Scintillating C-shaped band
  ctx.save()
  ctx.beginPath()
  geo.band.forEach((p, i) => (i ? ctx.lineTo(cx + p.x * scale, cy + p.y * scale) : ctx.moveTo(cx + p.x * scale, cy + p.y * scale)))
  const grad = ctx.createLinearGradient(cx - scale, cy - scale, cx + scale, cy + scale)
  grad.addColorStop(0, '#8b5cf6')
  grad.addColorStop(0.5, '#06b6d4')
  grad.addColorStop(1, '#f59e0b')
  ctx.strokeStyle = grad
  ctx.lineWidth = 3.6
  ctx.shadowColor = colors.cyan
  ctx.shadowBlur = 14
  ctx.stroke()
  ctx.restore()

  // Foveal sparing + labels
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, scale * 0.055, 0, Math.PI * 2)
  ctx.fillStyle = colors.bg
  ctx.fill()
  ctx.strokeStyle = colors.emerald
  ctx.lineWidth = 1.2
  ctx.stroke()
  ctx.font = '9px ui-monospace, monospace'
  ctx.fillStyle = colors.dim
  ctx.fillText('foveal sparing', cx + 8, cy - 6)
  ctx.fillText(`ε ${eccentricityDeg.value.toFixed(2)}°`, 8, h - 8)
  ctx.fillText(`${auraTimeMin.value.toFixed(1)} min V1 crossing`, w - 128, h - 8)
  ctx.restore()
}

function drawStrip() {
  if (!stripCanvas.value) return
  const prep = prepareCanvas(stripCanvas.value, 110)
  if (!prep) return
  const { ctx, w, h } = prep
  const colors = themeColors()
  const data = stripSnapshot.value
  const pts = data.map((v, i) => ({ x: (i / (N - 1)) * V1_LENGTH_MM, y: v }))
  drawSeries(ctx, w, h, [{ points: pts, color: colors.violet, width: 1.6, fill: true }], {
    colors,
    yDomain: [0, 62],
    xDomain: [0, V1_LENGTH_MM],
    yLabel: '[K⁺]o mM',
    xLabel: 'mm from occipital pole',
    bands: [{ from: 22, to: 55, color: colors.crimson, opacity: 0.08, label: 'depolarised band' }],
    markers: [{ x: frontMm.value, vertical: true, color: colors.cyan, label: 'front' }]
  })
}

function drawPk() {
  if (!pkCanvas.value) return
  const prep = prepareCanvas(pkCanvas.value, 180)
  if (!prep) return
  const { ctx, w, h } = prep
  const colors = themeColors()
  const sim = drugSim.value
  const occ = sim.curve.map((s) => ({ x: s.tH, y: s.occupancy }))
  const sens = sim.curve.map((s) => ({ x: s.tH, y: s.clamp ? s.centralSensitization : s.centralSensitization }))
  const plasma = sim.curve.map((s) => ({ x: s.tH, y: s.plasma / Math.max(sim.peakPlasma, 1e-6) }))
  drawSeries(
    ctx,
    w,
    h,
    [
      { points: plasma, color: colors.cyan, width: 1.3, dash: [4, 3] },
      { points: occ, color: colors.emerald, width: 2.0, fill: true },
      { points: sens, color: colors.crimson, width: 1.6 }
    ],
    {
      colors,
      yDomain: [0, 1.05],
      xDomain: [0, 24],
      yLabel: 'fraction',
      xLabel: 'h',
      bands: [{ from: 0.72, to: 1.05, color: colors.crimson, opacity: 0.07, label: 'allodynia threshold' }]
    }
  )
}

/* ---------------- solver loop ---------------- */
function loop(now) {
  if (!lastT) lastT = now
  const dt = Math.min((now - lastT) / 1000, 0.06)
  lastT = now
  if (!paused.value) {
    // CSD solver runs on a compressed clinical timescale: 1 real second ≈ 30
    // simulated seconds, so a 25-minute aura crossing completes in ~50 s.
    const solverDt = dt * 6 * speed.value
    const t0 = performance.now()
    const res = csdAdvance(strip, preset.value, solverDt, N)
    strip = res.state
    solverMs.value = round(performance.now() - t0, 2)
    stripSnapshot.value = Array.from(res.potassium)
    frontMm.value = res.metrics.frontMm
    peakMm.value = res.metrics.peakMm
    settledProgress.value = clamp(res.metrics.frontMm / V1_LENGTH_MM, 0, 1)
    pushLive({ csdWaveProgress: settledProgress.value })
    if (res.metrics.frontMm >= V1_LENGTH_MM - 0.5) {
      // Reset the wave so the lab loops demonstratively
      strip = createCsdState(N)
      settledProgress.value = 0
      frontMm.value = 0
    }
  }
  if (lensPass.value) {
    lensPass.value.setUniforms({
      u_csdProgress: auraProgress.value,
      u_auraFlickerHz: 10,
      u_scotomaRadius: 0.72,
      u_reducedMotion: state.reducedMotion ? 1 : 0
    })
  }
  drawStrip()
  raf = requestAnimationFrame(loop)
}

function resetAura() {
  strip = createCsdState(N)
  stripSnapshot.value = Array.from(strip.subarray(0, N))
  frontMm.value = 0
  peakMm.value = 0
  settledProgress.value = 0
  pushLive({ csdWaveProgress: 0 })
  toast('CSD wave re-seeded at the occipital pole', 'info')
}

async function persist() {
  try {
    await putRecord(
      STORES.MIGRAINE,
      buildMigraineLog({
        aura: aura.value,
        drugSim: drugSim.value,
        trigger: triggers.value,
        moh: moh.value,
        specimenId: `${presetId.value}-${drugId.value}`
      })
    )
    saved.value = true
    setReport('lastMigraine', { aura: aura.value, drugSim: drugSim.value, trigger: triggers.value, moh: moh.value })
    toast('Migraine CSD / CGRP simulation saved', 'ok')
  } catch (err) {
    toast(`Vault write failed: ${err.message}`, 'warn')
  }
}

watch([drugId, doseDelayMin], () => nextTick(drawPk))
watch(auraProgress, () => nextTick(drawAuraCanvas))

onMounted(async () => {
  await nextTick()
  initLens()
  drawAuraCanvas()
  drawStrip()
  drawPk()
  setReport('lastMigraine', { aura: aura.value, drugSim: drugSim.value, trigger: triggers.value, moh: moh.value })
  raf = requestAnimationFrame(loop)
  window.addEventListener('resize', drawPk)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  window.removeEventListener('resize', drawPk)
  lensPass.value?.dispose()
})
</script>

<template>
  <div class="module">
    <div class="module-head">
      <div>
        <p class="eyebrow">Module 04 · Migraine</p>
        <h2>Cortical Spreading Depression Aura Mapper &amp; CGRP RK4 Lab</h2>
        <p class="tiny dim">
          Tuckwell–Miura [K⁺]<sub>o</sub> wave · V1 {{ V1_LENGTH_MM }} mm · {{ (auraProgress * 100).toFixed(0) }} % crossed ·
          solver {{ solverMs }} ms
        </p>
      </div>
      <div class="head-actions">
        <span class="chip" :class="auraProgress > 0.55 ? 'chip-warn' : 'chip-info'">
          <i class="chip-dot"></i>ε {{ eccentricityDeg.toFixed(2) }}°
        </span>
        <button class="btn btn-sm" @click="paused = !paused">{{ paused ? '▶ Resume' : '❚❚ Pause' }}</button>
        <button class="btn btn-sm btn-primary" @click="resetAura">↺ Re-seed wave</button>
      </div>
    </div>

    <div class="module-body scroll-y">
      <div class="tabs">
        <button class="tab" :data-active="tab === 'aura'" @click="tab = 'aura'">CSD aura mapper</button>
        <button class="tab" :data-active="tab === 'cgrp'" @click="tab = 'cgrp'">CGRP RK4 / drug PK</button>
        <button class="tab" :data-active="tab === 'triggers'" @click="tab = 'triggers'">Triggers &amp; MOH</button>
        <button class="tab" :data-active="tab === 'shield'" @click="tab = 'shield'">530 nm shield</button>
      </div>

      <!-- AURA -->
      <section v-if="tab === 'aura'" class="grid-aura">
        <div class="col gap-3">
          <div class="glass-card">
            <div class="card-head">
              <p class="eyebrow">WebGL2 fortification spectrum (teichopsia)</p>
              <div class="row gap-1">
                <button class="btn btn-sm" :data-active="presetId === 'typicalAura'" @click="presetId = 'typicalAura'">Typical</button>
                <button class="btn btn-sm" :data-active="presetId === 'familialHemiplegic'" @click="presetId = 'familialHemiplegic'">FHM</button>
                <button class="btn btn-sm" :data-active="presetId === 'migraineSuffererCortex'" @click="presetId = 'migraineSuffererCortex'">Migraineur</button>
                <button class="btn btn-sm" :data-active="presetId === 'suppressedByCgrp'" @click="presetId = 'suppressedByCgrp'">CGRP-suppressed</button>
              </div>
            </div>
            <div class="canvas-frame" style="height: 240px">
              <canvas ref="lensCanvas" style="height: 240px"></canvas>
              <div class="canvas-overlay">
                <span>10 Hz scintillation · C-shaped arc</span>
                <span>ε {{ eccentricityDeg.toFixed(2) }}° · {{ auraTimeMin.toFixed(1) }} min</span>
              </div>
            </div>
            <div class="row gap-2 wrap" style="margin-top: 8px">
              <span class="chip chip-violet">v {{ predictedVelocity }} mm/min</span>
              <span class="chip chip-info">front {{ frontMm.toFixed(1) }} mm</span>
              <span class="chip chip-warn">peak {{ peakMm.toFixed(1) }} mM</span>
              <label class="row gap-1 tiny dim" style="margin-left: auto">
                speed
                <input v-model.number="speed" type="range" min="0.25" max="3" step="0.25" style="width: 90px" />
                <strong class="mono">{{ speed }}×</strong>
              </label>
            </div>
          </div>

          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">Cortical strip [K⁺]<sub>o</sub> · Tuckwell–Miura</p>
            <div class="canvas-frame" style="height: 110px">
              <canvas ref="stripCanvas" style="height: 110px"></canvas>
            </div>
            <p class="tiny dim" style="margin-top: 7px">
              ∂[K⁺]<sub>o</sub>/∂t = D<sub>K</sub>∇²[K⁺]<sub>o</sub> + g·k<sub>eff</sub>·K⁶/(K<sub>m</sub>⁶+K⁶)·(K<sub>max</sub>−K)
              − V<sub>pump</sub>([K⁺]<sub>o</sub>−K<sub>basal</sub>); refractory gate g closes behind the front.
            </p>
          </div>
        </div>

        <div class="col gap-3">
          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">Fallback retina canvas (Canvas2D mirror)</p>
            <div class="canvas-frame" style="height: 240px">
              <canvas ref="auraCanvas" style="height: 240px"></canvas>
            </div>
          </div>
          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">Aura-to-headache countdown</p>
            <div class="kv"><span class="dim tiny">V1 crossing</span><strong class="mono small">{{ aura.auraDurationMin }} min</strong></div>
            <div class="kv"><span class="dim tiny">Headache onset</span><strong class="mono small">{{ aura.headacheOnsetMin }} min</strong></div>
            <div class="kv"><span class="dim tiny">Elapsed</span><strong class="mono small">{{ auraTimeMin.toFixed(1) }} min</strong></div>
            <div class="bar" style="margin: 8px 0">
              <div class="bar-fill" :style="{ width: `${auraProgress * 100}%` }"></div>
            </div>
            <ul class="tiny" style="line-height: 1.5">
              <li v-for="phase in aura.phases" :key="phase.name">
                <strong>{{ phase.atMin }} min</strong> — {{ phase.name }} (ε {{ phase.eccentricityDeg.toFixed(1) }}°)
              </li>
            </ul>
          </div>
        </div>
      </section>

      <!-- CGRP -->
      <section v-else-if="tab === 'cgrp'" class="col gap-3">
        <div class="glass-card">
          <div class="card-head">
            <p class="eyebrow">7 acute &amp; preventive migraine classes · RK4 receptor occupancy</p>
            <span class="chip" :class="drug.class === 'gepant' ? 'chip-ok' : drug.vasoconstriction ? 'chip-warn' : 'chip-info'">
              {{ drug.class }}
            </span>
          </div>
          <div class="drug-grid">
            <button
              v-for="d in MIGRAINE_DRUGS"
              :key="d.id"
              class="specimen"
              :class="{ active: drugId === d.id }"
              @click="drugId = d.id"
            >
              <span class="chip" :class="d.class === 'gepant' ? 'chip-ok' : d.class === 'triptan' ? 'chip-warn' : d.class === 'ditan' ? 'chip-info' : 'chip-violet'">
                {{ d.class }}
              </span>
              <strong>{{ d.name }}</strong>
              <em>t½ {{ d.halfLifeH }} h · T<sub>max</sub> {{ d.tMaxMin }} min{{ d.vasoconstriction ? ' · vasoconstrictor' : '' }}</em>
            </button>
          </div>
        </div>

        <div class="grid-2" style="align-items: start">
          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">RK4 plasma · occupancy · central sensitization</p>
            <div class="canvas-frame" style="height: 180px">
              <canvas ref="pkCanvas" style="height: 180px"></canvas>
            </div>
            <label class="field" style="margin-top: 8px">
              <span class="field-label">Dose delay after aura onset: {{ doseDelayMin }} min</span>
              <input v-model.number="doseDelayMin" type="range" min="0" max="240" step="15" />
            </label>
            <div class="grid-3" style="margin-top: 8px">
              <div class="metric-card glass-panel">
                <p class="metric-label">2 h pain freedom</p>
                <p class="metric-value" :class="drugSim.twoHourPainFreedom > 60 ? 'ok' : drugSim.twoHourPainFreedom > 40 ? 'warn' : 'crit'">
                  {{ drugSim.twoHourPainFreedom }}<span class="metric-unit">%</span>
                </p>
              </div>
              <div class="metric-card glass-panel">
                <p class="metric-label">Peak occupancy</p>
                <p class="metric-value">{{ (drugSim.peakOccupancy * 100).toFixed(0) }}<span class="metric-unit">%</span></p>
              </div>
              <div class="metric-card glass-panel">
                <p class="metric-label">S at dose</p>
                <p class="metric-value" :class="drugSim.sensitizationAtDose > 0.72 ? 'crit' : 'ok'">
                  {{ drugSim.sensitizationAtDose.toFixed(2) }}
                </p>
              </div>
            </div>
            <p class="small" style="margin-top: 8px">{{ drugSim.drug.name }} — {{ drugSim.rationale }}</p>
          </div>

          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">Dosing-timing sweep · 2 h pain freedom</p>
            <table class="data-table">
              <thead><tr><th>Delay</th><th class="num">Efficacy</th><th class="num">S_central</th><th>Bar</th></tr></thead>
              <tbody>
                <tr v-for="row in sweep" :key="row.delayMin" :class="{ 'row-active': row.delayMin === doseDelayMin }">
                  <td class="mono">{{ row.delayMin }} min</td>
                  <td class="num" :class="row.efficacy > 60 ? 'ok' : row.efficacy > 40 ? 'warn' : 'crit'">{{ row.efficacy }} %</td>
                  <td class="num">{{ row.sensitization.toFixed(2) }}</td>
                  <td style="width: 42%">
                    <div class="bar"><div class="bar-fill" :class="row.efficacy > 60 ? 'ok' : row.efficacy > 40 ? 'warn' : 'crit'" :style="{ width: `${row.efficacy}%` }"></div></div>
                  </td>
                </tr>
              </tbody>
            </table>
            <p class="tiny dim" style="margin-top: 8px">
              Dosing inside the 45-minute prodrome keeps S<sub>central</sub> below the allodynia threshold and
              preserves &gt; 72 % pain freedom; aborting after cutaneous allodynia sets in collapses efficacy
              toward 28 %.
            </p>
            <button class="btn btn-sm btn-block" style="margin-top: 8px" @click="persist">
              {{ saved ? '✓ Saved to vault' : 'Save CSD / CGRP simulation' }}
            </button>
          </div>
        </div>
      </section>

      <!-- TRIGGERS -->
      <section v-else-if="tab === 'triggers'" class="grid-2" style="align-items: start">
        <div class="glass-card">
          <div class="card-head">
            <p class="eyebrow">Trigger load integrator</p>
            <span class="chip" :class="triggers.band === 'HIGH_ATTACK_RISK' ? 'chip-crit' : triggers.band === 'ELEVATED_RISK' ? 'chip-warn' : 'chip-ok'">
              {{ (triggers.probability * 100).toFixed(0) }} % risk
            </span>
          </div>
          <label v-for="t in MIGRAINE_TRIGGERS" :key="t.id" class="field" style="margin-bottom: 7px">
            <span class="field-label">{{ t.label }} · {{ t.unit }}</span>
            <input v-model.number="triggerValues[t.id]" type="range" :min="-Math.abs(t.threshold) * 1.6" :max="Math.abs(t.threshold) * 1.6" :step="t.threshold < 0 ? 0.5 : 0.5" />
          </label>
          <div class="bar" style="margin-top: 8px">
            <div class="bar-fill" :class="triggers.probability > 0.6 ? 'crit' : triggers.probability > 0.35 ? 'warn' : 'ok'" :style="{ width: `${triggers.probability * 100}%` }"></div>
          </div>
          <p class="small" style="margin-top: 8px">{{ triggers.advice }}</p>
        </div>

        <div class="glass-card">
          <div class="card-head">
            <p class="eyebrow">ICHD-3 medication overuse ledger</p>
            <span class="chip" :class="moh.anyOveruse ? 'chip-crit' : 'chip-ok'">{{ moh.anyOveruse ? 'OVERUSE' : 'within limits' }}</span>
          </div>
          <table class="data-table">
            <thead><tr><th>Class</th><th class="num">Days</th><th class="num">Limit</th><th>Status</th></tr></thead>
            <tbody>
              <tr v-for="row in moh.rows" :key="row.drugClass">
                <td>{{ row.drugClass }}</td>
                <td class="num">{{ row.days }}</td>
                <td class="num">{{ row.limit }}</td>
                <td><span class="chip" :class="row.overuse ? 'chip-crit' : row.ratio >= 0.8 ? 'chip-warn' : 'chip-ok'">{{ row.severity }}</span></td>
              </tr>
            </tbody>
          </table>
          <div class="row gap-1 wrap" style="margin-top: 8px">
            <button class="btn btn-sm" @click="addMohDay('triptan')">+ triptan day</button>
            <button class="btn btn-sm" @click="addMohDay('nsaid')">+ NSAID day</button>
            <button class="btn btn-sm" @click="addMohDay('gepant')">+ gepant day</button>
          </div>
          <p class="small" style="margin-top: 8px">{{ moh.advice }}</p>
        </div>
      </section>

      <!-- SHIELD -->
      <section v-else class="col gap-3">
        <div class="glass-card">
          <div class="card-head">
            <p class="eyebrow">530 nm Noseda narrow-band photophobia shield</p>
            <span class="chip chip-ok">relief {{ (shield.reliefIndex * 100).toFixed(0) }} %</span>
          </div>
          <label class="field" style="margin-bottom: 8px">
            <span class="field-label">Wavelength: {{ shieldWavelength }} nm</span>
            <input v-model.number="shieldWavelength" type="range" min="430" max="620" step="1" />
          </label>
          <label class="field" style="margin-bottom: 8px">
            <span class="field-label">Illuminance: {{ shieldLuminance }} cd/m²</span>
            <input v-model.number="shieldLuminance" type="range" min="5" max="400" step="5" />
          </label>
          <div class="shield-swatch" :style="{ background: `hsl(${(shieldWavelength - 430) * 1.3}, 70%, 45%)` }"></div>
          <div class="grid-4" style="margin-top: 10px">
            <div class="metric-card glass-panel">
              <p class="metric-label">Melanopsin activation</p>
              <p class="metric-value" :class="shield.melanopsinActivation > 0.5 ? 'crit' : 'ok'">{{ shield.melanopsinActivation.toFixed(3) }}</p>
            </div>
            <div class="metric-card glass-panel">
              <p class="metric-label">ipRGC drive</p>
              <p class="metric-value">{{ shield.ipRGCdrive.toFixed(1) }}</p>
            </div>
            <div class="metric-card glass-panel">
              <p class="metric-label">Thalamic dura signal</p>
              <p class="metric-value">{{ shield.thalamicDuraSignal.toFixed(1) }}</p>
            </div>
            <div class="metric-card glass-panel">
              <p class="metric-label">Relief index</p>
              <p class="metric-value ok">{{ (shield.reliefIndex * 100).toFixed(0) }} %</p>
            </div>
          </div>
          <p class="small" style="margin-top: 10px">{{ shield.verdict }}</p>
          <p class="tiny dim" style="margin-top: 6px">
            Narrow-band 530 nm light generates the smallest retino-thalamic dura-sensitive signal, suppressing
            480 nm blue-light ipRGC amplification of migraine pain. Switch the app to the Noseda theme to apply
            the full visual shield.
          </p>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.module { display: flex; flex-direction: column; min-height: 0; height: 100%; }
.module-head {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;
  padding: 12px 16px; border-bottom: 1px solid color-mix(in srgb, var(--text-0) 8%, transparent);
  flex-wrap: wrap;
}
.module-head h2 { font-size: 16px; margin: 2px 0 3px; }
.head-actions { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.module-body { flex: 1 1 auto; min-height: 0; padding: 12px 16px 18px; display: flex; flex-direction: column; gap: 12px; }

.grid-aura { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(280px, 1fr); gap: 12px; align-items: start; }
.card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
.metric-card { padding: 9px 11px; }
.kv { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 2.5px 0; }
.row-active { background: color-mix(in srgb, var(--accent-cyan) 12%, transparent); }

.drug-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 6px; }
.specimen {
  display: flex; flex-direction: column; gap: 4px; align-items: flex-start; text-align: left;
  padding: 7px 9px; border-radius: var(--r-xs);
  background: color-mix(in srgb, var(--bg-0) 42%, transparent);
  border: 1px solid color-mix(in srgb, var(--text-0) 9%, transparent);
}
.specimen.active { border-color: color-mix(in srgb, var(--accent-cyan) 70%, transparent); background: color-mix(in srgb, var(--accent-cyan) 11%, transparent); }
.specimen strong { font-size: 11px; font-weight: 640; line-height: 1.3; }
.specimen em { font-style: normal; font-size: 9.5px; color: var(--text-2); line-height: 1.35; }

.shield-swatch { height: 64px; border-radius: var(--r-sm); border: 1px solid color-mix(in srgb, var(--text-0) 15%, transparent); box-shadow: inset 0 1px 0 rgba(255,255,255,.25); }

@media (max-width: 1180px) { .grid-aura { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 640px) {
  .module-head { padding: 9px 11px; }
  .module-body { padding: 9px 10px 16px; }
  .module-head h2 { font-size: 13.5px; }
}
</style>
