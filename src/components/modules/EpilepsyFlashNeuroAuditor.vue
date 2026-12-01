<script setup>
/**
 * EpilepsyFlashNeuroAuditor.vue — Module 5.
 * ITU-R BT.1702 / Ofcom Harding photosensitive-seizure scanner (simulated
 * specimens, uploaded video, live camera) + the neurology CPT / HCPCS quote
 * auditor with Botox JW/JZ wastage verification and a printable CGRP appeal.
 */
import { ref, computed, reactive, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import {
  FLASH_SPECIMENS,
  FLASH_SAFETY,
  specimenSeries,
  analyzeFlashSeries,
  analyzeFramePixels,
  NEURO_PROCEDURES,
  auditQuoteLine,
  auditQuote,
  generateAppealLetter
} from '../../engines/epilepsyFlashNeuroAuditorEngine.js'
import { prepareCanvas, themeColors, drawSeries, drawGrid } from '../../composables/useOscilloscope.js'
import { useHardwareGatekeeper } from '../../composables/useHardwareGatekeeper.js'
import { useNeuroStore, pushLive, setReport, toast } from '../../composables/useNeuroStore.js'
import { putRecord, STORES } from '../../db/indexedDbNeuroVault.js'
import { clamp, round, relativeLuminance } from '../../engines/mathCore.js'

defineProps({ compact: { type: Boolean, default: false } })
const store = useNeuroStore()
const state = store.state
const hw = useHardwareGatekeeper()

const tab = ref('flash')
const specimenId = ref('safe-cinema')
const analysis = ref(null)
const luminanceCanvas = ref(null)
const stripeCanvas = ref(null)
const scanning = ref(false)
const scanProgress = ref(0)
const source = ref('specimen')
const liveHazard = ref(false)
const saved = ref(false)
const videoRef = ref(null)
const uploadName = ref('')

let raf = 0
let stream = null
let prevLuminance = null
let hazardFrames = 0
const liveRows = ref([])

const specimen = computed(() => FLASH_SPECIMENS.find((s) => s.id === specimenId.value) ?? FLASH_SPECIMENS[0])

/* ---------------- quote auditor state ---------------- */
const quoteLines = reactive([
  { procedureId: 'brain-mri', siteOfCare: 'HOPD', billed: 4800, units: 1, modifiers: [] },
  { procedureId: 'botox-migraine', siteOfCare: 'HOPD', billed: 3900, units: 1, modifiers: ['JW'] },
  { procedureId: 'video-eeg', siteOfCare: 'HOPD', billed: 2650, units: 1, modifiers: [] },
  { procedureId: 'ncs-emg', siteOfCare: 'CLINIC', billed: 640, units: 1, modifiers: [] }
])
const audit = computed(() => auditQuote(quoteLines.map((l) => ({ ...l }))))
const cptMultiplier = ref(1.0)
const showMultiplier = computed(() => state.rbac === 'pro' || state.rbac === 'admin')

const appeal = reactive({
  patient: 'J. Doe',
  insurer: 'Health Plan',
  therapy: 'Erenumab (Aimovig) 140 mg monthly',
  denialReason: 'Step therapy not satisfied',
  provider: 'Treating Neurologist',
  failed: [
    { name: 'Topiramate', dose: '100 mg nightly', durationWeeks: 12, reason: 'cognitive dulling and paresthesia' },
    { name: 'Propranolol', dose: '80 mg BID', durationWeeks: 10, reason: 'symptomatic bradycardia' }
  ]
})
const appealText = computed(() =>
  generateAppealLetter({
    patient: appeal.patient,
    insurer: appeal.insurer,
    therapy: appeal.therapy,
    denialReason: appeal.denialReason,
    provider: appeal.provider,
    failedPreventives: appeal.failed
  })
)

function copyAppeal() {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(appealText.value).then(
      () => toast('Appeal letter copied to the clipboard', 'ok'),
      () => toast('Clipboard blocked — select the text manually', 'warn')
    )
  } else {
    toast('Clipboard unavailable — select the text manually', 'warn')
  }
}

function downloadAppeal() {
  const blob = new Blob([appealText.value], { type: 'text/plain' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `neuro-spectra-appeal-${Date.now()}.txt`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
  toast('Appeal letter exported', 'ok')
}

/** Print only the medical-necessity letter surface. */
function printLetter() {
  if (typeof window === 'undefined' || typeof window.print !== 'function') {
    toast('Printing is unavailable in this runtime', 'warn')
    return
  }
  toast('Opening the system print dialog', 'info')
  window.print()
}

function addLine() {
  quoteLines.push({ procedureId: 'lumbar-puncture', siteOfCare: 'HOPD', billed: 1650, units: 1, modifiers: [] })
}

function removeLine(index) {
  if (quoteLines.length > 1) quoteLines.splice(index, 1)
}

function toggleModifier(line, mod) {
  const i = line.modifiers.indexOf(mod)
  if (i >= 0) line.modifiers.splice(i, 1)
  else line.modifiers.push(mod)
}

function moveSite(line) {
  line.siteOfCare = line.siteOfCare === 'HOPD' ? 'CLINIC' : 'HOPD'
}

/* ---------------- flash scanning ---------------- */
function scanSpecimen() {
  if (scanning.value) return
  scanning.value = true
  saved.value = false
  scanProgress.value = 0
  const frames = specimenSeries(specimen.value, 8, 60)
  const t0 = performance.now()
  const run = () => {
    const elapsed = performance.now() - t0
    scanProgress.value = clamp(elapsed / 700, 0, 1)
    if (scanProgress.value < 1) {
      raf = requestAnimationFrame(run)
      return
    }
    const result = analyzeFlashSeries(frames, { sampleHz: 60, stripePairs: specimen.value.stripes })
    analysis.value = { ...result, frames }
    scanning.value = false
    liveHazard.value = result.verdict === 'SEIZURE_RISK_VIOLATION'
    pushLive({ hazardPulse: liveHazard.value ? 1 : 0 })
    setReport('lastFlash', { specimenId: specimenId.value, ...result })
    nextTick(() => {
      drawLuminance()
      drawStripes()
    })
    if (liveHazard.value) {
      hw.haptic([80, 40, 80])
      toast(`ITU-R BT.1702 violation: ${result.flashHz.toFixed(1)} Hz (${result.exceedPercent} % over the 3 Hz limit)`, 'warn')
    } else {
      toast(`PASS ITU-R BT.1702 · ${result.flashHz.toFixed(1)} Hz at ΔL ${result.deltaL} cd/m²`, 'ok')
    }
  }
  raf = requestAnimationFrame(run)
}

function drawLuminance() {
  if (!luminanceCanvas.value || !analysis.value) return
  const prep = prepareCanvas(luminanceCanvas.value, 130)
  if (!prep) return
  const { ctx, w, h } = prep
  const colors = themeColors()
  const pts = analysis.value.frames.map((f) => ({ x: f.t, y: f.luminanceCd }))
  drawSeries(ctx, w, h, [{ points: pts, color: liveHazard.value ? colors.crimson : colors.cyan, width: 1.2, fill: true }], {
    colors,
    yDomain: [0, 200],
    xDomain: [0, 8],
    yLabel: 'cd/m²',
    xLabel: 's',
    bands: [{ from: 160, to: 200, color: colors.amber, opacity: 0.1, label: 'dark-frame ceiling 160' }]
  })
}

function drawStripes() {
  if (!stripeCanvas.value) return
  const prep = prepareCanvas(stripeCanvas.value, 90)
  if (!prep) return
  const { ctx, w, h } = prep
  const colors = themeColors()
  ctx.fillStyle = colors.bg
  ctx.fillRect(0, 0, w, h)
  const cycles = Math.max(1, specimen.value.stripes || 4)
  const bandW = w / (cycles * 2)
  for (let i = 0; i < cycles * 2; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#ffffff' : '#0a0f1a'
    ctx.fillRect(i * bandW, 0, bandW, h)
  }
  ctx.save()
  ctx.fillStyle = 'rgba(6,11,22,0.72)'
  ctx.fillRect(0, h - 22, w, 22)
  ctx.fillStyle = colors.text
  ctx.font = '9px ui-monospace, monospace'
  ctx.fillText(
    `${cycles} stripe pairs · ΔL ${specimen.value.deltaL} cd/m² · ${specimen.value.stripes > FLASH_SAFETY.stripeCountThreshold ? 'VIOLATION > 5 pairs' : 'within limit'}`,
    6,
    h - 8
  )
  ctx.restore()
}

/* ---------------- live camera / upload ---------------- */
async function startCamera() {
  const s = await hw.requestCamera({ facingMode: 'environment' })
  if (!s) {
    toast('Camera unavailable — upload a clip or use a specimen', 'warn')
    return
  }
  stream = s
  source.value = 'camera'
  await nextTick()
  const video = videoRef.value
  if (!video) return
  video.srcObject = s
  await video.play().catch(() => {})
  runLiveLoop()
}

function runLiveLoop() {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  let frameCount = 0
  const tick = () => {
    const video = videoRef.value
    if (!video || source.value === 'specimen') return
    if (video.readyState >= 2 && video.videoWidth) {
      canvas.width = 64
      canvas.height = 48
      ctx.drawImage(video, 0, 0, 64, 48)
      const data = ctx.getImageData(0, 0, 64, 48)
      const res = analyzeFramePixels(data, prevLuminance)
      prevLuminance = res.meanLuminanceCd
      if (res.hazardNow) hazardFrames += 1
      liveRows.value.unshift({ t: new Date().toLocaleTimeString(), ...res })
      if (liveRows.value.length > 18) liveRows.value.pop()
      if (res.redPixelFraction > 0.4) liveHazard.value = true
      pushLive({ hazardPulse: res.hazardNow ? 0.8 : Math.max(0, state.live.hazardPulse - 0.02) })
      frameCount += 1
      if (frameCount % 10 === 0) drawLuminanceFromLive()
    }
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
}

const liveTrace = ref([])
function drawLuminanceFromLive() {
  liveTrace.value.push(prevLuminance ?? 0)
  if (liveTrace.value.length > 240) liveTrace.value.shift()
  if (!luminanceCanvas.value) return
  const prep = prepareCanvas(luminanceCanvas.value, 130)
  if (!prep) return
  const { ctx, w, h } = prep
  const colors = themeColors()
  const pts = liveTrace.value.map((v, i) => ({ x: i / 4, y: v }))
  drawSeries(ctx, w, h, [{ points: pts, color: colors.cyan, width: 1.2, fill: true }], {
    colors,
    yDomain: [0, 255],
    yLabel: 'cd/m²',
    xLabel: 's'
  })
}

async function stopCamera() {
  cancelAnimationFrame(raf)
  stream?.getTracks?.().forEach((t) => t.stop())
  stream = null
  source.value = 'specimen'
  liveRows.value = []
  if (videoRef.value) videoRef.value.srcObject = null
  pushLive({ hazardPulse: 0 })
  toast('Camera stream released', 'info')
}

/**
 * Decode a raw RGB24 frame buffer (headerless, 60 fps, any 4:3-ish tile size) by
 * inferring the tile geometry from the byte length. Lets an operator analyse a
 * real frame stream without a video container.
 */
function decodeRawRgb24(buffer, name) {
  const bytes = new Uint8Array(buffer)
  if (bytes.length % 3 !== 0) return null
  const pixels = bytes.length / 3
  // Raw frame streams are headerless, so the tile geometry is inferred: prefer a
  // near-4:3 tile that divides the buffer into 30–900 whole frames.
  const candidates = []
  for (let w = 16; w <= 320; w += 4) {
    for (let h = 12; h <= 240; h += 4) {
      const tile = w * h
      if (pixels % tile !== 0) continue
      const count = pixels / tile
      if (count < 30 || count > 900) continue
      const aspectPenalty = Math.abs(w / h - 4 / 3)
      if (aspectPenalty > 0.35) continue
      candidates.push({ w, h, tile, count, score: aspectPenalty + Math.abs(count - 240) / 2000 })
    }
  }
  if (!candidates.length) return null
  candidates.sort((a, b) => a.score - b.score)
  const { tile, count } = candidates[0]

  const frames = []
  for (let f = 0; f < count; f++) {
    let sumL = 0
    let first = null
    for (let i = 0; i < tile; i++) {
      const o = (f * tile + i) * 3
      const r = bytes[o]
      const g = bytes[o + 1]
      const b = bytes[o + 2]
      if (first === null) first = { r, g, b }
      sumL += relativeLuminance(r, g, b) * 255
    }
    const meanL = sumL / tile
    frames.push({
      t: f / 60,
      r: first.r,
      g: first.g,
      b: first.b,
      luminanceCd: round(meanL, 2),
      areaFraction: 0.62
    })
  }
  toast(`${name}: decoded ${frames.length} raw RGB24 frames (${candidates[0].w}×${candidates[0].h}) at 60 fps`, 'info')
  return frames
}

async function onUpload(event) {
  const file = event.target.files?.[0]
  if (!file) return
  uploadName.value = file.name

  if (/\.rgb$/i.test(file.name)) {
    const frames = decodeRawRgb24(await file.arrayBuffer(), file.name)
    if (frames && frames.length > 8) {
      const result = analyzeFlashSeries(frames, { sampleHz: 60, stripePairs: 0 })
      analysis.value = { ...result, frames }
      liveHazard.value = result.verdict === 'SEIZURE_RISK_VIOLATION'
      pushLive({ hazardPulse: liveHazard.value ? 1 : 0 })
      setReport('lastFlash', { specimenId: `raw:${file.name}`, ...result })
      nextTick(() => {
        drawLuminance()
        drawStripes()
      })
      toast(
        `${file.name}: ${result.verdict.replaceAll('_', ' ')} · ${result.flashHz.toFixed(1)} Hz · ΔL ${result.deltaL}`,
        liveHazard.value ? 'warn' : 'ok'
      )
      return
    }
    toast('Raw buffer could not be tiled into frames — expected RGB24', 'warn')
    return
  }

  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.src = URL.createObjectURL(file)
  await new Promise((res) => (video.onloadedmetadata = res))
  const canvas = document.createElement('canvas')
  canvas.width = 96
  canvas.height = 72
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const frames = []
  const fps = 30
  const duration = Math.min(video.duration || 6, 12)
  for (let t = 0; t < duration; t += 1 / fps) {
    video.currentTime = t
    // eslint-disable-next-line no-await-in-loop
    await new Promise((res) => (video.onseeked = res))
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const res = analyzeFramePixels(data, null)
    frames.push({ t, r: data.data[0], g: data.data[1], b: data.data[2], luminanceCd: res.meanLuminanceCd, areaFraction: 0.6 })
  }
  URL.revokeObjectURL(video.src)
  const result = analyzeFlashSeries(frames, { sampleHz: fps, stripePairs: 0 })
  analysis.value = { ...result, frames }
  liveHazard.value = result.verdict === 'SEIZURE_RISK_VIOLATION'
  pushLive({ hazardPulse: liveHazard.value ? 1 : 0 })
  setReport('lastFlash', { specimenId: `upload:${file.name}`, ...result })
  nextTick(drawLuminance)
  toast(
    `${file.name}: ${result.verdict.replaceAll('_', ' ')} · ${result.flashHz.toFixed(1)} Hz · ΔL ${result.deltaL}`,
    liveHazard.value ? 'warn' : 'ok'
  )
}

async function persist() {
  try {
    await putRecord(STORES.MIGRAINE, {
      kind: 'flash-audit',
      specimenId: specimenId.value,
      verdict: analysis.value?.verdict,
      flashHz: analysis.value?.flashHz,
      quoteSavings: audit.value.totalSavings,
      capturedAt: Date.now()
    })
    saved.value = true
    toast('Flash audit + quote arbitration saved', 'ok')
  } catch (err) {
    toast(`Vault write failed: ${err.message}`, 'warn')
  }
}

watch(
  () => state.theme,
  () =>
    nextTick(() => {
      drawLuminance()
      drawStripes()
    })
)

onMounted(async () => {
  await nextTick()
  scanSpecimen()
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  stream?.getTracks?.().forEach((t) => t.stop())
})
</script>

<template>
  <div class="module">
    <div class="module-head">
      <div>
        <p class="eyebrow">Module 05 · Safety &amp; Economics</p>
        <h2>ITU-R BT.1702 Epilepsy Flash Shield &amp; Neurology Quote Auditor</h2>
        <p class="tiny dim">
          3–60 Hz opposing luminance transitions · Michelson contrast · saturated-red metric ·
          {{ FLASH_SPECIMENS.length }} stimulus specimens
        </p>
      </div>
      <div class="head-actions">
        <span class="chip" :class="liveHazard ? 'chip-crit pulse-dot' : 'chip-ok'">
          <i class="chip-dot"></i>{{ liveHazard ? 'SEIZURE RISK' : 'BT.1702 SAFE' }}
        </span>
        <button class="btn btn-sm" @click="source === 'camera' ? stopCamera() : startCamera()">
          {{ source === 'camera' ? '◉ Stop camera' : '◉ Live camera' }}
        </button>
        <button class="btn btn-sm btn-primary" :disabled="scanning" @click="scanSpecimen">
          {{ scanning ? 'Scanning…' : '▶ Scan specimen' }}
        </button>
      </div>
    </div>

    <div class="module-body scroll-y">
      <div class="tabs">
        <button class="tab" :data-active="tab === 'flash'" @click="tab = 'flash'">Flash safety scanner</button>
        <button class="tab" :data-active="tab === 'quote'" @click="tab = 'quote'">Neurology quote auditor</button>
        <button class="tab" :data-active="tab === 'appeal'" @click="tab = 'appeal'">Insurance appeal</button>
      </div>

      <!-- FLASH -->
      <section v-if="tab === 'flash'" class="col gap-3">
        <div class="specimen-row">
          <button
            v-for="s in FLASH_SPECIMENS"
            :key="s.id"
            class="specimen"
            :class="{ active: specimenId === s.id }"
            @click="specimenId = s.id; scanSpecimen()"
          >
            <span class="chip" :class="s.severity === 'CRITICAL' ? 'chip-crit' : 'chip-ok'">{{ s.severity }}</span>
            <strong>{{ s.label }}</strong>
            <em>{{ s.note }}</em>
          </button>
        </div>

        <div class="grid-2" style="align-items: start">
          <div class="glass-card">
            <div class="card-head">
              <p class="eyebrow">Luminance time-series · 60 Hz sampling</p>
              <span v-if="analysis" class="chip" :class="analysis.verdict === 'SEIZURE_RISK_VIOLATION' ? 'chip-crit' : 'chip-ok'">
                {{ analysis.verdict.replaceAll('_', ' ') }}
              </span>
            </div>
            <div class="canvas-frame" style="height: 130px">
              <canvas ref="luminanceCanvas" style="height: 130px"></canvas>
            </div>
            <div class="progress-line">
              <div class="bar"><div class="bar-fill" :style="{ width: `${scanProgress * 100}%` }"></div></div>
              <span class="tiny dim mono">{{ (scanProgress * 100).toFixed(0) }} %</span>
            </div>
            <div class="row gap-1 wrap" style="margin-top: 8px">
              <label class="btn btn-sm" style="cursor: pointer">
                ⬆ Upload clip
                <input type="file" accept="video/*,.rgb" style="display: none" @change="onUpload" />
              </label>
              <span v-if="uploadName" class="chip chip-info">{{ uploadName }}</span>
              <button class="btn btn-sm" @click="persist">{{ saved ? '✓ Saved' : 'Save audit' }}</button>
            </div>
          </div>

          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">Spatial striping test</p>
            <div class="canvas-frame" style="height: 90px">
              <canvas ref="stripeCanvas" style="height: 90px"></canvas>
            </div>
            <div class="grid-2" style="margin-top: 9px">
              <div class="metric-card glass-panel">
                <p class="metric-label">Flash frequency</p>
                <p class="metric-value" :class="analysis && analysis.flashHz > 3 ? 'crit' : 'ok'">
                  {{ analysis ? analysis.flashHz.toFixed(2) : '—' }}<span class="metric-unit">Hz</span>
                </p>
                <p class="tiny dim">limit 3 Hz</p>
              </div>
              <div class="metric-card glass-panel">
                <p class="metric-label">ΔL</p>
                <p class="metric-value" :class="analysis && analysis.deltaL >= 20 ? 'crit' : 'ok'">
                  {{ analysis ? analysis.deltaL.toFixed(1) : '—' }}<span class="metric-unit">cd/m²</span>
                </p>
                <p class="tiny dim">threshold 20</p>
              </div>
              <div class="metric-card glass-panel">
                <p class="metric-label">Michelson contrast</p>
                <p class="metric-value">{{ analysis ? analysis.michelsonContrast.toFixed(3) : '—' }}</p>
              </div>
              <div class="metric-card glass-panel">
                <p class="metric-label">Exceedance</p>
                <p class="metric-value" :class="analysis && analysis.exceedPercent > 0 ? 'crit' : 'ok'">
                  {{ analysis ? analysis.exceedPercent.toFixed(0) : '—' }}<span class="metric-unit">%</span>
                </p>
              </div>
            </div>
            <p class="small" style="margin-top: 8px">{{ analysis?.recommendation }}</p>
            <div v-if="analysis?.violations?.length" class="row gap-1 wrap" style="margin-top: 7px">
              <span v-for="(v, i) in analysis.violations.slice(0, 4)" :key="i" class="chip chip-crit">
                {{ v.kind }} @{{ v.windowStartS }}s
              </span>
            </div>
          </div>
        </div>

        <div v-if="source === 'camera' || liveRows.length" class="glass-card">
          <p class="eyebrow" style="margin-bottom: 6px">Live camera frame differencing</p>
          <video ref="videoRef" muted playsinline autoplay style="width: 100%; max-height: 150px; border-radius: 10px; background: #000"></video>
          <table class="data-table" style="margin-top: 8px">
            <thead><tr><th>Time</th><th class="num">Mean L</th><th class="num">ΔL</th><th class="num">Red %</th><th>Hazard</th></tr></thead>
            <tbody>
              <tr v-for="(r, i) in liveRows.slice(0, 8)" :key="i">
                <td class="mono">{{ r.t }}</td>
                <td class="num">{{ r.meanLuminanceCd }}</td>
                <td class="num">{{ r.deltaFromPrevious }}</td>
                <td class="num">{{ (r.redPixelFraction * 100).toFixed(1) }}</td>
                <td><span class="chip" :class="r.hazardNow ? 'chip-crit' : 'chip-ok'">{{ r.hazardNow ? 'FLASH' : '—' }}</span></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- QUOTE -->
      <section v-else-if="tab === 'quote'" class="col gap-3">
        <div class="glass-card">
          <div class="card-head">
            <p class="eyebrow">Itemized neurology quote arbitration</p>
            <span class="chip chip-info mono">{{ quoteLines.length }} lines</span>
          </div>
          <div class="quote-line" v-for="(line, i) in quoteLines" :key="i">
            <select v-model="line.procedureId" class="select">
              <option v-for="p in NEURO_PROCEDURES" :key="p.id" :value="p.id">{{ p.label }} ({{ p.cpt }})</option>
            </select>
            <button class="btn btn-sm" @click="moveSite(line)">{{ line.siteOfCare }}</button>
            <input v-model.number="line.billed" class="input mono" type="number" min="0" step="50" />
            <input v-model.number="line.units" class="input mono" type="number" min="1" step="1" style="width: 62px" />
            <div class="mod-row">
              <button v-for="m in ['JW', 'JZ', '26', 'TC']" :key="m" class="btn btn-sm" :data-active="line.modifiers.includes(m)" @click="toggleModifier(line, m)">{{ m }}</button>
            </div>
            <button class="btn btn-sm" @click="removeLine(i)">✕</button>
          </div>
          <div class="row gap-2 wrap" style="margin-top: 8px">
            <button class="btn btn-sm" @click="addLine">+ Add procedure line</button>
            <label v-if="showMultiplier" class="row gap-1 tiny dim">
              CPT multiplier
              <input v-model.number="cptMultiplier" type="range" min="0.8" max="1.6" step="0.05" style="width: 90px" />
              <strong class="mono">{{ cptMultiplier.toFixed(2) }}×</strong>
            </label>
          </div>
        </div>

        <div class="glass-card">
          <div class="card-head">
            <p class="eyebrow">Audit result</p>
            <div class="row gap-2">
              <span class="chip chip-ok">savings {{ audit.totalSavings.toLocaleString() }} USD</span>
              <span class="chip chip-crit">over {{ audit.totalOvercharge.toLocaleString() }} USD</span>
            </div>
          </div>
          <table class="data-table">
            <thead>
              <tr><th>Procedure</th><th>Site</th><th class="num">Billed</th><th class="num">Fair mid</th><th class="num">Δ</th><th class="num">Savings</th><th>Verdict</th></tr>
            </thead>
            <tbody>
              <tr v-for="(row, i) in audit.lines" :key="i">
                <td>{{ row.procedure?.label }}<br /><span class="tiny dim">{{ row.procedure?.cpt }}</span></td>
                <td><span class="chip" :class="row.siteOfCare === 'HOPD' ? 'chip-crit' : 'chip-ok'">{{ row.siteOfCare }}</span></td>
                <td class="num">{{ row.billed }}</td>
                <td class="num">{{ row.fairRange.mid }}</td>
                <td class="num" :class="row.overChargePercent > 60 ? 'crit' : ''">{{ row.overCharge }}</td>
                <td class="num ok">{{ row.potentialSavings }}</td>
                <td>
                  <span v-for="f in row.flags" :key="f" class="chip" :class="f === 'HOPD_MARKUP_EXCESSIVE' ? 'chip-crit' : 'chip-warn'">{{ f.replaceAll('_', ' ') }}</span>
                </td>
              </tr>
            </tbody>
          </table>
          <p class="small" style="margin-top: 8px">{{ audit.headline }}</p>
          <div v-if="audit.criticalFindings.length" class="glass-panel" style="margin-top: 8px">
            <p class="eyebrow" style="margin-bottom: 4px">Billing compliance findings</p>
            <ul class="tiny" style="line-height: 1.5">
              <li v-for="(f, i) in audit.criticalFindings" :key="i"><strong>{{ f.procedure }}</strong> — {{ f.issue }}</li>
            </ul>
          </div>
        </div>
      </section>

      <!-- APPEAL -->
      <section v-else class="grid-2" style="align-items: start">
        <div class="glass-card">
          <p class="eyebrow" style="margin-bottom: 7px">Appeal builder</p>
          <label class="field" style="margin-bottom: 7px"><span class="field-label">Patient</span><input v-model="appeal.patient" class="input" /></label>
          <label class="field" style="margin-bottom: 7px"><span class="field-label">Insurer</span><input v-model="appeal.insurer" class="input" /></label>
          <label class="field" style="margin-bottom: 7px"><span class="field-label">Therapy</span><input v-model="appeal.therapy" class="input" /></label>
          <label class="field" style="margin-bottom: 7px"><span class="field-label">Denial reason</span><input v-model="appeal.denialReason" class="input" /></label>
          <label class="field" style="margin-bottom: 7px"><span class="field-label">Provider</span><input v-model="appeal.provider" class="input" /></label>
          <div class="divider" style="margin: 8px 0"></div>
          <p class="eyebrow" style="margin-bottom: 5px">Failed preventives (≥ 2 required)</p>
          <label v-for="(f, i) in appeal.failed" :key="i" class="field" style="margin-bottom: 6px">
            <span class="field-label">{{ f.name }} · {{ f.dose }} · {{ f.durationWeeks }} wk</span>
            <input v-model="f.reason" class="input" />
          </label>
          <div class="row gap-2" style="margin-top: 8px">
            <button class="btn btn-sm" @click="copyAppeal">Copy letter</button>
            <button class="btn btn-sm" @click="downloadAppeal">Download .txt</button>
            <button class="btn btn-sm btn-primary" @click="printLetter">Print</button>
          </div>
        </div>
        <div class="glass-card">
          <p class="eyebrow" style="margin-bottom: 6px">Medical necessity letter</p>
          <pre class="letter mono">{{ appealText }}</pre>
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

.specimen-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(215px, 1fr)); gap: 7px; }
.specimen {
  display: flex; flex-direction: column; gap: 4px; align-items: flex-start; text-align: left;
  padding: 8px 10px; border-radius: var(--r-xs);
  background: color-mix(in srgb, var(--bg-0) 42%, transparent);
  border: 1px solid color-mix(in srgb, var(--text-0) 9%, transparent);
}
.specimen.active { border-color: color-mix(in srgb, var(--accent-cyan) 70%, transparent); background: color-mix(in srgb, var(--accent-cyan) 11%, transparent); }
.specimen strong { font-size: 11.5px; font-weight: 640; line-height: 1.25; }
.specimen em { font-style: normal; font-size: 10px; color: var(--text-2); line-height: 1.35; }

.card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
.progress-line { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.progress-line .bar { flex: 1; }
.metric-card { padding: 9px 11px; }

.quote-line {
  display: grid;
  grid-template-columns: minmax(160px, 2fr) auto 96px 62px minmax(130px, 1.2fr) auto;
  gap: 6px;
  align-items: center;
  padding: 5px 0;
  border-bottom: 1px solid color-mix(in srgb, var(--text-0) 6%, transparent);
}
.mod-row { display: flex; gap: 3px; flex-wrap: wrap; }

.letter {
  white-space: pre-wrap;
  font-size: 10.5px;
  line-height: 1.5;
  max-height: 520px;
  overflow: auto;
  margin: 0;
  padding: 9px;
  border-radius: var(--r-xs);
  background: color-mix(in srgb, var(--bg-0) 55%, transparent);
  border: 1px solid color-mix(in srgb, var(--text-0) 8%, transparent);
}

.btn[data-active='true'] { background: color-mix(in srgb, var(--accent-cyan) 22%, transparent); border-color: color-mix(in srgb, var(--accent-cyan) 45%, transparent); }

@media (max-width: 900px) {
  .quote-line { grid-template-columns: 1fr 1fr; }
}
@media (max-width: 640px) {
  .module-head { padding: 9px 11px; }
  .module-body { padding: 9px 10px 16px; }
  .module-head h2 { font-size: 13.5px; }
  .quote-line { grid-template-columns: 1fr; }
}
</style>
