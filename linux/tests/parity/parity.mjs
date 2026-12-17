#!/usr/bin/env node
import {execFileSync} from 'node:child_process'
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {normalizeDom} from './adapters/dom.mjs'
import {buildGaps, countClasses} from './lib/gaps.mjs'
import {decodePng} from './lib/png.mjs'
import {buildReport} from './lib/report.mjs'
import {SCORER, parseShift, scoreState, shiftLabel} from './lib/score.mjs'
import {checkRoot, readJson, sha256, validate} from './lib/schema.mjs'

const root = new URL('.', import.meta.url).pathname.replace(/\/$/, '')
const outRoot = () => process.env.PARITY_OUT || '/tmp/reflex-parity'

const USAGE = `usage: parity.mjs VERB
  score BOARD RUNDIR [--state ID] [--shift none|auto|DX,DY] [--out DIR]
      score a saved capture (dom.json, capture-full.png, env.json in RUNDIR) against the frozen Paper node
  report DIR... [--base DIR]... [--base-classes FILE] [--out DIR]
      write report.json and summary.md from score output; always exits 0 on a score drop
  check
      validate the committed data: schema, MANIFEST sums, size budget, proof for any shift
  freeze
      dev only: rebuild paper/ from the sealed Paper spec in PARITY_SPEC (needs Chromium)`

function parseArgs(argv) {
  const pos = [], flags = {}
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { pos.push(argv[i]); continue }
    const key = argv[i].slice(2)
    const val = argv[++i]
    if (val === undefined) throw new Error('--' + key + ' needs a value')
    ;(flags[key] ||= []).push(val)
  }
  return {pos, flags}
}

const fail = (msg) => { console.error(msg); process.exit(1) }
const writeJson = (file, value, indent) => writeFileSync(file, JSON.stringify(value, null, indent) + '\n')

function loadBoard(id) {
  const dir = join(root, 'boards', id)
  if (!existsSync(dir)) fail('no board ' + id + ' under boards/')
  return {board: readJson(join(dir, 'board.json')), states: readJson(join(dir, 'states.json')), classes: readJson(join(dir, 'classes.json'))}
}

const paperFile = (board, node) => join(root, 'paper', board.artboard, node + '.json')

function score(pos, flags) {
  const [id, runDir] = pos
  if (!id || !runDir) fail(USAGE)
  const t0 = Date.now()
  const {board, states, classes} = loadBoard(id)
  const state = flags.state ? states.states.find((s) => s.id === flags.state[0]) : states.states[0]
  if (!state || (!flags.state && states.states.length > 1)) fail('board ' + id + ' has states ' + states.states.map((s) => s.id).join(', ') + ', pick one with --state')
  if (board.kind !== 'dom') fail('board ' + id + ' needs the ' + board.kind + ' adapter, which is not built yet')
  const paperPath = paperFile(board, state.node)
  const paper = readJson(paperPath)
  const paperErrors = validate('paperNode', paper)
  if (paperErrors.length) fail(paperErrors.join('\n'))
  const env = readJson(join(runDir, 'env.json'))
  const capture = normalizeDom(readJson(join(runDir, 'dom.json')), {board: id, state: state.id, env})
  const shot = decodePng(readFileSync(join(runDir, capture.shot)))
  const sprite = paper.icons ? decodePng(readFileSync(join(root, 'paper', board.artboard, paper.icons))) : null
  const shift = parseShift(flags.shift && flags.shift[0])
  const result = scoreState({paper, capture, tol: board.tol, ptol: board.ptol, ignore: [...(board.ignore || []), ...(state.ignore || [])], shift, shot, sprite})
  const gaps = buildGaps({board: id, state: state.id, rows: result.rows, paper, classes, items: capture.items})
  const classCounts = countClasses(gaps)
  const scores = {
    schema: 1, scorer: SCORER, board: id, state: state.id, node: state.node, elements: result.rows.length, shift: result.shift, shiftMode: shiftLabel(shift),
    H2: result.H2, classes: classCounts, roots: new Set(gaps.filter((g) => g.class === 'real').map((g) => g.cause.root || g.cause.key)).size,
    failing: result.rows.filter((r) => !r.H2.pass).map((r) => r.id), paperSha: sha256(readFileSync(paperPath)), env: capture.env, runtimeMs: Date.now() - t0,
  }
  for (const [name, shape, value] of [['capture', 'capture', capture], ['scores', 'scores', scores]]) {
    const errors = validate(shape, value)
    if (errors.length) fail('scorer produced a bad ' + name + ': ' + errors.slice(0, 5).join('; '))
  }
  const out = flags.out ? flags.out[0] : join(outRoot(), id, state.id, shiftLabel(shift))
  mkdirSync(out, {recursive: true})
  writeJson(join(out, 'capture.json'), capture)
  writeJson(join(out, 'table.json'), result.rows)
  writeJson(join(out, 'scores.json'), scores, 1)
  writeJson(join(out, 'gaps.json'), {schema: 1, board: id, state: state.id, shift: result.shift, counts: classCounts, gaps}, 1)
  console.log(JSON.stringify({board: id, state: state.id, shift: scores.shiftMode, elements: scores.elements, H2: {all: result.H2.all, text: result.H2.text, box: result.H2.box, icon: result.H2.icon, kindMean: result.H2.kindMean}, classes: classCounts, ms: scores.runtimeMs, out}))
}

function loadRun(dir) {
  const read = (f) => readJson(join(dir, f))
  const scores = read('scores.json')
  return {dir, scores, rows: read('table.json'), gaps: read('gaps.json').gaps, items: read('capture.json').items}
}

function report(pos, flags) {
  if (!pos.length) fail(USAGE)
  const head = pos.map(loadRun)
  const base = flags.base ? flags.base.map(loadRun) : null
  const boards = new Map(), info = {}
  for (const r of head) {
    const {board, states} = loadBoard(r.scores.board)
    info[r.scores.board] = {surface: board.surface, notRun: states.states.filter((s) => s.notRun).length}
    boards.set(r.scores.board, board)
  }
  const paperOf = (r) => readJson(paperFile(boards.get(r.scores.board), r.scores.node))
  const baseClasses = flags['base-classes'] ? readJson(flags['base-classes'][0]) : null
  const result = buildReport({head, base, baseClasses, paperOf, info})
  const out = flags.out ? flags.out[0] : join(outRoot(), 'report')
  mkdirSync(out, {recursive: true})
  const {md, ...json} = result
  writeJson(join(out, 'report.json'), json, 1)
  writeFileSync(join(out, 'summary.md'), md)
  process.stdout.write(md)
}

function check() {
  const pack = (dir) => +execFileSync('sh', ['-c', 'tar czf - -C "$1" . | wc -c', 'sh', dir]).toString().trim()
  const errors = checkRoot(root, pack)
  const stray = []
  const walk = (dir) => { for (const e of readdirSync(dir, {withFileTypes: true})) { const p = join(dir, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.json')) stray.push(p) } }
  walk(root)
  for (const f of stray) { try { JSON.parse(readFileSync(f, 'utf8')) } catch (e) { errors.push(f.slice(root.length + 1) + ': ' + e.message) } }
  if (errors.length) { for (const e of errors) console.error('FAIL ' + e); process.exit(1) }
  console.log('parity data ok: ' + stray.length + ' JSON files, schema, MANIFEST sums and size budget')
}

async function freeze() {
  const {findChromium, findPlaywright, freezeNodes} = await import('./lib/freeze.mjs')
  const spec = process.env.PARITY_SPEC
  const pw = findPlaywright(), chromium = findChromium()
  if (!spec || !existsSync(join(spec, 'manifest.json')) || !pw || !chromium) {
    console.log('SKIP freeze: needs PARITY_SPEC (the sealed Paper spec), playwright-core and Chromium')
    return
  }
  const nodes = new Map()
  for (const id of readdirSync(join(root, 'boards'))) {
    const {board, states} = loadBoard(id)
    for (const s of states.states) nodes.set(board.artboard + '/' + s.node, {artboard: board.artboard, node: s.node})
  }
  await freezeNodes({specDir: spec, root, nodes: [...nodes.values()], pw, chromium})
}

const verbs = {score, report, check, freeze}
const [verb, ...rest] = process.argv.slice(2)
if (!verbs[verb]) fail(USAGE)
const {pos, flags} = parseArgs(rest)
await verbs[verb](pos, flags)
