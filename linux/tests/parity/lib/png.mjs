import {deflateSync, inflateSync} from 'node:zlib'

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const CHANNELS = {2: 3, 6: 4}

const crcTable = Array.from({length: 256}, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (buf) => {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

const paeth = (a, b, c) => {
  const p = a + b - c
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG')
  let w = 0, h = 0, ch = 0
  const idat = []
  for (let at = 8; at < buf.length;) {
    const len = buf.readUInt32BE(at), type = buf.toString('latin1', at + 4, at + 8)
    const body = buf.subarray(at + 8, at + 8 + len)
    if (type === 'IHDR') {
      w = body.readUInt32BE(0); h = body.readUInt32BE(4)
      ch = CHANNELS[body[9]]
      if (body[8] !== 8 || !ch || body[12] !== 0) throw new Error('PNG must be 8-bit RGB or RGBA and not interlaced')
    } else if (type === 'IDAT') idat.push(body)
    else if (type === 'IEND') break
    at += 12 + len
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = w * ch
  const px = Buffer.alloc(stride * h)
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)]
    const src = y * (stride + 1) + 1, dst = y * stride
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? px[dst + i - ch] : 0
      const b = y ? px[dst - stride + i] : 0
      const c = y && i >= ch ? px[dst - stride + i - ch] : 0
      const add = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : paeth(a, b, c)
      px[dst + i] = (raw[src + i] + add) & 255
    }
  }
  if (ch === 3) return {w, h, data: px}
  const data = Buffer.alloc(w * h * 3)
  for (let i = 0, j = 0; i < px.length; i += 4, j += 3) { data[j] = px[i]; data[j + 1] = px[i + 1]; data[j + 2] = px[i + 2] }
  return {w, h, data}
}

export function encodePng({w, h, data}) {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) data.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3)
  const chunk = (type, body) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(body.length, 0)
    head.write(type, 4, 'latin1')
    const tail = Buffer.alloc(4)
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0)
    return Buffer.concat([head, body, tail])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, {level: 9})), chunk('IEND', Buffer.alloc(0))])
}

export function crop(img, x, y, w, h) {
  const data = Buffer.alloc(w * h * 3)
  for (let row = 0; row < h; row++) {
    const sy = y + row
    if (sy < 0 || sy >= img.h) continue
    const from = Math.max(0, -x), to = Math.min(w, img.w - x)
    if (to > from) img.data.copy(data, (row * w + from) * 3, (sy * img.w + x + from) * 3, (sy * img.w + x + to) * 3)
  }
  return {w, h, data}
}

export function rmse(a, b) {
  if (a.w !== b.w || a.h !== b.h) throw new Error('size mismatch ' + a.w + 'x' + a.h + ' vs ' + b.w + 'x' + b.h)
  let sum = 0
  for (let i = 0; i < a.data.length; i++) { const d = a.data[i] - b.data[i]; sum += d * d }
  return Math.sqrt(sum / (a.data.length * 255 * 255))
}
