import {expect, test} from 'bun:test'
import {mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import * as Js from '../src/js.ts'
import type {J, Res} from '../src/js.ts'
import {type Cfg, Daemon} from '../src/main.ts'
import type {Agent} from '../src/model.ts'
import {FIND_SCRIPT, lastReply, piFolder, plain, readReply, replyResponse} from '../src/replies.ts'

function withTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'rx-replies-'))
  return Promise.resolve(fn(dir)).finally(() => {
    rmSync(dir, {recursive: true, force: true})
  })
}

function makeDaemon(dir: string, coreSock = join(dir, 'c.sock'), token = 'test-token-123'): Daemon {
  const cfg: Cfg = {
    sock: join(dir, 'h.sock'),
    core: coreSock,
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

const claudeSay = (text: string) => JSON.stringify({type: 'assistant', message: {role: 'assistant', content: [{type: 'text', text}]}})
const claudeUser = (content: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({type: 'user', ...extra, message: {role: 'user', content}})
const piSay = (text: string) => JSON.stringify({type: 'message', message: {role: 'assistant', content: [{type: 'text', text}]}})
const piUser = (text: string) => JSON.stringify({type: 'message', message: {role: 'user', content: [{type: 'text', text}]}})

const agentRow = (over: Partial<Agent> = {}): Agent => ({
  pane: 't1',
  name: 't1',
  kind: 'claude',
  status: 'finished',
  cwd: '/work/app',
  title: 'app',
  seq: 1,
  session: 's1',
  screen: '',
  parent: '',
  profile: '',
  ...over,
})

test('plain() strips fences, tables, rules, headings, quotes, bold/code, formats bullets, and caps at 1200 chars', () => {
  const md = [
    'Done.',
    '',
    '- added `foo`',
    '- **fixed** bar',
    '- __underlined__ baz',
    '',
    '```sh',
    'npm test',
    '```',
    '',
    '| step | ok |',
    '|---|---|',
    '| lint | yes |',
    '',
    '---',
    '> # Heading',
    '',
    '1. First item',
    '',
    'Second paragraph',
    'continued.',
  ].join('\n')
  expect(plain(md)).toBe(
    ['Done.', '• added foo', '• fixed bar', '• underlined baz', 'Heading', '1. First item', 'Second paragraph continued.'].join('\n'),
  )
  const emptyMarked = plain('first\n\n# **\n\nsecond')
  expect(emptyMarked).toBe('first\nsecond')
  expect(plain('y'.repeat(4000)).length).toBe(1200)
  const emoji = '🚀'.repeat(1300)
  const capped = plain(emoji)
  expect(Array.from(capped).length).toBe(1200)
  expect(capped.endsWith('🚀')).toBe(true)
})

test('lastReply() handles sidechains, api-request-blob, real prompts, isMeta, tool results, parts, and 512 KiB tail', () => {
  const lines = [
    claudeUser('fix the tests'),
    claudeSay('Initial **answer**.'),
    JSON.stringify({type: 'assistant', isSidechain: true, message: {role: 'assistant', content: [{type: 'text', text: 'a subagent spoke'}]}}),
    JSON.stringify({type: 'user', isSidechain: true, message: {role: 'user', content: 'subagent prompt'}}),
    // Plain prompt-like text, so dropping the isMeta check would make this
    // stop the walk and return null instead of 'Initial answer.'.
    JSON.stringify({type: 'user', isMeta: true, message: {role: 'user', content: 'Base directory for this skill: /work/app'}}),
    claudeUser([{type: 'tool_result', tool_use_id: 'u1', content: 'ok'}]),
  ].join('\n')
  expect(lastReply(lines, false)).toBe('Initial answer.')

  const withTrailingPrompt = [
    lines,
    claudeUser('run again'),
    JSON.stringify({type: 'api-request-blob', message: {role: 'assistant', content: [{type: 'text', text: 'stale copied reply'}]}}),
  ].join('\n')
  expect(lastReply(withTrailingPrompt, false)).toBeNull()

  const ignoredNotices = [
    claudeUser('> now deploy'),
    claudeUser('Caveat: the model may be wrong'),
    claudeUser('<system-reminder>still not a prompt</system-reminder>'),
    claudeUser('This session is being continued from another'),
  ].join('\n')
  expect(lastReply(withTrailingPrompt + '\n' + ignoredNotices, false)).toBeNull()

  const resumedReply = [
    withTrailingPrompt,
    ignoredNotices,
    claudeSay('kept'),
    JSON.stringify({type: 'api-request-blob', message: {role: 'user', content: 'copied prompt'}}),
  ].join('\n')
  expect(lastReply(resumedReply, false)).toBe('kept')

  const partsLine = [
    claudeUser('go'),
    JSON.stringify({type: 'assistant', message: {role: 'assistant', content: [{type: 'text', text: 'part one '}, {type: 'input_text', text: 'part two'}]}}),
  ].join('\n')
  expect(lastReply(partsLine, false)).toBe('part one  part two')
})

test('readReply() resolves local Claude, pi, pi-fabric, profile priority, absolute pi path, >512 KiB tail, and since', () =>
  withTempDir(async (dir) => {
    const ownClaude = join(dir, '.claude', 'projects', '-work-app')
    const profClaude = join(dir, '.reflex', 'profiles', 'claude', 'tom', 'claude', 'projects', '-work-alt')
    const otherClaude = join(dir, '.reflex', 'profiles', 'claude', 'ann', 'claude', 'projects', '-work-ann')
    const dotClaude = join(dir, '.reflex', 'profiles', 'claude', '.hidden', 'claude', 'projects', '-work-dot')
    const ownPi = join(dir, '.pi', 'agent', 'sessions', piFolder('/work/app'))
    const profPiFabric = join(dir, '.reflex', 'profiles', 'pi-fabric', 'work', 'pi-fabric', 'sessions', piFolder('/work/app'))
    for (const d of [ownClaude, profClaude, otherClaude, dotClaude, ownPi, profPiFabric]) mkdirSync(d, {recursive: true})

    expect(piFolder('/work/app:1\\sub')).toBe('--work-app-1-sub--')

    const ownFile = join(ownClaude, 'za1.jsonl')
    const profFile = join(profClaude, 'za1.jsonl')
    const otherFile = join(otherClaude, 'za2.jsonl')
    const dotFile = join(dotClaude, 'za3.jsonl')
    writeFileSync(ownFile, `${claudeUser('q')}\n${claudeSay('from own')}\n`)
    writeFileSync(profFile, `${claudeUser('q')}\n${claudeSay('from profile')}\n`)
    writeFileSync(otherFile, `${claudeUser('q')}\n${claudeSay('from other profile')}\n`)
    writeFileSync(dotFile, `${claudeUser('q')}\n${claudeSay('from dot profile')}\n`)
    utimesSync(profFile, 1_700_000_100, 1_700_000_100)

    const profRes = await readReply({pane: 't1', kind: 'claude', session: 'za1', cwd: '/work/app', profile: 'tom', machine: ''}, '', '', {home: dir})
    expect(profRes).toEqual({path: profFile, modified: '1700000100', reply: 'from profile'})
    const sameSince = await readReply({pane: 't1', kind: 'claude', session: 'za1', cwd: '/work/app', profile: 'tom', machine: ''}, profFile, '1700000100', {
      home: dir,
    })
    expect(sameSince).toEqual({path: profFile, modified: null, reply: null})
    expect(replyResponse(sameSince)).toEqual({ok: true, path: profFile})

    const ownWins = await readReply({pane: 't1', kind: 'claude', session: 'za1', cwd: '/work/app', profile: '', machine: ''}, '', '', {home: dir})
    expect(ownWins?.reply).toBe('from own')
    const fallsOther = await readReply({pane: 't1', kind: 'claude', session: 'za2', cwd: '/work/app', profile: '', machine: ''}, '', '', {home: dir})
    expect(fallsOther?.reply).toBe('from other profile')
    const skipsDot = await readReply({pane: 't1', kind: 'claude', session: 'za3', cwd: '/work/app', profile: '', machine: ''}, '', '', {home: dir})
    expect(skipsDot).toBeNull()

    const piIdFile = join(ownPi, '2026-01-01T00-00-00_x_pi1.jsonl')
    writeFileSync(piIdFile, `${piUser('go')}\n${piSay('pi says hi')}\n`)
    const piById = await readReply({pane: 't2', kind: 'pi', session: 'pi1', cwd: '/work/app', profile: '', machine: ''}, '', '', {home: dir})
    expect(piById?.path).toBe(piIdFile)
    expect(piById?.reply).toBe('pi says hi')

    const absPi = join(dir, 'custom-pi.jsonl')
    writeFileSync(absPi, `${piUser('go')}\n${piSay('from abs path')}\n`)
    const piByPath = await readReply({pane: 't2', kind: 'pi', session: absPi, cwd: '/work/app', profile: '', machine: ''}, '', '', {home: dir})
    expect(piByPath?.path).toBe(absPi)
    expect(piByPath?.reply).toBe('from abs path')

    // Replies-1.5: known path wins over absolute session and locate(), and falls back when missing.
    const knownFile = join(dir, 'remembered.jsonl')
    writeFileSync(knownFile, `${claudeUser('q')}\n${claudeSay('from known')}\n`)
    const knownGot = await readReply({pane: 't2', kind: 'pi', session: absPi, cwd: '/work/app', profile: '', machine: ''}, knownFile, '', {
      home: dir,
    })
    expect(knownGot?.path).toBe(knownFile)
    expect(knownGot?.reply).toBe('from known')
    const missingKnownGot = await readReply(
      {pane: 't2', kind: 'pi', session: absPi, cwd: '/work/app', profile: '', machine: ''},
      join(dir, 'gone.jsonl'),
      '',
      {home: dir},
    )
    expect(missingKnownGot?.path).toBe(absPi)
    expect(missingKnownGot?.reply).toBe('from abs path')

    const pfFile = join(profPiFabric, '2026-01-01T00-00-00_pf1.jsonl')
    writeFileSync(pfFile, `${piUser('go')}\n${piSay('pi-fabric profile')}\n`)
    const pfGot = await readReply({pane: 't3', kind: 'pi-fabric', session: 'pf1', cwd: '/work/app', profile: 'work', machine: ''}, '', '', {home: dir})
    expect(pfGot?.reply).toBe('pi-fabric profile')

    // The cut first line of the 512 KiB tail is dropped. Because the row is
    // valid JSON both whole and when cut, reading from byte 0 or keeping the
    // cut line both fail here.
    const cutFile = join(ownClaude, 'zc8.jsonl')
    writeFileSync(cutFile, ' '.repeat(600_000) + claudeSay('STALE before cut') + '\n')
    const cutGot = await readReply({pane: 't4', kind: 'claude', session: 'zc8', cwd: '/work/app', profile: '', machine: ''}, '', '', {home: dir})
    expect(cutGot?.path).toBe(cutFile)
    expect(cutGot?.reply).toBeNull()

    // A row that sits wholly before the tail is never the reply.
    const oldFile = join(ownClaude, 'zc9.jsonl')
    writeFileSync(oldFile, `${claudeUser('q')}\n${claudeSay('OLD before the tail')}\n${'x'.repeat(600_000)}\n`)
    const oldGot = await readReply({pane: 't4', kind: 'claude', session: 'zc9', cwd: '/work/app', profile: '', machine: ''}, '', '', {home: dir})
    expect(oldGot?.path).toBe(oldFile)
    expect(oldGot?.reply).toBeNull()

    const bigFile = join(ownClaude, 'zc7.jsonl')
    writeFileSync(bigFile, `${'x'.repeat(600_000)}\n${claudeUser('q')}\n${claudeSay('after the cut')}\n`)
    const bigGot = await readReply({pane: 't4', kind: 'claude', session: 'zc7', cwd: '/work/app', profile: '', machine: ''}, '', '', {home: dir})
    expect(bigGot?.reply).toBe('after the cut')

    for (const badId of ['../../etc/passwd', 'a b', 'a"b', 'missing-id']) {
      expect(await readReply({pane: 't1', kind: 'claude', session: badId, cwd: '/work/app', profile: '', machine: ''}, '', '', {home: dir})).toBeNull()
    }
    expect(await readReply({pane: 't1', kind: 'codex', session: 'za1', cwd: '/work/app', profile: '', machine: ''}, '', '', {home: dir})).toBeNull()
  }))

test('readReply() finds unnamed pi/pi-fabric via terminal.get status.msg and enforces alone guard', () =>
  withTempDir(async (dir) => {
    const cwd = '/work/myproj'
    const piDir = join(dir, '.pi', 'agent', 'sessions', piFolder(cwd))
    mkdirSync(piDir, {recursive: true})

    const older = join(piDir, '2026-01-01T00-00-00_a.jsonl')
    const newer = join(piDir, '2026-01-01T00-01-00_b.jsonl')
    writeFileSync(older, `${JSON.stringify({type: 'session_info', name: 'build-lane'})}\n${piUser('go')}\n${piSay('older named reply')}\n`)
    writeFileSync(newer, `${JSON.stringify({type: 'session_info', name: 'other-lane'})}\n${piUser('go')}\n${piSay('newer other reply')}\n`)
    utimesSync(older, 1_700_000_010, 1_700_000_010)
    utimesSync(newer, 1_700_000_020, 1_700_000_020)

    const stubNamed = async (_sock: string, method: string): Promise<Res<J>> => {
      expect(method).toBe('terminal.get')
      return Js.done(Js.read('{"status":{"msg":"build-lane"}}').ok ? (Js.read('{"status":{"msg":"build-lane"}}') as {ok: true; v: J}).v : Js.EMPTY_OBJ)
    }
    const namedGot = await readReply({pane: 't1', kind: 'pi', session: '', cwd, profile: '', machine: ''}, '', '', {
      home: dir,
      alone: false,
      hcCall: stubNamed,
    })
    expect(namedGot?.path).toBe(older)
    expect(namedGot?.reply).toBe('older named reply')

    const stubEmpty = async () => Js.done(Js.EMPTY_OBJ)
    const refused = await readReply({pane: 't1', kind: 'pi', session: '', cwd, profile: '', machine: ''}, '', '', {
      home: dir,
      alone: false,
      hcCall: stubEmpty,
    })
    expect(refused).toBeNull()

    const aloneGot = await readReply({pane: 't1', kind: 'pi', session: '', cwd, profile: '', machine: ''}, '', '', {
      home: dir,
      alone: true,
      hcCall: stubEmpty,
    })
    expect(aloneGot?.path).toBe(newer)
    expect(aloneGot?.reply).toBe('newer other reply')

    const pfDir = join(dir, '.reflex', 'profiles', 'pi-fabric', 'work', 'pi-fabric', 'sessions', piFolder(cwd))
    mkdirSync(pfDir, {recursive: true})
    const pfNamed = join(pfDir, '2026-01-01T00-02-00_pf.jsonl')
    writeFileSync(pfNamed, `${JSON.stringify({type: 'session_info', name: 'fabric-lane'})}\n${piUser('go')}\n${piSay('pi-fabric named')}\n`)
    const stubFabric = async () => Js.done(Js.read('{"status":{"msg":"fabric-lane"}}').ok ? (Js.read('{"status":{"msg":"fabric-lane"}}') as {ok: true; v: J}).v : Js.EMPTY_OBJ)
    const pfGot = await readReply({pane: 't2', kind: 'pi-fabric', session: '', cwd, profile: 'work', machine: ''}, '', '', {
      home: dir,
      alone: false,
      hcCall: stubFabric,
    })
    expect(pfGot?.path).toBe(pfNamed)
    expect(pfGot?.reply).toBe('pi-fabric named')
    const pfRefused = await readReply({pane: 't2', kind: 'pi-fabric', session: '', cwd, profile: 'work', machine: ''}, '', '', {
      home: dir,
      alone: false,
      hcCall: stubEmpty,
    })
    expect(pfRefused).toBeNull()
  }))

test('readReply() remote machine.exec parses tail, honors same, and forwards path cache', async () => {
  const calls: {method: string; params: J}[] = []
  let mode: 'changed' | 'same' | 'badpath' | 'cut' = 'changed'
  const hcStub = async (_sock: string, method: string, paramsStr: string): Promise<Res<J>> => {
    const parsed = Js.read(paramsStr)
    const params = parsed.ok ? parsed.v : Js.EMPTY_OBJ
    calls.push({method, params})
    const payload =
      mode === 'same'
        ? '/remote/s.jsonl\nsame\n'
        : mode === 'badpath'
          ? 'relative/s.jsonl\n123\n'
          : mode === 'cut'
            ? `/remote/s.jsonl\n123\n${' '.repeat(600)}${claudeSay('STALE before cut')}\n`
            : `/remote/s.jsonl\n123\n{"cut":true\n${claudeUser('hi')}\n${claudeSay('remote **reply**')}\n`
    const resp = Js.obj([Js.kv('code', Js.num(0)), Js.kv('stdout', Js.str(Buffer.from(payload, 'utf8').toString('base64')))])
    const r = Js.read(resp)
    return r.ok ? Js.done(r.v) : Js.fail(1, 'bad')
  }

  const remoteAgent = {pane: 'vps/t1', kind: 'claude', session: 's1', cwd: '/repo', profile: 'tom', machine: 'vps'}
  const got1 = await readReply(remoteAgent, '', '', {hcCall: hcStub})
  expect(got1).toEqual({path: '/remote/s.jsonl', modified: '123', reply: 'remote reply'})
  expect(calls.length).toBe(1)
  expect(calls[0]!.method).toBe('machine.exec')
  expect(Js.textAt(calls[0]!.params, 'on')).toBe('vps')
  expect(Js.get(calls[0]!.params, 'timeout')).toEqual({t: 'num', lex: '20'})
  expect(Buffer.from(Js.textAt(calls[0]!.params, 'input'), 'base64').toString('utf8')).toBe(FIND_SCRIPT)

  mode = 'same'
  const got2 = await readReply(remoteAgent, got1!.path, got1!.modified!, {hcCall: hcStub})
  expect(got2).toEqual({path: '/remote/s.jsonl', modified: null, reply: null})
  expect(Js.textAt(calls[1]!.params, 'line')).toContain("'/remote/s.jsonl' '123'")

  mode = 'badpath'
  expect(await readReply(remoteAgent, '', '', {hcCall: hcStub})).toBeNull()

  // The tail's cut first line is dropped even when it is valid JSON whole.
  mode = 'cut'
  expect(await readReply(remoteAgent, '', '', {hcCall: hcStub})).toEqual({path: '/remote/s.jsonl', modified: '123', reply: null})
})

test('FIND_SCRIPT finds local fixture under sh -s and detects same vs changed mtime', () =>
  withTempDir(async (dir) => {
    const proj = join(dir, '.claude', 'projects', '-repo')
    mkdirSync(proj, {recursive: true})
    const f = join(proj, 'sid1.jsonl')
    writeFileSync(f, `${claudeUser('go')}\n${claudeSay('hello from sh')}\n`)
    utimesSync(f, 1_700_000_500, 1_700_000_500)

    const runFind = async (since: string) => {
      const p = Bun.spawn(['sh', '-s', 'claude', 'sid1', '/repo', '', '', since, piFolder('/repo'), ''], {
        env: {HOME: dir, PATH: process.env.PATH ?? '/usr/bin:/bin'},
        stdin: Buffer.from(FIND_SCRIPT, 'utf8'),
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const code = await p.exited
      const out = await new Response(p.stdout).text()
      return {code, out}
    }

    const r1 = await runFind('')
    expect(r1.code).toBe(0)
    expect(r1.out.startsWith(`${f}\n1700000500\n`)).toBe(true)
    const r2 = await runFind('1700000500')
    expect(r2).toEqual({code: 0, out: `${f}\nsame\n`})

    const runFindMissing = async () => {
      const p = Bun.spawn(['sh', '-s', 'claude', 'missing-sid', '/repo', '', '', '', piFolder('/repo'), ''], {
        env: {HOME: dir, PATH: process.env.PATH ?? '/usr/bin:/bin'},
        stdin: Buffer.from(FIND_SCRIPT, 'utf8'),
        stdout: 'pipe',
        stderr: 'pipe',
      })
      return p.exited
    }
    expect(await runFindMissing()).toBe(1)

    const big = join(proj, 'sidbig.jsonl')
    writeFileSync(big, `${'x'.repeat(600_000)}\n${claudeUser('go')}\n${claudeSay('tail from sh')}\n`)
    utimesSync(big, 1_700_000_600, 1_700_000_600)
    const pBig = Bun.spawn(['sh', '-s', 'claude', 'sidbig', '/repo', '', '', '', piFolder('/repo'), ''], {
      env: {HOME: dir, PATH: process.env.PATH ?? '/usr/bin:/bin'},
      stdin: Buffer.from(FIND_SCRIPT, 'utf8'),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(await pBig.exited).toBe(0)
    const bigOut = await new Response(pBig.stdout).text()
    expect(bigOut.startsWith(`${big}\n1700000600\n`)).toBe(true)
    expect(Buffer.byteLength(bigOut.slice(`${big}\n1700000600\n`.length), 'utf8')).toBeLessThanOrEqual(524_288)
  }))

test('GET /api/session-reply enforces auth, ignores query session/cwd, caches remote path, and enforces pi alone guard', () =>
  withTempDir(async (dir) => {
    const coreSock = join(dir, 'core.sock')
    const execLines: string[] = []
    let execReply = ''
    let execDelayMs = 0
    const srvSock = createServer((socket) => {
      let buf = ''
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        const nl = buf.indexOf('\n')
        if (nl < 0) return
        const req = JSON.parse(buf.slice(0, nl)) as {id?: string; method?: string; params?: {line?: string}}
        if (req.method === 'machine.exec') {
          execLines.push(req.params?.line ?? '')
          const send = () =>
            socket.end(JSON.stringify({jsonrpc: '2.0', id: req.id ?? '1', result: {code: 0, stdout: Buffer.from(execReply, 'utf8').toString('base64')}}) + '\n')
          if (execDelayMs > 0) setTimeout(send, execDelayMs)
          else send()
          return
        }
        socket.end(JSON.stringify({jsonrpc: '2.0', id: req.id ?? '1', result: {status: {msg: ''}}}) + '\n')
      })
    })
    await new Promise<void>((resolve) => srvSock.listen(coreSock, resolve))

    const ownClaude = join(dir, '.claude', 'projects', '-work-app')
    const piDir = join(dir, '.pi', 'agent', 'sessions', piFolder('/work/shared'))
    const outside = join(dir, 'outside.jsonl')
    mkdirSync(ownClaude, {recursive: true})
    mkdirSync(piDir, {recursive: true})
    writeFileSync(outside, `${claudeUser('q')}\n${claudeSay('SECRET OUTSIDE')}\n`)
    const s1Path = join(ownClaude, 's1.jsonl')
    writeFileSync(s1Path, `${claudeUser('q')}\n${claudeSay('legit reply')}\n`)
    utimesSync(s1Path, 1_700_000_200, 1_700_000_200)
    const piShared = join(piDir, '2026-01-01T00-00-00_x.jsonl')
    writeFileSync(piShared, `${piUser('q')}\n${piSay('shared pi reply')}\n`)

    const d = makeDaemon(dir, coreSock, 'secret-tok')
    d.post({
      m: 'polled',
      ok: true,
      agents: [
        agentRow({pane: 't1', kind: 'claude', session: 's1', cwd: '/work/app'}),
        agentRow({pane: 't2', kind: 'codex', session: 'c1', cwd: '/work/app'}),
        agentRow({pane: 't3', kind: 'pi', session: '', cwd: '/work/shared'}),
        agentRow({pane: 't4', kind: 'pi-fabric', session: '', cwd: '/work/shared'}),
        agentRow({pane: 'vps/t9', kind: 'claude', session: 'r1', cwd: '/srv/app'}),
      ],
    })
    const httpSrv = d.startServer(0, '127.0.0.1')
    const base = `http://127.0.0.1:${httpSrv.port}`
    const auth = {authorization: 'Bearer secret-tok'}
    try {
      expect((await fetch(`${base}/api/session-reply?pane=t1`)).status).toBe(401)
      expect((await fetch(`${base}/api/session-reply?pane=t1`, {method: 'POST', headers: auth})).status).toBe(405)
      expect(await (await fetch(`${base}/api/session-reply?pane=unknown`, {headers: auth})).json()).toEqual({ok: true})
      expect(await (await fetch(`${base}/api/session-reply?pane=t2`, {headers: auth})).json()).toEqual({ok: true})

      // Query session/cwd/kind are ignored: outside.jsonl is never read.
      const res1 = await (
        await fetch(`${base}/api/session-reply?pane=t1&session=${encodeURIComponent(outside)}&cwd=/tmp&kind=pi`, {headers: auth})
      ).json()
      expect(res1).toEqual({ok: true, path: s1Path, modified: '1700000200', reply: 'legit reply'})
      expect(await (await fetch(`${base}/api/session-reply?pane=t1&since=1700000200`, {headers: auth})).json()).toEqual({ok: true, path: s1Path})

      writeFileSync(s1Path, `${claudeUser('q')}\n${claudeSay('legit reply')}\n${claudeUser('follow up')}\n`)
      utimesSync(s1Path, 1_700_000_205, 1_700_000_205)
      expect(await (await fetch(`${base}/api/session-reply?pane=t1&since=1700000200`, {headers: auth})).json()).toEqual({
        ok: true,
        path: s1Path,
        modified: '1700000205',
        reply: '',
      })

      // Two unnamed pi/pi-fabric agents sharing cwd with empty status.msg -> refused.
      expect(await (await fetch(`${base}/api/session-reply?pane=t3`, {headers: auth})).json()).toEqual({ok: true})
      expect(await (await fetch(`${base}/api/session-reply?pane=t4`, {headers: auth})).json()).toEqual({ok: true})

      // Remote machine.exec + per-pane path cache + in-flight deduplication across concurrent requests.
      execDelayMs = 40
      execReply = `/remote/r1.jsonl\n321\n{"cut":1\n${claudeUser('go')}\n${claudeSay('from vps')}\n`
      const [c1, c2] = await Promise.all([
        fetch(`${base}/api/session-reply?pane=vps/t9`, {headers: auth}).then((r) => r.json()),
        fetch(`${base}/api/session-reply?pane=vps/t9`, {headers: auth}).then((r) => r.json()),
      ])
      expect(c1).toEqual({ok: true, path: '/remote/r1.jsonl', modified: '321', reply: 'from vps'})
      expect(c2).toEqual({ok: true, path: '/remote/r1.jsonl', modified: '321', reply: 'from vps'})
      expect(execLines.length).toBe(1)
      execDelayMs = 0
      execReply = '/remote/r1.jsonl\nsame\n'
      expect(await (await fetch(`${base}/api/session-reply?pane=vps/t9&since=321`, {headers: auth})).json()).toEqual({
        ok: true,
        path: '/remote/r1.jsonl',
      })
      expect(execLines[1]).toContain("'/remote/r1.jsonl' '321'")
    } finally {
      httpSrv.stop(true)
      d.close()
      srvSock.close()
    }
  }))
