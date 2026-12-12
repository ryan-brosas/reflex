.pragma library

// What reflexd's state means for the rail. Pure functions, no Qt, so
// tests/rail.test.mjs runs them under bun. Service.qml holds the state and
// calls these; BarWidget.qml only draws the result.

var MAX_BEADS = 12
var MAX_MESSAGE = 16 * 1024 * 1024
var DEFAULT_PORT = 47823

// Tone (app/Sources/Reflex/Design.swift): the theme here is all greys, so
// state colours are fixed. Idle and stopped use the bar's own foreground.
// route is the decision model's pick (the Ask bar's one accent).
var COLOURS = { working: "#5C8CFF", waiting: "#FFB021", done: "#40D187", machine: "#29B3C7", route: "#9E7AFF" }

// "t7", "t1b" here; "vps/t7" on another machine. Anything else is refused,
// so a pane id never reaches a command or a label unchecked. Each part
// starts with a letter or digit: "-x" would reach hc as an option.
// linux/bin/reflex-attach checks the same pattern again.
var PANE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}(\/[A-Za-z0-9][A-Za-z0-9._:-]{0,63})?$/

function validPane(pane) {
  return typeof pane === "string" && PANE.test(pane) && pane.indexOf("..") === -1
}

function machineOf(pane) {
  var i = String(pane).indexOf("/")
  return i < 0 ? "" : String(pane).slice(0, i)
}

// reflexd's status words (daemon/src/model.ts, hc's 7501 words) as marks.
// "unknown" is an agent that has not reported a state (a plain shell, or
// before its first report): idle, as the Mac's Rail.norm draws it. The
// empty "stopped" ring is only for a pane that has gone (Peek's header).
function markOf(status) {
  switch (status) {
  case "working": return "working"
  case "blocked": return "waiting"
  case "done":
  case "finished": return "done"
  default: return "idle"
  }
}

function colour(mark) {
  return COLOURS[mark] || ""
}

// At most max UTF-16 units, the last an ellipsis; never half an emoji.
function clip(text, max) {
  var s = text === undefined || text === null ? "" : String(text)
  if (s.length <= max) return s
  var end = max - 1
  var c = s.charCodeAt(end - 1)
  if (c >= 0xd800 && c <= 0xdbff) end--
  return s.slice(0, end) + "\u2026"
}

function folderOf(cwd) {
  var parts = String(cwd || "").split("/").filter(function (p) { return p !== "" })
  return parts.length ? parts[parts.length - 1] : ""
}

// hc numbers terminals with a base-36 counter (t2, t244, t24b, t29z, t2c6),
// so this is the order they started in.
function paneRank(pane) {
  var m = /(?:^|\/)t([0-9a-z]{1,10})$/.exec(pane)
  return m ? parseInt(m[1], 36) : Number.MAX_SAFE_INTEGER
}

function comparePanes(a, b) {
  var ma = machineOf(a)
  var mb = machineOf(b)
  if (ma !== mb) return ma === "" ? -1 : mb === "" ? 1 : ma < mb ? -1 : 1
  var d = paneRank(a) - paneRank(b)
  if (d !== 0) return d
  return a < b ? -1 : a > b ? 1 : 0
}

// Stable order: a pane keeps the place it first got; new ones go after it,
// this machine first, then by terminal number. A state change never moves a
// bead (seq changes with every status, so it can't be the key).
function order(previous, agents) {
  var list = Array.isArray(agents) ? agents : []
  // No prototype: a pane may be named "constructor" or "toString".
  var live = Object.create(null)
  for (var i = 0; i < list.length; i++) {
    if (list[i] && validPane(list[i].pane)) live[list[i].pane] = true
  }
  var kept = []
  var seen = Object.create(null)
  var prev = Array.isArray(previous) ? previous : []
  for (var j = 0; j < prev.length; j++) {
    if (live[prev[j]] && !seen[prev[j]]) {
      kept.push(prev[j])
      seen[prev[j]] = true
    }
  }
  var fresh = Object.keys(live).filter(function (p) { return !seen[p] })
  fresh.sort(comparePanes)
  return kept.concat(fresh)
}

// The rail as drawn. Over MAX_BEADS, idle, done and stopped beads fold into
// "+N"; working and waiting always show.
//
// held: the beads last drawn before reflexd went away ({beads, more}), kept
// by Service.qml for up to 15 s. While nothing live replaces them, they
// draw dimmed (stale) instead of the rail flashing empty: reflexd down, or
// back but listing no agents yet (it takes 3 to 8 s after a restart).
//
// starting: sessions started from the Ask bar with no agent yet
// (Ask.starting: {id, kind, folder, machine}), drawn first as working
// beads with no pane, starting: true, until their agent shows.
function view(state, ord, connected, held, starting) {
  var out = live(state, ord, connected, starting)
  if (out.beads.length > 0 || out.more > 0) return out
  if (!held || !Array.isArray(held.beads) || held.beads.length + (held.more || 0) === 0) return out
  return { beads: held.beads, more: held.more || 0, down: out.down, stale: true, inboxCount: out.inboxCount }
}

function live(state, ord, connected, starting) {
  var out = { beads: [], more: 0, down: !connected, stale: false, inboxCount: 0 }
  if (!connected || !state || !Array.isArray(state.agents)) return out

  var byPane = Object.create(null)
  for (var i = 0; i < state.agents.length; i++) {
    var a = state.agents[i]
    if (a && validPane(a.pane)) byPane[a.pane] = a
  }

  var asks = asksOf(state.inbox)
  var inbox = Array.isArray(state.inbox) ? state.inbox : []
  for (var k = 0; k < inbox.length; k++) {
    var it = inbox[k]
    if (it && (it.kind === "reply" || it.kind === "ready" || it.kind === "note")) out.inboxCount++
  }

  var all = []
  var starts = Array.isArray(starting) ? starting : []
  for (var s = 0; s < starts.length; s++) {
    if (!starts[s]) continue
    all.push({
      pane: "", key: "start:" + clip(starts[s].id, 24), starting: true,
      machine: clip(starts[s].machine, 64), kind: clip(starts[s].kind || "agent", 24), folder: clip(starts[s].folder, 48),
      mark: "working", askId: null, waitedMs: null
    })
  }
  var o = Array.isArray(ord) ? ord : []
  for (var j = 0; j < o.length; j++) {
    var ag = byPane[o[j]]
    if (!ag) continue
    var ask = asks[ag.pane]
    all.push({
      pane: ag.pane,
      machine: machineOf(ag.pane),
      kind: clip(ag.kind || "agent", 24),
      folder: clip(folderOf(ag.cwd), 48),
      mark: markOf(ag.status),
      askId: ask ? ask.id : null,
      // How long it has waited on you, by reflexd's clock (now and the ask's
      // at are both its milliseconds); the widget adds the time since.
      waitedMs: ask && typeof ask.at === "number" && typeof state.now === "number" ? Math.max(0, state.now - ask.at) : null
    })
  }

  if (all.length > MAX_BEADS) {
    out.beads = all.filter(function (b) { return b.mark === "working" || b.mark === "waiting" })
    out.more = all.length - out.beads.length
  } else {
    out.beads = all
  }
  return out
}

// Each pane's current question: reflexd puts new items first, so the first
// ask for a pane is its latest.
function asksOf(inbox) {
  var asks = Object.create(null)
  var list = Array.isArray(inbox) ? inbox : []
  for (var i = 0; i < list.length; i++) {
    var it = list[i]
    if (it && it.kind === "ask" && validPane(it.pane) && typeof it.id === "number" && !asks[it.pane]) asks[it.pane] = it
  }
  return asks
}

// Peek (slice 4)
// --------------
// An ask item's body is the screen's last 24 non-empty lines
// (daemon/src/core.ts itemFor); its options are what reflexd can press.

var MAX_QUESTION = 600
var MAX_LABEL = 120
var MAX_FULL = 1000
var MAX_HEAD = 64
var LINE_KEYS = { up: true, down: true, enter: true }

function bodyLines(body) {
  return String(body || "").split("\n")
    .map(function (l) { return l.replace(/\s+$/, "") })
    .filter(function (l) { return l.trim() !== "" })
}

// A line without its indent and box borders (│ ┃ ║).
function bare(line) {
  return String(line).trim().replace(/^[\u2502\u2503\u2551]+\s*/, "").replace(/\s*[\u2502\u2503\u2551]+$/, "").trim()
}

// Box-drawing only: a divider, never a question.
function isRule(line) {
  return /^[\s\u2500-\u257f]+$/.test(line)
}

// What it asks: the line just above the active choices, as the Mac reads it
// (EdgeStrip.swift questionLine), also after pi's "→" marker. "" when there
// is no prompt on screen (Peek then says to answer in the terminal).
function questionOf(body) {
  var ls = bodyLines(body).map(bare).filter(function (l) { return l !== "" })
  function last(re) {
    for (var i = ls.length - 1; i >= 0; i--) if (re.test(ls[i])) return i
    return -1
  }
  var at = last(/^[\u276f>\u203a\u25b6\u25cf]\s*1[.)]\s/)
  if (at < 0) at = last(/^1[.)]\s/)
  if (at < 0) at = last(/^[\u276f>\u203a\u25b6\u2192]\s+\S/)
  if (at <= 0) return ""
  return isRule(ls[at - 1]) ? "" : ls[at - 1]
}

// pi's choice lists ("→ Yes" over "  No"). reflexd reads ❯ > › ▶ menus
// (daemon/src/core.ts menu) but not pi's →, so for pi its ask item has no
// options. The same reading, for → only: the run of lines at the selected
// line's indent, ending near the bottom of the screen, each answered by
// arrow keys from the selected line, then Enter.
function menuOf(body) {
  var ls = bodyLines(body)
  var best = null
  var run = []
  var col = -1
  function settle() {
    var sel = run.filter(function (l) { return l.sel }).length
    if (sel === 1 && run.length >= 2) best = { end: run[run.length - 1].idx, items: run }
  }
  for (var i = 0; i < ls.length; i++) {
    var raw = ls[i]
    var n = raw.length - raw.replace(/^ +/, "").length
    var t = raw.slice(n)
    if (/^\d[.)] /.test(bare(raw).replace(/^[\u276f>\u203a\u25b6\u25cf]\s*/, ""))) {
      settle()
      run = []
      col = -1
      continue
    }
    var x = t.charAt(0) === "\u2192" && t.charAt(1) === " "
      ? { idx: i, col: n + 2, text: t.slice(2).trim(), sel: true }
      : { idx: i, col: n, text: t.trim(), sel: false }
    if (x.col === col) run.push(x)
    else {
      settle()
      col = x.col
      run = [x]
    }
  }
  settle()
  if (!best || ls.length - 1 - best.end > 8) return []
  var sel = 0
  for (var j = 0; j < best.items.length; j++) if (best.items[j].sel) sel = j
  var out = []
  for (var k = 0; k < best.items.length && k < 9; k++) {
    var keys = []
    for (var u = k; u < sel; u++) keys.push("up")
    for (var d = sel; d < k; d++) keys.push("down")
    keys.push("enter")
    out.push(withFull({ key: String(k + 1), label: clip(best.items[k].text, MAX_LABEL), keys: keys }, best.items[k].text))
  }
  return out
}

// A label cut for the card keeps its whole text as full, so Question.js can
// still read its wording ("... (Persist to settings.json)").
function withFull(option, text) {
  if (String(text).length > MAX_LABEL) option.full = clip(text, MAX_FULL)
  return option
}

// The Peek card for a pane (PeekView), or null when it has no question.
// via "reflexd": answered with POST /api/answer {item, key, pane}; via
// "keys": a pi → list, answered with `hc keys <pane> <keys>`; "" when there
// is nothing to press here (Peek offers the terminal).
function peek(state, pane) {
  if (!state || !validPane(pane)) return null
  var item = asksOf(state.inbox)[pane]
  if (!item) return null
  var agents = Array.isArray(state.agents) ? state.agents : []
  var agent = null
  for (var a = 0; a < agents.length; a++) if (agents[a] && agents[a].pane === pane) agent = agents[a]
  var options = []
  // Up to nine numbered choices, and ⇥ (reflexd's "Next" after a
  // checkbox list's choices) even after nine of them.
  var given = Array.isArray(item.options) ? item.options : []
  var numbered = 0
  for (var i = 0; i < given.length; i++) {
    var o = given[i]
    if (!o || typeof o.key !== "string" || !/^([1-9]|\u21e5)$/.test(o.key)) continue
    if (o.key !== "\u21e5" && ++numbered > 9) continue
    if (o.key === "\u21e5" && options.some(function (x) { return x.key === "\u21e5" })) continue
    options.push(withFull({ key: o.key, label: clip(o.label, MAX_LABEL), keys: null }, o.label))
  }
  var via = options.length ? "reflexd" : ""
  if (!options.length) {
    options = menuOf(item.body)
    if (options.length) via = "keys"
  }
  var kind = clip(agent && agent.kind ? agent.kind : String(item.agent || "agent").split(" \u00b7 ")[0], 24)
  return {
    pane: pane,
    itemId: item.id,
    machine: machineOf(pane),
    kind: kind,
    head: clip(item.agent || kind, MAX_HEAD),
    mark: agent ? markOf(agent.status) : "waiting",
    waitedMs: typeof item.at === "number" && typeof state.now === "number" ? Math.max(0, state.now - item.at) : null,
    question: clip(questionOf(item.body), MAX_QUESTION),
    via: via,
    options: options
  }
}

// The option a key press picks, or null. Keys for via "keys" are only ever
// up, down and enter.
function choice(view, key) {
  if (!view || !Array.isArray(view.options)) return null
  for (var i = 0; i < view.options.length; i++) {
    var o = view.options[i]
    if (o.key !== key) continue
    if (view.via === "keys" && !(Array.isArray(o.keys) && o.keys.length && o.keys.every(function (k) { return LINE_KEYS[k] === true }))) return null
    return o
  }
  return null
}

// Waits
// ---------------------
// A wait is a pane's span of status "blocked" in reflexd's state, the same
// span its bead is amber. reflexd already holds a blocked prompt steady
// through working blips (daemon/src/main.ts stabilizeBlockedAgent).

// A translated string with {name} filled in. split/join, not replace: an
// agent's text can hold "$&", which replace would expand.
function fill(template, values) {
  var s = String(template === undefined || template === null ? "" : template)
  var v = values || {}
  for (var k in v) s = s.split("{" + k + "}").join(String(v[k] === undefined || v[k] === null ? "" : v[k]))
  return s
}

// The waits that began since the last state, and the waits now (known).
// known: {pane: ask id} for panes whose wait was announced or already there
// (0 until reflexd has an ask item for it). A new ask id while still blocked
// is a new question, so a new wait: reflexd makes one only on a new prompt
// and keeps it through working blips. quiet: the first listing since the
// link came up (shell start, reconnect, reflexd restart, which renumbers its
// items): its waits are taken as known and none is fresh, so a reconnect
// never announces a wait again.
function arrivals(state, known, quiet) {
  var has = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k) }
  var next = {}
  var fresh = []
  var was = known || {}
  var asks = asksOf(state ? state.inbox : null)
  var agents = state && Array.isArray(state.agents) ? state.agents : []
  for (var i = 0; i < agents.length; i++) {
    var a = agents[i]
    if (!a || a.status !== "blocked" || !validPane(a.pane) || has(next, a.pane)) continue
    var id = asks[a.pane] ? asks[a.pane].id : 0
    var before = has(was, a.pane) ? was[a.pane] : null
    next[a.pane] = id || before || 0
    if (quiet) continue
    if (before === null || (id && before && id !== before)) fresh.push(a.pane)
  }
  return { known: next, fresh: fresh }
}

// One line of agent text as a notification argument: no control characters,
// and never starting with "-", which omarchy-notification-send would take
// for an option ("--image=...").
function argText(s) {
  var t = String(s).replace(/[\u0000-\u001f\u007f]+/g, " ")
  return /^-/.test(t) ? "\u2060" + t : t
}

// The notification for a pane's wait: "pi is waiting · herdr · vps" over its
// question. words: { waiting: "{kind} is waiting", noQuestion }. Plain
// text, clipped; the toast draws it as PlainText.
function notice(state, pane, words) {
  if (!state || !validPane(pane)) return null
  var w = words || {}
  var agents = Array.isArray(state.agents) ? state.agents : []
  var agent = null
  for (var i = 0; i < agents.length; i++) if (agents[i] && agents[i].pane === pane) agent = agents[i]
  var p = peek(state, pane)
  var kind = clip(agent && agent.kind ? agent.kind : p ? p.kind : "agent", 24)
  var parts = [fill(w.waiting || "{kind} is waiting", { kind: kind })]
  var folder = clip(folderOf(agent ? agent.cwd : ""), 48)
  if (folder) parts.push(folder)
  if (machineOf(pane)) parts.push(clip(machineOf(pane), 64))
  var question = p && p.question ? p.question : (w.noQuestion || "Waiting for your answer")
  return { pane: pane, title: argText(clip(parts.join(" \u00b7 "), 120)), body: argText(clip(question, 300)) }
}

// "12s", "3m", "2h": how long, the way the bar says it.
function age(ms) {
  var s = Math.max(0, Math.floor(Number(ms) / 1000) || 0)
  if (s < 60) return s + "s"
  if (s < 3600) return Math.floor(s / 60) + "m"
  return Math.floor(s / 3600) + "h"
}

// A bead's tooltip: "pi · herdr · vps · waiting 2m". words holds the
// translated state words; sinceMs is the time since the state arrived. Plain
// text: the bar's tooltip draws it as PlainText, and every part is clipped.
function tooltip(bead, words, sinceMs) {
  if (!bead) return ""
  var w = words || {}
  var parts = [clip(bead.kind, 24)]
  if (bead.folder) parts.push(clip(bead.folder, 48))
  if (bead.machine) parts.push(clip(bead.machine, 64))
  var st = bead.starting ? (w.starting || "starting") : (w[bead.mark] || bead.mark)
  if (bead.mark === "waiting" && typeof bead.waitedMs === "number") st += " " + age(bead.waitedMs + Math.max(0, Number(sinceMs) || 0))
  parts.push(st)
  return parts.join(" \u00b7 ")
}

// A /ws/state message: the whole state, or null for anything else (pong,
// garbage, oversized).
function parseState(message) {
  if (typeof message !== "string" || message.length > MAX_MESSAGE) return null
  var v
  try { v = JSON.parse(message) } catch (e) { return null }
  return v && typeof v === "object" && Array.isArray(v.agents) ? v : null
}

// reflexd.env: the token and port, last line wins, as install.sh and
// the shell scripts read it.
function parseEnv(text) {
  var out = { token: "", port: DEFAULT_PORT }
  var lines = String(text || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var m = /^(REFLEX_TOKEN|REFLEX_PORT)=["']?([^"'\s]*)["']?\s*$/.exec(lines[i])
    if (!m) continue
    if (m[1] === "REFLEX_TOKEN") out.token = m[2]
    else {
      var p = Number(m[2])
      if (Math.floor(p) === p && p > 0 && p < 65536) out.port = p
    }
  }
  return out
}

// Reconnect delay after n failures in a row: 0.5 s doubling to 30 s.
function backoff(n) {
  return Math.min(30000, 500 * Math.pow(2, Math.max(0, Math.min(n, 7) - 1)))
}

// Never let the token reach a log or the IPC dump.
function redact(text, token) {
  var s = String(text || "")
  return token ? s.split(token).join("***") : s
}

// The mesh bus
// ---------------------
// What another machine asks this one: `reflex home ...` and `reflex move
// self --to M` (app/Sources/Reflex/Mesh.swift on a Mac, linux/bin/reflex-bus
// here). The service reads the requests the helper holds (`reflex-bus
// pending`) and Peek shows the ones that are yours to grant, with the Mac's
// words. Pure: the parsing and the words, nothing of Qt.

// The helper's own ids (a time and a pid, or a Mac's): a filename, never a
// shell word.
var BUS_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/
var MAX_BUS_LINE = 64 * 1024
var MAX_BUS_CODE = 4000
var BUS_OPS = { run: true, ls: true, fetch: true, move: true }

// What a request is about, in a few words: "app", "~/reports", "2 items".
function busWhat(r) {
  var ps = r && Array.isArray(r.paths) ? r.paths : []
  if (ps.length === 0) return ""
  if (ps.length > 1) return ps.length + " items"
  var p = String(ps[0])
  var parts = p.split("/").filter(function (x) { return x !== "" })
  return parts.length ? parts[parts.length - 1] : p
}

// Where the request came from: "this machine", or the machine or the
// session's home it names.
function busFrom(r, words) {
  if (!r) return ""
  var name = r.on || r.origin || ""
  if (name === "" || name === ".") return (words && words.here) || "this machine"
  return name
}

// The pane a request is about, as reflexd here knows it: a request from a
// session on another machine carries that machine's own pane id, and reflexd
// knows it as "<machine>/<pane>" (a Mac rewrites it the same way before
// anything reads it, Mesh.swift:76; the helper has usually prefixed the one it
// holds, so it is never prefixed twice).
function busPane(r) {
  if (!r) return ""
  var pane = typeof r.pane === "string" ? r.pane : ""
  var m = typeof r.machine === "string" ? r.machine : ""
  if (pane === "" || m === "" || m === ".") return pane
  return pane.indexOf(m + "/") === 0 ? pane : m + "/" + pane
}

// `reflex-bus pending`: one request per line. A line that is not a request
// Peek can show is dropped, and a repeated id is one request.
function busRequests(text) {
  var out = []
  var seen = Object.create(null)
  var lines = String(text || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim()
    if (line === "" || line.length > MAX_BUS_LINE) continue
    var r
    try { r = JSON.parse(line) } catch (e) { continue }
    if (!r || typeof r !== "object" || Array.isArray(r)) continue
    if (typeof r.id !== "string" || !BUS_ID.test(r.id) || seen[r.id]) continue
    if (typeof r.op !== "string" || BUS_OPS[r.op] !== true) continue
    seen[r.id] = true
    var paths = []
    if (Array.isArray(r.paths)) {
      for (var p = 0; p < r.paths.length && paths.length < 32; p++) {
        if (typeof r.paths[p] === "string") paths.push(clip(r.paths[p], 400))
      }
    }
    out.push({
      id: r.id,
      op: r.op,
      pane: typeof r.pane === "string" ? clip(r.pane, 64) : "",
      // The machine whose bus held it (what a request from another machine's
      // session is answered from, and which machine its pane is on).
      machine: typeof r.machine === "string" ? clip(r.machine, 64) : "",
      to: typeof r.to === "string" ? clip(r.to, 64) : "",
      on: typeof r.on === "string" ? clip(r.on, 64) : "",
      origin: typeof r.origin === "string" ? clip(r.origin, 64) : "",
      command: typeof r.command === "string" ? r.command.slice(0, MAX_BUS_CODE) : "",
      dir: typeof r.dir === "string" ? clip(r.dir, 160) : "",
      // Seconds the command may take (the asker sends it as text).
      timeout: busSeconds(r.timeout),
      paths: paths,
      until: typeof r.until === "number" ? r.until : 0
    })
  }
  return out
}

// A whole number of seconds, or 0 (a request's timeout comes as text:
// `reflex home run --timeout 120`, which ask_home writes as JSON string).
function busSeconds(v) {
  if (typeof v === "number") return v > 0 && v < 86400 ? Math.floor(v) : 0
  if (typeof v === "string" && /^[0-9]{1,5}$/.test(v)) return parseInt(v, 10)
  return 0
}

// A run's note under its command: the folder it runs in and how long it may
// take, as the Mac's tooltip names both (MoveButton-1.1).
function busRunNote(r) {
  var parts = []
  if (r && r.dir) parts.push(r.dir)
  if (r && r.timeout > 0) parts.push(r.timeout + " s")
  return parts.join(" \u00b7 ")
}

// One request as Peek's card: via "bus" (answered with `reflex-bus approve`
// or `decline`), its two keys the Mac's Run / Show / Send / Move and Not Now.
// words: bus.* from i18n/en.json.
function busView(r, words) {
  if (!r || BUS_OPS[r.op] !== true) return null
  var w = words || {}
  var what = busWhat(r)
  var where = busFrom(r, w)
  var button, ask, title
  switch (r.op) {
  case "run":
    button = w.runButton || "Run"
    ask = w.run || "Run it on this machine?"
    title = fill(w.runAsk || "asks to run a command on {machine}", { machine: where })
    break
  case "ls":
    button = w.showButton || "Show"
    ask = fill(w.ls || "Show what\u2019s in {path}?", { path: r.paths[0] || "~" })
    title = fill(w.lsAsk || "asks what\u2019s in {path} on {machine}", { path: r.paths[0] || "~", machine: where })
    break
  case "fetch":
    button = w.sendButton || "Send"
    ask = fill(w.fetch || "Send {what} from this machine?", { what: what })
    title = fill(w.fetchAsk || "asks for {what} from {machine}", { what: what, machine: where })
    break
  default:
    button = w.moveButton || "Move"
    where = r.to === "" || r.to === "." ? (w.here || "this machine") : r.to
    ask = r.paths.length > 1
      ? fill(w.moveWith || "Move to {machine} with {n} more?", { machine: where, n: r.paths.length - 1 })
      : fill(w.move || "Move to {machine}?", { machine: where })
    title = fill(w.moveAsk || "asks to move to {machine}", { machine: where })
    break
  }
  var code = r.op === "run" ? r.command : (r.paths.length ? r.paths.join("\n") : "")
  return {
    pane: busPane(r),
    itemId: r.id,
    machine: "",
    kind: "reflex",
    head: clip(title, MAX_HEAD),
    mark: "waiting",
    waitedMs: null,
    question: clip(ask, MAX_QUESTION),
    via: "bus",
    header: clip(button, MAX_LABEL),
    code: clip(code, MAX_BUS_CODE),
    note: r.op === "run" ? clip(busRunNote(r), 160) : "",
    options: [
      withFull({ key: "1", label: clip(button, MAX_LABEL), keys: null }, button),
      withFull({ key: "2", label: clip(w.notNow || "Not Now", MAX_LABEL), keys: null }, w.notNow || "Not Now")
    ]
  }
}

// The notification and the inbox note for a request: the Mac's title over
// what it wants, and the key that answers it. "waiting" throughout: a
// request is an agent waiting on you, never "needs you".
function busNote(r, words) {
  if (!r || BUS_OPS[r.op] !== true) return null
  var w = words || {}
  var v = busView(r, w)
  var what = r.op === "run" ? r.command : r.paths.join("\n")
  var button = v.options[0].label
  var body = what + (what ? "\n\n" : "") + fill(w.inPeek || "{button} or Not Now in Peek.", { button: button })
  // (Its lines kept: a notification's body is one argument, and the last of
  // these can't be read as an option.)
  body = clip(body.replace(/\u0000/g, " "), 300)
  if (/^-/.test(body)) body = "\u2060" + body
  return {
    id: r.id,
    title: argText(clip(v.head, 120)),
    body: body
  }
}

if (typeof module !== "undefined") {
  module.exports = {
    MAX_BEADS: MAX_BEADS, validPane: validPane, machineOf: machineOf, markOf: markOf,
    colour: colour, clip: clip, folderOf: folderOf, order: order, view: view, age: age, tooltip: tooltip,
    parseState: parseState, parseEnv: parseEnv, backoff: backoff, redact: redact,
    asksOf: asksOf, questionOf: questionOf, menuOf: menuOf, peek: peek, choice: choice,
    fill: fill, arrivals: arrivals, notice: notice,
    busRequests: busRequests, busView: busView, busNote: busNote, busWhat: busWhat, busFrom: busFrom,
    busPane: busPane, busRunNote: busRunNote
  }
}
