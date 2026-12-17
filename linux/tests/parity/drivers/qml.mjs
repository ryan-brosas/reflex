#!/usr/bin/env node
import {execFileSync, spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {copyFileSync, cpSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename, dirname, join} from 'node:path'
import {start as startHyprland} from './fake-hyprland.mjs'
import {start} from './fake-reflexd.mjs'

const USAGE = 'usage: qml.mjs --board DIR --out DIR --shell DIR --plugin DIR [--states "ID ID"]  (run by qml.sh inside its private sway)'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const flags = {}
for (let i = 2; i < process.argv.length; i += 2) (flags[process.argv[i].replace(/^--/, '')] ||= []).push(process.argv[i + 1])
for (const k of ['board', 'out', 'shell', 'plugin']) if (!flags[k]) { console.error(USAGE); process.exit(2) }
const [boardDir, out, shellDir, pluginDir] = [flags.board[0], flags.out[0], flags.shell[0], flags.plugin[0]]
const states = JSON.parse(readFileSync(join(boardDir, 'states.json'), 'utf8')).states
const ids = (flags.states ? flags.states[0] : '').split(' ').filter(Boolean)
const wanted = ids.length ? states.filter((s) => ids.includes(s.id)) : states.filter((s) => s.drive && !s.notRun)
if (/["\\\n]/.test(pluginDir)) { console.error('refusing a plugin dir with a quote, backslash or newline in it'); process.exit(2) }

const work = mkdtempSync(join(tmpdir(), 'parity-qml-'))
const root = join(work, 'root')
mkdirSync(root)
for (const e of readdirSync(shellDir)) if (e !== 'shell.qml') symlinkSync(join(shellDir, e), join(root, e))
const board = JSON.parse(readFileSync(join(boardDir, 'board.json'), 'utf8'))
if (board.host === 'shell') {
  writeFileSync(join(root, 'shell.qml'), readFileSync(join(shellDir, 'shell.qml'), 'utf8').replace(/^\/\/@ pragma .*\n/gm, ''))
  const plugins = join(process.env.HOME, '.config/omarchy/plugins')
  mkdirSync(plugins, {recursive: true})
  cpSync(pluginDir, join(plugins, 'reflex.rail'), {recursive: true, filter: (p) => !/\/tests(\/|$)/.test(p)})
  writeFileSync(join(process.env.HOME, '.config/omarchy/shell.json'), JSON.stringify({version: 1, bar: board.bar, plugins: []}))
} else {
  writeFileSync(join(root, 'shell.qml'), `import QtQuick
import Quickshell

ShellRoot {
  id: top
  Component.onCompleted: {
    var c = Qt.createComponent("file://${pluginDir}/Service.qml")
    if (c.status !== Component.Ready || !c.createObject(top)) console.log("PARITY FAIL Service.qml: " + c.errorString())
    else console.log("PARITY service up")
  }
}
`)
}

const env = {...process.env}
const qs = (args, opts = {}) => execFileSync('quickshell', args, {env, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'], ...opts})
const ipc = (...args) => { try { return qs(['ipc', '-p', join(root, 'shell.qml'), 'call', 'reflex.rail', ...args]).trim() } catch (e) { return 'ERR ' + (e.stderr || e.message) } }
const probe = (cmd, args) => { try { return execFileSync(cmd, args, {encoding: 'utf8', timeout: 10000}).trim() } catch { return 'unknown' } }
const envInfo = {
  driver: 'quickshell-sway',
  fonts: probe('fc-match', ['sans-serif', '-f', '%{family} %{style}']) + ' | ' + probe('fc-match', ['monospace', '-f', '%{family} %{style}']),
  qt: probe('quickshell', ['--version']),
  viewport: process.env.PARITY_QML_MODE || '3840x2160@1.5',
}

const world = join(work, 'world.json')
const fake = await start({world, log: join(out, '.fake-reflexd'), home: env.HOME})
let hypr = null
if (board.hyprland) {
  hypr = await startHyprland({runtime: env.XDG_RUNTIME_DIR, name: board.output || 'HEADLESS-1', mode: env.PARITY_QML_MODE || '3840x2160', scale: 1.5, log: join(out, '.fake-hyprland.jsonl')})
  env.HYPRLAND_INSTANCE_SIGNATURE = hypr.signature
}

const seed = (st, data) => {
  const src = join(boardDir, 'worlds', st.drive.world + '.json')
  copyFileSync(src, world)
  for (const [rel, body] of Object.entries(JSON.parse(readFileSync(src, 'utf8')).files || {})) {
    mkdirSync(dirname(join(data, rel)), {recursive: true})
    writeFileSync(join(data, rel), typeof body === 'string' ? body : JSON.stringify(body))
  }
}

const launch = async (st, data) => {
  const token = randomBytes(16).toString('hex')
  writeFileSync(join(data, 'reflexd.env'), 'REFLEX_TOKEN=' + token + '\nREFLEX_PORT=' + fake.port + '\n', {mode: 0o600})
  const logFile = join(out, board.session === 'board' ? '.quickshell.log' : st.id + '/quickshell.log')
  mkdirSync(dirname(logFile), {recursive: true})
  const log = openSync(logFile, 'w')
  const child = spawn('quickshell', ['-p', join(root, 'shell.qml')], {env: {...env, REFLEX_DATA: data}, stdio: ['ignore', log, log]})
  let up = false
  for (let i = 0; i < 200 && !up && child.exitCode === null; i++) {
    await sleep(100)
    up = /"connected":\s*true/.test(ipc('dump'))
  }
  if (!up) { console.error('state ' + st.id + ': the rail never connected to the fake reflexd, see ' + logFile); child.kill(); return null }
  return child
}

const stop = async (child) => {
  child.kill()
  await new Promise((r) => (child.exitCode !== null ? r() : child.once('close', r)))
}

const play = async (steps, trace) => {
  for (const [op, ...args] of steps) {
    if (op === 'sleep') await sleep(args[0] * 1000)
    else if (op === 'ipc') trace.push({args, out: ipc(...args)})
    else if (op === 'world') copyFileSync(join(boardDir, 'worlds', args[0] + '.json'), world)
    else throw new Error('unknown step ' + op)
  }
}

const capture = async (st, dir, child) => {
  const d = st.drive
  const trace = []
  await play(d.steps, trace)
  await sleep(d.waitMs ?? 1500)
  const shoot = () => execFileSync('grim', [join(dir, 'capture-full.png')], {env, timeout: 30000})
  let tree
  if (d.freeze) {
    tree = ipc('tree', d.surface)
    child.kill('SIGSTOP')
    try { shoot() } finally { child.kill('SIGCONT') }
  } else {
    shoot()
    tree = ipc('tree', d.surface)
  }
  writeFileSync(join(dir, 'tree.json'), tree)
  writeFileSync(join(dir, 'steps.json'), JSON.stringify(trace, null, 1) + '\n')
  writeFileSync(join(dir, 'env.json'), JSON.stringify(envInfo, null, 1) + '\n')
  await play(d.after || [], [])
  try { JSON.parse(tree) } catch { console.error('state ' + st.id + ': tree ' + d.surface + ' answered ' + tree.slice(0, 200)); return false }
  console.log('captured ' + basename(boardDir) + '/' + st.id)
  return true
}

let failed = 0
if (board.session === 'board' && wanted.length) {
  const data = join(work, 'data')
  mkdirSync(data, {recursive: true, mode: 0o700})
  seed(wanted[0], data)
  const child = await launch(wanted[0], data)
  if (!child) failed = wanted.length
  else {
    await sleep(wanted[0].drive.settleMs ?? 2500)
    for (const [i, st] of wanted.entries()) {
      const dir = join(out, st.id)
      mkdirSync(dir, {recursive: true})
      if (i > 0) { seed(st, data); await sleep(st.drive.settleMs ?? 800) }
      if (!(await capture(st, dir, child))) failed++
    }
    await stop(child)
  }
} else {
  for (const st of wanted) {
    const dir = join(out, st.id)
    mkdirSync(dir, {recursive: true})
    const data = join(work, 'data-' + st.id)
    mkdirSync(data, {recursive: true, mode: 0o700})
    seed(st, data)
    const child = await launch(st, data)
    if (!child) { failed++; continue }
    await sleep(st.drive.settleMs ?? 2500)
    const ok = await capture(st, dir, child)
    await stop(child)
    if (!ok) failed++
  }
}
if (hypr) hypr.stop()
await fake.stop()
rmSync(work, {recursive: true, force: true})
process.exit(failed ? 1 : 0)
