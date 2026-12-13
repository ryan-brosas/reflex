.pragma library
.import "Rail.js" as Rail

// What the Inbox popup shows (Paper board 11): the question waiting on you
// first, then the open For You posts, the replies agents finished with,
// reflex's own notes, and every agent, filterable. Pure functions, no Qt, so
// tests/inbox.test.mjs runs them under bun. Service.qml holds the tab, the
// cursor and the filter and calls these; Inbox.qml only draws the result.
//
// This is the quick view; the full feed (comments, media, resolved posts) and
// the settings stay in the web app, as ADR 0001 has it. ADR 0003 records the
// amendment: the inbox itself is also readable from the rail.

var TABS = ["forYou", "replies", "notes", "agents"]
var MAX_ROWS = 40
var MAX_POSTS = 20
var MAX_TITLE = 160
var MAX_BODY = 400
var MAX_FILTER = 40

// Agent text: no control characters, newlines kept for bodies, every field
// clipped, so a pane's screen can never grow the card or smuggle markup
// (QML draws every one of these as PlainText).
function text(v, max) {
  if (typeof v !== "string") return ""
  return Rail.clip(v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " "), max)
}

function bodyOf(v, max) {
  if (typeof v !== "string") return ""
  return Rail.clip(v.replace(/\r/g, "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " "), max)
}

function agentOf(state, pane) {
  var list = state && Array.isArray(state.agents) ? state.agents : []
  for (var i = 0; i < list.length; i++) if (list[i] && list[i].pane === pane) return list[i]
  return null
}

// Milliseconds since an item's `at`, by reflexd's own clock (state.now), or
// null when either side has no usable time.
function ageMs(state, at) {
  var now = state && typeof state.now === "number" ? state.now : 0
  var t = typeof at === "number" && at > 0 ? at : 0
  if (!(now > 0) || !t) return null
  return Math.max(0, now - t)
}

// The arrow keys an option is pressed with (pi's → list: "up", "down",
// "enter"), or null. Validated here as well as in Rail.choice, so a body that
// smuggles anything else into a list never reaches `hc keys`.
function keysOf(o) {
  if (!o || !Array.isArray(o.keys) || o.keys.length === 0 || o.keys.length > 12) return null
  for (var i = 0; i < o.keys.length; i++) if (Rail.LINE_KEYS[o.keys[i]] !== true) return null
  return o.keys.slice()
}

// The live questions, the oldest first: the card the popup opens on (board
// 11, "the oldest live question", answered with 1-3, tab for the next).
// Only asks with choices: one reflexd can press (via "reflexd", POST
// /api/answer), or a pi → list Rail.peek reads as keys (via "keys", `hc keys`,
// the keys the option is pressed with carried along). A route pick is the Ask
// bar's, not this popup's.
function questions(state) {
  var asks = Rail.asksOf(state ? state.inbox : null)
  var out = []
  for (var pane in asks) {
    if (!Rail.validPane(pane)) continue
    var p = Rail.peek(state, pane)
    if (!p || !Array.isArray(p.options) || p.options.length === 0) continue
    var a = agentOf(state, pane)
    var at = typeof asks[pane].at === "number" ? asks[pane].at : 0
    out.push({
      pane: pane,
      itemId: p.itemId,
      kind: text(p.kind, 24),
      head: text(p.head, 64),
      folder: text(a ? Rail.folderOf(a.cwd) : "", 48),
      machine: text(p.machine, 64),
      mark: p.mark,
      question: text(p.question, 600),
      // The channel the answer goes back on: reflexd holds no options for a pi
      // → list, so that one is answered by pressing its keys.
      via: p.via === "keys" ? "keys" : "reflexd",
      options: p.options.map(function (o) { return { key: String(o.key), label: text(o.label, 120), keys: keysOf(o) } }),
      at: at,
      ageMs: ageMs(state, at)
    })
  }
  out.sort(function (x, y) { return x.at - y.at || (x.pane < y.pane ? -1 : x.pane > y.pane ? 1 : 0) })
  return out.slice(0, MAX_ROWS)
}

// The open For You posts, as /api/feed listed them (reflexd's own order:
// urgent first, then score, then newest). Untrusted JSON: fields are checked
// and clipped, and a post without an id is not one.
function posts(raw) {
  var list = Array.isArray(raw) ? raw : []
  var out = []
  for (var i = 0; i < list.length && out.length < MAX_POSTS; i++) {
    var p = list[i]
    if (!p || typeof p !== "object") continue
    var id = text(p.id, 64)
    if (id === "") continue
    out.push({
      id: id,
      pane: text(p.authorPane, 64),
      author: text(p.authorName, 48),
      project: text(p.project, 48),
      machine: text(p.machine, 64),
      title: text(p.title, MAX_TITLE),
      body: bodyOf(p.body, MAX_BODY),
      at: typeof p.at === "number" && p.at > 0 ? p.at : typeof p.updatedAt === "number" ? p.updatedAt : 0
    })
  }
  return out
}

// An inbox item of one kind, in reflexd's order (newest first), clipped.
function itemsOf(state, kind) {
  var list = state && Array.isArray(state.inbox) ? state.inbox : []
  var out = []
  for (var i = 0; i < list.length && out.length < MAX_ROWS; i++) {
    var it = list[i]
    if (!it || it.kind !== kind || typeof it.id !== "number") continue
    out.push({ item: it, index: i })
  }
  out.sort(function (x, y) {
    var ax = typeof x.item.at === "number" ? x.item.at : 0
    var ay = typeof y.item.at === "number" ? y.item.at : 0
    return ay - ax || x.index - y.index
  })
  return out.map(function (x) { return x.item })
}

function kindOf(state, it) {
  var a = it.pane && Rail.validPane(it.pane) ? agentOf(state, it.pane) : null
  var raw = a && a.kind ? a.kind : String(it.agent || "agent").split(" \u00b7 ")[0]
  if (a && a.profile) return text(Rail.spec(text(raw, 24), String(a.profile)), 40)
  return text(raw, raw.indexOf("[") >= 0 ? 40 : 24)
}

// Replies: what each finished agent said last, as reflexd's "ready" item
// carries it (the screen's tail), newest first.
function replies(state, w) {
  var list = itemsOf(state, "ready")
  var words = w || {}
  return list.map(function (it) {
    var a = it.pane && Rail.validPane(it.pane) ? agentOf(state, it.pane) : null
    var kind = kindOf(state, it)
    var folder = a ? text(Rail.folderOf(a.cwd), 48) : ""
    return {
      type: "reply",
      itemId: it.id,
      pane: text(it.pane, 64),
      head: folder
        ? Rail.fill(words.finished || "{kind} finished \u00b7 {folder}", { kind: kind, folder: folder })
        : Rail.fill(words.finishedBare || "{kind} finished", { kind: kind }),
      machine: text(a ? Rail.machineOf(a.pane) : "", 64),
      mark: "done",
      title: "",
      body: bodyOf(it.body, MAX_BODY),
      at: typeof it.at === "number" ? it.at : 0,
      ageMs: ageMs(state, it.at)
    }
  })
}

// Notes: what reflex itself had to tell you (a start that failed, a request it
// could not route, a move that landed), newest first.
function notes(state, w) {
  var list = itemsOf(state, "note")
  var words = w || {}
  return list.map(function (it) {
    var agent = text(it.agent || "reflex", 48)
    var title = text(it.title, MAX_TITLE)
    var a = it.pane && Rail.validPane(it.pane) ? agentOf(state, it.pane) : null
    return {
      type: "note",
      itemId: it.id,
      pane: text(it.pane, 64),
      head: title
        ? Rail.fill(words.note || "{agent} \u00b7 {title}", { agent: agent, title: title })
        : agent,
      machine: a ? text(Rail.machineOf(a.pane), 64) : "",
      mark: a ? Rail.markOf(a.status) : "idle",
      title: "",
      body: bodyOf(it.body, MAX_BODY),
      at: typeof it.at === "number" ? it.at : 0,
      ageMs: ageMs(state, it.at)
    }
  })
}

// Whether a finished agent's reply is still unread: reflexd keeps its "ready"
// item until the pane is opened.
function unread(state, pane) {
  var list = state && Array.isArray(state.inbox) ? state.inbox : []
  for (var i = 0; i < list.length; i++) {
    var it = list[i]
    if (it && it.pane === pane && it.kind === "ready") return true
  }
  return false
}

function nonEmpty(s) {
  return String(s === undefined || s === null ? "" : s) !== ""
}

function matches(filter) {
  var q = String(filter || "").trim().toLowerCase().slice(0, MAX_FILTER)
  if (q === "") return function () { return true }
  return function (row) {
    var hay = [row.title, row.spec, row.kind, row.folder, row.machine, row.head, row.startedBy, row.mark].join("\n").toLowerCase()
    return hay.indexOf(q) >= 0
  }
}

// Every live agent, in the rail's order, its question (or title) over
// "<spec> · <folder> · <state>" (board 11's rows, the Mac's AgentRow).
function agents(state, ord, filter) {
  var list = state && Array.isArray(state.agents) ? state.agents : []
  var byPane = Object.create(null)
  for (var b = 0; b < list.length; b++) {
    if (list[b] && Rail.validPane(list[b].pane)) byPane[list[b].pane] = list[b]
  }
  var order = Rail.order(Array.isArray(ord) ? ord : [], list)
  var out = []
  for (var i = 0; i < order.length && out.length < MAX_ROWS; i++) {
    var a = byPane[order[i]]
    if (!a) continue
    var mark = Rail.markOf(a.status)
    var kind = text(a.kind || "agent", 24)
    var profile = text(a.profile ? String(a.profile) : "", 64)
    var spec = text(Rail.spec(kind, profile), 40)
    var folder = text(Rail.folderOf(a.cwd), 48)
    var machine = text(Rail.machineOf(a.pane), 64)
    var asked = a.status === "blocked" ? Rail.peek(state, a.pane) : null
    var title = asked && asked.question ? text(asked.question, MAX_TITLE) : text(a.title, MAX_TITLE)
    if (title === "") title = folder !== "" ? folder : spec
    var up = Rail.parentOf(a.pane, byPane)
    var startedBy = up === "" ? "" : text(Rail.starterName(byPane[up]), 48)
    out.push({
      type: "agent",
      pane: a.pane,
      itemId: -1,
      mark: mark,
      kind: kind,
      profile: profile,
      spec: spec,
      folder: folder,
      machine: machine,
      depth: 0,
      startedBy: startedBy,
      title: title,
      head: "",
      body: "",
      at: 0,
      ageMs: null
    })
  }
  var visible = out.filter(matches(filter))
  var shown = Object.create(null)
  for (var j = 0; j < visible.length; j++) if (byPane[visible[j].pane]) shown[visible[j].pane] = byPane[visible[j].pane]
  for (var k = 0; k < visible.length; k++) visible[k].depth = Rail.depthOf(visible[k].pane, shown)
  return visible
}

// The row's state words, gluing the data parts the way Rail.tooltip does.
// English is built here only as the fallback when a catalog is incomplete;
// every language ships the whole line in i18n/en.json.
function agentMeta(row, w) {
  var words = w || {}
  var state = row.mark === "waiting" ? (words.needsYou || "waiting")
    : row.mark === "working" ? (words.working || "working")
    : row.mark === "done" ? (row.unread ? (words.doneUnread || "done, unread") : (words.done || "done"))
    : (words.idle || "idle")
  var parts = [row.spec || row.kind, row.folder, row.machine, state]
  if (row.startedBy) parts.push(Rail.fill(words.startedBy || "started by {title}", { title: row.startedBy }))
  return parts.filter(nonEmpty).join(" \u00b7 ")
}

function bgAgentRows(pasts, filter, w) {
  var list = Array.isArray(pasts) ? pasts : []
  var words = w || {}
  var out = []
  var seen = Object.create(null)
  for (var i = 0; i < list.length; i++) {
    var p = list[i]
    if (!p || p.state !== "running" || p.agent !== "claude") continue
    var id = String(p.id || "")
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) || seen[id]) continue
    seen[id] = true
    var profile = text(p.profile ? String(p.profile) : "", 64)
    var spec = text(p.spec || Rail.spec("claude", profile), 40)
    var folder = text(p.folder || Rail.folderOf(p.cwd), 48)
    var machine = text(p.machine || "", 64)
    var title = text(p.title, MAX_TITLE)
    if (title === "") title = folder !== "" ? folder : spec
    var head = Rail.fill(words.bgRunning || "{spec} \u00b7 {folder} \u00b7 background \u00b7 running", {
      spec: spec,
      folder: folder || spec
    })
    out.push({
      type: "bg",
      pane: "bg:" + id,
      sessionId: id,
      cwd: String(p.cwd || ""),
      itemId: -1,
      mark: "working",
      kind: "claude",
      profile: profile,
      spec: spec,
      folder: folder,
      machine: machine,
      depth: 0,
      startedBy: "",
      title: title,
      head: head,
      body: "",
      at: 0,
      ageMs: null
    })
  }
  return out.filter(matches(filter))
}

// Board 11's All agents meta line, applied to every agent row.
function agentRows(state, ord, filter, w, pasts) {
  var list = agents(state, ord, filter)
  for (var i = 0; i < list.length; i++) {
    list[i].unread = unread(state, list[i].pane)
    list[i].head = agentMeta(list[i], w)
  }
  var bg = bgAgentRows(pasts, filter, w)
  if (bg.length > 0 && list.length < MAX_ROWS) {
    list = list.concat(bg.slice(0, MAX_ROWS - list.length))
  }
  return list
}

// The posts of For You: head "hermes posted · jev-plugin-restore", then the
// post's title and body.
function postRows(raw, state, w) {
  var words = w || {}
  var list = posts(raw)
  return list.map(function (p) {
    var a = p.pane && Rail.validPane(p.pane) ? agentOf(state, p.pane) : null
    var name = p.author !== "" ? p.author : p.pane !== "" ? p.pane : "agent"
    return {
      type: "post",
      id: p.id,
      itemId: -1,
      pane: p.pane,
      head: p.project !== ""
        ? Rail.fill(words.posted || "{name} posted \u00b7 {project}", { name: name, project: p.project })
        : Rail.fill(words.postedBare || "{name} posted", { name: name }),
      machine: p.machine,
      mark: a ? Rail.markOf(a.status) : "idle",
      kind: "post",
      folder: p.project,
      title: p.title,
      body: p.body,
      at: p.at,
      ageMs: ageMs(state, p.at)
    }
  })
}

// The rows of one tab, ready to draw.
function rows(args) {
  var a = args || {}
  var tab = String(a.tab || "forYou")
  var state = a.state || null
  var w = a.words || {}
  if (tab === "replies") return replies(state, w)
  if (tab === "notes") return notes(state, w)
  if (tab === "agents") return agentRows(state, a.ord, a.filter, w, a.pasts)
  return postRows(a.posts, state, w)
}

// What each tab's label counts: For You is the questions plus the open posts
// (the same pair the count on the Ask glyph adds up), the rest their items.
function counts(state, rawPosts, pasts) {
  var list = state && Array.isArray(state.inbox) ? state.inbox : []
  var ready = 0
  var notesN = 0
  for (var i = 0; i < list.length; i++) {
    if (!list[i]) continue
    if (list[i].kind === "ready") ready++
    else if (list[i].kind === "note") notesN++
  }
  var live = state && Array.isArray(state.agents) ? state.agents.filter(function (x) { return x && Rail.validPane(x.pane) }).length : 0
  var bgCount = bgAgentRows(pasts, "", {}).length
  var open = Array.isArray(rawPosts) ? Math.min(rawPosts.length, MAX_POSTS) : 0
  return { forYou: questions(state).length + open, replies: ready, notes: notesN, agents: live + bgCount }
}

// Whether nothing at all waits: no question, post, reply, note or agent.
function quiet(counts) {
  var c = counts || {}
  return !((c.forYou > 0) || (c.replies > 0) || (c.notes > 0) || (c.agents > 0))
}

function tabIndex(tab) {
  var i = TABS.indexOf(String(tab || ""))
  return i < 0 ? 0 : i
}

// The tab `step` along, wrapping: Tab's switch for a tab that has nowhere
// else to go.
function nextTab(tab, step) {
  var i = tabIndex(tab)
  var n = TABS.length
  var s = Math.floor(Number(step) || 0) % n
  return TABS[((i + s) % n + n) % n]
}

// The pane whose question is the newest wait, for the click on the Ask glyph
// (MenuBar-1.1: the panel opens on what needs you, not on an empty Ask bar).
// A starting bead has no pane and no question; one whose ask has gone is not
// a question any more. The youngest wait wins, and the rail's order breaks a
// tie (no waitedMs, as when reflexd has no clock for it).
function newestWait(beads) {
  var list = Array.isArray(beads) ? beads : []
  var best = null
  for (var i = 0; i < list.length; i++) {
    var b = list[i]
    if (!b || b.starting || b.mark !== "waiting" || typeof b.askId !== "number") continue
    if (!best) {
      best = b
      continue
    }
    var wb = typeof b.waitedMs === "number" ? b.waitedMs : Number.MAX_SAFE_INTEGER
    var wbest = typeof best.waitedMs === "number" ? best.waitedMs : Number.MAX_SAFE_INTEGER
    if (wb < wbest) best = b
  }
  return best ? best.pane : ""
}

// The ⋯ menu in the header (Board 17.8/17.9): the Mac's ⋯ at the foot of its
// menu bar panel, which restarts reflexd, opens its log and quits Reflex. The
// first row is not a row: it says what reflexd is doing right now, so the menu
// still reads while every other entry waits. The Mac times its own restart
// (Daemon.restart), so the three phases here are its three states: restarting,
// back, and did not come back.
var DAEMON_GLYPH = { restart: "\uf01e", start: "\uf04b", log: "\uf0f6", quit: "\uf011", check: "\uf00c", warn: "\uf071" }

function daemonMenu(connected, agents, phase, w) {
  var words = w || {}
  var up = connected === true
  var n = Math.max(0, Math.min(9999, Math.floor(Number(agents) || 0)))
  var ph = String(phase === undefined || phase === null ? "" : phase)
  var status = up
    ? (n === 1
      ? text(words.runningOne || "reflexd running \u00b7 1 agent", MAX_TITLE)
      : text(Rail.fill(words.running || "reflexd running \u00b7 {n} agents", { n: n }), MAX_TITLE))
    : text(words.stopped || "reflexd stopped", MAX_TITLE)
  var restart = {
    id: "restart",
    glyph: up ? DAEMON_GLYPH.restart : DAEMON_GLYPH.start,
    label: up ? (words.restart || "Restart reflexd") : (words.start || "Start reflexd"),
    dim: false,
    tone: ""
  }
  if (ph === "restarting") {
    restart.glyph = ""
    restart.label = words.restarting || "Restarting reflexd\u2026"
  } else if (ph === "back") {
    restart.glyph = DAEMON_GLYPH.check
    restart.label = words.back || "reflexd is back"
    restart.tone = "done"
  } else if (ph === "failed") {
    restart.glyph = DAEMON_GLYPH.warn
    restart.label = words.failed || "reflexd didn't come back"
    restart.tone = "waiting"
  }
  restart.label = text(restart.label, MAX_TITLE)
  // Restarting holds the menu open, and the two entries that would race it
  // fade: Open log and Quit Reflex are one click away once it is back.
  var held = ph === "restarting"
  return {
    status: { tone: up ? "done" : "waiting", text: status },
    rows: [
      restart,
      { id: "log", glyph: DAEMON_GLYPH.log, label: text(words.log || "Open log", MAX_TITLE), dim: held, tone: "" },
      { id: "quit", glyph: DAEMON_GLYPH.quit, label: text(words.quit || "Quit Reflex", MAX_TITLE), dim: held, tone: "" }
    ]
  }
}

if (typeof module !== "undefined") {
  module.exports = {
    TABS: TABS, MAX_ROWS: MAX_ROWS, MAX_POSTS: MAX_POSTS, MAX_FILTER: MAX_FILTER,
    text: text, bodyOf: bodyOf, ageMs: ageMs, questions: questions, posts: posts,
    replies: replies, notes: notes, agentRows: agentRows, bgAgentRows: bgAgentRows, postRows: postRows,
    rows: rows, counts: counts, quiet: quiet,
    tabIndex: tabIndex, nextTab: nextTab, newestWait: newestWait, unread: unread,
    daemonMenu: daemonMenu, DAEMON_GLYPH: DAEMON_GLYPH
  }
}
