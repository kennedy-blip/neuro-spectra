/**
 * Build a concise, plain-text clinical summary for the report clipboard action.
 * The full JSON bundle remains available from ClinicalReportModal for exports.
 */
const display = (value, fallback = '—') =>
  value === undefined || value === null || value === '' ? fallback : String(value)

const readable = (value) => display(value).replaceAll('_', ' ')

export function formatClinicalSummary(patient = {}, report = {}, flags = []) {
  const profile = patient ?? {}
  const findings = report ?? {}
  const lines = [
    'NEURO-SPECTRA · Clinical summary',
    `Patient: ${display(profile.name, 'Unnamed patient')} · MRN: ${display(profile.mrn, 'not recorded')}`,
    `Age: ${display(profile.age)} · Clinician: ${display(profile.clinician, 'not recorded')} · Site: ${display(profile.site, 'not recorded')}`,
    '',
    'Key findings:'
  ]

  const pupil = findings.lastPupil
  if (pupil) {
    lines.push(
      `- Pupillometry: OD NPi ${display(pupil.od?.npi)}; OS NPi ${display(pupil.os?.npi)}; anisocoria ${display(pupil.bilateral?.deltaD0)} mm (${readable(pupil.bilateral?.verdict)})`
    )
  }

  const stroke = findings.lastStroke
  if (stroke) {
    lines.push(
      `- Stroke triage: NIHSS ${display(stroke.nihss?.total)} (${readable(stroke.nihss?.category)}); RACE ${display(stroke.race?.score)}; BE-FAST positives ${display(stroke.befast?.positives)}`
    )
  }

  const vestibular = findings.lastVestibular
  if (vestibular) {
    lines.push(
      `- Vestibular/concussion: VOMS ${readable(vestibular.voms?.screen)}; SCAT6 ${display(vestibular.scat6?.total)}/132`
    )
  }

  const migraine = findings.lastMigraine
  if (migraine) {
    lines.push(
      `- Migraine: ${display(migraine.drugSim?.drug?.name, 'drug not recorded')}; 2 h pain freedom ${display(migraine.drugSim?.twoHourPainFreedom)} %`
    )
  }

  const flash = findings.lastFlash
  if (flash) {
    lines.push(`- Flash safety: ${readable(flash.verdict)} at ${display(flash.flashHz)} Hz`)
  }

  if (flags.length) {
    lines.push(...flags.map((flag) => `- ${flag}`))
  } else {
    lines.push('- No acute neurological flag recorded in this session.')
  }

  lines.push('', 'Interpretation support only — not a diagnosis.')
  return lines.join('\n')
}
