import {createHash} from 'node:crypto'
import {SCALE} from '../lib/schema.mjs'

export const color = (c) => {
  if (!c) return null
  let m = String(c).match(/^#([0-9a-f]{6})(?: a([0-9.]+))?$/i)
  if (m) return {r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16), a: m[2] ? +m[2] : 1}
  m = String(c).match(/rgba?\(([^)]+)\)/)
  if (!m) return null
  const p = m[1].split(',').map(Number)
  return {r: p[0], g: p[1], b: p[2], a: p[3] ?? 1}
}

const kindOf = (o, fill) => o.type === 'svg' ? 'icon' : o.text ? 'text' : ((fill && fill.a > 0.01) || o.borderW > 0 ? 'box' : 'other')

export function normalizeDom(rows, {board, state, env, origin = [0, 0], shot = 'capture-full.png'}) {
  const items = rows.map((o) => {
    const c = color(o.color), f = color(o.fill)
    const kind = kindOf(o, f)
    const rect = o.tight || [o.x, o.y, o.w, o.h]
    const item = {
      i: o.i, p: o.p, kind, type: o.type, text: o.text || null, x: rect[0], y: rect[1], w: rect[2], h: rect[3],
      textColor: kind === 'text' ? c : null, fill: f && f.a > 0.01 ? f : null,
      radius: o.radius, borderW: o.borderW, borderColor: color(o.borderColor), vis: !!(o.visible && o.effOpacity > 0.02),
    }
    if (o.tight) item.painted = [o.tight[2], o.tight[3]]
    if (o.px !== undefined) item.px = o.px
    if (o.weight !== undefined) item.weight = o.weight
    return item
  })
  const fp = createHash('sha256').update(JSON.stringify(env)).digest('hex').slice(0, 12)
  return {schema: 1, board, state, scale: SCALE, origin, shot, env: {...env, fp}, items}
}
