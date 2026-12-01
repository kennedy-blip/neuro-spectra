<script setup>
/**
 * StrokeDysarthriaNihssLab.vue — Module 3.
 * 48 kHz /pa-ta-ka/ diadochokinetic analyser, 12-pole LPC vowel space (tVSA/FCR),
 * central-vs-peripheral facial palsy differentiator, full NIHSS / RACE / ABCD2
 * calculators and the last-known-well thrombolysis + thrombectomy clocks.
 */
import { ref, computed, reactive, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import {
  SPEECH_SPECIMENS,
  AUDIO_SAMPLE_HZ,
  synthesizeDdk,
  detectSyllableOnsets,
  ddkMetrics,
  triangularVowelSpace,
  extractVowelFormants,
  facialPalsyDifferential,
  scoreBeFast,
  scoreNihss,
  scoreRace,
  scoreAbcd2,
  lkwClock,
  triageVerdict,
  buildStrokeAudit,
  spectrogramFrames,
  NIHSS_ITEMS,
  RACE_ITEMS,
  ABCD2_ITEMS,
  BE_FAST_ITEMS,
  THROMBOLYSIS_WINDOW_MINUTES,
  THROMBECTOMY_WINDOW_MINUTES,
  NEURONS_LOST_PER_MINUTE
} from '../../engines/strokeDysarthriaNihssEngine.js'
import { prepareCanvas, themeColors, drawSeries, drawScatter, drawSpectrogram } from '../../composables/useOscilloscope.js'
import { useHardwareGatekeeper } from '../../composables/useHardwareGatekeeper.js'
import { useNeuroStore, pushLive, setReport, toast } from '../../composables/useNeuroStore.js'
import { putRecord, STORES } from '../../db/indexedDbNeuroVault.js'
import { clamp, round } from '../../engines/mathCore.js'

defineProps({ compact: { type: Boolean, default: false } })
const store = useNeuroStore()
const state = store.state
const hw = useHardwareGatekeeper()

const tab = ref('ddk')
const specimenId = ref('healthy')
const analysing = ref(false)
const progress = ref(0)
const waveCanvas = ref(null)
const specCanvas = ref(null)
const vowelCanvas = ref(null)
const saved = ref(false)
const errorMsg = ref('')

const specimen = computed(() => SPEECH_SPECIMENS.find((s) => s.id === specimenId.value) ?? SPEECH_SPECIMENS[0])
const analysis = ref(null)

/* --------- facial palsy --------- */
const facial = reactive({
  browAsymmetry: false,
  eyeClosureWeak: false,
  nasolabialDroop: true,
  mouthDroop: true,
  side: 'RIGHT'
})
const facialResult = computed(() => facialPalsyDifferential(facial))
function loadFacialPreset(kind) {
  const presets = {
    central: { browAsymmetry: false, eyeClosureWeak: false, nasolabialDroop: true, mouthDroop: true, side: 'RIGHT' },
    peripheral: { browAsymmetry: true, eyeClosureWeak: true, nasolabialDroop: true, mouthDroop: true, side: 'LEFT' },
    upper: { browAsymmetry: true, eyeClosureWeak: true, nasolabialDroop: false, mouthDroop: false, side: 'LEFT' },
    none: { browAsymmetry: false, eyeClosureWeak: false, nasolabialDroop: false, mouthDroop: false, side: 'RIGHT' }
  }
  Object.assign(facial, presets[kind])
}

/* --------- BE-FAST --------- */
const befastFlags = reactive({ balance: false, eyes: false, face: true, arm: true, speech: true })
const befast = computed(() => scoreBeFast(befastFlags))

/* --------- NIHSS --------- */
const nihssScores = reactive({})
const nihss = computed(() => scoreNihss(nihssScores))
function loadNihssPreset(kind) {
  for (const k of Object.keys(nihssScores)) delete nihssScores[k]
  const presets = {
    clear: {},
    'left-mca': { '1a': 0, '1b': 1, '1c': 0, 2: 1, 3: 1, 4: 2, '5a': 2, '5b': 0, '6a': 1, '6b': 0, 7: 0, 8: 1, 9: 1, 10: 1, 11: 0 },
    severe: { '1a': 1, '1b': 2, '1c': 1, 2: 2, 3: 2, 4: 3, '5a': 4, '5b': 1, '6a': 4, '6b': 1, 7: 2, 8: 2, 9: 2, 10: 2, 11: 2 }
  }
  Object.assign(nihssScores, presets[kind] ?? {})
}

/* --------- RACE --------- */
const raceScores = reactive({ facial: 1, arm: 2, leg: 2, gaze: 1, language: 1 })
const race = computed(() => scoreRace(raceScores))
function loadRacePreset(kind) {
  const presets = {
    clear: { facial: 0, arm: 0, leg: 0, gaze: 0, language: 0 },
    lvo: { facial: 1, arm: 2, leg: 2, gaze: 1, language: 1 },
    distal: { facial: 1, arm: 0, leg: 0, gaze: 0, language: 0 }
  }
  Object.assign(raceScores, presets[kind])
}

/* --------- ABCD2 --------- */
const abcd2Scores = reactive({ age: 1, bp: 1, clinical: 2, duration: 1, diabetes: 0 })
const abcd2 = computed(() => scoreAbcd2(abcd2Scores))

/* --------- LKW clock --------- */
const lkwOffsetMin = ref(90)
const nowTick = ref(Date.now())
const lkw = computed(() => lkwClock(nowTick.value - lkwOffsetMin.value * 60000, nowTick.value))
const verdict = computed(() =>
  triageVerdict({
    befast: befast.value,
    nihss: nihss.value,
    race: race.value,
    ddk: analysis.value?.metrics,
    facial: facialResult.value,
    lkw: lkw.value
  })
)

let timer = 0
let raf = 0

function analyse() {
  if (analysing.value) return
  analysing.value = true
  saved.value = false
  progress.value = 0
  const spec = specimen.value
  const t0 = performance.now()
  const run = () => {
    const elapsed = performance.now() - t0
    progress.value = clamp(elapsed / 900, 0, 1)
    if (progress.value < 1) {
      raf = requestAnimationFrame(run)
      return
    }
    const ddk = synthesizeDdk(spec, 5, AUDIO_SAMPLE_HZ, spec.id.length * 331)
    const detected = detectSyllableOnsets(ddk.samples, AUDIO_SAMPLE_HZ)
    const metrics = ddkMetrics(detected.onsets, ddk.syllables.map((s) => s.durationMs))
    const formants = extractVowelFormants(ddk)
    const tvsa = triangularVowelSpace(formants)
    const frames = spectrogramFrames(ddk.samples, AUDIO_SAMPLE_HZ, 2048, 1024, 130)
    analysis.value = { ddk, detected, metrics, formants, tvsa, frames }
    analysing.value = false
    pushLive({ strokeUrgency: verdict.value.level === 'EMERGENCY_DIRECT_TO_CSC' ? 1 : verdict.value.level === 'EMERGENCY' ? 0.7 : 0.15 })
    setReport('lastStroke', { metrics, tvsa, facial: facialResult.value, befast: befast.value, nihss: nihss.value, race: race.value, abcd2: abcd2.value, lkw: lkw.value, specimenId: spec.id })
    nextTick(() => {
      drawWave()
      drawSpectrogramCanvas()
      drawVowel()
    })
    toast(`DDK ${metrics.rate.toFixed(2)} syl/s · tVSA ${tvsa.tVSA.toLocaleString()} Hz²`, 'info')
  }
  raf = requestAnimationFrame(run)
}

function drawWave() {
  if (!waveCanvas.value || !analysis.value) return
  const prep = prepareCanvas(waveCanvas.value, 120)
  if (!prep) return
  const { ctx, w, h } = prep
  const colors = themeColors()
  const { samples, sampleHz } = analysis.value.ddk
  const stride = Math.max(1, Math.floor(samples.length / 2400))
  const pts = []
  for (let i = 0; i < samples.length; i += stride) pts.push({ x: i / sampleHz, y: samples[i] })
  const markers = analysis.value.detected.onsets.map((t) => ({ x: t, vertical: true, color: colors.amber, dash: [2, 4] }))
  drawSeries(ctx, w, h, [{ points: pts, color: colors.cyan, width: 1, fill: false }], {
    colors,
    yDomain: [-1, 1],
    xDomain: [0, 5],
    yLabel: 'amp',
    xLabel: 's',
    markers,
    divisions: 4
  })
}

function drawSpectrogramCanvas() {
  if (!specCanvas.value || !analysis.value) return
  const prep = prepareCanvas(specCanvas.value, 140)
  if (!prep) return
  const { ctx, w, h } = prep
  drawSpectrogram(ctx, w, h, analysis.value.frames, { colors: themeColors(), maxHz: 5000 })
}

function drawVowel() {
  if (!vowelCanvas.value || !analysis.value) return
  const prep = prepareCanvas(vowelCanvas.value, 200)
  if (!prep) return
  const { ctx, w, h } = prep
  const colors = themeColors()
  const { i, a, u } = analysis.value.formants
  const points = [
    { x: i[1], y: i[0], label: '/i/ ' + i[0] + '·' + i[1], color: colors.cyan },
    { x: a[1], y: a[0], label: '/ɑ/ ' + a[0] + '·' + a[1], color: colors.emerald },
    { x: u[1], y: u[0], label: '/u/ ' + u[0] + '·' + u[1], color: colors.violet }
  ]
  drawScatter(ctx, w, h, points, {
    colors,
    xDomain: [600, 2600],
    yDomain: [150, 900],
    polygon: points,
    xLabel: 'F2 (Hz)',
    yLabel: 'F1 (Hz)'
  })
}

async function persist() {
  try {
    await putRecord(
      STORES.STROKE,
      buildStrokeAudit({
        ddk: analysis.value?.metrics,
        tvsa: analysis.value?.tvsa,
        facial: facialResult.value,
        befast: befast.value,
        nihss: nihss.value,
        race: race.value,
        abcd2: abcd2.value,
        lkw: lkw.value,
        specimenId: specimenId.value
      })
    )
    saved.value = true
    toast('Stroke audit written to the vault', 'ok')
  } catch (err) {
    errorMsg.value = err.message
    toast(`Vault write failed: ${err.message}`, 'warn')
  }
}

const clockTone = computed(() => {
  if (!lkw.value.tpaEligible) return 'crit'
  return lkw.value.tpaRemainingMin < 60 ? 'warn' : 'ok'
})

watch(
  () => state.theme,
  () =>
    nextTick(() => {
      drawWave()
      drawSpectrogramCanvas()
      drawVowel()
    })
)

onMounted(async () => {
  timer = window.setInterval(() => (nowTick.value = Date.now()), 1000)
  await nextTick()
  analyse()
})

onBeforeUnmount(() => {
  window.clearInterval(timer)
  cancelAnimationFrame(raf)
})
</script>

<template>
  <div class="module">
    <div class="module-head">
      <div>
        <p class="eyebrow">Module 03 · Acute Stroke</p>
        <h2>BE-FAST / NIHSS / RACE Triage &amp; Acoustic Dysarthria Lab</h2>
        <p class="tiny dim">
          48 kHz /pa-ta-ka/ DDK · 12-pole LPC triangular vowel space · {{ AUDIO_SAMPLE_HZ / 1000 }} kHz unprocessed PCM
        </p>
      </div>
      <div class="head-actions">
        <span class="chip" :class="verdict.level.includes('EMERGENCY') ? 'chip-crit' : verdict.level === 'URGENT' ? 'chip-warn' : 'chip-ok'">
          <i class="chip-dot"></i>{{ verdict.level.replaceAll('_', ' ') }}
        </span>
        <button class="btn btn-sm btn-primary" :disabled="analysing" @click="analyse">
          {{ analysing ? 'Analysing…' : '▶ Re-run /pa-ta-ka/' }}
        </button>
      </div>
    </div>

    <div class="module-body scroll-y">
      <div class="tabs">
        <button class="tab" :data-active="tab === 'ddk'" @click="tab = 'ddk'">DDK &amp; vowel space</button>
        <button class="tab" :data-active="tab === 'facial'" @click="tab = 'facial'">Facial palsy</button>
        <button class="tab" :data-active="tab === 'nihss'" @click="tab = 'nihss'">NIHSS / RACE / ABCD2</button>
        <button class="tab" :data-active="tab === 'clock'" @click="tab = 'clock'">Thrombolysis clock</button>
      </div>

      <!-- DDK -->
      <section v-if="tab === 'ddk'" class="col gap-3">
        <div class="specimen-row">
          <button
            v-for="sp in SPEECH_SPECIMENS"
            :key="sp.id"
            class="specimen"
            :class="{ active: specimenId === sp.id }"
            @click="specimenId = sp.id; analyse()"
          >
            <span class="chip" :class="sp.severity === 'CRITICAL' ? 'chip-crit' : sp.severity === 'ABNORMAL' ? 'chip-warn' : 'chip-ok'">
              {{ sp.severity }}
            </span>
            <strong>{{ sp.label }}</strong>
            <em>{{ sp.note }}</em>
          </button>
        </div>

        <div class="grid-2" style="align-items: start">
          <div class="glass-card">
            <div class="card-head">
              <p class="eyebrow">Waveform · 5 s /pa-ta-ka/</p>
              <span class="chip chip-info" v-if="analysis">{{ analysis.metrics.syllableCount }} syllables</span>
            </div>
            <div class="canvas-frame" style="height: 120px">
              <canvas ref="waveCanvas" style="height: 120px"></canvas>
            </div>
            <div class="progress-line">
              <div class="bar"><div class="bar-fill" :style="{ width: `${progress * 100}%` }"></div></div>
              <span class="tiny dim mono">{{ (progress * 100).toFixed(0) }} %</span>
            </div>
            <div class="grid-3" style="margin-top: 9px">
              <div class="metric-card glass-panel">
                <p class="metric-label">DDK rate</p>
                <p class="metric-value" :class="analysis && analysis.metrics.rate < 3.6 ? 'crit' : 'ok'">
                  {{ analysis ? analysis.metrics.rate.toFixed(2) : '—' }}<span class="metric-unit">syl/s</span>
                </p>
                <p class="tiny dim">normal 5.5–7.0</p>
              </div>
              <div class="metric-card glass-panel">
                <p class="metric-label">Interval jitter</p>
                <p class="metric-value" :class="analysis && analysis.metrics.jitterPercent > 25 ? 'crit' : 'ok'">
                  {{ analysis ? analysis.metrics.jitterPercent.toFixed(1) : '—' }}<span class="metric-unit">%</span>
                </p>
                <p class="tiny dim">ataxic &gt; 25 %</p>
              </div>
              <div class="metric-card glass-panel">
                <p class="metric-label">VOT</p>
                <p class="metric-value">{{ specimen.ddkRate }}</p>
                <p class="tiny dim">{{ analysis?.metrics.classification.replaceAll('_', ' ') }}</p>
              </div>
            </div>
          </div>

          <div class="glass-card">
            <p class="eyebrow" style="margin-bottom: 6px">Spectrogram · LPC formant ridges</p>
            <div class="canvas-frame" style="height: 140px">
              <canvas ref="specCanvas" style="height: 140px"></canvas>
            </div>
            <div class="grid-2" style="margin-top: 9px">
              <div class="metric-card glass-panel">
                <p class="metric-label">tVSA</p>
                <p class="metric-value" :class="analysis && analysis.tvsa.tVSA < 180000 ? 'warn' : 'ok'">
                  {{ analysis ? analysis.tvsa.tVSA.toLocaleString() : '—' }}<span class="metric-unit">Hz²</span>
                </p>
                <p class="tiny dim">normative ≈ 285 000</p>
              </div>
              <div class="metric-card glass-panel">
                <p class="metric-label">FCR</p>
                <p class="metric-value" :class="analysis && analysis.tvsa.fcr > 1.2 ? 'crit' : 'ok'">
                  {{ analysis ? analysis.tvsa.fcr.toFixed(3) : '—' }}
                </p>
                <p class="tiny dim">centralized &gt; 1.20</p>
              </div>
            </div>
          </div>
        </div>

        <div class="glass-card">
          <p class="eyebrow" style="margin-bottom: 6px">Triangular vowel space area — F1/F2 scatter</p>
          <div class="canvas-frame" style="height: 200px">
            <canvas ref="vowelCanvas" style="height: 200px"></canvas>
          </div>
          <p class="tiny dim" style="margin-top: 7px">
            tVSA = ½ |F1<sub>/i/</sub>(F2<sub>/ɑ/</sub>−F2<sub>/u/</sub>) + F1<sub>/ɑ/</sub>(F2<sub>/u/</sub>−F2<sub>/i/</sub>)
            + F1<sub>/u/</sub>(F2<sub>/i/</sub>−F2<sub>/ɑ/</sub>)| — the collapse of this triangle tracks
            articulatory imprecision before speech becomes unintelligible.
          </p>
          <div class="row gap-2 wrap" style="margin-top: 8px">
            <span class="chip chip-info">{{ verdict.speechMotorDifferential }}</span>
            <button class="btn btn-sm" @click="persist">{{ saved ? '✓ Saved' : 'Save stroke audit' }}</button>
          </div>
        </div>
      </section>

      <!-- FACIAL -->
      <section v-else-if="tab === 'facial'" class="col gap-3">
        <div class="glass-card">
          <div class="card-head">
            <p class="eyebrow">Central (forehead-sparing) vs peripheral CN VII</p>
            <span class="chip" :class="facialResult.diagnosis === 'CENTRAL_FACIAL_PALSY_FOREHEAD_SPARING' ? 'chip-crit' : facialResult.diagnosis === 'PERIPHERAL_CN7_PALSY' ? 'chip-warn' : 'chip-ok'">
              {{ facialResult.urgency.replaceAll('_', ' ') }}
            </span>
          </div>
          <div class="row gap-1 wrap" style="margin-bottom: 10px">
            <button class="btn btn-sm" @click="loadFacialPreset('central')">Central stroke</button>
            <button class="btn btn-sm" @click="loadFacialPreset('peripheral')">Bell's palsy</button>
            <button class="btn btn-sm" @click="loadFacialPreset('upper')">Upper-only</button>
            <button class="btn btn-sm" @click="loadFacialPreset('none')">Symmetrical</button>
          </div>
          <div class="grid-2">
            <div>
              <label class="check-row"><input v-model="facial.browAsymmetry" type="checkbox" /> Brow elevation asymmetry (upper face)</label>
              <label class="check-row"><input v-model="facial.eyeClosureWeak" type="checkbox" /> Eye closure weakness (upper face)</label>
              <label class="check-row"><input v-model="facial.nasolabialDroop" type="checkbox" /> Nasolabial fold flattening (lower face)</label>
              <label class="check-row"><input v-model="facial.mouthDroop" type="checkbox" /> Oral commissure droop (lower face)</label>
              <label class="field" style="margin-top: 8px">
                <span class="field-label">Affected side</span>
                <select v-model="facial.side" class="select">
                  <option value="LEFT">Left</option>
                  <option value="RIGHT">Right</option>
                </select>
              </label>
            </div>
            <div class="glass-panel">
              <p class="eyebrow" style="margin-bottom: 5px">Differential</p>
              <p class="strong" style="font-size: 13px">{{ facialResult.diagnosis.replaceAll('_', ' ') }}</p>
              <p class="small" style="margin-top: 6px; line-height: 1.45">{{ facialResult.rationale }}</p>
              <div class="divider" style="margin: 9px 0"></div>
              <div class="kv"><span class="dim tiny">Upper face</span><strong class="mono small">{{ facialResult.upperFaceInvolved ? 'involved' : 'spared' }}</strong></div>
              <div class="kv"><span class="dim tiny">Lower face</span><strong class="mono small">{{ facialResult.lowerFaceInvolved ? 'involved' : 'spared' }}</strong></div>
              <div class="kv"><span class="dim tiny">House-Brackmann</span><strong class="mono small">{{ facialResult.houseBrackmann ?? 'n/a' }}</strong></div>
            </div>
          </div>
        </div>

        <div class="glass-card">
          <p class="eyebrow" style="margin-bottom: 7px">BE-FAST screen</p>
          <div class="check-grid">
            <label v-for="item in BE_FAST_ITEMS" :key="item.id" class="check-row">
              <input v-model="befastFlags[item.id]" type="checkbox" :disabled="item.points === 0" />
              <span><strong>{{ item.letter }}</strong> — {{ item.label }}</span>
            </label>
          </div>
          <p class="small" :class="befast.positive ? 'crit' : ''" style="margin-top: 8px">{{ befast.action }}</p>
        </div>
      </section>

      <!-- NIHSS -->
      <section v-else-if="tab === 'nihss'" class="col gap-3">
        <div class="glass-card">
          <div class="card-head">
            <p class="eyebrow">NIHSS 0–42 (11 categories / 15 items)</p>
            <div class="row gap-2">
              <span class="chip chip-info mono">{{ nihss.total }} / 42</span>
              <span class="chip" :class="nihss.severity === 'SEVERE' ? 'chip-crit' : nihss.severity === 'MODERATE' || nihss.severity === 'MODERATE_SEVERE' ? 'chip-warn' : 'chip-ok'">
                {{ nihss.category }}
              </span>
            </div>
          </div>
          <div class="row gap-1 wrap" style="margin-bottom: 8px">
            <button class="btn btn-sm" @click="loadNihssPreset('clear')">Clear</button>
            <button class="btn btn-sm" @click="loadNihssPreset('left-mca')">Left MCA syndrome</button>
            <button class="btn btn-sm" @click="loadNihssPreset('severe')">Severe</button>
          </div>
          <div class="nihss-grid">
            <label v-for="item in NIHSS_ITEMS" :key="item.id" class="field">
              <span class="field-label">{{ item.label }}</span>
              <select v-model.number="nihssScores[item.id]" class="select">
                <option :value="0">0 — none</option>
                <option v-for="opt in item.options.filter((o) => o.v > 0)" :key="opt.v" :value="opt.v">
                  {{ opt.v }} — {{ opt.t }}
                </option>
              </select>
            </label>
          </div>
          <p class="tiny dim" style="margin-top: 8px">
            Thrombolysis candidacy band 4–25 · large-vessel suspicion at NIHSS ≥ 10.
          </p>
        </div>

        <div class="grid-2" style="align-items: start">
          <div class="glass-card">
            <div class="card-head">
              <p class="eyebrow">RACE 0–9 · large-vessel occlusion</p>
              <span class="chip" :class="race.lvoPredicted ? 'chip-crit' : 'chip-ok'">RACE {{ race.score }}</span>
            </div>
            <div class="row gap-1 wrap" style="margin-bottom: 8px">
              <button class="btn btn-sm" @click="loadRacePreset('clear')">Clear</button>
              <button class="btn btn-sm" @click="loadRacePreset('lvo')">LVO pattern</button>
              <button class="btn btn-sm" @click="loadRacePreset('distal')">Distal</button>
            </div>
            <label v-for="item in RACE_ITEMS" :key="item.id" class="field" style="margin-bottom: 6px">
              <span class="field-label">{{ item.label }} (×{{ item.weight }})</span>
              <select v-model.number="raceScores[item.id]" class="select">
                <option v-for="opt in item.options" :key="opt.v" :value="opt.v">{{ opt.v }} — {{ opt.t }}</option>
              </select>
            </label>
            <p class="small" style="margin-top: 7px">{{ race.action }}</p>
            <p class="tiny dim" style="margin-top: 5px">Sensitivity for LVO: {{ (race.sensitivity * 100).toFixed(0) }} %</p>
          </div>

          <div class="glass-card">
            <div class="card-head">
              <p class="eyebrow">ABCD2 · 48 h TIA risk</p>
              <span class="chip" :class="abcd2.tier === 'HIGH_RISK' ? 'chip-crit' : abcd2.tier === 'MODERATE_RISK' ? 'chip-warn' : 'chip-ok'">
                {{ abcd2.total }} / 7
              </span>
            </div>
            <label v-for="item in ABCD2_ITEMS" :key="item.id" class="field" style="margin-bottom: 6px">
              <span class="field-label">{{ item.label }}</span>
              <select v-model.number="abcd2Scores[item.id]" class="select">
                <option v-for="opt in item.options" :key="opt.v" :value="opt.v">{{ opt.v }} — {{ opt.t }}</option>
              </select>
            </label>
            <div class="kv"><span class="dim tiny">48 h stroke risk</span><strong class="mono small">{{ abcd2.risk48hPercent }} %</strong></div>
            <div class="kv"><span class="dim tiny">7 d stroke risk</span><strong class="mono small">{{ abcd2.risk7dPercent }} %</strong></div>
            <p class="small" style="margin-top: 7px">{{ abcd2.action }}</p>
          </div>
        </div>
      </section>

      <!-- CLOCK -->
      <section v-else class="col gap-3">
        <div class="glass-card">
          <div class="card-head">
            <div>
              <p class="eyebrow">Last-known-well golden window</p>
              <strong class="small">{{ verdict.headline }}</strong>
            </div>
            <span class="chip" :class="`chip-${clockTone}`">{{ lkw.phase.replaceAll('_', ' ') }}</span>
          </div>
          <label class="field" style="margin-bottom: 10px">
            <span class="field-label">Minutes since last known well: {{ lkwOffsetMin }}</span>
            <input v-model.number="lkwOffsetMin" type="range" min="0" max="1500" step="5" />
          </label>
          <div class="grid-4">
            <div class="metric-card glass-panel">
              <p class="metric-label">Elapsed</p>
              <p class="metric-value">{{ lkw.elapsedMin.toFixed(0) }}<span class="metric-unit">min</span></p>
            </div>
            <div class="metric-card glass-panel">
              <p class="metric-label">tPA remaining</p>
              <p class="metric-value" :class="lkw.tpaEligible ? (lkw.tpaRemainingMin < 60 ? 'warn' : 'ok') : 'crit'">
                {{ Math.max(0, lkw.tpaRemainingMin).toFixed(0) }}<span class="metric-unit">min</span>
              </p>
              <p class="tiny dim">4.5 h IV tenecteplase</p>
            </div>
            <div class="metric-card glass-panel">
              <p class="metric-label">Thrombectomy</p>
              <p class="metric-value" :class="lkw.thrombectomyEligible ? 'ok' : 'crit'">
                {{ Math.max(0, lkw.thrombectomyRemainingMin).toFixed(0) }}<span class="metric-unit">min</span>
              </p>
              <p class="tiny dim">24 h DAWN/DEFUSE-3</p>
            </div>
            <div class="metric-card glass-panel">
              <p class="metric-label">Neurons lost</p>
              <p class="metric-value crit">{{ (lkw.neuronsLost / 1e6).toFixed(1) }}<span class="metric-unit">M</span></p>
              <p class="tiny dim">{{ NEURONS_LOST_PER_MINUTE.toLocaleString()}} / min</p>
            </div>
          </div>
          <div class="bar" style="margin-top: 10px">
            <div
              class="bar-fill"
              :class="clockTone"
              :style="{ width: `${clamp((lkw.elapsedMin / THROMBOLYSIS_WINDOW_MINUTES) * 100, 0, 100)}%` }"
            ></div>
            <div class="bar-marker" :style="{ left: '100%' }"></div>
          </div>
          <div class="twin-clock">
            <div>
              <p class="eyebrow">IV tenecteplase 0.25 mg/kg</p>
              <p class="metric-value">{{ lkw.tenecteplaseDoseMg }}<span class="metric-unit">mg</span></p>
              <p class="tiny dim">70 kg model · max 25 mg</p>
            </div>
            <div>
              <p class="eyebrow">IV alteplase 0.9 mg/kg</p>
              <p class="metric-value">{{ lkw.alteplaseDoseMg }}<span class="metric-unit">mg</span></p>
              <p class="tiny dim">10 % bolus + 60 min infusion</p>
            </div>
            <div>
              <p class="eyebrow">Salvageable tissue</p>
              <p class="metric-value">{{ lkw.strokeVolumeMl }}<span class="metric-unit">mL</span></p>
              <p class="tiny dim">1.9 mL/min infarct growth</p>
            </div>
          </div>
          <p class="small" style="margin-top: 9px">
            Every minute of faster door-to-needle time saves ≈ {{ NEURONS_LOST_PER_MINUTE.toLocaleString() }}
            neurons — treat the clock as the clinical variable.
          </p>
        </div>

        <div class="glass-card">
          <p class="eyebrow" style="margin-bottom: 6px">Composite triage verdict</p>
          <p class="strong" style="font-size: 14px">{{ verdict.headline }}</p>
          <div class="row gap-1 wrap" style="margin-top: 8px">
            <span v-for="f in verdict.flags" :key="f" class="chip chip-warn">{{ f }}</span>
            <span v-if="!verdict.flags.length" class="chip chip-ok">no acute stroke flag</span>
          </div>
          <button class="btn btn-sm btn-block" style="margin-top: 9px" @click="persist">Save stroke audit</button>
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
.kv { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 2.5px 0; }

.check-row { display: flex; align-items: flex-start; gap: 8px; padding: 4px 0; font-size: 12px; cursor: pointer; }
.check-row input { width: 15px; height: 15px; accent-color: var(--accent-cyan); margin-top: 1px; }
.check-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 2px 14px; }

.nihss-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 7px 12px; }

.twin-clock { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-top: 12px; }

@media (max-width: 640px) {
  .module-head { padding: 9px 11px; }
  .module-body { padding: 9px 10px 16px; }
  .module-head h2 { font-size: 13.5px; }
}
</style>
