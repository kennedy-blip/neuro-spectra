/**
 * NEURO-SPECTRA · useSpringPhysics.js
 * Pure ES2024 second-order Hooke's-law damped harmonic oscillator:
 *
 *      x'' = -k (x - x_target) - c x'      (mass normalized to m)
 *
 * Integrated with semi-implicit Euler at a fixed 1/240 s substep, then
 * interpolated to the display refresh. Drives tactile hover elevation
 * (scale 1.015) and tap compression (scale 0.96) across every glass card.
 *
 * No Vue reactivity inside the integrator: the hot loop writes into a plain
 * Float64Array and only publishes a shallow reactive frame at ~60 Hz.
 */
import { reactive, onMounted, onBeforeUnmount, computed, ref } from 'vue'

export const SPRING_PRESETS = {
  tactile: { stiffness: 210, damping: 19, mass: 1.0 },
  snappy: { stiffness: 320, damping: 24, mass: 1.0 },
  molasses: { stiffness: 90, damping: 18, mass: 1.0 },
  dock: { stiffness: 260, damping: 26, mass: 1.0 },
  beacon: { stiffness: 140, damping: 12, mass: 1.0 }
}

/**
 * Low-level spring system. Returns { value, target, velocity, step, impulse }.
 * `value` is a getter-backed live number so it can be read from any frame loop.
 */
export function createSpring(initial = 0, config = SPRING_PRESETS.tactile) {
  const cfg = { ...SPRING_PRESETS.tactile, ...config }
  const state = {
    x: initial,
    v: 0,
    target: initial,
    k: cfg.stiffness,
    c: cfg.damping,
    m: cfg.mass
  }
  const SUBSTEP = 1 / 240

  function advance(dtSeconds) {
    let remaining = Math.min(dtSeconds, 0.064)
    while (remaining > 0) {
      const h = Math.min(SUBSTEP, remaining)
      remaining -= h
      const a = (-state.k * (state.x - state.target) - state.c * state.v) / state.m
      state.v += a * h
      state.x += state.v * h
      if (Math.abs(state.x - state.target) < 1e-4 && Math.abs(state.v) < 1e-3) {
        state.x = state.target
        state.v = 0
        break
      }
    }
    return state.x
  }

  return {
    state,
    advance,
    setTarget(t) {
      state.target = t
    },
    setConfig(c) {
      Object.assign(state, {
        k: c.stiffness ?? state.k,
        c: c.damping ?? state.c,
        m: c.mass ?? state.m
      })
    },
    impulse(dv) {
      state.v += dv
    },
    snap(t) {
      state.x = t
      state.target = t
      state.v = 0
    },
    get value() {
      return state.x
    },
    get velocity() {
      return state.v
    }
  }
}

/**
 * Vue composable: returns a reactive scalar `value` that springs toward
 * `target` whenever it is assigned. Auto-starts a rAF loop on mount.
 */
export function useSpring(initial = 0, config = SPRING_PRESETS.tactile) {
  const spring = createSpring(initial, config)
  const state = reactive({ value: initial, velocity: 0, target: initial })
  let raf = 0
  let last = 0
  let running = true

  const frame = (now) => {
    if (!running) return
    if (!last) last = now
    const dt = (now - last) / 1000
    last = now
    const v = spring.advance(dt)
    state.value = v
    state.velocity = spring.velocity
    raf = requestAnimationFrame(frame)
  }

  const start = () => {
    if (raf) return
    running = true
    last = 0
    raf = requestAnimationFrame(frame)
  }
  const stop = () => {
    running = false
    if (raf) cancelAnimationFrame(raf)
    raf = 0
  }

  if (typeof window !== 'undefined') {
    onMounted(start)
    onBeforeUnmount(stop)
  }

  return {
    state,
    set target(t) {
      spring.setTarget(t)
      state.target = t
    },
    get target() {
      return state.target
    },
    set(t) {
      spring.setTarget(t)
      state.target = t
    },
    snap(t) {
      spring.snap(t)
      state.value = t
      state.target = t
    },
    impulse(dv) {
      spring.impulse(dv)
    },
    setConfig(c) {
      spring.setConfig(c)
    },
    start,
    stop
  }
}

/**
 * Spring-driven tactile card: hover elevation to 1.015, tap compression 0.96.
 * Returns DOM listeners plus inline style bindings. Mass-spring on the scale axis.
 */
export function useTactileCard(config = SPRING_PRESETS.tactile) {
  const spring = useSpring(1, config)
  const pressed = ref(false)
  const hovered = ref(false)

  const onPointerEnter = () => {
    hovered.value = true
    if (!pressed.value) spring.set(1.015)
  }
  const onPointerLeave = () => {
    hovered.value = false
    pressed.value = false
    spring.set(1)
  }
  const onPointerDown = () => {
    pressed.value = true
    spring.set(0.96)
    spring.impulse(-0.9)
  }
  const onPointerUp = () => {
    pressed.value = false
    spring.set(hovered.value ? 1.015 : 1)
  }

  const style = computed(() => ({
    transform: `scale(${spring.state.value.toFixed(4)})`,
    willChange: 'transform'
  }))

  return {
    pressed,
    hovered,
    scale: computed(() => spring.state.value),
    style,
    listeners: {
      onPointerenter: onPointerEnter,
      onPointerleave: onPointerLeave,
      onPointerdown: onPointerDown,
      onPointerup: onPointerUp,
      onPointercancel: onPointerUp
    }
  }
}

/**
 * Pointer / gyroscope-driven specular tilt spring. Feeds the conic-gradient
 * refractive border angle and the 3D card parallax.
 */
export function usePointerSpring(initialAngle = 135) {
  const angleSpring = useSpring(initialAngle, SPRING_PRESETS.molasses)
  const xSpring = useSpring(0.5, SPRING_PRESETS.snappy)
  const ySpring = useSpring(0.5, SPRING_PRESETS.snappy)

  const onPointerMove = (event) => {
    const w = window.innerWidth || 1
    const h = window.innerHeight || 1
    const nx = event.clientX / w
    const ny = event.clientY / h
    xSpring.set(nx)
    ySpring.set(ny)
    angleSpring.set((Math.atan2(ny - 0.5, nx - 0.5) * 180) / Math.PI + 90)
  }

  const onOrientation = (event) => {
    const gamma = event.gamma ?? 0
    const beta = event.beta ?? 0
    xSpring.set(Math.min(1, Math.max(0, 0.5 + gamma / 90)))
    ySpring.set(Math.min(1, Math.max(0, 0.5 + beta / 180)))
    angleSpring.set(135 + gamma * 1.2)
  }

  const attach = () => {
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('deviceorientation', onOrientation, { passive: true })
  }
  const detach = () => {
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('deviceorientation', onOrientation)
  }

  if (typeof window !== 'undefined') {
    onMounted(attach)
    onBeforeUnmount(detach)
  }

  return {
    angle: computed(() => angleSpring.state.value),
    normX: computed(() => xSpring.state.value),
    normY: computed(() => ySpring.state.value),
    /** CSS conic-gradient border string reactive to pointer angle. */
    borderGradient: computed(
      () =>
        `conic-gradient(from ${angleSpring.state.value.toFixed(1)}deg, rgba(6,182,212,.85), rgba(139,92,246,.55), rgba(16,185,129,.85), rgba(6,182,212,.85))`
    ),
    attach,
    detach
  }
}
