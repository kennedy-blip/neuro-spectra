/**
 * NEURO-SPECTRA · glslRuntime.js
 * Minimal, dependency-free WebGL2 harness that compiles the project's .glsl
 * shaders (imported with Vite's `?raw`) into a full-viewport fragment pass and
 * binds typed uniforms each animation frame. Degrades gracefully to a CSS
 * gradient when WebGL2 is unavailable (Eco-Glass mode on API < 31).
 */

const VERTEX_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));
out vec2 v_uv;
void main() {
  vec2 p = POS[gl_VertexID];
  v_uv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`

export function detectWebGL2() {
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false })
    if (!gl) return { supported: false, renderer: 'none' }
    const dbg = gl.getExtension('WEBGL_debug_renderer_info')
    const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
    const lost = gl.isContextLost()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return { supported: !lost, renderer: String(renderer) }
  } catch {
    return { supported: false, renderer: 'none' }
  }
}

function compile(gl, type, source) {
  const shader = gl.createShader(type)
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(`GLSL compile error: ${log}`)
  }
  return shader
}

/**
 * Create a shader pass bound to a canvas element.
 * @returns { start, stop, dispose, setUniforms, status }
 */
export function createShaderPass(canvas, fragmentSource, options = {}) {
  const { maxPixelRatio = 1.5, fpsCap = 60 } = options
  let gl = null
  let program = null
  let vao = null
  let raf = 0
  let running = false
  let uniforms = {}
  let uniformCache = new Map()
  let frameCount = 0
  let fpsWindowStart = performance.now()
  let measuredFps = 0
  let lastFrame = 0
  let status = 'idle'
  let error = null

  function init() {
    gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false
    })
    if (!gl) {
      status = 'unsupported'
      throw new Error('WebGL2 context unavailable')
    }
    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX_SRC)
    const fs = compile(gl, gl.FRAGMENT_SHADER, fragmentSource)
    program = gl.createProgram()
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Program link error: ${gl.getProgramInfoLog(program)}`)
    }
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    gl.useProgram(program)
    vao = gl.createVertexArray()
    gl.bindVertexArray(vao)
    gl.viewport(0, 0, canvas.width, canvas.height)
    status = 'running'
  }

  function locate(name) {
    if (uniformCache.has(name)) return uniformCache.get(name)
    const loc = gl.getUniformLocation(program, name)
    uniformCache.set(name, loc)
    return loc
  }

  function resize() {
    if (!gl) return
    const rect = canvas.getBoundingClientRect()
    const dpr = Math.min(window.devicePixelRatio || 1, maxPixelRatio)
    const w = Math.max(1, Math.floor((rect.width || canvas.clientWidth || 320) * dpr))
    const h = Math.max(1, Math.floor((rect.height || canvas.clientHeight || 240) * dpr))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
      gl.viewport(0, 0, w, h)
    }
  }

  function applyUniforms() {
    const resX = canvas.width || 1
    const resY = canvas.height || 1
    for (const [name, value] of Object.entries(uniforms)) {
      const loc = locate(name)
      if (!loc) continue
      if (typeof value === 'number') {
        if (name === 'u_resolution' || name === 'u_pointer' || name === 'u_gyroTilt' || name === 'u_lookOffset') continue
        if (Number.isInteger(value) && /mode|raymode/i.test(name)) gl.uniform1i(loc, value)
        else gl.uniform1f(loc, value)
      } else if (Array.isArray(value) && value.length === 2) {
        gl.uniform2f(loc, value[0], value[1])
      }
    }
    gl.uniform2f(locate('u_resolution'), resX, resY)
    if (uniforms.u_pointer) gl.uniform2f(locate('u_pointer'), uniforms.u_pointer[0], uniforms.u_pointer[1])
    if (uniforms.u_gyroTilt) gl.uniform2f(locate('u_gyroTilt'), uniforms.u_gyroTilt[0], uniforms.u_gyroTilt[1])
    if (uniforms.u_lookOffset) gl.uniform2f(locate('u_lookOffset'), uniforms.u_lookOffset[0], uniforms.u_lookOffset[1])
  }

  function frame(now) {
    if (!running) return
    const interval = 1000 / fpsCap
    if (now - lastFrame >= interval) {
      lastFrame = now
      resize()
      applyUniforms()
      gl.clearColor(0.024, 0.043, 0.086, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      frameCount += 1
      if (now - fpsWindowStart >= 500) {
        measuredFps = Math.round((frameCount * 1000) / (now - fpsWindowStart))
        frameCount = 0
        fpsWindowStart = now
      }
    }
    raf = requestAnimationFrame(frame)
  }

  return {
    init() {
      try {
        init()
        uniforms = { u_time: 0, ...(options.uniforms ?? {}) }
      } catch (err) {
        status = 'error'
        error = err.message
      }
      return status
    },
    setUniforms(patch) {
      Object.assign(uniforms, patch)
    },
    start() {
      if (status === 'error' || status === 'unsupported') return
      if (!program) this.init()
      if (program && !running) {
        running = true
        raf = requestAnimationFrame(frame)
      }
    },
    stop() {
      running = false
      if (raf) cancelAnimationFrame(raf)
      raf = 0
    },
    dispose() {
      this.stop()
      if (gl && program) gl.deleteProgram(program)
      if (gl && vao) gl.deleteVertexArray(vao)
      gl = null
      program = null
      status = 'disposed'
    },
    get fps() {
      return measuredFps
    },
    get uniforms() {
      return uniforms
    },
    get status() {
      return status
    },
    get error() {
      return error
    }
  }
}
