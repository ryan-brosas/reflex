import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, test} from 'bun:test'
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {keychainStore, secretStore} from '../src/profile'
import * as ss from '../src/secret'

const FAKE_SCRIPT = `
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

const args = process.argv.slice(2)
const dir = process.env.FAKE_SECRET_DIR
if (!dir) { process.stderr.write('FAKE_SECRET_DIR unset\\n'); process.exit(2) }
mkdirSync(dir, {recursive: true})
writeFileSync(join(dir, 'argv.log'), JSON.stringify(args) + '\\n', {flag: 'a'})

const sub = args[0]
if (sub !== 'lookup' && sub !== 'store') { process.stderr.write('unknown command\\n'); process.exit(2) }
let i = 1, label = ''
while (i < args.length && args[i].startsWith('-')) {
  const a = args[i++]
  if (a === '--') break
  if (sub === 'store' && a.startsWith('--label=')) label = a.slice(8)
  else if (sub === 'store' && a === '--label' && i < args.length) label = args[i++]
  else { process.stderr.write('bad flag: ' + a + '\\n'); process.exit(2) }
}
const rest = args.slice(i)
if (rest.length < 2 || rest.length % 2 !== 0) { process.stderr.write('attribute pairs required\\n'); process.exit(2) }
if (sub === 'store' && !label) { process.stderr.write('--label required\\n'); process.exit(2) }
if (process.env.FAKE_SECRET_FAIL) { process.stderr.write(process.env.FAKE_SECRET_FAIL + '\\n'); process.exit(1) }

const pairs = []
for (let k = 0; k < rest.length; k += 2) pairs.push([rest[k], rest[k + 1]])
pairs.sort((a, b) => (a[0] + '\\0' + a[1]).localeCompare(b[0] + '\\0' + b[1]))
const key = createHash('sha256').update(JSON.stringify(pairs)).digest('hex')
const file = join(dir, key)

if (sub === 'lookup') {
  if (!existsSync(file)) process.exit(1)
  process.stdout.write(readFileSync(file))
  process.exit(0)
}
const stdin = readFileSync(0, 'utf8')
writeFileSync(file, process.env.FAKE_SECRET_CORRUPT ? stdin + ':corrupted' : stdin)
process.exit(0)
`

let T = '', bin = '', store = ''
const saved = {...process.env}
const restoreEnv = () => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
  Object.assign(process.env, saved)
}

beforeAll(() => {
  T = mkdtempSync(join(tmpdir(), 'reflex-keys-secret-'))
  bin = join(T, 'bin')
  store = join(T, 'store')
  mkdirSync(bin, {recursive: true})
  mkdirSync(store, {recursive: true})
  writeFileSync(join(bin, 'fake-secret-tool.mjs'), FAKE_SCRIPT)
  writeFileSync(join(bin, 'secret-tool'), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, 'fake-secret-tool.mjs')}" "$@"\n`)
  chmodSync(join(bin, 'secret-tool'), 0o755)
})

afterAll(() => {
  restoreEnv()
  rmSync(T, {recursive: true, force: true})
})

beforeEach(() => {
  process.env.PATH = `${bin}:/usr/bin:/bin`
  process.env.DBUS_SESSION_BUS_ADDRESS = 'unix:path=/tmp/fake-dbus'
  process.env.REFLEX_KEYS_OS = 'linux'
  delete process.env.REFLEX_KEYS_STORE
  process.env.FAKE_SECRET_DIR = store
  delete process.env.FAKE_SECRET_FAIL
  delete process.env.FAKE_SECRET_CORRUPT
})

afterEach(() => restoreEnv())

describe('secret-tool store', () => {
  test('available() and secretStore() respect OS, PATH, D-Bus, and REFLEX_KEYS_STORE', () => {
    expect(ss.available()).toBe(true)
    expect(secretStore()).toBe(true)
    expect(keychainStore()).toBe(false)
    process.env.REFLEX_KEYS_STORE = 'file'
    expect(secretStore()).toBe(false)
    delete process.env.REFLEX_KEYS_STORE
    delete process.env.DBUS_SESSION_BUS_ADDRESS
    expect(ss.available()).toBe(false)
    expect(secretStore()).toBe(false)
    process.env.DBUS_SESSION_BUS_ADDRESS = 'unix:path=/tmp/fake-dbus'
    process.env.PATH = '/nonexistent-path'
    expect(ss.available()).toBe(false)
    process.env.PATH = `${bin}:/usr/bin:/bin`
    process.env.REFLEX_KEYS_OS = 'darwin'
    expect(secretStore()).toBe(false)
    expect(keychainStore()).toBe(true)
  })

  test('absent item returns null on read and false on present', () => {
    const it = {service: 'gemini', username: 'absent-user'}
    expect(ss.present(it)).toBe(false)
    expect(ss.read(it)).toBe(null)
  })

  test('write sends value on stdin (never in argv), verifies read-back, and updates', () => {
    const it = {service: 'gemini', username: 'antigravity', label: 'Antigravity (gemini)'}
    const secretVal = '{"token":{"access_token":"secret-tok-1"}}'
    ss.write(it, secretVal)
    expect(ss.present(it)).toBe(true)
    expect(ss.read(it)).toBe(secretVal)
    const argvLog = readFileSync(join(store, 'argv.log'), 'utf8')
    expect(argvLog).not.toContain(secretVal)
    expect(argvLog).not.toContain('secret-tok-1')
    expect(argvLog).toContain('"--label=Antigravity (gemini)"')

    const updated = '{"token":{"access_token":"secret-tok-2"}}'
    ss.write(it, updated)
    expect(ss.read(it)).toBe(updated)
    expect(readFileSync(join(store, 'argv.log'), 'utf8')).not.toContain('secret-tok-2')
  })

  test('read-back mismatch fails', () => {
    process.env.FAKE_SECRET_CORRUPT = '1'
    expect(() => ss.write({service: 'gemini', username: 'corrupt'}, '{"ok":1}')).toThrow("didn't take")
  })

  test('Secret Service errors throw with stderr detail instead of returning null', () => {
    process.env.FAKE_SECRET_FAIL = 'secret-tool: Cannot unlock keyring'
    const it = {service: 'gemini', username: 'err-user'}
    expect(() => ss.read(it)).toThrow('Cannot unlock keyring')
    expect(() => ss.write(it, '{"x":1}')).toThrow('Cannot unlock keyring')
    expect(ss.present(it)).toBe(false)
  })

  test('rejects invalid attributes or control characters before spawning', () => {
    expect(() => ss.read({service: '-bad', username: 'u'})).toThrow()
    expect(() => ss.read({service: 'gemini', username: 'u\nx'})).toThrow()
    expect(() => ss.write({service: 'gemini', username: 'u', label: 'bad\nlabel'}, 'x')).toThrow()
  })
})
