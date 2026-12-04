/**
 * 内部二维码生成内核（零外部依赖）
 *
 * 用途：组卷导出时把「每题解析视频链接」编码成二维码 PNG，
 * 同时由 /api/paper-tools/qrcode 暴露为内部接口，供前端/其他模块复用。
 * 实现：QR Code Model 2，Byte 模式，纠错等级 L，版本 1-6（短链接足够）。
 */

import sharp from 'sharp'
import { createHash } from 'node:crypto'

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
;(function initGf() {
  let x = 1
  for (let i = 0; i < 256; i++) {
    GF_EXP[i] = x
    // α^255 = α^0 = 1，LOG[1] 必须保持为 0，不能被最后一轮覆盖
    if (i < 255) GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  // 指数按 255 取模：α^255 = α^0，α^256 = α^1 ……
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]
})()

const gfMul = (a, b) => (a && b ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0)

// 版本 1-6 / 纠错等级 L：总码字、每块纠错码字、块数
const ECC_L = {
  1: { total: 26, eccPerBlock: 7, blocks: 1 },
  2: { total: 44, eccPerBlock: 10, blocks: 1 },
  3: { total: 70, eccPerBlock: 15, blocks: 1 },
  4: { total: 100, eccPerBlock: 20, blocks: 1 },
  5: { total: 134, eccPerBlock: 26, blocks: 1 },
  6: { total: 172, eccPerBlock: 18, blocks: 2 },
}
const ALIGN_POS = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
}

class BitBuffer {
  constructor() { this.bits = [] }
  put(value, length) {
    for (let i = length - 1; i >= 0; i--) this.bits.push((value >>> i) & 1)
    return this
  }
  get length() { return this.bits.length }
}

function rsGenerator(degree) {
  let poly = [1]
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i])
    }
    poly = next
  }
  return poly
}

function rsRemainder(data, degree) {
  const gen = rsGenerator(degree)
  const rem = new Array(degree).fill(0)
  for (const byte of data) {
    const factor = byte ^ rem[0]
    rem.shift()
    rem.push(0)
    for (let i = 0; i < degree; i++) rem[i] ^= gfMul(gen[i + 1], factor)
  }
  return rem
}

function pickVersion(byteLength) {
  for (let v = 1; v <= 6; v++) {
    const cfg = ECC_L[v]
    const dataWords = cfg.total - cfg.eccPerBlock * cfg.blocks
    const capacityBits = dataWords * 8
    const needed = 4 + 8 + byteLength * 8
    if (needed <= capacityBits) return v
  }
  throw new Error('二维码内容过长，请使用短链接（二维码内核支持版本 1-6）')
}

function encodeBytes(text) {
  const bytes = Array.from(Buffer.from(String(text || ''), 'utf8'))
  const version = pickVersion(bytes.length)
  const cfg = ECC_L[version]
  const dataWords = cfg.total - cfg.eccPerBlock * cfg.blocks
  const buf = new BitBuffer()
  buf.put(0b0100, 4)
  buf.put(bytes.length, 8)
  for (const b of bytes) buf.put(b, 8)
  const capacityBits = dataWords * 8
  buf.put(0, Math.min(4, capacityBits - buf.length))
  while (buf.length % 8) buf.put(0, 1)
  const codewords = []
  for (let i = 0; i < buf.bits.length; i += 8) {
    let b = 0
    for (let j = 0; j < 8; j++) b = (b << 1) | buf.bits[i + j]
    codewords.push(b)
  }
  for (let pad = 0xEC; codewords.length < dataWords; pad ^= 0xFD) codewords.push(pad)

  // 分块 + 纠错 + 交织
  const blocks = []
  let offset = 0
  const shortLen = Math.floor(dataWords / cfg.blocks)
  const numShort = cfg.blocks - (dataWords % cfg.blocks)
  for (let i = 0; i < cfg.blocks; i++) {
    const len = shortLen + (i >= numShort ? 1 : 0)
    const chunk = codewords.slice(offset, offset + len)
    offset += len
    blocks.push({ data: chunk, ecc: rsRemainder(chunk, cfg.eccPerBlock) })
  }
  const out = []
  const maxData = Math.max(...blocks.map((b) => b.data.length))
  for (let i = 0; i < maxData; i++) {
    for (const b of blocks) if (i < b.data.length) out.push(b.data[i])
  }
  for (let i = 0; i < cfg.eccPerBlock; i++) {
    for (const b of blocks) out.push(b.ecc[i])
  }
  return { version, codewords: out }
}

function makeMatrix(version) {
  const size = 17 + version * 4
  const m = Array.from({ length: size }, () => new Array(size).fill(null))
  const setFn = (x, y, dark) => { if (x >= 0 && x < size && y >= 0 && y < size) m[y][x] = dark ? 1 : 0 }

  // 三个定位图形 + 分隔符
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy))
        // dist 0/1/3 黑（核心 + 外环），dist 2 白（内环），dist 4 白（分隔符）
        setFn(cx + dx, cy + dy, dist !== 2 && dist !== 4)
      }
    }
  }
  //  timing 图形
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0)
    setFn(i, 6, i % 2 === 0)
  }
  // 校正图形
  const pos = ALIGN_POS[version] || []
  for (const cy of pos) {
    for (const cx of pos) {
      if ((cx <= 8 && cy <= 8) || (cx >= size - 9 && cy <= 8) || (cx <= 8 && cy >= size - 9)) continue
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFn(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
        }
      }
    }
  }
  // 格式信息区预留 + 固定黑模块
  for (let i = 0; i <= 8; i++) {
    if (m[8][i] === null) setFn(i, 8, false)
    if (m[i][8] === null) setFn(8, i, false)
  }
  for (let i = 0; i < 8; i++) {
    setFn(size - 1 - i, 8, false)
    setFn(8, size - 1 - i, false)
  }
  setFn(8, size - 8, true)
  return m
}

function maskAt(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0
    case 1: return y % 2 === 0
    case 2: return x % 3 === 0
    case 3: return (x + y) % 3 === 0
    case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
    case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
    default: return false
  }
}

function bchFormat(data) {
  let rem = data << 10
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= 0x537 << (i - 10)
  }
  return ((data << 10) | rem) ^ 0x5412
}

function placeFormat(m, mask) {
  const size = m.length
  const bits = bchFormat((0b01 << 3) | mask) // 纠错等级 L = 01
  const bit = (i) => (bits >>> i) & 1
  const set = (x, y, v) => { m[y][x] = v }
  // 左上角第一份
  for (let i = 0; i <= 5; i++) set(8, i, bit(i))
  set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8))
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i))
  // 右上角 + 左下角第二份
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i))
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i))
  set(8, size - 8, 1)
}

function penalty(m) {
  const size = m.length
  let score = 0
  // N1：行/列连续同色 >=5
  for (let i = 0; i < size; i++) {
    let run = 1
    for (let j = 1; j < size; j++) {
      if (m[i][j] === m[i][j - 1]) run++
      else { if (run >= 5) score += 3 + (run - 5); run = 1 }
    }
    if (run >= 5) score += 3 + (run - 5)
    run = 1
    for (let j = 1; j < size; j++) {
      if (m[j][i] === m[j - 1][i]) run++
      else { if (run >= 5) score += 3 + (run - 5); run = 1 }
    }
    if (run >= 5) score += 3 + (run - 5)
  }
  // N2：2x2 同色块
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const v = m[y][x]
      if (m[y][x + 1] === v && m[y + 1][x] === v && m[y + 1][x + 1] === v) score += 3
    }
  }
  // N3：类似定位图形 10111010000 / 00001011101
  const pat1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0]
  const pat2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1]
  const match = (arr) => pat1.every((v, i) => arr[i] === v) || pat2.every((v, i) => arr[i] === v)
  for (let i = 0; i < size; i++) {
    for (let j = 0; j + 11 <= size; j++) {
      if (match(m[i].slice(j, j + 11))) score += 40
      if (match(Array.from({ length: 11 }, (_, k) => m[j + k][i]))) score += 40
    }
  }
  // N4：黑白比例
  let dark = 0
  for (const row of m) for (const v of row) if (v) dark++
  score += Math.floor(Math.abs(dark * 20 / (size * size) - 10)) * 10
  return score
}

/** 调试/内部使用：返回最终交织后的码字 */
export function encodeQrCodewords(text) {
  return encodeBytes(text).codewords
}

/** 生成二维码模块矩阵（true=黑） */
export function encodeQrMatrix(text) {
  const { version, codewords } = encodeBytes(text)
  const size = 17 + version * 4
  const base = makeMatrix(version)
  const bits = []
  for (const b of codewords) for (let i = 7; i >= 0; i--) bits.push((b >>> i) & 1)

  const dataCells = []
  let upward = true
  for (let right = size - 1; right > 0; right -= 2) {
    // 第 6 列是 timing 图形：标准做法是把该列对整体左移一列（8,7 → 5,4 → 3 → 2,1）
    const col = right <= 6 ? right - 1 : right
    for (let k = 0; k < size; k++) {
      const row = upward ? size - 1 - k : k
      for (const x of [col, col - 1]) {
        if (x === 6 || x < 0 || x >= size || base[row][x] !== null) continue
        dataCells.push([x, row])
      }
    }
    upward = !upward
  }

  let best = null
  for (let mask = 0; mask < 8; mask++) {
    const m = base.map((row) => row.slice())
    let bi = 0
    for (const [x, y] of dataCells) {
      const bit = bi < bits.length ? bits[bi++] : 0
      m[y][x] = bit ^ (maskAt(mask, x, y) ? 1 : 0)
    }
    placeFormat(m, mask)
    const p = penalty(m)
    if (!best || p < best.penalty) best = { matrix: m, penalty: p, mask }
  }
  return { matrix: best.matrix, size, version, mask: best.mask }
}

/** 生成 SVG 字符串 */
export function qrSvg(text, { scale = 6, margin = 4, dark = '#111111', light = '#FFFFFF' } = {}) {
  const { matrix, size } = encodeQrMatrix(text)
  const dim = (size + margin * 2) * scale
  const rects = []
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (matrix[y][x]) rects.push(`<rect x="${(x + margin) * scale}" y="${(y + margin) * scale}" width="${scale}" height="${scale}"/>`)
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" shape-rendering="crispEdges"><rect width="${dim}" height="${dim}" fill="${light}"/><g fill="${dark}">${rects.join('')}</g></svg>`
}

/** 生成 PNG dataUrl（导出引擎直接嵌入 PDF/Word） */
export async function generateQrDataUrl(text, { pixels = 360 } = {}) {
  const svg = qrSvg(text)
  const png = await sharp(Buffer.from(svg)).resize(pixels, pixels).png().toBuffer()
  return `data:image/png;base64,${png.toString('base64')}`
}

/** 组卷解析视频短链：把任意 questionId 映射为稳定短链 */
export function videoLinkForQuestion(questionId, baseUrl = 'https://huqiyunshiai.online') {
  const hash = createHash('sha1').update(String(questionId || '')).digest('hex').slice(0, 10)
  return `${String(baseUrl).replace(/\/$/, '')}/vq/${hash}`
}
