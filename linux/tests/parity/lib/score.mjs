import {crop, rmse} from './png.mjs'
import {SCALE} from './schema.mjs'

export const SCORER = 'h2-1'
export const TOL = {pos: 1.5, size: 2, color: 10, font: 0.5, weight: 100, radius: 1.5, border: 1}
export const PTOL = {text: 0.45, box: 0.06, icon: 0.3}
const KINDS = ['text', 'box', 'icon']
const MIN_OWN_PIXELS = 12
const MAX_ALIGN_CSS = 10

export const norm = (s) => (s || '').replace(/[\u2019\u2018]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\u2026/g, '...').replace(/\s+/g, ' ').trim()

const hex = (c) => {
  const m = c && String(c).match(/^#([0-9a-f]{6})$/i)
  return m ? {r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16), a: 1} : null
}
const over = (c, bg) => !c ? null : {r: c.r * c.a + bg.r * (1 - c.a), g: c.g * c.a + bg.g * (1 - c.a), b: c.b * c.a + bg.b * (1 - c.a)}
const dC = (a, b) => {
  if (!a || !b) return null
  const d = Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b))
  return Number.isNaN(d) ? null : d
}
const area = (r) => Math.max(0, r.w) * Math.max(0, r.h)
const iou = (a, b) => {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y), x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h)
  const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  return i / (area(a) + area(b) - i || 1)
}
const median = (a) => a.length ? a.sort((x, y) => x - y)[a.length >> 1] : 0
const fixed = (v, n = 2) => +v.toFixed(n)

export function shiftLabel(shift) {
  return shift === 'none' || shift === 'auto' || shift === 'border' ? shift : 'shift-' + shift[0] + '_' + shift[1]
}

export function parseShift(arg) {
  if (!arg || arg === 'none' || arg === 'auto' || arg === 'border') return arg || 'none'
  const m = String(arg).match(/^(-?[0-9.]+),(-?[0-9.]+)$/)
  if (!m) throw new Error('--shift takes none, auto, border or DX,DY, not ' + arg)
  return [+m[1], +m[2]]
}

function liveItems(capture, origin) {
  const live = capture.items.filter((o) => o.vis && o.kind !== 'other').map((o) => ({...o, rx: o.x - origin[0], ry: o.y - origin[1]}))
  const tw = (o) => (o.painted && o.painted[0]) ? o.painted[0] : o.w
  const texts = live.filter((o) => o.kind === 'text').sort((a, b) => a.ry - b.ry || a.rx - b.rx)
  for (let i = 0; i < texts.length; i++) {
    let acc = {...texts[i]}
    for (let j = i + 1; j < texts.length && j < i + 6; j++) {
      const n = texts[j], gap = n.rx - (acc.rx + tw(acc))
      if (Math.abs(n.ry - texts[i].ry) < 2.5 && gap >= -1 && gap <= 8) {
        const w = n.rx + tw(n) - acc.rx
        acc = {...acc, text: acc.text + n.text, w, painted: [w, acc.painted && acc.painted[1]], merged: true}
        live.push({...acc})
      } else break
    }
  }
  return live
}

function autoShift(paperEls, live, ignore, T) {
  const dxs = [], dys = []
  for (const e of paperEls.filter((q) => q.kind === 'text' && q.painted && !ignore.has(q.id))) {
    const t = norm(e.text), tt = e.tight || [e.x, e.y, e.w, e.h]
    const hit = live.filter((o) => o.kind === 'text' && !o.merged && norm(o.text) === t)
    if (hit.length !== 1 || paperEls.filter((q) => q.kind === 'text' && norm(q.text) === t).length !== 1) continue
    dxs.push(hit[0].rx - tt[0]); dys.push(hit[0].ry + hit[0].h / 2 - (tt[1] + tt[3] / 2))
  }
  const sx = median(dxs), sy = median(dys)
  return dxs.length >= 3 && (Math.abs(sx) > T.pos || Math.abs(sy) > T.pos) ? [sx, sy] : [0, 0]
}

export function iconBox(e, [pnw, pnh]) {
  const x = Math.max(0, Math.round(e.x * SCALE)), y = Math.max(0, Math.round(e.y * SCALE))
  return [x, y, Math.max(3, Math.min(pnw - x, Math.round(e.w * SCALE))), Math.max(3, Math.min(pnh - y, Math.round(e.h * SCALE)))]
}

export function scoreState({paper, capture, tol = {}, ptol = {}, ignore = [], shift = 'none', frame = null, shot = null, sprite = null}) {
  const T = {...TOL, ...tol}, PT = {...PTOL, ...ptol}, S = capture.scale
  const dotMax = capture.rules ? capture.rules.dotBoxMax : null
  if (!capture.origin) throw new Error('capture has no origin')
  const origin = capture.origin
  const skip = new Set(ignore)
  const byI = new Map(capture.items.map((o) => [o.i, o]))
  const bgOf = (o) => {
    const fills = []
    for (let n = byI.get(o.p); n; n = byI.get(n.p)) if (n.fill && n.fill.a > 0.01) fills.push(n.fill)
    return fills.reverse().reduce((bg, f) => over(f, bg), {r: 0, g: 0, b: 0})
  }
  const P_ = paper.elements.map((e) => ({...e, painted: e.kind === 'text' || e.kind === 'icon' || e.fillA > 0.01 || e.border > 0}))
  const pById = new Map(P_.map((e) => [e.id, e]))
  const pBg = (e) => {
    const fills = []
    for (let n = pById.get(e.parent); n; n = pById.get(n.parent)) if (n.fill && n.fillA > 0.01) fills.push({...hex(n.fill), a: n.fillA})
    return fills.reverse().reduce((bg, f) => over(f, bg), {r: 0, g: 0, b: 0})
  }
  const live = liveItems(capture, origin)
  if (shift === 'border' && !frame) throw new Error('the board has no frame, so there is no border column')
  const inset = shift === 'border' ? frame.border : 0
  const applied = shift === 'none' ? [0, 0] : shift === 'auto' ? autoShift(P_, live, skip, T) : shift === 'border' ? [-inset, -inset] : shift
  for (const o of live) { o.rx -= applied[0]; o.ry -= applied[1] }

  const rows = []
  for (const e0 of P_.filter((e) => e.painted && !skip.has(e.id))) {
    let e = e0
    const row = {id: e.id, name: e.name, kind: e.kind, text: e.text, paper: {x: e.x, y: e.y, w: e.w, h: e.h, fill: e.fill, fillA: e.fillA, textColor: e.textColor, fontSize: e.fontSize, fontWeight: e.fontWeight, radius: e.radius}}
    const fails = []
    let m = null
    if (e.kind === 'text' && e.tight) e = {...e, x: e.tight[0], y: e.tight[1], w: e.tight[2], h: e.tight[3]}
    const pr = {x: e.x, y: e.y, w: e.w, h: e.h}
    if (e.kind === 'text') {
      const t = norm(e.text)
      const near = (o) => Math.hypot(o.rx - e.x, o.ry - e.y)
      m = live.filter((o) => o.kind === 'text' && norm(o.text) === t).sort((a, b) => near(a) - near(b))[0]
      if (!m) {
        const part = live.filter((o) => o.kind === 'text' && (norm(o.text).includes(t) || (t.includes(norm(o.text)) && norm(o.text).length > 3)))
        m = part.sort((a, b) => near(a) - near(b))[0]
        row.textState = m ? 'partial' : 'missing'
        fails.push(m ? 'text' : 'missing')
      } else row.textState = 'exact'
    } else {
      const kindMatch = (o) => e.kind === 'icon' ? o.kind === 'icon' || (o.kind === 'text' && norm(o.text).length <= 2) || (dotMax !== null && o.kind === 'box' && o.w <= dotMax && o.h <= dotMax) : o.kind === 'box'
      const cands = live.filter(kindMatch).map((o) => ({o, v: iou(pr, {x: o.rx, y: o.ry, w: o.w, h: o.h})})).filter((c) => c.v >= (e.kind === 'icon' ? 0.2 : 0.35)).sort((a, b) => b.v - a.v)
      m = cands[0] && cands[0].o
      if (!m) fails.push('missing')
    }
    if (m) {
      const dl = m.rx - e.x, dr = (m.rx + m.w) - (e.x + e.w), dm = (m.rx + m.w / 2) - (e.x + e.w / 2)
      const corner = e.kind === 'icon' && m.anchor === 'topleft'
      const dx = e.kind === 'text' ? [dl, dr, dm].sort((a, b) => Math.abs(a) - Math.abs(b))[0] : e.kind === 'icon' ? (corner ? dl : dm) : dl
      const dy = e.kind === 'text' ? ((m.ry + m.h / 2) - (e.y + e.h / 2)) : e.kind === 'icon' ? (corner ? m.ry - e.y : (m.ry + m.h / 2) - (e.y + e.h / 2)) : (m.ry - e.y)
      const lw = e.kind === 'text' ? (m.painted && m.painted[0] ? m.painted[0] : m.w) : m.w
      row.live = {i: m.i, type: m.type, x: fixed(m.rx), y: fixed(m.ry), w: fixed(m.w), h: fixed(m.h), text: m.text, px: m.px, weight: m.weight, radius: m.radius, textColor: m.textColor, fill: m.fill}
      row.d = {x: fixed(dx), y: fixed(dy), w: fixed(lw - e.w), h: fixed(m.h - e.h)}
      if (Math.abs(dx) > T.pos) fails.push('x')
      if (Math.abs(dy) > T.pos) fails.push('y')
      if (e.kind === 'box') { if (Math.abs(m.w - e.w) > T.size) fails.push('w'); if (Math.abs(m.h - e.h) > T.size) fails.push('h') }
      else if (e.w > 12 && Math.abs(lw - e.w) > Math.max(T.size, 0.06 * e.w) && row.textState === 'exact') fails.push('w')
      if (e.kind === 'text') {
        const cp = over({...hex(e.textColor), a: e.textA ?? 1}, pBg(e)), cl = over(m.textColor, bgOf(m))
        const dc = dC(cp, cl)
        row.d.color = dc === null ? 255 : fixed(dc, 1)
        if (row.d.color > T.color) fails.push('color')
        if (m.px !== undefined) { row.d.px = fixed(m.px - e.fontSize); if (Math.abs(row.d.px) > T.font) fails.push('fontSize') }
        if (m.weight !== undefined) { row.d.weight = m.weight - e.fontWeight; if (Math.abs(row.d.weight) > T.weight) fails.push('weight') }
      } else if (e.kind === 'box') {
        const cp = e.fillA > 0.01 ? over({...hex(e.fill), a: e.fillA}, pBg(e)) : null, cl = m.fill ? over(m.fill, bgOf(m)) : null
        if (cp || cl) { const dc = dC(cp, cl); row.d.color = dc === null ? 255 : fixed(dc, 1); if (row.d.color > T.color) fails.push('fill') }
        row.d.radius = fixed(m.radius - e.radius)
        if (Math.abs(row.d.radius) > T.radius) fails.push('radius')
        if (e.border || m.borderW) { row.d.border = fixed(m.borderW - e.border); if (Math.abs(row.d.border) > T.border) fails.push('border') }
      }
    }
    row.S = {pass: fails.length === 0, fails}
    rows.push(row)
  }

  const card = shot && crop(shot, Math.round((origin[0] - inset) * S), Math.round((origin[1] - inset) * S), paper.px[0], paper.px[1])
  const glyph = (e, dx, dy) => {
    const [x, y, w, h] = iconBox(e, paper.px)
    const ref = crop(sprite, e.sprite[0], e.sprite[1], w, h)
    return rmse(ref, crop(card, Math.max(0, x + Math.round(dx * S)), Math.max(0, y + Math.round(dy * S)), w, h))
  }
  for (const row of rows) {
    const e = pById.get(row.id)
    if (e.kind === 'icon' && e.sprite && card && iconBox(e, paper.px)[2] * iconBox(e, paper.px)[3] >= MIN_OWN_PIXELS) {
      const aligned = row.live && Math.abs(row.d.x) <= MAX_ALIGN_CSS && Math.abs(row.d.y) <= MAX_ALIGN_CSS
      if (aligned) { const r = glyph(e, row.d.x, row.d.y); row.PA = {rmse: r, pass: r <= PT.icon} }
      else if (row.S.pass) { const r = glyph(e, 0, 0); row.P = {rmse: r, pass: r <= PT.icon} }
    }
    const pixels = row.PA || row.P
    row.H2 = {pass: row.S.pass && (!pixels || pixels.pass), via: e.kind === 'icon' ? 'S+PA' : 'S'}
  }

  const frac = (kind) => {
    const xs = rows.filter((r) => !kind || r.kind === kind)
    return xs.length ? fixed(xs.filter((r) => r.H2.pass).length / xs.length, 3) : null
  }
  const H2 = {all: frac(), text: frac('text'), box: frac('box'), icon: frac('icon'), n: {}}
  for (const k of KINDS) { const xs = rows.filter((r) => r.kind === k); H2.n[k] = {n: xs.length, pass: xs.filter((r) => r.H2.pass).length} }
  const means = KINDS.map((k) => H2[k]).filter((v) => v !== null)
  H2.kindMean = means.length ? fixed(means.reduce((a, b) => a + b, 0) / means.length, 3) : null
  return {rows, shift: applied.map((v) => fixed(v)), H2}
}
