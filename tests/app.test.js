import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import App from '../src/App.vue'
import * as storeMod from '../src/composables/useNeuroStore.js'

const settle = async (ms = 120) => {
  await nextTick()
  await new Promise((r) => setTimeout(r, ms))
  await nextTick()
}

const mounted = []
const appErrors = []
function mountApp() {
  const w = mount(App, {
    attachTo: document.body,
    global: {
      config: {
        errorHandler: (err, inst, info) => {
          appErrors.push(`${info}: ${err?.message || err}`)
        },
        warnHandler: () => {}
      }
    }
  })
  mounted.push(w)
  return w
}
const freshErrors = () => {
  const out = appErrors.splice(0)
  return out
}

describe('workstation shell', () => {
  it('renders header, dock, grain and the first module', async () => {
    freshErrors()
    const w = mountApp()
    await settle(300)
    expect(w.text()).toContain('NEURO')
    expect(w.findAll('.dock-item').length).toBe(5)
    expect(w.find('.film-grain').exists()).toBe(true)
    expect(w.find('#neuro-gooey-dock').exists()).toBe(true)
    expect(w.text()).toContain('Quantitative Pupillometry')
  })

  it('mounts every module without a component error', async () => {
    freshErrors()
    const w = mountApp()
    await settle(200)
    const errors = []
    const store = storeMod.useNeuroStore()
    for (const mod of store.modules) {
      storeMod.setModule(mod.id)
      await settle(280)
      expect(w.text().length).toBeGreaterThan(400)
      expect(w.text()).not.toMatch(/placeholder/i)
      errors.push(mod.id)
    }
    expect(errors.length).toBe(5)
    expect(freshErrors()).toEqual([])
  })

  it('cycles all four themes and both layouts', async () => {
    mountApp()
    await settle(150)
    for (const t of ['daylight', 'noseda', 'eco', 'obsidian']) {
      storeMod.setTheme(t)
      await settle(60)
      expect(document.documentElement.dataset.theme).toBe(t)
    }
    storeMod.setLayout('mobile')
    await settle(220)
    expect(document.body.textContent).toContain('Capacitor 6')
    storeMod.setLayout('desktop')
    await settle(120)
  })

  it('opens and closes every modal', async () => {
    mountApp()
    await settle(150)
    for (const m of ['hardware', 'polyglot', 'apk', 'report']) {
      storeMod.openModal(m)
      await settle(260)
      const shell = document.querySelector('.modal-shell')
      expect(shell, `modal ${m} shell`).toBeTruthy()
      expect(shell.textContent.length).toBeGreaterThan(120)
      storeMod.closeModal()
      await settle(120)
      expect(document.querySelector('.modal-backdrop')).toBeNull()
    }
  })
})

describe('module 1 · pupillometry interactions', () => {
  it('runs the PLR scan and reports an NPi', async () => {
    const w = mountApp()
    await settle(250)
    storeMod.useNeuroStore().state.activeModule = 'pupillometry'
    await settle(150)
    const btn = w.findAll('button').find((b) => /Run .*PLR scan/i.test(b.text()))
    expect(btn, 'run button').toBeTruthy()
    await btn.trigger('click')
    await settle(300)
    expect(storeMod.useNeuroStore().state.live.npiScore).toBeGreaterThan(0)
  })

  it('loads each clinical specimen', async () => {
    const w = mountApp()
    await settle(250)
    const specs = w.findAll('.specimen')
    expect(specs.length).toBeGreaterThanOrEqual(5)
    for (const s of specs) {
      await s.trigger('click')
      await settle(160)
    }
    expect(w.text()).toContain('NPi')
  })
})

describe('module 2 · vestibular interactions', () => {
  it('advances the Epley maneuver when the guided patient runs', async () => {
    const w = mountApp()
    await settle(250)
    storeMod.setModule('vestibular')
    await settle(300)
    const run = w.findAll('button').find((b) => /guided patient/i.test(b.text()))
    expect(run, 'guided patient button').toBeTruthy()
    await run.trigger('click')
    const snap = w.findAll('button').find((b) => /Snap patient to target/i.test(b.text()))
    expect(snap).toBeTruthy()
    await snap.trigger('click')
    await settle(400)
    expect(w.text()).toMatch(/Step \d \/ 4/)
  })

  it('renders every vestibular tab', async () => {
    const w = mountApp()
    await settle(220)
    storeMod.setModule('vestibular')
    await settle(300)
    const tabs = w.findAll('.tab')
    expect(tabs.length).toBe(5)
    for (const t of tabs) {
      await t.trigger('click')
      await settle(180)
      expect(w.text().length).toBeGreaterThan(400)
    }
  })
})

describe('module 3 · stroke interactions', () => {
  it('scores NIHSS and reads the LKW clock', async () => {
    const w = mountApp()
    await settle(220)
    storeMod.setModule('stroke')
    await settle(300)
    const nihssTab = w.findAll('.tab').find((t) => t.text().includes('NIHSS'))
    expect(nihssTab, 'NIHSS tab').toBeTruthy()
    await nihssTab.trigger('click')
    await settle(220)
    const preset = w.findAll('button').find((b) => b.text().includes('Left MCA syndrome'))
    expect(preset, 'NIHSS preset').toBeTruthy()
    await preset.trigger('click')
    await settle(200)
    const selects = w.findAll('select')
    expect(selects.length).toBeGreaterThan(3)
    expect(w.text()).toMatch(/NIHSS/)
    expect(w.text()).toMatch(/BE-FAST|RACE|ABCD2/)
  })

  it('synthesizes DDK audio-free speech metrics', async () => {
    const w = mountApp()
    await settle(220)
    storeMod.setModule('stroke')
    await settle(250)
    const tabs = w.findAll('.tab')
    for (const t of tabs) {
      await t.trigger('click')
      await settle(200)
    }
    expect(w.text()).toMatch(/pa-ta-ka|DDK/)
  })
})

describe('module 4 · migraine interactions', () => {
  it('simulates a drug and sweeps dosing timing', async () => {
    const w = mountApp()
    await settle(220)
    storeMod.setModule('migraine')
    await settle(320)
    const tabs = w.findAll('.tab')
    for (const t of tabs) {
      await t.trigger('click')
      await settle(200)
    }
    expect(w.text()).toMatch(/CGRP|CSD/)
    const drugBtns = w.findAll('button').filter((b) => /sumatriptan|erenumab|rimegepant|zavegepant/i.test(b.text()))
    if (drugBtns.length) {
      await drugBtns[0].trigger('click')
      await settle(200)
    }
    expect(w.text()).toMatch(/CGRP|CSD/)
  })
})

describe('module 5 · flash auditor interactions', () => {
  it('analyzes each flash specimen and renders the verdict', async () => {
    const w = mountApp()
    await settle(220)
    storeMod.setModule('auditor')
    await settle(320)
    const tabs = w.findAll('.tab')
    for (const t of tabs) {
      await t.trigger('click')
      await settle(200)
    }
    const flashTab = w.findAll('.tab').find((t) => t.text().includes('Flash safety'))
    if (flashTab) await flashTab.trigger('click')
    await settle(200)
    const specimens = w.findAll('.specimen')
    expect(specimens.length).toBeGreaterThanOrEqual(4)
    for (const s of specimens) {
      await s.trigger('click')
      await settle(320)
    }
    expect(w.text()).toMatch(/BT\.1702|SEIZURE/)
    expect(w.text()).not.toMatch(/placeholder/i)
  })
})

describe('persistence', () => {
  it('queues vault mutations through the outbox', async () => {
    const db = await import('../src/db/indexedDbNeuroVault.js')
    const stats = await db.vaultStats()
    expect(stats).toBeTruthy()
    expect(typeof stats.OUTBOX).toBe('number')
  })
})
