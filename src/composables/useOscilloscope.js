/**
 * NEURO-SPECTRA · useOscilloscope.js
 * Canvas2D clinical charting primitives shared by the five modules:
 * time-series traces with auto-scaling, banded reference ranges, cursor
 * crosshairs, scatter triangles, heat spectrograms and 3D wireframes.
 *
 * All drawing is DPR-aware and reads theme colours from CSS custom properties,
 * so the charts re-skin instantly across the four themes.
 */

export function themeColors() {
  if (typeof window === 'undefined') {
    return { text: '#a9bcd6', dim: '#6d819c', cyan: '#06b6d4', violet: '#8b5cf6', emerald: '#10b981', amber: '#f59e0b', crimson: '#ef4444', grid: 'rgba(120,170,220,0.10)', bg: '#060b16' }
  }
  const css = getComputedStyle(document.documentElement)
  const get = (name, fallback) => css.getPropertyValue(name).trim() || fallback
  return {
    text: get('--text-0', '#eaf2ff'),
    dim: get('--text-2', '#6d819c'),
    muted: get('--text-1', '#a9bcd6'),
    cyan: get('--accent-cyan', '#06b6d4'),
    violet: get('--accent-violet', '#8b5cf6'),
    emerald: get('--accent-emerald', '#10b981'),
    amber: get('--accent-amber', '#f59e0b'),
    crimson: get('--accent-crimson', '#ef4444'),
    grid: get('--grid-line', 'rgba(120,170,220,0.10)'),
    bg: get('--bg-0', '#060b16')
  }
}

export function prepareCanvas(canvas, heightCss) {
  if (!canvas) return null
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const rect = canvas.getBoundingClientRect()
  const w = Math.max(1, Math.round((rect.width || 320) * dpr))
  const h = Math.max(1, Math.round((heightCss || rect.height || 160) * dpr))
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  const ctx = canvas.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w / dpr, h / dpr)
  return { ctx, w: w / dpr, h: h / dpr, dpr }
}

export function drawGrid(ctx, w, h, pad, colors, divisions = 4) {
  ctx.save()
  ctx.strokeStyle = colors.grid
  ctx.lineWidth = 1
  ctx.font = `9px ui-monospace, monospace`
  ctx.fillStyle = colors.dim
  for (let i = 0; i <= divisions; i++) {
    const y = pad.t + ((h - pad.t - pad.b) * i) / divisions
    ctx.beginPath()
    ctx.moveTo(pad.l, y)
    ctx.lineTo(w - pad.r, y)
    ctx.stroke()
  }
  for (let i = 0; i <= divisions; i++) {
    const x = pad.l + ((w - pad.l - pad.r) * i) / divisions
    ctx.beginPath()
    ctx.moveTo(x, pad.t)
    ctx.lineTo(x, h - pad.b)
    ctx.stroke()
  }
  ctx.restore()
}

/**
 * Plot a multi-series time chart.
 * series: [{ points: [{x,y}], color, width, dash, fill }]
 */
export function drawSeries(ctx, w, h, series, options = {}) {
  const {
    pad = { l: 34, r: 10, t: 10, b: 20 },
    xDomain = null,
    yDomain = null,
    colors = themeColors(),
    grid = true,
    divisions = 4,
    yLabel = '',
    xLabel = '',
    bands = [],
    cursor = null,
    markers = []
  } = options
  if (grid) drawGrid(ctx, w, h, pad, colors, divisions)
  const plotW = w - pad.l - pad.r
  const plotH = h - pad.t - pad.b
  if (plotW <= 4 || plotH <= 4) return { mapX: () => 0, mapY: () => 0 }

  let x0 = xDomain?.[0]
  let x1 = xDomain?.[1]
  let y0 = yDomain?.[0]
  let y1 = yDomain?.[1]
  if (x0 === null || x0 === undefined) {
    x0 = Infinity
    x1 = -Infinity
    for (const s of series) for (const p of s.points) {
      if (p.x < x0) x0 = p.x
      if (p.x > x1) x1 = p.x
    }
    if (!Number.isFinite(x0)) {
      x0 = 0
      x1 = 1
    }
  }
  if (y0 === null || y0 === undefined) {
    y0 = Infinity
    y1 = -Infinity
    for (const s of series) for (const p of s.points) {
      if (p.y < y0) y0 = p.y
      if (p.y > y1) y1 = p.y
    }
    if (!Number.isFinite(y0)) {
      y0 = 0
      y1 = 1
    }
    const span = Math.max(y1 - y0, 1e-6)
    y0 -= span * 0.1
    y1 += span * 0.1
  }
  if (x1 === x0) x1 = x0 + 1
  if (y1 === y0) y1 = y0 + 1

  const mapX = (x) => pad.l + ((x - x0) / (x1 - x0)) * plotW
  const mapY = (y) => pad.t + plotH - ((y - y0) / (y1 - y0)) * plotH

  // Reference bands
  for (const band of bands) {
    ctx.save()
    ctx.fillStyle = band.color
    ctx.globalAlpha = band.opacity ?? 0.1
    ctx.fillRect(pad.l, mapY(band.to), plotW, Math.max(1, mapY(band.from) - mapY(band.to)))
    ctx.restore()
    if (band.label) {
      ctx.save()
      ctx.fillStyle = band.textColor ?? colors.dim
      ctx.font = '8.5px ui-monospace, monospace'
      ctx.fillText(band.label, pad.l + 4, mapY(band.to) + 9)
      ctx.restore()
    }
  }

  // Series
  ctx.save()
  ctx.beginPath()
  ctx.rect(pad.l, pad.t, plotW, plotH)
  ctx.clip()
  for (const s of series) {
    if (!s.points.length) continue
    if (s.fill) {
      ctx.beginPath()
      ctx.moveTo(mapX(s.points[0].x), mapY(y0))
      for (const p of s.points) ctx.lineTo(mapX(p.x), mapY(p.y))
      ctx.lineTo(mapX(s.points[s.points.length - 1].x), mapY(y0))
      ctx.closePath()
      const grad = ctx.createLinearGradient(0, pad.t, 0, pad.t + plotH)
      grad.addColorStop(0, s.color)
      grad.addColorStop(1, 'transparent')
      ctx.globalAlpha = 0.18
      ctx.fillStyle = grad
      ctx.fill()
      ctx.globalAlpha = 1
    }
    ctx.beginPath()
    s.points.forEach((p, i) => {
      const px = mapX(p.x)
      const py = mapY(p.y)
      if (i === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    })
    ctx.strokeStyle = s.color
    ctx.lineWidth = s.width ?? 1.6
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    if (s.dash) ctx.setLineDash(s.dash)
    else ctx.setLineDash([])
    if (s.glow) {
      ctx.shadowColor = s.color
      ctx.shadowBlur = 7
    }
    ctx.stroke()
    ctx.shadowBlur = 0
  }
  ctx.restore()

  // Markers (flash onset, nadir, threshold crossings)
  for (const m of markers) {
    const mx = mapX(m.x)
    ctx.save()
    ctx.strokeStyle = m.color ?? colors.amber
    ctx.setLineDash(m.dash ?? [3, 3])
    ctx.lineWidth = 1
    ctx.beginPath()
    if (m.vertical) {
      ctx.moveTo(mx, pad.t)
      ctx.lineTo(mx, pad.t + plotH)
    }
    if (m.horizontal) {
      const my = mapY(m.horizontal)
      ctx.moveTo(pad.l, my)
      ctx.lineTo(pad.l + plotW, my)
    }
    ctx.stroke()
    if (m.label) {
      ctx.setLineDash([])
      ctx.fillStyle = m.color ?? colors.amber
      ctx.font = '8.5px ui-monospace, monospace'
      const tx = Math.min(Math.max(mx + 3, pad.l + 2), w - pad.r - 42)
      ctx.fillText(m.label, m.vertical ? tx : pad.l + 4, m.vertical ? pad.t + 9 : mapY(m.horizontal) - 4)
    }
    ctx.restore()
  }

  // Cursor crosshair with dual readout
  if (cursor) {
    const cx = mapX(cursor.x)
    ctx.save()
    ctx.strokeStyle = colors.cyan
    ctx.globalAlpha = 0.65
    ctx.setLineDash([2, 3])
    ctx.beginPath()
    ctx.moveTo(cx, pad.t)
    ctx.lineTo(cx, pad.t + plotH)
    ctx.stroke()
    ctx.setLineDash([])
    for (const c of cursor.points ?? []) {
      ctx.globalAlpha = 1
      ctx.fillStyle = c.color ?? colors.cyan
      ctx.beginPath()
      ctx.arc(cx, mapY(c.y), 2.6, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 0.9
    ctx.fillStyle = colors.text
    ctx.font = '9px ui-monospace, monospace'
    const label = cursor.label ?? ''
    if (label) {
      const tw = ctx.measureText(label).width
      const bx = Math.min(Math.max(cx - tw / 2 - 4, pad.l), w - pad.r - tw - 8)
      ctx.fillRect(bx, pad.t + 1, tw + 8, 13)
      ctx.fillStyle = colors.bg
      ctx.fillText(label, bx + 4, pad.t + 10)
    }
    ctx.restore()
  }

  // Axes labels
  ctx.save()
  ctx.fillStyle = colors.dim
  ctx.font = '8.5px ui-monospace, monospace'
  ctx.fillText(formatTick(y1), 2, pad.t + 7)
  ctx.fillText(formatTick(y0), 2, pad.t + plotH)
  ctx.fillText(formatTick(x0), pad.l, h - 6)
  const xw = ctx.measureText(formatTick(x1)).width
  ctx.fillText(formatTick(x1), w - pad.r - xw, h - 6)
  if (yLabel) {
    ctx.save()
    ctx.translate(9, pad.t + plotH / 2)
    ctx.rotate(-Math.PI / 2)
    ctx.textAlign = 'center'
    ctx.fillStyle = colors.muted
    ctx.font = '9px ui-sans-serif, system-ui'
    ctx.fillText(yLabel, 0, -2)
    ctx.restore()
  }
  if (xLabel) {
    ctx.textAlign = 'right'
    ctx.fillStyle = colors.muted
    ctx.font = '9px ui-sans-serif, system-ui'
    ctx.fillText(xLabel, w - pad.r, h - 6)
  }
  ctx.restore()

  return { mapX, mapY, x0, x1, y0, y1 }
}

function formatTick(v) {
  const a = Math.abs(v)
  if (a === 0) return '0'
  if (a >= 100000) return `${(v / 1000).toFixed(0)}k`
  if (a >= 1000) return v.toFixed(0)
  if (a >= 100) return v.toFixed(0)
  if (a >= 10) return v.toFixed(1)
  if (a >= 1) return v.toFixed(2)
  return v.toFixed(3)
}

/** Scatter plot with optional triangle polygon overlay (vowel space, formants). */
export function drawScatter(ctx, w, h, points, options = {}) {
  const {
    pad = { l: 36, r: 12, t: 12, b: 26 },
    colors = themeColors(),
    xDomain = null,
    yDomain = null,
    polygon = null,
    labels = true,
    xLabel = 'F2 (Hz)',
    yLabel = 'F1 (Hz)'
  } = options
  drawGrid(ctx, w, h, pad, colors, 4)
  const plotW = w - pad.l - pad.r
  const plotH = h - pad.t - pad.b
  let [x0, x1] = xDomain ?? [Math.min(...points.map((p) => p.x)) - 120, Math.max(...points.map((p) => p.x)) + 120]
  let [y0, y1] = yDomain ?? [Math.min(...points.map((p) => p.y)) - 80, Math.max(...points.map((p) => p.y)) + 80]
  if (x1 === x0) x1 = x0 + 1
  if (y1 === y0) y1 = y0 + 1
  const mapX = (x) => pad.l + ((x - x0) / (x1 - x0)) * plotW
  const mapY = (y) => pad.t + plotH - ((y - y0) / (y1 - y0)) * plotH

  if (polygon && polygon.length > 2) {
    ctx.save()
    ctx.beginPath()
    polygon.forEach((p, i) => (i ? ctx.lineTo(mapX(p.x), mapY(p.y)) : ctx.moveTo(mapX(p.x), mapY(p.y))))
    ctx.closePath()
    ctx.fillStyle = colors.violet
    ctx.globalAlpha = 0.16
    ctx.fill()
    ctx.globalAlpha = 0.85
    ctx.strokeStyle = colors.violet
    ctx.lineWidth = 1.4
    ctx.stroke()
    ctx.restore()
  }

  for (const p of points) {
    ctx.save()
    ctx.beginPath()
    ctx.arc(mapX(p.x), mapY(p.y), p.r ?? 4, 0, Math.PI * 2)
    ctx.fillStyle = p.color ?? colors.cyan
    ctx.shadowColor = p.color ?? colors.cyan
    ctx.shadowBlur = 6
    ctx.fill()
    ctx.restore()
    if (labels && p.label) {
      ctx.save()
      ctx.fillStyle = colors.muted
      ctx.font = '9px ui-monospace, monospace'
      ctx.fillText(p.label, mapX(p.x) + 7, mapY(p.y) + 3)
      ctx.restore()
    }
  }

  ctx.save()
  ctx.fillStyle = colors.dim
  ctx.font = '8.5px ui-monospace, monospace'
  ctx.fillText(`${Math.round(y1)}`, 2, pad.t + 7)
  ctx.fillText(`${Math.round(y0)}`, 2, pad.t + plotH)
  ctx.fillText(xLabel, w - pad.r - 34, h - 7)
  ctx.save()
  ctx.translate(9, pad.t + plotH / 2)
  ctx.rotate(-Math.PI / 2)
  ctx.textAlign = 'center'
  ctx.fillText(yLabel, 0, -3)
  ctx.restore()
  ctx.fillText(`${Math.round(x0)}`, pad.l, h - 7)
  ctx.restore()

  return { mapX, mapY }
}

/** Spectrogram heat map from FFT frames (DDK lab). */
export function drawSpectrogram(ctx, w, h, frames, options = {}) {
  const { colors = themeColors(), maxHz = 5000, minDb = -70, maxDb = -10 } = options
  if (!frames.length) return
  const cols = frames.length
  const rows = frames[0].mag.length
  const colW = w / cols
  const rowH = h / rows
  for (let c = 0; c < cols; c++) {
    const frame = frames[c]
    for (let r = 0; r < rows; r++) {
      const hz = r * frame.binHz
      if (hz > maxHz) break
      const db = 20 * Math.log10(frame.mag[r] + 1e-9)
      const t = Math.max(0, Math.min(1, (db - minDb) / (maxDb - minDb)))
      if (t < 0.04) continue
      const hue = 200 - t * 200
      ctx.fillStyle = `hsl(${hue}, 88%, ${8 + t * 52}%)`
      ctx.fillRect(c * colW, h - (r + 1) * rowH, colW + 0.6, rowH + 0.6)
    }
  }
  ctx.save()
  ctx.fillStyle = colors.dim
  ctx.font = '8.5px ui-monospace, monospace'
  ctx.fillText(`${maxHz} Hz`, 3, 10)
  ctx.fillText('0 Hz', 3, h - 3)
  ctx.restore()
}

/**
 * Oblique 3D wireframe renderer for the membranous labyrinth and otoconia path.
 * projects: [{ x,y,z }] world points; the camera orbits with yaw/pitch.
 */
export function project3D(p, yaw, pitch, scale, cx, cy) {
  const cy_ = Math.cos(yaw)
  const sy = Math.sin(yaw)
  const cp = Math.cos(pitch)
  const sp = Math.sin(pitch)
  const x1 = p.x * cy_ - p.z * sy
  const z1 = p.x * sy + p.z * cy_
  const y1 = p.y * cp - z1 * sp
  const z2 = p.y * sp + z1 * cp
  const persp = 1 / (1 + z2 * 0.0022)
  return { x: cx + x1 * scale * persp, y: cy + y1 * scale * persp, depth: z2 }
}

export function drawWireframe(ctx, w, h, segments, yaw, pitch, options = {}) {
  const { colors = themeColors(), scale = 0.62 } = options
  const cx = w / 2
  const cy = h / 2
  const s = Math.min(w, h) * scale
  // Accept a flat list, nested lists, or a mix — malformed entries are dropped
  // instead of throwing inside the render loop.
  const flat = segments.flat(2).filter((seg) => seg && Array.isArray(seg.points) && seg.points.length)
  const projected = flat.map((seg) => ({
    ...seg,
    pts: seg.points.map((p) => project3D(p, yaw, pitch, s, cx, cy))
  }))
  projected.sort((a, b) => {
    const da = a.pts.reduce((acc, p) => acc + p.depth, 0) / a.pts.length
    const db = b.pts.reduce((acc, p) => acc + p.depth, 0) / b.pts.length
    return db - da
  })
  for (const seg of projected) {
    ctx.save()
    ctx.beginPath()
    seg.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
    ctx.strokeStyle = seg.color ?? colors.cyan
    ctx.globalAlpha = seg.opacity ?? 0.8
    ctx.lineWidth = seg.width ?? 1.2
    if (seg.dash) ctx.setLineDash(seg.dash)
    if (seg.glow) {
      ctx.shadowColor = seg.color ?? colors.cyan
      ctx.shadowBlur = 9
    }
    ctx.stroke()
    ctx.restore()
  }
  return { cx, cy, s }
}

/** Circular canal arc in 3D around a plane normal (used by the BPPV coach). */
export function canalArcPoints(radius, tiltDeg, segments = 48, plane = 'xy') {
  const pts = []
  const tilt = (tiltDeg * Math.PI) / 180
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 1.5
    const x = radius * Math.cos(a)
    const y = radius * Math.sin(a)
    if (plane === 'xy') {
      pts.push({ x, y: y * Math.cos(tilt), z: y * Math.sin(tilt) })
    } else if (plane === 'xz') {
      pts.push({ x, y: x * Math.sin(tilt) * 0.35, z: y })
    } else {
      pts.push({ x: x * Math.cos(tilt), y, z: x * Math.sin(tilt) })
    }
  }
  return pts
}

/** Sample a point along a polyline by arc-length fraction t ∈ [0,1]. */
export function pointAlong(points, t) {
  if (!points.length) return { x: 0, y: 0, z: 0 }
  const n = points.length - 1
  const idx = Math.max(0, Math.min(n - 1, Math.floor(t * n)))
  const frac = t * n - idx
  const a = points[idx]
  const b = points[idx + 1]
  return {
    x: a.x + (b.x - a.x) * frac,
    y: a.y + (b.y - a.y) * frac,
    z: a.z + (b.z - a.z) * frac
  }
}
