import {execFileSync} from 'node:child_process'
import {existsSync, mkdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {makeAssets} from './assets.mjs'
import {startCore} from './core.mjs'

const APP = {claude: 'claude-code', codex: 'codex-cli', pi: 'pi'}
const IDLE = '\n \u276f \n'
const SCREEN = {working: '\n working on it\n', idle: IDLE, done: '\n Done.\n', blocked: '\n Allow this?\n \u276f 1. Yes\n   2. No\n'}

const wait = (ms) => new Promise((done) => setTimeout(done, ms))

function dirOf(work, dir, git) {
  const path = join(work, 'dirs', dir)
  mkdirSync(path, {recursive: true})
  const root = join(work, 'dirs', dir.split('/')[0])
  if (git.includes(dir.split('/')[0]) && !existsSync(join(root, '.git'))) execFileSync('git', ['init', '-q', root])
  return path
}

function terminals(def, work) {
  const git = def.git || []
  return (def.agents || []).map((a, i) => ({
    address: 't' + (i + 1), name: a.name, kind: a.kind || 'pi', app: APP[a.kind || 'pi'], status: a.status || 'idle',
    cwd: dirOf(work, a.dir || a.name, git), title: a.title || '', screenFile: a.screen, screen: a.screen ? undefined : (a.text || SCREEN[a.status || 'idle']),
    sticky: !!a.sticky,
  }))
}

const apiOf = (port, token) => async (method, path, body) => {
  const res = await fetch('http://127.0.0.1:' + port + path, {method, headers: {'X-Reflex-Token': token, 'Content-Type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)})
  return res.json()
}

async function waitForAgents(call, count) {
  for (let i = 0; i < 100; i++) {
    const state = await call('GET', '/api/state')
    if ((state.agents || []).length >= count) return
    await wait(100)
  }
}

async function seedPost(entry, n, {call, rows, files, work, git}) {
  const pane = (name) => (rows.find((t) => t.name === name) || {}).address
  const fill = (s) => typeof s === 'string' ? s.replace('{n}', n) : s
  const p = entry.post
  const made = await call('POST', '/api/feed/post', {...p, title: fill(p.title), body: fill(p.body), media: (p.media || []).map((m) => join(files, m)), pane: p.pane && pane(p.pane), cwd: p.dir && dirOf(work, p.dir, git), dir: undefined})
  if (!made.post) throw new Error('post "' + p.title + '" failed: ' + JSON.stringify(made))
  for (const r of entry.replies || []) {
    await call('POST', '/api/feed/reply', {id: made.post.id, author: r.author === 'user' ? 'user' : pane(r.author), authorKind: r.authorKind, body: r.body, resolve: false,
      mediaPath: r.media && join(files, r.media), mediaIndex: r.mediaIndex, mediaCount: r.mediaCount})
  }
  if (entry.close === 'resolve') await call('POST', '/api/feed/resolve', {id: made.post.id, by: 'user'})
  if (entry.close === 'dismiss') await call('POST', '/api/feed/dismiss', {id: made.post.id})
  if (entry.close === 'snooze') await call('POST', '/api/feed/snooze', {id: made.post.id, minutes: 60})
}

export async function applyWorld(def, {port, token, work, calls}) {
  const call = apiOf(port, token)
  const rows = terminals(def, work)
  const core = def.core === false ? null : await startCore({socket: join(work, 'no-core.sock'), world: {terminals: rows}, calls})
  if (core) await waitForAgents(call, rows.length)
  const seed = {call, rows, files: makeAssets(join(work, 'assets')), work, git: def.git || []}
  for (const entry of def.posts || []) for (let n = 1; n <= (entry.times || 1); n++) await seedPost(entry, n, seed)
  for (const [name, value] of Object.entries(def.web || {})) writeFileSync(join(work, 'web', name), JSON.stringify(value) + '\n')
  if (def.settings) await call('POST', '/api/settings', def.settings)
  await wait(def.settle ?? 1500)
  return {stop: () => core ? core.stop() : undefined}
}
