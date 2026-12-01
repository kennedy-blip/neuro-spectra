import { vi } from 'vitest'

// Canvas 2D + WebGL stubs (jsdom has no rendering backend)
const noop = () => {}
HTMLCanvasElement.prototype.getContext = function (type) {
  if (type === '2d') {
    const state = {
      canvas: this,
      measureText: () => ({ width: 12 }),
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      getImageData: () => ({ data: new Uint8ClampedArray(4 * 64 * 48), width: 64, height: 48 })
    }
    return new Proxy(state, {
      get: (t, p) => (p in t ? t[p] : noop),
      set: (t, p, v) => {
        t[p] = v
        return true
      }
    })
  }
  return null
}
HTMLCanvasElement.prototype.getBoundingClientRect = function () {
  return { width: 420, height: 200, left: 0, top: 0, right: 420, bottom: 200, x: 0, y: 0, toJSON() {} }
}
HTMLMediaElement.prototype.play = () => Promise.resolve()
HTMLMediaElement.prototype.pause = noop
window.matchMedia = () => ({ matches: false, addEventListener: noop, removeEventListener: noop })
window.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
if (!navigator.mediaDevices) {
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn().mockRejectedValue(new Error('no camera')) }, configurable: true })
}
if (!window.storage) {
  Object.defineProperty(navigator, 'storage', {
    value: { persist: () => Promise.resolve(false), estimate: () => Promise.resolve({ quota: 1e9, usage: 1e6 }) },
    configurable: true
  })
}
window.URL.createObjectURL = () => 'blob:test'
window.URL.revokeObjectURL = noop
window.print = noop
