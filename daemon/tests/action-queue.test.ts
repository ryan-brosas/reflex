import {expect, test} from 'bun:test'
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {
  ACTIONS,
  enqueueAction,
  isValidActionId,
  MAX_RESULT_BYTES,
  readActionStatus,
  type ActionName,
} from '../src/action-queue.ts'
import {type Cfg, Daemon} from '../src/main.ts'
import {DESKTOP_ONLY_ERROR} from '../src/settings-store.ts'

function withTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'rx-action-'))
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

test('all 40 actions accept valid args and write mode 0600 JSON with exact schema and no tmp files', () =>
  withTempDir((dir) => {
    const validCases: [ActionName, string[] | undefined][] = [
      ['restart', undefined],
      ['log', []],
      ['railStatus', []],
      ['railEnable', []],
      ['doctor', []],
      ['updatesCheck', []],
      ['update', ['jev-fabric']],
      ['machineRetry', ['vps-1.tail']],
      ['machineRemove', ['vps']],
      ['machineTest', ['you@100.64.0.2']],
      ['machineAdd', ['vps']],
      ['move', ['.', 'vps']],
      ['hooksStatus', []],
      ['hooksInstall', ['claude', 'pi']],
      ['hooksRemove', []],
      ['pair', []],
      ['rotateToken', []],
      ['tailscaleOn', []],
      ['tailscaleOff', []],
      ['profileDefault', ['claude[work]', 'vps']],
      ['profileRemove', ['claude[work]']],
      ['profileLogin', ['pi[work]', 'anthropic']],
      ['profilesRefresh', []],
      ['memoryList', []],
      ['memoryRemove', ['corr:0']],
      ['memoryForget', []],
      ['foldersList', []],
      ['folderCheck', ['~/code']],
      ['folderRemove', ['/home/u/code']],
      ['openInList', []],
      ['fontsList', []],
      ['openData', []],
      ['themesList', []],
      ['themeImport', ['Rose Pine', '#101010 #202020 #303030 #404040 #15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5']],
      ['themesFolder', []],
      ['routeProviders', []],
      ['routeKeyRemove', ['openai']],
      ['routeKeyOpen', ['vercel']],
      ['pickFolder', []],
      ['hotkeyInstall', []],
    ]
    expect(validCases.map(([a]): string => a).sort()).toEqual(Object.keys(ACTIONS).sort())

    const queueDir = join(dir, 'actions', 'queue')
    for (const [idx, [action, args]] of validCases.entries()) {
      const at = 1_700_000_000_000 + idx
      const res = enqueueAction(dir, args === undefined ? {action} : {action, args}, true, at)
      expect(res.ok).toBe(true)
      if (!res.ok) continue
      expect(isValidActionId(res.id)).toBe(true)
      const file = join(queueDir, `${res.id}.json`)
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
        id: res.id,
        action,
        args: args ?? [],
        at,
        local: true,
      })
    }

    expect(enqueueAction(dir, {action: 'profileDefault', args: ['claude[]']}, true, 1).ok).toBe(true)
    expect(enqueueAction(dir, {action: 'profileLogin', args: ['claude']}, true, 2).ok).toBe(true)
    expect(enqueueAction(dir, {action: 'move', args: ['vps', '.']}, true, 3).ok).toBe(true)
    // The `:<at>` form a Memory row sends: reflex-actions checks the timestamp,
    // so a row that moved under the page cannot remove a different entry.
    expect(enqueueAction(dir, {action: 'memoryRemove', args: ['corr:3:1734000000000']}, true, 4).ok).toBe(true)
    expect(enqueueAction(dir, {action: 'update', args: ['reflex']}, true, 5).ok).toBe(true)
    expect(enqueueAction(dir, {action: 'update', args: ['instabox']}, true, 5).ok).toBe(true)
    expect(enqueueAction(dir, {action: 'update', args: ['boat']}, true, 5).ok).toBe(true)
    for (const provider of ['typesafe', 'gemini', 'openai', 'subq', 'openrouter', 'vercel']) {
      expect(enqueueAction(dir, {action: 'routeKeyRemove', args: [provider]}, true, 6).ok).toBe(true)
      expect(enqueueAction(dir, {action: 'routeKeyOpen', args: [provider]}, true, 7).ok).toBe(true)
    }

    const files = readdirSync(queueDir)
    expect(files.every((f) => /^[0-9a-f]{16}\.json$/.test(f))).toBe(true)
  }))

test('unknown actions and bad args are refused without writing any queue files', () =>
  withTempDir((dir) => {
    const queueDir = join(dir, 'actions', 'queue')
    const unknownPayloads: unknown[] = [
      null,
      [],
      'restart',
      {},
      {action: ''},
      {action: 123},
      {action: 'shell'},
      {action: 'exec'},
      {action: 'constructor'},
      {action: 'toString'},
      {action: 'profileUsage'},
      {action: 'profileUsage', args: []},
      JSON.parse('{"__proto__":{"x":1},"action":"__proto__"}'),
    ]
    for (const p of unknownPayloads) {
      expect(enqueueAction(dir, p, true)).toEqual({ok: false, error: 'unknown action'})
    }

    const badArgPayloads: unknown[] = [
      {action: 'restart', args: 'now'},
      {action: 'restart', args: [123]},
      {action: 'restart', args: ['extra']},
      {action: 'hooksInstall', args: ['claude', 'pi', 'codex', 'agy']},
      {action: 'update', args: []},
      {action: 'update', args: ['bash']},
      {action: 'machineRetry', args: ['-rf']},
      {action: 'machineRemove', args: ['vps;rm']},
      {action: 'machineTest', args: ['-oProxyCommand=id']},
      {action: 'machineTest', args: ['a@b@c']},
      {action: 'machineAdd', args: ['vps && id']},
      {action: 'machineAdd', args: ['bad..host']},
      {action: 'move', args: ['vps']},
      {action: 'move', args: ['vps', 'bad host']},
      {action: 'hooksInstall', args: ['zsh']},
      {action: 'hooksRemove', args: ['claude;id']},
      {action: 'profileDefault', args: ['cobol[work]']},
      {action: 'profileDefault', args: ['claude[..bad]']},
      {action: 'profileDefault', args: ['claude[work]', 'bad host']},
      {action: 'profileRemove', args: ['claude[]']},
      {action: 'profileRemove', args: ['claude']},
      {action: 'profileLogin', args: ['claude[bad;id]']},
      {action: 'profileLogin', args: ['claude', 'bad provider']},
      {action: 'memoryRemove', args: ['../secret']},
      {action: 'folderCheck', args: ['relative/path']},
      {action: 'folderCheck', args: ['~/../etc']},
      {action: 'folderCheck', args: ['~user/x']},
      {action: 'folderRemove', args: ['relative/path']},
      {action: 'folderRemove', args: ['/home/u/../etc']},
      {action: 'folderRemove', args: ['/home/u/\nrm']},
      {action: 'themesList', args: ['x']},
      {action: 'profileUsage', args: ['x']},
      {action: 'themesFolder', args: ['x']},
      {action: 'themeImport', args: ['..', '#101010 #202020 #303030 #404040 #15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5']},
      {action: 'themeImport', args: ['.hidden', '#101010 #202020 #303030 #404040 #15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5']},
      {action: 'themeImport', args: ['a/b', '#101010 #202020 #303030 #404040 #15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5']},
      {action: 'themeImport', args: ['Rose Pine', '#101010 #202020 #303030 #404040 #15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff']},
      {action: 'themeImport', args: ['Rose Pine\u0000x', '#101010 #202020 #303030 #404040 #15161e #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #a9b1d6 #414868 #f7768e #9ece6a #e0af68 #7aa2f7 #bb9af7 #7dcfff #c0caf5']},
      {action: 'themeImport', args: ['Rose Pine']},
      {action: 'routeKeyRemove'},
      {action: 'routeKeyRemove', args: []},
      {action: 'routeKeyRemove', args: ['']},
      {action: 'routeKeyRemove', args: ['anthropic']},
      {action: 'routeKeyRemove', args: ['grok']},
      {action: 'routeKeyRemove', args: ['OPENAI']},
      {action: 'routeKeyRemove', args: ['openai\n']},
      {action: 'routeKeyRemove', args: ['sk-secret']},
      {action: 'routeKeyRemove', args: ['openai', 'extra']},
      {action: 'routeKeyOpen'},
      {action: 'routeKeyOpen', args: []},
      {action: 'routeKeyOpen', args: ['anthropic']},
      {action: 'routeKeyOpen', args: ['vercel', 'extra']},
      {action: 'pickFolder', args: ['/tmp']},
      {action: 'pickFolder', args: ['x']},
      {action: 'hotkeyInstall', args: ['super+r']},
      {action: 'hotkeyInstall', args: ['x']},
    ]
    for (const p of badArgPayloads) {
      const r = enqueueAction(dir, p, true)
      expect(r.ok).toBe(false)
    }

    expect(existsSync(queueDir)).toBe(false)
  }))

test('desktopOnly actions are refused when !local and allowed when local', () =>
  withTempDir((dir) => {
    const desktopCases: [ActionName, string[] | undefined][] = [
      ['pair', undefined],
      ['rotateToken', undefined],
      ['tailscaleOn', undefined],
      ['tailscaleOff', undefined],
      ['openData', undefined],
      ['themesFolder', undefined],
      ['railEnable', undefined],
      ['routeKeyRemove', ['openai']],
      ['routeKeyOpen', ['gemini']],
      ['pickFolder', []],
      ['hotkeyInstall', []],
    ]
    for (const [action, args] of desktopCases) {
      const payload = args === undefined ? {action} : {action, args}
      expect(enqueueAction(dir, payload, false)).toEqual({
        ok: false,
        error: DESKTOP_ONLY_ERROR,
        forbidden: true,
      })
      expect(enqueueAction(dir, payload, true).ok).toBe(true)
    }
    const nonDesktop = enqueueAction(dir, {action: 'restart'}, false, 99)
    expect(nonDesktop.ok).toBe(true)
    if (nonDesktop.ok) {
      const saved = JSON.parse(readFileSync(join(dir, 'actions', 'queue', `${nonDesktop.id}.json`), 'utf8'))
      expect(saved.local).toBe(false)
    }
  }))

test('readActionStatus follows done -> running -> queued, refuses traversal and symlinks', () =>
  withTempDir((dir) => {
    const enq = enqueueAction(dir, {action: 'updatesCheck'}, true)
    expect(enq.ok).toBe(true)
    if (!enq.ok) return
    const id = enq.id

    const qFile = join(dir, 'actions', 'queue', `${id}.json`)
    const rDir = join(dir, 'actions', 'running')
    const dDir = join(dir, 'actions', 'done')
    const rFile = join(rDir, `${id}.json`)
    const dFile = join(dDir, `${id}.json`)
    mkdirSync(rDir, {recursive: true})
    mkdirSync(dDir, {recursive: true})

    expect(readActionStatus(dir, id)).toEqual({ok: true, state: 'queued', result: null})

    renameSync(qFile, rFile)
    expect(readActionStatus(dir, id)).toEqual({ok: true, state: 'running', result: null})

    writeFileSync(dFile, JSON.stringify({ok: true, text: 'healthy', data: [{id: 'hc', ok: true}]}))
    expect(readActionStatus(dir, id)).toEqual({
      ok: true,
      state: 'done',
      result: {ok: true, text: 'healthy', data: [{id: 'hc', ok: true}]},
    })

    expect(readActionStatus(dir, '0123456789abcdef')).toEqual({
      ok: false,
      error: 'action not found',
      status: 404,
    })

    for (const badId of ['', '../settings', '../../etc/passwd', '..', '0123456789abcdef/../x', 'ABCDEF0123456789', '0123456789abcde']) {
      expect(readActionStatus(dir, badId)).toEqual({ok: false, error: 'invalid action id', status: 400})
    }

    const secretFile = join(dir, 'secret.txt')
    writeFileSync(secretFile, JSON.stringify({ok: true, text: 'TOP_SECRET'}))
    const symId = 'fedcba9876543210'
    symlinkSync(secretFile, join(dDir, `${symId}.json`))
    const symRes = readActionStatus(dir, symId)
    expect(symRes).toEqual({ok: true, state: 'done', result: {ok: false, error: 'invalid result file'}})
    expect(JSON.stringify(symRes)).not.toContain('TOP_SECRET')

    const dirId = 'abcdef0123456789'
    mkdirSync(join(dDir, `${dirId}.json`))
    expect(readActionStatus(dir, dirId)).toEqual({ok: true, state: 'done', result: {ok: false, error: 'invalid result file'}})

    if (process.getuid?.() !== 0) {
      const noPermId = '0011223344556677'
      const noPermFile = join(dDir, `${noPermId}.json`)
      writeFileSync(noPermFile, JSON.stringify({ok: true, text: 'HIDDEN'}))
      chmodSync(noPermFile, 0o000)
      try {
        expect(readActionStatus(dir, noPermId)).toEqual({
          ok: true,
          state: 'done',
          result: {ok: false, error: 'invalid result file'},
        })
      } finally {
        chmodSync(noPermFile, 0o600)
      }
    }

    const badJsonId = '8899aabbccddeeff'
    writeFileSync(join(dDir, `${badJsonId}.json`), 'not json{')
    expect(readActionStatus(dir, badJsonId)).toEqual({
      ok: true,
      state: 'done',
      result: {ok: false, text: 'not json{', error: 'invalid result JSON'},
    })
  }))

test('oversize done results truncate cleanly within 256 KB including multi-byte UTF-8', () =>
  withTempDir((dir) => {
    const dDir = join(dir, 'actions', 'done')
    mkdirSync(dDir, {recursive: true})

    const idJson = '1111111111111111'
    writeFileSync(join(dDir, `${idJson}.json`), JSON.stringify({ok: true, text: 'a'.repeat(300 * 1024)}))
    const rJson = readActionStatus(dir, idJson)
    expect(rJson.ok).toBe(true)
    if (rJson.ok && rJson.state === 'done') {
      expect(rJson.truncated).toBe(true)
      expect((rJson.result as {ok: boolean; truncated: boolean}).ok).toBe(true)
      expect((rJson.result as {ok: boolean; truncated: boolean}).truncated).toBe(true)
      expect(Buffer.byteLength(JSON.stringify(rJson), 'utf8')).toBeLessThanOrEqual(MAX_RESULT_BYTES)
    }

    const idBig = '2222222222222222'
    writeFileSync(join(dDir, `${idBig}.json`), JSON.stringify({ok: false, text: '😀'.repeat(400 * 1024)}))
    const rBig = readActionStatus(dir, idBig)
    expect(rBig.ok).toBe(true)
    if (rBig.ok && rBig.state === 'done') {
      expect(rBig.truncated).toBe(true)
      const txt = (rBig.result as {text: string}).text
      expect(txt.length % 2).toBe(0)
      expect(Buffer.from(txt, 'utf8').toString('utf8')).toBe(txt)
      expect(txt.includes('\uFFFD')).toBe(false)
      expect(Buffer.byteLength(JSON.stringify(rBig), 'utf8')).toBeLessThanOrEqual(MAX_RESULT_BYTES)
    }

    const idEnvelopeOver = '3333333333333333'
    const nearLimitRaw = JSON.stringify({ok: true, text: 'b'.repeat(MAX_RESULT_BYTES - 24)})
    expect(Buffer.byteLength(nearLimitRaw, 'utf8')).toBeLessThanOrEqual(MAX_RESULT_BYTES)
    writeFileSync(join(dDir, `${idEnvelopeOver}.json`), nearLimitRaw)
    const rEnv = readActionStatus(dir, idEnvelopeOver)
    expect(rEnv.ok).toBe(true)
    if (rEnv.ok && rEnv.state === 'done') {
      expect(rEnv.truncated).toBe(true)
      expect((rEnv.result as {ok: boolean; truncated: boolean}).ok).toBe(true)
      expect((rEnv.result as {ok: boolean; truncated: boolean}).truncated).toBe(true)
      expect(Buffer.byteLength(JSON.stringify(rEnv), 'utf8')).toBeLessThanOrEqual(MAX_RESULT_BYTES)
    }
  }))

test('HTTP /api/action enforces auth, local guard, validation, lifecycle, and keeps results out of web/', () =>
  withTempDir(async (dir) => {
    const d = makeDaemon(dir, 'secret-tok')
    const srv = d.startServer(0, '127.0.0.1')
    const base = `http://127.0.0.1:${srv.port}`
    const auth = {authorization: 'Bearer secret-tok', 'content-type': 'application/json'}
    try {
      expect((await fetch(`${base}/api/action`, {method: 'POST', body: '{"action":"log"}'})).status).toBe(401)
      expect((await fetch(`${base}/api/action?id=0123456789abcdef`)).status).toBe(401)
      expect((await fetch(`${base}/api/action?id=0123456789abcdef`, {headers: {authorization: 'Bearer wrong'}})).status).toBe(401)

      const badCookiePost = await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: {cookie: 'reflex_session=secret-tok', origin: 'https://evil.example', 'content-type': 'application/json'},
        body: JSON.stringify({action: 'restart'}),
      })
      expect(badCookiePost.status).toBe(403)

      expect((await fetch(`${base}/api/action`, {method: 'DELETE', headers: auth})).status).toBe(405)
      expect((await fetch(`${base}/api/action`, {method: 'POST', headers: auth, body: '{'})).status).toBe(400)
      expect((await fetch(`${base}/api/action`, {method: 'POST', headers: auth, body: JSON.stringify({action: 'nope'})})).status).toBe(400)
      expect((await fetch(`${base}/api/action`, {method: 'POST', headers: auth, body: JSON.stringify({action: 'update', args: ['rm']})})).status).toBe(400)
      expect((await fetch(`${base}/api/action?id=../settings`, {headers: auth})).status).toBe(400)
      expect((await fetch(`${base}/api/action?id=%2e%2e%2fsettings`, {headers: auth})).status).toBe(400)

      const phoneDesktopOnly = await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: {...auth, 'x-forwarded-for': '100.64.0.2'},
        body: JSON.stringify({action: 'rotateToken'}),
      })
      expect(phoneDesktopOnly.status).toBe(403)
      expect(await phoneDesktopOnly.json()).toEqual({ok: false, error: DESKTOP_ONLY_ERROR})

      const viaDispatch = String(
        await d.dispatch({
          method: 'POST',
          path: '/api/action',
          query: [],
          headers: [{name: 'authorization', value: 'Bearer secret-tok'}],
          body: JSON.stringify({action: 'tailscaleOn'}),
        }),
      )
      expect(viaDispatch.startsWith('HTTP/1.1 403 ')).toBe(true)

      const postRes = await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({action: 'log'}),
      })
      expect(postRes.status).toBe(200)
      const created = (await postRes.json()) as {ok: boolean; id: string}
      expect(created.ok).toBe(true)
      expect(isValidActionId(created.id)).toBe(true)

      const queuedRes = await fetch(`${base}/api/action?id=${created.id}`, {headers: auth})
      expect(queuedRes.status).toBe(200)
      expect(await queuedRes.json()).toEqual({ok: true, state: 'queued', result: null})

      mkdirSync(join(dir, 'actions', 'done'), {recursive: true})
      writeFileSync(join(dir, 'actions', 'done', `${created.id}.json`), JSON.stringify({ok: true, text: 'secret journal line'}))

      expect((await fetch(`${base}/api/action?id=${created.id}`)).status).toBe(401)
      expect((await fetch(`${base}/actions/done/${created.id}.json`)).status).toBe(404)

      const doneRes = await fetch(`${base}/api/action?id=${created.id}`, {headers: auth})
      expect(doneRes.status).toBe(200)
      expect(await doneRes.json()).toEqual({ok: true, state: 'done', result: {ok: true, text: 'secret journal line'}})

      const cookieGetRes = await fetch(`${base}/api/action?id=${created.id}`, {
        headers: {cookie: 'reflex_session=secret-tok'},
      })
      expect(cookieGetRes.status).toBe(200)
      expect(await cookieGetRes.json()).toEqual({ok: true, state: 'done', result: {ok: true, text: 'secret journal line'}})

      const localRotateRes = await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({action: 'rotateToken'}),
      })
      expect(localRotateRes.status).toBe(200)
      const localRotateJson = (await localRotateRes.json()) as {ok: boolean; id: string}
      expect(localRotateJson.ok).toBe(true)
      expect(isValidActionId(localRotateJson.id)).toBe(true)

      const tailscaleProxyRes = await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: {...auth, 'tailscale-user-login': 'user@example.com'},
        body: JSON.stringify({action: 'tailscaleOff'}),
      })
      expect(tailscaleProxyRes.status).toBe(403)
      expect(await tailscaleProxyRes.json()).toEqual({ok: false, error: DESKTOP_ONLY_ERROR})

      for (const payload of [
        {action: 'routeKeyRemove', args: ['openai']},
        {action: 'routeKeyOpen', args: ['vercel']},
        {action: 'pickFolder'},
        {action: 'hotkeyInstall'},
      ]) {
        const remoteDenied = await fetch(`${base}/api/action`, {
          method: 'POST',
          headers: {...auth, 'x-forwarded-for': '100.64.0.2'},
          body: JSON.stringify(payload),
        })
        expect(remoteDenied.status).toBe(403)
        expect(await remoteDenied.json()).toEqual({ok: false, error: DESKTOP_ONLY_ERROR})
      }

      expect(
        (
          await fetch(`${base}/api/action`, {
            method: 'POST',
            headers: auth,
            body: JSON.stringify({action: 'routeKeyRemove', args: ['unknown']}),
          })
        ).status,
      ).toBe(400)
      expect(
        (
          await fetch(`${base}/api/action`, {
            method: 'POST',
            headers: auth,
            body: JSON.stringify({action: 'pickFolder', args: ['/tmp']}),
          })
        ).status,
      ).toBe(400)
    } finally {
      srv.stop(true)
      d.close()
    }
  }))

test('ADR 0004 lists every action and every desktopOnly flag of the allowlist', () => {
  const adr = readFileSync(join(import.meta.dir, '../../linux/docs/adr/0004-allowlisted-daemon-endpoints.md'), 'utf8')
  const item = adr.split('\n').find((l) => l.startsWith('3. **Action-request queue')) ?? ''
  const names = Object.keys(ACTIONS) as ActionName[]
  expect(item).toContain('fixed ' + names.length + '-action allowlist')
  const listed = (item.match(/\`([a-zA-Z]+)\`/g) ?? []).map((s) => s.slice(1, -1))
  for (const n of names) expect(listed).toContain(n)
  const from = item.indexOf('marked \`desktopOnly\`')
  const desktop = item.slice(from, item.indexOf(')', from))
  for (const n of names) expect(desktop.includes('\`' + n + '\`')).toBe(ACTIONS[n].desktopOnly)
})
