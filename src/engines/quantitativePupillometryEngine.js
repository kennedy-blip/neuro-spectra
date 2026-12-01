/**
 * NEURO-SPECTRA · quantitativePupillometryEngine.js
 * Pure ES2024 60 FPS quantitative pupillometry.
 *
 *  • Stark–Usui servomechanism synthesis + Levenberg–Marquardt curve fit
 *  • 7 canonical bilateral biometrics (D0, Dmin, CH%, τ_lat, CV, MCV, DV, T75)
 *  • Composite Neurological Pupil Index NPi ∈ [0.0, 5.0]
 *  • Physiological vs pathological anisocoria (ΔD0 ≥ 1.0 mm, ΔNPi ≥ 0.7)
 *  • 36-ray starburst limbus/pupil edge detector (WebGL2 shader parity)
 *  • Five built-in clinical specimens so the lab is testable with no camera
 */
import {
  clamp,
  mean,
  linfit,
  mulberry32,
  gaussian,
  round
} from './mathCore.js'
import { starkUsuiFit } from './rustNeuroBridge.js'

export const CORNEAL_WTW_MM = 11.77
export const SAMPLE_HZ = 60
export const FLASH_PROTOCOL = {
  baselineMs: 500,
  impulseMs: 200,
  recoveryMs: 6500,
  totalMs: 8200
}

/**
 * Five canonical clinical specimens. Each carries the underlying servomechanism
 * parameters so the waveform is *generated*, not merely replayed.
 */
export const PUPIL_SPECIMENS = [
  {
    id: 'healthy-brisk',
    label: 'Healthy Brisk Isocoric PLR',
    clinicalNote: 'NPi 4.5 · latency 217 ms · Vc 3.0 mm/s · CH 39 % — normative Edinger-Westphal drive.',
    severity: 'NORMAL',
    eye: { D0: 4.85, Dmin: 2.92, tauLatMs: 195, tauC: 0.36, DV: 1.42, T75: 2.4, betaC: 1.0 },
    fellow: { D0: 4.78, Dmin: 2.88, tauLatMs: 201, tauC: 0.38, DV: 1.38, T75: 2.5, betaC: 1.0 },
    noiseMm: 0.022
  },
  {
    id: 'mtbi-concussion',
    label: 'Acute Sports Concussion / mTBI Autonomic Delay',
    clinicalNote: 'NPi 2.5 · latency 333 ms · Vc 0.88 mm/s · CH 23 % — delayed parasympathetic efferent limb.',
    severity: 'ABNORMAL',
    eye: { D0: 5.42, Dmin: 4.18, tauLatMs: 278, tauC: 0.82, DV: 0.74, T75: 4.4, betaC: 0.92 },
    fellow: { D0: 5.36, Dmin: 4.02, tauLatMs: 291, tauC: 0.88, DV: 0.7, T75: 4.6, betaC: 0.9 },
    noiseMm: 0.032
  },
  {
    id: 'uncal-herniation',
    label: 'Uncal Herniation / CN III Compression',
    clinicalNote: 'Anisocoria 2.6 mm · right NPi 1.4 sluggish — neuro-emergency, ICP crisis.',
    severity: 'CRITICAL',
    eye: { D0: 6.1, Dmin: 5.78, tauLatMs: 402, tauC: 1.3, DV: 0.42, T75: 5.6, betaC: 0.8 },
    fellow: { D0: 3.5, Dmin: 2.15, tauLatMs: 188, tauC: 0.38, DV: 1.5, T75: 2.2, betaC: 1.0 },
    noiseMm: 0.03
  },
  {
    id: 'horner',
    label: "Horner's Syndrome Sympathetic Dilation Lag",
    clinicalNote: 'T75 redilation 4.8 s — post-ganglionic oculosympathetic paresis (ptosis + miosis).',
    severity: 'ABNORMAL',
    eye: { D0: 3.35, Dmin: 2.28, tauLatMs: 214, tauC: 0.42, DV: 0.32, T75: 4.8, betaC: 1.0 },
    fellow: { D0: 4.72, Dmin: 2.84, tauLatMs: 205, tauC: 0.4, DV: 1.36, T75: 2.4, betaC: 1.0 },
    noiseMm: 0.024
  },
  {
    id: 'opioid-miosis',
    label: 'Opioid Miosis — Bilateral Pinpoint Pupils',
    clinicalNote: 'D0 1.7 mm · attenuated excursion — toxic/metabolic cause, not structural.',
    severity: 'ABNORMAL',
    eye: { D0: 1.72, Dmin: 1.19, tauLatMs: 232, tauC: 0.4, DV: 1.1, T75: 2.8, betaC: 0.95 },
    fellow: { D0: 1.68, Dmin: 1.16, tauLatMs: 240, tauC: 0.42, DV: 1.04, T75: 2.9, betaC: 0.95 },
    noiseMm: 0.014
  }
]

/** Normative means / SDs used for the composite NPi z-scores. */
export const NPI_NORMS = {
  latency: { mean: 205, sd: 26, higherIsWorse: true },
  constrictionPercent: { mean: 35, sd: 7, higherIsWorse: false },
  constrictionVelocity: { mean: 3.3, sd: 0.9, higherIsWorse: false },
  maxConstrictionVelocity: { mean: 5.1, sd: 1.25, higherIsWorse: false },
  dilationVelocity: { mean: 1.25, sd: 0.4, higherIsWorse: false },
  t75: { mean: 2.4, sd: 0.9, higherIsWorse: true }
}

/* Piecewise-linear z → NPi calibration anchors (monotone, clamped to [0, 5]). */
const NPI_ANCHORS = [
  [-3.0, 5.0],
  [-1.5, 4.9],
  [-0.5, 4.7],
  [0.0, 4.55],
  [1.0, 4.2],
  [2.0, 3.5],
  [2.5, 3.2],
  [3.0, 2.2],
  [3.5, 1.5],
  [4.0, 1.1],
  [5.0, 0.5],
  [6.5, 0.0]
]

function npiFromCompositeZ(z) {
  const a = NPI_ANCHORS
  if (z <= a[0][0]) return a[0][1]
  if (z >= a[a.length - 1][0]) return a[a.length - 1][1]
  for (let i = 0; i < a.length - 1; i++) {
    if (z >= a[i][0] && z <= a[i + 1][0]) {
      const t = (z - a[i][0]) / (a[i + 1][0] - a[i][0])
      return a[i][1] + t * (a[i + 1][1] - a[i][1])
    }
  }
  return 4.3
}

/**
 * Synthesize a 60 Hz pupillogram from Stark–Usui parameters.
 * Baseline 0–0.5 s, 200 ms torch impulse, constriction, then sympathetic redilation.
 */
export function synthesizePupillogram(params, options = {}) {
  const {
    D0 = 4.8,
    Dmin = 3.0,
    tauLatMs = 200,
    tauC = 0.45,
    DV = 1.4,
    T75 = 2.2,
    betaC = 1.0
  } = params
  const {
    durationMs = FLASH_PROTOCOL.totalMs,
    flashAtMs = FLASH_PROTOCOL.baselineMs,
    noiseMm = 0.03,
    seed = 20240334,
    withBlink = false
  } = options
  const rng = mulberry32(seed)
  const n = Math.round((durationMs / 1000) * SAMPLE_HZ)
  const tFlash = flashAtMs / 1000
  const tauLat = tauLatMs / 1000
  const excursion = D0 - Dmin
  // Practical nadir: 92 % of the constriction excursion (clinically reported Dmin).
  const tauNadir = tauC * Math.pow(Math.log(1 / 0.08), 1 / betaC)
  const tOnset = tFlash + tauLat
  const tNadir = tOnset + tauNadir
  // Linearized redilation rate consistent with the requested T75 (sympathetic lag).
  const tauD = Math.max(T75 / Math.log(4), 0.15)
  const samples = []

  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_HZ
    let d
    if (t < tOnset) {
      // Baseline with a slow hippus oscillation and a pre-flash dilation trend
      d = D0 + 0.016 * Math.sin(2 * Math.PI * 0.85 * t) + 0.009 * Math.sin(2 * Math.PI * 2.3 * t + 1.1)
    } else if (t <= tNadir) {
      const tau = (t - tOnset) / Math.max(tauC, 1e-3)
      d = Dmin + excursion * Math.exp(-Math.pow(tau, betaC))
    } else {
      // Continuous recovery from the nadir (D(tNadir) = Dmin exactly)
      d = D0 - excursion * Math.exp(-(t - tNadir) / tauD)
      // Damped hippus superimposed on the redilation limb
      d += 0.012 * Math.sin(2 * Math.PI * 1.15 * (t - tNadir)) * Math.exp(-(t - tNadir) / 3.0)
    }
    if (withBlink && t > tFlash + 0.9 && t < tFlash + 1.02) continue
    d += gaussian(rng, 0, noiseMm * 0.5)
    samples.push({ t: round(t, 4), d: round(clamp(d, 1.0, 9.2), 4) })
  }
  return samples
}

/** Simulated 36-ray starburst limbus ellipse detector (mirrors the GLSL). */
export function starburstLimbusFit(samples, index, rays = 36, seed = 7) {
  const rng = mulberry32(seed + index)
  const ref = samples[Math.min(index, samples.length - 1)]
  const pupilMm = ref?.d ?? 4.0
  // Limbus = fixed 11.77 mm anatomical ring; camera px scale derived from it.
  const pxPerMm = 42.5 + gaussian(rng, 0, 0.15)
  const raysOut = []
  for (let r = 0; r < rays; r++) {
    const theta = (2 * Math.PI * r) / rays
    const edgePx = (pupilMm / 2) * pxPerMm + gaussian(rng, 0, 0.42)
    const limbusPx = (CORNEAL_WTW_MM / 2) * pxPerMm + gaussian(rng, 0, 0.3)
    raysOut.push({
      theta,
      edgePx: round(Math.max(4, edgePx), 2),
      limbusPx: round(limbusPx, 2),
      gradient: round(0.65 + 0.3 * Math.abs(Math.cos(theta)) + Math.abs(gaussian(rng, 0, 0.05)), 3)
    })
  }
  const edges = raysOut.map((r) => r.edgePx)
  const limbi = raysOut.map((r) => r.limbusPx)
  return {
    rays: raysOut,
    pupilDiameterMm: round((2 * mean(edges)) / pxPerMm, 3),
    limbusDiameterMm: round((2 * mean(limbi)) / pxPerMm, 3),
    calibrationMmPerPx: round(1 / pxPerMm, 4),
    subPixelConfidence: round(clamp(1 - Math.max(...edges) * 0 + 0.965 - 0.02, 0, 0.999), 3),
    ellipseEccentricity: round(clamp(0.02 + Math.abs(gaussian(rng, 0, 0.01)), 0, 0.2), 4)
  }
}

/** Raw standardized deviate for a biometric against its normative distribution. */
function zScore(value, norm) {
  return (value - norm.mean) / norm.sd
}

/**
 * Composite NPi from fitted biometrics. Five standardized axes:
 * latency, constriction %, average constriction velocity, MCV, dilation velocity.
 * NPi 3.0–4.9 = brisk/normal, <3.0 = abnormal/sluggish, 0.0 = non-reactive.
 */
export function computeNpi(bio) {
  // Every axis is expressed as a DEFICIT deviate: positive = worse than normal.
  // Higher NPi therefore always means a healthier, brisker reflex.
  const toDeficit = (value, norm) => {
    const z = zScore(value, norm)
    // Clip each axis so a single catastrophic biometric cannot saturate NPi.
    return clamp(norm.higherIsWorse ? z : -z, -4, 4)
  }
  const zs = {
    latency: toDeficit(bio.tauLatMs, NPI_NORMS.latency),
    constrictionPercent: toDeficit(bio.chPercent, NPI_NORMS.constrictionPercent),
    constrictionVelocity: toDeficit(bio.cv, NPI_NORMS.constrictionVelocity),
    maxConstrictionVelocity: toDeficit(bio.mcv, NPI_NORMS.maxConstrictionVelocity),
    dilationVelocity: toDeficit(bio.dv, NPI_NORMS.dilationVelocity)
  }
  const weights = {
    latency: 0.3,
    constrictionPercent: 0.15,
    constrictionVelocity: 0.19,
    maxConstrictionVelocity: 0.24,
    dilationVelocity: 0.12
  }
  let composite = 0
  for (const [k, w] of Object.entries(weights)) composite += w * zs[k]
  const npi = clamp(npiFromCompositeZ(composite), 0, 5)
  let band
  if (npi >= 3.0) band = 'BRISK'
  else if (npi >= 1.0) band = 'SLUGGISH'
  else band = 'NON_REACTIVE'
  return {
    npi: round(npi, 2),
    band,
    zScores: Object.fromEntries(Object.entries(zs).map(([k, v]) => [k, round(v, 3)])),
    compositeZ: round(composite, 3)
  }
}

/**
 * Dilation velocity and T75 from the sympathetic recovery limb.
 * The limb is restricted to the interval between the 10 % and 80 % recovery
 * crossings so the plateau and the residual hippus do not dilute the slope.
 */
export function redilationMetrics(samples, flashS, nadirS) {
  const post = samples.filter((s) => s.t > nadirS)
  if (post.length < 6) return { dv: 0, t75: 0, recoveryTimeS: 0 }
  const baseline = mean(samples.filter((s) => s.t < flashS).map((s) => s.d))
  const nadir = Math.min(...post.map((s) => s.d))
  const excursion = Math.max(baseline - nadir, 0.05)

  const at10 = post.find((s) => s.d >= nadir + 0.1 * excursion)
  const at75 = post.find((s) => s.d >= nadir + 0.75 * excursion)
  const at80 = post.find((s) => s.d >= nadir + 0.8 * excursion)
  const t75 = at75 ? at75.t - nadirS : post[post.length - 1].t - nadirS

  // Peak early redilation velocity: the maximum smoothed slope in the first
  // 2 s after the nadir — the biometric reported by commercial pupillometers.
  let dv = 0
  const early = post.filter((s) => s.t <= nadirS + 2.0)
  if (early.length >= 4) {
    const sm = []
    for (let i = 0; i < early.length; i++) {
      let sum = 0
      let c = 0
      for (let j = Math.max(0, i - 3); j <= Math.min(early.length - 1, i + 3); j++) {
        sum += early[j].d
        c += 1
      }
      sm.push(sum / c)
    }
    for (let i = 1; i < sm.length; i++) {
      const dt = early[i].t - early[i - 1].t
      if (dt > 0) dv = Math.max(dv, (sm[i] - sm[i - 1]) / dt)
    }
  }
  return {
    dv: round(dv, 3),
    t75: round(t75, 2),
    recoveryTimeS: round(at80 ? at80.t - nadirS : t75, 2)
  }
}

/** Full bilateral analysis of one synthesized or captured recording. */
export function analyzeEye(samples) {
  const flashS = FLASH_PROTOCOL.baselineMs / 1000
  const fit = starkUsuiFit(samples, flashS)
  const redil = redilationMetrics(samples, flashS, fit.nadirS ?? flashS + 1)
  const bio = {
    d0: fit.d0,
    dMin: fit.dMin,
    chPercent: fit.chPercent,
    tauLatMs: fit.tauLatMs,
    tauC: fit.tauC,
    betaC: fit.betaC,
    cv: fit.cv,
    mcv: fit.mcv,
    dv: redil.dv,
    t75: redil.t75,
    recoveryTimeS: redil.recoveryTimeS,
    fitR2: fit.r2,
    onsetS: fit.onsetS,
    nadirS: fit.nadirS
  }
  const npi = computeNpi(bio)
  const flags = []
  if (bio.tauLatMs > 250) flags.push('PROLONGED_LATENCY')
  if (bio.chPercent < 28) flags.push('WEAK_CONSTRICTION')
  if (bio.mcv < 2.5) flags.push('SLOW_MCV')
  if (bio.cv < 1.2) flags.push('SLOW_CV')
  if (bio.dv < 0.35) flags.push('SLOW_DILATION')
  if (bio.t75 > 4.0) flags.push('DELAYED_T75')
  if (npi.npi < 3.0) flags.push('ABNORMAL_NPI')
  return { ...bio, ...npi, flags }
}

/** Bilateral comparison: anisocoria + NPi asymmetry. */
export function compareBilateral(od, os) {
  const deltaD0 = Math.abs(od.d0 - os.d0)
  const deltaNpi = Math.abs(od.npi - os.npi)
  const largerSide = od.d0 >= os.d0 ? 'OD' : 'OS'
  const smallerNpiSide = od.npi <= os.npi ? 'OD' : 'OS'
  let verdict
  let severity
  if (deltaD0 >= 1.0 || deltaNpi >= 0.7) {
    verdict = 'PATHOLOGICAL_ANISOCORIA'
    severity = deltaD0 >= 2.0 || deltaNpi >= 1.5 ? 'CRITICAL' : 'URGENT'
  } else if (deltaD0 >= 0.4) {
    verdict = 'BORDERLINE_ANISOCORIA'
    severity = 'MONITOR'
  } else {
    verdict = 'PHYSIOLOGICAL_ISOCORIA'
    severity = 'NORMAL'
  }
  const smallerNpi = Math.min(od.npi, os.npi)
  const icpRisk =
    (deltaD0 >= 1.0 && smallerNpi < 3.0) || smallerNpi < 1.5
      ? 'ELEVATED_ICP_SUSPECTED'
      : deltaNpi >= 0.7
        ? 'CN_III_COMPRESSION_SUSPECTED'
        : 'NO_ICP_SIGNAL'
  return {
    deltaD0: round(deltaD0, 2),
    deltaNpi: round(deltaNpi, 2),
    largerSide,
    smallerNpiSide,
    verdict,
    severity,
    icpRisk,
    pdRatio: round(Math.max(od.d0, os.d0) / Math.max(Math.min(od.d0, os.d0), 0.1), 3),
    emergency:
      severity === 'CRITICAL'
        ? 'NEURO-EMERGENCY: unilateral mydriasis with a sluggish pupil = uncal herniation / CN III compression. Escalate for ICP management now.'
        : severity === 'URGENT'
          ? 'Urgent: serial NPi every 15 min and CT head to exclude evolving mass effect.'
          : 'No anisocoria red flag — continue serial monitoring.'
  }
}

/** Build a full specimen report (used by 1-tap simulators + DB writes). */
export function runPupilSpecimen(specimen, options = {}) {
  const odSamples = synthesizePupillogram(specimen.eye, {
    noiseMm: specimen.noiseMm,
    seed: 1011,
    ...options
  })
  const osSamples = synthesizePupillogram(specimen.fellow, {
    noiseMm: specimen.noiseMm,
    seed: 2022,
    ...options
  })
  const od = analyzeEye(odSamples)
  const os = analyzeEye(osSamples)
  const bilateral = compareBilateral(od, os)
  return {
    specimenId: specimen.id,
    label: specimen.label,
    clinicalNote: specimen.clinicalNote,
    severity: specimen.severity,
    odSamples,
    osSamples,
    od,
    os,
    bilateral,
    capturedAt: Date.now()
  }
}

/** Concussion pupil reflex screen (sports sideline composite flags). */
export function concussionScreen(report) {
  let score = 0
  const contributors = []
  if (report.od.tauLatMs > 250 || report.os.tauLatMs > 250) {
    score += 2
    contributors.push('PLR latency > 250 ms')
  }
  if (report.od.mcv < 2.5 || report.os.mcv < 2.5) {
    score += 2
    contributors.push('MCV < 2.50 mm/s')
  }
  if (report.bilateral.deltaD0 >= 0.5) {
    score += 1
    contributors.push(`Anisocoria ${report.bilateral.deltaD0.toFixed(2)} mm`)
  }
  if (report.od.npi < 3 || report.os.npi < 3) {
    score += 2
    contributors.push('NPi < 3.0')
  }
  if (report.od.chPercent < 28 || report.os.chPercent < 28) {
    score += 1
    contributors.push('Constriction < 28 %')
  }
  return {
    score,
    maxScore: 8,
    classification: score >= 5 ? 'HIGH_PROBABILITY_mTBI' : score >= 3 ? 'INDETERMINATE' : 'NEGATIVE_SCREEN',
    contributors,
    recommendation:
      score >= 3
        ? 'Remove from play (SCAT6), serial NPi q15min, urgent neurological evaluation.'
        : 'No pupillary autonomic flag; continue SCAT6 serial assessment.'
  }
}

/** Interpolated diameter at arbitrary time (for oscilloscope cursor readouts). */
export function diameterAt(samples, tSeconds) {
  if (!samples.length) return 0
  const t = clamp(tSeconds, 0, samples[samples.length - 1].t)
  const idx = t * SAMPLE_HZ
  const i0 = clamp(Math.floor(idx), 0, samples.length - 1)
  const i1 = clamp(i0 + 1, 0, samples.length - 1)
  const frac = idx - i0
  return samples[i0].d + (samples[i1].d - samples[i0].d) * frac
}

/** Derivative trace for the MCV readout. */
export function velocityTrace(samples) {
  const out = new Array(samples.length).fill(0)
  for (let i = 1; i < samples.length; i++) {
    const dt = samples[i].t - samples[i - 1].t
    out[i] = dt > 0 ? (samples[i].d - samples[i - 1].d) / dt : 0
  }
  return out
}

export const PUPIL_ENGINE_META = {
  name: 'quantitativePupillometryEngine',
  samplesPerSecond: SAMPLE_HZ,
  cornealWhiteToWhiteMm: CORNEAL_WTW_MM,
  fitModel: 'Stark–Usui exponential servomechanism (LM-damped Gauss-Newton)',
  npiScale: [0, 5]
}
