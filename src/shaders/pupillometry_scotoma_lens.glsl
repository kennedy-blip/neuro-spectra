#version 300 es
/**
 * pupillometry_scotoma_lens.glsl — NEURO-SPECTRA dual-purpose ocular shader.
 *
 * MODE A (u_mode = 0): 60 FPS pupillometry lens.
 *   · 36-ray radial starburst limbus / pupil-edge gradient detector
 *   · sub-pixel iris texture, specular Purkinje-1 reflex from the torch
 *   · animated radial constriction matched to the live pupil diameter uniform
 *
 * MODE B (u_mode = 1): migraine retinotopic fortification aura (teichopsia).
 *   · 10 Hz C-shaped zig-zag scintillating band
 *   · trailing absolute scotoma + cortical spreading depression shock front
 *
 * Uniforms are fed from Vue reactive state; nothing is baked in.
 */
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform vec2  u_resolution;
uniform float u_time;

/* --- shared --- */
uniform int   u_mode;              // 0 = pupillometry lens, 1 = aura scotoma
uniform vec2  u_pointer;
uniform float u_reducedMotion;

/* --- Mode A: pupillometry --- */
uniform float u_pupilDiameterMm;   // live D(t) projection [1.0 .. 9.0]
uniform float u_limbusDiameterMm;  // fixed 11.77 mm corneal white-to-white
uniform float u_flashIntensity;    // 0..1 LED torch impulse envelope
uniform float u_edgeConfidence;    // 0..1 detector confidence
uniform vec2  u_lookOffset;        // normalised gaze offset

/* --- Mode B: aura / CSD --- */
uniform float u_csdProgress;       // 0..1 wave crossing of V1
uniform float u_auraFlickerHz;     // 10 Hz canonical scintillation
uniform float u_scotomaRadius;     // absolute scotoma fraction

const float PI = 3.14159265359;
const int   RAYS = 36;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

/* ---------- Mode A: 36-ray starburst edge detector ---------- */
float starburst(vec2 local, float radius, float t) {
  float ang = atan(local.y, local.x);
  float r = length(local);
  float sector = (ang + PI) / (2.0 * PI) * float(RAYS);
  float rayIndex = floor(sector);
  float frac = fract(sector) - 0.5;

  /* Each ray reports an independent sub-pixel edge radius (camera noise model) */
  float jitter = (hash21(vec2(rayIndex, 7.0)) - 0.5) * 0.012;
  float edgeR = radius + jitter;

  /* Sample the local gradient magnitude along the ray direction */
  float d = abs(r - edgeR);
  float core = exp(-pow(d / 0.0022, 2.0));
  float halo = exp(-pow(d / 0.016, 2.0)) * 0.35;
  float rayMask = smoothstep(0.5, 0.32, abs(frac));

  /* Scan-line sweep revealing the detector in operation */
  float sweep = smoothstep(0.0, 1.0, fract(t * 0.35));
  float rayActive = step(fract(rayIndex / float(RAYS)), sweep);

  /* Confidence dots at each ray tip */
  float tip = exp(-pow(d / 0.005, 2.0)) * rayActive;

  return (core + halo) * rayMask * rayActive + tip * 0.9 + (1.0 - rayMask) * core * 0.25;
}

vec3 pupilMode(vec2 uv, vec2 p, float t) {
  const float PX_PER_MM = 0.028;                       // normalised screen mm scale
  float pupilR = (u_pupilDiameterMm * 0.5) * PX_PER_MM * 12.0;
  float limbusR = (u_limbusDiameterMm * 0.5) * PX_PER_MM * 12.0;

  vec2 local = p - u_lookOffset * 0.06;
  float r = length(local);
  float ang = atan(local.y, local.x);

  /* --- sclera --- */
  vec3 col = vec3(0.78, 0.79, 0.80);
  float scleral = noise2(local * 40.0) * 0.06;
  vec3 sclera = vec3(0.82, 0.83, 0.84) + scleral;
  col = sclera;

  /* --- iris stroma with radial crypts --- */
  float irisMask = smoothstep(limbusR, limbusR - 0.006, r) * smoothstep(pupilR - 0.003, pupilR + 0.004, r);
  float crypts = 0.5 + 0.5 * sin(ang * 96.0 + noise2(local * 22.0) * 5.0);
  float pattern = mix(0.55, 1.0, crypts);
  float collarRing = exp(-pow((r - (pupilR + 0.032)) / 0.008, 2.0));
  vec3 irisBase = mix(vec3(0.16, 0.31, 0.42), vec3(0.42, 0.55, 0.50), pattern);
  irisBase = mix(irisBase, vec3(0.30, 0.62, 0.66), collarRing * 0.7);
  /* pupillary ruff (dark inner collarette) */
  irisBase *= 1.0 - 0.55 * exp(-pow((r - pupilR - 0.006) / 0.008, 2.0));
  col = mix(col, irisBase, irisMask);

  /* --- pupil (absorbs the torch) --- */
  float pupilMask = smoothstep(pupilR + 0.0035, pupilR - 0.0035, r);
  vec3 pupilColor = vec3(0.012, 0.014, 0.022);
  /* faint fundus reflex that brightens with the torch impulse */
  pupilColor += vec3(0.22, 0.10, 0.07) * u_flashIntensity * exp(-pow(r / max(pupilR, 0.02), 2.0)) * 0.8;
  col = mix(col, pupilColor, pupilMask);

  /* --- limbus ring (corneal white-to-white reference) --- */
  float limbus = exp(-pow((r - limbusR) / 0.0042, 2.0));
  col = mix(col, vec3(0.06, 0.08, 0.12), limbus * 0.85);

  /* --- 36-ray starburst detector overlay --- */
  float rays = starburst(local, pupilR + 0.004, t) * u_edgeConfidence;
  col += vec3(0.15, 0.95, 1.0) * rays * 1.15;

  /* --- Purkinje-1 specular reflex from the LED torch --- */
  vec2 specPos = local - vec2(-0.055, 0.062);
  float purkinje = exp(-dot(specPos, specPos) / 0.00075) * (0.25 + 1.35 * u_flashIntensity);
  col += vec3(1.0, 0.98, 0.92) * clamp(purkinje, 0.0, 1.4);

  /* --- torch impulse visible as a limbal glow --- */
  float torchGlow = u_flashIntensity * exp(-pow((r - limbusR * 0.92) / 0.09, 2.0)) * 0.5;
  col += vec3(1.0, 0.94, 0.80) * torchGlow;

  /* --- faint concentric measurement reticle --- */
  float reticle = exp(-pow((r - 0.26) / 0.0018, 2.0)) * 0.35
                + exp(-pow((r - 0.30) / 0.0012, 2.0)) * 0.18;
  col += vec3(0.35, 0.75, 0.9) * reticle;
  /* cardinal tick marks */
  float ticks = exp(-pow(r - 0.30, 2.0) / 0.00025) * step(0.985, abs(cos(ang * 4.0)));
  col += vec3(0.4, 0.85, 1.0) * ticks;

  return col;
}

/* ---------- Mode B: teichopsia fortification aura ---------- */
vec3 auraMode(vec2 p, float t) {
  float flickerRate = mix(u_auraFlickerHz, u_auraFlickerHz * 0.25, u_reducedMotion);
  float flicker = 0.5 + 0.5 * sin(2.0 * PI * flickerRate * t);

  float progress = clamp(u_csdProgress, 0.0, 1.0);
  float radius = mix(0.10, 0.82, progress);
  float scotomaR = max(0.03, radius * clamp(u_scotomaRadius, 0.05, 1.0) - 0.08);

  float ang = atan(p.y, p.x);
  float r = length(p * vec2(1.0, 1.0 / 0.78));

  /* C-shaped zig-zag band: teeth count grows with radius */
  float teeth = 14.0 + 22.0 * progress;
  float zig = sin(ang * teeth + t * 2.4) * 0.028 * (0.5 + progress);
  float band = exp(-pow((r - (radius + zig)) / (0.028 + 0.014 * progress), 2.0));
  float innerBand = exp(-pow((r - (radius + zig - 0.045)) / 0.020, 2.0)) * 0.45;

  /* C-shape angular gate (open toward the temporal crescent) */
  float cGate = smoothstep(-2.55, -1.85, ang) * smoothstep(2.55, 1.95, ang);
  cGate = mix(cGate, 1.0, 0.18);

  /* Scintillating spectral gradient across the band */
  vec3 spectral = 0.5 + 0.5 * cos(6.28318 * (vec3(0.0, 0.33, 0.67) + r * 1.6 + t * 0.22));
  spectral = mix(spectral, vec3(1.0), 0.35);

  float bands = (band + innerBand) * cGate * (0.35 + 0.85 * flicker);
  vec3 col = spectral * bands * 1.55;

  /* trailing absolute scotoma (gray-out behind the wave) */
  float scotoma = smoothstep(radius, scotomaR, r) * smoothstep(0.0, 0.02, radius - scotomaR);
  col = mix(col, vec3(0.05, 0.05, 0.07), scotoma * 0.82);

  /* CSD shock front highlight just ahead of the band */
  float front = exp(-pow((r - radius - 0.075) / 0.02, 2.0));
  col += vec3(0.45, 0.25, 0.85) * front * (0.4 + 0.5 * flicker) * 0.7;

  /* retinotopic Voronoi cortical columns faintly visible under the aura */
  float cell = noise2(p * 9.0 + t * 0.05);
  col += vec3(0.08, 0.10, 0.20) * cell * 0.5;

  /* central foveal sparing */
  col *= smoothstep(0.02, 0.09, r) * 0.35 + 0.65;

  /* microscope vignette */
  float vig = smoothstep(0.95, 0.35, length(p));
  col *= 0.35 + 0.65 * vig;
  return col;
}

void main() {
  vec2 uv = v_uv;
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - 0.5);
  float t = u_time;

  vec3 col;
  if (u_mode == 0) {
    col = pupilMode(uv, p * vec2(1.0, 1.0), t);
    /* subtle pointer-driven specular on the cornea */
    vec2 sheenP = p - (u_pointer - 0.5) * 0.35;
    col += vec3(0.22, 0.34, 0.5) * exp(-dot(sheenP, sheenP) / 0.09) * 0.16;
  } else {
    col = auraMode(p, t);
  }

  /* filmic tonemap + dither to defeat 8-bit banding on the aura gradient */
  vec3 mapped = col / (col + vec3(0.85));
  mapped = pow(mapped, vec3(0.94));
  float dither = (hash21(uv * u_resolution + fract(t) * 17.3) - 0.5) / 255.0;
  fragColor = vec4(mapped + dither, 1.0);
}
