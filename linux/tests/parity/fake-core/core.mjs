import {appendFileSync, existsSync, readFileSync, unlinkSync} from 'node:fs'
import {createServer} from 'node:net'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'

const screens = join(dirname(fileURLToPath(import.meta.url)), 'screens')

const record = (t) => ({
  address: t.address, name: t.name || t.address, argv: t.argv || [t.kind || 'sh'], pid: t.pid || 4000,
  foreground: {argv: t.fgArgv || [t.kind || 'sh'], cwd: t.cwd, pid: (t.pid || 4000) + 1},
  cwd: t.cwd, title: t.title || '', keep: t.keep ?? true, state: t.state || 'running',
  status: t.app ? {app: t.app, state: t.status || ''} : undefined, status_ms: t.statusMs,
  labels: t.labels || {}, parent: t.parent || '', reason: t.reason, signal: t.signal, finished_ms: t.finishedMs,
})

const fail = (kind, message) => ({error: {code: -32000, message, data: {kind}}})
const screenOf = (t) => t.screenFile ? readFileSync(join(screens, t.screenFile), 'utf8') : (t.screen || '')

export function startCore({socket, world = {}, calls = null}) {
  const state = {terminals: [], machines: []}
  const load = (w) => {
    const now = Date.now()
    state.terminals = (w.terminals || []).map((t, i) => ({...t, statusMs: t.statusMs || String(now - 60000 + i)}))
    state.machines = w.machines || []
  }
  load(world)
  const find = (address) => state.terminals.find((t) => t.address === address)
  const methods = {
    'server.status': () => ({result: {ok: true, fake: true}}),
    'machine.list': () => ({result: {machines: state.machines}}),
    'terminal.list': (p) => ({result: {terminals: state.terminals.filter((t) => p?.all || t.state !== 'finished').map(record), machines: state.machines}}),
    'terminal.get': (p) => { const t = find(p?.terminal); return t ? {result: record(t)} : fail('not_found', 'no terminal ' + p?.terminal) },
    'terminal.read': (p) => { const t = find(p?.terminal); return t ? {result: {text: screenOf(t)}} : fail('not_found', 'no terminal ' + p?.terminal) },
    'terminal.label': (p) => {
      const t = find(p?.terminal)
      if (!t) return fail('not_found', 'no terminal ' + p?.terminal)
      t.labels = {...(t.labels || {}), ...(p.labels || {})}
      return {result: {ok: true}}
    },
    'terminal.keys': (p) => {
      const t = find(p?.terminal)
      if (!t) return fail('not_found', 'no terminal ' + p?.terminal)
      if (t.status === 'blocked' && !t.sticky) { t.status = 'working'; t.screen = '\n answered ' + (p.keys || []).join(' ') + '\n'; delete t.screenFile; t.statusMs = String(Date.now()) }
      return {result: {ok: true}}
    },
    'terminal.send': (p) => {
      const t = find(p?.terminal)
      if (!t) return fail('not_found', 'no terminal ' + p?.terminal)
      if (t.status === 'blocked') return fail('blocked', t.address + ' is blocked on a question')
      t.status = 'working'; t.statusMs = String(Date.now())
      return {result: {ok: true}}
    },
    'terminal.kill': (p) => {
      const t = find(p?.terminal)
      if (!t) return fail('not_found', 'no terminal ' + p?.terminal)
      Object.assign(t, {state: 'finished', reason: 'killed', finishedMs: String(Date.now())})
      return {result: {ok: true}}
    },
    'terminal.rm': (p) => { state.terminals = state.terminals.filter((t) => t.address !== p?.terminal); return {result: {ok: true}} },
    'terminal.run': (p) => {
      const address = 'f' + (state.terminals.length + 1)
      state.terminals.push({address, name: p.name, kind: p.labels?.['reflex.kind'] || 'sh', cwd: p.cwd, labels: p.labels, app: 'pi', status: 'idle', statusMs: String(Date.now())})
      return {result: {address}}
    },
  }
  const server = createServer((conn) => {
    let buf = ''
    conn.setEncoding('utf8')
    conn.on('error', () => {})
    conn.on('data', (chunk) => {
      buf += chunk
      const nl = buf.indexOf('\n')
      if (nl < 0) return
      const line = buf.slice(0, nl)
      buf = ''
      let req, out
      try {
        req = JSON.parse(line)
        const method = methods[req.method]
        out = method ? method(req.params) : fail('unsupported', 'fake core has no ' + req.method)
      } catch (e) { out = fail('internal', String(e.message)) }
      if (calls) appendFileSync(calls, JSON.stringify({method: req?.method, params: req?.params, ok: !!out.result}) + '\n')
      conn.end(JSON.stringify({jsonrpc: '2.0', id: req?.id ?? 1, ...out}) + '\n')
    })
  })
  if (existsSync(socket)) unlinkSync(socket)
  return new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(socket, () => done({
      set: load,
      stop: () => new Promise((end) => { server.close(end); server.closeAllConnections?.() }),
    }))
  })
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const [socket, worldFile, calls] = process.argv.slice(2)
  if (!socket || !worldFile) { console.error('usage: core.mjs SOCKET WORLD.json [CALLS.jsonl]'); process.exit(2) }
  const core = await startCore({socket, world: JSON.parse(readFileSync(worldFile, 'utf8')), calls})
  console.log('fake core listening on ' + socket)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => core.stop().then(() => process.exit(0)))
}
