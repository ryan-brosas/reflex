import {afterEach, describe, expect, test} from 'bun:test'
import {chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {connect} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import * as Link from '../../daemon/src/link.ts'
import {
  defaultListHyprClients,
  parseEnvFile,
  resolveConfig,
  startLinkServer,
  type CoreChannelLike,
  type CoreClientLike,
  type HyprClient,
} from './reflex-link.ts'

const tempDirs: string[] = []
const servers: Array<{close: () => Promise<void>}> = []

function mkTmp(prefix = 'reflex-link-test-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(d)
  return d
}

afterEach(async () => {
  for (const s of servers.splice(0)) {
    await s.close()
  }
  for (const d of tempDirs.splice(0)) {
    rmSync(d, {recursive: true, force: true})
  }
})

function sendRawLine(sockPath: string, line: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const c = connect({path: sockPath})
    let out = ''
    c.on('connect', () => c.write(line))
    c.on('data', (chunk) => {
      out += chunk.toString('utf8')
    })
    c.on('end', () => resolve(out.trimEnd()))
    c.on('error', reject)
  })
}

type StubAttachRecord = {
  terminal: string
  cols: number
  rows: number
  observe?: boolean
  history?: number
  writes: Uint8Array[]
  closedCount: number
}

function makeStubCore(opts: {
  cols?: number
  rows?: number
  getError?: Error
  attachError?: Error
  getDelayMs?: number
  attachDelayMs?: number
  getResult?: Record<string, unknown>
} = {}) {
  const getCalls: Array<{method: string; params: Record<string, unknown>}> = []
  const attaches: StubAttachRecord[] = []
  let closeClientCount = 0

  const client: CoreClientLike = {
    async call(method, params) {
      getCalls.push({method, params})
      if (opts.getDelayMs) await Bun.sleep(opts.getDelayMs)
      if (opts.getError) throw opts.getError
      if (opts.getResult) return opts.getResult
      return {cols: opts.cols ?? 132, rows: opts.rows ?? 42}
    },
    async attach(terminal, cols, rows, attachOpts) {
      if (opts.attachDelayMs) await Bun.sleep(opts.attachDelayMs)
      if (opts.attachError) throw opts.attachError
      const rec: StubAttachRecord = {
        terminal,
        cols,
        rows,
        observe: attachOpts?.observe,
        history: attachOpts?.history,
        writes: [],
        closedCount: 0,
      }
      attaches.push(rec)
      const ch: CoreChannelLike = {
        start() {},
        write(data) {
          rec.writes.push(typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data))
        },
        close() {
          rec.closedCount += 1
        },
      }
      return ch
    },
    close() {
      closeClientCount += 1
    },
  }
  return {client, getCalls, attaches, getCloseClientCount: () => closeClientCount}
}

describe('reflex-link socket server', () => {
  test('creates 0600 unix socket, unlinks on close, and serves type/wake/screen/control/activity', async () => {
    const dir = mkTmp()
    const sockPath = join(dir, 'link.sock')
    const core = makeStubCore({cols: 120, rows: 36})

    const srv = await startLinkServer({
      socketPath: sockPath,
      coreClient: core.client,
      listHyprClients: async () => [],
      idleCloseMs: 60,
    })
    servers.push(srv)

    expect(statSync(sockPath).mode & 0o777).toBe(0o600)

    // Raw socket client + daemon/src/link.ts client
    const rawAct = JSON.parse(await sendRawLine(sockPath, '{"method":"activity","params":{"machine":"vps"}}\n'))
    expect(rawAct).toEqual({ok: true})

    const wakeRes = await Link.wake(sockPath, 'vps')
    expect(wakeRes.ok).toBe(false)
    if (!wakeRes.ok) expect(wakeRes.msg).toBe('no sandboxes on Linux')

    const screenRes = await Link.screen(sockPath, 't7')
    expect(screenRes.ok).toBe(false)
    if (!screenRes.ok) expect(screenRes.msg).toBe('not served on Linux')

    const ctrl = JSON.parse(await Link.control(sockPath, 't7', 80, 24, false, '', 0))
    expect(ctrl.ok).toBe(false)
    expect(ctrl.error).toBe('not served on Linux')

    const typedRes = await Link.typed(sockPath, 't7', 'Use UTF-8 🚀 safely')
    expect(typedRes.ok).toBe(true)
    expect(core.getCalls).toEqual([{method: 'terminal.get', params: {terminal: 't7'}}])
    expect(core.attaches).toHaveLength(1)
    expect(core.attaches[0]?.terminal).toBe('t7')
    expect(core.attaches[0]?.cols).toBe(120)
    expect(core.attaches[0]?.rows).toBe(36)
    expect(core.attaches[0]?.observe).toBe(false)
    expect(core.attaches[0]?.history).toBe(0)
    expect(Buffer.concat(core.attaches[0]!.writes).toString('utf8')).toBe('Use UTF-8 🚀 safely')

    // Second write before idle close reuses the open channel, then idle close triggers.
    const typedRes2 = await Link.typed(sockPath, 't7', '!')
    expect(typedRes2.ok).toBe(true)
    expect(core.attaches).toHaveLength(1)
    expect(Buffer.concat(core.attaches[0]!.writes).toString('utf8')).toBe('Use UTF-8 🚀 safely!')

    await Bun.sleep(100)
    expect(core.attaches[0]?.closedCount).toBe(1)

    // Next write after idle close opens a fresh channel.
    const typedRes3 = await Link.typed(sockPath, 't7', 'next')
    expect(typedRes3.ok).toBe(true)
    expect(core.attaches).toHaveLength(2)

    await srv.close()
    servers.pop()
    expect(existsSync(sockPath)).toBe(false)
  })

  test('coalesces concurrent type requests on the same pane and validates inputs', async () => {
    const dir = mkTmp()
    const sockPath = join(dir, 'link.sock')
    const core = makeStubCore({cols: 90, rows: 30, attachDelayMs: 30})
    const srv = await startLinkServer({
      socketPath: sockPath,
      coreClient: core.client,
      listHyprClients: async () => [],
      idleCloseMs: 200,
    })
    servers.push(srv)

    const [r1, r2] = await Promise.all([
      Link.typed(sockPath, 'vps/t9', 'first '),
      Link.typed(sockPath, 'vps/t9', 'second'),
    ])
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    expect(core.attaches).toHaveLength(1)
    expect(Buffer.concat(core.attaches[0]!.writes).toString('utf8')).toBe('first second')

    for (const bad of ['w1:p2', '../evil', 't7;id', '']) {
      const reply = JSON.parse(await sendRawLine(sockPath, JSON.stringify({method: 'type', params: {terminal: bad, text: 'x'}}) + '\n'))
      expect(reply).toEqual({ok: false, error: 'not a herdr-core terminal'})
    }

    const badText = JSON.parse(await sendRawLine(sockPath, '{"method":"type","params":{"terminal":"t7","text":123}}\n'))
    expect(badText).toEqual({ok: false, error: 'invalid text'})

    const unknown = JSON.parse(await sendRawLine(sockPath, '{"method":"bogus","params":{}}\n'))
    expect(unknown).toEqual({ok: false, error: 'unknown method bogus'})

    const invalidJson = JSON.parse(await sendRawLine(sockPath, '{not json\n'))
    expect(invalidJson).toEqual({ok: false, error: 'invalid request'})
  })

  test('propagates core attach/get errors cleanly', async () => {
    const dir = mkTmp()
    const sockPath = join(dir, 'link.sock')
    const core = makeStubCore({getError: new Error('not_found: missing pane')})
    const srv = await startLinkServer({
      socketPath: sockPath,
      coreClient: core.client,
      listHyprClients: async () => [],
    })
    servers.push(srv)

    const res = await Link.typed(sockPath, 't7', 'hello')
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.msg).toContain('not_found')
  })

  test('window detects reflex.<pane> class, /proc ancestors, and caches for 1 s', async () => {
    const dir = mkTmp()
    const sockPath = join(dir, 'link.sock')
    const procDir = join(dir, 'proc')
    mkdirSync(join(procDir, '100'), {recursive: true})
    mkdirSync(join(procDir, '200'), {recursive: true})
    mkdirSync(join(procDir, '300'), {recursive: true})
    mkdirSync(join(procDir, '400'), {recursive: true})

    // Terminal pid 100 -> shell pid 200 -> `hc attach t8` pid 300
    writeFileSync(join(procDir, '100', 'stat'), '100 (alacritty (main)) S 1 100 100 0 -1 0 0 0 0 0 0 0 0 20 0 1 0 1 0 0\n')
    writeFileSync(join(procDir, '200', 'stat'), '200 (zsh) S 100 200 200 0 -1 0 0 0 0 0 0 0 0 20 0 1 0 1 0 0\n')
    writeFileSync(join(procDir, '300', 'stat'), '300 (hc) S 200 300 300 0 -1 0 0 0 0 0 0 0 0 20 0 1 0 1 0 0\n')
    writeFileSync(join(procDir, '300', 'cmdline'), '/usr/local/bin/hc\0attach\0t8\0')
    // Observer (`hc attach --observe t8`) must not match, and orphan ppid=1 must not match.
    writeFileSync(join(procDir, '400', 'stat'), '400 (hc) S 1 400 400 0 -1 0 0 0 0 0 0 0 0 20 0 1 0 1 0 0\n')
    writeFileSync(join(procDir, '400', 'cmdline'), 'hc\0attach\0--observe\0t8\0')

    let nowMs = 10_000
    let hyprCalls = 0
    let clients: HyprClient[] = [
      {class: 'reflex.t7', pid: 999, address: '0x1'},
      {class: 'Alacritty', pid: 100, address: '0x2'},
    ]

    const core = makeStubCore()
    const srv = await startLinkServer({
      socketPath: sockPath,
      coreClient: core.client,
      procDir,
      now: () => nowMs,
      windowCacheMs: 1000,
      listHyprClients: async () => {
        hyprCalls += 1
        return clients
      },
    })
    servers.push(srv)

    expect(await Link.hasWindow(sockPath, 't7')).toBe(true)
    expect(await Link.hasWindow(sockPath, 't70')).toBe(false)
    expect(await Link.hasWindow(sockPath, 't8')).toBe(true)
    expect(await Link.hasWindow(sockPath, 't99')).toBe(false)
    expect(hyprCalls).toBe(1)

    // Within 1 s cache window: returns cached value without re-querying hyprctl.
    nowMs += 500
    clients = []
    expect(await Link.hasWindow(sockPath, 't7')).toBe(true)
    expect(hyprCalls).toBe(1)

    // After 1 s cache expiry: re-queries hyprctl and sees closed window.
    nowMs += 501
    expect(await Link.hasWindow(sockPath, 't7')).toBe(false)
    expect(hyprCalls).toBe(2)

    // Invalid pane rejected without calling hyprctl.
    const badWin = JSON.parse(await sendRawLine(sockPath, '{"method":"window","params":{"terminal":"w1:p2"}}\n'))
    expect(badWin).toEqual({ok: false, error: 'not a herdr-core terminal'})
    expect(hyprCalls).toBe(2)
  })

  test('early client disconnect during delayed get/attach runs type exactly once', async () => {
    const dir = mkTmp()
    const sockPath = join(dir, 'link.sock')
    const core = makeStubCore({cols: 100, rows: 30, getDelayMs: 60, attachDelayMs: 60})
    const srv = await startLinkServer({
      socketPath: sockPath,
      coreClient: core.client,
      listHyprClients: async () => [],
      idleCloseMs: 500,
    })
    servers.push(srv)

    await new Promise<void>((resolve, reject) => {
      const c = connect({path: sockPath})
      c.on('error', reject)
      c.on('connect', () => {
        c.write(JSON.stringify({method: 'type', params: {terminal: 't7', text: 'STEER'}}) + '\n')
        setTimeout(() => {
          c.destroy()
          resolve()
        }, 20)
      })
    })

    await Bun.sleep(220)
    expect(core.getCalls).toHaveLength(1)
    expect(core.attaches).toHaveLength(1)
    expect(core.attaches[0]!.writes).toHaveLength(1)
    expect(Buffer.concat(core.attaches[0]!.writes).toString('utf8')).toBe('STEER')
  })

  test('second newline-terminated line on one connection is ignored', async () => {
    const dir = mkTmp()
    const sockPath = join(dir, 'link.sock')
    const core = makeStubCore({cols: 100, rows: 30, attachDelayMs: 40})
    const srv = await startLinkServer({
      socketPath: sockPath,
      coreClient: core.client,
      listHyprClients: async () => [],
      idleCloseMs: 500,
    })
    servers.push(srv)

    const replyA = await new Promise<string>((resolve, reject) => {
      const c = connect({path: sockPath})
      let out = ''
      c.on('error', reject)
      c.on('data', (chunk) => {
        out += chunk.toString('utf8')
      })
      c.on('end', () => resolve(out.trimEnd()))
      c.on('connect', () => {
        c.write('{"method":"type","params":{"terminal":"t7","text":"ONE"}}\n')
        setTimeout(() => {
          if (!c.destroyed) c.write('{"method":"type","params":{"terminal":"t7","text":"TWO"}}\n')
        }, 10)
      })
    })
    expect(JSON.parse(replyA)).toEqual({ok: true})

    const replyB = await sendRawLine(
      sockPath,
      '{"method":"type","params":{"terminal":"t7","text":"THREE"}}\n{"method":"type","params":{"terminal":"t7","text":"FOUR"}}\n',
    )
    expect(JSON.parse(replyB)).toEqual({ok: true})

    await Bun.sleep(60)
    expect(core.attaches).toHaveLength(1)
    expect(core.attaches[0]!.writes.map((b) => Buffer.from(b).toString('utf8'))).toEqual(['ONE', 'THREE'])
  })

  test('terminal dimensions clamp like Mac and reject missing/zero sizes without attaching', async () => {
    const dir = mkTmp()
    const sockPath1 = join(dir, 'link1.sock')
    const coreSmall = makeStubCore({cols: 10, rows: 2})
    const srvSmall = await startLinkServer({
      socketPath: sockPath1,
      coreClient: coreSmall.client,
      listHyprClients: async () => [],
      idleCloseMs: 200,
    })
    servers.push(srvSmall)

    const okRes = await Link.typed(sockPath1, 't7', 'ok')
    expect(okRes.ok).toBe(true)
    expect(coreSmall.attaches).toHaveLength(1)
    expect(coreSmall.attaches[0]?.cols).toBe(20)
    expect(coreSmall.attaches[0]?.rows).toBe(5)

    const sockPath2 = join(dir, 'link2.sock')
    const coreMissing = makeStubCore({getResult: {}})
    const srvMissing = await startLinkServer({
      socketPath: sockPath2,
      coreClient: coreMissing.client,
      listHyprClients: async () => [],
    })
    servers.push(srvMissing)

    const missRes = await Link.typed(sockPath2, 't7', 'nope')
    expect(missRes.ok).toBe(false)
    if (!missRes.ok) expect(missRes.msg).toContain('terminal size unavailable')
    expect(coreMissing.attaches).toHaveLength(0)

    const sockPath3 = join(dir, 'link3.sock')
    const coreZero = makeStubCore({getResult: {cols: 0, rows: 24}})
    const srvZero = await startLinkServer({
      socketPath: sockPath3,
      coreClient: coreZero.client,
      listHyprClients: async () => [],
    })
    servers.push(srvZero)

    const zeroRes = await Link.typed(sockPath3, 't7', 'nope')
    expect(zeroRes.ok).toBe(false)
    if (!zeroRes.ok) expect(zeroRes.msg).toContain('terminal size unavailable')
    expect(coreZero.attaches).toHaveLength(0)
  })
})

describe('reflex-link config and hyprctl subprocess', () => {
  test('parseEnvFile reads only allowlisted keys and omits secrets', () => {
    const parsed = parseEnvFile([
      '# comment',
      'REFLEX_TOKEN="super-secret"',
      'HC_SESSION=work',
      "REFLEX_CORE_SOCKET='/run/user/1000/herdr-core/work.sock'",
      'REFLEX_LINK_SOCKET=/tmp/custom-link.sock',
    ].join('\n'))
    expect(parsed).toEqual({
      HC_SESSION: 'work',
      REFLEX_CORE_SOCKET: '/run/user/1000/herdr-core/work.sock',
      REFLEX_LINK_SOCKET: '/tmp/custom-link.sock',
    })
    expect('REFLEX_TOKEN' in parsed).toBe(false)

    const dir = mkTmp()
    const dataDir = join(dir, 'data')
    mkdirSync(dataDir, {recursive: true})
    writeFileSync(join(dataDir, 'reflexd.env'), 'REFLEX_TOKEN=secret\nHC_SESSION=work\nREFLEX_CORE_SOCKET=/tmp/c.sock\n')
    const cfg = resolveConfig({HOME: dir, REFLEX_DATA: dataDir, XDG_RUNTIME_DIR: join(dir, 'run')})
    expect(cfg.linkSocket).toBe(join(dataDir, 'link.sock'))
    expect(cfg.hcSession).toBe('work')
    expect(cfg.coreSocket).toBe('/tmp/c.sock')
  })

  test('defaultListHyprClients invokes hyprctl clients -j and rejects bad args in fake binary', async () => {
    const dir = mkTmp()
    const binDir = join(dir, 'bin')
    mkdirSync(binDir, {recursive: true})
    const fakeHyprctl = join(binDir, 'hyprctl')
    writeFileSync(
      fakeHyprctl,
      [
        '#!/bin/sh',
        'if [ "$#" -ne 2 ] || [ "$1" != "clients" ] || [ "$2" != "-j" ]; then exit 2; fi',
        'printf \'[{"class":"reflex.t7","pid":42,"address":"0xabc"}]\\n\'',
      ].join('\n'),
    )
    chmodSync(fakeHyprctl, 0o755)

    const clients = await defaultListHyprClients({PATH: `${binDir}:${process.env.PATH ?? ''}`, XDG_RUNTIME_DIR: dir})
    expect(clients).toEqual([{class: 'reflex.t7', pid: 42, address: '0xabc'}])
  })
})
