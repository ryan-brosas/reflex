import { test, expect } from "bun:test"
import fs from "node:fs"
import vm from "node:vm"

// Rail.js is a QML JavaScript library: load it the way the shell does, minus
// the pragma, and test what it exports.
const source = fs.readFileSync(new URL("../Rail.js", import.meta.url), "utf8").replace(/^\.pragma library\s*/, "")
const sandbox = { module: { exports: {} } }
vm.runInNewContext(source, sandbox, { filename: "Rail.js" })
const Rail = sandbox.module.exports
const plain = (v) => JSON.parse(JSON.stringify(v))

const agent = (pane, status, extra = {}) => ({ pane, name: pane, kind: "pi", status, cwd: "/mnt/hdd2/projects/herdr", title: "", seq: 1, session: "", parent: "", ...extra })

test("status words become marks", () => {
  expect(["working", "blocked", "done", "finished", "idle", "unknown", "error", undefined].map(Rail.markOf))
    .toEqual(["working", "waiting", "done", "done", "idle", "idle", "idle", "idle"])
})

test("a pane named like an object property still gets its bead", () => {
  const agents = ["constructor", "toString", "hasOwnProperty", "t1"].map((p) => agent(p, "working"))
  const ord = Rail.order([], agents)
  expect(ord.slice().sort()).toEqual(["constructor", "hasOwnProperty", "t1", "toString"])
  expect(Rail.view({ agents }, ord, true).beads.length).toBe(4)
  expect(Rail.order(ord, agents)).toEqual(ord)
})

test("pane ids: local, other machine, and refused", () => {
  expect(Rail.machineOf("t7")).toBe("")
  expect(Rail.machineOf("vps/t7")).toBe("vps")
  for (const ok of ["t7", "t1b", "vps/t7", "w1:p2", "work/w1:p2"]) expect(Rail.validPane(ok)).toBe(true)
  for (const bad of ["", "t7; rm -rf ~", "$(id)", "a/b/c", "../t7", "t7\n", "<b>t7</b>", 7, null, "x".repeat(65), "-x", "--help", "vps/-x", "/t7", "vps/", ".t7", "t 7"]) {
    expect(Rail.validPane(bad)).toBe(false)
  }
})

test("order is stable when states change, new panes go after, gone ones leave", () => {
  const first = Rail.order([], [agent("vps/t2", "idle"), agent("t10", "idle"), agent("t2", "working"), agent("t3", "idle")])
  expect(plain(first)).toEqual(["t2", "t3", "t10", "vps/t2"])
  const again = Rail.order(first, [agent("t10", "blocked"), agent("t3", "working"), agent("t2", "done"), agent("vps/t2", "working")])
  expect(plain(again)).toEqual(plain(first))
  const next = Rail.order(first, [agent("t1", "working"), agent("t10", "idle"), agent("vps/t2", "idle")])
  expect(plain(next)).toEqual(["t10", "vps/t2", "t1"])
  expect(plain(Rail.order(null, [{ pane: "$(id)" }, null, agent("t4", "idle")]))).toEqual(["t4"])
  // hc counts in base 36: t29z started before t2c6, t244 before t24b.
  const live = ["t2c6", "t29z", "t24b", "t2", "t244", "w1:p2"].map((p) => agent(p, "idle"))
  expect(plain(Rail.order([], live))).toEqual(["t2", "t244", "t24b", "t29z", "t2c6", "w1:p2"])
})

test("view: beads, machine, ask id, wait, inbox count", () => {
  const state = {
    now: 100000,
    agents: [agent("t1", "working"), agent("t2", "blocked"), agent("vps/t3", "done", { kind: "hermes", cwd: "/home/u/jev" })],
    inbox: [
      { id: 41, kind: "ask", pane: "t2", options: [{ key: "1", label: "Yes" }, { key: "2", label: "No" }], at: 40000 },
      { id: 42, kind: "reply", pane: "t1", options: [] },
      { id: 43, kind: "note", pane: "t1", options: [] },
      { id: 44, kind: "route", pane: "", options: [{ key: "1", label: "Yes" }] },
    ],
    feed: { rev: 4, open: 2, urgent: 1 },
  }
  const v = plain(Rail.view(state, Rail.order([], state.agents), true))
  expect(v.down).toBe(false)
  expect(v.more).toBe(0)
  // Items with answers (the ask and the route pick) plus the open posts; a
  // reply and a note are not counted until you look at them.
  expect(v.inboxCount).toBe(4)
  expect(v.asks).toBe(2)
  expect(v.posts).toBe(2)
  expect(v.urgent).toBe(1)
  expect(v.beads).toEqual([
    { pane: "t2", machine: "", kind: "pi", profile: "", spec: "pi", folder: "herdr", mark: "waiting", askId: 41, waitedMs: 60000, depth: 0, startedBy: "" },
    { pane: "t1", machine: "", kind: "pi", profile: "", spec: "pi", folder: "herdr", mark: "working", askId: null, waitedMs: null, depth: 0, startedBy: "" },
    { pane: "vps/t3", machine: "vps", kind: "hermes", profile: "", spec: "hermes", folder: "jev", mark: "done", askId: null, waitedMs: null, depth: 0, startedBy: "" },
  ])
  expect(v.stale).toBe(false)
})

test("order: waiting, then working, done, idle; the panes switched to last first inside a state", () => {
  const agents = [agent("t1", "idle"), agent("t2", "working"), agent("t3", "blocked"), agent("t4", "done"), agent("t5", "working"), agent("t6", "blocked")]
  const ord = Rail.order([], agents)
  // No recents: where each pane first got its place breaks the tie.
  expect(plain(Rail.view({ agents }, ord, true)).beads.map((b) => b.pane)).toEqual(["t3", "t6", "t2", "t5", "t4", "t1"])
  // Recents, most recently switched to first, come first inside a state.
  expect(plain(Rail.view({ agents }, ord, true, null, null, null, ["t5", "t3"])).beads.map((b) => b.pane))
    .toEqual(["t3", "t6", "t5", "t2", "t4", "t1"])
})

test("identity: a profile names the harness everywhere, from one rule", () => {
  expect(Rail.spec("claude", "tom")).toBe("claude[tom]")
  expect([Rail.spec("pi", ""), Rail.spec("claude", null), Rail.spec(undefined, undefined)]).toEqual(["pi", "claude", ""])
  const agents = [agent("t2", "idle", { kind: "claude", profile: "tom", cwd: "/home/me/.hermes" })]
  const v = plain(Rail.view({ agents }, Rail.order([], agents), true))
  expect(v.beads[0]).toMatchObject({ kind: "claude", profile: "tom", spec: "claude[tom]" })
  // The harness icon still reads the kind; the label and tooltip read the spec.
  expect(Rail.tooltip(v.beads[0], { idle: "idle" }, 0)).toBe("claude[tom] \u00b7 .hermes \u00b7 idle")
  // A spec longer than 24 characters keeps its profile and closing "]" in the tooltip.
  const longProfile = [agent("t3", "working", { kind: "pi-fabric", profile: "work-production", cwd: "/p/app" })]
  const lv = plain(Rail.view({ agents: longProfile }, Rail.order([], longProfile), true))
  expect(lv.beads[0].spec).toBe("pi-fabric[work-production]")
  expect(Rail.tooltip(lv.beads[0], { working: "working" }, 0)).toBe("pi-fabric[work-production] \u00b7 app \u00b7 working")
  // A start drawn before its agent shows the spec it will run in.
  const s = plain(Rail.view({ agents: [] }, [], true, null, [{ id: "3", at: 0, kind: "claude[tom]", folder: "fresh", machine: "" }]))
  expect(s.beads[0].spec).toBe("claude[tom]")
  expect(Rail.tooltip(s.beads[0], { starting: "starting" }, 0)).toBe("claude[tom] \u00b7 fresh \u00b7 starting")
})

test("identity: a pane an agent started sits under it and says so", () => {
  const agents = [
    agent("t1", "working", { parent: "t2", title: "child work", cwd: "/p/app" }),
    agent("t2", "idle", { title: "starter" }),
  ]
  // hc's own numbers put t1 first; nesting puts it under its starter instead.
  const ord = Rail.order([], agents)
  expect(ord).toEqual(["t2", "t1"])
  const v = plain(Rail.view({ agents }, ord, true))
  expect(v.beads.map((b) => b.pane)).toEqual(["t2", "t1"])
  expect(v.beads[0]).toMatchObject({ depth: 0, startedBy: "", group: "t2" })
  expect(v.beads[1]).toMatchObject({ depth: 1, startedBy: "pi \u00b7 herdr", group: "t2" })
  expect(Rail.tooltip(v.beads[1], { working: "working" }, 0)).toBe("pi \u00b7 app \u00b7 working\nstarted by pi \u00b7 herdr")
  // No title: the starter is named by its spec and folder (and "on <machine>" for remote), matching Models.swift.
  const bare = [agent("t1", "idle", { cwd: "/p/herdr" }), agent("t2", "idle", { parent: "t1" })]
  expect(plain(Rail.view({ agents: bare }, Rail.order([], bare), true)).beads[1].startedBy).toBe("pi \u00b7 herdr")
  const remoteBare = [
    agent("work/t1", "idle", { kind: "claude", profile: "tom", cwd: "/p/reflex" }),
    agent("work/t2", "working", { parent: "work/t1", cwd: "/p/reflex" }),
  ]
  expect(plain(Rail.view({ agents: remoteBare }, Rail.order([], remoteBare), true)).beads[1].startedBy)
    .toBe("claude[tom] \u00b7 reflex on work")
  // A starter that is not listed leaves its child where it was; two panes that
  // started each other keep both, and depth stops at MAX_DEPTH.
  expect(Rail.order([], [agent("t5", "idle", { parent: "t9" })])).toEqual(["t5"])
  expect(Rail.order([], [agent("t5", "idle", { parent: "t9" }), agent("t9", "idle", { parent: "t5" })]).slice().sort()).toEqual(["t5", "t9"])
  const chain = [
    agent("t1", "idle"),
    agent("t2", "idle", { parent: "t1" }),
    agent("t3", "idle", { parent: "t2" }),
    agent("t4", "idle", { parent: "t3" }),
    agent("t5", "idle", { parent: "t4" }),
  ]
  const deep = plain(Rail.view({ agents: chain }, Rail.order([], chain), true)).beads
  expect(deep.map((b) => b.pane + ":" + b.depth)).toEqual(["t1:0", "t2:1", "t3:2", "t4:3", "t5:3"])
  expect(deep.map((b) => b.group)).toEqual(["t1", "t1", "t1", "t1", "t1"])
  expect(Rail.MAX_DEPTH).toBe(3)
  // Unlisted/closed starter: child stays depth 0, while its own working grandchild nests under it.
  const orphanChain = [
    agent("t2", "working"),
    agent("t3", "blocked", { parent: "t1" }),
    agent("t4", "working", { parent: "t3", title: "grandchild" }),
  ]
  const nested = plain(Rail.view({ agents: orphanChain, inbox: [] }, Rail.order([], orphanChain), true)).beads
  expect(nested.map((b) => b.pane + ":" + b.mark + ":d" + b.depth)).toEqual([
    "t3:waiting:d0", "t4:working:d1", "t2:working:d0",
  ])
  expect(nested[0].startedBy).toBe("")
  expect(nested[0].group).toBe("t3")
  expect(nested[1].startedBy).toBe("pi \u00b7 herdr")
  expect(nested[1].group).toBe("t3")
  expect(nested[2].group).toBeUndefined()
  // Past MAX_BEADS (12), done and idle fold into chips; a child whose starter folded stays a plain bead.
  const many = [
    agent("t1", "idle", { title: "idle starter" }),
    agent("t2", "working"),
    agent("t3", "blocked", { parent: "t1" }),
    agent("t4", "working", { parent: "t3", title: "grandchild" }),
  ]
  for (let i = 5; i <= 14; i++) many.push(agent("t" + i, i % 2 ? "idle" : "done"))
  const folded = plain(Rail.view({ agents: many, inbox: [] }, Rail.order([], many), true)).beads
  expect(folded.map((b) => b.state ? b.mark + ":" + b.count : b.pane + ":" + b.mark + ":d" + b.depth)).toEqual([
    "t3:waiting:d0", "t4:working:d1", "t2:working:d0", "done:5", "idle:6",
  ])
  expect(folded[0].startedBy).toBe("")
  expect(folded[0].depth).toBe(0)
  expect(folded[1].group).toBe("t3")
})

test("identity: Peek carries the profile it runs in", () => {
  const state = {
    now: 1000,
    agents: [agent("t2", "blocked", { kind: "claude", profile: "tom", cwd: "/p/reflex" })],
    inbox: [{ id: 7, kind: "ask", pane: "t2", at: 0, agent: "claude \u00b7 reflex", body: "Fix it?\n \u276f 1. Yes\n   2. No\n", options: [{ key: "1", label: "Yes" }] }],
  }
  const p = plain(Rail.peek(state, "t2"))
  expect(p).toMatchObject({ kind: "claude", listed: true, profile: "tom", spec: "claude[tom]", folder: "reflex" })
  // No profile: the chip says nothing and the spec is the bare kind.
  const plainClaude = agent("t3", "blocked", { kind: "claude" })
  expect(plain(Rail.peek({ now: 1, agents: [plainClaude], inbox: [{ id: 8, kind: "ask", pane: "t3", at: 0, body: "q\n \u276f 1. Yes\n", options: [{ key: "1", label: "Yes" }] }] }, "t3")))
    .toMatchObject({ kind: "claude", listed: true, profile: "", spec: "claude", folder: "herdr" })
  // Unlisted pane: listed is false and folder is empty so Peek falls back to item head.
  expect(plain(Rail.peek({ now: 1, agents: [], inbox: [{ id: 9, kind: "ask", pane: "t4", at: 0, agent: "custom \u00b7 box", body: "q\n", options: [{ key: "1", label: "Yes" }] }] }, "t4")))
    .toMatchObject({ listed: false, folder: "", head: "custom \u00b7 box" })
})

test("replyKind and replyLines: the harnesses with a session file, and two lines of what they said", () => {
  expect(["claude", "pi", "pi-fabric"].every(Rail.replyKind)).toBe(true)
  expect(["codex", "hermes", ""].some(Rail.replyKind)).toBe(false)
  expect(Rail.replyLines("\n  First   line \n\nSecond\nThird", 2)).toBe("First line\nSecond")
  expect(Rail.replyLines(null, 2)).toBe("")
})

test("openFailure: the toasts of boards 8 and 17.3", () => {
  const f = (o) => plain(Rail.openFailure(o, {}))
  expect(f({ place: "Zed", folder: "reflex", why: "zed isn't installed any more" })).toEqual({ title: "Couldn't open reflex in Zed", body: "zed isn't installed any more" })
  expect(f({ place: "Shell", shell: true, machine: "vps", why: "no" }).title).toBe("Couldn't open a shell on vps")
  expect(f({ place: "Shell", shell: true, why: "no" }).title).toBe("Couldn't open a shell")
  expect(f({ place: "Zed", folder: "api", machine: "vps", why: "x" }).title).toBe("Couldn't open api in Zed on vps")
  expect(f({ place: "Open terminal", spec: "hermes", machine: "vps", away: true, why: "x" })).toEqual({
    title: "Couldn't open hermes on vps", body: "vps isn\u2019t connected. Its beads light up again when it is.",
  })
})

test("view: past 12 (board 17.1), done and idle fold into a chip per state", () => {
  expect(Rail.MAX_BEADS).toBe(12)
  const agents = []
  for (let i = 1; i <= 15; i++) agents.push(agent("t" + i, i <= 3 ? "working" : i === 4 ? "blocked" : i % 2 ? "idle" : "done"))
  const twelve = agents.slice(0, 12)
  const w = plain(Rail.view({ agents: twelve }, Rail.order([], twelve), true))
  expect(w.beads.length).toBe(12)
  expect(w.beads.every((b) => !b.state)).toBe(true)
  expect(w.more).toBe(0)
  const v = plain(Rail.view({ agents, inbox: [] }, Rail.order([], agents), true))
  expect(v.beads.map((b) => b.state ? b.mark + ":" + b.count : b.pane + ":" + b.mark)).toEqual([
    "t4:waiting", "t1:working", "t2:working", "t3:working", "done:5", "idle:6",
  ])
  expect(v.more).toBe(0)
})

test("view: never more than 12 marks drawn, however the states split", () => {
  const drawn = (n, statuses) => {
    const list = []
    for (let i = 1; i <= n; i++) list.push(agent("t" + i, statuses[i % statuses.length]))
    return plain(Rail.view({ agents: list, inbox: [] }, Rail.order([], list), true)).beads.length
  }
  const mixes = [["blocked"], ["working"], ["blocked", "working"], ["blocked", "working", "done", "idle"], ["working", "done"], ["blocked", "idle"]]
  for (const mix of mixes) for (let n = 1; n <= 40; n++) expect(drawn(n, mix)).toBeLessThanOrEqual(Rail.MAX_BEADS)
  // Exactly 12 waiting/working beads plus one done: the done chip would be a 13th mark.
  const list = []
  for (let i = 1; i <= 12; i++) list.push(agent("t" + i, i <= 6 ? "blocked" : "working"))
  list.push(agent("t13", "done"))
  const v = plain(Rail.view({ agents: list, inbox: [] }, Rail.order([], list), true)).beads
  expect(v.length).toBeLessThanOrEqual(12)
  expect(v.map((b) => b.mark + (b.state ? ":" + b.count : ""))).toEqual([...Array(6).fill("waiting"), "working:6", "done:1"])
})

test("the guard card is built from the unfiltered active log, not the open card's pane", () => {
  const svc = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
  expect(svc).toContain("Rail.peekGate(agentState, pane, gateActive, gateCardWords())")
  const at = svc.indexOf("function readGate()")
  const body = svc.slice(at, svc.indexOf("function vetoGate", at))
  expect(body).toContain("gateActive = v")
  expect(body).toContain('q + "&pane="')
})

test("a state row's tooltip has two lines with count, mark, and hint", () => {
  const rows = plain(Rail.stateRows([{ mark: "waiting" }, { mark: "waiting" }, { mark: "idle" }]))
  expect(rows.map((r) => [r.mark, r.count, r.state])).toEqual([["waiting", 2, true], ["idle", 1, true]])
  expect(Rail.stateTip(rows[0], {
    waiting: "waiting",
    hintWaiting: "click to answer them in turn",
    hintAll: "click to see them all"
  })).toBe("2 waiting\nclick to answer them in turn")
  expect(Rail.stateTip(rows[1], {
    idle: "idle",
    hintWaiting: "click to answer them in turn",
    hintAll: "click to see them all"
  })).toBe("1 idle\nclick to see them all")
  // No words: the same in English, as every other default.
  expect(Rail.stateTip(rows[0], {})).toBe("2 waiting\nclick to answer them in turn")
  expect(Rail.stateTip(rows[1], {})).toBe("1 idle\nclick to see them all")
  expect(Rail.stateTip({ pane: "t1", mark: "working" }, {})).toBe("")
  expect(Rail.stateTip(null, {})).toBe("")
})

test("the glyph line: 10.5 in Paper's 26 px bar, the same place in a smaller one", () => {
  expect(Rail.glyphLine(26)).toBe(10.5)
  // Bead top 4.5, child link 3 px under the bead at 19.5 (boards 1, 17.1, 17.2).
  expect(Rail.glyphLine(26) - 6).toBe(4.5)
  expect(Rail.glyphLine(26) + 9).toBe(19.5)
  // font base-size 10: about a 21.7 px bar; the bead and its link still fit.
  const h = 21.7
  expect(Rail.glyphLine(h) - 6).toBeGreaterThan(2)
  expect(Rail.glyphLine(h) + 9).toBeLessThanOrEqual(h - 2)
  expect(Rail.glyphLine(0)).toBe(0)
  expect(Rail.glyphLine(undefined)).toBe(0)
})

test("BarWidget: no id shares a name with a property, so a folded chip reads its row", () => {
  // An id wins over a property in QML lookups: a Bead with id "bead" inside the
  // cell made cell.isState read the Bead item's own state, so chips drew as beads.
  const bar = fs.readFileSync(new URL("../BarWidget.qml", import.meta.url), "utf8")
  const ids = [...bar.matchAll(/^\s*id:\s*([A-Za-z_]\w*)\s*$/gm)].map((m) => m[1])
  const props = new Set([...bar.matchAll(/\bproperty\s+[\w<>.]+\s+([A-Za-z_]\w*)/g)].map((m) => m[1]))
  expect(ids.filter((id) => props.has(id))).toEqual([])
})

test("view: down or empty state draws nothing, and no count", () => {
  // herdr true is "not known to be down": reflexd never said, so no warning.
  expect(plain(Rail.view({ agents: [agent("t1", "working")] }, ["t1"], false))).toEqual({ beads: [], more: 0, down: true, stale: false, inboxCount: 0, asks: 0, posts: 0, urgent: 0, herdr: true, found: { n: 0, of: 0 } })
  expect(plain(Rail.view(null, [], true))).toEqual({ beads: [], more: 0, down: false, stale: false, inboxCount: 0, asks: 0, posts: 0, urgent: 0, herdr: true, found: { n: 0, of: 0 } })
})

test("herdr: a core that stopped answering reaches the rail, a healthy or older one does not", () => {
  const agents = [agent("t1", "working")]
  const ord = Rail.order([], agents)
  // reflexd up, hc down: beads still draw, and the rail warns (Models-1.3).
  const dead = plain(Rail.view({ agents, herdr: false }, ord, true))
  expect(dead.down).toBe(false)
  expect(dead.herdr).toBe(false)
  expect(dead.beads.map((b) => b.pane)).toEqual(["t1"])
  // Healthy, and a reflexd too old to send the field: no warning either way.
  expect(plain(Rail.view({ agents, herdr: true }, ord, true)).herdr).toBe(true)
  expect(plain(Rail.view({ agents }, ord, true)).herdr).toBe(true)
  // reflexd down: down, and no second warning on top of it.
  expect(plain(Rail.view({ agents, herdr: false }, ord, false)).down).toBe(true)
  // Held beads keep the core's word: reflexd back, still no core.
  const held = { beads: dead.beads, more: 0 }
  const h = plain(Rail.view({ agents: [], herdr: false }, [], true, held))
  expect(h.stale).toBe(true)
  expect(h.herdr).toBe(false)
  expect(plain(Rail.view({ agents: [] }, [], true, { beads: dead.beads, more: 0 })).herdr).toBe(true)
})

test("starting sessions draw first, as working beads with no pane; past the cap they stay individual working beads", () => {
  const five = Array.from({ length: 5 }, (_, i) => agent("t" + (i + 1), "idle"))
  const starting = [{ id: "5", at: 1, kind: "claude", folder: "fresh", machine: "" }, { id: "6", at: 0, kind: "pi", folder: "app", machine: "vps" }]
  const v = plain(Rail.view({ agents: five }, Rail.order([], five), true, null, starting))
  expect(v.beads.map((b) => [b.key || b.pane, b.mark, !!b.starting])).toEqual([
    ["start:5", "working", true], ["start:6", "working", true],
    ["t1", "idle", false], ["t2", "idle", false], ["t3", "idle", false], ["t4", "idle", false], ["t5", "idle", false],
  ])
  expect(v.more).toBe(0)
  expect(v.beads[1]).toMatchObject({ pane: "", machine: "vps", kind: "pi", folder: "app", askId: null })
  const words = { working: "working", starting: "starting" }
  expect(Rail.tooltip(v.beads[0], words, 0)).toBe("claude \u00b7 fresh \u00b7 starting")
  expect(Rail.tooltip(v.beads[1], {}, 0)).toBe("pi \u00b7 app \u00b7 vps \u00b7 starting")
  // Past MAX_BEADS (12), idle folds and the starts keep their beads.
  const twelve = Array.from({ length: 12 }, (_, i) => agent("t" + (i + 1), "idle"))
  const capped = plain(Rail.view({ agents: twelve }, Rail.order([], twelve), true, null, starting))
  expect(capped.beads.map((b) => b.state ? b.mark + ":" + b.count : (b.key || b.pane) + ":" + b.mark))
    .toEqual(["start:5:working", "start:6:working", "idle:12"])
  // Down: no starts drawn, as no agents are.
  expect(plain(Rail.view({ agents: [] }, [], false, null, starting)).beads).toEqual([])
})

test("view: held beads draw stale while nothing live replaces them", () => {
  const agents = [agent("t1", "working"), agent("t2", "idle")]
  const before = Rail.view({ agents }, ["t1", "t2"], true)
  const held = { beads: before.beads, more: before.more }
  // reflexd down: the last beads, stale, and the rail says it's down.
  const down = plain(Rail.view(null, ["t1", "t2"], false, held))
  expect(down.beads.map((b) => b.pane)).toEqual(["t1", "t2"])
  expect(down.stale).toBe(true)
  expect(down.down).toBe(true)
  // Back, but listing no agents yet: still the held beads, not down.
  const warm = plain(Rail.view({ agents: [] }, [], true, held))
  expect(warm.stale).toBe(true)
  expect(warm.down).toBe(false)
  expect(warm.beads.length).toBe(2)
  // Live agents replace them at once, even fewer than were held.
  const back = plain(Rail.view({ agents: [agent("t2", "done")] }, ["t2"], true, held))
  expect(back.stale).toBe(false)
  expect(back.beads.map((b) => b.pane + ":" + b.mark)).toEqual(["t2:done"])
  // Nothing held (expired, or never had beads): empty as before.
  expect(plain(Rail.view(null, [], false, null)).beads).toEqual([])
  expect(plain(Rail.view(null, [], false, { beads: [], more: 0 })).stale).toBe(false)
})

test("tooltip: kind, folder, machine, state, wait", () => {
  const words = { working: "working", waiting: "waiting", done: "done", idle: "idle", stopped: "stopped" }
  const b = (extra) => ({ pane: "t1", machine: "", kind: "pi", folder: "herdr", mark: "working", askId: null, waitedMs: null, ...extra })
  expect(Rail.tooltip(b({}), words, 0)).toBe("pi \u00b7 herdr \u00b7 working")
  expect(Rail.tooltip(b({ machine: "vps", mark: "done" }), words, 0)).toBe("pi \u00b7 herdr \u00b7 vps \u00b7 done")
  expect(Rail.tooltip(b({ mark: "waiting", waitedMs: 90000 }), words, 30000)).toBe("pi \u00b7 herdr \u00b7 waiting 2m")
  expect(Rail.tooltip(b({ mark: "waiting" }), words, 0)).toBe("pi \u00b7 herdr \u00b7 waiting")
  expect(Rail.tooltip(b({ folder: "" , mark: "stopped" }), {}, 0)).toBe("pi \u00b7 stopped")
  expect(Rail.tooltip(null, words, 0)).toBe("")
  // Where a click goes sits on line 2, clipped like the rest and plain text (board 17.2).
  expect(Rail.tooltip(b({}), words, 0, "click: open Files \u00b7 right-click: more"))
    .toBe("pi \u00b7 herdr \u00b7 working\nclick: open Files \u00b7 right-click: more")
  expect(Rail.tooltip(b({}), words, 0, "")).toBe("pi \u00b7 herdr \u00b7 working")
  expect(Rail.tooltip(b({}), words, 0, null)).toBe("pi \u00b7 herdr \u00b7 working")
  const hinted = Rail.tooltip(b({}), words, 0, "<b>" + "x".repeat(200))
  const hintedLines = hinted.split("\n")
  expect(hintedLines.length).toBe(2)
  expect(hintedLines[1].length).toBe(96)
  expect(hintedLines[1].startsWith("<b>")).toBe(true)
  // Markup-shaped parts come back as the same text, clipped; the bar draws it plain.
  const evil = Rail.tooltip(b({ kind: "<b>pi</b>", folder: "<img src=x>" + "a".repeat(80) }), words, 0)
  expect(evil.startsWith("<b>pi</b> \u00b7 <img src=x>")).toBe(true)
  expect(evil.split(" \u00b7 ")[1].length).toBe(48)
  expect([0, 12000, 59999, 60000, 150000, 3600000, 7300000, -5, NaN].map(Rail.age))
    .toEqual(["0s", "12s", "59s", "1m", "2m", "1h", "2h", "0s", "0s"])
})

test("the count on the Ask glyph: asks with answers plus open For You posts", () => {
  const opts = [{ key: "1", label: "Yes" }]
  // No feed in the state (an older reflexd): only the answers count.
  expect(plain(Rail.badgeOf({ inbox: [{ id: 1, kind: "ask", options: opts }] })))
    .toEqual({ asks: 1, posts: 0, urgent: 0, count: 1 })
  // A reply, a note and an ask reflexd could read no options for are not asks.
  const asked = { inbox: [{ id: 1, kind: "reply", options: [] }, { id: 2, kind: "note", options: [] }, { id: 3, kind: "ask", options: [] }] }
  expect(plain(Rail.badgeOf(asked))).toEqual({ asks: 0, posts: 0, urgent: 0, count: 0 })
  // Anything with options is something you can answer: a route pick too.
  expect(Rail.badgeOf({ inbox: [{ id: 4, kind: "route", options: opts }] }).count).toBe(1)
  // The feed's own count, as reflexd sends it; urgent never exceeds open.
  expect(plain(Rail.badgeOf({ inbox: [], feed: { rev: 9, open: 2, urgent: 1 } })))
    .toEqual({ asks: 0, posts: 2, urgent: 1, count: 2 })
  expect(plain(Rail.badgeOf({ feed: { open: 1, urgent: 4 } }))).toEqual({ asks: 0, posts: 1, urgent: 1, count: 1 })
  // Junk in either place counts as nothing.
  expect(plain(Rail.badgeOf(null))).toEqual({ asks: 0, posts: 0, urgent: 0, count: 0 })
  expect(plain(Rail.badgeOf({ inbox: "x", feed: { open: -3, urgent: "2" } }))).toEqual({ asks: 0, posts: 0, urgent: 0, count: 0 })
  expect(plain(Rail.badgeOf({ inbox: [{ kind: "ask", options: "no" }, null], feed: [] }))).toEqual({ asks: 0, posts: 0, urgent: 0, count: 0 })
})

test("the count's label: nothing at 0, capped at 99 on the bar", () => {
  expect([0, -1, null, "", "x"].map(Rail.badgeLabel)).toEqual(["", "", "", "", ""])
  expect([1, 3, 99, 100, 1500].map(Rail.badgeLabel)).toEqual(["1", "3", "99", "99", "99"])
  expect(Rail.MAX_COUNT).toBe(99)
})

test("the count's tooltip names both parts, one whole sentence per shape", () => {
  const words = {
    both: "{n} for you: {questions}, {posts} \u00b7 click the {n} for the inbox",
    questions: "{n} for you: {questions} \u00b7 click the {n} for the inbox",
    posts: "{n} for you: {posts} \u00b7 click the {n} for the inbox",
    questionOne: "1 question",
    questionMany: "{n} questions",
    postOne: "1 post",
    postMany: "{n} posts",
  }
  expect(Rail.badgeTip(3, 1, 2, words)).toBe("3 for you: 1 question, 2 posts \u00b7 click the 3 for the inbox")
  // Each part is named by its own count: one of a part is singular, however
  // large the other part is (board 10's "1 question, 2 posts").
  expect(Rail.badgeTip(3, 2, 1, words)).toBe("3 for you: 2 questions, 1 post \u00b7 click the 3 for the inbox")
  expect(Rail.badgeTip(2, 2, 0, words)).toBe("2 for you: 2 questions \u00b7 click the 2 for the inbox")
  expect(Rail.badgeTip(1, 1, 0, words)).toBe("1 for you: 1 question \u00b7 click the 1 for the inbox")
  expect(Rail.badgeTip(2, 0, 2, words)).toBe("2 for you: 2 posts \u00b7 click the 2 for the inbox")
  expect(Rail.badgeTip(1, 0, 1, words)).toBe("1 for you: 1 post \u00b7 click the 1 for the inbox")
  // Nothing waiting: no tooltip line at all.
  expect(Rail.badgeTip(0, 0, 0, words)).toBe("")
  // A count with neither part named still reads as both, never as posts alone.
  expect(Rail.badgeTip(1, 0, 0, words)).toBe("1 for you: 0 questions, 0 posts \u00b7 click the 1 for the inbox")
  // A language that ships only the both-shaped sentence still reads, its
  // parts as bare numbers.
  expect(Rail.badgeTip(1, 1, 0, { both: "{n} for you ({questions}+{posts})" })).toBe("1 for you (1+0)")
  expect(Rail.badgeTip(3, 1, 2, { both: "{questions} / {posts}" })).toBe("1 / 2")
  // A missing catalog leaves words empty, never an exception.
  expect(Rail.badgeTip(4, 1, 3, null)).toBe("")
})

test("markup-shaped names stay text, clipped", () => {
  const evil = agent("t1", "idle", { kind: '<img src="https://example.invalid/x">', cwd: "/x/" + "<b>".repeat(30) })
  const [bead] = plain(Rail.view({ agents: [evil] }, ["t1"], true)).beads
  expect(bead.kind.length).toBe(24)
  expect(bead.kind.startsWith("<img")).toBe(true)
  expect(bead.folder.length).toBe(48)
})

test("state messages: whole state only", () => {
  expect(Rail.parseState('{"type":"pong"}')).toBe(null)
  expect(Rail.parseState("not json")).toBe(null)
  expect(Rail.parseState(42)).toBe(null)
  expect(Rail.parseState('{"agents":[],"inbox":[]}').agents.length).toBe(0)
})

test("env file: last wins, quotes, bad port ignored", () => {
  expect(plain(Rail.parseEnv("# c\nREFLEX_TOKEN=a\nREFLEX_TOKEN='b'\nREFLEX_PORT=\"47999\"\n"))).toEqual({ token: "b", port: 47999, session: "", socket: "" })
  expect(plain(Rail.parseEnv("REFLEX_PORT=99999\nREFLEX_PORT=abc\n"))).toEqual({ token: "", port: 47823, session: "", socket: "" })
  expect(plain(Rail.parseEnv(""))).toEqual({ token: "", port: 47823, session: "", socket: "" })
})

// The core session reflexd was given: the bar's hc calls go to that core, so
// the rail reads the same file reflex-attach and install.sh write.
test("env file: the herdr-core session, last line wins, quoted or not", () => {
  expect(plain(Rail.parseEnv("HC_SESSION=work\n")).session).toBe("work")
  expect(plain(Rail.parseEnv("HC_SESSION=one\nHC_SESSION='two'\n")).session).toBe("two")
  expect(plain(Rail.parseEnv("HC_SESSION=\"two\"\r\n")).session).toBe("two")
  // A commented line, or one with no name, is not a setting.
  expect(plain(Rail.parseEnv("# HC_SESSION=gone\nREFLEX_PORT=47823\n")).session).toBe("")
  expect(plain(Rail.parseEnv("HC_SESSION=\n")).session).toBe("")
  // The token and port are still read beside it.
  expect(plain(Rail.parseEnv("REFLEX_TOKEN=a\nHC_SESSION=work\n"))).toEqual({ token: "a", port: 47823, session: "work", socket: "" })
})

// The core's socket, as install.sh writes it beside the session: the bar's hc
// press is given it, so hc cannot resolve another core than reflexd's
// (HerdrCore.socketPath). A value that is not a path is no setting at all.
test("env file: the core socket, last line wins, and only a path is one", () => {
  expect(plain(Rail.parseEnv("REFLEX_CORE_SOCKET=/run/user/1000/herdr-core/work.sock\n")).socket).toBe("/run/user/1000/herdr-core/work.sock")
  expect(plain(Rail.parseEnv("REFLEX_CORE_SOCKET=/a.sock\nREFLEX_CORE_SOCKET='/b.sock'\n")).socket).toBe("/b.sock")
  expect(plain(Rail.parseEnv('REFLEX_CORE_SOCKET="/b.sock"\r\n')).socket).toBe("/b.sock")
  // Not a setting: commented out, empty, or not a path hc can use.
  expect(plain(Rail.parseEnv("# REFLEX_CORE_SOCKET=/gone.sock\n")).socket).toBe("")
  expect(plain(Rail.parseEnv("REFLEX_CORE_SOCKET=\n")).socket).toBe("")
  expect(Rail.socketPath("/run/user/1000/herdr-core/work.sock")).toBe("/run/user/1000/herdr-core/work.sock")
  for (const bad of ["", "  ", "/tmp/a b.sock", "/tmp/a\nsock", "/tmp/\u0000", "/" + "x".repeat(300), null, undefined]) {
    expect(Rail.socketPath(bad)).toBe("")
  }
})

test("keep-awake count: what the helper is told, and when", () => {
  expect(Rail.working(null)).toBe(0)
  expect(Rail.working({ agents: [] })).toBe(0)
  expect(Rail.working({ agents: [agent("t1", "working"), agent("t2", "blocked"), agent("t3", "working"), null] })).toBe(2)
  // Only "working" counts: done, blocked and a pane that never reported are not.
  expect(Rail.working({ agents: [agent("t1", "done"), agent("t2", "idle"), agent("t3", "unknown")] })).toBe(0)
  // A restart with a stale awake.working (the shell went away while agents
  // worked) still writes 0: -1 is "nothing written yet", so the first count
  // always goes out and the helper stops holding the machine awake for good.
  expect(Rail.countChanged(-1, 0)).toBe(true)
  expect(Rail.countChanged(-1, 2)).toBe(true)
  expect(Rail.countChanged(0, 0)).toBe(false)
  expect(Rail.countChanged(2, 0)).toBe(true)
  expect(Rail.countChanged(2, 2)).toBe(false)
  expect(Rail.countChanged(2, 3)).toBe(true)
  expect(Rail.countChanged(undefined, 0)).toBe(true)
})

test("keep-awake state: the helper's file, checked", () => {
  const held = { holding: true, why: "1 agent is working", mode: "agents", floor: 20, display: false, what: "sleep", working: 1, battery: false, percent: null }
  expect(plain(Rail.awake(JSON.stringify({ holding: true, why: "1 agent is working", mode: "agents", floor: 20, display: 0, what: "sleep", working: 1, battery: false, percent: null })))).toEqual(held)
  expect(Rail.awake('{"holding":true,"display":1,"what":"sleep:idle","percent":42,"battery":true,"floor":0}'))
    .toMatchObject({ display: true, what: "sleep:idle", percent: 42, battery: true, floor: 0 })
  expect(Rail.awake('{"mode":"off","what":""}')).toMatchObject({ mode: "off", what: "", holding: false })
  expect(Rail.awake('{"mode":"always"}').mode).toBe("always")
  for (const bad of ["", "not json", "null", "[1]", "42", null, undefined]) expect(Rail.awake(bad)).toBe(null)
  // Nothing in a file the plugin did not write reaches a screen unchecked.
  const odd = Rail.awake(JSON.stringify({ holding: "yes", why: 7, mode: "root", floor: 500, display: "yes", what: "--what=$(id)", working: -3, battery: "true", percent: 250 }))
  expect(plain(odd)).toEqual({ holding: false, why: "", mode: "agents", floor: 20, display: false, what: "", working: 0, battery: false, percent: null })
  expect(Rail.awake(JSON.stringify({ why: "w".repeat(400) })).why.length).toBe(120)
  // A file nobody has rewritten for three ticks is not reporting: the helper
  // (or the rail, or the shell) is gone and the last "Awake" would be a lie.
  const stale = JSON.stringify({ holding: true, why: "1 agent is working", working: 1, at: 1000 })
  expect(Rail.awake(stale, 1030)).not.toBe(null)
  expect(Rail.awake(stale, 1090)).not.toBe(null)
  expect(Rail.awake(stale, 1091)).toBe(null)
  expect(Rail.awake(stale, 5000)).toBe(null)
  // A file that does not say when it was written cannot be stale.
  expect(Rail.awake('{"holding":true,"why":"always"}', 999999)).not.toBe(null)
})

test("updates: the rows reflex-updates writes, and what the badge does with them", () => {
  const rows = Rail.updates("herdr-core\t0.1.23\t0.1.24\tbehind\nherdr\t1.10.0\t1.9.0\tcurrent\njev-fabric\t0.10.3\t0.11.0\tbehind\n")
  expect(plain(rows)).toEqual([
    { tool: "herdr-core", installed: "0.1.23", latest: "0.1.24", state: "behind" },
    { tool: "herdr", installed: "1.10.0", latest: "1.9.0", state: "current" },
    { tool: "jev-fabric", installed: "0.10.3", latest: "0.11.0", state: "behind" },
  ])
  const words = { one: "{tool} {latest} is out \u2014 this is {installed}", many: "{count} are behind: {list}" }
  expect(plain(Rail.behind(rows))).toEqual(["herdr-core", "jev-fabric"])
  // Several behind: one click updates all of them.
  expect(Rail.updateTarget(rows)).toBe("all")
  expect(Rail.updateTip(rows, words)).toBe("2 are behind: herdr-core, jev-fabric")
  const one = Rail.updates("herdr-core\t0.1.23\t0.1.24\tbehind\nherdr\t1.10.0\t1.10.0\tcurrent\n")
  expect(Rail.updateTarget(one)).toBe("herdr-core")
  expect(Rail.updateTip(one, words)).toBe("herdr-core 0.1.24 is out \u2014 this is 0.1.23")
  // Only jev-fabric is behind: the badge and the web Copy Command both pass
  // the row's own name, which reflex-updates maps to jev's installer.
  const jev = Rail.updates("herdr-core\t0.1.24\t0.1.24\tcurrent\nherdr\t1.10.0\t1.10.0\tcurrent\njev-fabric\t0.10.3\t0.11.0\tbehind\n")
  expect(Rail.updateTarget(jev)).toBe("jev-fabric")
  // Nothing behind, and nothing read yet: no badge and no tooltip.
  for (const none of [[], Rail.updates(""), Rail.updates(null), Rail.updates("herdr\t1.10.0\t1.10.0\tcurrent\n")]) {
    expect(Rail.updateTarget(none)).toBe("")
    expect(Rail.updateTip(none, words)).toBe("")
  }
  // A short row, a prerelease number and an unknown state say nothing, and a
  // tool name is never a word a command would read as an option.
  expect(plain(Rail.updates("herdr-core\t0.1.23\t0.1.24\n\t\tonly\njev-fabric\tnightly\t0.11.0\tbehind\nherdr\t1.0.0\t1.1.0\tlater\n"))).toEqual([])
  expect(Rail.updateTarget(Rail.updates("--update\t1.0.0\t1.1.0\tbehind\n"))).toBe("")
  expect(Rail.updateTarget(Rail.updates("$(id)\t1.0.0\t1.1.0\tbehind\n"))).toBe("")
})

test("a background session's pane: its id, or nothing", () => {
  expect(Rail.bgSession("bg:7f3a-1b2c")).toBe("7f3a-1b2c")
  expect(Rail.bgSession("bg:a.b_c-d")).toBe("a.b_c-d")
  // The id becomes an argv word (reflex-claude-bg): never an option, never a
  // path, never anything claude did not name a session.
  for (const other of ["t7", "vps/t7", "bg:", "bg:--force", "bg:-x", "bg:a b", "bg:../x", "bg:$(id)", "bg:x;rm -rf ~", "bg:" + "a".repeat(65), "", null, undefined, 7, {}]) {
    expect(Rail.bgSession(other)).toBe("")
  }
  // A pane hc would take is still a pane; only a bg pane is a session.
  expect(Rail.validPane("bg:s1")).toBe(true)
  expect(Rail.bgSession("t7")).toBe("")
})

test("Remove: the first ask arms, the same id again removes, the rest is refused", () => {
  expect(plain(Rail.bgRemove("", "bg:s1"))).toEqual({ step: "confirm", id: "s1", armed: "s1" })
  expect(plain(Rail.bgRemove("s1", "bg:s1"))).toEqual({ step: "removing", id: "s1", armed: "" })
  // Another session's arm does not carry over, and an arm the caller let
  // lapse (its ten-second timer) asks again rather than removing.
  expect(plain(Rail.bgRemove("s2", "bg:s1"))).toEqual({ step: "confirm", id: "s1", armed: "s1" })
  expect(plain(Rail.bgRemove("", "bg:s1"))).toEqual({ step: "confirm", id: "s1", armed: "s1" })
  // Anything that is not a background session leaves the arm where it was:
  // a note from an agent, or a body that smuggled something in.
  expect(plain(Rail.bgRemove("s1", "t7"))).toEqual({ step: "refused", id: "", armed: "s1" })
  expect(plain(Rail.bgRemove("s1", undefined))).toEqual({ step: "refused", id: "", armed: "s1" })
  expect(plain(Rail.bgRemove("s1", "bg:--force"))).toEqual({ step: "refused", id: "", armed: "s1" })
  expect(plain(Rail.bgRemove(7, "bg:s1"))).toEqual({ step: "confirm", id: "s1", armed: "s1" })
})

test("backoff doubles to 30 s; redact hides the token", () => {
  expect([1, 2, 3, 4, 7, 50].map(Rail.backoff)).toEqual([500, 1000, 2000, 4000, 30000, 30000])
  expect(Rail.redact("ws://127.0.0.1:1/ws/state?t=rxabc failed", "rxabc")).toBe("ws://127.0.0.1:1/ws/state?t=*** failed")
  expect(Rail.colour("waiting")).toBe("#FFB021")
  expect(Rail.colour("idle")).toBe("")
})

// Peek (slice 4). Bodies as reflexd sends them: the screen's last non-empty
// lines. piBody is a real pi select dialog, read with hc read on 2026-12-11.
const rule = "\u2500".repeat(80)
const piBody = [
  " Warning: MCP servers need attention:",
  "   cloudflare: needs sign-in",
  rule,
  " Allow edit to daemon/src/main.ts?",
  " \u2192 Yes",
  "   Yes, don't ask again this session",
  "   No, tell pi what to do",
  " \u2191\u2193 navigate  enter select  escape/ctrl+c cancel",
  rule,
  "/tmp/reflex-probe",
  "$0.000 (sub) 0.0%/1.0M (auto)                    (cliproxyapi) claude-opus-5-5 \u2022 xhigh",
].join("\n")
const claudeBody = [
  " Run shell command",
  "\u254c".repeat(60),
  " rm -rf $S/gate",
  " Do you want to proceed?",
  " \u276f 1. Yes",
  "   2. No",
].join("\n")
const opt = (key, label) => ({ key, label, action: { type: "press", pane: "t7", key } })
const stateWith = (items, agents = [agent("t7", "blocked")]) => ({ now: 200000, agents, inbox: items })
const ask = (extra) => ({ id: 5, kind: "ask", pane: "t7", agent: "pi \u00b7 herdr", title: "needs you", body: claudeBody, options: [opt("1", "Yes"), opt("2", "No")], at: 80000, ...extra })

test("question: the line above the choices, numbered, marked or pi's arrow", () => {
  expect(Rail.questionOf(claudeBody)).toBe("Do you want to proceed?")
  expect(Rail.questionOf(piBody)).toBe("Allow edit to daemon/src/main.ts?")
  expect(Rail.questionOf("\u2502 Trust this folder? \u2502\n\u2502 1. Yes \u2502\n\u2502 2. No \u2502")).toBe("Trust this folder?")
  // A choice at the very top has no line above it (the Mac returns nil there),
  // and a rule above one is a divider, not the question.
  expect(Rail.questionOf(rule + "\n \u276f 1. Yes\n   2. No")).toBe("")
  expect(Rail.questionOf(" \u276f 1. Yes\n   2. No")).toBe("")
  // With no marked or numbered choice on screen the last line still captions
  // it (EdgeStrip.swift:1776, `return lines.last`), skipping a divider or a
  // hotkey bar: the card is never blank about an agent that asked.
  expect(Rail.questionOf("just output\nno prompt here")).toBe("no prompt here")
  expect(Rail.questionOf("Question: what now?\n" + rule)).toBe("Question: what now?")
  expect(Rail.questionOf("Which way?\n \u2191\u2193 navigate \u00b7 enter select \u00b7 esc cancel")).toBe("Which way?")
  // Capitalized harness hotkey bars (Claude/Codex) are skipped too, while a
  // line with only one non-empty side of a separator is kept as the caption.
  expect(Rail.questionOf("Allow this command?\n Enter to confirm \u00b7 Esc to cancel")).toBe("Allow this command?")
  expect(Rail.questionOf("Pick one\n Enter to select \u00b7 \u2191/\u2193 to navigate \u00b7 Esc to cancel")).toBe("Pick one")
  expect(Rail.questionOf("Auth\nEnter your password | ")).toBe("Enter your password |")
  expect(Rail.questionOf("")).toBe("")
  expect(Rail.questionOf(rule)).toBe("")
})

test("peek: a question from a machine that is not connected is away, and answers nothing", () => {
  const far = (state) => plain(Rail.peek(state, "vps/t7", [{ name: "vps", state: state.up ? "connected" : "disconnected" }]))
  const s = (up) => ({ up, now: 1000, agents: [agent("vps/t7", "blocked")], inbox: [ask({ pane: "vps/t7" })] })
  expect(far(s(false)).away).toBe(true)
  expect(far(s(true)).away).toBe(false)
  expect(plain(Rail.peek(stateWith([ask()]), "t7", [{ name: "vps", state: "disconnected" }])).away).toBe(false)
})

test("peek: reflexd's options, answered through reflexd", () => {
  const v = plain(Rail.peek(stateWith([ask()]), "t7"))
  expect(v).toEqual({
    pane: "t7", itemId: 5, machine: "", away: false, kind: "pi", listed: true, profile: "", spec: "pi", folder: "herdr", head: "pi \u00b7 herdr", mark: "waiting", waitedMs: 120000,
    question: "Do you want to proceed?", via: "reflexd",
    options: [{ key: "1", label: "Yes", keys: null }, { key: "2", label: "No", keys: null }],
  })
  expect(plain(Rail.choice(v, "2"))).toEqual({ key: "2", label: "No", keys: null })
  expect(Rail.choice(v, "3")).toBe(null)
})

test("peek: nothing to press, the latest question, other machines, and none", () => {
  // Nothing to press: no keys to send, and the last line still captions the
  // card (the Mac's fallback), never a blank question.
  const none = Rail.peek(stateWith([ask({ body: "working on it", options: [] })]), "t7")
  expect([none.via, none.options.length, none.question]).toEqual(["", 0, "working on it"])
  // reflexd puts the newest item first.
  const two = Rail.peek(stateWith([ask({ id: 9, body: piBody, options: [] }), ask({ id: 5 })]), "t7")
  expect(two.itemId).toBe(9)
  const vps = Rail.peek(stateWith([ask({ pane: "vps/t4" })], [agent("vps/t4", "blocked", { kind: "hermes" })]), "vps/t4")
  expect([vps.machine, vps.kind]).toEqual(["vps", "hermes"])
  expect(Rail.peek(stateWith([ask()]), "t8")).toBe(null)
  expect(Rail.peek(stateWith([{ ...ask(), kind: "ready" }]), "t7")).toBe(null)
  expect(Rail.peek(stateWith([ask({ pane: "-x" })]), "-x")).toBe(null)
  expect(Rail.peek(null, "t7")).toBe(null)
})

test("queue: the waiting questions, where the card sits, and one step either way", () => {
  // Three agents asking at once, reflexd listing the newest first.
  const st = stateWith([ask({ id: 9, pane: "t2" }), ask({ id: 8, pane: "t1" }), ask({ id: 5 })],
    [agent("t1", "blocked"), agent("t2", "blocked"), agent("t7", "blocked")])
  expect(plain(Rail.questions(st.inbox)).map((q) => q.pane)).toEqual(["t2", "t1", "t7"])
  expect(["t2", "t1", "t7"].map((p) => Rail.questionIndex(st.inbox, p))).toEqual([0, 1, 2])
  expect(Rail.questionIndex(st.inbox, "t8")).toBe(-1)
  // ⇥ walks them and wraps, the way the Mac's cardIndex does.
  let p = "t2"
  const walked = []
  for (let i = 0; i < 4; i++) { p = Rail.stepQuestion(st.inbox, p, 1); walked.push(p) }
  expect(walked).toEqual(["t1", "t7", "t2", "t1"])
  expect(Rail.stepQuestion(st.inbox, "t2", -1)).toBe("t7")
  // A card with no pane (a route pick) steps to the first question, or the
  // last one going back.
  expect([Rail.stepQuestion(st.inbox, "", 1), Rail.stepQuestion(st.inbox, "", -1)]).toEqual(["t2", "t7"])
  // One question waiting: no other card to move to, so ⇥ keeps its own answer.
  expect(Rail.stepQuestion([ask()], "t7", 1)).toBe("")
  expect(Rail.stepQuestion([ask()], "t7", -1)).toBe("")
  expect(Rail.stepQuestion(null, "", 1)).toBe("")
  // A pane whose second ask replaced its first, an item that is not an ask,
  // and a pane id that is not one: no extra cards.
  expect(plain(Rail.questions([ask({ id: 9 }), ask({ id: 8 }), { ...ask({ id: 7 }), kind: "ready" }, ask({ id: 6, pane: "-x" })])).map((q) => q.id)).toEqual([9])
  // A pi arrow list has no reflexd options and is still a card to page to.
  expect(Rail.questions([ask({ body: piBody, options: [] })]).length).toBe(1)
})

test("dots: one per waiting question, at most five, the one on screen wide", () => {
  expect(Rail.dots(1, 0)).toEqual([])
  expect(Rail.dots(0, 0)).toEqual([])
  expect(Rail.dots(3, 1)).toEqual([false, true, false])
  expect(Rail.dots(5, 2)).toEqual([false, false, true, false, false])
  // Past five the board (17.5) draws "2 of 7" instead of dots; a card with no
  // place in the list (a route pick) highlights the first.
  expect(Rail.dots(9, 2)).toEqual([])
  expect(Rail.dots(3, -1)).toEqual([true, false, false])
  expect(Rail.dots(4, Rail.questionIndex([], "t7"))).toEqual([true, false, false, false])
})

test("pin: the stored choice, read strictly and written plainly", () => {
  expect(plain(Rail.peekPrefs('{"pinned":true}'))).toEqual({ pinned: true })
  expect(plain(Rail.peekPrefs('{"pinned":false}'))).toEqual({ pinned: false })
  for (const t of ["", "null", "[1]", '"pinned"', '{"pinned":"yes"}', '{"pinned":1}', "garbage", undefined, null, '{"other":true}']) {
    expect(plain(Rail.peekPrefs(t))).toEqual({ pinned: false })
  }
  expect(Rail.peekPrefsText(true)).toBe('{"pinned":true}\n')
  expect(Rail.peekPrefsText(false)).toBe('{"pinned":false}\n')
  expect(Rail.peekPrefsText("yes")).toBe('{"pinned":false}\n')
})

test("pin: the question after the one answered, and where the card stops", () => {
  const inbox = [ask({ id: 9, pane: "t2" }), ask({ id: 8, pane: "t1" }), ask({ id: 5 })]
  expect(Rail.pinNext(inbox, "t1")).toBe("t7")
  expect(Rail.pinNext(inbox, "t7")).toBe("t2")
  expect(Rail.pinNext(inbox, "t2")).toBe("t1")
  expect(Rail.pinNext(inbox, "t9")).toBe("t2")
  expect(Rail.pinNext(inbox, "")).toBe("t2")
  expect(Rail.pinNext([ask()], "t7")).toBe("")
  expect(Rail.pinNext([], "t7")).toBe("")
  expect(Rail.pinNext(null, "t7")).toBe("")
  expect(Rail.pinNext([{ ...ask({ id: 4 }), kind: "route", pane: "" }, ask({ id: 6, pane: "-x" })], "t7")).toBe("")
  expect(plain(Rail.pinStep(false, inbox, "t1"))).toEqual({ act: "close" })
  expect(plain(Rail.pinStep(true, inbox, "t1"))).toEqual({ act: "open", pane: "t7" })
  expect(plain(Rail.pinStep(true, [ask()], "t7"))).toEqual({ act: "empty" })
  expect(plain(Rail.pinStep(true, [], "t7"))).toEqual({ act: "empty" })
  expect(Rail.pinFill("empty", inbox)).toBe("t2")
  expect(Rail.pinFill("ask", inbox)).toBe("")
  expect(Rail.pinFill("empty", [])).toBe("")
  expect(Rail.pinFill("empty", null)).toBe("")
  expect(Rail.pinFill("empty", [{ ...ask({ id: 4 }), kind: "route", pane: "" }])).toBe("")
})

test("pin: a click away yields only for a pinned card that may stay", () => {
  expect(Rail.peekAway({ pinned: false, phase: "ask" })).toBe("close")
  expect(Rail.peekAway({ pinned: true, phase: "" })).toBe("close")
  for (const phase of ["ask", "sending", "sent", "failed", "move", "empty"]) {
    expect(Rail.peekAway({ pinned: true, phase })).toBe("yield")
  }
  expect(Rail.peekAway({ pinned: true, phase: "ask", stopping: true })).toBe("close")
  expect(Rail.peekAway({ pinned: true, phase: "ask", switching: true })).toBe("close")
  expect(Rail.peekAway({})).toBe("close")
  expect(Rail.peekAway(null)).toBe("close")
  expect(Rail.peekAway({ pinned: true, phase: "nonsense" })).toBe("close")
})

test("pin: only a card you opened takes the keys back", () => {
  for (const from of ["", undefined, null]) expect(Rail.peekTakesKeys(from)).toBe(false)
  for (const from of ["click", "notice", "ipc", "keys", " step "]) expect(Rail.peekTakesKeys(from)).toBe(true)
})

test("pin: the item just answered is not a question waiting until reflexd drops it", () => {
  const inbox = [ask({ id: 9, pane: "t2" }), ask({ id: 8, pane: "t1" })]
  expect(plain(Rail.withoutItem(inbox, 9)).map((i) => i.id)).toEqual([8])
  expect(plain(Rail.withoutItem(inbox, -1)).map((i) => i.id)).toEqual([9, 8])
  expect(plain(Rail.withoutItem(inbox, 0)).map((i) => i.id)).toEqual([9, 8])
  expect(plain(Rail.withoutItem(inbox, "x")).map((i) => i.id)).toEqual([9, 8])
  expect(Rail.withoutItem(null, 9)).toEqual([])
  expect(plain(Rail.pinStep(true, Rail.withoutItem(inbox, 9), "t2"))).toEqual({ act: "open", pane: "t1" })
  expect(plain(Rail.pinStep(true, Rail.withoutItem([ask({ id: 9, pane: "t2" })], 9), "t2"))).toEqual({ act: "empty" })
  expect(Rail.pinFill("empty", Rail.withoutItem([ask({ id: 9 })], 9))).toBe("")
})

test("pin: the IPC word is read as text, never as a bool", () => {
  expect(Rail.pinWord("true")).toBe(true)
  expect(Rail.pinWord("false")).toBe(false)
  expect(Rail.pinWord(true)).toBe(true)
  expect(Rail.pinWord(false)).toBe(false)
  for (const w of ["off", "on", "0", "1", "yes", "no", "", " true", "false ", "TRUE", "False", "null", undefined, null, 0, 1, {}, []]) {
    expect(Rail.pinWord(w)).toBe(null)
  }
})

test("pin: several answered items are all held back until the inbox drops them", () => {
  const inbox = [ask({ id: 9, pane: "t2" }), ask({ id: 8, pane: "t1" }), ask({ id: 7, pane: "t3" })]
  let done = Rail.doneAdd([], 9)
  done = Rail.doneAdd(done, 8)
  expect(plain(done)).toEqual([9, 8])
  expect(plain(Rail.withoutItem(inbox, done)).map((i) => i.id)).toEqual([7])
  expect(plain(Rail.pinStep(true, Rail.withoutItem(inbox, done), "t1"))).toEqual({ act: "open", pane: "t3" })
  expect(plain(Rail.doneAdd(done, 9))).toEqual([8, 9])
  expect(plain(Rail.doneAdd([], "1712345678-4242"))).toEqual([])
  expect(plain(Rail.doneAdd([], true))).toEqual([])
  expect(plain(Rail.doneAdd([], -3))).toEqual([])
  expect(plain(Rail.doneAdd(null, undefined))).toEqual([])
  expect(plain(Rail.doneAdd([], "12"))).toEqual([12])
  let many = []
  for (let i = 1; i <= Rail.MAX_DONE + 4; i++) many = Rail.doneAdd(many, i)
  expect(many).toHaveLength(Rail.MAX_DONE)
  expect(many[0]).toBe(5)
  expect(many[many.length - 1]).toBe(Rail.MAX_DONE + 4)
  expect(plain(Rail.doneKeep(done, [ask({ id: 8, pane: "t1" })]))).toEqual([8])
  expect(plain(Rail.doneKeep(done, []))).toEqual([])
  expect(plain(Rail.doneKeep(done, null))).toEqual([])
  expect(plain(Rail.doneDrop(done, 9))).toEqual([8])
  expect(plain(Rail.doneDrop(done, undefined))).toEqual([9, 8])
  expect(plain(Rail.doneDrop(null, 9))).toEqual([])
})

// A request from another machine is keyed by its bus id, which is text: scripts/reflex.sh
// writes "$(date +%s)-$$", as in "1712345678-4242". Qt 6 throws when one is
// assigned to an int property, and the answer never leaves the card.
test("peek: what the card answered is never kept in an int", () => {
  const serviceQml = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
  const ints = [...serviceQml.matchAll(/property int (\w+)/g)].map((m) => m[1])
  expect(ints.length).toBeGreaterThan(0)
  for (const name of ints) expect(serviceQml).not.toContain(name + " = peekShown.itemId")
  expect(serviceQml).not.toMatch(/property int peekDone/)
  expect(serviceQml).not.toContain("peekDone = peekShown.itemId")
  expect(serviceQml).toContain("peekDone = Rail.doneAdd(peekDone, peekShown.itemId)")
  expect(serviceQml).toContain("property var peekDone: []")
})

// A block's own text: everything except the contents of nested braces, so a
// check reads the properties of the items it means and not their children's.
function outerOf(src) {
  let out = ""
  let depth = 0
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === "{") { depth++; out += c; continue }
    if (c === "}") { depth--; out += c; continue }
    if (depth === 0) out += c
  }
  return out
}

// The text between the braces opening at `at`.
function blockAt(src, at) {
  let depth = 0
  for (let i = at; i < src.length; i++) {
    if (src[i] === "{") depth++
    else if (src[i] === "}") {
      depth--
      if (depth === 0) return src.slice(at + 1, i)
    }
  }
  return ""
}

// QML with comments dropped and strings emptied, so braces count the code's
// own and never a brace inside a sentence.
function codeOf(src) {
  let out = ""
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '"') {
      let j = i + 1
      while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1
      out += '""'
      i = j
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++
      out += "\n"
    } else {
      out += c
    }
  }
  return out
}

// A function's body, found by its name, with the comments stripped.
function fnBodyOf(code, name) {
  const at = code.indexOf("function " + name + "(")
  expect(at).toBeGreaterThan(-1)
  return blockAt(code, code.indexOf("{", code.indexOf(")", at)))
}

// The body of each block that opens at the top level of `body`: the direct
// children of an item, each with its own braces' contents.
function childrenOf(body) {
  const out = []
  let depth = 0
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "{") {
      if (depth === 0) out.push(blockAt(body, i))
      depth++
    } else if (body[i] === "}") depth--
  }
  return out
}

// What a Column (or Row) cannot hold on a direct child: Qt refuses the whole
// layout ("Column will not function") when a child anchors to it this way.
const columnAnchor = /anchors\.(fill|top|bottom|verticalCenter|centerIn|baseline)\s*:|anchors\s*\{\s*\}/

// Each direct child's own text (the child's properties, not its children's)
// that anchors to the Column.
function anchoredChildren(body) {
  return childrenOf(body).filter((child) => columnAnchor.test(outerOf(child)))
}

test("peek: keys and labels are checked and clipped, at most nine", () => {
  const many = Array.from({ length: 12 }, (_, i) => opt(String(i + 1), "choice " + i))
  const odd = [opt("0", "zero"), opt("a", "letter"), opt("\u21e5", "Next \u2014 keep these choices"), opt("1", "<b>bold</b>".repeat(30))]
  expect(Rail.peek(stateWith([ask({ options: many })]), "t7").options.map((o) => o.key)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"])
  const v = Rail.peek(stateWith([ask({ options: odd })]), "t7")
  expect(v.options.map((o) => o.key)).toEqual(["\u21e5", "1"])
  expect(v.options[1].label.length).toBe(120)
  // Nine numbered choices and a checkbox list's Next: Next stays.
  const nine = Array.from({ length: 9 }, (_, i) => opt(String(i + 1), "[ ] item " + i)).concat([opt("\u21e5", "Next \u2014 keep these choices")])
  expect(Rail.peek(stateWith([ask({ options: nine })]), "t7").options.map((o) => o.key)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "\u21e5"])
  // Never half an emoji at the cut.
  expect(Rail.clip("ab\u{1F600}cd", 4)).toBe("ab\u2026")
  expect(Rail.clip("abc\u{1F600}", 6)).toBe("abc\u{1F600}")
  // Cut on the card, whole for Question.js; a short label has no full.
  expect(v.options[1].full).toBe("<b>bold</b>".repeat(30))
  expect(v.options[0].full).toBeUndefined()
  expect(Rail.peek(stateWith([ask({ body: "Q\n1. " + "x".repeat(900) + "\n2. y", agent: "p".repeat(200) })]), "t7").head.length).toBe(64)
})

// A route item: reflexd asking where a request should go (daemon/src/main.ts
// posts it with kind "route" and pane ""). It draws no bead; Peek shows it
// keyed by item id and answers it through reflexd with pane "".
const route = (extra) => ({
  id: 44, kind: "route", pane: "", agent: "reflex", title: "Where should this go?",
  body: "send the failing test fix to an agent", options: [opt("1", "pi in herdr"), opt("2", "claude in herdr")], at: 80000, ...extra,
})

test("route: no bead, and Peek keyed by item id answers through reflexd", () => {
  const state = stateWith([ask(), route()])
  // asksOf keeps its pane filter, so the route item never becomes a bead's ask.
  expect(Object.keys(Rail.asksOf(state.inbox))).toEqual(["t7"])
  const beads = Rail.view(state, Rail.order([], state.agents), true).beads
  expect(beads.map((b) => b.pane)).toEqual(["t7"])
  const v = plain(Rail.peekRoute(state, 44))
  expect(v).toEqual({
    pane: "", route: true, itemId: 44, machine: "", kind: "reflex", head: "reflex",
    mark: "working", waitedMs: 120000, question: "send the failing test fix to an agent", via: "reflexd",
    options: [{ key: "1", label: "pi in herdr", keys: null }, { key: "2", label: "claude in herdr", keys: null }],
  })
  // The card's keys are the places: choice reads them as any ask's.
  expect(plain(Rail.choice(v, "2")).label).toBe("claude in herdr")
  expect(Rail.choice(v, "9")).toBe(null)
})

test("route: only a listed route item by id, nothing else", () => {
  const state = stateWith([ask(), route()])
  expect(Rail.peekRoute(state, 5)).toBe(null)
  expect(Rail.peekRoute(state, "44")).toBe(null)
  expect(Rail.peekRoute(state, 0)).toBe(null)
  expect(Rail.peekRoute(state, -1)).toBe(null)
  expect(Rail.peekRoute(state, 4.5)).toBe(null)
  expect(Rail.peekRoute(null, 44)).toBe(null)
  expect(Rail.peekRoute({ agents: [], inbox: [] }, 44)).toBe(null)
  // A route item whose body is empty still opens: the card says nothing over it.
  expect(Rail.peekRoute(stateWith([route({ body: "" })]), 44).question).toBe("")
  // No choices offered: nothing to press, so it says so rather than a menu.
  expect(Rail.peekRoute(stateWith([route({ options: [] })]), 44).via).toBe("")
})

test("a bead's askId is its pane's newest question", () => {
  const s = { now: 1, agents: [agent("t7", "blocked")], inbox: [ask({ id: 9 }), ask({ id: 5 })] }
  expect(Rail.view(s, ["t7"], true, null).beads[0].askId).toBe(9)
})

// Waits (slice 5)

test("fill: placeholders filled as text, never as replace patterns", () => {
  expect(Rail.fill("Sent {key} · {label}", { key: "2", label: "No $& $' $`" })).toBe("Sent 2 · No $& $' $`")
  expect(Rail.fill("{kind} moved on", { kind: null })).toBe(" moved on")
  expect(Rail.fill(undefined, {})).toBe("")
})

// Rail.fill leaves a placeholder it was not given as it is, so a string asked
// for with half its values reaches the user as "Couldn't close t7: {error}".
// Read every Rail.fill call in the plugin and hold it against i18n/en.json:
// each placeholder the string has is passed, and each value passed to a string
// that takes names is one of them (a name nobody reads is a typo on one side or
// the other). A string with no placeholder names nobody, so a value handed to
// one lands nowhere without mistaking a name.
const railDir = new URL("../", import.meta.url)
const catalog = JSON.parse(fs.readFileSync(new URL("i18n/en.json", railDir), "utf8"))

// The source between the parentheses of the call starting at `at` (a "(").
function callArgs(src, at) {
  let depth = 0
  let quote = ""
  for (let i = at; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === "\\") i++
      else if (c === quote) quote = ""
      continue
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue }
    if (c === "(") depth++
    else if (c === ")" && --depth === 0) return src.slice(at + 1, i)
  }
  return ""
}

// A call's arguments, split at the commas that are not inside brackets.
function argsIn(text) {
  const out = []
  let depth = 0
  let quote = ""
  let cur = ""
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      cur += c
      if (c === "\\") cur += text[++i] || ""
      else if (c === quote) quote = ""
      continue
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; cur += c; continue }
    if (c === "(" || c === "[" || c === "{") depth++
    else if (c === ")" || c === "]" || c === "}") depth--
    else if (c === "," && depth === 0) { out.push(cur.trim()); cur = ""; continue }
    cur += c
  }
  if (cur.trim() !== "") out.push(cur.trim())
  return out
}

// The names a values object literally supplies, `{ name: value }` at its top
// level, stepping over quoted text, nested calls and dotted lookups.
function namesIn(obj) {
  const out = []
  let depth = 0
  let quote = ""
  for (let i = 0; i < obj.length; i++) {
    const c = obj[i]
    if (quote) {
      if (c === "\\") i++
      else if (c === quote) quote = ""
      continue
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue }
    if (c === "{" || c === "[" || c === "(") { depth++; continue }
    if (c === "}" || c === "]" || c === ")") { depth--; continue }
    if (depth !== 1) continue
    const m = /^([A-Za-z_$][\w$]*):/.exec(obj.slice(i))
    if (m && !/[\w$.\]]/.test(obj.charAt(i - 1))) {
      out.push(m[1])
      i += m[0].length - 1
    }
  }
  return out
}

test("fill: every Rail.fill call passes what its string asks for", () => {
  const files = fs.readdirSync(railDir).filter((f) => f.endsWith(".qml") || f.endsWith(".js"))
  const seen = []
  const missing = []
  const unused = []
  for (const file of files) {
    const src = fs.readFileSync(new URL(file, railDir), "utf8")
    for (let at = src.indexOf("Rail.fill("); at !== -1; at = src.indexOf("Rail.fill(", at + 1)) {
      const args = argsIn(callArgs(src, at + "Rail.fill".length))
      // strings.t("key"), root.t("key"), w["key"]: anything else (a default
      // written in the code) is Rail.js's own and is not a catalog string.
      const key = (/(?:\.t\(|\[\s*)"([^"]+)"/.exec(args[0] || "") || [])[1]
      if (!key || typeof catalog[key] !== "string") continue
      seen.push(key)
      const given = namesIn(args[1] || "{}")
      const want = [...catalog[key].matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1])
      for (const name of want) if (!given.includes(name)) missing.push(file + " " + key + " {" + name + "}")
      if (want.length > 0) for (const name of given) if (!want.includes(name)) unused.push(file + " " + key + " " + name)
    }
  }
  // A scanner that saw nothing proves nothing: the calls are there.
  expect(seen.length).toBeGreaterThanOrEqual(15)
  for (const key of ["ask.couldNotClose", "tip.clickIn", "peek.sent"]) expect(seen).toContain(key)
  expect(missing).toEqual([])
  expect(unused).toEqual([])
})

test("arrivals: a new wait is fresh once, staying blocked is not, a new span is", () => {
  const s = (...agents) => ({ now: 1, agents, inbox: [] })
  let r = Rail.arrivals(s(agent("t1", "working"), agent("t2", "idle")), {}, false)
  expect(plain(r)).toEqual({ known: {}, fresh: [] })
  r = Rail.arrivals(s(agent("t1", "blocked"), agent("t2", "idle")), r.known, false)
  expect(plain(r)).toEqual({ known: { t1: 0 }, fresh: ["t1"] })
  r = Rail.arrivals(s(agent("t1", "blocked", { seq: 9 }), agent("t2", "blocked")), r.known, false)
  expect(plain(r)).toEqual({ known: { t1: 0, t2: 0 }, fresh: ["t2"] })
  r = Rail.arrivals(s(agent("t1", "working"), agent("t2", "blocked")), r.known, false)
  expect(plain(r)).toEqual({ known: { t2: 0 }, fresh: [] })
  r = Rail.arrivals(s(agent("t1", "blocked"), agent("t2", "blocked")), r.known, false)
  expect(plain(r.fresh)).toEqual(["t1"])
  // Gone and back blocked: a new wait.
  r = Rail.arrivals(s(agent("t2", "blocked")), r.known, false)
  expect(plain(r)).toEqual({ known: { t2: 0 }, fresh: [] })
  expect(plain(Rail.arrivals(s(agent("t1", "blocked"), agent("t2", "blocked")), r.known, false).fresh)).toEqual(["t1"])
})

test("arrivals: its question arriving is the same wait; a new question is a new one", () => {
  const s = (items) => ({ now: 1, agents: [agent("t7", "blocked")], inbox: items })
  let r = Rail.arrivals(s([]), {}, false)
  expect(plain(r)).toEqual({ known: { t7: 0 }, fresh: ["t7"] })
  r = Rail.arrivals(s([ask({ id: 5 })]), r.known, false)
  expect(plain(r)).toEqual({ known: { t7: 5 }, fresh: [] })
  r = Rail.arrivals(s([ask({ id: 5 })]), r.known, false)
  expect(plain(r.fresh)).toEqual([])
  // reflexd drops the item a moment before the agent leaves blocked: still known.
  r = Rail.arrivals(s([]), r.known, false)
  expect(plain(r)).toEqual({ known: { t7: 5 }, fresh: [] })
  r = Rail.arrivals(s([ask({ id: 8 }), ask({ id: 5 })]), r.known, false)
  expect(plain(r)).toEqual({ known: { t7: 8 }, fresh: ["t7"] })
  // A reconnect renumbers: quiet takes the new id without a word.
  r = Rail.arrivals(s([ask({ id: 2 })]), r.known, true)
  expect(plain(r)).toEqual({ known: { t7: 2 }, fresh: [] })
  expect(plain(Rail.arrivals(s([ask({ id: 2 })]), r.known, false).fresh)).toEqual([])
})

test("arrivals: the first listing after the link comes up is quiet", () => {
  const live = { now: 1, agents: [agent("t1", "blocked"), agent("vps/t3", "blocked"), agent("t2", "working")], inbox: [] }
  const r = Rail.arrivals(live, {}, true)
  expect(plain(r)).toEqual({ known: { t1: 0, "vps/t3": 0 }, fresh: [] })
  expect(plain(Rail.arrivals(live, r.known, false).fresh)).toEqual([])
  expect(plain(Rail.arrivals(null, { t1: 0 }, false))).toEqual({ known: {}, fresh: [] })
  const odd = { agents: [{ pane: "$(id)", status: "blocked" }, null, agent("t4", "blocked"), agent("t4", "blocked"), agent("hasOwnProperty", "blocked")] }
  expect(plain(Rail.arrivals(odd, { hasOwnProperty: 3 }, false))).toEqual({ known: { t4: 0, hasOwnProperty: 3 }, fresh: ["t4"] })
})

// Asks.swift shouldSurface (a348ebd, 01bd5b6): a question on the pane whose
// terminal has the keys is announced; Codex asks while it works; a question
// renumbered within 10 s is not news; a queued Codex question always is.
const queued = (extra) => ask({
  body: "Codex has a question for you.",
  options: [{ key: "r", label: "Review question", action: { type: "press", pane: "t3", key: "shift-left", expectedQuestion: "Codex has a question for you." } }],
  ...extra,
})

test("arrivals: a question on the pane whose terminal has the keys is announced", () => {
  const live = { now: 1, agents: [agent("t1", "blocked"), agent("t2", "blocked")], inbox: [ask({ id: 5, pane: "t1" })] }
  expect(plain(Rail.arrivals(live, {}, false, {}, 50000))).toEqual({ known: { t1: 5, t2: 0 }, fresh: ["t1", "t2"] })
  // Known, then: no second notice for the same question.
  expect(plain(Rail.arrivals(live, { t1: 5, t2: 0 }, false, {}, 50000).fresh)).toEqual([])
})

test("arrivals: a question renumbered within 10 s is not news; one after a pause is", () => {
  const s = (id) => ({ now: 1, agents: [agent("t7", "blocked")], inbox: [ask({ id })] })
  let asked = Rail.askedAfter(s(5).inbox, {}, 1000)
  expect(plain(asked)).toEqual({ t7: 1000 })
  // Typing in its free-text row renumbers it: the same wait, not announced.
  let r = Rail.arrivals(s(6), { t7: 5 }, false, asked, 3000)
  expect(plain(r)).toEqual({ known: { t7: 6 }, fresh: [] })
  asked = Rail.askedAfter(s(6).inbox, asked, 3000)
  expect(plain(asked)).toEqual({ t7: 3000 })
  r = Rail.arrivals(s(7), r.known, false, asked, 15001)
  expect(plain(r.fresh)).toEqual(["t7"])
  // Entries older than 60 s go.
  expect(plain(Rail.askedAfter([], { t7: 1000, t9: 30000 }, 62000))).toEqual({ t9: 30000 })
  expect(plain(Rail.askedAfter(null, null, 1))).toEqual({})
})

test("arrivals: an agent that asks while it works waits like a blocked one (Codex)", () => {
  const codex = agent("t3", "working", { kind: "codex" })
  let r = Rail.arrivals({ agents: [codex], inbox: [] }, {}, false, {}, 50000)
  expect(plain(r)).toEqual({ known: {}, fresh: [] })
  r = Rail.arrivals({ agents: [codex], inbox: [ask({ id: 9, pane: "t3" })] }, r.known, false, {}, 50000)
  expect(plain(r)).toEqual({ known: { t3: 9 }, fresh: ["t3"] })
  // An ask with no choices is no question.
  expect(plain(Rail.arrivals({ agents: [codex], inbox: [{ id: 10, kind: "ask", pane: "t3", options: [] }] }, {}, false, {}, 50000))).toEqual({ known: {}, fresh: [] })
})

test("arrivals: a queued Codex question is news at once, even on the first listing", () => {
  expect(Rail.isQueuedCodexQuestion(queued())).toBe(true)
  expect(Rail.isQueuedCodexQuestion(ask())).toBe(false)
  expect(Rail.isQueuedCodexQuestion(queued({ options: [opt("r", "Review question")] }))).toBe(false)
  expect(Rail.isQueuedCodexQuestion(null)).toBe(false)
  const codex = agent("t3", "working", { kind: "codex" })
  const s = { agents: [codex], inbox: [queued({ id: 11, pane: "t3" })] }
  // A shell restarted mid-turn still announces it; an ordinary question then is quiet.
  expect(plain(Rail.arrivals(s, {}, true, {}, 50000))).toEqual({ known: { t3: 11 }, fresh: ["t3"] })
  expect(plain(Rail.arrivals({ agents: [codex], inbox: [ask({ id: 11, pane: "t3" })] }, {}, true, {}, 50000).fresh)).toEqual([])
  // The 10 s rule does not hold it back.
  expect(plain(Rail.arrivals(s, {}, false, { t3: 49000 }, 50000).fresh)).toEqual(["t3"])
  // Review opens the real menu: the queue clears its pane's time, so the menu is announced on its own.
  expect(plain(Rail.askedAfter(s.inbox, { t3: 49000 }, 50000))).toEqual({})
  const menu = { agents: [codex], inbox: [ask({ id: 12, pane: "t3" })] }
  expect(plain(Rail.arrivals(menu, { t3: 11 }, false, {}, 50500).fresh)).toEqual(["t3"])
})

test("arrivals: Codex folder trust prompt surfaces immediately even on unknown status or quiet listing", () => {
  const folderAsk = (over = {}) => ({
    id: 21,
    kind: "ask",
    pane: "t3",
    body: "Trust this folder?\n/mnt/hdd2/projects/reflex\nOnly trust folders you own.",
    options: [opt("1", "Trust and continue"), opt("2", "Back to Agent Command Center")],
    ...over
  })
  expect(Rail.isCodexFolderAccess(folderAsk())).toBe(true)
  expect(Rail.isCodexFolderAccess(ask())).toBe(false)
  expect(Rail.isCodexFolderAccess(folderAsk({ body: "Trust this folder?\nrelative" }))).toBe(false)
  const codex = agent("t3", "unknown", { kind: "codex" })
  const s = { agents: [codex], inbox: [folderAsk()] }
  expect(plain(Rail.arrivals(s, {}, true, {}, 50000))).toEqual({ known: { t3: 21 }, fresh: ["t3"] })
  expect(plain(Rail.arrivals(s, {}, false, { t3: 49000 }, 50000).fresh)).toEqual(["t3"])
})
// Route items are announced like a wait, one per item id (Rail.notice), since
// they have no pane for Rail.arrivals to find.
test("routeArrivals: one notice per route item, quiet on the first listing", () => {
  const r1 = (id) => ({ id, kind: "route", pane: "", agent: "reflex", title: "Where should this go?", body: "x", options: [] })
  let r = Rail.routeArrivals([r1(7)], {}, true)
  expect(plain(r)).toEqual({ known: { 7: true }, fresh: [] })
  r = Rail.routeArrivals([r1(7)], r.known, false)
  expect(plain(r)).toEqual({ known: { 7: true }, fresh: [] })
  // A new one is fresh, once; the newest first as reflexd lists them.
  r = Rail.routeArrivals([r1(9), r1(7)], r.known, false)
  expect(plain(r)).toEqual({ known: { 9: true, 7: true }, fresh: [9] })
  expect(plain(Rail.routeArrivals([r1(9), r1(7)], r.known, false).fresh)).toEqual([])
  // Answered or dismissed: gone from the listing, and gone from known.
  expect(plain(Rail.routeArrivals([r1(7)], r.known, false))).toEqual({ known: { 7: true }, fresh: [] })
  // Anything that is not a route item with a positive id is ignored.
  const junk = [{ id: 1, kind: "ask", pane: "t7", options: [] }, { id: 2, kind: "route", pane: "" }, { id: "3", kind: "route", pane: "" }, { id: 0, kind: "route", pane: "" }, null, { kind: "route" }]
  expect(plain(Rail.routeArrivals(junk, {}, false))).toEqual({ known: { 2: true }, fresh: [2] })
  expect(plain(Rail.routeArrivals(null, {}, false))).toEqual({ known: {}, fresh: [] })
})

test("routeNotice: the question over the request, its id for the action", () => {
  const n = plain(Rail.routeNotice({ id: 44, kind: "route", body: "fix the test\nplease", agent: "reflex" }, { route: "Where should this go?" }))
  expect(n).toEqual({ pane: "", item: 44, title: "Where should this go?", body: "fix the test please" })
  // Never an option of omarchy-notification-send: a body starting with - is
  // guarded the way agent text is.
  expect(Rail.routeNotice({ id: 44, kind: "route", body: "--image=/etc/passwd" }).body).toBe("\u2060--image=/etc/passwd")
  expect(Rail.routeNotice({ id: 44, kind: "route", body: "x".repeat(500) }).body.length).toBe(300)
  expect(Rail.routeNotice({ id: 44, kind: "ask", body: "x" })).toBe(null)
  expect(Rail.routeNotice({ id: "44", kind: "route", body: "x" })).toBe(null)
  expect(Rail.routeNotice(null)).toBe(null)
})

// Seen (Client.seen, Client.swift:939)

test("readsOf: a pane's own items, never route picks, once each", () => {
  const inbox = [
    { id: 41, kind: "ask", pane: "t7" },
    { id: 42, kind: "reply", pane: "t7" },
    { id: 43, kind: "route", pane: "t7" },
    { id: 44, kind: "note", pane: "t1" },
    { id: 45, kind: "note", pane: "vps/t7" },
    { id: "46", kind: "note", pane: "t7" },
    null,
  ]
  expect(Rail.readsOf(inbox, "t7", null)).toEqual([41, 42])
  expect(Rail.readsOf(inbox, "vps/t7", null)).toEqual([45])
  // A dismissal already in flight is not posted again.
  expect(Rail.readsOf(inbox, "t7", { 41: true })).toEqual([42])
  for (const bad of ["", "../t7", "$(id)", null]) expect(Rail.readsOf(inbox, bad, null)).toEqual([])
  expect(Rail.readsOf(null, "t7", null)).toEqual([])
  expect(Rail.clears({ id: 43, kind: "route", pane: "t7" }, "t7")).toBe(false)
  expect(Rail.clears({ id: 42, kind: "reply", pane: "vps/t7" }, "t7")).toBe(false)
})

test("readsOf: a question still waiting for its answer stays when its terminal has the keys (Asks.swift clearsOnFocus)", () => {
  const inbox = [ask({ id: 50, pane: "t7" }), { id: 51, kind: "ready", pane: "t7" }, { id: 52, kind: "ask", pane: "t7", options: [] }]
  expect(Rail.readsOf(inbox, "t7", null)).toEqual([51, 52])
  expect(Rail.clears(ask({ id: 50, pane: "t7" }), "t7")).toBe(false)
  expect(Rail.isActionableAsk(ask())).toBe(true)
  expect(Rail.isActionableAsk({ kind: "ask", options: [] })).toBe(false)
  expect(Rail.isActionableAsk({ kind: "note", options: [opt("1", "Yes")] })).toBe(false)
  expect(Rail.isActionableAsk(null)).toBe(false)
})

test("pendingOf: what a state still lists is in flight, what it dropped is done", () => {
  const inbox = [{ id: 42, kind: "reply", pane: "t7" }, { id: 44, kind: "note", pane: "t1" }]
  expect(plain(Rail.pendingOf(inbox, { 41: true, 42: true }))).toEqual({ 42: true })
  expect(plain(Rail.pendingOf(null, { 41: true }))).toEqual({})
  expect(plain(Rail.pendingOf(inbox, null))).toEqual({})
})

test("notice: who waits, where, and the question", () => {
  const words = { waiting: "{kind} is waiting", noQuestion: "Waiting for your answer" }
  expect(plain(Rail.notice(stateWith([ask()]), "t7", words)))
    .toEqual({ pane: "t7", title: "pi is waiting · herdr", body: "Do you want to proceed?" })
  const vps = stateWith([ask({ pane: "vps/t7" })], [agent("vps/t7", "blocked", { kind: "claude" })])
  expect(Rail.notice(vps, "vps/t7", words).title).toBe("claude is waiting · herdr · vps")
  const profiled = stateWith([ask({ pane: "t8" })], [agent("t8", "blocked", { kind: "claude", profile: "work-staging" })])
  expect(Rail.notice(profiled, "t8", words).title).toBe("claude[work-staging] is waiting · herdr")
  expect(Rail.notice(stateWith([]), "t7", words).body).toBe("Waiting for your answer")
  expect(Rail.notice(stateWith([ask({ body: piBody, options: [] })]), "t7", words).body).toBe("Allow edit to daemon/src/main.ts?")
  expect(Rail.notice(stateWith([]), "$(id)", words)).toBe(null)
  expect(Rail.notice(null, "t7", words)).toBe(null)
})

test("notice: agent text stays one plain argument", () => {
  const words = { waiting: "{kind} is waiting" }
  const s = stateWith([ask({ body: "--image=/etc/passwd\n❯ 1. Yes\n  2. No" })], [agent("t7", "blocked", { kind: "--exec\nrm", cwd: "/x/$&<b>dir" })])
  const n = Rail.notice(s, "t7", words)
  expect(n.title).toBe("\u2060--exec rm is waiting · $&<b>dir")
  expect(n.body).toBe("\u2060--image=/etc/passwd")
  const long = Rail.notice(stateWith([ask({ body: "Q".repeat(900) + "\n❯ 1. Yes\n  2. No" })], [agent("t7", "blocked", { kind: "k".repeat(90) })]), "t7", words)
  expect(long.body.length).toBe(300)
  expect(long.title.startsWith("k".repeat(23) + "\u2026 is waiting")).toBe(true)
})

// Finished, posted, and notes (board 10)

// A ready item as reflexd posts one (core.ts:339): the screen's last lines, a
// rule and the agent's status line among them.
const readyItem = (extra) => ({
  id: 12, kind: "ready", pane: "t7", agent: "pi · herdr", title: "finished",
  body: rule + "\n Fixed the ring clip. Want me to re-export board 3?\n $0.000 (sub) 0.0%/1.0M", at: 5, ...extra,
})
const noteItem = { id: 13, kind: "note", pane: "", agent: "reflex", title: "could not route", body: "TypeSafe did not answer in 15 s; your request waits in the Ask bar (ctrl+z).", at: 6 }
const feedPost = (id, extra) => ({ id, kind: "review", title: "Restore plan", body: "3 plugins, a doctor run", authorPane: "vps/t3", authorKind: "hermes", status: "open", ...extra })

test("itemArrivals: finished sessions and notes are news once, never asks or route picks", () => {
  const s = (items) => ({ now: 1, agents: [agent("t7", "done")], inbox: items })
  const reply = { id: 14, kind: "reply", pane: "t9", agent: "hermes · jev", title: "reply", body: "restore plan is ready", at: 7 }
  let r = Rail.itemArrivals(s([]), {}, false)
  expect(plain(r)).toEqual({ known: {}, fresh: [] })
  r = Rail.itemArrivals(s([readyItem(), noteItem, reply, { id: 15, kind: "ask", pane: "t7", options: [] }, { id: 16, kind: "route", pane: "", options: [] }]), r.known, false)
  expect(r.fresh.map((i) => i.id)).toEqual([12, 13, 14])
  expect(plain(r.known)).toEqual({ 12: true, 13: true, 14: true })
  // The same items in the next state say nothing again; a new id is news.
  expect(plain(Rail.itemArrivals(s([readyItem(), noteItem, reply]), r.known, false)))
    .toEqual({ known: { 12: true, 13: true, 14: true }, fresh: [] })
  const next = Rail.itemArrivals(s([readyItem({ id: 17 }), readyItem(), noteItem]), r.known, false)
  expect(next.fresh.map((i) => i.id)).toEqual([17])
  expect(plain(next.known)).toEqual({ 12: true, 13: true, 17: true })
  // An item with no numeric id, or junk, never reaches a notification.
  expect(plain(Rail.itemArrivals({ inbox: [{ id: "12", kind: "ready" }, null, { kind: "ready" }] }, {}, false)))
    .toEqual({ known: {}, fresh: [] })
  expect(plain(Rail.itemArrivals(null, null, false))).toEqual({ known: {}, fresh: [] })
})

test("itemArrivals: the first listing after the link comes up is quiet, and so is the front pane", () => {
  const s = (items) => ({ now: 1, agents: [agent("t7", "done")], inbox: items })
  let r = Rail.itemArrivals(s([readyItem(), noteItem]), {}, true)
  expect(plain(r)).toEqual({ known: { 12: true, 13: true }, fresh: [] })
  // Known, not fresh: nothing is announced late when the link is up again.
  expect(plain(Rail.itemArrivals(s([readyItem(), noteItem]), r.known, false).fresh)).toEqual([])
  // The pane whose terminal has the keys is reading it as it lands.
  r = Rail.itemArrivals(s([readyItem(), noteItem]), {}, false, "t7")
  expect(r.fresh.map((i) => i.id)).toEqual([13])
  // Another pane's item there is news; no focused pane leaves it as it was.
  expect(Rail.itemArrivals(s([readyItem({ pane: "t9" }), noteItem]), {}, false, "t7").fresh.map((i) => i.id)).toEqual([12, 13])
  expect(Rail.itemArrivals(s([readyItem()]), {}, false, "").fresh.map((i) => i.id)).toEqual([12])
  // Quiet is one-shot and its own gate, not the wait path's "no agent yet":
  // a state that lists no agent at all still has news in it (reflexd's
  // "failed: " note is a failed start, which means exactly that), so the
  // state after the quiet one is heard.
  const alone = (items) => ({ now: 1, agents: [], inbox: items })
  const q = Rail.itemArrivals(alone([noteItem]), {}, true)
  expect(plain(q)).toEqual({ known: { 13: true }, fresh: [] })
  const failed = { id: 21, kind: "note", pane: "", agent: "reflex", title: "failed: Start pi in api", body: "no such profile", at: 9 }
  expect(Rail.itemArrivals(alone([noteItem, failed]), q.known, false).fresh.map((i) => i.id)).toEqual([21])
  expect(Rail.itemNotice(alone([failed]), failed, { note: "{agent} · {title}" }).title).toBe("reflex · failed: Start pi in api")
})

test("postArrivals: an open For You post is news once, its author's terminal is not", () => {
  let r = Rail.postArrivals([feedPost("f_a_0001")], {}, false)
  expect(r.fresh.map((p) => p.id)).toEqual(["f_a_0001"])
  expect(plain(r.known)).toEqual({ f_a_0001: true })
  expect(plain(Rail.postArrivals([feedPost("f_a_0001")], r.known, false)))
    .toEqual({ known: { f_a_0001: true }, fresh: [] })
  // A post by the pane with the keys is a session you are reading.
  r = Rail.postArrivals([feedPost("f_a_0001"), feedPost("f_a_0002", { authorPane: "t7" })], {}, false, "t7")
  expect(r.fresh.map((p) => p.id)).toEqual(["f_a_0001"])
  expect(plain(r.known)).toEqual({ f_a_0001: true, f_a_0002: true })
  // The first fetch after the link came up lists what was already there.
  expect(plain(Rail.postArrivals([feedPost("f_a_0003")], {}, true)))
    .toEqual({ known: { f_a_0003: true }, fresh: [] })
  // An id known before stays known once the post scrolls out of the window, so
  // it is never news twice; a resolved post is not news at all.
  const scrolled = Rail.postArrivals([feedPost("f_a_0005")], { f_a_0004: true }, false)
  expect(scrolled.fresh.map((p) => p.id)).toEqual(["f_a_0005"])
  expect(plain(scrolled.known)).toEqual({ f_a_0004: true, f_a_0005: true })
  expect(plain(Rail.postArrivals([feedPost("f_a_0006", { status: "resolved" })], {}, false)))
    .toEqual({ known: {}, fresh: [] })
  // Junk ids never reach a notification.
  expect(plain(Rail.postArrivals([{ id: 7 }, { id: "" }, null, { id: "x".repeat(65) }], {}, false)))
    .toEqual({ known: {}, fresh: [] })
  expect(plain(Rail.postArrivals(null, null, false))).toEqual({ known: {}, fresh: [] })
})

test("itemNotice: finished, with its folder and Open terminal; a note without buttons", () => {
  const words = { finished: "{kind} finished", note: "{agent} · {title}", openTerminal: "Open terminal" }
  const s = { now: 1, agents: [agent("t7", "done", { cwd: "/mnt/hdd2/projects/reflex" })], inbox: [] }
  expect(plain(Rail.itemNotice(s, readyItem(), words))).toEqual({
    kind: "finished", pane: "t7",
    title: "pi finished · reflex",
    body: "Fixed the ring clip. Want me to re-export board 3? $0.000 (sub) 0.0%/1.0M",
    actions: [{ label: "Open terminal", ipc: "open" }],
  })
  // Gone from this state: reflexd's own label still names the kind and folder.
  expect(Rail.itemNotice(s, readyItem({ pane: "vps/t9" }), words).title).toBe("pi finished · herdr")
  // A pane that is not one: no button, and no --with for the argv.
  expect(plain(Rail.itemNotice(s, readyItem({ pane: "-x" }), words))).toMatchObject({ pane: "", actions: [] })
  // A note: reflex's own words over its body, no buttons (board 10).
  expect(plain(Rail.itemNotice(s, noteItem, words))).toEqual({
    kind: "note", pane: "", title: "reflex · could not route",
    body: "TypeSafe did not answer in 15 s; your request waits in the Ask bar (ctrl+z).",
    actions: [],
  })
  // A note another agent left keeps its own name.
  expect(Rail.itemNotice(s, { ...noteItem, pane: "vps/t7", agent: "claude · reflex", title: "failed: Start pi in api" }, words).title)
    .toBe("claude · reflex · failed: Start pi in api")
  // An ask is a wait and a route pick the Ask bar's: neither is news here.
  expect(Rail.itemNotice(s, { id: 15, kind: "ask", pane: "t7" }, words)).toBe(null)
  expect(Rail.itemNotice(s, { kind: "ready", pane: "t7" }, words)).toBe(null)
  // A profiled finished agent includes its profile in the notification title.
  const sp = { now: 1, agents: [agent("t8", "done", { kind: "claude", profile: "tom", cwd: "/mnt/hdd2/projects/reflex" })], inbox: [] }
  expect(Rail.itemNotice(sp, readyItem({ id: 17, pane: "t8" }), words).title).toBe("claude[tom] finished · reflex")
  // A catalog that ships no words still reads.
  expect(Rail.itemNotice(s, readyItem({ id: 16 }), {}).title).toBe("pi finished · reflex")
})

test("itemNotice: agent text stays one plain argument", () => {
  const words = { finished: "{kind} finished" }
  const s = { now: 1, agents: [agent("t7", "done", { kind: "--exec\nrm", cwd: "/x/$&<b>dir" })], inbox: [] }
  const n = Rail.itemNotice(s, readyItem({ body: "--image=/etc/passwd\n\tsecond line\n" + rule + "\nDone." }), words)
  expect(n.title).toBe("\u2060--exec rm finished · $&<b>dir")
  expect(n.body).toBe("\u2060--image=/etc/passwd second line Done.")
  const long = Rail.itemNotice(s, readyItem({ body: "x".repeat(900) }), words)
  expect(long.body.length).toBe(300)
})

test("postNotice: posted · For You, its own words, Open and Inbox", () => {
  const words = { posted: "{agent} posted · For You", open: "Open", inbox: "Inbox" }
  expect(plain(Rail.postNotice(feedPost("f_a_0002"), words))).toEqual({
    kind: "post", pane: "",
    title: "hermes posted · For You",
    body: "3 plugins, a doctor run",
    actions: [{ label: "Open", ipc: "web" }, { label: "Inbox", ipc: "inbox" }],
  })
  // No body: its title. No kind: the agent word. Markup stays text.
  expect(plain(Rail.postNotice({ id: "f_a_0003", title: "Review", body: "" }, words)))
    .toMatchObject({ title: "agent posted · For You", body: "Review" })
  expect(Rail.postNotice({ id: "f_a_0004", authorKind: "<b>hermes</b>", body: "hi" }, words).title)
    .toBe("<b>hermes</b> posted · For You")
  expect(Rail.postNotice({ id: "f_a_0005", body: "y".repeat(900) }, words).body.length).toBe(300)
  for (const bad of [null, undefined, { id: "" }, { id: 7 }, "post"]) expect(Rail.postNotice(bad, words)).toBe(null)
})

test("gate: verdict badges, the Shadow prefix, and their colours", () => {
  expect(["approve", "defer", "reject_hard", "ask", "nonsense", undefined].map((v) => Rail.gateBadge({ verdict: v })))
    .toEqual(["Approved", "Deferred", "Blocked", "Escalated", "Escalated", "Escalated"])
  expect(Rail.gateBadge({ verdict: "approve", shadow: true })).toBe("Shadow \u00b7 Approved")
  expect(Rail.gateBadge({ verdict: "ask", rawVerdict: "approve", shadow: true })).toBe("Shadow \u00b7 Approved")
  expect(Rail.gateBadge(null)).toBe("")
  expect(["approve", "defer", "reject_hard", "ask"].map((v) => Rail.gateColour({ verdict: v })))
    .toEqual(["#40D187", "#9E7AFF", "#FFB021", "#9A9A9A"])
  expect(Rail.gateColour({ verdict: "x" })).toBe("#9A9A9A")
  expect(Rail.gateColour(null)).toBe("")
  expect(Rail.gateModeName("intent")).toBe("Intent-aligned")
  expect(Rail.gateModeName("harmless")).toBe("Harmless")
  expect(Rail.gateModeName("")).toBe("Off")
})

test("gate: the verdict line in the board's words", () => {
  expect(Rail.gateLine({ verdict: "defer" })).toBe("Deferred by Permission Guard: runs once the turn settles, then asks.")
  expect(Rail.gateLine({ verdict: "defer", reason: "runs once the turn settles, then asks" }))
    .toBe("Deferred by Permission Guard: runs once the turn settles, then asks.")
  expect(Rail.gateLine({ verdict: "approve", shadow: true, reason: "read-only command" }))
    .toBe("Shadow \u00b7 would approve: read-only command. Nothing was answered.")
  expect(Rail.gateLine({ verdict: "ask", rawVerdict: "reject_hard", reason: "drops a database table" }))
    .toBe("Permission Guard blocked: drops a database table.")
  expect(Rail.gateLine({ verdict: "approve", command: "ls -la" })).toBe("Permission Guard approved: ls -la.")
  expect(Rail.gateLine({ verdict: "ask" })).toBe("Permission Guard escalated: a question only you can answer.")
  expect(Rail.gateLine({ verdict: "approve", reason: "ls\n  -la" })).toBe("Permission Guard approved: ls -la.")
  expect(Rail.gateLine({ verdict: "defer" }, { defer: "Deferred by Permission Guard", "tail.defer": "asks later." }))
    .toBe("Deferred by Permission Guard: asks later.")
  expect(Rail.gateLine(null)).toBe("")
})

test("gate: hook chips say Hook or TUI for codex, and list the Mac's harnesses", () => {
  expect(plain(Rail.gateHooks({ agy: false, claude: true, pi: true, opencode: false, codex: "tui" }))).toEqual([
    { kind: "claude", installed: true, note: "" },
    { kind: "pi", installed: true, note: "" },
    { kind: "opencode", installed: false, note: "" },
    { kind: "agy", installed: false, note: "" },
    { kind: "codex", installed: false, note: "TUI" }
  ])
  expect(plain(Rail.gateHooks({ codex: "hook" })).pop()).toEqual({ kind: "codex", installed: true, note: "Hook" })
  expect(Rail.gateHooks(null).length).toBe(5)
  expect(plain(Rail.gateHooks({ claude: "yes", pi: 1 })).filter((r) => r.installed)).toEqual([])
  expect(Rail.gateHarness("codex")).toBe(true)
  for (const bad of ["", "claude; rm -rf ~", "Claude", "pi-fabric", null, 7]) expect(Rail.gateHarness(bad)).toBe(false)
})

test("gate: a chip's PATH check asks the harness's own name, profile or not", () => {
  expect(Rail.gateKinds()).toEqual(["claude", "pi", "opencode", "agy", "codex"])
  expect(Rail.gateKinds()).not.toBe(Rail.gateKinds())
  expect(["claude[tom]", "pi"].map((h) => Rail.gateOnPath(["claude[tom]", "pi"], h))).toEqual([true, true])
  expect(Rail.gateOnPath(["claude[tom]"], "claude")).toBe(true)
  expect(Rail.gateOnPath(["codex"], "codex")).toBe(true)
  expect(Rail.gateOnPath(["claude[tom]", "pi"], "codex")).toBe(false)
  expect(Rail.gateOnPath([], "claude")).toBe(false)
  expect(Rail.gateOnPath(null, "claude")).toBe(false)
  expect(Rail.gateOnPath("claude", "claude")).toBe(false)
  expect(Rail.gateOnPath(["claude-code"], "claude")).toBe(false)
  expect(Rail.gateOnPath(["pi-fabric"], "pi")).toBe(false)
  expect(Rail.gateOnPath(["pi[fabric]"], "pi-fabric")).toBe(false)
  expect(Rail.gateOnPath(["claude"], "")).toBe(false)
  expect(Rail.gateOnPath(["claude"], null)).toBe(false)
  expect(Rail.gateOnPath(["claude"], 7)).toBe(false)
})

test("gate: `reflex gate status --json` is read only when it is the object", () => {
  expect(plain(Rail.parseGateStatus('{"codex":"hook"}'))).toEqual({ codex: "hook" })
  expect(Rail.parseGateStatus(" ")).toBe(null)
  expect(Rail.parseGateStatus("not json")).toBe(null)
  expect(Rail.parseGateStatus("[1]")).toBe(null)
  expect(Rail.parseGateStatus('{"a":1}'.repeat(1000))).toBe(null)
  expect(Rail.parseGateStatus(42)).toBe(null)
  expect(Rail.parseGateStatus(null)).toBe(null)
})

test("gate: parseGate and gateConfigBody read Overnight Mode knobs cleanly", () => {
  expect(plain(Rail.parseGate(""))).toEqual({ mode: "off", away: "auto", awayIdleSec: 600, undoMs: 0, shadow: false })
  const env = Rail.parseGate("# c\nREFLEX_GATE_MODE=harmless\nREFLEX_GATE_AWAY=on\nREFLEX_GATE_AWAY_IDLE_SEC=120\nREFLEX_UNDO_MS=2000\nREFLEX_GATE_SHADOW=1\n")
  expect(plain(env)).toEqual({ mode: "harmless", away: "on", awayIdleSec: 120, undoMs: 2000, shadow: true })
  expect(Rail.parseGate("REFLEX_GATE_MODE=nonsense\nREFLEX_GATE_AWAY=maybe\n")).toEqual({ mode: "off", away: "auto", awayIdleSec: 600, undoMs: 0, shadow: false })
  // reflexd keeps awayIdleSec at 30 or more and undoMs at 10000 or less.
  expect(plain(Rail.gateConfigBody(env, 125)))
    .toEqual({ mode: "harmless", away: "on", awayIdleSec: 120, undoMs: 2000, shadow: true, idleSec: 125 })
  expect(plain(Rail.gateConfigBody({ mode: "intent", awayIdleSec: 1, undoMs: 99999, shadow: 1 }, -4)))
    .toEqual({ mode: "intent", away: "auto", awayIdleSec: 600, undoMs: 0, shadow: false, idleSec: 0 })
  // An idle time it could not read is 0: an unknown idle never reads as away.
  expect(Rail.gateConfigBody(null, null).idleSec).toBe(0)
  expect(Rail.gateConfigBody(null, 1e9).idleSec).toBe(86400)
})

test("gate: the knobs another surface changed, in reflexd.env's own keys", () => {
  const env = plain(Rail.parseGate(""))
  expect(Rail.gateAdopt(env, { mode: "off", away: "auto", awayIdleSec: 600, undoMs: 0, shadow: false })).toEqual([])
  expect(Rail.gateAdopt(env, null)).toEqual([])
  expect(Rail.gateAdopt(null, {})).toEqual([])
  expect(Rail.gateAdopt(env, { mode: "intent", away: "off", awayIdleSec: 120, undoMs: 500, shadow: true })).toEqual([
    { key: "mode", value: "intent" },
    { key: "away", value: "off" },
    { key: "away-idle", value: "120" },
    { key: "undo", value: "500" },
    { key: "shadow", value: "on" }
  ])
  expect(Rail.gateAdopt(plain(Rail.parseGate("REFLEX_GATE_MODE=harmless\nREFLEX_GATE_SHADOW=1\n")), { mode: "off", shadow: false }))
    .toEqual([{ key: "mode", value: "off" }, { key: "shadow", value: "off" }])
  expect(Rail.gateAdopt(env, { mode: "nonsense", away: "sometimes", awayIdleSec: 5, undoMs: 99999, shadow: "yes" })).toEqual([])
  expect(Rail.gateAdopt(env, { awayIdleSec: 100000 })).toEqual([])
  expect(Rail.gateAdopt(env, ["mode"])).toEqual([])
})

test("gate: an event is clipped, and the newest is the one Peek shows", () => {
  const log = {
    events: [
      { id: "e2", at: 1700000000000, verdict: "ask", rawVerdict: "approve", shadow: true, command: "ls " + "x".repeat(600), reason: "", harness: "claude", profile: "tom", source: "hook", pane: "t7", cwd: "/mnt/hdd2/projects/reflex", session: "s1", away: false },
      { id: "e1", at: 1, verdict: "defer" }
    ]
  }
  const e = plain(Rail.gateLatest(log))
  expect(e.verdict).toBe("approve")
  expect(e.rawVerdict).toBe("approve")
  expect(e.shadow).toBe(true)
  expect(e.harness).toBe("claude")
  expect(e.profile).toBe("tom")
  expect(e.source).toBe("hook")
  expect(e.command.length).toBe(400)
  expect(plain(Rail.gateLatest(log)).verdict).toBe("approve")
  expect(plain(Rail.gateEvent({ verdict: "defer" })).rawVerdict).toBe("defer")
  expect(plain(Rail.gateEvent({ verdict: "defer" })).source).toBe("tui")
  expect(Rail.gateLatest({ events: [] })).toBe(null)
  expect(Rail.gateLatest({ events: [null, "x", 7] })).toBe(null)
  expect(Rail.gateLatest(null)).toBe(null)
  expect(Rail.gateEvent(undefined)).toBe(null)
  expect(Rail.gateEvent("x")).toBe(null)
})

test("gate: decisions are the card's own pane, deferred-only, and how many", () => {
  const log = {
    events: [
      { id: "a", at: 5, pane: "t7", verdict: "approve", rawVerdict: "approve", jevMs: 210, command: "ls" },
      { id: "b", at: 4, pane: "vps/t1", verdict: "defer", rawVerdict: "defer", command: "gh pr merge 212" },
      { id: "c", at: 3, pane: "t7", verdict: "ask", rawVerdict: "reject_hard", shadow: true, reason: "rm -rf ~" },
      { id: "d", at: 2, pane: "t7", verdict: "ask", rawVerdict: "ask" }
    ]
  }
  expect(Rail.gateDecisions(log, "t7").map((e) => e.id)).toEqual(["a", "c", "d"])
  expect(Rail.gateDecisions(log, "vps/t1").map((e) => e.id)).toEqual(["b"])
  expect(Rail.gateDecisions(log, "other")).toEqual([])
  expect(Rail.gateDecisions(log, "").length).toBe(4)
  expect(Rail.gateDecisions(log, "t7", true).map((e) => e.id)).toEqual(["c"])
  expect(Rail.gateIsDeferred(Rail.gateDecisions(log, "t7")[1])).toBe(true)
  expect(Rail.gateDeferredCount(Rail.gateDecisions(log, "t7"))).toBe(1)
  expect(Rail.gateDeferredCount(Rail.gateDecisions(log, ""))).toBe(2)
  expect(Rail.gateDeferredCount(null)).toBe(0)
  const many = { events: Array.from({ length: 9 }, (_, i) => ({ id: "e" + i, at: 9 - i, pane: "t7", verdict: "approve" })) }
  expect(Rail.gateDecisions(many, "t7").map((e) => e.id)).toEqual(["e0", "e1", "e2", "e3", "e4"])
  expect(Rail.gateDecisions(many, "t7", false, 2).map((e) => e.id)).toEqual(["e0", "e1"])
  expect(Rail.gateDecisions(null, "t7")).toEqual([])
  expect(Rail.gateIsDeferred(null)).toBe(false)
  expect(Rail.gateLatest(log, "t7").id).toBe("a")
  expect(Rail.gateLatest(log, "vps/t1").id).toBe("b")
  expect(Rail.gateLatest(log, "other")).toBe(null)
  expect(Rail.gateVetoPane({ pane: "t7" }, "t1")).toBe("t7")
  expect(Rail.gateVetoPane({ pane: "vps/t7" }, "")).toBe("vps/t7")
  expect(Rail.gateVetoPane({ pane: "" }, "t1")).toBe("t1")
  expect(Rail.gateVetoPane(null, "vps/t1")).toBe("vps/t1")
  expect(Rail.gateVetoPane({ pane: "../etc" }, "t1")).toBe("t1")
  expect(Rail.gateVetoPane({ pane: "t7" }, "")).toBe("t7")
  expect(Rail.gateVetoPane({ pane: "--help" }, "-x")).toBe("")
  expect(Rail.gateVetoPane(null, null)).toBe("")
  expect(Rail.gateVetoPane({ pane: "t7; rm -rf ~" }, "")).toBe("")
  expect(Rail.gateLatest(log).id).toBe("a")
})

test("gate: Jev latency, the relative age, and the header's pills", () => {
  expect(Rail.gateEvent({ verdict: "approve", jevMs: 212 }).jevMs).toBe(212)
  expect(Rail.gateEvent({ verdict: "approve", jevMs: "nonsense" }).jevMs).toBe(0)
  expect(Rail.gateEvent({ verdict: "approve", jevMs: -5 }).jevMs).toBe(0)
  expect(Rail.gateEvent({ verdict: "approve" }).jevMs).toBe(0)
  const e = Rail.gateEvent({ verdict: "approve", at: 1700000000000 })
  expect(Rail.gateAgo(e, 1700000000000 + 9000)).toBe("9s")
  expect(Rail.gateAgo(e, 1700000000000 + 3 * 60000)).toBe("3m")
  expect(Rail.gateAgo(Rail.gateEvent({ verdict: "approve" }), 1700000000000)).toBe("")
  expect(Rail.gatePill({ shadow: false }, "harmless", true)).toBe("Active")
  expect(Rail.gatePill({ shadow: true }, "intent", true)).toBe("Shadow")
  expect(Rail.gatePill({ shadow: false }, "off", true)).toBe("Off")
  expect(Rail.gatePill({}, "harmless", false)).toBe("Offline")
  expect(Rail.gatePill(null, "harmless", true)).toBe("Active")
  expect(Rail.gatePresence({ isAway: false }, "harmless")).toBe("Present")
  expect(Rail.gatePresence({ isAway: true }, "intent")).toBe("Away")
  expect(Rail.gatePresence({ isAway: true }, "off")).toBe("")
  expect(Rail.gatePresence(null, "harmless")).toBe("")
})

test("gate: the mode tiles, When away and the TUI undo delay in the Mac's words", () => {
  expect(Rail.gateModes().map((m) => m.mode)).toEqual(["off", "harmless", "intent"])
  expect(plain(Rail.gateModes()[2])).toEqual({
    mode: "intent",
    name: "Intent-aligned",
    detail: "Approves safe progress & workflow actions; overrides cautious harness blocks."
  })
  expect(Rail.gateModes({ "mode.off": "Frei" })[0].name).toBe("Frei")
  expect(Rail.gateModes({ "modeDetail.off": "Nichts laeuft von selbst." })[0].detail).toBe("Nichts laeuft von selbst.")
  expect(Rail.gateAwayName("auto", 600)).toBe("Auto (after 10m idle)")
  expect(Rail.gateAwayName("auto", 120)).toBe("Auto (after 2m idle)")
  expect(Rail.gateAwayName("auto", 1)).toBe("Auto (after 10m idle)")
  expect(Rail.gateAwayName("on", 600)).toBe("Overnight (Away now)")
  expect(Rail.gateAwayName("off", 600)).toBe("Always active")
  expect(Rail.gateAwayName("auto", 600, { awayAuto: "Auto (nach {min}m)" })).toBe("Auto (nach 10m)")
  expect([0, 500, 1000, 5000, 99999, -1].map((ms) => Rail.gateUndoName(ms)))
    .toEqual(["Instant (0 s)", "0.5 s", "1 s", "5 s", "10 s", "Instant (0 s)"])
  expect(Rail.gateNextUndo(0)).toBe(500)
  expect(Rail.gateNextUndo(2000)).toBe(3000)
  expect(Rail.gateNextUndo(5000)).toBe(0)
  expect(Rail.gateNextUndo(99999)).toBe(0)
  expect(["auto", "on", "off", "", null].map(Rail.gateNextAway)).toEqual(["on", "off", "auto", "auto", "auto"])
})

// Stopped (agents hc lost): GET /api/stopped's rows, the ring on the rail, the
// card under it. A real row as daemon/src/hc.ts stoppedJson sends it.
const stoppedRow = (extra) => ({
  pane: "t9", name: "t9", kind: "pi", cwd: "/mnt/hdd2/projects/reflex", title: "Ask bar designs on Paper",
  session: "abc", why: "stopped_by_restart", at: "1700000000000", ...extra
})

test("stopped rows: kept, clipped, and refused by pane", () => {
  const rows = Rail.stoppedRows([
    stoppedRow({}),
    stoppedRow({ pane: "$(id)" }),
    null,
    stoppedRow({ pane: "vps/t4", kind: "claude", cwd: "/home/u/api", title: "", session: "", why: "signaled" }),
  ])
  expect(rows.map((r) => r.pane)).toEqual(["t9", "vps/t4"])
  expect(rows[0]).toMatchObject({ machine: "", folder: "reflex", kind: "pi", why: "stopped_by_restart", atMs: 1700000000000 })
  // No title: "claude · api"; its machine comes off the pane.
  expect(rows[1]).toMatchObject({ machine: "vps", folder: "api", title: "claude \u00b7 api" })
  expect(Rail.stoppedRows(null)).toEqual([])
  expect(Rail.stoppedRows([stoppedRow({ title: "t".repeat(90) })])[0].title.length).toBe(48)
  expect(Rail.stoppedRows([stoppedRow({ at: "" })])[0].atMs).toBe(0)
})

test("stopped: how it was lost, and how long ago", () => {
  expect(["", "restart", "stopped_by_restart", "server_stop"].map((w) => Rail.whyWord(w, {})))
    .toEqual(["lost in a restart", "lost in a restart", "lost in a restart", "lost in a restart"])
  expect(Rail.whyWord("signaled", {})).toBe("crashed")
  expect(Rail.whyWord("holder_lost", {})).toBe("lost with herdr-core")
  expect(Rail.whyWord("host_shutdown", {})).toBe("lost at shutdown")
  // Words come from i18n when the caller has them.
  expect(Rail.whyWord("signaled", { crashed: "crashed!" })).toBe("crashed!")
  const now = 1700000000000
  expect(Rail.agoText(now - 30000, now, {})).toBe("1 min ago")
  expect(Rail.agoText(now - 14 * 60 * 1000, now, {})).toBe("14 min ago")
  expect(Rail.agoText(now - 2 * 3600 * 1000, now, {})).toBe("2 h ago")
  expect(Rail.agoText(now - 50 * 3600 * 1000, now, {})).toBe("2 d ago")
  expect(Rail.agoText(now - 2 * 3600 * 1000, now, { hAgo: "{n} hours ago" })).toBe("2 hours ago")
})

test("view: the agents hc lost are one folded ring after the live beads", () => {
  const agents = [agent("t1", "working"), agent("t2", "idle")]
  const lost = Rail.stoppedRows([stoppedRow({}), stoppedRow({ pane: "t5" })])
  const v = plain(Rail.view({ agents, inbox: [] }, ["t1", "t2"], true, null, null, lost))
  expect(v.beads.map((b) => b.pane + ":" + b.mark)).toEqual(["t1:working", "t2:idle", ":stopped"])
  expect(v.beads[2]).toMatchObject({ stopped: true, count: 2, why: "stopped_by_restart", key: "stopped", askId: null })
  // Only lost agents: the rail is never empty and says nothing about no agents
  // (the Mac's MenuBar-1.4), and held beads do not stand in for them.
  const only = plain(Rail.view({ agents: [], inbox: [] }, [], true, { beads: [{ pane: "t1", mark: "done" }], more: 0 }, null, lost))
  expect(only.stale).toBe(false)
  expect(only.beads.map((b) => b.mark)).toEqual(["stopped"])
  // Lost in different ways: the ring says only how many.
  const mixed = plain(Rail.view({ agents: [], inbox: [] }, [], true, null, null, Rail.stoppedRows([stoppedRow({}), stoppedRow({ pane: "t5", why: "signaled" })])))
  expect(mixed.beads[0].why).toBe("")
  // Over MAX_BEADS the ring is still drawn, after the state row it does not
  // fold into.
  const many = Array.from({ length: 13 }, (_, i) => agent("t" + (i + 1), "idle"))
  const folded = plain(Rail.view({ agents: many, inbox: [] }, Rail.order([], many), true, null, null, lost))
  expect(folded.more).toBe(0)
  expect(folded.beads.map((b) => [b.mark, b.count || 0])).toEqual([["idle", 13], ["stopped", 2]])
  // Down, or no state: no ring, as for every other bead.
  expect(plain(Rail.view(null, [], false, null, null, lost)).beads).toEqual([])
  expect(plain(Rail.view({ agents: [agent("t1", "working")] }, ["t1"], true, null, null, [])).beads.length).toBe(1)
})

test("the ring's tooltip: how many, why, and what a click does", () => {
  const words = { restart: "lost in a restart", crashed: "crashed", stoppedCount: "{n} stopped", stoppedHint: "click to resume or dismiss" }
  const two = Rail.stoppedBead(Rail.stoppedRows([stoppedRow({}), stoppedRow({ pane: "t8" })]))
  expect(Rail.tooltip(two, words, 0)).toBe("2 stopped \u00b7 lost in a restart\nclick to resume or dismiss")
  // No words: the same in English, as every other default.
  expect(Rail.tooltip(two, {}, 0)).toBe("2 stopped \u00b7 lost in a restart\nclick to resume or dismiss")
  const one = Rail.stoppedBead(Rail.stoppedRows([stoppedRow({ why: "signaled" })]))
  expect(Rail.tooltip(one, words, 0)).toBe("1 stopped \u00b7 crashed\nclick to resume or dismiss")
  // Lost in different ways: only the count is true of them all.
  const mixed = Rail.stoppedBead(Rail.stoppedRows([stoppedRow({}), stoppedRow({ pane: "t8", why: "signaled" })]))
  expect(Rail.tooltip(mixed, words, 0).split("\n")[0]).toBe("2 stopped")
  expect(Rail.stoppedBead([])).toBe(null)
  expect(Rail.stoppedBead(null)).toBe(null)
})

test("the stopped card: rows, keys, and what each row is doing", () => {
  const now = 1700000000000
  const rows = Rail.stoppedRows([
    stoppedRow({ at: String(now - 2 * 3600 * 1000) }),
    stoppedRow({ pane: "vps/t8", kind: "claude", cwd: "/home/u/api", title: "Fix the login redirect", why: "signaled", at: String(now - 14 * 60 * 1000), profile: "work" }),
  ])
  const card = plain(Rail.stoppedCard(rows, now, {}, {}, {}))
  expect(card.count).toBe(2)
  expect(card.rows.map((r) => [r.key, r.pane, r.machine])).toEqual([["1", "t9", ""], ["2", "vps/t8", "vps"]])
  expect(card.rows[0]).toMatchObject({ title: "Ask bar designs on Paper", state: "", sub: "pi \u00b7 reflex \u00b7 lost in a restart \u00b7 2 h ago" })
  expect(card.rows[1]).toMatchObject({ title: "Fix the login redirect", profile: "work", sub: "claude[work] \u00b7 api \u00b7 crashed \u00b7 14 min ago" })
  const busy = plain(Rail.stoppedCard(rows, now, { resuming: "resuming\u2026" }, { t9: true }, {}))
  expect(busy.rows[0]).toMatchObject({ state: "busy", sub: "pi \u00b7 reflex \u00b7 resuming\u2026" })
  const failed = plain(Rail.stoppedCard(rows, now, { couldNotResume: "couldn't resume it" }, {}, { t9: true }))
  expect(failed.rows[0]).toMatchObject({ state: "failed", sub: "pi \u00b7 reflex \u00b7 couldn't resume it" })
  const many = Rail.stoppedRows(Array.from({ length: 12 }, (_, i) => stoppedRow({ pane: "t" + (100 + i) })))
  const capped = plain(Rail.stoppedCard(many, now, {}, {}, {}))
  expect(capped.rows.map((r) => r.key)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9"])
  expect(capped.count).toBe(12)
  expect(capped.more).toBe(3)
  expect(plain(Rail.stoppedCard([], now, {}, {}, {}))).toEqual({ count: 0, rows: [], more: 0 })
})

test("resume: the body /api/resume takes, and where it resumes", () => {
  const local = Rail.stoppedRows([stoppedRow({ session: "abc" })])[0]
  expect(plain(Rail.resumeBody(local))).toEqual({
    cwd: "/mnt/hdd2/projects/reflex", kind: "pi", session: "abc", mode: "resume", text: "", label: "pi \u00b7 reflex"
  })
  // Another machine's folder goes back named with its machine, and no session
  // id means the folder's latest (mode continue), in the profile it ran in.
  const remote = Rail.stoppedRows([stoppedRow({ pane: "vps/t8", cwd: "/home/u/api", kind: "claude", session: "", profile: "work" })])[0]
  expect(plain(Rail.resumeBody(remote))).toMatchObject({ cwd: "vps:/home/u/api", kind: "claude", session: "", mode: "continue", profile: "work" })
  // A profile that is not a bare name is left out; a session's control
  // characters go; a folder already named with its machine stays as it is.
  expect(Rail.resumeBody(Rail.stoppedRows([stoppedRow({ profile: "wo rk" })])[0]).profile).toBeUndefined()
  expect(Rail.resumeBody(Rail.stoppedRows([stoppedRow({ session: "a\nb" })])[0]).session).toBe("ab")
  expect(Rail.stopPlace(Rail.stoppedRows([stoppedRow({ pane: "vps/t8", cwd: "vps:/x" })])[0])).toBe("vps:/x")
  expect(Rail.stopPlace(Rail.stoppedRows([stoppedRow({})])[0])).toBe("/mnt/hdd2/projects/reflex")
})

test("the card's footer keys: one per drawn row, nine at most", () => {
  expect(Rail.keyList(0)).toBe("")
  expect(Rail.keyList(1)).toBe("1")
  expect(Rail.keyList(3)).toBe("1 2 3")
  expect(Rail.keyList(12)).toBe("1 2 3 4 5 6 7 8 9")
  expect(Rail.keyList(-2)).toBe("")
  expect(Rail.keyList(undefined)).toBe("")
})

test("the stopped card's selection moves a row and stops at the ends", () => {
  expect(Rail.stepIndex(0, 1, 3)).toBe(1)
  expect(Rail.stepIndex(1, -1, 3)).toBe(0)
  expect(Rail.stepIndex(0, -1, 3)).toBe(0)
  expect(Rail.stepIndex(2, 1, 3)).toBe(2)
  expect(Rail.stepIndex(0, 1, 1)).toBe(0)
  expect(Rail.stepIndex(0, 1, 0)).toBe(0)
  expect(Rail.stepIndex(4, -1, 2)).toBe(1)
  expect(Rail.stepIndex(-3, 1, 2)).toBe(1)
})

test("a stopped mark is its own, and takes the bar's own colour", () => {
  expect(Rail.markOf("stopped")).toBe("stopped")
  expect(Rail.colour("stopped")).toBe("")
})

// Open in (C1): the menu's listing, and the place a click runs.
test("open in: a place is one plain id, or nothing", () => {
  for (const ok of ["attach", "files", "shell", "editor", "code", "subl", "x1"]) expect(Rail.openPlace(ok)).toBe(ok)
  for (const bad of ["", " t7", "-x", "--target", "a b", "a/b", "$(id)", "t7;", 7, null, undefined, "x".repeat(65)]) {
    expect(Rail.openPlace(bad)).toBe("")
  }
})

test("open in: --list is read, clipped and refused", () => {
  const text = JSON.stringify({
    preferred: "zed", machine: "", ssh: false,
    targets: [
      { id: "attach", name: "Open terminal", kind: "herdr" },
      { id: "files", name: "Files", kind: "files" },
      { id: "zed", name: "Zed", kind: "editor" },
      { id: "terminal", name: "Terminal", kind: "terminal" },
      // Refused: an option-shaped id, an unknown kind, a bare name.
      { id: "--exec", name: "x", kind: "editor" },
      { id: "weird", name: "x", kind: "browser" },
      { id: "code" },
    ],
  })
  const v = plain(Rail.openList(text))
  expect(v.machine).toBe("")
  expect(v.ssh).toBe(false)
  expect(v.preferred).toBe("zed")
  expect(v.targets).toEqual([
    { id: "attach", name: "Open terminal", kind: "herdr" },
    { id: "files", name: "Files", kind: "files" },
    { id: "zed", name: "Zed", kind: "editor" },
    { id: "terminal", name: "Terminal", kind: "terminal" },
  ])
  // A name that is missing or too long is clipped, never empty.
  const odd = plain(Rail.openList(JSON.stringify({ targets: [{ id: "code", name: "C".repeat(90), kind: "editor" }, { id: "attach", kind: "herdr" }] })))
  expect(odd.preferred).toBe("attach")
  expect(odd.targets[0].name.length).toBe(48)
  expect(odd.targets[1].name).toBe("attach")
  // Anything else is nothing at all.
  for (const bad of ["", "not json", "{}", '{"targets":[]}', '{"targets":[{"id":"-x","kind":"terminal"}]}', null, undefined]) {
    expect(Rail.openList(bad)).toBe(null)
  }
})

// Sessions-1.3, AgentPopout-3.0: one press arms, a second inside three
// seconds ends the agent.
test("close: armed for three seconds, then a second press fires", () => {
  expect(Rail.CLOSE_MS).toBe(3000)
  let step = plain(Rail.closeStep(null, "t7", 1000))
  expect(step).toEqual({ armed: { pane: "t7", at: 1000 }, fire: false })
  // A second press on the same bead inside the window fires, and clears it.
  expect(plain(Rail.closeStep(step.armed, "t7", 3999))).toEqual({ armed: null, fire: true })
  expect(plain(Rail.closeStep(step.armed, "t7", 4001))).toEqual({ armed: { pane: "t7", at: 4001 }, fire: false })
  // Another bead's press arms that one instead.
  expect(plain(Rail.closeStep(step.armed, "t8", 1500))).toEqual({ armed: { pane: "t8", at: 1500 }, fire: false })
  // A clock that went backwards does not fire.
  expect(plain(Rail.closeStep(step.armed, "t7", 900)).fire).toBe(false)
  // Nothing a refused pane says is armed, and an unreadable state fires nothing.
  expect(plain(Rail.closeStep(null, "$(id)", 1000))).toEqual({ armed: null, fire: false })
  expect(plain(Rail.closeStep(step.armed, "t7\n", 1100))).toEqual({ armed: null, fire: false })
  expect(plain(Rail.closeStep({ pane: "t7" }, "t7", 1100))).toEqual({ armed: { pane: "t7", at: 1100 }, fire: false })
  expect(plain(Rail.closeStep({ pane: "t7", at: "x" }, "t7", 1100)).fire).toBe(false)
})

// Client-1.7: a pane that has just gone closes quietly.
test("close: a pane reflexd says is gone counts as closed", () => {
  for (const gone of ["not_found", "no terminal", "no terminal \"t7\"", "Not Found", "NOT_FOUND: x", "hc: not found"]) {
    expect(Rail.alreadyGone(gone)).toBe(true)
  }
  for (const real of ["refused", "HTTP 500", "reflexd is not answering", "", "not_foundish"]) {
    expect(Rail.alreadyGone(real)).toBe(real === "not_foundish")
  }
  expect(Rail.alreadyGone(null)).toBe(false)
  expect(Rail.alreadyGone(undefined)).toBe(false)
})

// The mesh bus: what another machine asks this one (linux/bin/reflex-bus
// holds it, Peek shows it).
test("bus: the requests the helper holds", () => {
  const line = (o) => JSON.stringify(o)
  const text = [
    line({ op: "run", id: "1700000000-42", pane: "t1", command: "echo hi", dir: "~", until: 1 }),
    "",
    "not json",
    line({ op: "nonsense", id: "2-1" }),
    line({ op: "fetch", id: "../etc/passwd" }),
    line({ op: "fetch", id: "3-3", paths: ["~/a", 7, "~/b"] }),
    line({ op: "fetch", id: "3-3", paths: ["~/c"] }),
    line({ op: "move", id: "4-4", to: "vps", paths: ["/x/y"] }),
  ].join("\n")
  const list = plain(Rail.busRequests(text))
  expect(list.map((r) => r.id)).toEqual(["1700000000-42", "3-3", "4-4"])
  expect(list[0].command).toBe("echo hi")
  expect(list[1].paths).toEqual(["~/a", "~/b"])
  expect(list[2].to).toBe("vps")
  expect(list[0].machine).toBe("")
  expect(plain(Rail.busRequests(""))).toEqual([])
  expect(plain(Rail.busRequests(null))).toEqual([])
  expect(plain(Rail.busRequests("x".repeat(70000)))).toEqual([])
})

// A request a session on another machine made: its pane is that machine's own
// id, and reflexd here knows it as "<machine>/<pane>" (Mesh.swift:76).
test("bus: a request held from another machine is that machine's pane", () => {
  const held = Rail.busRequests(JSON.stringify({ op: "ls", id: "1-1", pane: "t1", machine: "vps", paths: ["~"] }))[0]
  expect(held.machine).toBe("vps")
  expect(Rail.busPane(held)).toBe("vps/t1")
  expect(Rail.busView(held, {}).pane).toBe("vps/t1")
  // One here keeps the pane it has, and one already named by its machine is
  // never prefixed twice.
  expect(Rail.busPane(Rail.busRequests(JSON.stringify({ op: "ls", id: "2-2", pane: "t1", machine: "." }))[0])).toBe("t1")
  expect(Rail.busPane({ pane: "vps/t1", machine: "vps" })).toBe("vps/t1")
  expect(Rail.busPane({ pane: "", machine: "vps" })).toBe("")
  expect(Rail.busPane(null)).toBe("")
})

test("bus: what a request is about", () => {
  expect(Rail.busWhat({ paths: [] })).toBe("")
  expect(Rail.busWhat({ paths: ["/a/b/app"] })).toBe("app")
  expect(Rail.busWhat({ paths: ["~/x/", "/y/z"] })).toBe("2 items")
  expect(Rail.busFrom({ origin: "." }, {})).toBe("this machine")
  expect(Rail.busFrom({ on: "vps" }, {})).toBe("vps")
  expect(Rail.busFrom({ origin: "vps" }, { here: "hier" })).toBe("vps")
  expect(Rail.busFrom({ origin: "." }, { here: "hier" })).toBe("hier")
})

test("bus: one request as Peek's card, in the Mac's words", () => {
  const r = (o) => Rail.busRequests(JSON.stringify(o))[0]
  const run = Rail.busView(r({ op: "run", id: "1-1", pane: "t1", command: "echo hi", dir: "~/proj", until: 1 }), {})
  expect(run.via).toBe("bus")
  expect(run.header).toBe("Run")
  expect(run.question).toBe("Run it on this machine?")
  expect(run.code).toBe("echo hi")
  expect(run.note).toBe("~/proj")
  expect(run.mark).toBe("waiting")
  // A run's note names the folder and how long it may take (the Mac's tooltip
  // does both, MoveButton-1.1); the asker sends the timeout as text.
  const timed = Rail.busRequests(JSON.stringify({ op: "run", id: "7-7", command: "make", dir: "~/proj", timeout: "300" }))[0]
  expect(timed.timeout).toBe(300)
  expect(Rail.busView(timed, {}).note).toBe("~/proj \u00b7 300 s")
  expect(Rail.busView(r({ op: "run", id: "8-8", command: "make", timeout: 7 }), {}).note).toBe("7 s")
  expect(Rail.busRequests(JSON.stringify({ op: "run", id: "9-9", command: "x", timeout: "soon" }))[0].timeout).toBe(0)
  expect(r({ op: "run", id: "a-a", command: "x", timeout: -5 }).timeout).toBe(0)
  expect(run.options.map((o) => o.key + " " + o.label)).toEqual(["1 Run", "2 Not Now"])
  expect(run.head).toBe("asks to run a command on this machine")
  const send = Rail.busView(r({ op: "fetch", id: "2-2", origin: "vps", paths: ["~/VCS/app/src/main.ts"], until: 1 }), {})
  expect(send.header).toBe("Send")
  expect(send.question).toBe("Send main.ts from this machine?")
  expect(send.head).toBe("asks for main.ts from vps")
  const show = Rail.busView(r({ op: "ls", id: "3-3", paths: ["~"], until: 1 }), {})
  expect(show.header).toBe("Show")
  expect(show.question).toBe("Show what\u2019s in ~?")
  const move = Rail.busView(r({ op: "move", id: "4-4", to: "vps", paths: ["/a", "/b"], until: 1 }), {})
  expect(move.header).toBe("Move")
  expect(move.question).toBe("Move to vps with 1 more?")
  expect(move.head).toBe("asks to move to vps")
  expect(Rail.busView(r({ op: "move", id: "5-5", to: ".", until: 1 }), {}).question).toBe("Move to this machine?")
  // The two keys are the card's: 1 does it, 2 does not.
  expect(Rail.choice(run, "1").label).toBe("Run")
  expect(Rail.choice(run, "2").label).toBe("Not Now")
  expect(Rail.choice(run, "3")).toBe(null)
  expect(Rail.busView(null, {})).toBe(null)
  // A locale's words.
  expect(Rail.busView(r({ op: "run", id: "6-6", command: "x" }), { run: "Hier ausf\u00fchren?", notNow: "Jetzt nicht" }).question).toBe("Hier ausf\u00fchren?")
})

test("bus: one notification and note per request, an agent waiting on you", () => {
  const r = Rail.busRequests(JSON.stringify({ op: "run", id: "1-1", pane: "t1", command: "rm -rf /tmp/x", until: 1 }))[0]
  const n = Rail.busNote(r, {})
  expect(n.id).toBe("1-1")
  expect(n.title).toBe("asks to run a command on this machine")
  expect(n.body).toBe("rm -rf /tmp/x\n\nRun or Not Now in Peek.")
  expect(n.body.toLowerCase().indexOf("needs you")).toBe(-1)
  expect(Rail.busNote(r, { runAsk: "fragt, ob {machine}" }).title).toBe("fragt, ob this machine")
  const move = Rail.busNote(Rail.busRequests(JSON.stringify({ op: "move", id: "2-2", to: "vps", paths: ["/a", "/b"] }))[0], {})
  expect(move.title).toBe("asks to move to vps")
  expect(move.body).toBe("/a\n/b\n\nMove or Not Now in Peek.")
  expect(Rail.busNote(null, {})).toBe(null)
})

// A connected machine that lists no agents keeps them as last seen for 90 s
// (MissingHold.swift:10), which is the rail's own hold, not reflexd's 90 s.
test("missing hold: a connected machine's agents stay 90 s, nobody else's", () => {
  const mine = agent("t1", "working")
  const theirs = agent("vps/t2", "working")
  const first = Rail.holdApply(Rail.emptyHold(), [mine, theirs], ["vps"], 1000)
  expect(plain(first.started)).toEqual({})
  expect(first.agents.map((a) => a.pane)).toEqual(["t1", "vps/t2"])
  // A healthy, listed remote machine is not missing and has no active hold.
  expect(plain(Rail.holdMachines(first.hold))).toEqual([])
  expect(plain(Rail.holdPanes(first.hold))).toEqual([])
  // Its list comes back empty while the machine is connected: held, and the
  // gap is timed from here.
  const gap = Rail.holdApply(first.hold, [mine], ["vps"], 5000)
  expect(plain(gap.started)).toEqual({ vps: 1 })
  expect(plain(gap.agents.map((a) => a.pane))).toEqual(["t1", "vps/t2"])
  expect(plain(Rail.holdMachines(gap.hold))).toEqual(["vps"])
  expect(plain(Rail.heldPanes(gap.hold, "vps"))).toEqual(["vps/t2"])
  expect(plain(Rail.holdPanes(gap.hold))).toEqual(["vps/t2"])
  // Up to the limit, and not past it.
  expect(Rail.holdApply(gap.hold, [mine], ["vps"], 94999).agents.length).toBe(2)
  expect(Rail.holdApply(gap.hold, [mine], ["vps"], 95000).agents.length).toBe(1)
  // A machine the list does not call connected is not held: a hold needs its
  // tunnel up (MissingHold.apply's `connected`).
  expect(Rail.holdApply(gap.hold, [mine], [], 6000).agents.length).toBe(1)
  expect(Rail.holdApply(gap.hold, [mine], ["vps"], 6000).agents.length).toBe(2)
  // This machine is never held: its agents leave with reflexd's list.
  const local = Rail.holdApply(Rail.emptyHold(), [mine, agent("t2", "idle")], [], 0)
  expect(Rail.holdApply(local.hold, [mine], [], 100).agents.map((a) => a.pane)).toEqual(["t1"])
  // A machine that lists something again is listing, not missing.
  const back = Rail.holdApply(gap.hold, [mine, agent("vps/t3", "idle")], ["vps"], 7000)
  expect(plain(back.started)).toEqual({})
  expect(plain(back.agents.map((a) => a.pane))).toEqual(["t1", "vps/t3"])
  expect(plain(Rail.holdMachines(back.hold))).toEqual([])
  expect(plain(Rail.holdPanes(back.hold))).toEqual([])
  // Nothing but valid addresses is drawn or kept.
  const junk = Rail.holdApply(Rail.emptyHold(), [null, { pane: "$(id)" }, agent("vps/t9", "idle")], ["vps"], 0)
  expect(junk.agents.map((a) => a.pane)).toEqual(["vps/t9"])
})

test("missing hold: a pane dropped on purpose leaves at once and stays out", () => {
  const r = Rail.holdApply(Rail.emptyHold(), [agent("vps/t2", "working"), agent("vps/t3", "idle")], ["vps"], 1000)
  const missing = Rail.holdApply(r.hold, [], ["vps"], 1500)
  // Dropped (closed here, or probed and found ended): out of the held set now.
  const h = Rail.holdForget(missing.hold, "vps/t2", 2000)
  expect(plain(Rail.heldPanes(h, "vps"))).toEqual(["vps/t3"])
  expect(plain(Rail.holdPanes(h))).toEqual(["vps/t3"])
  expect(plain(Rail.holdForgot(h))).toEqual(["vps/t2"])
  // A listing that still says the pane (reflexd's own hold) does not bring it
  // back inside the forget window (nor keep it in listed), and does after it.
  const during = Rail.holdApply(h, [agent("vps/t2", "working")], ["vps"], 3000)
  expect(during.agents.map((a) => a.pane)).toEqual(["vps/t3"])
  expect(during.listed.map((a) => a.pane)).toEqual([])
  expect(Rail.holdApply(h, [agent("vps/t2", "working")], ["vps"], 40000).agents.map((a) => a.pane)).toEqual(["vps/t2"])
  // The last pane of a machine takes the machine's hold with it.
  const single = Rail.holdApply(Rail.holdApply(Rail.emptyHold(), [agent("vps/t4", "idle")], ["vps"], 0).hold, [], ["vps"], 500)
  const last = Rail.holdForget(single.hold, "vps/t4", 1000)
  expect(plain(Rail.holdMachines(last))).toEqual([])
  expect(plain(Rail.holdPanes(last))).toEqual([])
  expect(plain(last.lastOn)).toEqual({})
  // A machine that goes away from the list loses its hold (forgetMachine).
  const forgotten = Rail.holdForgetMachine(missing.hold, "vps")
  expect(plain(Rail.holdMachines(forgotten))).toEqual([])
  expect(plain(Rail.holdPanes(forgotten))).toEqual([])
  expect(plain(forgotten.lastOn)).toEqual({})
  expect(plain(forgotten.forgot)).toEqual({})
})

test("view: a connected machine's held agents draw, and an away machine's bead is faded", () => {
  const agents = [agent("t1", "working"), agent("vps/t2", "idle")]
  const seen = Rail.holdApply(Rail.emptyHold(), agents, ["vps"], 1000)
  // A non-missing hold (since is empty) does not inject panes into view.
  const notMissing = plain(Rail.view({ agents: [agents[0]] }, ["t1"], true, null, null, null, null, [{ name: "vps", state: "connected" }], seen.hold))
  expect(notMissing.beads.map((b) => b.pane)).toEqual(["t1"])
  // After a missing poll (since has vps), a connected machine draws its held bead.
  const heldState = Rail.holdApply(seen.hold, [agents[0]], ["vps"], 5000)
  const v = plain(Rail.view({ agents: [agents[0]] }, ["t1"], true, null, null, null, null, [{ name: "vps", state: "connected" }], heldState.hold))
  expect(v.beads.map((b) => b.pane)).toEqual(["t1", "vps/t2"])
  expect(v.beads[1].away).toBeUndefined()
  // A disconnected machine does not draw stale held panes from missing.
  const disc = plain(Rail.view({ agents: [agents[0]] }, ["t1"], true, null, null, null, null, [{ name: "vps", state: "disconnected" }], heldState.hold))
  expect(disc.beads.map((b) => b.pane)).toEqual(["t1"])
  // A machine already listing replacement agents does not resurrect held panes.
  const replaced = plain(Rail.view({ agents: [agents[0], agent("vps/t3", "idle")] }, ["t1", "vps/t3"], true, null, null, null, null, [{ name: "vps", state: "connected" }], heldState.hold))
  expect(replaced.beads.map((b) => b.pane)).toEqual(["t1", "vps/t3"])
  // Its tunnel down while reflexd still lists it: the bead keeps its place and
  // is flagged, and the tooltip says what it shows is the last seen (EdgeStrip-1.1).
  const away = plain(Rail.view({ agents }, ["t1", "vps/t2"], true, null, null, null, null, [{ name: "vps", state: "disconnected" }]))
  expect(away.beads.map((b) => b.away === true)).toEqual([false, true])
  expect(Rail.tooltip(away.beads[1], { idle: "idle", away: "{machine} isn\u2019t connected. This is what it last showed." }, 0))
    .toBe("pi \u00b7 herdr \u00b7 vps \u00b7 idle\nvps isn\u2019t connected. This is what it last showed.")
  // A machine the list does not name is not away, as the Mac reads its rows.
  expect(plain(Rail.view({ agents }, ["t1", "vps/t2"], true, null, null, null, null, [{ name: "other", state: "disconnected" }])).beads[1].away).toBeUndefined()
  expect(plain(Rail.connectedOf([{ name: "vps", state: "connected" }, { name: "other", state: "" }, { name: "", state: "connected" }]))).toEqual(["vps"])
})

test("probe: what `hc get --json` says about a held pane", () => {
  expect(Rail.paneJson('{"state":"live"}').state).toBe("live")
  // Not JSON (a core that did not answer, or hc's own error words): no answer.
  for (const bad of ["", "hc: server_not_running: connect: no such file or directory", "null", "[1]", null, 42]) expect(Rail.paneJson(bad)).toBe(null)
  // It ended: not_found, finished, or back at a plain shell with nothing
  // reported (Client.swift:624).
  for (const gone of [
    { error: { kind: "not_found", message: "no terminal" } },
    { error: { data: { kind: "not_found" } } },
    { state: "finished", reason: "exited" },
    { state: "live", foreground: { argv: ["/bin/zsh"] } },
    { state: "live", foreground: { argv: ["-bash"] } },
    { state: "live", status: { app: "" }, foreground: { argv: ["/usr/bin/fish"] } },
  ]) expect(Rail.paneGone(gone)).toBe(true)
  // Still an agent: a live pane with an app, or one running a program that is
  // not a shell, and an answer that says nothing about the pane.
  for (const kept of [
    { state: "live", status: { app: "claude" }, foreground: { argv: ["/bin/zsh"] } },
    { state: "live", foreground: { argv: ["/opt/homebrew/bin/codex"] } },
    { state: "live" },
    { address: "t9x" },
    null,
  ]) expect(Rail.paneGone(kept)).toBe(false)
})

test("filter: filterAdd appends allowed characters, queryOf caps length, filterTrim drops the last", () => {
  expect(Rail.filterAdd("", "a")).toBe("a")
  expect(Rail.filterAdd("a", "b")).toBe("ab")
  expect(Rail.filterAdd("a b", "-")).toBe("a b-")
  expect(Rail.filterAdd("x", ".")).toBe("x.")
  expect(Rail.filterAdd("x", "_")).toBe("x_")
  expect(Rail.filterAdd("x", "5")).toBe("x5")
  expect(Rail.filterAdd("x", " ")).toBe("x ")
  for (const bad of ["/", ";", "$(", "\n", "'", "\"", "&&", "\u00e9", "$(id)"]) expect(Rail.filterAdd("x", bad)).toBe("x")
  for (const notText of ["", null, undefined, {}, true, "ab"]) expect(Rail.filterAdd("x", notText)).toBe("x")
  expect(Rail.filterAdd("a".repeat(40), "b")).toBe("a".repeat(40))
  expect(Rail.queryOf("abcdefghij".repeat(5))).toBe("abcdefghij".repeat(4))
  expect(Rail.filterTrim("api")).toBe("ap")
  expect(Rail.filterTrim("")).toBe("")
  expect(Rail.filterTrim(null)).toBe("")
})

test("filter: matches splits on whitespace across title, folder, kind, spec, machine and state, dropping pane", () => {
  const bead = { pane: "vps/t7", machine: "vps", kind: "claude", spec: "claude[tom]", folder: "reflex", mark: "waiting", title: "Wire the rail" }
  expect(Rail.matches(bead, "")).toBe(true)
  expect(Rail.matches(bead, "   ")).toBe(true)
  for (const kept of ["wire", "WIRE", "refl", "claude[tom]", "vps", "wait", "wire reflex", "vps wait"]) {
    expect(Rail.matches(bead, kept)).toBe(true)
  }
  expect(Rail.matches(bead, "t7")).toBe(false)
  expect(Rail.matches(bead, "wire t7")).toBe(false)
  expect(Rail.matches(bead, "wire hermes")).toBe(false)
  expect(Rail.matches({ kind: "pi", folder: "reflex", mark: "working" }, "pi reflex")).toBe(true)
  expect(Rail.matches({ kind: "pi", folder: "jev", mark: "working" }, "pi reflex")).toBe(false)
  expect(Rail.matches({ state: true, mark: "done", count: 3 }, "done")).toBe(true)
  expect(Rail.matches(Rail.stoppedRows([stoppedRow({})])[0], "stopped")).toBe(true)
  expect(Rail.matches(Rail.stoppedRows([stoppedRow({})])[0], "done")).toBe(false)
  expect(Rail.matches({ starting: true, mark: "working", kind: "claude", folder: "fresh" }, "starting")).toBe(true)
  expect(Rail.matches(null, "x")).toBe(false)
  const list = [{ pane: "t2", mark: "idle" }, { pane: "t1", mark: "working", folder: "app" }]
  expect(Rail.filtered(list, "").map((b) => b.pane)).toEqual(["t2", "t1"])
  expect(Rail.filtered(list, "app").map((b) => b.pane)).toEqual(["t1"])
  expect(Rail.filtered(list, "zzz")).toEqual([])
  expect(Rail.filtered(null, "x")).toEqual([])
})

test("filter: the rail's view dims non-matches instead of removing them and tracks found counts", () => {
  const agents = [
    agent("t1", "working", { title: "boat work" }),
    agent("t2", "blocked", { kind: "hermes", cwd: "/p/jev" }),
    agent("vps/t3", "idle", { cwd: "/p/reflex" }),
  ]
  const ord = Rail.order([], agents)
  const all = plain(Rail.view({ agents, inbox: [] }, ord, true))
  expect(all.beads.map((b) => b.pane)).toEqual(["t2", "t1", "vps/t3"])
  expect(all.found).toEqual({ n: 3, of: 3 })
  const boat = plain(Rail.view({ agents, inbox: [] }, ord, true, null, null, null, null, null, null, "boat"))
  expect(boat.beads.map((b) => [b.pane, !!b.dim])).toEqual([["t2", true], ["t1", false], ["vps/t3", true]])
  expect(boat.found).toEqual({ n: 1, of: 3 })
  expect(boat.beads[1].title).toBe("boat work")
  expect(plain(Rail.view({ agents, inbox: [] }, ord, true, null, null, null, null, null, null, "reflex")).beads.filter((b) => !b.dim).map((b) => b.pane)).toEqual(["vps/t3"])
  expect(plain(Rail.view({ agents, inbox: [] }, ord, true, null, null, null, null, null, null, "hermes")).beads.filter((b) => !b.dim).map((b) => b.pane)).toEqual(["t2"])
  expect(plain(Rail.view({ agents, inbox: [] }, ord, true, null, null, null, null, null, null, "waiting")).beads.filter((b) => !b.dim).map((b) => b.pane)).toEqual(["t2"])
  expect(plain(Rail.view({ agents, inbox: [] }, ord, true, null, null, null, null, null, null, "vps idle")).beads.filter((b) => !b.dim).map((b) => b.pane)).toEqual(["vps/t3"])
  const none = plain(Rail.view({ agents, inbox: [] }, ord, true, { beads: all.beads, more: 0 }, null, null, null, null, null, "zzz"))
  expect(none.beads.map((b) => [b.pane, !!b.dim])).toEqual([["t2", true], ["t1", true], ["vps/t3", true]])
  expect(none.found).toEqual({ n: 0, of: 3 })
  expect(none.stale).toBe(false)
  const starting = [{ id: "5", at: 1, kind: "claude", folder: "fresh", machine: "" }]
  expect(plain(Rail.view({ agents: [], inbox: [] }, [], true, null, starting, null, null, null, null, "fresh")).beads.map((b) => [b.key, !!b.dim])).toEqual([["start:5", false]])
  expect(plain(Rail.view({ agents: [], inbox: [] }, [], true, null, starting, null, null, null, null, "starting")).beads.map((b) => [b.key, !!b.dim])).toEqual([["start:5", false]])
  const startMiss = plain(Rail.view({ agents: [], inbox: [] }, [], true, null, starting, null, null, null, null, "pi"))
  expect(startMiss.beads.map((b) => [b.key, !!b.dim])).toEqual([["start:5", true]])
  expect(startMiss.found).toEqual({ n: 0, of: 1 })
  const many = []
  for (let i = 1; i <= 14; i++) many.push(agent("t" + i, i <= 12 ? "idle" : "working", {
    cwd: i === 1 || i >= 10 ? "/p/alpha" : "/p/beta",
  }))
  const foldedAll = plain(Rail.view({ agents: many }, Rail.order([], many), true))
  expect(foldedAll.beads.map((b) => b.state ? b.mark + ":" + b.count : b.pane)).toEqual(["t13", "t14", "idle:12"])
  expect(foldedAll.found).toEqual({ n: 14, of: 14 })
  const narrowed = plain(Rail.view({ agents: many }, Rail.order([], many), true, null, null, null, null, null, null, "alpha"))
  expect(narrowed.beads.map((b) => b.state ? b.mark + ":" + b.matches + "/" + b.count + ":" + !!b.dim : b.pane + ":" + !!b.dim))
    .toEqual(["t13:false", "t14:false", "idle:4/12:false"])
  expect(narrowed.found).toEqual({ n: 6, of: 14 })
  const workingOnly = plain(Rail.view({ agents: many }, Rail.order([], many), true, null, null, null, null, null, null, "working"))
  expect(workingOnly.beads.map((b) => b.state ? b.matches + ":" + !!b.dim : b.pane + ":" + !!b.dim))
    .toEqual(["t13:false", "t14:false", "0:true"])
  expect(workingOnly.found).toEqual({ n: 2, of: 14 })
  const lost = Rail.stoppedRows([
    { pane: "t8", kind: "claude", cwd: "/p/reflex", why: "signaled" },
    { pane: "t9", kind: "hermes", cwd: "/p/jev", why: "signaled" },
  ])
  expect(plain(Rail.view({ agents: [], inbox: [] }, [], true, null, null, lost)).beads.map((b) => [b.count, b.matches, !!b.dim])).toEqual([[2, 2, false]])
  expect(plain(Rail.view({ agents: [], inbox: [] }, [], true, null, null, lost, null, null, null, "stopped")).beads.map((b) => [b.count, b.matches, !!b.dim])).toEqual([[2, 2, false]])
  const lostMiss = plain(Rail.view({ agents: [], inbox: [] }, [], true, null, null, lost, null, null, null, "working"))
  expect(lostMiss.beads.map((b) => [b.count, b.matches, !!b.dim])).toEqual([[2, 0, true]])
  expect(lostMiss.found).toEqual({ n: 0, of: 2 })
  const lostJev = plain(Rail.view({ agents: [], inbox: [] }, [], true, null, null, lost, null, null, null, "jev"))
  expect(lostJev.beads.map((b) => [b.count, b.matches, !!b.dim])).toEqual([[2, 1, false]])
  expect(lostJev.found).toEqual({ n: 1, of: 2 })
})

test("keys: the selection stays on a bead that is drawn", () => {
  expect([Rail.clampIndex(0, 3), Rail.clampIndex(2, 3), Rail.clampIndex(9, 3), Rail.clampIndex(-1, 3), Rail.clampIndex(NaN, 3), Rail.clampIndex(2, 0)])
    .toEqual([0, 2, 2, 0, 0, 0])
  expect(Rail.stepIndex(Rail.clampIndex(9, 3), -1, 3)).toBe(1)
  expect(Rail.stepIndex(Rail.clampIndex(0, 3), 1, 3)).toBe(1)
  expect(Rail.snapMatch(2, [1, 3])).toBe(1)
  expect(Rail.snapMatch(3, [1, 3])).toBe(3)
  expect(Rail.snapMatch(0, [])).toBe(-1)
})

test("keys: beadKeyStep wraps over matching indices, keeps card shown, and double-esc closes", () => {
  expect(Rail.beadKeyStep({ query: "", sel: 0, shown: false }, "enter", 3)).toEqual({
    result: "idle", query: "", sel: 0, shown: false, close: false, open: false,
  })
  const typed1 = Rail.beadKeyStep({ query: "", sel: 2, shown: true }, "a", [1, 2])
  expect(typed1).toEqual({ result: "ok", query: "a", sel: 1, shown: true, close: false, open: false })
  expect(Rail.beadKeyStep(typed1, "/", [1, 2])).toEqual({
    result: "no such key", query: "a", sel: 1, shown: true, close: false, open: false,
  })
  const typedSp = Rail.beadKeyStep(typed1, " ", [1, 2])
  expect(typedSp.query).toBe("a ")
  const typed2 = Rail.beadKeyStep(typedSp, "p", [2])
  expect(typed2).toEqual({ result: "ok", query: "a p", sel: 2, shown: true, close: false, open: false })
  expect(Rail.beadKeyStep(typed2, "enter", [2])).toEqual({
    result: "open", query: "a p", sel: 2, shown: true, close: false, open: true,
  })
  expect(Rail.beadKeyStep(typed2, "enter", [])).toEqual({
    result: "empty", query: "a p", sel: -1, shown: true, close: false, open: false,
  })
  expect(Rail.beadKeyStep(typed2, "back", [1, 2]).query).toBe("a ")
  expect(Rail.beadKeyStep({ query: "", sel: 0, shown: true }, "back", 3).result).toBe("empty")
  const esc1 = Rail.beadKeyStep(typed2, "esc", [0, 1, 2])
  expect(esc1).toEqual({ result: "cleared", query: "", sel: 2, shown: true, close: false, open: false })
  const esc2 = Rail.beadKeyStep(esc1, "esc", [0, 1, 2])
  expect(esc2).toEqual({ result: "closed", query: "", sel: 0, shown: false, close: true, open: false })
  const step1 = Rail.beadKeyStep({ query: "r", sel: 1, shown: true }, "right", [1, 3])
  expect(step1).toEqual({ result: "moved", query: "r", sel: 3, shown: true, close: false, open: false })
  const wrapFwd = Rail.beadKeyStep(step1, "down", [1, 3])
  expect(wrapFwd).toEqual({ result: "moved", query: "r", sel: 1, shown: true, close: false, open: false })
  const wrapBack = Rail.beadKeyStep(wrapFwd, "left", [1, 3])
  expect(wrapBack).toEqual({ result: "moved", query: "r", sel: 3, shown: true, close: false, open: false })
  expect(Rail.beadKeyStep({ query: "z", sel: 0, shown: true }, "right", [])).toEqual({
    result: "empty", query: "z", sel: -1, shown: true, close: false, open: false,
  })
  expect(Rail.beadKeyStep(wrapBack, "enter", [1, 3])).toEqual({
    result: "open", query: "r", sel: 3, shown: true, close: false, open: true,
  })
})

test("findCard builds Board 17.4 header, body variants, and verb footer", () => {
  const words = {
    of: "{n} of {of}", agentOne: "1 agent", agents: "{n} agents",
    noMatch: "Nothing on the rail matches “{q}”",
    noMatchHint: "backspace trims · esc clears",
    noAgents: "No agents on the rail", noAgentsHint: "esc closes",
    chipWaitingHint: "enter answers the newest question",
    chipHint: "enter shows them all, filtered",
    stoppedCount: "{n} stopped",
    clear: "clear", close: "close",
    waiting: "waiting", working: "working", done: "done", idle: "idle", starting: "starting",
    away: "{machine} isn’t connected", startedBy: "started by {title}",
    answer: "answer", moveStatus: "show move status", openTerminal: "open terminal", openIn: "open {folder} in {place}",
    openInBare: "open in {place}", resumeOrDismiss: "resume or dismiss", showAll: "show all",
  }
  const beads = [
    {
      pane: "vps/t1", mark: "waiting", machine: "vps", kind: "claude", profile: "work",
      spec: "claude[work]", folder: "reflex", title: "Wire card", waitedMs: 45000,
      away: true, dim: false,
    },
    {
      pane: "t2", mark: "working", machine: "", kind: "pi", profile: "",
      spec: "pi", folder: "jev", title: "Background work", startedBy: "claude · root", dim: false,
    },
    { state: true, mark: "waiting", count: 5, matches: 2, dim: false },
    { state: true, mark: "done", count: 4, matches: 0, dim: true },
    { stopped: true, count: 3, matches: 1, why: "signaled", dim: false },
  ]
  const waitingCard = Rail.findCard(beads, 0, "", words, {
    placeName: "Terminal", question: "Approve migration?\n1. Yes", sinceMs: 20000,
  })
  expect(waitingCard.countLabel).toBe("14 agents")
  expect(waitingCard.meta).toBe("vps · 1m")
  expect(waitingCard.title).toBe("claude[work] · reflex")
  expect(waitingCard.line2).toBe("Approve migration?")
  expect(waitingCard.line2Accent).toBe(true)
  expect(waitingCard.line3).toBe("vps isn’t connected")
  expect(waitingCard.verb).toBe("answer")
  expect(waitingCard.escAction).toBe("close")

  const localWaiting = Rail.findCard([{
    pane: "t5", mark: "waiting", machine: "", kind: "claude", folder: "reflex",
    waitedMs: 120000, askId: "q5", dim: false,
  }], 0, "", words)
  expect(localWaiting.meta).toBe("waiting 2m")

  const remoteWorking = Rail.findCard([{
    pane: "vps/t6", mark: "working", machine: "vps", kind: "pi", folder: "api", dim: false,
  }], 0, "", words)
  expect(remoteWorking.meta).toBe("vps · working")

  const remoteNoAge = Rail.findCard([{
    pane: "vps/t7", mark: "waiting", machine: "vps", kind: "pi", folder: "api", waitedMs: null, dim: false,
  }], 0, "", words)
  expect(remoteNoAge.meta).toBe("vps · waiting")

  const childCard = Rail.findCard(beads, 1, "work", words, { placeName: "Kitty" })
  expect(childCard.countLabel).toBe("5 of 14")
  expect(childCard.line2).toBe("Background work")
  expect(childCard.line2Accent).toBe(false)
  expect(childCard.line3).toBe("↳ started by claude · root")
  expect(childCard.verb).toBe("open jev in Kitty")
  expect(childCard.escAction).toBe("clear")

  const moveCard = Rail.findCard(beads, 1, "work", words, { placeName: "Zed", hasMoveNote: true })
  expect(moveCard.verb).toBe("show move status")

  const chipCard = Rail.findCard(beads, 2, "work", words)
  expect(chipCard.title).toBe("2 waiting")
  expect(chipCard.line2).toBe("enter answers the newest question")
  expect(chipCard.verb).toBe("answer")

  const stoppedCard = Rail.findCard(beads, 4, "work", words)
  expect(stoppedCard.title).toBe("1 stopped")
  expect(stoppedCard.line2).toBe("crashed")
  expect(stoppedCard.verb).toBe("resume or dismiss")

  expect(Rail.findVerb({ mark: "waiting", askId: "q1" }, "", words)).toBe("answer")
  expect(Rail.findVerb({ mark: "waiting", askId: "q1" }, "Zed", words, { hasMoveNote: true })).toBe("answer")
  expect(Rail.findVerb({ mark: "waiting", askId: null }, "", words, { hasMoveNote: true })).toBe("show move status")
  expect(Rail.findVerb({ mark: "working", folder: "reflex" }, "Zed", words, { hasMoveNote: true })).toBe("show move status")
  expect(Rail.findVerb({ stopped: true }, "", words)).toBe("resume or dismiss")
  expect(Rail.findVerb({ state: true, mark: "idle" }, "", words)).toBe("show all")
  expect(Rail.findVerb({ state: true, mark: "waiting" }, "", words)).toBe("answer")
  expect(Rail.findVerb({ mark: "working", folder: "reflex" }, "", words)).toBe("open terminal")
  expect(Rail.findVerb({ mark: "working", folder: "reflex" }, "Terminal", words)).toBe("open terminal")
  expect(Rail.findVerb({ mark: "working", folder: "reflex" }, "Zed", words)).toBe("open reflex in Zed")
  expect(Rail.findVerb({ starting: true }, "", words)).toBe("")
  expect(Rail.findVerb({ mark: "waiting", askId: "q1", folder: "reflex" }, "", words, { stale: true })).toBe("open terminal")
  expect(Rail.findVerb({ mark: "waiting", askId: "q1", folder: "reflex" }, "Zed", words, { stale: true })).toBe("open reflex in Zed")
  expect(Rail.findVerb({ mark: "working", folder: "reflex" }, "Zed", words, { hasMoveNote: true, stale: true })).toBe("open reflex in Zed")
  expect(Rail.findVerb({ state: true, mark: "waiting" }, "", words, { stale: true })).toBe("")
  expect(Rail.findVerb({ state: true, mark: "idle" }, "", words, { stale: true })).toBe("show all")
  expect(Rail.findCard(beads, 0, "", words, { placeName: "Zed", stale: true }).verb).toBe("open reflex in Zed")
  expect(Rail.findCard(beads, 2, "", words, { stale: true }).verb).toBe("")

  const missCard = Rail.findCard([{ pane: "t9", dim: true }], 0, "nope", words)
  expect(missCard.noMatch).toBe(true)
  expect(missCard.countLabel).toBe("0 of 1")
  expect(missCard.title).toBe("Nothing on the rail matches “nope”")
  expect(missCard.line2).toBe("backspace trims · esc clears")
  expect(missCard.verb).toBe("")
  expect(Rail.findCard([], 0, "", words).title).toBe("No agents on the rail")
})

test("unknown status stays on the bead while drawing as idle, and tooltip explains reporting agents", () => {
  const s = {
    now: 1000,
    agents: [
      agent("t1", "unknown", { kind: "codex" }),
      agent("t2", "idle", { kind: "pi" }),
      agent("t3", "working", { kind: "claude" }),
    ],
    inbox: [],
  }
  const v = plain(Rail.view(s, ["t1", "t2", "t3"], true, null))
  // The rail ranks by state (working before idle), so look beads up by pane.
  expect(v.beads.map((b) => [b.pane, b.mark, b.status])).toEqual([
    ["t3", "working", undefined],
    ["t1", "idle", "unknown"],
    ["t2", "idle", undefined],
  ])
  const at = Object.fromEntries(v.beads.map((b) => [b.pane, b]))

  expect(Rail.statusDetail(["claude", "pi", "pi-fabric"])).toBe(
    "Claude Code, pi and pi-fabric report working, done and questions themselves."
  )
  expect(Rail.statusDetail(["claude", "codex", "pi"])).toBe(
    "Claude Code, pi and pi-fabric report working, done and questions themselves; codex doesn\u2019t yet, so it shows without a status."
  )
  expect(Rail.statusDetail(["opencode", "claude[work]", "codex[team]", "codex", "pi"])).toBe(
    "Claude Code, pi and pi-fabric report working, done and questions themselves; codex, opencode don\u2019t yet, so they show without a status."
  )
  expect(Rail.statusDetail(["codex"], { statusReportsOne: "{quiet} silent" })).toBe("codex silent")

  const words = { idle: "idle", working: "working" }
  expect(Rail.tooltip(at.t1, words, 0, "click: open terminal", ["claude", "codex", "pi"])).toBe(
    "codex \u00b7 herdr \u00b7 idle\nClaude Code, pi and pi-fabric report working, done and questions themselves; codex doesn\u2019t yet, so it shows without a status."
  )
  expect(Rail.tooltip(at.t1, words, 0, "")).toBe(
    "codex \u00b7 herdr \u00b7 idle\nClaude Code, pi and pi-fabric report working, done and questions themselves; codex doesn\u2019t yet, so it shows without a status."
  )
  expect(Rail.tooltip(at.t2, words, 0, "click: open terminal", ["claude", "codex", "pi"])).toBe(
    "pi \u00b7 herdr \u00b7 idle\nclick: open terminal"
  )
  expect(Rail.tooltip(at.t3, words, 0, "", ["claude", "codex", "pi"])).toBe(
    "claude \u00b7 herdr \u00b7 working"
  )

  const profileHarnesses = ["claude[work]", "opencode", "pi"]
  expect(Rail.tooltip(at.t1, words, 0, "click: open terminal", profileHarnesses)).toBe(
    "codex \u00b7 herdr \u00b7 idle\nClaude Code, pi and pi-fabric report working, done and questions themselves; codex, opencode don\u2019t yet, so they show without a status."
  )
  expect(profileHarnesses).toEqual(["claude[work]", "opencode", "pi"])

  const agyBead = plain(Rail.view({ now: 1000, agents: [agent("t4", "unknown", { kind: "agy" })], inbox: [] }, ["t4"], true, null)).beads[0]
  expect(Rail.tooltip(agyBead, words, 0, "", ["claude[work]", "pi"])).toBe(
    "agy \u00b7 herdr \u00b7 idle\nClaude Code, pi and pi-fabric report working, done and questions themselves; agy doesn\u2019t yet, so it shows without a status."
  )

  const aiderBead = plain(Rail.view({ now: 1000, agents: [agent("t5", "unknown", { kind: "aider" })], inbox: [] }, ["t5"], true, null)).beads[0]
  expect(Rail.tooltip(aiderBead, words, 0, "", ["claude[work]", "pi"])).toBe(
    "aider \u00b7 herdr \u00b7 idle\nClaude Code, pi and pi-fabric report working, done and questions themselves; aider doesn\u2019t yet, so it shows without a status."
  )
})

// A move (D7-move): the agent has to be one Reflex resumes by id, reflexd has
// to know its session, and it has to be between turns (HerdrMove.readiness).
test("move: what a move would do with this agent", () => {
  const a = (o) => agent("t1", "idle", { kind: "claude", session: "s-1", ...o })
  expect(Rail.moveReadiness(a(), {}).state).toBe("ready")
  expect(Rail.moveReadiness(a({ status: "done" }), {}).state).toBe("ready")
  expect(Rail.moveReadiness(a({ status: "finished" }), {}).state).toBe("ready")
  const busy = Rail.moveReadiness(a({ status: "working" }), {})
  expect(busy.state).toBe("busy")
  expect(busy.why).toBe("It moves once this turn ends")
  expect(Rail.moveReadiness(a({ status: "blocked" }), {}).state).toBe("busy")
  // The Mac's two refusals, in its words (MoveButton-1.6).
  const kind = Rail.moveReadiness(a({ kind: "hermes" }), {})
  expect(kind.state).toBe("kind")
  expect(kind.why).toBe("Reflex resumes claude, pi, pi-fabric and codex, not hermes")
  const noId = Rail.moveReadiness(a({ session: "" }), {})
  expect(noId.state).toBe("noSession")
  expect(noId.why).toBe("Reflex doesn't know this session's id yet")
  expect(Rail.moveReadiness(null, {}).state).toBe("gone")
  // A locale's words are used when it has them.
  expect(Rail.moveReadiness(a({ status: "working" }), { "move.busy": "Erst nach der Runde" }).why).toBe("Erst nach der Runde")
})

test("move: where an agent can go", () => {
  const machines = [
    { name: "vps", state: "connected" },
    { name: "far", state: "disconnected" },
    { name: "lane-x", state: "connected" },
  ]
  // Here: every machine but this one, an away one marked so it draws dimmed.
  expect(Rail.movePlaces(machines, "", {}).map((p) => p.name + ":" + p.away)).toEqual(["vps:false", "far:true", "lane-x:false"])
  // On another machine: this machine first, then the rest.
  const from = Rail.movePlaces(machines, "vps", {})
  expect(from.map((p) => p.name)).toEqual([".", "far", "lane-x"])
  expect(from[0].label).toBe("")
  expect(Rail.movePlaces(machines, "vps", { "move.here": "hier" })[0].label).toBe("hier")
  expect(plain(Rail.movePlaces(null, "", {}))).toEqual([])
  expect(plain(Rail.movePlaces([null, { name: "" }, { name: 7 }], "", {}))).toEqual([])
})

test("move: the helper's notes, one per pane", () => {
  const text = JSON.stringify({
    t1: { pane: "t1", to: "vps", phase: "copying", note: "Copying ~/proj to vps\u2026", at: 1700000000 },
    "vps/t2": { pane: "vps/t2", to: ".", phase: "failed", note: "didn't move", at: 1700000010 },
    "$(id)": { pane: "$(id)", note: "never" },
    "../etc": { pane: "../etc", note: "never" },
    t3: null,
    t4: { note: 7 },
    t5: { note: "x".repeat(400) },
  })
  const notes = Rail.moveNotes(text)
  expect(Object.keys(notes).sort()).toEqual(["t1", "t4", "t5", "vps/t2"])
  expect(notes.t1.to).toBe("vps")
  expect(notes.t1.phase).toBe("copying")
  expect(Rail.moveNote(notes, "t1")).toBe("Copying ~/proj to vps\u2026")
  expect(Rail.moveNote(notes, "vps/t2")).toBe("didn't move")
  expect(Rail.moveNote(notes, "t4")).toBe("")
  expect(Rail.moveNote(notes, "t5").length).toBe(Rail.MAX_MOVE_NOTE)
  expect(Rail.moveNote(notes, "$(id)")).toBe("")
  expect(Rail.moveNote(notes, "t9")).toBe("")
  // Nothing yet, not JSON, or a list: nothing to draw.
  for (const bad of ["", null, undefined, "not json", "[]", "null", "\"t1\""]) expect(plain(Rail.moveNotes(bad))).toEqual({})
  expect(Rail.moveNote(null, "t1")).toBe("")
})

test("move: queue stepping, file adoption, exit handling, active check, and move Peek", () => {
  const a = (pane, status, o = {}) => agent(pane, status, { kind: "claude", session: "s-" + pane, cwd: "/w/proj", ...o })
  // Multiple ready panes: starts one when !running and keeps the rest queued.
  const s1 = plain(Rail.moveStep({ t1: "vps", t2: "far", t3: "vps" }, [a("t1", "idle"), a("t2", "done"), a("t3", "working")], false, {}))
  expect(s1).toEqual({ queue: { t2: "far", t3: "vps" }, start: { pane: "t1", machine: "vps" }, dropped: [] })
  // While a move is already running, ready panes stay queued instead of being dropped.
  const s2 = plain(Rail.moveStep({ t2: "far", t3: "vps" }, [a("t2", "done"), a("t3", "working")], true, {}))
  expect(s2).toEqual({ queue: { t2: "far", t3: "vps" }, start: null, dropped: [] })
  // Once moveRun finishes, the next ready pane runs and gone/unmovable panes return in dropped.
  const s3 = plain(Rail.moveStep({ t2: "far", t9: "vps", t8: "vps" }, [a("t2", "idle"), a("t8", "idle", { kind: "hermes" })], false, {}))
  expect(s3).toEqual({ queue: {}, start: { pane: "t2", machine: "far" }, dropped: ["t9", "t8"] })

  // Adopting queued entries written by CLI `reflex-move --machine` into moveQueue.
  const cliNotes = Rail.moveNotes(JSON.stringify({
    t1: { pane: "t1", to: "vps", phase: "queued", note: "Moves to vps once this turn ends", at: 1 },
    t2: { pane: "t2", to: "vps", phase: "copying", note: "Copying /w to vps\u2026", at: 2 },
    t3: { pane: "t3", to: "far", phase: "queued", note: "Moves to far once this turn ends", at: 3 },
  }))
  expect(plain(Rail.adoptMoveQueue({}, cliNotes, { t3: true }))).toEqual({ t1: "vps" })
  // Skip active moveRun.pane even if disk still shows stale queued, and drop
  // entries whose disk phase transitioned to failed/moved unless a new queue
  // write is in flight.
  expect(plain(Rail.adoptMoveQueue({ t1: "vps", t2: "vps", t4: "vps" }, {
    t1: { pane: "t1", to: "vps", phase: "queued", note: "q", at: 1 },
    t2: { pane: "t2", to: "vps", phase: "failed", note: "didn't move", at: 2 },
    t4: { pane: "t4", to: "vps", phase: "failed", note: "old", at: 2 },
  }, {}, "t1", { t4: true }))).toEqual({ t4: "vps" })
  expect(Rail.hasActiveMove(cliNotes)).toBe(true)
  expect(Rail.hasActiveMove({ t1: cliNotes.t1 })).toBe(false)

  // Merging in-memory queued moves so the note shows before move.json reloads.
  const merged = plain(Rail.mergeMoveNotes({}, { t1: "vps", t2: "." }, {}, {}))
  expect(merged.t1.note).toBe("Moves to vps once this turn ends")
  expect(merged.t2.note).toBe("Moves to this machine once this turn ends")
  expect(plain(Rail.mergeMoveNotes(cliNotes, { t1: "vps" }, { t1: true }, {})).t1).toBeUndefined()
  // Pending queue write overrides a stale failed note on disk until flushed.
  const requeued = plain(Rail.mergeMoveNotes({
    t1: { pane: "t1", to: "vps", phase: "failed", note: "old failure", at: 1 }
  }, { t1: "vps" }, {}, {}, { t1: true }))
  expect(requeued.t1.phase).toBe("queued")

  // Serialized state-writer queue: queue -> dismiss cancels pending queue and
  // tracks multiple concurrent dismisses without stranding either pane.
  let ops = []
  ops = Rail.moveStateEnqueue(ops, { op: "queue", pane: "t1", machine: "vps" })
  ops = Rail.moveStateEnqueue(ops, { op: "queue", pane: "t2", machine: "far" })
  ops = Rail.moveStateEnqueue(ops, { op: "dismiss", pane: "t1" })
  expect(plain(ops)).toEqual([{ op: "queue", pane: "t2", machine: "far" }, { op: "dismiss", pane: "t1" }])
  expect(plain(Rail.moveStatePending(ops, { op: "dismiss", pane: "t0" }, "dismiss"))).toEqual({ t0: true, t1: true })
  expect(plain(Rail.moveStatePending(ops, null, "queue"))).toEqual({ t2: true })
  ops = Rail.moveStateEnqueue(ops, { op: "queue", pane: "t1", machine: "vps" })
  expect(plain(Rail.moveStatePending(ops, null, "dismiss"))).toEqual({})
  expect(plain(Rail.moveStateDropPane(ops, "t2"))).toEqual([{ op: "queue", pane: "t1", machine: "vps" }])

  // Exit plan: queued re-queues without firing moved notification; only "moved" fires moved;
  // recovered-pane marker on stderr redirects /api/note to the recovered live pane.
  expect(plain(Rail.moveExitPlan(0, "queued\n", "", "t1", "vps", {}))).toEqual({ outcome: "queued", pane: "t1", machine: "vps", why: "" })
  expect(plain(Rail.moveExitPlan(0, "moved\n", "", "t1", "vps", {}))).toEqual({ outcome: "moved", pane: "t1", machine: "vps", why: "" })
  expect(plain(Rail.moveExitPlan(0, "it is already here: nothing to move\n", "", "t1", "vps", {}))).toEqual({ outcome: "noop", pane: "t1", machine: "vps", why: "it is already here: nothing to move" })
  expect(plain(Rail.moveExitPlan(1, "didn't close\n", "", "t1", "vps", {}))).toEqual({ outcome: "failed", pane: "t1", machine: "vps", why: "didn't close" })
  expect(plain(Rail.moveExitPlan(1, "didn't come up\n", "reflex-move: recovered-pane=newS-1\nreflex-move: claude is back\n", "t1", "vps", {})))
    .toEqual({ outcome: "failed", pane: "newS-1", machine: "vps", why: "didn't come up" })
  expect(plain(Rail.moveExitPlan(1, "", "reflex-move: recovered-pane=none\nreflex-move: t1 did not come back\n", "t1", "vps", {})))
    .toEqual({ outcome: "failed", pane: "", machine: "vps", why: "reflex-move: t1 did not come back" })
  // MI-09: reflex-move names the pane it came up as, so the moved notification's [Open terminal] opens it.
  expect(plain(Rail.moveExitPlan(0, "moved\n", "reflex-move: moved-pane=vps/newS-1\n", "t1", "vps", {})))
    .toEqual({ outcome: "moved", pane: "vps/newS-1", machine: "vps", why: "" })
  expect(plain(Rail.moveExitPlan(143, "cancelled\n", "", "t1", "vps", {})))
    .toEqual({ outcome: "noop", pane: "t1", machine: "vps", why: "" })

  // Cancellable phase gate, local place label, and human agent label for move notices.
  expect(Rail.moveCancellablePhase("")).toBe(true)
  expect(Rail.moveCancellablePhase("queued")).toBe(true)
  expect(Rail.moveCancellablePhase("copying")).toBe(true)
  expect(Rail.moveCancellablePhase("closing")).toBe(false)
  expect(Rail.moveCancellablePhase("starting")).toBe(false)
  expect(Rail.moveCancellablePhase("failed")).toBe(false)
  expect(Rail.movePlaceLabel("", {})).toBe("this machine")
  expect(Rail.movePlaceLabel(".", { "move.here": "hier" })).toBe("hier")
  expect(Rail.moveAgentLabel(a("t1", "idle", { kind: "claude", cwd: "/w/proj" }), "t1")).toBe("claude in proj")
  expect(Rail.moveAgentLabel(null, "t1")).toBe("t1")

  // Move Peek card: reachable for idle/working panes with a move note or queued move.
  const st = { agents: [a("t1", "working"), a("vps/t2", "idle")] }
  expect(Rail.hasMoveStatus(cliNotes, {}, "t1")).toBe(true)
  expect(Rail.hasMoveStatus({}, { "vps/t2": "." }, "vps/t2")).toBe(true)
  expect(Rail.hasMoveStatus({}, {}, "t1")).toBe(false)
  const pm = plain(Rail.peekMove(st, "t1", cliNotes, {}))
  expect(pm).toMatchObject({ pane: "t1", via: "move", kind: "claude", head: "claude \u00b7 proj", mark: "working", options: [] })
  expect(Rail.peekMove(st, "t9", {}, {})).toBe(null)

  // Guarded moveStepForState: preserves queued moves on startup, disconnect, and
  // held empty-agent pushes after reflexd restart, and runs once live.
  expect(plain(Rail.moveStepForState({ t1: "vps" }, false, null, null, false, {}))).toEqual({ queue: { t1: "vps" }, start: null, dropped: [] })
  expect(plain(Rail.moveStepForState({ t1: "vps" }, false, null, { beads: [], more: 0 }, false, {}))).toEqual({ queue: { t1: "vps" }, start: null, dropped: [] })
  expect(plain(Rail.moveStepForState({ t1: "vps" }, true, { agents: [] }, { beads: [{ pane: "t1" }], more: 0 }, false, {}))).toEqual({ queue: { t1: "vps" }, start: null, dropped: [] })
  expect(plain(Rail.moveStepForState({ t1: "vps", t2: "far", t9: "vps" }, true, { agents: [a("t1", "idle"), a("t2", "working")] }, null, false, {})))
    .toEqual({ queue: { t2: "far" }, start: { pane: "t1", machine: "vps" }, dropped: ["t9"] })

  // mergeMoveNotes derives queued wording from live agent status when available,
  // and preserves disk --waiting wording when live agents are absent.
  const waitingLive = plain(Rail.mergeMoveNotes({
    t1: { pane: "t1", to: "vps", phase: "queued", note: "Moves to vps once this turn ends", at: 5 }
  }, { t1: "vps", t2: "far" }, {}, {}, {}, [a("t1", "idle"), a("t2", "working")]))
  expect(waitingLive.t1.note).toBe("Waiting to move to vps\u2026")
  expect(waitingLive.t2.note).toBe("Moves to far once this turn ends")
  const waitingDisk = plain(Rail.mergeMoveNotes({
    t1: { pane: "t1", to: "vps", phase: "queued", note: "Waiting to move to vps\u2026", at: 5 }
  }, { t1: "vps" }, {}, {}, {}, null))
  expect(waitingDisk.t1.note).toBe("Waiting to move to vps\u2026")

  // QML & i18n wiring checks: move Peek sync, dropped persistence, cancellable dismiss,
  // distinct moved title/body, stop waiting only during copying, machineList reactive dep.
  const peekQml = fs.readFileSync(new URL("../Peek.qml", import.meta.url), "utf8")
  const barQml = fs.readFileSync(new URL("../BarWidget.qml", import.meta.url), "utf8")
  const serviceQml = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
  const i18nEn = JSON.parse(fs.readFileSync(new URL("../i18n/en.json", import.meta.url), "utf8"))
  expect(peekQml).toContain('panel.phase !== "ask" && panel.phase !== "failed" && panel.phase !== "move"')
  expect(peekQml).toContain('panel.movePhase === "copying" ? panel.t("move.stopWaiting")')
  expect(peekQml).toContain('id: moveNoteRule')
  expect(peekQml).toContain('Rail.colour("machine")')
  const headIdx = peekQml.indexOf('id: headBox')
  const noteIdx = peekQml.indexOf('id: moveNoteRow')
  const qIdx = peekQml.indexOf('id: question')
  expect(headIdx).toBeGreaterThan(-1)
  expect(noteIdx).toBeGreaterThan(headIdx)
  expect(qIdx).toBeGreaterThan(noteIdx)
  expect(barQml).toContain('glyph: "\\uf187"')
  expect(barQml).toContain('rail.machineList && moveReady')
  expect(serviceQml).toContain('if (moveRun.running && moveRun.pane === pane) return "moving"')
  expect(serviceQml).toContain('pane: plan.pane, agent: "reflex"')
  expect(serviceQml).toContain('syncMovePeek()')
  expect(serviceQml).toContain('step.dropped')
  expect(serviceQml).toContain('Rail.moveCancellablePhase')
  expect(serviceQml).toContain('moveRun.signal(15)')
  expect(serviceQml).not.toContain('moveRun.terminate(')
  expect(serviceQml).toContain('if (!connected || !agentState || held) return')
  expect(serviceQml).toContain('connected && agentState && !held && Object.keys(moveQueue).length > 0')
  expect(serviceQml).toContain('Rail.moveStepForState(')
  expect(serviceQml).toContain('"--waiting"')
  expect(serviceQml).toContain('r.state === "gone"')
  expect(serviceQml).toContain('strings.t("notice.movedBody")')
  expect(serviceQml).toContain('var movedNotice = {')
  expect(serviceQml).toContain('ipc: "open" }]')
  expect(i18nEn["menu.moveNone"]).not.toMatch(/boat|instabox/i)
  expect(i18nEn["notice.moved"]).toContain("{agent}")
  expect(i18nEn["notice.movedBody"]).toContain("{from}")
})

test("review round 1: waiting order, cross-fade, preferred place, rail QML wiring", () => {
  const read = (f) => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8")
  const ask = (id, pane, at) => ({ id, kind: "ask", pane, at, title: "t", body: "b" })
  // PK-09: questions follow the rail's waiting order when it is given, the inbox's otherwise.
  const inbox = [ask(1, "a", 3), ask(2, "b", 2), ask(3, "c", 1)]
  const panes = (qs) => qs.map((q) => q.pane)
  expect(panes(Rail.questions(inbox))).toEqual(["a", "b", "c"])
  expect(panes(Rail.questions(inbox, ["c", "a", "b"]))).toEqual(["c", "a", "b"])
  expect(panes(Rail.questions(inbox, ["b", "zz"]))).toEqual(["b", "a", "c"])
  expect(Rail.stepQuestion(inbox, "c", 1, ["c", "a", "b"])).toBe("a")
  expect(Rail.questionIndex(inbox, "b", ["c", "a", "b"])).toBe(2)
  expect(Rail.pinNext(inbox, "c", ["c", "a", "b"])).toBe("a")
  // PK-09: 120 ms content fade only between two questions.
  expect(Rail.crossFades("a#1", "b#2")).toBe(true)
  expect(Rail.crossFades("", "b#2")).toBe(false)
  expect(Rail.crossFades("a#1", "")).toBe(false)
  expect(Rail.crossFades("a#1", "a#1")).toBe(false)
  const peekQml = read("Peek.qml")
  expect(peekQml).toContain("Rail.crossFades(keys.shownKey, panel.codeKey)")
  expect(peekQml).toContain("Style.duration(120)")
  // Tooltip place: never a raw id such as "files" for a machine without Files.
  const remote = { preferred: "attach", targets: [{ id: "attach", kind: "herdr", name: "Open terminal" }, { id: "shell", kind: "terminal", name: "Shell (through hc)" }] }
  expect(plain(Rail.preferredPlace(remote))).toEqual({ id: "attach", kind: "herdr", name: "Open terminal" })
  expect(plain(Rail.preferredPlace({ preferred: "shell", targets: remote.targets })).name).toBe("Shell (through hc)")
  // A preferred place this machine lacks (no Files) falls to the terminal, never a raw id.
  expect(plain(Rail.preferredPlace({ preferred: "files", targets: remote.targets })).id).toBe("attach")
  expect(Rail.preferredPlace(null)).toBe(null)
  expect(Rail.preferredPlace({ targets: [] })).toBe(null)
  expect(read("BarWidget.qml")).toContain("Rail.preferredPlace(list)")
  // RC-06: a bead that leaves fades 160 ms before its cell goes.
  const bar = read("BarWidget.qml")
  expect(bar).toContain("id: leaveTimer")
  expect(bar).toContain("interval: Style.duration(160)")
  expect(bar).toContain("opacity: cell.leaving ? 0")
  // MI-14: "web ↗" is drawn while reflexd is down (boards 11, 17.8), and says why it cannot open.
  const inboxQml = read("Inbox.qml")
  expect(inboxQml).not.toMatch(/id: web\n\s+visible:/)
  expect(inboxQml).toContain("if (panel.down) panel.webWhy = true")
  expect(JSON.parse(read("i18n/en.json"))["inbox.webDown"]).toMatch(/reflexd/)
})

// SettingsView-1.4 / Hotkey-1.1/1.2: the Ask bar's chord, as install.sh
// recorded it in ask-key. There is no Accessibility permission on Linux, so
// what the rail says is the bind, never a trust prompt.
test("ask: the recorded chord, or the state that says why there is none", () => {
  expect(plain(Rail.askBound("SUPER+R\n"))).toEqual({ chord: "SUPER+R", state: "bound" })
  expect(plain(Rail.askBound("SUPER+ALT+R\n"))).toEqual({ chord: "SUPER+ALT+R", state: "bound" })
  // A half-written or reordered file still names the first line only.
  expect(plain(Rail.askBound(" SUPER+ALT+R \nextra"))).toEqual({ chord: "SUPER+ALT+R", state: "bound" })
  for (const s of ["taken", "unasked", "missing", "unread"]) {
    expect(plain(Rail.askBound(s + "\n"))).toEqual({ chord: "", state: s })
  }
  // Nothing claimed from nothing, or from a word nobody wrote.
  expect(plain(Rail.askBound(""))).toEqual({ chord: "", state: "" })
  expect(plain(Rail.askBound(null))).toEqual({ chord: "", state: "" })
  expect(plain(Rail.askBound("whatever\n"))).toEqual({ chord: "", state: "" })
  // Named Hyprland keys (such as free binds in MAP.md) are valid chords too.
  for (const c of ["SUPER+SEMICOLON", "SUPER+APOSTROPHE", "SUPER+SPACE", "SUPER+F12", "SUPER+KP_ENTER"]) {
    expect(plain(Rail.askBound(c + "\n"))).toEqual({ chord: c, state: "bound" })
    expect(Rail.askChordOf(c)).toBe(c)
  }
  // A chord this does not read is not passed through to a tooltip as if it were.
  expect(Rail.askChordOf("super+r")).toBe("")
  expect(Rail.askChordOf("super+semicolon")).toBe("")
  expect(Rail.askChordOf("SUPER + R")).toBe("")
  expect(Rail.askChordOf("SUPER+")).toBe("")
  expect(Rail.askChordOf("SUPER+_")).toBe("")
  expect(Rail.askChordOf("SUPER+R")).toBe("SUPER+R")
})

test("ask: the tooltip names the chord, the count after it, plain when none", () => {
  const en = JSON.parse(fs.readFileSync(new URL("../i18n/en.json", import.meta.url), "utf8"))
  // The catalog says where the chord sits: a fill call without {chord} leaves
  // it on screen, and a string that does not ask for one never names a key.
  expect(en.askTip).toContain("{chord}")
  expect(Rail.askTip(en, "SUPER+R", "")).toBe("Ask Reflex \u00b7 SUPER+R \u00b7 right-click: the inbox")
  expect(Rail.askTip(en, "SUPER+SEMICOLON", "")).toBe("Ask Reflex \u00b7 SUPER+SEMICOLON \u00b7 right-click: the inbox")
  expect(Rail.askTip(en, "SUPER+ALT+R", "3 for you: 2 questions")).toBe(
    "Ask Reflex \u00b7 SUPER+ALT+R \u00b7 right-click: the inbox \u00b7 3 for you: 2 questions")
  // No chord bound: the plain sentence, with no gap and no stray braces.
  expect(Rail.askTip(en, "", "")).toBe("Ask Reflex \u00b7 right-click: the inbox")
  expect(Rail.askTip(en, "", "1 question")).toBe("Ask Reflex \u00b7 right-click: the inbox \u00b7 1 question")
  // A state word is not a chord.
  expect(Rail.askTip(en, "taken", "")).toBe("Ask Reflex \u00b7 right-click: the inbox")
  expect(Rail.askTip({}, "SUPER+R", "")).toBe("Ask Reflex \u00b7 SUPER+R \u00b7 right-click: the inbox")
  expect(Rail.askTip(null, "", "")).toBe("Ask Reflex \u00b7 right-click: the inbox")
})

test("freeze: keeps snapshot order, drops gone beads, and adds new keys before the stopped ring", () => {
  const initial = [
    agent("t1", "idle"),
    agent("t2", "working"),
    agent("t3", "blocked"),
  ]
  const stopped = [{ pane: "s1", folder: "app", kind: "pi", why: "restart", atMs: 100 }]
  const base = plain(Rail.view({ agents: initial, inbox: [] }, Rail.order([], initial), true, null, [], stopped))
  expect(base.beads.map((b) => Rail.beadKey(b))).toEqual(["t3", "t2", "t1", "stopped"])
  const snapshot = base.beads.map((b) => Rail.beadKey(b))

  // t1 turns blocked (would normally move to front) and t3 turns idle; t2 disappears; t4 arrives.
  const changed = [
    agent("t1", "blocked"),
    agent("t3", "idle"),
    agent("t4", "working"),
  ]
  // Unfrozen reorders to ranked order (t1 waiting first, then t4 working, t3 idle).
  const unfrozen = plain(Rail.view({ agents: changed, inbox: [] }, Rail.order([], changed), true, null, [], stopped))
  expect(unfrozen.beads.map((b) => Rail.beadKey(b))).toEqual(["t1", "t4", "t3", "stopped"])

  // Frozen keeps snapshot order (t3 then t1), drops t2, inserts t4 before stopped ring.
  const frozen = plain(Rail.view({ agents: changed, inbox: [] }, Rail.order([], changed), true, null, [], stopped, [], [], null, "", snapshot))
  expect(frozen.beads.map((b) => Rail.beadKey(b))).toEqual(["t3", "t1", "t4", "stopped"])

  // Fresh ring appended if stopped was empty when snapshot was taken, plus start/chip keys.
  const noRing = plain(Rail.freeze([
    { pane: "t4", mark: "working" },
    { pane: "", key: "start:1", starting: true, mark: "working" },
    { pane: "", state: true, mark: "done", count: 2 },
    { pane: "", stopped: true, count: 1, mark: "stopped" },
    { pane: "t1", mark: "idle" },
  ], ["t1", "state:done"]))
  expect(noRing.map((b) => Rail.beadKey(b))).toEqual(["t1", "state:done", "t4", "start:1", "stopped"])
})

test("folding: past 12, idle and done fold first, then working, then waiting", () => {
  // 8 agents -> individual beads
  const eight = [
    agent("w1", "blocked"),
    agent("r1", "working"),
    agent("r2", "working"),
    agent("d1", "done"),
    agent("i1", "idle"),
    agent("i2", "idle"),
    agent("i3", "idle"),
    agent("i4", "idle"),
  ]
  const v0 = plain(Rail.view({ agents: eight, inbox: [] }, Rail.order([], eight), true))
  expect(v0.beads.every((b) => !b.state)).toBe(true)
  expect(v0.beads.length).toBe(8)

  const twelve = eight.concat([agent("i5", "idle"), agent("i6", "idle"), agent("i7", "idle"), agent("i8", "idle")])
  const v12 = plain(Rail.view({ agents: twelve, inbox: [] }, Rail.order([], twelve), true))
  expect(v12.beads.length).toBe(12)
  expect(v12.beads.every((b) => !b.state)).toBe(true)

  const thirteen = twelve.concat([agent("i9", "idle")])
  const v13 = plain(Rail.view({ agents: thirteen, inbox: [] }, Rail.order([], thirteen), true))
  expect(v13.beads.map((b) => b.state ? b.mark + ":" + b.count : b.pane)).toEqual([
    "w1", "r1", "r2", "done:1", "idle:9",
  ])

  // 14 agents (2 waiting, 4 working, 3 done, 5 idle): 6 beads, then chips 3 and 5
  const fourteen = []
  for (let i = 1; i <= 2; i++) fourteen.push(agent("w" + i, "blocked"))
  for (let i = 1; i <= 4; i++) fourteen.push(agent("r" + i, "working"))
  for (let i = 1; i <= 3; i++) fourteen.push(agent("d" + i, "done"))
  for (let i = 1; i <= 5; i++) fourteen.push(agent("i" + i, "idle"))
  const v1 = plain(Rail.view({ agents: fourteen, inbox: [] }, Rail.order([], fourteen), true))
  expect(v1.beads.map((b) => b.state ? b.mark + ":" + b.count : b.pane + ":" + b.mark)).toEqual([
    "w1:waiting", "w2:waiting", "r1:working", "r2:working", "r3:working", "r4:working", "done:3", "idle:5",
  ])

  // 7 waiting + 6 working: working folds only once both pass 12
  const heavy = Array.from({ length: 7 }, (_, i) => agent("w" + (i + 1), "blocked")).concat(Array.from({ length: 6 }, (_, i) => agent("r" + (i + 1), "working")))
  const vh = plain(Rail.view({ agents: heavy, inbox: [] }, Rail.order([], heavy), true))
  expect(vh.beads.map((b) => b.state ? b.mark + ":" + b.count : b.pane.charAt(0))).toEqual(["w", "w", "w", "w", "w", "w", "w", "working:6"])

  // 14 waiting + mixed + start -> start bead counted into working chip
  const waits = Array.from({ length: 14 }, (_, i) => agent("w" + (i + 1), "blocked"))
  const mixed = waits.concat([agent("r1", "working"), agent("d1", "done"), agent("i1", "idle")])
  const starting = [{ id: "9", at: 1, kind: "claude", folder: "app", machine: "" }]
  const v4 = plain(Rail.view({ agents: mixed, inbox: [] }, Rail.order([], mixed), true, null, starting))
  expect(v4.beads.map((b) => b.state ? b.mark + ":" + b.count : (b.key || b.pane))).toEqual([
    "waiting:14", "working:2", "done:1", "idle:1",
  ])
})

test("newestWaiting: picks youngest waiting pane even when waiting beads are folded", () => {
  const agents = []
  const inbox = []
  for (let i = 1; i <= 14; i++) {
    const pane = "w" + i
    agents.push(agent(pane, "blocked"))
    inbox.push({ id: i, kind: "ask", pane, at: 1000 + i * 10, options: [{ key: "1", label: "Yes" }] })
  }
  const state = { now: 2000, agents, inbox }
  const ord = Rail.order([], agents)
  // Highest `at` (1140) is youngest wait -> smallest waitedMs (860) -> w14.
  expect(Rail.newestWaiting(state, ord, [])).toBe("w14")
  // Ties without ask.at follow rail order (recents first, then ord).
  const tiedState = {
    agents: [agent("w1", "blocked"), agent("w2", "blocked")],
    inbox: [
      { id: 1, kind: "ask", pane: "w1", options: [{ key: "1", label: "Yes" }] },
      { id: 2, kind: "ask", pane: "w2", options: [{ key: "1", label: "Yes" }] },
    ],
  }
  expect(Rail.newestWaiting(tiedState, ["w1", "w2"], ["w2"])).toBe("w2")
})

test("identity: subOf formats valid profiles and rejects bad profile names", () => {
  const now = 1700000000000
  const rows = Rail.stoppedRows([
    stoppedRow({ pane: "vps/t8", kind: "claude", cwd: "/home/u/api", why: "signaled", at: String(now - 14 * 60 * 1000), profile: "work" }),
    stoppedRow({ pane: "t9", kind: "claude", cwd: "/home/u/api", why: "signaled", at: String(now - 14 * 60 * 1000), profile: "wo rk" }),
    stoppedRow({ pane: "t10", kind: "claude", cwd: "/home/u/api", why: "signaled", at: String(now - 14 * 60 * 1000), profile: "-bad" }),
  ])
  expect(Rail.subOf(rows[0], ["crashed", "14 min ago"])).toBe("claude[work] \u00b7 api \u00b7 crashed \u00b7 14 min ago")
  expect(Rail.subOf(rows[1], ["crashed", "14 min ago"])).toBe("claude \u00b7 api \u00b7 crashed \u00b7 14 min ago")
  expect(Rail.subOf(rows[2], ["crashed", "14 min ago"])).toBe("claude \u00b7 api \u00b7 crashed \u00b7 14 min ago")
})

test("identity: startedBy uses starter spec and folder, and group runs follow drawn starters", () => {
  const agents = [
    agent("p1", "working", { kind: "pi", cwd: "/home/u/reflex", title: "Root task title" }),
    agent("c1", "idle", { parent: "p1", kind: "claude", cwd: "/home/u/api", title: "Child" }),
    agent("alone", "idle", { kind: "pi", cwd: "/home/u/docs" }),
  ]
  const v = plain(Rail.view({ agents, inbox: [] }, Rail.order([], agents), true))
  expect(v.beads.map((b) => [b.pane, b.group || "", b.startedBy])).toEqual([
    ["p1", "p1", ""],
    ["c1", "p1", "pi \u00b7 reflex"],
    ["alone", "", ""],
  ])
  expect(plain(Rail.groupRuns(v.beads))).toEqual([{ group: "p1", start: 0, end: 1 }])

  // Siblings whose starter is not drawn draw as separate beads with no link.
  const sibs = [
    agent("w1", "working", { parent: "s1", kind: "claude", cwd: "/home/u/api" }),
    agent("w2", "working", { parent: "s1", kind: "claude", cwd: "/home/u/web" }),
  ]
  const fv = plain(Rail.view({ agents: sibs, inbox: [] }, Rail.order([], sibs), true))
  expect(fv.beads[0].pane).toBe("w1")
  expect(fv.beads[1].pane).toBe("w2")
  expect(fv.beads[0].group).toBeUndefined()
  expect(fv.beads[1].group).toBeUndefined()
  expect(fv.beads[0].startedBy).toBe("")
  expect(plain(Rail.groupRuns(fv.beads))).toEqual([])
  // Disconnected frozen group runs only link contiguous same-group segments.
  expect(plain(Rail.groupRuns([
    { pane: "p1", group: "p1" },
    { pane: "c1", group: "p1" },
    { pane: "x", group: "" },
    { pane: "c2", group: "p1" },
  ]))).toEqual([{ group: "p1", start: 0, end: 1 }])
})

test("identity: two-line tooltips cover profiles, children, waiting children, away, and questions", () => {
  const words = {
    working: "working",
    waiting: "waiting",
    startedBy: "started by {title}",
    away: "{machine} isn\u2019t connected. This is what it last showed.",
  }
  const agents = [
    agent("p1", "working", { kind: "pi", cwd: "/p/reflex", title: "Lead" }),
    agent("c1", "working", { parent: "p1", kind: "claude", profile: "tom", cwd: "/p/api" }),
    agent("c2", "blocked", { parent: "p1", kind: "claude", cwd: "/p/reflex" }),
    agent("vps/r1", "working", { kind: "claude", profile: "tom", cwd: "/p/api" }),
  ]
  const state = {
    now: 120000,
    agents,
    inbox: [{ id: 1, kind: "ask", pane: "c2", at: 0, body: "Run the e2e suite too?\n1. Yes\n2. No\n", options: [{ key: "1", label: "Yes" }] }],
  }
  const v = plain(Rail.view(state, Rail.order([], agents), true, null, [], [], [], [{ name: "vps", state: "disconnected" }]))
  const byPane = Object.fromEntries(v.beads.map((b) => [b.pane, b]))
  const hint = "click: open terminal \u00b7 right-click: more"

  // Normal profiled agent (local and remote): two lines with hint on line 2.
  const remoteTip = Rail.tooltip(byPane["vps/r1"], words, 0, hint)
  expect(remoteTip.split("\n")).toEqual([
    "claude[tom] \u00b7 api \u00b7 vps \u00b7 working",
    "vps isn\u2019t connected. This is what it last showed.",
  ])
  const profTip = Rail.tooltip({ kind: "claude", spec: "claude[tom]", folder: "reflex", machine: "", mark: "working" }, words, 0, hint)
  expect(profTip.split("\n")).toEqual(["claude[tom] \u00b7 reflex \u00b7 working", hint])

  // Non-waiting child: line 2 is started by pi · reflex.
  expect(Rail.tooltip(byPane.c1, words, 0, hint).split("\n")).toEqual([
    "claude[tom] \u00b7 api \u00b7 working",
    "started by pi \u00b7 reflex",
  ])

  // Waiting child with question: started-by moves to line 1 end, question owns line 2.
  const pk = Rail.peek(state, "c2")
  const waitChildTip = Rail.tooltip(byPane.c2, words, 0, "click: answer it \u00b7 right-click: more", [], pk.question)
  expect(waitChildTip.split("\n")).toEqual([
    "claude \u00b7 reflex \u00b7 waiting 2m \u00b7 started by pi \u00b7 reflex",
    "Run the e2e suite too?",
  ])

  // Waiting child without question falls back to hint on line 2 (no duplicate started-by).
  expect(Rail.tooltip(byPane.c2, words, 0, "click: answer it \u00b7 right-click: more", [], "").split("\n")).toEqual([
    "claude \u00b7 reflex \u00b7 waiting 2m \u00b7 started by pi \u00b7 reflex",
    "click: answer it \u00b7 right-click: more",
  ])
})

test("identity: QML wiring matches Board 17.2 header, link line, tooltip question, and Inbox indent", () => {
  const peekQml = fs.readFileSync(new URL("../Peek.qml", import.meta.url), "utf8")
  const barQml = fs.readFileSync(new URL("../BarWidget.qml", import.meta.url), "utf8")
  const inboxQml = fs.readFileSync(new URL("../Inbox.qml", import.meta.url), "utf8")

  expect(peekQml).not.toContain("profileChip")
  expect(peekQml).toContain("id: headKind")
  expect(peekQml).toContain("id: headProfile")
  expect(peekQml).toContain("id: headFolder")
  expect(peekQml).toContain("panel.v.listed === true")

  expect(barQml).toContain("Rail.groupRuns(")
  expect(barQml).toContain("g === prevG ? 3 : 6")
  expect(barQml).toContain("Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.28)")
  expect(barQml).toContain("Rail.peek(rail.agentState, bead.pane)")
  expect(barQml).toContain("id: menuProfile")

  expect(inboxQml).toContain("* 16 : 0")
  expect(inboxQml).toContain("color: panel.secondary")
})

test("slowLine: the three calls the Mac times, and the give-up", () => {
  expect(Rail.slowLine("POST", "/api/send", 1999, false)).toBe("")
  expect(Rail.slowLine("POST", "/api/send", 2000, false)).toBe("reflexd took 2.0 s to accept a send")
  expect(Rail.slowLine("POST", "/api/send", 3449, false)).toBe("reflexd took 3.4 s to accept a send")
  expect(Rail.slowLine("POST", "/api/spawn", 2500, false)).toBe("reflexd took 2.5 s to accept a spawn")
  expect(Rail.slowLine("POST", "/api/resume", 9000, false)).toBe("reflexd took 9.0 s to accept a resume")
  // A routing call is slow by design: not one of the three, so it says nothing.
  expect(Rail.slowLine("GET", "/api/state", 5000, false)).toBe("")
  expect(Rail.slowLine("POST", "/api/candidates", 5000, false)).toBe("")
  // The 90 s give-up is news whatever the call was.
  expect(Rail.slowLine("GET", "/api/state", 90000, true)).toBe("reflexd gave no answer to GET /api/state in 90 s")
  expect(Rail.slowLine("POST", "/api/send", 90000, true)).toBe("reflexd gave no answer to POST /api/send in 90 s")
  // A query string is dropped, so the route is what the line names.
  expect(Rail.slowLine("POST", "/api/send?x=1", 2000, false)).toBe("reflexd took 2.0 s to accept a send")
  expect(Rail.slowLine("GET", "/api/state?limit=80", 90000, true)).toBe("reflexd gave no answer to GET /api/state in 90 s")
  expect(Rail.slowLine("POST", "/api/send?x=1", 2000, false)).not.toContain("x=1")
  // Junk in never grows a line.
  expect(Rail.slowLine(undefined, undefined, undefined, false)).toBe("")
  expect(Rail.slowLine("POST", "/api/send", NaN, false)).toBe("")
})

test("a ⋯ menu row runs by one rule for the key and the click: faded rows and a second Restart do not", () => {
  const row = (id, dim = false) => ({ id, dim })
  for (const id of ["restart", "log", "quit"]) expect(Rail.daemonRowRuns(row(id), "")).toBe(true)
  for (const id of ["overnight", "pair"]) expect(Rail.daemonRowRuns(row(id), "")).toBe(false)
  expect(Rail.daemonRowRuns(row("quit", true), "restarting")).toBe(false)
  expect(Rail.daemonRowRuns(row("log", true), "restarting")).toBe(false)
  expect(Rail.daemonRowRuns(row("restart"), "restarting")).toBe(false)
  // Back or failed: Restart can run again.
  expect(Rail.daemonRowRuns(row("restart"), "back")).toBe(true)
  expect(Rail.daemonRowRuns(row("restart"), "failed")).toBe(true)
  // A row nobody knows, or none at all, runs nothing.
  expect(Rail.daemonRowRuns(row("nope"), "")).toBe(false)
  expect(Rail.daemonRowRuns(null, "")).toBe(false)
  expect(Rail.daemonRowRuns(undefined, "restarting")).toBe(false)
})

test("badgeTip builds Mac single-badge tooltip and badgeSplit is removed", () => {
  expect(Rail.badgeSplit).toBeUndefined()
  const words = {
    both: "{n} for you: {questions}, {posts} \u00b7 click the {n} for the inbox",
    questions: "{n} for you: {questions} \u00b7 click the {n} for the inbox",
    posts: "{n} for you: {posts} \u00b7 click the {n} for the inbox",
    questionOne: "1 question", questionMany: "{n} questions",
    postOne: "1 post", postMany: "{n} posts",
  }
  expect(Rail.badgeTip(3, 1, 2, words)).toBe("3 for you: 1 question, 2 posts \u00b7 click the 3 for the inbox")
  expect(Rail.badgeTip(1, 1, 0, words)).toBe("1 for you: 1 question \u00b7 click the 1 for the inbox")
  expect(Rail.badgeTip(2, 0, 2, words)).toBe("2 for you: 2 posts \u00b7 click the 2 for the inbox")
  expect(Rail.badgeTip(0, 0, 0, words)).toBe("")
})

test("active claude --bg sessions draw as working beads in the rail and idle folds past MAX_BEADS", () => {
  const pasts = [
    { id: "bg1", agent: "claude", profile: "work", spec: "claude[work]", folder: "app", cwd: "/p/app", machine: "", title: "Background build", state: "running" },
    { id: "bg2", agent: "claude", profile: "", spec: "claude", folder: "old", cwd: "/p/old", machine: "", title: "Stopped bg", state: "background" },
    { id: "../bad", agent: "claude", spec: "claude", folder: "bad", cwd: "/p/bad", machine: "", state: "running" },
  ]
  const v = plain(Rail.view({ agents: [agent("t1", "idle")], inbox: [] }, ["t1"], true, null, null, null, null, null, null, "", null, pasts))
  expect(v.beads.map((b) => [b.key || b.pane, b.mark, !!b.bg, b.sessionId || ""])).toEqual([
    ["t1", "idle", false, ""],
    ["bg:bg1", "working", true, "bg1"],
  ])
  const twelve = Array.from({ length: 12 }, (_, i) => agent("t" + (i + 1), "idle"))
  const v13 = plain(Rail.view({ agents: twelve, inbox: [] }, Rail.order([], twelve), true, null, null, null, null, null, null, "", null, pasts))
  expect(v13.beads.map((b) => (b.key || b.pane) + ":" + b.mark + ":" + (b.count || 0))).toEqual(["bg:bg1:working:0", "state:idle:idle:12"])
})

test("optimistic close hides bead immediately and restores only when API fails", () => {
  const s = {
    agents: [agent("t1", "working"), agent("t2", "idle")],
    inbox: [
      { id: 1, kind: "ask", pane: "t1", options: [{ key: "1", label: "Yes" }] },
      { id: 2, kind: "route", pane: "t1", options: [{ key: "1", label: "Yes" }] },
    ],
  }
  let c = Rail.closingStart({}, "t1", 1000)
  const hidden = plain(Rail.withoutClosing(s, c))
  expect(hidden.agents.map((a) => a.pane)).toEqual(["t2"])
  expect(hidden.inbox.map((i) => i.id)).toEqual([2])
  // API failed -> drop from closing map restores t1.
  c = Rail.closingDrop(c, "t1")
  expect(plain(Rail.withoutClosing(s, c)).agents.map((a) => a.pane)).toEqual(["t1", "t2"])
  // API confirmed -> expires once reflexd drops t1 or after 15s cap.
  c = Rail.closingConfirm(Rail.closingStart({}, "t1", 1000), "t1")
  expect(Object.keys(Rail.closingPrune(c, [agent("t1", "working")], 5000))).toEqual(["t1"])
  expect(Object.keys(Rail.closingPrune(c, [agent("t2", "idle")], 5000))).toEqual([])
  expect(Object.keys(Rail.closingPrune(c, [agent("t1", "working")], 17000))).toEqual([])
})

test("QML parity wiring: hover labels, single badge, restored Paper boards, cut surfaces absent, and zero bare animation durations", () => {
  const en = JSON.parse(fs.readFileSync(new URL("../i18n/en.json", import.meta.url), "utf8"))
  expect([en["waiting"], en["working"], en["done"], en["idle"]]).toEqual(["waiting", "working", "done", "idle"])
  expect(en["hover.waiting"]).toBeUndefined()
  expect(en["rail.empty"]).toBeUndefined()
  expect(en["daemon.pair"]).toBeUndefined()
  expect(en["daemon.quit"]).toBe("Quit Reflex")
  const barQml = fs.readFileSync(new URL("../BarWidget.qml", import.meta.url), "utf8")
  const peekQml = fs.readFileSync(new URL("../Peek.qml", import.meta.url), "utf8")
  const svcQml = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
  const inboxQml = fs.readFileSync(new URL("../Inbox.qml", import.meta.url), "utf8")
  const askQml = fs.readFileSync(new URL("../AskBar.qml", import.meta.url), "utf8")
  expect(barQml).toContain('strings.t("waiting")')
  expect(barQml).toContain("Rail.badgeTip")
  expect(barQml).not.toContain("emptyRailBox")
  expect(barQml).not.toContain("badgeSplit")
  expect(askQml).not.toContain("machineSetup")
  expect(barQml).toContain("busWaiting")
  expect(barQml).toContain("waitSlot")
  expect(barQml).toContain("keysPanel")
  expect(barQml).toContain("railFindArea")
  expect(barQml).toContain("rail.openStopped(screenName)")
  expect(barQml).toContain("root.vertical")
  expect(peekQml).toContain("pinCap")
  expect(peekQml).toContain("pinTip")
  expect(peekQml).toContain("emptyBox")
  expect(peekQml).toContain("yieldHit")
  expect(peekQml).toContain("stoppedColumn")
  expect(peekQml).toContain("gateRule")
  expect(peekQml).not.toContain("gateSettings")
  expect(peekQml).not.toContain("decVeto")
  expect(peekQml).toContain("PanelSeparator")
  expect(peekQml).toContain("PanelToolTip")
  expect(peekQml).toContain("readonly property bool isLong:")
  expect(peekQml).not.toContain("readonly property bool long:")
  // yieldHit must live outside Column { id: column } so Column never warns on anchors.
  const colEnd = peekQml.indexOf("id: yieldHit")
  const colStart = peekQml.indexOf("id: column")
  expect(colEnd).toBeGreaterThan(colStart)
  expect(svcQml).toContain("busListen")
  expect(svcQml).toContain("gatePathProbe")
  expect(svcQml).toContain("moveTell")
  expect(svcQml).toContain("startFind")
  expect(svcQml).not.toContain("pairPhone")
  expect(svcQml).toContain("quitReflex")
  expect(inboxQml).not.toContain("rail.pairPhone()")
  expect(inboxQml).toContain("PanelSeparator")
  expect(inboxQml).toContain("rowItem.rowData")
  expect(askQml).toContain("dryRoute")
  expect(askQml).toContain("dryRetryTimer")
  expect(askQml).toContain("hasRemoteMove")
  expect(askQml).toContain("service.moveTell")
  expect(askQml).toContain("!Style.reduceMotion")
  for (const f of ["AskBar.qml", "BarWidget.qml", "Bead.qml", "Peek.qml"]) {
    const qml = fs.readFileSync(new URL("../" + f, import.meta.url), "utf8")
    expect(qml).not.toMatch(/^\s*duration:\s*[0-9]+\s*$/m)
  }
})

test("notifyPrefsOf parses settings.json notification booleans safely", () => {
  expect(Rail.notifyPrefsOf("")).toEqual({ waiting: true, done: true, posts: true })
  expect(Rail.notifyPrefsOf("{bad json")).toEqual({ waiting: true, done: true, posts: true })
  expect(Rail.notifyPrefsOf(JSON.stringify({ notifyWaiting: false, notifyDone: true, notifyPosts: false }))).toEqual({
    waiting: false,
    done: true,
    posts: false,
  })
  expect(Rail.notifyPrefsOf(JSON.stringify({ notifyWaiting: 0, notifyDone: "false" }))).toEqual({
    waiting: true,
    done: true,
    posts: true,
  })
  const svcQml = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
  expect(svcQml).toContain("Rail.notifyPrefsOf")
  expect(svcQml).toContain("root.notifyWaiting")
  expect(svcQml).toContain("root.notifyDone")
  expect(svcQml).toContain("root.notifyPosts")
})

test("dotsLabel: past five questions the row reads '2 of 7'", () => {
  expect(Rail.dotsLabel(7, 1)).toBe("2 of 7")
  expect(Rail.dotsLabel(7, 6)).toBe("7 of 7")
  expect(Rail.dotsLabel(7, -1)).toBe("1 of 7")
  expect(Rail.dotsLabel(5, 1)).toBe("")
  expect(Rail.dotsLabel(0, 0)).toBe("")
})

test("route choices split into glyph, place and likelihood (board 17.7)", () => {
  const out = plain(Rail.routeOptions([
    { key: "1", label: "\u2192 pi \u00b7 reflex (62%)", keys: null },
    { key: "2", label: "new pi in jev-fabric (9%)", keys: null },
    { key: "3", label: "pi in herdr", keys: null },
  ]))
  expect(out).toEqual([
    { key: "1", label: "pi \u00b7 reflex", keys: null, glyph: "\uf061", pct: "62%" },
    { key: "2", label: "New pi in jev-fabric", keys: null, glyph: "\uf067", pct: "9%" },
    { key: "3", label: "pi in herdr", keys: null },
  ])
})

test("gateUndoFor and gateUndoLine count down a TUI approval", () => {
  const status = { pendingUndo: [{ pane: "t7", until: 12000, leftMs: 2000, reason: "harmless check" }] }
  const u = Rail.gateUndoFor(status, "t7", 10000)
  expect(plain(u)).toEqual({ pane: "t7", leftMs: 2000, reason: "harmless check" })
  expect(Rail.gateUndoLine(u)).toBe("Permission Guard approves in 2 s \u00b7 harmless check")
  expect(Rail.gateUndoLine(Rail.gateUndoFor(status, "t7", 11500))).toBe("Permission Guard approves in 1 s \u00b7 harmless check")
  expect(Rail.gateUndoFor(status, "t7", 12000)).toBe(null)
  expect(Rail.gateUndoFor(status, "t8", 10000)).toBe(null)
  expect(Rail.gateUndoFor({}, "t7", 10000)).toBe(null)
  expect(Rail.gateUndoLine(null)).toBe("")
})

test("peekGate: a working agent with a deferred command gets the two-row card", () => {
  const state = { now: 1000, inbox: [], agents: [{ pane: "t7", kind: "claude", status: "working", cwd: "/home/u/reflex" }] }
  const log = { events: [{ id: "a", at: 900, pane: "t7", verdict: "defer", rawVerdict: "defer", command: "rm -rf ~/.config", reason: "destructive" }] }
  const v = plain(Rail.peekGate(state, "t7", log))
  expect(v.via).toBe("gate")
  expect(v.question).toBe("rm -rf ~/.config")
  expect(v.options.map((o) => [o.key, o.label])).toEqual([["1", "Let it run when the turn ends"], ["2", "Veto: never run it"]])
  expect(Rail.peekGate(state, "t7", { events: [] })).toBe(null)
  expect(Rail.peekGate({ ...state, agents: [{ ...state.agents[0], status: "idle" }] }, "t7", log)).toBe(null)
  const shadow = { events: [{ ...log.events[0], shadow: true }] }
  expect(Rail.peekGate(state, "t7", shadow)).toBe(null)
})

test("gateTip keeps the guard's last word on a bead", () => {
  const blocked = Rail.gateEvent({ at: 1000, pane: "t7", verdict: "reject_hard", rawVerdict: "reject_hard", command: "rm -rf ~/.config", away: true })
  expect(Rail.gateTip(blocked, 1000 + 9 * 60000)).toBe("Blocked while you were away: rm -rf ~/.config \u00b7 9m")
  const deferred = Rail.gateEvent({ at: 1000, pane: "t7", verdict: "defer", rawVerdict: "defer", command: "git push" })
  expect(Rail.gateTip(deferred, 1000 + 60000)).toBe("Deferred by Permission Guard: git push \u00b7 1m")
  expect(Rail.gateTip(Rail.gateEvent({ at: 1, pane: "t7", verdict: "approve" }), 5)).toBe("")
  expect(Rail.gateTip(null, 5)).toBe("")
})

test("Peek wiring (boards 13, 17.5-17.7): undo key, 2 of 7, clear tooltips, route anchor, gate card, no Settings controls", () => {
  const peekQml = fs.readFileSync(new URL("../Peek.qml", import.meta.url), "utf8")
  const barQml = fs.readFileSync(new URL("../BarWidget.qml", import.meta.url), "utf8")
  const svcQml = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
  const en = JSON.parse(fs.readFileSync(new URL("../i18n/en.json", import.meta.url), "utf8"))
  expect(peekQml).toContain("peek.clearRouteTip")
  expect(peekQml).toContain("countLabel")
  expect(peekQml).toContain("peek.clearing")
  expect(peekQml).toContain("gateUndoLine")
  expect(peekQml).not.toContain("hookRows")
  expect(peekQml).not.toContain("gateModeRows")
  expect(svcQml).toContain('key === "u"')
  expect(svcQml).toContain('via === "gate"')
  expect(svcQml).toContain("gateOnPathKnown && !Rail.gateOnPath")
  expect(barQml).toContain("routeAnchor")
  expect(barQml).toContain("Behavior on peekX")
  for (const k of ["peek.clearTip", "peek.clearRouteTip", "peek.clearing", "peek.nOfM", "peek.sendThere", "peek.tabWord", "peek.shiftTabWord", "gate.approvesIn", "gate.letRun", "tip.cleared"]) {
    expect(typeof en[k]).toBe("string")
  }
  expect(en["peek.nextQuestionShift"]).toBeUndefined()
})

test("bead indices map to live repeater rows while a leaving bead fades", () => {
  expect(plain(Rail.liveRows([false, true, false, false]))).toEqual([0, 2, 3])
  expect(plain(Rail.liveRows([true, true]))).toEqual([])
  expect(plain(Rail.liveRows([false, false]))).toEqual([0, 1])
  expect(plain(Rail.liveRows(undefined))).toEqual([])
  const bar = fs.readFileSync(new URL("../BarWidget.qml", import.meta.url), "utf8")
  expect(bar).toContain("Rail.liveRows(flags)")
  expect(bar).toContain("beadRepeater.itemAt(rows[i])")
  expect(bar).toContain("root.liveRowList()[root.rail.beadSelAt] === cell.index")
  expect(bar).not.toMatch(/beadRepeater\.itemAt\((peekIndex|menuIndex|keysIndex)\)/)
})

// keyTarget: the row a key acts on, one function for all four lists
// ----------------------------------------------------------------
// The *KeyOn verbs refuse a key whose row is not the one named; the key
// handlers are run below, side by side, so the two cannot drift.
const askSource = fs.readFileSync(new URL("../Ask.js", import.meta.url), "utf8").replace(/^\.pragma library\s*/, "").replace(/^\.import "Rail\.js" as Rail\s*$/m, "")
const askSandbox = { module: { exports: {} }, Rail }
vm.runInNewContext(askSource, askSandbox, { filename: "Ask.js" })
const AskJs = askSandbox.module.exports

// A function's source from a QML file, by name, comments and strings kept.
function rawFn(src, name) {
  const at = src.indexOf("  function " + name + "(")
  expect(at).toBeGreaterThan(-1)
  let i = src.indexOf("{", src.indexOf(")", at))
  let depth = 0
  for (let j = i; j < src.length; j++) {
    const c = src[j]
    if (c === '"') { j++; while (src[j] !== '"') j += src[j] === "\\" ? 2 : 1 } else if (c === "/" && src[j + 1] === "/") { while (src[j] !== "\n") j++ } else if (c === "{") depth++
    else if (c === "}" && --depth === 0) return src.slice(at, j + 1)
  }
  throw new Error("no end for " + name)
}
const serviceSrc = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
const askBarSrc = fs.readFileSync(new URL("../AskBar.qml", import.meta.url), "utf8")
// Runs real handler functions from a QML file in a context of stubs, and says
// which pane or row each effect (a post, an hc key press, an open, a close, an
// arm) landed on.
function handlers(src, names, ctx) {
  const c = vm.createContext({ Rail, Ask: AskJs, acted: [], ...ctx })
  for (const n of names) vm.runInContext(rawFn(src, n), c)
  return c
}
const KEYS = ["1", "2", "3", "4", "9", "0", "a", "tab", "backtab", "r", "enter", "del", "x", "delete", "remove", "esc", "up", "down", "left", "right", "ctrl+1", "ctrl+2", "ctrl+9", "ctrl+enter", "ctrl+shift+backspace", "backspace", "ctrl+z", "ctrl+shift+enter"]
const question = (pane, itemId, extra = {}) => ({ pane, itemId, kind: "ask", via: "reflexd", options: [{ key: "1", label: "Yes" }, { key: "2", label: "No" }], ...extra })

test("keyTarget: Peek's keys act on the card's pane; esc, tab, arrows and typing act on none", () => {
  const card = (over = {}) => ({ phase: "ask", pane: "t2", shown: question("t2", 41), yielding: false, ...over })
  for (const k of ["1", "2", "9", "0", "a"]) expect(Rail.keyTarget("peek", k, card())).toBe(["1", "2", "9"].includes(k) ? "t2" : null)
  expect(Rail.keyTarget("peek", "enter", card())).toBe("t2")
  expect(Rail.keyTarget("peek", "del", card())).toBe("t2")
  for (const k of ["esc", "up", "down", "backtab", "tab", "r", "x", "left"]) expect(Rail.keyTarget("peek", k, card())).toBeNull()
  // ⇥ is the agent's own answer while the card offers one, and a step otherwise.
  const withTab = card({ shown: question("t2", 41, { options: [{ key: "1", label: "Yes" }, { key: "\u21e5", label: "Next" }] }) })
  expect(Rail.keyTarget("peek", "tab", withTab)).toBe("t2")
  // r presses a queued Codex question's Review.
  const queued = card({ shown: question("t2", 41, { options: [{ key: "r", label: "Review", action: { key: "shift-left" } }] }) })
  expect(Rail.keyTarget("peek", "r", queued)).toBe("t2")
  // A yielding card takes no answer key; enter and del are still its own.
  expect(Rail.keyTarget("peek", "1", card({ yielding: true }))).toBeNull()
  expect(Rail.keyTarget("peek", "enter", card({ yielding: true }))).toBe("t2")
  // A closed card, a card moving an agent, a machine's request, a route pick.
  expect(Rail.keyTarget("peek", "1", card({ phase: "" }))).toBeNull()
  expect(Rail.keyTarget("peek", "1", card({ phase: "sending" }))).toBeNull()
  expect(Rail.keyTarget("peek", "del", card({ phase: "move", shown: { pane: "t4" }, pane: "t4" }))).toBe("t4")
  expect(Rail.keyTarget("peek", "enter", card({ shown: question("", 43, { via: "bus" }), pane: "" }))).toBeNull()
  expect(Rail.keyTarget("peek", "1", card({ shown: question("", 43, { via: "bus" }), pane: "" }))).toBe("bus:43")
  expect(Rail.keyTarget("peek", "1", card({ shown: question("", 44), pane: "" }))).toBe("route:44")
  expect(Rail.keyTarget("peek", "del", card({ shown: question("", 43, { via: "bus" }) }))).toBeNull()
  expect(Rail.keyTarget("nonsense", "1", card())).toBeNull()
  expect(Rail.keyTarget("peek", "1", null)).toBeNull()
})

test("keyTarget: the stopped list's digits are rows by position, del and enter the selected row", () => {
  const list = (over = {}) => ({ open: true, sel: 1, rows: ["t1", "t2", "t3"], ...over })
  for (const [k, want] of [["1", "t1"], ["2", "t2"], ["3", "t3"], ["4", ""], ["9", ""], ["del", "t2"], ["x", "t2"], ["enter", "t2"]]) expect(Rail.keyTarget("stopped", k, list())).toBe(want)
  for (const k of ["0", "a", "esc", "up", "down", "left", "right", "tab", "h", "ctrl+1"]) expect(Rail.keyTarget("stopped", k, list())).toBeNull()
  // Reordered between a read and the key: the same digit is another row.
  expect(Rail.keyTarget("stopped", "1", list({ rows: ["t9", "t1", "t2", "t3"] }))).toBe("t9")
  expect(Rail.keyTarget("stopped", "enter", list({ sel: 5 }))).toBe("")
  expect(Rail.keyTarget("stopped", "1", list({ open: false }))).toBeNull()
})

test("keyTarget: the inbox's keys act on the row or question they answer, remove or open", () => {
  const rows = [{ type: "agent", pane: "t1" }, { type: "note", pane: "t2", itemId: 7 }, { type: "post", pane: "" }, { type: "note", pane: "bg:abc", itemId: 8 }, { type: "note", pane: "", itemId: 9 }]
  const box = (over = {}) => ({ open: true, menu: false, connected: true, tab: "forYou", cursor: 0, rows, question: { pane: "t5" }, ...over })
  expect(Rail.keyTarget("inbox", "1", box())).toBe("t5")
  expect(Rail.keyTarget("inbox", "1", box({ question: null }))).toBeNull()
  expect(Rail.keyTarget("inbox", "1", box({ tab: "notes" }))).toBeNull()
  expect(Rail.keyTarget("inbox", "enter", box())).toBe("t1")
  expect(Rail.keyTarget("inbox", "enter", box({ cursor: 1 }))).toBe("t2")
  for (const c of [2, 3, 4, -1]) expect(Rail.keyTarget("inbox", "enter", box({ cursor: c }))).toBeNull()
  expect(Rail.keyTarget("inbox", "delete", box({ tab: "notes", cursor: 1 }))).toBe("t2")
  expect(Rail.keyTarget("inbox", "delete", box({ tab: "notes", cursor: 4 }))).toBe("item:9")
  expect(Rail.keyTarget("inbox", "delete", box({ tab: "notes", cursor: -1 }))).toBe("t1" === rows[0].pane && rows[0].itemId === undefined ? null : "t1")
  expect(Rail.keyTarget("inbox", "delete", box({ tab: "forYou" }))).toBeNull()
  expect(Rail.keyTarget("inbox", "remove", box({ cursor: 3 }))).toBe("bg:abc")
  expect(Rail.keyTarget("inbox", "remove", box({ cursor: 1 }))).toBeNull()
  const held = [{ type: "stopped", pane: "t6" }, { type: "bg", pane: "bg:xyz" }, { type: "stopped", pane: "bad pane" }, { type: "note", pane: "bg:abc", itemId: 8 }]
  expect(Rail.keyTarget("inbox", "remove", box({ rows: held, cursor: 0 }))).toBe("t6")
  expect(Rail.keyTarget("inbox", "remove", box({ rows: held, cursor: 2 }))).toBeNull()
  expect(Rail.keyTarget("inbox", "remove", box({ rows: held, cursor: -1 }))).toBe("t6")
  expect(Rail.keyTarget("inbox", "enter", box({ rows: held, cursor: 0 }))).toBe("t6")
  expect(Rail.keyTarget("inbox", "enter", box({ rows: held, cursor: 1 }))).toBe("bg:xyz")
  expect(Rail.keyTarget("inbox", "enter", box({ rows: held, cursor: 2 }))).toBeNull()
  expect(Rail.keyTarget("inbox", "enter", box({ rows: held, cursor: 3 }))).toBeNull()
  expect(Rail.keyTarget("inbox", "enter", box({ rows: [{ type: "bg", pane: "" }], cursor: 0 }))).toBeNull()
  for (const k of ["esc", "tab", "backtab", "up", "down", "a", "x"]) expect(Rail.keyTarget("inbox", k, box())).toBeNull()
  // The ⋯ menu, and reflexd down: enter starts, restarts or quits something that is no agent's pane.
  expect(Rail.keyTarget("inbox", "enter", box({ menu: true }))).toBe("!daemon")
  expect(Rail.keyTarget("inbox", "enter", box({ connected: false }))).toBe("!daemon")
  expect(Rail.keyTarget("inbox", "down", box({ menu: true }))).toBeNull()
  expect(Rail.keyTarget("inbox", "1", box({ open: false }))).toBeNull()
})

test("keyTarget: the Ask bar's enter and ctrl+N act on a row id, and enter before TypeSafe's pick never matches one", () => {
  const bar = (over = {}) => ({ opened: true, ids: ["s:t1", "s:t2", "f:/a", "choose"], selected: "s:t2", plan: "send", ...over })
  for (const k of ["enter", "ctrl+enter", "ctrl+shift+backspace"]) expect(Rail.keyTarget("ask", k, bar())).toBe("s:t2")
  for (const [k, want] of [["ctrl+1", "s:t1"], ["ctrl+2", "s:t2"], ["ctrl+3", "f:/a"], ["ctrl+4", "choose"], ["ctrl+5", ""], ["ctrl+9", ""]]) expect(Rail.keyTarget("ask", k, bar())).toBe(want)
  expect(Rail.keyTarget("ask", "ctrl+0", bar())).toBeNull()
  for (const k of ["esc", "up", "down", "tab", "backtab", "ctrl+n", "ctrl+p", "backspace", "ctrl+z", "ctrl+v", "ctrl+shift+enter", "a", "1"]) expect(Rail.keyTarget("ask", k, bar())).toBeNull()
  expect(Rail.keyTarget("ask", "enter", bar({ plan: "wait" }))).toBe("!wait")
  expect(Rail.keyTarget("ask", "ctrl+enter", bar({ plan: "wait" }))).toBe("!wait")
  expect(Rail.keyTarget("ask", "enter", bar({ plan: "none" }))).toBeNull()
  expect(Rail.keyTarget("ask", "enter", bar({ opened: false }))).toBeNull()
  // The plan is the real one: a request typed, no row chosen, TypeSafe not asked yet.
  const rowsNow = [{ id: "s:t1", kind: "session", pane: "t1" }]
  const plan = (over) => AskJs.enterPlan({ phase: "typing", mode: "ask", request: "tell it to stop", selected: rowsNow[0], userPicked: false, thinking: false, wants: true, answerText: "", ...over }).act
  expect(plan()).toBe("wait")
  expect(plan({ userPicked: true })).toBe("send")
  expect(plan({ mode: "search", request: "" })).toBe("open")
})

// The handlers, run for real with their transport stubbed, against keyTarget:
// whatever a key acts on is the row keyTarget names, and a key keyTarget calls
// non-acting acts on nothing.
function agree(list, snapOf, run, states) {
  let checked = 0
  for (const st of states) {
    for (const k of KEYS) {
      const want = Rail.keyTarget(list, k, snapOf(st))
      const got = run(st, k)
      if (want === null) expect([list, k, JSON.stringify(st), got]).toEqual([list, k, JSON.stringify(st), []])
      else if (want === "" || want[0] === "!") expect([list, k, JSON.stringify(st), got]).toEqual([list, k, JSON.stringify(st), []])
      else expect(got.length === 0 || (got.length === 1 && got[0] === want)).toBe(true)
      checked++
    }
  }
  return checked
}

test("the Stopped key handler acts on the row keyTarget names", () => {
  const states = [
    { sel: 0, rows: ["t1", "t2", "t3"] }, { sel: 2, rows: ["t1", "t2", "t3"] }, { sel: 1, rows: ["t1"] },
    { sel: 6, rows: ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"] }, { sel: 0, rows: [] },
  ]
  let acts = 0
  const n = agree("stopped", (s) => ({ open: true, sel: s.sel, rows: s.rows }), (s, k) => {
    const c = handlers(serviceSrc, ["stoppedKey", "armDismiss"], {
      stoppedOpen: true, stoppedSel: s.sel, stopped: s.rows.map((pane) => ({ pane })), stoppedArm: "", stoppedError: "",
      disarmStopped: { restart() {}, stop() {} }, closeStopped() {},
      resumeStopped(pane) { c.acted.push(pane); return true },
      dismissStopped(pane) { c.acted.push(pane); return true },
    })
    vm.runInContext(`stoppedKey(${JSON.stringify(k)})`, c)
    if (c.stoppedArm) c.acted.push(c.stoppedArm)
    acts += c.acted.length
    return c.acted
  }, states)
  expect(n).toBe(states.length * KEYS.length)
  expect(acts).toBeGreaterThan(15)
})

test("Peek's key handler acts on the pane keyTarget names", () => {
  const items = { 41: "t2", 42: "t3" }
  const keysView = question("t3", 42, { via: "keys", options: [{ key: "1", keys: ["enter"] }, { key: "3", keys: ["down", "down", "enter"] }] })
  const tabView = question("t2", 41, { options: [{ key: "1" }, { key: "\u21e5", label: "Next" }] })
  const queuedView = question("t2", 41, { options: [{ key: "r", label: "Review", action: { key: "shift-left" } }] })
  const states = [
    { phase: "ask", pane: "t2", shown: question("t2", 41) }, { phase: "ask", pane: "t3", shown: keysView },
    { phase: "ask", pane: "t2", shown: tabView }, { phase: "ask", pane: "t2", shown: tabView, yielding: true },
    { phase: "ask", pane: "t2", shown: queuedView },
    { phase: "ask", pane: "", shown: question("", 43, { via: "bus" }) }, { phase: "ask", pane: "", shown: question("", 44) },
    { phase: "move", pane: "t4", shown: { pane: "t4", via: "move" } }, { phase: "sending", pane: "t2", shown: question("t2", 41) },
    { phase: "", pane: "", shown: null },
  ]
  let acts = 0
  agree("peek", (s) => ({ phase: s.phase, pane: s.pane, shown: s.shown, yielding: !!s.yielding }), (s, k) => {
    const c = handlers(serviceSrc, ["peekKey", "dismissPeek", "answer"], {
      peekPhase: s.phase, peekPane: s.pane, peekShown: s.shown, peekYielding: !!s.yielding, peekDone: [], peekSent: null, peekDispatch: -1,
      busBin: "bus", busAnswer: { command: null, set running(v) { if (v) c.acted.push("bus:" + this.command[2]) } },
      press: { running: false }, receiptWait: { restart() {}, stop() {} },
      closePeek() {}, nextPeek() { return "stepped" }, checkReceipt() {}, failPeek() {}, settlePeek() {},
      dismissMove(pane) { c.acted.push(pane) },
      open(pane) { c.acted.push(pane); return true },
      pressKeys(pane) { c.acted.push(pane); return true },
      post(path, body) { c.acted.push(body.pane ? body.pane : items[body.item] || "route:" + body.item) },
    })
    vm.runInContext(`peekKey(${JSON.stringify(k)})`, c)
    acts += c.acted.length
    return c.acted
  }, states)
  expect(acts).toBeGreaterThan(20)
})

test("the inbox key handler acts on the row keyTarget names", () => {
  const rows = [{ type: "agent", pane: "t1" }, { type: "note", pane: "t2", itemId: 7 }, { type: "post", pane: "" }, { type: "note", pane: "bg:abc", itemId: 8 }, { type: "note", pane: "", itemId: 9 }]
  const byItem = { 7: "t2", 9: "item:9", 8: "bg:abc" }
  const states = []
  for (const tab of ["forYou", "notes", "agents"]) for (const cursor of [-1, 0, 1, 2, 3, 4]) for (const menu of [false, true]) for (const connected of [true, false])
    states.push({ tab, cursor, menu, connected, rows, question: { pane: "t5", itemId: 50, via: "reflexd", options: [{ key: "1" }] } })
  states.push({ tab: "forYou", cursor: 0, menu: false, connected: true, rows, question: { pane: "t6", itemId: 51, via: "keys", options: [{ key: "1", keys: ["enter"] }] } })
  states.push({ tab: "forYou", cursor: 0, menu: false, connected: true, rows: [], question: null })
  let acts = 0
  agree("inbox", (s) => ({ open: true, menu: s.menu, connected: s.connected, tab: s.tab, cursor: s.cursor, rows: s.rows, question: s.question }), (s, k) => {
    const c = handlers(serviceSrc, ["inboxKey", "inboxAnswer", "inboxOpenRow", "inboxRemoveRow", "clearItem"], {
      inboxScreen: "main", daemonMenuOpen: s.menu, connected: s.connected, inboxTab: s.tab, inboxCursor: s.cursor, inboxRows: s.rows, inboxQuestionShown: s.question,
      inboxFilter: "", inboxFailure: "", inboxCleared: 0, inboxAnswered: 0, answered: 0, token: "", press: { running: false },
      daemonMenuKey(key) { if (key === "enter") c.acted.push("!daemon"); return "menu" },
      closeInbox() {}, inboxWeb() { return "web" }, inboxForward() { return "ok" }, inboxBack() { return "ok" }, inboxMove() { return "ok" },
      open(pane) { c.acted.push(pane); return true },
      removeBackground(pane) { c.acted.push(pane); return "confirm" },
      pressKeys(pane) { c.acted.push(pane); return true },
      post(path, body) { c.acted.push(body.pane ? body.pane : byItem[body.item] || "item:" + body.item) },
    })
    vm.runInContext(`inboxKey(${JSON.stringify(k)})`, c)
    acts += c.acted.length
    return c.acted.filter((a) => a !== "!daemon")
  }, states)
  expect(acts).toBeGreaterThan(40)
})

test("the Ask bar's act acts on the row keyTarget names", () => {
  const rowList = [{ id: "s:t1", kind: "session", pane: "t1" }, { id: "s:t2", kind: "session", pane: "t2" }, { id: "f:/a", kind: "folder" }, { id: "choose", kind: "chooseFolder" }]
  const states = []
  for (const selected of rowList) for (const plan of ["send", "wait", "none", "open", "start"]) states.push({ rows: rowList, selected, plan })
  states.push({ rows: [], selected: null, plan: "none" })
  let acts = 0
  agree("ask", (s) => ({ opened: true, ids: s.rows.map((r) => r.id), selected: s.selected ? s.selected.id : "", plan: s.plan }), (s, k) => {
    // submit stands for Enter: it acts on the selected row (planNow hands
    // Ask.enterPlan `selected`, which the next test pins), unless the plan is to wait.
    const c = handlers(askBarSrc, ["act", "pickRow", "closeSelected", "key"], {
      opened: true, rows: s.rows, selected: s.selected, mode: "search", naming: false, armed: "", closing: 0, field: { length: 0 }, noteShown: false, tokTry: false,
      service: {}, dropped: [], disarming: { restart() {} }, Ask: { CLOSE_KEY: "ctrl+shift+backspace", DRY_KEY: "ctrl+shift+enter" },
      choose(id) { c.chosen = id }, disarm() {}, move() {}, clearOrClose() {}, dryRoute() { return "dry" }, restore() { return false }, paste() { return false }, dropToken() { return false }, dropImage() { return false },
      submit() { if (s.plan !== "wait" && s.plan !== "none" && c.chosen === undefined && s.selected) c.acted.push(s.selected.id); else if (c.chosen !== undefined && s.plan !== "none") c.acted.push(c.chosen); return "x" },
    })
    // closeSelected's arm (the first press) is acting too: it names the pane it armed.
    vm.runInContext(`act(${JSON.stringify(k)})`, c)
    if (c.armed) c.acted.push("s:" + c.armed)
    acts += c.acted.length
    return c.acted
  }, states)
  expect(acts).toBeGreaterThan(30)
})

test("the *KeyOn verbs and the handlers share one mapping", () => {
  const svc = codeOf(serviceSrc)
  for (const [verb, list, handler] of [["peekKeyOn", "peek", "peekKey"], ["stoppedKeyOn", "stopped", "stoppedKey"], ["inboxKeyOn", "inbox", "inboxKey"]]) {
    const body = fnBodyOf(svc, verb)
    expect(serviceSrc).toContain(`keyRefused("${list}", pane, key, `)
    // The check and the key are one call: nothing waits between them.
    expect(body).toContain(`return no !== "" ? no : ${handler}(String(key))`)
    expect(body).not.toMatch(/Timer|callLater|setTimeout|Qt\.|post\(|\.start\(|\.restart\(|await/)
  }
  expect(fnBodyOf(svc, "keyRefused")).toContain("Rail.keyTarget(list, String(key), snap)")
  const bar = codeOf(askBarSrc)
  const keyOn = rawFn(askBarSrc, "keyOn")
  expect(keyOn).toContain('Rail.keyTarget("ask"')
  expect(keyOn).toContain("return act(k, String(id))")
  expect(keyOn).not.toMatch(/Timer|callLater|setTimeout|await/)
  // The list is brought up to the words for every key, before the row is compared.
  expect(keyOn.indexOf("catchUp()")).toBeGreaterThan(-1)
  expect(keyOn.indexOf("catchUp()")).toBeLessThan(keyOn.indexOf("Rail.keyTarget"))
  expect(keyOn).not.toMatch(/if \(k === "enter"[^\n]*catchUp/)
  expect(fnBodyOf(bar, "enterOn").indexOf("catchUp()")).toBeLessThan(fnBodyOf(bar, "enterOn").indexOf("ids.indexOf"))
  // Enter's plan is the one submit carries out, on the same selected row.
  expect(fnBodyOf(bar, "planNow")).toContain("selected: selected")
  expect(fnBodyOf(bar, "submit")).toContain("var plan = planNow(fork)")
  // The IPC verbs go to those functions, by pane or id and then key.
  expect(serviceSrc).toContain("function peekKeyOn(pane: string, key: string): string { return root.peekKeyOn(pane, key) }")
  expect(serviceSrc).toContain("function stoppedKeyOn(pane: string, key: string): string { return root.stoppedKeyOn(pane, key) }")
  expect(serviceSrc).toContain("function inboxKeyOn(pane: string, key: string): string { return root.inboxKeyOn(pane, key) }")
  expect(serviceSrc).toContain("function askKeyOn(id: string, key: string): string { return askBar.keyOn(id, key) }")
})

test("a *KeyOn whose row moved is refused in the same call, and nothing is pressed", () => {
  const pressed = []
  const svc = (state) => handlers(serviceSrc, ["keyRefused", "stoppedKeyOn", "peekKeyOn", "inboxKeyOn"], {
    stoppedOpen: true, stoppedSel: 0, stopped: [], peekPhase: "ask", peekPane: "t2", peekShown: question("t2", 41), peekYielding: false,
    inboxScreen: "main", daemonMenuOpen: false, connected: true, inboxTab: "forYou", inboxCursor: 0, inboxRows: [], inboxQuestionShown: { pane: "t5" },
    stoppedKey(k) { pressed.push("stopped " + k); return "ok" }, peekKey(k) { pressed.push("peek " + k); return "ok" }, inboxKey(k) { pressed.push("inbox " + k); return "ok" },
    ...state,
  })
  const call = (c, js) => vm.runInContext(js, c)
  // The row the run read as its own, then a reorder put another agent's first.
  const moved = svc({ stopped: [{ pane: "mine0" }, { pane: "theirs" }, { pane: "mine1" }] })
  expect(call(moved, 'stoppedKeyOn("theirs", "2")')).toBe("ok")
  expect(call(moved, 'stoppedKeyOn("mine1", "2")')).toBe("refused: theirs")
  expect(call(moved, 'stoppedKeyOn("mine1", "1")')).toBe("refused: mine0")
  expect(call(moved, 'stoppedKeyOn("mine1", "del")')).toBe("refused: mine0")
  expect(call(moved, 'stoppedKeyOn("mine1", "3")')).toBe("ok")
  // A key that acts on no agent goes whatever pane is named.
  expect(call(moved, 'stoppedKeyOn("nobody", "down")')).toBe("ok")
  expect(pressed).toEqual(["stopped 2", "stopped 3", "stopped down"])
  pressed.length = 0
  expect(call(svc({}), 'peekKeyOn("t9", "2")')).toBe("refused: t2")
  expect(call(svc({}), 'peekKeyOn("t2", "2")')).toBe("ok")
  expect(call(svc({}), 'inboxKeyOn("t9", "1")')).toBe("refused: t5")
  expect(call(svc({}), 'inboxKeyOn("t5", "1")')).toBe("ok")
  expect(pressed).toEqual(["peek 2", "inbox 1"])
  // The Ask bar: the id is a row, ctrl+N is by position, and a pick still to come is refused.
  const ask = (over) => handlers(askBarSrc, ["keyOn"], { opened: true, ids: ["s:t1", "s:t2"], selected: { id: "s:t1" }, mode: "ask", catchUp() {}, planNow: () => ({ act: "send" }), act(k) { pressed.push("ask " + k); return "ok" }, ...over })
  pressed.length = 0
  expect(call(ask({}), 'keyOn("s:t2", "enter")')).toBe("refused: s:t1")
  expect(call(ask({}), 'keyOn("s:t2", "ctrl+2")')).toBe("ok")
  expect(call(ask({}), 'keyOn("s:t1", "ctrl+2")')).toBe("refused: s:t2")
  expect(call(ask({ planNow: () => ({ act: "wait" }) }), 'keyOn("s:t1", "enter")')).toBe("refused: !wait")
  expect(call(ask({}), 'keyOn("", "ctrl+3")')).toBe("ok")
  expect(call(ask({}), 'keyOn("s:t9", "esc")')).toBe("ok")
  expect(pressed).toEqual(["ask ctrl+2", "ask ctrl+3", "ask esc"])
})

test("the Ask bar's keyOn and enterOn refuse a row that a pause still running would rebuild, through the real pickRow and submit", () => {
  const rowsWith = [{ id: "s:t1", kind: "session", pane: "t1" }, { id: "f:/x", kind: "folder", path: "/x" }]
  const rowsAfter = [{ id: "s:t1", kind: "session", pane: "t1" }]
  const sent = []
  // listPause is running: catchUp rebuilds the rows for the words, as schedule() does (the answer, and the row only it
  // listed, are gone; nothing is chosen by you any more; the answer is awaited).
  const live = (over = {}) => {
    const c = handlers(askBarSrc, ["keyOn", "act", "pickRow", "chosenRefusal", "enterOn", "submit", "planNow"], {
      opened: true, mode: "ask", phase: "typing", request: "fix the bug", answerText: "fix the bug", thinking: false, naming: false, offline: false, machineAway: false, noteShown: false, tokTry: false,
      tokens: {}, images: [], kind: "pi", newName: "", newParent: "", imageProblem: "", userPicked: false, pause: true, askPause: { running: false },
      rows: rowsWith, ids: rowsWith.map((r) => r.id), selected: rowsWith[0],
      catchUp() { if (c.pause) { c.pause = false; c.rows = rowsAfter; c.ids = ["s:t1"]; c.selected = rowsAfter[0]; c.userPicked = false; c.answerText = ""; c.thinking = true } },
      choose(id) { c.userPicked = true; c.selected = c.rows.find((r) => r.id === id) || c.rows[0] },
      withImages(plan) { sent.push(plan.act + " " + (plan.pane || plan.path)); return "sending" },
      close() {}, nudge() {}, ...over,
    })
    return c
  }
  const call = (c, js) => vm.runInContext(js, c)
  // The row f:/x is only there while the pause runs. ctrl+2 named it: refused, and nothing is sent or waited on.
  let c = live()
  expect(call(c, 'keyOn("f:/x", "ctrl+2")')).toBe("refused: ")
  expect(sent).toEqual([])
  expect(c.sendWhenReady).toBeUndefined()
  c = live()
  expect(call(c, 'keyOn("f:/x", "enter")')).toBe("refused: !wait")
  c = live()
  expect(call(c, 'enterOn("f:/x")')).toBe("no such row")
  expect(sent).toEqual([])
  // The row that survives the rebuild goes, as the row it is.
  c = live()
  expect(call(c, 'keyOn("s:t1", "ctrl+1")')).toBe("sending")
  c = live({ pause: false })
  expect(call(c, 'enterOn("s:t1")')).toBe("sending")
  expect(sent).toEqual(["send t1", "send t1"])
  // Choosing itself rebuilds the rows (a name being typed lets go of its frozen list): the row chosen is no longer the selection.
  sent.length = 0
  const lets = { pause: false, choose(id) { c.userPicked = true; c.rows = rowsAfter; c.ids = ["s:t1"]; c.selected = rowsAfter[0] } }
  c = live(lets)
  expect(call(c, 'keyOn("f:/x", "ctrl+2")')).toBe("refused: s:t1")
  c = live(lets)
  expect(call(c, 'enterOn("f:/x", true)')).toBe("refused: s:t1")
  // An Enter left waiting for TypeSafe's pick is refused too, whatever was chosen.
  c = live({ pause: false, choose(id) { c.userPicked = false; c.thinking = true; c.selected = c.rows.find((r) => r.id === id) } })
  expect(call(c, 'enterOn("s:t1")')).toBe("refused: !wait")
  expect(call(c, 'keyOn("s:t1", "ctrl+1")')).toBe("refused: !wait")
  expect(sent).toEqual([])
})

// The shell drops the whole plugin, rail and all, on one QML type error that
// qmlformat does not see: a fraction where an int goes, or a Timer where a
// KeyboardPanel takes only items (its default property is contentHolder.children).
test("every QML file loads in the shell: whole-pixel font sizes, and only items at the top of a KeyboardPanel", () => {
  const dir = new URL("../", import.meta.url)
  const bad = []
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".qml"))) {
    const src = fs.readFileSync(new URL(name, dir), "utf8")
    src.split("\n").forEach((l, i) => { if (/pixelSize\s*:\s*-?\d*\.\d+\s*$/.test(l)) bad.push(name + ":" + (i + 1) + " " + l.trim()) })
    if (/^KeyboardPanel \{/m.test(src)) {
      for (const m of src.matchAll(/^  (Timer|Connections|QtObject|Process|Binding|FileView) \{/gm)) bad.push(name + ": " + m[1] + " at the top of a KeyboardPanel")
    }
  }
  expect(bad).toEqual([])
})

const treeSource = fs.readFileSync(new URL("../Tree.js", import.meta.url), "utf8").replace(/^\.pragma library\s*/, "")
const treeSandbox = { module: { exports: {} } }
vm.runInNewContext(treeSource, treeSandbox, { filename: "Tree.js" })
const Tree = treeSandbox.module.exports

const rgba = (r, g, b, a = 1) => ({ r, g, b, a })
const item = (props = {}, children = [], at = [0, 0]) => {
  const it = { x: at[0], y: at[1], width: 10, height: 10, visible: true, opacity: 1, parent: null, children, ...props }
  it.mapToItem = (_, x, y) => {
    let sx = x + it.x
    let sy = y + it.y
    for (let p = it.parent; p; p = p.parent) {
      sx += p.x
      sy += p.y
    }
    return { x: sx, y: sy }
  }
  for (const c of children) c.parent = it
  return it
}
const walked = (top, fn = "walk") => JSON.parse(Tree[fn](top))

test("tree: one flat list, parent index, depth, scene geometry and visibility", () => {
  const leaf = item({ width: 4, height: 6, visible: false }, [], [3, 5])
  const mid = item({ opacity: 0.5 }, [leaf], [10, 20])
  const root = item({ width: 200, height: 100 }, [mid, item()])
  const out = walked(root)
  expect(out.map((n) => [n.i, n.p, n.d])).toEqual([[0, -1, 0], [1, 0, 1], [2, 1, 2], [3, 0, 1]])
  expect(out[2]).toMatchObject({ x: 13, y: 25, w: 4, h: 6, visible: false })
  expect(out[0]).toMatchObject({ x: 0, y: 0, w: 200, h: 100, visible: true, opacity: 1, effOpacity: 1 })
  expect(out[2].effOpacity).toBe(0.5)
})

test("tree: walk starts at the item, walkWindow starts at the top of its window", () => {
  const inner = item({}, [], [1, 1])
  item({ width: 300 }, [item({}, [inner])])
  expect(walked(inner)).toHaveLength(1)
  expect(walked(inner, "walkWindow")).toHaveLength(3)
  expect(walked(inner, "walkWindow")[0].w).toBe(300)
})

test("tree: text, font, colour, border, radius, image source and shape paint", () => {
  const label = item({ text: "Waiting", paintedWidth: 41.234, paintedHeight: 15, color: rgba(1, 0.5, 0), font: { pixelSize: 13, weight: 700, family: "Inter" } })
  const box = item({ color: rgba(0, 0, 0, 0.25), radius: 6, border: { width: 1, color: rgba(1, 1, 1) } })
  const icon = item({ source: "file:///usr/share/icons/a.svg?token=abc#frag" })
  const shape = item({ fillColor: rgba(0, 1, 0), strokeColor: rgba(0, 0, 1) })
  const out = walked(item({}, [label, box, icon, shape]))
  expect(out[1]).toMatchObject({ text: "Waiting", painted: [41.23, 15], color: "#ff8000", px: 13, weight: 700, family: "Inter" })
  expect(out[2]).toMatchObject({ color: "#000000 a0.25", radius: 6, borderW: 1, borderColor: "#ffffff" })
  expect(out[3].source).toBe("file:///usr/share/icons/a.svg")
  expect(out[4]).toMatchObject({ fill: "#00ff00", stroke: "#0000ff" })
  expect(out[0].text).toBeUndefined()
  expect(out[0].color).toBeUndefined()
})

test("tree: the objectName and the type name are kept", () => {
  const it = item({ objectName: "beadRow", toString: () => "QQuickRectangle_QML_12(0x55d0c0)" })
  expect(walked(it)[0]).toMatchObject({ name: "beadRow", type: "Rectangle" })
  expect(walked(item({ toString: () => "Text_QMLTYPE_9(0x1)" }))[0].type).toBe("Text")
})

test("tree: text in a password or hidden field is redacted, geometry and style are kept", () => {
  const field = item({ text: "hunter2", displayText: "*******", echoMode: 2, paintedWidth: 70, paintedHeight: 15, color: rgba(1, 1, 1), width: 120, height: 20, font: { pixelSize: 13, weight: 400, family: "Inter" } })
  const noEcho = item({ text: "pin", echoMode: 1 })
  const plain = item({ text: "visible", echoMode: 0 })
  const hidden = item({ text: "seed", inputMethodHints: 0x1 | 0x2 })
  const out = walked(item({}, [field, noEcho, plain, hidden]))
  expect(out[1]).toMatchObject({ text: "[redacted]", redacted: true, painted: null, w: 120, h: 20, color: "#ffffff", px: 13 })
  expect(out[1].displayText).toBeUndefined()
  expect(out[2].text).toBe("[redacted]")
  expect(out[3]).toMatchObject({ text: "visible" })
  expect(out[3].redacted).toBeUndefined()
  expect(out[4].text).toBe("[redacted]")
  expect(JSON.stringify(out)).not.toContain("hunter2")
  expect(JSON.stringify(out)).not.toContain("*******")
})

test("tree: an item named for a token, password, secret or key redacts its text and its children's", () => {
  for (const name of ["token", "apiKey", "keyField", "passwordInput", "jevSecret", "api_key", "TokenBox", "credential"]) {
    const child = item({ text: "child text" })
    const out = walked(item({ objectName: name, text: "s3cret" }, [child]))
    expect(out[0]).toMatchObject({ text: "[redacted]", redacted: true })
    expect(out[1]).toMatchObject({ text: "[redacted]", redacted: true })
    expect(JSON.stringify(out)).not.toContain("s3cret")
  }
})

test("tree: names that only look alike keep their text", () => {
  for (const name of ["keysCard", "monkey", "tokenizer", "beadRow", "passage", ""]) {
    const out = walked(item({ objectName: name, text: "shown" }))
    expect(out[0].text).toBe("shown")
    expect(out[0].redacted).toBeUndefined()
  }
})

test("tree: reading changes nothing and a repeat gives the same answer", () => {
  const label = item({ text: "a", color: rgba(0, 0, 0), font: { pixelSize: 12, weight: 400, family: "x" } })
  const root = item({}, [label])
  const snap = () => JSON.stringify(root, (k, v) => (typeof v === "function" || k === "parent" ? undefined : v))
  const before = snap()
  const first = Tree.walk(root)
  expect(Tree.walk(root)).toBe(first)
  expect(snap()).toBe(before)
})

test("tree: a missing item is an empty list", () => {
  expect(Tree.walk(null)).toBe("[]")
  expect(Tree.walkWindow(undefined)).toBe("[]")
})

test("tree: Tree.js is a pragma library that every surface imports, and Service answers the tree IPC", () => {
  const read = (f) => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8")
  expect(read("Tree.js").startsWith(".pragma library")).toBe(true)
  for (const f of ["AskBar.qml", "Peek.qml", "Inbox.qml", "BarWidget.qml"]) expect(read(f)).toContain('import "Tree.js" as Tree')
  expect(read("Service.qml")).toMatch(/function tree\(surface: string\): string/)
})

const loadInbox = () => {
  const src = (f) => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8")
    .replace(/^\.pragma library\s*/, "")
    .replace(/^\.import "Rail\.js" as Rail\s*$/m, "")
  const box = { module: { exports: {} }, Rail }
  vm.runInNewContext(src("Inbox.js"), box, { filename: "Inbox.js" })
  return box.module.exports
}

const twelve = () => {
  const mk = (pane, status, cwd) => agent(pane, status, { cwd, title: pane })
  const agents = [
    mk("t10", "blocked", "/home/u/reflex"), mk("t3", "working", "/home/u/reflex"),
    mk("t11", "working", "/home/u/api"), mk("t4", "done", "/home/u/reflex")
  ]
  for (let i = 0; i < 8; i++) agents.push(mk("t" + (20 + i), "idle", "/home/u/misc" + i))
  return { now: 1_700_000_000_000, agents, inbox: [] }
}

test("inbox I2: past 8 agents the All list is flat, waiting first, until a state chip narrows it", () => {
  const Inbox = loadInbox()
  const state = twelve()
  const ord = state.agents.map((a) => a.pane)
  const flat = plain(Inbox.rows({ tab: "agents", state, ord }))
  expect(flat.map((r) => r.pane)).toEqual(["t10", "t3", "t11", "t4", "t20", "t21", "t22", "t23", "t24", "t25", "t26", "t27"])
  expect(flat.map((r) => r.sectionHeader).filter(Boolean)).toEqual([])
  expect(flat.every((r) => r.depth === 0)).toBe(true)

  const working = plain(Inbox.rows({ tab: "agents", state, ord, stateFilter: "working" }))
  expect(working.map((r) => r.pane)).toEqual(["t3", "t11"])
  const sameFolder = { ...state, agents: state.agents.map((a) => a.pane === "t11" ? { ...a, cwd: "/home/u/reflex" } : a) }
  const grouped = plain(Inbox.rows({ tab: "agents", state: sameFolder, ord, stateFilter: "working" }))
  expect(grouped.map((r) => r.sectionHeader)).toEqual(["reflex", ""])
})

test("inbox I2: eight agents or fewer keep their folder groups", () => {
  const Inbox = loadInbox()
  const state = twelve()
  state.agents = state.agents.slice(0, 8)
  const rows = plain(Inbox.rows({ tab: "agents", state, ord: state.agents.map((a) => a.pane) }))
  expect(rows.map((r) => r.sectionHeader).filter(Boolean)).toEqual(["reflex", "Other"])
})

test("inbox I2: a typed filter on a long list stays flat and keeps the state order", () => {
  const Inbox = loadInbox()
  const state = twelve()
  const rows = plain(Inbox.rows({ tab: "agents", state, ord: state.agents.map((a) => a.pane), filter: "reflex" }))
  expect(rows.map((r) => r.pane)).toEqual(["t10", "t3", "t4"])
  expect(rows.every((r) => r.sectionHeader === "")).toBe(true)
})

test("inbox I2: a typed filter lists the matches flat, waiting first, even with eight agents or fewer", () => {
  const Inbox = loadInbox()
  const state = twelve()
  state.agents = state.agents.slice(0, 8)
  const rows = plain(Inbox.rows({ tab: "agents", state, ord: state.agents.map((a) => a.pane), filter: "reflex" }))
  expect(rows.map((r) => r.pane)).toEqual(["t10", "t3", "t4"])
  expect(rows.map((r) => r.sectionHeader)).toEqual(["", "", ""])
  const grouped = plain(Inbox.rows({ tab: "agents", state, ord: state.agents.map((a) => a.pane), filter: "" }))
  expect(grouped.map((r) => r.sectionHeader).filter(Boolean)).toEqual(["reflex", "Other"])
})
