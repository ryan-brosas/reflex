import {createHash} from 'node:crypto'
import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs'
import {join} from 'node:path'

export const SPEC_DATE = '2026-12-13'
export const SPEC_HASH = '09bbad3b'
export const SCALE = 1.5
export const SURFACES = ['web', 'bar', 'peek', 'inbox', 'askbar']
export const CLASSES = ['real', 'fixture', 'choice', 'annotation', 'waived', 'errata', 'notrun']
export const FAMILIES = ['offset', 'type', 'palette', 'size', 'shape', 'text', 'glyph', 'missing', 'other']
export const BUDGET = {packedBytes: 2 * 1024 * 1024, diskBytes: 5 * 1024 * 1024}

const num = 'number'
const str = 'string'
const opt = (shape) => ['optional', shape]
const nul = (shape) => ['nullable', shape]
const tuple = (...shapes) => ['tuple', ...shapes]
const list = (shape) => ['list', shape]
const oneOf = (...values) => ['enum', ...values]
const map = (shape) => ['map', shape]

const rgba = nul({r: num, g: num, b: num, a: num})
const sha = {jsx: str, tree: str, render15: str}
const h2 = {all: nul(num), text: nul(num), box: nul(num), icon: nul(num), kindMean: nul(num), n: map({n: num, pass: num})}
const cause = {family: oneOf(...FAMILIES), key: str, 'root': opt(str)}
const side = nul(map('any'))
const paperEl = {
  id: str, parent: nul(str), name: nul(str), kind: oneOf('text', 'box', 'icon'), text: nul(str),
  x: num, y: num, w: num, h: num, tight: nul(tuple(num, num, num, num)),
  fill: nul(str), fillA: num, textColor: nul(str), textA: nul(num), fontSize: nul(num), fontWeight: nul(num),
  radius: num, border: num, borderColor: nul(str), opacity: num, sprite: nul(tuple(num, num, num, num)),
}
const move = {dx: num, dy: num, why: str, proof: str}
const frame = {border: num, why: str, proof: str}

export const SHAPES = {
  paperNode: {
    schema: 1, artboard: str, node: str, name: nul(str), size: tuple(num, num), px: tuple(num, num),
    crop: tuple(num, num), relayoutRmse: num, icons: nul(str), elements: list(paperEl),
    source: {spec: str, contentHash: str, sha256: sha},
  },
  board: {board: str, artboard: str, surface: oneOf(...SURFACES), kind: oneOf('dom', 'qml'), host: opt(oneOf('shell')), hyprland: opt('boolean'), session: opt(oneOf('board')), output: opt(str), bar: opt('any'), tol: opt(map(num)), ptol: opt(map(num)), ignore: opt(list(str)), shift: opt(move), frame: opt(frame)},
  states: {board: str, states: list({id: str, node: str, drive: nul('any'), world: opt(str), framed: opt('boolean'), notRun: opt({need: str, why: str}), ignore: opt(list(str))})},
  classes: {board: str, patterns: opt(map(str)), rules: list({
    match: map('any'), class: oneOf(...CLASSES), cause: opt(cause), note: str, lacks: opt(str),
  })},
  env: {driver: str, fonts: str, chromium: opt(str), qt: opt(str), viewport: opt(str), fontErrors: opt(num)},
  capture: {
    schema: 1, board: str, state: str, scale: num, origin: nul(tuple(num, num)), shot: str, rules: opt({dotBoxMax: num}),
    env: {driver: str, fonts: str, chromium: opt(str), qt: opt(str), viewport: opt(str), fontErrors: opt(num), fp: str},
    items: list({i: num, p: num, kind: oneOf('text', 'box', 'icon', 'other'), type: str, text: nul(str), x: num, y: num, w: num, h: num,
      painted: opt(tuple(num, num)), textColor: rgba, fill: rgba, px: opt(num), weight: opt(num), anchor: opt(oneOf('topleft')), radius: num, borderW: num, borderColor: rgba, vis: 'boolean'}),
  },
  scores: {
    schema: 1, scorer: str, board: str, state: str, node: str, elements: num, shift: tuple(num, num), shiftMode: str,
    H2: h2, classes: map(num), roots: num, failing: list(str), paperSha: str, env: 'any', runtimeMs: num,
  },
  manifest: {
    schema: 1, spec: {date: str, contentHash: str}, tool: map(str),
    nodes: map({spec: sha, files: map(str)}),
  },
}

const check = (shape, value, path, errors) => {
  if (shape === 'any') return
  if (shape === num || shape === str || shape === 'boolean') {
    if (typeof value !== shape || (shape === num && !Number.isFinite(value))) errors.push(path + ': expected ' + shape)
    return
  }
  if (Array.isArray(shape)) {
    const [kind, ...rest] = shape
    if (kind === 'optional') { if (value !== undefined) check(rest[0], value, path, errors); return }
    if (kind === 'nullable') { if (value !== null) check(rest[0], value, path, errors); return }
    if (kind === 'enum') { if (!rest.includes(value)) errors.push(path + ': expected one of ' + rest.join(', ')); return }
    if (kind === 'list') {
      if (!Array.isArray(value)) return errors.push(path + ': expected a list')
      value.forEach((v, i) => check(rest[0], v, path + '[' + i + ']', errors))
      return
    }
    if (kind === 'tuple') {
      if (!Array.isArray(value) || value.length !== rest.length) return errors.push(path + ': expected a list of ' + rest.length)
      rest.forEach((s, i) => check(s, value[i], path + '[' + i + ']', errors))
      return
    }
    if (kind === 'map') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return errors.push(path + ': expected an object')
      for (const [k, v] of Object.entries(value)) check(rest[0], v, path + '.' + k, errors)
      return
    }
    throw new Error('unknown shape ' + kind)
  }
  if (typeof shape === 'number' || typeof shape === 'string') {
    if (value !== shape) errors.push(path + ': expected ' + JSON.stringify(shape))
    return
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return errors.push(path + ': expected an object')
  for (const [k, s] of Object.entries(shape)) {
    const isOpt = Array.isArray(s) && s[0] === 'optional'
    if (!(k in value) && !isOpt) errors.push(path + '.' + k + ': missing')
    else if (k in value) check(s, value[k], path + '.' + k, errors)
  }
  for (const k of Object.keys(value)) if (!(k in shape)) errors.push(path + '.' + k + ': unknown field')
}

export function validate(name, value) {
  const errors = []
  check(SHAPES[name], value, name, errors)
  return errors
}

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
export function readJson(file) {
  const text = readFileSync(file, 'utf8')
  try { return JSON.parse(text) } catch (e) { throw new Error(file + ' is not JSON: ' + e.message) }
}

const filesUnder = (dir) => readdirSync(dir, {withFileTypes: true}).flatMap((e) => e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)])

export const TOOL_FILES = ['lib/freeze.mjs', 'lib/png.mjs']

function checkProof(root, dir, key, m, fields, fail) {
  const where = dir + '/board.json: ' + key + ' ' + fields.map((f) => f + ' ' + m[f]).join(', ')
  const file = join(root, dir, m.proof)
  if (!existsSync(file)) return fail(where + ' has no proof file ' + m.proof)
  let proof
  try { proof = JSON.parse(readFileSync(file, 'utf8')) } catch { return fail(where + ': proof ' + m.proof + ' is not JSON') }
  for (const f of fields) if (!proof || proof[f] !== m[f]) fail(where + ': proof ' + m.proof + ' states ' + f + ' ' + (proof && proof[f]))
}

function checkBoard(root, id, json, fail, worlds) {
  const dir = join('boards', id)
  json(join(dir, 'board.json'), 'board')
  json(join(dir, 'states.json'), 'states')
  json(join(dir, 'classes.json'), 'classes')
  if (existsSync(join(root, 'fixtures', id))) json(join('fixtures', id, 'env.json'), 'env')
  try {
    const board = readJson(join(root, dir, 'board.json'))
    for (const [key, fields] of [['shift', ['dx', 'dy']], ['frame', ['border']]]) {
      const m = board[key]
      if (m && fields.some((f) => m[f] !== 0)) checkProof(root, dir, key, m, fields, fail)
    }
    for (const r of readJson(join(root, dir, 'classes.json')).rules) {
      if (r.class === 'fixture' && !r.lacks) fail(dir + '/classes.json: a fixture rule must name what the disposable reflexd lacks (' + r.note + ')')
    }
    for (const s of readJson(join(root, dir, 'states.json')).states) {
      if (s.world && !worlds[s.world]) fail(dir + ': state ' + s.id + ' names world ' + s.world + ', which fake-core/worlds.mjs does not define')
      if (board.kind === 'qml' && s.drive && !existsSync(join(root, dir, 'worlds', s.drive.world + '.json'))) fail(dir + ': state ' + s.id + ' names world ' + s.drive.world + ', which has no file under worlds/')
      if (!s.drive && !s.notRun) fail(dir + ': state ' + s.id + ' has no drive and no notRun')
      if (!s.notRun && !existsSync(join(root, 'paper', board.artboard, s.node + '.json'))) fail(dir + ': no frozen Paper node ' + board.artboard + '/' + s.node)
    }
  } catch (e) { fail(dir + ': ' + e.message) }
}

const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)))

function checkManifest(root, manifest, json, fail, pack) {
  if (manifest.spec.contentHash !== SPEC_HASH) fail('MANIFEST spec contentHash ' + manifest.spec.contentHash + ', expected ' + SPEC_HASH)
  for (const [rel, want] of Object.entries(manifest.tool)) {
    if (!existsSync(join(root, rel)) || sha256(readFileSync(join(root, rel))) !== want) fail('MANIFEST: freeze tool ' + rel + ' changed, run parity freeze again')
  }
  for (const rel of TOOL_FILES) if (!(rel in manifest.tool)) fail('MANIFEST: freeze tool ' + rel + ' is not recorded')
  const listed = new Set()
  for (const [node, entry] of Object.entries(manifest.nodes)) {
    for (const [rel, want] of Object.entries(entry.files)) {
      const file = join(root, 'paper', rel)
      listed.add(file)
      if (!existsSync(file)) fail('MANIFEST: ' + rel + ' is missing')
      else if (sha256(readFileSync(file)) !== want) fail('MANIFEST: ' + rel + ' does not match its sum')
    }
    const [artboard, id] = node.split('/')
    json('paper/' + artboard + '/' + id + '.json', 'paperNode')
    try {
      const source = readJson(join(root, 'paper', artboard, id + '.json')).source
      if (JSON.stringify(sortKeys(entry.spec)) !== JSON.stringify(sortKeys(source.sha256))) fail('MANIFEST: ' + node + ' spec sha256 differs from the node file source, run parity freeze again')
      if (source.contentHash !== manifest.spec.contentHash) fail('MANIFEST: ' + node + ' source contentHash ' + source.contentHash + ' differs from spec contentHash ' + manifest.spec.contentHash)
    } catch (e) { fail('MANIFEST: ' + node + ': ' + e.message) }
  }
  const all = filesUnder(join(root, 'paper'))
  for (const f of all) if (/\.(json|png)$/.test(f) && !f.endsWith('MANIFEST.json') && !listed.has(f)) fail('paper/ holds ' + f.slice(root.length + 1) + ' that MANIFEST does not list')
  const disk = all.reduce((n, f) => n + statSync(f).size, 0)
  if (disk > BUDGET.diskBytes) fail('paper/ is ' + disk + ' bytes on disk, budget ' + BUDGET.diskBytes)
  const packed = pack(join(root, 'paper'))
  if (packed > BUDGET.packedBytes) fail('paper/ packs to ' + packed + ' bytes, budget ' + BUDGET.packedBytes)
}

export function checkRoot(root, pack, worlds) {
  const errors = []
  const fail = (msg) => errors.push(msg)
  const json = (rel, shape) => {
    try { for (const e of validate(shape, readJson(join(root, rel)))) fail(rel + ' ' + e) } catch (e) { fail(rel + ': ' + e.message) }
  }
  for (const id of readdirSync(join(root, 'boards'))) checkBoard(root, id, json, fail, worlds)
  json('paper/MANIFEST.json', 'manifest')
  try { checkManifest(root, readJson(join(root, 'paper/MANIFEST.json')), json, fail, pack) } catch (e) { fail('paper/MANIFEST.json: ' + e.message) }
  return errors
}
