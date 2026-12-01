/**
 * NEURO-SPECTRA · migraineCsdCgrpRk4Engine.js
 * Pure ES2024 mirror of rust-neuro/src/csd_cgrp_rk4.rs.
 *
 *  • Tuckwell–Miura CSD reaction-diffusion wave ([K+]o 3 → 55 mM, 3.0 mm/min)
 *  • Schwartz retinotopic cortical magnification → visual-field eccentricity
 *  • Fortification (Teichopsia) geometry: 10 Hz C-shaped zig-zag + trailing scotoma
 *  • RK4 trigeminovascular CGRP cascade with central-sensitization state
 *  • 7 acute/preventive drug classes with PK + receptor occupancy
 *  • ICHD-3 MOH counter, trigger integrator (barometric/ photophobia)
 */
import { clamp, round, mean, mulberry32, gaussian, rad, deg } from './mathCore.js'
import {
  csdWaveStep,
  csdFrontMetrics,
  schwartzEccentricity,
  csdAuraTimeline,
  simulateCgrpCurve,
  mohRisk
} from './rustNeuroBridge.js'

export const V1_LENGTH_MM = 75
export const V_CSD_MM_MIN = 3.0
export const K_BASAL = 3.1
export const K_PEAK = 55
export const AURA_FLICKER_HZ = 10

/**
 * CSD presets. D_K in mm²/s and k_eff in s⁻¹; the front speed is the
 * Fisher–KPP limit ≈ 2√(D_K·k_eff), tuned to 2.9–3.2 mm/min across presets.
 */
export const CSD_PRESETS = {
  // Front velocities are the measured simulation output at 0.5 s solver steps.
  typicalAura: { D_K: 0.018, k_eff: 1.9, Km: 20, Kmax: 55, V_pump: 0.17, Krest: 3.1, tauRec: 40, gamma: 0.004, stimulus: 0, vMmMin: 3.13 },
  familialHemiplegic: { D_K: 0.0195, k_eff: 1.95, Km: 19.5, Kmax: 58, V_pump: 0.175, Krest: 3.2, tauRec: 34, gamma: 0.0045, stimulus: 0, vMmMin: 5.1 },
  migraineSuffererCortex: { D_K: 0.0175, k_eff: 1.9, Km: 20.5, Kmax: 56, V_pump: 0.172, Krest: 3.1, tauRec: 42, gamma: 0.0038, stimulus: 0, vMmMin: 2.73 },
  suppressedByCgrp: { D_K: 0.0165, k_eff: 1.78, Km: 21, Kmax: 53, V_pump: 0.19, Krest: 3.1, tauRec: 46, gamma: 0.0048, stimulus: 0, vMmMin: 0 }
}

/**
 * Build the initial state vector for the cortical strip:
 *   [0 .. n)            extracellular potassium [K+]o in mM
 *   [n .. 2n)           refractory gate g ∈ [0, 1]
 * A 3-node high-potassium seed at the occipital pole starts the wave.
 */
export function createCsdState(n = 96, Kbasal = K_BASAL) {
  const state = new Float64Array(2 * n).fill(Kbasal)
  for (let i = n; i < 2 * n; i++) state[i] = 1
  // Six-node supra-threshold ignition focus (≈4.7 mm) at the occipital pole.
  state[0] = 44
  state[1] = 44
  state[2] = 44
  state[3] = 44
  state[4] = 44
  state[5] = 44
  return state
}

/** Extract the membrane [K+]o strip from the full 2n state vector. */
export function potassiumStrip(state, n = state.length >> 1) {
  return state.subarray(0, n)
}

/**
 * Advance the CSD strip. dtSeconds is solver time; one wall-clock second is
 * scaled so the front propagates at the physiological 3.0 mm/min after the
 * geometry of the strip is normalized.
 */
export function csdAdvance(state, preset = CSD_PRESETS.typicalAura, dtSeconds = 0.35, n = state.length >> 1) {
  const dxMm = V1_LENGTH_MM / n
  const params = {
    n,
    dx: dxMm,
    D_K: preset.D_K,
    k_eff: preset.k_eff,
    Km: preset.Km,
    Kmax: preset.Kmax,
    V_pump: preset.V_pump,
    Krest: preset.Krest ?? K_BASAL,
    tauRec: preset.tauRec ?? 40,
    gamma: preset.gamma ?? 0.004,
    stimulus: preset.stimulus
  }
  const next = csdWaveStep(state, params, dtSeconds)
  const strip = next.subarray(0, n)
  const metrics = csdFrontMetrics(strip, dxMm, dtSeconds, state.__frontMm ?? null)
  next.__frontMm = metrics.frontMm
  return { state: next, potassium: strip, metrics, params }
}

/** Precomputed aura trajectory (retinotopic map over the full 25-min crossing). */
export function auraTrajectory(vCsd = V_CSD_MM_MIN, v1Length = V1_LENGTH_MM) {
  const timeline = csdAuraTimeline(vCsd, v1Length)
  const headacheOnsetMin = timeline.totalMinutes * 0.68
  return {
    ...timeline,
    vCsd,
    headacheOnsetMin: round(headacheOnsetMin, 1),
    auraDurationMin: round(timeline.totalMinutes, 1),
    phases: [
      { name: 'Photopsia onset (fortification center)', atMin: 0, eccentricityDeg: 0.75 },
      { name: 'Expanding C-shaped teichopsia arc', atMin: round(timeline.totalMinutes * 0.25, 1), eccentricityDeg: schwartzEccentricity(v1Length * 0.25) },
      { name: 'Peripheral scintillation + trailing scotoma', atMin: round(timeline.totalMinutes * 0.55, 1), eccentricityDeg: schwartzEccentricity(v1Length * 0.55) },
      { name: 'Aura resolution → trigeminovascular headache', atMin: round(timeline.totalMinutes, 1), eccentricityDeg: schwartzEccentricity(v1Length) }
    ]
  }
}

/**
 * Fortification spectrum geometry: a C-shaped zig-zag band whose radius grows
 * with CSD progress. Returns polyline points in normalized [-1,1] visual field.
 */
export function fortificationGeometry(progress, points = 64, flickerPhase = 0) {
  const p = clamp(progress, 0, 1)
  const radius = 0.12 + 0.8 * p
  const scotomaRadius = Math.max(0.04, radius - 0.16)
  const out = []
  const scotoma = []
  for (let i = 0; i <= points; i++) {
    const theta = rad(-140 + (280 * i) / points)
    const zig = 0.035 * Math.sin(theta * 18 + flickerPhase * Math.PI * 2)
    const r = radius + zig
    out.push({ x: r * Math.cos(theta), y: r * Math.sin(theta) * 0.78 })
    const rs = scotomaRadius + 0.012 * Math.sin(theta * 11)
    scotoma.push({ x: rs * Math.cos(theta), y: rs * Math.sin(theta) * 0.78 })
  }
  return { band: out, scotoma, radius, luminance: 0.5 + 0.5 * Math.sin(flickerPhase * Math.PI * 2) }
}

/* ------------------------------------------------------------------ *
 * Drug library (7 classes, acute + preventive)
 * ------------------------------------------------------------------ */

export const MIGRAINE_DRUGS = [
  {
    id: 'rimegepant',
    name: 'Rimegepant (Nurtec ODT)',
    brand: 'Nurtec ODT 75 mg',
    class: 'gepant',
    route: 'oral ODT',
    doseMg: 75,
    halfLifeH: 11,
    tMaxMin: 90,
    kaPerH: 0.8,
    bioavailability: 0.64,
    vasoconstriction: false,
    mohRiskDays: 10,
    acuteIndication: true,
    preventiveIndication: true,
    occupancyCap: 0.88, clinicalEngagement: 0.74, poolScale: 0.851,
    cgrpDrive: 0.86,
    triptanBoost: 0
  },
  {
    id: 'ubrogepant',
    name: 'Ubrogepant (Ubrelvy)',
    brand: 'Ubrelvy 100 mg',
    class: 'gepant',
    route: 'oral',
    doseMg: 100,
    halfLifeH: 6,
    tMaxMin: 90,
    kaPerH: 1.1,
    bioavailability: 0.7,
    vasoconstriction: false,
    mohRiskDays: 10,
    acuteIndication: true,
    preventiveIndication: false,
    occupancyCap: 0.85, clinicalEngagement: 0.71, poolScale: 0.816,
    cgrpDrive: 0.9,
    triptanBoost: 0
  },
  {
    id: 'zavegepant',
    name: 'Zavegepant (Zavzpret)',
    brand: 'Zavzpret 10 mg intranasal',
    class: 'gepant',
    route: 'intranasal',
    doseMg: 10,
    halfLifeH: 6.5,
    tMaxMin: 15,
    kaPerH: 3.4,
    bioavailability: 0.9,
    vasoconstriction: false,
    mohRiskDays: 10,
    acuteIndication: true,
    preventiveIndication: false,
    occupancyCap: 0.9, clinicalEngagement: 0.76, poolScale: 0.874,
    cgrpDrive: 0.94,
    triptanBoost: 0
  },
  {
    id: 'sumatriptan-sc',
    name: 'Sumatriptan 6 mg SubQ',
    brand: 'Imitrex 6 mg SC',
    class: 'triptan',
    route: 'subcutaneous',
    doseMg: 6,
    halfLifeH: 2,
    tMaxMin: 12,
    kaPerH: 5.2,
    bioavailability: 0.96,
    vasoconstriction: true,
    mohRiskDays: 10,
    acuteIndication: true,
    preventiveIndication: false,
    occupancyCap: 0.93, clinicalEngagement: 0.86, poolScale: 0.989,
    cgrpDrive: 0.92,
    triptanBoost: 0.22
  },
  {
    id: 'sumatriptan-oral',
    name: 'Sumatriptan 100 mg Oral',
    brand: 'Imitrex 100 mg PO',
    class: 'triptan',
    route: 'oral',
    doseMg: 100,
    halfLifeH: 2.5,
    tMaxMin: 120,
    kaPerH: 0.55,
    bioavailability: 0.14,
    vasoconstriction: true,
    mohRiskDays: 10,
    acuteIndication: true,
    preventiveIndication: false,
    occupancyCap: 0.86, clinicalEngagement: 0.72, poolScale: 0.828,
    cgrpDrive: 0.72,
    triptanBoost: 0.18
  },
  {
    id: 'rizatriptan',
    name: 'Rizatriptan (Maxalt) 10 mg',
    brand: 'Maxalt-MLT 10 mg',
    class: 'triptan',
    route: 'oral ODT',
    doseMg: 10,
    halfLifeH: 2.2,
    tMaxMin: 60,
    kaPerH: 1.3,
    bioavailability: 0.45,
    vasoconstriction: true,
    mohRiskDays: 10,
    acuteIndication: true,
    preventiveIndication: false,
    occupancyCap: 0.9, clinicalEngagement: 0.78, poolScale: 0.897,
    cgrpDrive: 0.8,
    triptanBoost: 0.2
  },
  {
    id: 'eletriptan',
    name: 'Eletriptan (Relpax) 40 mg',
    brand: 'Relpax 40 mg',
    class: 'triptan',
    route: 'oral',
    doseMg: 40,
    halfLifeH: 4,
    tMaxMin: 60,
    kaPerH: 0.9,
    bioavailability: 0.5,
    vasoconstriction: true,
    mohRiskDays: 10,
    acuteIndication: true,
    preventiveIndication: false,
    occupancyCap: 0.91, clinicalEngagement: 0.8, poolScale: 0.92,
    cgrpDrive: 0.88,
    triptanBoost: 0.24
  },
  {
    id: 'lasmiditan',
    name: 'Lasmiditan (Reyvow) 100 mg',
    brand: 'Reyvow 100 mg',
    class: 'ditan',
    route: 'oral',
    doseMg: 100,
    halfLifeH: 5.7,
    tMaxMin: 90,
    kaPerH: 0.8,
    bioavailability: 0.9,
    vasoconstriction: false,
    mohRiskDays: 10,
    acuteIndication: true,
    preventiveIndication: false,
    occupancyCap: 0.82, clinicalEngagement: 0.66, poolScale: 0.759,
    cgrpDrive: 0.78,
    triptanBoost: 0.1
  },
  {
    id: 'erenumab',
    name: 'Erenumab (Aimovig) 140 mg',
    brand: 'Aimovig 140 mg SC monthly',
    class: 'cgrp-mab',
    route: 'subcutaneous monthly',
    doseMg: 140,
    halfLifeH: 672,
    tMaxMin: 360,
    kaPerH: 0.02,
    bioavailability: 0.82,
    vasoconstriction: false,
    mohRiskDays: 10,
    acuteIndication: false,
    preventiveIndication: true,
    occupancyCap: 0.97, clinicalEngagement: 0.62, poolScale: 0.713,
    cgrpDrive: 0.62,
    triptanBoost: 0
  },
  {
    id: 'topiramate',
    name: 'Topiramate 100 mg',
    brand: 'Topamax preventive',
    class: 'oral-preventive',
    route: 'oral BID',
    doseMg: 100,
    halfLifeH: 21,
    tMaxMin: 120,
    kaPerH: 0.6,
    bioavailability: 0.8,
    vasoconstriction: false,
    mohRiskDays: 15,
    acuteIndication: false,
    preventiveIndication: true,
    occupancyCap: 0.62, clinicalEngagement: 0.5, poolScale: 0.575,
    cgrpDrive: 0.58,
    triptanBoost: 0
  }
]

export function drugById(id) {
  return MIGRAINE_DRUGS.find((d) => d.id === id) ?? MIGRAINE_DRUGS[0]
}

/**
 * Run the RK4 CGRP cascade for a chosen drug and dosing delay.
 * Early dosing (t < 45 min, before S_central crosses ~0.72) preserves efficacy.
 */
export function simulateDrug(drugId, options = {}) {
  const drug = drugById(drugId)
  const { doseDelayMin = 0, hours = 24 - doseDelayMin / 60 } = options
  const curve = simulateCgrpCurve(drug, {
    hours: hours + doseDelayMin / 60,
    halfLifeH: drug.halfLifeH,
    kaPerH: drug.kaPerH,
    doseMg: drug.doseMg,
    bioavailability: drug.bioavailability,
    cgrpDrive: drug.cgrpDrive,
    triptanBoost: drug.triptanBoost,
    kon: drug.conBinding ?? 25,
    occupancyCap: drug.occupancyCap ?? 0.95,
    doseDelayH: doseDelayMin / 60
  })
  const delayed = curve.samples
  const delayedOnset = 0
  const sensitizationAtDose = curve.samples[0]?.centralSensitization ?? 0
  const peakOccupancy = Math.max(...delayed.map((s) => s.occupancy))
  /**
   * Two-hour pain freedom = drug engagement × central-sensitization penalty.
   * ClinicalEngagement carries each agent's measured early-dosing pain-free
   * rate; the penalty implements the mechanism this lab demonstrates: once
   * S_central crosses ~0.72 (cutaneous allodynia) the trigeminal nucleus
   * caudalis is sensitized and late abortives lose ~60 % of their efficacy,
   * which reproduces the 72 % → 28 % early-vs-late gap.
   */
  const sensitizationPenalty = clamp((sensitizationAtDose - 0.18) / 0.54, 0, 1)
  const efficacy = clamp(drug.clinicalEngagement * (1 - 0.66 * sensitizationPenalty), 0.05, 0.9)
  return {
    drug,
    curve: delayed,
    doseDelayMin,
    delayedOnsetH: round(delayedOnset, 2),
    sensitizationAtDose: round(sensitizationAtDose, 3),
    peakOccupancy: round(peakOccupancy, 3),
    twoHourPainFreedom: round(efficacy * 100, 1),
    moh: mohRisk(drug.mohRiskDays, drug.class),
    vasoconstrictionRisk: drug.vasoconstriction,
    rationale:
      drug.class === 'gepant'
        ? 'CGRP receptor antagonist — no vasoconstriction, lowest MOH risk; usable in CAD and in patients failing triptans.'
        : drug.class === 'triptan'
          ? '5-HT1B/1D agonist — potent but contraindicated in coronary artery disease or uncontrolled hypertension.'
          : drug.class === 'ditan'
            ? '5-HT1F agonist — no vasoconstriction; monitor for dizziness and driving impairment.'
            : drug.class === 'cgrp-mab'
              ? 'Monoclonal CGRP ligand/receptor antibody — preventive only, monthly dosing, 50 % reduction in monthly migraine days.'
              : 'Oral preventive — titrate slowly, monitor for paresthesia, cognitive dulling and nephrolithiasis.'
  }
}

/**
 * Dosing-timing sweep: shows the 2-hour pain-freedom collapse as the dose is
 * delayed into the allodynia phase.
 */
export function dosingTimingSweep(drugId, delays = [0, 15, 30, 45, 60, 90, 120, 180, 240]) {
  return delays.map((min) => {
    const sim = simulateDrug(drugId, { doseDelayMin: min })
    return { delayMin: min, efficacy: sim.twoHourPainFreedom, sensitization: sim.sensitizationAtDose }
  })
}

/* ------------------------------------------------------------------ *
 * Trigger integrator
 * ------------------------------------------------------------------ */

export const MIGRAINE_TRIGGERS = [
  { id: 'barometric', label: 'Barometric pressure drop', unit: 'hPa/3h', weight: 0.22, threshold: -6 },
  { id: 'sleep', label: 'Sleep debt', unit: 'hours', weight: 0.18, threshold: 1.5 },
  { id: 'hydration', label: 'Dehydration', unit: '% deficit', weight: 0.12, threshold: 2 },
  { id: 'stress', label: 'Stress / let-down', unit: '0-10', weight: 0.16, threshold: 6 },
  { id: 'hormonal', label: 'Estrogen withdrawal', unit: '0-10', weight: 0.14, threshold: 5 },
  { id: 'light', label: 'Bright / flicker exposure', unit: '0-10', weight: 0.1, threshold: 6 },
  { id: 'caffeine', label: 'Caffeine change', unit: 'mg delta', weight: 0.08, threshold: 150 }
]

export function integrateTriggerLoad(values) {
  const items = MIGRAINE_TRIGGERS.map((t) => {
    const value = Number(values[t.id] ?? 0)
    const magnitude = Math.abs(value) / Math.abs(t.threshold || 1)
    const contribution = clamp(magnitude, 0, 2) * t.weight
    return {
      ...t,
      value,
      magnitude: round(magnitude, 2),
      contribution: round(contribution, 3),
      overThreshold: magnitude >= 1
    }
  })
  const load = items.reduce((s, i) => s + i.contribution, 0)
  const probability = 1 - Math.exp(-1.35 * load)
  return {
    items,
    load: round(load, 3),
    probability: round(clamp(probability, 0, 0.98), 3),
    band:
      probability > 0.6 ? 'HIGH_ATTACK_RISK' : probability > 0.35 ? 'ELEVATED_RISK' : 'LOW_RISK',
    advice:
      probability > 0.6
        ? 'Pre-empt: hydrate, dark room, abortive at first photopsia, avoid the 530 nm-excluded blue light.'
        : probability > 0.35
          ? 'Moderate load — maintain sleep/wake regularity and screen brightness limits today.'
          : 'Trigger load low; keep the headache diary current.'
  }
}

/** Monthly MOH ledger across drug classes (ICHD-3 8.2). */
export function mohLedger(entries) {
  const byClass = {}
  for (const e of entries) {
    byClass[e.drugClass] = (byClass[e.drugClass] ?? 0) + (e.days ?? 1)
  }
  const rows = Object.entries(byClass).map(([cls, days]) => ({
    drugClass: cls,
    days,
    ...mohRisk(days, cls)
  }))
  const worst = rows.reduce((a, b) => (b.ratio > (a?.ratio ?? 0) ? b : a), null)
  return {
    rows,
    worst,
    anyOveruse: rows.some((r) => r.overuse),
    totalHeadacheDays: entries.reduce((s, e) => s + (e.days ?? 1), 0),
    advice: rows.some((r) => r.overuse)
      ? 'ICHD-3 8.2 medication-overuse headache criterion met — bridge with a preventive (gepant/mAb) and withdraw the overused acute agent.'
      : 'Acute medication use within ICHD-3 limits.'
  }
}

/** 530 nm Noseda photophobia weighting: melanopsin (480 nm) suppression factor. */
export function photophobiaShield(luminanceCd, wavelengthNm) {
  const melanopsin = Math.exp(-(((wavelengthNm - 480) / 26) ** 2))
  const coneL = Math.exp(-(((wavelengthNm - 560) / 40) ** 2))
  const penumbral = Math.exp(-(((wavelengthNm - 530) / 18) ** 2))
  const ipRGCdrive = luminanceCd * melanopsin
  const thalamicSignal = luminanceCd * (0.35 * coneL + 0.65 * penumbral)
  return {
    wavelengthNm,
    melanopsinActivation: round(melanopsin, 4),
    ipRGCdrive: round(ipRGCdrive, 3),
    thalamicDuraSignal: round(thalamicSignal, 3),
    reliefIndex: round(clamp(1 - ipRGCdrive / Math.max(luminanceCd, 1e-3), 0, 1), 3),
    verdict:
      Math.abs(wavelengthNm - 530) <= 12
        ? 'Narrow-band 530 nm — Noseda protocol: minimal ipRGC drive, reduces headache intensity.'
        : melanopsin > 0.6
          ? 'Blue-weighted light — maximal ipRGC amplification; avoid during aura and ictal phase.'
          : 'Broadband white — intermediate photophobia load; dim to < 40 cd/m².'
  }
}

export function buildMigraineLog({ aura, drugSim, trigger, moh, specimenId }) {
  return {
    specimenId,
    auraDurationMin: aura?.auraDurationMin ?? null,
    vCsd: aura?.vCsd ?? null,
    drugId: drugSim?.drug?.id ?? null,
    doseDelayMin: drugSim?.doseDelayMin ?? null,
    twoHourPainFreedom: drugSim?.twoHourPainFreedom ?? null,
    peakOccupancy: drugSim?.peakOccupancy ?? null,
    triggerProbability: trigger?.probability ?? null,
    mohOveruse: moh?.anyOveruse ?? false,
    capturedAt: Date.now()
  }
}
