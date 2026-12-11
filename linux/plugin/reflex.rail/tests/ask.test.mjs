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

test("rows: search shows matches under one header; ask shows every session", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const search = plain(Ask.rows("search", "hermes", s, en))
  expect(search).toEqual([
    { id: "s:t9", kind: "session", pane: "t9", title: "claude[tom] \u00b7 .hermes", detail: "claude[tom] \u00b7 .hermes \u00b7 waiting", chip: "", mark: "waiting", label: "claude[tom] \u00b7 .hermes", header: "Open a session" },
    { id: "s:vps/t3", kind: "session", pane: "vps/t3", title: "Move hermes onto the vps", detail: "pi \u00b7 vps-hermes-migration \u00b7 working", chip: "vps", mark: "working", label: "pi \u00b7 vps-hermes-migration on vps", header: "" }
  ])
  const ask = Ask.rows("ask", "fix the flaky e2e test", s, en)
  expect(ask.map((r) => r.pane)).toEqual(["t9", "t7", "vps/t3", "t5", "t2"])
  expect(ask.map((r) => r.header)).toEqual(["Sessions", "", "", "", ""])
  expect(Ask.rows("search", "nothing like it", s, en)).toEqual([])
})

test("selection: only you move it; a new list keeps it; alt+tab with nothing typed", () => {
  const ids = ["s:t9", "s:t7", "s:t5"]
  // Nothing chosen: the first row.
  expect(plain(Ask.settle({ selection: "", userPicked: false, ids, mode: "search", text: "", front: "" }))).toEqual({ selection: "s:t9", userPicked: false })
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
  const row = { id: "s:t5", kind: "session", pane: "t5", label: "pi \u00b7 pi-fabric-captain" }
  // Just opened: hints, and nothing on the right until you type.
  expect(plain(Ask.footer({ mode: "search", text: "", count: 3, selected: row, armed: "", problem: "" }, en))).toEqual({
    tone: "plain", icon: "", status: "", enter: "",
    hints: [{ key: "enter", what: "open" }, { key: "ctrl+shift+backspace", what: "close" }]
  })
  expect(Ask.footer({ mode: "search", text: "captain", count: 1, selected: row, armed: "", problem: "" }, en).enter).toBe("Open terminal")
  expect(plain(Ask.footer({ mode: "search", text: "zzz", count: 0, selected: null, armed: "", problem: "" }, en))).toEqual({
    tone: "plain", icon: "search", status: "No session matches \u201czzz\u201d \u2014 write it as a sentence to send it", hints: [], enter: ""
  })
  const armed = Ask.footer({ mode: "search", text: "captain", count: 1, selected: row, armed: row.label, problem: "" }, en)
  expect(plain(armed)).toMatchObject({ tone: "urgent", icon: "warn", status: "ctrl+shift+backspace again to close pi \u00b7 pi-fabric-captain \u2014 it ends the agent", hints: [], enter: "" })
  expect(Ask.footer({ mode: "search", text: "x", count: 1, selected: row, armed: "", problem: "Couldn't close it" }, en).status).toBe("Couldn't close it")
  // Ask: choose; Enter sends once sending is built (slice 3), so nothing yet.
  expect(plain(Ask.footer({ mode: "ask", text: "fix the rail now", count: 3, selected: row, armed: "", problem: "" }, en))).toEqual({
    tone: "plain", icon: "", status: "", hints: [{ key: "\u2191\u2193", what: "choose" }], enter: ""
  })
  expect(Ask.footer({ mode: "ask", text: "a\nb c d", count: 3, selected: row, multiline: true }, en).hints[0].key).toBe("tab")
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
