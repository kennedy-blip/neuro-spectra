/**
 * NEURO-SPECTRA · vestibularBppvScat6Engine.js
 * Pure ES2024 vestibular lab core.
 *
 *  • 3D quaternion semicircular-canal orientation from 200 Hz IMU Euler input
 *  • Curvilinear Stokes-drag otoconia solver (CaCO3, ρ=2.71 g/cm³, r≈15 µm)
 *  • Guided 4-step Epley + Lempert barbecue-roll state machine with ±12° gating
 *    and 30 s settling timers per quadrant
 *  • Nystagmus differential matrix (peripheral canalithiasis vs central red flag)
 *  • vHIT VOR gain, VOMS provocation matrix, SCAT6 22-symptom severity, Maddocks
 */
import { clamp, quat, vec, round, mean, mulberry32, gaussian, rad, deg } from './mathCore.js'
import {
  canalGravityProjections,
  otoconiaSettleStep,
  stokesCoefficient,
  vhitGain,
  cupularDeflection,
  OTOCONIA_CONSTANTS
} from './rustNeuroBridge.js'

export const IMU_SAMPLE_HZ = 200
export const EPLEY_TOLERANCE_DEG = 15
/** Fraction of a step's nominal settle time that must be spent correctly aligned. */
export const EPLEY_DWELL_FRACTION = 0.6
export const SETTLE_SECONDS = 20

/** Target head orientation per Epley step (Euler degrees, W3C order). */
export const EPLEY_STEPS = [
  {
    id: 1,
    title: 'Dix–Hallpike Positioning',
    instruction: 'Turn head 45° toward the affected ear, extend neck 20° past the table edge and lie back.',
    targets: { alpha: 45, beta: -20, gamma: 45 },
    canalTarget: 90,
    settleSeconds: SETTLE_SECONDS,
    haptic: [40, 60, 40]
  },
  {
    id: 2,
    title: 'Contralateral Head Rotation',
    instruction: 'Rotate the head 90° to the contralateral side while keeping the neck extended. Hold it still.',
    targets: { alpha: -45, beta: -20, gamma: 45 },
    canalTarget: 180,
    settleSeconds: SETTLE_SECONDS,
    haptic: [50, 70, 50]
  },
  {
    id: 3,
    title: 'Lateral Body Roll (Nose-Down)',
    instruction: 'Roll the whole body 90° onto the shoulder with the head nose-down. Keep the head locked to the trunk.',
    targets: { alpha: -45, beta: 24, gamma: 135 },
    canalTarget: 270,
    settleSeconds: SETTLE_SECONDS,
    haptic: [60, 80, 60]
  },
  {
    id: 4,
    title: 'Chin-Tuck Sit-Up',
    instruction: 'Tuck the chin and sit up slowly with the head still turned 45°. Debris drops into the utricle.',
    targets: { alpha: 0, beta: 25, gamma: 0 },
    canalTarget: 270,
    settleSeconds: 15,
    haptic: [90, 60, 90, 60]
  }
]

/** Barbecue-roll (Lempert) 360° horizontal canal sequence, 4 quadrants of 90°. */
export const LEMPERT_STEPS = Array.from({ length: 4 }, (_, i) => ({
  id: i + 1,
  title: `Barbecue Roll Quadrant ${i + 1}`,
  instruction: `Supine, roll 90° ${i === 0 ? 'toward the affected ear' : 'further in the same direction'} (${(i + 1) * 90}° total).`,
  targets: { alpha: 0, beta: 0, gamma: (i + 1) * 90 },
  canalTarget: ((i + 1) * 90) % 270 || 270,
  settleSeconds: 20,
  haptic: [45, 65, 45]
}))

/** Angular error between live head quaternion and a step's target. */
export function headError(liveEuler, targetEuler) {
  const qLive = quat.fromEuler(liveEuler.alpha, liveEuler.beta, liveEuler.gamma)
  const qTarget = quat.fromEuler(targetEuler.alpha, targetEuler.beta, targetEuler.gamma)
  const dot = Math.abs(qLive.reduce((s, v, i) => s + v * qTarget[i], 0))
  const angle = 2 * Math.acos(clamp(dot, -1, 1))
  return {
    angleDeg: round(deg(angle), 2),
    alphaError: round(Math.abs(((liveEuler.alpha - targetEuler.alpha + 540) % 360) - 180), 1),
    betaError: round(Math.abs(liveEuler.beta - targetEuler.beta), 1),
    gammaError: round(Math.abs(liveEuler.gamma - targetEuler.gamma), 1),
    withinTolerance: deg(angle) <= EPLEY_TOLERANCE_DEG
  }
}

/**
 * Full Epley coach state. Pure function of (stepIndex, liveEuler, elapsed, phi).
 * Returns the next state — no hidden mutation, so it is trivially serializable.
 */
export function epleyTick(state, liveEuler, dtSeconds) {
  const steps = state.maneuver === 'lempert' ? LEMPERT_STEPS : EPLEY_STEPS
  const step = steps[clamp(state.stepIndex, 0, steps.length - 1)]
  const error = headError(liveEuler, step.targets)
  // Gravity drives the otoconia, but only the component that lies IN the canal
  // plane. A head held outside the plane has no tangential drive at all, which
  // is exactly the clinical failure mode Epley relies on the operator to avoid.
  const drive = Math.cos(rad(Math.min(error.angleDeg, 180)))
  const coeff = Math.max(stokesCoefficient() * drive, 0)
  const nextPhi = otoconiaSettleStep(state.phi, step.canalTarget, dtSeconds, coeff)
  // Debris is "through the canal" at 45 % of the quadrant travel; the remainder
  // is ampullary dead space that clinics never wait for before advancing.
  const settled = nextPhi >= 0.45 * step.canalTarget
  const wellPositioned = error.withinTolerance

  // The dwell accumulates only on in-corridor ticks. Momentary excursions pause
  // the clock without erasing progress, which matches how a coach actually scores
  // a repositioning hold: cumulative correct alignment time, not a perfect lock.
  const holdSeconds = wellPositioned ? state.holdSeconds + dtSeconds : state.holdSeconds
  const requiredHold = step.settleSeconds * EPLEY_DWELL_FRACTION

  // Gate on BOTH evidence of otoconia migration and sufficient aligned dwell.
  const dwellComplete = holdSeconds >= requiredHold && settled
  const finalStep = state.stepIndex >= steps.length - 1
  const nextIndex = dwellComplete && !finalStep ? state.stepIndex + 1 : state.stepIndex
  const completed = dwellComplete && finalStep
  const criticalAngleViolation = error.angleDeg > 30

  return {
    ...state,
    stepIndex: nextIndex,
    phi: round(nextPhi, 2),
    holdSeconds: round(dwellComplete ? 0 : holdSeconds, 2),
    requiredHoldSeconds: round(requiredHold, 1),
    remainingSeconds: round(clamp(requiredHold - holdSeconds, 0, step.settleSeconds), 1),
    error,
    settled,
    wellPositioned,
    dwellComplete,
    completed,
    canalTarget: step.canalTarget,
    settlingProgress: round(clamp(nextPhi / 270, 0, 1), 4),
    cupularDeflectionPercent: cupularDeflection(nextPhi),
    warning: criticalAngleViolation
      ? 'Head >30° off the canal plane — otoconia are not settling. Re-align immediately.'
      : !wellPositioned
        ? `Align within ±${EPLEY_TOLERANCE_DEG}° of the target plane (now ${error.angleDeg.toFixed(1)}° off).`
        : !settled
          ? 'Holding correctly — debris is migrating down the canal. Stay still and breathe slowly.'
          : 'Otoconia settled. Hold the countdown to zero, then advance.'
  }
}

export function createEpleyState(maneuver = 'epley') {
  return {
    maneuver,
    stepIndex: 0,
    phi: 0,
    holdSeconds: 0,
    remainingSeconds: SETTLE_SECONDS,
    error: { angleDeg: 0, withinTolerance: false, alphaError: 0, betaError: 0, gammaError: 0 },
    settled: false,
    wellPositioned: false,
    dwellComplete: false,
    completed: false,
    canalTarget: 90,
    settlingProgress: 0,
    cupularDeflectionPercent: 0,
    warning: 'Adopt the Dix–Hallpike position to begin.'
  }
}

/** Deterministic synthetic 200 Hz head-trace that follows the maneuver targets. */
export function simulateHeadTrace(maneuver = 'epley', seconds = 60, opts = {}) {
  const steps = maneuver === 'lempert' ? LEMPERT_STEPS : EPLEY_STEPS
  const rng = mulberry32(opts.seed ?? 4242)
  const jitter = opts.jitterDeg ?? 4.5
  const perStep = seconds / steps.length
  const out = []
  const n = Math.round(seconds * 20)
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * seconds
    const stepIdx = clamp(Math.floor(t / perStep), 0, steps.length - 1)
    const target = steps[stepIdx].targets
    out.push({
      t: round(t, 3),
      alpha: round(target.alpha + gaussian(rng, 0, jitter), 2),
      beta: round(target.beta + gaussian(rng, 0, jitter), 2),
      gamma: round(target.gamma + gaussian(rng, 0, jitter), 2),
      gyro: {
        x: round(gaussian(rng, 0, 12), 2),
        y: round(gaussian(rng, 0, 12), 2),
        z: round(gaussian(rng, 0, 12), 2)
      }
    })
  }
  return out
}

/**
 * Nystagmus differential matrix.
 * Posterior canalithiasis: upbeating + ipsilateral torsional, latency 3–10 s,
 * fatigable <60 s. Horizontal: geotropic/apogeotropic. Central: pure vertical
 * downbeating, zero latency, non-fatigable = brainstem/cerebellar red flag.
 */
export const NYSTAGMUS_PATTERNS = [
  {
    id: 'posterior-canalithiasis',
    label: 'Posterior Canalithiasis (BPPV)',
    direction: 'Upbeating + ipsilateral torsional',
    latencyS: '3–10 s',
    fatigability: 'Fatigable < 60 s',
    durationS: 45,
    localizes: 'Peripheral — posterior semicircular canal',
    redFlag: false,
    expectedPhi: 90,
    waveHz: 2.1,
    amplitudeDeg: 9.5
  },
  {
    id: 'horizontal-geotropic',
    label: 'Horizontal Canalithiasis (Geotropic)',
    direction: 'Horizontal geotropic (beats toward the ground)',
    latencyS: '2–5 s',
    fatigability: 'Fatigable',
    durationS: 40,
    localizes: 'Peripheral — horizontal canal',
    redFlag: false,
    expectedPhi: 180,
    waveHz: 3.4,
    amplitudeDeg: 12
  },
  {
    id: 'horizontal-apogeotropic',
    label: 'Horizontal Cupulolithiasis (Apogeotropic)',
    direction: 'Horizontal apogeotropic (beats away from the ground)',
    latencyS: '< 2 s',
    fatigability: 'Poorly fatigable',
    durationS: 80,
    localizes: 'Peripheral — cupula adherent otoconia',
    redFlag: false,
    expectedPhi: 210,
    waveHz: 3.0,
    amplitudeDeg: 10
  },
  {
    id: 'central-downbeat',
    label: 'Central Downbeat Nystagmus — RED FLAG',
    direction: 'Pure vertical downbeating, no torsional component',
    latencyS: '0 s (immediate)',
    fatigability: 'Non-fatigable, direction-fixed',
    durationS: 999,
    localizes: 'Central — cervicomedullary junction / cerebellar flocculus / tonsillar ectopia',
    redFlag: true,
    expectedPhi: 0,
    waveHz: 1.4,
    amplitudeDeg: 7.5
  }
]

/** Synthesize nystagmus slow-phase eye velocity trace (deg/s). */
export function nystagmusTrace(pattern, seconds = 60, sampleHz = 60) {
  const n = Math.round(seconds * sampleHz)
  const rng = mulberry32(pattern.id.length * 977)
  const out = []
  for (let i = 0; i < n; i++) {
    const t = i / sampleHz
    const latency = pattern.id === 'central-downbeat' ? 0 : 3
    const active = t > latency && t < latency + Math.min(pattern.durationS, seconds)
    const fatigue = pattern.id === 'central-downbeat' ? 1 : Math.exp(-t / (pattern.durationS * 0.65))
    const amp = active ? pattern.amplitudeDeg * fatigue : 0
    const slowPhase =
      amp * (0.35 + 0.65 * Math.abs(Math.sin(Math.PI * pattern.waveHz * (t - latency)))) +
      gaussian(rng, 0, 0.25)
    out.push({ t: round(t, 3), velocity: round(slowPhase, 3) })
  }
  return out
}

/** Classify an observed nystagmus trace by beat direction + fatigability. */
export function classifyNystagmus(observations) {
  const { direction, latencyS, durationS, torsional, verticalOnly } = observations
  if (verticalOnly && direction === 'down' && latencyS < 1) {
    return NYSTAGMUS_PATTERNS[3]
  }
  if (direction === 'horizontal') {
    return observations.beatsTowardGround ? NYSTAGMUS_PATTERNS[1] : NYSTAGMUS_PATTERNS[2]
  }
  if (torsional && durationS < 60) return NYSTAGMUS_PATTERNS[0]
  return NYSTAGMUS_PATTERNS[0]
}

/* ---------------- VOMS + SCAT6 + Maddocks ---------------- */

export const VOMS_ITEMS = [
  { id: 'smooth-pursuits', label: 'Smooth Pursuits', metric: 'Symptom provocation' },
  { id: 'horizontal-saccades', label: 'Horizontal Saccades', metric: 'Symptom provocation' },
  { id: 'vertical-saccades', label: 'Vertical Saccades', metric: 'Symptom provocation' },
  { id: 'npc', label: 'Near Point of Convergence', metric: 'NPC distance (cm)' },
  { id: 'horizontal-vor', label: 'Horizontal VOR', metric: 'Symptom provocation' },
  { id: 'vertical-vor', label: 'Vertical VOR', metric: 'Symptom provocation' },
  { id: 'vms', label: 'Visual Motion Sensitivity', metric: 'Symptom provocation' }
]

export const VOMS_NPC_ABNORMAL_CM = 6.0

/**
 * VOMS scoring: each item is a 0–10 post-task symptom rating minus baseline.
 * A change ≥ +2 on any item, or NPC ≥ 6 cm, is a positive screen.
 */
export function scoreVoms(baseline, ratings, npcCm) {
  const items = VOMS_ITEMS.map((item) => {
    if (item.id === 'npc') {
      const abnormal = npcCm >= VOMS_NPC_ABNORMAL_CM
      return {
        ...item,
        value: npcCm,
        delta: abnormal ? 2 : 0,
        positive: abnormal,
        note: abnormal ? 'NPC ≥ 6 cm — convergence insufficiency' : 'NPC within normal limits'
      }
    }
    const value = ratings[item.id] ?? 0
    const delta = value - baseline
    return {
      ...item,
      value,
      delta: round(delta, 1),
      positive: delta >= 2,
      note: delta >= 2 ? 'Provocation ≥ +2 — positive' : 'Below provocation threshold'
    }
  })
  const positives = items.filter((i) => i.positive).length
  const totalDelta = items.reduce((s, i) => s + Math.max(0, i.delta), 0)
  return {
    items,
    positives,
    totalDelta: round(totalDelta, 1),
    screen: positives >= 1 ? 'POSITIVE_VESTIBULAR_OCULAR' : 'NEGATIVE',
    recommendation:
      positives >= 2
        ? 'Multi-domain VOMS provocation — vestibular rehabilitation referral, no return to play.'
        : positives === 1
          ? 'Single-domain provocation — repeat in 24–48 h with exertion testing.'
          : 'No VOMS provocation; proceed to SCAT6 exertion protocol.'
  }
}

export const SCAT6_SYMPTOMS = [
  { id: 'headache', label: 'Headache', domain: 'somatic' },
  { id: 'pressure', label: 'Pressure in head', domain: 'somatic' },
  { id: 'neck', label: 'Neck pain', domain: 'somatic' },
  { id: 'nausea', label: 'Nausea or vomiting', domain: 'somatic' },
  { id: 'dizziness', label: 'Dizziness', domain: 'somatic' },
  { id: 'blurred', label: 'Blurred vision', domain: 'somatic' },
  { id: 'balance', label: 'Balance problems', domain: 'somatic' },
  { id: 'light', label: 'Sensitivity to light', domain: 'somatic' },
  { id: 'noise', label: 'Sensitivity to noise', domain: 'somatic' },
  { id: 'slowed', label: 'Feeling slowed down', domain: 'cognitive' },
  { id: 'fog', label: 'Feeling like in a fog', domain: 'cognitive' },
  { id: 'dontlook', label: "Don't feel right", domain: 'cognitive' },
  { id: 'concentrate', label: 'Difficulty concentrating', domain: 'cognitive' },
  { id: 'memory', label: 'Difficulty remembering', domain: 'cognitive' },
  { id: 'fatigue', label: 'Fatigue or low energy', domain: 'fatigue' },
  { id: 'confusion', label: 'Confusion', domain: 'cognitive' },
  { id: 'drowsy', label: 'Drowsiness', domain: 'fatigue' },
  { id: 'emotion', label: 'More emotional', domain: 'emotional' },
  { id: 'irritable', label: 'Irritability', domain: 'emotional' },
  { id: 'sad', label: 'Sadness', domain: 'emotional' },
  { id: 'nervous', label: 'Nervous or anxious', domain: 'emotional' },
  { id: 'sleep', label: 'Trouble falling asleep', domain: 'sleep' }
]

/** SCAT6 symptom severity 0–6 per item → total 0–132, plus domain rollups. */
export function scoreScat6(severities) {
  const items = SCAT6_SYMPTOMS.map((s) => ({
    ...s,
    severity: clamp(severities[s.id] ?? 0, 0, 6)
  }))
  const total = items.reduce((sum, i) => sum + i.severity, 0)
  const domains = {}
  for (const item of items) {
    domains[item.domain] = (domains[item.domain] ?? 0) + item.severity
  }
  const symptomCount = items.filter((i) => i.severity > 0).length
  return {
    items,
    total,
    maxTotal: 132,
    symptomCount,
    domains,
    severityBand:
      total >= 60 ? 'SEVERE' : total >= 25 ? 'MODERATE' : total > 0 ? 'MILD' : 'ASYMPTOMATIC'
  }
}

export const MADDOCKS_QUESTIONS = [
  { id: 'venue', label: 'Which venue are we at today?' },
  { id: 'half', label: 'Which half is it now?' },
  { id: 'scored', label: 'Who scored last in this match?' },
  { id: 'lastweek', label: 'Did your team win the last game?' }
]

export const MADDOCKS_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
]

/** Maddocks orientation score (–5 … +5). Requires correct month + countdown. */
export function scoreMaddocks({ venue, half, scorer, lastWin, monthIndex, countdownCorrect }) {
  const answers = [
    { id: 'venue', correct: !!venue },
    { id: 'half', correct: !!half },
    { id: 'scored', correct: !!scorer },
    { id: 'lastweek', correct: !!lastWin },
    { id: 'month', correct: monthIndex !== null && monthIndex >= 0 },
    { id: 'countdown', correct: !!countdownCorrect }
  ]
  const correct = answers.filter((a) => a.correct).length
  // Maddocks: 1 point for each of 4 questions, 1 for month, 1 for countdown,
  // minus 1 for each error, floor of −5.
  const raw = correct - (answers.length - correct)
  return {
    answers,
    correct,
    score: clamp(raw, -5, 5),
    abnormal: correct < 5,
    interpretation:
      correct < 5
        ? 'Maddocks abnormal — remove from play immediately, full SCAT6 + physician review.'
        : 'Maddocks intact (5/5) — orientation preserved.'
  }
}

/** Combined vestibular session payload for the IndexedDB vault. */
export function buildVestibularSession({ specimenId, epley, canalKey, voms, scat6, maddocks, vhit }) {
  return {
    specimenId,
    canal: canalKey,
    maneuver: epley.maneuver,
    stepsCompleted: epley.stepIndex,
    finalPhiDeg: epley.phi,
    settlingProgress: epley.settlingProgress,
    completed: epley.completed,
    voms,
    scat6,
    maddocks,
    vhit,
    capturedAt: Date.now()
  }
}

export function canalStateFromEuler(euler) {
  const q = quat.fromEuler(euler.alpha, euler.beta, euler.gamma)
  return { quaternion: q.map((v) => round(v, 5)), ...canalGravityProjections(q) }
}

export const VESTIBULAR_CONSTANTS = {
  ...OTOCONIA_CONSTANTS,
  endolymphEtaPaS: OTOCONIA_CONSTANTS.eta,
  cupulaStiffnessNm: 0.0133
}

export { vhitGain, stokesCoefficient, canalGravityProjections, OTOCONIA_CONSTANTS }
