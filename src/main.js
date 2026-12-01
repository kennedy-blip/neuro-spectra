import { createApp } from 'vue'
import App from './App.vue'
import './style.css'

/**
 * NEURO-SPECTRA bootstrap.
 * Registers global error telemetry so a shader or engine failure can never
 * white-screen a live clinical session — the shell degrades to Eco-Glass.
 */
const app = createApp(App)

app.config.errorHandler = (err, instance, info) => {
  // eslint-disable-next-line no-console
  console.error('[NEURO-SPECTRA] component error:', info, err)
  window.__NEURO_SPECTRA_LAST_ERROR__ = { message: String(err?.message ?? err), info, at: Date.now() }
}

window.addEventListener('unhandledrejection', (event) => {
  window.__NEURO_SPECTRA_LAST_ERROR__ = { message: String(event.reason), info: 'promise', at: Date.now() }
})

app.mount('#app')
