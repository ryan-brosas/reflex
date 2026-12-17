import {norm} from './score.mjs'

const hexOf = (c) => c && '#' + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')
const round = (v) => Math.round(v)
const ref = (src, patterns) => src.startsWith('$') ? patterns[src.slice(1)] : src

function context(paper) {
  const byId = new Map(paper.elements.map((e) => [e.id, e]))
  const ancestors = (e) => {
    const out = []
    for (let n = byId.get(e.parent); n; n = byId.get(n.parent)) out.push(n)
    return out
  }
  const ctxText = (e) => e.text || (paper.elements.find((q) => q.text && (q.parent === e.id || q.parent === e.parent)) || {}).text || ''
  return {byId, ancestors, ctxText}
}

const within = (v, range) => v !== undefined && v !== null && v >= range[0] && v <= range[1]

function matches(m, c, patterns, ctx) {
  const flags = m.cs ? '' : 'i'
  if (m.kind && m.kind !== c.row.kind) return false
  if (m.exact !== undefined && (c.row.textState === 'exact') !== m.exact) return false
  if (m.only && !c.row.S.fails.every((f) => m.only.includes(f))) return false
  if (m.dx && !within(c.row.d && c.row.d.x, m.dx)) return false
  if (m.dyAbsMin !== undefined && !(c.row.d && Math.abs(c.row.d.y) >= m.dyAbsMin)) return false
  if (m.paper) {
    const p = c.row.paper
    if ((m.paper.maxY !== undefined && p.y > m.paper.maxY) || (m.paper.maxW !== undefined && p.w > m.paper.maxW) ||
      (m.paper.maxH !== undefined && p.h > m.paper.maxH) || (m.paper.minH !== undefined && p.h < m.paper.minH)) return false
  }
  if (m.node && m.node !== c.row.id) return false
  if (m.field && ![].concat(m.field).includes(c.field)) return false
  if (m.text && !new RegExp(ref(m.text, patterns), flags).test(c.row.text || '')) return false
  if (m.ctxText && !new RegExp(ref(m.ctxText, patterns), 'i').test(c.ctxText)) return false
  if (m.ancestorText) {
    const re = new RegExp(ref(m.ancestorText.re, patterns), 'i')
    const near = ctx.ancestors(c.element).slice(0, m.ancestorText.depth)
    const under = (q, a) => q.parent === a.id || (m.ancestorText.deep && ctx.byId.get(q.parent)?.parent === a.id)
    if (!near.some((a) => c.paper.elements.some((q) => under(q, a) && q.text && re.test(q.text)))) return false
  }
  return true
}

const sideOf = (r) => ({x: r.paper.x, y: r.paper.y, w: r.paper.w, h: r.paper.h, text: r.text, fill: r.paper.fill, textColor: r.paper.textColor, fontSize: r.paper.fontSize, weight: r.paper.fontWeight, radius: r.paper.radius})
const liveSide = (l) => l && ({x: l.x, y: l.y, w: l.w, h: l.h, text: l.text, type: l.type, fill: hexOf(l.fill), textColor: hexOf(l.textColor), fontSize: l.px, weight: l.weight, radius: l.radius})

export function causeOf(row, ancestorFails, hidden) {
  const f = row.S.fails
  const d = row.d || {}
  const live = row.live
  if (f.includes('missing')) return {family: 'missing', key: hidden ? 'missing:hidden' : 'missing:unexplained'}
  if (f.includes('text')) return {family: 'text', key: 'text:' + row.text}
  if (row.S.pass) return {family: 'glyph', key: 'glyph:' + (row.name || row.id)}
  if (f.includes('fontSize')) return {family: 'type', key: 'type:font:' + row.paper.fontSize + '->' + live.px}
  if (f.includes('weight')) return {family: 'type', key: 'type:weight:' + row.paper.fontWeight + '->' + live.weight}
  if (f.includes('color') || f.includes('fill')) {
    const want = row.kind === 'text' ? row.paper.textColor : row.paper.fill
    return {family: 'palette', key: 'palette:' + want + '->' + hexOf(row.kind === 'text' ? live.textColor : live.fill)}
  }
  if (f.includes('radius')) return {family: 'shape', key: 'shape:radius:' + row.paper.radius + '->' + live.radius}
  if (f.includes('border')) return {family: 'shape', key: 'shape:border'}
  if (f.includes('w') || f.includes('h')) return {family: 'size', key: 'size:' + f.filter((x) => x === 'w' || x === 'h').join('')}
  const key = 'offset:' + round(d.x) + ',' + round(d.y)
  return ancestorFails ? {family: 'offset', key, root: ancestorFails} : {family: 'offset', key}
}

export function buildGaps({board, state, rows, paper, classes, items}) {
  const ctx = context(paper)
  const failing = new Map(rows.filter((r) => !r.H2.pass).map((r) => [r.id, r]))
  const hiddenTexts = new Set((items || []).filter((o) => !o.vis && o.text).map((o) => norm(o.text)))
  const gaps = []
  for (const row of failing.values()) {
    const element = ctx.byId.get(row.id)
    const field = row.S.fails[0] || 'glyph'
    const c = {row, element, field, paper, ctxText: ctx.ctxText(element)}
    let root
    for (const a of ctx.ancestors(element)) {
      const up = failing.get(a.id)
      if (up && up.d && row.d && Math.abs(up.d.x - row.d.x) <= 0.5 && Math.abs(up.d.y - row.d.y) <= 0.5 && up.S.fails.every((f) => f === 'x' || f === 'y')) { root = a.id; break }
    }
    const rule = classes.rules.find((r) => matches(r.match, c, classes.patterns, ctx))
    let cause = rule && rule.cause ? rule.cause : causeOf(row, root, row.kind === 'text' && hiddenTexts.has(norm(row.text)))
    if (rule && rule.class === 'fixture' && cause.family === 'missing') cause = {family: 'missing', key: 'missing:data'}
    const note = rule ? rule.note + (rule.lacks ? ' (the disposable reflexd lacks ' + rule.lacks + ')' : '') : 'differs from Paper: ' + (row.S.fails.join('+') || 'glyph')
    gaps.push({
      board, state, node: row.id, kind: row.kind, fails: row.S.fails.length ? row.S.fails : ['glyph'],
      paper: sideOf(row), live: liveSide(row.live) || null, d: row.d || null,
      class: rule ? rule.class : 'real', cause, note,
    })
  }
  return gaps
}

export function countClasses(gaps) {
  const out = {}
  for (const g of gaps) out[g.class] = (out[g.class] || 0) + 1
  return out
}
