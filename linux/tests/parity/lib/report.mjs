import {buildGaps, countClasses} from './gaps.mjs'

const KINDS = ['text', 'box', 'icon']
const pct = (v) => v === null ? 'n/a' : v.toFixed(3)
const signed = (v) => v === null ? 'n/a' : (v >= 0 ? '+' : '') + v.toFixed(3)
const signedInt = (v) => v === null ? 'n/a' : (v >= 0 ? '+' : '') + v
const shiftText = (s) => s[0] === 0 && s[1] === 0 ? 'none' : '[' + s[0] + ',' + s[1] + ']'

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
  const classes = {}, causes = new Map(), failing = new Set()
  for (const r of runs) {
    for (const [k, v] of Object.entries(r.scores.classes)) classes[k] = (classes[k] || 0) + v
    for (const g of r.gaps) if (g.class === 'real') causes.set(g.cause.key, (causes.get(g.cause.key) || 0) + 1)
    for (const id of r.scores.failing) failing.add(r.scores.state + '/' + id)
  }
  const H2 = pool(runs)
  const result = {
    board: runs[0].scores.board, shift: runs[0].scores.shift, shiftMode: runs[0].scores.shiftMode,
    states: runs.map((r) => r.scores.state), elements: runs.reduce((a, r) => a + r.scores.elements, 0), H2, classes,
    real: classes.real || 0, roots: new Set(runs.flatMap((r) => r.gaps.filter((g) => g.class === 'real').map((g) => g.cause.root || g.cause.key))).size,
    topCauses: [...causes].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 8).map(([key, rows]) => ({key, rows})),
    delta: null, reclassified: null, paperChanged: false,
    envMatch: base ? base.every((b, i) => runs[i] && JSON.stringify(b.scores.env) === JSON.stringify(runs[i].scores.env)) : null,
  }
  if (base) {
    const bH2 = pool(base), before = new Set(base.flatMap((r) => r.scores.failing.map((id) => r.scores.state + '/' + id)))
    const bReal = base.reduce((a, r) => a + (r.scores.classes.real || 0), 0)
    result.delta = {kindMean: bH2.kindMean === null || H2.kindMean === null ? null : +(H2.kindMean - bH2.kindMean).toFixed(3), real: result.real - bReal,
      fixed: [...before].filter((x) => !failing.has(x)).length, introduced: [...failing].filter((x) => !before.has(x)).length}
    result.paperChanged = base.some((b, i) => runs[i] && b.scores.paperSha !== runs[i].scores.paperSha)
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

export function buildReport({head, base = null, baseClasses = null, paperOf, info}) {
  const group = (runs) => {
    const by = new Map()
    for (const r of runs) { const k = r.scores.board + ' ' + r.scores.shiftMode; if (!by.has(k)) by.set(k, []); by.get(k).push(r) }
    return by
  }
  const baseBy = base ? group(base) : new Map()
  const boards = [...group(head)].map(([key, runs]) => {
    const b = boardResult(runs, baseBy.get(key) || null, baseClasses, paperOf)
    b.surface = info[b.board].surface
    b.notRun = info[b.board].notRun
    return b
  })
  return {schema: 1, scorer: head[0].scores.scorer, boards, md: markdown(boards)}
}

function markdown(boards) {
  const lines = ['## Parity: Reflex against the Paper file', '', 'H2 is the share of Paper elements that match, averaged over text, boxes and icons. The headline has no shift. A row with a shift is a registration, not the headline. This report never blocks a merge.', '']
  lines.push('| board | surface | shift | H2 kindMean | delta | real | delta | root causes | fixed | new | NOT RUN states |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const b of boards) {
    const d = b.delta
    lines.push('| ' + [b.board, b.surface, shiftText(b.shift), pct(b.H2.kindMean), d ? signed(d.kindMean) : 'n/a', b.real, d ? signedInt(d.real) : 'n/a', b.roots, d ? d.fixed : 'n/a', d ? d.introduced : 'n/a', b.notRun].join(' | ') + ' |')
  }
  for (const b of boards) {
    lines.push('', '**' + b.board + '** classes: ' + Object.entries(b.classes).map(([k, v]) => k + ' ' + v).join(', ') + (b.paperChanged ? '. paper changed' : ''))
    if (b.topCauses.length) lines.push('Top causes by rows: ' + b.topCauses.map((c) => c.key + ' (' + c.rows + ')').join(', '))
    if (b.reclassified) {
      const moved = Object.entries(b.reclassified).map(([k, v]) => v + ' ' + k)
      lines.push('reclassified real -> ' + (moved.length ? moved.join(', ') : 'none'))
    }
    if (b.envMatch === false) lines.push('env changed between base and head, so the delta compares different environments')
  }
  return lines.join('\n') + '\n'
}
