/**
 * NEURO-SPECTRA · indexedDbNeuroVault.js
 * Offline-first persistence layer. DB Name: neuro_spectra_vault_v1
 * Stores: pupillometry_scans, vestibular_bppv_sessions, stroke_dysarthria_audits,
 *         migraine_csd_cgrp_logs, sync_outbox_queue
 * A 6th internal store (ns_meta) holds theme + RBAC + MOH counters.
 * Every write also enqueues a PENDING_SYNC mutation, replayed on `online`.
 */

const DB_NAME = 'neuro_spectra_vault_v1'
const DB_VERSION = 1
export const STORES = {
  PUPILLOMETRY: 'pupillometry_scans',
  VESTIBULAR: 'vestibular_bppv_sessions',
  STROKE: 'stroke_dysarthria_audits',
  MIGRAINE: 'migraine_csd_cgrp_logs',
  OUTBOX: 'sync_outbox_queue',
  META: 'ns_meta'
}

let dbPromise = null
const listeners = new Set()

function notify(event) {
  for (const fn of listeners) {
    try {
      fn(event)
    } catch {
      /* listener isolation */
    }
  }
}

export function onVaultEvent(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function openDb() {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable in this runtime'))
      return
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = (event) => {
      const db = req.result
      const oldVersion = event.oldVersion
      if (oldVersion < 1) {
        const pupil = db.createObjectStore(STORES.PUPILLOMETRY, { keyPath: 'id' })
        pupil.createIndex('by_timestamp', 'timestamp')
        pupil.createIndex('by_eye', 'eye')

        const vest = db.createObjectStore(STORES.VESTIBULAR, { keyPath: 'id' })
        vest.createIndex('by_timestamp', 'timestamp')
        vest.createIndex('by_canal', 'canal')

        const stroke = db.createObjectStore(STORES.STROKE, { keyPath: 'id' })
        stroke.createIndex('by_timestamp', 'timestamp')
        stroke.createIndex('by_race', 'raceScore')

        const mig = db.createObjectStore(STORES.MIGRAINE, { keyPath: 'id' })
        mig.createIndex('by_timestamp', 'timestamp')
        mig.createIndex('by_drug', 'drugId')

        const outbox = db.createObjectStore(STORES.OUTBOX, { keyPath: 'id' })
        outbox.createIndex('by_status', 'status')

        const meta = db.createObjectStore(STORES.META, { keyPath: 'key' })
        meta.createIndex('by_key', 'key')
      }
    }
    req.onsuccess = () => {
      notify({ type: 'db-open', name: DB_NAME })
      resolve(req.result)
    }
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('IndexedDB blocked by another tab'))
  })
  return dbPromise
}

function tx(db, store, mode = 'readonly') {
  return db.transaction(store, mode).objectStore(store)
}

function reqAsPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

const uid = (prefix) =>
  `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

/** Ensure navigator.storage.persist() so clinical logs survive eviction. */
export async function requestPersistentStorage() {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
    return { persisted: false, supported: false, quota: 0, usage: 0 }
  }
  let persisted = false
  try {
    persisted = await navigator.storage.persist()
  } catch {
    persisted = false
  }
  let quota = 0
  let usage = 0
  try {
    const est = await navigator.storage.estimate()
    quota = est.quota ?? 0
    usage = est.usage ?? 0
  } catch {
    /* estimate unsupported */
  }
  return { persisted, supported: true, quota, usage }
}

export async function putRecord(store, record) {
  const db = await openDb()
  const id = record.id ?? uid(store.slice(0, 4))
  const payload = { ...record, id, timestamp: record.timestamp ?? Date.now() }
  await reqAsPromise(tx(db, store, 'readwrite').put(payload))
  await enqueueMutation(store, 'PUT', payload)
  notify({ type: 'put', store, id })
  return payload
}

export async function getRecord(store, id) {
  const db = await openDb()
  return reqAsPromise(tx(db, store).get(id))
}

export async function getAll(store, limit = 200) {
  const db = await openDb()
  const index = tx(db, store).index('by_timestamp')
  return new Promise((resolve, reject) => {
    const out = []
    const cursorReq = index.openCursor(null, 'prev')
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result
      if (!cursor || out.length >= limit) {
        resolve(out)
        return
      }
      out.push(cursor.value)
      cursor.continue()
    }
    cursorReq.onerror = () => reject(cursorReq.error)
  })
}

export async function countStore(store) {
  const db = await openDb()
  return reqAsPromise(tx(db, store).count())
}

export async function deleteRecord(store, id) {
  const db = await openDb()
  await reqAsPromise(tx(db, store, 'readwrite').delete(id))
  notify({ type: 'delete', store, id })
}

export async function enqueueMutation(store, op, payload) {
  const db = await openDb()
  const entry = {
    id: uid('mut'),
    store,
    op,
    payload,
    status: 'PENDING_SYNC',
    createdAt: Date.now(),
    attempts: 0
  }
  await reqAsPromise(tx(db, STORES.OUTBOX, 'readwrite').put(entry))
  notify({ type: 'outbox-enqueue', entry })
  return entry
}

export async function listOutbox() {
  const db = await openDb()
  return reqAsPromise(tx(db, STORES.OUTBOX).getAll())
}

export async function pendingCount() {
  const all = await listOutbox()
  return all.filter((e) => e.status === 'PENDING_SYNC').length
}

/**
 * Replay queued mutations. In the offline-native APK there is no server, so the
 * replay marks records SYNCED locally (durable on-device journal semantics).
 */
export async function replayOutbox(onProgress) {
  const db = await openDb()
  const all = await reqAsPromise(tx(db, STORES.OUTBOX).getAll())
  const pending = all.filter((e) => e.status === 'PENDING_SYNC')
  let synced = 0
  for (const entry of pending) {
    const updated = { ...entry, status: 'SYNCED', syncedAt: Date.now(), attempts: entry.attempts + 1 }
    await reqAsPromise(tx(db, STORES.OUTBOX, 'readwrite').put(updated))
    synced += 1
    if (onProgress) onProgress(synced, pending.length)
  }
  notify({ type: 'outbox-replay', synced })
  return { synced, remaining: pending.length - synced }
}

/** Auto-replay whenever connectivity returns. */
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    replayOutbox().catch(() => {})
  })
}

export async function setMeta(key, value) {
  const db = await openDb()
  await reqAsPromise(tx(db, STORES.META, 'readwrite').put({ key, value, updatedAt: Date.now() }))
  return value
}

export async function getMeta(key, fallback = null) {
  const db = await openDb()
  const rec = await reqAsPromise(tx(db, STORES.META).get(key))
  return rec ? rec.value : fallback
}

/** Full clinical export bundle (JSON) for the printable physician summary. */
export async function exportClinicalBundle(profile = {}) {
  const [pupil, vest, stroke, migraine, outbox] = await Promise.all([
    getAll(STORES.PUPILLOMETRY, 100),
    getAll(STORES.VESTIBULAR, 100),
    getAll(STORES.STROKE, 100),
    getAll(STORES.MIGRAINE, 100),
    listOutbox()
  ])
  return {
    schema: 'neuro-spectra.clinical-bundle/v34',
    generatedAt: new Date().toISOString(),
    application: {
      name: 'NEURO-SPECTRA',
      version: '34.0.0-polyglot',
      packageId: 'com.neurospectra.clinical'
    },
    profile,
    counts: {
      pupillometry: pupil.length,
      vestibular: vest.length,
      stroke: stroke.length,
      migraine: migraine.length,
      outbox: outbox.length
    },
    pupillometry_scans: pupil,
    vestibular_bppv_sessions: vest,
    stroke_dysarthria_audits: stroke,
    migraine_csd_cgrp_logs: migraine,
    sync_outbox_queue: outbox
  }
}

export async function clearAllClinicalData() {
  const db = await openDb()
  await Promise.all(
    [STORES.PUPILLOMETRY, STORES.VESTIBULAR, STORES.STROKE, STORES.MIGRAINE, STORES.OUTBOX].map(
      (s) => reqAsPromise(tx(db, s, 'readwrite').clear())
    )
  )
  notify({ type: 'cleared' })
}

export async function vaultStats() {
  const stats = {}
  for (const key of Object.keys(STORES)) {
    try {
      stats[key] = await countStore(STORES[key])
    } catch {
      stats[key] = 0
    }
  }
  return stats
}
