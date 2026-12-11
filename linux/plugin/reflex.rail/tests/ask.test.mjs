import { test, expect } from "bun:test"
import fs from "node:fs"
import vm from "node:vm"

// Ask.js and Rail.js are QML JavaScript libraries: load them the way the
// shell does, minus the pragma, with Ask's `.import "Rail.js" as Rail`
// given Rail.js itself, and test what they export.
const load = (file, globals = {}) => {
  const source = fs.readFileSync(new URL("../" + file, import.meta.url), "utf8")
    .replace(/^\.pragma library\s*/, "")
    .replace(/^\.import "Rail\.js" as Rail\s*$/m, "")
  const sandbox = { module: { exports: {} }, ...globals }
  vm.runInNewContext(source, sandbox, { filename: file })
  return sandbox.module.exports
}
const Rail = load("Rail.js")
const Ask = load("Ask.js", { Rail })
const plain = (v) => JSON.parse(JSON.stringify(v))
const en = JSON.parse(fs.readFileSync(new URL("../i18n/en.json", import.meta.url), "utf8"))

const agent = (pane, status, extra = {}) => ({ pane, name: pane, kind: "pi", status, cwd: "/mnt/hdd2/projects/reflex", title: "", seq: 1, session: "", parent: "", profile: "", ...extra })

test("placed as on Paper board 5: centred, 22% down below the bar", () => {
  // The board: DP-3 at 1x with the captured 26 px bar put the field at y 278.
  expect(plain(Ask.place(1920, 1080, 26))).toEqual({ x: 620, y: 278, width: 680 })
  // This machine: Hyprland reserves 22 px on both monitors.
  expect(plain(Ask.place(1920, 1080, 22))).toEqual({ x: 620, y: 275, width: 680 })
  // DP-1, 3840x2160 at 1.5: 2560x1440 logical.
  expect(plain(Ask.place(2560, 1440, 22))).toEqual({ x: 940, y: 354, width: 680 })
})

test("no bar, a narrow screen, and nonsense", () => {
  expect(plain(Ask.place(1920, 1080, 0))).toEqual({ x: 620, y: 258, width: 680 })
  expect(plain(Ask.place(600, 800, 0))).toEqual({ x: 0, y: 196, width: 600 })
  expect(plain(Ask.place(undefined, null, "x"))).toEqual({ x: 0, y: 20, width: 0 })
  expect(plain(Ask.place(1920, 1080, 5000))).toEqual({ x: 620, y: 1100, width: 680 })
})

// The Mac has no tests for looksLikeProse; this table is its behaviour,
// read from CommandBar.swift, so the port can be checked against it.
test("a request or a lookup: the Mac's rule, as a table", () => {
  const table = [
    // Lookups: a name, a folder, a few words.
    ["", false], ["   ", false], ["reflex", false], ["captain", false], ["pi reflex", false],
    ["herdr core rail", false], ["Fix", false], ["build.sh", false], ["reflex.", false],
    ["@vps reflex", false], ["tests fail", false], ["can't login", false],
    // Questions, however short.
    ["why?", true], ["rail?", true],
    // Four or more words.
    ["fix the flaky e2e test in the rail", true], ["a b c d", true],
    // Two or more words with sentence punctuation.
    ["hello, world", true], ["rail: broken", true], ["ok!  go", true],
    // A sentence's verb after the first word.
    ["staging is broken", true], ["tests fails", true], ["build keeps failing", true], ["It works", true],
    // Starts like an instruction or question.
    ["fix tests", true], ["Deploy staging", true], ["(fix) tests", true], ["summarise feed", true],
    // A trailing space after the question mark: the Mac checks the raw text.
    ["why? ", false]
  ]
  for (const [text, want] of table) expect([text, Ask.looksLikeProse(text)]).toEqual([text, want])
  expect(Ask.modeOf("captain")).toBe("search")
  expect(Ask.modeOf("fix the flaky e2e test in the rail")).toBe("ask")
})

const state = {
  agents: [
    agent("t2", "idle", { cwd: "/home/me", title: "Cross-check recent Antigravity fixes" }),
    agent("t5", "done", { cwd: "/mnt/hdd2/projects/pi-fabric-captain", title: "Q49 B / Q50 A: spawn 4.5e builder" }),
    agent("t7", "working", { title: "Ask bar designs on Paper" }),
    agent("t9", "blocked", { kind: "claude", profile: "tom", cwd: "/home/me/.hermes" }),
    agent("vps/t3", "working", { cwd: "/root/vps-hermes-migration", title: "Move hermes onto the vps" }),
    agent("-x", "idle"),
    agent("t1/../x", "idle")
  ]
}
const ord = ["t2", "t5", "t7", "t9", "vps/t3"]

test("sessions: recent first, then waiting, working, done, idle, then the rail's order", () => {
  expect(Ask.sessions(state, ord, [], "/home/me").map((s) => s.pane)).toEqual(["t9", "t7", "vps/t3", "t5", "t2"])
  expect(Ask.sessions(state, ord, ["t2", "t5"], "/home/me").map((s) => s.pane)).toEqual(["t2", "t5", "t9", "t7", "vps/t3"])
  // A recent pane that has gone is skipped; bad panes never become rows.
  expect(Ask.sessions(state, ord, ["t44", "t7"], "/home/me").map((s) => s.pane)).toEqual(["t7", "t9", "vps/t3", "t5", "t2"])
  expect(Ask.sessions(null, ord, [], "")).toEqual([])
  expect(Ask.sessions({ agents: "x" }, ord, [], "")).toEqual([])
})

test("sessions: what a row is made of", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const t9 = s.find((x) => x.pane === "t9")
  expect(plain(t9)).toMatchObject({ machine: "", kind: "claude", spec: "claude[tom]", folder: ".hermes", title: "", place: "~/.hermes", mark: "waiting" })
  const vps = s.find((x) => x.pane === "vps/t3")
  expect(plain(vps)).toMatchObject({ machine: "vps", folder: "vps-hermes-migration", place: "vps: /root/vps-hermes-migration" })
  expect(Ask.label(t9)).toBe("claude[tom] \u00b7 .hermes")
  expect(Ask.label(vps)).toBe("pi \u00b7 vps-hermes-migration on vps")
})

test("search: every word, anywhere in title, agent, folder, place, name or machine", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const panes = (text) => Ask.matches(s, text).map((x) => x.pane)
  expect(panes("captain")).toEqual(["t5"])
  expect(panes("CAPTAIN builder")).toEqual(["t5"])
  expect(panes("captain paper")).toEqual([])
  expect(panes("hermes")).toEqual(["t9", "vps/t3"])
  expect(panes("hermes vps")).toEqual(["vps/t3"])
  expect(panes("tom")).toEqual(["t9"])
  expect(panes("~/.hermes")).toEqual(["t9"])
  expect(panes("t7")).toEqual(["t7"])
  expect(panes("")).toEqual(["t9", "t7", "vps/t3", "t5", "t2"])
})

const folderList = {
  ok: true,
  folders: [
    { path: "/mnt/hdd2/projects/reflex", short: "/mnt/hdd2/projects/reflex", name: "reflex", desc: "&nbsp;·&nbsp;", branch: "linux-omarchy", ageHours: 0 },
    { path: "/mnt/hdd2/projects/streamvault", short: "/mnt/hdd2/projects/streamvault", name: "streamvault", desc: "Video &amp; audio vault", branch: "", ageHours: 3 },
    { path: "vps:/home/u/jev-fabric", short: "vps:/home/u/jev-fabric", name: "jev-fabric", desc: "", branch: "", ageHours: 900 },
    { path: "relative/path", name: "bad" },
    { path: "-x:/y", name: "bad machine" },
    { path: "/a\nb", name: "newline" },
    null
  ]
}

test("folders: valid paths only, plain descriptions, the machine from the path", () => {
  const fs = plain(Ask.folders(folderList))
  expect(fs.map((f) => f.path)).toEqual(["/mnt/hdd2/projects/reflex", "/mnt/hdd2/projects/streamvault", "vps:/home/u/jev-fabric"])
  expect(fs[0]).toEqual({ path: "/mnt/hdd2/projects/reflex", name: "reflex", short: "/mnt/hdd2/projects/reflex", desc: "", machine: "" })
  expect(fs[1].desc).toBe("Video & audio vault")
  expect(fs[2].machine).toBe("vps")
  expect(Ask.folders({ ok: false, error: "x" })).toEqual([])
  expect(Ask.folders(null)).toEqual([])
  expect(Ask.machineOfPath("/x")).toBe("")
  expect(Ask.machineOfPath("vps:/x")).toBe("vps")
  expect(Ask.machineOfPath("x")).toBe(null)
  expect(Ask.leaf("vps:/home/u/jev-fabric/")).toBe("jev-fabric")
  // A lookup lists only the folders that have every word.
  expect(Ask.folderMatches(fs, "vault audio").map((f) => f.name)).toEqual(["streamvault"])
  expect(Ask.folderMatches(fs, "")).toEqual([])
})

const answer = (over = {}) => ({
  ok: true, ms: 263, threshold: 6000, harness: "pi",
  decision: { decision: "choose", label: "", why: "", action: null },
  ranked: [
    { bp: 9700, label: "pi · reflex", action: { type: "prompt", pane: "t7" } },
    { bp: 300, label: "new pi in reflex", action: { type: "spawn", cwd: "/mnt/hdd2/projects/reflex" } },
    { bp: 200, label: "new pi in herdr", action: { type: "spawn", cwd: "/home/me/herdr" } },
    { bp: 100, label: "pi · captain", action: { type: "prompt", pane: "t5" } },
    { bp: 9900, label: "resume", action: { type: "resume", session: "abc" } }
  ],
  ...over
})
const words = "fix the flaky e2e test in the rail"
const ask = (over = {}) => ({ mode: "ask", request: words, answer: answer(), answerText: words, local: Ask.folders(folderList), indexed: true, machine: "", ...over })

test("TypeSafe's pick: sure, its best row, a new folder when nothing fits, never stale", () => {
  // Not sure: the best row that is not an earlier conversation.
  expect(Ask.pickOf(ask())).toBe("s:t7")
  expect(Ask.confident(ask(), "s:t7")).toBe(false)
  // Sure: what it decided, even an earlier conversation.
  const go = (action) => ask({ answer: answer({ decision: { decision: "go", action } }) })
  expect(Ask.pickOf(go({ type: "prompt", pane: "t5" }))).toBe("s:t5")
  expect(Ask.pickOf(go({ type: "spawn", cwd: "/x/y" }))).toBe("f:/x/y")
  expect(Ask.pickOf(go({ type: "resume", session: "abc" }))).toBe("r:abc")
  expect(Ask.confident(go({ type: "prompt", pane: "t5" }), "s:t5")).toBe(true)
  // Nothing close: a new folder; not while the index is empty, nor on a machine.
  const weak = answer({ ranked: [{ bp: 2499, action: { type: "prompt", pane: "t7" } }] })
  expect(Ask.pickOf(ask({ answer: weak }))).toBe("new")
  expect(Ask.pickOf(ask({ answer: weak, indexed: false }))).toBe("s:t7")
  expect(Ask.pickOf(ask({ answer: weak, machine: "vps" }))).toBe("s:t7")
  expect(Ask.pickOf(ask({ answer: answer({ ranked: [{ bp: 2500, action: { type: "spawn", cwd: "/x" } }] }) }))).toBe("f:/x")
  expect(Ask.pickOf(ask({ answer: answer({ ranked: [] }) }))).toBe("new")
  expect(Ask.pickOf(ask({ answer: answer({ ranked: [] }), indexed: false }))).toBe("")
  expect(Ask.confident(ask({ answer: answer({ decision: { decision: "go", action: { type: "spawn" } } }) }), "new")).toBe(false)
  // A stale answer, a lookup, or no answer: no pick.
  expect(Ask.pickOf(ask({ answerText: "fix the flaky" }))).toBe("")
  expect(Ask.pickOf(ask({ mode: "search" }))).toBe("")
  expect(Ask.pickOf(ask({ answer: null }))).toBe("")
  // No TypeSafe: the index's first folder when the words name it.
  const none = { ok: false, error: "no credential" }
  expect(Ask.pickOf(ask({ answer: none, request: "ask reflex about tests", answerText: "ask reflex about tests" }))).toBe("f:/mnt/hdd2/projects/reflex")
  expect(Ask.pickOf(ask({ answer: none }))).toBe("")
  expect(Ask.localNamed([{ name: "acme-web", path: "/p/acme-web" }], "fix acme login")).toBe("/p/acme-web")
  expect(Ask.localNamed([{ name: "acme-web", path: "/p/acme-web" }], "fix acm login")).toBe("")
})

test("rows: search lists matching sessions, then matching folders", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const local = Ask.folders(folderList)
  const search = plain(Ask.rows({ mode: "search", request: "hermes", sessions: s, folders: local, kind: "pi" }, en))
  expect(search).toEqual([
    { id: "s:t9", kind: "session", pane: "t9", agent: "claude", title: "claude[tom] \u00b7 .hermes", detail: "claude[tom] \u00b7 .hermes \u00b7 waiting", chip: "", mark: "waiting", bp: null, pick: false, label: "claude[tom] \u00b7 .hermes", header: "Open a session" },
    { id: "s:vps/t3", kind: "session", pane: "vps/t3", agent: "pi", title: "Move hermes onto the vps", detail: "pi \u00b7 vps-hermes-migration \u00b7 working", chip: "vps", mark: "working", bp: null, pick: false, label: "pi \u00b7 vps-hermes-migration on vps", header: "" }
  ])
  const both = plain(Ask.rows({ mode: "search", request: "reflex", sessions: s, folders: local, kind: "pi" }, en))
  expect(both.map((r) => [r.id, r.header])).toEqual([["s:t7", "Open a session"], ["f:/mnt/hdd2/projects/reflex", "Start in a folder"]])
  expect(both[1]).toMatchObject({ kind: "folder", path: "/mnt/hdd2/projects/reflex", title: "reflex", detail: "new pi \u00b7 /mnt/hdd2/projects/reflex", chip: "", label: "pi in reflex" })
  const vps = plain(Ask.rows({ mode: "search", request: "jev", sessions: s, folders: local, kind: "claude" }, en))
  expect(vps).toEqual([expect.objectContaining({ id: "f:vps:/home/u/jev-fabric", chip: "vps", detail: "new claude \u00b7 vps:/home/u/jev-fabric", label: "claude in jev-fabric on vps", header: "Start in a folder" })])
  expect(Ask.rows({ mode: "search", request: "nothing like it", sessions: s, folders: local }, en)).toEqual([])
})

test("rows: ask lists sessions by TypeSafe's weight, then folders, its pick on top", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const local = Ask.folders(folderList)
  // Before TypeSafe answers: every session in recent order, the index's folders.
  const before = Ask.rows({ mode: "ask", request: words, sessions: s, folders: local, kind: "pi", home: "/home/me" }, en)
  expect(before.map((r) => r.id)).toEqual(["s:t9", "s:t7", "s:vps/t3", "s:t5", "s:t2", "f:/mnt/hdd2/projects/reflex", "f:/mnt/hdd2/projects/streamvault", "f:vps:/home/u/jev-fabric"])
  expect(before.map((r) => r.header)).toEqual(["Sessions", "", "", "", "", "Start in a folder", "", ""])
  // Its answer: weights, its folders first (once each), its pick on top.
  const o = { mode: "ask", request: words, sessions: s, folders: local, kind: "pi", home: "/home/me", answer: answer(), answerText: words }
  const pick = Ask.pickOf({ ...o, local, indexed: true })
  const after = Ask.rows({ ...o, pick, unsure: true }, en)
  expect(after.map((r) => r.id)).toEqual(["s:t7", "s:t5", "s:t9", "s:vps/t3", "s:t2", "f:/mnt/hdd2/projects/reflex", "f:/home/me/herdr", "f:/mnt/hdd2/projects/streamvault", "f:vps:/home/u/jev-fabric"])
  expect(after.map((r) => r.bp)).toEqual([9700, 100, null, null, null, 300, 200, null, null])
  expect(after.map((r) => r.pick)).toEqual([true, false, false, false, false, false, false, false, false])
  expect(after.map((r) => r.header)).toEqual(["TypeSafe\u2019s best guess", "Sessions", "", "", "", "Start in a folder", "", "", ""])
  expect(after[6]).toMatchObject({ title: "herdr", detail: "new pi \u00b7 ~/herdr" })
  expect(Ask.rows({ ...o, pick, unsure: false }, en)[0].header).toBe("TypeSafe\u2019s pick")
  // A folder pick comes up from below the sessions.
  const fp = Ask.rows({ ...o, pick: "f:/mnt/hdd2/projects/streamvault" }, en)
  expect(fp.map((r) => r.id).slice(0, 2)).toEqual(["f:/mnt/hdd2/projects/streamvault", "s:t7"])
  expect(fp.map((r) => r.header).slice(0, 3)).toEqual(["TypeSafe\u2019s pick", "Sessions", ""])
  // A pick with no row (a new folder, until slice 4) puts nothing on top.
  const np = Ask.rows({ ...o, pick: "new" }, en)
  expect(np[0].id).toBe("s:t7")
  expect(np[0].header).toBe("Sessions")
  expect(np.some((r) => r.pick)).toBe(false)
  // A stale answer weighs nothing.
  expect(Ask.rows({ ...o, answerText: "fix" }, en).map((r) => r.bp).filter((b) => b !== null)).toEqual([])
  // Eight folders at most.
  const many = Array.from({ length: 12 }, (_, i) => ({ path: "/p/f" + i, name: "f" + i, short: "/p/f" + i, desc: "", machine: "" }))
  expect(Ask.rows({ mode: "ask", request: words, sessions: [], folders: many }, en).length).toBe(8)
})

test("rows: once you have chosen, an answer adds weights but moves nothing", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const before = Ask.rows({ mode: "ask", request: words, sessions: s, folders: [] }, en).map((r) => r.id)
  const o = { mode: "ask", request: words, sessions: s, folders: [], answer: answer(), answerText: words, pick: "s:t7", held: before }
  const after = Ask.rows(o, en)
  // TypeSafe's own folders are new rows: they follow.
  expect(after.map((r) => r.id)).toEqual(before.concat(["f:/mnt/hdd2/projects/reflex", "f:/home/me/herdr"]))
  expect(after.find((r) => r.id === "s:t7").bp).toBe(9700)
  // A row that was not there follows the ones that were.
  expect(Ask.rows({ ...o, held: ["s:t2", "s:t9"] }, en).map((r) => r.id).slice(0, 3)).toEqual(["s:t2", "s:t9", "s:t7"])
})

test("answers: kept a minute, by words, harness, machine and live sessions; 24 at most", () => {
  const k = Ask.answerKey("", "", ["t7", "t2"], words)
  expect(k).toBe(Ask.answerKey("", "", ["t2", "t7"], words))
  expect(k).not.toBe(Ask.answerKey("", "", ["t2"], words))
  expect(k).not.toBe(Ask.answerKey("claude", "", ["t2", "t7"], words))
  let a = Ask.remember({}, k, answer(), 1000)
  expect(Ask.recall(a, k, 1000 + 59999).ms).toBe(263)
  expect(Ask.recall(a, k, 1000 + 60000)).toBe(null)
  expect(Ask.recall(a, "other", 1000)).toBe(null)
  // A failed answer is not kept: the next pause asks again.
  expect(Object.keys(Ask.remember({}, k, { ok: false, error: "x" }, 1))).toEqual([])
  for (let i = 0; i < 30; i++) a = Ask.remember(a, "w" + i, answer(), 2000 + i)
  expect(Object.keys(a).length).toBe(24)
  expect(a[k]).toBe(undefined)
  expect(a.w29.at).toBe(2029)
  expect(Ask.wantsAnswer("ask", "fix")).toBe(true)
  expect(Ask.wantsAnswer("ask", "fi")).toBe(false)
  expect(Ask.wantsAnswer("search", "captain")).toBe(false)
})

test("Enter: open, start, send, or wait for TypeSafe", () => {
  const session = { id: "s:t7", kind: "session", pane: "t7", label: "pi \u00b7 reflex" }
  const folder = { id: "f:/p/reflex", kind: "folder", path: "/p/reflex", title: "reflex", label: "pi in reflex" }
  const base = { phase: "typing", mode: "ask", request: words, selected: session, userPicked: false, thinking: false, wants: true, answerText: words, kind: "pi" }
  const plan = (over) => plain(Ask.enterPlan({ ...base, ...over }))
  // A lookup opens: a session's terminal, or a fresh session in a folder.
  expect(plan({ mode: "search", request: "reflex" })).toEqual({ act: "open", pane: "t7" })
  expect(plan({ mode: "search", request: "reflex", selected: folder })).toEqual({ act: "start", path: "/p/reflex", text: "", open: true, label: "pi in reflex" })
  expect(plan({ request: "" })).toEqual({ act: "open", pane: "t7" })
  // A request goes to the selected row once TypeSafe has read these words.
  expect(plan({})).toEqual({ act: "send", pane: "t7", text: words, label: "pi \u00b7 reflex" })
  expect(plan({ selected: folder })).toEqual({ act: "start", path: "/p/reflex", text: words, open: false, label: "pi in reflex" })
  // Not yet read, or reading: wait, unless you chose the row yourself.
  expect(plan({ answerText: "" })).toEqual({ act: "wait" })
  expect(plan({ thinking: true })).toEqual({ act: "wait" })
  expect(plan({ thinking: true, userPicked: true })).toEqual({ act: "send", pane: "t7", text: words, label: "pi \u00b7 reflex" })
  // Under 3 characters TypeSafe is never asked: no wait.
  expect(plan({ request: "fx?", answerText: "", wants: false })).toEqual({ act: "send", pane: "t7", text: "fx?", label: "pi \u00b7 reflex" })
  // Sending or sent: nothing; nothing selected: nothing.
  expect(plan({ phase: "sending" })).toEqual({ act: "none" })
  expect(plan({ phase: "sent" })).toEqual({ act: "none" })
  expect(plan({ selected: null })).toEqual({ act: "none" })
  // Failed: Enter tries again.
  expect(plan({ phase: "failed" }).act).toBe("send")
  expect(Ask.paneOfStart("started rx1-42 in t2g4")).toBe("t2g4")
  expect(Ask.paneOfStart("started rx1-42 in vps/t7")).toBe("vps/t7")
  expect(Ask.paneOfStart("started rx1-42 but could not give it your request (x) — is it still waiting on you?")).toBe("")
  expect(Ask.paneOfStart("started x in -bad")).toBe("")
})

test("selection: only you move it; a new list keeps it; alt+tab with nothing typed", () => {
  const ids = ["s:t9", "s:t7", "s:t5"]
  // Nothing chosen: the first row.
  expect(plain(Ask.settle({ selection: "", userPicked: false, ids, mode: "search", text: "", front: "" }))).toEqual({ selection: "s:t9", userPicked: false })
  // TypeSafe's pick, when listed, until you choose; never over your choice.
  expect(Ask.settle({ selection: "s:t9", userPicked: false, ids, mode: "ask", text: "x y z w", front: "", pick: "s:t5" }).selection).toBe("s:t5")
  expect(Ask.settle({ selection: "s:t7", userPicked: true, ids, mode: "ask", text: "x y z w", front: "", pick: "s:t5" }).selection).toBe("s:t7")
  expect(Ask.settle({ selection: "", userPicked: false, ids, mode: "ask", text: "x y z w", front: "", pick: "new" }).selection).toBe("s:t9")
  // A row you chose stays chosen while it is listed, wherever it moves.
  expect(plain(Ask.settle({ selection: "s:t5", userPicked: true, ids: ["s:t5", "s:t9"], mode: "search", text: "t", front: "" }))).toEqual({ selection: "s:t5", userPicked: true })
  // Once it has gone, back to the first row, and no longer yours.
  expect(plain(Ask.settle({ selection: "s:t44", userPicked: true, ids, mode: "search", text: "t", front: "" }))).toEqual({ selection: "s:t9", userPicked: false })
  // Not chosen by you: the first row again when the list changes.
  expect(plain(Ask.settle({ selection: "s:t7", userPicked: false, ids, mode: "search", text: "t", front: "" }))).toEqual({ selection: "s:t9", userPicked: false })
  // Already in the first session's terminal with nothing typed: the next one.
  expect(Ask.settle({ selection: "", userPicked: false, ids, mode: "search", text: "", front: "t9" }).selection).toBe("s:t7")
  // Typed words mean the match itself, even the session you are in.
  expect(Ask.settle({ selection: "", userPicked: false, ids, mode: "search", text: "t9", front: "t9" }).selection).toBe("s:t9")
  expect(Ask.settle({ selection: "", userPicked: false, ids: ["s:t9"], mode: "search", text: "", front: "t9" }).selection).toBe("s:t9")
  expect(Ask.settle({ selection: "x", userPicked: true, ids: [], mode: "search", text: "", front: "" }).selection).toBe("")
})

test("moving stops at either end", () => {
  const ids = ["s:a", "s:b", "s:c"]
  expect(Ask.move(ids, "s:a", 1)).toBe("s:b")
  expect(Ask.move(ids, "s:c", 1)).toBe("s:c")
  expect(Ask.move(ids, "s:a", -1)).toBe("s:a")
  expect(Ask.move(ids, "gone", 1)).toBe("s:b")
  expect(Ask.move([], "s:a", 1)).toBe("")
})

test("footer: hints, no match, the close warning, and what Enter does", () => {
  const row = { id: "s:t5", kind: "session", pane: "t5", agent: "pi", label: "pi \u00b7 pi-fabric-captain" }
  // Just opened: hints, and nothing on the right until you type.
  expect(plain(Ask.footer({ mode: "search", text: "", count: 3, selected: row, armed: "", problem: "" }, en))).toEqual({
    tone: "plain", icon: "", status: "", meta: "", enter: "",
    hints: [{ key: "enter", what: "open" }, { key: "ctrl+shift+backspace", what: "close" }, { key: "", what: "type a request to send it" }]
  })
  expect(Ask.footer({ mode: "search", text: "captain", count: 1, selected: row, armed: "", problem: "" }, en).enter).toBe("Open terminal")
  expect(plain(Ask.footer({ mode: "search", text: "zzz", count: 0, selected: null, armed: "", problem: "" }, en))).toEqual({
    tone: "plain", icon: "search", status: "No session matches \u201czzz\u201d \u2014 write it as a sentence to send it", meta: "", hints: [], enter: ""
  })
  const armed = Ask.footer({ mode: "search", text: "captain", count: 1, selected: row, armed: row.label, problem: "" }, en)
  expect(plain(armed)).toMatchObject({ tone: "urgent", icon: "warn", status: "ctrl+shift+backspace again to close pi \u00b7 pi-fabric-captain \u2014 it ends the agent", hints: [], enter: "" })
  expect(Ask.footer({ mode: "search", text: "x", count: 1, selected: row, armed: "", problem: "Couldn't close it" }, en).status).toBe("Couldn't close it")
  // Ask, before TypeSafe answers: choose, send & open; Enter sends to the row.
  expect(plain(Ask.footer({ mode: "ask", text: "fix the rail now", count: 3, selected: row, armed: "", problem: "" }, en))).toEqual({
    tone: "plain", icon: "", status: "", meta: "", hints: [{ key: "\u2191\u2193", what: "choose" }, { key: "ctrl+enter", what: "send & open" }], enter: "Send to pi"
  })
  expect(Ask.footer({ mode: "ask", text: "a\nb c d", count: 3, selected: row, multiline: true }, en).hints[0].key).toBe("tab")
  const folder = { id: "f:/p/reflex", kind: "folder", path: "/p/reflex", title: "reflex" }
  expect(Ask.footer({ mode: "ask", text: "fix the rail now", count: 3, selected: folder, kind: "pi" }, en).enter).toBe("Start pi in reflex")
  expect(Ask.footer({ mode: "search", text: "reflex", count: 3, selected: folder, kind: "claude" }, en).enter).toBe("Start claude in reflex")
})

test("footer: TypeSafe reading, its answer, not sure, not answering; sending and failed", () => {
  const row = { id: "s:t7", kind: "session", pane: "t7", agent: "pi", label: "pi \u00b7 reflex" }
  const o = { mode: "ask", text: "fix the rail now", count: 3, selected: row, armed: "", problem: "", phase: "typing" }
  expect(plain(Ask.footer({ ...o, thinking: true }, en))).toMatchObject({ status: "TypeSafe is reading\u2026", hints: [], enter: "Send to pi" })
  expect(plain(Ask.footer({ ...o, answer: { ok: true, ms: 263.4 } }, en))).toEqual({
    tone: "plain", icon: "", status: "TypeSafe", meta: "263 ms", hints: [{ key: "ctrl+enter", what: "send & open" }], enter: "Send to pi"
  })
  expect(Ask.footer({ ...o, answer: { ok: true, ms: 263 }, unsure: true }, en).status).toBe("TypeSafe isn\u2019t sure \u2014 \u2191\u2193 to choose")
  expect(plain(Ask.footer({ ...o, answer: { ok: false, error: "no credential" } }, en))).toMatchObject({
    tone: "urgent", icon: "warn", status: "TypeSafe isn\u2019t answering \u2014 \u2191\u2193 to choose \u00b7 run reflex-decision-key", enter: "Send to pi"
  })
  expect(Ask.footer({ ...o, indexing: true }, en).status).toBe("Indexing your projects\u2026")
  // Sending: TypeSafe's line stays, nothing to press.
  expect(plain(Ask.footer({ ...o, phase: "sending", answer: { ok: true, ms: 263 } }, en))).toEqual({
    tone: "plain", icon: "", status: "TypeSafe", meta: "263 ms", hints: [], enter: ""
  })
  // Failed: the reason, in place of everything else.
  expect(plain(Ask.footer({ ...o, phase: "failed", failure: "pane t7 is gone", answer: { ok: true, ms: 263 } }, en))).toEqual({
    tone: "urgent", icon: "warn", status: "pane t7 is gone", meta: "", hints: [], enter: ""
  })
})

test("recents: touched first, once, sixty at most; saved and read back", () => {
  expect(Ask.touch(["t1", "t2"], "t2")).toEqual(["t2", "t1"])
  expect(Ask.touch(["t2", "t1"], "t2")).toEqual(["t2", "t1"])
  expect(Ask.touch(["t1"], "-x")).toEqual(["t1"])
  const many = Array.from({ length: 70 }, (_, i) => "t" + i)
  expect(Ask.touch(many, "t99").length).toBe(60)
  expect(Ask.parseRecents('["t1","vps/t2","-x",3]')).toEqual(["t1", "vps/t2"])
  expect(Ask.parseRecents("{")).toEqual([])
  expect(Ask.parseRecents('{"a":1}')).toEqual([])
  expect(Ask.paneOfApp("reflex.t2cw")).toBe("t2cw")
  expect(Ask.paneOfApp("reflex.vps/t7")).toBe("vps/t7")
  expect(Ask.paneOfApp("reflex.-x")).toBe("")
  expect(Ask.paneOfApp("Alacritty")).toBe("")
  expect(Ask.paneOfApp(null)).toBe("")
})
