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
var CHIPS_FROM = 8
var MAX_POSTS = 20
var MAX_TITLE = 160
var MAX_BODY = 400
var MAX_FILTER = 40
var STEADY_GRACE_MS = 6000
var AGENT_STATES = ["waiting", "working", "done", "idle"]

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

// The live questions, the oldest first: the card the popup opens on (board
// 11, "the oldest live question", answered with 1-3, tab for the next).
// Only asks with choices reflexd can press (POST /api/answer). A route pick
// is the Ask bar's, not this popup's.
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
      options: p.options.map(function (o) { return { key: String(o.key), label: text(o.label, 120) } }),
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

function replyLog(prev, state, texts) {
  var own = texts && typeof texts === "object" ? texts : {}
  var live = itemsOf(state, "ready")
  var reflexdStarting = !state || !Array.isArray(state.agents) || state.agents.length === 0
  var seen = {}
  var out = []
  for (var i = 0; i < live.length; i++) {
    var it = live[i]
    seen[it.id] = true
    out.push({ item: it, read: false, text: typeof own[it.id] === "string" ? own[it.id] : "" })
  }
  var old = Array.isArray(prev) ? prev : []
  for (var j = 0; j < old.length; j++) {
    var e = old[j]
    if (!e || !e.item || seen[e.item.id]) continue
    seen[e.item.id] = true
    out.push({ item: e.item, read: e.read === true || !reflexdStarting, text: typeof e.text === "string" ? e.text : "" })
  }
  out.sort(function (x, y) {
    var ax = typeof x.item.at === "number" ? x.item.at : 0
    var ay = typeof y.item.at === "number" ? y.item.at : 0
    return ay - ax
  })
  return out.slice(0, MAX_ROWS)
}

// Replies: what each finished agent said last, as reflexd's "ready" item
// carries it (the screen's tail), newest first.
function replies(state, w, texts, log) {
  var words = w || {}
  var own = texts && typeof texts === "object" ? texts : {}
  var list = Array.isArray(log)
    ? log
    : itemsOf(state, "ready").map(function (it) { return { item: it, read: false, text: "" } })
  return list.map(function (e) {
    var it = e.item
    var a = it.pane && Rail.validPane(it.pane) ? agentOf(state, it.pane) : null
    var said = typeof own[it.id] === "string" && own[it.id] !== "" ? own[it.id] : e.text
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
      body: said ? bodyOf(said, MAX_BODY) : bodyOf(it.body, MAX_BODY),
      read: e.read === true,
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

function holdsProjects(path, home, roots) {
  var p = String(path || "")
  if (!p) return false
  var list = []
  if (home) list.push(String(home).replace(/\/+$/, ""))
  if (Array.isArray(roots)) {
    for (var i = 0; i < roots.length; i++) if (roots[i]) list.push(String(roots[i]).replace(/\/+$/, ""))
  }
  for (var j = 0; j < list.length; j++) {
    var r = list[j]
    if (!r) continue
    if (r === p || r.indexOf(p + "/") === 0) return true
  }
  return false
}

// Each agent's cwd -> the project root it is grouped under: its own cwd, or
// the outermost folder above it that another agent is working in (EdgeStrip.swift:1319).
function projectsOf(agentsList, home, roots) {
  var cwds = []
  var seen = Object.create(null)
  var list = Array.isArray(agentsList) ? agentsList : []
  for (var i = 0; i < list.length; i++) {
    var c = list[i] && typeof list[i].cwd === "string" ? list[i].cwd : ""
    if (c && !seen[c]) { seen[c] = true; cwds.push(c) }
  }
  var tops = cwds.filter(function (c) { return !holdsProjects(c, home, roots) })
  var out = Object.create(null)
  for (var j = 0; j < cwds.length; j++) {
    var cwd = cwds[j]
    var best = null
    for (var k = 0; k < tops.length; k++) {
      var top = tops[k]
      if (cwd.indexOf(top + "/") === 0 && (best === null || top.length < best.length)) best = top
    }
    out[cwd] = best !== null ? best : cwd
  }
  return out
}

function insideProject(cwd, projects) {
  if (!cwd || !projects) return ""
  var p = projects[cwd]
  if (!p || p === cwd || cwd.indexOf(p + "/") !== 0) return ""
  return cwd.slice(p.length + 1)
}

function cloneGroups(groups) {
  return (Array.isArray(groups) ? groups : []).map(function (g) {
    return { folder: g.folder === undefined ? null : g.folder, panes: Array.isArray(g.panes) ? g.panes.slice() : [] }
  })
}

function hasCycleOrParent(pane, target, info) {
  var cur = pane
  for (var step = 0; step < 16; step++) {
    var p = Rail.parentOf(cur, info)
    if (!p) return false
    if (p === target) return true
    cur = p
  }
  return false
}

function nestPanes(roots, order, info, placed) {
  var out = []
  var list = Array.isArray(roots) ? roots : []
  for (var i = 0; i < list.length; i++) {
    var rootPane = list[i]
    if (placed[rootPane]) continue
    placed[rootPane] = true
    out.push(rootPane)
    for (var j = 0; j < order.length; j++) {
      var child = order[j]
      if (placed[child]) continue
      if (hasCycleOrParent(child, rootPane, info)) {
        placed[child] = true
        out.push(child)
      }
    }
  }
  return out
}

// SteadyRows (EdgeStrip.swift:1097-1216): keeps folder groups stable while
// Inbox is open and gives disappearing agents 6 s (STEADY_GRACE_MS) dimmed grace
// before dropping them, unless closed intentionally.
function steadyUpdate(prev, state, ord, closedPanes, now, home, roots) {
  var list = state && Array.isArray(state.agents) ? state.agents : []
  var fresh = Object.create(null)
  var freshList = []
  for (var b = 0; b < list.length; b++) {
    if (list[b] && Rail.validPane(list[b].pane)) {
      fresh[list[b].pane] = list[b]
      freshList.push(list[b])
    }
  }
  var order = Rail.order(Array.isArray(ord) ? ord : [], freshList)
  var ts = typeof now === "number" && isFinite(now) ? now : (state && typeof state.now === "number" ? state.now : Date.now())

  if (!prev || !Array.isArray(prev.groups) || prev.groups.length === 0) {
    var projects = projectsOf(freshList, home, roots)
    var tops = order.filter(function (p) { return Rail.parentOf(p, fresh) === "" })
    var folders = []
    var by = Object.create(null)
    for (var i = 0; i < tops.length; i++) {
      var a = fresh[tops[i]]
      var f = text(Rail.folderOf(projects[a.cwd] || a.cwd), 48)
      if (!by[f]) { folders.push(f); by[f] = [] }
      by[f].push(tops[i])
    }
    var placed = Object.create(null)
    var groups = []
    for (var m = 0; m < folders.length; m++) {
      var gf = folders[m]
      if (by[gf].length > 1) groups.push({ folder: gf, panes: nestPanes(by[gf], order, fresh, placed) })
    }
    var singleRoots = tops.filter(function (p) {
      var a2 = fresh[p]
      var f2 = text(Rail.folderOf(projects[a2.cwd] || a2.cwd), 48)
      return by[f2] && by[f2].length === 1
    })
    var singles = nestPanes(singleRoots, order, fresh, placed)
    for (var r = 0; r < order.length; r++) {
      if (!placed[order[r]]) { placed[order[r]] = true; singles.push(order[r]) }
    }
    if (singles.length > 0) groups.push({ folder: null, panes: singles })
    return { groups: groups, info: fresh, goneAt: Object.create(null), projects: projects }
  }

  var groups2 = cloneGroups(prev.groups)
  var info = Object.create(null)
  var k
  for (k in prev.info) if (Object.prototype.hasOwnProperty.call(prev.info, k)) info[k] = prev.info[k]
  var goneAt = Object.create(null)
  for (k in prev.goneAt) if (Object.prototype.hasOwnProperty.call(prev.goneAt, k)) goneAt[k] = prev.goneAt[k]

  var known = Object.create(null)
  for (var g = 0; g < groups2.length; g++) {
    for (var p = 0; p < groups2[g].panes.length; p++) known[groups2[g].panes[p]] = true
  }
  for (k in fresh) { info[k] = fresh[k]; delete goneAt[k] }

  var closedSet = Object.create(null)
  if (Array.isArray(closedPanes)) {
    for (var c = 0; c < closedPanes.length; c++) if (closedPanes[c]) closedSet[closedPanes[c]] = true
  }
  var expired = Object.create(null)
  for (k in known) {
    if (fresh[k]) continue
    if (closedSet[k]) {
      expired[k] = true
    } else {
      if (goneAt[k] === undefined) goneAt[k] = ts
      if (ts - goneAt[k] > STEADY_GRACE_MS) expired[k] = true
    }
  }
  for (var g2 = groups2.length - 1; g2 >= 0; g2--) {
    groups2[g2].panes = groups2[g2].panes.filter(function (pane) { return !expired[pane] })
    if (groups2[g2].panes.length === 0) groups2.splice(g2, 1)
  }
  for (k in expired) { delete info[k]; delete goneAt[k] }

  var allAgents = []
  for (k in info) if (Object.prototype.hasOwnProperty.call(info, k)) allAgents.push(info[k])
  var projects2 = projectsOf(allAgents, home, roots)
  var placed2 = Object.create(null)
  for (k in known) if (!expired[k]) placed2[k] = true

  function joinAgent(a) {
    var f = text(Rail.folderOf(projects2[a.cwd] || a.cwd), 48)
    var idx = -1
    var nilIdx = -1
    for (var gi = 0; gi < groups2.length; gi++) {
      if (groups2[gi].folder === f && idx < 0) idx = gi
      if (groups2[gi].folder === null && nilIdx < 0) nilIdx = gi
    }
    if (idx >= 0) groups2[idx].panes.push(a.pane)
    else if (nilIdx >= 0) groups2[nilIdx].panes.push(a.pane)
    else groups2.push({ folder: null, panes: [a.pane] })
    placed2[a.pane] = true
  }

  var newPanes = order.filter(function (pane) { return !known[pane] })
  for (var n = 0; n < newPanes.length; n++) {
    if (Rail.parentOf(newPanes[n], info) === "" && !placed2[newPanes[n]]) joinAgent(fresh[newPanes[n]])
  }
  var waiting = newPanes.filter(function (pane) { return Rail.parentOf(pane, info) !== "" })
  while (waiting.length > 0) {
    var before = waiting.length
    var nextWaiting = []
    for (var wi = 0; wi < waiting.length; wi++) {
      var wp = waiting[wi]
      if (placed2[wp]) continue
      var up = Rail.parentOf(wp, info)
      if (!up || !placed2[up]) { nextWaiting.push(wp); continue }
      var placedInGroup = false
      for (var gj = 0; gj < groups2.length; gj++) {
        var pi = groups2[gj].panes.indexOf(up)
        if (pi < 0) continue
        var at = pi + 1
        while (at < groups2[gj].panes.length && hasCycleOrParent(groups2[gj].panes[at], up, info)) at++
        groups2[gj].panes.splice(at, 0, wp)
        placed2[wp] = true
        placedInGroup = true
        break
      }
      if (!placedInGroup) nextWaiting.push(wp)
    }
    waiting = nextWaiting
    if (waiting.length === before) break
  }
  for (var rw = 0; rw < waiting.length; rw++) {
    if (!placed2[waiting[rw]] && fresh[waiting[rw]]) joinAgent(fresh[waiting[rw]])
  }

  return { groups: groups2, info: info, goneAt: goneAt, projects: projects2 }
}

function buildAgentRow(a, state, byPane, projects, w, gone) {
  var mark = Rail.markOf(a.status)
  var kind = text(a.kind || "agent", 24)
  var profile = text(a.profile ? String(a.profile) : "", 64)
  var spec = text(Rail.spec(kind, profile), 40)
  var inside = insideProject(a.cwd, projects)
  var folder = text(inside !== "" ? inside : Rail.folderOf(a.cwd), 48)
  var machine = text(Rail.machineOf(a.pane), 64)
  var asked = a.status === "blocked" ? Rail.peek(state, a.pane) : null
  var title = asked && asked.question ? text(asked.question, MAX_TITLE) : text(a.title, MAX_TITLE)
  if (title === "") title = text(Rail.folderOf(a.cwd), 48) || spec
  var up = Rail.parentOf(a.pane, byPane)
  var startedBy = up === "" ? "" : text(Rail.starterName(byPane[up]), 48)
  var row = {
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
    ageMs: null,
    gone: !!gone,
    sectionHeader: "",
    actionLabel: "",
    busy: false,
    failed: false,
    armed: false
  }
  row.unread = unread(state, row.pane)
  row.head = agentMeta(row, w)
  return row
}

function liveAgents(state) {
  return state && Array.isArray(state.agents) ? state.agents.filter(function (a) { return a && Rail.validPane(a.pane) }) : []
}

// State filter chips shown when total live agents exceed CHIPS_FROM (EdgeStrip.swift:1285).
function agentChips(state, stateFilter, w) {
  var list = liveAgents(state)
  if (list.length <= CHIPS_FROM) return []
  var words = w || {}
  var sf = String(stateFilter || "")
  var stateNames = {
    waiting: words.needsYou || "Waiting",
    working: words.working || "Working",
    done: words.done || "Done",
    idle: words.idle || "Idle"
  }
  var out = [{
    id: "",
    label: Rail.fill(words.all || "All {n}", { n: list.length }),
    count: list.length,
    active: sf === "",
    tone: ""
  }]
  for (var i = 0; i < AGENT_STATES.length; i++) {
    var s = AGENT_STATES[i]
    var n = 0
    for (var j = 0; j < list.length; j++) if (Rail.markOf(list[j].status) === s) n++
    if (n > 0) {
      out.push({
        id: s,
        label: stateNames[s] + " " + n,
        count: n,
        active: sf === s,
        tone: s
      })
    }
  }
  return out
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
  var parts = [row.spec || row.kind, row.folder, state]
  if (row.startedBy) parts.push(Rail.fill(words.startedBy || "started by {title}", { title: row.startedBy }))
  return parts.filter(nonEmpty).join(" \u00b7 ")
}

function bgAgentRows(pasts, filter, w, stateFilter) {
  var list = Array.isArray(pasts) ? pasts : []
  var words = w || {}
  var sf = String(stateFilter || "")
  var out = []
  var seen = Object.create(null)
  for (var i = 0; i < list.length; i++) {
    var p = list[i]
    if (!p || p.agent !== "claude" || (p.state !== "running" && p.state !== "background")) continue
    var id = String(p.id || "")
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) || seen[id]) continue
    seen[id] = true
    var running = p.state === "running"
    var mark = running ? "working" : "stopped"
    if (sf && sf !== mark) continue
    var profile = text(p.profile ? String(p.profile) : "", 64)
    var spec = text(p.spec || Rail.spec("claude", profile), 40)
    var folder = text(p.folder || Rail.folderOf(p.cwd), 48)
    var machine = text(p.machine || "", 64)
    var title = text(p.title, MAX_TITLE)
    if (title === "") title = folder !== "" ? folder : spec
    var head = running
      ? Rail.fill(words.bgRunning || "{spec} \u00b7 {folder} \u00b7 background \u00b7 running", { spec: spec, folder: folder || spec })
      : Rail.fill(words.bgStopped || "{spec} \u00b7 {folder} \u00b7 background \u00b7 stopped", { spec: spec, folder: folder || spec })
    out.push({
      type: "bg",
      bgState: running ? "running" : "background",
      pane: "bg:" + id,
      sessionId: id,
      cwd: String(p.cwd || ""),
      itemId: -1,
      mark: mark,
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
      ageMs: null,
      gone: false,
      sectionHeader: "",
      actionLabel: running ? (words.attach || "Attach") : (words.resume || "Resume"),
      busy: false,
      failed: false,
      armed: false
    })
  }
  return out.filter(matches(filter))
}

function stoppedAgentRows(stoppedList, filter, stateFilter, w, opts) {
  var sf = String(stateFilter || "")
  if (sf && sf !== "stopped") return []
  var list = Array.isArray(stoppedList) ? stoppedList : []
  var words = w || {}
  var o = opts || {}
  var now = typeof o.now === "number" ? o.now : Date.now()
  var busyMap = o.stoppedBusy || {}
  var failedMap = o.stoppedFailed || {}
  var arm = String(o.stoppedArm || "")
  var out = []
  for (var i = 0; i < list.length; i++) {
    var s = list[i]
    if (!s || !s.pane) continue
    var spec = text(s.spec || Rail.spec(s.kind || "agent", s.profile || ""), 40)
    var folder = text(s.folder || "", 48)
    var failed = !!failedMap[s.pane]
    var head = failed
      ? [spec, folder, words.couldNotResume || "couldn't resume it"].filter(nonEmpty).join(" \u00b7 ")
      : Rail.stoppedSub(s, now, words)
    out.push({
      type: "stopped",
      pane: s.pane,
      itemId: -1,
      mark: "stopped",
      kind: text(s.kind || "agent", 24),
      profile: text(s.profile || "", 64),
      spec: spec,
      folder: folder,
      machine: text(s.machine || "", 64),
      depth: 0,
      startedBy: "",
      title: text(s.title || folder || spec, MAX_TITLE),
      head: head,
      body: "",
      at: typeof s.at === "number" ? s.at : 0,
      ageMs: null,
      gone: false,
      sectionHeader: "",
      actionLabel: words.resume || "Resume",
      busy: !!busyMap[s.pane],
      failed: failed,
      armed: arm === s.pane
    })
  }
  return out.filter(matches(filter))
}

// Past CHIPS_FROM agents, or while a filter is typed (board 11 a394), All is
// one list with the waiting agent first (board 17.8); a state chip brings the
// folder groups back for the agents it keeps.
function flatByState(groups, keepNesting) {
  var out = []
  groups.forEach(function (g) { g.rows.forEach(function (r) { out.push({ row: r, at: out.length }) }) })
  if (keepNesting && out.some(function (x) { return x.row.depth > 0 })) return out.map(function (x) { return x.row })
  out.forEach(function (x) { x.row.depth = 0 })
  out.sort(function (x, y) {
    return AGENT_STATES.indexOf(x.row.mark) - AGENT_STATES.indexOf(y.row.mark) || x.at - y.at
  })
  return out.map(function (x) { return x.row })
}

// Board 11's All agents rows: folder-grouped live agents (with 6 s SteadyRows
// grace), stopped agents, and claude --bg sessions.
function agentRows(state, ord, filter, w, pasts, opts) {
  var o = opts || {}
  var words = w || {}
  var sf = String(o.stateFilter || "")
  var steady = o.steady && Array.isArray(o.steady.groups)
    ? o.steady
    : steadyUpdate(null, state, ord, null, o.now, o.home, o.roots)
  var matchFn = matches(filter)
  var visibleGroups = []
  for (var g = 0; g < steady.groups.length; g++) {
    var grp = steady.groups[g]
    var rowsInGroup = []
    for (var p = 0; p < grp.panes.length; p++) {
      var pane = grp.panes[p]
      var a = steady.info[pane]
      if (!a) continue
      var row = buildAgentRow(a, state, steady.info, steady.projects, words, !!steady.goneAt[pane])
      if (sf && row.mark !== sf) continue
      if (!matchFn(row)) continue
      rowsInGroup.push(row)
    }
    if (rowsInGroup.length > 0) {
      var shown = Object.create(null)
      for (var s = 0; s < rowsInGroup.length; s++) if (steady.info[rowsInGroup[s].pane]) shown[rowsInGroup[s].pane] = steady.info[rowsInGroup[s].pane]
      for (var d = 0; d < rowsInGroup.length; d++) rowsInGroup[d].depth = Rail.depthOf(rowsInGroup[d].pane, shown)
      visibleGroups.push({ folder: grp.folder, rows: rowsInGroup })
    }
  }
  var typed = String(filter || "").trim() !== ""
  if (typed || (liveAgents(state).length > CHIPS_FROM && sf === "")) visibleGroups = [{ folder: null, rows: flatByState(visibleGroups, typed) }]
  var hasMulti = visibleGroups.some(function (vg) { return vg.folder !== null })
  var out = []
  for (var vg = 0; vg < visibleGroups.length && out.length < MAX_ROWS; vg++) {
    var gobj = visibleGroups[vg]
    for (var ri = 0; ri < gobj.rows.length && out.length < MAX_ROWS; ri++) {
      var item = gobj.rows[ri]
      if (ri === 0) {
        item.sectionHeader = gobj.folder !== null ? gobj.folder : (hasMulti ? (words.other || "Other") : "")
      }
      out.push(item)
    }
  }
  var stopped = stoppedAgentRows(o.stopped, filter, sf, words, o)
  for (var si = 0; si < stopped.length && out.length < MAX_ROWS; si++) {
    if (si === 0) stopped[si].sectionHeader = words.stoppedSection || "Stopped"
    out.push(stopped[si])
  }
  var bg = bgAgentRows(pasts, filter, words, sf)
  for (var bi = 0; bi < bg.length && out.length < MAX_ROWS; bi++) {
    if (bi === 0) bg[bi].sectionHeader = words.background || "Background"
    out.push(bg[bi])
  }
  return out
}

// The posts of For You: head "hermes posted · jev-plugin-restore", then the
// post's title and body.
function postRows(list, state, w) {
  var words = w || {}
  return (Array.isArray(list) ? list : []).map(function (p) {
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
  if (tab === "replies") return replies(state, w, a.replyTexts, a.replyLog)
  if (tab === "notes") return notes(state, w)
  if (tab === "agents") return agentRows(state, a.ord, a.filter, w, a.pasts, a)
  return postRows(a.posts, state, w)
}

// What each tab's label counts: For You is the questions plus the open posts
// (the same pair the count on the Ask glyph adds up), the rest their items.
function counts(state, postList, pasts, stopped) {
  var list = state && Array.isArray(state.inbox) ? state.inbox : []
  var ready = 0
  var notesN = 0
  for (var i = 0; i < list.length; i++) {
    if (!list[i]) continue
    if (list[i].kind === "ready") ready++
    else if (list[i].kind === "note") notesN++
  }
  var live = liveAgents(state).length
  var bgCount = bgAgentRows(pasts, "", {}).length
  var stoppedCount = Array.isArray(stopped) ? stopped.length : 0
  var open = Array.isArray(postList) ? Math.min(postList.length, MAX_POSTS) : 0
  return { forYou: questions(state).length + open, replies: ready, notes: notesN, agents: live + bgCount + stoppedCount }
}

function quiet(counts, tab) {
  var c = counts || {}
  return String(tab || "forYou") === "forYou" && !(c.forYou > 0)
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

function listing(state, known, phase) {
  return state || (phase === "restarting" ? known || null : null)
}

function daemonMenu(connected, agents, phase, w) {
  var words = w || {}
  var ph = String(phase === undefined || phase === null ? "" : phase)
  var held = ph === "restarting"
  var up = connected === true || held
  var n = Math.max(0, Math.min(9999, Math.floor(Number(agents) || 0)))
  var status = up
    ? (n === 1
      ? text(words.runningOne || "reflexd running \u00b7 1 agent", MAX_TITLE)
      : text(Rail.fill(words.running || "reflexd running \u00b7 {n} agents", { n: n }), MAX_TITLE))
    : text(words.stopped || "reflexd is not running", MAX_TITLE)
  var restart = {
    id: "restart",
    glyph: up ? DAEMON_GLYPH.restart : DAEMON_GLYPH.start,
    label: up ? (words.restart || "Restart reflexd") : (words.start || "Start reflexd"),
    dim: false,
    tone: "",
    glyphTone: ""
  }
  if (held) {
    restart.glyph = ""
    restart.spin = true
    restart.label = words.restarting || "Restarting reflexd\u2026"
  } else if (ph === "back") {
    restart.glyph = DAEMON_GLYPH.check
    restart.label = words.back || "reflexd is back"
    restart.glyphTone = "done"
  } else if (ph === "failed") {
    restart.glyph = DAEMON_GLYPH.warn
    restart.label = words.failed || "reflexd didn't come back"
    restart.tone = "waiting"
    restart.glyphTone = "waiting"
  }
  restart.label = text(restart.label, MAX_TITLE)
  var menuRows = [
    restart,
    { id: "log", glyph: DAEMON_GLYPH.log, label: text(words.log || "Open log", MAX_TITLE), dim: held, tone: "", glyphTone: "" },
    { id: "quit", glyph: DAEMON_GLYPH.quit, label: text(words.quit || "Quit Reflex", MAX_TITLE), dim: held, tone: "", glyphTone: "", gap: true }
  ]
  return {
    status: { tone: up ? "done" : "waiting", text: status },
    rows: menuRows
  }
}

if (typeof module !== "undefined") {
  module.exports = {
    TABS: TABS, MAX_ROWS: MAX_ROWS, MAX_POSTS: MAX_POSTS, MAX_FILTER: MAX_FILTER,
    STEADY_GRACE_MS: STEADY_GRACE_MS, AGENT_STATES: AGENT_STATES,
    text: text, bodyOf: bodyOf, ageMs: ageMs, questions: questions, posts: posts,
    replies: replies, notes: notes, agentRows: agentRows, bgAgentRows: bgAgentRows, stoppedAgentRows: stoppedAgentRows,
    postRows: postRows, rows: rows, counts: counts, quiet: quiet, replyLog: replyLog,
    projectsOf: projectsOf, insideProject: insideProject, steadyUpdate: steadyUpdate, agentChips: agentChips,
    tabIndex: tabIndex, nextTab: nextTab, newestWait: newestWait, unread: unread,
    listing: listing, daemonMenu: daemonMenu, DAEMON_GLYPH: DAEMON_GLYPH
  }
}
