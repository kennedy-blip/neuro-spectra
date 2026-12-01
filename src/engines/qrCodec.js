/**
 * NEURO-SPECTRA · qrCodec.js
 * Self-contained QR Code byte-mode encoder (ISO/IEC 18004), versions 1–10,
 * error-correction level L. Produces a boolean module matrix that the APK modal
 * renders as an inline SVG with a quiet zone — no external dependency, works
 * offline inside the native Android bundle.
 */

/* GF(256) arithmetic with primitive polynomial 0x11D */
const EXP = new Uint8Array(512)
const LOG = new Uint8Array(256)
;(function initGf() {
  let x = 1
  for (let i = 0; i < 255; i++) {
    EXP[i] = x
    LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]
})()

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]])

/** Reed–Solomon generator polynomial of degree `degree`. */
function rsGenerator(degree) {
  let poly = [1]
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], EXP[i])
    }
    poly = next
  }
  return poly
}

function rsEncode(data, ecCount) {
  const gen = rsGenerator(ecCount)
  const res = new Array(data.length + ecCount).fill(0)
  for (let i = 0; i < data.length; i++) res[i] = data[i]
  for (let i = 0; i < data.length; i++) {
    const coef = res[i]
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef)
      }
    }
  }
  return res.slice(data.length)
}

/** EC level L block structure for versions 1–10: [ecPerBlock, [ [count, dataLen], ... ]] */
const BLOCKS_L = {
  1: [7, [[1, 19]]],
  2: [10, [[1, 34]]],
  3: [15, [[1, 55]]],
  4: [20, [[1, 80]]],
  5: [26, [[1, 108]]],
  6: [18, [[2, 68]]],
  7: [20, [[2, 78]]],
  8: [24, [[2, 97]]],
  9: [30, [[2, 116]]],
  10: [18, [[2, 68], [2, 69]]]
}

const ALIGNMENT = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50]
}

const byteCapacity = (version) => {
  const [ec, groups] = BLOCKS_L[version]
  const dataCodewords = groups.reduce((s, [count, len]) => s + count * len, 0)
  // 4-bit mode + char-count indicator (8 bits for v1–9, 16 bits for v10)
  const headerBits = 4 + (version < 10 ? 8 : 16)
  return Math.floor((dataCodewords * 8 - headerBits) / 8)
}

function chooseVersion(byteLength) {
  for (let v = 1; v <= 10; v++) {
    if (byteCapacity(v) >= byteLength) return v
  }
  throw new Error(`QR payload too long (${byteLength} bytes > 271 for v10-L)`)
}

/** UTF-8 encode without relying on TextEncoder availability in ancient WebViews. */
function utf8Bytes(str) {
  const out = []
  for (const ch of str) {
    const cp = ch.codePointAt(0)
    if (cp < 0x80) out.push(cp)
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f))
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
    else
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      )
  }
  return out
}

function buildDataCodewords(bytes, version) {
  const [ecCount, groups] = BLOCKS_L[version]
  const totalData = groups.reduce((s, [c, l]) => s + c * l, 0)
  const bits = []
  const push = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1)
  }
  push(0b0100, 4) // byte mode
  push(bytes.length, version < 10 ? 8 : 16)
  for (const b of bytes) push(b, 8)
  // Terminator
  const capacityBits = totalData * 8
  for (let i = 0; i < 4 && bits.length < capacityBits; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)
  const codewords = []
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j]
    codewords.push(v)
  }
  const pad = [0xec, 0x11]
  let p = 0
  while (codewords.length < totalData) {
    codewords.push(pad[p % 2])
    p += 1
  }

  // Split into blocks, compute EC, then interleave.
  const dataBlocks = []
  const ecBlocks = []
  let offset = 0
  for (const [count, len] of groups) {
    for (let i = 0; i < count; i++) {
      const block = codewords.slice(offset, offset + len)
      offset += len
      dataBlocks.push(block)
      ecBlocks.push(rsEncode(block, ecCount))
    }
  }
  const maxData = Math.max(...dataBlocks.map((b) => b.length))
  const interleaved = []
  for (let i = 0; i < maxData; i++) {
    for (const block of dataBlocks) if (i < block.length) interleaved.push(block[i])
  }
  for (let i = 0; i < ecCount; i++) {
    for (const block of ecBlocks) interleaved.push(block[i])
  }
  return interleaved
}

function bchFormat(data) {
  let d = data << 10
  const g = 0x537
  let v = d
  let msb = 14
  while (msb >= 10) {
    if ((v >> msb) & 1) v ^= g << (msb - 10)
    msb -= 1
  }
  return ((data << 10) | v) ^ 0x5412
}

function bchVersion(version) {
  let v = version << 12
  const g = 0x1f25
  let msb = 17
  while (msb >= 12) {
    if ((v >> msb) & 1) v ^= g << (msb - 12)
    msb -= 1
  }
  return (version << 12) | v
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
]

function buildMatrix(version, codewords, maskIndex) {
  const size = version * 4 + 17
  const modules = Array.from({ length: size }, () => new Array(size).fill(false))
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false))

  const setF = (r, c, v) => {
    modules[r][c] = v
    reserved[r][c] = true
  }

  // Finder patterns + separators
  const finder = (r0, c0) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = r0 + r
        const cc = c0 + c
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue
        const inRing = r >= 0 && r <= 6 && c >= 0 && c <= 6
        const dark =
          inRing &&
          ((r === 0 || r === 6 || c === 0 || c === 6) || (r >= 2 && r <= 4 && c >= 2 && c <= 4))
        setF(rr, cc, dark)
      }
    }
  }
  finder(0, 0)
  finder(0, size - 7)
  finder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setF(6, i, i % 2 === 0)
    setF(i, 6, i % 2 === 0)
  }

  // Alignment patterns
  const align = ALIGNMENT[version] ?? []
  for (const r0 of align) {
    for (const c0 of align) {
      // Skip those overlapping finder patterns
      if ((r0 <= 8 && c0 <= 8) || (r0 <= 8 && c0 >= size - 9) || (r0 >= size - 9 && c0 <= 8)) continue
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1
          setF(r0 + r, c0 + c, dark)
        }
      }
    }
  }

  // Reserve format info areas
  for (let i = 0; i < 9; i++) {
    if (!reserved[8][i]) setF(8, i, false)
    if (!reserved[i][8]) setF(i, 8, false)
  }
  for (let i = 0; i < 8; i++) {
    if (!reserved[8][size - 1 - i]) setF(8, size - 1 - i, false)
    if (!reserved[size - 1 - i][8]) setF(size - 1 - i, 8, false)
  }
  setF(size - 8, 8, true) // dark module

  // Version info (v7+)
  if (version >= 7) {
    const vBits = bchVersion(version)
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = i % 3
      setF(size - 11 + b, a, bit)
      setF(a, size - 11 + b, bit)
    }
  }

  // Place data with zig-zag columns
  const bits = []
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) bits.push((cw >> i) & 1)
  }
  let bitIdx = 0
  let upward = true
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1
    for (let i = 0; i < size; i++) {
      const row = upward ? size - 1 - i : i
      for (let k = 0; k < 2; k++) {
        const c = col - k
        if (reserved[row][c]) continue
        const bit = bitIdx < bits.length ? bits[bitIdx] === 1 : false
        bitIdx += 1
        modules[row][c] = MASKS[maskIndex](row, c) ? !bit : bit
      }
    }
    upward = !upward
  }

  // Format information for EC level L (01) + mask
  const fmt = bchFormat((0b01 << 3) | maskIndex)
  for (let i = 0; i < 15; i++) {
    const bit = ((fmt >> i) & 1) === 1
    // Vertical strip near the top-left finder
    if (i < 6) modules[i][8] = bit
    else if (i < 8) modules[i + 1][8] = bit
    else if (i === 8) modules[8][7] = bit
    else modules[8][14 - i] = true === bit ? bit : bit
    // Horizontal strip
    if (i < 8) modules[8][size - 1 - i] = bit
    else modules[size - 15 + i][8] = bit
  }
  modules[size - 8][8] = true

  return modules
}

function penalty(matrix) {
  const size = matrix.length
  let score = 0
  // Rule 1: runs of 5+ same-colour modules
  for (let r = 0; r < size; r++) {
    let run = 1
    for (let c = 1; c < size; c++) {
      if (matrix[r][c] === matrix[r][c - 1]) run += 1
      else {
        if (run >= 5) score += run - 2
        run = 1
      }
    }
    if (run >= 5) score += run - 2
  }
  for (let c = 0; c < size; c++) {
    let run = 1
    for (let r = 1; r < size; r++) {
      if (matrix[r][c] === matrix[r - 1][c]) run += 1
      else {
        if (run >= 5) score += run - 2
        run = 1
      }
    }
    if (run >= 5) score += run - 2
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = matrix[r][c]
      if (v === matrix[r][c + 1] && v === matrix[r + 1][c] && v === matrix[r + 1][c + 1]) score += 3
    }
  }
  // Rule 3: finder-like 1:1:3:1:1 patterns
  const pattern = [true, false, true, true, true, false, true]
  const check = (arr) => {
    for (let i = 0; i + 7 <= arr.length; i++) {
      let ok = true
      for (let j = 0; j < 7; j++) {
        if (arr[i + j] !== pattern[j]) {
          ok = false
          break
        }
      }
      if (ok) {
        const before = arr.slice(Math.max(0, i - 4), i).filter((v) => !v).length
        const after = arr.slice(i + 7, i + 11).filter((v) => !v).length
        if (before === 4 || after === 4) score += 40
      }
    }
  }
  for (let r = 0; r < size; r++) check(matrix[r])
  for (let c = 0; c < size; c++) check(matrix.map((row) => row[c]))
  // Rule 4: dark ratio
  let dark = 0
  for (const row of matrix) for (const v of row) if (v) dark += 1
  const ratio = (dark * 100) / (size * size)
  score += Math.floor(Math.abs(ratio - 50) / 5) * 10
  return score
}

/**
 * Encode text into a QR module matrix.
 * @returns {{size:number, version:number, modules:boolean[][], mask:number}}
 */
export function encodeQr(text) {
  const bytes = utf8Bytes(text)
  const version = chooseVersion(bytes.length)
  const codewords = buildDataCodewords(bytes, version)
  let best = null
  for (let mask = 0; mask < 8; mask++) {
    const m = buildMatrix(version, codewords, mask)
    const p = penalty(m)
    if (!best || p < best.penalty) best = { modules: m, mask, penalty: p }
  }
  return { size: best.modules.length, version, modules: best.modules, mask: best.mask }
}

/** Render the matrix as a compact SVG path string (single <path> for efficiency). */
export function qrSvgMarkup(text, options = {}) {
  const { moduleSize = 4, quietZone = 4, dark = '#e6f6ff', light = 'transparent' } = options
  const qr = encodeQr(text)
  const total = (qr.size + quietZone * 2) * moduleSize
  let path = ''
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.modules[r][c]) {
        path += `M${(c + quietZone) * moduleSize} ${(r + quietZone) * moduleSize}h${moduleSize}v${moduleSize}h-${moduleSize}z`
      }
    }
  }
  return {
    version: qr.version,
    size: qr.size,
    mask: qr.mask,
    moduleCount: qr.modules.flat().filter(Boolean).length,
    viewBox: `0 0 ${total} ${total}`,
    dims: total,
    path,
    dark,
    light
  }
}
