import {copyFileSync, mkdirSync, writeFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {crc32, deflateSync} from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))

const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'latin1')
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)) >>> 0, 8 + data.length)
  return out
}

export function png(w, h, top, bottom) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(w, 0)
  header.writeUInt32BE(h, 4)
  header[8] = 8
  header[9] = 2
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1)
    for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) raw[row + 1 + x * 3 + c] = Math.round(top[c] + (bottom[c] - top[c]) * y / (h - 1))
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const pdf = () => {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
  ]
  let body = '%PDF-1.4\n'
  const offsets = objects.map((o, i) => { const at = body.length; body += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; return at })
  const xref = body.length
  body += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' + offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')
  return body + 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n'
}

export function makeAssets(dir) {
  mkdirSync(dir, {recursive: true})
  writeFileSync(join(dir, 'left.png'), png(1280, 720, [26, 32, 48], [44, 53, 80]))
  writeFileSync(join(dir, 'right.png'), png(1280, 720, [32, 42, 32], [56, 74, 56]))
  writeFileSync(join(dir, 'fade.png'), png(1280, 720, [38, 38, 38], [38, 38, 38]))
  writeFileSync(join(dir, 'shot.png'), png(640, 360, [51, 51, 68], [51, 51, 68]))
  writeFileSync(join(dir, 'notes.md'), '# notes\nleft or right\n')
  writeFileSync(join(dir, 'report.pdf'), pdf())
  copyFileSync(join(here, 'assets', 'clip.webm'), join(dir, 'clip.webm'))
  return dir
}
