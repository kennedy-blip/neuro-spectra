#version 300 es
/**
 * cortical_synapse_underlay.glsl — NEURO-SPECTRA Layer-0 reactive shader.
 *
 * Renders a living Hodgkin–Huxley axonal connectome overlaid on a retinotopic
 * Voronoi field of primary visual cortex (V1). Colour temperature is driven by
 * clinical state:
 *   u_pupilNpiScore  0.0 (fixed / non-reactive) → 5.0 (brisk) : desaturates + reddens
 *   u_csdWaveProgress 0..1 migraine cortical spreading depression radial front
 *   u_strokeUrgency   0..1 amber→crimson RACE / LVO urgency
 *   u_pointer         normalised pointer for parallax + specular
 *   u_gyroTilt        device gamma/beta tilt for vestibular coupling
 */
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform vec2  u_resolution;
uniform float u_time;
uniform float u_pupilNpiScore;
uniform float u_csdWaveProgress;
uniform float u_strokeUrgency;
uniform vec2  u_pointer;
uniform vec2  u_gyroTilt;
uniform float u_reducedMotion;
uniform float u_hazardPulse;

const vec3 CYAN    = vec3(0.024, 0.714, 0.831);
const vec3 EMERALD = vec3(0.063, 0.725, 0.506);
const vec3 VIOLET  = vec3(0.545, 0.361, 0.965);
const vec3 AMBER   = vec3(0.961, 0.620, 0.043);
const vec3 CRIMSON = vec3(0.937, 0.266, 0.266);
const vec3 MIDNIGHT= vec3(0.024, 0.043, 0.086);

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec2 hash22(vec2 p) {
  float n = hash21(p);
  return vec2(n, hash21(p + n));
}

/* ---------------- Retinotopic Voronoi field ---------------- */
float voronoiEdge(vec2 uv, float scale, out float cellId) {
  vec2 p = uv * scale;
  vec2 g = floor(p);
  vec2 f = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  cellId = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(float(x), float(y));
      vec2 r = o + hash22(g + o) * 0.82 + 0.09 - f;
      float d = length(r);
      if (d < d1) {
        d2 = d1;
        d1 = d;
        cellId = hash21(g + o);
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  return d2 - d1;
}

/* ---------------- Hodgkin–Huxley action-potential pulse ---------------- */
float axonPulse(float s, float t, float phase, float speed) {
  float head = fract(t * speed + phase);
  float d = abs(s - head);
  d = min(d, 1.0 - d);
  // asymmetric spike: sharp rise, long refractory tail
  float spike = exp(-pow(d / 0.014, 2.0)) * 1.0;
  float tail = exp(-pow((d - 0.055) / 0.05, 2.0)) * 0.45;
  float refractory = smoothstep(0.16, 0.0, d) * 0.12;
  return spike + tail + refractory;
}

float axon(vec2 uv, float angle, float offset, float t) {
  vec2 dir = vec2(cos(angle), sin(angle));
  vec2 nrm = vec2(-dir.y, dir.x);
  float along = dot(uv, dir);
  float across = dot(uv, nrm) - offset;
  // meandering axon bundle: modulate the centreline with two incommensurate sines
  float wiggle = sin(along * 7.3 + offset * 12.0 + t * 0.12) * 0.012
               + sin(along * 3.1 - offset * 5.0 - t * 0.07) * 0.02;
  float band = exp(-pow((across - wiggle) / 0.0032, 2.0));
  float s = fract(along * 1.6 + 0.5);
  float pulse = axonPulse(s, t, hash21(vec2(offset * 41.0, angle * 7.0)), 0.22 + 0.1 * hash21(vec2(angle, offset)));
  return band * pulse;
}

/* ---------------- Cortical spreading depression front ---------------- */
float csdFront(vec2 uv, float progress, float t) {
  vec2 c = vec2(0.5, 0.52);
  float r = length((uv - c) * vec2(1.0, 1.15));
  float front = mix(0.02, 0.85, progress);
  float band = exp(-pow((r - front) / 0.045, 2.0));
  float ripple = 0.55 + 0.45 * sin(r * 90.0 + t * 6.0);
  float trailingScotoma = smoothstep(front, front - 0.1, r) * smoothstep(front - 0.42, front - 0.12, r);
  return band * ripple * 1.5 + trailingScotoma * 0.35;
}

void main() {
  vec2 uv = v_uv;
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - 0.5);

  // Global parallax from pointer + gyroscope tilt (Layer-0 depth cue)
  vec2 parallax = (u_pointer - 0.5) * 0.055 + u_gyroTilt * 0.02;
  vec2 puv = p + parallax;

  float t = mix(u_time, u_time * 0.22, u_reducedMotion);

  /* Retinotopic Voronoi: cell borders = cortical column boundaries */
  float cellId;
  float edge = voronoiEdge(puv + 0.5, 7.0, cellId);
  float border = smoothstep(0.035, 0.0, edge);
  vec3 columnTint = mix(CYAN, VIOLET, cellId * 0.85);

  /* Eccentricity rings from the Schwartz magnification mapping */
  float ecc = length(puv * vec2(1.0, 1.18));
  float ring = sin(ecc * 46.0 - t * 0.6) * 0.5 + 0.5;
  float magnification = 29.2 / (max(ecc, 0.0) * 30.0 + 0.75) * 0.06;

  /* Connectome: 5 axon bundles with travelling HH spikes */
  float axons = 0.0;
  axons += axon(puv, 0.32, -0.30, t);
  axons += axon(puv, 0.32, -0.10, t);
  axons += axon(puv, 0.32, 0.12, t);
  axons += axon(puv, -0.55, -0.22, t);
  axons += axon(puv, -0.55, 0.05, t);
  axons += axon(puv, -0.55, 0.28, t);
  axons += axon(puv, 1.24, -0.18, t);
  axons += axon(puv, 1.24, 0.18, t);

  /* Baseline synaptic field */
  vec3 base = MIDNIGHT;
  base += columnTint * border * 0.42;
  base += columnTint * ring * magnification * (0.35 + 0.3 * cellId);
  base += mix(CYAN, EMERALD, 0.35) * axons * 0.9;
  base += VIOLET * 0.06 * (0.5 + 0.5 * sin(t * 0.7 + puv.x * 4.0));

  /* NPi coupling: brisk (4.6–5.0) = cool/bright, sluggish (<3) = red-shifted dim */
  float npiNorm = clamp(u_pupilNpiScore / 5.0, 0.0, 1.0);
  float npiDeficit = 1.0 - npiNorm;
  vec3 npiTint = mix(CRIMSON, CYAN, smoothstep(0.35, 0.85, npiNorm));
  base = mix(base, base * 0.55 + npiTint * (0.22 + 0.24 * axons), npiDeficit * 0.55);

  /* CSD aura front (migraine) */
  {
    /* Scintillating scotoma front: always sampled (uniform branching is legal in
       GLSL ES 3.00 but uniform-free is cheaper and safer across drivers). */
    float front = csdFront(uv, clamp(u_csdWaveProgress, 0.0, 1.0), t) * step(0.001, u_csdWaveProgress);
    base += mix(VIOLET, CRIMSON, 0.35 + 0.3 * sin(t * 1.7)) * front * 0.34;
  }

  /* Stroke urgency: amber→crimson global wash + accelerating heartbeat */
  float urgency = clamp(u_strokeUrgency, 0.0, 1.0);
  {
    float beat = 0.5 + 0.5 * sin(t * (2.4 + 3.4 * urgency));
    vec3 urgent = mix(AMBER, CRIMSON, smoothstep(0.35, 0.95, urgency));
    float urgencyFalloff = smoothstep(0.85, 0.15, length(puv));
    base += urgent * urgency * (0.12 + 0.2 * beat) * urgencyFalloff;
  }

  /* Epilepsy hazard pulse (ITU-R BT.1702 violation lock-out tint) */
  base += CRIMSON * u_hazardPulse * 0.28 * (0.35 + 0.65 * smoothstep(0.4, 0.9, length(puv)));

  /* Specular sheen following the pointer */
  vec2 sheenCenter = (u_pointer - 0.5) * vec2(aspect, 1.0) + vec2(0.5 * aspect, 0.5);
  float sheen = exp(-pow(length(p - sheenCenter) / 0.42, 2.0));
  base += vec3(0.28, 0.42, 0.58) * sheen * 0.11;

  /* Depth-of-field vignette + grain */
  float vignette = smoothstep(1.25, 0.2, length(p * vec2(0.85, 1.0)));
  base *= 0.45 + 0.55 * vignette;
  float grain = (hash21(uv * u_resolution + fract(t) * 91.7) - 0.5) * 0.028;
  base += grain;

  /* Filmic tonemap */
  vec3 mapped = base / (base + vec3(0.72));
  mapped = pow(mapped, vec3(0.92));
  fragColor = vec4(mapped, 1.0);
}
