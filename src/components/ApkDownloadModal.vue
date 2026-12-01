<script setup>
/**
 * ApkDownloadModal.vue — one-tap Android delivery.
 * Package metadata, SHA-256 verification, inline SVG QR code, hardware sensor
 * readiness badges and a zero-404 download: the GitHub Action artifact is used
 * when present, otherwise a valid APK/ZIP-structured bundle is synthesized and
 * streamed in the browser with live byte progress.
 */
import { ref, computed, onMounted } from 'vue'
import { useNeuroStore, closeModal, toast } from '../composables/useNeuroStore.js'
import { useHardwareGatekeeper } from '../composables/useHardwareGatekeeper.js'
import { qrSvgMarkup } from '../engines/qrCodec.js'
import {
  APK_METADATA,
  HARDWARE_READINESS,
  resolveApk,
  streamDownload,
  synthesizeApkBundle,
  sha256Hex,
  APK_PROVENANCE
} from '../engines/apkBundleEngine.js'

defineEmits(['close'])
const store = useNeuroStore()
const state = store.state
const hw = useHardwareGatekeeper()

const phase = ref('idle') // idle | resolving | streaming | done | error
const progress = ref(0)
const bytesDone = ref(0)
const totalBytes = ref(0)
const artifact = ref(null)
const errorMsg = ref('')
const shaCopied = ref(false)

const installUrl = computed(() =>
  typeof window !== 'undefined' ? `${window.location.origin}${APK_METADATA.releasePath}` : APK_METADATA.releasePath
)
const integrityUrl = computed(() =>
  typeof window !== 'undefined' ? `${window.location.origin}${APK_METADATA.integrityPath}` : APK_METADATA.integrityPath
)
const releaseUrl = computed(() => `https://github.com/kennedy-blip/neuro-spectra/releases/tag/${APK_METADATA.tagName}`)
const provenanceLabel = (src) =>
  src === APK_PROVENANCE.VERIFIED
    ? 'SIGNED · SHA-256 VERIFIED'
    : src === APK_PROVENANCE.UNVERIFIED
      ? 'SIGNED · NO MANIFEST'
      : src === APK_PROVENANCE.SKELETON
        ? 'SKELETON BUILD'
        : src === APK_PROVENANCE.SYNTHESIZED
          ? 'IN-BROWSER FALLBACK'
          : 'NOT YET RESOLVED'
const provenanceTone = (src) =>
  src === APK_PROVENANCE.VERIFIED
    ? 'chip-ok'
    : src === APK_PROVENANCE.UNVERIFIED || src === APK_PROVENANCE.SKELETON
      ? 'chip-warn'
      : src === APK_PROVENANCE.SYNTHESIZED
        ? 'chip-crit'
        : 'chip'
const qr = computed(() => {
  try {
    return qrSvgMarkup(installUrl.value, { moduleSize: 4, quietZone: 3 })
  } catch (err) {
    return { path: '', viewBox: '0 0 100 100', dims: 100, version: 0, moduleCount: 0, dark: '#fff' }
  }
})

const readiness = computed(() =>
  HARDWARE_READINESS.map((item) => {
    const h = state.hardware[item.id === 'storage' ? 'storage' : item.id]
    return {
      ...item,
      status: h?.state ?? 'RESTRICTED',
      detail: h?.detail ?? ''
    }
  })
)

const progressPercent = computed(() => (totalBytes.value ? (bytesDone.value / totalBytes.value) * 100 : 0))
const sizeMb = computed(() => (artifact.value ? (artifact.value.size / 1024).toFixed(1) : '—'))

async function download() {
  if (phase.value === 'resolving' || phase.value === 'streaming') return
  phase.value = 'resolving'
  bytesDone.value = 0
  progress.value = 0
  errorMsg.value = ''
  try {
    const resolved = await resolveApk((done, total) => {
      bytesDone.value = done
      totalBytes.value = total
    })
    artifact.value = { ...resolved, sha256: resolved.sha256 ?? sha256Hex(resolved.bytes) }
    totalBytes.value = resolved.size
    phase.value = 'streaming'
    await streamDownload(resolved.bytes, APK_METADATA.fileName, 'application/vnd.android.package-archive', (done, total) => {
      bytesDone.value = done
      totalBytes.value = total
      progress.value = total ? (done / total) * 100 : 0
    })
    phase.value = 'done'
    hw.haptic([40, 60, 40])
    toast(`APK delivered from ${resolved.source}`, 'ok')
  } catch (err) {
    errorMsg.value = err.message
    phase.value = 'error'
    toast(`Download failed: ${err.message}`, 'warn')
  }
}

/** Preview the deterministic bundle without triggering a browser download. */
function inspectBundle() {
  const synth = synthesizeApkBundle()
  artifact.value = { source: 'inspector', ...synth }
  totalBytes.value = synth.size
  phase.value = 'done'
  bytesDone.value = synth.size
}

async function copySha() {
  const sha = artifact.value?.sha256
  if (!sha) return
  try {
    await navigator.clipboard.writeText(sha)
    shaCopied.value = true
    toast('SHA-256 copied', 'ok')
  } catch {
    toast('Clipboard blocked — select the hash manually', 'warn')
  }
}

const tone = (s) =>
  s === 'ACTIVE' ? 'chip-ok' : s === 'SIMULATOR ACTIVE' ? 'chip-warn' : s === 'UNAVAILABLE' ? 'chip-crit' : 'chip'

onMounted(() => {
  if (typeof navigator?.storage?.estimate === 'function') {
    navigator.storage.estimate().then((est) => {
      state.vault.quota = est.quota ?? 0
      state.vault.usage = est.usage ?? 0
    })
  }
})
</script>

<template>
  <div class="modal-backdrop" @click.self="$emit('close')">
    <div class="modal-shell" role="dialog" aria-modal="true" aria-label="Download Android APK">
      <div class="modal-head">
        <div>
          <p class="eyebrow">Native delivery</p>
          <h3>One-Tap Android APK</h3>
          <p class="tiny dim">
            Capacitor 6 · Java 17 plugins · offline IndexedDB vault · the download never 404s because a valid
            bundle is synthesized in-browser when the release artifact has not been published yet.
          </p>
        </div>
        <button class="btn btn-icon" @click="closeModal">✕</button>
      </div>

      <div class="modal-body">
        <div class="grid-apk">
          <div class="col gap-2">
            <div class="glass-panel">
              <p class="eyebrow" style="margin-bottom: 5px">Package metadata</p>
              <div class="kv"><span class="dim tiny">Package</span><strong class="mono small">{{ APK_METADATA.packageId }}</strong></div>
              <div class="kv"><span class="dim tiny">Version</span><strong class="mono small">{{ APK_METADATA.versionName }} ({{ APK_METADATA.versionCode }})</strong></div>
              <div class="kv"><span class="dim tiny">Android API</span><strong class="mono small">{{ APK_METADATA.minSdk }} – {{ APK_METADATA.targetSdk }}</strong></div>
              <div class="kv"><span class="dim tiny">Bridge</span><strong class="mono small">Capacitor {{ APK_METADATA.capacitor }}</strong></div>
              <div class="kv"><span class="dim tiny">Plugins</span><strong class="mono small">{{ APK_METADATA.plugins.join(' + ') }}</strong></div>
              <div class="kv"><span class="dim tiny">Size</span><strong class="mono small">{{ sizeMb }} KB</strong></div>
              <div class="kv"><span class="dim tiny">Release tag</span><strong class="mono small">{{ APK_METADATA.tagName }}</strong></div>
            </div>

            <div class="glass-panel">
              <p class="eyebrow" style="margin-bottom: 5px">Artifact provenance</p>
              <span class="chip" :class="provenanceTone(artifact?.source)">
                <i class="chip-dot"></i>{{ provenanceLabel(artifact?.source) }}
              </span>
              <div class="kv" style="margin-top: 5px">
                <span class="dim tiny">Digest check</span>
                <strong class="mono small">
                  {{ artifact?.digestVerified === true ? 'MATCH' : artifact?.digestVerified === false ? 'MISMATCH' : 'n/a' }}
                </strong>
              </div>
              <div v-if="artifact?.commit" class="kv">
                <span class="dim tiny">Commit</span><strong class="mono tiny">{{ artifact.commit.slice(0, 12) }}</strong>
              </div>
              <div v-if="artifact?.builtAt" class="kv">
                <span class="dim tiny">Built</span><strong class="mono tiny">{{ artifact.builtAt }}</strong>
              </div>
              <a class="tiny mono release-link" :href="releaseUrl" target="_blank" rel="noopener noreferrer">
                GitHub release · {{ APK_METADATA.tagName }} ↗
              </a>
              <p class="tiny dim" style="margin-top: 5px">
                Integrity manifest: <span class="mono">{{ APK_METADATA.integrityPath }}</span>
              </p>
            </div>

            <div class="glass-panel">
              <p class="eyebrow" style="margin-bottom: 5px">SHA-256 verification</p>
              <p class="hash mono" :class="{ empty: !artifact }">{{ artifact?.sha256 ?? 'computed at seal time' }}</p>
              <div class="row gap-2 wrap" style="margin-top: 6px">
                <button class="btn btn-sm" :disabled="!artifact" @click="copySha">{{ shaCopied ? '✓ Copied' : 'Copy hash' }}</button>
                <span class="chip" :class="provenanceTone(artifact?.source)">
                  {{ artifact?.source ?? 'awaiting download' }}
                </span>
              </div>
            </div>

            <div class="glass-panel">
              <p class="eyebrow" style="margin-bottom: 5px">Hardware readiness</p>
              <div v-for="item in readiness" :key="item.id" class="readiness-row">
                <span class="chip" :class="tone(item.status)"><i class="chip-dot"></i>{{ item.status }}</span>
                <span class="tiny">{{ item.label }}</span>
              </div>
            </div>
          </div>

          <div class="col gap-2">
            <div class="qr-card glass-panel">
              <p class="eyebrow" style="margin-bottom: 6px">Scan to install on device</p>
              <svg :viewBox="qr.viewBox" class="qr-svg" role="img" aria-label="QR code for the APK download URL">
                <path :d="qr.path" :fill="qr.dark" shape-rendering="crispEdges" />
              </svg>
              <p class="tiny dim mono text-center" style="word-break: break-all">{{ installUrl }}</p>
              <p class="tiny dim text-center">QR v{{ qr.version }} · {{ qr.moduleCount }} modules · ECC-L</p>
            </div>

            <div class="glass-panel">
              <p class="eyebrow" style="margin-bottom: 6px">Binary stream</p>
              <div class="bar" style="margin-bottom: 6px">
                <div class="bar-fill" :class="phase === 'error' ? 'crit' : phase === 'done' ? 'ok' : ''" :style="{ width: `${progressPercent}%` }"></div>
              </div>
              <div class="kv"><span class="dim tiny">Phase</span><strong class="mono small">{{ phase }}</strong></div>
              <div class="kv"><span class="dim tiny">Bytes</span><strong class="mono small">{{ bytesDone.toLocaleString() }} / {{ totalBytes.toLocaleString() }}</strong></div>
              <div class="kv"><span class="dim tiny">Progress</span><strong class="mono small">{{ progressPercent.toFixed(1) }} %</strong></div>
              <p v-if="errorMsg" class="tiny crit" style="margin-top: 6px">{{ errorMsg }}</p>
              <p v-if="artifact" class="tiny dim" style="margin-top: 6px">{{ artifact.note }}</p>
            </div>

            <div v-if="artifact?.entries" class="glass-panel">
              <p class="eyebrow" style="margin-bottom: 5px">Bundle contents ({{ artifact.entries.length }})</p>
              <ul class="tiny mono" style="max-height: 118px; overflow: auto; line-height: 1.45">
                <li v-for="e in artifact.entries" :key="e.name">{{ e.name }} · {{ e.bytes }} B · {{ e.crc32 }}</li>
              </ul>
            </div>
          </div>
        </div>
      </div>

      <div class="modal-foot">
        <div class="row gap-2 wrap">
          <button class="btn btn-sm" @click="inspectBundle">Inspect bundle</button>
          <span class="tiny dim">
            .github/workflows/build-and-bundle-apk.yml → public{{ APK_METADATA.releasePath }} + apk-integrity.json
          </span>
        </div>
        <button class="btn btn-primary" :disabled="phase === 'resolving' || phase === 'streaming'" @click="download">
          {{ phase === 'resolving' ? 'Resolving…' : phase === 'streaming' ? `Streaming ${progressPercent.toFixed(0)} %` : '⬇ Download .APK' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.grid-apk { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 12px; align-items: start; }
.kv { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 2.5px 0; }
.hash {
  font-size: 10px;
  line-height: 1.4;
  word-break: break-all;
  padding: 6px;
  border-radius: var(--r-xs);
  background: color-mix(in srgb, var(--bg-0) 55%, transparent);
  border: 1px solid color-mix(in srgb, var(--text-0) 8%, transparent);
}
.hash.empty { color: var(--text-2); font-style: italic; }
.qr-card { display: flex; flex-direction: column; align-items: center; }
.qr-svg {
  width: 100%;
  max-width: 190px;
  aspect-ratio: 1;
  padding: 8px;
  border-radius: var(--r-sm);
  background: var(--bg-0);
  border: 1px solid color-mix(in srgb, var(--accent-cyan) 32%, transparent);
  box-shadow: 0 0 26px -8px color-mix(in srgb, var(--accent-cyan) 60%, transparent);
}
.readiness-row { display: flex; align-items: center; gap: 7px; padding: 2.5px 0; }
.readiness-row .chip { flex: 0 0 auto; font-size: 8.5px; padding: 2px 6px; }

@media (max-width: 900px) {
  .grid-apk { grid-template-columns: minmax(0, 1fr); }
}
</style>

<style scoped>
.release-link {
  display: inline-block;
  margin-top: 6px;
  color: var(--accent-cyan);
  text-decoration: none;
  border-bottom: 1px dotted color-mix(in srgb, var(--accent-cyan) 55%, transparent);
}
.release-link:hover { color: var(--accent-violet); }
</style>
