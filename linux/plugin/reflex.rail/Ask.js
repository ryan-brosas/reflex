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

// Asking TypeSafe (CommandModel.schedule). Each call is paid for and runs to
// the end even when the words move on, so: the list catches up 90 ms after
// a keystroke, TypeSafe after a 500 ms pause, one call in flight, and an
// answer is reused for a minute (24 kept). No call for a lookup or under 3
// characters.
var LIST_PAUSE_MS = 90
var ASK_PAUSE_MS = 500
var ANSWER_MS = 60000
var MAX_ANSWERS = 24
var MIN_ASK = 3
// Below this weight nothing is a fit, and the Mac's guess is a new folder.
var NEW_BELOW = 2500
// Sent shows this long, then the bar closes; a prompt's receipt is waited
// for this long, then it counts as sent (CommandModel.watch).
var SENT_MS = 700
var RECEIPT_MS = 3000
var MAX_ASK_FOLDERS = 8
var MAX_SEARCH_FOLDERS = 5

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

// A folder path as reflexd gives it: "/abs/path" here, "vps:/abs/path" on a
// machine. The machine, or "" here; null for anything else.
var MACHINE_PATH = /^([A-Za-z0-9][A-Za-z0-9._-]{0,63}):(\/.*)$/
function machineOfPath(path) {
  var p = String(path || "")
  if (p.charAt(0) === "/") return ""
  var m = MACHINE_PATH.exec(p)
  return m ? m[1] : null
}

function validPath(path) {
  var p = String(path || "")
  return p.length > 0 && p.length <= 1024 && p.indexOf("\n") < 0 && p.indexOf("\0") < 0 && machineOfPath(p) !== null
}

function leaf(path) {
  var p = String(path || "").replace(/^[A-Za-z0-9._-]+:(?=\/)/, "").replace(/\/+$/, "")
  var i = p.lastIndexOf("/")
  return i >= 0 ? p.slice(i + 1) : p
}

// A project's description, as plain words: the index keeps what a README
// had, entities and all; one with no words is none.
function plain(text) {
  var s = String(text || "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ").trim()
  return /[A-Za-z0-9]/.test(s) ? s : ""
}

// GET /api/folders' answer as the bar keeps it: valid paths only, clipped.
function folders(v) {
  var list = v && v.ok !== false && Array.isArray(v.folders) ? v.folders : []
  var out = []
  for (var i = 0; i < list.length && out.length < 50; i++) {
    var f = list[i]
    if (!f || !validPath(f.path)) continue
    out.push({
      path: f.path,
      name: Rail.clip(f.name || leaf(f.path), 64),
      short: Rail.clip(f.short || f.path, 200),
      desc: Rail.clip(plain(f.desc), 120),
      machine: machineOfPath(f.path)
    })
  }
  return out
}

// Indexed folders whose name, place or description has every word (the
// index pads its answer with recent folders; a lookup shows only matches).
function folderMatches(list, text) {
  var q = String(text || "").toLowerCase().split(/\s+/).filter(function (w) { return w !== "" })
  if (!q.length) return []
  return list.filter(function (f) {
    var hay = [f.name, f.short, f.desc].join(" ").toLowerCase()
    for (var i = 0; i < q.length; i++) if (hay.indexOf(q[i]) < 0) return false
    return true
  })
}

function folderRow(f, kind, bp) {
  return {
    id: "f:" + f.path,
    kind: "folder",
    path: f.path,
    title: f.name,
    detail: "new " + kind + " \u00b7 " + f.short + (f.desc ? " \u00b7 " + f.desc : ""),
    chip: f.machine,
    mark: "",
    bp: typeof bp === "number" ? bp : null,
    pick: false,
    label: kind + " in " + f.name + (f.machine ? " on " + f.machine : ""),
    header: ""
  }
}

// TypeSafe's answer (POST /api/candidates) for the words as they are, or
// null: a stale answer is never shown as a pick.
function fresh(o) {
  return o.answer && o.request !== "" && o.answerText === o.request ? o.answer : null
}

// TypeSafe's weight for a row, 0..10000.
function bpOf(answer, id) {
  var ranked = answer && answer.ok && Array.isArray(answer.ranked) ? answer.ranked : []
  for (var i = 0; i < ranked.length; i++) {
    var r = ranked[i], a = r && r.action ? r.action : {}
    if (typeof r.bp !== "number") continue
    if (a.type === "prompt" && a.pane && "s:" + a.pane === id) return r.bp
    if (a.type === "spawn" && a.cwd && "f:" + a.cwd === id) return r.bp
    if (a.type === "resume" && a.session && "r:" + a.session === id) return r.bp
  }
  return null
}

// The index's best folder, when the request names it ("in reflex", "acme"
// for acme-web): what Enter goes to without TypeSafe.
function localNamed(list, request) {
  var f = list && list.length ? list[0] : null
  if (!f) return ""
  var name = String(f.name).toLowerCase()
  var words = String(request || "").toLowerCase().split(/[^A-Za-z0-9\-._]+/).filter(function (w) { return w !== "" })
  for (var i = 0; i < words.length; i++) {
    var w = words[i]
    if (w === name || name.indexOf(w + "-") === 0 || name.indexOf(w + ".") === 0 || name.indexOf(w + "_") === 0) return f.path
  }
  return ""
}

// TypeSafe's pick (CommandModel.pick): what Enter sends to unless you
// choose otherwise. "s:<pane>", "f:<path>", "new" (nothing fits: a new
// folder), or "". o: { mode, request, answer, answerText, local, indexed,
// machine }.
function pickOf(o) {
  if (o.mode !== "ask") return ""
  var r = fresh(o)
  if (!r) return ""
  // No TypeSafe (no key, or no answer): the index's top folder when your
  // words name it; otherwise you choose.
  if (!r.ok) {
    var named = localNamed(o.local, o.request)
    return named ? "f:" + named : ""
  }
  var d = r.decision
  if (d && d.decision === "go" && d.action) {
    if (d.action.type === "resume" && d.action.session) return "r:" + d.action.session
    if (d.action.pane) return "s:" + d.action.pane
    if (d.action.cwd) return "f:" + d.action.cwd
  }
  // Not sure: the best row, unless nothing is even close; then a new folder
  // (not while the index is empty, nor on another machine). An earlier
  // conversation only when sure.
  var newOK = !!o.indexed && !o.machine
  var ranked = Array.isArray(r.ranked) ? r.ranked : []
  var top = null
  for (var i = 0; i < ranked.length && !top; i++) if (ranked[i] && ranked[i].action && ranked[i].action.type !== "resume") top = ranked[i]
  if (!top) return newOK ? "new" : ""
  if (top.bp < NEW_BELOW && newOK) return "new"
  if (top.action.type === "prompt" && top.action.pane) return "s:" + top.action.pane
  if (top.action.cwd) return "f:" + top.action.cwd
  return ""
}

// Sure enough to send on Enter without a look at the list.
function confident(o, pick) {
  var r = fresh(o)
  return !!(r && r.ok && r.decision && r.decision.decision === "go" && pick && pick !== "new")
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
function sessionRow(s, words, bp) {
  return {
    id: "s:" + s.pane,
    kind: "session",
    pane: s.pane,
    agent: s.kind,
    title: s.title !== "" ? s.title : s.spec + " \u00b7 " + s.folder,
    detail: s.spec + " \u00b7 " + s.folder + " \u00b7 " + (words[s.mark] || s.mark),
    chip: s.machine,
    mark: s.mark,
    bp: typeof bp === "number" ? bp : null,
    pick: false,
    label: label(s),
    header: ""
  }
}

// The rows (CommandModel.buildRows). o: { mode, request, sessions, folders
// (the index's, for this scope), answer, answerText, kind (the default
// harness), pick, unsure, held (ids in the order you last chose from, or
// null) }.
// Search: the sessions matching every word, then the folders that do (to
// start a fresh session in). Ask: every session, TypeSafe's weight first;
// then folders, TypeSafe's then the index's, 8 at most; TypeSafe's pick on
// top.
function rows(o, words) {
  var w = words || {}
  var kind = o.kind || "pi"
  var local = Array.isArray(o.folders) ? o.folders : []
  var out
  if (o.mode === "search") {
    out = matches(o.sessions || [], o.request).map(function (s) { return sessionRow(s, w, null) })
    out = out.concat(folderMatches(local, o.request).slice(0, MAX_SEARCH_FOLDERS).map(function (f) { return folderRow(f, kind, null) }))
  } else {
    var r = fresh(o)
    var ss = (o.sessions || []).map(function (s, i) { return { row: sessionRow(s, w, bpOf(r, "s:" + s.pane)), i: i } })
    ss.sort(function (a, b) {
      var x = a.row.bp === null ? -1 : a.row.bp, y = b.row.bp === null ? -1 : b.row.bp
      return x !== y ? y - x : a.i - b.i
    })
    out = ss.map(function (e) { return e.row })
    var seen = Object.create(null)
    var fs = []
    var ranked = r && r.ok && Array.isArray(r.ranked) ? r.ranked : []
    for (var i = 0; i < ranked.length; i++) {
      var a = ranked[i] && ranked[i].action ? ranked[i].action : {}
      if (a.type !== "spawn" || !validPath(a.cwd) || seen[a.cwd]) continue
      seen[a.cwd] = true
      var m = machineOfPath(a.cwd)
      var short = m ? a.cwd : tilde(a.cwd, o.home)
      fs.push(folderRow({ path: a.cwd, name: Rail.clip(leaf(a.cwd), 64), short: Rail.clip(short, 200), desc: "", machine: m }, kind, ranked[i].bp))
    }
    for (var j = 0; j < local.length; j++) {
      if (seen[local[j].path]) continue
      seen[local[j].path] = true
      fs.push(folderRow(local[j], kind, null))
    }
    out = out.concat(fs.slice(0, MAX_ASK_FOLDERS))
  }
  if (Array.isArray(o.held)) {
    // Rows that were there keep their places; new ones follow.
    var place = Object.create(null)
    for (var h = 0; h < o.held.length; h++) if (place[o.held[h]] === undefined) place[o.held[h]] = h
    out = out.map(function (row, k) { return { row: row, k: k } }).sort(function (a, b) {
      var x = place[a.row.id] === undefined ? Number.MAX_SAFE_INTEGER : place[a.row.id]
      var y = place[b.row.id] === undefined ? Number.MAX_SAFE_INTEGER : place[b.row.id]
      return x !== y ? x - y : a.k - b.k
    }).map(function (e) { return e.row })
  } else if (o.pick) {
    for (var p = 0; p < out.length; p++) {
      if (out[p].id !== o.pick) continue
      out.unshift(out.splice(p, 1)[0])
      break
    }
  }
  var pickOnTop = out.length > 0 && !!o.pick && out[0].id === o.pick
  for (var n = 0; n < out.length; n++) out[n].pick = !!o.pick && out[n].id === o.pick
  headers(out, o.mode, pickOnTop, !!o.unsure, w)
  return out
}

// Section titles: TypeSafe's pick on top, then one per kind of row.
function headers(list, mode, pickOnTop, unsure, w) {
  function group(k) {
    if (k === "session") return mode === "search" ? (w["ask.openSession"] || "") : (w["ask.sessions"] || "")
    if (k === "folder") return w["ask.startFolder"] || ""
    return ""
  }
  for (var i = 0; i < list.length; i++) {
    var c = list[i]
    if (i === 0 && pickOnTop) c.header = unsure ? (w["ask.bestGuess"] || "") : (w["ask.pick"] || "")
    else if (i === 0 || (i === 1 && pickOnTop) || group(list[i - 1].kind) !== group(c.kind)) c.header = group(c.kind)
    else c.header = ""
  }
}

// The words are worth a TypeSafe call.
function wantsAnswer(mode, request) {
  return mode === "ask" && String(request || "").length >= MIN_ASK
}

// Answers belong to their words, harness, machine and the sessions that were
// live (CommandModel.answerKey).
function answerKey(harness, machine, panes, words) {
  var p = (Array.isArray(panes) ? panes.slice() : []).sort().join(",")
  return [harness || "", machine || "", p, words].join("\u0001")
}

// answers: { key: { at, r } }. An answer under a minute old, or null.
function recall(answers, key, now) {
  var a = answers ? answers[key] : null
  return a && now - a.at < ANSWER_MS ? a.r : null
}

// answers with r kept (a good answer only), the oldest dropped past 24.
function remember(answers, key, r, now) {
  var out = {}
  for (var k in answers) out[k] = answers[k]
  if (!r || r.ok !== true) return out
  out[key] = { at: now, r: r }
  var keys = Object.keys(out)
  while (keys.length > MAX_ANSWERS) {
    var old = keys[0]
    for (var i = 1; i < keys.length; i++) if (out[keys[i]].at < out[old].at) old = keys[i]
    delete out[old]
    keys = Object.keys(out)
  }
  return out
}

// What Enter does (CommandModel.submit). o: { phase, mode, request,
// selected, userPicked, thinking, wants, answerText, kind }.
// { act: "none" | "open" | "wait" | "send" | "start", pane, path, text,
//   open, label }. "wait": TypeSafe has not answered these words yet; ask
// at once, then send if it is sure, else show its pick to confirm.
function enterPlan(o) {
  var r = o.selected
  if (o.phase === "sending" || o.phase === "sent" || !r) return { act: "none" }
  var kind = o.kind || "pi"
  if (o.mode === "search" || !o.request) {
    if (r.kind === "session") return { act: "open", pane: r.pane }
    if (r.kind === "folder") return { act: "start", path: r.path, text: "", open: true, label: r.label }
    return { act: "none" }
  }
  if (!o.userPicked && (o.thinking || (o.wants && o.answerText !== o.request))) return { act: "wait" }
  if (r.kind === "session") return { act: "send", pane: r.pane, text: o.request, label: r.label }
  if (r.kind === "folder") return { act: "start", path: r.path, text: o.request, open: false, label: r.label }
  return { act: "none" }
}

// Where the selection goes when the rows change. Only you (userPicked) and
// TypeSafe's pick move it; a row you chose keeps it while it is listed.
// With nothing typed and the first session's terminal already in front, the
// one before it, as with alt+tab.
function settle(o) {
  var ids = Array.isArray(o.ids) ? o.ids : []
  if (o.userPicked && ids.indexOf(o.selection) >= 0) return { selection: o.selection, userPicked: true }
  var next = o.pick && ids.indexOf(o.pick) >= 0 ? o.pick : ids.length ? ids[0] : ""
  if (o.mode === "search" && !o.text && ids.length > 1 && o.front && ids[0] === "s:" + o.front && ids[1].indexOf("s:") === 0) next = ids[1]
  return { selection: next, userPicked: false }
}

function move(ids, selection, delta) {
  if (!Array.isArray(ids) || ids.length === 0) return ""
  var i = Math.max(0, ids.indexOf(selection))
  return ids[Math.max(0, Math.min(ids.length - 1, i + delta))]
}

// What Enter does to the selected row, for the footer's right side
// (CommandBar.actionLabel).
function enterLabel(mode, row, words, kind) {
  if (!row) return ""
  if (row.kind === "session") return mode === "search" ? (words["ask.openTerminal"] || "") : Rail.fill(words["ask.sendTo"], { kind: row.agent || "agent" })
  if (row.kind === "folder") return Rail.fill(words["ask.startIn"], { kind: kind || "pi", folder: row.title })
  return ""
}

// The footer (CommandBar.swift footer): a status on the left, or hints;
// on the right, what Enter does once something is typed.
// o: { phase, failure, mode, text, count, selected: row or null, armed:
//      label or "", problem: "" or a message, multiline, thinking,
//      indexing, answer (fresh, or null), unsure, kind }
function footer(o, words) {
  var w = words || {}
  var out = { tone: "plain", icon: "", status: "", meta: "", hints: [], enter: "" }
  var typing = !o.phase || o.phase === "typing"
  var warn = function (status) {
    out.tone = "urgent"
    out.icon = "warn"
    out.status = status
  }
  // A warning takes the whole footer: Enter is not what it is about.
  if (typing && o.text && o.selected && !o.armed && !o.problem) out.enter = enterLabel(o.mode, o.selected, w, o.kind)
  if (o.armed) warn(Rail.fill(w["ask.closeAgain"], { key: CLOSE_KEY, label: o.armed }))
  else if (o.mode === "search" && o.text && o.count === 0 && typing) {
    out.icon = "search"
    out.status = Rail.fill(w["ask.noMatch"], { text: Rail.clip(o.text, 60) })
  } else if (o.phase === "failed") warn(o.failure || "")
  else if (o.problem) warn(o.problem)
  else if (o.thinking) out.status = w["ask.reading"] || ""
  else if (o.indexing && o.text) out.status = w["ask.indexing"] || ""
  else if (o.answer && o.text) {
    if (o.answer.ok) {
      out.status = o.unsure ? (w["ask.notSure"] || "") : (w["ask.typesafe"] || "")
      if (typeof o.answer.ms === "number") out.meta = Math.round(o.answer.ms) + " ms"
      if (typing) out.hints.push({ key: "ctrl+enter", what: w["ask.sendOpen"] || "" })
    } else warn(w["ask.notAnswering"] || "")
  } else if (o.mode === "search") {
    out.hints.push({ key: "enter", what: w["ask.open"] || "" })
    if (o.selected && o.selected.kind === "session") out.hints.push({ key: CLOSE_KEY, what: w["ask.close"] || "" })
    out.hints.push({ key: "", what: w["ask.typeRequest"] || "" })
  } else {
    out.hints.push({ key: o.multiline ? "tab" : "\u2191\u2193", what: w["ask.choose"] || "" })
    out.hints.push({ key: "ctrl+enter", what: w["ask.sendOpen"] || "" })
  }
  return out
}

// The pane a start's receipt names: "started rx1-42 in t7" (reflexd's
// spawned), "" for anything else.
function paneOfStart(detail) {
  var d = String(detail || "")
  var i = d.lastIndexOf(" in ")
  if (d.indexOf("started ") !== 0 || i < 0) return ""
  var p = d.slice(i + 4).trim()
  return Rail.validPane(p) ? p : ""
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
    WIDTH: WIDTH, CLOSE_KEY: CLOSE_KEY, CLOSE_MS: CLOSE_MS, ASK_PAUSE_MS: ASK_PAUSE_MS, ANSWER_MS: ANSWER_MS,
    MAX_ANSWERS: MAX_ANSWERS, NEW_BELOW: NEW_BELOW, place: place, looksLikeProse: looksLikeProse,
    modeOf: modeOf, sessions: sessions, label: label, matches: matches, rows: rows, settle: settle, move: move,
    enterLabel: enterLabel, footer: footer, touch: touch, parseRecents: parseRecents, paneOfApp: paneOfApp,
    machineOfPath: machineOfPath, validPath: validPath, leaf: leaf, plain: plain, folders: folders,
    folderMatches: folderMatches, bpOf: bpOf, localNamed: localNamed, pickOf: pickOf, confident: confident,
    wantsAnswer: wantsAnswer, answerKey: answerKey, recall: recall, remember: remember, enterPlan: enterPlan,
    paneOfStart: paneOfStart
  }
}
