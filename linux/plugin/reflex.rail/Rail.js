.pragma library

// What reflexd's state means for the rail. Pure functions, no Qt, so
// tests/rail.test.mjs runs them under bun. Service.qml holds the state and
// calls these; BarWidget.qml only draws the result.

// EdgeStrip.swift dotLimit = 8: past 8 live items, fold into one row per state.
var MAX_BEADS = 12
var MAX_MESSAGE = 16 * 1024 * 1024
var DEFAULT_PORT = 47823

// The rail's order (the Mac's Rail.states): waiting first, then working,
// done, idle; the ring of lost agents comes after them whatever its rank.
var MARK_ORDER = { waiting: 0, working: 1, done: 2, idle: 3, stopped: 4 }

function markRank(mark) {
  return Object.prototype.hasOwnProperty.call(MARK_ORDER, mark) ? MARK_ORDER[mark] : 9
}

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

// A harness spec: the kind, plus the profile it runs in ("claude[tom]"), the
// Mac's Profiles.spec (app/Sources/Reflex/Profiles.swift:10). Ask.js's spec()
// is this one, so the rail and the Ask bar never disagree.
function spec(kind, profile) {
  var k = String(kind === undefined || kind === null ? "" : kind)
  var p = String(profile === undefined || profile === null ? "" : profile)
  return p === "" ? k : k + "[" + p + "]"
}

// reflexd's status words (daemon/src/model.ts, hc's 7501 words) as marks.
// "unknown" is an agent that has not reported a state (a plain shell, or
// before its first report): idle, as the Mac's Rail.norm draws it. "stopped"
// is an agent hc lost (/api/stopped, below): the empty ring, which Peek also
// draws for a pane that has gone.
function markOf(status) {
  switch (status) {
  case "working": return "working"
  case "blocked": return "waiting"
  case "done":
  case "finished": return "done"
  case "stopped": return "stopped"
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

// The place a pane first got: seen ones keep it, new ones go after them,
// this machine first, then by terminal number; then a pane an agent started
// sits right after its starter (nest, below). The rail's own order (ranked,
// below) is by state; this is what breaks a tie inside a state, and it is
// what the All agents list keeps. (seq changes with every status, so it can't
// be the key.)
function order(previous, agents) {
  var list = Array.isArray(agents) ? agents : []
  // No prototype: a pane may be named "constructor" or "toString".
  var live = Object.create(null)
  for (var i = 0; i < list.length; i++) {
    if (list[i] && validPane(list[i].pane)) live[list[i].pane] = list[i]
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
  return nest(kept.concat(fresh), live)
}

// The listed agent that started `pane`'s, or "": an agent's `hc run` child
// (the Mac's SteadyRows.parent(of:), EdgeStrip.swift:1105). A pane is never
// its own starter, and only a starter reflexd lists counts.
function parentOf(pane, byPane) {
  var a = byPane ? byPane[pane] : null
  var p = a && typeof a.parent === "string" ? a.parent : ""
  return p !== "" && p !== pane && byPane[p] ? p : ""
}

// Each pane followed by the panes it started, theirs after each, the
// starters' own order kept (the Mac's EdgeStrip nest()). A pane whose
// starter is not listed stays where it is, and a ring of panes that started
// each other does not move.
function nest(panes, byPane) {
  var placed = Object.create(null)
  var out = []
  function put(p) {
    if (placed[p]) return
    placed[p] = true
    out.push(p)
    for (var i = 0; i < panes.length; i++) {
      if (!placed[panes[i]] && parentOf(panes[i], byPane) === p) put(panes[i])
    }
  }
  // Start from the panes nothing listed started (the Mac's tops), so a child
  // is never drawn before its starter; a ring of panes that started each
  // other has no top, and is put last in the order it came in.
  for (var j = 0; j < panes.length; j++) if (parentOf(panes[j], byPane) === "") put(panes[j])
  for (var m = 0; m < panes.length; m++) put(panes[m])
  return out
}

// How far in a pane's row goes: its starters, one above the other, that are
// listed; 3 at most (the Mac's SteadyRows.depth, deepest 3).
var MAX_DEPTH = 3

function depthOf(pane, byPane) {
  var d = 0
  var p = pane
  var seen = Object.create(null)
  seen[pane] = true
  while (d < MAX_DEPTH) {
    var up = parentOf(p, byPane)
    if (up === "" || seen[up]) break
    seen[up] = true
    d++
    p = up
  }
  return d
}

// The top starter a drawn bead's run hangs under (Models-1.6): the top
// ancestor in the drawn chain, or "" on a cycle.
function groupRoot(pane, byPane) {
  var p = pane
  var seen = Object.create(null)
  seen[pane] = true
  while (true) {
    var up = parentOf(p, byPane)
    if (up === "") return p
    if (seen[up]) return ""
    seen[up] = true
    p = up
  }
}

// Maximal contiguous runs of >= 2 adjacent beads sharing the same non-empty
// group string, for drawing 1 px link lines on the bar.
function groupRuns(beads) {
  var list = Array.isArray(beads) ? beads : []
  var runs = []
  var curGroup = ""
  var start = -1
  for (var i = 0; i < list.length; i++) {
    var b = list[i]
    var g = b && typeof b.group === "string" ? b.group : ""
    if (g !== "" && g === curGroup) continue
    if (curGroup !== "" && i - 1 > start) runs.push({ group: curGroup, start: start, end: i - 1 })
    curGroup = g
    start = g !== "" ? i : -1
  }
  if (curGroup !== "" && list.length - 1 > start) runs.push({ group: curGroup, start: start, end: list.length - 1 })
  return runs
}

// The repeater rows that are live beads, in bead order. A bead that left stays
// in the model for its fade, so a bead's index and its repeater row differ
// until it goes; every index into the beads maps through this. leaving: a
// list of booleans, one per repeater row.
function liveRows(leaving) {
  var rows = []
  var list = Array.isArray(leaving) ? leaving : []
  for (var i = 0; i < list.length; i++) if (!list[i]) rows.push(i)
  return rows
}

// How an agent that started another is named under it: its spec and folder
// ("pi \u00b7 reflex", or "claude[tom] \u00b7 reflex on work" for another
// machine), never its own title, which names a task and not a harness
// (Models-1.6). The Mac's AgentInfo.label (Models.swift:14-16).
function starterName(ag) {
  if (!ag) return ""
  var parts = [spec(ag.kind || "agent", ag.profile)]
  var folder = folderOf(ag.cwd)
  if (folder !== "") parts.push(folder)
  var m = machineOf(ag.pane)
  return parts.join(" \u00b7 ") + (m !== "" ? " on " + m : "")
}

// An agent's name as the Mac writes it (EdgeStrip.swift:1678, AgentRow.title):
// its own title, or its spec and folder when it never had one.
function titleOf(ag) {
  if (!ag) return ""
  var t = String(ag.title || "").replace(/\s+/g, " ").trim()
  return t !== "" ? t : starterName(ag)
}

// Typing at the bar filters the rail
// ----------------------------------
// The Mac keeps one `filter` string while the pointer is on the rail
// (RailModel.filter, EdgeStrip-2.0/1.8, Panels-1.6): a letter, a digit, a
// space, ".", "_" or "-" appends, Backspace removes the last, Esc clears it,
// and a second Esc puts the rail away (ReflexApp-2.5). Here the string lives in
// Service.qml, one per shell, so every bar copy and every monitor narrows the
// same beads; what it keeps is decided here, in one place the tests cover.
var MAX_QUERY = 40
// The characters the Mac's key handler appends, and nothing else: a query can
// never carry a quote, a slash or a newline into anything that reads it.
var QUERY_CHAR = /^[A-Za-z0-9 ._-]$/

function queryOf(q) {
  return String(q === undefined || q === null ? "" : q).slice(0, MAX_QUERY)
}

// The query with one typed character on the end, or the query as it was when
// that character is not one the filter takes (a ";" or a "/" is ignored, as
// the Mac ignores it rather than swallowing the key), or when it is full.
function filterAdd(query, text) {
  var q = queryOf(query)
  var t = String(text === undefined || text === null ? "" : text)
  if (q.length >= MAX_QUERY || t.length !== 1 || !QUERY_CHAR.test(t)) return q
  return q + t
}

// Backspace: the last character off, and anything else left alone.
function filterTrim(query) {
  return queryOf(query).slice(0, -1)
}

// Whether a bead is what the query keeps. Matches case-insensitively across
// whitespace-separated tokens: every token must appear in title, spec, kind,
// folder, machine, or state word (dropping pane id).
function matches(item, query) {
  var q = queryOf(query).trim().toLowerCase()
  if (q === "") return true
  if (!item) return false
  var tokens = q.split(/\s+/)
  var stateWord = item.starting
    ? "starting"
    : ((item.stopped || item.why !== undefined) ? "stopped" : (item.mark || ""))
  var itemSpec = item.spec || (item.kind ? spec(item.kind, item.profile) : "")
  var parts = [
    item.title || "", itemSpec, item.kind || "", item.folder || "",
    item.machine || "", stateWord
  ]
  var hay = parts.join("\n").toLowerCase()
  for (var i = 0; i < tokens.length; i++) {
    if (tokens[i] !== "" && hay.indexOf(tokens[i]) < 0) return false
  }
  return true
}

// The beads the query keeps, in the order they came in.
function filtered(beads, query) {
  var list = Array.isArray(beads) ? beads : []
  var q = queryOf(query)
  if (q.trim() === "") return list.slice()
  return list.filter(function (b) { return matches(b, q) })
}

// Indices of non-dimmed beads on the rail (what keyboard selection steps over).
function matchingIndices(beads) {
  var list = Array.isArray(beads) ? beads : []
  var out = []
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].dim !== true) out.push(i)
  }
  return out
}

// Keep `sel` when it sits on a matching index; otherwise snap to the first
// matching index, or -1 when nothing matches.
function snapMatch(sel, indices) {
  var list = Array.isArray(indices) ? indices : []
  if (list.length === 0) return -1
  var v = Math.floor(Number(sel))
  if (isFinite(v) && list.indexOf(v) >= 0) return v
  return list[0]
}

// Total agents and matching agents across the rail's beads (counting inside
// folded state chips and the stopped ring).
function foundOf(beads, hasQuery) {
  var list = Array.isArray(beads) ? beads : []
  var q = hasQuery === true
  var n = 0
  var of = 0
  for (var i = 0; i < list.length; i++) {
    var b = list[i]
    if (!b) continue
    if (b.state === true || b.stopped === true) {
      var c = Math.max(0, Math.floor(Number(b.count) || 0))
      of += c
      if (q) n += Math.max(0, Math.floor(Number(b.matches) || 0))
      else n += c
    } else {
      of += 1
      if (b.dim !== true) n += 1
    }
  }
  return { n: n, of: of }
}

// An index into a list of n: 0 for an empty one and never past its end, so a
// bead a filter took away never leaves the selection on one that is not drawn.
function clampIndex(i, n) {
  var c = Math.floor(Number(n) || 0)
  if (c <= 0) return 0
  var v = Math.floor(Number(i))
  if (!isFinite(v) || v < 0) return 0
  return Math.min(c - 1, v)
}

// One key press while the rail holds Find (EdgeStrip-2.0/1.8, Panels-1.6,
// ReflexApp-2.5): first Esc clears the query (leaving the empty Find card
// open) and a second Esc closes Find; Backspace trims; arrows step and wrap
// over matching beads only; Enter opens the selected match; one allowed
// character appends to the query. `matching` may be an array of matching
// bead indices or a count of matching beads.
function beadKeyStep(state, key, matching) {
  var st = state || {}
  var query = queryOf(st.query)
  var shown = st.shown === true
  var indices
  if (Array.isArray(matching)) {
    indices = matching
  } else {
    var cnt = Math.max(0, Math.floor(Number(matching) || 0))
    indices = []
    for (var m = 0; m < cnt; m++) indices.push(m)
  }
  var n = indices.length
  var curRaw = Math.floor(Number(st.sel))
  var curPos = isFinite(curRaw) ? indices.indexOf(curRaw) : -1
  var sel = curPos >= 0 ? indices[curPos] : (n > 0 ? indices[0] : -1)
  var k = String(key === undefined || key === null ? "" : key)
  if (k === "esc") {
    if (query !== "") return { result: "cleared", query: "", sel: sel >= 0 ? sel : 0, shown: true, close: false, open: false }
    return { result: "closed", query: "", sel: 0, shown: false, close: true, open: false }
  }
  if (k === "back") {
    if (query === "") return { result: "empty", query: "", sel: sel, shown: shown, close: false, open: false }
    return { result: "ok", query: filterTrim(query), sel: sel, shown: true, close: false, open: false }
  }
  if (k === "up" || k === "left" || k === "down" || k === "right") {
    if (n === 0) return { result: "empty", query: query, sel: -1, shown: shown, close: false, open: false }
    var delta = (k === "up" || k === "left") ? -1 : 1
    var nextPos = curPos < 0 ? (delta < 0 ? n - 1 : 0) : (curPos + delta + n) % n
    var next = indices[nextPos]
    return { result: (curPos >= 0 && next === indices[curPos] && shown) ? "no such bead" : "moved", query: query, sel: next, shown: true, close: false, open: false }
  }
  if (k === "enter") {
    if (query === "" && !shown) return { result: "idle", query: "", sel: sel, shown: false, close: false, open: false }
    if (n === 0) return { result: "empty", query: query, sel: -1, shown: shown, close: false, open: false }
    return { result: "open", query: query, sel: sel, shown: shown, close: false, open: true }
  }
  var q = filterAdd(query, k)
  if (q === query) return { result: "no such key", query: query, sel: sel, shown: shown, close: false, open: false }
  return { result: "ok", query: q, sel: n > 0 ? indices[0] : -1, shown: true, close: false, open: false }
}

// The footer verb for pressing Enter on the plated bead (Panels-1.6,
// board 17.4): answer / open terminal / open <folder> in <place> /
// resume or dismiss / show all.
function findVerb(bead, placeName, words, opts) {
  if (!bead) return ""
  var w = words || {}
  var o = opts || {}
  var stale = o.stale === true
  if (bead.state === true) {
    if (bead.mark === "waiting") return stale ? "" : (w.answer || "answer")
    return w.showAll || "show all"
  }
  if (bead.stopped === true) return w.resumeOrDismiss || "resume or dismiss"
  if (bead.starting === true) return ""
  if (!stale && bead.mark === "waiting" && bead.askId !== null) return w.answer || "answer"
  if (!stale && (o.hasMoveNote === true || bead.hasMoveNote === true)) return w.moveStatus || "show move status"
  var p = String(placeName === undefined || placeName === null ? "" : placeName).trim()
  var low = p.toLowerCase()
  if (low === "" || low === "attach" || low === "terminal" || low === "the terminal" || low === "open terminal") {
    return w.openTerminal || "open terminal"
  }
  if (bead.folder) {
    return fill(w.openIn || "open {folder} in {place}", { folder: clip(bead.folder, 48), place: clip(p, 32) })
  }
  return fill(w.openInBare || "open in {place}", { place: clip(p, 32) })
}

// Pure content model for the board 17.4 Find card.
// Returns {count, of, countLabel, title, line2, line2Accent, line3, verb, ...}.
function findCard(beads, sel, query, words, opts) {
  var list = Array.isArray(beads) ? beads : []
  var q = queryOf(query).trim()
  var hasQuery = q !== ""
  var w = words || {}
  var o = opts || {}
  var found = foundOf(list, hasQuery)
  var count = found.n
  var of = found.of
  var countLabel = hasQuery
    ? fill(w.of || "{n} of {of}", { n: count, of: of })
    : (of === 1 ? (w.agentOne || "1 agent") : fill(w.agents || "{n} agents", { n: of }))
  var escAction = hasQuery ? (w.clear || "clear") : (w.close || "close")
  var at = snapMatch(sel, matchingIndices(list))
  var bead = at >= 0 && at < list.length ? list[at] : null
  if (hasQuery && (count === 0 || !bead)) {
    return {
      count: count, of: of, countLabel: countLabel, noMatch: true, isAgent: false,
      mark: "", remote: false, kind: "", profile: "", folder: "", meta: "",
      title: fill(w.noMatch || "Nothing on the rail matches \u201c{q}\u201d", { q: q }),
      line2: w.noMatchHint || "backspace trims \u00b7 esc clears",
      line2Accent: false, line3: "", verb: "", escAction: escAction
    }
  }
  if (!bead) {
    return {
      count: count, of: of, countLabel: countLabel, noMatch: true, isAgent: false,
      mark: "", remote: false, kind: "", profile: "", folder: "", meta: "",
      title: w.noAgents || "No agents on the rail",
      line2: w.noAgentsHint || "",
      line2Accent: false, line3: "", verb: "", escAction: escAction
    }
  }
  if (bead.state === true) {
    var chipN = (hasQuery && typeof bead.matches === "number" && bead.matches > 0) ? bead.matches : (bead.count || 0)
    var markWord = w[bead.mark] || String(bead.mark || "")
    return {
      count: count, of: of, countLabel: countLabel, noMatch: false, isAgent: false,
      mark: bead.mark || "idle", remote: false, kind: "", profile: "", folder: "", meta: "",
      title: chipN + " " + markWord,
      line2: bead.mark === "waiting"
        ? (w.chipWaitingHint || "enter answers the newest question")
        : (w.chipHint || "enter shows them all, filtered"),
      line2Accent: false, line3: "", verb: findVerb(bead, "", w, { stale: o.stale === true }), escAction: escAction
    }
  }
  if (bead.stopped === true) {
    var ringN = (hasQuery && typeof bead.matches === "number" && bead.matches > 0) ? bead.matches : (bead.count || 0)
    var ringWords = {
      restart: w.ringRestart || "lost when hc restarted",
      crashed: w.crashed || "crashed",
      holderLost: w.holderLost || "lost with herdr-core",
      shutdown: w.shutdown || "lost at shutdown"
    }
    return {
      count: count, of: of, countLabel: countLabel, noMatch: false, isAgent: false,
      mark: "stopped", remote: false, kind: "", profile: "", folder: "", meta: "",
      title: fill(w.stoppedCount || "{n} stopped", { n: ringN }),
      line2: whyWord(bead.why || "", ringWords),
      line2Accent: false, line3: "", verb: findVerb(bead, "", w), escAction: escAction
    }
  }
  var kind = clip(bead.kind || "agent", 24)
  var profile = clip(bead.profile || "", 64)
  var folder = clip(bead.folder || "", 48)
  var title = clip(bead.spec || spec(kind, profile), 40) + (folder !== "" ? " \u00b7 " + folder : "")
  var sinceMs = Math.max(0, Number(o.sinceMs) || 0)
  var st = bead.starting ? (w.starting || "starting") : (w[bead.mark] || bead.mark || "idle")
  var waitAge = bead.mark === "waiting" && typeof bead.waitedMs === "number" ? age(bead.waitedMs + sinceMs) : ""
  var meta = bead.machine
    ? clip(bead.machine, 64) + " \u00b7 " + (waitAge !== "" ? waitAge : st)
    : (waitAge !== "" ? st + " " + waitAge : st)
  var qRaw = typeof o.question === "string" ? o.question : (typeof bead.question === "string" ? bead.question : "")
  var qLine = String(qRaw).split("\n")[0].replace(/\s+/g, " ").trim()
  var line2 = ""
  var line2Accent = false
  if (bead.mark === "waiting" && qLine !== "") {
    line2 = clip(qLine, 120)
    line2Accent = true
  } else if (bead.title) {
    line2 = clip(String(bead.title).replace(/\s+/g, " ").trim(), 120)
  }
  var line3 = ""
  if (bead.away === true && bead.machine) {
    line3 = clip(fill(w.away || "{machine} isn\u2019t connected", { machine: clip(bead.machine, 64) }), 120)
  } else if (bead.startedBy) {
    line3 = clip("\u21b3 " + fill(w.startedBy || "started by {title}", { title: bead.startedBy }), 120)
  }
  var placeName = o.placeName !== undefined ? o.placeName : (w.placeName || "")
  return {
    count: count, of: of, countLabel: countLabel, noMatch: false, isAgent: true,
    mark: bead.mark || "idle", remote: !!bead.machine, kind: kind, profile: profile, folder: folder,
    meta: meta, title: title, line2: line2, line2Accent: line2Accent, line3: line3,
    verb: findVerb(bead, placeName, w, { hasMoveNote: o.hasMoveNote === true, stale: o.stale === true }), escAction: escAction
  }
}

// Missing hold
// ------------
// herdr-core leaves a machine out of its list for a poll or a few (a busy
// sandbox answers slowly) while still calling it connected, so its agents
// would vanish though their terminals stream on, and the machine would look
// idle (MissingHold.swift:10). A connected machine that listed agents and now
// lists none keeps them as last seen, up to 90 s; past that it really has
// none. A pane dropped on purpose is forgotten at once, so it never comes
// back as a phantom for the rest of the window: one closed here
// (Service.qml closeAgent) or one probed with `hc get` and found ended
// (paneGone below, MissingHold.swift:38).
//
// The map Service.qml keeps is three plain maps: lastOn (machine -> its
// agents as last seen), since (machine -> when its list first came back
// empty) and forgot (pane -> when it was dropped). Nothing here mutates:
// each call returns a fresh map, so a QML binding sees a new value.
var HOLD_MS = 90 * 1000
// reflexd's own hold on a machine whose terminals vanished is the same 90 s
// (daemon/src/main.ts, TRANSIENT_MISSING_MS), and its closedPanes window is the
// same 30 s. Past both, a pane closed here while another agent on that machine
// vanished uncounted can come back on the bar until reflexd gives the machine
// up; closing it again drops it for good.
var FORGET_MS = 30 * 1000

function emptyHold() {
  return { lastOn: Object.create(null), since: Object.create(null), forgot: Object.create(null) }
}

function mapOf(v) {
  return v && typeof v === "object" ? v : Object.create(null)
}

// The machines reflexd calls connected (/api/config's machineStates, read by
// Ask.machinesOf): the only ones a hold may keep (MissingHold.apply's
// `connected`, MissingHold.swift:41). A machine it does not name is not one.
function connectedOf(machines) {
  var out = []
  var list = Array.isArray(machines) ? machines : []
  for (var i = 0; i < list.length; i++) {
    var m = list[i]
    if (m && typeof m.name === "string" && m.name !== "" && m.state === "connected") out.push(m.name)
  }
  return out
}

// Which machines have no tunnel, as the Mac reads its machine rows: a bead of
// one is drawn faded and says what it shows is the last seen
// (MachinesModel.away, Machines.swift:38). A machine the list does not name,
// or names with no state, is not away: nothing said its tunnel is down.
function awayOf(machines) {
  var out = Object.create(null)
  var list = Array.isArray(machines) ? machines : []
  for (var i = 0; i < list.length; i++) {
    var m = list[i]
    if (!m || typeof m.name !== "string" || m.name === "" || m.state === "connected" || m.state === "") continue
    out[m.name] = true
  }
  return out
}

// The toast for an open that failed (boards 8 and 17.3): title and body. A
// machine that is away says so and that its beads come back; a shell is "a
// shell"; any other place names the folder it was to open.
function openFailure(o, words) {
  var w = words || {}
  var machine = String(o.machine || "")
  if (machine !== "" && o.away === true) {
    return {
      title: fill(w.couldNotOpenAgent || "Couldn't open {name} on {machine}", { name: clip(o.spec || o.place, 48), machine: machine }),
      body: fill(w.awayBody || "{machine} isn\u2019t connected. Its beads light up again when it is.", { machine: machine })
    }
  }
  var title
  var shell = o.shell === true
  var folder = clip(o.folder, 48)
  if (shell) {
    title = machine !== ""
      ? fill(w.couldNotOpenShellMachine || "Couldn't open a shell on {machine}", { machine: machine })
      : (w.couldNotOpenShell || "Couldn't open a shell")
  } else if (folder !== "") {
    title = machine !== ""
      ? fill(w.couldNotOpenInMachine || "Couldn't open {folder} in {place} on {machine}", { folder: folder, place: clip(o.place, 32), machine: machine })
      : fill(w.couldNotOpenIn || "Couldn't open {folder} in {place}", { folder: folder, place: clip(o.place, 32) })
  } else {
    title = machine !== ""
      ? fill(w.couldNotOpenMachine || "Couldn't open {name} on {machine}", { name: clip(o.place, 32), machine: machine })
      : fill(w.couldNotOpen || "Couldn't open {name}", { name: clip(o.place, 32) })
  }
  return { title: title, body: clip(o.why, 160) }
}

// The agents held for a machine, and their panes (what Service.qml probes).
function heldOn(hold, machine) {
  var xs = mapOf(hold && hold.lastOn)[String(machine || "")]
  return Array.isArray(xs) ? xs.slice() : []
}

function heldPanes(hold, machine) {
  var xs = heldOn(hold, machine)
  var out = []
  for (var i = 0; i < xs.length; i++) if (xs[i] && validPane(xs[i].pane)) out.push(xs[i].pane)
  return out
}

// Every pane currently held for a missing machine (the e2e and the probes read it).
function holdPanes(hold) {
  var out = []
  var since = mapOf(hold && hold.since)
  var machines = Object.keys(since)
  for (var i = 0; i < machines.length; i++) out = out.concat(heldPanes(hold, machines[i]))
  return out
}

// The machines currently missing and held (active holds in hold.since),
// and the panes kept out of the merges.
function holdMachines(hold) {
  return Object.keys(mapOf(hold && hold.since))
}

function holdForgot(hold) {
  return Object.keys(mapOf(hold && hold.forgot))
}

// What to draw and what to keep: `agents` plus those held for a connected
// machine it left out (MissingHold.apply, MissingHold.swift:41). `started`
// counts, per machine, the agents a hold began with, so Service.qml probes
// exactly those (MissingHold-1.1). A pane that is not a valid address, or one
// dropped on purpose, is in neither list.
function holdApply(hold, agents, machines, now) {
  var h = hold && hold.lastOn ? hold : emptyHold()
  var t = typeof now === "number" && isFinite(now) ? now : 0
  var list = Array.isArray(agents) ? agents : []
  var conn = Object.create(null)
  var names = Array.isArray(machines) ? machines : []
  for (var c = 0; c < names.length; c++) {
    if (typeof names[c] === "string" && names[c] !== "") conn[names[c]] = true
  }
  var forgot = Object.create(null)
  var wasForgot = mapOf(h.forgot)
  for (var fp in wasForgot) {
    var at = wasForgot[fp]
    if (typeof at === "number" && t - at < FORGET_MS) forgot[fp] = at
  }
  var listed = Object.create(null)
  var listedAgents = []
  for (var i = 0; i < list.length; i++) {
    var a = list[i]
    if (!a || !validPane(a.pane) || forgot[a.pane] !== undefined) continue
    listedAgents.push(a)
    var m = machineOf(a.pane)
    if (m === "") continue
    if (!listed[m]) listed[m] = []
    listed[m].push(a)
  }
  var out = listedAgents.slice()
  var lastOn = Object.create(null)
  var since = Object.create(null)
  var started = Object.create(null)
  // Listed: not missing, so the next gap is timed from its own start.
  for (var lm in listed) lastOn[lm] = listed[lm]
  var was = mapOf(h.lastOn)
  var wasSince = mapOf(h.since)
  for (var mm in was) {
    var kept = was[mm]
    if (!Array.isArray(kept) || kept.length === 0 || listed[mm] || conn[mm] !== true) continue
    var from = wasSince[mm]
    var fresh = typeof from !== "number" || !isFinite(from) || from > t
    if (fresh) from = t
    // Past the limit it really has none, and the hold goes with it.
    if (!fresh && t - from >= HOLD_MS) continue
    var xs = []
    for (var k = 0; k < kept.length; k++) {
      var x = kept[k]
      if (!x || !validPane(x.pane) || forgot[x.pane] !== undefined) continue
      xs.push(x)
    }
    if (xs.length === 0) continue
    since[mm] = from
    lastOn[mm] = xs
    if (fresh) started[mm] = xs.length
    out = out.concat(xs)
  }
  return { hold: { lastOn: lastOn, since: since, forgot: forgot }, agents: out, listed: listedAgents, started: started }
}

// Drop one pane from every machine's held set, and keep it out of the merges
// for a while (MissingHold.forget, MissingHold.swift:18): a pane closed on
// purpose must not come back as a phantom for the rest of the window.
function holdForget(hold, pane, now) {
  var h = hold && hold.lastOn ? hold : emptyHold()
  var p = String(pane || "")
  var forgot = Object.create(null)
  var wasForgot = mapOf(h.forgot)
  for (var f in wasForgot) forgot[f] = wasForgot[f]
  if (p !== "") forgot[p] = typeof now === "number" && isFinite(now) ? now : 0
  var lastOn = Object.create(null)
  var since = Object.create(null)
  var was = mapOf(h.lastOn)
  var wasSince = mapOf(h.since)
  for (var m in was) {
    var xs = was[m]
    if (!Array.isArray(xs)) continue
    var kept = []
    for (var i = 0; i < xs.length; i++) if (xs[i] && xs[i].pane !== p) kept.push(xs[i])
    // Nothing left: the machine's hold goes too.
    if (kept.length === 0) continue
    lastOn[m] = kept
    if (typeof wasSince[m] === "number") since[m] = wasSince[m]
  }
  return { lastOn: lastOn, since: since, forgot: forgot }
}

// Drop a machine's hold (paused, turned off, or removed from the list):
// MissingHold.forgetMachine.
function holdForgetMachine(hold, machine) {
  var h = hold && hold.lastOn ? hold : emptyHold()
  var m = String(machine || "")
  var lastOn = Object.create(null)
  var was = mapOf(h.lastOn)
  for (var k in was) if (k !== m) lastOn[k] = was[k]
  var since = Object.create(null)
  var wasSince = mapOf(h.since)
  for (var s in wasSince) if (s !== m) since[s] = wasSince[s]
  var forgot = Object.create(null)
  var wasForgot = mapOf(h.forgot)
  for (var f in wasForgot) forgot[f] = wasForgot[f]
  return { lastOn: lastOn, since: since, forgot: forgot }
}

// The state with a connected missing machine's held agents in it (view's hold
// argument), deduped by pane: only machines actively held in missing.since
// that are connected in machines and have no listed agents in state.agents are
// merged. A Service.qml that already merged them changes nothing here.
function withHeld(state, missing, machines) {
  if (!state || !Array.isArray(state.agents) || !missing || !missing.lastOn || !missing.since) return state
  var conn = Object.create(null)
  var names = connectedOf(machines)
  for (var c = 0; c < names.length; c++) conn[names[c]] = true
  var have = Object.create(null)
  var listedMachines = Object.create(null)
  var agents = []
  for (var i = 0; i < state.agents.length; i++) {
    var a = state.agents[i]
    if (!a) continue
    agents.push(a)
    if (validPane(a.pane)) {
      have[a.pane] = true
      var am = machineOf(a.pane)
      if (am !== "") listedMachines[am] = true
    }
  }
  var added = []
  var was = mapOf(missing.lastOn)
  var since = mapOf(missing.since)
  var sinceKeys = Object.keys(since)
  var forgot = mapOf(missing.forgot)
  for (var si = 0; si < sinceKeys.length; si++) {
    var m = sinceKeys[si]
    if (typeof since[m] !== "number" || !isFinite(since[m]) || conn[m] !== true || listedMachines[m]) continue
    var xs = was[m]
    if (!Array.isArray(xs)) continue
    for (var j = 0; j < xs.length; j++) {
      var h = xs[j]
      if (!h || !validPane(h.pane) || have[h.pane] || forgot[h.pane] !== undefined) continue
      have[h.pane] = true
      added.push(h)
    }
  }
  if (added.length === 0) return state
  var next = {}
  for (var k in state) next[k] = state[k]
  next.agents = agents.concat(added)
  return next
}

// Probing a held pane
// -------------------
// A pane the rail holds is asked about directly, so a remote one that really
// ended, was closed elsewhere, or fell back to a plain shell leaves at once
// instead of sitting in the held list for the 90 s (MissingHold-1.1).

// The shells a terminal falls back to: what the Mac's isEndedOrShell tests
// against (Client.swift:618).
var SHELLS = ["zsh", "bash", "sh", "fish", "dash", "ksh", "tcsh", "nu", "login"]

// `hc get <pane> --json`'s answer, parsed; null for anything else (a core or a
// machine that did not answer at all), which is not an answer about the pane.
function paneJson(text) {
  var s = typeof text === "string" ? text : ""
  if (s === "" || s.length > 256 * 1024) return null
  var v
  try { v = JSON.parse(s) } catch (e) { return null }
  return v && typeof v === "object" && !Array.isArray(v) ? v : null
}

// It really ended: herdr-core says not_found, or finished, or the pane is back
// at a plain shell with nothing reported (the Mac's isEndedOrShell,
// Client.swift:624). Any other answer, or none, keeps the pane held.
function paneGone(v) {
  if (!v || typeof v !== "object") return false
  var err = v.error
  if (err && typeof err === "object") {
    var data = err.data
    var kind = typeof err.kind === "string" ? err.kind : (data && typeof data.kind === "string" ? data.kind : "")
    return kind === "not_found"
  }
  var state = typeof v.state === "string" ? v.state : ""
  if (state === "") return false
  if (state !== "live") return true
  var app = v.status && typeof v.status === "object" && typeof v.status.app === "string" ? v.status.app : ""
  if (app !== "") return false
  var fg = v.foreground
  if (!fg || typeof fg !== "object" || !Array.isArray(fg.argv) || fg.argv.length === 0) return false
  var first = String(fg.argv[0])
  var cut = first.lastIndexOf("/")
  var name = cut < 0 ? first : first.slice(cut + 1)
  if (name.charAt(0) === "-") name = name.slice(1)
  return SHELLS.indexOf(name) >= 0
}

// The rail as drawn. Up to MAX_BEADS agents get a bead each. Past that, done
// and idle fold first into one chip per state with its count; working folds
// only when waiting and working alone pass MAX_BEADS, and waiting folds last
// (a waiting bead is where a click answers the question). A chip says how
// many and opens the whole list, so the bar cannot grow and no agent slips off
// the count (board 17.1). Inside a state the panes switched to last come
// first (recents, Service.qml's).
//
// held: the beads last drawn before reflexd went away ({beads, more}), kept
// by Service.qml for up to 15 s. While nothing live replaces them, they
// draw dimmed (stale) instead of the rail flashing empty: reflexd down, or
// back but listing no agents yet (it takes 3 to 8 s after a restart).
//
// herdr: whether hc (herdr-core) answers, as reflexd reports it
// (daemon/src/core.ts onPolled, the Mac's Models.swift herdrOK). False while
// reflexd is up means new sessions and resume will fail, so the rail warns
// (BarWidget's coreDown). No state yet is not a warning: the field only
// means something once reflexd has said it.
//
// starting: sessions started from the Ask bar with no agent yet
// (Ask.starting: {id, kind, folder, machine}), drawn first as working
// beads with no pane, starting: true, until their agent shows.
//
// stopped: the agents hc lost, as stoppedRows() reads them; they count as
// content, so a rail of only lost agents never says "no agents" (the Mac's
// MenuBar-1.4).
//
// machines: /api/config's machine list ({name, state}), as Ask.machinesOf
// reads it. A bead on a machine whose tunnel is down is drawn faded and says
// what it shows is the last seen (EdgeStrip-1.1).
//
// missing: the per-machine hold map (the MissingHold section above:
// emptyHold, holdApply, holdForget). A machine it holds draws its agents as
// last seen, so a connected machine that listed them and now lists none does
// not empty its beads for a poll (Client-2.4).
// query: what was typed at the bar (the Filter section above). It narrows what
// is drawn, and a query that keeps nothing really draws nothing: the held
// beads are the answer for a machine that went quiet, not for your typing.
// frozenKeys: optional array of beadKey(b) strings snapshotted when freeze turns
// on; preserves that order, drops disappeared beads, and inserts newly arrived
// beads right before the stopped ring.
function beadKey(b) {
  if (!b || typeof b !== "object") return ""
  if (typeof b.pane === "string" && b.pane !== "") return b.pane
  if (typeof b.key === "string" && b.key !== "") return b.key
  if (b.state === true && b.mark) return "state:" + String(b.mark)
  if (b.stopped === true) return "stopped"
  return ""
}

function freeze(beads, frozenKeys) {
  var list = Array.isArray(beads) ? beads : []
  if (!Array.isArray(frozenKeys)) return list.slice()
  var byKey = Object.create(null)
  var unkeyed = []
  for (var i = 0; i < list.length; i++) {
    var b = list[i]
    var k = beadKey(b)
    if (k !== "" && !(k in byKey)) byKey[k] = b
    else if (k === "") unkeyed.push(b)
  }
  var used = Object.create(null)
  var kept = []
  for (var j = 0; j < frozenKeys.length; j++) {
    var fk = String(frozenKeys[j] || "")
    if (fk !== "" && (fk in byKey) && !used[fk]) {
      used[fk] = true
      kept.push(byKey[fk])
    }
  }
  var fresh = []
  var freshRings = []
  for (var m = 0; m < list.length; m++) {
    var item = list[m]
    var ik = beadKey(item)
    if (ik === "" || used[ik]) continue
    used[ik] = true
    if (item && item.stopped === true) freshRings.push(item)
    else fresh.push(item)
  }
  if (fresh.length > 0) {
    var ringAt = -1
    for (var r = 0; r < kept.length; r++) {
      if (kept[r] && kept[r].stopped === true) {
        ringAt = r
        break
      }
    }
    if (ringAt >= 0) {
      kept = kept.slice(0, ringAt).concat(fresh).concat(kept.slice(ringAt))
    } else {
      kept = kept.concat(fresh)
    }
  }
  if (freshRings.length > 0) kept = kept.concat(freshRings)
  if (unkeyed.length > 0) kept = kept.concat(unkeyed)
  return kept
}

function bgBeadsOf(pasts, away, query, hasQuery) {
  var list = Array.isArray(pasts) ? pasts : []
  var out = []
  var seen = Object.create(null)
  for (var i = 0; i < list.length; i++) {
    var p = list[i]
    if (!p || p.state !== "running" || p.agent !== "claude") continue
    var id = String(p.id || "")
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) || seen[id]) continue
    seen[id] = true
    var machine = clip(p.machine || "", 64)
    var profile = clip(p.profile || "", 64)
    var bead = {
      pane: "", key: "bg:" + id, bg: true, sessionId: id,
      machine: machine, kind: "claude",
      profile: profile,
      spec: clip(p.spec || spec("claude", profile), 40),
      folder: clip(p.folder || folderOf(p.cwd), 48),
      cwd: String(p.cwd || ""),
      mark: "working", askId: null, waitedMs: null
    }
    var title = String(p.title || "").replace(/\s+/g, " ").trim()
    if (title !== "") bead.title = clip(title, 48)
    if (machine !== "" && away && away[machine] === true) bead.away = true
    if (hasQuery) bead.dim = !matches(bead, query)
    out.push(bead)
  }
  return out
}

function view(state, ord, connected, held, starting, stopped, recents, machines, missing, query, frozenKeys, bg) {
  var st = withHeld(state, missing, machines)
  // The held agents a state merged in bring their own places: a caller that
  // passes an order built from the raw state still draws them.
  var places = st === state ? ord : order(ord, st.agents)
  var out = live(st, places, connected, starting, stopped, recents, machines, query, bg)
  if (out.beads.length > 0 || out.more > 0) {
    if (Array.isArray(frozenKeys) && out.beads.length > 0) out.beads = freeze(out.beads, frozenKeys)
    return out
  }
  if (queryOf(query).trim() !== "") return out
  if (!held || !Array.isArray(held.beads) || held.beads.length + (held.more || 0) === 0) return out
  return {
    beads: held.beads, more: held.more || 0, down: out.down, stale: true,
    inboxCount: out.inboxCount, asks: out.asks, posts: out.posts, urgent: out.urgent, herdr: out.herdr,
    found: foundOf(held.beads, false)
  }
}

function live(state, ord, connected, starting, stopped, recents, machines, query, bg) {
  var out = { beads: [], more: 0, down: !connected, stale: false, inboxCount: 0, asks: 0, posts: 0, urgent: 0, herdr: true, found: { n: 0, of: 0 } }
  if (!connected || !state || !Array.isArray(state.agents)) return out
  // Only a state reflexd sent that says the core is down is a warning.
  out.herdr = state.herdr !== false
  // The machines with no tunnel: their beads are faded below.
  var away = awayOf(machines)

  var byPane = Object.create(null)
  for (var i = 0; i < state.agents.length; i++) {
    var a = state.agents[i]
    if (a && validPane(a.pane)) byPane[a.pane] = a
  }

  var asks = asksOf(state.inbox)
  // What waits for you, as the Mac counts it (Client.inboxBadgeCount,
  // Client.swift:643): live questions plus open For You posts.
  var badge = badgeOf(state)
  out.inboxCount = badge.count
  out.asks = badge.asks
  out.posts = badge.posts
  out.urgent = badge.urgent

  var starts = []
  var startList = Array.isArray(starting) ? starting : []
  for (var s = 0; s < startList.length; s++) {
    if (!startList[s]) continue
    starts.push({
      pane: "", key: "start:" + clip(startList[s].id, 24), starting: true,
      machine: clip(startList[s].machine, 64), kind: clip(startList[s].kind || "agent", 24),
      profile: "", spec: clip(spec(startList[s].kind || "agent", ""), 40),
      folder: clip(startList[s].folder, 48),
      mark: "working", askId: null, waitedMs: null
    })
  }
  // A start on a machine that is away is faded like an agent there, and its
  // tooltip says why: the place is unreachable, not the session gone.
  for (var sa = 0; sa < starts.length; sa++) {
    if (starts[sa].machine !== "" && away[starts[sa].machine] === true) starts[sa].away = true
  }
  var q = queryOf(query).trim()
  var hasQuery = q !== ""
  if (hasQuery) {
    for (var sm = 0; sm < starts.length; sm++) starts[sm].dim = !matches(starts[sm], q)
  }
  var o = Array.isArray(ord) ? ord : []
  var liveBeads = []
  for (var j = 0; j < o.length; j++) {
    var ag = byPane[o[j]]
    if (!ag) continue
    var ask = asks[ag.pane]
    var bead = {
      pane: ag.pane,
      machine: machineOf(ag.pane),
      kind: clip(ag.kind || "agent", 24),
      // The profile it runs in, kept whole for scoping, and the spec that
      // names it in a label ("claude[tom]").
      profile: clip(ag.profile ? String(ag.profile) : "", 64),
      spec: clip(spec(ag.kind || "agent", ag.profile ? String(ag.profile) : ""), 40),
      folder: clip(folderOf(ag.cwd), 48),
      mark: markOf(ag.status),
      askId: ask ? ask.id : null,
      // How long it has waited on you, by reflexd's clock (now and the ask's
      // at are both its milliseconds); the widget adds the time since.
      waitedMs: ask && typeof ask.at === "number" && typeof state.now === "number" ? Math.max(0, state.now - ask.at) : null
    }
    if (ag.status === "unknown") bead.status = "unknown"
    // Its own name, when it has one: the Mac narrows its list on the agent's
    // title too (passes(_:)), so the bar does. A bead with no title of its own
    // keeps no field, as it is named by its spec and folder (titleOf).
    var t = String(ag.title || "").replace(/\s+/g, " ").trim()
    if (t !== "") bead.title = clip(t, 48)
    liveBeads.push(bead)
  }
  // A bead of a machine whose tunnel is down says so: only "away" is set,
  // so a bead on a machine that is up keeps no extra field.
  for (var b = 0; b < liveBeads.length; b++) {
    if (liveBeads[b].machine !== "" && away[liveBeads[b].machine] === true) liveBeads[b].away = true
  }
  // What the query misses is dimmed, not removed, so the rail keeps its width
  // and position under the pointer while finding (EdgeStrip-2.0, board 17.4).
  if (hasQuery) {
    for (var bm = 0; bm < liveBeads.length; bm++) liveBeads[bm].dim = !matches(liveBeads[bm], q)
  }
  var bgBeads = bgBeadsOf(bg, away, q, hasQuery)
  var ordered = ranked(liveBeads, o, recents)
  var folded = foldedMarks(starts.concat(ordered).concat(bgBeads))
  if (folded === null) {
    out.beads = starts.concat(nestBeads(ordered, byPane)).concat(bgBeads)
  } else {
    var chipped = []
    var kept = []
    var shownByPane = Object.create(null)
    for (var ko = 0; ko < ordered.length; ko++) {
      if (folded[ordered[ko].mark] === true) {
        chipped.push(ordered[ko])
      } else {
        kept.push(ordered[ko])
        shownByPane[ordered[ko].pane] = byPane[ordered[ko].pane]
      }
    }
    var keptStarts = []
    for (var ks = 0; ks < starts.length; ks++) {
      if (folded[starts[ks].mark] === true) chipped.push(starts[ks])
      else keptStarts.push(starts[ks])
    }
    var keptBg = []
    for (var kb = 0; kb < bgBeads.length; kb++) {
      if (folded[bgBeads[kb].mark] === true) chipped.push(bgBeads[kb])
      else keptBg.push(bgBeads[kb])
    }
    out.beads = keptStarts.concat(nestBeads(kept, shownByPane)).concat(keptBg).concat(stateRows(chipped, q))
  }
  // The lost agents are one folded ring after the live beads, and the live
  // beads never move for it: non-matches set `dim` and narrow `matches`.
  var ring = stoppedBead(stopped, q)
  if (ring) out.beads = out.beads.concat([ring])
  out.found = foundOf(out.beads, hasQuery)
  return out
}

// The rail's order: waiting, working, done, idle (markRank), and inside a
// state the panes switched to last first (Service.qml's recents, the Mac's
// Recents), then the place a pane first got (order), then its id, so the
// order never depends on the order reflexd listed them in.
function ranked(beads, ord, recents) {
  var recent = Object.create(null)
  var r = Array.isArray(recents) ? recents : []
  for (var i = 0; i < r.length; i++) {
    if (typeof r[i] !== "string" || r[i] === "") continue
    if (!(r[i] in recent)) recent[r[i]] = i
  }
  var place = Object.create(null)
  var o = Array.isArray(ord) ? ord : []
  for (var j = 0; j < o.length; j++) if (!(o[j] in place)) place[o[j]] = j
  function at(map, pane) {
    return pane !== "" && pane in map ? map[pane] : Number.MAX_SAFE_INTEGER
  }
  return beads.slice().sort(function (a, b) {
    var d = markRank(a.mark) - markRank(b.mark)
    if (d !== 0) return d
    d = at(recent, a.pane) - at(recent, b.pane)
    if (d !== 0) return d
    d = at(place, a.pane) - at(place, b.pane)
    if (d !== 0) return d
    return comparePanes(a.pane, b.pane)
  })
}

// The beads in the rail's order, with the panes a starter drew put directly
// under it (EdgeStrip nest), each saying how deep it sits, which agent
// started it, and the run it belongs to. A bead's pane is the only part
// matched, so a state row or a start (pane "") keeps its place.
function nestBeads(beads, byPane) {
  var list = Array.isArray(beads) ? beads : []
  var live = byPane || Object.create(null)
  var shown = Object.create(null)
  var byId = Object.create(null)
  var panes = []
  for (var i = 0; i < list.length; i++) {
    if (!list[i] || list[i].pane === "") continue
    var p = list[i].pane
    byId[p] = list[i]
    if (live[p]) shown[p] = live[p]
    panes.push(p)
  }
  var placed = nest(panes, shown)
  var roots = Object.create(null)
  var counts = Object.create(null)
  for (var k = 0; k < placed.length; k++) {
    var r = groupRoot(placed[k], shown)
    roots[placed[k]] = r
    if (r !== "") counts[r] = (counts[r] || 0) + 1
  }
  var out = []
  for (var j = 0; j < placed.length; j++) {
    var b = byId[placed[j]]
    var up = parentOf(placed[j], live)
    b.depth = depthOf(placed[j], shown)
    // What started it, as its spec and folder: a starter's own title names
    // its task, and two children of two claudes would read the same.
    b.startedBy = up === "" ? "" : clip(starterName(live[up]), 48)
    // The run it hangs under, for the 3 px gap and the link line the bar
    // draws between a drawn starter and its drawn children (Models-1.6).
    var root = roots[placed[j]]
    if (root !== "" && counts[root] >= 2) b.group = root
    else delete b.group
    out.push(b)
  }
  return out
}

// The bar's glyph line, where beads, chips, badges and counts centre (board
// Kit: "centred on the bar glyph line (y 10.5)"). Paper's bead frames are the
// top 21 px of its 26 px bar; scaled to the bar's real height, so a smaller
// bar (font base-size 10, about 21.7 px) keeps the same place.
function glyphLine(barHeight) {
  var h = Number(barHeight)
  return h > 0 ? h * 21 / 52 : 0
}

// The marks that fold into a chip, or null while everyone keeps a bead.
function foldedMarks(beads) {
  if (beads.length <= MAX_BEADS) return null
  var waiting = 0
  var working = 0
  var folded = Object.create(null)
  var chips = 0
  for (var i = 0; i < beads.length; i++) {
    var m = beads[i].mark
    if (m === "waiting") waiting++
    else if (m === "working") working++
    else if (folded[m] !== true) {
      folded[m] = true
      chips++
    }
  }
  // A chip is drawn in place of its beads, so what is drawn is the beads
  // that stay plus one chip per folded state; never more than MAX_BEADS.
  if (waiting + working + chips > MAX_BEADS) {
    folded.working = true
    chips++
    working = 0
  }
  if (waiting + working + chips > MAX_BEADS) folded.waiting = true
  return folded
}

// One row per state with its count (and match count when Find has a query),
// in the order the rail draws states.
function stateRows(beads, query) {
  var q = queryOf(query).trim()
  var hasQuery = q !== ""
  var counts = Object.create(null)
  var matchCounts = Object.create(null)
  var order = []
  var list = Array.isArray(beads) ? beads : []
  for (var i = 0; i < list.length; i++) {
    var b = list[i]
    var m = String((b && b.mark) || "idle")
    var hit = !hasQuery || matches(b, q)
    if (!(m in counts)) {
      counts[m] = 1
      matchCounts[m] = hit ? 1 : 0
      order.push(m)
    } else {
      counts[m]++
      if (hit) matchCounts[m]++
    }
  }
  order.sort(function (a, b) { return markRank(a) - markRank(b) })
  var out = []
  for (var j = 0; j < order.length; j++) {
    var mark = order[j]
    var row = {
      pane: "", key: "state:" + mark, state: true, count: counts[mark], matches: matchCounts[mark],
      mark: mark, machine: "", kind: "", folder: "", askId: null, waitedMs: null
    }
    if (hasQuery) row.dim = matchCounts[mark] === 0
    out.push(row)
  }
  return out
}

// A state row's tooltip: two lines: "<n> <mark>\n<hint>". words holds the
// state word per mark ({working, waiting, done, idle, stopped}), plus
// hintWaiting / hintAll.
function stateTip(row, words) {
  if (!row || row.state !== true) return ""
  var w = words || {}
  var n = Math.max(1, Math.floor(Number(row.count) || 0))
  var mark = w[row.mark] || String(row.mark || "")
  var hint = row.mark === "waiting"
    ? (w.hintWaiting || "click to answer them in turn")
    : (w.hintAll || "click to see them all")
  return clip(n + " " + mark + "\n" + hint, 160)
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

// A route item: reflexd asking where a request should go. It has no pane
// (reflexd posts it with kind "route" and pane ""), so asksOf never gives it
// a bead; Peek shows it keyed by its item id. The newest when no id
// is given (reflexd puts new items first), null when there is none.
function routeOf(inbox, itemId) {
  var list = Array.isArray(inbox) ? inbox : []
  for (var i = 0; i < list.length; i++) {
    var it = list[i]
    if (!it || it.kind !== "route" || typeof it.id !== "number" || !(it.id > 0)) continue
    if (itemId === undefined || it.id === itemId) return it
  }
  return null
}

// The waiting queue (EdgeStrip-4.5, 2.1, MenuBar-1.3)
// ---------------------------------------------------
// The Mac counts the inbox's questions and indexes the card among them
// (EdgeStrip.swift:474), so with three agents asking the card can say which
// one you are on and Tab walks them. Here one question per pane, newest
// first, the way asksOf reads them. A route pick is keyed by item id and is
// not a pane's question, so it is not one of these dots.

// Every question waiting on you, one per pane, in the inbox's own order, or
// in the rail's when railOrder (the panes of the beads, left to right) is
// given: board 17.5's "newest question first, the rail's waiting order", so
// Tab steps to the next bead along. A pane the rail does not draw goes last.
function questions(inbox, railOrder) {
  var asks = asksOf(inbox)
  var list = Array.isArray(inbox) ? inbox : []
  var out = []
  for (var i = 0; i < list.length; i++) {
    var it = list[i]
    if (it && it.kind === "ask" && validPane(it.pane) && typeof it.id === "number" && asks[it.pane] === it) out.push(it)
  }
  if (!Array.isArray(railOrder) || railOrder.length === 0) return out
  var place = Object.create(null)
  for (var j = 0; j < railOrder.length; j++) if (typeof railOrder[j] === "string" && !(railOrder[j] in place)) place[railOrder[j]] = j
  var keyed = out.map(function (q, n) { return { q: q, n: n, k: q.pane in place ? place[q.pane] : Number.MAX_SAFE_INTEGER } })
  keyed.sort(function (a, b) { return a.k !== b.k ? (a.k < b.k ? -1 : 1) : a.n - b.n })
  return keyed.map(function (e) { return e.q })
}

// The pane with the newest waiting question directly from state (used when
// waiting agents are folded into the state:waiting chip). Youngest wait wins
// (smallest waitedMs / largest ask.at), breaking ties in rail order.
function newestWaiting(state, ord, recents) {
  var asks = asksOf(state && state.inbox)
  var agents = state && Array.isArray(state.agents) ? state.agents : []
  var candidates = []
  for (var i = 0; i < agents.length; i++) {
    var a = agents[i]
    if (!a || !validPane(a.pane) || markOf(a.status) !== "waiting") continue
    var ask = asks[a.pane]
    if (!ask) continue
    candidates.push({
      pane: a.pane,
      mark: "waiting",
      askAt: typeof ask.at === "number" ? ask.at : null
    })
  }
  if (candidates.length > 0) {
    var ordered = ranked(candidates, ord, recents)
    var now = state && typeof state.now === "number" ? state.now : null
    var best = null
    for (var j = 0; j < ordered.length; j++) {
      var c = ordered[j]
      if (!best) {
        best = c
        continue
      }
      if (now !== null) {
        var wc = c.askAt !== null ? Math.max(0, now - c.askAt) : Number.MAX_SAFE_INTEGER
        var wbest = best.askAt !== null ? Math.max(0, now - best.askAt) : Number.MAX_SAFE_INTEGER
        if (wc < wbest) best = c
      } else {
        var ac = c.askAt !== null ? c.askAt : -Number.MAX_SAFE_INTEGER
        var abest = best.askAt !== null ? best.askAt : -Number.MAX_SAFE_INTEGER
        if (ac > abest) best = c
      }
    }
    if (best) return best.pane
  }
  var qs = questions(state ? state.inbox : null)
  return qs.length > 0 ? qs[0].pane : ""
}

// Whether the card changing from one question to another fades its content
// in (board 17.5, 120 ms): both are questions, and they differ. The first open
// (no key before) and a close (no key after) do not fade.
function crossFades(fromKey, toKey) {
  var a = String(fromKey === undefined || fromKey === null ? "" : fromKey)
  var b = String(toKey === undefined || toKey === null ? "" : toKey)
  return a !== "" && b !== "" && a !== b
}

// Where `pane` sits among them, 0-based; -1 when it is not one of them (a
// route card has no pane, and a question just answered is gone).
function questionIndex(inbox, pane, railOrder) {
  var qs = questions(inbox, railOrder)
  for (var i = 0; i < qs.length; i++) if (qs[i].pane === pane) return i
  return -1
}

// The pane one step from `pane`, wrapping, as the Mac's cardIndex arithmetic
// does (EdgeStrip.swift:534, (index + 1) % count). "" when there is no other
// question, so a lone wait keeps ⇥ for its own answer. A card with no pane (a
// route pick) steps to the first question, or to the last going back.
function stepQuestion(inbox, pane, dir, railOrder) {
  var qs = questions(inbox, railOrder)
  if (qs.length < 2) return ""
  var d = dir < 0 ? -1 : 1
  var at = -1
  for (var i = 0; i < qs.length; i++) if (qs[i].pane === pane) at = i
  if (at < 0) return qs[d < 0 ? qs.length - 1 : 0].pane
  return qs[(at + d + qs.length) % qs.length].pane
}

// Pinned Peek (board 17.6)
// ----------------------
// The Mac's "Keep the rail open" (railAlways, Settings.swift:50): with it on,
// a click away gives the keys back but leaves the card, an answer steps the
// card to whatever still waits, and nothing waiting leaves an empty card for
// the next question. What each step means is here; Service.qml holds the
// state and the file.

// $REFLEX_DATA/peek.json, written only by the rail plugin. Missing, unreadable,
// non-object or non-boolean reads as off, so a hand edit or a half-written
// file never pins the card.
function peekPrefs(text) {
  var v = null
  try { v = JSON.parse(String(text === undefined || text === null ? "" : text)) } catch (e) { return { pinned: false } }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { pinned: false }
  return { pinned: v.pinned === true }
}

function peekPrefsText(pinned) {
  return JSON.stringify({ pinned: pinned === true }) + "\n"
}

// The question waiting after this one, wrapping, never the one just answered;
// the first when that pane asks nothing any more; "" when nothing else waits.
// Route picks and pane ids that are not addresses never come back.
function pinNext(inbox, pane, railOrder) {
  var qs = questions(inbox, railOrder)
  if (qs.length === 0) return ""
  var at = -1
  for (var i = 0; i < qs.length; i++) if (qs[i].pane === pane) at = i
  if (at < 0) return qs[0].pane
  return qs.length < 2 ? "" : qs[(at + 1) % qs.length].pane
}

// What the card does once an answer, a dismiss, or a question answered in the
// terminal leaves it: show the next question, or stop with the empty card.
// Unpinned, it closes as it always did.
function pinStep(pinned, inbox, pane, railOrder) {
  if (pinned !== true) return { act: "close" }
  var p = pinNext(inbox, pane, railOrder)
  return p === "" ? { act: "empty" } : { act: "open", pane: p }
}

// An empty pinned card fills from the first question waiting, and only then:
// a card showing a question is not replaced under you.
function pinFill(phase, inbox, railOrder) {
  if (String(phase) !== "empty") return ""
  var qs = questions(inbox, railOrder)
  return qs.length > 0 ? qs[0].pane : ""
}

// The word the IPC `peekPin` takes. omarchy-shell hands every argument over as
// a string, and Qt turns any non-empty string into true when it is given to a
// typed bool, so "false" and "off" would both pin. The IPC takes the text and
// this reads it: exactly "true" or "false" (or a real boolean), and null for
// anything else, which leaves the pin as it was.
function pinWord(s) {
  if (s === true || s === false) return s
  if (s === "true") return true
  if (s === "false") return false
  return null
}

// The item ids the card has answered or dismissed and reflexd may still list.
// reflexd drops each on its next poll; until then it is not a question
// waiting, or the card would step back onto the question you just took. A set,
// not one id: the card steps on after each answer, and a slow reflexd can list
// an earlier one still when the next settles. Only real item ids (positive
// numbers) count; a request from another machine is keyed by a text bus id and
// is never in the inbox this reads.
var MAX_DONE = 16
function doneIds(v) {
  var src = Array.isArray(v) ? v : [v]
  var out = []
  for (var i = 0; i < src.length; i++) {
    var x = src[i]
    if (typeof x !== "number" && typeof x !== "string") continue
    var n = Math.floor(Number(x))
    if (n > 0 && out.indexOf(n) < 0) out.push(n)
  }
  return out
}

// The set with one more id, newest last, the oldest dropped past MAX_DONE.
function doneAdd(done, id) {
  var all = doneIds(done)
  var add = doneIds(id)
  for (var i = 0; i < add.length; i++) {
    var at = all.indexOf(add[i])
    if (at >= 0) all.splice(at, 1)
    all.push(add[i])
  }
  return all.slice(-MAX_DONE)
}

// The ids reflexd still lists: once the inbox drops one, it is forgotten.
function doneKeep(done, inbox) {
  var list = Array.isArray(inbox) ? inbox : []
  var out = []
  var ids = doneIds(done)
  for (var i = 0; i < ids.length; i++) {
    for (var j = 0; j < list.length; j++) {
      if (list[j] && list[j].id === ids[i]) { out.push(ids[i]); break }
    }
  }
  return out
}

// The set without one id: an answer or dismiss that failed did not take it.
function doneDrop(done, id) {
  var drop = doneIds(id)
  return doneIds(done).filter(function (n) { return drop.indexOf(n) < 0 })
}

// The inbox without the items just answered or dismissed: one id, or the set.
function withoutItem(inbox, ids) {
  var list = Array.isArray(inbox) ? inbox : []
  var gone = doneIds(ids)
  if (gone.length === 0) return list
  var out = []
  for (var i = 0; i < list.length; i++) if (!list[i] || gone.indexOf(list[i].id) < 0) out.push(list[i])
  return out
}

// The phases a click away may leave standing. A stopping list and another
// bar popout take the screen, as the Mac's forced hides do.
var PEEK_STAYS = { ask: true, sending: true, sent: true, failed: true, move: true, empty: true }
function peekAway(o) {
  var v = o || {}
  if (v.pinned !== true) return "close"
  if (v.stopping === true || v.switching === true) return "close"
  return PEEK_STAYS[String(v.phase)] === true ? "yield" : "close"
}

// Whether a card opened by this caller takes the keys. Only the pin's own steps
// pass "" (after an answer, or filling the empty card), so a card that steps on
// by itself never takes the keyboard back; a click, a notice, a key or the IPC
// does.
function peekTakesKeys(from) {
  return String(from === undefined || from === null ? "" : from) !== ""
}

// One mark per waiting question beside the card's title, at most five, the one
// on screen wide (the Mac's capsules, EdgeStrip.swift:1831). [] for a single
// question: there is nothing to page through.
var MAX_DOTS = 5
function dots(count, index) {
  var n = Math.floor(Number(count))
  if (!(n > 1) || n > MAX_DOTS) return []
  var shown = n
  var at = Math.floor(Number(index))
  if (!(at >= 0) || at >= n) at = 0
  var out = []
  for (var i = 0; i < shown; i++) out.push(i === at)
  return out
}

// Past five waiting questions the dots give way to "2 of 7" (board 17.5).
function dotsLabel(count, index, template) {
  var n = Math.floor(Number(count))
  if (!(n > MAX_DOTS)) return ""
  var at = Math.floor(Number(index))
  if (!(at >= 0) || at >= n) at = 0
  return fill(template || "{n} of {of}", { n: at + 1, of: n })
}

// Peek (slice 4)
// --------------
// An ask item's body is the screen's last 24 non-empty lines
// (daemon/src/core.ts itemFor); its options are what reflexd can press.

var MAX_QUESTION = 600
var MAX_LABEL = 120
var MAX_FULL = 1000
var MAX_HEAD = 64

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

// A hotkey bar ("↑↓ navigate · enter select · esc cancel"): key hints only,
// never a question. Every part the bars separate must be a short run naming a
// key, and a line with a question mark is always a question.
var KEY_WORD = /\b(?:esc|escape|enter|return|tab|space|up|down|left|right|ctrl\+\S*|alt\+\S*|shift\+\S+|y|n)\b|[\u2190-\u2193]/i
function isHotkeys(line) {
  var s = String(line)
  if (/\?/.test(s)) return false
  var parts = s.split(/[\u00b7\u2022|]/)
  var count = 0
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i].trim()
    if (p === "") continue
    if (!KEY_WORD.test(p)) return false
    if (p.split(/\s+/).length > 4) return false
    count++
  }
  return count >= 2
}

// What it asks: the line just above the active choices, as the Mac reads it
// (EdgeStrip.swift questionLine), also after pi's "→" marker. With no marked
// or numbered choice on screen the screen's last line still captions it (the
// Mac's `return lines.last`, EdgeStrip.swift:1776), so the card is never blank
// about an agent that asked; "" only for an empty screen.
function questionOf(body) {
  var ls = bodyLines(body).map(bare).filter(function (l) { return l !== "" })
  function last(re) {
    for (var i = ls.length - 1; i >= 0; i--) if (re.test(ls[i])) return i
    return -1
  }
  var at = last(/^[\u276f>\u203a\u25b6\u25cf]\s*1[.)]\s/)
  if (at < 0) at = last(/^1[.)]\s/)
  if (at < 0) at = last(/^[\u276f>\u203a\u25b6\u2192]\s+\S/)
  if (at < 0) {
    for (var i = ls.length - 1; i >= 0; i--) if (!isRule(ls[i]) && !isHotkeys(ls[i])) return ls[i]
    return ""
  }
  // A choice at the very top has no line above it (the Mac returns nil there),
  // and a rule just above one is a divider, not the question.
  if (at === 0) return ""
  return isRule(ls[at - 1]) ? "" : ls[at - 1]
}

// A label cut for the card keeps its whole text as full, so Question.js can
// still read its wording ("... (Persist to settings.json)").
function withFull(option, text) {
  if (String(text).length > MAX_LABEL) option.full = clip(text, MAX_FULL)
  return option
}

// The choices reflexd offers on an item: a checked key, up to nine numbered
// plus ⇥ (its "Next" after a checkbox list's choices), even after nine.
function optionsOf(item) {
  var options = []
  var given = Array.isArray(item && item.options) ? item.options : []
  var numbered = 0
  for (var i = 0; i < given.length; i++) {
    var o = given[i]
    if (!o || typeof o.key !== "string" || !/^([1-9]|\u21e5)$/.test(o.key)) continue
    if (o.key !== "\u21e5" && ++numbered > 9) continue
    if (o.key === "\u21e5" && options.some(function (x) { return x.key === "\u21e5" })) continue
    options.push(withFull({ key: o.key, label: clip(o.label, MAX_LABEL), keys: null }, o.label))
  }
  return options
}

// The Peek card for a pane (PeekView), or null when it has no question.
// via "reflexd": answered with POST /api/answer {item, key, pane}; "" when
// there is nothing to press here (Peek offers the terminal).
function peek(state, pane, machines) {
  if (!state || !validPane(pane)) return null
  var item = asksOf(state.inbox)[pane]
  if (!item) return null
  var agents = Array.isArray(state.agents) ? state.agents : []
  var agent = null
  for (var a = 0; a < agents.length; a++) if (agents[a] && agents[a].pane === pane) agent = agents[a]
  var options = optionsOf(item)
  var via = options.length ? "reflexd" : ""
  var kind = clip(agent && agent.kind ? agent.kind : String(item.agent || "agent").split(" \u00b7 ")[0], 24)
  var profile = clip(agent && agent.profile ? String(agent.profile) : "", 64)
  return {
    pane: pane,
    itemId: item.id,
    machine: machineOf(pane),
    away: machineOf(pane) !== "" && awayOf(machines)[machineOf(pane)] === true,
    kind: kind,
    // Whether reflexd lists an agent for this pane: the card names the agent
    // when it can, the item's own label only when it cannot.
    listed: !!agent,
    // The profile it runs in, and the spec that names it.
    profile: profile,
    spec: clip(spec(kind, profile), 40),
    // The folder it works in, drawn after the kind and its profile
    // ("claude[tom] \u00b7 reflex", AgentPopout.swift:1643, board 17.2).
    folder: clip(folderOf(agent && agent.cwd), 48),
    head: clip(item.agent || kind, MAX_HEAD),
    mark: agent ? markOf(agent.status) : "waiting",
    waitedMs: typeof item.at === "number" && typeof state.now === "number" ? Math.max(0, state.now - item.at) : null,
    question: clip(questionOf(item.body), MAX_QUESTION),
    via: via,
    options: options
  }
}

// A route choice reflexd words "\u2192 pi \u00b7 reflex (62%)" or "new pi in
// jev-fabric (9%)" is drawn as a glyph, the place and a right-aligned
// likelihood (board 17.7); a label of any other shape stays as it is.
var ROUTE_LIVE = "\uf061"
var ROUTE_NEW = "\uf067"
function routeOptions(options) {
  var out = []
  for (var i = 0; i < options.length; i++) {
    var o = options[i]
    var m = /^(\u2192\s*)?(.*?)\s*\((\d{1,3})%\)$/.exec(String(o.label))
    if (!m || m[2] === "") {
      out.push(o)
      continue
    }
    var fresh = !m[1] && /^new\s/i.test(m[2])
    var title = fresh ? m[2].charAt(0).toUpperCase() + m[2].slice(1) : m[2]
    out.push({ key: o.key, label: title, keys: o.keys, glyph: fresh ? ROUTE_NEW : ROUTE_LIVE, pct: m[3] + "%" })
  }
  return out
}

// The Peek card for a route item (reflexd asking where a request should go),
// or null when it is not in the inbox. No pane and no bead: keyed by item id,
// the title is the Mac's route card ("Where should this go?", the request as
// its body) and the choices are the places it may go, answered through
// reflexd like any ask. route: true is what says so on the card.
function peekRoute(state, itemId) {
  if (!state || typeof itemId !== "number" || !(itemId > 0)) return null
  var item = routeOf(state.inbox, itemId)
  if (!item) return null
  var options = routeOptions(optionsOf(item))
  return {
    pane: "",
    route: true,
    itemId: item.id,
    machine: "",
    // What reflexd posts the item with (agent "reflex"): the card says
    // "reflex moved on…" and never a harness the request does not have yet.
    kind: "reflex",
    head: clip(item.agent || "reflex", MAX_HEAD),
    // The Mac draws a route item in the working tone, not the waiting one:
    // nothing is blocked on it (EdgeStrip.swift:1846).
    mark: "working",
    waitedMs: typeof item.at === "number" && typeof state.now === "number" ? Math.max(0, state.now - item.at) : null,
    question: clip(String(item.body || ""), MAX_QUESTION),
    via: options.length ? "reflexd" : "",
    options: options
  }
}

// The option a key press picks, or null. Keys for via "keys" are only ever
// up, down and enter.
function choice(view, key) {
  if (!view || !Array.isArray(view.options)) return null
  for (var i = 0; i < view.options.length; i++) {
    var o = view.options[i]
    if (o.key === key) return o
  }
  return null
}

// The count on the Ask glyph (board 10)
// -------------------------------------
// The Mac's inboxBadgeCount (Client.swift:643): every inbox item that offers
// answers (a live ask, a route pick waiting in the Ask bar) plus the open
// posts in your For You feed. reflexd sends the feed's own count in its state
// (daemon/src/main.ts:605, feed.summary), so the rail needs no second call; a
// reply or a note is not counted until you open it, and an answer's arrival on
// the pane whose terminal has the keys is dismissed on the next state
// (Service.qml onAgentStateChanged), so looking at an agent keeps the number
// quiet. The Mac draws the urgent count apart; board 10 draws one number, so
// urgent is kept here for the caller and not drawn.
function badgeOf(state) {
  var inbox = state && Array.isArray(state.inbox) ? state.inbox : []
  var asks = 0
  for (var i = 0; i < inbox.length; i++) {
    var it = inbox[i]
    if (it && Array.isArray(it.options) && it.options.length > 0) asks++
  }
  var feed = state && state.feed && typeof state.feed === "object" ? state.feed : null
  var posts = feed && typeof feed.open === "number" && feed.open > 0 ? Math.floor(feed.open) : 0
  var urgent = feed && typeof feed.urgent === "number" && feed.urgent > 0 ? Math.floor(feed.urgent) : 0
  if (posts > 9999) posts = 9999
  if (urgent > posts) urgent = posts
  return { asks: asks, posts: posts, urgent: urgent, count: asks + posts }
}

// At most 99 on the bar, as the Mac's label has it (EdgeStrip.swift:696), and
// nothing at all when nothing waits: the glyph then draws no number.
var MAX_COUNT = 99

function badgeLabel(count) {
  var n = Math.floor(Number(count))
  if (!(n > 0)) return ""
  return String(Math.min(n, MAX_COUNT))
}

// A part of the count in words: "1 question" for one, "2 questions" for any
// other number, from that language's pair (question.one / question.many). A
// catalog that ships no pair still reads as the bare number, never as an
// empty gap or an exception.
function countPart(n, one, many) {
  var c = Math.max(0, Math.floor(Number(n)) || 0)
  var t = c === 1 ? one : many
  if (typeof t !== "string" || t === "") return String(c)
  return fill(t, { n: c })
}

// The glyph's tooltip with the count (board 10): "3 for you: 1 question, 2
// posts · click the 3 for the inbox". words holds one whole sentence per
// shape of the count, with {n}, {questions} and {posts} filled here, so no
// language has to glue fragments together; each part is named by its own
// count, so one open post reads "1 post", not "1 posts".
function badgeTip(count, asks, posts, words) {
  var n = Math.floor(Number(count))
  if (!(n > 0)) return ""
  var a = Math.max(0, Math.floor(Number(asks)) || 0)
  var p = Math.max(0, Math.floor(Number(posts)) || 0)
  var w = words || {}
  var t = (a > 0 && p > 0 ? w.both : a > 0 ? w.questions : p > 0 ? w.posts : w.both) || w.both || w.questions || w.posts || ""
  return fill(t, { n: n, questions: countPart(a, w.questionOne, w.questionMany), posts: countPart(p, w.postOne, w.postMany) })
}

// The Ask bar's chord
// -------------------
// The Mac registers its hotkey in-process, so it works whatever another app
// owns (Hotkey.swift:38); on Hyprland it is one o.bind line in
// ~/.config/hypr/bindings.lua. install.sh binds SUPER+R, or SUPER+ALT+R while
// SUPER+R is someone else's, and records what it did in <data>/ask-key, one
// line: the chord it bound ("SUPER+R", "SUPER+ALT+R"), or "taken" (both are
// in use), "unasked" (Hyprland never answered: a TTY, SSH), "missing" (there
// is no bindings.lua), "unread" (the line is there but names no chord this
// reads). The Ask glyph names the chord in its tooltip from this, so no key
// that does nothing is offered. There is no Accessibility permission on
// Linux: this is the bind state, never a trust prompt.

var ASK_CHORD = /^(?:SUPER|ALT|CTRL|SHIFT)(?:\+(?:SUPER|ALT|CTRL|SHIFT))*\+[A-Z0-9][A-Z0-9_]*$/
var ASK_STATES = { taken: true, unasked: true, missing: true, unread: true }

// A chord this reads, or "".
function askChordOf(v) {
  var s = String(v === undefined || v === null ? "" : v).trim()
  return ASK_CHORD.test(s) ? s : ""
}

// What install.sh recorded: { chord, state }. chord is "" unless one was
// bound; state is "bound", one of ASK_STATES, or "" for an empty or half-read
// file (nothing is claimed then).
function askBound(text) {
  var lines = String(text === undefined || text === null ? "" : text).split("\n")
  var first = lines.length > 0 ? lines[0].trim() : ""
  var chord = askChordOf(first)
  if (chord !== "") return { chord: chord, state: "bound" }
  return { chord: "", state: ASK_STATES[first] ? first : "" }
}

// The Ask glyph's tooltip: the chord, when one is bound, and the count when
// something waits. words carries the two forms ("askTip" with {chord},
// "askTip.none" without) so a language says it in its own words and no
// fragment is glued here. Without a chord the tooltip is the plain one, not
// a string with an empty gap or an unfilled {chord}.
var ASK_TIP = "Ask Reflex \u00b7 {chord} \u00b7 right-click: the inbox"
var ASK_TIP_NONE = "Ask Reflex \u00b7 right-click: the inbox"

function askTip(words, chord, count) {
  var w = words || {}
  var c = askChordOf(chord)
  var t = c !== "" ? fill(w.askTip || ASK_TIP, { chord: c }) : w["askTip.none"] || ASK_TIP_NONE
  var n = String(count === undefined || count === null ? "" : count)
  return n !== "" ? t + " \u00b7 " + n : t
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
// never announces a wait again, except a queued Codex question, which can
// already be there when the shell restarts mid-turn. A working agent with a
// question (Codex asks while it works) waits like a blocked one. A question on
// the pane whose terminal has the keys is announced too (Asks.swift
// shouldSurface). asked: {pane: ms} when each pane last listed a question
// (askedAfter); now: Date.now(). Redraws and typing renumber a question, so
// only a pane's first question in 10 s is fresh, and a queued one always is.
function arrivals(state, known, quiet, asked, now) {
  var has = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k) }
  var next = {}
  var fresh = []
  var was = known || {}
  var last = asked || {}
  var t = typeof now === "number" ? now : 0
  var asks = asksOf(state ? state.inbox : null)
  var agents = state && Array.isArray(state.agents) ? state.agents : []
  for (var i = 0; i < agents.length; i++) {
    var a = agents[i]
    if (!a || !validPane(a.pane) || has(next, a.pane)) continue
    var q = asks[a.pane] && isActionableAsk(asks[a.pane]) ? asks[a.pane] : null
    if (a.status !== "blocked" && !q) continue
    var id = asks[a.pane] ? asks[a.pane].id : 0
    var before = has(was, a.pane) ? was[a.pane] : null
    next[a.pane] = id || before || 0
    var immediate = isQueuedCodexQuestion(q) || isCodexFolderAccess(q)
    if (quiet && !immediate) continue
    if (!(before === null || (id && before && id !== before))) continue
    if (!immediate && has(last, a.pane) && t - last[a.pane] <= 10000) continue
    fresh.push(a.pane)
  }
  return { known: next, fresh: fresh }
}

// The asked map after a listing (Client.swift askedAt): every pane listing a
// question now, at now; a queued Codex question clears its pane, so the menu
// its Review opens is announced on its own. Entries older than 60 s go.
function askedAfter(inbox, asked, now) {
  var t = typeof now === "number" ? now : 0
  var was = asked || {}
  var out = {}
  for (var k in was) if (Object.prototype.hasOwnProperty.call(was, k) && t - was[k] < 60000) out[k] = was[k]
  var asks = asksOf(inbox)
  for (var p in asks) {
    if (!isActionableAsk(asks[p])) continue
    if (isQueuedCodexQuestion(asks[p])) delete out[p]
    else out[p] = t
  }
  return out
}

// The route items that began since the last listing: reflexd asking where a
// request should go. They have no pane and no bead, so Rail.arrivals never
// sees them; a new one is announced like a wait (Service.qml arrive). known:
// {item id: true} from the last listing; quiet: the first listing since the
// link came up (reflexd restarts renumber its items), whose are taken as
// known and never announced.
function routeArrivals(inbox, known, quiet) {
  var next = {}
  var fresh = []
  var was = known || {}
  var list = Array.isArray(inbox) ? inbox : []
  var has = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k) }
  for (var i = 0; i < list.length; i++) {
    var it = list[i]
    if (!it || it.kind !== "route" || typeof it.id !== "number" || !(it.id > 0)) continue
    next[it.id] = true
    if (quiet || has(was, String(it.id))) continue
    fresh.push(it.id)
  }
  return { known: next, fresh: fresh }
}

// Seen
// ----
// Opening a pane's terminal reads it: its replies, notes and questions stop
// being unread. reflexd drops each item on POST /api/dismiss {item}.

// A question still waiting for its answer: an ask with choices reflexd can
// press (Asks.swift isActionableAsk).
function isActionableAsk(item) {
  return !!item && item.kind === "ask" && Array.isArray(item.options) && item.options.length > 0
}

// Codex's queued question: before its menu has focus Codex shows only a count
// and ⇧←, so reflexd offers one Review choice that presses it (core.ts
// queuedCodexQuestion, Asks.swift isQueuedCodexQuestion).
function isQueuedCodexQuestion(item) {
  if (!isActionableAsk(item) || item.options.length !== 1) return false
  var o = item.options[0]
  return !!o && !!o.action && o.action.key === "shift-left"
}

// Codex's folder trust prompt painted before the first status report (core.ts
// codexFolderAccess, Asks.swift isCodexFolderAccess).
function isCodexFolderAccess(item) {
  if (!isActionableAsk(item) || typeof item.body !== "string") return false
  if (item.body.indexOf("Trust this folder?\n/") !== 0) return false
  if (item.options.length !== 2) return false
  return item.options[0] && item.options[0].label === "Trust and continue" &&
    item.options[1] && item.options[1].label === "Back to Agent Command Center"
}

// An item opening this pane reads: that pane's own passive notices, never a
// question still waiting for its answer, and never the decision model's route
// picks, which are not the session's (Asks.swift clearsOnFocus).
function clears(item, pane) {
  return !!item && validPane(pane) && item.pane === pane && item.kind !== "route" && !isActionableAsk(item) && typeof item.id === "number"
}

// The ids to dismiss for a pane, its newest first as reflexd lists them,
// minus those whose dismissal has gone out and not come back yet (pending):
// a focus change between two states would post one twice.
function readsOf(inbox, pane, pending) {
  var out = []
  var list = Array.isArray(inbox) ? inbox : []
  var p = pending || {}
  for (var i = 0; i < list.length; i++) {
    if (!clears(list[i], pane)) continue
    if (Object.prototype.hasOwnProperty.call(p, String(list[i].id))) continue
    out.push(list[i].id)
  }
  return out
}

// The dismissals still in flight after a state: the ids it still lists. An id
// it dropped is dismissed; one a failed call left is forgotten, so the next
// look posts it again (Client.dismiss rolls back what failed).
function pendingOf(inbox, pending) {
  var next = {}
  var list = Array.isArray(inbox) ? inbox : []
  var p = pending || {}
  for (var i = 0; i < list.length; i++) {
    var it = list[i]
    if (it && typeof it.id === "number" && Object.prototype.hasOwnProperty.call(p, String(it.id))) next[it.id] = true
  }
  return next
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
  var baseKind = clip(agent && agent.kind ? agent.kind : p ? p.kind : "agent", 24)
  var kind = agent && agent.profile ? clip(spec(baseKind, String(agent.profile)), 40) : baseKind
  var parts = [fill(w.waiting || "{kind} is waiting", { kind: kind })]
  var folder = clip(folderOf(agent ? agent.cwd : ""), 48)
  if (folder) parts.push(folder)
  if (machineOf(pane)) parts.push(clip(machineOf(pane), 64))
  var question = p && p.question ? p.question : (w.noQuestion || "Waiting for your answer")
  return { pane: pane, title: argText(clip(parts.join(" \u00b7 "), 120)), body: argText(clip(question, 300)) }
}

// The notification for a route item: the Ask bar's question over the request
// it could not place. words: { route }. No pane (there is none): it carries
// the item id instead, which the Answer action passes after --with.
function routeNotice(item, words) {
  if (!item || item.kind !== "route" || typeof item.id !== "number" || !(item.id > 0)) return null
  var w = words || {}
  var body = String(item.body === undefined || item.body === null ? "" : item.body)
  return {
    pane: "",
    item: item.id,
    title: argText(clip(w.route || "Where should this go?", 120)),
    body: argText(clip(body, 300))
  }
}

// Finished, posted, and reflex's notes (board 10)
// -----------------------------------------------
// The Mac says one thing when a session stops working, when an agent posts to
// your For You feed, and when reflex itself leaves a note (BackgroundWatch
// .swift:86, Replies.swift, Client.swift:907-939). A wait is already announced
// by Rail.arrivals, and a route pick (reflexd asking where a request should
// go) by Rail.routeArrivals: both open Peek from their Answer.

// An inbox item's kind as a notification: "finished" for a session that
// stopped working (reflexd's "ready", daemon/src/core.ts:339; "reply" is the
// same news from a newer reflexd), "note" for a note. "" for anything else: an
// ask is a wait, and a route pick is the Ask bar's own.
var NOTICE_KINDS = { ready: "finished", reply: "finished", note: "note" }

function noticeKind(item) {
  if (!item || typeof item.id !== "number" || typeof item.kind !== "string") return ""
  return Object.prototype.hasOwnProperty.call(NOTICE_KINDS, item.kind) ? NOTICE_KINDS[item.kind] : ""
}

// A finished session's last words, from the screen tail reflexd sends as the
// item's body: its lines without their indent or box borders, on one line,
// clipped. A post's own text is read the same way, so a body is always one
// plain argument (argText).
function said(body, max) {
  var ls = bodyLines(body)
    .filter(function (l) { return !isRule(l) })
    .map(bare)
    .filter(function (l) { return l !== "" })
  return clip(ls.join(" "), max || 300)
}

// The harnesses whose own session file reflexd can read a last reply from
// (GET /api/session-reply, ADR 0004 §5).
function replyKind(kind) {
  return kind === "claude" || kind === "pi" || kind === "pi-fabric"
}

// The first n lines of a reply, blank lines dropped, each cut to a line.
function replyLines(text, n) {
  var ls = String(text === undefined || text === null ? "" : text)
    .split("\n")
    .map(function (l) { return l.replace(/\s+/g, " ").trim() })
    .filter(function (l) { return l !== "" })
  return ls.slice(0, n || 2).map(function (l) { return clip(l, 160) }).join("\n")
}

// The items that arrived since the last state, and the ones now known.
// known: {id: true} for the items already announced or already there. quiet:
// the one state after the link came up (shell start, reconnect, reflexd
// restart): its items are taken as known and none is fresh, so coming back
// never announces what was already listed. It is one-shot, on the caller's own
// flag: never the wait path's `settled`, which holds until a listing has
// agents, since a note needs no agent (reflexd's "failed: " note means none
// does). front: the pane whose terminal has the keys (A2, Client.swift:907);
// its items are being read as they land, so they are known like any other and
// never fresh.
function itemArrivals(state, known, quiet, front) {
  var was = known || {}
  var next = {}
  var fresh = []
  var list = state && Array.isArray(state.inbox) ? state.inbox : []
  for (var i = 0; i < list.length; i++) {
    var it = list[i]
    if (!noticeKind(it)) continue
    var key = String(it.id)
    next[key] = true
    if (quiet) continue
    if (Object.prototype.hasOwnProperty.call(was, key)) continue
    if (front && it.pane === front) continue
    fresh.push(it)
  }
  return { known: next, fresh: fresh }
}

// The open For You posts that are news, and the ids now known
// (/api/feed?scope=user, feed-runtime.ts userFeedSnapshot). A post by the pane
// whose terminal has the keys is a session you are reading: known, never
// fresh. An id known before stays known while the listing still has it, so a
// post that scrolls out of the feed and back is not news twice.
var MAX_POSTS = 200

function postArrivals(posts, known, quiet, front) {
  var was = known || {}
  var next = {}
  var fresh = []
  var before = Object.keys(was)
  for (var k = 0; k < before.length && k < MAX_POSTS; k++) next[before[k]] = true
  var list = Array.isArray(posts) ? posts : []
  for (var i = 0; i < list.length; i++) {
    var p = list[i]
    if (!p || typeof p.id !== "string" || p.id === "" || p.id.length > 64) continue
    if (p.status === "resolved") continue
    next[p.id] = true
    if (quiet) continue
    if (Object.prototype.hasOwnProperty.call(was, p.id)) continue
    if (front && p.authorPane === front) continue
    fresh.push(p)
  }
  return { known: next, fresh: fresh }
}

// The kind and the folder of the session a notice is about: its agent in this
// state, or the label reflexd gave the item ("pi · herdr": the kind and the
// folder's own name, core.ts agentLabel).
function whoOf(state, pane, label) {
  var agents = state && Array.isArray(state.agents) ? state.agents : []
  var agent = null
  for (var i = 0; i < agents.length; i++) if (agents[i] && agents[i].pane === pane) agent = agents[i]
  var parts = String(label === undefined || label === null ? "" : label).split(" \u00b7 ")
  var raw = agent && agent.kind ? agent.kind : parts[0] || "agent"
  var kind = agent && agent.profile
    ? clip(spec(clip(raw, 24), String(agent.profile)), 40)
    : clip(raw, raw.indexOf("[") >= 0 ? 40 : 24)
  return {
    kind: kind,
    folder: clip(agent && agent.cwd ? folderOf(agent.cwd) : parts[1] || "", 48)
  }
}

// The notification for one inbox item (board 10): "pi finished · reflex" over
// the last lines it said, or "reflex · could not route" over the note. words:
// {finished, note, openTerminal}. Plain text, clipped; the pane only when it
// is one, and only after --with, so nothing here is ever a command.
function itemNotice(state, item, words) {
  var kind = noticeKind(item)
  if (!kind) return null
  var w = words || {}
  var who = whoOf(state, item.pane, item.agent)
  var pane = validPane(item.pane) ? item.pane : ""
  if (kind === "finished") {
    var parts = [fill(w.finished || "{kind} finished", { kind: who.kind })]
    if (who.folder) parts.push(who.folder)
    return {
      kind: kind,
      pane: pane,
      title: argText(clip(parts.join(" \u00b7 "), 120)),
      body: argText(said(item.body)),
      actions: pane === "" ? [] : [{ label: String(w.openTerminal || "Open terminal"), ipc: "open" }]
    }
  }
  var note = fill(w.note || "{agent} \u00b7 {title}", {
    agent: clip(item.agent || "reflex", 24),
    title: clip(item.title || "", 60)
  })
  return { kind: kind, pane: "", title: argText(clip(note, 120)), body: argText(said(item.body)), actions: [] }
}

// The notification for a post to your For You feed (board 10): "hermes posted
// · For You" over what it said, with board 10's two buttons: Open, the web
// app's feed, and Inbox, the rail's own Inbox popup (board 11). words: {posted, open, inbox}. The post's own
// text, never its id or a path: nothing here is a command.
function postNotice(post, words) {
  if (!post || typeof post.id !== "string" || post.id === "") return null
  var w = words || {}
  var who = clip(post.authorKind || post.authorName || "agent", 24)
  var title = fill(w.posted || "{agent} posted \u00b7 For You", { agent: who })
  return {
    kind: "post",
    pane: "",
    title: argText(clip(title, 120)),
    body: argText(said(post.body) || clip(post.title || "", 300)),
    actions: [
      { label: String(w.open || "Open"), ipc: "web" },
      { label: String(w.inbox || "Inbox"), ipc: "inbox" }
    ]
  }
}

// Updates
// -------
// linux/bin/reflex-updates runs each installed tool, asks its vendor for the
// newest release and writes one row per tool to <data>/updates.tsv:
// <tool> <installed> <latest> <behind|current|unknown>. These read that file
// for the bar's badge and for web Settings (the same rows). Nothing here ever
// updates anything: the badge runs the tool's own updater.

var TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
var RELEASE = /^[0-9]+\.[0-9]+\.[0-9]+$/
var UPDATE_STATE = { behind: true, current: true, unknown: true }

// The rows that file holds, in its own order. A line that is not a tool and
// its two versions is dropped, so a half-written file says nothing rather
// than something wrong.
function updates(text) {
  var out = []
  var lines = String(text === undefined || text === null ? "" : text).split("\n")
  for (var i = 0; i < lines.length; i++) {
    var f = lines[i].split("\t")
    if (f.length !== 4 || !TOOL_NAME.test(f[0])) continue
    if (f[1] !== "" && !RELEASE.test(f[1])) continue
    if (f[2] !== "" && !RELEASE.test(f[2])) continue
    if (UPDATE_STATE[f[3]] !== true) continue
    out.push({ tool: f[0], installed: f[1], latest: f[2], state: f[3] })
  }
  return out
}

// The tools with a newer release, in the rows' order.
function behind(rows) {
  var list = Array.isArray(rows) ? rows : []
  var out = []
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].state === "behind") out.push(clip(list[i].tool, 32))
  }
  return out
}

// What a badge click updates: the one tool that is behind, "all" when
// several are (reflex-updates updates each of them), "" when none is.
function updateTarget(rows) {
  var names = behind(rows)
  if (names.length === 0) return ""
  return names.length === 1 ? names[0] : "all"
}

// The badge's tooltip in plain text: "herdr-core 0.1.24 is out \u2014 this is
// 0.1.23", or "2 are behind: herdr-core, jev-fabric". words holds the
// translated templates {one, many}; "" when nothing is behind.
function updateTip(rows, words) {
  var w = words || {}
  var list = Array.isArray(rows) ? rows : []
  var out = list.filter(function (r) { return r && r.state === "behind" })
  if (out.length === 0) return ""
  if (out.length === 1) {
    return clip(fill(w.one || "{tool} {latest} is out", {
      tool: clip(out[0].tool, 32),
      latest: clip(out[0].latest, 24),
      installed: clip(out[0].installed, 24)
    }), 160)
  }
  return clip(fill(w.many || "{count} are behind: {list}", { count: out.length, list: behind(list).join(", ") }), 160)
}

// "12s", "3m", "2h": how long, the way the bar says it.
function age(ms) {
  var s = Math.max(0, Math.floor(Number(ms) / 1000) || 0)
  if (s < 60) return s + "s"
  if (s < 3600) return Math.floor(s / 60) + "m"
  return Math.floor(s / 3600) + "h"
}

// Stopped (agents hc lost)
// ------------------------
// reflexd's GET /api/stopped lists the agents herdr-core lost (a restart, a
// crash, a lost holder: daemon/src/hc.ts stoppedJson). They stay on the rail
// as one empty ring with a count from two, and the card under it resumes one
// or forgets it (Paper board 7; the Mac's EdgeStrip.dotRows/StoppedRow and
// Sessions.resume/dismiss). Nothing here talks to reflexd: Service.qml reads
// the list every 3 s and does what a key asks.

var MAX_STOPPED = 50
var MAX_STOPPED_ROWS = 9

// "1 2 3": the keys that resume the card's first n rows, as its footer lists
// them (nine at most; the rest wait their turn, and the count still says how
// many were lost).
function keyList(n) {
  var k = Math.min(MAX_STOPPED_ROWS, Math.max(0, Math.floor(Number(n) || 0)))
  var out = []
  for (var i = 1; i <= k; i++) out.push(String(i))
  return out.join(" ")
}

// The card's selection moved one row: Peek's arrow keys step it without
// resuming the row, so every row can be reached and its Dismiss armed. It
// stays on a drawn row (0 to count - 1), and an empty card selects nothing.
function stepIndex(sel, delta, count) {
  var n = Math.floor(Number(count) || 0)
  if (n <= 0) return 0
  var i = Math.floor(Number(sel))
  if (!isFinite(i) || i < 0) i = 0
  return Math.max(0, Math.min(n - 1, i + (delta < 0 ? -1 : 1)))
}

// GET /api/stopped's rows as the rail and the card need them. A row whose
// pane could reach a command is dropped, as every pane id is checked: the
// pane is the only part that ever goes to reflexd or hc.
function stoppedRows(rows) {
  var out = []
  var list = Array.isArray(rows) ? rows : []
  for (var i = 0; i < list.length && out.length < MAX_STOPPED; i++) {
    var r = list[i]
    if (!r || !validPane(r.pane)) continue
    out.push({
      pane: String(r.pane),
      machine: machineOf(r.pane),
      kind: clip(r.kind || "agent", 24),
      folder: clip(folderOf(r.cwd), 48),
      title: clip(stoppedTitle(r), 48),
      mark: "stopped",
      // Why the core lost it ("stopped_by_restart", "signaled"…), or "restart"
      // for a kept terminal it gave a new shell.
      why: String(r.why || ""),
      // When it ended, in ms since the epoch; 0 when the core doesn't say.
      atMs: Number(r.at) > 0 ? Number(r.at) : 0,
      cwd: String(r.cwd || ""),
      session: String(r.session || ""),
      profile: String(r.profile || "")
    })
  }
  return out
}

// Its name: the core's title, or "pi · reflex" when it never had one
// (Models.StoppedInfo.title_).
function stoppedTitle(r) {
  var t = String(r.title || "").trim()
  if (t !== "") return t
  var parts = [String(r.kind || "agent")]
  var folder = folderOf(r.cwd)
  if (folder) parts.push(folder)
  return parts.join(" \u00b7 ")
}

// The one folded bead for the agents hc lost: an empty ring after the live
// beads, with a count from two and `matches` for Find.
function stoppedBead(rows, query) {
  var list = Array.isArray(rows) ? rows : []
  if (!list.length) return null
  var q = queryOf(query).trim()
  var hasQuery = q !== ""
  var why = String(list[0].why || "")
  var matchCount = (!hasQuery || matches(list[0], q)) ? 1 : 0
  for (var i = 1; i < list.length; i++) {
    if (String(list[i].why || "") !== why) why = ""
    if (!hasQuery || matches(list[i], q)) matchCount++
  }
  var ring = {
    pane: "", key: "stopped", stopped: true, count: list.length, matches: matchCount, why: why,
    machine: "", kind: "", folder: "", mark: "stopped", askId: null, waitedMs: null
  }
  if (hasQuery) ring.dim = matchCount === 0
  return ring
}

// How it was lost, in the Mac's words (Models.StoppedInfo.line).
function whyWord(why, words) {
  var w = words || {}
  switch (String(why || "")) {
  case "signaled": return w.crashed || "crashed"
  case "holder_lost": return w.holderLost || "lost with herdr-core"
  case "host_shutdown": return w.shutdown || "lost at shutdown"
  default: return w.restart || "lost in a restart"
  }
}

// "14 min ago", "2 h ago", "2 d ago": when it ended, by the widget's clock
// (atMs is reflexd's epoch ms, now is Date.now()).
function agoText(atMs, now, words) {
  var w = words || {}
  var ms = Number(atMs) > 0 ? Number(now) - Number(atMs) : 0
  var s = Math.max(0, Math.floor(ms / 1000) || 0)
  if (s < 3600) return fill(w.minAgo || "{n} min ago", { n: Math.max(1, Math.floor(s / 60)) })
  if (s < 86400) return fill(w.hAgo || "{n} h ago", { n: Math.floor(s / 3600) })
  return fill(w.dAgo || "{n} d ago", { n: Math.floor(s / 86400) })
}

// How it was lost and when, as the card lists it.
function stoppedTail(row, now, words) {
  var tail = [whyWord(row ? row.why : "", words)]
  if (Number(row && row.atMs) > 0) tail.push(agoText(row.atMs, now, words))
  return tail
}

var PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

// "claude[work] · api" and what followed: a subtitle of whole parts, the way
// the Mac's StoppedRow.subtitle builds it (Models-1.5).
function subOf(row, tail) {
  var kind = clip((row && row.kind) || "agent", 24)
  var prof = row && typeof row.profile === "string" && PROFILE_NAME.test(row.profile) ? row.profile : ""
  var parts = [prof !== "" ? clip(spec(kind, prof), 40) : kind]
  if (row && row.folder) parts.push(clip(row.folder, 48))
  var rest = Array.isArray(tail) ? tail : []
  for (var i = 0; i < rest.length; i++) if (rest[i]) parts.push(rest[i])
  return parts.join(" \u00b7 ")
}

// "pi · reflex · lost in a restart · 2 h ago".
function stoppedSub(row, now, words) {
  return subOf(row, stoppedTail(row, now, words))
}

var RESUME_LIVE_MS = 30000
var RESUME_RECEIPT_MS = 900000
var RESUME_GONE_MS = 10000
function resumeStep(w, state, now) {
  var s = {}
  for (var k in w) if (Object.prototype.hasOwnProperty.call(w, k)) s[k] = w[k]
  var receipts = state && Array.isArray(state.receipts) ? state.receipts : []
  var agents = state && Array.isArray(state.agents) ? state.agents : []
  if (!s.receiptAt) {
    for (var i = 0; i < receipts.length; i++) {
      var r = receipts[i]
      if (!r || String(r.id) !== String(s.id)) continue
      if (!r.ok) return { w: null, verdict: "failed" }
      s.receiptAt = now
      var d = String(r.detail || "")
      var at = d.lastIndexOf(" in ")
      var p = at >= 0 ? d.slice(at + 4).trim() : ""
      s.newPane = validPane(p) ? p : ""
      break
    }
    if (!s.receiptAt) return now - s.at > RESUME_RECEIPT_MS ? { w: null, verdict: "failed" } : { w: s, verdict: "" }
  }
  var a = null
  for (var j = 0; j < agents.length; j++) if (agents[j] && s.newPane !== "" && agents[j].pane === s.newPane) a = agents[j]
  if (a) {
    s.listed = true
    s.goneAt = 0
    if (a.status && a.status !== "unknown") return { w: null, verdict: "live" }
  } else if (s.listed) {
    if (!s.goneAt) s.goneAt = now
    if (now - s.goneAt > RESUME_GONE_MS) return { w: null, verdict: "failed" }
  }
  if (now - s.receiptAt > RESUME_LIVE_MS) return { w: null, verdict: a ? "live" : "failed" }
  return { w: s, verdict: "" }
}

function resumeTick(resumes, state, now) {
  var next = {}
  var done = []
  var changed = false
  for (var pane in resumes) {
    if (!Object.prototype.hasOwnProperty.call(resumes, pane)) continue
    var step = resumeStep(resumes[pane], state, now)
    if (step.w) {
      next[pane] = step.w
      for (var k in step.w) if (step.w[k] !== resumes[pane][k]) changed = true
      continue
    }
    changed = true
    done.push({ pane: pane, verdict: step.verdict })
  }
  return { next: changed ? next : null, done: done }
}

// The card's rows: nine at most, each with the key that resumes it (the rest
// wait their turn, and the ring's count still says how many). busy and failed
// are {pane: true} maps from Service: a row on its way back says so, one that
// could not resume says that instead.
function stoppedCard(rows, now, words, busy, failed) {
  var w = words || {}
  var b = busy || {}
  var f = failed || {}
  var list = Array.isArray(rows) ? rows : []
  var out = []
  for (var i = 0; i < list.length && i < MAX_STOPPED_ROWS; i++) {
    var r = list[i]
    var state = b[r.pane] ? "busy" : f[r.pane] ? "failed" : ""
    out.push({
      key: String(i + 1),
      pane: r.pane,
      title: r.title,
      machine: r.machine,
      profile: r.profile,
      state: state,
      sub: state === "busy" ? subOf(r, [w.resuming || "resuming\u2026"])
        : state === "failed" ? subOf(r, [w.couldNotResume || "couldn't resume it"])
        : stoppedSub(r, now, w)
    })
  }
  return { count: list.length, rows: out, more: Math.max(0, list.length - out.length) }
}

// Its folder as a resume takes it: "/abs/here" here, "vps:/abs/here" on
// another machine, as the Mac's Place.on names it.
function stopPlace(row) {
  var path = String((row && row.cwd) || "")
  var machine = String((row && row.machine) || "")
  if (machine === "" || path === "") return path
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:\//.test(path) ? path : machine + ":" + path
}

// What Resume sends to /api/resume (the Mac's Client.resume and
// Sessions.resume): its folder on its own machine, its harness in the profile
// it ran in, its session — or the folder's latest when the core never knew its
// id, mode continue — and a label.
function resumeBody(row) {
  var session = String((row && row.session) || "").replace(/[\u0000-\u001f]/g, "").slice(0, 1024)
  var body = {
    cwd: stopPlace(row),
    kind: String((row && row.kind) || ""),
    session: session,
    mode: session !== "" ? "resume" : "continue",
    text: "",
    label: clip(subOf(row, []), 120)
  }
  var profile = String((row && row.profile) || "")
  if (PROFILE_NAME.test(profile)) body.profile = profile
  return body
}

// The ring's tooltip: "2 stopped · lost in a restart" over what a click does.
function stoppedTip(bead, words) {
  var w = words || {}
  var parts = [fill(w.stoppedCount || "{n} stopped", { n: bead && bead.count ? bead.count : 0 })]
  if (bead && bead.why) parts.push(whyWord(bead.why, w))
  return parts.join(" \u00b7 ") + "\n" + (w.stoppedHint || "click to resume or dismiss")
}

// Agents that report their own working/done/question status to herdr-core
// (daemon/src/hc.ts:348, Onboarding.swift:999-1001).
var REPORTING_HARNESSES = ["claude", "pi", "pi-fabric"]

function statusDetail(harnesses, words) {
  var w = words || {}
  var list = Array.isArray(harnesses) ? harnesses : []
  var seen = Object.create(null)
  var quiet = []
  for (var i = 0; i < list.length; i++) {
    var raw = typeof list[i] === "string" ? list[i] : ""
    var kind = raw.split("[")[0].trim()
    if (!kind || REPORTING_HARNESSES.indexOf(kind) >= 0 || seen[kind]) continue
    seen[kind] = true
    quiet.push(kind)
  }
  quiet.sort()
  if (quiet.length === 0) {
    return w.statusReports || "Claude Code, pi and pi-fabric report working, done and questions themselves."
  }
  if (quiet.length === 1) {
    return fill(
      w.statusReportsOne || "Claude Code, pi and pi-fabric report working, done and questions themselves; {quiet} doesn\u2019t yet, so it shows without a status.",
      { quiet: clip(quiet[0], 32) }
    )
  }
  return fill(
    w.statusReportsMany || "Claude Code, pi and pi-fabric report working, done and questions themselves; {quiet} don\u2019t yet, so they show without a status.",
    { quiet: clip(quiet.join(", "), 96) }
  )
}

// A bead's tooltip (at most two lines): "claude[tom] · reflex · working" on
// line 1; line 2 is the first of: away line, waiting question, started by,
// unknown-status explanation, or hint. A waiting child moves "· started by …"
// to the end of line 1 so its question or hint can own line 2. Plain text:
// the bar's tooltip draws it as PlainText, and every part is clipped.
function tooltip(bead, words, sinceMs, hint, harnesses, question) {
  if (!bead) return ""
  var w = words || {}
  if (bead.stopped) return stoppedTip(bead, w)
  var parts = [clip(bead.spec || bead.kind, 40)]
  if (bead.folder) parts.push(clip(bead.folder, 48))
  if (bead.machine) parts.push(clip(bead.machine, 64))
  var st = bead.starting ? (w.starting || "starting") : (w[bead.mark] || bead.mark)
  if (bead.mark === "waiting" && typeof bead.waitedMs === "number") st += " " + age(bead.waitedMs + Math.max(0, Number(sinceMs) || 0))
  parts.push(st)
  var awayLine = bead.away
    ? clip(fill(w.away || "{machine} isn\u2019t connected. This is what it last showed.", { machine: clip(bead.machine, 64) }), 120)
    : ""
  var qLine = bead.mark === "waiting" && typeof question === "string"
    ? clip(question.replace(/\s+/g, " ").trim(), 120)
    : ""
  var startedLine = bead.startedBy
    ? clip(fill(w.startedBy || "started by {title}", { title: bead.startedBy }), 96)
    : ""
  var unknownLine = ""
  if (!bead.starting && bead.status === "unknown") {
    var hs = Array.isArray(harnesses) ? harnesses.slice() : []
    if (bead.kind) hs.push(bead.kind)
    unknownLine = statusDetail(hs, w)
  }
  var hintLine = clip(String(hint === undefined || hint === null ? "" : hint).replace(/[\r\n]+/g, " "), 96)
  var waitingChild = bead.mark === "waiting" && startedLine !== ""
  if (waitingChild) parts.push(startedLine)
  var line1 = parts.join(" \u00b7 ")
  var line2 = awayLine || qLine || (!waitingChild ? startedLine : "") || unknownLine || hintLine
  return line2 !== "" ? line1 + "\n" + line2 : line1
}

// A /ws/state message: the whole state, or null for anything else (pong,
// garbage, oversized).
function parseState(message) {
  if (typeof message !== "string" || message.length > MAX_MESSAGE) return null
  var v
  try { v = JSON.parse(message) } catch (e) { return null }
  return v && typeof v === "object" && Array.isArray(v.agents) ? v : null
}

// reflexd.env: the token, port, herdr-core session and that session's socket,
// last line wins, as install.sh and the shell scripts read it. The session is
// what reflexd was given (HC_SESSION) and the socket is the one the core it
// watches is served on (REFLEX_CORE_SOCKET), so the bar's own hc calls can
// address that same core; both are parsed as written and validated by the
// caller (socketPath).
function parseEnv(text) {
  var out = { token: "", port: DEFAULT_PORT, session: "", socket: "" }
  var lines = String(text || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var m = /^(REFLEX_TOKEN|REFLEX_PORT|HC_SESSION|REFLEX_CORE_SOCKET)=["']?([^"'\s]*)["']?\s*$/.exec(lines[i])
    if (!m) continue
    if (m[1] === "REFLEX_TOKEN") out.token = m[2]
    else if (m[1] === "HC_SESSION") out.session = m[2]
    else if (m[1] === "REFLEX_CORE_SOCKET") out.socket = m[2]
    else {
      var p = Number(m[2])
      if (Math.floor(p) === p && p > 0 && p < 65536) out.port = p
    }
  }
  return out
}

// The Permission Guard (daemon/src/gate-runtime.ts, board 13): the gate a
// harness's permission prompt goes through instead of you. reflexd owns the
// decisions and the log; these turn the log and `reflex gate status --json`
// into the words Peek and the chips draw. Nothing here answers a question.

// The Mac's decision badges (RoutingPane.swift:1169): Approved green,
// Deferred violet, Blocked amber, Escalated grey; a shadow decision says so.
var GATE_BADGES = { approve: "Approved", defer: "Deferred", reject_hard: "Blocked", ask: "Escalated" }
var GATE_COLOURS = { approve: "#40D187", defer: "#9E7AFF", reject_hard: "#FFB021", ask: "#9A9A9A" }
var GATE_LINES = {
  approve: "Permission Guard approved",
  defer: "Deferred by Permission Guard",
  reject_hard: "Permission Guard blocked",
  ask: "Permission Guard escalated"
}
var GATE_WOULD = { approve: "would approve", defer: "would defer", reject_hard: "would block", ask: "would escalate" }
var GATE_TAILS = {
  approve: "harmless check.",
  defer: "runs once the turn settles, then asks.",
  reject_hard: "never runs.",
  ask: "a question only you can answer."
}
var GATE_MODES = { off: "Off", harmless: "Harmless", intent: "Intent-aligned" }
// The Mac's mode tiles (RoutingPane GateModeInfo), in the order it draws them,
// with the one line under each.
var GATE_MODE_LIST = ["off", "harmless", "intent"]
var GATE_MODE_DETAIL = {
  off: "Every permission prompt asks you directly.",
  harmless: "Approves clearly safe checks and read commands.",
  intent: "Approves safe progress & workflow actions; overrides cautious harness blocks."
}
// The undo windows the Mac's picker offers, in milliseconds.
var GATE_UNDO_STEPS = [0, 500, 1000, 2000, 3000, 5000]
// The harnesses the Mac's "Harness hooks" row lists. codex is last: its
// guard rides its native hook when it has one, its terminal (TUI) otherwise.
var GATE_HARNESSES = ["claude", "pi", "opencode", "agy", "codex"]

// The verdict an event shows, as the Mac's list counts it: a shadow event
// logged as "ask" carries what the guard would have done in rawVerdict.
function gateVerdict(verdict, rawVerdict) {
  var v = String(verdict === undefined || verdict === null ? "" : verdict)
  var r = String(rawVerdict === undefined || rawVerdict === null ? "" : rawVerdict)
  if (v === "ask" && GATE_BADGES.hasOwnProperty(r) && r !== "ask") v = r
  return GATE_BADGES.hasOwnProperty(v) ? v : "ask"
}

// "Deferred", or "Shadow \u00b7 Deferred" in shadow mode: the badge the
// decisions list draws in place of a verdict.
function gateBadge(event) {
  if (!event) return ""
  var word = GATE_BADGES[gateVerdict(event.verdict, event.rawVerdict)]
  return event.shadow === true ? "Shadow \u00b7 " + word : word
}

// The badge's colour, from the fixed tones above (the theme is all greys).
function gateColour(event) {
  if (!event) return ""
  return GATE_COLOURS[gateVerdict(event.verdict, event.rawVerdict)] || ""
}

// The verdict line Peek draws under its 2 px rule, in the board's words:
//   "Deferred by Permission Guard: runs once the turn settles, then asks."
//   "Shadow \u00b7 would approve: read-only command. Nothing was answered."
// words overrides any part from the plugin's catalog; without it the
// English above stands, which is what tests/rail.test.mjs checks.
function gateLine(event, words) {
  if (!event) return ""
  var w = words || {}
  var v = gateVerdict(event.verdict, event.rawVerdict)
  var detail = clip(String(event.reason || event.command || "").replace(/\s+/g, " ").trim(), 160)
  if (detail === "") detail = w["tail." + v] || GATE_TAILS[v]
  else if (!/[.!?]$/.test(detail)) detail += "."
  if (event.shadow === true) {
    return (w.shadowPrefix || "Shadow \u00b7 ") + (w["would." + v] || GATE_WOULD[v]) + ": " + detail + " " + (w.shadow || "Nothing was answered.")
  }
  return (w[v] || GATE_LINES[v]) + ": " + detail
}

// The mode as the settings name it: Off, Harmless, Intent-aligned.
function gateModeName(mode) {
  var m = String(mode === undefined || mode === null ? "" : mode)
  return GATE_MODES.hasOwnProperty(m) ? GATE_MODES[m] : GATE_MODES.off
}

// `reflex gate status|install|uninstall --json` (scripts/reflex-gate.sh
// check_status) or null: {agy, claude, pi, opencode: bool, codex: hook|tui}.
function parseGateStatus(text) {
  var s = String(text || "").trim()
  if (s === "" || s.length > 4096 || s.charAt(0) !== "{") return null
  var v
  try { v = JSON.parse(s) } catch (e) { return null }
  return v && typeof v === "object" && !Array.isArray(v) ? v : null
}

function gateHarness(kind) {
  var k = String(kind === undefined || kind === null ? "" : kind)
  return GATE_HARNESSES.indexOf(k) >= 0
}

// The bare harness names the chips list, as the PATH check asks for them: the
// chips name programs (claude, codex, ...), never /api/config's specs, and a
// profile hides its kind's bare name from those choices.
function gateKinds() {
  return GATE_HARNESSES.slice()
}

// Whether a chip's harness is on PATH here. The list may hold specs
// ("claude[tom]"): a profile runs that kind's own program, so it answers for
// its kind. Peek fades and disables a chip only when this is false, and an
// unread list is not "missing": the chip stays clickable.
function gateOnPath(list, kind) {
  var k = String(kind === undefined || kind === null ? "" : kind)
  var hs = Array.isArray(list) ? list : []
  if (k === "") return false
  for (var i = 0; i < hs.length; i++) {
    var h = String(hs[i] === undefined || hs[i] === null ? "" : hs[i])
    if (h === k) return true
    var open = h.indexOf("[")
    if (open > 0 && h.slice(0, open) === k) return true
  }
  return false
}

// The chips' rows, one per harness the Mac lists: whether its hook is
// installed, and for codex whether a native hook or the terminal (TUI) is
// what carries the guard.
function gateHooks(status) {
  var s = status && typeof status === "object" ? status : {}
  var rows = []
  for (var i = 0; i < GATE_HARNESSES.length; i++) {
    var kind = GATE_HARNESSES[i]
    var v = s[kind]
    var note = ""
    var installed = v === true
    if (kind === "codex") {
      installed = v === "hook"
      note = installed ? "Hook" : "TUI"
    }
    rows.push({ kind: kind, installed: installed, note: note })
  }
  return rows
}

// One gate event with every string clipped: it holds a harness's command
// line, which reaches a Text element.
function gateEvent(e) {
  if (!e || typeof e !== "object") return null
  var at = Number(e.at)
  return {
    id: clip(e.id, 96),
    at: at > 0 ? Math.floor(at) : 0,
    pane: clip(e.pane, 96),
    session: clip(e.session, 96),
    cwd: clip(e.cwd, 400),
    harness: clip(e.harness || "unknown", 24),
    profile: clip(e.profile, 24),
    source: e.source === "hook" ? "hook" : "tui",
    verdict: gateVerdict(e.verdict, e.rawVerdict),
    rawVerdict: gateVerdict(e.rawVerdict || e.verdict, e.rawVerdict),
    command: clip(e.command, 400),
    reason: clip(e.reason, 400),
    steer: clip(e.steer, 160),
    // How long Jev took over this decision; 0 when the event has no such field
    // (an auto-block never asked it).
    jevMs: jevMs(e.jevMs),
    shadow: e.shadow === true,
    away: e.away === true
  }
}

function jevMs(v) {
  var n = Number(v)
  return n > 0 ? Math.min(Math.floor(n), 600000) : 0
}

// A decision counts as deferred for the Deferred-only filter the way the
// Mac's row counts it: its raw verdict, so a shadow "ask" that would have
// deferred is listed too.
function gateIsDeferred(event) {
  if (!event) return false
  var raw = String(event.rawVerdict || "")
  return raw === "defer" || raw === "reject_hard"
}

// Veto (board 13, Models-1.1): the pane a "Veto: never run it" posts to
// /api/gate/veto, which silences the guard on that pane until the next turn.
// The decision's own pane, else the pane the card is about, and "" when
// neither is one: an unchecked string never reaches the body.
function gateVetoPane(event, cardPane) {
  var own = event && typeof event === "object" ? String(event.pane === undefined || event.pane === null ? "" : event.pane) : ""
  if (validPane(own)) return own
  var card = String(cardPane === undefined || cardPane === null ? "" : cardPane)
  return validPane(card) ? card : ""
}

// The rows a card lists, newest first: only the pane the card is about, so
// the log above one agent's question never describes another agent's command.
// An empty pane keeps every row (a caller that has no card open), max caps the
// list at 5 by default.
function gateDecisions(log, pane, onlyDeferred, max) {
  var list = log && Array.isArray(log.events) ? log.events : []
  var want = String(pane === undefined || pane === null ? "" : pane)
  var cap = Number(max)
  if (!(cap > 0)) cap = 5
  var rows = []
  for (var i = 0; i < list.length && i < 64; i++) {
    var e = gateEvent(list[i])
    if (!e) continue
    if (want !== "" && e.pane !== want) continue
    if (onlyDeferred === true && !gateIsDeferred(e)) continue
    rows.push(e)
    if (rows.length >= cap) break
  }
  return rows
}

// "Deferred (3)": how many of the rows the card holds are deferred or blocked.
function gateDeferredCount(rows) {
  var list = Array.isArray(rows) ? rows : []
  var n = 0
  for (var i = 0; i < list.length && i < 64; i++) if (gateIsDeferred(list[i])) n++
  return n
}

// The newest decision in /api/gate/log's payload (reflexd lists newest first),
// or null when the guard has decided nothing yet. A pane keeps it to that
// agent's own decisions, the same rows the card draws.
function gateLatest(log, pane) {
  var rows = gateDecisions(log, pane, false, 1)
  return rows.length > 0 ? rows[0] : null
}

// "12s", "3m", "2h" since the decision; "" when its time is not known.
function gateAgo(event, now) {
  if (!event || !(Number(event.at) > 0)) return ""
  var n = Number(now)
  if (!(n > 0)) n = Date.now()
  var ms = n - Number(event.at)
  return age(ms > 0 ? ms : 0)
}

// The header's pills (RoutingPane's status): which way the guard is running,
// and whether it reads you as away. "Offline" when reflexd is not answering.
function gatePill(status, mode, connected) {
  if (connected === false) return "Offline"
  if (gateModeName(mode) === GATE_MODES.off) return "Off"
  return status && status.shadow === true ? "Shadow" : "Active"
}

// "Present" or "Away", from the status reflexd last answered; "" when the
// guard is off or the status has not arrived (nothing to say).
function gatePresence(status, mode) {
  if (!status || typeof status !== "object") return ""
  if (gateModeName(mode) === GATE_MODES.off) return ""
  return status.isAway === true ? "Away" : "Present"
}

function peekGateText(mode, undoLine, verdictLine) {
  if (gateModeName(mode) === GATE_MODES.off) return ""
  return undoLine || verdictLine || ""
}

// The mode tiles: mode, the Mac's name, and the line under it. words overrides
// any of them from the plugin's catalog.
function gateModes(words) {
  var w = words || {}
  var rows = []
  for (var i = 0; i < GATE_MODE_LIST.length; i++) {
    var m = GATE_MODE_LIST[i]
    rows.push({
      mode: m,
      name: w["mode." + m] || GATE_MODES[m],
      detail: w["modeDetail." + m] || GATE_MODE_DETAIL[m]
    })
  }
  return rows
}

// "Auto (after 10m idle)", "Overnight (Away now)", "Always active": the
// When away row, in the Mac's words (the minutes come from reflexd.env).
function gateAwayName(away, awayIdleSec, words) {
  var w = words || {}
  var a = String(away === undefined || away === null ? "" : away)
  if (a === "on") return w.awayOn || "Overnight (Away now)"
  if (a === "off") return w.awayOff || "Always active"
  var mins = Number(awayIdleSec)
  if (!(mins >= 60)) mins = 600
  mins = Math.floor(mins / 60)
  return fill(w.awayAuto || "Auto (after {min}m idle)", { min: mins })
}

// "Instant (0 s)", "0.5 s", "2 s": the TUI undo delay in the Mac's words.
function gateUndoName(undoMs, words) {
  var w = words || {}
  var ms = Number(undoMs)
  if (!(ms >= 0)) ms = 0
  if (ms >= 10000) ms = 10000
  if (ms === 0) return w.undoInstant || "Instant (0 s)"
  if (ms === 500) return w.undoHalf || "0.5 s"
  return Math.round(ms / 1000) + " s"
}

// The next value in the picker, for a click that cycles: Instant, 0.5 s, 1 s,
// 2 s, 3 s, 5 s and back to Instant.
function gateNextUndo(undoMs) {
  var ms = Number(undoMs)
  if (!(ms >= 0)) ms = 0
  for (var i = 0; i < GATE_UNDO_STEPS.length; i++) if (GATE_UNDO_STEPS[i] > ms) return GATE_UNDO_STEPS[i]
  return GATE_UNDO_STEPS[0]
}

// Auto, Overnight, Always active, and back to Auto.
function gateNextAway(away) {
  var a = String(away === undefined || away === null ? "" : away)
  if (a === "auto") return "on"
  if (a === "on") return "off"
  return "auto"
}

// The Permission Guard's knobs in reflexd.env, read with the same names
// daemon/src/gate-runtime.ts:loadGateConfigFromEnv reads them
// (REFLEX_UNDO_MS is the older name for the undo window).
function parseGate(text) {
  var out = { mode: "off", away: "auto", awayIdleSec: 600, undoMs: 0, shadow: false }
  var lines = String(text || "").split("\n")
  for (var i = 0; i < lines.length; i++) {
    var m = /^(REFLEX_GATE_MODE|REFLEX_GATE_AWAY|REFLEX_GATE_AWAY_IDLE_SEC|REFLEX_GATE_UNDO_MS|REFLEX_UNDO_MS|REFLEX_GATE_SHADOW)=["']?([^"'\s]*)["']?\s*$/.exec(lines[i])
    if (!m) continue
    var v = m[2]
    if (m[1] === "REFLEX_GATE_MODE") {
      if (v === "off" || v === "harmless" || v === "intent") out.mode = v
    } else if (m[1] === "REFLEX_GATE_AWAY") {
      if (v === "auto" || v === "on" || v === "off") out.away = v
    } else if (m[1] === "REFLEX_GATE_AWAY_IDLE_SEC") {
      var idle = Number(v)
      if (idle >= 30) out.awayIdleSec = Math.floor(idle)
    } else if (m[1] === "REFLEX_GATE_SHADOW") {
      out.shadow = v === "1" || v === "true" || v === "yes" || v === "on"
    } else {
      var undo = Number(v)
      if (undo >= 0 && undo <= 10000) out.undoMs = Math.floor(undo)
    }
  }
  return out
}

// The body POSTed to /api/gate/config: the knobs above plus how long the screen
// has been idle, in the ranges reflexd keeps (awayIdleSec at least 30, undoMs at
// most 10000). An idle time it could not read is 0, so an unknown one never
// reads as away. Sent when reflexd.env changes; the idle time alone goes every
// 15 s (Service.pushGateIdle), so the knobs are never pushed over a change made
// somewhere else.
function gateConfigBody(knobs, idleSec) {
  var k = knobs && typeof knobs === "object" ? knobs : {}
  var idle = Number(idleSec)
  var away = Number(k.awayIdleSec)
  return {
    mode: k.mode === "harmless" || k.mode === "intent" ? k.mode : "off",
    away: k.away === "on" || k.away === "off" ? k.away : "auto",
    awayIdleSec: away >= 30 ? Math.floor(away) : 600,
    undoMs: k.undoMs >= 0 && k.undoMs <= 10000 ? Math.floor(k.undoMs) : 0,
    shadow: k.shadow === true,
    idleSec: idle > 0 ? Math.min(Math.floor(idle), 86400) : 0
  }
}

// The knobs reflexd is running that reflexd.env does not say, in reflex-gate-set's
// own keys and values: the web Settings page POSTs /api/gate/config and cannot
// write the file reflexd starts from, so the bar writes that difference into the
// file it already watches and pushes. Only values the helper accepts come back
// (mode, away, away-idle 30..86400, undo 0..10000, shadow on|off), so a write is
// never refused and retried for ever; an empty list is "nothing to adopt".
function gateAdopt(knobs, status) {
  var k = knobs && typeof knobs === "object" ? knobs : {}
  var s = status && typeof status === "object" && !Array.isArray(status) ? status : {}
  var out = []
  var mode = String(s.mode === undefined || s.mode === null ? "" : s.mode)
  if ((mode === "off" || mode === "harmless" || mode === "intent") && mode !== k.mode) {
    out.push({ key: "mode", value: mode })
  }
  var away = String(s.away === undefined || s.away === null ? "" : s.away)
  if ((away === "auto" || away === "on" || away === "off") && away !== k.away) {
    out.push({ key: "away", value: away })
  }
  var idle = Number(s.awayIdleSec)
  if (idle >= 30 && idle <= 86400 && Math.floor(idle) !== Number(k.awayIdleSec)) {
    out.push({ key: "away-idle", value: String(Math.floor(idle)) })
  }
  var undo = Number(s.undoMs)
  if (s.undoMs !== undefined && s.undoMs !== null && undo >= 0 && undo <= 10000 && Math.floor(undo) !== Number(k.undoMs)) {
    out.push({ key: "undo", value: String(Math.floor(undo)) })
  }
  if (typeof s.shadow === "boolean" && s.shadow !== (k.shadow === true)) {
    out.push({ key: "shadow", value: s.shadow ? "on" : "off" })
  }
  return out
}


// The core's socket as a value hc can be given: the path install.sh wrote,
// when it is one a unix socket can live at — no space, no control character,
// no absurd length. Anything else is no setting at all (empty), and hc works
// the socket out the way the core does, rather than being handed a value from
// a file that something else wrote.
function socketPath(s) {
  var v = String(s === undefined || s === null ? "" : s)
  if (!v || v.length > 200) return ""
  for (var i = 0; i < v.length; i++) {
    var c = v.charCodeAt(i)
    if (c <= 0x20 || c === 0x7f) return ""
  }
  return v
}

// Reconnect delay after n failures in a row: 0.5 s doubling to 30 s.
function backoff(n) {
  return Math.min(30000, 500 * Math.pow(2, Math.max(0, Math.min(n, 7) - 1)))
}

// Keep awake's input: how many agents reflexd lists as working, from the same
// state the beads are drawn from. Anything that is not an entry with status
// "working" is not counted.
function working(state) {
  var a = state && Array.isArray(state.agents) ? state.agents : []
  var n = 0
  for (var i = 0; i < a.length; i++) if (a[i] && a[i].status === "working") n++
  return n
}

// Whether the count must be written to $REFLEX_DATA/awake.working. prev -1 is
// "nothing written yet", so the first count is always written: the file
// survives logout and reboot, and a stale "2" from a shell that went away
// while agents worked would otherwise tell the helper for good that agents
// are still working (nobody else writes that file).
function countChanged(prev, n) {
  return typeof prev !== "number" || prev !== n
}

// The keep-awake helper's state ($REFLEX_DATA/awake.json, linux/bin/reflex-awake):
// whether the machine is being held awake and why, as the helper last decided
// it. A file the plugin did not write is untrusted, so every field is
// checked and a file that is not this shape is null, not half-read. now
// (seconds) is the clock staleness is measured against; left out, it is the
// current time.
var AWAKE_MODES = { off: true, agents: true, always: true }
// The helper rewrites awake.json every tick (20 s by default). Three ticks
// missed means no helper: the helper dead, the rail dead, or the shell stopped
// it, so the last state it wrote is not what is happening now.
var AWAKE_STALE = 90

function awake(text, now) {
  var v
  try { v = JSON.parse(String(text === undefined || text === null ? "" : text)) } catch (e) { return null }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null
  var mode = AWAKE_MODES[v.mode] ? v.mode : "agents"
  var floor = typeof v.floor === "number" && v.floor >= 0 && v.floor <= 100 ? Math.floor(v.floor) : 20
  var agentsWorking = typeof v.working === "number" && v.working > 0 ? Math.min(999, Math.floor(v.working)) : 0
  var percent = typeof v.percent === "number" && v.percent >= 0 && v.percent <= 100 ? Math.floor(v.percent) : null
  // Only a file that says when it was written can be called stale; one
  // without `at` is left to its fields (a test fixture, an older helper).
  var at = typeof v.at === "number" && v.at > 0 ? v.at : null
  if (at !== null) {
    var t = typeof now === "number" ? now : Date.now() / 1000
    if (t - at > AWAKE_STALE) return null
  }
  return {
    holding: v.holding === true,
    why: clip(typeof v.why === "string" ? v.why : "", 120),
    mode: mode,
    floor: floor,
    display: v.display === 1 || v.display === true,
    // "sleep" holds the machine only; "sleep:idle" also blocks logind's own
    // idle action. A compositor that dims from its own timer (Hypridle, on
    // Hyprland's idle-inhibit protocol) may still dim the screen.
    what: v.what === "sleep:idle" ? "sleep:idle" : v.what === "sleep" ? "sleep" : "",
    working: agentsWorking,
    battery: v.battery === true,
    percent: percent
  }
}

// Claude's background sessions (app/Sources/Reflex/Sessions.swift:
// removeBackground). reflex-bg-watch posts a note whose pane is
// "bg:<session id>", and Remove on that note runs linux/bin/reflex-claude-bg.
// The id ends up in an argv word, so it is checked here as well as there:
// Claude's own ids are letters, digits, dot, dash and underscore, start with
// a letter or digit, and never with a dash (that would be an option).
var BG_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

// The session id of a background note's pane, or "" for any other pane.
function bgSession(pane) {
  var v = String(pane === undefined || pane === null ? "" : pane)
  if (v.indexOf("bg:") !== 0) return ""
  var id = v.slice(3)
  return BG_ID.test(id) ? id : ""
}

// What a key acts on (one function for all four lists)
// ------------------------------------------------------
// keyTarget(list, key, s) is the row a key would act on, worked out from the
// list's own state s and in the words a caller compares: a pane (Peek, the
// stopped list, the inbox), a row id (the Ask bar), "" when the key's row is
// not there, or null when the key acts on no agent (arrows, tab, esc,
// typing). What is not a pane or a row comes back as "bus:7", "route:7",
// "item:7", "!daemon" or "!wait" (the Ask bar's pick is not made yet, so Enter
// would go where TypeSafe says), which no caller names, so the *KeyOn verbs in
// Service.qml refuse them. The key handlers (peekKey, stoppedKey, inboxKey,
// act) work out their own row; tests/rail.test.mjs runs the real handlers
// against this, so the two cannot drift.
//   peek:    { phase, pane, shown: { via, pane, itemId, options }, yielding }
//   stopped: { open, sel, rows: [pane, ...] }
//   inbox:   { open, menu, connected, tab, cursor, rows: [{ type, pane, itemId }], question: { pane } | null }
//   ask:     { opened, ids: [id, ...], selected: id, plan: Ask.enterPlan's act }
var DIGIT = /^[1-9]$/

function keyTarget(list, key, s) {
  var k = String(key === undefined || key === null ? "" : key)
  if (!s) return null
  if (list === "peek") return peekTarget(k, s)
  if (list === "stopped") return stoppedTarget(k, s)
  if (list === "inbox") return inboxTarget(k, s)
  if (list === "ask") return askTarget(k, s)
  return null
}

function peekTarget(k, s) {
  var shown = s.shown || null
  if (s.phase === "" || k === "esc") return null
  var answers = shown && shown.via === "bus" ? "bus:" + shown.itemId : shown && shown.pane ? shown.pane : shown ? "route:" + shown.itemId : ""
  if (k === "del") {
    if (s.phase === "move" && shown && shown.pane) return shown.pane
    return s.phase === "ask" && shown && shown.via !== "bus" ? answers : null
  }
  if (k === "enter") return !s.pane || (shown && shown.via === "bus") ? null : s.pane
  if (s.yielding) return null
  if (k === "tab") return choice(shown, "\u21e5") ? answers : null
  if (k === "r") return isQueuedCodexQuestion(shown) ? answers : null
  return DIGIT.test(k) && s.phase === "ask" && shown ? answers : null
}

function stoppedTarget(k, s) {
  if (!s.open) return null
  var rows = Array.isArray(s.rows) ? s.rows : []
  if (k === "del" || k === "x" || k === "enter") return rows[s.sel] !== undefined ? rows[s.sel] : ""
  if (DIGIT.test(k)) return rows[Number(k) - 1] !== undefined ? rows[Number(k) - 1] : ""
  return null
}

function inboxTarget(k, s) {
  if (!s.open) return null
  var rows = Array.isArray(s.rows) ? s.rows : []
  var row = s.cursor >= 0 && s.cursor < rows.length ? rows[s.cursor] : null
  if (s.menu) return k === "enter" ? "!daemon" : null
  if (!s.connected && k === "enter") return "!daemon"
  if (k === "enter") {
    if (!row || row.type === "post") return null
    if (row.type === "bg") return bgSession(row.pane) !== "" ? row.pane : null
    return bgSession(row.pane) === "" && validPane(row.pane) ? row.pane : null
  }
  var first = row || (rows.length ? rows[0] : null)
  if (k === "delete") {
    if (s.tab !== "notes" || !first || typeof first.itemId !== "number") return null
    return validPane(first.pane) ? first.pane : "item:" + first.itemId
  }
  if (k === "remove") {
    if (!first) return null
    if (first.type === "stopped") return validPane(first.pane) ? first.pane : null
    return bgSession(first.pane) !== "" ? first.pane : null
  }
  if (DIGIT.test(k) && s.tab === "forYou") return s.question && validPane(s.question.pane) ? s.question.pane : null
  return null
}

function askTarget(k, s) {
  if (!s.opened) return null
  var ids = Array.isArray(s.ids) ? s.ids : []
  if (k === "enter" || k === "ctrl+enter") {
    if (s.plan === "wait") return "!wait"
    return s.plan === "none" ? null : s.selected
  }
  if (k === "ctrl+shift+backspace") return s.selected
  var m = /^ctrl\+([1-9])$/.exec(k)
  if (m) return ids[Number(m[1]) - 1] !== undefined ? ids[Number(m[1]) - 1] : ""
  return null
}

// Remove's two steps, as the Mac's are (Sessions.removeBackground): the first
// ask arms that session, and the same id again while it is armed removes it.
// A pane that is not a background session is refused, and an expired or
// forgotten arm (the caller's ten-second timer) comes back as a new confirm
// rather than a remove. `armed` is what the caller stores; the caller owns
// when it lapses.
function bgRemove(armed, pane) {
  var held = typeof armed === "string" ? armed : ""
  var id = bgSession(pane)
  if (id === "") return { step: "refused", id: "", armed: held }
  if (held !== id) return { step: "confirm", id: id, armed: id }
  return { step: "removing", id: id, armed: "" }
}

// Never let the token reach a log or the IPC dump.
function redact(text, token) {
  var s = String(text || "")
  return token ? s.split(token).join("***") : s
}

// Open in (slice C1)
// ------------------
// A bead's menu (BarWidget.qml) lists what linux/bin/reflex-open-in --list
// says this machine has; the place picked last is what a plain click opens.
// The script does the opening and keeps the choice in <data>/open-in.json;
// these only read what it says and refuse what it must not be given.

var OPEN_IN_DEFAULT = "attach"

// The place a bead's plain click runs, from one machine's listing: the place
// it names as preferred (Rail.openList always sets one), else the terminal.
// null when the listing holds neither (not read yet), so a caller never shows
// a raw id such as "files" for a machine that has no Files.
function preferredPlace(list) {
  var targets = list && Array.isArray(list.targets) ? list.targets : []
  var ids = [list && list.preferred ? list.preferred : "", OPEN_IN_DEFAULT]
  for (var i = 0; i < ids.length; i++) {
    for (var j = 0; j < targets.length; j++) if (targets[j] && ids[i] && targets[j].id === ids[i]) return targets[j]
  }
  return null
}
var OPEN_PLACE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
var OPEN_KINDS = ["herdr", "files", "terminal", "editor"]
var MAX_PLACES = 32

// The place to run, or "" for one that is not a plain id (an id is one argv
// word to the script, so it can't be an option or hold a space, and a number
// or an object is no id at all).
function openPlace(place) {
  if (typeof place !== "string") return ""
  return OPEN_PLACE.test(place) ? place : ""
}

// reflex-open-in --list as the menu needs it: {preferred, machine, ssh,
// targets: [{id, name, kind}]}, or null for anything else. Every field is
// clipped and checked, since the menu draws whatever lands here.
function openList(text) {
  var v
  try { v = JSON.parse(String(text === undefined || text === null ? "" : text)) } catch (e) { return null }
  if (!v || typeof v !== "object" || !Array.isArray(v.targets)) return null
  var targets = []
  for (var i = 0; i < v.targets.length && targets.length < MAX_PLACES; i++) {
    var t = v.targets[i]
    if (!t || typeof t !== "object") continue
    var id = openPlace(t.id)
    if (!id || OPEN_KINDS.indexOf(t.kind) < 0) continue
    targets.push({ id: id, name: clip(t.name === undefined ? id : t.name, 48) || id, kind: t.kind })
  }
  if (targets.length === 0) return null
  return {
    preferred: openPlace(v.preferred) || OPEN_IN_DEFAULT,
    machine: clip(v.machine === undefined ? "" : v.machine, 64),
    ssh: v.ssh === true,
    targets: targets
  }
}

// Ending an agent in two presses (the Mac's CloseSessionButton, Sessions-1.3,
// AgentPopout-3.0): the first arms for CLOSE_MS, a second inside it fires,
// and anything else arms afresh. armed is {pane, at} or null; a new step
// returns {armed, fire}.
var CLOSE_MS = 3000

function closeStep(armed, pane, now) {
  if (!validPane(pane)) return { armed: null, fire: false }
  if (armed && armed.pane === pane && typeof armed.at === "number" &&
      now >= armed.at && now - armed.at <= CLOSE_MS) {
    return { armed: null, fire: true }
  }
  return { armed: { pane: pane, at: now }, fire: false }
}

// Closing a pane reflexd says is already gone counts as success: an agent
// that ended a moment ago closes quietly instead of answering "not_found"
// (Client.swift:187).
var GONE = ["not_found", "no terminal", "not found"]

function alreadyGone(error) {
  var s = String(error === undefined || error === null ? "" : error).toLowerCase()
  for (var i = 0; i < GONE.length; i++) {
    if (s.indexOf(GONE[i]) !== -1) return true
  }
  return false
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

// A move (D7-move, HerdrMove.swift): Reflex closes the agent here and
// resumes the same session there. Only these harnesses resume by id
// (daemon/src/route.ts resumeArgs), and only with a session reflexd knows.
var MOVE_KINDS = { claude: true, pi: true, "pi-fabric": true, codex: true }
var MOVE_KINDS_LIST = ["claude", "pi", "pi-fabric", "codex"]
var MOVE_READY = { idle: true, done: true, finished: true }
var MAX_MOVE_NOTE = 200

// What a move would do with this agent (HerdrMove.readiness): { state, why }.
// state: "ready" moves now; "busy" once its turn ends; "kind" and
// "noSession" explain why it never will (the Mac's menu says the same
// instead of offering a dead button, MoveButton-1.6).
function moveReadiness(a, words) {
  var w = words || {}
  if (!a || typeof a !== "object") return { state: "gone", why: "" }
  var kind = String(a.kind === undefined || a.kind === null ? "" : a.kind)
  if (MOVE_KINDS[kind] !== true) {
    return { state: "kind", why: fill(w["move.kind"] || "Reflex resumes claude, pi, pi-fabric and codex, not {kind}", { kind: kind }) }
  }
  if (typeof a.session !== "string" || a.session === "") {
    return { state: "noSession", why: w["move.noSession"] || "Reflex doesn't know this session's id yet" }
  }
  if (MOVE_READY[String(a.status === undefined || a.status === null ? "" : a.status)] !== true) {
    return { state: "busy", why: w["move.busy"] || "It moves once this turn ends" }
  }
  return { state: "ready", why: "" }
}

// Where this agent can go: this machine (when it is on another one), then
// every machine reflexd lists as connected and it is not already on.
// machines: Ask.machinesOf's rows ({ name, state }); on: "" for here.
function movePlaces(machines, on, words) {
  var w = words || {}
  var here = String(on === undefined || on === null ? "" : on)
  var out = []
  if (here !== "") out.push({ name: ".", label: String(w["move.here"] || ""), away: false })
  var list = Array.isArray(machines) ? machines : []
  for (var i = 0; i < list.length && out.length < 17; i++) {
    var m = list[i]
    if (!m || typeof m.name !== "string" || m.name === "" || m.name === here) continue
    out.push({ name: m.name, label: m.name, away: m.state !== "" && m.state !== "connected" })
  }
  return out
}

// Whether the bead menu says "No other machine": READY is moveReadiness's
// answer, PLACES every place movePlaces lists, before any readiness gate.
function moveNoMachine(ready, places) {
  if (!ready || ready.state === "kind") return false
  return !Array.isArray(places) || places.length === 0
}

// linux/bin/reflex-move's state file, as what to draw beside a bead: pane ->
// { pane, to, phase, note, at }. A line over MAX_MOVE_NOTE is cut, and an
// entry whose pane is not a pane is dropped (it could only reach a command
// as one).
function moveNotes(text) {
  var out = {}
  var s = text === undefined || text === null ? "" : String(text)
  if (s.trim() === "") return out
  var raw = null
  try { raw = JSON.parse(s) } catch (e) { return out }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out
  for (var pane in raw) {
    if (!Object.prototype.hasOwnProperty.call(raw, pane) || !validPane(pane)) continue
    var e = raw[pane]
    if (!e || typeof e !== "object") continue
    out[pane] = {
      pane: pane,
      to: typeof e.to === "string" ? clip(e.to, 64) : "",
      phase: typeof e.phase === "string" ? clip(e.phase, 24) : "",
      note: typeof e.note === "string" ? clip(e.note, MAX_MOVE_NOTE) : "",
      at: typeof e.at === "number" ? e.at : 0
    }
  }
  return out
}

// The line to draw for one pane (""), from that map.
function moveNote(notes, pane) {
  if (!notes || typeof notes !== "object" || !validPane(pane)) return ""
  var e = notes[pane]
  return e && typeof e.note === "string" ? e.note : ""
}

function movePlaceLabel(machine, words) {
  var w = words || {}
  var m = String(machine === undefined || machine === null ? "" : machine)
  return (m === "" || m === ".") ? (w["move.here"] || "this machine") : m
}

// A queued entry for moveNotes, in the Mac's words ("Moves to X once this turn
// ends"), or waiting behind another move already running.
function moveQueuedEntry(pane, machine, waiting, words) {
  var w = words || {}
  var place = movePlaceLabel(machine, w)
  var tmpl = waiting === true
    ? (w["move.waitingNote"] || "Waiting to move to {place}\u2026")
    : (w["move.queuedNote"] || "Moves to {place} once this turn ends")
  return {
    pane: pane,
    to: String(machine === undefined || machine === null ? "" : machine),
    phase: "queued",
    note: clip(fill(tmpl, { place: place }), MAX_MOVE_NOTE),
    at: 0
  }
}

// Whether any move in moveNotes is actively running (copying/closing/starting).
function hasActiveMove(notes) {
  if (!notes || typeof notes !== "object") return false
  for (var p in notes) {
    if (!Object.prototype.hasOwnProperty.call(notes, p)) continue
    var ph = notes[p] && typeof notes[p].phase === "string" ? notes[p].phase : ""
    if (ph === "copying" || ph === "closing" || ph === "starting") return true
  }
  return false
}

// Adopt `phase === "queued"` entries from move.json (e.g. from CLI
// `reflex-move --machine`) into the rail's moveQueue, skipping panes being
// dismissed or currently running, and dropping entries whose disk phase moved on.
function adoptMoveQueue(queue, fileNotes, dismissing, activePane, pendingQueues) {
  var next = {}
  var q = queue && typeof queue === "object" ? queue : {}
  var fn = fileNotes && typeof fileNotes === "object" ? fileNotes : {}
  var dis = dismissing && typeof dismissing === "object" ? dismissing : {}
  var active = typeof activePane === "string" ? activePane : ""
  var pend = pendingQueues && typeof pendingQueues === "object" ? pendingQueues : {}
  for (var k in q) {
    if (!Object.prototype.hasOwnProperty.call(q, k) || !validPane(k) || dis[k]) continue
    if (active !== "" && k === active) continue
    var fe = fn[k]
    if (!pend[k] && fe && (fe.phase === "failed" || fe.phase === "moved" || fe.phase === "copying" || fe.phase === "closing" || fe.phase === "starting")) {
      continue
    }
    next[k] = q[k]
  }
  for (var p in fn) {
    if (!Object.prototype.hasOwnProperty.call(fn, p) || !validPane(p) || dis[p]) continue
    if (active !== "" && p === active) continue
    var e = fn[p]
    if (e && e.phase === "queued" && typeof e.to === "string" && e.to !== "") {
      next[p] = e.to
    }
  }
  return next
}

// Merge move.json entries with in-memory moveQueue entries (so a freshly queued
// move is visible immediately before move.json reloads) and omit panes being
// dismissed. When live agents are passed, queued wording tracks whether the
// agent is idle ("Waiting to move to ...") or busy ("Moves to ... once this
// turn ends").
function mergeMoveNotes(fileNotes, queue, dismissing, words, pendingQueues, agents) {
  var out = {}
  var fn = fileNotes && typeof fileNotes === "object" ? fileNotes : {}
  var dis = dismissing && typeof dismissing === "object" ? dismissing : {}
  var pend = pendingQueues && typeof pendingQueues === "object" ? pendingQueues : {}
  var byPane = null
  if (Array.isArray(agents)) {
    byPane = Object.create(null)
    for (var i = 0; i < agents.length; i++) {
      if (agents[i] && typeof agents[i].pane === "string") byPane[agents[i].pane] = agents[i]
    }
  }
  for (var p in fn) {
    if (!Object.prototype.hasOwnProperty.call(fn, p) || !validPane(p) || dis[p]) continue
    out[p] = fn[p]
  }
  var q = queue && typeof queue === "object" ? queue : {}
  for (var k in q) {
    if (!Object.prototype.hasOwnProperty.call(q, k) || !validPane(k) || dis[k]) continue
    var liveAgent = byPane ? (byPane[k] || null) : null
    var isWaiting = liveAgent ? (moveReadiness(liveAgent, words).state === "ready") : false
    if (!out[k] || out[k].note === "" || (pend[k] && out[k].phase !== "queued")) {
      out[k] = moveQueuedEntry(k, q[k], isWaiting, words)
    } else if (out[k].phase === "queued" && liveAgent) {
      var entry = moveQueuedEntry(k, out[k].to || q[k], isWaiting, words)
      entry.at = out[k].at
      out[k] = entry
    }
  }
  return out
}

// Serialize state-writer ops (`queue` / `dismiss`) per pane: adding an op for
// a pane supersedes any older queued op for that same pane.
function moveStateEnqueue(ops, op) {
  var list = Array.isArray(ops) ? ops : []
  if (!op || !validPane(op.pane)) return list.slice()
  var out = []
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].pane !== op.pane) out.push(list[i])
  }
  out.push(op)
  return out
}

function moveStateDropPane(ops, pane) {
  var list = Array.isArray(ops) ? ops : []
  var out = []
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].pane !== pane) out.push(list[i])
  }
  return out
}

function moveStatePending(ops, runningOp, kind) {
  var latest = Object.create(null)
  if (runningOp && validPane(runningOp.pane)) latest[runningOp.pane] = runningOp.op
  var list = Array.isArray(ops) ? ops : []
  for (var i = 0; i < list.length; i++) {
    var item = list[i]
    if (item && validPane(item.pane)) latest[item.pane] = item.op
  }
  var out = {}
  for (var p in latest) {
    if (latest[p] === kind) out[p] = true
  }
  return out
}

// One queue step on a state push or moveRun exit: starts at most one ready
// pane when !running, keeping any other ready panes and all busy panes queued
// instead of dropping them, and returning dropped panes so move.json drops too.
function moveStep(queue, agents, running, words) {
  var q = queue && typeof queue === "object" ? queue : {}
  var list = Array.isArray(agents) ? agents : []
  var byPane = Object.create(null)
  for (var i = 0; i < list.length; i++) {
    if (list[i] && typeof list[i].pane === "string") byPane[list[i].pane] = list[i]
  }
  var next = {}
  var start = null
  var dropped = []
  var keys = Object.keys(q)
  for (var j = 0; j < keys.length; j++) {
    var p = keys[j]
    if (!validPane(p) || !q[p]) continue
    var r = moveReadiness(byPane[p] || null, words)
    if (r.state === "ready") {
      if (!running && !start) start = { pane: p, machine: q[p] }
      else next[p] = q[p]
    } else if (r.state === "busy") {
      next[p] = q[p]
    } else {
      dropped.push(p)
    }
  }
  return { queue: next, start: start, dropped: dropped }
}

// Guarded queue step for Service.qml: never drops or starts queued moves
// before connect, after disconnect (agentState === null), or while `held`
// masks an empty post-restart state push.
function moveStepForState(queue, connected, agentState, held, running, words) {
  var q = queue && typeof queue === "object" ? queue : {}
  if (connected !== true || !agentState || !Array.isArray(agentState.agents) || !!held) {
    var kept = {}
    for (var k in q) if (Object.prototype.hasOwnProperty.call(q, k) && validPane(k) && q[k]) kept[k] = q[k]
    return { queue: kept, start: null, dropped: [] }
  }
  return moveStep(q, agentState.agents, running, words)
}

// Whether dismissing a move note in PHASE may cancel an active pre-close run
// (empty/queued/copying). Post-close phases (closing/starting) continue recovery.
function moveCancellablePhase(phase) {
  return phase === "" || phase === "queued" || phase === "copying"
}

// Short human label for an agent ("claude in proj"), matching Mac notifications.
function moveAgentLabel(agent, fallbackPane) {
  var a = agent && typeof agent === "object" ? agent : null
  var kind = a && typeof a.kind === "string" ? a.kind.trim() : ""
  var folder = a && typeof a.cwd === "string" ? folderOf(a.cwd) : ""
  if (kind !== "" && folder !== "") return kind + " in " + folder
  if (kind !== "") return kind
  if (folder !== "") return folder
  return typeof fallbackPane === "string" ? fallbackPane : ""
}

// Interpret reflex-move's exit code and output: "moved", "queued" (mid-turn
// requeue, no moved notification), "noop" (already there or cancelled), or "failed".
function moveExitPlan(code, stdout, stderr, pane, machine, words) {
  var w = words || {}
  var outLines = String(stdout === undefined || stdout === null ? "" : stdout)
    .split("\n").map(function (l) { return l.trim() }).filter(function (l) { return l !== "" })
  var rawErrLines = String(stderr === undefined || stderr === null ? "" : stderr)
    .split("\n").map(function (l) { return l.trim() }).filter(function (l) { return l !== "" })
  var targetPane = pane
  var errLines = []
  for (var i = 0; i < rawErrLines.length; i++) {
    var m = /^reflex-move:\s*(?:recovered|moved)-pane=(\S+)$/.exec(rawErrLines[i])
    if (m) {
      if (m[1] === "none") targetPane = ""
      else if (validPane(m[1])) targetPane = m[1]
    } else {
      errLines.push(rawErrLines[i])
    }
  }
  var out = outLines.length > 0 ? outLines[outLines.length - 1] : ""
  var err = errLines.length > 0 ? errLines[0] : ""
  if (out === "cancelled") return { outcome: "noop", pane: targetPane, machine: machine, why: "" }
  if (code !== 0) {
    return { outcome: "failed", pane: targetPane, machine: machine, why: out !== "" ? out : (err !== "" ? err : (w["notice.moveFailed"] || "didn't move")) }
  }
  if (out === "queued") return { outcome: "queued", pane: targetPane, machine: machine, why: "" }
  if (out === "moved") return { outcome: "moved", pane: targetPane, machine: machine, why: "" }
  return { outcome: "noop", pane: targetPane, machine: machine, why: out }
}

// Whether PANE has a move note or queued move worth showing in Peek/tooltip.
function hasMoveStatus(notes, queue, pane) {
  if (!validPane(pane)) return false
  if (moveNote(notes, pane) !== "") return true
  return !!(queue && typeof queue === "object" && queue[pane])
}

// Peek card view for a pane with an active move note or queued move (even when
// it is idle or working with no inbox question).
function peekMove(state, pane, notes, queue) {
  if (!hasMoveStatus(notes, queue, pane)) return null
  var agents = state && Array.isArray(state.agents) ? state.agents : []
  var agent = null
  for (var i = 0; i < agents.length; i++) if (agents[i] && agents[i].pane === pane) agent = agents[i]
  var kind = agent && agent.kind ? clip(agent.kind, 24) : ""
  var profile = clip(agent && agent.profile ? String(agent.profile) : "", 64)
  var folder = agent && agent.cwd ? clip(folderOf(agent.cwd), 48) : ""
  var s = kind !== "" ? clip(spec(kind, profile), 40) : ""
  var head = s !== "" ? (folder !== "" ? s + " \u00b7 " + folder : s) : pane
  return {
    pane: pane,
    itemId: 0,
    machine: machineOf(pane),
    kind: kind,
    listed: !!agent && kind !== "",
    profile: profile,
    spec: s,
    folder: folder,
    head: clip(head, MAX_HEAD),
    mark: agent ? markOf(agent.status) : "idle",
    waitedMs: null,
    question: "",
    via: "move",
    header: "",
    code: "",
    note: "",
    options: []
  }
}

// The Mac's Diag.slow (Daemon.swift:231-242): a send, spawn or resume that
// reflexd took 2 s or more to accept is one line, and so is a call the rail
// gave up on. Only those three are timed: a routing call is slow by design and
// would flood the journal. The query string is dropped, so a path with one
// still reads by its route.
var SLOW_MS = 2000
var CALL_MS = 90000
var SLOW_WHAT = { "/api/send": "send", "/api/spawn": "spawn", "/api/resume": "resume" }

function slowLine(method, path, ms, gaveUp) {
  var m = String(method === undefined || method === null ? "" : method).toUpperCase()
  var p = String(path === undefined || path === null ? "" : path).split("?")[0]
  if (gaveUp) return "reflexd gave no answer to " + m + " " + p + " in " + String(CALL_MS / 1000) + " s"
  if (m !== "POST") return ""
  if (!Object.prototype.hasOwnProperty.call(SLOW_WHAT, p)) return ""
  var took = Number(ms)
  if (!(took >= SLOW_MS)) return ""
  return "reflexd took " + (Math.round(took / 100) / 10).toFixed(1) + " s to accept a " + SLOW_WHAT[p]
}

// Whether a ⋯ menu row may run now: one rule for the keyboard (Service's
// daemonMenuKey) and the mouse (Inbox's runDaemonRow). A faded row (dim) is
// refused, and so is Restart while a restart is already under way, whose own
// row only reads "Restarting…" and is not faded.
function daemonRowRuns(row, phase) {
  if (!row || typeof row !== "object") return false
  if (row.dim === true) return false
  if (row.id === "restart" && phase === "restarting") return false
  return row.id === "restart" || row.id === "log" || row.id === "quit"
}

// Optimistic close (Client.swift:466-478, 849-868): hide a pane as soon as
// close begins; keep it hidden until reflexd confirms and drops it (or 15/30 s
// safety cap), and restore immediately if closeAgent fails.
var CLOSE_CONFIRMED_MS = 15 * 1000
var CLOSE_PENDING_MS = 30 * 1000

function closingStart(map, pane, now) {
  var next = Object.create(null)
  var m = mapOf(map)
  for (var k in m) next[k] = m[k]
  var p = String(pane || "")
  if (validPane(p)) next[p] = { at: typeof now === "number" && isFinite(now) ? now : 0, confirmed: false }
  return next
}

function closingConfirm(map, pane) {
  var m = mapOf(map)
  var p = String(pane || "")
  if (!m[p]) return m
  var next = Object.create(null)
  for (var k in m) next[k] = k === p ? { at: m[k].at, confirmed: true } : m[k]
  return next
}

function closingDrop(map, pane) {
  var m = mapOf(map)
  var p = String(pane || "")
  if (!m[p]) return m
  var next = Object.create(null)
  for (var k in m) if (k !== p) next[k] = m[k]
  return next
}

function closingPrune(map, rawAgents, now) {
  var m = mapOf(map)
  var keys = Object.keys(m)
  if (keys.length === 0) return m
  var t = typeof now === "number" && isFinite(now) ? now : 0
  var livePanes = Object.create(null)
  var xs = Array.isArray(rawAgents) ? rawAgents : []
  for (var i = 0; i < xs.length; i++) if (xs[i] && validPane(xs[i].pane)) livePanes[xs[i].pane] = true
  var next = Object.create(null)
  for (var j = 0; j < keys.length; j++) {
    var k = keys[j]
    var entry = m[k]
    if (!entry || typeof entry !== "object") continue
    var age = t - (typeof entry.at === "number" ? entry.at : 0)
    var limit = entry.confirmed ? CLOSE_CONFIRMED_MS : CLOSE_PENDING_MS
    if ((entry.confirmed && !livePanes[k]) || age > limit) continue
    next[k] = entry
  }
  return next
}

function withoutClosing(state, map) {
  var m = mapOf(map)
  var keys = Object.keys(m)
  if (!state || keys.length === 0) return state
  var next = {}
  for (var k in state) next[k] = state[k]
  if (Array.isArray(state.agents)) {
    next.agents = state.agents.filter(function (a) { return a && !m[a.pane] })
  }
  if (Array.isArray(state.inbox)) {
    next.inbox = state.inbox.filter(function (it) { return it && (!m[it.pane] || it.kind === "route") })
  }
  return next
}

// Notification toggles in $REFLEX_DATA/settings.json (written by the web UI
// via ADR 0004 /api/settings). All three default to true unless explicitly false.
function notifyPrefsOf(raw) {
  var prefs = { waiting: true, done: true, posts: true }
  try {
    var v = JSON.parse(String(raw === undefined || raw === null ? "" : raw))
    if (v && typeof v === "object") {
      if (v.notifyWaiting === false) prefs.waiting = false
      if (v.notifyDone === false) prefs.done = false
      if (v.notifyPosts === false) prefs.posts = false
    }
  } catch (e) {}
  return prefs
}

// A TUI approval still inside its undo window (board 13): the row reflexd's
// /api/gate/status lists in pendingUndo for this pane, with the milliseconds
// left at now, or null.
function gateUndoFor(status, pane, now) {
  var list = status && Array.isArray(status.pendingUndo) ? status.pendingUndo : []
  var t = Number(now)
  if (!(t > 0)) t = Date.now()
  for (var i = 0; i < list.length && i < 64; i++) {
    var r = list[i]
    if (!r || r.pane !== pane) continue
    var until = Number(r.until)
    var left = until > 0 ? until - t : Number(r.leftMs)
    if (!(left > 0)) return null
    return { pane: pane, leftMs: Math.floor(left), reason: clip(String(r.reason || "").replace(/\s+/g, " ").trim(), 120) }
  }
  return null
}

// "Permission Guard approves in 2 s \u00b7 harmless check"
function gateUndoLine(undo, template) {
  if (!undo) return ""
  var s = Math.max(1, Math.ceil(undo.leftMs / 1000))
  var line = fill(template || "Permission Guard approves in {s} s", { s: s })
  return undo.reason !== "" ? line + " \u00b7 " + undo.reason : line
}

// The Peek card for a working agent whose newest guard decision deferred its
// command (board 13): the command and two keyed rows, one to let it run when
// the turn ends and one to veto it. null for anything else.
function peekGate(state, pane, log, words) {
  if (!state || !validPane(pane)) return null
  var ev = gateLatest(log, pane)
  if (!ev || ev.shadow || ev.rawVerdict !== "defer") return null
  var agents = Array.isArray(state.agents) ? state.agents : []
  var agent = null
  for (var i = 0; i < agents.length; i++) if (agents[i] && agents[i].pane === pane) agent = agents[i]
  if (!agent || markOf(agent.status) !== "working") return null
  var w = words || {}
  var kind = clip(agent.kind || "agent", 24)
  var profile = clip(agent.profile ? String(agent.profile) : "", 64)
  var folder = clip(folderOf(agent.cwd), 48)
  var s = clip(spec(kind, profile), 40)
  return {
    pane: pane,
    itemId: 0,
    machine: machineOf(pane),
    kind: kind,
    listed: true,
    profile: profile,
    spec: s,
    folder: folder,
    head: clip(folder !== "" ? s + " \u00b7 " + folder : s, MAX_HEAD),
    mark: "working",
    waitedMs: null,
    question: clip(ev.command || ev.reason, MAX_QUESTION),
    via: "gate",
    header: "",
    code: "",
    note: "",
    options: [
      { key: "1", label: w.letRun || "Let it run when the turn ends", keys: null },
      { key: "2", label: w.veto || "Veto: never run it", keys: null }
    ]
  }
}

// What a bead's tooltip adds about the guard's last word on its agent:
// "Blocked while you were away: rm -rf ~/.config \u00b7 9m". "" when it has
// blocked or deferred nothing.
function gateTip(event, now, words) {
  if (!event || event.shadow) return ""
  var w = words || {}
  var head = ""
  if (event.verdict === "reject_hard") head = event.away ? (w.blockedAway || "Blocked while you were away") : (w.blocked || "Blocked by Permission Guard")
  else if (event.rawVerdict === "defer") head = w.deferred || "Deferred by Permission Guard"
  if (head === "") return ""
  var what = clip(String(event.command || event.reason || "").replace(/\s+/g, " ").trim(), 60)
  var ago = gateAgo(event, now)
  return head + (what !== "" ? ": " + what : "") + (ago !== "" ? " \u00b7 " + ago : "")
}

if (typeof module !== "undefined") {
  module.exports = {
    dotsLabel: dotsLabel, routeOptions: routeOptions, gateUndoFor: gateUndoFor, gateUndoLine: gateUndoLine,
    peekGate: peekGate, gateTip: gateTip,
    MAX_BEADS: MAX_BEADS, bgBeadsOf: bgBeadsOf, validPane: validPane, machineOf: machineOf, markOf: markOf,
    colour: colour, clip: clip, folderOf: folderOf, order: order, view: view, age: age, tooltip: tooltip,
    spec: spec, parentOf: parentOf, nest: nest, nestBeads: nestBeads, depthOf: depthOf,
    starterName: starterName, groupRuns: groupRuns, liveRows: liveRows, titleOf: titleOf, MAX_DEPTH: MAX_DEPTH,
    MAX_QUERY: MAX_QUERY, queryOf: queryOf, filterAdd: filterAdd, filterTrim: filterTrim,
    matches: matches, filtered: filtered, matchingIndices: matchingIndices, snapMatch: snapMatch,
    foundOf: foundOf, clampIndex: clampIndex, beadKeyStep: beadKeyStep, findVerb: findVerb, findCard: findCard,
    ranked: ranked, stateRows: stateRows, glyphLine: glyphLine, stateTip: stateTip, markRank: markRank, MARK_ORDER: MARK_ORDER,
    beadKey: beadKey, freeze: freeze, newestWaiting: newestWaiting,
    parseState: parseState, parseEnv: parseEnv, socketPath: socketPath, backoff: backoff, redact: redact, awake: awake,
    bgSession: bgSession, bgRemove: bgRemove,
    working: working, countChanged: countChanged,
    asksOf: asksOf, questionOf: questionOf, peek: peek, peekRoute: peekRoute, routeOf: routeOf, choice: choice,
    questions: questions, crossFades: crossFades, questionIndex: questionIndex, stepQuestion: stepQuestion, dots: dots, MAX_DOTS: MAX_DOTS,
    peekPrefs: peekPrefs, peekPrefsText: peekPrefsText, pinNext: pinNext, pinStep: pinStep, pinFill: pinFill,
    withoutItem: withoutItem, pinWord: pinWord, doneAdd: doneAdd, doneKeep: doneKeep, doneDrop: doneDrop, doneIds: doneIds, MAX_DONE: MAX_DONE,
    peekAway: peekAway, peekTakesKeys: peekTakesKeys, PEEK_STAYS: PEEK_STAYS,
    fill: fill, arrivals: arrivals, notice: notice, routeArrivals: routeArrivals, routeNotice: routeNotice,
    stoppedRows: stoppedRows, stoppedBead: stoppedBead, stoppedCard: stoppedCard, resumeStep: resumeStep, resumeTick: resumeTick, keyList: keyList,
    stepIndex: stepIndex,
    stoppedSub: stoppedSub, stoppedTip: stoppedTip, whyWord: whyWord, agoText: agoText,
    subOf: subOf, stopPlace: stopPlace, resumeBody: resumeBody,
    noticeKind: noticeKind, itemArrivals: itemArrivals, itemNotice: itemNotice,
    postArrivals: postArrivals, postNotice: postNotice, said: said, replyKind: replyKind, replyLines: replyLines, MAX_POSTS: MAX_POSTS,
    badgeOf: badgeOf, badgeLabel: badgeLabel, badgeTip: badgeTip, MAX_COUNT: MAX_COUNT,
    askBound: askBound, askChordOf: askChordOf, askTip: askTip,
    clears: clears, readsOf: readsOf, pendingOf: pendingOf,
    isActionableAsk: isActionableAsk, isQueuedCodexQuestion: isQueuedCodexQuestion,
    isCodexFolderAccess: isCodexFolderAccess, askedAfter: askedAfter,
    updates: updates, behind: behind, updateTarget: updateTarget, updateTip: updateTip,
    gateVerdict: gateVerdict, gateBadge: gateBadge, gateColour: gateColour, gateLine: gateLine, peekGateText: peekGateText,
    gateModeName: gateModeName, parseGateStatus: parseGateStatus, gateHarness: gateHarness,
    gateKinds: gateKinds, gateOnPath: gateOnPath, gateHooks: gateHooks,
    gateEvent: gateEvent, gateLatest: gateLatest, parseGate: parseGate,
    gateConfigBody: gateConfigBody, gateIsDeferred: gateIsDeferred, gateDecisions: gateDecisions,
    gateVetoPane: gateVetoPane, gateAdopt: gateAdopt,
    gateDeferredCount: gateDeferredCount, gateAgo: gateAgo, gatePill: gatePill, gatePresence: gatePresence,
    gateModes: gateModes, gateAwayName: gateAwayName, gateUndoName: gateUndoName,
    gateNextUndo: gateNextUndo, gateNextAway: gateNextAway,
    OPEN_IN_DEFAULT: OPEN_IN_DEFAULT, preferredPlace: preferredPlace, openPlace: openPlace, openList: openList,
    CLOSE_MS: CLOSE_MS, closeStep: closeStep, alreadyGone: alreadyGone,
    CLOSE_CONFIRMED_MS: CLOSE_CONFIRMED_MS, CLOSE_PENDING_MS: CLOSE_PENDING_MS,
    closingStart: closingStart, closingConfirm: closingConfirm, closingDrop: closingDrop,
    closingPrune: closingPrune, withoutClosing: withoutClosing,
    HOLD_MS: HOLD_MS, FORGET_MS: FORGET_MS, emptyHold: emptyHold, connectedOf: connectedOf,
    awayOf: awayOf, openFailure: openFailure, heldOn: heldOn, heldPanes: heldPanes, holdPanes: holdPanes,
    holdMachines: holdMachines, holdForgot: holdForgot, holdApply: holdApply,
    holdForget: holdForget, holdForgetMachine: holdForgetMachine, withHeld: withHeld,
    daemonRowRuns: daemonRowRuns,
    SHELLS: SHELLS, paneJson: paneJson, paneGone: paneGone,
    busRequests: busRequests, busView: busView, busNote: busNote, busWhat: busWhat, busFrom: busFrom,
    busPane: busPane, busRunNote: busRunNote,
    REPORTING_HARNESSES: REPORTING_HARNESSES, statusDetail: statusDetail,
    MOVE_KINDS: MOVE_KINDS, MOVE_KINDS_LIST: MOVE_KINDS_LIST, MAX_MOVE_NOTE: MAX_MOVE_NOTE,
    moveReadiness: moveReadiness, movePlaces: movePlaces, moveNoMachine: moveNoMachine, moveNotes: moveNotes, moveNote: moveNote,
    movePlaceLabel: movePlaceLabel, moveQueuedEntry: moveQueuedEntry, hasActiveMove: hasActiveMove,
    adoptMoveQueue: adoptMoveQueue, mergeMoveNotes: mergeMoveNotes, moveStep: moveStep, moveStepForState: moveStepForState,
    moveCancellablePhase: moveCancellablePhase, moveAgentLabel: moveAgentLabel,
    moveStateEnqueue: moveStateEnqueue, moveStateDropPane: moveStateDropPane, moveStatePending: moveStatePending,
    moveExitPlan: moveExitPlan, hasMoveStatus: hasMoveStatus, peekMove: peekMove,
    slowLine: slowLine, SLOW_MS: SLOW_MS, CALL_MS: CALL_MS,
    notifyPrefsOf: notifyPrefsOf,
    keyTarget: keyTarget
  }
}
