#!/usr/bin/env node
import {createHash} from 'node:crypto'
import {appendFileSync, mkdirSync, readFileSync, unwatchFile, watchFile, writeFileSync} from 'node:fs'
import {createServer} from 'node:http'

const USAGE = 'usage: fake-reflexd.mjs --world FILE --log DIR [--port N] [--port-file FILE]'
const REAL_PORT = 47823
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const REPUSH_MS = 5000

export const DEFAULTS = {
  '/api/config': {ok: true, harness: 'claude', defaultMachine: '', choices: ['claude', 'codex', 'agy', 'pi', 'pi-fabric', 'opencode', 'amp', 'grok'], defaults: {}, machines: [], machineStates: {}},
  '/api/folders': {ok: true, folders: []},
  '/api/sessions': {ok: true, sessions: []},
  '/api/stopped': {ok: true, stopped: []},
  '/api/feed': {ok: true, posts: []},
}
const EMPTY_STATE = {undo: [], herdr: {}, folders: [], agents: [], inbox: [], pending: [], receipts: [], feed: {rev: 1, posts: []}}

const expandHome = (text, home) => text.replaceAll('$HOME', JSON.stringify(home).slice(1, -1))

export function loadWorld(file, home = process.env.HOME || '') {
  try { return JSON.parse(expandHome(readFileSync(file, 'utf8'), home)) } catch { return {} }
}

export function stamp(value, now) {
  if (Array.isArray(value)) return value.map((v) => stamp(v, now))
  if (!value || typeof value !== 'object') return value
  const out = {}
  for (const [k, v] of Object.entries(value)) if (k !== 'ago') out[k] = stamp(v, now)
  if (typeof value.ago === 'number') out.at = now - value.ago * 1000
  return out
}

export function stateOf(world) {
  const now = Date.now()
  return stamp({...EMPTY_STATE, ...(world.state || {}), now}, now)
}

export function foldersOf(world, query) {
  const f = world.folders
  if (!f) return DEFAULTS['/api/folders']
  if (Array.isArray(f) || f.folders) return f
  return (f.byQ && f.byQ[query]) || f.all || DEFAULTS['/api/folders']
}

export function answerFor(world, method, path, query, id = '') {
  if (world.offline) return {status: 502, wait: 0, body: ''}
  if (world.fail && world.fail[path]) return {status: world.fail[path][0], wait: 0, body: world.fail[path][1]}
  if (world.answer && id && world.answer[path + '?id=' + id]) return {status: 200, wait: 0, body: world.answer[path + '?id=' + id]}
  if (world.answer && world.answer[path]) return {status: 200, wait: 0, body: world.answer[path]}
  if (method === 'GET' && path === '/api/config') return {status: 200, wait: world.configMs || 0, body: {...DEFAULTS[path], ...(world.config || {})}}
  if (method === 'GET' && path === '/api/folders') return {status: 200, wait: 0, body: foldersOf(world, query)}
  if (method === 'GET' && path === '/api/sessions') return {status: 200, wait: world.sessionsMs || 0, body: world.sessions || DEFAULTS[path]}
  if (path === '/api/candidates' && world.candidates) {
    return world.candidates === 'down' ? {status: 502, wait: world.candidatesMs || 0, body: {error: 'TypeSafe is not answering'}} : {status: 200, wait: world.candidatesMs || 0, body: world.candidates}
  }
  if (method === 'GET' && DEFAULTS[path]) return {status: 200, wait: 0, body: DEFAULTS[path]}
  if (method === 'GET') return {status: 404, wait: 0, body: {ok: false, error: 'not in this world'}}
  return {status: 200, wait: 0, body: {ok: true}}
}

export function frame(text) {
  const p = Buffer.from(text)
  let head
  if (p.length < 126) head = Buffer.from([0x81, p.length])
  else if (p.length < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(p.length, 2) }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(p.length), 2) }
  return Buffer.concat([head, p])
}

export function start({world: worldFile, log, port = 0, home = process.env.HOME || ''}) {
  if (port === REAL_PORT) throw new Error('refusing port ' + REAL_PORT + ', the live reflexd')
  mkdirSync(log, {recursive: true})
  const socks = new Set()
  const pushState = () => {
    const world = loadWorld(worldFile, home)
    if (world.offline) { for (const s of socks) s.destroy(); socks.clear(); return }
    if (!world.state) return
    const text = frame(JSON.stringify(stateOf(world)))
    for (const s of socks) { try { s.write(text) } catch {} }
  }
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1')
      const body = Buffer.concat(chunks).toString()
      appendFileSync(log + '/requests.jsonl', JSON.stringify({at: Date.now(), method: req.method, path: url.pathname, body: req.method === 'GET' ? undefined : body.slice(0, 2000)}) + '\n')
      const a = answerFor(loadWorld(worldFile, home), req.method, url.pathname, url.searchParams.get('q') || '', url.searchParams.get('id') || '')
      setTimeout(() => {
        res.writeHead(a.status, {'content-type': 'application/json'})
        res.end(typeof a.body === 'string' ? a.body : JSON.stringify(stamp(a.body, Date.now())))
      }, a.wait)
    })
  })
  server.on('upgrade', (req, sock) => {
    const world = loadWorld(worldFile, home)
    if (world.offline || !req.url.startsWith('/ws/state')) { sock.destroy(); return }
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + WS_GUID).digest('base64')
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    socks.add(sock)
    sock.on('close', () => socks.delete(sock))
    sock.on('error', () => socks.delete(sock))
    sock.on('data', () => {})
    sock.write(frame(JSON.stringify(stateOf(world))))
  })
  watchFile(worldFile, {interval: 200}, pushState)
  const timer = setInterval(pushState, REPUSH_MS)
  return new Promise((done, fail) => {
    server.on('error', fail)
    server.listen(port, '127.0.0.1', () => done({
      port: server.address().port,
      stop: () => { clearInterval(timer); unwatchFile(worldFile); for (const s of socks) s.destroy(); socks.clear(); server.closeAllConnections(); return new Promise((r) => server.close(r)) },
    }))
  })
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const flags = {}
  for (let i = 2; i < process.argv.length; i += 2) flags[process.argv[i].replace(/^--/, '')] = process.argv[i + 1]
  if (!flags.world || !flags.log) { console.error(USAGE); process.exit(2) }
  const s = await start({world: flags.world, log: flags.log, port: +flags.port || 0})
  if (flags['port-file']) writeFileSync(flags['port-file'], String(s.port))
  console.log('fake-reflexd listening on 127.0.0.1:' + s.port)
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => s.stop().then(() => process.exit(0)))
}
