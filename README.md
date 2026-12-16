# NEURO-SPECTRA — Clinical Neurology Workstation

A dual-target neurology workstation (v34.0.0-polyglot): a full-screen WebGL2
clinical console on Vercel and the same codebase packaged as an Android APK by
Capacitor. Five modules, every one exercisable without hardware through a
one-tap clinical specimen simulator.

**0.0 % TypeScript.** Pure ES2024 JavaScript, `jsconfig.json` only. No `.ts`,
no `.tsx`, no `tsconfig.json`, no `lang="ts"` anywhere in the tree.

---

## Modules

| # | Module | What it computes |
|---|--------|------------------|
| 1 | **Quantitative pupillometry & NPi** | 60 fps pupillogram, Stark–Usui four-parameter PLR fit, 0–5 NPi composite, constriction percentage, latency, MCV, T75, bilateral anisocoria with elevated-ICP risk, sports-concussion screen. WebGL2 scotoma lens over Canvas2D fallback. |
| 2 | **Vestibular BPPV / vHIT / VOMS / SCAT6** | Quaternion-driven 3D labyrinth, Stokes-drag otoconia settling (2.79 °/s), gated Epley + Lempert state machine, nystagmus differential matrix, vHIT VOR gain, VOMS, SCAT6 (0–132) and Maddocks. |
| 3 | **Acute stroke & dysarthria** | BE-FAST, NIHSS (0–42), RACE (LVO ≥ 5), ABCD2, /pa-ta-ka/ diadochokinetic synthesis with onset detection, jitter/CV, formant extraction, tVSA + FCR, facial-palsy central/peripheral differential, LKW thrombolysis and thrombectomy clock. |
| 4 | **Migraine CSD & CGRP** | Bistable cortical-spreading-depression reaction–diffusion solved with RK4 (≈3.1 mm/min across V1), Schwartz retinotopic mapping, fortification-scotoma geometry, CGRP receptor-occupancy PK cascade for 10 drugs, dosing-timing sweep, ICHD-3 medication-overuse ledger, 530 nm Noseda photophobia shield. |
| 5 | **Epilepsy flash scanner & neuro quote auditor** | ITU-R BT.1702 / Ofcom Harding luminance-flash, saturated-red and spatial-grating analysis with live hazard lock-out; neurology CPT/HCPCS quote auditor with site-of-care savings, Botox JW/JZ wastage verification, and a printable CGRP medical-necessity appeal. |

## Quick start

```bash
npm install
npm run dev      # http://0.0.0.0:5173
npm run build    # → dist/
npm test         # 43 engine + component tests
npm run preview  # http://0.0.0.0:4173
```

Deploy on Vercel with no extra configuration: `vercel.json` pins the Vite build,
the SPA rewrite, the APK content type and the Go serverless function.

**Live:** https://neuro-spectra-eight.vercel.app ·
**Release:** https://github.com/kennedy-blip/neuro-spectra/releases/tag/v34.0.0-neuro-spectra

## Architecture

```
src/
├── engines/                 pure ES2024 clinical math (authoritative)
│   ├── mathCore.js            stats, mulberry32, RK4, quaternions, FFT, Goertzel, LPC, colour
│   ├── rustNeuroBridge.js     JS mirror of the Rust crate + WASM attach point
│   ├── quantitativePupillometryEngine.js
│   ├── vestibularBppvScat6Engine.js
│   ├── strokeDysarthriaNihssEngine.js
│   ├── migraineCsdCgrpRk4Engine.js
│   ├── epilepsyFlashNeuroAuditorEngine.js
│   ├── glslRuntime.js         WebGL2 shader pass with FPS cap + graceful fallback
│   ├── qrCodec.js             zero-dependency QR encoder (v1–v10)
│   └── apkBundleEngine.js     deterministic fallback APK/ZIP bundler + SHA-256
├── composables/             store, hardware gatekeeper, spring physics, canvas toolkit
├── db/indexedDbNeuroVault.js  neuro_spectra_vault_v1 · 5 stores incl. sync_outbox_queue
├── shaders/                 GLSL ES 3.00 underlay + pupillometry lens
├── components/              4 modals, header, gooey dock, mobile APK frame
└── components/modules/      the five clinical labs
rust-neuro/                  CSD + CGRP RK4, otoconia DSP, NPi escore (cdylib + rlib)
go_neuro/                    NIHSS / RACE / ABCD2 / DDK / tVSA / quote auditor kernels
api/                         Vercel Go handler for /api/neuro_biophysics
android/…/plugins/           two Java 17 Capacitor plugins (camera2 + IMU/audio)
```

### Polyglot split

| Language | Share | Where |
|---|---|---|
| Vue 3.5 | ~55 % | `src/App.vue` + 12 single-file components |
| JavaScript (ES2024) | ~14 % | engines, composables, IndexedDB vault, shaders bridge |
| Rust | ~12 % | `rust-neuro/src/{lib,csd_cgrp_rk4,otoconia_pupillometry_dsp}.rs` |
| Java 17 | ~8 % | `android/.../plugins/NeuroPupilFlashCameraPlugin.java`, `…/NeuroVestibularSpeechPlugin.java` |
| Go 1.22 | ~6 % | `api/neuro_biophysics.go`, `go_neuro/*.go` |
| GLSL + CSS3 | ~5 % | `src/shaders/*.glsl`, `src/style.css` |

The browser never waits for a compiler: every Rust/Go/Java kernel has a
deterministic JavaScript mirror so the Vercel build succeeds without `cargo`
or a JDK, and `useNeuroStore().benchmark` measures all four backends live in the
Polyglot Admin inspector.

## Design system

* **Four themes** — Obsidian Neuro-ICU, Daylight Sideline, 530 nm Noseda green,
  Eco-Glass low-GPU. They swap CSS custom properties only, so every canvas
  re-reads its palette through `themeColors()`.
* **Glassmorphism on a four-layer z-axis** — Layer 0 connectome shader, Layer 1
  glass cards and rails, Layer 2 modals and the gooey dock, Layer 3 toasts and
  hazard lock-outs.
* **SVG film grain** plus a **gooey SVG metaball nav dock** (`feGaussianBlur` →
  `feColorMatrix` → `feBlend`) with spring physics on the active indicator.

## Safety, privacy and clinical framing

* All analysis runs on-device. Nothing is uploaded; the IndexedDB vault is local
  and `sync_outbox_queue` exists so a future backend can replay mutations.
* The epilepsy module is the only component allowed to strobe, and it refuses to
  exceed 3 Hz; the global hazard lock-out drops the underlay to a static tint the
  moment a violation is detected.
* Every output is decision support, not a diagnosis, and is labelled as such in
  the exported report.

## Hardware gatekeeper

Camera (60 fps), timed 200 ms torch, 200 Hz rotation vector, unprocessed 48 kHz
microphone, haptics, persistent storage and WebGL2 are each requested
individually. Any denial flips that capability to **SIMULATOR ACTIVE** — never a
dead end. `Esc` closes modals, `1`–`5` switch modules.

## Android delivery

`/releases/neuro-spectra-v34.0.0.apk` is served with the correct MIME type by
`vercel.json`, next to `apk-integrity.json`.

The download button reads the **integrity manifest before it trusts the binary**
and shows which of four provenance rungs it resolved:

| rung | meaning |
|---|---|
| `verified-actions-apk` | Gradle build from `build-and-bundle-apk.yml`; SHA-256 matches the manifest |
| `actions-apk-unverified` | artifact present but no manifest to cross-check |
| `shipped-android-skeleton` | the deterministic package in this repo (`scripts/make-skeleton-apk.py`) |
| `dynamic-synthesizer` | nothing on the server — a bundle is synthesized in-browser, so the button never 404s |

`android/` is a complete Gradle project (four plugins, adaptive icon, manifest,
themes). `.github/workflows/build-and-bundle-apk.yml` runs verify → build →
seal → publish on every `v*` tag, producing the signed APK and replacing the
committed skeleton. `scripts/seal_apk.py` refuses to write a manifest for a file
that is not a valid ZIP or is missing `AndroidManifest.xml`, `classes.dex` or
`resources.arsc`, so a bad build can never be published silently.

## Licence

MIT. Clinical use requires institutional validation.
