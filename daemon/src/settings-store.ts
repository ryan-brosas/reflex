// Allowlisted daemon settings stored in $REFLEX_DATA/settings.json.
// Shared between Linux web Settings and any desktop client: validates every
// key against an allowlist, merges atomically at mode 0600 keeping unknown
// keys, and blocks desktop-only keys when a request arrives over a proxy.

import {randomBytes} from 'node:crypto'
import {chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {HARNESSES} from './route.ts'

export type AwakeMode = 'off' | 'agents' | 'always'
export type AwakeBattery = 0 | 10 | 15 | 20 | 30 | 50
export type JevProvider = 'typesafe' | 'gemini' | 'openai' | 'subq' | 'openrouter' | 'vercel'
export type MadeApproval = 'ask' | 'made' | 'always'
export type MacsApproval = 'ask' | 'macs' | 'always'
export type BoatType = '' | 'small' | 'large' | 'xlarge'

export type Settings = {
  startCore: boolean
  awakeMode: AwakeMode
  awakeBattery: AwakeBattery
  awakeDisplay: boolean
  openIn: string
  jevProvider: JevProvider
  jevLongContext: boolean
  harness: string
  defaultMachine: string
  roots: 'auto' | string[]
  newRoot: string
  newKeyword: string
  boatType: BoatType
  instaboxSize: string
  remote: boolean
  remoteLAN: boolean
  moveApproval: MadeApproval
  fileApproval: MadeApproval
  runApproval: MacsApproval
}

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  startCore: true,
  awakeMode: 'agents',
  awakeBattery: 20,
  awakeDisplay: false,
  openIn: '',
  jevProvider: 'typesafe',
  jevLongContext: false,
  harness: 'claude',
  defaultMachine: '',
  roots: 'auto',
  newRoot: '',
  newKeyword: 'new project',
  boatType: '',
  instaboxSize: '',
  remote: false,
  remoteLAN: false,
  moveApproval: 'ask',
  fileApproval: 'ask',
  runApproval: 'ask',
})

export const RESTART_KEYS: ReadonlySet<keyof Settings> = new Set([
  'jevProvider',
  'jevLongContext',
  'remote',
  'remoteLAN',
  'roots',
])

export const DESKTOP_ONLY_KEYS: ReadonlySet<keyof Settings> = new Set([
  'remote',
  'remoteLAN',
  'moveApproval',
  'fileApproval',
  'runApproval',
])

export const DESKTOP_ONLY_ERROR = 'Change this on the desktop itself.'

const AWAKE_MODES = new Set<string>(['off', 'agents', 'always'])
const AWAKE_BATTERIES = new Set<number>([0, 10, 15, 20, 30, 50])
const JEV_PROVIDERS = new Set<string>(['typesafe', 'gemini', 'openai', 'subq', 'openrouter', 'vercel'])
const MADE_APPROVALS = new Set<string>(['ask', 'made', 'always'])
const MACS_APPROVALS = new Set<string>(['ask', 'macs', 'always'])
const BOAT_TYPES = new Set<string>(['', 'small', 'large', 'xlarge'])
const INSTABOX_SIZE_RE = /^[1-9]\d{0,2}x[1-9]\d{0,2}$/
const SHORT_ID_RE = /^[A-Za-z0-9._-]{0,64}$/
const HARNESS_SPEC_RE = /^([a-z-]+)(?:\[([A-Za-z0-9._-]{1,64})\])?$/
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const LOOPBACK_HOST_RE = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/

type Validator = (v: unknown) => string | null

const checkBool: Validator = (v) => (typeof v === 'boolean' ? null : 'expected a boolean')

function checkHarness(v: unknown): string | null {
  if (typeof v !== 'string') return 'expected a harness spec'
  const m = HARNESS_SPEC_RE.exec(v)
  if (!m || !m[1] || !HARNESSES.includes(m[1])) return 'invalid harness spec'
  return null
}

function checkAbsPath(p: unknown, allowColon: boolean): boolean {
  if (typeof p !== 'string' || p.length === 0 || p.length > 4096) return false
  if (!p.startsWith('/') || CONTROL_CHAR_RE.test(p)) return false
  if (!allowColon && p.includes(':')) return false
  return true
}

function checkRoots(v: unknown): string | null {
  if (v === 'auto') return null
  if (!Array.isArray(v) || v.length > 100) return "expected 'auto' or an array of absolute paths"
  for (const item of v) {
    if (!checkAbsPath(item, false)) return 'roots must be absolute paths without ":" or control characters'
  }
  return null
}

const VALIDATORS = new Map<keyof Settings, Validator>([
  ['startCore', checkBool],
  ['awakeMode', (v) => (typeof v === 'string' && AWAKE_MODES.has(v) ? null : 'expected off, agents, or always')],
  ['awakeBattery', (v) => (typeof v === 'number' && Number.isInteger(v) && AWAKE_BATTERIES.has(v) ? null : 'expected 0, 10, 15, 20, 30, or 50')],
  ['awakeDisplay', checkBool],
  ['openIn', (v) => (typeof v === 'string' && SHORT_ID_RE.test(v) ? null : 'invalid openIn target')],
  ['jevProvider', (v) => (typeof v === 'string' && JEV_PROVIDERS.has(v) ? null : 'unknown decision provider')],
  ['jevLongContext', checkBool],
  ['harness', checkHarness],
  ['defaultMachine', (v) => (typeof v === 'string' && SHORT_ID_RE.test(v) ? null : 'invalid machine name')],
  ['roots', checkRoots],
  ['newRoot', (v) => (v === '' || checkAbsPath(v, true) ? null : 'expected an empty string or an absolute path')],
  ['newKeyword', (v) =>
    typeof v === 'string' && v.length <= 64 && !CONTROL_CHAR_RE.test(v)
      ? null
      : 'expected a phrase of 64 characters or fewer, with no control characters'],
  ['boatType', (v) => (typeof v === 'string' && BOAT_TYPES.has(v) ? null : 'expected "", small, large, or xlarge')],
  ['instaboxSize', (v) => (typeof v === 'string' && (v === '' || INSTABOX_SIZE_RE.test(v)) ? null : 'expected "" or VCPUSxGB (e.g. 8x16)')],
  ['remote', checkBool],
  ['remoteLAN', checkBool],
  ['moveApproval', (v) => (typeof v === 'string' && MADE_APPROVALS.has(v) ? null : 'expected ask, made, or always')],
  ['fileApproval', (v) => (typeof v === 'string' && MADE_APPROVALS.has(v) ? null : 'expected ask, made, or always')],
  ['runApproval', (v) => (typeof v === 'string' && MACS_APPROVALS.has(v) ? null : 'expected ask, macs, or always')],
])

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function readRawSettings(dataDir: string): Record<string, unknown> {
  if (!dataDir) return {}
  const file = join(dataDir, 'settings.json')
  if (!existsSync(file)) return {}
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return isPlainObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function resolveSettings(raw: Record<string, unknown>): Settings {
  const out: Settings = {...DEFAULT_SETTINGS, roots: DEFAULT_SETTINGS.roots}
  const mutable = out as Record<string, unknown>
  for (const [key, validate] of VALIDATORS) {
    if (!Object.hasOwn(raw, key)) continue
    const val = raw[key]
    if (validate(val) !== null) continue
    mutable[key] = Array.isArray(val) ? [...val] : val
  }
  return out
}

export function readSettings(dataDir: string): Settings {
  return resolveSettings(readRawSettings(dataDir))
}

export type WriteSettingsResult =
  | {ok: true; settings: Settings; restart: boolean}
  | {ok: false; error: string; key?: string; forbidden?: boolean}

export function writeSettings(dataDir: string, patch: unknown, local = false): WriteSettingsResult {
  if (!dataDir) return {ok: false, error: 'missing data directory'}
  if (!isPlainObject(patch)) return {ok: false, error: 'expected a JSON object'}

  let restart = false
  const updates: [keyof Settings, unknown][] = []

  for (const [key, value] of Object.entries(patch)) {
    const k = key as keyof Settings
    const validate = VALIDATORS.get(k)
    if (!validate) return {ok: false, error: 'setting is not allowed', key}
    if (!local && DESKTOP_ONLY_KEYS.has(k)) {
      return {ok: false, error: DESKTOP_ONLY_ERROR, key, forbidden: true}
    }
    const err = validate(value)
    if (err !== null) return {ok: false, error: err, key}
    if (RESTART_KEYS.has(k)) restart = true
    updates.push([k, Array.isArray(value) ? [...value] : value])
  }

  const existing = readRawSettings(dataDir)
  const merged: Record<string, unknown> = {}
  const entries = new Map<string, unknown>()
  for (const [k, v] of Object.entries(existing)) entries.set(k, v)
  for (const [k, v] of updates) entries.set(k, v)
  for (const k of [...entries.keys()].sort()) {
    Object.defineProperty(merged, k, {value: entries.get(k), enumerable: true, writable: true, configurable: true})
  }

  mkdirSync(dataDir, {recursive: true, mode: 0o700})
  const target = join(dataDir, 'settings.json')
  const tmp = join(dataDir, `.settings.json.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    writeFileSync(tmp, JSON.stringify(merged, null, 2) + '\n', {mode: 0o600})
    chmodSync(tmp, 0o600)
    renameSync(tmp, target)
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {}
    throw err
  }

  return {ok: true, settings: resolveSettings(merged), restart}
}

export type PeerAddress =
  | string
  | {address: string}
  | {requestIP(req: Request): {address: string} | null}
  | null
  | undefined

/** True only when the request comes directly from loopback without proxy headers. */
export function isLocalRequest(req: Request, peer: PeerAddress): boolean {
  let addr = ''
  if (typeof peer === 'string') addr = peer
  else if (peer && 'requestIP' in peer) addr = peer.requestIP(req)?.address ?? ''
  else if (peer && 'address' in peer) addr = peer.address ?? ''
  if (!LOOPBACK_IPS.has(addr)) return false

  const host = (req.headers.get('host') ?? '').trim().toLowerCase()
  if (!LOOPBACK_HOST_RE.test(host)) return false

  if (
    req.headers.has('x-forwarded-for') ||
    req.headers.has('forwarded') ||
    req.headers.has('tailscale-user-login') ||
    req.headers.has('x-forwarded-host')
  ) {
    return false
  }
  return true
}
