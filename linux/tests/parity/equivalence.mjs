import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const here = new URL('.', import.meta.url).pathname
const out = process.argv[2] || mkdtempSync(join(tmpdir(), 'parity-eq-'))
const load = (f) => JSON.parse(readFileSync(here + f, 'utf8'))
const iconTol = 1e-4
const edge = 0.3
const failures = []
const must = (ok, msg) => { if (!ok) failures.push(msg) }

const gaps = load('fixtures/15a/old/gaps.json')
const laneArtifacts = {
  a4KB: 'a 6 px status dot: the lane scored it with its frozen shift [38.5,-0.78], found it missing there, and so called it fixture',
  a4MY: 'a 7 px status dot: same lane artifact',
}
const modes = [
  {name: 'none', args: ['--shift', 'none'], old: 'none', gaps: gaps.none, kindMean: 0, classes: {real: 84, fixture: 20, choice: 2}, artifacts: laneArtifacts},
  {name: 'lane', args: ['--shift', '38.5,-0.78'], old: 'lane', gaps: null, kindMean: 0.017, classes: null},
  {name: 'auto', args: ['--shift', 'auto'], old: 'auto', gaps: null, kindMean: 0.637, classes: null},
  {name: 'frame', args: ['--shift', '0,-2'], old: 'frame', gaps: gaps.frame, kindMean: 0.617, classes: {real: 21, fixture: 19, choice: 2}, artifacts: {}},
]
const summary = {rows: 0, mismatches: 0, kindMean: {}, iconMaxDelta: 0, iconsCompared: 0, nearThreshold: [], classes: {}, laneArtifacts: []}

for (const m of modes) {
  const dir = join(out, m.name)
  execFileSync('node', [here + 'parity.mjs', 'score', '15a', here + 'fixtures/15a', '--out', dir, ...m.args], {stdio: ['ignore', 'ignore', 'inherit']})
  const rows = JSON.parse(readFileSync(dir + '/table.json', 'utf8'))
  const scores = JSON.parse(readFileSync(dir + '/scores.json', 'utf8'))
  const old = load('fixtures/15a/old/' + m.old + '.json')
  const byId = new Map(rows.map((r) => [r.id, r]))
  must(rows.length === old.rows.length, m.name + ': ' + rows.length + ' rows, old table has ' + old.rows.length)
  for (const o of old.rows) {
    const r = byId.get(o.id)
    summary.rows++
    if (!r) { summary.mismatches++; must(false, m.name + ' ' + o.id + ': row missing'); continue }
    const sameFails = JSON.stringify(r.S.fails) === JSON.stringify(o.S.fails)
    if (r.H2.pass !== o.H2.pass || r.S.pass !== o.S.pass || !sameFails) {
      summary.mismatches++
      must(false, m.name + ' ' + o.id + ': H2 ' + r.H2.pass + ' vs old ' + o.H2.pass + ', S.fails ' + r.S.fails + ' vs ' + o.S.fails)
    }
    if (o.kind === 'icon' && o.PA) {
      summary.iconsCompared++
      const delta = Math.abs((r.PA ? r.PA.rmse : NaN) - o.PA.rmse)
      if (!(delta <= iconTol)) must(false, m.name + ' ' + o.id + ': icon PA ' + (r.PA && r.PA.rmse) + ' vs old ' + o.PA.rmse)
      else summary.iconMaxDelta = Math.max(summary.iconMaxDelta, delta)
      if (Math.abs(r.PA.rmse - edge) <= 0.01) summary.nearThreshold.push(m.name + ' ' + o.id + ' PA ' + r.PA.rmse.toFixed(4))
    }
  }
  const km = scores.H2.kindMean
  summary.kindMean[m.name] = km
  must(+km.toFixed(3) === m.kindMean, m.name + ': kindMean ' + km + ', expected ' + m.kindMean)
  if (m.gaps) {
    const g = JSON.parse(readFileSync(dir + '/gaps.json', 'utf8')).gaps
    const lane = new Map(m.gaps.map((x) => [x.node, x.class]))
    const counts = {}
    for (const x of g) if (x.class !== 'annotation') counts[x.class] = (counts[x.class] || 0) + 1
    summary.classes[m.name] = counts
    for (const k of Object.keys(m.classes)) must(counts[k] === m.classes[k], m.name + ': class ' + k + ' ' + counts[k] + ', lane ' + m.classes[k])
    for (const x of g) {
      if (x.class === 'annotation' || lane.get(x.node) === x.class) continue
      if (lane.get(x.node) === 'fixture' && x.class === 'real' && m.artifacts[x.node]) summary.laneArtifacts.push(m.name + ' ' + x.node + ' ' + x.class + ' (lane: fixture): ' + m.artifacts[x.node])
      else must(false, m.name + ' ' + x.node + ': class ' + x.class + ' vs lane ' + lane.get(x.node))
    }
    must(g.filter((x) => x.class !== 'annotation').length === m.gaps.length, m.name + ': ' + g.length + ' gaps, lane ' + m.gaps.length)
  }
}

must(summary.iconsCompared >= 15, 'only ' + summary.iconsCompared + ' icon comparisons')
console.log(JSON.stringify(summary, null, 1))
if (process.argv[3]) writeFileSync(process.argv[3], JSON.stringify(summary, null, 1))
for (const f of failures.slice(0, 20)) console.error('FAIL ' + f)
if (failures.length) { console.error(failures.length + ' equivalence failures'); process.exit(1) }
