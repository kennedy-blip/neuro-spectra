import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import ClinicalReportModal from '../src/components/ClinicalReportModal.vue'
import { useNeuroStore } from '../src/composables/useNeuroStore.js'
import { formatClinicalSummary } from '../src/utils/clinicalSummary.js'

const store = useNeuroStore()
const originalReport = { ...store.state.report }
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const mounted = []

const pupil = {
  od: { npi: 4.5, d0: 4.8, dMin: 2.9, chPercent: 40, tauLatMs: 220, mcv: 5 },
  os: { npi: 4.4, d0: 4.7, dMin: 2.8, chPercent: 41, tauLatMs: 225, mcv: 4.9 },
  bilateral: { deltaD0: 0.1, verdict: 'PHYSIOLOGICAL_ISOCORIA', icpRisk: 'NO_ICP_SIGNAL' }
}

const stroke = {
  nihss: { total: 7, category: 'MODERATE' },
  race: { score: 6, lvoPredicted: true },
  befast: { positives: 2 },
  metrics: {},
  tvsa: {},
  facial: {},
  abcd2: {},
  lkw: {}
}

function mountReport() {
  const wrapper = mount(ClinicalReportModal)
  mounted.push(wrapper)
  return wrapper
}

function setClipboard(value) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value })
}

async function copyButton(wrapper) {
  const button = wrapper.findAll('button').find((item) => item.text() === 'Copy summary')
  expect(button, 'Copy summary button').toBeTruthy()
  await button.trigger('click')
}

afterEach(() => {
  mounted.splice(0).forEach((wrapper) => wrapper.unmount())
  Object.assign(store.state.report, originalReport)
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
})

describe('clinical report summary', () => {
  it('formats patient details, module findings and the clinical disclaimer', () => {
    const summary = formatClinicalSummary(
      { name: 'Ada', mrn: 'MRN-7', age: 42, clinician: 'Dr. Lee', site: 'Meru' },
      {
        lastPupil: pupil,
        lastStroke: stroke,
        lastVestibular: { voms: { screen: 'POSITIVE_VESTIBULAR_OCULAR' }, scat6: { total: 28 } },
        lastMigraine: { drugSim: { drug: { name: 'Sumatriptan' }, twoHourPainFreedom: 62 } },
        lastFlash: { verdict: 'SAFE_CINEMA_SCENE', flashHz: 3 }
      },
      ['NIHSS 7']
    )

    expect(summary).toContain('Patient: Ada · MRN: MRN-7')
    expect(summary).toContain('OD NPi 4.5')
    expect(summary).toContain('NIHSS 7 (MODERATE)')
    expect(summary).toContain('VOMS POSITIVE VESTIBULAR OCULAR')
    expect(summary).toContain('Sumatriptan')
    expect(summary).toContain('SAFE CINEMA SCENE')
    expect(summary).toContain('- NIHSS 7')
    expect(summary).toContain('Interpretation support only — not a diagnosis.')
  })

  it('copies the report summary to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboard({ writeText })
    Object.assign(store.state.report, { lastPupil: pupil, lastStroke: stroke })
    const wrapper = mountReport()
    const inputs = wrapper.findAll('input')
    await inputs[0].setValue('Ada')
    await inputs[1].setValue('MRN-7')

    await copyButton(wrapper)
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    await nextTick()

    expect(writeText.mock.calls[0][0]).toContain('Patient: Ada · MRN: MRN-7')
    expect(writeText.mock.calls[0][0]).toContain('NIHSS 7 (MODERATE)')
    expect(wrapper.text()).toContain('Clinical summary copied to clipboard.')
  })

  it('offers the JSON export fallback when clipboard access is unavailable', async () => {
    setClipboard(undefined)
    Object.assign(store.state.report, { lastPupil: pupil })
    const wrapper = mountReport()

    await copyButton(wrapper)
    await vi.waitFor(() => expect(wrapper.text()).toContain('Clipboard unavailable'))

    expect(wrapper.text()).toContain('use Export JSON instead')
  })
})
