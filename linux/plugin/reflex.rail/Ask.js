.pragma library
.import "Rail.js" as Rail

// What the Ask bar shows and where. Pure functions, no Qt, so
// tests/ask.test.mjs runs them under bun. AskBar.qml draws the result.
// Ported from the Mac's Ask bar (app/Sources/Reflex/CommandBar.swift).

// As approved on Paper (board 5, direction A): 680 wide, centred, its top
// 22% of the way down the screen below the bar. That is the Mac's place:
// ReflexApp.barTop puts the window's top at 78% of the visible frame from
// the bottom, and the field sits 20 px inside the window.
var WIDTH = 680
var DROP = 0.22
var MARGIN = 20

// Where the field goes on a screen `width` x `height` logical pixels whose
// top `reserved` pixels are the bar's (Hyprland's reserved area).
function place(width, height, reserved) {
  var w = Math.max(0, Number(width) || 0)
  var h = Math.max(0, Number(height) || 0)
  var r = Math.max(0, Math.min(Number(reserved) || 0, h))
  var fit = Math.min(WIDTH, w)
  return { x: Math.round((w - fit) / 2), y: Math.round(r + DROP * (h - r) + MARGIN), width: fit }
}

// Closing a session: twice within 3 s. Not ctrl+backspace as on the board:
// on Linux that deletes a word, and two quick ones while editing would end
// an agent.
var CLOSE_KEY = "ctrl+shift+backspace"
var CLOSE_MS = 3000

// Recents kept, as on the Mac.
var MAX_RECENTS = 60

function setOf(list) {
  var s = Object.create(null)
  for (var i = 0; i < list.length; i++) s[list[i]] = true
  return s
}

var VERBS = setOf([
  "is", "are", "was", "were", "be", "been", "has", "have", "had", "does", "do", "did", "can", "can't", "cannot",
  "won't", "doesn't", "isn't", "aren't", "didn't", "don't", "should", "would", "could", "will", "keeps", "keep",
  "fails", "failing", "failed", "broke", "broken", "breaks", "crashes", "crashing", "hangs", "works", "working"
])

var STARTS = setOf([
  "fix", "add", "make", "why", "what", "how", "when", "where", "who", "which", "can", "could", "should", "would",
  "please", "run", "update", "write", "explain", "refactor", "remove", "delete", "create", "build", "test", "deploy",
  "check", "review", "implement", "rename", "move", "help", "show", "tell", "find", "investigate", "debug",
  "change", "set", "install", "upgrade", "bump", "release", "publish", "merge", "rebase", "commit", "push", "revert",
  "is", "are", "does", "do", "did", "summarize", "summarise", "document", "clean", "optimize", "port", "migrate", "try"
])

// Swift's punctuationCharacters, trimmed from each end of a word: ASCII
// punctuation (not symbols such as $ + < = > ^ ` | ~) and the common
// Unicode marks.
var PUNCT = "!\"#%&'()*,\\-./:;?@\\[\\\\\\]_{}\u00a1\u00a7\u00ab\u00b6\u00b7\u00bb\u00bf\u2010-\u2027\u2030-\u205e"
var LEAD = new RegExp("^[" + PUNCT + "]+")
var TRAIL = new RegExp("[" + PUNCT + "]+$")

function wordsOf(text) {
  return String(text === undefined || text === null ? "" : text).split(/\s+/).filter(function (w) { return w !== "" })
    .map(function (w) { return w.toLowerCase().replace(LEAD, "").replace(TRAIL, "") })
}

// A request, not a lookup (CommandModel.looksLikeProse, as is): a
// question; four or more words; a phrase with sentence punctuation; or one
// that starts like an instruction or question, or has a sentence's verb in
// it ("staging is broken").
function looksLikeProse(text) {
  var t = String(text === undefined || text === null ? "" : text)
  var w = wordsOf(t)
  if (w.length === 0) return false
  if (t.slice(-1) === "?") return true
  if (w.length >= 4) return true
  if (w.length >= 2 && /[?!.,:;]/.test(t)) return true
  if (w.length >= 2) {
    for (var i = 1; i < w.length; i++) if (VERBS[w[i]] === true) return true
  }
  return w.length >= 2 && STARTS[w[0]] === true
}

// Told apart by the words alone: a request asks; anything else is a lookup,
// which only ever opens a session and is never sent anywhere.
function modeOf(text) {
  return looksLikeProse(text) ? "ask" : "search"
}

// "claude[tom]" for a profile's session, as reflex names it.
function spec(kind, profile) {
  return profile ? kind + "[" + profile + "]" : kind
}

function tilde(path, home) {
  var p = String(path || "")
  if (home && (p === home || p.indexOf(home + "/") === 0)) return "~" + p.slice(home.length)
  return p
}

var STATUS_RANK = { waiting: 0, working: 1, done: 2 }

function rankIn(list, pane) {
  var i = Array.isArray(list) ? list.indexOf(pane) : -1
  return i < 0 ? Number.MAX_SAFE_INTEGER : i
}

// The live sessions, most recently switched to first (Recents: a terminal
// Reflex opened or that took focus); the rest waiting, working, done,
// idle, then in the rail's order. Panes that fail Rail.validPane are left
// out, so a row's pane is safe to hand to reflex-attach.
function sessions(state, ord, recents, home) {
  var list = state && Array.isArray(state.agents) ? state.agents : []
  var out = []
  for (var i = 0; i < list.length; i++) {
    var a = list[i]
    if (!a || !Rail.validPane(a.pane)) continue
    var machine = Rail.machineOf(a.pane)
    var kind = Rail.clip(a.kind || "agent", 24)
    var cwd = String(a.cwd || "")
    out.push({
      pane: a.pane,
      machine: machine,
      kind: kind,
      spec: Rail.clip(spec(kind, a.profile ? String(a.profile) : ""), 40),
      folder: Rail.clip(Rail.folderOf(cwd), 48),
      title: Rail.clip(String(a.title || "").replace(/\s+/g, " ").trim(), 160),
      place: Rail.clip(machine ? machine + ": " + cwd : tilde(cwd, home), 200),
      name: Rail.clip(a.name || "", 64),
      mark: Rail.markOf(a.status),
      recent: rankIn(recents, a.pane),
      rail: rankIn(ord, a.pane)
    })
  }
  out.sort(function (x, y) {
    if (x.recent !== y.recent) return x.recent - y.recent
    var sx = STATUS_RANK[x.mark] === undefined ? 3 : STATUS_RANK[x.mark]
    var sy = STATUS_RANK[y.mark] === undefined ? 3 : STATUS_RANK[y.mark]
    if (sx !== sy) return sx - sy
    if (x.rail !== y.rail) return x.rail - y.rail
    return x.pane < y.pane ? -1 : x.pane > y.pane ? 1 : 0
  })
  return out
}

// "pi · reflex", "pi · herdr on vps": the Mac's label.
function label(s) {
  return s.spec + " \u00b7 " + s.folder + (s.machine ? " on " + s.machine : "")
}

// Sessions whose title, agent, folder, place, name or machine contain every
// word, in the order given.
function matches(list, text) {
  var q = String(text || "").toLowerCase().split(/\s+/).filter(function (w) { return w !== "" })
  return list.filter(function (s) {
    var hay = [s.title, s.kind, s.spec, s.folder, s.place, s.name, s.machine].join(" ").toLowerCase()
    for (var i = 0; i < q.length; i++) if (hay.indexOf(q[i]) < 0) return false
    return true
  })
}

// A row as the bar draws it: icon (the session's bead), title, machine chip
// when not here, detail; header on the first row of a group.
function sessionRow(s, words) {
  return {
    id: "s:" + s.pane,
    kind: "session",
    pane: s.pane,
    title: s.title !== "" ? s.title : s.spec + " \u00b7 " + s.folder,
    detail: s.spec + " \u00b7 " + s.folder + " \u00b7 " + (words[s.mark] || s.mark),
    chip: s.machine,
    mark: s.mark,
    label: label(s),
    header: ""
  }
}

// Search: the sessions matching every word ("Open a session"). Ask: every
// session ("Sessions"); folders and TypeSafe's ranking come with sending.
function rows(mode, text, list, words) {
  var w = words || {}
  var picked = mode === "search" ? matches(list, text) : list
  var out = picked.map(function (s) { return sessionRow(s, w) })
  if (out.length) out[0].header = mode === "search" ? (w["ask.openSession"] || "") : (w["ask.sessions"] || "")
  return out
}

// Where the selection goes when the rows change. Only you (userPicked) and
// TypeSafe's pick move it; a row you chose keeps it while it is listed.
// With nothing typed and the first session's terminal already in front, the
// one before it, as with alt+tab.
function settle(o) {
  var ids = Array.isArray(o.ids) ? o.ids : []
  if (o.userPicked && ids.indexOf(o.selection) >= 0) return { selection: o.selection, userPicked: true }
  var next = ids.length ? ids[0] : ""
  if (o.mode === "search" && !o.text && ids.length > 1 && o.front && ids[0] === "s:" + o.front && ids[1].indexOf("s:") === 0) next = ids[1]
  return { selection: next, userPicked: false }
}

function move(ids, selection, delta) {
  if (!Array.isArray(ids) || ids.length === 0) return ""
  var i = Math.max(0, ids.indexOf(selection))
  return ids[Math.max(0, Math.min(ids.length - 1, i + delta))]
}

// What Enter does to the selected row, for the footer's right side.
function enterLabel(mode, row, words) {
  if (!row) return ""
  if (mode === "search" && row.kind === "session") return words["ask.openTerminal"] || ""
  return ""
}

// The footer (CommandBar.swift footer): a status on the left, or hints;
// on the right, what Enter does once something is typed.
// o: { mode, text, count, selected: row or null, armed: label or "",
//      problem: "" or a message, multiline }
function footer(o, words) {
  var w = words || {}
  var out = { tone: "plain", icon: "", status: "", hints: [], enter: "" }
  // A warning takes the whole footer: Enter is not what it is about.
  if (o.text && o.selected && !o.armed && !o.problem) out.enter = enterLabel(o.mode, o.selected, w)
  if (o.armed) {
    out.tone = "urgent"
    out.icon = "warn"
    out.status = Rail.fill(w["ask.closeAgain"], { key: CLOSE_KEY, label: o.armed })
  } else if (o.problem) {
    out.tone = "urgent"
    out.icon = "warn"
    out.status = o.problem
  } else if (o.mode === "search" && o.text && o.count === 0) {
    out.icon = "search"
    out.status = Rail.fill(w["ask.noMatch"], { text: Rail.clip(o.text, 60) })
  } else if (o.mode === "search") {
    out.hints.push({ key: "enter", what: w["ask.open"] || "" })
    if (o.selected && o.selected.kind === "session") out.hints.push({ key: CLOSE_KEY, what: w["ask.close"] || "" })
  } else {
    out.hints.push({ key: o.multiline ? "tab" : "\u2191\u2193", what: w["ask.choose"] || "" })
  }
  return out
}

// Recents after switching to pane: it first, once, at most MAX_RECENTS.
function touch(recents, pane) {
  var list = Array.isArray(recents) ? recents : []
  if (!Rail.validPane(pane)) return list
  if (list[0] === pane) return list
  return [pane].concat(list.filter(function (p) { return p !== pane })).slice(0, MAX_RECENTS)
}

// What a saved recents file holds, or [] for anything else.
function parseRecents(text) {
  var v = null
  try { v = JSON.parse(String(text || "")) } catch (e) { return [] }
  if (!Array.isArray(v)) return []
  return v.filter(function (p) { return Rail.validPane(p) }).slice(0, MAX_RECENTS)
}

// The pane a focused window shows: reflex-attach names its windows
// reflex.<pane>.
function paneOfApp(appId) {
  var id = String(appId || "")
  if (id.indexOf("reflex.") !== 0) return ""
  var p = id.slice(7)
  return Rail.validPane(p) ? p : ""
}

if (typeof module !== "undefined") {
  module.exports = {
    WIDTH: WIDTH, CLOSE_KEY: CLOSE_KEY, CLOSE_MS: CLOSE_MS, place: place, looksLikeProse: looksLikeProse,
    modeOf: modeOf, sessions: sessions, label: label, matches: matches, rows: rows, settle: settle, move: move,
    enterLabel: enterLabel, footer: footer, touch: touch, parseRecents: parseRecents, paneOfApp: paneOfApp
  }
}
