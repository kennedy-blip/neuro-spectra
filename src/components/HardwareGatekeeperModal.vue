<script setup>
/**
 * HardwareGatekeeperModal.vue — sensor permission gatekeeper.
 * Requests camera + timed torch, 200 Hz IMU orientation, unprocessed 48 kHz
 * microphone, haptics and persistent IndexedDB storage. Every capability is
 * individually revocable and every denial falls back to its simulator.
 */
import { computed, ref } from 'vue'
import { useHardwareGatekeeper } from '../composables/useHardwareGatekeeper.js'
import { useNeuroStore, closeModal } from '../composables/useNeuroStore.js'
import { requestPersistentStorage, vaultStats, replayOutbox, pendingCount } from '../db/indexedDbNeuroVault.js'

defineEmits(['close'])
const store = useNeuroStore()
const state = store.state
const hw = useHardwareGatekeeper()
const busy = ref('')
const stats = ref(null)

const rows = computed(() => [
  {
    id: 'camera',
    title: '60 FPS Oculomotor Camera',
    probe: 'getUserMedia · 1280×720 @ 60 fps target',
    detail: state.hardware.camera.detail,
    status: state.hardware.camera.state,
    action: 'requestCamera'
  },
  {
    id: 'torch',
    title: 'Timed LED Torch (200 ms impulse)',
    probe: 'track.applyConstraints({ advanced: [{ torch: true }] })',
    detail: state.hardware.torch.detail,
    status: state.hardware.torch.state,
    action: 'pulseTorch'
  },
  {
    id: 'imu',
    title: '200 Hz IMU Gyroscope & Quaternion',
    probe: 'DeviceMotionEvent / DeviceOrientationEvent',
    detail: state.hardware.imu.detail,
    status: state.hardware.imu.state,
    action: 'requestImu'
  },
  {
    id: 'mic',
    title: 'Unprocessed Bio-Acoustic Microphone',
    probe: 'echoCancellation:false · noiseSuppression:false · autoGainControl:false · 48 kHz',
    detail: state.hardware.mic.detail,
    status: state.hardware.mic.state,
    action: 'requestMicrophone'
  },
  {
    id: 'haptics',
    title: 'Tactile Haptics',
    probe: 'navigator.vibrate',
    detail: state.hardware.haptics.detail,
    status: state.hardware.haptics.state,
    action: 'haptic'
  },
  {
    id: 'storage',
    title: 'Persistent IndexedDB Vault',
    probe: 'navigator.storage.persist()',
    detail: state.hardware.storage.detail,
    status: state.hardware.storage.state,
    action: 'requestStorage'
  },
  {
    id: 'webgl2',
    title: 'WebGL2 Shader Underlay',
    probe: 'canvas.getContext("webgl2")',
    detail: state.hardware.webgl2.detail,
    status: state.hardware.webgl2.state,
    action: 'probeWebgl'
  }
])

async function run(row) {
  busy.value = row.id
  try {
    if (row.action === 'requestCamera') await hw.requestCamera()
    else if (row.action === 'pulseTorch') await hw.pulseTorch(true).then(() => setTimeout(() => hw.pulseTorch(false), 200))
    else if (row.action === 'requestImu') await hw.requestImu()
    else if (row.action === 'requestMicrophone') await hw.requestMicrophone()
    else if (row.action === 'haptic') hw.haptic([30, 40, 30])
    else if (row.action === 'requestStorage') await hw.requestStorage()
    else if (row.action === 'probeWebgl') hw.probeWebgl()
    stats.value = await vaultStats()
  } finally {
    busy.value = ''
  }
}

async function requestEverything() {
  busy.value = 'all'
  await hw.requestAll()
  stats.value = await vaultStats()
  busy.value = ''
}

function releaseEverything() {
  hw.releaseAll()
}

async function refreshStats() {
  stats.value = await vaultStats()
}

async function syncOutbox() {
  const result = await replayOutbox()
  state.vault.pending = await pendingCount()
  stats.value = await vaultStats()
  busy.value = ''
  return result
}

const tone = (s) =>
  s === 'ACTIVE' ? 'chip-ok' : s === 'SIMULATOR ACTIVE' ? 'chip-warn' : s === 'UNAVAILABLE' ? 'chip-crit' : 'chip'
</script>

<template>
  <div class="modal-backdrop" @click.self="$emit('close')">
    <div class="modal-shell" role="dialog" aria-modal="true" aria-label="Hardware permission gatekeeper">
      <div class="modal-head">
        <div>
          <p class="eyebrow">Privileges &amp; hardware</p>
          <h3>Sensor Permission Gatekeeper</h3>
          <p class="tiny dim">
            Every capability is requested individually. Denials immediately fall back to a deterministic
            clinical simulator, so no module can be blocked by a missing sensor.
          </p>
        </div>
        <button class="btn btn-icon" @click="closeModal">✕</button>
      </div>

      <div class="modal-body">
        <table class="data-table">
          <thead>
            <tr><th>Capability</th><th>Status</th><th>Detail</th><th></th></tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.id">
              <td>
                <strong class="small">{{ row.title }}</strong>
                <div class="tiny dim mono">{{ row.probe }}</div>
              </td>
              <td><span class="chip" :class="tone(row.status)"><i class="chip-dot"></i>{{ row.status }}</span></td>
              <td class="tiny dim" style="max-width: 300px">{{ row.detail }}</td>
              <td>
                <button class="btn btn-sm" :disabled="busy === row.id" @click="run(row)">
                  {{ busy === row.id ? '…' : 'Request' }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>

        <div class="divider" style="margin: 12px 0"></div>

        <div class="grid-2">
          <div>
            <p class="eyebrow" style="margin-bottom: 6px">Vault telemetry</p>
            <div v-if="stats" class="grid-2">
              <div v-for="(value, key) in stats" :key="key" class="metric glass-panel">
                <p class="metric-label">{{ key }}</p>
                <p class="metric-value">{{ value }}</p>
              </div>
            </div>
            <p v-else class="tiny dim">Refresh to read the IndexedDB stores.</p>
            <div class="row gap-2 wrap" style="margin-top: 8px">
              <button class="btn btn-sm" @click="refreshStats">Refresh vault</button>
              <button class="btn btn-sm" @click="syncOutbox">Replay outbox</button>
            </div>
          </div>
          <div>
            <p class="eyebrow" style="margin-bottom: 6px">Session controls</p>
            <p class="tiny dim" style="line-height: 1.5">
              Granting camera + torch enables the hardware PLR impulse; without it the calibrated 200 ms
              screen-flash simulator and five clinical specimens remain fully operative. Storage persistence
              protects the offline vault from eviction.
            </p>
            <div class="row gap-2 wrap" style="margin-top: 8px">
              <button class="btn btn-sm btn-primary" :disabled="busy === 'all'" @click="requestEverything">
                {{ busy === 'all' ? 'Requesting…' : 'Request everything' }}
              </button>
              <button class="btn btn-sm" @click="releaseEverything">Release all</button>
            </div>
          </div>
        </div>
      </div>

      <div class="modal-foot">
        <span class="tiny dim">All processing is on-device. Nothing leaves the browser or the APK.</span>
        <button class="btn btn-sm" @click="closeModal">Close</button>
      </div>
    </div>
  </div>
</template>
