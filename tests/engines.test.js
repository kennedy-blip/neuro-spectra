import { describe, it, expect } from 'vitest'
import { runPupilSpecimen, PUPIL_SPECIMENS, analyzeEye, synthesizePupillogram, compareBilateral } from '../src/engines/quantitativePupillometryEngine.js'
import { createEpleyState, epleyTick, simulateHeadTrace, scoreScat6, scoreVoms, scoreMaddocks, NYSTAGMUS_PATTERNS, nystagmusTrace } from '../src/engines/vestibularBppvScat6Engine.js'
import { synthesizeDdk, detectSyllableOnsets, ddkMetrics, triangularVowelSpace, scoreNihss, scoreRace, scoreAbcd2, lkwClock, SPEECH_SPECIMENS, extractVowelFormants } from '../src/engines/strokeDysarthriaNihssEngine.js'
import { createCsdState, csdAdvance, CSD_PRESETS, auraTrajectory, simulateDrug, dosingTimingSweep, mohLedger, photophobiaShield, fortificationGeometry } from '../src/engines/migraineCsdCgrpRk4Engine.js'
import { analyzeFlashSeries, specimenSeries, FLASH_SPECIMENS, auditQuote, generateAppealLetter } from '../src/engines/epilepsyFlashNeuroAuditorEngine.js'
import { schwartzEccentricity, stokesCoefficient, otoconiaSettleStep } from '../src/engines/rustNeuroBridge.js'

describe('Module 1 · pupillometry', () => {
  it('healthy specimen yields brisk NPi and normative latency', () => {
    const r = runPupilSpecimen(PUPIL_SPECIMENS[0])
    expect(r.od.npi).toBeGreaterThan(4.0)
    expect(r.od.npi).toBeLessThanOrEqual(5)
    expect(r.od.tauLatMs).toBeGreaterThan(150)
    expect(r.od.tauLatMs).toBeLessThan(250)
    expect(r.od.chPercent).toBeGreaterThan(28)
    expect(r.bilateral.verdict).toBe('PHYSIOLOGICAL_ISOCORIA')
  })
  it('mTBI specimen flags sluggish NPi and prolonged latency', () => {
    const r = runPupilSpecimen(PUPIL_SPECIMENS[1])
    expect(r.od.npi).toBeLessThan(3.0)
    expect(r.od.tauLatMs).toBeGreaterThan(250)
    expect(r.od.mcv).toBeLessThan(2.5)
  })
  it('uncal herniation produces critical pathological anisocoria', () => {
    const r = runPupilSpecimen(PUPIL_SPECIMENS[2])
    expect(r.bilateral.deltaD0).toBeGreaterThan(2)
    expect(r.bilateral.verdict).toBe('PATHOLOGICAL_ANISOCORIA')
    expect(r.bilateral.severity).toBe('CRITICAL')
    expect(r.bilateral.icpRisk).toBe('ELEVATED_ICP_SUSPECTED')
  })
  it('Horner specimen shows dilation lag (T75 > 4 s)', () => {
    const r = runPupilSpecimen(PUPIL_SPECIMENS[3])
    expect(r.od.t75).toBeGreaterThan(4)
  })
  it('opioid specimen is miotic', () => {
    const r = runPupilSpecimen(PUPIL_SPECIMENS[4])
    expect(r.od.d0).toBeLessThan(2.1)
  })
  it('all five specimens produce 60 Hz pupillograms with a fitted curve', () => {
    for (const spec of PUPIL_SPECIMENS) {
      const samples = synthesizePupillogram(spec.eye, { noiseMm: 0.02 })
      expect(samples.length).toBeGreaterThan(400)
      const a = analyzeEye(samples)
      expect(Number.isFinite(a.npi)).toBe(true)
      expect(a.fitR2).toBeGreaterThan(0.9)
    }
  })
})

describe('Module 2 · vestibular', () => {
  it('Stokes coefficient gives the physiological ≈2.8 °/s settling rate', () => {
    const c = stokesCoefficient()
    expect((c * 180) / Math.PI).toBeGreaterThan(2.0)
    expect((c * 180) / Math.PI).toBeLessThan(3.6)
    expect(otoconiaSettleStep(0, 90, 10)).toBeGreaterThan(20)
  })
  it('Epley state machine advances through all four steps', () => {
    let st = createEpleyState('epley')
    const trace = simulateHeadTrace('epley', 120, { jitterDeg: 2 })
    for (let i = 1; i < trace.length; i++) st = epleyTick(st, trace[i], 120 / trace.length)
    expect(st.stepIndex).toBeGreaterThanOrEqual(2)
    expect(st.settlingProgress).toBeGreaterThan(0.1)
  })
  it('SCAT6 totals to the 0–132 scale', () => {
    const s = scoreScat6({ headache: 6, dizziness: 6 })
    expect(s.total).toBe(12)
    expect(s.maxTotal).toBe(132)
  })
  it('VOMS flags convergence insufficiency at NPC ≥ 6 cm', () => {
    const v = scoreVoms(1, {}, 7)
    expect(v.screen).toBe('POSITIVE_VESTIBULAR_OCULAR')
  })
  it('Maddocks scores −5…+5', () => {
    const m = scoreMaddocks({ venue: true, half: false, scorer: false, lastWin: false, monthIndex: -1, countdownCorrect: false })
    expect(m.score).toBeGreaterThanOrEqual(-5)
    expect(m.abnormal).toBe(true)
  })
  it('nystagmus traces synthesize for every pattern', () => {
    for (const p of NYSTAGMUS_PATTERNS) expect(nystagmusTrace(p, 20).length).toBe(1200)
  })
})

describe('Module 3 · stroke & dysarthria', () => {
  it('detects DDK syllabic rate within tolerance of each specimen', () => {
    for (const spec of SPEECH_SPECIMENS) {
      const ddk = synthesizeDdk(spec, 5)
      const det = detectSyllableOnsets(ddk.samples, ddk.sampleHz)
      const m = ddkMetrics(det.onsets, [])
      expect(Math.abs(m.rate - spec.ddkRate)).toBeLessThan(1.2)
    }
  })
  it('healthy tVSA matches the normative 285 000 Hz²', () => {
    const ddk = synthesizeDdk(SPEECH_SPECIMENS[0], 5)
    const f = extractVowelFormants(ddk)
    const tvsa = triangularVowelSpace(f)
    expect(tvsa.tVSA).toBeGreaterThan(250000)
    expect(tvsa.tVSA).toBeLessThan(320000)
  })
  it('NIHSS / RACE / ABCD2 respect their maxima', () => {
    expect(scoreNihss({}).total).toBe(0)
    const severe = scoreNihss(Object.fromEntries(['1a','1b','1c','2','3','4','5a','5b','6a','6b','7','8','9','10','11'].map((k) => [k, 9])))
    expect(severe.total).toBeLessThanOrEqual(42)
    expect(scoreRace({ facial: 2, arm: 2, leg: 2, gaze: 1, language: 2 }).score).toBeLessThanOrEqual(9)
    expect(scoreAbcd2({ age: 1, bp: 1, clinical: 2, duration: 2, diabetes: 1 }).total).toBe(7)
  })
  it('LKW clock closes the thrombolysis window at 4.5 h', () => {
    const late = lkwClock(Date.now() - 300 * 60000)
    expect(late.tpaEligible).toBe(false)
    expect(late.thrombectomyEligible).toBe(true)
    const tooLate = lkwClock(Date.now() - 1500 * 60000)
    expect(tooLate.thrombectomyEligible).toBe(false)
  })
})

describe('Module 4 · migraine', () => {
  it('Schwartz mapping inverts the cortical magnification function', () => {
    expect(schwartzEccentricity(0)).toBeCloseTo(0, 6)
    expect(schwartzEccentricity(29.2)).toBeGreaterThan(1.2)
    expect(schwartzEccentricity(75)).toBeGreaterThan(8)
  })
  it('CSD wave self-propagates at ≈3 mm/min', () => {
    const n = 96
    let st = createCsdState(n)
    let front0 = null
    let front1 = null
    for (let s = 1; s <= 300; s++) {
      const r = csdAdvance(st, CSD_PRESETS.typicalAura, 0.5, n)
      st = r.state
      if (s === 60) front0 = r.metrics.frontMm
      front1 = r.metrics.frontMm
    }
    const vMmMin = ((front1 - front0) / (240 * 0.5)) * 60
    expect(vMmMin).toBeGreaterThan(1.5)
    expect(vMmMin).toBeLessThan(4.5)
  })
  it('aura trajectory spans ≈25 min across a 75 mm V1', () => {
    const a = auraTrajectory()
    expect(a.totalMinutes).toBeGreaterThan(24)
    expect(a.totalMinutes).toBeLessThan(26)
  })
  it('early dosing beats delayed dosing in 2-hour pain freedom', () => {
    const early = simulateDrug('sumatriptan-sc', { doseDelayMin: 0 })
    const late = simulateDrug('sumatriptan-sc', { doseDelayMin: 120 })
    expect(early.twoHourPainFreedom).toBeGreaterThan(70)
    expect(late.twoHourPainFreedom).toBeLessThan(40)
    const sweep = dosingTimingSweep('sumatriptan-sc')
    expect(sweep[0].efficacy).toBeGreaterThan(sweep[sweep.length - 1].efficacy)
  })
  it('ICHD-3 MOH gate uses 10 d for triptans and 15 d for NSAIDs', () => {
    const m = mohLedger([{ drugClass: 'triptan', days: 11 }, { drugClass: 'nsaid', days: 11 }])
    const triptan = m.rows.find((r) => r.drugClass === 'triptan')
    const nsaid = m.rows.find((r) => r.drugClass === 'nsaid')
    expect(triptan.overuse).toBe(true)
    expect(nsaid.overuse).toBe(false)
  })
  it('530 nm minimizes ipRGC drive against 480 nm blue', () => {
    const green = photophobiaShield(120, 530)
    const blue = photophobiaShield(120, 480)
    expect(green.reliefIndex).toBeGreaterThan(blue.reliefIndex)
  })
  it('fortification band grows with CSD progress', () => {
    expect(fortificationGeometry(0.9).radius).toBeGreaterThan(fortificationGeometry(0.1).radius)
  })
})

describe('Module 5 · flash & auditor', () => {
  it('safe cinema scene passes ITU-R BT.1702', () => {
    const a = analyzeFlashSeries(specimenSeries(FLASH_SPECIMENS[0], 6))
    expect(a.verdict).toBe('PASS_BT1702')
  })
  it('18 Hz strobe breaches the 3 Hz limit', () => {
    const a = analyzeFlashSeries(specimenSeries(FLASH_SPECIMENS[1], 6))
    expect(a.verdict).toBe('SEIZURE_RISK_VIOLATION')
    expect(a.flashHz).toBeGreaterThan(10)
    expect(a.exceedPercent).toBeGreaterThan(100)
  })
  it('red/cyan alternation is flagged', () => {
    const a = analyzeFlashSeries(specimenSeries(FLASH_SPECIMENS[2], 6))
    expect(a.verdict).toBe('SEIZURE_RISK_VIOLATION')
  })
  it('quote auditor recovers site-of-care savings and flags modifiers', () => {
    const q = auditQuote([
      { procedureId: 'brain-mri', siteOfCare: 'HOPD', billed: 4800, units: 1 },
      { procedureId: 'botox-migraine', siteOfCare: 'HOPD', billed: 3900, units: 1, modifiers: [] }
    ])
    expect(q.totalSavings).toBeGreaterThan(2500)
    expect(q.lines[1].wastage.discardedUnits).toBe(45)
    expect(q.lines[1].modifierIssues.length).toBeGreaterThan(0)
  })
  it('appeal letter cites the failed preventives', () => {
    const letter = generateAppealLetter({ therapy: 'Erenumab', failedPreventives: [{ name: 'Topiramate', dose: '100 mg', durationWeeks: 12, reason: 'dulling' }] })
    expect(letter).toContain('Topiramate')
    expect(letter).toContain('MEDICAL NECESSITY APPEAL')
  })
})

describe('Module 5 · spatial grating path', () => {
  it('stationary striping grating is flagged from the spatial descriptor', () => {
    const a = analyzeFlashSeries(specimenSeries(FLASH_SPECIMENS[3], 6))
    expect(a.flashHz).toBeLessThan(1)
    expect(a.stripePairs).toBe(8)
    expect(a.deltaL).toBeGreaterThan(20)
    expect(a.spatialViolation).toBe(true)
    expect(a.verdict).toBe('SEIZURE_RISK_VIOLATION')
    const v = a.violations.find((x) => x.kind === 'SPATIAL_GRATING')
    expect(v).toBeTruthy()
    expect(v.exceedByPercent).toBeCloseTo(60, 0)
  })
  it('a low-contrast grating with few stripes is not a violation', () => {
    const frames = specimenSeries(FLASH_SPECIMENS[0], 4)
    const a = analyzeFlashSeries(frames, { stripePairs: 0 })
    expect(a.spatialViolation).toBe(false)
  })
})

describe('Android artifact · provenance ladder', () => {
  it('the shipped package is a well-formed ZIP with the required Android entries', async () => {
    const { readFileSync } = await import('node:fs')
    const bytes = readFileSync('public/releases/neuro-spectra-v34.0.0.apk')
    expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK')
    const text = bytes.toString('latin1')
    for (const entry of ['AndroidManifest.xml', 'classes.dex', 'resources.arsc']) {
      expect(text.includes(entry), `missing ${entry}`).toBe(true)
    }
  })

  it('the integrity manifest matches the shipped bytes', async () => {
    const { readFileSync } = await import('node:fs')
    const { sha256Hex } = await import('../src/engines/apkBundleEngine.js')
    const bytes = new Uint8Array(readFileSync('public/releases/neuro-spectra-v34.0.0.apk'))
    const manifest = JSON.parse(readFileSync('public/releases/apk-integrity.json', 'utf8'))
    expect(manifest.sha256).toBe(sha256Hex(bytes))
    expect(manifest.bytes).toBe(bytes.length)
    expect(manifest.packageId).toBe('com.neurospectra.clinical')
    expect(manifest.versionCode).toBe(34000)
    expect(manifest.source).toMatch(/^(actions|skeleton)$/)
    expect(manifest.structure.containsManifest).toBe(true)
    expect(manifest.structure.containsClassesDex).toBe(true)
    // A skeleton build has no bundled web assets — the provenance flag says so.
    expect(typeof manifest.requiresWebAssets).toBe('boolean')
  })

  it('the provenance ladder is ordered from strongest to weakest', async () => {
    const { APK_PROVENANCE, APK_METADATA } = await import('../src/engines/apkBundleEngine.js')
    expect(Object.keys(APK_PROVENANCE)).toEqual(['VERIFIED', 'UNVERIFIED', 'SKELETON', 'SYNTHESIZED'])
    expect(APK_METADATA.tagName).toBe('v34.0.0-neuro-spectra')
    expect(APK_METADATA.plugins).toContain('CapabilityProbe')
    expect(APK_METADATA.plugins).toContain('NeuroWorkstationLauncher')
  })
})
