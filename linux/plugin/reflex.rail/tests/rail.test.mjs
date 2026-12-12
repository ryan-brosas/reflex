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
      { id: 41, kind: "ask", pane: "t2", opts: [], at: 40000 },
      { id: 42, kind: "reply", pane: "t1" },
      { id: 43, kind: "note", pane: "t1" },
      { id: 44, kind: "route", pane: "t1" },
    ],
  }
  const v = plain(Rail.view(state, Rail.order([], state.agents), true))
  expect(v.down).toBe(false)
  expect(v.more).toBe(0)
  expect(v.inboxCount).toBe(2)
  expect(v.beads).toEqual([
    { pane: "t1", machine: "", kind: "pi", folder: "herdr", mark: "working", askId: null, waitedMs: null },
    { pane: "t2", machine: "", kind: "pi", folder: "herdr", mark: "waiting", askId: 41, waitedMs: 60000 },
    { pane: "vps/t3", machine: "vps", kind: "hermes", folder: "jev", mark: "done", askId: null, waitedMs: null },
  ])
  expect(v.stale).toBe(false)
})

test("view: over 12, idle and done fold into +N; working and waiting stay", () => {
  const agents = []
  for (let i = 1; i <= 15; i++) agents.push(agent("t" + i, i <= 3 ? "working" : i === 4 ? "blocked" : i % 2 ? "idle" : "done"))
  const v = plain(Rail.view({ agents, inbox: [] }, Rail.order([], agents), true))
  expect(v.beads.map((b) => b.pane)).toEqual(["t1", "t2", "t3", "t4"])
  expect(v.more).toBe(11)
  const twelve = agents.slice(0, 12)
  const w = plain(Rail.view({ agents: twelve }, Rail.order([], twelve), true))
  expect(w.beads.length).toBe(12)
  expect(w.more).toBe(0)
})

test("view: down or empty state draws nothing", () => {
  expect(plain(Rail.view({ agents: [agent("t1", "working")] }, ["t1"], false))).toEqual({ beads: [], more: 0, down: true, stale: false, inboxCount: 0 })
  expect(plain(Rail.view(null, [], true))).toEqual({ beads: [], more: 0, down: false, stale: false, inboxCount: 0 })
})

test("starting sessions draw first, as working beads with no pane, and never fold", () => {
  const twelve = Array.from({ length: 12 }, (_, i) => agent("t" + (i + 1), "idle"))
  const starting = [{ id: "5", at: 1, kind: "claude", folder: "fresh", machine: "" }, { id: "6", at: 0, kind: "pi", folder: "app", machine: "vps" }]
  const v = plain(Rail.view({ agents: twelve }, Rail.order([], twelve), true, null, starting))
  expect(v.beads.map((b) => [b.key || b.pane, b.mark, !!b.starting])).toEqual([["start:5", "working", true], ["start:6", "working", true]])
  expect(v.more).toBe(12)
  expect(v.beads[1]).toMatchObject({ pane: "", machine: "vps", kind: "pi", folder: "app", askId: null })
  const words = { working: "working", starting: "starting" }
  expect(Rail.tooltip(v.beads[0], words, 0)).toBe("claude \u00b7 fresh \u00b7 starting")
  expect(Rail.tooltip(v.beads[1], {}, 0)).toBe("pi \u00b7 app \u00b7 vps \u00b7 starting")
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
  // Markup-shaped parts come back as the same text, clipped; the bar draws it plain.
  const evil = Rail.tooltip(b({ kind: "<b>pi</b>", folder: "<img src=x>" + "a".repeat(80) }), words, 0)
  expect(evil.startsWith("<b>pi</b> \u00b7 <img src=x>")).toBe(true)
  expect(evil.split(" \u00b7 ")[1].length).toBe(48)
  expect([0, 12000, 59999, 60000, 150000, 3600000, 7300000, -5, NaN].map(Rail.age))
    .toEqual(["0s", "12s", "59s", "1m", "2m", "1h", "2h", "0s", "0s"])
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
  expect(plain(Rail.parseEnv("# c\nREFLEX_TOKEN=a\nREFLEX_TOKEN='b'\nREFLEX_PORT=\"47999\"\n"))).toEqual({ token: "b", port: 47999 })
  expect(plain(Rail.parseEnv("REFLEX_PORT=99999\nREFLEX_PORT=abc\n"))).toEqual({ token: "", port: 47823 })
  expect(plain(Rail.parseEnv(""))).toEqual({ token: "", port: 47823 })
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
  expect(Rail.questionOf(rule + "\n \u276f 1. Yes\n   2. No")).toBe("")
  expect(Rail.questionOf("just output\nno prompt here")).toBe("")
  expect(Rail.questionOf("")).toBe("")
})

test("pi's arrow list: arrows from the selected line, then enter", () => {
  expect(plain(Rail.menuOf(piBody))).toEqual([
    { key: "1", label: "Yes", keys: ["enter"] },
    { key: "2", label: "Yes, don't ask again this session", keys: ["down", "enter"] },
    { key: "3", label: "No, tell pi what to do", keys: ["down", "down", "enter"] },
  ])
  const middle = " Pick one\n   a\n \u2192 b\n   c\n hint"
  expect(plain(Rail.menuOf(middle)).map((o) => o.keys.join(" "))).toEqual(["up enter", "enter", "down enter"])
})

test("pi's arrow list: not a numbered prompt, not one line, not far from the bottom", () => {
  expect(Rail.menuOf(claudeBody)).toEqual([])
  expect(Rail.menuOf(" Q\n \u2192 only\n other text at another indent")).toEqual([])
  expect(Rail.menuOf(" Q\n \u276f Yes\n   No")).toEqual([])
  const far = piBody.split("\n").slice(0, 7).concat(Array.from({ length: 9 }, (_, i) => "line " + i)).join("\n")
  expect(Rail.menuOf(far)).toEqual([])
  const ten = " Q\n \u2192 o0\n" + Array.from({ length: 11 }, (_, i) => "   o" + (i + 1)).join("\n")
  expect(Rail.menuOf(ten).length).toBe(9)
})

test("peek: reflexd's options, answered through reflexd", () => {
  const v = plain(Rail.peek(stateWith([ask()]), "t7"))
  expect(v).toEqual({
    pane: "t7", itemId: 5, machine: "", kind: "pi", head: "pi \u00b7 herdr", mark: "waiting", waitedMs: 120000,
    question: "Do you want to proceed?", via: "reflexd",
    options: [{ key: "1", label: "Yes", keys: null }, { key: "2", label: "No", keys: null }],
  })
  expect(plain(Rail.choice(v, "2"))).toEqual({ key: "2", label: "No", keys: null })
  expect(Rail.choice(v, "3")).toBe(null)
})

test("peek: pi with no options from reflexd gets its arrow list, answered with keys", () => {
  const v = Rail.peek(stateWith([ask({ body: piBody, options: [] })]), "t7")
  expect(v.via).toBe("keys")
  expect(v.question).toBe("Allow edit to daemon/src/main.ts?")
  expect(plain(Rail.choice(v, "3")).keys).toEqual(["down", "down", "enter"])
  // Only up, down and enter are ever pressed.
  const forged = { ...plain(v), options: [{ key: "1", label: "x", keys: ["ctrl+c"] }, { key: "2", label: "y", keys: [] }] }
  expect(Rail.choice(forged, "1")).toBe(null)
  expect(Rail.choice(forged, "2")).toBe(null)
})

test("peek: nothing to press, the latest question, other machines, and none", () => {
  const none = Rail.peek(stateWith([ask({ body: "working on it", options: [] })]), "t7")
  expect([none.via, none.options.length, none.question]).toEqual(["", 0, ""])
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

test("notice: who waits, where, and the question", () => {
  const words = { waiting: "{kind} is waiting", noQuestion: "Waiting for your answer" }
  expect(plain(Rail.notice(stateWith([ask()]), "t7", words)))
    .toEqual({ pane: "t7", title: "pi is waiting · herdr", body: "Do you want to proceed?" })
  const vps = stateWith([ask({ pane: "vps/t7" })], [agent("vps/t7", "blocked", { kind: "claude" })])
  expect(Rail.notice(vps, "vps/t7", words).title).toBe("claude is waiting · herdr · vps")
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
  // Over MAX_BEADS the ring is still drawn, and never folds into "+N".
  const many = Array.from({ length: 13 }, (_, i) => agent("t" + (i + 1), "idle"))
  const folded = plain(Rail.view({ agents: many, inbox: [] }, Rail.order([], many), true, null, null, lost))
  expect(folded.more).toBe(13)
  expect(folded.beads.map((b) => b.mark)).toEqual(["stopped"])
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
  expect(card.rows[1]).toMatchObject({ title: "Fix the login redirect", profile: "work", sub: "claude \u00b7 api \u00b7 crashed \u00b7 14 min ago" })
  // On its way back, and stuck: the subtitle says so instead.
  const busy = plain(Rail.stoppedCard(rows, now, { resuming: "resuming\u2026" }, { t9: true }, {}))
  expect(busy.rows[0]).toMatchObject({ state: "busy", sub: "pi \u00b7 reflex \u00b7 resuming\u2026" })
  const failed = plain(Rail.stoppedCard(rows, now, { couldNotResume: "couldn't resume it" }, {}, { t9: true }))
  expect(failed.rows[0]).toMatchObject({ state: "failed", sub: "pi \u00b7 reflex \u00b7 couldn't resume it" })
  // Nine keys at most: the rest wait their turn, and the count still says how
  // many were lost.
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
  // The ends hold: a further press stays on the drawn row, it does not wrap.
  expect(Rail.stepIndex(0, -1, 3)).toBe(0)
  expect(Rail.stepIndex(2, 1, 3)).toBe(2)
  expect(Rail.stepIndex(0, 1, 1)).toBe(0)
  // No rows select nothing.
  expect(Rail.stepIndex(0, 1, 0)).toBe(0)
  // A card that shrank under the selection lands back on a drawn row.
  expect(Rail.stepIndex(4, -1, 2)).toBe(1)
  expect(Rail.stepIndex(-3, 1, 2)).toBe(1)
})

test("a stopped mark is its own, and takes the bar's own colour", () => {
  expect(Rail.markOf("stopped")).toBe("stopped")
  expect(Rail.colour("stopped")).toBe("")
})
