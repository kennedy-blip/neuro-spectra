/**
 * NEURO-SPECTRA · useHardwareGatekeeper.js
 * Requests and tracks every privileged browser capability used by the clinical
 * modules: camera + torch, DeviceMotion/DeviceOrientation IMU, unprocessed
 * 48 kHz microphone, haptics and persistent IndexedDB storage.
 *
 * Every request is individually revocable and every failure degrades to a
 * simulator so the workstation remains fully operable on a desktop browser.
 */
import { reactive, computed, onBeforeUnmount } from 'vue'
import { setHardware, toast } from './useNeuroStore.js'
import { requestPersistentStorage } from '../db/indexedDbNeuroVault.js'
import { detectWebGL2 } from '../engines/glslRuntime.js'

const hw = reactive({
  cameraStream: null,
  torchSupported: false,
  torchConstraint: null,
  imuHandler: null,
  imuHz: 0,
  micStream: null,
  lastError: null,
  imuSample: { alpha: 0, beta: 0, gamma: 0, rate: 0, samples: 0 }
})

let imuCount = 0
let imuLastReset = performance.now()

export function useHardwareGatekeeper() {
  /** Ask for camera + attempt the timed-torch capability probe. */
  async function requestCamera({ facingMode = 'user', targetFps = 60 } = {}) {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('getUserMedia unsupported in this browser')
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode,
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: targetFps, min: 30 }
        },
        audio: false
      })
      hw.cameraStream = stream
      const track = stream.getVideoTracks()[0]
      const caps = track.getCapabilities?.() ?? {}
      hw.torchSupported = !!caps.torch
      const settings = track.getSettings?.() ?? {}
      setHardware('camera', {
        state: 'ACTIVE',
        detail: `${track.label || 'camera'} · ${settings.width ?? '?'}×${settings.height ?? '?'} @ ${Math.round(settings.frameRate ?? 0)} fps`,
        stream: true,
        label: track.label
      })
      setHardware('torch', {
        state: hw.torchSupported ? 'ACTIVE' : 'SIMULATOR ACTIVE',
        detail: hw.torchSupported
          ? 'Track torch capability exposed — timed 200 ms impulse available'
          : 'No torch capability in this track — using calibrated screen-flash fallback',
        active: false,
        supported: hw.torchSupported
      })
      toast(
        hw.torchSupported ? 'Camera + torch acquired' : 'Camera acquired (torch simulated)',
        'hardware'
      )
      return stream
    } catch (err) {
      hw.lastError = err.message
      setHardware('camera', { state: 'SIMULATOR ACTIVE', detail: `${err.message} — clinical simulator engaged`, stream: false })
      setHardware('torch', { state: 'SIMULATOR ACTIVE', detail: 'Simulated 200 ms torch impulse', active: false })
      toast(`Camera unavailable: ${err.message}`, 'warn')
      return null
    }
  }

  /** Pulse the hardware torch through track.applyConstraints. */
  async function pulseTorch(on, intensity = 1.0) {
    const track = hw.cameraStream?.getVideoTracks?.()[0]
    if (!track || !hw.torchSupported) {
      setHardware('torch', { active: !!on })
      return false
    }
    try {
      await track.applyConstraints({ advanced: [{ torch: !!on, ...(on ? { torchStrength: intensity } : {}) }] })
      hw.torchConstraint = !!on
      setHardware('torch', { active: !!on, lastPulseAt: Date.now() })
      return true
    } catch (err) {
      hw.lastError = err.message
      setHardware('torch', { state: 'SIMULATOR ACTIVE', detail: 'Torch constraint rejected — screen-flash fallback' })
      return false
    }
  }

  /** iOS 13+ requires an explicit user gesture for motion sensors. */
  async function requestImu() {
    try {
      if (typeof DeviceMotionEvent === 'undefined' && typeof DeviceOrientationEvent === 'undefined') {
        throw new Error('Device motion/orientation unsupported on this device')
      }
      let granted = true
      if (typeof DeviceMotionEvent?.requestPermission === 'function') {
        const res = await DeviceMotionEvent.requestPermission()
        granted = res === 'granted'
      }
      if (typeof DeviceOrientationEvent?.requestPermission === 'function') {
        const res2 = await DeviceOrientationEvent.requestPermission()
        granted = granted && res2 === 'granted'
      }
      if (!granted) throw new Error('Motion permission denied')

      if (!hw.imuHandler) {
        imuCount = 0
        imuLastReset = performance.now()
        hw.imuHandler = (event) => {
          const alpha = event.alpha ?? event.webkitCompassHeading ?? 0
          const beta = event.beta ?? 0
          const gamma = event.gamma ?? 0
          hw.imuSample.alpha = alpha
          hw.imuSample.beta = beta
          hw.imuSample.gamma = gamma
          const now = performance.now()
          imuCount += 1
          if (now - imuLastReset >= 1000) {
            hw.imuHz = Math.round((imuCount * 1000) / (now - imuLastReset))
            imuCount = 0
            imuLastReset = now
            hw.imuSample.rate = hw.imuHz
            setHardware('imu', {
              state: 'ACTIVE',
              detail: `DeviceOrientation streaming at ${hw.imuHz} Hz (target 200 Hz native)`,
              hz: hw.imuHz
            })
          }
          hw.imuSample.samples += 1
        }
        window.addEventListener('deviceorientation', hw.imuHandler, { passive: true })
      }
      setHardware('imu', { state: 'ACTIVE', detail: 'DeviceOrientation active', hz: hw.imuHz || 60 })
      toast('IMU orientation stream active', 'hardware')
      return true
    } catch (err) {
      hw.lastError = err.message
      setHardware('imu', {
        state: 'SIMULATOR ACTIVE',
        detail: `${err.message} — 200 Hz synthetic head-trace engaged`,
        hz: 200,
        simulated: true
      })
      toast(`IMU unavailable: ${err.message}`, 'warn')
      return false
    }
  }

  /** Unprocessed 48 kHz microphone for /pa-ta-ka/ analysis. */
  async function requestMicrophone() {
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('getUserMedia unsupported')
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
          sampleRate: 48000
        },
        video: false
      })
      hw.micStream = stream
      const track = stream.getAudioTracks()[0]
      const settings = track.getSettings?.() ?? {}
      setHardware('mic', {
        state: 'ACTIVE',
        detail: `UNPROCESSED PCM · ${Math.round(settings.sampleRate ?? 48000)} Hz · echo/NR/AGC disabled`,
        stream: true
      })
      toast('Unprocessed microphone streaming', 'hardware')
      return stream
    } catch (err) {
      hw.lastError = err.message
      setHardware('mic', {
        state: 'SIMULATOR ACTIVE',
        detail: `${err.message} — synthetic /pa-ta-ka/ generator engaged`,
        stream: false
      })
      toast(`Microphone unavailable: ${err.message}`, 'warn')
      return null
    }
  }

  function haptic(pattern = [30]) {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(pattern)
      setHardware('haptics', { state: 'ACTIVE', detail: 'navigator.vibrate pattern dispatched' })
      return true
    }
    setHardware('haptics', { state: 'UNAVAILABLE', detail: 'navigator.vibrate is absent on this platform' })
    return false
  }

  async function requestStorage() {
    const res = await requestPersistentStorage()
    setHardware('storage', {
      state: res.persisted ? 'ACTIVE' : 'RESTRICTED',
      detail: res.persisted
        ? `Persistent vault granted · ${(res.usage / 1048576).toFixed(1)} MB of ${(res.quota / 1048576).toFixed(0)} MB used`
        : 'Storage is best-effort (evictable) — export your report regularly',
      persisted: res.persisted,
      quota: res.quota,
      usage: res.usage
    })
    return res
  }

  function probeWebgl() {
    const res = detectWebGL2()
    setHardware('webgl2', {
      state: res.supported ? 'ACTIVE' : 'RESTRICTED',
      detail: res.supported ? `WebGL2 · ${res.renderer}` : 'WebGL2 unavailable — Eco-Glass matte mode',
      renderer: res.renderer
    })
    return res
  }

  async function requestAll() {
    probeWebgl()
    await Promise.allSettled([requestCamera(), requestImu(), requestMicrophone()])
    await requestStorage()
    haptic([20, 40, 20])
  }

  function releaseAll() {
    hw.cameraStream?.getTracks?.().forEach((t) => t.stop())
    hw.micStream?.getTracks?.().forEach((t) => t.stop())
    if (hw.imuHandler) {
      window.removeEventListener('deviceorientation', hw.imuHandler)
      hw.imuHandler = null
    }
    hw.cameraStream = null
    hw.micStream = null
    setHardware('camera', { state: 'RESTRICTED', detail: 'Released by user', stream: false })
    setHardware('mic', { state: 'RESTRICTED', detail: 'Released by user', stream: false })
    setHardware('imu', { state: 'RESTRICTED', detail: 'Listener removed', hz: 0 })
    toast('All hardware released', 'hardware')
  }

  const summary = computed(() => {
    const camera = hw.cameraStream ? 'ACTIVE' : 'RESTRICTED'
    return {
      camera,
      torch: hw.torchSupported ? 'ACTIVE' : 'SIMULATOR ACTIVE',
      imu: hw.imuHandler ? 'ACTIVE' : 'SIMULATOR ACTIVE',
      mic: hw.micStream ? 'ACTIVE' : 'SIMULATOR ACTIVE',
      imuHz: hw.imuHz,
      torchSupported: hw.torchSupported
    }
  })

  onBeforeUnmount(() => {
    if (hw.imuHandler) window.removeEventListener('deviceorientation', hw.imuHandler)
  })

  return {
    hw,
    summary,
    requestCamera,
    requestImu,
    requestMicrophone,
    requestStorage,
    requestAll,
    releaseAll,
    pulseTorch,
    haptic,
    probeWebgl,
    stream: computed(() => hw.cameraStream),
    camLive: computed(() => !!hw.cameraStream)
  }
}
