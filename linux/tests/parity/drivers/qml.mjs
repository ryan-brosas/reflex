#!/usr/bin/env node
import {execFileSync, spawn} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename, dirname, join} from 'node:path'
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
let failed = 0
for (const st of wanted) {
  const d = st.drive
  const dir = join(out, st.id)
  mkdirSync(dir, {recursive: true})
  const src = join(boardDir, 'worlds', d.world + '.json')
  copyFileSync(src, world)
  const data = join(work, 'data-' + st.id)
  mkdirSync(data, {recursive: true, mode: 0o700})
  const token = randomBytes(24).toString('hex')
  writeFileSync(join(data, 'reflexd.env'), 'REFLEX_TOKEN=' + token + '\nREFLEX_PORT=' + fake.port + '\n', {mode: 0o600})
  for (const [rel, body] of Object.entries(JSON.parse(readFileSync(src, 'utf8')).files || {})) {
    mkdirSync(dirname(join(data, rel)), {recursive: true})
    writeFileSync(join(data, rel), typeof body === 'string' ? body : JSON.stringify(body))
  }
  const logFile = join(dir, 'quickshell.log')
  const log = (await import('node:fs')).openSync(logFile, 'w')
  const child = spawn('quickshell', ['-p', join(root, 'shell.qml')], {env: {...env, REFLEX_DATA: data}, stdio: ['ignore', log, log]})
  let up = false
  for (let i = 0; i < 200 && !up && child.exitCode === null; i++) {
    await sleep(100)
    up = /"connected":\s*true/.test(ipc('dump'))
  }
  if (!up) { console.error('state ' + st.id + ': the rail never connected to the fake reflexd, see ' + logFile); failed++; child.kill(); continue }
  await sleep(d.settleMs ?? 2500)
  const trace = []
  for (const [op, ...args] of d.steps) {
    if (op === 'sleep') await sleep(args[0] * 1000)
    else if (op === 'ipc') trace.push({args, out: ipc(...args)})
    else throw new Error('unknown step ' + op)
  }
  await sleep(d.waitMs ?? 1500)
  execFileSync('grim', [join(dir, 'capture-full.png')], {env, timeout: 30000})
  const tree = ipc('tree', d.surface)
  writeFileSync(join(dir, 'tree.json'), tree)
  writeFileSync(join(dir, 'steps.json'), JSON.stringify(trace, null, 1) + '\n')
  writeFileSync(join(dir, 'env.json'), JSON.stringify(envInfo, null, 1) + '\n')
  child.kill()
  await new Promise((r) => (child.exitCode !== null ? r() : child.once('close', r)))
  try { JSON.parse(tree) } catch { console.error('state ' + st.id + ': tree ask answered ' + tree.slice(0, 200)); failed++; continue }
  console.log('captured ' + basename(boardDir) + '/' + st.id)
}
await fake.stop()
rmSync(work, {recursive: true, force: true})
process.exit(failed ? 1 : 0)
