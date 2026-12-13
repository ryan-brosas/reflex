// ADR 0004 security and allowlist laws:
//   1. isLocalRequest loopback + proxy-header guard and 403 refusal for desktopOnly settings/actions
//   2. settings-store allowlist, desktopOnly guard, and unknown-key preservation
//   3. action-queue allowlist/arg/desktopOnly/ID-traversal guard and data-files allowlist/symlink/size guard
// Each rule and decision is proven with gdp-wired, its broken variants refused,
// and held to the real implementations in settings-store.ts, action-queue.ts, and data-files.ts.

import {mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {bool, fun, no, oneOf, rule, when, type Bool} from 'gdp-wired'
import {ACTIONS, enqueueAction, readActionStatus, type ActionName} from '../src/action-queue.ts'
import {DATA_FILES, MAX_DATA_BYTES, readDataFile} from '../src/data-files.ts'
import {
  DESKTOP_ONLY_ERROR,
  DESKTOP_ONLY_KEYS,
  isLocalRequest,
  readSettings,
  writeSettings,
  type Settings,
} from '../src/settings-store.ts'
import type {Entry} from './kit.ts'
import {rand} from './kit.ts'

// ---------------------------------------------------------------------------
// Law 1: isLocalRequest loopback guard & desktopOnly 403 refusal
// ---------------------------------------------------------------------------

type LocalFault =
  | 'none'
  | 'ignore_xff'
  | 'ignore_forwarded'
  | 'ignore_tailscale'
  | 'ignore_xfh'
  | 'ignore_host'
  | 'allow_remote_desktop'

const localGuardFun = (fault: LocalFault = 'none') =>
  fun('local guard')
    .inputs({
      peerLoopback: bool,
      hostLoopback: bool,
      hasXff: bool,
      hasForwarded: bool,
      hasTailscale: bool,
      hasXfh: bool,
      desktopOnly: bool,
    })
    .returns((i) => {
      const xffOk = fault === 'ignore_xff' ? i.hasXff.or(i.hasXff.not()) : i.hasXff.not()
      const fwdOk = fault === 'ignore_forwarded' ? i.hasForwarded.or(i.hasForwarded.not()) : i.hasForwarded.not()
      const tsOk = fault === 'ignore_tailscale' ? i.hasTailscale.or(i.hasTailscale.not()) : i.hasTailscale.not()
      const xfhOk = fault === 'ignore_xfh' ? i.hasXfh.or(i.hasXfh.not()) : i.hasXfh.not()
      const hostOk = fault === 'ignore_host' ? i.hostLoopback.or(i.hostLoopback.not()) : i.hostLoopback
      const local = i.peerLoopback.and(hostOk).and(xffOk).and(fwdOk).and(tsOk).and(xfhOk)
      const forbidden = fault === 'allow_remote_desktop' ? i.desktopOnly.and(no) : i.desktopOnly.and(local.not())
      const allow = forbidden.not()
      return {local, allow, forbidden}
    })

const localGuard = localGuardFun()

const nonLoopbackPeerNotLocal = localGuard.law(
  'non_loopback_peer_never_local: non-loopback peer IP forces local = false',
  ({peerLoopback}) => [peerLoopback.not()],
  ({local}) => local.not(),
)
const nonLoopbackHostNotLocal = localGuard.law(
  'non_loopback_host_never_local: non-loopback Host forces local = false',
  ({hostLoopback}) => [hostLoopback.not()],
  ({local}) => local.not(),
)
const proxyHeadersNotLocal = localGuard.law(
  'proxy_headers_force_non_local: x-forwarded-for, forwarded, tailscale-user-login, or x-forwarded-host forces local = false',
  ({hasXff, hasForwarded, hasTailscale, hasXfh}) => [hasXff.or(hasForwarded).or(hasTailscale).or(hasXfh)],
  ({local}) => local.not(),
)
const desktopOnlyRefusedWhenRemote = localGuard.law(
  'desktop_only_refused_when_not_local: every desktopOnly setting or action is refused (403) when !local',
  ({peerLoopback, hostLoopback, hasXff, hasForwarded, hasTailscale, hasXfh, desktopOnly}) => [
    desktopOnly,
    peerLoopback.not().or(hostLoopback.not()).or(hasXff).or(hasForwarded).or(hasTailscale).or(hasXfh),
  ],
  ({local, allow, forbidden}) => local.not().and(allow.not()).and(forbidden),
)

const localGuardHeld = () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-law-local-'))
  try {
    return localGuard.compare(({peerLoopback, hostLoopback, hasXff, hasForwarded, hasTailscale, hasXfh, desktopOnly}) => {
      const headers = new Headers()
      headers.set('host', hostLoopback ? '127.0.0.1:47823' : 'omarchy.tail9.ts.net')
      if (hasXff) headers.set('x-forwarded-for', '100.64.0.5')
      if (hasForwarded) headers.set('forwarded', 'for=100.64.0.5')
      if (hasTailscale) headers.set('tailscale-user-login', 'user@example.com')
      if (hasXfh) headers.set('x-forwarded-host', 'omarchy.tail9.ts.net')
      const req = new Request('http://127.0.0.1:47823/api/settings', {headers})
      const local = isLocalRequest(req, peerLoopback ? '127.0.0.1' : '100.64.0.5')
      const sRes = writeSettings(dir, desktopOnly ? {remote: true} : {harness: 'pi'}, local)
      const aRes = enqueueAction(dir, {action: desktopOnly ? 'routeKeyRemove' : 'restart', ...(desktopOnly ? {args: ['openai']} : {})}, local)
      const sForbidden = !sRes.ok && sRes.forbidden === true
      const aForbidden = !aRes.ok && aRes.forbidden === true
      return {
        local,
        allow: sRes.ok && aRes.ok,
        forbidden: sForbidden && aForbidden,
      }
    })
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
}

const boolEq = (a: Bool, b: Bool) => a.implies(b).and(b.implies(a))

const DESKTOP_ACTION_SAMPLES: readonly [ActionName, string[]][] = [
  ['pair', []],
  ['rotateToken', []],
  ['tailscaleOn', []],
  ['tailscaleOff', []],
  ['openData', []],
  ['themesFolder', []],
  ['routeKeyRemove', ['openai']],
  ['routeKeyOpen', ['vercel']],
  ['pickFolder', []],
  ['hotkeyInstall', []],
]

function allDesktopOnlyRefusedHeld(): {checked: number; failure?: string} {
  const dir = mkdtempSync(join(tmpdir(), 'rx-law-desk-'))
  let checked = 0
  try {
    const reqVectors: Array<{label: string; host: string | null; extra: Record<string, string>; peer: string | null; wantLocal: boolean}> = [
      {label: 'ipv4 loopback', host: '127.0.0.1:47823', extra: {}, peer: '127.0.0.1', wantLocal: true},
      {label: 'ipv6 loopback', host: '[::1]:47823', extra: {}, peer: '::1', wantLocal: true},
      {label: 'v4-mapped loopback', host: 'localhost:47823', extra: {}, peer: '::ffff:127.0.0.1', wantLocal: true},
      {label: 'remote peer', host: '127.0.0.1:47823', extra: {}, peer: '100.64.0.2', wantLocal: false},
      {label: 'null peer', host: '127.0.0.1:47823', extra: {}, peer: null, wantLocal: false},
      {label: 'missing host', host: null, extra: {}, peer: '127.0.0.1', wantLocal: false},
      {label: 'tailnet host', host: 'omarchy.tail9.ts.net', extra: {}, peer: '127.0.0.1', wantLocal: false},
      {label: 'x-forwarded-for', host: '127.0.0.1:47823', extra: {'x-forwarded-for': '127.0.0.1'}, peer: '127.0.0.1', wantLocal: false},
      {label: 'forwarded', host: '127.0.0.1:47823', extra: {forwarded: 'for=127.0.0.1'}, peer: '127.0.0.1', wantLocal: false},
      {label: 'tailscale-user-login', host: '127.0.0.1:47823', extra: {'tailscale-user-login': 'me@ts'}, peer: '127.0.0.1', wantLocal: false},
      {label: 'x-forwarded-host', host: '127.0.0.1:47823', extra: {'x-forwarded-host': 'box.ts.net'}, peer: '127.0.0.1', wantLocal: false},
    ]

    for (const v of reqVectors) {
      const headers = new Headers(v.extra)
      if (v.host !== null) headers.set('host', v.host)
      const req = new Request('http://127.0.0.1:47823/api/action', {headers})
      const local = isLocalRequest(req, v.peer)
      checked++
      if (local !== v.wantLocal) return {checked, failure: `isLocalRequest(${v.label}) returned ${local}, expected ${v.wantLocal}`}

      for (const key of DESKTOP_ONLY_KEYS) {
        const val = key === 'remote' || key === 'remoteLAN' ? true : 'always'
        const res = writeSettings(dir, {[key]: val}, local)
        checked++
        if (local && !res.ok) return {checked, failure: `writeSettings(${key}, local=true) failed: ${res.error}`}
        if (!local && (res.ok || !res.forbidden || res.error !== DESKTOP_ONLY_ERROR)) {
          return {checked, failure: `writeSettings(${key}, local=false) was not 403-refused`}
        }
      }

      for (const [action, args] of DESKTOP_ACTION_SAMPLES) {
        const res = enqueueAction(dir, {action, args}, local)
        checked++
        if (local && !res.ok) return {checked, failure: `enqueueAction(${action}, local=true) failed: ${res.error}`}
        if (!local && (res.ok || !res.forbidden || res.error !== DESKTOP_ONLY_ERROR)) {
          return {checked, failure: `enqueueAction(${action}, local=false) was not 403-refused`}
        }
      }
    }

    // Verify our desktopOnly sample list covers every desktopOnly action in ACTIONS.
    const modelDesktopActions = Object.entries(ACTIONS)
      .filter(([, spec]) => spec.desktopOnly)
      .map(([name]) => name)
      .sort()
    const sampleNames = DESKTOP_ACTION_SAMPLES.map(([name]) => name).sort()
    if (JSON.stringify(modelDesktopActions) !== JSON.stringify(sampleNames)) {
      return {checked, failure: `desktopOnly actions mismatch: ${JSON.stringify(modelDesktopActions)} vs ${JSON.stringify(sampleNames)}`}
    }
    return {checked}
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
}

// ---------------------------------------------------------------------------
// Law 2: settings-store allowlist, desktopOnly & unknown-key preservation
// ---------------------------------------------------------------------------

type SettingsFault =
  | 'none'
  | 'accepts_unknown_key'
  | 'mutates_on_rejected'
  | 'allows_remote_desktop'
  | 'drops_unknown_on_merge'

const SETTINGS_OPS = ['regular', 'desktopOnly', 'unknown', 'badVal'] as const

const settingsStoreRule = (fault: SettingsFault = 'none') =>
  rule('settings store')
    .inputs({
      op: oneOf(...SETTINGS_OPS),
      local: bool,
      nextBit: bool,
    })
    .state({
      preservedUnknown: bool.from(true),
      storedRegular: bool.from(false),
      storedRemote: bool.from(false),
      lastOk: bool.from(true),
      lastForbidden: bool.from(false),
    })
    .flags(({op, local}) => {
      const isUnknown = op.is('unknown')
      const isDesktop = op.is('desktopOnly')
      const isBadVal = op.is('badVal')
      const forbidden = fault === 'allows_remote_desktop' ? isDesktop.and(no) : isDesktop.and(local.not())
      const allowUnknown = fault === 'accepts_unknown_key'
      const accepted = (allowUnknown ? isUnknown.or(isUnknown.not()) : isUnknown.not()).and(isBadVal.not()).and(forbidden.not())
      return {isUnknown, isDesktop, isBadVal, forbidden, accepted}
    })
    .step((s) => {
      const mutateRegular = s.op.is('regular').and(s.accepted).or(fault === 'mutates_on_rejected' ? s.isBadVal : no)
      const mutateRemote = s.op.is('desktopOnly').and(s.accepted)
      return {
        preservedUnknown:
          fault === 'drops_unknown_on_merge'
            ? when(s.accepted, no, s.preservedUnknown)
            : s.preservedUnknown,
        storedRegular: when(mutateRegular, s.nextBit, s.storedRegular),
        storedRemote: when(mutateRemote, s.nextBit, s.storedRemote),
        lastOk: s.accepted,
        lastForbidden: s.forbidden,
      }
    })

export const settingsStore = settingsStoreRule()

const unknownKeysRejected = settingsStore.stepLaw(
  'unknown_keys_rejected_without_mutation: unknown keys are rejected and mutate no stored state',
  (b, a) =>
    a.lastOk.not()
      .and(a.lastForbidden.not())
      .and(boolEq(a.storedRegular, b.storedRegular))
      .and(boolEq(a.storedRemote, b.storedRemote))
      .and(boolEq(a.preservedUnknown, b.preservedUnknown)),
  (b) => b.op.is('unknown'),
)

const badValuesRejected = settingsStore.stepLaw(
  'bad_values_rejected_without_mutation: invalid setting values are rejected without mutating stored settings',
  (b, a) =>
    a.lastOk.not()
      .and(boolEq(a.storedRegular, b.storedRegular))
      .and(boolEq(a.storedRemote, b.storedRemote))
      .and(boolEq(a.preservedUnknown, b.preservedUnknown)),
  (b) => b.op.is('badVal'),
)

const remoteDesktopSettingRefused = settingsStore.stepLaw(
  'desktop_only_settings_require_local: desktopOnly keys are 403-refused when !local without mutating stored settings',
  (b, a) =>
    a.lastOk.not()
      .and(a.lastForbidden)
      .and(boolEq(a.storedRegular, b.storedRegular))
      .and(boolEq(a.storedRemote, b.storedRemote))
      .and(boolEq(a.preservedUnknown, b.preservedUnknown)),
  (b) => b.op.is('desktopOnly').and(b.local.not()),
)

const unknownKeysPreserved = settingsStore.law(
  'unknown_keys_preserved: existing unknown keys in settings.json survive every valid merge and every refused write',
  ({preservedUnknown}) => preservedUnknown,
)

function settingsStoreHeld(): {checked: number; failure?: string} {
  const dir = mkdtempSync(join(tmpdir(), 'rx-law-settings-'))
  const file = join(dir, 'settings.json')
  try {
    const it = settingsStore.compiled()
    const r = rand(404)
    let checked = 0
    for (let t = 0; t < 40; t++) {
      const initialUnknown = ['claude', 'pi[work]']
      writeFileSync(
        file,
        JSON.stringify({
          choices: initialUnknown,
          customMacKey: {nested: 42},
          startCore: false,
          remote: false,
        }),
      )
      const params = settingsStore.encodeParams({})
      let st = it.init(params)

      for (let step = 0; step < 12; step++) {
        const op = SETTINGS_OPS[r(SETTINGS_OPS.length)]!
        const local = r(2) === 0
        const nextBit = r(2) === 0
        st = it.step(params, st, settingsStore.encodeInput({op, local, nextBit}))
        const model = settingsStore.decode(st) as {
          preservedUnknown: boolean
          storedRegular: boolean
          storedRemote: boolean
          lastOk: boolean
          lastForbidden: boolean
        }

        let patch: Record<string, unknown>
        if (op === 'regular') patch = {startCore: nextBit}
        else if (op === 'desktopOnly') patch = {remote: nextBit}
        else if (op === 'unknown') patch = {token: 'secret-value', startCore: nextBit}
        else patch = {startCore: 'not-a-bool'}

        const res = writeSettings(dir, patch, local)
        const disk = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
        const resolved: Settings = readSettings(dir)
        const preserved =
          JSON.stringify(disk.choices) === JSON.stringify(initialUnknown) &&
          JSON.stringify(disk.customMacKey) === JSON.stringify({nested: 42})
        const realForbidden = !res.ok && res.forbidden === true

        checked++
        if (
          res.ok !== model.lastOk ||
          realForbidden !== model.lastForbidden ||
          preserved !== model.preservedUnknown ||
          resolved.startCore !== model.storedRegular ||
          resolved.remote !== model.storedRemote
        ) {
          return {
            checked,
            failure: `mismatch on op=${op} local=${local} nextBit=${nextBit}: model=${JSON.stringify(model)} realOk=${res.ok} realForbidden=${realForbidden} preserved=${preserved} startCore=${resolved.startCore} remote=${resolved.remote}`,
          }
        }
      }
    }
    return {checked}
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
}

// ---------------------------------------------------------------------------
// Law 3: action-queue + data-files traversal & allowlist
// ---------------------------------------------------------------------------

type ActionFault = 'none' | 'enqueues_remote_desktop' | 'enqueues_unknown' | 'enqueues_bad_args'
const ACTION_KINDS = ['regular', 'desktopOnly', 'unknown'] as const

const actionQueueRule = (fault: ActionFault = 'none') =>
  rule('action queue')
    .inputs({
      kind: oneOf(...ACTION_KINDS),
      argsValid: bool,
      local: bool,
    })
    .state({
      queued: 0,
      remoteDesktopQueued: 0,
      lastOk: bool.from(false),
      lastForbidden: bool.from(false),
    })
    .flags(({kind, argsValid, local}) => {
      const isUnknown = kind.is('unknown')
      const isDesktop = kind.is('desktopOnly')
      const forbidden = fault === 'enqueues_remote_desktop' ? isDesktop.and(no) : isDesktop.and(local.not())
      const kindOk = fault === 'enqueues_unknown' ? isUnknown.or(isUnknown.not()) : isUnknown.not()
      const argsOk = fault === 'enqueues_bad_args' ? argsValid.or(argsValid.not()) : argsValid
      const accepted = kindOk.and(forbidden.not()).and(argsOk)
      return {isUnknown, isDesktop, forbidden, accepted}
    })
    .step((s) => ({
      queued: when(s.accepted, s.queued.plus(1), s.queued),
      remoteDesktopQueued: when(
        s.accepted.and(s.isDesktop).and(s.local.not()),
        s.remoteDesktopQueued.plus(1),
        s.remoteDesktopQueued,
      ),
      lastOk: s.accepted,
      lastForbidden: s.forbidden,
    }))

export const actionQueue = actionQueueRule()

const desktopActionsNeverRemote = actionQueue.law(
  'desktop_only_actions_never_enqueue_remote: !local never enqueues a desktopOnly action',
  ({remoteDesktopQueued}) => remoteDesktopQueued.eq(0),
)
const unknownActionsRejected = actionQueue.stepLaw(
  'unknown_actions_rejected: unknown action names never enqueue',
  (b, a) => a.lastOk.not().and(a.queued.eq(b.queued)),
  (b) => b.kind.is('unknown'),
)
const badActionArgsRejected = actionQueue.stepLaw(
  'invalid_action_args_rejected: invalid args never enqueue',
  (b, a) => a.lastOk.not().and(a.queued.eq(b.queued)),
  (b) => b.argsValid.not(),
)
const remoteDesktopForbidden = actionQueue.stepLaw(
  'remote_desktop_action_forbidden: !local desktopOnly action returns forbidden=true without enqueueing',
  (b, a) => a.lastOk.not().and(a.lastForbidden).and(a.queued.eq(b.queued)),
  (b) => b.kind.is('desktopOnly').and(b.local.not()),
)

function actionQueueHeld(): {checked: number; failure?: string} {
  const dir = mkdtempSync(join(tmpdir(), 'rx-law-action-'))
  try {
    const it = actionQueue.compiled()
    const r = rand(405)
    let checked = 0
    const deskSamples: [ActionName, string[], string[]][] = [
      ['routeKeyRemove', ['openai'], ['anthropic']],
      ['routeKeyOpen', ['gemini'], []],
      ['pickFolder', [], ['/tmp']],
      ['hotkeyInstall', [], ['super+r']],
      ['rotateToken', [], ['extra']],
    ]
    for (let t = 0; t < 40; t++) {
      rmSync(join(dir, 'actions'), {recursive: true, force: true})
      const params = actionQueue.encodeParams({})
      let st = it.init(params)
      for (let step = 0; step < 12; step++) {
        const kind = ACTION_KINDS[r(ACTION_KINDS.length)]!
        const argsValid = r(2) === 0
        const local = r(2) === 0
        st = it.step(params, st, actionQueue.encodeInput({kind, argsValid, local}))
        const model = actionQueue.decode(st) as {
          queued: number
          remoteDesktopQueued: number
          lastOk: boolean
          lastForbidden: boolean
        }

        let payload: unknown
        if (kind === 'regular') {
          payload = {action: 'update', args: argsValid ? ['reflex'] : ['bash']}
        } else if (kind === 'desktopOnly') {
          const [name, goodArgs, badArgs] = deskSamples[r(deskSamples.length)]!
          payload = {action: name, args: argsValid ? goodArgs : badArgs}
        } else {
          payload = {action: 'shell', args: argsValid ? [] : ['id']}
        }

        const res = enqueueAction(dir, payload, local)
        const qDir = join(dir, 'actions', 'queue')
        let diskCount = 0
        try {
          diskCount = readdirSync(qDir).length
        } catch {}
        const realForbidden = !res.ok && res.forbidden === true

        checked++
        if (res.ok !== model.lastOk || realForbidden !== model.lastForbidden || diskCount !== model.queued) {
          return {
            checked,
            failure: `mismatch on kind=${kind} argsValid=${argsValid} local=${local}: model=${JSON.stringify(model)} res=${JSON.stringify(res)} diskCount=${diskCount}`,
          }
        }
      }
    }
    return {checked}
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
}

type ActionReadFault = 'none' | 'accepts_traversal_id' | 'exposes_symlink_done'
const actionReadFun = (fault: ActionReadFault = 'none') =>
  fun('action status read')
    .inputs({validHex16: bool, isRegularFile: bool})
    .returns((i) => ({
      reject400: fault === 'accepts_traversal_id' ? i.validHex16.and(no) : i.validHex16.not(),
      returnsDoneData:
        (fault === 'accepts_traversal_id' ? i.validHex16.or(i.validHex16.not()) : i.validHex16).and(
          fault === 'exposes_symlink_done' ? i.isRegularFile.or(i.isRegularFile.not()) : i.isRegularFile,
        ),
    }))

const actionRead = actionReadFun()
const invalidActionIdRejected = actionRead.law(
  'invalid_action_id_rejected_400: non-16-hex or traversal IDs return 400 and never return done data',
  ({validHex16}) => [validHex16.not()],
  ({reject400, returnsDoneData}) => reject400.and(returnsDoneData.not()),
)
const symlinkDoneRefused = actionRead.law(
  'non_regular_action_result_never_exposed: symlinks or directories in actions/done never expose target data',
  ({isRegularFile}) => [isRegularFile.not()],
  ({returnsDoneData}) => returnsDoneData.not(),
)

const actionReadHeld = () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-law-actread-'))
  try {
    const dDir = join(dir, 'actions', 'done')
    mkdirSync(dDir, {recursive: true})
    const secretFile = join(dir, 'secret.json')
    writeFileSync(secretFile, JSON.stringify({ok: true, text: 'TOP_SECRET'}))
    writeFileSync(join(dDir, '0123456789abcdef.json'), JSON.stringify({ok: true, text: 'DONE'}))
    symlinkSync(secretFile, join(dDir, 'fedcba9876543210.json'))

    return actionRead.compare(({validHex16, isRegularFile}) => {
      const id = !validHex16 ? '../secret' : isRegularFile ? '0123456789abcdef' : 'fedcba9876543210'
      const res = readActionStatus(dir, id)
      const reject400 = !res.ok && res.status === 400
      const returnsDoneData = res.ok && res.state === 'done' && (res.result as {ok?: boolean})?.ok === true
      return {reject400, returnsDoneData}
    })
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
}

type DataFault = 'none' | 'serves_non_allowlisted' | 'follows_symlink' | 'serves_oversize'
const dataFileFun = (fault: DataFault = 'none') =>
  fun('data file read')
    .inputs({allowlisted: bool, isRegularFile: bool, withinLimit: bool})
    .returns((i) => {
      const allowOk = fault === 'serves_non_allowlisted' ? i.allowlisted.or(i.allowlisted.not()) : i.allowlisted
      const regOk = fault === 'follows_symlink' ? i.isRegularFile.or(i.isRegularFile.not()) : i.isRegularFile
      const sizeOk = fault === 'serves_oversize' ? i.withinLimit.or(i.withinLimit.not()) : i.withinLimit
      return {
        allow: allowOk.and(regOk).and(sizeOk),
        status404: allowOk.not().or(regOk.not()),
        status413: allowOk.and(regOk).and(sizeOk.not()),
      }
    })

const dataFile = dataFileFun()
const nonAllowlisted404 = dataFile.law(
  'non_allowlisted_data_file_404: non-allowlisted or traversal names always return 404',
  ({allowlisted}) => [allowlisted.not()],
  ({allow, status404}) => allow.not().and(status404),
)
const nonRegularData404 = dataFile.law(
  'non_regular_data_file_404: missing files, symlinks, and directories always return 404',
  ({isRegularFile}) => [isRegularFile.not()],
  ({allow, status404}) => allow.not().and(status404),
)
const oversizeData413 = dataFile.law(
  'oversize_data_file_413: allowlisted regular files over MAX_DATA_BYTES return 413',
  ({allowlisted, isRegularFile, withinLimit}) => [allowlisted, isRegularFile, withinLimit.not()],
  ({allow, status413}) => allow.not().and(status413),
)

const dataFileHeld = () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-law-data-'))
  try {
    writeFileSync(join(dir, 'settings.json'), '{"secret":1}')
    symlinkSync(join(dir, 'settings.json'), join(dir, 'profile-usage.json'))

    return dataFile.compare(({allowlisted, isRegularFile, withinLimit}) => {
      let name: string
      if (!allowlisted) {
        name = withinLimit ? '../settings.json' : 'setup.json'
      } else if (!isRegularFile) {
        if (withinLimit) {
          name = 'profile-usage.json' // symlink -> 404
        } else {
          rmSync(join(dir, 'machines.json'), {force: true})
          name = 'machines.json' // missing -> 404
        }
      } else {
        name = 'machines.json'
        writeFileSync(join(dir, 'machines.json'), withinLimit ? '{"rows":[]}' : 'x'.repeat(MAX_DATA_BYTES + 1))
      }
      const res = readDataFile(dir, name)
      return {
        allow: res.ok,
        status404: !res.ok && res.status === 404,
        status413: !res.ok && res.status === 413,
      }
    })
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
}

function traversalAndAllowlistStringsHeld(): {checked: number; failure?: string} {
  const dir = mkdtempSync(join(tmpdir(), 'rx-law-trav-'))
  let checked = 0
  try {
    writeFileSync(join(dir, 'settings.json'), '{"secret":1}')
    writeFileSync(join(dir, 'reflexd.env'), 'REFLEX_TOKEN=fake')
    writeFileSync(join(dir, 'setup.json'), '{"harness":"pi"}')
    for (const badId of ['', '..', '../settings', '../../etc/passwd', '0123456789abcdef/../x', 'ABCDEF0123456789', '0123456789abcde', '0123456789abcdef\0']) {
      const res = readActionStatus(dir, badId)
      checked++
      if (res.ok || res.status !== 400) return {checked, failure: `readActionStatus(${JSON.stringify(badId)}) returned ${JSON.stringify(res)}`}
    }
    for (const badName of ['', 'settings.json', 'reflexd.env', 'setup.json', '../settings.json', '..%2fsettings.json', 'machines.json/', '/machines.json', 'machines.json\0', 'Machines.json']) {
      const res = readDataFile(dir, badName)
      checked++
      if (res.ok || res.status !== 404) return {checked, failure: `readDataFile(${JSON.stringify(badName)}) returned ${JSON.stringify(res)}`}
    }
    const sortedAllowlist = [...DATA_FILES].sort()
    checked++
    if (JSON.stringify(sortedAllowlist) !== JSON.stringify(['machines.json', 'profile-usage.json'])) {
      return {checked, failure: `unexpected DATA_FILES: ${JSON.stringify(sortedAllowlist)}`}
    }
    return {checked}
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
}

export const entries: Entry[] = [
  {
    area: 'ADR 0004: loopback & desktopOnly guard',
    decisions: [nonLoopbackPeerNotLocal, nonLoopbackHostNotLocal, proxyHeadersNotLocal, desktopOnlyRefusedWhenRemote],
    broken: [
      {
        what: 'ignoring x-forwarded-for proxy header in isLocalRequest',
        decision: localGuardFun('ignore_xff').law('proxy_headers_force_non_local', ({hasXff}) => [hasXff], ({local}) => local.not()),
      },
      {
        what: 'ignoring forwarded proxy header in isLocalRequest',
        decision: localGuardFun('ignore_forwarded').law('proxy_headers_force_non_local', ({hasForwarded}) => [hasForwarded], ({local}) => local.not()),
      },
      {
        what: 'ignoring tailscale-user-login header in isLocalRequest',
        decision: localGuardFun('ignore_tailscale').law('proxy_headers_force_non_local', ({hasTailscale}) => [hasTailscale], ({local}) => local.not()),
      },
      {
        what: 'ignoring x-forwarded-host header in isLocalRequest',
        decision: localGuardFun('ignore_xfh').law('proxy_headers_force_non_local', ({hasXfh}) => [hasXfh], ({local}) => local.not()),
      },
      {
        what: 'ignoring non-loopback Host header in isLocalRequest',
        decision: localGuardFun('ignore_host').law('non_loopback_host_never_local', ({hostLoopback}) => [hostLoopback.not()], ({local}) => local.not()),
      },
      {
        what: 'allowing desktopOnly settings or actions when !local',
        decision: localGuardFun('allow_remote_desktop').law('desktop_only_refused_when_not_local', ({peerLoopback, desktopOnly}) => [desktopOnly, peerLoopback.not()], ({forbidden}) => forbidden),
      },
    ],
    held: [
      {against: 'isLocalRequest + writeSettings + enqueueAction (exhaustive)', run: localGuardHeld, exhaustive: true},
      {against: 'all 5 DESKTOP_ONLY_KEYS and all 10 desktopOnly actions across proxy/loopback vectors', run: allDesktopOnlyRefusedHeld},
    ],
  },
  {
    area: 'ADR 0004: settings-store allowlist & preservation',
    rule: settingsStore,
    laws: [unknownKeysPreserved],
    steps: [unknownKeysRejected, badValuesRejected, remoteDesktopSettingRefused],
    broken: [
      {
        what: 'accepting an unknown key (such as a secret or token)',
        rule: settingsStoreRule('accepts_unknown_key'),
        steps: [
          settingsStoreRule('accepts_unknown_key').stepLaw(
            'unknown_keys_rejected_without_mutation',
            (b, a) => a.lastOk.not().and(boolEq(a.storedRegular, b.storedRegular)),
            (b) => b.op.is('unknown'),
          ),
        ],
      },
      {
        what: 'mutating stored settings on a rejected bad-value write',
        rule: settingsStoreRule('mutates_on_rejected'),
        steps: [
          settingsStoreRule('mutates_on_rejected').stepLaw(
            'bad_values_rejected_without_mutation',
            (b, a) => a.lastOk.not().and(boolEq(a.storedRegular, b.storedRegular)),
            (b) => b.op.is('badVal'),
          ),
        ],
      },
      {
        what: 'allowing desktopOnly setting writes when !local',
        rule: settingsStoreRule('allows_remote_desktop'),
        steps: [
          settingsStoreRule('allows_remote_desktop').stepLaw(
            'desktop_only_settings_require_local',
            (_b, a) => a.lastOk.not().and(a.lastForbidden),
            (b) => b.op.is('desktopOnly').and(b.local.not()),
          ),
        ],
      },
      {
        what: 'dropping existing unknown keys (such as Mac choices) during valid merge',
        rule: settingsStoreRule('drops_unknown_on_merge'),
        laws: [settingsStoreRule('drops_unknown_on_merge').law('unknown_keys_preserved', ({preservedUnknown}) => preservedUnknown)],
      },
    ],
    held: [{against: 'writeSettings + readSettings + raw settings.json (rule beside real code)', run: settingsStoreHeld}],
  },
  {
    area: 'ADR 0004: action-queue & data-files allowlist & traversal',
    rule: actionQueue,
    laws: [desktopActionsNeverRemote],
    steps: [unknownActionsRejected, badActionArgsRejected, remoteDesktopForbidden],
    broken: [
      {
        what: 'enqueueing a desktopOnly action when !local',
        rule: actionQueueRule('enqueues_remote_desktop'),
        laws: [actionQueueRule('enqueues_remote_desktop').law('desktop_only_actions_never_enqueue_remote', ({remoteDesktopQueued}) => remoteDesktopQueued.eq(0))],
      },
      {
        what: 'enqueueing an unknown action name',
        rule: actionQueueRule('enqueues_unknown'),
        steps: [
          actionQueueRule('enqueues_unknown').stepLaw(
            'unknown_actions_rejected',
            (b, a) => a.lastOk.not().and(a.queued.eq(b.queued)),
            (b) => b.kind.is('unknown'),
          ),
        ],
      },
      {
        what: 'enqueueing an action with invalid args',
        rule: actionQueueRule('enqueues_bad_args'),
        steps: [
          actionQueueRule('enqueues_bad_args').stepLaw(
            'invalid_action_args_rejected',
            (b, a) => a.lastOk.not().and(a.queued.eq(b.queued)),
            (b) => b.argsValid.not(),
          ),
        ],
      },
    ],
    held: [{against: 'enqueueAction + actions/queue disk state (rule beside real code)', run: actionQueueHeld}],
  },
  {
    area: 'ADR 0004: action-queue & data-files allowlist & traversal',
    decisions: [invalidActionIdRejected, symlinkDoneRefused, nonAllowlisted404, nonRegularData404, oversizeData413],
    broken: [
      {
        what: 'accepting a traversal action ID in readActionStatus',
        decision: actionReadFun('accepts_traversal_id').law('invalid_action_id_rejected_400', ({validHex16}) => [validHex16.not()], ({reject400}) => reject400),
      },
      {
        what: 'reading a symlinked result file in actions/done',
        decision: actionReadFun('exposes_symlink_done').law('non_regular_action_result_never_exposed', ({isRegularFile}) => [isRegularFile.not()], ({returnsDoneData}) => returnsDoneData.not()),
      },
      {
        what: 'serving a non-allowlisted file from /api/data',
        decision: dataFileFun('serves_non_allowlisted').law('non_allowlisted_data_file_404', ({allowlisted}) => [allowlisted.not()], ({allow, status404}) => allow.not().and(status404)),
      },
      {
        what: 'following a symlink in readDataFile',
        decision: dataFileFun('follows_symlink').law('non_regular_data_file_404', ({isRegularFile}) => [isRegularFile.not()], ({allow, status404}) => allow.not().and(status404)),
      },
      {
        what: 'serving an oversize data file without 413',
        decision: dataFileFun('serves_oversize').law('oversize_data_file_413', ({allowlisted, isRegularFile, withinLimit}) => [allowlisted, isRegularFile, withinLimit.not()], ({allow, status413}) => allow.not().and(status413)),
      },
    ],
    held: [
      {against: 'readActionStatus (exhaustive)', run: actionReadHeld, exhaustive: true},
      {against: 'readDataFile (exhaustive)', run: dataFileHeld, exhaustive: true},
      {against: 'traversal IDs, encoded separators, and DATA_FILES allowlist', run: traversalAndAllowlistStringsHeld},
    ],
  },
]
