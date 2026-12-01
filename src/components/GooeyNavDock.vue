<script setup>
/**
 * GooeyNavDock.vue — floating metaball navigation dock.
 * The active pill is a spring-driven element inside an SVG gooey filter
 * (`#neuro-gooey-dock`), so it morphs like liquid mercury between modules.
 */
import { ref, onMounted, onBeforeUnmount, computed, watch, nextTick } from 'vue'
import { useNeuroStore, setModule } from '../composables/useNeuroStore.js'
import { createSpring, SPRING_PRESETS } from '../composables/useSpringPhysics.js'

const store = useNeuroStore()
const state = store.state
const dockRef = ref(null)
const itemRefs = ref([])
const pill = ref({ left: 0, width: 0, opacity: 0 })
const springLeft = createSpring(0, SPRING_PRESETS.dock)
const springWidth = createSpring(0, SPRING_PRESETS.dock)
let raf = 0
let running = true

const icons = {
  eye: 'M12 5c5.5 0 9.6 4.2 11 7-1.4 2.8-5.5 7-11 7S2.4 14.8 1 12c1.4-2.8 5.5-7 11-7Zm0 3.2A3.8 3.8 0 1 0 15.8 12 3.8 3.8 0 0 0 12 8.2Z',
  gyro: 'M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm0 3a7 7 0 0 1 6.7 5H14a2.4 2.4 0 0 0-4 0H5.3A7 7 0 0 1 12 5Zm0 14a7 7 0 0 1-6.7-5H10a2.4 2.4 0 0 0 4 0h4.7A7 7 0 0 1 12 19Z',
  pulse: 'M2 12h4l2-6 3 12 2.5-8 2 4H22v2h-6.9l-1.4-2.8L11 21 8 9.5 7.2 14H2Z',
  aura: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 3.4a6.6 6.6 0 1 1 0 13.2 6.6 6.6 0 0 1 0-13.2Zm0 2.6a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
  shield: 'M12 2 4 5v6.5C4 16.6 7.4 21 12 22c4.6-1 8-5.4 8-10.5V5Zm-1.2 13-3.4-3.4 1.5-1.5 1.9 1.9 4.6-4.6 1.5 1.5Z'
}

const activeIndex = computed(() => store.modules.findIndex((m) => m.id === state.activeModule))

function measure() {
  const el = itemRefs.value[activeIndex.value]
  const dock = dockRef.value
  if (!el || !dock) return
  const elRect = el.getBoundingClientRect()
  const dockRect = dock.getBoundingClientRect()
  pill.value = {
    left: elRect.left - dockRect.left,
    width: elRect.width,
    opacity: 1
  }
  springLeft.setTarget(pill.value.left)
  springWidth.setTarget(pill.value.width)
}

function frame() {
  if (!running) return
  springLeft.advance(1 / 60)
  springWidth.advance(1 / 60)
  if (pill.value.opacity) {
    pill.value.left = springLeft.value
    pill.value.width = springWidth.value
  }
  raf = requestAnimationFrame(frame)
}

function onResize() {
  springLeft.snap(springLeft.value)
  measure()
}

watch(
  () => state.activeModule,
  async () => {
    await nextTick()
    measure()
  }
)

onMounted(async () => {
  await nextTick()
  measure()
  springLeft.snap(pill.value.left)
  springWidth.snap(pill.value.width)
  raf = requestAnimationFrame(frame)
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  running = false
  cancelAnimationFrame(raf)
  window.removeEventListener('resize', onResize)
})
</script>

<template>
  <nav ref="dockRef" class="gooey-dock" aria-label="Clinical modules">
    <span
      class="dock-pill"
      :style="{ left: `${pill.left}px`, width: `${pill.width}px`, opacity: pill.opacity }"
      aria-hidden="true"
    ></span>
    <button
      v-for="(mod, index) in store.modules"
      :key="mod.id"
      ref="itemRefs"
      class="dock-item"
      :data-active="state.activeModule === mod.id"
      :aria-current="state.activeModule === mod.id ? 'page' : undefined"
      :title="mod.full"
      @click="setModule(mod.id)"
    >
      <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
        <path :d="icons[mod.icon]" fill="currentColor" />
      </svg>
      <span class="dock-label">{{ mod.label }}</span>
      <span class="dock-index">{{ mod.index }}</span>
    </button>
  </nav>
</template>

<style scoped>
.dock-item {
  position: relative;
}

.dock-index {
  font-family: var(--font-mono);
  font-size: 8.5px;
  opacity: 0.5;
  align-self: flex-start;
  margin-top: 1px;
}

.dock-item[data-active='true'] .dock-index {
  opacity: 0.8;
}

@media (max-width: 640px) {
  .dock-item {
    padding: 9px 12px;
  }
}
</style>
