// Allowlisted action-request queue under $REFLEX_DATA/actions/.
// reflexd validates action names and bounded args, enforces desktop-only
// rules, writes mode-0600 queue files, and reads results back with a 256 KB
// cap without ever spawning commands itself.

import {randomBytes} from 'node:crypto'
import {chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {HARNESSES} from './route.ts'
import {DESKTOP_ONLY_ERROR} from './settings-store.ts'

export const MAX_ACTION_ARGS = 3
export const MAX_RESULT_BYTES = 256 * 1024
const MAX_PARSE_BYTES = 4 * MAX_RESULT_BYTES
export const ACTION_ID_RE = /^[0-9a-f]{16}$/

export type ActionSpec = {
  desktopOnly: boolean
  validate: (args: readonly string[]) => string | null
}

const HARNESS_SET = new Set(HARNESSES)
const HOOK_HARNESSES = new Set(['agy', 'claude', 'codex', 'pi', 'opencode'])
const UPDATE_TOOLS = new Set(['herdr-core', 'herdr', 'jev-fabric', 'jev', 'reflex', 'instabox', 'boat', 'all'])
const MACHINE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const MOVE_MACHINE_RE = /^(?:\.|[A-Za-z0-9][A-Za-z0-9._-]{0,63})$/
const HOST_RE = /^(?:[A-Za-z0-9_][A-Za-z0-9._-]{0,63}@)?[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/
const MEMORY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const THEME_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._+()-]{0,63}$/
const THEME_COLORS_RE = /^#[0-9A-Fa-f]{6}( #[0-9A-Fa-f]{6}){19}$/
const ROUTE_KEY_PROVIDER_RE = /^(?:typesafe|gemini|openai|subq|openrouter|vercel)$/
const PATH_RE = /^\/[^\x00-\x1f\x7f]{0,4095}$/
const PROFILE_SPEC_EMPTY_OK_RE = /^([a-z-]+)\[([A-Za-z0-9_][A-Za-z0-9._-]{0,63})?\]$/
const PROFILE_SPEC_REQ_RE = /^([a-z-]+)\[([A-Za-z0-9_][A-Za-z0-9._-]{0,63})\]$/
const PROFILE_SPEC_OPT_RE = /^([a-z-]+)(?:\[([A-Za-z0-9_][A-Za-z0-9._-]{0,63})\])?$/

function noArgs(args: readonly string[]): string | null {
  return args.length === 0 ? null : 'action takes no arguments'
}

function oneArg(check: (arg: string) => boolean, label: string): (args: readonly string[]) => string | null {
  return (args) => (args.length === 1 && check(args[0]!) ? null : `expected 1 valid ${label}`)
}

function checkHost(s: string): boolean {
  return s.length <= 255 && !s.includes('..') && HOST_RE.test(s)
}

function checkAbsPath(p: string): boolean {
  return PATH_RE.test(p) && !p.split('/').includes('..')
}

function checkFolderInput(p: string): boolean {
  if (p === '~') return true
  if (p.startsWith('~/')) return PATH_RE.test(p.slice(1)) && !p.split('/').includes('..')
  return checkAbsPath(p)
}

function checkProfileSpec(re: RegExp, s: string): boolean {
  const m = re.exec(s)
  if (!m || !m[1] || !HARNESS_SET.has(m[1])) return false
  const name = m[2] ?? ''
  return !name.includes('..')
}

function checkMove(args: readonly string[]): string | null {
  if (args.length !== 2) return 'expected source and destination machine'
  return MOVE_MACHINE_RE.test(args[0]!) && MOVE_MACHINE_RE.test(args[1]!) ? null : 'invalid machine name'
}

function checkHooks(args: readonly string[]): string | null {
  if (args.length > MAX_ACTION_ARGS) return `expected at most ${MAX_ACTION_ARGS} harnesses`
  return args.every((a) => HOOK_HARNESSES.has(a)) ? null : 'unknown hook harness'
}

function checkProfileDefault(args: readonly string[]): string | null {
  if (args.length !== 1 && args.length !== 2) return 'expected profile spec and optional machine'
  if (!checkProfileSpec(PROFILE_SPEC_EMPTY_OK_RE, args[0]!)) return 'invalid profile spec'
  if (args.length === 2 && !MACHINE_RE.test(args[1]!)) return 'invalid machine name'
  return null
}

function checkProfileRemove(args: readonly string[]): string | null {
  if (args.length !== 1) return 'expected 1 profile spec'
  return checkProfileSpec(PROFILE_SPEC_REQ_RE, args[0]!) ? null : 'invalid profile spec'
}

function checkProfileLogin(args: readonly string[]): string | null {
  if (args.length !== 1 && args.length !== 2) return 'expected profile spec and optional provider'
  if (!checkProfileSpec(PROFILE_SPEC_OPT_RE, args[0]!)) return 'invalid profile spec'
  if (args.length === 2 && !MACHINE_RE.test(args[1]!)) return 'invalid login target'
  return null
}

function checkThemeImport(args: readonly string[]): string | null {
  if (args.length !== 2) return 'expected a theme name and its colours'
  const name = args[0]!
  if (!THEME_NAME_RE.test(name) || name.includes('..')) return 'invalid theme name'
  return THEME_COLORS_RE.test(args[1]!) ? null : 'invalid theme colours'
}

export const ACTIONS = Object.freeze({
  restart: {desktopOnly: false, validate: noArgs},
  log: {desktopOnly: false, validate: noArgs},
  railStatus: {desktopOnly: false, validate: noArgs},
  railEnable: {desktopOnly: true, validate: noArgs},
  doctor: {desktopOnly: false, validate: noArgs},
  updatesCheck: {desktopOnly: false, validate: noArgs},
  update: {desktopOnly: false, validate: oneArg((s) => UPDATE_TOOLS.has(s), 'tool')},
  machineRetry: {desktopOnly: false, validate: oneArg((s) => MACHINE_RE.test(s), 'machine')},
  machineRemove: {desktopOnly: false, validate: oneArg((s) => MACHINE_RE.test(s), 'machine')},
  machineTest: {desktopOnly: false, validate: oneArg(checkHost, 'host')},
  machineAdd: {desktopOnly: false, validate: oneArg(checkHost, 'host')},
  move: {desktopOnly: false, validate: checkMove},
  hooksStatus: {desktopOnly: false, validate: noArgs},
  hooksInstall: {desktopOnly: false, validate: checkHooks},
  hooksRemove: {desktopOnly: false, validate: checkHooks},
  pair: {desktopOnly: true, validate: noArgs},
  rotateToken: {desktopOnly: true, validate: noArgs},
  tailscaleOn: {desktopOnly: true, validate: noArgs},
  tailscaleOff: {desktopOnly: true, validate: noArgs},
  profileDefault: {desktopOnly: false, validate: checkProfileDefault},
  profileRemove: {desktopOnly: false, validate: checkProfileRemove},
  profileLogin: {desktopOnly: false, validate: checkProfileLogin},
  profilesRefresh: {desktopOnly: false, validate: noArgs},
  memoryList: {desktopOnly: false, validate: noArgs},
  memoryRemove: {desktopOnly: false, validate: oneArg((s) => MEMORY_ID_RE.test(s), 'memory id')},
  memoryForget: {desktopOnly: false, validate: noArgs},
  foldersList: {desktopOnly: false, validate: noArgs},
  folderCheck: {desktopOnly: false, validate: oneArg(checkFolderInput, 'folder path')},
  folderRemove: {desktopOnly: false, validate: oneArg(checkAbsPath, 'folder path')},
  openInList: {desktopOnly: false, validate: noArgs},
  fontsList: {desktopOnly: false, validate: noArgs},
  openData: {desktopOnly: true, validate: noArgs},
  themesList: {desktopOnly: false, validate: noArgs},
  themeImport: {desktopOnly: false, validate: checkThemeImport},
  themesFolder: {desktopOnly: true, validate: noArgs},
  routeProviders: {desktopOnly: false, validate: noArgs},
  routeKeyRemove: {desktopOnly: true, validate: oneArg((s) => ROUTE_KEY_PROVIDER_RE.test(s), 'route key provider')},
  routeKeyOpen: {desktopOnly: true, validate: oneArg((s) => ROUTE_KEY_PROVIDER_RE.test(s), 'route key provider')},
  pickFolder: {desktopOnly: true, validate: noArgs},
  hotkeyInstall: {desktopOnly: true, validate: noArgs},
} satisfies Record<string, ActionSpec>)

export type ActionName = keyof typeof ACTIONS

export type QueuedAction = {
  id: string
  action: ActionName
  args: string[]
  at: number
  local: boolean
}

export type EnqueueActionResult = {ok: true; id: string} | {ok: false; error: string; forbidden?: boolean}

export type ActionState = 'queued' | 'running' | 'done'

export type ReadActionResult =
  | {ok: true; state: 'queued' | 'running'; result: null}
  | {ok: true; state: 'done'; result: unknown; truncated?: true}
  | {ok: false; error: string; status: 400 | 404}

export function isValidActionId(id: string): boolean {
  return ACTION_ID_RE.test(id)
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

export function enqueueAction(dataDir: string, payload: unknown, local = false, now?: number): EnqueueActionResult {
  if (!dataDir) return {ok: false, error: 'missing data directory'}
  if (!isPlainObject(payload) || typeof payload.action !== 'string') return {ok: false, error: 'unknown action'}
  if (!Object.hasOwn(ACTIONS, payload.action)) return {ok: false, error: 'unknown action'}

  const action = payload.action as ActionName
  const spec = ACTIONS[action]
  if (!local && spec.desktopOnly) return {ok: false, error: DESKTOP_ONLY_ERROR, forbidden: true}

  let args: string[] = []
  if (payload.args !== undefined) {
    if (!Array.isArray(payload.args) || payload.args.length > MAX_ACTION_ARGS) {
      return {ok: false, error: `args must be an array of at most ${MAX_ACTION_ARGS} strings`}
    }
    for (const item of payload.args) {
      if (typeof item !== 'string') return {ok: false, error: 'args must contain only strings'}
    }
    args = [...payload.args]
  }

  const argErr = spec.validate(args)
  if (argErr !== null) return {ok: false, error: argErr}

  const id = randomBytes(8).toString('hex')
  const record: QueuedAction = {id, action, args, at: now ?? Date.now(), local}
  const queueDir = join(dataDir, 'actions', 'queue')
  mkdirSync(queueDir, {recursive: true, mode: 0o700})

  const tmp = join(queueDir, `.${id}.${process.pid}.tmp`)
  const target = join(queueDir, `${id}.json`)
  try {
    writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n', {mode: 0o600})
    chmodSync(tmp, 0o600)
    renameSync(tmp, target)
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {}
    throw err
  }
  return {ok: true, id}
}

function isRegularFile(file: string): boolean {
  try {
    return lstatSync(file).isFile()
  } catch {
    return false
  }
}

const INVALID_RESULT: ReadActionResult = {ok: true, state: 'done', result: {ok: false, error: 'invalid result file'}}

function isMissingErr(err: unknown): boolean {
  const code = (err as {code?: string} | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function readFdInto(fd: number, target: Buffer, start: number, maxTotal: number): number {
  let total = start
  while (total < maxTotal) {
    const n = readSync(fd, target, total, maxTotal - total, total)
    if (n <= 0) break
    total += n
  }
  return total
}

function decodeUtf8Clean(buf: Buffer): string {
  let end = buf.length
  let trail = 0
  while (end > 0 && trail < 3 && (buf[end - 1]! & 0xc0) === 0x80) {
    end--
    trail++
  }
  if (end > 0) {
    const lead = buf[end - 1]!
    const expected = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
    if (expected > 1 && buf.length - (end - 1) < expected) end--
  }
  return buf.subarray(0, end).toString('utf8')
}

function fitTruncated(actionOk: boolean, text: string): ReadActionResult {
  const build = (prefix: string) => ({
    ok: true as const,
    state: 'done' as const,
    truncated: true as const,
    result: {ok: actionOk, truncated: true, text: prefix},
  })
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    let mid = (lo + hi + 1) >> 1
    if (mid < text.length && mid > 0) {
      const c = text.charCodeAt(mid - 1)
      if (c >= 0xd800 && c <= 0xdbff) {
        if (mid + 1 <= hi) mid++
        else {
          hi = mid - 1
          continue
        }
      }
    }
    if (Buffer.byteLength(JSON.stringify(build(text.slice(0, mid))), 'utf8') <= MAX_RESULT_BYTES) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  return build(text.slice(0, lo))
}

function truncateParsed(parsed: unknown): ReadActionResult {
  const actionOk = isPlainObject(parsed) && typeof parsed.ok === 'boolean' ? parsed.ok : true
  const src =
    isPlainObject(parsed) && typeof parsed.text === 'string' && parsed.text.length > 0
      ? parsed.text
      : typeof parsed === 'string'
        ? parsed
        : JSON.stringify(parsed)
  return fitTruncated(actionOk, src)
}

function readDoneFile(file: string): ReadActionResult | null {
  let lst
  try {
    lst = lstatSync(file)
  } catch (err) {
    return isMissingErr(err) ? null : INVALID_RESULT
  }
  if (!lst.isFile()) return INVALID_RESULT

  const noFollow = (constants as {O_NOFOLLOW?: number}).O_NOFOLLOW ?? 0
  const nonBlock = (constants as {O_NONBLOCK?: number}).O_NONBLOCK ?? 0
  let fd: number
  try {
    fd = openSync(file, constants.O_RDONLY | noFollow | nonBlock)
  } catch (err) {
    return isMissingErr(err) ? null : INVALID_RESULT
  }

  try {
    const fst = fstatSync(fd)
    if (!fst.isFile()) return INVALID_RESULT

    const smallBuf = Buffer.allocUnsafe(MAX_RESULT_BYTES + 1)
    const smallRead = readFdInto(fd, smallBuf, 0, MAX_RESULT_BYTES + 1)
    if (smallRead <= MAX_RESULT_BYTES) {
      const raw = smallBuf.subarray(0, smallRead).toString('utf8')
      try {
        const parsed: unknown = JSON.parse(raw)
        const full = {ok: true as const, state: 'done' as const, result: parsed}
        if (Buffer.byteLength(JSON.stringify(full), 'utf8') <= MAX_RESULT_BYTES) return full
        return truncateParsed(parsed)
      } catch {
        const errObj = {ok: true as const, state: 'done' as const, result: {ok: false, text: raw, error: 'invalid result JSON'}}
        if (Buffer.byteLength(JSON.stringify(errObj), 'utf8') <= MAX_RESULT_BYTES) return errObj
        return fitTruncated(false, raw)
      }
    }

    if (fst.size <= MAX_PARSE_BYTES) {
      const medBuf = Buffer.allocUnsafe(MAX_PARSE_BYTES + 1)
      smallBuf.subarray(0, smallRead).copy(medBuf, 0)
      const medRead = readFdInto(fd, medBuf, smallRead, MAX_PARSE_BYTES + 1)
      if (medRead <= MAX_PARSE_BYTES) {
        try {
          return truncateParsed(JSON.parse(medBuf.subarray(0, medRead).toString('utf8')))
        } catch {}
      }
    }
    return fitTruncated(false, decodeUtf8Clean(smallBuf.subarray(0, MAX_RESULT_BYTES)))
  } catch {
    return INVALID_RESULT
  } finally {
    closeSync(fd)
  }
}

export function readActionStatus(dataDir: string, id: string): ReadActionResult {
  if (!dataDir || !isValidActionId(id)) return {ok: false, error: 'invalid action id', status: 400}

  const actionsDir = join(dataDir, 'actions')
  const donePath = join(actionsDir, 'done', `${id}.json`)
  const runningPath = join(actionsDir, 'running', `${id}.json`)
  const queuePath = join(actionsDir, 'queue', `${id}.json`)

  const done1 = readDoneFile(donePath)
  if (done1) return done1
  if (isRegularFile(runningPath)) return {ok: true, state: 'running', result: null}
  if (isRegularFile(queuePath)) return {ok: true, state: 'queued', result: null}

  const done2 = readDoneFile(donePath)
  if (done2) return done2
  if (isRegularFile(runningPath)) return {ok: true, state: 'running', result: null}

  return {ok: false, error: 'action not found', status: 404}
}
