<script setup>
/**
 * ClinicalReportModal.vue — printable physician summary + JSON clinical export.
 * Aggregates the latest pupillometry, vestibular, stroke, migraine and flash
 * audit results from the store, plus vault counts and outbox depth.
 */
import { ref, computed, onMounted } from 'vue'
import { useNeuroStore, closeModal, toast } from '../composables/useNeuroStore.js'
import { exportClinicalBundle, vaultStats, requestPersistentStorage } from '../db/indexedDbNeuroVault.js'
import { formatClinicalSummary } from '../utils/clinicalSummary.js'

defineEmits(['close'])
const store = useNeuroStore()
const state = store.state
const stats = ref(null)
const bundlePreview = ref('')
const busy = ref(false)
const copyStatus = ref('')

const patient = ref({ name: '', mrn: '', age: '', clinician: '', site: '' })

const report = computed(() => state.report)

const generatedAt = computed(() => new Date().toLocaleString())

const verdict = computed(() => {
  const flags = []
  const p = report.value.lastPupil
  if (p) {
    if (p.bilateral?.verdict === 'PATHOLOGICAL_ANISOCORIA') flags.push(`Anisocoria ${p.bilateral.deltaD0} mm (${p.bilateral.icpRisk})`)
    if (Math.min(p.od.npi, p.os.npi) < 3) flags.push(`NPi ${Math.min(p.od.npi, p.os.npi).toFixed(2)} — abnormal`)
    if (p.od.tauLatMs > 250) flags.push(`PLR latency ${p.od.tauLatMs.toFixed(0)} ms`)
  }
  const s = report.value.lastStroke
  if (s) {
    if (s.race?.lvoPredicted) flags.push('RACE ≥ 5 — large-vessel occlusion pathway')
    if (s.nihss?.total >= 4) flags.push(`NIHSS ${s.nihss.total}`)
    if (s.facial?.diagnosis === 'CENTRAL_FACIAL_PALSY_FOREHEAD_SPARING') flags.push('Forehead-sparing facial palsy')
    if (s.metrics?.rate && s.metrics.rate < 3.6) flags.push(`DDK ${s.metrics.rate} syl/s`)
  }
  const v = report.value.lastVestibular
  if (v) {
    if (v.voms?.screen === 'POSITIVE_VESTIBULAR_OCULAR') flags.push('VOMS positive')
    if (v.vhit?.gain < 0.75) flags.push(`vHIT gain ${v.vhit.gain}`)
    if (v.scat6?.total >= 25) flags.push(`SCAT6 severity ${v.scat6.total}`)
  }
  const m = report.value.lastMigraine
  if (m) {
    if (m.moh?.anyOveruse) flags.push('ICHD-3 medication-overuse criterion met')
    if (m.drugSim?.twoHourPainFreedom < 45) flags.push(`Delayed dosing — ${m.drugSim.twoHourPainFreedom} % pain freedom`)
  }
  const f = report.value.lastFlash
  if (f) {
    if (f.verdict === 'SEIZURE_RISK_VIOLATION') flags.push(`ITU-R BT.1702 violation at ${f.flashHz} Hz`)
  }
  return flags
})

async function buildBundle() {
  busy.value = true
  const bundle = await exportClinicalBundle(patient.value)
  bundlePreview.value = JSON.stringify(bundle, null, 2)
  stats.value = await vaultStats()
  busy.value = false
  return bundle
}

async function exportJson() {
  const bundle = await buildBundle()
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `neuro-spectra-clinical-bundle-${Date.now()}.json`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
  toast('Clinical bundle exported (JSON)', 'ok')
}

async function copySummary() {
  const summary = formatClinicalSummary(patient.value, report.value, verdict.value)
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      throw new Error('Clipboard API unavailable')
    }
    await navigator.clipboard.writeText(summary)
    copyStatus.value = 'Clinical summary copied to clipboard.'
    toast('Clinical summary copied', 'ok')
  } catch {
    copyStatus.value = 'Clipboard unavailable — use Export JSON instead.'
    toast('Clipboard unavailable; use Export JSON', 'warn')
  }
}

async function preview() {
  await buildBundle()
  toast('Bundle preview refreshed', 'info')
}

function printSheet() {
  window.print()
}

onMounted(async () => {
  stats.value = await vaultStats()
  await requestPersistentStorage().catch(() => {})
})
</script>

<template>
  <div class="modal-backdrop" @click.self="$emit('close')">
    <div class="modal-shell" role="dialog" aria-modal="true" aria-label="Clinical report">
      <div class="modal-head">
        <div>
          <p class="eyebrow">Export</p>
          <h3>Clinical Neurology &amp; Concussion/Stroke Triage Report</h3>
          <p class="tiny dim">Generated {{ generatedAt }} · NEURO-SPECTRA v34.0.0-polyglot</p>
        </div>
        <button class="btn btn-icon no-print" @click="closeModal">✕</button>
      </div>

      <div class="modal-body">
        <div class="grid-3 no-print">
          <label class="field"><span class="field-label">Patient</span><input v-model="patient.name" class="input" placeholder="Name" /></label>
          <label class="field"><span class="field-label">MRN</span><input v-model="patient.mrn" class="input" placeholder="Medical record no." /></label>
          <label class="field"><span class="field-label">Age</span><input v-model="patient.age" class="input" placeholder="Years" /></label>
          <label class="field"><span class="field-label">Clinician</span><input v-model="patient.clinician" class="input" placeholder="Provider" /></label>
          <label class="field"><span class="field-label">Site</span><input v-model="patient.site" class="input" placeholder="Sideline / clinic" /></label>
          <label class="field"><span class="field-label">Role tier</span><input :value="store.tier.value.label" class="input" readonly /></label>
        </div>

        <div class="divider" style="margin: 12px 0"></div>

        <div class="print-sheet">
          <h4 class="sheet-title">NEURO-SPECTRA · Physician Summary</h4>
          <p class="tiny dim">
            {{ patient.name || 'Unnamed patient' }} · {{ patient.mrn || 'no MRN' }} · {{ patient.age || '—' }} y ·
            {{ patient.clinician || 'clinician not recorded' }} · {{ patient.site || 'site not recorded' }}
          </p>

          <section v-if="report.lastPupil" class="sheet-section">
            <h5>1 · Quantitative pupillometry</h5>
            <table class="data-table">
              <thead><tr><th>Metric</th><th class="num">OD</th><th class="num">OS</th></tr></thead>
              <tbody>
                <tr><td>NPi (0–5)</td><td class="num">{{ report.lastPupil.od.npi }}</td><td class="num">{{ report.lastPupil.os.npi }}</td></tr>
                <tr><td>D₀ / Dmin (mm)</td><td class="num">{{ report.lastPupil.od.d0 }} / {{ report.lastPupil.od.dMin }}</td><td class="num">{{ report.lastPupil.os.d0 }} / {{ report.lastPupil.os.dMin }}</td></tr>
                <tr><td>CH %</td><td class="num">{{ report.lastPupil.od.chPercent }}</td><td class="num">{{ report.lastPupil.os.chPercent }}</td></tr>
                <tr><td>Latency (ms)</td><td class="num">{{ report.lastPupil.od.tauLatMs }}</td><td class="num">{{ report.lastPupil.os.tauLatMs }}</td></tr>
                <tr><td>MCV (mm/s)</td><td class="num">{{ report.lastPupil.od.mcv }}</td><td class="num">{{ report.lastPupil.os.mcv }}</td></tr>
              </tbody>
            </table>
            <p class="tiny">Anisocoria {{ report.lastPupil.bilateral.deltaD0 }} mm · {{ report.lastPupil.bilateral.verdict.replaceAll('_', ' ') }} · {{ report.lastPupil.bilateral.icpRisk.replaceAll('_', ' ') }}</p>
          </section>

          <section v-if="report.lastStroke" class="sheet-section">
            <h5>2 · Stroke &amp; dysarthria triage</h5>
            <p class="tiny">
              NIHSS {{ report.lastStroke.nihss?.total }} ({{ report.lastStroke.nihss?.category }}) · RACE {{ report.lastStroke.race?.score }}
              · ABCD2 {{ report.lastStroke.abcd2?.total }} · DDK {{ report.lastStroke.metrics?.rate }} syl/s
              · tVSA {{ report.lastStroke.tvsa?.tVSA }} Hz² · FCR {{ report.lastStroke.tvsa?.fcr }}
            </p>
            <p class="tiny">Facial: {{ report.lastStroke.facial?.diagnosis?.replaceAll('_', ' ') }} · BE-FAST positives {{ report.lastStroke.befast?.positives }}</p>
            <p class="tiny">LKW clock: {{ report.lastStroke.lkw?.elapsedMin }} min elapsed · tPA remaining {{ report.lastStroke.lkw?.tpaRemainingMin }} min</p>
          </section>

          <section v-if="report.lastVestibular" class="sheet-section">
            <h5>3 · Vestibular / concussion</h5>
            <p class="tiny">
              Maneuver {{ report.lastVestibular.epley?.maneuver }} · step {{ report.lastVestibular.epley?.stepIndex + 1 }}
              · φ {{ report.lastVestibular.epley?.phi }}° · VOMS {{ report.lastVestibular.voms?.screen?.replaceAll('_', ' ') }}
              · SCAT6 {{ report.lastVestibular.scat6?.total }}/132 · Maddocks {{ report.lastVestibular.maddocks?.score }}/5
              · vHIT gain {{ report.lastVestibular.vhit?.gain }}
            </p>
          </section>

          <section v-if="report.lastMigraine" class="sheet-section">
            <h5>4 · Migraine CSD &amp; CGRP</h5>
            <p class="tiny">
              Aura {{ report.lastMigraine.aura?.auraDurationMin }} min · vCSD {{ report.lastMigraine.aura?.vCsd }} mm/min
              · drug {{ report.lastMigraine.drugSim?.drug?.name }} · delay {{ report.lastMigraine.drugSim?.doseDelayMin }} min
              · 2 h pain freedom {{ report.lastMigraine.drugSim?.twoHourPainFreedom }} % · MOH overuse {{ report.lastMigraine.moh?.anyOveruse }}
            </p>
          </section>

          <section v-if="report.lastFlash" class="sheet-section">
            <h5>5 · Photosensitive epilepsy screen</h5>
            <p class="tiny">
              {{ report.lastFlash.verdict?.replaceAll('_', ' ') }} · {{ report.lastFlash.flashHz }} Hz · ΔL
              {{ report.lastFlash.deltaL }} cd/m² · violations {{ report.lastFlash.violations?.length }}
            </p>
          </section>

          <section class="sheet-section">
            <h5>Flagged findings</h5>
            <ul class="tiny">
              <li v-for="f in verdict" :key="f">{{ f }}</li>
              <li v-if="!verdict.length">No acute neurological flag recorded in this session.</li>
            </ul>
          </section>

          <section class="sheet-section">
            <h5>Vault integrity</h5>
            <p class="tiny mono">
              pupillometry {{ stats?.PUPILLOMETRY ?? 0 }} · vestibular {{ stats?.VESTIBULAR ?? 0 }} ·
              stroke {{ stats?.STROKE ?? 0 }} · migraine {{ stats?.MIGRAINE ?? 0 }} ·
              outbox {{ stats?.OUTBOX ?? 0 }} · meta {{ stats?.META ?? 0 }}
            </p>
          </section>

          <p class="tiny dim" style="margin-top: 10px">
            Interpretation support only — not a diagnosis. Correlate with clinical examination, imaging and
            laboratory data before any treatment decision.
          </p>
        </div>

        <details v-if="bundlePreview" class="no-print" style="margin-top: 10px">
          <summary class="eyebrow" style="cursor: pointer">JSON bundle preview</summary>
          <pre class="bundle mono">{{ bundlePreview }}</pre>
        </details>
        <p v-if="copyStatus" class="tiny no-print" role="status">{{ copyStatus }}</p>
      </div>

      <div class="modal-foot no-print">
        <button class="btn btn-sm" :disabled="busy" @click="preview">{{ busy ? 'Building…' : 'Preview JSON bundle' }}</button>
        <div class="row gap-2">
          <button class="btn btn-sm" @click="copySummary">Copy summary</button>
          <button class="btn btn-sm" :disabled="busy" @click="exportJson">Export JSON</button>
          <button class="btn btn-sm btn-primary" @click="printSheet">Print physician sheet</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.print-sheet {
  padding: 14px;
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--bg-0) 42%, transparent);
  border: 1px solid color-mix(in srgb, var(--text-0) 8%, transparent);
}
.sheet-title { font-size: 13.5px; letter-spacing: 0.05em; margin-bottom: 3px; }
.sheet-section { margin-top: 11px; }
.sheet-section h5 {
  font-size: 11.5px;
  font-weight: 650;
  letter-spacing: 0.03em;
  margin-bottom: 4px;
  color: var(--accent-cyan);
}
.bundle {
  font-size: 9.5px;
  max-height: 240px;
  overflow: auto;
  padding: 8px;
  border-radius: var(--r-xs);
  background: color-mix(in srgb, var(--bg-0) 62%, transparent);
  border: 1px solid color-mix(in srgb, var(--text-0) 8%, transparent);
  white-space: pre-wrap;
}

@media print {
  .modal-shell { max-height: none; box-shadow: none; }
  .modal-body { overflow: visible; }
  .print-sheet { border: none; padding: 0; background: #fff; }
}
</style>
