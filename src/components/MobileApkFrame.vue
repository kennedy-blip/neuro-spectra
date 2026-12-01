<script setup>
/**
 * MobileApkFrame.vue — interactive phone bezel preview.
 * Renders the live module surface inside a hardware-accurate Android frame with
 * a status bar, notch, live gyro readout and haptic nav strip, so desktop users
 * can validate the native layout without leaving the workstation.
 */
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { useNeuroStore, setModule, openModal } from '../composables/useNeuroStore.js'
import { useHardwareGatekeeper } from '../composables/useHardwareGatekeeper.js'

const store = useNeuroStore()
const state = store.state
const hw = useHardwareGatekeeper()
const clock = ref('')
const battery = ref(86)

let timer = 0
let batteryTimer = 0

const imu = computed(() => hw.hw.imuSample)
const statusChips = computed(() => [
  { id: 'camera', label: 'CAM', state: state.hardware.camera.state },
  { id: 'imu', label: 'IMU', state: state.hardware.imu.state },
  { id: 'mic', label: 'MIC', state: state.hardware.mic.state }
])

function updateClock() {
  const d = new Date()
  clock.value = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

onMounted(() => {
  updateClock()
  timer = window.setInterval(updateClock, 20000)
  batteryTimer = window.setInterval(() => {
    battery.value = Math.max(64, battery.value - (Math.random() > 0.7 ? 1 : 0))
  }, 60000)
})

onBeforeUnmount(() => {
  window.clearInterval(timer)
  window.clearInterval(batteryTimer)
})
</script>

<template>
  <div class="phone-wrap">
    <div class="phone-bezel">
      <div class="phone-notch"></div>
      <div class="phone-screen">
        <div class="phone-statusbar">
          <span>{{ clock }}</span>
          <span class="status-icons">
            <span class="sig" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
            <span class="wifi" aria-hidden="true">◗</span>
            <span class="batt mono">{{ battery }}%</span>
          </span>
        </div>

        <div class="phone-quick">
          <span
            v-for="chip in statusChips"
            :key="chip.id"
            class="chip"
            :class="chip.state === 'ACTIVE' ? 'chip-ok' : chip.state === 'SIMULATOR ACTIVE' ? 'chip-warn' : 'chip'"
            style="font-size: 8px; padding: 1px 5px"
          >
            {{ chip.label }}
          </span>
          <span class="chip chip-info" style="font-size: 8px; padding: 1px 5px">
            γ {{ (imu.gamma ?? 0).toFixed(0) }}° β {{ (imu.beta ?? 0).toFixed(0) }}°
          </span>
          <button
            style="margin-left: auto; font-size: 9px; color: var(--accent-cyan); font-weight: 700"
            @click="openModal('apk')"
          >
            GET APK ⬇
          </button>
        </div>

        <div class="phone-content">
          <slot />
        </div>

        <nav class="phone-nav" aria-label="Mobile module navigation">
          <button
            v-for="mod in store.modules"
            :key="mod.id"
            :data-active="state.activeModule === mod.id"
            :title="mod.full"
            @click="setModule(mod.id)"
          >
            {{ mod.index }}
          </button>
        </nav>

        <div class="phone-gesturebar" aria-hidden="true"></div>
      </div>
    </div>
    <p class="tiny dim bezel-caption">
      Capacitor 6 · {{ state.layout === 'mobile' ? 'APK frame preview' : 'desktop' }} · notch-safe insets ·
      full-sensor bridge
    </p>
  </div>
</template>

<style scoped>
.phone-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  max-height: 100%;
}

.phone-screen {
  position: relative;
}

.phone-statusbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 20px 4px;
  font-size: 10.5px;
  font-weight: 700;
  font-family: var(--font-mono);
  color: var(--text-0);
}

.status-icons {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 9px;
}

.sig {
  display: inline-flex;
  align-items: flex-end;
  gap: 1.5px;
  height: 9px;
}
.sig i {
  width: 2.5px;
  background: var(--text-0);
  border-radius: 1px;
}
.sig i:nth-child(1) { height: 3px; }
.sig i:nth-child(2) { height: 5px; }
.sig i:nth-child(3) { height: 7px; }
.sig i:nth-child(4) { height: 9px; opacity: 0.45; }

.phone-quick {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 12px 5px;
  flex-wrap: wrap;
}

.phone-content {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.phone-nav {
  display: flex;
  justify-content: center;
  gap: 4px;
  padding: 6px 12px 2px;
  border-top: 1px solid color-mix(in srgb, var(--text-0) 8%, transparent);
}
.phone-nav button {
  width: 30px;
  height: 24px;
  border-radius: 8px;
  font-size: 10.5px;
  font-weight: 700;
  font-family: var(--font-mono);
  color: var(--text-2);
  background: color-mix(in srgb, var(--text-0) 6%, transparent);
  transition: color var(--dur-fast), background var(--dur-fast);
}
.phone-nav button[data-active='true'] {
  color: #fff;
  background: linear-gradient(135deg, var(--accent-cyan), var(--accent-violet));
}

.phone-gesturebar {
  width: 104px;
  height: 3.5px;
  margin: 5px auto 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text-0) 34%, transparent);
}

.bezel-caption {
  text-align: center;
  max-width: 330px;
  line-height: 1.4;
}

/* The embedded module must not overflow the screen */
.phone-content :deep(.module-body) {
  padding: 7px 9px 10px;
}
.phone-content :deep(.module-head) {
  padding: 8px 10px;
}
.phone-content :deep(.module-head h2) {
  font-size: 12.5px;
}
.phone-content :deep(.grid-main),
.phone-content :deep(.grid-epley),
.phone-content :deep(.grid-aura) {
  grid-template-columns: minmax(0, 1fr);
}
.phone-content :deep(.grid-2),
.phone-content :deep(.grid-3),
.phone-content :deep(.grid-4) {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
</style>
