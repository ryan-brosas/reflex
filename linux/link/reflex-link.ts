import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import {createServer, type Server, type Socket} from 'node:net'
import {basename, dirname, join} from 'node:path'
import {CoreStreamClient} from '../../daemon/src/core-stream.ts'

export type CoreChannelLike = {
  start: (handlers: {onData: (bytes: Uint8Array) => void; onClose: (reason: string) => void}) => void
  write: (data: Uint8Array | string) => void
  close: () => void
}

export type CoreClientLike = {
  call: (method: string, params: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>>
  attach: (
    terminal: string,
    cols: number,
    rows: number,
    opts?: {history?: number; observe?: boolean; display?: Record<string, unknown>},
  ) => Promise<CoreChannelLike>
  close: () => void
}

export type HyprClient = {
  class?: string
  pid?: number
  address?: string
}

const CORE_PANE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/
const SESSION_RE = /^[A-Za-z0-9._-]+$/
const ENV_ALLOWLIST = new Set(['REFLEX_CORE_SOCKET', 'HC_SESSION', 'REFLEX_LINK_SOCKET'])
const SUN_PATH_MAX = 108
const MAX_REQUEST_BYTES = 1 << 20

/**
 * Validate a herdr-core terminal address (`t7` or `machine/t7`).
 * Intentionally stricter than the Mac's `HerdrCore.isCore` and `daemon/src/term.ts`
 * `Term.core` (non-empty, no `:`) to match `linux/bin/reflex-attach`'s `[A-Za-z0-9._-]`
 * (up to 64 chars per segment) allowlist; terminal IDs and `machine/id` pairs work,
 * while arbitrary named terminals with other characters return `not a herdr-core terminal`.
 */
export function isValidCorePane(pane: string): boolean {
  if (!pane || pane.includes('..') || pane.includes(':')) return false
  return CORE_PANE_RE.test(pane)
}

/** Read allowlisted non-secret keys from reflexd.env text. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    if (!ENV_ALLOWLIST.has(key)) continue
    let val = line.slice(eq + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1)
    }
    out[key] = val
  }
  return out
}

/** Compute herdr-core's default socket path, matching linux/bin/reflex-core-socket. */
export function defaultCoreSocket(home: string, session: string, env: NodeJS.ProcessEnv = process.env): string {
  const safeSession = SESSION_RE.test(session) ? session : 'default'
  const file = `${safeSession}.sock`
  if (env.XDG_RUNTIME_DIR) return join(env.XDG_RUNTIME_DIR, 'herdr-core', file)
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000
  const runUser = `/run/user/${uid}`
  if (existsSync(runUser)) return join(runUser, 'herdr-core', file)
  const stateHome = env.XDG_STATE_HOME || join(home, '.local', 'state')
  return join(stateHome, 'herdr-core', safeSession, file)
}

/** Resolve link and core socket paths from env and reflexd.env without reading secrets. */
export function resolveConfig(env: NodeJS.ProcessEnv = process.env): {
  home: string
  dataDir: string
  linkSocket: string
  hcSession: string
  coreSocket: string
} {
  const home = env.HOME || '/tmp'
  const dataDir = env.REFLEX_DATA || join(home, '.local', 'share', 'reflex')
  let fromFile: Record<string, string> = {}
  try {
    fromFile = parseEnvFile(readFileSync(join(dataDir, 'reflexd.env'), 'utf8'))
  } catch {
    // Missing or unreadable env file falls back to defaults.
  }
  const rawSession = env.HC_SESSION || fromFile.HC_SESSION || 'default'
  const hcSession = SESSION_RE.test(rawSession) ? rawSession : 'default'
  const linkSocket = env.REFLEX_LINK_SOCKET || fromFile.REFLEX_LINK_SOCKET || join(dataDir, 'link.sock')
  const coreSocket =
    env.REFLEX_CORE_SOCKET ||
    env.HC_SOCKET ||
    fromFile.REFLEX_CORE_SOCKET ||
    defaultCoreSocket(home, hcSession, env)
  return {home, dataDir, linkSocket, hcSession, coreSocket}
}

/** Extract ppid from `/proc/<pid>/stat`, handling spaces and parens in comm. */
export function parseProcStatPpid(stat: string): number | null {
  const endParen = stat.lastIndexOf(') ')
  if (endParen < 0) return null
  const fields = stat.slice(endParen + 2).trim().split(/\s+/)
  if (fields.length < 2) return null
  const ppid = Number(fields[1])
  return Number.isInteger(ppid) && ppid > 0 ? ppid : null
}

/** Collect a pid and its ancestors up to init, matching reflex-attach. */
export function ancestorsOfPid(pid: number, procDir = '/proc'): Set<number> {
  const out = new Set<number>()
  let cur: number | null = pid
  for (let i = 0; i < 32 && cur !== null && cur > 1; i++) {
    if (out.has(cur)) break
    out.add(cur)
    try {
      cur = parseProcStatPpid(readFileSync(join(procDir, String(cur), 'stat'), 'utf8'))
    } catch {
      break
    }
  }
  return out
}

/** Find PIDs running `hc attach <pane>` (exact 3-arg argv, excluding --observe). */
export function findAttachPidsInProc(pane: string, procDir = '/proc'): number[] {
  const pids: number[] = []
  let entries: string[]
  try {
    entries = readdirSync(procDir)
  } catch {
    return pids
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue
    try {
      const raw = readFileSync(join(procDir, entry, 'cmdline'), 'utf8')
      const argv = raw.split('\0')
      while (argv.length > 0 && argv[argv.length - 1] === '') argv.pop()
      if (argv.length !== 3) continue
      const exe = basename(argv[0] ?? '')
      if ((exe === 'hc' || exe === 'herdr-core') && argv[1] === 'attach' && argv[2] === pane) {
        const pid = Number(entry)
        if (Number.isInteger(pid) && pid > 1) pids.push(pid)
      }
    } catch {
      // Process may exit or be unreadable while scanning.
    }
  }
  return pids
}

/** Check whether any Hyprland client matches `reflex.<pane>` or hosts `hc attach <pane>`. */
export function hasMatchingWindow(
  pane: string,
  clients: HyprClient[],
  getAttachPids: () => number[],
  procDir = '/proc',
): boolean {
  if (clients.length === 0) return false
  const targetClass = `reflex.${pane}`
  if (clients.some((c) => c.class === targetClass)) return true
  const attachPids = getAttachPids()
  if (attachPids.length === 0) return false
  const ancestors = new Set<number>()
  for (const pid of attachPids) {
    for (const a of ancestorsOfPid(pid, procDir)) ancestors.add(a)
  }
  return clients.some((c) => typeof c.pid === 'number' && c.pid > 1 && ancestors.has(c.pid))
}

function sanitizedHyprEnv(baseEnv: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v !== undefined && k !== 'REFLEX_TOKEN' && k !== 'HC_TERMINAL_ID') out[k] = v
  }
  return out
}

async function runHyprctlClients(env: Record<string, string>, timeoutMs: number): Promise<HyprClient[] | null> {
  let proc: ReturnType<typeof Bun.spawn>
  try {
    proc = Bun.spawn(['hyprctl', 'clients', '-j'], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      env,
    })
  } catch {
    return null
  }
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    try {
      proc.kill('SIGKILL')
    } catch {
      // ignore
    }
  }, Math.max(1, timeoutMs))
  try {
    const out = await new Response(proc.stdout as ReadableStream<Uint8Array>).text()
    const code = await proc.exited
    if (timedOut || code !== 0) return null
    const parsed = JSON.parse(out) as unknown
    return Array.isArray(parsed) ? (parsed as HyprClient[]) : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

function findNewestHyprSignature(env: NodeJS.ProcessEnv, excludeSig?: string): string | null {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000
  const hyprDir = join(env.XDG_RUNTIME_DIR || `/run/user/${uid}`, 'hypr')
  let bestSig: string | null = null
  let bestMtime = -1
  try {
    for (const entry of readdirSync(hyprDir)) {
      if (entry === excludeSig) continue
      const sock = join(hyprDir, entry, '.socket.sock')
      try {
        const st = statSync(sock)
        if (st.mtimeMs > bestMtime) {
          bestMtime = st.mtimeMs
          bestSig = entry
        }
      } catch {
        // ignore entries without a live socket
      }
    }
  } catch {
    return null
  }
  return bestSig
}

/** Query Hyprland clients via `hyprctl clients -j`, discovering the active instance if needed. */
export async function defaultListHyprClients(
  baseEnv: NodeJS.ProcessEnv = process.env,
  timeoutMs = 1000,
): Promise<HyprClient[]> {
  const env = sanitizedHyprEnv(baseEnv)
  const first = await runHyprctlClients(env, timeoutMs)
  if (first !== null) return first
  const altSig = findNewestHyprSignature(baseEnv, env.HYPRLAND_INSTANCE_SIGNATURE)
  if (!altSig) return []
  const second = await runHyprctlClients({...env, HYPRLAND_INSTANCE_SIGNATURE: altSig}, timeoutMs)
  return second ?? []
}

export type LinkHandlerDeps = {
  coreClient: CoreClientLike
  listHyprClients?: () => Promise<HyprClient[]>
  findAttachPids?: (pane: string) => number[]
  procDir?: string
  now?: () => number
  idleCloseMs?: number
  windowCacheMs?: number
}

type PaneWriter = {
  channel: CoreChannelLike | null
  opening: Promise<CoreChannelLike> | null
  idleTimer: ReturnType<typeof setTimeout> | null
}

function parseTerminalDim(v: unknown, min: number): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  const n = Math.floor(v)
  if (n <= 0) return null
  return Math.max(min, n)
}

/** Build the PhoneLink-compatible JSON-line request handler for Linux. */
export function createLinkHandler(deps: LinkHandlerDeps) {
  const listHyprClients = deps.listHyprClients ?? (() => defaultListHyprClients())
  const procDir = deps.procDir ?? '/proc'
  const findAttachPids = deps.findAttachPids ?? ((pane: string) => findAttachPidsInProc(pane, procDir))
  const now = deps.now ?? (() => Date.now())
  const idleCloseMs = deps.idleCloseMs ?? 2000
  const windowCacheMs = deps.windowCacheMs ?? 1000

  const writers = new Map<string, PaneWriter>()
  const windowCache = new Map<string, {open: boolean; at: number}>()
  let clientsCache: {clients: HyprClient[]; at: number} | null = null
  let clientsInFlight: Promise<HyprClient[]> | null = null
  let closed = false

  function clearIdleTimer(w: PaneWriter) {
    if (w.idleTimer !== null) {
      clearTimeout(w.idleTimer)
      w.idleTimer = null
    }
  }

  function armIdleTimer(pane: string, w: PaneWriter, ch: CoreChannelLike) {
    clearIdleTimer(w)
    w.idleTimer = setTimeout(() => {
      w.idleTimer = null
      if (w.channel === ch) {
        w.channel = null
        if (!w.opening) writers.delete(pane)
      }
      try {
        ch.close()
      } catch {
        // ignore
      }
    }, idleCloseMs)
  }

  async function acquireWriterChannel(pane: string): Promise<CoreChannelLike> {
    let w = writers.get(pane)
    if (!w) {
      w = {channel: null, opening: null, idleTimer: null}
      writers.set(pane, w)
    }
    clearIdleTimer(w)
    if (w.channel) return w.channel
    if (w.opening) return w.opening
    const opening = (async () => {
      const info = await deps.coreClient.call('terminal.get', {terminal: pane}, 4000)
      const cols = parseTerminalDim(info.cols, 20)
      const rows = parseTerminalDim(info.rows, 5)
      if (cols === null || rows === null) {
        throw new Error('terminal size unavailable')
      }
      const ch = await deps.coreClient.attach(pane, cols, rows, {history: 0, observe: false})
      if (closed) {
        ch.close()
        throw new Error('link server closed')
      }
      ch.start({
        onData: () => {},
        onClose: () => {
          if (w && w.channel === ch) {
            clearIdleTimer(w)
            w.channel = null
            if (!w.opening) writers.delete(pane)
          }
        },
      })
      w.channel = ch
      return ch
    })()
    w.opening = opening
    try {
      return await opening
    } catch (err) {
      if (!w.channel) writers.delete(pane)
      throw err
    } finally {
      if (w.opening === opening) w.opening = null
    }
  }

  async function getHyprClientsCached(ts: number): Promise<HyprClient[]> {
    if (clientsCache && ts - clientsCache.at < windowCacheMs) return clientsCache.clients
    if (clientsInFlight) return clientsInFlight
    const p = listHyprClients()
      .then((clients) => {
        clientsCache = {clients, at: now()}
        return clients
      })
      .finally(() => {
        if (clientsInFlight === p) clientsInFlight = null
      })
    clientsInFlight = p
    return p
  }

  async function handle(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (method === 'activity') return {ok: true}
    if (method === 'wake') return {ok: false, error: 'no sandboxes on Linux'}
    if (method === 'screen' || method === 'control') return {ok: false, error: 'not served on Linux'}
    if (method !== 'window' && method !== 'type') return {ok: false, error: `unknown method ${method}`}

    const pane = typeof params.terminal === 'string' ? params.terminal : ''
    if (!isValidCorePane(pane)) return {ok: false, error: 'not a herdr-core terminal'}

    if (method === 'window') {
      const ts = now()
      const cached = windowCache.get(pane)
      if (cached && ts - cached.at < windowCacheMs) return {ok: true, open: cached.open}
      const clients = await getHyprClientsCached(ts)
      const open = hasMatchingWindow(pane, clients, () => findAttachPids(pane), procDir)
      if (windowCache.size > 256) windowCache.clear()
      windowCache.set(pane, {open, at: now()})
      return {ok: true, open}
    }

    const rawText = params.text
    if (rawText !== undefined && typeof rawText !== 'string') return {ok: false, error: 'invalid text'}
    const text = rawText ?? ''
    try {
      const ch = await acquireWriterChannel(pane)
      if (text.length > 0) ch.write(new TextEncoder().encode(text))
      const w = writers.get(pane)
      if (w && w.channel === ch) armIdleTimer(pane, w, ch)
      return {ok: true}
    } catch (err) {
      return {ok: false, error: err instanceof Error ? err.message : String(err)}
    }
  }

  function close() {
    closed = true
    windowCache.clear()
    clientsCache = null
    for (const w of writers.values()) {
      clearIdleTimer(w)
      try {
        w.channel?.close()
      } catch {
        // ignore
      }
      w.channel = null
    }
    writers.clear()
    try {
      deps.coreClient.close()
    } catch {
      // ignore
    }
  }

  return {handle, close}
}

export type LinkServerOptions = LinkHandlerDeps & {
  socketPath: string
}

function unlinkSocketIfPresent(socketPath: string, allowMissing: boolean) {
  try {
    const st = lstatSync(socketPath)
    if (!st.isSocket()) throw new Error(`refusing to replace non-socket path: ${socketPath}`)
    unlinkSync(socketPath)
  } catch (err) {
    if (allowMissing && (err as NodeJS.ErrnoException)?.code === 'ENOENT') return
    throw err
  }
}

/** Start the Unix stream socket server speaking link.ts's one-JSON-line protocol. */
export async function startLinkServer(opts: LinkServerOptions): Promise<{
  socketPath: string
  close: () => Promise<void>
}> {
  const {socketPath, ...handlerDeps} = opts
  if (!socketPath || Buffer.byteLength(socketPath) >= SUN_PATH_MAX) {
    throw new Error(`link socket path too long: ${socketPath}`)
  }
  mkdirSync(dirname(socketPath), {recursive: true})
  unlinkSocketIfPresent(socketPath, true)

  const handler = createLinkHandler(handlerDeps)
  const sockets = new Set<Socket>()

  const server: Server = createServer((conn) => {
    sockets.add(conn)
    conn.setTimeout(10_000)
    conn.on('timeout', () => conn.destroy())
    conn.on('error', () => {
      // Client disconnects (EPIPE / ECONNRESET) are expected.
    })
    conn.on('close', () => sockets.delete(conn))

    const chunks: Buffer[] = []
    let total = 0
    let started = false
    let done = false

    const replyAndClose = (obj: Record<string, unknown>) => {
      if (done) return
      done = true
      if (conn.destroyed) return
      try {
        conn.end(JSON.stringify(obj) + '\n')
      } catch {
        conn.destroy()
      }
    }

    const processLine = async (raw: string) => {
      if (started || done) return
      started = true
      let parsed: unknown
      try {
        parsed = JSON.parse(raw) as unknown
      } catch {
        replyAndClose({ok: false, error: 'invalid request'})
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        replyAndClose({ok: false, error: 'invalid request'})
        return
      }
      const req = parsed as {method?: unknown; params?: unknown}
      const method = typeof req.method === 'string' ? req.method : ''
      const params =
        req.params && typeof req.params === 'object' && !Array.isArray(req.params)
          ? (req.params as Record<string, unknown>)
          : {}
      try {
        const reply = await handler.handle(method, params)
        replyAndClose(reply)
      } catch (err) {
        replyAndClose({ok: false, error: err instanceof Error ? err.message : String(err)})
      }
    }

    conn.on('data', (chunk: Buffer) => {
      if (started || done) return
      const nl = chunk.indexOf(0x0a)
      if (nl >= 0) {
        if (total + nl > MAX_REQUEST_BYTES) {
          started = true
          replyAndClose({ok: false, error: 'request too large'})
          return
        }
        chunks.push(chunk.subarray(0, nl))
        const raw = Buffer.concat(chunks).toString('utf8')
        chunks.length = 0
        void processLine(raw)
        return
      }
      total += chunk.length
      if (total > MAX_REQUEST_BYTES) {
        started = true
        replyAndClose({ok: false, error: 'request too large'})
        return
      }
      chunks.push(chunk)
    })

    conn.on('end', () => {
      if (started || done) return
      const raw = Buffer.concat(chunks).toString('utf8')
      chunks.length = 0
      void processLine(raw)
    })
  })

  await new Promise<void>((resolve, reject) => {
    const prevUmask = process.umask(0o077)
    let restored = false
    const restoreUmask = () => {
      if (restored) return
      restored = true
      process.umask(prevUmask)
    }
    const onError = (err: Error) => {
      restoreUmask()
      server.off('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      restoreUmask()
      server.off('error', onError)
      try {
        chmodSync(socketPath, 0o600)
        resolve()
      } catch (err) {
        reject(err)
      }
    }
    server.once('error', onError)
    server.once('listening', onListening)
    try {
      server.listen(socketPath)
    } catch (err) {
      restoreUmask()
      server.off('error', onError)
      server.off('listening', onListening)
      reject(err)
    }
  })

  let closing: Promise<void> | null = null
  const close = () => {
    if (closing) return closing
    closing = new Promise<void>((resolve) => {
      for (const s of sockets) s.destroy()
      sockets.clear()
      handler.close()
      server.close(() => {
        try {
          unlinkSocketIfPresent(socketPath, true)
        } catch {
          // ignore
        }
        resolve()
      })
    })
    return closing
  }

  return {socketPath, close}
}

if (import.meta.main) {
  delete process.env.REFLEX_TOKEN
  delete process.env.HC_TERMINAL_ID
  const cfg = resolveConfig()
  const coreClient = new CoreStreamClient(cfg.coreSocket, cfg.home)
  const srv = await startLinkServer({socketPath: cfg.linkSocket, coreClient})
  const shutdown = () => {
    void srv.close().finally(() => process.exit(0))
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
