import { test, expect } from "bun:test"
import fs from "node:fs"
import vm from "node:vm"

// Inbox.js is a QML JavaScript library: load it the way the shell does, minus
// the pragma, with its `.import "Rail.js" as Rail` given Rail.js itself.
const load = (file, globals = {}) => {
  const source = fs.readFileSync(new URL("../" + file, import.meta.url), "utf8")
    .replace(/^\.pragma library\s*/, "")
    .replace(/^\.import "Rail\.js" as Rail\s*$/m, "")
  const sandbox = { module: { exports: {} }, ...globals }
  vm.runInNewContext(source, sandbox, { filename: file })
  return sandbox.module.exports
}
const Rail = load("Rail.js")
const Inbox = load("Inbox.js", { Rail })

const now = 1_700_000_000_000
const agent = (pane, status, extra = {}) => ({ pane, name: pane, kind: "pi", status, cwd: "/home/u/reflex", title: "", seq: 1, session: "", parent: "", profile: "", ...extra })
const ask = (id, pane, agentLabel, body, options, at) => ({ id, kind: "ask", pane, agent: agentLabel, title: "needs you", body, options, at })

const questionBody = " Allow edit to daemon/src/main.ts?\n \u276f 1. Yes\n   2. Yes, don't ask again this session\n   3. No, tell pi what to do\n"
const options = [
  { key: "1", label: "Yes", action: { type: "press", pane: "t2", key: "1" } },
  { key: "2", label: "Yes, don't ask again this session", action: { type: "press", pane: "t2", key: "2" } },
  { key: "3", label: "No, tell pi what to do", action: { type: "press", pane: "t2", key: "3" } }
]

const state = {
  now,
  agents: [
    agent("t7", "working", { cwd: "/home/u/reflex", title: "Ask bar designs on Paper" }),
    agent("t9", "blocked", { kind: "claude", cwd: "/home/u/api" }),
    agent("t5", "done", { cwd: "/home/u/reflex", title: "Fix the ring clip" }),
    agent("t2", "blocked", { kind: "pi", cwd: "/home/u/herdr" }),
    agent("vps/t3", "working", { kind: "hermes", cwd: "/root/jev-plugin-restore", title: "Move hermes onto the vps" })
  ],
  inbox: [
    ask(9, "t9", "claude \u00b7 api", " Fix the login redirect?\n \u276f 1. Yes\n   2. No\n", options.slice(0, 2), now - 120000),
    { id: 8, kind: "ready", pane: "t5", agent: "pi \u00b7 reflex", title: "finished", body: "Fixed the ring clip: Bead.qml strokes r 4.9 now.", options: [], at: now - 240000 },
    { id: 7, kind: "note", pane: "", agent: "reflex", title: "failed: Start pi in api", body: "hc: no machine named api-box (hc machine ls)", options: [], at: now - 360000 },
    ask(6, "t2", "pi \u00b7 herdr", questionBody, options, now - 60000),
    { id: 5, kind: "ready", pane: "t9", agent: "claude \u00b7 api", title: "finished", body: "Opened PR #212 for the redirect; CI is green.", options: [], at: now - 600000 }
  ]
}

const feed = [
  { id: "f_1", authorName: "hermes", authorPane: "vps/t3", project: "jev-plugin-restore", machine: "vps", title: "Restore plan for the jev plugins is ready", body: "3 plugins, a doctor run, rollback to the 09:12 snapshot.", at: now - 120000 },
  { id: "f_2", authorName: "claude", authorPane: "t9", project: "api", machine: "", title: "Login redirect: two ways to fix it", body: "Pick one; I'll open the PR.", at: now - 1500000 }
]

const words = {
  finished: "{kind} finished \u00b7 {folder}",
  finishedBare: "{kind} finished",
  posted: "{name} posted \u00b7 {project}",
  postedBare: "{name} posted",
  note: "{agent} \u00b7 {title}",
  needsYou: "waiting",
  doneUnread: "done, unread",
  working: "working",
  done: "done",
  idle: "idle"
}

const plain = (v) => JSON.parse(JSON.stringify(v))

test("questions: only asks with choices, the oldest first (board 11's card)", () => {
  const qs = plain(Inbox.questions(state))
  expect(qs.map((q) => q.pane)).toEqual(["t9", "t2"])
  expect(qs.map((q) => q.head)).toEqual(["claude \u00b7 api", "pi \u00b7 herdr"])
  expect(qs.map((q) => q.question)).toEqual(["Fix the login redirect?", "Allow edit to daemon/src/main.ts?"])
  expect(qs[1].options.map((o) => o.key)).toEqual(["1", "2", "3"])
  expect(qs[1].options[1].label).toBe("Yes, don't ask again this session")
  expect(qs[0].folder).toBe("api")
  expect(qs[1].ageMs).toBe(60000)
  // A route pick, a reply and a note are not questions.
  expect(plain(Inbox.questions({ now, agents: state.agents, inbox: [{ id: 1, kind: "route", pane: "", agent: "reflex", title: "t", body: "", options: [{ key: "1", label: "x" }], at: now }] }))).toEqual([])
})

test("posts: untrusted fields clipped and checked, anything else dropped", () => {
  expect(plain(Inbox.posts(feed)).map((p) => p.id)).toEqual(["f_1", "f_2"])
  const junk = Inbox.posts([
    null,
    { title: "no id" },
    { id: "f_3", title: "<img src=x onerror=alert(1)>", body: "a\u0000b", at: Number.NaN },
    { id: "f_4", title: "x".repeat(400) }
  ])
  expect(plain(junk.map((p) => p.id))).toEqual(["f_3", "f_4"])
  expect(junk[0].title).toBe("<img src=x onerror=alert(1)>")
  // Control characters name no file and draw nothing: a field keeps the rest.
  expect(junk[0].body).toBe("a b")
  expect(junk[1].title.length).toBe(160)
  expect(plain(Inbox.posts("nonsense"))).toEqual([])
  expect(plain(Inbox.posts(undefined))).toEqual([])
})

test("counts: For You is the questions plus the open posts, as the glyph adds them", () => {
  expect(plain(Inbox.counts(state, feed))).toEqual({ forYou: 4, replies: 2, notes: 1, agents: 5 })
  expect(Inbox.quiet(Inbox.counts({ now, agents: [], inbox: [] }, []), "forYou")).toBe(true)
  expect(Inbox.quiet(Inbox.counts(state, []), "forYou")).toBe(false)
  const idle = Inbox.counts({ now, agents: [agent("t1", "idle")], inbox: [] }, [])
  expect(Inbox.quiet(idle, "forYou")).toBe(true)
  expect(Inbox.quiet(idle, "agents")).toBe(false)
})

test("For You rows: posts after the question card, head, machine chip and age", () => {
  const rows = plain(Inbox.rows({ tab: "forYou", state, posts: Inbox.posts(feed), words }))
  expect(rows.map((r) => r.type)).toEqual(["post", "post"])
  expect(rows[0].head).toBe("hermes posted \u00b7 jev-plugin-restore")
  expect(rows[0].machine).toBe("vps")
  expect(rows[0].title).toBe("Restore plan for the jev plugins is ready")
  expect(rows[0].mark).toBe("working")
  expect(rows[0].ageMs).toBe(120000)
  expect(rows[1].head).toBe("claude posted \u00b7 api")
  expect(rows[1].machine).toBe("")
})

test("replies: the newest finished first, its folder in the head", () => {
  const rows = plain(Inbox.rows({ tab: "replies", state, words }))
  expect(rows.map((r) => r.pane)).toEqual(["t5", "t9"])
  expect(rows[0].head).toBe("pi finished \u00b7 reflex")
  expect(rows[0].body).toBe("Fixed the ring clip: Bead.qml strokes r 4.9 now.")
  expect(rows[0].mark).toBe("done")
  expect(rows[1].head).toBe("claude finished \u00b7 api")
})

test("notes: what reflex itself said, newest first", () => {
  const rows = plain(Inbox.rows({ tab: "notes", state, words }))
  expect(rows.length).toBe(1)
  expect(rows[0].head).toBe("reflex \u00b7 failed: Start pi in api")
  expect(rows[0].body).toBe("hc: no machine named api-box (hc machine ls)")
  expect(rows[0].itemId).toBe(7)
})

test("agents: folder grouping when >=2 share a project, question over kind, folder and state", () => {
  const rows = plain(Inbox.rows({ tab: "agents", state, ord: state.agents.map((a) => a.pane), words }))
  // t7 and t5 share /home/u/reflex -> grouped under "reflex"; singletons sit under "Other".
  expect(rows.map((r) => r.pane)).toEqual(["t7", "t5", "t9", "t2", "vps/t3"])
  expect(rows.map((r) => r.sectionHeader)).toEqual(["reflex", "", "Other", "", ""])
  const waiting = rows.find((r) => r.pane === "t2")
  expect(waiting.title).toBe("Allow edit to daemon/src/main.ts?")
  expect(waiting.head).toBe("pi \u00b7 herdr \u00b7 waiting")
  expect(rows.find((r) => r.pane === "t7").head).toBe("pi \u00b7 reflex \u00b7 working")
  expect(rows.find((r) => r.pane === "t5").head).toBe("pi \u00b7 reflex \u00b7 done, unread")
  // Why: the machine is the chip beside the title (Paper's a3AT, the Mac's AgentRow), so the state line leaves it out.
  expect(rows.find((r) => r.pane === "vps/t3").head).toBe("hermes \u00b7 jev-plugin-restore \u00b7 working")
  expect(rows.find((r) => r.pane === "vps/t3").machine).toBe("vps")
  expect(rows.find((r) => r.pane === "t9").title).toBe("Fix the login redirect?")
  expect(rows.find((r) => r.pane === "t9").head).toBe("claude \u00b7 api \u00b7 waiting")
})

test("the filter: title, kind, folder or machine, the board's '3 of 6'", () => {
  const args = { tab: "agents", state, ord: [], filter: "re", words }
  const rows = plain(Inbox.rows(args))
  expect(rows.map((r) => r.pane).sort()).toEqual(["t5", "t7", "t9", "vps/t3"])
  expect(plain(Inbox.rows({ ...args, filter: "vps" })).map((r) => r.pane)).toEqual(["vps/t3"])
  // Case does not matter, and a kind matches too.
  expect(plain(Inbox.rows({ ...args, filter: "CLAUDE" })).map((r) => r.pane)).toEqual(["t9"])
  expect(plain(Inbox.rows({ ...args, filter: "  " })).length).toBe(5)
  expect(plain(Inbox.rows({ ...args, filter: "zzz" }))).toEqual([])
  // Filtering by state word matches row.mark so chip clicks ("done", "idle",
  // "working", "waiting") narrow All agents cleanly.
  const idleAgents = {
    now,
    agents: [
      agent("t1", "idle"),
      agent("t2", "working"),
      agent("t3", "idle"),
      agent("t4", "done"),
    ],
    inbox: [],
  }
  expect(plain(Inbox.rows({ tab: "agents", state: idleAgents, ord: [], filter: "idle", words })).map((r) => r.pane)).toEqual(["t1", "t3"])
  expect(plain(Inbox.rows({ tab: "agents", state: idleAgents, ord: [], filter: "done", words })).map((r) => r.pane)).toEqual(["t4"])
  expect(plain(Inbox.rows({ tab: "agents", state: idleAgents, ord: [], filter: "working", words })).map((r) => r.pane)).toEqual(["t2"])
})

test("agents: harness profile, nested children, depth clamping, and startedBy", () => {
  const s = {
    now,
    agents: [
      agent("t1", "working", { parent: "t2", kind: "claude", profile: "tom", cwd: "/home/u/reflex", title: "child task" }),
      agent("t2", "idle", { kind: "claude", profile: "work", cwd: "/home/u/reflex", title: "parent task" }),
      agent("t3", "idle", { parent: "t1", cwd: "/home/u/reflex", title: "grandchild" }),
      agent("t4", "idle", { parent: "t3", cwd: "/home/u/reflex", title: "depth3" }),
      agent("t5", "idle", { parent: "t4", cwd: "/home/u/reflex", title: "depth4" }),
    ],
    inbox: [
      { id: 10, kind: "ready", pane: "t1", agent: "claude · reflex", title: "finished", body: "Done.", options: [], at: now - 1000 },
    ],
  }
  const w = { ...words, startedBy: "started by {title}" }
  const rows = plain(Inbox.rows({ tab: "agents", state: s, ord: [], words: w }))
  expect(rows.map((r) => r.pane + ":d" + r.depth)).toEqual(["t2:d0", "t1:d1", "t3:d2", "t4:d3", "t5:d3"])
  expect(rows[0]).toMatchObject({ kind: "claude", profile: "work", spec: "claude[work]", startedBy: "" })
  expect(rows[0].head).toBe("claude[work] \u00b7 reflex \u00b7 idle")
  expect(rows[1]).toMatchObject({ kind: "claude", profile: "tom", spec: "claude[tom]", startedBy: "claude[work] \u00b7 reflex" })
  expect(rows[1].head).toBe("claude[tom] \u00b7 reflex \u00b7 working \u00b7 started by claude[work] \u00b7 reflex")
  // Filtering by profile matches the profiled row and any child citing it in
  // startedBy; when a row's starter is hidden, depth resets to 0 while
  // startedBy still names its live starter.
  const filtered = plain(Inbox.rows({ tab: "agents", state: s, ord: [], filter: "tom", words: w }))
  expect(filtered.map((r) => r.pane)).toEqual(["t1", "t3"])
  expect(filtered[0]).toMatchObject({ depth: 0, startedBy: "claude[work] \u00b7 reflex", spec: "claude[tom]" })
  expect(filtered[1]).toMatchObject({ depth: 1, startedBy: "claude[tom] \u00b7 reflex" })
  // Child of a pi starter with its own title still names starter as spec · folder.
  const piChildState = {
    now,
    agents: [
      agent("p1", "idle", { kind: "pi", cwd: "/home/u/reflex", title: "Lead task" }),
      agent("p2", "working", { parent: "p1", kind: "claude", cwd: "/home/u/api", title: "Subtask" }),
    ],
    inbox: [],
  }
  const piRows = plain(Inbox.rows({ tab: "agents", state: piChildState, ord: [], words: w }))
  expect(piRows[1].startedBy).toBe("pi \u00b7 reflex")
  expect(piRows[1].head).toContain("started by pi \u00b7 reflex")
  // Replies for a profiled agent also name its profile.
  const rep = plain(Inbox.rows({ tab: "replies", state: s, words: w }))
  expect(rep[0].head).toBe("claude[tom] finished \u00b7 reflex")
})

test("tabs: the order, and wrapping both ways", () => {
  expect(plain(Inbox.TABS)).toEqual(["forYou", "replies", "notes", "agents"])
  expect(Inbox.nextTab("forYou", 1)).toBe("replies")
  expect(Inbox.nextTab("agents", 1)).toBe("forYou")
  expect(Inbox.nextTab("forYou", -1)).toBe("agents")
  expect(Inbox.nextTab("notes", 2)).toBe("forYou")
  expect(Inbox.tabIndex("nonsense")).toBe(0)
})

test("the click on the Ask glyph: the newest wait with a question", () => {
  const beads = [
    { pane: "t9", mark: "waiting", askId: 9, waitedMs: 120000 },
    { pane: "t2", mark: "waiting", askId: 6, waitedMs: 60000 },
    { pane: "t7", mark: "working", askId: null, waitedMs: null }
  ]
  expect(Inbox.newestWait(beads)).toBe("t2")
  // A question that has gone, a starting bead, and the rail's own order.
  expect(Inbox.newestWait([{ pane: "t9", mark: "waiting", askId: null }])).toBe("")
  expect(Inbox.newestWait([{ pane: "", mark: "working", starting: true, askId: null }])).toBe("")
  expect(Inbox.newestWait([{ pane: "t1", mark: "waiting", askId: 1 }, { pane: "t2", mark: "waiting", askId: 2, waitedMs: 900 }])).toBe("t2")
  expect(Inbox.newestWait([{ pane: "t1", mark: "waiting", askId: 1 }, { pane: "t2", mark: "waiting", askId: 2 }])).toBe("t1")
  expect(Inbox.newestWait([])).toBe("")
  expect(Inbox.newestWait(undefined)).toBe("")
})

test("the reply words the row builds do not need every catalog entry", () => {
  const rows = plain(Inbox.rows({ tab: "replies", state, words: {} }))
  expect(rows[0].head).toBe("pi finished \u00b7 reflex")
  const notes = plain(Inbox.rows({ tab: "notes", state, words: {} }))
  expect(notes[0].head).toBe("reflex \u00b7 failed: Start pi in api")
})

const daemonWords = {
  running: "reflexd running \u00b7 {n} agents",
  runningOne: "reflexd running \u00b7 1 agent",
  stopped: "reflexd stopped",
  restart: "Restart reflexd",
  start: "Start reflexd",
  restarting: "Restarting reflexd\u2026",
  back: "reflexd is back",
  failed: "reflexd didn't come back",
  log: "Open log"
}

test("Replies read the agent's own session reply when there is one, the screen tail when not", () => {
  const state = { now: 10, agents: [], inbox: [{ id: 4, kind: "ready", pane: "t1", at: 1, body: "screen tail" }, { id: 5, kind: "ready", pane: "t2", at: 2, body: "other tail" }] }
  const rows = plain(Inbox.rows({ tab: "replies", state, words: {}, replyTexts: { 4: "Done.\nTests pass." } }))
  expect(Object.fromEntries(rows.map((r) => [r.itemId, r.body]))).toEqual({ 4: "Done.\nTests pass.", 5: "other tail" })
})

test("the ⋯ menu: a running reflexd, its three rows, and the count", () => {
  const m = plain(Inbox.daemonMenu(true, 12, "", daemonWords))
  expect(m.status).toEqual({ tone: "done", text: "reflexd running \u00b7 12 agents" })
  expect(m.rows.map((r) => r.id)).toEqual(["restart", "log", "quit"])
  expect(m.rows.map((r) => r.label)).toEqual(["Restart reflexd", "Open log", "Quit Reflex"])
  expect(m.rows.every((r) => r.dim === false && r.tone === "")).toBe(true)
  expect(m.rows[0].glyph).toBe(Inbox.DAEMON_GLYPH.restart)
  expect(m.rows[1].glyph).toBe(Inbox.DAEMON_GLYPH.log)
  // One agent reads as one.
  expect(plain(Inbox.daemonMenu(true, 1, "", daemonWords)).status.text).toBe("reflexd running \u00b7 1 agent")
  expect(plain(Inbox.daemonMenu(true, 0, "", daemonWords)).status.text).toBe("reflexd running \u00b7 0 agents")
})

test("the ⋯ menu while reflexd is down: amber, and Start rather than Restart", () => {
  const m = plain(Inbox.daemonMenu(false, 0, "", daemonWords))
  expect(m.status).toEqual({ tone: "waiting", text: "reflexd stopped" })
  expect(m.rows[0].label).toBe("Start reflexd")
  expect(m.rows[0].glyph).toBe(Inbox.DAEMON_GLYPH.start)
  expect(m.rows[0].dim).toBe(false)
})

test("the ⋯ menu's three phases: restarting holds the others back, back and failed say so", () => {
  const held = plain(Inbox.daemonMenu(true, 12, "restarting", daemonWords))
  expect(held.rows[0].label).toBe("Restarting reflexd\u2026")
  expect(held.rows[0].glyph).toBe("")
  expect(held.rows[0].dim).toBe(false)
  expect(held.rows.slice(1).every((r) => r.dim === true)).toBe(true)
  expect(plain(Inbox.daemonMenu(true, 12, "back", daemonWords)).rows[0]).toEqual({
    id: "restart",
    glyph: Inbox.DAEMON_GLYPH.check,
    label: "reflexd is back",
    dim: false,
    tone: "",
    glyphTone: "done"
  })
  const failed = plain(Inbox.daemonMenu(false, 0, "failed", daemonWords))
  expect(failed.rows[0].label).toBe("reflexd didn't come back")
  expect(failed.rows[0].tone).toBe("waiting")
  expect(failed.rows.slice(1).every((r) => r.dim === false)).toBe(true)
})

test("the ⋯ menu without a catalog still reads, and never grows a row", () => {
  const m = plain(Inbox.daemonMenu(true, 2, "", {}))
  expect(m.status.text).toBe("reflexd running \u00b7 2 agents")
  expect(m.rows.map((r) => r.label)).toEqual(["Restart reflexd", "Open log", "Quit Reflex"])
  expect(plain(Inbox.daemonMenu(true, 3, "nonsense", {})).rows[0].label).toBe("Restart reflexd")
  expect(plain(Inbox.daemonMenu(undefined, undefined, undefined, {})).status).toEqual({ tone: "waiting", text: "reflexd is not running" })
  expect(plain(Inbox.daemonMenu(true, -4, "", {})).status.text).toBe("reflexd running \u00b7 0 agents")
  expect(plain(Inbox.daemonMenu(true, "7 agents", "", {})).status.text).toBe("reflexd running \u00b7 0 agents")
  expect(plain(Inbox.daemonMenu(true, 2.7, "", {})).status.text).toBe("reflexd running \u00b7 2 agents")
})

test("active and stopped claude --bg sessions appear in All agents with Attach/Resume and filter cleanly", () => {
  const pasts = [
    { id: "bg1", agent: "claude", profile: "work", spec: "claude[work]", folder: "app", cwd: "/home/u/app", machine: "", title: "Background refactor", state: "running" },
    { id: "bg2", agent: "claude", profile: "", spec: "claude", folder: "old", cwd: "/home/u/old", machine: "", title: "Stopped bg", state: "background" },
  ]
  const rows = plain(Inbox.rows({
    tab: "agents",
    state,
    ord: ["t7"],
    filter: "",
    words: { ...words, bgRunning: "{spec} \u00b7 {folder} \u00b7 background \u00b7 running", bgStopped: "{spec} \u00b7 {folder} \u00b7 background \u00b7 stopped", attach: "Attach", resume: "Resume" },
    pasts
  }))
  const bg1 = rows.find((r) => r.sessionId === "bg1")
  const bg2 = rows.find((r) => r.sessionId === "bg2")
  expect(bg1).toMatchObject({
    type: "bg",
    pane: "bg:bg1",
    sessionId: "bg1",
    mark: "working",
    bgState: "running",
    actionLabel: "Attach",
    title: "Background refactor",
    head: "claude[work] \u00b7 app \u00b7 background \u00b7 running",
  })
  expect(bg2).toMatchObject({
    type: "bg",
    pane: "bg:bg2",
    sessionId: "bg2",
    mark: "stopped",
    bgState: "background",
    actionLabel: "Resume",
    title: "Stopped bg",
    head: "claude \u00b7 old \u00b7 background \u00b7 stopped",
  })
  expect(plain(Inbox.rows({ tab: "agents", state, ord: [], filter: "refactor", words, pasts })).map((r) => r.pane)).toEqual(["bg:bg1"])
  expect(Inbox.counts(state, feed, pasts).agents).toBe(7)
})

test("Mac AgentList parity: state chips (>8), 6s SteadyRows grace, stopped rows, and Overnight Mode menu", () => {
  // Chips appear only above Rail.MAX_BEADS (8).
  expect(plain(Inbox.agentChips(state, "", words))).toEqual([])
  const nine = {
    now,
    agents: Array.from({ length: 9 }, (_, i) => agent("p" + i, i < 2 ? "blocked" : "working", { cwd: "/home/u/d" + i })),
    inbox: []
  }
  const chips = plain(Inbox.agentChips(nine, "working", words))
  expect(chips.map((c) => c.label)).toEqual(["All 9", "waiting 2", "working 7"])
  expect(chips.find((c) => c.id === "working").active).toBe(true)

  // SteadyRows 6s disappearance grace: gone agent lingers dimmed for <6s then disappears.
  const s1 = { now, agents: [agent("a1", "working", { cwd: "/home/u/a" }), agent("a2", "idle", { cwd: "/home/u/b" })], inbox: [] }
  let steady = Inbox.steadyUpdate(null, s1, ["a1", "a2"], null, 1000, "/home/u", [])
  const s2 = { now, agents: [agent("a1", "working", { cwd: "/home/u/a" })], inbox: [] }
  steady = Inbox.steadyUpdate(steady, s2, ["a1"], null, 3000, "/home/u", [])
  const duringGrace = plain(Inbox.rows({ tab: "agents", state: s2, ord: ["a1"], words, steady, now: 5000 }))
  expect(duringGrace.find((r) => r.pane === "a2").gone).toBe(true)
  steady = Inbox.steadyUpdate(steady, s2, ["a1"], null, 9500, "/home/u", [])
  const afterGrace = plain(Inbox.rows({ tab: "agents", state: s2, ord: ["a1"], words, steady, now: 9500 }))
  expect(afterGrace.some((r) => r.pane === "a2")).toBe(false)

  // Stopped rows live in All agents with Resume + two-click Dismiss.
  const stopped = Rail.stoppedRows([{ pane: "s1", kind: "pi", cwd: "/home/u/app", why: "crashed", at: Math.floor((now - 120000) / 1000) }])
  const withStopped = plain(Inbox.rows({ tab: "agents", state: s2, ord: ["a1"], words, stopped, stoppedArm: "s1" }))
  const sr = withStopped.find((r) => r.type === "stopped")
  expect(sr).toMatchObject({ pane: "s1", mark: "stopped", actionLabel: "Resume", armed: true })
  expect(Inbox.counts(s2, [], [], stopped).agents).toBe(2)

  const m = plain(Inbox.daemonMenu(true, 1, "", {}, { show: true, on: true, pair: true }))
  expect(m.rows.map((r) => r.id)).toEqual(["restart", "log", "quit"])
})

test("For You rows from the posts Service keeps: author, pane and mark survive", () => {
  const rows = plain(Inbox.rows({ tab: "forYou", state, posts: Inbox.posts(feed), words }))
  expect(rows[0].head).toBe("hermes posted \u00b7 jev-plugin-restore")
  expect(rows[0].pane).toBe("vps/t3")
  expect(rows[0].mark).toBe("working")
  expect(rows[1].head).toBe("claude posted \u00b7 api")
})

test("Replies keep a read one, faded, after reflexd drops it; the count is only the unread", () => {
  const ready = (id, pane, body, at) => ({ id, kind: "ready", pane, agent: "pi", title: "finished", body, options: [], at })
  const agents = [agent("t5", "done"), agent("t9", "done", { kind: "claude", cwd: "/home/u/api" })]
  const both = { now, agents, inbox: [ready(8, "t5", "Fixed the ring clip.", now - 240000), ready(5, "t9", "Opened PR #212.", now - 600000)] }
  let log = Inbox.replyLog([], both)
  const one = { now, agents, inbox: [both.inbox[0]] }
  log = Inbox.replyLog(log, one)
  const rows = plain(Inbox.rows({ tab: "replies", state: one, words, replyLog: log }))
  expect(rows.map((r) => [r.pane, r.read])).toEqual([["t5", false], ["t9", true]])
  expect(rows[1].body).toBe("Opened PR #212.")
  expect(Inbox.counts(one, []).replies).toBe(1)
  const starting = Inbox.replyLog(log, { now, agents: [], inbox: [] })
  expect(plain(starting).map((e) => e.read)).toEqual([false, true])
})

test("the ⋯ menu mid-restart keeps the last count and spins in Restart's glyph slot", () => {
  const m = plain(Inbox.daemonMenu(false, 12, "restarting", daemonWords))
  expect(m.status).toEqual({ tone: "done", text: "reflexd running \u00b7 12 agents" })
  expect(m.rows[0].spin).toBe(true)
  expect(m.rows[0].label).toBe("Restarting reflexd\u2026")
})

test("the ⋯ menu ends with Quit Reflex behind a gap, as the Mac's does; back greens only the check", () => {
  const m = plain(Inbox.daemonMenu(true, 12, "", { ...daemonWords, quit: "Quit Reflex" }))
  expect(m.rows.map((r) => r.id)).toEqual(["restart", "log", "quit"])
  expect(m.rows[2]).toMatchObject({ label: "Quit Reflex", glyph: Inbox.DAEMON_GLYPH.quit, gap: true, dim: false })
  expect(plain(Inbox.daemonMenu(true, 12, "restarting", daemonWords)).rows[2].dim).toBe(true)
  const back = plain(Inbox.daemonMenu(true, 12, "back", daemonWords)).rows[0]
  expect([back.tone, back.glyphTone]).toEqual(["", "done"])
  const failed = plain(Inbox.daemonMenu(false, 0, "failed", daemonWords)).rows[0]
  expect([failed.tone, failed.glyphTone]).toEqual(["waiting", "waiting"])
})

test("mid-restart the Inbox reads the last listing, so counts and questions survive; down, it reads none", () => {
  expect(Inbox.listing(state, null, "")).toBe(state)
  expect(Inbox.listing(null, state, "restarting")).toBe(state)
  expect(Inbox.listing(null, state, "")).toBe(null)
  expect(Inbox.listing(null, state, "failed")).toBe(null)
  const held = Inbox.listing(null, state, "restarting")
  expect(plain(Inbox.counts(held, feed))).toEqual(plain(Inbox.counts(state, feed)))
  expect(Inbox.questions(held).length).toBe(2)
})
