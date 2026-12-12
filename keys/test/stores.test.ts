// The file and SQLite stores (amp, grok, opencode), the locks shared with the harnesses,
// and the atomic write, in a temp HOME.
import {afterAll, beforeAll, describe, expect, test} from 'bun:test'
import {Database} from 'bun:sqlite'
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {dirLock, flock} from '../src/lock'
import {parse} from '../src/profile'
import {storeFor} from '../src/stores'
import {atomicWrite, redact} from '../src/util'
import {readJ, world, writeJ, type World} from './world'

let T = ''
const saved = {...process.env}
beforeAll(() => { T = mkdtempSync(join(tmpdir(), 'reflex-keys-stores-')); Object.assign(process.env, {HOME: T, REFLEX_KEYS_STORE: 'file', REFLEX_KEYS_OS: 'linux'}) })
afterAll(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
  Object.assign(process.env, saved)
  rmSync(T, {recursive: true, force: true})
})

describe('stores', () => {
  test("agy off a Mac: the Keychain's value lands as agy's JSON file, and reads back the same", async () => {
    const p = parse('agy[t]'), s = storeFor(p), f = join(p.hhome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
    const json = JSON.stringify({token: {access_token: 'a1', token_type: 'Bearer', refresh_token: 'r1', expiry: '2030-01-01T00:00:00Z'}, auth_method: 'oauth', id_token_email: 'x@example.com'})
    const value = 'go-keyring-base64:' + Buffer.from(json).toString('base64')
    expect(await s.read()).toBe(null)
    await s.write({value}, false)
    expect(readJ(f)).toEqual(JSON.parse(json))
    expect(statSync(f).mode & 0o777).toBe(0o600)
    const back = await s.read()
    expect(back).toEqual({value})
    expect(s.fingerprint(back)).toBe(s.fingerprint({value}))
    await expect(s.write({value: 'go-keyring-base64:' + Buffer.from('not json').toString('base64')}, false)).rejects.toThrow()
    expect(readJ(f)).toEqual(JSON.parse(json))
  })

  test('grok: an oidc refresh token is left out of a copy; API keys stay', async () => {
    const p = parse('grok[t]'), s = storeFor(p), f = join(p.hhome, '.grok', 'auth.json')
    const login = {
      'https://auth.x.ai::b1a0': {key: 'k1', auth_mode: 'oidc', refresh_token: 'r1', expires_at: new Date(Date.now() + 3_600_000).toISOString(), create_time: new Date().toISOString()},
      'xai::api_key': {key: 'xai-1', auth_mode: 'api_key'},
    }
    writeJ(f, {other: {key: 'mine', auth_mode: 'api_key'}})
    expect(s.usable(login)).toBe(true)
    await s.write(login, false)
    const got = readJ(f)
    expect('refresh_token' in got['https://auth.x.ai::b1a0']).toBe(false)
    expect(got['xai::api_key'].key).toBe('xai-1')
    expect(got.other.key).toBe('mine')
    expect(s.usable(got)).toBe(false)
    expect(statSync(f).mode & 0o777).toBe(0o600)
  })

  test('amp: the API key copied as is, MCP OAuth tokens stay per machine', async () => {
    const p = parse('amp[t]'), s = storeFor(p), f = join(p.hhome, '.local', 'share', 'amp', 'secrets.json')
    writeJ(f, {'apiKey@https://ampcode.com/': 'old', 'mcp-oauth-token@x': 'here'})
    await s.write({'apiKey@https://ampcode.com/': 'new', 'mcp-oauth-token@x': 'there'}, false)
    expect(readJ(f)).toEqual({'apiKey@https://ampcode.com/': 'new', 'mcp-oauth-token@x': 'here'})
    expect(await s.read()).toEqual({'apiKey@https://ampcode.com/': 'new'})
  })

  test('opencode: rotating rows get refresh "" and expires 0; Copilot and keys as they are; other rows untouched', async () => {
    const p = parse('opencode[t]'), s = storeFor(p), f = join(p.hhome, '.local', 'share', 'opencode', 'opencode.db')
    mkdirSync(join(f, '..'), {recursive: true})
    const d = new Database(f, {create: true})
    d.exec('PRAGMA journal_mode = WAL')
    d.exec('CREATE TABLE credential (id TEXT PRIMARY KEY, integration_id TEXT, label TEXT, value TEXT, active INTEGER, connector_id TEXT, method_id TEXT, time_created INTEGER, time_updated INTEGER)')
    d.query('INSERT INTO credential VALUES (?, ?, ?, ?, 1, NULL, ?, 1, 1)').run('cred_mcp', 'mcp:x', 'mcp', JSON.stringify({type: 'oauth', refresh: 'keep', access: 'a', expires: 5}), 'oauth')
    d.close()
    const rows = [
      {id: 'cred_oa', integration_id: 'openai', label: 'me', value: {type: 'oauth', methodID: 'chatgpt-browser', refresh: 'r1', access: 'a1', expires: Date.now() + 3_600_000}, active: 1, connector_id: null, method_id: 'chatgpt-browser', time_created: 2, time_updated: 2},
      {id: 'cred_gh', integration_id: 'github-copilot', label: 'gh', value: {type: 'oauth', methodID: 'device', refresh: 'gho', access: 'gho', expires: 0}, active: 1, connector_id: null, method_id: 'device', time_created: 2, time_updated: 2},
    ]
    expect(s.usable({rows})).toBe(true)
    await s.write({rows}, false)
    const got = (await s.read()).rows
    const oa = got.find((r: any) => r.id === 'cred_oa'), gh = got.find((r: any) => r.id === 'cred_gh')
    expect(oa.value).toMatchObject({refresh: '', expires: 0, access: 'a1'})
    expect(gh.value.refresh).toBe('gho')
    const db = new Database(f, {readonly: true})
    expect(JSON.parse((db.query("SELECT value FROM credential WHERE id = 'cred_mcp'").get() as any).value).refresh).toBe('keep')
    db.close()
    // a newer copy replaces the row in place
    await s.write({rows: [{...rows[0], value: {...rows[0].value, access: 'a2'}}]}, true)
    expect((await s.read()).rows.find((r: any) => r.id === 'cred_oa').value).toMatchObject({access: 'a2', refresh: 'r1'})
  })

  test('pi-fabric: parses bare and profiled specs and uses PI_CODING_AGENT_DIR auth.json like pi', async () => {
    const bare = parse('pi-fabric')
    expect(bare.harness).toBe('pi-fabric')
    expect(bare.name).toBe('')
    expect(bare.key).toBe('pi-fabric')

    const p = parse('pi-fabric[w]'), s = storeFor(p), f = join(p.dir!, 'pi-fabric', 'auth.json')
    expect(p.env.PI_CODING_AGENT_DIR).toBe(join(p.dir!, 'pi-fabric'))
    expect(s.where).toBe(f)
    const login = {
      anthropic: {type: 'oauth', refresh: 'rt-1', access: 'at-1', expires: Date.now() + 3_600_000},
      'github-copilot': {type: 'oauth', refresh: 'gho-1', access: 'gho-1', expires: Date.now() + 3_600_000},
    }
    expect(s.usable(login)).toBe(true)
    await s.write(login, false)
    const got = readJ(f)
    expect(got.anthropic.refresh).toBe('reflex-keys:not-the-holder')
    expect(got['github-copilot'].refresh).toBe('gho-1')
    expect(s.usable(got)).toBe(false)
  })
})

describe('locks and writes', () => {
  test("flock excludes another process (as Codex's and grok's locks do)", async () => {
    const f = join(T, 'auth.lock')
    const other = Bun.spawn(['python3', '-I', '-c', `import fcntl,time,sys\nf=open(sys.argv[1],'a')\nfcntl.flock(f,fcntl.LOCK_EX)\nprint('held',flush=True)\ntime.sleep(1.5)`, f], {stdout: 'pipe'})
    const reader = other.stdout.getReader()
    await reader.read()   // 'held'
    const t = Date.now()
    await flock(f, () => {}, {wait: 10_000})
    expect(Date.now() - t).toBeGreaterThan(800)
    await other.exited
  })

  test('a directory lock waits for its holder, clears one a dead process left, and is reentrant', async () => {
    const l = join(T, 'x.lock')
    let inner = false
    await dirLock(l, () => dirLock(l, () => { inner = true }, {stale: 5_000}), {stale: 5_000})
    expect(inner).toBe(true)
    mkdirSync(l); Bun.write(`${l}.reflex-keys`, '999999')   // left by a process that's gone
    await dirLock(l, () => {}, {stale: 60_000, wait: 2_000})
    mkdirSync(l)                                              // someone else's, fresh
    await expect(dirLock(l, () => {}, {stale: 60_000, wait: 300})).rejects.toThrow('locked')
    rmSync(l, {recursive: true})
  })

  test('atomic write: private, replaces a link target, never a partial file', () => {
    const f = join(T, 'a.json')
    atomicWrite(f, '{"a":1}')
    expect(statSync(f).mode & 0o777).toBe(0o600)
    atomicWrite(f, '{"a":2}')
    expect(readJ(f)).toEqual({a: 2})
  })

  test('redact hides anything token-like', () => {
    expect(redact('failed: sk-ant-oat01-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 bad')).toBe('failed: […] bad')
    expect(redact('claude[work]: gen 3')).toBe('claude[work]: gen 3')
  })
})

const FAKE_SECRET_TOOL = `
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
const args = process.argv.slice(2), dir = process.env.FAKE_SECRET_DIR
mkdirSync(dir, {recursive: true})
writeFileSync(join(dir, 'argv.log'), JSON.stringify(args) + '\\n', {flag: 'a'})
const sub = args[0]
if (sub !== 'lookup' && sub !== 'store') process.exit(2)
let i = 1, label = ''
while (i < args.length && args[i].startsWith('-')) {
  const a = args[i++]
  if (a === '--') break
  if (sub === 'store' && a.startsWith('--label=')) label = a.slice(8)
  else if (sub === 'store' && a === '--label' && i < args.length) label = args[i++]
  else process.exit(2)
}
const rest = args.slice(i)
if (rest.length < 2 || rest.length % 2 !== 0 || (sub === 'store' && !label)) process.exit(2)
const pairs = []
for (let k = 0; k < rest.length; k += 2) pairs.push([rest[k], rest[k + 1]])
pairs.sort((a, b) => (a[0] + '\\0' + a[1]).localeCompare(b[0] + '\\0' + b[1]))
const file = join(dir, createHash('sha256').update(JSON.stringify(pairs)).digest('hex'))
if (sub === 'lookup') {
  if (!existsSync(file)) process.exit(1)
  process.stdout.write(readFileSync(file))
  process.exit(0)
}
writeFileSync(file, readFileSync(0, 'utf8'))
`

describe('agy on linux Secret Service', () => {
  const setupSecret = () => {
    const dir = mkdtempSync(join(T, 'sec-'))
    const bin = join(dir, 'bin'), sdir = join(dir, 'store'), home = join(dir, 'home')
    mkdirSync(bin, {recursive: true}); mkdirSync(sdir, {recursive: true}); mkdirSync(home, {recursive: true})
    writeFileSync(join(bin, 'fake-secret.mjs'), FAKE_SECRET_TOOL)
    writeFileSync(join(bin, 'secret-tool'), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, 'fake-secret.mjs')}" "$@"\n`)
    chmodSync(join(bin, 'secret-tool'), 0o755)
    return {dir, bin, sdir, home}
  }
  const withEnv = async (patch: Record<string, string | undefined>, fn: () => Promise<void>) => {
    const snap = {...process.env}
    for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    try { await fn() } finally {
      for (const k of Object.keys(process.env)) if (!(k in snap)) delete process.env[k]
      Object.assign(process.env, snap)
    }
  }

  test('prefers Secret Service for bare agy when present, matches Mac fingerprint, and writes back to Secret Service', async () => {
    const {bin, sdir, home} = setupSecret()
    const json1 = JSON.stringify({token: {access_token: 'kr-a1', refresh_token: 'kr-r1'}, auth_method: 'oauth'})
    const json2 = JSON.stringify({token: {access_token: 'kr-a2', refresh_token: 'kr-r2'}, auth_method: 'oauth'})
    const wire1 = 'go-keyring-base64:' + Buffer.from(json1).toString('base64')
    const wire2 = 'go-keyring-base64:' + Buffer.from(json2).toString('base64')
    await withEnv({HOME: home, PATH: `${bin}:/usr/bin:/bin`, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/fake-bus', REFLEX_KEYS_OS: 'linux', REFLEX_KEYS_STORE: undefined, FAKE_SECRET_DIR: sdir}, async () => {
      Bun.spawnSync([join(bin, 'secret-tool'), 'store', '--label=Antigravity', 'service', 'gemini', 'username', 'antigravity'], {env: process.env, stdin: Buffer.from(json1)})
      const f = join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
      writeJ(f, {token: {access_token: 'file-old'}})
      const s = storeFor(parse('agy'))
      expect(s.where).toBe('Secret Service "gemini"')
      const got = await s.read()
      expect(got).toEqual({value: wire1})
      await s.write({value: wire2}, false)
      expect(await s.read()).toEqual({value: wire2})
      expect(readJ(f)).toEqual({token: {access_token: 'file-old'}})
      expect(readFileSync(join(sdir, 'argv.log'), 'utf8')).not.toContain('kr-r2')
      await expect(s.write({value: 'go-keyring-base64:' + Buffer.from('not json').toString('base64')}, false)).rejects.toThrow()
      expect(await s.read()).toEqual({value: wire2})
    })
    await withEnv({HOME: home, REFLEX_KEYS_OS: 'darwin', REFLEX_KEYS_STORE: 'keychain'}, async () => {
      const mac = storeFor(parse('agy'))
      await withEnv({HOME: home, PATH: `${bin}:/usr/bin:/bin`, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/fake-bus', REFLEX_KEYS_OS: 'linux', REFLEX_KEYS_STORE: undefined, FAKE_SECRET_DIR: sdir}, async () => {
        const lin = storeFor(parse('agy'))
        expect(lin.fingerprint({value: wire2})).toBe(mac.fingerprint({value: wire2}))
      })
    })
  })

  test('falls back to file when Secret Service item is absent and writes back to file; writes new login to Secret Service', async () => {
    const {bin, sdir, home} = setupSecret()
    const fileJson = {token: {access_token: 'f-a1', refresh_token: 'f-r1'}, auth_method: 'oauth'}
    const fileNext = JSON.stringify({token: {access_token: 'f-a2', refresh_token: 'f-r2'}, auth_method: 'oauth'})
    await withEnv({HOME: home, PATH: `${bin}:/usr/bin:/bin`, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/fake-bus', REFLEX_KEYS_OS: 'linux', REFLEX_KEYS_STORE: undefined, FAKE_SECRET_DIR: sdir}, async () => {
      const p = parse('agy')
      const f = join(p.hhome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
      writeJ(f, fileJson)
      const s = storeFor(p)
      expect(s.where).toBe(f)
      expect(await s.read()).toEqual({value: 'go-keyring-base64:' + Buffer.from(JSON.stringify(fileJson)).toString('base64')})
      await s.write({value: 'go-keyring-base64:' + Buffer.from(fileNext).toString('base64')}, false)
      expect(readJ(f)).toEqual(JSON.parse(fileNext))
      expect(statSync(f).mode & 0o777).toBe(0o600)
      expect(Bun.spawnSync([join(bin, 'secret-tool'), 'lookup', 'service', 'gemini', 'username', 'antigravity'], {env: process.env}).exitCode).toBe(1)
    })
    const {bin: bin2, sdir: sdir2, home: home2} = setupSecret()
    await withEnv({HOME: home2, PATH: `${bin2}:/usr/bin:/bin`, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/fake-bus', REFLEX_KEYS_OS: 'linux', REFLEX_KEYS_STORE: undefined, FAKE_SECRET_DIR: sdir2}, async () => {
      const p = parse('agy'), s = storeFor(p), f = join(p.hhome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
      const wire = 'go-keyring-base64:' + Buffer.from(fileNext).toString('base64')
      expect(await s.read()).toBe(null)
      await s.write({value: wire}, false)
      expect(existsSync(f)).toBe(false)
      expect(await s.read()).toEqual({value: wire})
    })
  })

  test('named agy profile stays on file and warns once about per-session Secret Service', async () => {
    const {bin, sdir, home} = setupSecret()
    const errs: string[] = []
    const origWrite = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: any) => { errs.push(String(chunk)); return true }) as any
    try {
      await withEnv({HOME: home, PATH: `${bin}:/usr/bin:/bin`, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/fake-bus', REFLEX_KEYS_OS: 'linux', REFLEX_KEYS_STORE: undefined, FAKE_SECRET_DIR: sdir}, async () => {
        Bun.spawnSync([join(bin, 'secret-tool'), 'store', '--label=Antigravity', 'service', 'gemini', 'username', 'antigravity'], {env: process.env, stdin: Buffer.from(JSON.stringify({token: {access_token: 'personal'}}))})
        const p = parse('agy[work-sec]')
        const f = join(p.hhome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
        const s1 = storeFor(p)
        const s2 = storeFor(p)
        expect(s1.where).toBe(f)
        expect(s2.where).toBe(f)
        expect(await s1.read()).toBe(null)
        const workJson = JSON.stringify({token: {access_token: 'work-only'}})
        await s1.write({value: 'go-keyring-base64:' + Buffer.from(workJson).toString('base64')}, false)
        expect(readJ(f)).toEqual(JSON.parse(workJson))
        expect(Bun.spawnSync([join(bin, 'secret-tool'), 'lookup', 'service', 'gemini', 'username', 'antigravity'], {env: process.env}).stdout.toString()).toContain('personal')
      })
    } finally { process.stderr.write = origWrite }
    const warns = errs.filter(l => l.includes('agy[work-sec]') && l.includes('Secret Service'))
    expect(warns.length).toBe(1)
  })
})

describe('ops holder on linux and darwin', () => {
  const worlds: World[] = []
  const mkWorld = (machines: Record<string, 'darwin' | 'linux'>) => {
    const w = world(machines)
    worlds.push(w)
    return w
  }
  const claudeFile = (w: World, m: string) => w.path(m, '.reflex', 'profiles', 'claude', 'work', 'claude', '.credentials.json')
  const login = (at: string, rt: string) => ({
    claudeAiOauth: {accessToken: at, refreshToken: rt, expiresAt: Date.now() + 3_600_000, scopes: ['user:inference']},
  })
  const ok = (r: {code: number | null; out: string; err: string}) => {
    if (r.code !== 0) throw new Error(`exit ${r.code}: ${r.err}${r.out}`)
    return r
  }
  const st = (w: World, m: string) => JSON.parse(ok(w.run(m, ['status', '--json'])).out) as any[]

  afterAll(() => { for (const w of worlds) w.done() })

  test('linux machines can seed, hand over with hold --on, and takeover without REFLEX_KEYS_ANY_HOLDER', () => {
    const w = mkWorld({desk: 'linux', vps: 'linux'})
    writeJ(claudeFile(w, 'desk'), login('at-lin-1', 'rt-lin-1'))
    ok(w.run('desk', ['seed', 'claude[work]']))
    expect(st(w, 'desk')[0]).toMatchObject({here: 'holder', epoch: 1, current: ['vps']})
    expect('refreshToken' in readJ(claudeFile(w, 'vps')).claudeAiOauth).toBe(false)

    ok(w.run('desk', ['hold', 'claude[work]', '--on', 'vps']))
    expect(st(w, 'vps')[0]).toMatchObject({here: 'holder', epoch: 2})
    expect(readJ(claudeFile(w, 'vps')).claudeAiOauth.refreshToken).toBe('rt-lin-1')
    expect('refreshToken' in readJ(claudeFile(w, 'desk')).claudeAiOauth).toBe(false)

    w.down('vps')
    writeJ(claudeFile(w, 'desk'), login('at-lin-2', 'rt-lin-2'))
    ok(w.run('desk', ['hold', 'claude[work]', '--on', 'here', '--force']))
    expect(st(w, 'desk')[0]).toMatchObject({here: 'holder', epoch: 3})

    writeJ(claudeFile(w, 'desk'), login('at-lin-3', 'rt-lin-3'))
    ok(w.run('desk', ['takeover', 'claude[work]']))
    expect(st(w, 'desk')[0]).toMatchObject({here: 'holder', epoch: 4})
  })

  test('darwin holder behavior remains unchanged', () => {
    const w = mkWorld({mac: 'darwin', box: 'linux'})
    writeJ(claudeFile(w, 'mac'), login('at-mac-1', 'rt-mac-1'))
    ok(w.run('mac', ['seed', 'claude[work]']))
    expect(st(w, 'mac')[0]).toMatchObject({here: 'holder', epoch: 1, current: ['box']})
    ok(w.run('mac', ['hold', 'claude[work]', '--on', 'box']))
    expect(st(w, 'box')[0]).toMatchObject({here: 'holder', epoch: 2})
    ok(w.run('box', ['hold', 'claude[work]', '--on', 'mac']))
    expect(st(w, 'mac')[0]).toMatchObject({here: 'holder', epoch: 3})
    w.down('box')
    writeJ(claudeFile(w, 'mac'), login('at-mac-2', 'rt-mac-2'))
    ok(w.run('mac', ['takeover', 'claude[work]']))
    expect(st(w, 'mac')[0]).toMatchObject({here: 'holder', epoch: 4})
  })

  test('non-darwin/non-linux OS still requires REFLEX_KEYS_ANY_HOLDER', () => {
    const w = mkWorld({bsd: 'linux', peer: 'linux'})
    writeJ(claudeFile(w, 'bsd'), login('at-bsd-1', 'rt-bsd-1'))
    const env = {REFLEX_KEYS_OS: 'freebsd'}
    expect(w.run('bsd', ['seed', 'claude[work]'], undefined, env).code).toBe(1)
    expect(w.run('bsd', ['takeover', 'claude[work]'], undefined, env).code).toBe(1)
    expect(w.run('bsd', ['hold', 'claude[work]', '--on', 'here'], undefined, env).code).toBe(1)
    ok(w.run('bsd', ['seed', 'claude[work]'], undefined, {...env, REFLEX_KEYS_ANY_HOLDER: '1'}))
    expect(st(w, 'bsd')[0]).toMatchObject({here: 'holder', epoch: 1})
  })
})
