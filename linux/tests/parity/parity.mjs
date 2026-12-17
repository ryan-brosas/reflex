#!/usr/bin/env node
import {execFileSync, spawn} from 'node:child_process'
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {normalizeDom} from './adapters/dom.mjs'
import {normalizeQml} from './adapters/qml.mjs'
import {WORLDS} from './fake-core/worlds.mjs'
import {buildGaps, countClasses} from './lib/gaps.mjs'
import {decodePng} from './lib/png.mjs'
import {buildReport} from './lib/report.mjs'
import {SCORER, parseShift, scoreState, shiftLabel} from './lib/score.mjs'
import {checkRoot, readJson, sha256, validate} from './lib/schema.mjs'

const root = new URL('.', import.meta.url).pathname.replace(/\/$/, '')
const outRoot = () => process.env.PARITY_OUT || '/tmp/reflex-parity'
const DRIVER_TIMEOUT_MS = +process.env.PARITY_DRIVER_TIMEOUT_MS || 90000

const USAGE = `usage: parity.mjs VERB
  run BOARD --web DIR --reflexd BIN --out DIR
      boot a disposable reflexd serving DIR (a web/ tree), drive every state of BOARD, then score each capture
      with no shift and, when the board has a frame, with the border column; needs playwright-core and Chromium
  score BOARD RUNDIR [--state ID] [--shift none|auto|border|DX,DY] [--out DIR]
      score a saved capture (dom.json, capture-full.png, env.json in RUNDIR) against the frozen Paper node
  report DIR... [--base DIR]... [--base-boards DIR] [--out DIR]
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

function scoreRun({id, runDir, state, board, classes, shiftArg, out}) {
  const t0 = Date.now()
  const paperPath = paperFile(board, state.node)
  const paper = readJson(paperPath)
  const paperErrors = validate('paperNode', paper)
  if (paperErrors.length) fail(paperErrors.join('\n'))
  const env = readJson(join(runDir, 'env.json'))
  const originFile = join(runDir, 'origin.json')
  const capture = board.kind === 'qml'
    ? normalizeQml(readJson(join(runDir, 'tree.json')), {board: id, state: state.id, env, surface: board.surface, size: paper.size})
    : normalizeDom(readJson(join(runDir, 'dom.json')), {board: id, state: state.id, env, origin: existsSync(originFile) ? readJson(originFile).origin : [0, 0]})
  const shot = decodePng(readFileSync(join(runDir, capture.shot)))
  const sprite = paper.icons ? decodePng(readFileSync(join(root, 'paper', board.artboard, paper.icons))) : null
  const shift = parseShift(shiftArg)
  if (shift === 'border' && !board.frame) fail('board ' + id + ' has no frame in board.json, so --shift border has nothing to move by')
  const frame = state.framed === false && board.frame ? {...board.frame, border: 0} : board.frame
  const result = scoreState({paper, capture, tol: board.tol, ptol: board.ptol, ignore: [...(board.ignore || []), ...(state.ignore || [])], shift, frame, shot, sprite})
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
  mkdirSync(out, {recursive: true})
  writeJson(join(out, 'capture.json'), capture)
  writeJson(join(out, 'table.json'), result.rows)
  writeJson(join(out, 'scores.json'), scores, 1)
  writeJson(join(out, 'gaps.json'), {schema: 1, board: id, state: state.id, shift: result.shift, counts: classCounts, gaps}, 1)
  return scores
}

const brief = (scores, out) => JSON.stringify({board: scores.board, state: scores.state, shift: scores.shiftMode, elements: scores.elements, H2: {all: scores.H2.all, text: scores.H2.text, box: scores.H2.box, icon: scores.H2.icon, kindMean: scores.H2.kindMean}, classes: scores.classes, ms: scores.runtimeMs, out})

function score(pos, flags) {
  const [id, runDir] = pos
  if (!id || !runDir) fail(USAGE)
  const {board, states, classes} = loadBoard(id)
  const state = flags.state ? states.states.find((s) => s.id === flags.state[0]) : states.states[0]
  if (!state || (!flags.state && states.states.length > 1)) fail('board ' + id + ' has states ' + states.states.map((s) => s.id).join(', ') + ', pick one with --state')
  const shiftArg = flags.shift && flags.shift[0]
  const out = flags.out ? flags.out[0] : join(outRoot(), id, state.id, shiftLabel(parseShift(shiftArg)))
  console.log(brief(scoreRun({id, runDir, state, board, classes, shiftArg, out}), out))
}

function drive(argv, env, limit = DRIVER_TIMEOUT_MS) {
  return new Promise((done) => {
    const child = spawn('sh', argv, {env, stdio: 'inherit', detached: true})
    const stop = (signal) => { try { process.kill(-child.pid, signal) } catch {} }
    let timedOut = false, killer
    const timer = setTimeout(() => { timedOut = true; stop('SIGTERM'); killer = setTimeout(() => stop('SIGKILL'), 5000) }, limit)
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stop(signal); process.exit(1) })
    child.on('close', (status) => { clearTimeout(timer); clearTimeout(killer); done({status, timedOut}) })
  })
}

async function run(pos, flags) {
  const [id] = pos
  if (!id || !flags.out) fail(USAGE)
  const {board, states, classes} = loadBoard(id)
  if (board.kind === 'dom' && (!flags.web || !flags.reflexd)) fail(USAGE)
  const [web, reflexd, out] = [flags.web && flags.web[0], flags.reflexd && flags.reflexd[0], flags.out[0]]
  if (board.kind === 'qml') return runQml(id, board, states, classes, out)
  const driver = process.env.PARITY_DRIVER || join(root, 'drivers', 'web.mjs')
  const boot = '. "$1"; . "$2"; shift 2; parity_run "$@"'
  const repo = join(root, '..', '..', '..')
  const driven = states.states.filter((s) => s.drive && !s.notRun)
  mkdirSync(out, {recursive: true})
  for (const state of driven) {
    const argv = ['-c', boot, 'sh', join(repo, 'linux/tests/e2e/disposable.sh'), join(root, 'boot.sh'), web, reflexd, join(out, state.id + '.reflexd.log'),
      'node', driver, '--board', join(root, 'boards', id), '--out', out, '--state', state.id]
    const drove = await drive(argv, {...process.env, repo})
    if (drove.timedOut) fail('board ' + id + ': the driver timed out after ' + DRIVER_TIMEOUT_MS + ' ms on state ' + state.id)
    if (drove.status === 3) fail('missing tool: playwright-core or Chromium not found (set PLAYWRIGHT_MODULE, PLAYWRIGHT_CHROMIUM)')
    if (drove.status !== 0) fail('board ' + id + ': a state could not be captured (' + state.id + ', driver exit ' + drove.status + ')')
  }
  for (const state of driven) {
    for (const shiftArg of board.frame ? ['none', 'border'] : ['none']) {
      const dir = join(out, state.id)
      const scored = join(dir, shiftArg)
      console.log(brief(scoreRun({id, runDir: dir, state, board, classes, shiftArg, out: scored}), scored))
    }
  }
}

async function runQml(id, board, states, classes, out) {
  const driven = states.states.filter((s) => s.drive && !s.notRun)
  mkdirSync(out, {recursive: true})
  if (!driven.length) { console.log('board ' + id + ': every state is notRun, nothing to capture'); return }
  const argv = [join(root, 'drivers', 'qml.sh'), join(root, 'boards', id), out, ...driven.map((s) => s.id)]
  const drove = await drive(argv, {...process.env}, DRIVER_TIMEOUT_MS * driven.length)
  if (drove.timedOut) fail('board ' + id + ': the driver timed out after ' + DRIVER_TIMEOUT_MS * driven.length + ' ms')
  if (drove.status === 3) fail('missing tool: quickshell, sway, grim or the Omarchy shell not found (set OMARCHY_SHELL_DIR)')
  if (drove.status !== 0) fail('board ' + id + ': a state could not be captured (driver exit ' + drove.status + ')')
  for (const state of driven) {
    const dir = join(out, state.id)
    const scored = join(dir, 'none')
    console.log(brief(scoreRun({id, runDir: dir, state, board, classes, shiftArg: 'none', out: scored}), scored))
  }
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
    info[r.scores.board] = {surface: board.surface, notRun: states.states.filter((s) => s.notRun).length, framed: !!board.frame}
    boards.set(r.scores.board, board)
  }
  const paperOf = (r) => readJson(paperFile(boards.get(r.scores.board), r.scores.node))
  const baseFile = (id) => flags['base-boards'] && join(flags['base-boards'][0], id, 'classes.json')
  const classesOf = (id) => baseFile(id) && existsSync(baseFile(id)) ? readJson(baseFile(id)) : null
  const result = buildReport({head, base, classesOf, paperOf, info})
  const out = flags.out ? flags.out[0] : join(outRoot(), 'report')
  mkdirSync(out, {recursive: true})
  const {md, ...json} = result
  writeJson(join(out, 'report.json'), json, 1)
  writeFileSync(join(out, 'summary.md'), md)
  process.stdout.write(md)
}

function check() {
  const pack = (dir) => +execFileSync('sh', ['-c', 'tar czf - -C "$1" . | wc -c', 'sh', dir]).toString().trim()
  const errors = checkRoot(root, pack, WORLDS)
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
    for (const s of states.states.filter((x) => !x.notRun)) nodes.set(board.artboard + '/' + s.node, {artboard: board.artboard, node: s.node})
  }
  await freezeNodes({specDir: spec, root, nodes: [...nodes.values()], pw, chromium})
}

const verbs = {run, score, report, check, freeze}
const [verb, ...rest] = process.argv.slice(2)
if (!verbs[verb]) fail(USAGE)
const {pos, flags} = parseArgs(rest)
try {
  await verbs[verb](pos, flags)
} catch (e) {
  fail(e.name === 'Error' ? 'parity ' + verb + ': ' + e.message : e.stack)
}
