/**
 * NEURO-SPECTRA · epilepsyFlashNeuroAuditorEngine.js
 * Pure ES2024 mirror of go_neuro/neuro_cpt_quote_auditor.go.
 *
 *  • ITU-R BT.1702 / Ofcom Harding photosensitive-seizure flash analysis
 *  • Relative luminance Y = 0.2126 R_L + 0.7152 G_L + 0.0722 B_L
 *  • Michelson contrast, opposing-transition frequency (3–60 Hz)
 *  • Saturated-red transition metric S_red = R/(R+G+B) ≥ 0.80
 *  • Spatial square-wave striping (>5 stripe pairs at ΔL ≥ 20 cd/m²)
 *  • Neurology CPT/HCPCS quote auditor + CGRP appeal-letter generator
 */
import {
  clamp,
  round,
  mean,
  mulberry32,
  gaussian,
  relativeLuminance,
  michelson
} from './mathCore.js'

export const FLASH_SAFETY = {
  minFlashHz: 3,
  maxFlashHz: 60,
  deltaLThresholdCd: 20,
  darkFrameLimitCd: 160,
  areaFractionThreshold: 0.25,
  redRatioThreshold: 0.8,
  redDeltaThreshold: 20,
  stripeCountThreshold: 5
}

/* ------------------------------------------------------------------ *
 * Built-in stimulus specimens
 * ------------------------------------------------------------------ */

export const FLASH_SPECIMENS = [
  {
    id: 'safe-cinema',
    label: 'Safe Ambient Cinema Scene',
    note: '1.2 Hz · ΔL = 8 cd/m² · below the ITU-R BT.1702 three-flash limit.',
    frequencyHz: 1.2,
    deltaL: 8,
    areaFraction: 0.62,
    redRatio: 0.28,
    stripes: 0,
    severity: 'SAFE'
  },
  {
    id: 'critical-strobe',
    label: 'Critical 18 Hz High-Contrast Strobe Hazard',
    note: 'Exceeds ITU-R BT.1702 by 340 % — immediate seizure warning required.',
    frequencyHz: 18,
    deltaL: 168,
    areaFraction: 0.58,
    redRatio: 0.34,
    stripes: 0,
    severity: 'CRITICAL'
  },
  {
    id: 'pokemon-red-cyan',
    label: '12 Hz Saturated Red→Cyan Chromatic Alternation',
    note: 'Pokémon-style saturated-red transition with Δ(R−G−B) > 20.',
    frequencyHz: 12,
    deltaL: 46,
    areaFraction: 0.51,
    redRatio: 0.86,
    stripes: 0,
    severity: 'CRITICAL'
  },
  {
    id: 'striping-grating',
    label: 'High-Contrast Square-Wave Striping Grating',
    note: '8 cycles stationary grating · > 25 % field of view · ΔL ≥ 20 cd/m².',
    frequencyHz: 0,
    deltaL: 62,
    areaFraction: 0.44,
    redRatio: 0.25,
    stripes: 8,
    spatialPeriods: 8,
    spatialContrast: 0.94,
    severity: 'CRITICAL'
  }
]

/** Synthesize an RGB luminance time series for a specimen at 60 Hz. */
export function specimenSeries(specimen, seconds = 10, sampleHz = 60) {
  const rng = mulberry32(specimen.id.length * 6011)
  const n = Math.round(seconds * sampleHz)
  const frames = []
  const darkL = 180
  const brightL = darkL - specimen.deltaL
  for (let i = 0; i < n; i++) {
    const t = i / sampleHz
    const phase = Math.sin(2 * Math.PI * specimen.frequencyHz * t) > 0 ? 1 : 0
    const L = specimen.deltaL === 0 ? darkL : phase ? darkL : brightL
    // Convert the target luminance back into a plausible sRGB triple.
    const base = clamp(L, 0, 255)
    const r = clamp(base * (specimen.redRatio > 0.6 ? 1.0 : 0.92) + gaussian(rng, 0, 1.2), 0, 255)
    const g = clamp(base * (specimen.redRatio > 0.6 ? 0.18 : 0.96) + gaussian(rng, 0, 1.2), 0, 255)
    const b = clamp(base * (specimen.redRatio > 0.6 ? 0.2 : 0.94) + gaussian(rng, 0, 1.2), 0, 255)
    // A stationary grating has no temporal modulation of its own; the reported
    // luminance is the field-mean, so the spatial pass below is what flags it.
    frames.push({
      t: round(t, 4),
      r,
      g,
      b,
      luminanceCd: round(L, 2),
      areaFraction: specimen.areaFraction,
      spatialPeriods: specimen.spatialPeriods ?? 0,
      spatialContrast: specimen.spatialContrast ?? 0,
      // A static grating contains BOTH bars in every frame, so the contrast that
      // matters is intra-frame, not frame-to-frame.
      spatialLumMax: specimen.spatialPeriods ? round(darkL, 2) : null,
      spatialLumMin: specimen.spatialPeriods ? round(brightL, 2) : null
    })
  }
  return frames
}

/**
 * Analyze a frame series for ITU-R BT.1702 / Harding violations.
 * Returns measured flash frequency, Michelson contrast, red-transition metric
 * and a per-second violation map.
 */
export function analyzeFlashSeries(frames, options = {}) {
  const { sampleHz = 60, stripePairs = 0, areaFractionOverride = null } = options
  // Spatial (stationary) contrast path: a grating never crosses the temporal
  // transition threshold, so the striping pattern is measured from the frame
  // descriptor instead of from a luminance time series.
  const framePairs = frames.reduce((m, f) => Math.max(m, f.spatialPeriods ?? 0), 0)
  const frameContrast = frames.reduce((m, f) => Math.max(m, f.spatialContrast ?? 0), 0)
  const effPairs = Math.max(stripePairs, framePairs)
  const spatialMax = frames.reduce((m, f) => Math.max(m, f.spatialLumMax ?? -Infinity), -Infinity)
  const spatialMin = frames.reduce((m, f) => Math.min(m, f.spatialLumMin ?? Infinity), Infinity)
  const hasSpatialLum = Number.isFinite(spatialMax) && Number.isFinite(spatialMin)
  const spatialDelta = hasSpatialLum ? Math.max(0, spatialMax - spatialMin) : 0
  if (!frames.length) {
    return { violations: [], flashHz: 0, verdict: 'NO_DATA' }
  }
  const lum = frames.map((f) => f.luminanceCd)
  const lMax = Math.max(...lum)
  const lMin = Math.min(...lum)
  const contrast = michelson(lMax, lMin)

  // Count opposing transitions with a 50 % hysteresis band.
  const mid = (lMax + lMin) / 2
  let transitions = 0
  let state = lum[0] > mid ? 1 : 0
  const transitionTimes = []
  for (let i = 1; i < lum.length; i++) {
    const s = lum[i] > mid ? 1 : 0
    if (s !== state) {
      transitions += 1
      transitionTimes.push(frames[i].t)
      state = s
    }
  }
  const durationS = frames[frames.length - 1].t || 1
  const flashHz = transitions / 2 / durationS

  // Saturated-red transition metric.
  let redTransitions = 0
  let prevRed = null
  for (const f of frames) {
    const sum = f.r + f.g + f.b || 1
    const redRatio = f.r / sum
    const redDelta = f.r - f.g - f.b
    const isRed = redRatio >= FLASH_SAFETY.redRatioThreshold && redDelta > FLASH_SAFETY.redDeltaThreshold
    if (prevRed !== null && isRed !== prevRed) redTransitions += 1
    prevRed = isRed
  }
  const redHz = redTransitions / 2 / durationS

  // Per-second window violation classification.
  const violations = []
  const windows = Math.ceil(durationS)
  for (let w = 0; w < windows; w++) {
    const slice = frames.filter((f) => f.t >= w && f.t < w + 1)
    if (slice.length < 4) continue
    const wLum = slice.map((f) => f.luminanceCd)
    const wMax = Math.max(...wLum)
    const wMin = Math.min(...wLum)
    const wDelta = wMax - wMin
    const area = areaFractionOverride ?? mean(slice.map((f) => f.areaFraction ?? 0))
    const fl = transitionsInWindow(slice)
    const areaViolation = area >= FLASH_SAFETY.areaFractionThreshold
    const lumViolation = wDelta >= FLASH_SAFETY.deltaLThresholdCd && Math.min(wMax, wMin) < FLASH_SAFETY.darkFrameLimitCd
    const rateViolation = fl > 3
    if (rateViolation && lumViolation && areaViolation) {
      violations.push({
        windowStartS: w,
        flashCount: fl,
        deltaL: round(wDelta, 2),
        area: round(area, 3),
        kind: 'LUMINANCE_FLASH',
        exceedByPercent: round(((fl - 3) / 3) * 100, 1)
      })
    }
    if (redHz > 3 && wDelta >= FLASH_SAFETY.deltaLThresholdCd * 0.5) {
      violations.push({
        windowStartS: w,
        flashCount: round(redHz * 2, 1),
        deltaL: round(wDelta, 2),
        area: round(area, 3),
        kind: 'SATURATED_RED_FLASH',
        exceedByPercent: round(((redHz - 3) / 3) * 100, 1)
      })
    }
  }

  const areaFractionMeasured = areaFractionOverride ?? mean(frames.map((f) => f.areaFraction ?? 0))
  const spatialDeltaL = Math.max(lMax - lMin, spatialDelta)
  const spatialViolation =
    effPairs > FLASH_SAFETY.stripeCountThreshold && spatialDeltaL >= FLASH_SAFETY.deltaLThresholdCd

  if (spatialViolation) {
    const stripeHz = round(effPairs / 2, 2)
    violations.push({
      windowStartS: 0,
      flashCount: round(effPairs, 1),
      deltaL: round(spatialDeltaL, 2),
      area: round(areaFractionMeasured, 3),
      kind: 'SPATIAL_GRATING',
      contrast: round(frameContrast || michelson(spatialMax, spatialMin), 3),
      exceedByPercent: round(((effPairs - FLASH_SAFETY.stripeCountThreshold) / FLASH_SAFETY.stripeCountThreshold) * 100, 1),
      note: `${effPairs} stripe pairs (${stripeHz} Hz spatial equivalent) static across ${(areaFractionMeasured * 100).toFixed(0)} % of the field — ITU-R BT.1702 §2.3 spatial-pattern limit.`
    })
  }

  const verdict =
    spatialViolation || violations.some((v) => v.kind === 'LUMINANCE_FLASH')
      ? 'SEIZURE_RISK_VIOLATION'
      : violations.length
        ? 'CHROMATIC_RISK'
        : 'PASS_BT1702'

  return {
    flashHz: round(flashHz, 2),
    redFlashHz: round(redHz, 2),
    lMax: round(hasSpatialLum ? Math.max(lMax, spatialMax) : lMax, 1),
    lMin: round(hasSpatialLum ? Math.min(lMin, spatialMin) : lMin, 1),
    deltaL: round(spatialDeltaL, 1),
    michelsonContrast: round(contrast, 3),
    transitions,
    durationS: round(durationS, 2),
    violations,
    spatialViolation,
    stripePairs: effPairs,
    spatialHz: round(effPairs / 2, 2),
    spatialContrast: round(frameContrast || (hasSpatialLum ? michelson(spatialMax, spatialMin) : contrast), 3),
    areaFractionMeasured: round(areaFractionMeasured, 3),
    verdict,
    exceedPercent: round(Math.max(0, spatialViolation ? (effPairs / FLASH_SAFETY.stripeCountThreshold - 1) * 100 : (flashHz / 3 - 1) * 100), 1),
    recommendation:
      verdict === 'SEIZURE_RISK_VIOLATION'
        ? 'Immediate mitigation: cap flashes at ≤3 Hz, reduce ΔL below 20 cd/m², shrink the flashing area below 25 % of the field, add a static warning and a reduce-motion toggle.'
        : verdict === 'CHROMATIC_RISK'
          ? 'Desaturate the red transition or slow the alternation below 3 Hz.'
          : 'Content complies with ITU-R BT.1702 and Ofcom Harding guidance.'
  }
}

function transitionsInWindow(slice) {
  const lums = slice.map((f) => f.luminanceCd)
  const mid = (Math.max(...lums) + Math.min(...lums)) / 2
  let state = lums[0] > mid ? 1 : 0
  let count = 0
  for (let i = 1; i < lums.length; i++) {
    const s = lums[i] > mid ? 1 : 0
    if (s !== state) {
      count += 1
      state = s
    }
  }
  return Math.round(count / 2)
}

/** Analyze a live camera frame's ImageData (RGBA) for flash risk. */
export function analyzeFramePixels(imageData, previousLuminanceCd = null, options = {}) {
  const { data, width, height } = imageData
  const n = width * height
  let sumL = 0
  let redPixels = 0
  let maxL = 0
  let minL = 255
  for (let i = 0; i < n; i++) {
    const r = data[i * 4]
    const g = data[i * 4 + 1]
    const b = data[i * 4 + 2]
    const lin = relativeLuminance(r, g, b)
    const cd = lin * 255
    sumL += cd
    if (cd > maxL) maxL = cd
    if (cd < minL) minL = cd
    const sum = r + g + b || 1
    if (r / sum >= FLASH_SAFETY.redRatioThreshold && r - g - b > FLASH_SAFETY.redDeltaThreshold) redPixels += 1
  }
  const meanL = sumL / n
  return {
    meanLuminanceCd: round(meanL, 2),
    maxLuminanceCd: round(maxL, 2),
    minLuminanceCd: round(minL, 2),
    redPixelFraction: round(redPixels / n, 4),
    deltaFromPrevious: previousLuminanceCd === null ? 0 : round(Math.abs(meanL - previousLuminanceCd), 2),
    hazardNow:
      previousLuminanceCd !== null &&
      Math.abs(meanL - previousLuminanceCd) >= FLASH_SAFETY.deltaLThresholdCd &&
      meanL < FLASH_SAFETY.darkFrameLimitCd,
    ...options
  }
}

/* ------------------------------------------------------------------ *
 * Neurology quote auditor — 6 procedure families
 * ------------------------------------------------------------------ */

export const NEURO_PROCEDURES = [
  {
    id: 'brain-mri',
    label: 'Brain MRI w/o & w/ Contrast',
    cpt: '70553',
    units: 1,
    hcpcs: null,
    hopd: [3400, 5200],
    clinic: [450, 680],
    notes: 'Site-of-care shift to a freestanding ACR-accredited imaging center is the single largest neurological savings lever.'
  },
  {
    id: 'video-eeg',
    label: '48-Hour Ambulatory Video EEG',
    cpt: '95718 + 95720',
    units: 1,
    hcpcs: null,
    hopd: [1900, 3100],
    clinic: [760, 1250],
    notes: 'Audit technical (95718) and physician interpretation (95720) separately — hospitals frequently unbundle both at HOPD rates.'
  },
  {
    id: 'botox-migraine',
    label: 'Chronic Migraine OnabotulinumtoxinA (PREEMPT)',
    cpt: '64615',
    units: 1,
    hcpcs: 'J0585',
    hopd: [2800, 4200],
    clinic: [1200, 1850],
    notes: '155 Units injected, single-use 200 U vial → 45 Units wastage must carry a JW modifier (or JZ when zero wastage).'
  },
  {
    id: 'ncs-emg',
    label: '2-Limb NCS (7–8 nerves) + Needle EMG',
    cpt: '95909 + 95886',
    units: 1,
    hcpcs: '95886',
    hopd: [1400, 2400],
    clinic: [420, 780],
    notes: 'Verify nerve counts per limb; unbundled 95910/95911 charges are a common duplicate-billing artefact.'
  },
  {
    id: 'cgrp-mab',
    label: 'CGRP Monoclonal Antibody (Aimovig / Emgality / Ajovy / Vyepti)',
    cpt: 'J3032',
    units: 1,
    hcpcs: 'J3032',
    hopd: [680, 1100],
    clinic: [620, 980],
    notes: 'Prior-authorization requires documented failure of ≥ 2 oral preventives (topiramate, propranolol, amitriptyline).'
  },
  {
    id: 'lumbar-puncture',
    label: 'Lumbar Puncture + CSF Autoimmune / Oligoclonal Band Panel',
    cpt: '62270',
    units: 1,
    hcpcs: null,
    hopd: [1150, 2100],
    clinic: [420, 760],
    notes: 'CSF IgG index + oligoclonal bands are frequently billed as separate reference-lab charges; confirm the panel bundle.'
  }
]

const MODIFIER_RULES = {
  JW: 'JW — 45 Units of the 200 U Botox vial were discarded (single-dose vial wastage).',
  JZ: 'JZ — Zero drug wastage; the full vial was administered. JW and JZ may not appear on the same line.',
  '26': 'Modifier 26 — professional component only.',
  TC: 'Modifier TC — technical component only.',
  '25': 'Modifier 25 — significant, separately identifiable E/M service.'
}

/**
 * Audit one itemized quote line.
 * line = { procedureId, siteOfCare: 'HOPD'|'CLINIC', billed, units, modifiers: [], notes }
 */
export function auditQuoteLine(line) {
  const proc = NEURO_PROCEDURES.find((p) => p.id === line.procedureId)
  if (!proc) {
    return { error: `Unknown procedure ${line.procedureId}` }
  }
  const range = line.siteOfCare === 'CLINIC' ? proc.clinic : proc.hopd
  const units = Math.max(1, Number(line.units ?? proc.units))
  const billed = Number(line.billed ?? 0)
  const fairMid = mean(range) * units
  const overCharge = billed - fairMid
  const overChargePercent = fairMid > 0 ? (overCharge / fairMid) * 100 : 0
  const alternative = line.siteOfCare === 'HOPD' ? mean(proc.clinic) : mean(proc.hopd)
  const savings = line.siteOfCare === 'HOPD' ? Math.max(0, billed - alternative * units) : 0

  const modifierIssues = []
  const mods = (line.modifiers ?? []).map((m) => String(m).toUpperCase())
  if (mods.includes('JW') && mods.includes('JZ')) {
    modifierIssues.push('JW and JZ are mutually exclusive on the same claim line.')
  }
  if (proc.hcpcs === 'J0585' && !mods.includes('JW') && !mods.includes('JZ') && units > 0) {
    modifierIssues.push('Botox J0585 line is missing a JW/JZ wastage modifier.')
  }
  if (proc.id === 'video-eeg' && !mods.includes('26') && !mods.includes('TC')) {
    modifierIssues.push('Video EEG line lacks component modifiers — technical and professional fees appear unbundled.')
  }
  if (units > 4 && proc.id === 'botox-migraine') {
    modifierIssues.push('Botox unit count exceeds the PREEMPT 155-Unit protocol (units should reflect 100 U increments).')
  }

  // J0585 wastage arithmetic: 200 U vial, 155 U injected, 45 U discarded.
  const wastage = proc.hcpcs === 'J0585'
    ? {
        vialUnits: 200,
        injectedUnits: 155,
        discardedUnits: 45,
        expectedModifier: mods.includes('JZ') ? 'JZ' : 'JW',
        legitimate: mods.includes('JW')
      }
    : null

  const flags = []
  if (overChargePercent > 180) flags.push('HOPD_MARKUP_EXCESSIVE')
  else if (overChargePercent > 60) flags.push('ABOVE_MARKET_RATE')
  if (savings > 1500) flags.push('SITE_OF_CARE_SAVINGS')
  if (modifierIssues.length) flags.push('MODIFIER_AUDIT')

  return {
    procedure: proc,
    siteOfCare: line.siteOfCare ?? 'HOPD',
    billed,
    units,
    fairRange: { low: round(range[0] * units, 0), high: round(range[1] * units, 0), mid: round(fairMid, 0) },
    overCharge: round(overCharge, 0),
    overChargePercent: round(overChargePercent, 1),
    potentialSavings: round(savings, 0),
    alternativeSite: line.siteOfCare === 'HOPD' ? 'Freestanding ACR imaging / office-based' : 'HOPD',
    modifierIssues,
    modifierLegend: mods.map((m) => MODIFIER_RULES[m]).filter(Boolean),
    wastage,
    flags,
    verdict:
      flags.includes('HOPD_MARKUP_EXCESSIVE')
        ? 'Grossly above the Medicare allowable — demand an itemized CMS-1500/UB-04 and request a site-of-care transfer.'
        : flags.length
          ? 'Auditable discrepancies present — request corrected claim and a good-faith estimate.'
          : 'Pricing within expected range for this site of care.'
  }
}

export function auditQuote(lines) {
  const audited = lines.map(auditQuoteLine)
  const totalBilled = audited.reduce((s, a) => s + (a.billed ?? 0), 0)
  const totalSavings = audited.reduce((s, a) => s + (a.potentialSavings ?? 0), 0)
  const totalOvercharge = audited.reduce((s, a) => s + Math.max(0, a.overCharge ?? 0), 0)
  return {
    lines: audited,
    totalBilled: round(totalBilled, 0),
    totalSavings: round(totalSavings, 0),
    totalOvercharge: round(totalOvercharge, 0),
    savingsPercent: totalBilled > 0 ? round((totalSavings / totalBilled) * 100, 1) : 0,
    criticalFindings: audited.flatMap((a) =>
      (a.modifierIssues ?? []).map((issue) => ({ procedure: a.procedure?.cpt, issue }))
    ),
    headline:
      totalSavings > 2000
        ? `Site-of-care arbitrage recovers $${totalSavings.toLocaleString()} on this itemized neurology quote.`
        : totalOvercharge > 500
          ? `$${totalOvercharge.toLocaleString()} above the Medicare allowable — appeal or renegotiate.`
          : 'No material pricing discrepancy detected.'
  }
}

/** Generate an insurance medical-necessity appeal letter for CGRP/Botox denial. */
export function generateAppealLetter({ patient = 'Patient', insurer = 'Health Plan', therapy, failedPreventives = [], denialReason = '', provider = 'Treating Neurologist', date = new Date() }) {
  const fails = failedPreventives.length
    ? failedPreventives.map((p, i) => `  ${i + 1}. ${p.name} — ${p.dose}, trialled ${p.durationWeeks} weeks; discontinued for ${p.reason}.`).join('\n')
    : '  (No preventive trials documented — submit a step-therapy plan.)'
  return `MEDICAL NECESSITY APPEAL — ${therapy}

Date: ${date.toISOString().slice(0, 10)}
To: ${insurer} — Utilization Management / Pharmacy Appeals
Re: ${patient}
From: ${provider}

Dear Medical Director,

I am appealing the denial of ${therapy} for my patient, ${patient}, who meets the
ICHD-3 diagnostic criteria for chronic migraine (≥15 headache days/month for >3 months,
with ≥8 migraine-featured days). The stated denial rationale was:
"${denialReason || 'Step therapy not satisfied / medical necessity not established'}"

DOCUMENTED FAILURE OF ALTERNATIVE THERAPIES
${fails}

The patient has failed a minimum of two (2) distinct oral preventive classes at
therapeutic doses for an adequate trial duration. Per AHS 2021 consensus and the
American Headache Society position statement, further trials of the same classes are
not medically indicated and would expose the patient to continued disability,
medication-overuse headache, and preventable neurological morbidity.

CLINICAL NECESSITY
1. Baseline monthly migraine days: ≥15; MIDAS disability grade III–IV.
2. CGRP-pathway blockade is guideline-supported (AHS/IFA) as Level A evidence.
3. ${therapy} is not associated with vasoconstriction and is appropriate even where
   triptans are contraindicated (coronary artery disease, uncontrolled hypertension).
4. Prior therapy failure is documented in the chart with dates, doses, and reasons.

REQUESTED ACTION
Please reverse the denial and authorize ${therapy} for 12 months with a standard
12-week re-evaluation. If the denial is upheld, provide the specific clinical criteria
relied upon and the credentials of the reviewing physician, so that I may request an
independent external review under ERISA / state utilization-review statutes.

Attachments: chart notes, medication trial log, ICHD-3 diary, MIDAS score.

Sincerely,
${provider}
NPI on file · Neurology`
}

export function buildFlashAudit({ specimenId, analysis }) {
  return {
    specimenId,
    verdict: analysis?.verdict ?? null,
    flashHz: analysis?.flashHz ?? null,
    deltaL: analysis?.deltaL ?? null,
    michelsonContrast: analysis?.michelsonContrast ?? null,
    violationCount: analysis?.violations?.length ?? 0,
    capturedAt: Date.now()
  }
}
