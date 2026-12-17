import {buildGaps, countClasses} from './gaps.mjs'

const KINDS = ['text', 'box', 'icon']
const pct = (v) => v === null ? 'n/a' : v.toFixed(3)
const signed = (v) => v === null ? 'n/a' : (v >= 0 ? '+' : '') + v.toFixed(3)
const signedInt = (v) => v === null ? 'n/a' : (v >= 0 ? '+' : '') + v
const shiftText = (b) => b.shiftMode === 'border' ? 'border (+' + -b.shift[0] + ',+' + -b.shift[1] + ')' : b.shift[0] === 0 && b.shift[1] === 0 ? (b.framed ? 'raw' : 'none') : '[' + b.shift[0] + ',' + b.shift[1] + ']'
const fontErrors = (r) => r.scores.env && r.scores.env.fontErrors > 0
const byState = (runs) => new Map(runs.map((r) => [r.scores.state, r]))

function pool(runs) {
  const n = {}
  for (const k of KINDS) n[k] = {n: 0, pass: 0}
  for (const r of runs) for (const k of KINDS) { n[k].n += r.scores.H2.n[k].n; n[k].pass += r.scores.H2.n[k].pass }
  const all = KINDS.reduce((a, k) => ({n: a.n + n[k].n, pass: a.pass + n[k].pass}), {n: 0, pass: 0})
  const frac = (x) => x.n ? +(x.pass / x.n).toFixed(3) : null
  const kinds = KINDS.map((k) => frac(n[k])).filter((v) => v !== null)
  return {all: frac(all), text: frac(n.text), box: frac(n.box), icon: frac(n.icon), kindMean: kinds.length ? +(kinds.reduce((a, b) => a + b, 0) / kinds.length).toFixed(3) : null}
}

function boardResult(runs, base, baseClasses, paperOf) {
  const baseOf = base && byState(base)
  const pairs = base ? runs.filter((r) => baseOf.has(r.scores.state)).map((r) => [r, baseOf.get(r.scores.state)]) : []
  const classes = {}, causes = new Map(), failing = new Set()
  for (const r of runs) {
    for (const [k, v] of Object.entries(r.scores.classes)) classes[k] = (classes[k] || 0) + v
    for (const g of r.gaps) if (g.class === 'real') causes.set(g.cause.key, (causes.get(g.cause.key) || 0) + 1)
    for (const id of r.scores.failing) failing.add(r.scores.state + '/' + id)
  }
  const H2 = pool(runs)
  const result = {
    board: runs[0].scores.board, shift: runs.map((x) => x.scores.shift).sort((a, b) => Math.abs(b[0]) + Math.abs(b[1]) - Math.abs(a[0]) - Math.abs(a[1]))[0], shiftMode: runs[0].scores.shiftMode,
    states: runs.map((r) => r.scores.state), elements: runs.reduce((a, r) => a + r.scores.elements, 0), H2, classes,
    real: classes.real || 0, roots: new Set(runs.flatMap((r) => r.gaps.filter((g) => g.class === 'real').map((g) => g.cause.root || g.cause.key))).size,
    topCauses: [...causes].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 8).map(([key, rows]) => ({key, rows})),
    delta: null, perState: null, missing: null, reclassified: null, paperChanged: false, envMatch: null, envUnknown: runs.some(fontErrors),
  }
  if (base) {
    const heads = pairs.map(([h]) => h), bases = pairs.map(([, o]) => o)
    const hH2 = pool(heads), bH2 = pool(bases), before = new Set(bases.flatMap((r) => r.scores.failing.map((id) => r.scores.state + '/' + id)))
    const now = new Set(heads.flatMap((r) => r.scores.failing.map((id) => r.scores.state + '/' + id)))
    const diff = (h, o) => h === null || o === null ? null : +(h - o).toFixed(3)
    result.delta = {kindMean: diff(hH2.kindMean, bH2.kindMean), real: heads.reduce((a, r) => a + (r.scores.classes.real || 0), 0) - bases.reduce((a, r) => a + (r.scores.classes.real || 0), 0),
      fixed: [...before].filter((x) => !now.has(x)).length, introduced: [...now].filter((x) => !before.has(x)).length, baseKindMean: bH2.kindMean}
    result.perState = Object.fromEntries(pairs.map(([h, o]) => [h.scores.state, {head: h.scores.H2.kindMean, base: o.scores.H2.kindMean, delta: diff(h.scores.H2.kindMean, o.scores.H2.kindMean)}]))
    result.missing = {inBase: runs.filter((r) => !baseOf.has(r.scores.state)).map((r) => r.scores.state), inHead: base.filter((r) => !byState(runs).has(r.scores.state)).map((r) => r.scores.state)}
    result.envUnknown = result.envUnknown || base.some(fontErrors)
    result.envMatch = !result.envUnknown && pairs.every(([h, o]) => JSON.stringify(h.scores.env) === JSON.stringify(o.scores.env))
    result.paperChanged = pairs.some(([h, o]) => h.scores.paperSha !== o.scores.paperSha)
  }
  if (baseClasses) {
    const moved = {}
    for (const r of runs) {
      const again = buildGaps({board: r.scores.board, state: r.scores.state, rows: r.rows, paper: paperOf(r), classes: baseClasses, items: r.items})
      const was = new Map(again.map((g) => [g.node, g.class]))
      for (const g of r.gaps) if (was.get(g.node) === 'real' && g.class !== 'real') moved[g.class] = (moved[g.class] || 0) + 1
    }
    result.reclassified = moved
  }
  return result
}

const headlineMode = (b) => b.framed ? 'border' : 'none'
const rank = (b) => b.shiftMode === headlineMode(b) ? 0 : b.shiftMode === 'none' ? 1 : 2

export function buildReport({head, base = null, classesOf = () => null, paperOf, info}) {
  const group = (runs) => {
    const by = new Map()
    for (const r of runs) { const k = r.scores.board + ' ' + r.scores.shiftMode; if (!by.has(k)) by.set(k, []); by.get(k).push(r) }
    return by
  }
  const baseBy = base ? group(base) : new Map()
  const boards = [...group(head)].map(([key, runs]) => {
    const b = boardResult(runs, baseBy.get(key) || null, classesOf(runs[0].scores.board), paperOf)
    b.surface = info[b.board].surface
    b.notRun = info[b.board].notRun
    b.framed = info[b.board].framed
    return b
  }).sort((a, b) => (a.board < b.board ? -1 : a.board > b.board ? 1 : 0) || rank(a) - rank(b))
  const headline = {}
  for (const b of boards) if (!headline[b.board]) headline[b.board] = {shiftMode: b.shiftMode, kindMean: b.H2.kindMean, real: b.real}
  return {schema: 1, scorer: head[0].scores.scorer, headline, boards, md: markdown(boards)}
}

function markdown(boards) {
  const lines = ['## Parity: Reflex against the Paper file', '', 'H2 is the share of Paper elements that match, averaged over text, boxes and icons. The first row of a board is its headline: the border score when the board has a measured window frame, the raw score when it has none. A raw row has no registration. This report never blocks a merge.', '']
  lines.push('| board | surface | shift | H2 kindMean | delta | real | delta | root causes | fixed | new | NOT RUN states |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const b of boards) {
    const d = b.delta
    lines.push('| ' + [b.board, b.surface, shiftText(b), pct(b.H2.kindMean), d ? signed(d.kindMean) : 'n/a', b.real, d ? signedInt(d.real) : 'n/a', b.roots, d ? d.fixed : 'n/a', d ? d.introduced : 'n/a', b.notRun].join(' | ') + ' |')
  }
  for (const b of boards) {
    lines.push('', '**' + b.board + ' ' + shiftText(b) + '** classes: ' + Object.entries(b.classes).map(([k, v]) => k + ' ' + v).join(', ') + (b.paperChanged ? '. paper changed' : ''))
    if (b.topCauses.length) lines.push('Top causes by rows: ' + b.topCauses.map((c) => c.key + ' (' + c.rows + ')').join(', '))
    if (b.reclassified) {
      const moved = Object.entries(b.reclassified).map(([k, v]) => v + ' ' + k)
      lines.push('reclassified real -> ' + (moved.length ? moved.join(', ') : 'none'))
    }
    if (b.missing && b.missing.inBase.length) lines.push('base has no state ' + b.missing.inBase.join(', ') + ', so it is not in the delta')
    if (b.missing && b.missing.inHead.length) lines.push('head has no state ' + b.missing.inHead.join(', ') + ' that the base has, so it is not in the delta')
    if (b.envUnknown) lines.push('font lookup failed in a capture (fontErrors in env.json), so the environment is unknown and the fonts may differ between base and head')
    else if (b.envMatch === false) lines.push('env changed between base and head, so the delta compares different environments (base ' + pct(b.delta.baseKindMean) + ', head ' + pct(b.H2.kindMean) + ')')
  }
  return lines.join('\n') + '\n'
}
