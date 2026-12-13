import {execFileSync} from 'node:child_process'
import {expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DATA_FILES, MAX_DATA_BYTES, readDataFile} from '../src/data-files.ts'
import {type Cfg, Daemon} from '../src/main.ts'

function withTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'rx-data-'))
  return Promise.resolve(fn(dir)).finally(() => {
    rmSync(dir, {recursive: true, force: true})
  })
}

function makeDaemon(dir: string, web: string, token = 'secret-tok'): Daemon {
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
    web,
    scan: '/usr/bin/true',
    undo: 0,
    shown: false,
  }
  return new Daemon(cfg)
}

test('the allowlist is exactly the two private data files', () => {
  expect([...DATA_FILES].sort()).toEqual(['machines.json', 'profile-usage.json'])
})

test('readDataFile serves an allowlisted regular file and nothing else', () =>
  withTempDir((dir) => {
    writeFileSync(join(dir, 'machines.json'), '{"rows":[]}\n')
    writeFileSync(join(dir, 'settings.json'), '{"secret":1}')
    writeFileSync(join(dir, 'reflexd.env'), 'REFLEX_TOKEN=x')
    writeFileSync(join(dir, 'setup.json'), '{"harness":"pi"}')
    expect(readDataFile(dir, 'machines.json')).toEqual({ok: true, body: '{"rows":[]}\n'})
    for (const name of ['settings.json', 'reflexd.env', 'setup.json', '../settings.json', '..%2fsettings.json', 'machines.json/', '/machines.json', 'machines.json\0', '', 'Machines.json']) {
      expect(readDataFile(dir, name)).toMatchObject({ok: false, status: 404})
    }
    // Missing file, directory, symlink, oversize.
    expect(readDataFile(dir, 'profile-usage.json')).toMatchObject({ok: false, status: 404})
    mkdirSync(join(dir, 'profile-usage.json'))
    expect(readDataFile(dir, 'profile-usage.json')).toMatchObject({ok: false, status: 404})
    rmSync(join(dir, 'profile-usage.json'), {recursive: true})
    symlinkSync(join(dir, 'settings.json'), join(dir, 'profile-usage.json'))
    expect(readDataFile(dir, 'profile-usage.json')).toMatchObject({ok: false, status: 404})
    unlinkSync(join(dir, 'profile-usage.json'))
    writeFileSync(join(dir, 'profile-usage.json'), 'x'.repeat(MAX_DATA_BYTES + 1))
    expect(readDataFile(dir, 'profile-usage.json')).toMatchObject({ok: false, status: 413})
  }))

test('readDataFile answers 404 for a FIFO at once instead of blocking in open', () =>
  withTempDir((dir) => {
    execFileSync('mkfifo', [join(dir, 'machines.json')])
    expect(readDataFile(dir, 'machines.json')).toMatchObject({ok: false, status: 404})
  }))

test('HTTP GET /api/data/<name> needs the token, serves only the allowlist, and web/ never holds the files', () =>
  withTempDir(async (dir) => {
    const web = join(dir, 'web')
    mkdirSync(web)
    writeFileSync(join(dir, 'machines.json'), '{"at":1,"rows":[{"key":"vps"}]}')
    writeFileSync(join(dir, 'setup.json'), '{"harness":"pi"}')
    writeFileSync(join(dir, 'settings.json'), '{"secret":1}')
    writeFileSync(join(web, 'index.html'), '<html></html>')
    const d = makeDaemon(dir, web)
    const srv = d.startServer(0, '127.0.0.1')
    const base = `http://127.0.0.1:${srv.port}`
    const auth = {authorization: 'Bearer secret-tok'}
    try {
      // Token required.
      expect((await fetch(`${base}/api/data/machines.json`)).status).toBe(401)
      expect((await fetch(`${base}/api/data/machines.json`, {headers: {authorization: 'Bearer wrong'}})).status).toBe(401)
      expect((await fetch(`${base}/api/data/nope.json`)).status).toBe(401)

      // Served with the token: the file, as JSON, never cached.
      const ok = await fetch(`${base}/api/data/machines.json`, {headers: auth})
      expect(ok.status).toBe(200)
      expect(ok.headers.get('cache-control')).toBe('no-store')
      expect(ok.headers.get('content-type')).toContain('application/json')
      expect(await ok.json()).toEqual({at: 1, rows: [{key: 'vps'}]})
      const cookie = await fetch(`${base}/api/data/machines.json`, {headers: {cookie: 'reflex_session=secret-tok'}})
      expect(cookie.status).toBe(200)
      expect(await cookie.json()).toEqual({at: 1, rows: [{key: 'vps'}]})

      // Missing allowlisted file: 404.
      const missing = await fetch(`${base}/api/data/profile-usage.json`, {headers: auth})
      expect(missing.status).toBe(404)
      expect(missing.headers.get('cache-control')).toBe('no-store')
      expect(await missing.json()).toEqual({ok: false, error: 'not found'})

      // Allowlist and traversal (including retired setup.json).
      for (const p of ['settings.json', 'reflexd.env', 'setup.json', '..%2fsettings.json', '%2e%2e%2fsettings.json', 'machines.json%00', 'machines.json/', 'MACHINES.JSON', '']) {
        const r = await fetch(`${base}/api/data/${p}`, {headers: auth})
        expect(r.status).toBe(404)
        expect(JSON.stringify(await r.json())).not.toContain('secret')
      }
      const dotted = await fetch(`${base}/api/data/../settings.json`, {headers: auth})
      expect(await dotted.text()).not.toContain('secret')

      // Reads only: other methods are refused.
      expect((await fetch(`${base}/api/data/machines.json`, {method: 'POST', headers: auth, body: '{}'})).status).toBe(405)
      expect((await fetch(`${base}/api/data/machines.json`, {method: 'DELETE', headers: auth})).status).toBe(405)

      // The files are not served from the public web folder or the root.
      expect((await fetch(`${base}/machines.json`)).status).toBe(404)
      expect((await fetch(`${base}/setup.json`)).status).toBe(404)
      expect((await fetch(`${base}/profile-usage.json`)).status).toBe(404)

      // The raw dispatch path (the socket server) agrees.
      const unauth = String(await d.dispatch({method: 'GET', path: '/api/data/machines.json', query: [], headers: [], body: ''}))
      expect(unauth.startsWith('HTTP/1.1 401 ')).toBe(true)
      const viaDispatch = String(
        await d.dispatch({method: 'GET', path: '/api/data/machines.json', query: [], headers: [{name: 'authorization', value: 'Bearer secret-tok'}], body: ''}),
      )
      expect(viaDispatch.startsWith('HTTP/1.1 200 ')).toBe(true)
      expect(viaDispatch).toContain('Cache-Control: no-store')
      const denied = String(
        await d.dispatch({method: 'GET', path: '/api/data/settings.json', query: [], headers: [{name: 'authorization', value: 'Bearer secret-tok'}], body: ''}),
      )
      expect(denied.startsWith('HTTP/1.1 404 ')).toBe(true)
    } finally {
      srv.stop(true)
      d.close()
    }
  }))
