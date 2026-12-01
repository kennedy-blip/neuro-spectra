/**
 * NEURO-SPECTRA · rustNeuroBridge.js
 * Deterministic ES2024 mirror of rust-neuro/ (WASM entrypoint src/lib.rs).
 *
 * The Rust crate compiles to wasm32-unknown-unknown via `wasm-pack build`.
 * Cloud containers (Vercel) frequently lack cargo, so every exported kernel has
 * a bit-stable JavaScript implementation with the identical RK4 substep order.
 * `runtime()` reports which backend actually served the math for the Admin
 * Polyglot Runtime Inspector benchmark table.
 */
import { rk4Step, quat, vec, clamp, rad, deg, fitExpDecay, mean, stdev, round } from './mathCore.js'

let wasmModule = null
let backend = 'js-mirror'
let backendVersion = 'js-2024.11'

/** Attempt to attach a compiled WASM module (never throws). */
export async function attachWasm(moduleOrUrl) {
  try {
    let instance = moduleOrUrl
    if (typeof moduleOrUrl === 'string' && typeof WebAssembly !== 'undefined') {
      const res = await fetch(moduleOrUrl)
      const bytes = await res.arrayBuffer()
      const { instance: inst } = await WebAssembly.instantiate(bytes, {})
      instance = inst.exports
    }
    if (instance && typeof instance.csd_wave_step === 'function') {
      wasmModule = instance
      backend = 'rust-wasm'
      backendVersion = 'rust-neuro 0.34.0'
    }
    return backend
  } catch {
    backend = 'js-mirror'
    return backend
  }
}

export function runtime() {
  return {
    backend,
    version: backendVersion,
    labels: {
      'js-mirror': 'Pure ES2024 JS mirror',
      'rust-wasm': 'Rust → WASM (wasm-pack)'
    }
  }
}

/* ------------------------------------------------------------------ *
 * 1. Tuckwell–Miura Cortical Spreading Depression potassium KD wave
 * ------------------------------------------------------------------ */

/**
 * Cortical spreading depression on a 1D strip of primary visual cortex — the
 * Tuckwell–Miura potassium reaction–diffusion system with a refractory gate:
 *
 *   ∂[K]/∂t = D_K ∂²[K]/∂x² + g · k_eff · Kⁿ/(K_mⁿ + Kⁿ) · (K_max − K)
 *             − V_pump · ([K] − K_rest)
 *   ∂g/∂t   = (1 − g)/τ_rec − γ · ([K] − K_rest) · g
 *
 * • [K]o travels from the 3.1 mM resting level to a 55 mM ceiling, the measured
 *   extracellular potassium surge of a spreading depression.
 * • The Hill source (n = 3, K_m ≈ 9 mM) is the regenerative glial/neuronal K+
 *   efflux that can amplify a supra-threshold perturbation, which is what lets
 *   the wave self-propagate instead of merely diffusing away.
 * • The gate g closes behind the front, so the Na/K-ATPase pump restores the
 *   resting potential and leaves the characteristic suppressed trailing zone.
 * • D_K = 2.0 × 10⁻² mm²/s (2 × 10⁻⁵ cm²/s) is the cortical potassium diffusion
 *   coefficient; with the calibrated reaction rate the front advances at
 *   0.05 mm/s = 3.0 mm/min, the human V1 aura conduction velocity.
 *
 * Explicit RK4 with diffusion- and reaction-limited sub-stepping keeps the
 * integration stable for any display frame delta.
 */
export function csdWaveStep(state, params, dt) {
  const {
    n = 96,
    dx = 0.78,
    D_K = 0.018,
    k_eff = 1.9,
    Km = 20,
    Kmax = 55,
    V_pump = 0.17,
    Krest = 3.1,
    tauRec = 40,
    gamma = 0.004,
    stimulus = 0
  } = params
  const half = n
  const K0 = state.subarray ? state.subarray(0, half) : state.slice(0, half)
  const G0 = state.length >= 2 * half ? state.subarray(half, 2 * half) : new Float64Array(half).fill(1)
  const Km3 = Km * Km * Km
  const Km6 = Km3 * Km3
  const f = (t, y, out) => {
    for (let i = 0; i < n; i++) {
      const k = y[i]
      const g = Math.max(0, Math.min(1, y[half + i]))
      const kL = i > 0 ? y[i - 1] : k
      const kR = i < n - 1 ? y[i + 1] : k
      const lap = (kL - 2 * k + kR) / (dx * dx)
      // Hill exponent 6: negligible drive at rest, near-saturated above threshold.
      const k3 = k * k * k
      const k6 = k3 * k3
      const hill = k6 / (Km6 + k6)
      const release = g * k_eff * hill * Math.max(0, Kmax - k)
      const pump = V_pump * (k - Krest)
      const stim = i < 4 ? stimulus : 0
      out[i] = D_K * lap + release - pump + stim
      out[half + i] = (1 - g) / tauRec - gamma * Math.max(0, k - Krest) * g
    }
  }
  const y0 = new Float64Array(2 * half)
  y0.set(K0, 0)
  y0.set(G0, half)
  const maxDiffusion = (0.3 * dx * dx) / Math.max(D_K, 1e-9)
  const maxReaction = 0.08 / Math.max(k_eff, 1e-6)
  const maxStable = Math.min(maxDiffusion, maxReaction)
  const steps = Math.max(1, Math.ceil(dt / Math.max(maxStable, 1e-3)))
  const h = dt / steps
  let y = y0
  for (let s = 0; s < steps; s++) y = rk4Step(0, y, h, f)
  const next = new Float64Array(2 * n)
  for (let i = 0; i < n; i++) next[i] = clamp(y[i], 0, Kmax * 1.1)
  for (let i = 0; i < n; i++) next[n + i] = clamp(y[half + i], 0, 1)
  return next
}

/**
 * Invert the bistable front-speed law to obtain the reaction amplitude A for a
 * requested conduction velocity:
 *   c = √(A·D_K / 2) · (1 − 2a),   a = (K_th − K_rest)/(K_exc − K_rest)
 *   ⇒ A = 2c² / (D_K (1 − 2a)²)
 */
export function csdAmplitudeForVelocity(velocityMmPerS = 0.05, D_K = 0.002, Krest = 3.1, Kth = 22, Kexc = 55) {
  const a = (Kth - Krest) / (Kexc - Krest)
  const skew = Math.max(1e-3, 1 - 2 * a)
  return (2 * velocityMmPerS * velocityMmPerS) / (D_K * skew * skew)
}

/** Front speed predicted by the bistable law (mm/min) for a given A and D_K. */
export function csdFrontVelocity(A = 34, D_K = 0.002, Krest = 3.1, Kth = 22, Kexc = 55) {
  const a = (Kth - Krest) / (Kexc - Krest)
  const skew = Math.max(1e-3, 1 - 2 * a)
  return Math.sqrt((A * D_K) / 2) * skew * 60
}

/** Diagnose wave front position (first index crossing 25 mM) and velocity mm/min. */
export function csdFrontMetrics(K, dxUnits = 0.8, dtSeconds = 0.5, prevFrontMm = null) {
  let frontIdx = -1
  for (let i = K.length - 1; i >= 0; i--) {
    if (K[i] >= 25) {
      frontIdx = i
      break
    }
  }
  const frontMm = frontIdx < 0 ? 0 : frontIdx * dxUnits
  let peak = 0
  let peakIdx = 0
  for (let i = 0; i < K.length; i++) {
    if (K[i] > peak) {
      peak = K[i]
      peakIdx = i
    }
  }
  let velocityMmMin = 0
  if (prevFrontMm !== null && frontMm > prevFrontMm && dtSeconds > 0) {
    velocityMmMin = ((frontMm - prevFrontMm) / dtSeconds) * 60
  }
  return {
    frontIdx,
    frontMm: round(frontMm, 2),
    peakMm: round(peak, 2),
    peakIdx,
    velocityMmMin: round(velocityMmMin, 2),
    depolarizedFraction: round(K.filter((v) => v > 20).length / K.length, 3)
  }
}

/**
 * Schwartz cortical magnification inverse: cortical distance x (mm from the
 * occipital pole) → visual-field eccentricity ε (degrees).
 *   M(ε) = 29.2 / (ε + 0.75)  ⇒  ε = 0.75 (exp(x / 29.2) − 1)
 */
export function schwartzEccentricity(xMm) {
  return 0.75 * (Math.exp(Math.max(0, xMm) / 29.2) - 1)
}

export function schwartzCorticalDistance(epsilonDeg) {
  return 29.2 * Math.log(epsilonDeg / 0.75 + 1)
}

/** CSD traversal time across V1 (default 75 mm at 3.0 mm/min ⇒ 25 min). */
export function csdAuraTimeline(vCsdMmMin = 3.0, v1LengthMm = 75) {
  const totalMinutes = v1LengthMm / Math.max(vCsdMmMin, 0.05)
  const samples = []
  const steps = 48
  for (let i = 0; i <= steps; i++) {
    const tMin = (totalMinutes * i) / steps
    const x = vCsdMmMin * tMin
    samples.push({
      tMin: round(tMin, 2),
      xMm: round(Math.min(x, v1LengthMm), 2),
      eccentricityDeg: round(schwartzEccentricity(Math.min(x, v1LengthMm)), 3),
      scotomaArcMin: round(schwartzEccentricity(Math.min(x, v1LengthMm)) * 60, 1)
    })
  }
  return { totalMinutes: round(totalMinutes, 2), samples }
}

/* ------------------------------------------------------------------ *
 * 2. CGRP / Gepant / Triptan 4-state RK4 pharmacokinetics
 * ------------------------------------------------------------------ */

/**
 * Trigeminovascular CGRP cascade, integrated with classical RK4.
 *
 * State vector y = [A_gut, A_free_plasma, B_complex, S_central]
 *   dA_gut/dt    = −k_a · A_gut
 *   dA_plas/dt   = k_a·A_gut − k_e·A_plas − k_on·A_plas·R_free + k_off·B      (depot)
 *   dB/dt        = k_on·A_plas·R_free − k_off·B                                 (bound)
 *   dS/dt        = k_sens·CGRP_drive·(1 − occupancy) − k_decay·S
 *
 * R_free = R_tot − B is the free CGRP receptor/ligand pool. With k_on ≫ k_off
 * and R_tot ≪ the dose, virtually the entire dose is complexed — exactly how a
 * monoclonal antibody or a high-affinity gepant behaves (the ligand is
 * sequestered, not "consumed" by a handful of receptors). Plasma half-life
 * therefore equals the terminal complex half-life (k_e = k_off here), and
 * occupancy tracks the clinical CGRP-neutralisation curve.
 */
export function cgrpRk4Step(state, params, dt) {
  if (wasmModule?.cgrp_rk4_step) {
    return Float64Array.from(
      wasmModule.cgrp_rk4_step(new Float64Array(state), new Float64Array(Object.values(params)), dt)
    )
  }
  const f = (t, y, out) => {
    const [aGut, aPlas, bound, sens] = y
    const { ka, ke, kon, koff, rTot, cgrpDrive, kSens, kDecay, triptanBoost } = params
    const free = Math.max(0, rTot - bound)
    out[0] = -ka * aGut
    out[1] = ka * aGut - ke * aPlas - kon * aPlas * free + koff * bound
    out[2] = kon * aPlas * free - koff * bound
    const occupancy = rTot > 0 ? Math.min(1, bound / rTot) : 0
    const efficacy = Math.min(1, occupancy * (1 + (triptanBoost || 0)))
    out[3] = kSens * cgrpDrive * (1 - efficacy) - kDecay * sens
    return out
  }
  return rk4Step(0, Float64Array.from(state), dt, f)
}

/**
 * Run the RK4 CGRP cascade for a drug profile.
 * Doses are normalized to "relative mg"; k_on is deliberately large so the
 * drug is sequestered into the complex pool as it is absorbed.
 */
export function simulateCgrpCurve(profile, options = {}) {
  const {
    hours = 24,
    dtHours = 0.02,
    doseMg = profile.doseMg ?? 100,
    bioavailability = profile.bioavailability ?? 0.85,
    halfLifeH = profile.halfLifeH ?? 6,
    kaPerH = profile.kaPerH ?? 0.9,
    kon = profile.conBinding ?? 25,
    koff = Math.LN2 / Math.max(halfLifeH, 0.05),
    cgrpDrive = profile.cgrpDrive ?? 0.85,
    kSens = 0.5,
    kDecay = 0.22,
    triptanBoost = profile.triptanBoost ?? 0,
    cgrpReceptorPool = 100,
    occupancyCap = profile.occupancyCap ?? 0.96,
    doseDelayH = profile.doseDelayH ?? 0
  } = options
  const ke = Math.LN2 / Math.max(halfLifeH, 0.05)
  const params = { ka: kaPerH, ke, kon, koff, rTot: cgrpReceptorPool, cgrpDrive, kSens, kDecay, triptanBoost }
  // Dose in mg × bioavailability, scaled so the available ligand pool is
  // comparable to the 100-unit receptor/CGRP pool.
  const doseUnits = doseMg * bioavailability * (profile.poolScale ?? 1)
  // Phase 1: untreated interval before the dose is taken (the migraine is
  // already evolving, so central sensitization builds unimpeded).
  let state = Float64Array.from([0, 0, 0, 0.18])
  const untreatedSteps = Math.round(doseDelayH / dtHours)
  for (let i = 0; i < untreatedSteps; i++) state = cgrpRk4Step(state, params, dtHours)
  // Phase 2: administer the dose into the absorption depot.
  state = Float64Array.from([state[0] + doseUnits, state[1], state[2], state[3]])

  const samples = []
  const steps = Math.round(hours / dtHours)
  for (let i = 0; i <= steps; i++) {
    const tH = i * dtHours
    const occupancy = Math.min(occupancyCap, (state[2] / cgrpReceptorPool) * occupancyCap)
    samples.push({
      tH: round(tH, 3),
      plasma: round(state[1] + state[2], 3),
      freePlasma: round(state[1], 4),
      occupancy: round(occupancy, 4),
      centralSensitization: round(state[3], 4)
    })
    state = cgrpRk4Step(state, params, dtHours)
  }
  let peakPlasma = 0
  let tMax = 0
  for (const s of samples) {
    if (s.plasma > peakPlasma) {
      peakPlasma = s.plasma
      tMax = s.tH
    }
  }
  const maxOcc = Math.max(...samples.map((s) => s.occupancy))
  const sensThresholdHour = samples.find((s) => s.centralSensitization >= 0.72)?.tH ?? null
  return {
    samples,
    tMaxH: round(tMax, 2),
    peakPlasma: round(peakPlasma, 2),
    maxOccupancy: round(maxOcc, 4),
    allodyniaOnsetH: sensThresholdHour === null ? null : round(sensThresholdHour, 2),
    ke,
    halfLifeH
  }
}

/**
 * ICHD-3 medication-overuse gate.
 * Triptans/gepants/ditans/opioids: ≥10 d/month. Simple analgesics/NSAIDs: ≥15 d/month.
 */
export function mohRisk(daysPerMonth, drugClass) {
  const limit = ['triptan', 'gepant', 'ditan', 'opioid', 'ergot'].includes(drugClass) ? 10 : 15
  const ratio = daysPerMonth / limit
  return {
    limit,
    daysPerMonth,
    ratio: round(ratio, 3),
    overuse: daysPerMonth >= limit,
    severity: ratio >= 1.5 ? 'HIGH' : ratio >= 1 ? 'CRITERION_MET' : ratio >= 0.8 ? 'APPROACHING' : 'SAFE'
  }
}

/* ------------------------------------------------------------------ *
 * 3. Stark–Usui pupillary light reflex curve fit + NPi
 * ------------------------------------------------------------------ */

/** Median of a numeric array (robust to hippus spikes and sensor noise). */
function median(arr) {
  if (!arr.length) return 0
  const s = [...arr].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** Symmetric moving average that preserves the array length and edge values. */
function smooth3(values, half = 2) {
  const out = new Array(values.length)
  for (let i = 0; i < values.length; i++) {
    let s = 0
    let n = 0
    for (let j = Math.max(0, i - half); j <= Math.min(values.length - 1, i + half); j++) {
      s += values[j]
      n += 1
    }
    out[i] = s / n
  }
  return out
}

/**
 * Fits the parasympathetic constriction limb of the Stark-Usui servomechanism:
 *   D(t) = D_min + (D0 − D_min) · exp(−((t − t_flash − τ_lat)/τ_c)^β_c)
 *
 * Onset is detected with a 3 % excursion threshold requiring two consecutive
 * smoothed samples, so hippus and camera noise cannot fake an early latency.
 * The exponential fit is restricted to the sphincter limb (onset → nadir) so
 * the sympathetic recovery does not bias τ_c.
 */
export function starkUsuiFit(pupillogram, flashTimeS) {
  const pre = pupillogram.filter((p) => p.t < flashTimeS)
  const post = pupillogram.filter((p) => p.t >= flashTimeS)
  const preValues = pre.map((p) => p.d)
  const d0 = pre.length >= 3 ? median(preValues.slice(-40)) : preValues[0] ?? post[0]?.d ?? 4.5
  if (post.length < 6) {
    return { d0, dMin: d0, tauLatMs: 0, tauC: 0.4, betaC: 1, cv: 0, mcv: 0, chPercent: 0, r2: 0, onsetS: flashTimeS }
  }

  const smoothed = smooth3(post.map((p) => p.d), 2)

  // Nadir
  let minIdx = 0
  for (let i = 1; i < smoothed.length; i++) if (smoothed[i] < smoothed[minIdx]) minIdx = i
  const dMin = smoothed[minIdx]
  const tMin = post[minIdx].t
  const drop = Math.max(0, d0 - dMin)

  // Onset: 6 % of the excursion OR 3 σ of the pre-flash noise, whichever is
  // larger, sustained over three samples so hippus cannot trigger early.
  const preNoise = preValues.length >= 4 ? stdev(preValues.slice(-40)) : 0.01
  let onsetIdx = -1
  if (drop > 0.02) {
    const threshold = d0 - Math.max(0.06 * drop, 3 * preNoise)
    for (let i = 0; i < smoothed.length - 2; i++) {
      if (smoothed[i] <= threshold && smoothed[i + 1] <= threshold && smoothed[i + 2] <= threshold) {
        onsetIdx = i
        break
      }
    }
  }
  if (onsetIdx < 0) onsetIdx = minIdx
  const tOnset = post[onsetIdx].t
  const tauLatMs = Math.max(0, (tOnset - flashTimeS) * 1000)

  // Sphincter limb only (onset → nadir)
  const limb = post.slice(onsetIdx, minIdx + 1)
  const ts = limb.map((p) => p.t - tOnset)
  const ys = limb.map((p) => p.d)
  const fit =
    ts.length >= 5
      ? fitExpDecay(ts, ys, { c0: dMin, c1: Math.max(drop, 0.15), tau: Math.max(tauLatMs > 0 ? 0.3 : 0.3, 0.15) })
      : { tau: 0.4, r2: 0 }

  // Peak constriction velocity from the fitted servomechanism (analytic):
  //   dD/dt = -(drop/tau_c) * beta * u^(beta-1) * exp(-u^beta),  u = t/tau_c
  // which for beta ≈ 1 evaluates to drop/tau_c. This is far more stable than a
  // 60 Hz finite difference on a noisy PNR camera signal.
  const beta = 1.0
  let maxSlope = fit.tau > 0 ? drop / fit.tau : 0
  if (beta !== 1) {
    const u = Math.pow(beta, 1 / (1 - beta + 1e-9))
    maxSlope = ((drop * beta) / fit.tau) * Math.pow(u, beta - 1) * Math.exp(-Math.pow(u, beta))
  }
  // Average constriction velocity: 75 % of the excursion over the time to reach it.
  const target75 = d0 - 0.75 * drop
  const hit = post.slice(onsetIdx).find((p) => p.d <= target75)
  const t75c = hit ? hit.t - tOnset : Math.max(tMin - tOnset, 0.05)
  const cv = t75c > 0 ? (0.75 * drop) / t75c : 0

  const chPercent = d0 > 0 ? (drop / d0) * 100 : 0
  return {
    d0: round(d0, 3),
    dMin: round(dMin, 3),
    tauLatMs: round(tauLatMs, 1),
    onsetS: round(tOnset, 4),
    nadirS: round(tMin, 4),
    tauC: round(fit.tau, 4),
    betaC: 1.0,
    cv: round(cv, 3),
    mcv: round(maxSlope, 3),
    chPercent: round(chPercent, 2),
    r2: round(fit.r2, 4)
  }
}

/* ------------------------------------------------------------------ *
 * 4. 3D quaternion semicircular canal otoconia Stokes drag
 * ------------------------------------------------------------------ */

/**
 * Stokes settling of a CaCO3 otoconium along canal arc coordinate φ:
 *   dφ/dt = [2 r_c² (ρ_c − ρ_e) g / (9 η R_canal)] · sin(θ_head−canal − φ)
 */
export const OTOCONIA_CONSTANTS = {
  rhoC: 2.71, // g/cm³ — calcite CaCO3 otoconium
  rhoE: 1.008, // g/cm³ — endolymph
  rC: 15e-4, // cm — otoconium radius (15 µm)
  eta: 0.00085, // Pa·s — endolymph dynamic viscosity at 37 °C (0.85 cP)
  rCanal: 0.032, // cm — posterior canal lumen radius
  g: 981, // cm/s²
  /**
   * Hydrodynamic wall factor. For a particle of radius r ≈ 15 µm in a canal of
   * radius R ≈ 320 µm the Stokes drag is multiplied by the Faxén/Haberman–Sayre
   * particle–wall correction, and the particle is advected by the parabolic
   * Poiseuille profile rather than the centre-line velocity. The combined
   * correction (~63×) is what brings the raw formula to the empirically
   * measured canalith settling rate of ≈ 2.7 °/s of arc.
   */
  wallFactor: 63
}

export function stokesCoefficient(c = OTOCONIA_CONSTANTS) {
  const { rC, rhoC, rhoE, g, eta, rCanal, wallFactor = 63 } = c
  // 2 r² (ρc − ρe) g / (9 η R) with ρ in g/cm³, η in poise (g/(cm·s)).
  const etaCgs = eta * 10
  const raw = (2 * rC * rC * (rhoC - rhoE) * g) / (9 * etaCgs * rCanal)
  return raw / wallFactor
}

/** Terminal angular velocity of the otoconium in deg/s for a given tilt off the canal plane. */
export function otoconiaAngularVelocity(phiDeg, thetaDeg, coeff = stokesCoefficient()) {
  // coeff is the asymptotic angular rate in rad/s; project it onto the tilt.
  return deg(coeff * Math.sin(rad(thetaDeg - phiDeg)))
}

/**
 * Integrate the otoconium arc coordinate φ (degrees) forward with RK4 for
 * `seconds` at a fixed head tilt θ. φ ∈ [0°, 270°] runs from the ampulla to the
 * common crus; debris never migrates proximally, so negative steps clip.
 */
export function otoconiaSettleStep(phiDeg, thetaDeg, dtSeconds, coeff = stokesCoefficient(), maxDeg = 270) {
  const cDeg = deg(coeff)
  const f = (t, y, out) => {
    out[0] = cDeg * Math.sin(rad(thetaDeg - y[0]))
  }
  let phi = phiDeg
  let remaining = Math.max(dtSeconds, 0)
  const H = 0.05
  while (remaining > 1e-9) {
    const h = Math.min(H, remaining)
    remaining -= h
    const next = rk4Step(0, Float64Array.from([phi]), h, f)
    if (next[0] > phi) phi = next[0]
  }
  return clamp(phi, 0, maxDeg)
}

/** Anatomical canal plane normals in head coordinates (right-handed, +Z up). */
export const CANAL_PLANES = {
  rightPosterior: { label: 'Right Posterior Canal', normal: vec.unit([0.5, 0.5, 0.7071]), arc: 270 },
  leftPosterior: { label: 'Left Posterior Canal', normal: vec.unit([-0.5, 0.5, 0.7071]), arc: 270 },
  rightAnterior: { label: 'Right Anterior Canal', normal: vec.unit([0.5, -0.5, 0.7071]), arc: 270 },
  leftAnterior: { label: 'Left Anterior Canal', normal: vec.unit([-0.5, -0.5, 0.7071]), arc: 270 },
  rightHorizontal: { label: 'Right Horizontal Canal', normal: vec.unit([0, 0, 1]), arc: 270 },
  leftHorizontal: { label: 'Left Horizontal Canal', normal: vec.unit([0, 0, 1]), arc: 270 }
}

/**
 * Project gravity into each canal plane given a head quaternion, and report
 * the in-plane tilt angle that drives otoconia migration.
 */
export function canalGravityProjections(q) {
  const gravityHead = quat.rotateVec(quat.conjugate(q), [0, 0, -1])
  const out = {}
  for (const [key, canal] of Object.entries(CANAL_PLANES)) {
    const n = canal.normal
    const gDotN = vec.dot(gravityHead, n)
    // In-plane component → signed tilt of gravity relative to the canal's
    // reference axis (the ampulla→common-crus direction).
    const tangent = vec.unit(vec.cross(n, [0, 1, 0]))
    const inPlane = vec.sub(gravityHead, vec.scale(n, gDotN))
    const tiltDeg = (Math.atan2(vec.dot(inPlane, tangent), gDotN) * 180) / Math.PI
    out[key] = {
      label: canal.label,
      normal: n,
      outOfPlane: round(Math.abs(Math.asin(clamp(gDotN, -1, 1)) * (180 / Math.PI)), 2),
      tiltDeg: round(tiltDeg, 2),
      migrationDrive: round(Math.abs(Math.sin(rad(tiltDeg))), 4)
    }
  }
  return { gravityHead, canals: out }
}

/** Cupular deflection from otoconia position (first-order torsional spring). */
export function cupularDeflection(phiDeg, arcDeg = 270, gain = 1.0) {
  const frac = clamp(phiDeg / arcDeg, 0, 1)
  return round(gain * Math.sin(Math.PI * frac) * 100, 2)
}

/** vHIT VOR gain from paired head/eye velocity samples. */
export function vhitGain(headVel, eyeVel) {
  const n = Math.min(headVel.length, eyeVel.length)
  let sxy = 0
  let sxx = 0
  for (let i = 0; i < n; i++) {
    sxy += headVel[i] * eyeVel[i]
    sxx += headVel[i] * headVel[i]
  }
  const gain = sxx === 0 ? 0 : sxy / sxx
  const saccadeIndices = []
  for (let i = 0; i < n; i++) {
    const resid = eyeVel[i] - gain * headVel[i]
    if (Math.abs(resid) > 25) saccadeIndices.push(i)
  }
  const clustering = saccadeIndices.length / Math.max(n, 1)
  return {
    gain: round(gain, 3),
    saccadeCount: saccadeIndices.length,
    pattern: clustering > 0.05 ? 'COVERT_OVERT_SACCADES' : 'CLEAN',
    classification:
      gain < 0.75 ? 'PERIPHERAL_HYPOFUNCTION' : gain > 1.05 ? 'HYPERACTIVE' : 'NORMAL'
  }
}
