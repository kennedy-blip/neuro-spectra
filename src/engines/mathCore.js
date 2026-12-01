/**
 * NEURO-SPECTRA · mathCore.js
 * Pure ES2024 numerical substrate shared by every clinical engine.
 * Deterministic (mulberry32), dependency-free, runtime-tested.
 */

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)
export const lerp = (a, b, t) => a + (b - a) * t
export const invLerp = (a, b, v) => (b === a ? 0 : (v - a) / (b - a))
export const mapRange = (v, a, b, c, d) => lerp(c, d, clamp(invLerp(a, b, v), 0, 1))
export const deg = (rad) => (rad * 180) / Math.PI
export const rad = (degrees) => (degrees * Math.PI) / 180
export const sign = (v) => (v < 0 ? -1 : v > 0 ? 1 : 0)
export const round = (v, p = 2) => {
  const f = 10 ** p
  return Math.round(v * f) / f
}
export const fixed = (v, p = 2) => Number.isFinite(v) ? v.toFixed(p) : '—'

/** Deterministic 32-bit PRNG (mulberry32) — identical streams on every device. */
export function mulberry32(seed) {
  let a = seed >>> 0
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Box-Muller normal deviate from a uniform generator. */
export function gaussian(rng, mean = 0, sd = 1) {
  const u1 = Math.max(rng(), 1e-9)
  const u2 = rng()
  return mean + sd * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

export function mean(arr) {
  if (!arr.length) return 0
  let s = 0
  for (const v of arr) s += v
  return s / arr.length
}

export function stdev(arr) {
  if (arr.length < 2) return 0
  const m = mean(arr)
  let s = 0
  for (const v of arr) s += (v - m) ** 2
  return Math.sqrt(s / (arr.length - 1))
}

export function percentile(arr, p) {
  if (!arr.length) return 0
  const sorted = [...arr].sort((a, b) => a - b)
  const idx = clamp((p / 100) * (sorted.length - 1), 0, sorted.length - 1)
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  return lerp(sorted[lo], sorted[hi], idx - lo)
}

export function covariance(a, b) {
  const n = Math.min(a.length, b.length)
  if (n < 2) return 0
  const ma = mean(a.slice(0, n))
  const mb = mean(b.slice(0, n))
  let s = 0
  for (let i = 0; i < n; i++) s += (a[i] - ma) * (b[i] - mb)
  return s / (n - 1)
}

export function variance(a) {
  if (a.length < 2) return 0
  const m = mean(a)
  let s = 0
  for (const v of a) s += (v - m) ** 2
  return s / (a.length - 1)
}

/** Pearson correlation coefficient. */
export function pearson(a, b) {
  const n = Math.min(a.length, b.length)
  if (n < 2) return 0
  const sa = stdev(a.slice(0, n))
  const sb = stdev(b.slice(0, n))
  if (sa === 0 || sb === 0) return 0
  return covariance(a, b) / (sa * sb)
}

/** Ordinary least-squares line fit: returns {m, b, r2}. */
export function linfit(xs, ys) {
  const n = Math.min(xs.length, ys.length)
  if (n < 2) return { m: 0, b: 0, r2: 0 }
  const mx = mean(xs.slice(0, n))
  const my = mean(ys.slice(0, n))
  let sxy = 0
  let sxx = 0
  let syy = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx
    const dy = ys[i] - my
    sxy += dx * dy
    sxx += dx * dx
    syy += dy * dy
  }
  const m = sxx === 0 ? 0 : sxy / sxx
  const b = my - m * mx
  const r2 = sxx === 0 || syy === 0 ? 0 : (sxy * sxy) / (sxx * syy)
  return { m, b, r2 }
}

/**
 * Levenberg-Marquardt style damped Gauss-Newton fit for a 3-parameter
 * exponential decay y = c0 + c1 * exp(-t / tau). Used by the Stark-Usui
 * pupillary servomechanism curve fit.
 */
export function fitExpDecay(ts, ys, guess = { c0: 2.4, c1: 4.2, tau: 0.55 }) {
  let { c0, c1, tau } = guess
  const n = Math.min(ts.length, ys.length)
  if (n < 6) return { c0, c1, tau, sse: Infinity, r2: 0 }
  const model = (t, a0, a1, a2) => a0 + a1 * Math.exp(-t / Math.max(a2, 1e-4))
  let lambda = 0.01
  const sseOf = (a0, a1, a2) => {
    let s = 0
    for (let i = 0; i < n; i++) s += (ys[i] - model(ts[i], a0, a1, a2)) ** 2
    return s
  }
  let sse = sseOf(c0, c1, tau)
  for (let iter = 0; iter < 48; iter++) {
    // Normal equations for J^T J and J^T r
    let j00 = 0, j01 = 0, j02 = 0, j11 = 0, j12 = 0, j22 = 0
    let r0 = 0, r1 = 0, r2 = 0
    for (let i = 0; i < n; i++) {
      const t = ts[i]
      const e = Math.exp(-t / Math.max(tau, 1e-4))
      const res = ys[i] - model(t, c0, c1, tau)
      const d0 = 1
      const d1 = e
      const d2 = (c1 * t * e) / (Math.max(tau, 1e-4) ** 2)
      j00 += d0 * d0
      j01 += d0 * d1
      j02 += d0 * d2
      j11 += d1 * d1
      j12 += d1 * d2
      j22 += d2 * d2
      r0 += d0 * res
      r1 += d1 * res
      r2 += d2 * res
    }
    const a00 = j00 + lambda * j00
    const a11 = j11 + lambda * j11
    const a22 = j22 + lambda * j22
    const det =
      a00 * (a11 * a22 - j12 * j12) -
      j01 * (j01 * a22 - j12 * j02) +
      j02 * (j01 * j12 - a11 * j02)
    if (Math.abs(det) < 1e-12) break
    const dx =
      (r0 * (a11 * a22 - j12 * j12) - j01 * (r1 * a22 - j12 * r2) + j02 * (r1 * j12 - a11 * r2)) / det
    const dy =
      (a00 * (r1 * a22 - j12 * r2) - r0 * (j01 * a22 - j12 * j02) + j02 * (j01 * r2 - r1 * j02)) / det
    const dz =
      (a00 * (a11 * r2 - r1 * j12) - j01 * (j01 * r2 - r1 * j02) + r0 * (j01 * j12 - a11 * j02)) / det
    const n0 = c0 + dx
    const n1 = c1 + dy
    const n2 = clamp(tau + dz, 0.02, 3.0)
    const nSse = sseOf(n0, n1, n2)
    if (nSse < sse) {
      c0 = n0
      c1 = n1
      tau = n2
      sse = nSse
      lambda = Math.max(lambda * 0.35, 1e-6)
    } else {
      lambda = Math.min(lambda * 4.5, 1e6)
      if (lambda > 1e5) break
    }
  }
  const ybar = mean(ys.slice(0, n))
  let sst = 0
  for (let i = 0; i < n; i++) sst += (ys[i] - ybar) ** 2
  return { c0, c1, tau, sse, r2: sst === 0 ? 0 : 1 - sse / sst }
}

/** Third-order Lagrange polynomial interpolation (used by CSD retinotopic maps). */
export function lagrange4(xs, ys, x) {
  const n = Math.min(xs.length, ys.length)
  let out = 0
  for (let i = 0; i < n; i++) {
    let term = ys[i]
    for (let j = 0; j < n; j++) {
      if (i !== j) term *= (x - xs[j]) / (xs[i] - xs[j])
    }
    out += term
  }
  return out
}

/**
 * 4th-order Runge-Kutta integrator for a state vector.
 * dy/dt = f(t, y[]) with y as Float64Array; returns next state.
 */
export function rk4Step(t, y, dt, f) {
  const n = y.length
  const k1 = new Float64Array(n)
  const k2 = new Float64Array(n)
  const k3 = new Float64Array(n)
  const k4 = new Float64Array(n)
  const tmp = new Float64Array(n)
  f(t, y, k1)
  for (let i = 0; i < n; i++) tmp[i] = y[i] + (dt / 2) * k1[i]
  f(t + dt / 2, tmp, k2)
  for (let i = 0; i < n; i++) tmp[i] = y[i] + (dt / 2) * k2[i]
  f(t + dt / 2, tmp, k3)
  for (let i = 0; i < n; i++) tmp[i] = y[i] + dt * k3[i]
  f(t + dt, tmp, k4)
  const next = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    next[i] = y[i] + (dt / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i])
  }
  return next
}

/** Quaternion helpers on plain arrays [w, x, y, z]. */
export const quat = {
  identity: () => [1, 0, 0, 0],
  mul(a, b) {
    const [aw, ax, ay, az] = a
    const [bw, bx, by, bz] = b
    return [
      aw * bw - ax * bx - ay * by - az * bz,
      aw * bx + ax * bw + ay * bz - az * by,
      aw * by - ax * bz + ay * bw + az * bx,
      aw * bz + ax * by - ay * bx + az * bw
    ]
  },
  normalize(q) {
    const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1
    return [q[0] / n, q[1] / n, q[2] / n, q[3] / n]
  },
  /** Intrinsic Z-X'-Y'' Euler (alpha/beta/gamma degrees, W3C DeviceOrientation order). */
  fromEuler(alphaDeg, betaDeg, gammaDeg) {
    const cz = Math.cos(rad(alphaDeg) / 2)
    const sz = Math.sin(rad(alphaDeg) / 2)
    const cx = Math.cos(rad(betaDeg) / 2)
    const sx = Math.sin(rad(betaDeg) / 2)
    const cy = Math.cos(rad(gammaDeg) / 2)
    const sy = Math.sin(rad(gammaDeg) / 2)
    return quat.normalize([
      cz * cx * cy - sz * sx * sy,
      cz * sx * cy - sz * cx * sy,
      cz * cx * sy + sz * sx * cy,
      sz * cx * cy + cz * sx * sy
    ])
  },
  toEuler(q) {
    const [w, x, y, z] = q
    const sinr = 2 * (w * x + y * z)
    const cosr = 1 - 2 * (x * x + y * y)
    const roll = Math.atan2(sinr, cosr)
    const sinp = clamp(2 * (w * y - z * x), -1, 1)
    const pitch = Math.asin(sinp)
    const siny = 2 * (w * z + x * y)
    const cosy = 1 - 2 * (y * y + z * z)
    const yaw = Math.atan2(siny, cosy)
    return { alpha: (deg(yaw) + 360) % 360, beta: deg(pitch), gamma: deg(roll) }
  },
  conjugate: (q) => [q[0], -q[1], -q[2], -q[3]],
  rotateVec(q, v) {
    const p = [0, v[0], v[1], v[2]]
    const r = quat.mul(quat.mul(q, p), quat.conjugate(q))
    return [r[1], r[2], r[3]]
  },
  slerp(a, b, t) {
    let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]
    let bb = b
    if (dot < 0) {
      dot = -dot
      bb = b.map((v) => -v)
    }
    if (dot > 0.9995) {
      return quat.normalize([0, 1, 2, 3].map((i) => lerp(a[i], bb[i], t)))
    }
    const theta = Math.acos(clamp(dot, -1, 1))
    const s = Math.sin(theta)
    const wa = Math.sin((1 - t) * theta) / s
    const wb = Math.sin(t * theta) / s
    return quat.normalize([0, 1, 2, 3].map((i) => a[i] * wa + bb[i] * wb))
  }
}

/** Vector helpers. */
export const vec = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ],
  norm: (a) => Math.hypot(a[0], a[1], a[2]),
  unit(a) {
    const n = vec.norm(a) || 1
    return [a[0] / n, a[1] / n, a[2] / n]
  },
  angleBetween(a, b) {
    const c = vec.dot(vec.unit(a), vec.unit(b))
    return Math.acos(clamp(c, -1, 1))
  }
}

/**
 * Zero-phase-free single-pole IIR high-pass (removes DC drift from camera/IMU).
 * y[n] = a*(y[n-1] + x[n] - x[n-1])
 */
export function highpass(signal, cutoffHz, sampleHz) {
  const rc = 1 / (2 * Math.PI * cutoffHz)
  const dt = 1 / sampleHz
  const a = rc / (rc + dt)
  let prevX = signal[0] ?? 0
  let prevY = 0
  const out = new Array(signal.length)
  for (let i = 0; i < signal.length; i++) {
    const x = signal[i]
    const y = a * (prevY + x - prevX)
    out[i] = y
    prevX = x
    prevY = y
  }
  return out
}

/** First-order low-pass smoothing of a scalar time series. */
export function lowpass(signal, alpha = 0.25) {
  let y = signal[0] ?? 0
  return signal.map((x) => {
    y += alpha * (x - y)
    return y
  })
}

/** Goertzel single-bin magnitude — cheap DTMF/formant probe. */
export function goertzel(samples, sampleRate, targetHz) {
  const n = samples.length
  const k = Math.round((n * targetHz) / sampleRate)
  const omega = (2 * Math.PI * k) / n
  const coeff = 2 * Math.cos(omega)
  let s0 = 0
  let s1 = 0
  let s2 = 0
  for (let i = 0; i < n; i++) {
    s0 = samples[i] + coeff * s1 - s2
    s2 = s1
    s1 = s0
  }
  return Math.sqrt(s1 * s1 + s2 * s2 - coeff * s1 * s2) / n
}

/** In-place iterative radix-2 Cooley-Tukey FFT on Float64Array (real -> complex). */
export function fft(re, im) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wr = Math.cos(ang)
    const wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j]
        const ui = im[i + j]
        const vr = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci
        const vi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr
        re[i + j] = ur + vr
        im[i + j] = ui + vi
        re[i + j + len / 2] = ur - vr
        im[i + j + len / 2] = ui - vi
        const ncr = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = ncr
      }
    }
  }
  return { re, im }
}

/** Hann-windowed magnitude spectrum (bins up to Nyquist). */
export function spectrum(samples, sampleRate) {
  let n = 1
  while (n < samples.length) n <<= 1
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  for (let i = 0; i < samples.length; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (samples.length - 1 || 1))
    re[i] = samples[i] * w
  }
  fft(re, im)
  const bins = n >> 1
  const mag = new Float64Array(bins)
  for (let i = 0; i < bins; i++) mag[i] = Math.hypot(re[i], im[i]) / bins
  return { mag, binHz: sampleRate / n }
}

/**
 * 12-pole Linear Predictive Coding via Levinson-Durbin autocorrelation.
 * Returns LPC coefficients + predicted formant candidates (Hz).
 */
export function lpcFormants(samples, sampleRate, order = 12) {
  const n = samples.length
  if (n < order * 4) return { coefficients: [1], formants: [] }
  // Pre-emphasis + Hamming window
  const pre = new Array(n)
  pre[0] = samples[0]
  for (let i = 1; i < n; i++) pre[i] = samples[i] - 0.97 * samples[i - 1]
  const win = pre.map((v, i) => v * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1))))
  const r = new Array(order + 1).fill(0)
  for (let k = 0; k <= order; k++) {
    let s = 0
    for (let i = k; i < n; i++) s += win[i] * win[i - k]
    r[k] = s
  }
  if (r[0] === 0) return { coefficients: [1], formants: [] }
  let a = [1]
  let err = r[0]
  for (let i = 1; i <= order; i++) {
    let acc = r[i]
    for (let j = 1; j < i; j++) acc -= a[j] * r[i - j]
    const k = acc / err
    const next = new Array(i + 1).fill(0)
    next[0] = 1
    for (let j = 1; j < i; j++) next[j] = a[j] - k * a[i - j]
    next[i] = -k
    a = next
    err *= 1 - k * k
    if (err <= 0) break
  }
  // Root-find via LPC spectrum peak picking (robust without complex polynomial roots)
  const formants = []
  const prevMag = []
  const step = 8
  for (let f = 150; f < Math.min(sampleRate / 2 - 100, 5000); f += step) {
    const w = (2 * Math.PI * f) / sampleRate
    let re = 0
    let im = 0
    for (let j = 0; j < a.length; j++) {
      re += a[j] * Math.cos(-w * j)
      im += a[j] * Math.sin(-w * j)
    }
    prevMag.push({ f, m: 1 / (re * re + im * im + 1e-12) })
  }
  for (let i = 1; i < prevMag.length - 1; i++) {
    const prev = prevMag[i - 1]
    const cur = prevMag[i]
    const next = prevMag[i + 1]
    if (cur.m > prev.m && cur.m > next.m && cur.m > 1e-3) {
      formants.push(round(cur.f, 0))
    }
  }
  return { coefficients: a, formants: formants.slice(0, 5) }
}

/** Sum of a damped sinusoid — used for nystagmus and saccade waveform synthesis. */
export function dampedOscillator(t, amp, freqHz, tau, phase = 0) {
  return amp * Math.exp(-t / Math.max(tau, 1e-6)) * Math.sin(2 * Math.PI * freqHz * t + phase)
}

/** Safe division returning fallback on 0/NaN. */
export function safeDiv(a, b, fallback = 0) {
  return b === 0 || !Number.isFinite(b / a) ? fallback : a / b
}

/** rolling RMS over window. */
export function rms(samples) {
  if (!samples.length) return 0
  let s = 0
  for (const v of samples) s += v * v
  return Math.sqrt(s / samples.length)
}

/** Convert dBFS to linear amplitude and back. */
export const dbToLinear = (db) => 10 ** (db / 20)
export const linearToDb = (lin) => (lin <= 1e-9 ? -120 : 20 * Math.log10(lin))

/** sRGB gamma expansion (WCAG 2.x relative luminance input). */
export function srgbToLinear(c8) {
  const c = c8 / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

/** WCAG relative luminance Y from 8-bit sRGB. */
export function relativeLuminance(r8, g8, b8) {
  return 0.2126 * srgbToLinear(r8) + 0.7152 * srgbToLinear(g8) + 0.0722 * srgbToLinear(b8)
}

/** Michelson contrast. */
export function michelson(lMax, lMin) {
  const s = lMax + lMin
  if (s === 0) return 0
  return (lMax - lMin) / s
}

/** Hysteresis-free debounce helper for flash event detection. */
export function createDebounce(ms) {
  let last = -Infinity
  return (now) => {
    if (now - last >= ms) {
      last = now
      return true
    }
    return false
  }
}
