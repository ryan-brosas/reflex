import {expect, test} from 'bun:test'
import {chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {type Cfg, Daemon} from '../src/main.ts'
import {
  DEFAULT_SETTINGS,
  DESKTOP_ONLY_ERROR,
  isLocalRequest,
  readSettings,
  writeSettings,
} from '../src/settings-store.ts'

function withTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'rx-settings-'))
  return Promise.resolve(fn(dir)).finally(() => {
    rmSync(dir, {recursive: true, force: true})
  })
}

function makeDaemon(dir: string, token = 'test-token-123'): Daemon {
  const cfg: Cfg = {
    sock: join(dir, 'h.sock'),
    core: join(dir, 'c.sock'),
    shell: '/bin/sh',
    backend: 'core',
    link: join(dir, 'l.sock'),
    bind: '127.0.0.1',
    port: 0,
    token,
    jev: join(dir, 'jev'),
    harness: 'claude',
    threshold: 6000,
    home: dir,
    data: dir,
    web: dir,
    scan: '/usr/bin/true',
    undo: 0,
    shown: false,
  }
  return new Daemon(cfg)
}

test('readSettings returns defaults on missing, corrupt, or invalid fields', () =>
  withTempDir((dir) => {
    expect(readSettings(dir)).toEqual({...DEFAULT_SETTINGS})

    writeFileSync(join(dir, 'settings.json'), '{not json')
    expect(readSettings(dir)).toEqual({...DEFAULT_SETTINGS})

    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({
        startCore: 'yes',
        awakeBattery: 25,
        awakeMode: 'forever',
        harness: 'cobol',
        jevProvider: 'claude',
        roots: 'everywhere',
        remote: true,
        choices: ['claude', 'pi'],
      }),
    )
    const s = readSettings(dir)
    expect(s.startCore).toBe(true)
    expect(s.awakeBattery).toBe(20)
    expect(s.awakeMode).toBe('agents')
    expect(s.harness).toBe('claude')
    expect(s.jevProvider).toBe('typesafe')
    expect(s.roots).toBe('auto')
    expect(s.remote).toBe(true)
  }))

test('writeSettings merges keeping unknown keys, sets mode 0600, leaves no temp files', () =>
  withTempDir((dir) => {
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({choices: ['claude', 'pi[work]'], customMacKey: {nested: 42}}))
    chmodSync(file, 0o644)

    const res = writeSettings(dir, {harness: 'pi[work]', defaultMachine: 'vps'}, false)
    expect(res).toEqual({
      ok: true,
      settings: {...DEFAULT_SETTINGS, harness: 'pi[work]', defaultMachine: 'vps'},
      restart: false,
    })

    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(readdirSync(dir)).toEqual(['settings.json'])

    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    expect(raw.choices).toEqual(['claude', 'pi[work]'])
    expect(raw.customMacKey).toEqual({nested: 42})
    expect(raw.harness).toBe('pi[work]')
    expect(raw.defaultMachine).toBe('vps')
  }))

test('writeSettings validates every allowlisted key and refuses bad values without writing', () =>
  withTempDir((dir) => {
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({harness: 'claude'}))

    const goodPatch = {
      startCore: false,
      awakeMode: 'always',
      awakeBattery: 50,
      awakeDisplay: true,
      openIn: 'zed',
      jevProvider: 'gemini',
      jevLongContext: true,
      harness: 'pi-fabric[work_1.0]',
      defaultMachine: 'vps-1.tail',
      roots: ['/home/u/code', '/mnt/work/repo'],
      newRoot: '/home/u/code',
      newKeyword: 'start fresh',
      boatType: 'large',
      instaboxSize: '8x16',
      remote: true,
      remoteLAN: true,
      moveApproval: 'made',
      fileApproval: 'always',
      runApproval: 'macs',
    }
    const ok = writeSettings(dir, goodPatch, true)
    expect(ok).toEqual({ok: true, settings: goodPatch as typeof DEFAULT_SETTINGS, restart: true})

    const snapshot = readFileSync(file, 'utf8')
    const badPatches: [string, unknown][] = [
      ['startCore', 'true'],
      ['awakeDisplay', 1],
      ['jevLongContext', 'on'],
      ['remote', 1],
      ['remoteLAN', 'yes'],
      ['awakeMode', 'sometimes'],
      ['awakeBattery', 25],
      ['awakeBattery', '20'],
      ['openIn', 'zed;rm -rf /'],
      ['defaultMachine', 'vps 1'],
      ['defaultMachine', 'a'.repeat(65)],
      ['jevProvider', 'anthropic'],
      ['harness', 'cobol'],
      ['harness', 'claude[]'],
      ['harness', 'claude[bad;id]'],
      ['roots', 'everywhere'],
      ['roots', ['relative/path']],
      ['roots', ['/path:with:colon']],
      ['roots', ['/bad\npath']],
      ['newRoot', 'relative/path'],
      ['newRoot', '/bad\x00path'],
      ['newKeyword', 42],
      ['newKeyword', 'x'.repeat(65)],
      ['newKeyword', 'a\nb'],
      ['boatType', 'huge'],
      ['boatType', 4],
      ['instaboxSize', '0x16'],
      ['instaboxSize', '8x0'],
      ['instaboxSize', '1000x16'],
      ['instaboxSize', 'large'],
      ['moveApproval', 'macs'],
      ['fileApproval', 'macs'],
      ['runApproval', 'made'],
    ]
    for (const [key, value] of badPatches) {
      const r = writeSettings(dir, {[key]: value}, true)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.key).toBe(key)
    }
    expect(readFileSync(file, 'utf8')).toBe(snapshot)
  }))

test('newKeyword reads as "new project" until set, takes a phrase or "", and needs no desktop', () =>
  withTempDir((dir) => {
    const file = join(dir, 'settings.json')
    expect(readSettings(dir).newKeyword).toBe('new project')
    writeFileSync(file, '{}')
    expect(readSettings(dir).newKeyword).toBe('new project')

    const set = writeSettings(dir, {newKeyword: 'start fresh', harness: 'pi'}, false)
    expect(set).toMatchObject({ok: true, restart: false, settings: {newKeyword: 'start fresh', harness: 'pi'}})
    expect(readSettings(dir).newKeyword).toBe('start fresh')

    const off = writeSettings(dir, {newKeyword: ''}, false)
    expect(off).toMatchObject({ok: true, settings: {newKeyword: '', harness: 'pi'}})

    const snapshot = readFileSync(file, 'utf8')
    const bad = writeSettings(dir, {newKeyword: 'x'.repeat(65)}, false)
    expect(bad).toEqual({ok: false, error: 'expected a phrase of 64 characters or fewer, with no control characters', key: 'newKeyword'})
    expect(writeSettings(dir, {newKeyword: 'a\nb'}, false).ok).toBe(false)
    expect(writeSettings(dir, {newKeyword: 42}, false).ok).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe(snapshot)
  }))

test('writeSettings refuses secrets, tokens, credential commands, shell lines, and prototype keys atomically', () =>
  withTempDir((dir) => {
    const file = join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({harness: 'claude'}))
    const badKeys = [
      'token',
      'REFLEX_TOKEN',
      'apiKey',
      'jevKey',
      'TYPESAFE_API_KEY',
      'jevCredentialCommand',
      'JEV_CREDENTIAL_COMMAND',
      'DECISION_CREDENTIAL_COMMAND',
      'notifyWaiting',
      'notifyDone',
      'notifyPosts',
      'shell',
      'command',
      'choices',
      'constructor',
    ]
    for (const k of badKeys) {
      const r = writeSettings(dir, {harness: 'pi', [k]: 'secret-value'}, true)
      expect(r).toEqual({ok: false, error: 'setting is not allowed', key: k})
    }
    const protoPatch = JSON.parse('{"__proto__":{"polluted":true}}') as unknown
    const protoRes = writeSettings(dir, protoPatch, true)
    expect(protoRes).toEqual({ok: false, error: 'setting is not allowed', key: '__proto__'})
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({harness: 'claude'})
  }))

test('writeSettings reports restart flag and enforces desktop-only keys when !local', () =>
  withTempDir((dir) => {
    for (const key of ['jevProvider', 'jevLongContext', 'remote', 'remoteLAN', 'roots'] as const) {
      const val = key === 'jevProvider' ? 'openai' : key === 'roots' ? 'auto' : true
      const res = writeSettings(dir, {[key]: val}, true)
      expect(res.ok).toBe(true)
      if (res.ok) expect(res.restart).toBe(true)
    }
    const noRestart = writeSettings(dir, {startCore: false, awakeMode: 'off', awakeBattery: 10, openIn: 'files'}, true)
    expect(noRestart.ok).toBe(true)
    if (noRestart.ok) expect(noRestart.restart).toBe(false)

    for (const key of ['remote', 'remoteLAN', 'moveApproval', 'fileApproval', 'runApproval'] as const) {
      const val = key === 'remote' || key === 'remoteLAN' ? false : 'always'
      const refused = writeSettings(dir, {[key]: val}, false)
      expect(refused).toEqual({ok: false, error: DESKTOP_ONLY_ERROR, key, forbidden: true})
    }
    const defaultLocal = writeSettings(dir, {remote: true})
    expect(defaultLocal).toEqual({ok: false, error: DESKTOP_ONLY_ERROR, key: 'remote', forbidden: true})

    const allowedRemote = writeSettings(dir, {awakeMode: 'always', harness: 'codex', boatType: 'small', instaboxSize: '16x32'}, false)
    expect(allowedRemote.ok).toBe(true)
    expect(writeSettings(dir, {boatType: '', instaboxSize: ''}, false).ok).toBe(true)
  }))

test('isLocalRequest requires loopback peer, loopback Host, and zero proxy headers', () => {
  const req = (host: string | null, extra: Record<string, string> = {}) => {
    const headers = new Headers(extra)
    if (host !== null) headers.set('host', host)
    return new Request('http://127.0.0.1:47823/api/settings', {headers})
  }
  expect(isLocalRequest(req('127.0.0.1:47823'), '127.0.0.1')).toBe(true)
  expect(isLocalRequest(req('localhost:47823'), '::1')).toBe(true)
  expect(isLocalRequest(req('[::1]:47823'), {address: '::ffff:127.0.0.1'})).toBe(true)
  expect(isLocalRequest(req('localhost'), {requestIP: () => ({address: '127.0.0.1'})})).toBe(true)

  expect(isLocalRequest(req(null), '127.0.0.1')).toBe(false)
  expect(isLocalRequest(req('omarchy.tail9.ts.net'), '127.0.0.1')).toBe(false)
  expect(isLocalRequest(req('127.0.0.1:47823'), '100.64.0.5')).toBe(false)
  expect(isLocalRequest(req('127.0.0.1:47823'), null)).toBe(false)
  expect(isLocalRequest(req('127.0.0.1:47823', {'x-forwarded-for': '100.64.0.5'}), '127.0.0.1')).toBe(false)
  expect(isLocalRequest(req('127.0.0.1:47823', {forwarded: 'for=100.64.0.5'}), '127.0.0.1')).toBe(false)
  expect(isLocalRequest(req('127.0.0.1:47823', {'tailscale-user-login': 'me@example.com'}), '127.0.0.1')).toBe(false)
  expect(isLocalRequest(req('127.0.0.1:47823', {'x-forwarded-host': 'omarchy.tail9.ts.net'}), '127.0.0.1')).toBe(false)
})

test('HTTP /api/settings requires auth, enforces local, and updates GET /api/config harness', () =>
  withTempDir(async (dir) => {
    const d = makeDaemon(dir, 'secret-tok')
    const srv = d.startServer(0, '127.0.0.1')
    const base = `http://127.0.0.1:${srv.port}`
    try {
      const unauth = await fetch(`${base}/api/settings`)
      expect(unauth.status).toBe(401)
      const unauthPost = await fetch(`${base}/api/settings`, {method: 'POST', body: '{"harness":"pi"}'})
      expect(unauthPost.status).toBe(401)

      const auth = {authorization: 'Bearer secret-tok', 'content-type': 'application/json'}
      const getLocal = await (await fetch(`${base}/api/settings`, {headers: auth})).json()
      expect(getLocal).toEqual({ok: true, settings: {...DEFAULT_SETTINGS}, local: true})

      const saved = await (
        await fetch(`${base}/api/settings`, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({harness: 'pi[work]', defaultMachine: 'vps'}),
        })
      ).json()
      expect(saved).toMatchObject({ok: true, restart: false, settings: {harness: 'pi[work]', defaultMachine: 'vps'}})

      const cfg = await (await fetch(`${base}/api/config`, {headers: auth})).json()
      expect(cfg).toMatchObject({ok: true, harness: 'pi[work]', defaultMachine: 'vps'})

      const restartSave = await (
        await fetch(`${base}/api/settings`, {method: 'POST', headers: auth, body: JSON.stringify({remote: true})})
      ).json()
      expect(restartSave).toMatchObject({ok: true, restart: true, settings: {remote: true}})

      const phoneGet = await (
        await fetch(`${base}/api/settings`, {headers: {...auth, 'tailscale-user-login': 'phone@tailnet'}})
      ).json()
      expect(phoneGet).toMatchObject({ok: true, local: false})

      const phonePost = await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: {...auth, 'x-forwarded-for': '100.64.0.2'},
        body: JSON.stringify({remote: false}),
      })
      expect(phonePost.status).toBe(403)
      expect(await phonePost.json()).toEqual({ok: false, error: DESKTOP_ONLY_ERROR, key: 'remote'})
      expect(readSettings(dir).remote).toBe(true)

      const badJson = await fetch(`${base}/api/settings`, {method: 'POST', headers: auth, body: '{'})
      expect(badJson.status).toBe(400)

      const viaDispatch = String(
        await d.dispatch({
          method: 'POST',
          path: '/api/settings',
          query: [],
          headers: [{name: 'authorization', value: 'Bearer secret-tok'}],
          body: JSON.stringify({runApproval: 'always'}),
        }),
      )
      expect(viaDispatch.startsWith('HTTP/1.1 403 ')).toBe(true)
      expect(JSON.parse(viaDispatch.slice(viaDispatch.indexOf('\r\n\r\n') + 4))).toEqual({
        ok: false,
        error: DESKTOP_ONLY_ERROR,
        key: 'runApproval',
      })
    } finally {
      srv.stop(true)
      d.close()
    }
  }))
