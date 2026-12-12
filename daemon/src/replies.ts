// Agent session reply reader: reads an agent's last assistant reply as prose
// from its Claude, pi, or pi-fabric session file (locally or over hc on
// another machine), porting app/Sources/Reflex/Replies.swift.

import {closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync} from 'node:fs'
import {join} from 'node:path'
import * as Hc from './hc.ts'
import * as Js from './js.ts'
import type {J, Res} from './js.ts'
import * as Term from './term.ts'

export const REPLY_KINDS: ReadonlySet<string> = new Set(['claude', 'pi', 'pi-fabric'])
export const TAIL_BYTES = 512 * 1024

export type ReplyAgent = {
  pane: string
  kind: string
  session: string
  cwd: string
  profile: string
  machine: string
}

export type ReplyGot = {
  path: string
  modified: string | null
  reply: string | null
}

export type ReplyResponse = {
  ok: true
  path?: string
  modified?: string
  reply?: string
}

export type HcCallFn = (sock: string, method: string, params: string, timeoutMs: number) => Promise<Res<J>>

export type ReadReplyOpts = {
  home?: string
  coreSock?: string
  alone?: boolean
  hcCall?: HcCallFn
}

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,256}$/
const PROFILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/
const MACHINE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const SINCE_RE = /^\d{1,20}$/

export const FIND_SCRIPT = [
  'kind=$1 id=$2 needle=$4 known=$5 since=$6 profile=${8:-}',
  'if [ -n "$profile" ]; then',
  '  dir="$HOME/.reflex/profiles/$kind/$profile/$kind/sessions/$7"',
  'else',
  '  dir="$HOME/.pi/agent/sessions/$7"',
  'fi',
  'f=',
  '[ -n "$known" ] && [ -f "$known" ] && f=$known',
  'case "$id" in /*) [ -z "$f" ] && [ -f "$id" ] && f=$id ;; esac',
  'if [ -z "$f" ] && [ -n "$id" ]; then',
  '  if [ "$kind" = claude ]; then',
  '    if [ -n "$profile" ]; then',
  '      set -- "$HOME/.reflex/profiles/claude/$profile/claude/projects"/*/"$id".jsonl',
  '      [ -f "$1" ] && f=$1',
  '    fi',
  '    if [ -z "$f" ]; then',
  '      set -- "$HOME"/.claude/projects/*/"$id".jsonl "$HOME"/.reflex/profiles/claude/*/claude/projects/*/"$id".jsonl',
  '      for cand in "$@"; do [ -f "$cand" ] && { f=$cand; break; }; done',
  '    fi',
  '  else',
  '    if [ -n "$profile" ]; then',
  '      set -- "$HOME/.reflex/profiles/$kind/$profile/$kind/sessions"/*/*_"$id".jsonl',
  '      [ -f "$1" ] && f=$1',
  '    fi',
  '    if [ -z "$f" ]; then',
  '      set -- "$HOME"/.pi/agent/sessions/*/*_"$id".jsonl "$HOME"/.reflex/profiles/"$kind"/*/"$kind"/sessions/*/*_"$id".jsonl',
  '      for cand in "$@"; do [ -f "$cand" ] && { f=$cand; break; }; done',
  '    fi',
  '  fi',
  'fi',
  'if [ -z "$f" ] && [ -z "$id" ] && { [ "$kind" = pi ] || [ "$kind" = pi-fabric ]; } && [ -d "$dir" ]; then',
  '  f=$(ls -t "$dir" | grep \'\\.jsonl$\' | head -20 | while IFS= read -r n; do',
  '    if [ -z "$needle" ] || grep -qF -- "$needle" "$dir/$n"; then echo "$dir/$n"; break; fi',
  '  done)',
  'fi',
  '[ -n "$f" ] || exit 1',
  '# -c before -f because GNU stat -f %m exits 1 but still prints, so the',
  '# Mac order would read a mtime from its output on a Linux remote',
  'm=$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f")',
  '[ -n "$m" ] || exit 1',
  'printf \'%s\\n\' "$f"',
  'if [ "$m" = "$since" ]; then echo same; exit 0; fi',
  'printf \'%s\\n\' "$m"',
  'tail -c 524288 "$f"',
].join('\n')

function isSafeAbsPath(p: string): boolean {
  return p.startsWith('/') && p.length <= 4096 && !CONTROL_CHAR_RE.test(p) && !p.split('/').includes('..')
}

function isSafeSessionId(id: string): boolean {
  return id !== '.' && id !== '..' && SESSION_ID_RE.test(id)
}

function safeProfile(p: string): string {
  return p && !p.includes('..') && PROFILE_RE.test(p) ? p : ''
}

function safeSince(s: string): string {
  return SINCE_RE.test(s) ? s : ''
}

function isRegularFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

export function piFolder(cwd: string): string {
  let p = cwd
  if (p.startsWith('/') || p.startsWith('\\')) p = p.slice(1)
  return '--' + p.replace(/[/\\:]/g, '-') + '--'
}

export function extractText(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  const parts: string[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if ((rec.type === 'text' || rec.type === 'input_text') && typeof rec.text === 'string') {
      parts.push(rec.text)
    }
  }
  return parts.join(' ')
}

export function realPrompt(s: string | null): string | null {
  if (s === null) return null
  let t = s.trim()
  if (!t) return null
  while (t.startsWith('>')) t = t.slice(1).trim()
  if (!t) return null
  if (t.startsWith('<') || t.startsWith('This session is being continued') || t.startsWith('Caveat:')) return null
  return Array.from(t).slice(0, 300).join('')
}

export function plain(md: string): string {
  const out: string[] = []
  let para = ''
  let code = false
  const flush = () => {
    if (para) out.push(para)
    para = ''
  }
  for (const raw of md.split(/\r\n|\n|\r/)) {
    let t = raw.replace(/^[ \t]+|[ \t]+$/g, '')
    if (t.startsWith('```')) {
      code = !code
      flush()
      continue
    }
    if (code) continue
    if (!t || t.startsWith('|') || /^[-*_=]+$/.test(t)) {
      flush()
      continue
    }
    while (t.startsWith('#') || t.startsWith('>')) {
      t = t.slice(1).replace(/^[ \t]+|[ \t]+$/g, '')
    }
    if (!t) {
      flush()
      continue
    }
    for (const mark of ['**', '__', '`']) {
      t = t.split(mark).join('')
    }
    t = t.replace(/^[ \t]+|[ \t]+$/g, '')
    if (!t) {
      flush()
      continue
    }
    const bullet = t.startsWith('- ') || t.startsWith('* ')
    if (bullet || (/^\d/.test(t) && t.includes('. ') && t.slice(0, 4).includes('.'))) {
      flush()
      para = bullet ? '• ' + t.slice(2) : t
      continue
    }
    para += para ? ' ' + t : t
  }
  flush()
  return Array.from(out.join('\n')).slice(0, 1200).join('')
}

export function lastReply(data: Buffer | string, partial: boolean): string | null {
  let buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  if (partial) {
    const nl = buf.indexOf(0x0a)
    if (nl < 0) return null
    buf = buf.subarray(nl + 1)
  }
  const lines = buf.toString('utf8').split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i]?.trim()
    if (!raw) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const row = parsed as Record<string, unknown>
    if (row.isSidechain === true) continue
    const type = row.type
    if (type !== 'assistant' && type !== 'user' && type !== 'message') continue
    const msg = row.message
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) continue
    const m = msg as Record<string, unknown>
    const role = m.role
    if (role === 'user') {
      if (row.isMeta !== true && realPrompt(extractText(m.content)) !== null) return null
      continue
    }
    if (role !== 'assistant') continue
    const t = extractText(m.content)?.trim() ?? ''
    if (!t) continue
    return plain(t)
  }
  return null
}

export function locate(home: string, kind: string, id: string, profile = ''): string | null {
  if (!home || !REPLY_KINDS.has(kind) || !isSafeSessionId(id)) return null
  const prof = safeProfile(profile)
  const sub = kind === 'claude' ? 'projects' : 'sessions'
  const roots: string[] = []
  if (prof) roots.push(join(home, '.reflex', 'profiles', kind, prof, kind, sub))
  roots.push(kind === 'claude' ? join(home, '.claude', 'projects') : join(home, '.pi', 'agent', 'sessions'))
  const profilesBase = join(home, '.reflex', 'profiles', kind)
  try {
    for (const name of readdirSync(profilesBase).sort()) {
      if (!name || name === prof || name.startsWith('.') || !PROFILE_RE.test(name)) continue
      roots.push(join(profilesBase, name, kind, sub))
    }
  } catch {}
  for (const root of roots) {
    let dirs: string[]
    try {
      dirs = readdirSync(root)
    } catch {
      continue
    }
    for (const d of dirs) {
      if (!d || d === '.' || d === '..') continue
      const dir = join(root, d)
      if (kind === 'claude') {
        const p = join(dir, `${id}.jsonl`)
        if (isRegularFile(p)) return p
      } else {
        let names: string[]
        try {
          names = readdirSync(dir)
        } catch {
          continue
        }
        const suffix = `_${id}.jsonl`
        const match = names.find((n) => n.endsWith(suffix) && isRegularFile(join(dir, n)))
        if (match) return join(dir, match)
      }
    }
  }
  return null
}

export function piFile(home: string, kind: string, cwd: string, needle: string, profile = ''): string | null {
  if (!home || !cwd || CONTROL_CHAR_RE.test(cwd) || (kind !== 'pi' && kind !== 'pi-fabric')) return null
  const prof = safeProfile(profile)
  const base = prof ? join(home, '.reflex', 'profiles', kind, prof, kind, 'sessions') : join(home, '.pi', 'agent', 'sessions')
  const dir = join(base, piFolder(cwd))
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return null
  }
  const files: {path: string; mtimeMs: number}[] = []
  for (const name of entries) {
    if (!name.endsWith('.jsonl')) continue
    const path = join(dir, name)
    try {
      const st = statSync(path)
      if (st.isFile()) files.push({path, mtimeMs: st.mtimeMs})
    } catch {}
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const newest = files.slice(0, 20)
  if (newest.length === 0) return null
  if (!needle) return newest[0]!.path
  const needleBuf = Buffer.from(needle, 'utf8')
  for (const f of newest) {
    try {
      if (readFileSync(f.path).includes(needleBuf)) return f.path
    } catch {}
  }
  return null
}

async function resolvePiNeedle(
  agent: ReplyAgent,
  opts: {coreSock: string; alone: boolean; hcCall: HcCallFn; hasCustomHc: boolean},
): Promise<string | null> {
  if ((agent.kind !== 'pi' && agent.kind !== 'pi-fabric') || agent.session || !agent.cwd || !Term.core(agent.pane)) {
    return null
  }
  let msg = ''
  if (opts.coreSock || opts.hasCustomHc) {
    try {
      const res = await opts.hcCall(opts.coreSock, 'terminal.get', Js.obj([Js.kv('terminal', Js.str(agent.pane))]), 3000)
      if (res.ok) {
        const node = Js.path(['status', 'msg'], res.v)
        if (node?.t === 'str') msg = node.v
      }
    } catch {}
  }
  if (!msg) return opts.alone ? '' : null
  return '"name":' + JSON.stringify(msg)
}

function readLocalFile(filePath: string, since: string): ReplyGot | null {
  let mtimeMs: number
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return null
    mtimeMs = st.mtimeMs
  } catch {
    return null
  }
  const modified = String(Math.floor(mtimeMs / 1000))
  if (since && modified === since) return {path: filePath, modified: null, reply: null}
  let fd = -1
  try {
    fd = openSync(filePath, 'r')
    const size = fstatSync(fd).size
    const from = Math.max(0, size - TAIL_BYTES)
    const len = size - from
    const buf = Buffer.allocUnsafe(len)
    let off = 0
    while (off < len) {
      const n = readSync(fd, buf, off, len - off, from + off)
      if (n <= 0) break
      off += n
    }
    return {path: filePath, modified, reply: lastReply(buf.subarray(0, off), from > 0)}
  } catch {
    return null
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd)
      } catch {}
    }
  }
}

const quoted = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'"

async function readThere(
  agent: ReplyAgent,
  known: string,
  since: string,
  opts: {coreSock: string; alone: boolean; hcCall: HcCallFn; hasCustomHc: boolean},
): Promise<ReplyGot | null> {
  if (!MACHINE_RE.test(agent.machine)) return null
  if (!opts.coreSock && !opts.hasCustomHc) return null
  if (agent.session && !(agent.session.startsWith('/') ? isSafeAbsPath(agent.session) : isSafeSessionId(agent.session))) {
    return null
  }
  const needle = agent.session ? '' : await resolvePiNeedle(agent, opts)
  if (needle === null) return null
  const prof = safeProfile(agent.profile)
  const args = [agent.kind, agent.session, agent.cwd, needle, known, since, piFolder(agent.cwd), prof].map(quoted).join(' ')
  const params = Js.obj([
    Js.kv('on', Js.str(agent.machine)),
    Js.kv('line', Js.str('sh -s ' + args)),
    Js.kv('input', Js.str(Buffer.from(FIND_SCRIPT, 'utf8').toString('base64'))),
    Js.kv('timeout', '20'),
  ])
  const res = await opts.hcCall(opts.coreSock, 'machine.exec', params, 25_000)
  if (!res.ok || Js.asU32(Js.get(res.v, 'code'), 1) !== 0) return null
  const outB64 = Js.textAt(res.v, 'stdout')
  if (!outB64) return null
  const data = Buffer.from(outB64, 'base64')
  const nl1 = data.indexOf(0x0a)
  if (nl1 < 0) return null
  const nl2 = data.indexOf(0x0a, nl1 + 1)
  const path = data.subarray(0, nl1).toString('utf8')
  const stamp = (nl2 < 0 ? data.subarray(nl1 + 1) : data.subarray(nl1 + 1, nl2)).toString('utf8')
  if (!isSafeAbsPath(path) || !stamp) return null
  if (stamp === 'same') return {path, modified: null, reply: null}
  if (!SINCE_RE.test(stamp)) return null
  const tail = nl2 < 0 ? Buffer.alloc(0) : data.subarray(nl2 + 1)
  return {path, modified: stamp, reply: lastReply(tail, true)}
}

export async function readReply(agent: ReplyAgent, known = '', since = '', opts: ReadReplyOpts = {}): Promise<ReplyGot | null> {
  if (!REPLY_KINDS.has(agent.kind)) return null
  const cleanSince = safeSince(since)
  const cleanKnown = isSafeAbsPath(known) ? known : ''
  const home = opts.home ?? process.env.HOME ?? ''
  const coreSock = opts.coreSock ?? ''
  const alone = opts.alone ?? true
  const hcCall = opts.hcCall ?? Hc.call
  const hasCustomHc = opts.hcCall !== undefined

  if (agent.machine) {
    return readThere(agent, cleanKnown, cleanSince, {coreSock, alone, hcCall, hasCustomHc})
  }
  let filePath: string | null = null
  if (cleanKnown && isRegularFile(cleanKnown)) {
    filePath = cleanKnown
  } else if (agent.session.startsWith('/') && isSafeAbsPath(agent.session) && isRegularFile(agent.session)) {
    filePath = agent.session
  } else if (agent.session) {
    filePath = locate(home, agent.kind, agent.session, agent.profile)
  } else {
    const needle = await resolvePiNeedle(agent, {coreSock, alone, hcCall, hasCustomHc})
    if (needle !== null) filePath = piFile(home, agent.kind, agent.cwd, needle, agent.profile)
  }
  if (!filePath) return null
  return readLocalFile(filePath, cleanSince)
}

export function replyResponse(got: ReplyGot | null): ReplyResponse {
  if (!got) return {ok: true}
  if (got.modified === null) return {ok: true, path: got.path}
  return {ok: true, path: got.path, modified: got.modified, reply: got.reply ?? ''}
}
