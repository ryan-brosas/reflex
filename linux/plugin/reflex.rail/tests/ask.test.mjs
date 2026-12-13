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
    agent("t2", "idle", { cwd: "/home/me", title: "Cross-check recent Antigravity fixes", session: "s-t2" }),
    agent("t5", "done", { cwd: "/mnt/hdd2/projects/pi-fabric-captain", title: "Q49 B / Q50 A: spawn 4.5e builder", session: "s-t5" }),
    agent("t7", "working", { title: "Ask bar designs on Paper", session: "s-t7" }),
    agent("t9", "blocked", { kind: "claude", profile: "tom", cwd: "/home/me/.hermes", session: "s-t9" }),
    agent("vps/t3", "working", { cwd: "/root/vps-hermes-migration", title: "Move hermes onto the vps", session: "s-vps-t3" }),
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
  expect(plain(t9)).toMatchObject({ machine: "", kind: "claude", profile: "tom", spec: "claude[tom]", folder: ".hermes", title: "", place: "~/.hermes", mark: "waiting" })
  const vps = s.find((x) => x.pane === "vps/t3")
  expect(plain(vps)).toMatchObject({ machine: "vps", folder: "vps-hermes-migration", place: "vps: /root/vps-hermes-migration" })
  expect(Ask.label(t9)).toBe("claude[tom] \u00b7 .hermes")
  expect(Ask.label(vps)).toBe("pi \u00b7 vps-hermes-migration on vps")
})

test("closing a session: the row goes at once, back only if reflexd refuses", () => {
  const list = Ask.sessions(state, ord, [], "/home/me")
  const panes = (dropped) => Ask.without(list, dropped).map((s) => s.pane)
  // Nothing closing: every row is there.
  expect(panes([])).toEqual(["t9", "t7", "vps/t3", "t5", "t2"])
  // The second press: the row goes before reflexd answers (the Mac's
  // Store.close), so it is not in the list while the call is out.
  let dropped = Ask.closeHold([], "t9", true)
  expect(dropped).toEqual(["t9"])
  expect(panes(dropped)).toEqual(["t7", "vps/t3", "t5", "t2"])
  // reflexd refused: the row comes back, and says nothing else.
  dropped = Ask.closeHold(dropped, "t9", false)
  expect(dropped).toEqual([])
  expect(panes(dropped)).toEqual(["t9", "t7", "vps/t3", "t5", "t2"])
  // Two closes of one pane, or a release with nothing held: still one list.
  expect(Ask.closeHold(Ask.closeHold([], "t9", true), "t9", true)).toEqual(["t9"])
  expect(Ask.closeHold([], "t9", false)).toEqual([])
  // A close that went through: reflexd no longer lists the pane, so nothing
  // stays held and a new session can take its name.
  expect(Ask.stillListed(["t9", "t2"], [{ pane: "t2" }])).toEqual(["t2"])
  expect(Ask.stillListed(["t9"], null)).toEqual([])
  expect(Ask.stillListed(null, [{ pane: "t2" }])).toEqual([])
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

test("folders: a lookup matches the whole description, the row shows it clipped", () => {
  const desc = "x".repeat(130) + " reflex notes " + "y".repeat(20)
  const fs = Ask.folders({ ok: true, folders: [{ path: "/p/projects", short: "/p/projects", name: "projects", desc }] })
  expect(fs[0].desc).toBe(desc)
  expect(Ask.folderMatches(fs, "reflex").map((f) => f.name)).toEqual(["projects"])
  const rows = Ask.rows({ mode: "search", request: "reflex", sessions: [], folders: fs, kind: "pi" }, en)
  const row = rows.find((r) => r.kind === "folder")
  expect(row.id).toBe("f:/p/projects")
  expect(row.detail).toBe("new pi \u00b7 /p/projects \u00b7 " + "x".repeat(119) + "\u2026")
})

test("footer: a lookup that matches nothing says so although the Choose row is listed", () => {
  const rows = Ask.rows({ mode: "search", request: "nothing like it", sessions: [], folders: [], kind: "pi" }, en)
  expect(rows.map((r) => r.kind)).toEqual(["chooseFolder"])
  expect(Ask.found(rows)).toBe(0)
  const foot = plain(Ask.footer({ mode: "search", text: "nothing like it", count: rows.length, found: Ask.found(rows), selected: rows[0] }, en))
  expect(foot).toMatchObject({ icon: "search", status: "No session matches \u201cnothing like it\u201d \u2014 write it as a sentence to send it" })
  const hit = Ask.rows({ mode: "search", request: "reflex", sessions: [], folders: Ask.folders(folderList), kind: "pi" }, en)
  expect(Ask.found(hit)).toBe(1)
  expect(Ask.footer({ mode: "search", text: "reflex", count: hit.length, found: Ask.found(hit), selected: hit[0] }, en).icon).toBe("")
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

// A dry run (ctrl+shift+enter): the words ranked, where Enter would send them,
// TypeSafe's ms, and nothing sent. The Mac's Try routing card
// (RoutingPane.swift:1080), in the bar.
test("dry run: where it would go, its ms, and that nothing was sent", () => {
  const rows = [
    { id: "s:t7", kind: "session", title: "Ask bar designs on Paper" },
    { id: "f:/mnt/hdd2/projects/reflex", kind: "folder", title: "reflex" },
    { id: "r:abc", kind: "resume", title: "herdr migration" }
  ]
  const dry = (over = {}) => Ask.dryOf({ mode: "ask", request: words, answer: answer(), answerText: words, rows, ...over })
  // Not sure: TypeSafe's best row, named by its own label, and the bar says so.
  expect(plain(dry({ pick: "s:t7" }))).toEqual({
    verdict: "Would ask you", target: "pi \u00b7 reflex", ms: 263,
    status: "Would ask you \u2192 pi \u00b7 reflex",
    meta: "263 ms \u00b7 dry run, nothing sent",
    line: "Would ask you \u2192 pi \u00b7 reflex \u00b7 263 ms \u00b7 dry run, nothing sent"
  })
  // Sure: the arrow TypeSafe puts on its label is not doubled.
  const go = answer({ decision: { decision: "go", label: "\u2192 pi \u00b7 captain", why: "names the folder", action: { type: "prompt", pane: "t5" } } })
  expect(plain(dry({ answer: go, pick: "s:t5" }))).toEqual({
    verdict: "Would route", target: "pi \u00b7 captain", ms: 263,
    status: "Would route \u2192 pi \u00b7 captain",
    meta: "263 ms \u00b7 dry run, nothing sent",
    line: "Would route \u2192 pi \u00b7 captain \u00b7 263 ms \u00b7 dry run, nothing sent"
  })
  // Nothing fits: a new folder, said in words (the Mac's pick is a new agent).
  expect(plain(dry({ pick: "new" })).target).toBe("a new agent in a new folder")
  expect(plain(dry({ pick: "new" })).verdict).toBe("Would ask you")
  // The pill is TypeSafe's word, on the words alone: sure, even for a new folder.
  expect(plain(dry({ pick: "new", answer: answer({ decision: { decision: "go", action: { type: "spawn", cwd: "/x" } } }) })).line)
    .toBe("Would route \u2192 a new agent in a new folder \u00b7 263 ms \u00b7 dry run, nothing sent")
  // /new token formats directly without needing a paid /api/candidates reply,
  // and never mixes an unrelated decision: "go" with "new".
  expect(plain(dry({ newFolder: true, machine: "", answer: null, answerText: "", pick: "new" }))).toEqual({
    verdict: "Would ask you", target: "a new agent in a new folder", ms: null,
    status: "Would ask you \u2192 a new agent in a new folder",
    meta: "\u2014 \u00b7 dry run, nothing sent",
    line: "Would ask you \u2192 a new agent in a new folder \u00b7 \u2014 \u00b7 dry run, nothing sent"
  })
  expect(plain(dry({ newFolder: true, machine: "", answer: go, pick: "new" }))).toEqual({
    verdict: "Would ask you", target: "a new agent in a new folder", ms: null,
    status: "Would ask you \u2192 a new agent in a new folder",
    meta: "\u2014 \u00b7 dry run, nothing sent",
    line: "Would ask you \u2192 a new agent in a new folder \u00b7 \u2014 \u00b7 dry run, nothing sent"
  })
  // No pick at all, an earlier session, a folder: still said, never sent.
  expect(plain(dry({ pick: "" })).line).toBe("Would ask you \u2192 nothing to route to yet \u00b7 263 ms \u00b7 dry run, nothing sent")
  // An earlier session and a folder: TypeSafe's label for that action first,
  // else the row it sits on.
  expect(plain(dry({ pick: "f:/mnt/hdd2/projects/reflex" })).target).toBe("new pi in reflex")
  expect(plain(dry({ pick: "r:abc" })).target).toBe("resume")
  expect(plain(dry({ pick: "f:/mnt/hdd2/projects/reflex", answer: answer({ ranked: [] }) })).target).toBe("reflex")
  expect(plain(dry({ pick: "r:abc", answer: answer({ ranked: [] }) })).target).toBe("herdr migration")
  // Real daemon ranked resume candidates carry cwd: a higher-bp resume in the
  // same cwd as a spawn must not hijack pickName() for f:<cwd>.
  const collision = answer({
    decision: { decision: "choose", label: "", why: "", action: null },
    ranked: [
      { bp: 9100, label: "resume claude \u00b7 old thread", action: { type: "resume", session: "abc", cwd: "/mnt/hdd2/projects/reflex", kind: "claude" } },
      { bp: 7200, label: "new pi in reflex", action: { type: "spawn", cwd: "/mnt/hdd2/projects/reflex" } }
    ]
  })
  const collisionPick = Ask.pickOf(ask({ answer: collision }))
  expect(collisionPick).toBe("f:/mnt/hdd2/projects/reflex")
  expect(plain(dry({ answer: collision, pick: collisionPick })).target).toBe("new pi in reflex")
  expect(plain(dry({ answer: collision, pick: "r:abc" })).target).toBe("resume claude \u00b7 old thread")
  // A row is named by its title when TypeSafe's answer has no label for it.
  expect(plain(dry({ pick: "s:t7", answer: answer({ ranked: [] }) })).target).toBe("Ask bar designs on Paper")
  // Not reachable: no verdict, a dash for the ms (even when reflexd includes
  // numeric ms on !ok replies), and still nothing sent.
  expect(plain(dry({ pick: "", answer: { ok: false, error: "no credential" } }))).toEqual({
    verdict: "", target: "", ms: null,
    status: "No ranking",
    meta: "\u2014 \u00b7 dry run, nothing sent",
    line: "No ranking \u00b7 \u2014 \u00b7 dry run, nothing sent"
  })
  expect(plain(dry({ pick: "", answer: { ok: false, error: "no credential", ms: 14 } }))).toEqual({
    verdict: "", target: "", ms: null,
    status: "No ranking",
    meta: "\u2014 \u00b7 dry run, nothing sent",
    line: "No ranking \u00b7 \u2014 \u00b7 dry run, nothing sent"
  })
  expect(plain(dry({ pick: "s:t7", answer: { ok: true, ranked: [] } })).ms).toBe(null)
  expect(plain(dry({ pick: "s:t7", answer: { ok: true, ranked: [] } })).line).toBe("Would ask you \u2192 Ask bar designs on Paper \u00b7 \u2014 \u00b7 dry run, nothing sent")
  // Nothing to dry run: a lookup, no request, no answer, a stale answer.
  expect(dry({ mode: "search" })).toBe(null)
  expect(dry({ request: "" })).toBe(null)
  expect(dry({ answer: null })).toBe(null)
  expect(dry({ answerText: "fix the flaky" })).toBe(null)
  expect(Ask.DRY_KEY).toBe("ctrl+shift+enter")
  // Passing the i18n catalog or custom translations overrides the defaults.
  expect(plain(Ask.dryOf({ mode: "ask", request: words, answer: answer(), answerText: words, rows, pick: "s:t7" }, en)))
    .toEqual(plain(dry({ pick: "s:t7" })))
  expect(plain(Ask.dryOf({ mode: "ask", request: words, answer: answer(), answerText: words, rows, pick: "s:t7" }, {
    "ask.dryAsk": "Ask", "ask.dryHead": "{verdict}: {target}", "ask.dryMeta": "{ms}", "ask.dryLine": "{verdict}: {target} ({ms})"
  }))).toEqual({
    verdict: "Ask", target: "pi \u00b7 reflex", ms: 263,
    status: "Ask: pi \u00b7 reflex", meta: "263 ms", line: "Ask: pi \u00b7 reflex (263 ms)"
  })
  expect(plain(Ask.dryOf({ mode: "ask", request: words, answer: { ok: false, ms: 14 }, answerText: words, rows, pick: "" }, {
    "ask.dryNoRank": "Down", "ask.dryMeta": "({ms})", "ask.dryFailed": "Down ({ms})", "ask.dryNoMs": "?"
  }))).toEqual({
    verdict: "", target: "", ms: null,
    status: "Down", meta: "(?)", line: "Down (?)"
  })
})

test("rows: search lists matching sessions, then matching folders", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const local = Ask.folders(folderList)
  const search = plain(Ask.rows({ mode: "search", request: "hermes", sessions: s, folders: local, kind: "pi" }, en))
  expect(search).toEqual([
    { id: "s:t9", kind: "session", pane: "t9", agent: "claude[tom]", title: "claude[tom] \u00b7 .hermes", detail: "claude[tom] \u00b7 .hermes \u00b7 waiting", chip: "", mark: "waiting", bp: null, pick: false, label: "claude[tom] \u00b7 .hermes", header: "Open a session" },
    { id: "s:vps/t3", kind: "session", pane: "vps/t3", agent: "pi", title: "Move hermes onto the vps", detail: "pi \u00b7 vps-hermes-migration \u00b7 working", chip: "vps", mark: "working", bp: null, pick: false, label: "pi \u00b7 vps-hermes-migration on vps", header: "" },
    { id: "choose", kind: "chooseFolder", title: "Choose folder\u2026", detail: en["ask.chooseFolderDetail"], chip: "", mark: "", bp: null, pick: false, label: "Choose folder\u2026", header: "Other" }
  ])
  const both = plain(Ask.rows({ mode: "search", request: "reflex", sessions: s, folders: local, kind: "pi" }, en))
  expect(both.map((r) => [r.id, r.header])).toEqual([["s:t7", "Open a session"], ["f:/mnt/hdd2/projects/reflex", "Start in a folder"], ["choose", "Other"]])
  expect(both[1]).toMatchObject({ kind: "folder", path: "/mnt/hdd2/projects/reflex", title: "reflex", detail: "new pi \u00b7 /mnt/hdd2/projects/reflex", chip: "", label: "pi in reflex" })
  const vps = plain(Ask.rows({ mode: "search", request: "jev", sessions: s, folders: local, kind: "claude" }, en))
  expect(vps.map((r) => [r.id, r.header])).toEqual([["f:vps:/home/u/jev-fabric", "Start in a folder"], ["choose", "Other"]])
  expect(vps[0]).toEqual(expect.objectContaining({ id: "f:vps:/home/u/jev-fabric", chip: "vps", detail: "new claude \u00b7 vps:/home/u/jev-fabric", label: "claude in jev-fabric on vps", header: "Start in a folder" }))
  expect(Ask.rows({ mode: "search", request: "nothing like it", sessions: s, folders: local }, en).map((r) => r.id)).toEqual(["choose"])
  expect(Ask.rows({ mode: "search", request: "nothing like it", sessions: s, folders: local, machine: "vps" }, en)).toEqual([])
})

test("rows: ask lists sessions by TypeSafe's weight, then folders, its pick on top", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const local = Ask.folders(folderList)
  // Before TypeSafe answers: every session in recent order, the index's folders.
  const before = Ask.rows({ mode: "ask", request: words, sessions: s, folders: local, kind: "pi", home: "/home/me" }, en)
  expect(before.map((r) => r.id)).toEqual(["s:t9", "s:t7", "s:vps/t3", "s:t5", "s:t2", "f:/mnt/hdd2/projects/reflex", "f:/mnt/hdd2/projects/streamvault", "f:vps:/home/u/jev-fabric", "choose"])
  expect(before.map((r) => r.header)).toEqual(["Sessions", "", "", "", "", "Start in a folder", "", "", "Other"])
  // Its answer: weights, its folders first (once each), its pick on top.
  const o = { mode: "ask", request: words, sessions: s, folders: local, kind: "pi", home: "/home/me", answer: answer(), answerText: words }
  const pick = Ask.pickOf({ ...o, local, indexed: true })
  const after = Ask.rows({ ...o, pick, unsure: true }, en)
  expect(after.map((r) => r.id)).toEqual(["s:t7", "s:t5", "s:t9", "s:vps/t3", "s:t2", "f:/mnt/hdd2/projects/reflex", "f:/home/me/herdr", "f:/mnt/hdd2/projects/streamvault", "f:vps:/home/u/jev-fabric", "choose"])
  expect(after.map((r) => r.bp)).toEqual([9700, 100, null, null, null, 300, 200, null, null, null])
  expect(after.map((r) => r.pick)).toEqual([true, false, false, false, false, false, false, false, false, false])
  expect(after.map((r) => r.header)).toEqual(["TypeSafe\u2019s best guess", "Sessions", "", "", "", "Start in a folder", "", "", "", "Other"])
  expect(after[6]).toMatchObject({ title: "herdr", detail: "new pi \u00b7 ~/herdr" })
  expect(Ask.rows({ ...o, pick, unsure: false }, en)[0].header).toBe("TypeSafe\u2019s pick")
  // A folder pick comes up from below the sessions.
  const fp = Ask.rows({ ...o, pick: "f:/mnt/hdd2/projects/streamvault" }, en)
  expect(fp.map((r) => r.id).slice(0, 2)).toEqual(["f:/mnt/hdd2/projects/streamvault", "s:t7"])
  expect(fp.map((r) => r.header).slice(0, 3)).toEqual(["TypeSafe\u2019s pick", "Sessions", ""])
  // A pick with no row (a new folder, with nowhere set for new folders)
  // puts nothing on top.
  const np = Ask.rows({ ...o, pick: "new" }, en)
  expect(np[0].id).toBe("s:t7")
  expect(np[0].header).toBe("Sessions")
  expect(np.some((r) => r.pick)).toBe(false)
  // A stale answer weighs nothing.
  expect(Ask.rows({ ...o, answerText: "fix" }, en).map((r) => r.bp).filter((b) => b !== null)).toEqual([])
  // Eight folders at most, then the folder picker.
  const many = Array.from({ length: 12 }, (_, i) => ({ path: "/p/f" + i, name: "f" + i, short: "/p/f" + i, desc: "", machine: "" }))
  const crowded = Ask.rows({ mode: "ask", request: words, sessions: [], folders: many }, en)
  expect(crowded.length).toBe(9)
  expect(crowded[crowded.length - 1].id).toBe("choose")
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
  expect(Ask.paneOfStart("resumed rx1-42 in t7")).toBe("t7")
  expect(Ask.paneOfStart("resumed rx1-42 in vps/t7")).toBe("vps/t7")
  expect(Ask.paneOfStart("started rx1-42 but could not give it your request (x) — is it still waiting on you?")).toBe("")
  expect(Ask.paneOfStart("started x in -bad")).toBe("")
  expect(Ask.paneOfStart("resumed x in -bad")).toBe("")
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
    hints: [{ key: "enter", what: "open" }, { key: "ctrl+shift+backspace", what: "close" }, { key: "", what: "type a request to send it" }, { key: "/", what: "commands" }]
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
    tone: "plain", icon: "", status: "", meta: "", hints: [{ key: "\u2191\u2193", what: "choose" }, { key: "ctrl+enter", what: "send & open" }, { key: "/", what: "commands" }], enter: "Send to pi"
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
    tone: "plain", icon: "", status: "TypeSafe", meta: "263 ms", hints: [{ key: "ctrl+enter", what: "send & open" }, { key: "ctrl+shift+enter", what: "try routing" }], enter: "Send to pi"
  })
  expect(Ask.footer({ ...o, answer: { ok: true, ms: 263 }, unsure: true }, en).status).toBe("TypeSafe isn\u2019t sure \u2014 \u2191\u2193 to choose")
  // A failure says what to do about it (Onboarding.plain): no key yet,
  // jev-fabric not answering, the provider too slow; else the plain line.
  expect(plain(Ask.footer({ ...o, answer: { ok: false, error: "no credential" } }, en))).toMatchObject({
    tone: "urgent", icon: "warn", status: "No TypeSafe key yet \u2014 paste one with reflex-decision-key", enter: "Send to pi"
  })
  const why = (error) => Ask.footer({ ...o, answer: { ok: false, error } }, en).status
  expect(why("Private credential command failed")).toBe("No TypeSafe key yet \u2014 paste one with reflex-decision-key")
  expect(why("401 Unauthorized")).toBe("No TypeSafe key yet \u2014 paste one with reflex-decision-key")
  expect(why("jev-fabric: no such file or directory")).toBe("jev-fabric isn\u2019t answering \u2014 install it, then run reflex-decision-key")
  expect(why("jev request timed out")).toBe("TypeSafe took too long \u2014 check your connection")
  expect(why("pane t7 is gone")).toBe("TypeSafe isn\u2019t answering \u2014 \u2191\u2193 to choose \u00b7 run reflex-decision-key")
  expect(why("")).toBe("TypeSafe isn\u2019t answering \u2014 \u2191\u2193 to choose \u00b7 run reflex-decision-key")
  expect(Ask.footer({ ...o, indexing: true }, en).status).toBe("Indexing your projects\u2026")
  // A dry run's line takes the left and "{ms} · dry run, nothing sent" stays
  // in meta so long targets elide without hiding the dry-run suffix.
  const dryLine = "Would route \u2192 pi \u00b7 reflex \u00b7 263 ms \u00b7 dry run, nothing sent"
  expect(plain(Ask.footer({ ...o, answer: { ok: true, ms: 263 }, dry: dryLine }, en))).toEqual({
    tone: "plain", icon: "", status: dryLine, meta: "", hints: [], enter: "Send to pi"
  })
  const dryObj = Ask.dryOf({ mode: "ask", request: o.text, answer: { ok: true, ms: 263, decision: { decision: "go", label: "pi \u00b7 reflex" }, ranked: [] }, answerText: o.text, rows: [row], pick: "s:t7" }, en)
  expect(plain(Ask.footer({ ...o, answer: { ok: true, ms: 263 }, dry: dryObj }, en))).toEqual({
    tone: "plain", icon: "", status: "Would route \u2192 pi \u00b7 reflex", meta: "263 ms \u00b7 dry run, nothing sent", hints: [], enter: "Send to pi"
  })
  const dryFailObj = Ask.dryOf({ mode: "ask", request: o.text, answer: { ok: false, error: "missing provider key", ms: 14 }, answerText: o.text, rows: [row], pick: "" }, en)
  expect(plain(Ask.footer({ ...o, answer: { ok: false, error: "missing provider key" }, dry: dryFailObj }, en))).toEqual({
    tone: "plain", icon: "", status: "No ranking", meta: "\u2014 \u00b7 dry run, nothing sent", hints: [], enter: "Send to pi"
  })
  expect(Ask.footer({ ...o, dry: dryLine, phase: "sending" }, en).status).toBe("")
  expect(Ask.footer({ ...o, dry: dryObj, phase: "sending" }, en).status).toBe("")
  expect(Ask.footer({ ...o, dry: dryLine, text: "" }, en).status).toBe("")
  // Stale banners outrank dry output in footer(), which is why AskBar.qml's
  // dryRoute() must clear armed, imagesBlocked, phase === "failed", problem,
  // and restored before showing dryData.
  expect(Ask.footer({ ...o, dry: dryObj, armed: row.label }, en)).toMatchObject({ tone: "urgent", icon: "warn" })
  expect(Ask.footer({ ...o, dry: dryObj, imagesBlocked: "vps isn't connected" }, en)).toMatchObject({ tone: "urgent", status: "vps isn't connected" })
  expect(Ask.footer({ ...o, dry: dryObj, phase: "failed", failure: "pane t7 is gone" }, en)).toMatchObject({ tone: "urgent", status: "pane t7 is gone", meta: "" })
  expect(Ask.footer({ ...o, dry: dryObj, problem: "Couldn't close it" }, en)).toMatchObject({ tone: "urgent", status: "Couldn't close it" })
  expect(Ask.footer({ ...o, dry: dryObj, restored: true }, en)).toMatchObject({ status: en["ask.requestBack"], meta: "" })
  expect(plain(Ask.footer({
    ...o, answer: { ok: true, ms: 263 }, dry: dryObj,
    armed: "", imagesBlocked: "", phase: "typing", failure: "", problem: "", restored: false
  }, en))).toEqual({
    tone: "plain", icon: "", status: "Would route \u2192 pi \u00b7 reflex", meta: "263 ms \u00b7 dry run, nothing sent", hints: [], enter: "Send to pi"
  })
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

// Slice 4: tokens, commands, machines and a new folder (board 6, states 5-7).

const config = {
  ok: true, harness: "pi", defaultMachine: "",
  choices: ["claude", "codex", "agy", "pi", "amp", "Bad", "a;rm -rf ~", 7],
  machines: ["vps", "-x", "vps", "work.lan"], machineStates: { vps: "connected", "work.lan": "asleep" }
}
const machines = Ask.machinesOf(config)
const harnesses = Ask.onPath(Ask.kindsOf(config), "claude\ncodex\npi\n")
const tok = (over = {}) => ({ machine: "", harness: "", newFolder: false, resume: false, ...over })

test("config: plain kinds, checked machines, and which kinds are on PATH", () => {
  expect(Ask.kindsOf(config)).toEqual(["claude", "codex", "pi", "amp", "agy"])
  // The default is always among them.
  expect(Ask.kindsOf({ harness: "opencode", choices: ["pi"] })).toEqual(["pi", "opencode"])
  expect(Ask.kindsOf(null)).toEqual([])
  expect(plain(machines)).toEqual([{ name: "vps", state: "connected" }, { name: "work.lan", state: "asleep" }])
  // The names go to sh as arguments, never into its script; bad ones not at all.
  const argv = Ask.pathCheck(["pi", "claude", "a;rm -rf ~", "$(x)"])
  expect(argv.slice(0, 2)).toEqual(["sh", "-c"])
  expect(argv[2]).toBe("for h do command -v \"$h\" >/dev/null 2>&1 && printf '%s\\n' \"$h\"; done")
  expect(argv.slice(3)).toEqual(["sh", "pi", "claude"])
  // Kept in the kinds' order; what the check did not print is left out.
  expect(harnesses).toEqual(["claude", "codex", "pi"])
  expect(Ask.onPath(["pi"], "")).toEqual([])
})

// CommandBar-1.6: a fresh bar starts on Settings → Machines' default target,
// and only when that target is a machine reflexd lists now (CommandBar
// .defaultMachine, CommandBar.swift:119).
test("the default target: kept when reflexd lists it, nothing otherwise", () => {
  expect(config.defaultMachine).toBe("")
  expect(Ask.defaultMachineOf(config, machines)).toBe("")
  expect(Ask.defaultMachineOf({ defaultMachine: "vps" }, machines)).toBe("vps")
  expect(Ask.defaultMachineOf({ defaultMachine: "work.lan" }, machines)).toBe("work.lan")
  // Gone, misspelt, a different case, spaced or a Mac sandbox name: no token,
  // so a request never goes where no agent can start.
  for (const m of ["gone", "VPS", " vps", "vps ", "boat", "instabox", "-x"]) {
    expect(Ask.defaultMachineOf({ defaultMachine: m }, machines)).toBe("")
  }
  // No list yet (reflexd did not answer, or answered junk): nothing to seed.
  expect(Ask.defaultMachineOf({ defaultMachine: "vps" }, null)).toBe("")
  expect(Ask.defaultMachineOf({ defaultMachine: "vps" }, "vps")).toBe("")
  expect(Ask.defaultMachineOf({ defaultMachine: "vps" }, [])).toBe("")
  // Names work where only names were passed.
  expect(Ask.defaultMachineOf({ defaultMachine: "vps" }, ["vps"])).toBe("vps")
  expect(Ask.defaultMachineOf(null, machines)).toBe("")
  expect(Ask.defaultMachineOf({ defaultMachine: 7 }, machines)).toBe("")
})

// A default harness may be a profile's spec: ~/.reflex/profiles has
// claude/tom and its defaults say "claude tom", so reflexd's /api/config
// answers harness "claude[tom]" and its choices are specs. A session
// started from the bar must then start in tom, as the Mac's does.
test("a profile's default: a spec kept whole, a token, a start in its profile", () => {
  const cfg = { ok: true, harness: "claude[tom]", choices: ["claude[tom]", "pi", "pi[work]", "Bad", "Claude[tom]", "claude[]", "claude[tom"] }
  // The spec is kept whole; anything that is no spec is no choice.
  expect(Ask.kindsOf(cfg)).toEqual(["claude[tom]", "pi", "pi[work]"])
  expect(Ask.kindsOf({ harness: "claude[tom]", choices: ["pi"] })).toEqual(["claude[tom]", "pi"])
  expect(Ask.validSpec("claude[tom]")).toBe(true)
  expect(Ask.validSpec("pi")).toBe(true)
  // reflex.sh keeps profile names to [a-z0-9._-]; 64 of them is still one.
  expect(Ask.validSpec("claude[" + "a".repeat(64) + "]")).toBe(true)
  for (const bad of ["Claude", "-x", "", null, undefined, "claude[", "claude[tom", "claude[]", "claude[a]b]", "claude[" + "a".repeat(65) + "]", "a;rm -rf ~", "claude\ntom"])
    expect([bad, Ask.validSpec(bad)]).toEqual([bad, false])
  expect(plain(Ask.splitSpec("claude[tom]"))).toEqual({ kind: "claude", profile: "tom" })
  expect(plain(Ask.splitSpec("pi"))).toEqual({ kind: "pi", profile: "" })
  expect(plain(Ask.splitSpec(""))).toEqual({ kind: "", profile: "" })
  // The PATH check asks for the harness's own name; its profiles ride on it.
  const ks = Ask.kindsOf(cfg)
  expect(Ask.pathCheck(ks).slice(3)).toEqual(["sh", "claude", "pi", "pi"])
  const hs = Ask.onPath(ks, "claude\npi\n")
  expect(hs).toEqual(["claude[tom]", "pi", "pi[work]"])
  expect(Ask.onPath(ks, "pi\n")).toEqual(["pi", "pi[work]"])
  // "/" lists them after /resume, the default first, and picking one is that harness.
  const cmds = plain(Ask.rows({ mode: "commands", request: "/", harnesses: hs, harness: "claude[tom]", kind: "claude[tom]" }, en))
  expect(cmds.map((r) => r.id)).toEqual(["c:/resume", "c:/claude[tom]", "c:/pi", "c:/pi[work]", "c:/new", "c:/folder"])
  expect(cmds.map((r) => r.detail)).toEqual([
    en["ask.cmdResume"],
    "Start new sessions with claude[tom] (your default)", "Start new sessions with pi instead of claude[tom]",
    "Start new sessions with pi, signed in as work", "Start in a new project folder", "Choose any folder to start in"
  ])
  expect(plain(Ask.rows({ mode: "commands", request: "/pi[work]", harnesses: hs, harness: "claude[tom]", kind: "claude[tom]" }, en)).map((r) => r.id)).toEqual(["c:/pi[work]"])
  // A profile keeps its own case, and the list matches it lowercased too.
  const mixed = Ask.kindsOf({ harness: "claude[Tom]", choices: ["claude[Tom]"] })
  expect(plain(Ask.rows({ mode: "commands", request: "/claude[tom]", harnesses: mixed, harness: "claude[Tom]" }, en)).map((r) => r.id)).toEqual(["c:/claude[Tom]"])
  const plan = plain(Ask.enterPlan({ phase: "typing", mode: "commands", request: "/", selected: cmds[3] }))
  expect(plan).toEqual({ act: "apply", apply: { harness: "pi[work]" } })
  // Typing it makes the same token: the whole spec, not its kind.
  const o = (over = {}) => ({ tokens: tok(), harnesses: hs, harness: "claude[tom]", machines, ...over })
  expect(plain(Ask.tokenOf("/claude[tom] ", o()))).toEqual({ tokens: tok({ harness: "claude[tom]" }), rest: "" })
  expect(plain(Ask.tokenOf("/pi[work] ", o({ tokens: tok({ machine: "vps" }) })).tokens)).toEqual(tok({ machine: "vps", harness: "pi[work]" }))
  expect(Ask.tokenOf("/claude ", o())).toBe(null)
  expect(Ask.lastToken(tok({ harness: "claude[tom]" }))).toBe("/claude[tom]")
  expect(Ask.modeOf("", tok({ harness: "claude[tom]" }))).toBe("ask")
  expect(Ask.placeholder(tok({ harness: "claude[tom]" }), en)).toBe("Ask tom\u2019s claude sessions, or start a new one\u2026")
  // A folder says the spec a session there would start in, as the Mac's does.
  const f = Ask.folders(folderList)[0]
  const row = plain(Ask.rows({ mode: "search", request: "reflex", sessions: [], folders: [f], kind: "claude[tom]" }, en))
  expect([row[0].detail, row[0].label]).toEqual(["new claude[tom] \u00b7 /mnt/hdd2/projects/reflex", "claude[tom] in reflex"])
  // A folder on another machine starts as that machine's default profile, so
  // its row and the footer say the bare kind (CommandBar.effectiveHarness); a
  // /harness token you typed yourself keeps its profile there.
  const vs = Ask.folders(folderList).find((x) => x.machine === "vps")
  const rv = plain(Ask.rows({ mode: "search", request: "jev", sessions: [], folders: [vs], kind: "claude[tom]", harness: "claude[tom]" }, en))
  expect([rv[0].start, rv[0].detail, rv[0].label]).toEqual(["claude", "new claude \u00b7 vps:/home/u/jev-fabric", "claude in jev-fabric on vps"])
  expect(Ask.footer({ mode: "ask", text: "fix it", count: 1, selected: rv[0], kind: "claude[tom]" }, en).enter).toBe("Start claude in jev-fabric")
  const rm = plain(Ask.rows({ mode: "search", request: "jev", sessions: [], folders: [vs], kind: "claude[tom]", harness: "claude[tom]", manual: true }, en))
  expect([rm[0].start, rm[0].detail, rm[0].label]).toEqual(["claude[tom]", "new claude[tom] \u00b7 vps:/home/u/jev-fabric", "claude[tom] in jev-fabric on vps"])
  // The one rule the row and the body share (spawnSpec).
  expect(Ask.spawnSpec("claude[tom]", "claude[tom]", "/mnt/hdd2/projects/reflex", false)).toBe("claude[tom]")
  expect(Ask.spawnSpec("claude[tom]", "claude[tom]", "vps:/home/u/jev-fabric", false)).toBe("claude")
  expect(Ask.spawnSpec("claude[tom]", "claude[tom]", "vps:/home/u/jev-fabric", true)).toBe("claude[tom]")
  expect(Ask.spawnSpec("claude[mono]", "claude[tom]", "vps:/home/u/jev-fabric", false)).toBe("claude[mono]")
  // That token's sessions: only tom's, not every claude one.
  const s = Ask.sessions(state, ord, [], "/home/me")
  expect(Ask.scoped(s, tok({ harness: "claude[tom]" })).map((x) => x.pane)).toEqual(["t9"])
  expect(Ask.scoped(s, tok({ harness: "claude[mono]" }))).toEqual([])
  expect(Ask.scoped(s, tok({ harness: "claude" })).map((x) => x.pane)).toEqual(["t9"])
  // A profile longer than the row's shown spec still scopes: it is a field,
  // not read back out of the clipped "kind[profile]" the row shows.
  const fat = "a".repeat(40)
  const ls = Ask.sessions({ agents: [agent("t4", "idle", { kind: "pi-fabric", profile: fat })] }, [], [], "/home/me")
  expect(Ask.scoped(ls, tok({ harness: "pi-fabric[" + fat + "]" })).map((x) => x.pane)).toEqual(["t4"])
  // The body /api/spawn gets (Service.startIn): kind and profile.
  expect(plain(Ask.spawnBody("/mnt/hdd2/projects/reflex", "claude[tom]", "claude[tom]", words))).toEqual({ cwd: "/mnt/hdd2/projects/reflex", kind: "claude", profile: "tom", text: words })
  expect(plain(Ask.spawnBody("/mnt/hdd2/projects/reflex", "pi", "claude[tom]", "x"))).toEqual({ cwd: "/mnt/hdd2/projects/reflex", kind: "pi", text: "x" })
  // Another machine: your default's profile stays here, reflexd's there.
  expect(plain(Ask.spawnBody("vps:/home/u/jev-fabric", "claude[tom]", "claude[tom]", ""))).toEqual({ cwd: "vps:/home/u/jev-fabric", kind: "claude", text: "" })
  expect(plain(Ask.spawnBody("vps:/home/u/jev-fabric", "claude[mono]", "claude[tom]", ""))).toEqual({ cwd: "vps:/home/u/jev-fabric", kind: "claude", profile: "mono", text: "" })
  // A harness you chose with a /harness token is yours (manual): its
  // profile goes along even when it is your default.
  expect(plain(Ask.spawnBody("vps:/home/u/jev-fabric", "claude[tom]", "claude[tom]", "", true))).toEqual({ cwd: "vps:/home/u/jev-fabric", kind: "claude", profile: "tom", text: "" })
  expect(plain(Ask.spawnBody("/mnt/hdd2/projects/reflex", "claude[tom]", "claude[tom]", "", true))).toEqual({ cwd: "/mnt/hdd2/projects/reflex", kind: "claude", profile: "tom", text: "" })
  // A draft keeps the spec, so ctrl+z brings back the profile too.
  const d = Ask.draftOf({ mode: "ask", request: words, phase: "typing", tokens: tok({ harness: "claude[tom]" }) })
  expect(plain(Ask.parseDraft(JSON.stringify(d)))).toEqual({ text: words, harness: "claude[tom]", machine: "", newFolder: false, images: [] })
})

test("modes: / lists commands, @ machines, a token asks", () => {
  expect(Ask.modeOf("/")).toBe("commands")
  expect(Ask.modeOf("/cl")).toBe("commands")
  expect(Ask.commandQuery("/CL")).toBe("cl")
  expect(Ask.modeOf("/fix the rail")).toBe("ask")
  expect(Ask.modeOf("@")).toBe("machines")
  expect(Ask.machineQuery("@VP")).toBe("vp")
  expect(Ask.modeOf("@vps reflex")).toBe("search")
  expect(Ask.modeOf("", tok({ harness: "claude" }))).toBe("ask")
  expect(Ask.modeOf("reflex", tok({ newFolder: true }))).toBe("ask")
  expect(Ask.modeOf("reflex", tok({ machine: "vps" }))).toBe("search")
  expect(Ask.modeOf("/", tok({ harness: "claude" }))).toBe("commands")
})

test("tokens: a finished /word or a leading @word becomes one; backspace takes the last off", () => {
  const o = (over = {}) => ({ tokens: tok(), harnesses, harness: "pi", machines, ...over })
  expect(plain(Ask.tokenOf("/claude ", o()))).toEqual({ tokens: tok({ harness: "claude" }), rest: "" })
  expect(plain(Ask.tokenOf("/CODEX ", o()))).toEqual({ tokens: tok({ harness: "codex" }), rest: "" })
  expect(plain(Ask.tokenOf("/new ", o()))).toEqual({ tokens: tok({ newFolder: true }), rest: "" })
  // Not on PATH, not finished, not the whole field, or no such command.
  for (const t of ["/amp ", "/claude", "/claude x", "/claude  ", "/nope ", " /claude "]) expect([t, Ask.tokenOf(t, o())]).toEqual([t, null])
  // /resume is a command of its own: it makes the token that searches them.
  expect(plain(Ask.tokenOf("/resume ", o()))).toEqual({ tokens: tok({ resume: true }), rest: "" })
  // A machine by name or the start of one, with the words after it.
  expect(plain(Ask.tokenOf("@vps ", o()))).toEqual({ tokens: tok({ machine: "vps" }), rest: "" })
  expect(plain(Ask.tokenOf("@WO fix the rail  ", o()))).toEqual({ tokens: tok({ machine: "work.lan" }), rest: "fix the rail" })
  expect(Ask.tokenOf("@nope x", o())).toBe(null)
  expect(Ask.tokenOf("@vps", o())).toBe(null)
  // Tokens add up; a machine ends /new (a new folder is made here only),
  // and under one /new is no command.
  expect(plain(Ask.tokenOf("/claude ", o({ tokens: tok({ machine: "vps" }) })).tokens)).toEqual(tok({ machine: "vps", harness: "claude" }))
  expect(plain(Ask.tokenOf("@vps ", o({ tokens: tok({ harness: "codex", newFolder: true }) })).tokens)).toEqual(tok({ machine: "vps", harness: "codex" }))
  expect(Ask.tokenOf("/new ", o({ tokens: tok({ machine: "vps" }) }))).toBe(null)
  // Backspace: /new, then the harness, then the machine.
  let k = tok({ machine: "vps", harness: "claude", newFolder: true })
  const seen = []
  while (k) { seen.push(Ask.lastToken(k)); k = Ask.dropToken(k) }
  expect(seen).toEqual(["/new", "/claude", "@vps", ""])
})

test("a token's x takes that one off, wherever it sits", () => {
  const all = tok({ machine: "vps", harness: "claude", newFolder: true })
  expect(plain(Ask.removeToken(all, "machine"))).toEqual({ machine: "", harness: "claude", newFolder: true, resume: false })
  expect(plain(Ask.removeToken(all, "harness"))).toEqual({ machine: "vps", harness: "", newFolder: true, resume: false })
  expect(plain(Ask.removeToken(all, "newFolder"))).toEqual({ machine: "vps", harness: "claude", newFolder: false, resume: false })
  expect(plain(all)).toEqual({ machine: "vps", harness: "claude", newFolder: true, resume: false })
  expect(Ask.removeToken(tok({ harness: "claude" }), "machine")).toBe(null)
  expect(Ask.removeToken(all, "profile")).toBe(null)
})

test("commands and machines: the board's list, /resume first, your default after it", () => {
  const cmds = plain(Ask.rows({ mode: "commands", request: "/", harnesses, harness: "pi" }, en))
  expect(cmds.map((r) => r.id)).toEqual(["c:/resume", "c:/pi", "c:/claude", "c:/codex", "c:/new", "c:/folder"])
  expect(cmds.map((r) => r.header)).toEqual(["Commands", "", "", "", "", ""])
  expect(cmds.map((r) => r.detail)).toEqual([
    en["ask.cmdResume"],
    "Start new sessions with pi (your default)", "Start new sessions with claude instead of pi",
    "Start new sessions with codex instead of pi", "Start in a new project folder", "Choose any folder to start in"
  ])
  expect(cmds[1]).toMatchObject({ kind: "command", icon: "command", title: "/pi", apply: { harness: "pi" }, pick: false })
  expect(cmds[2]).toMatchObject({ kind: "command", icon: "command", title: "/claude", apply: { harness: "claude" }, pick: false })
  expect(cmds[0]).toMatchObject({ title: "/resume", apply: { resume: true }, header: "Commands", pick: false })
  expect(Ask.rows({ mode: "commands", request: "/C", harnesses, harness: "pi" }, en).map((r) => r.id)).toEqual(["c:/claude", "c:/codex"])
  expect(Ask.rows({ mode: "commands", request: "/zz", harnesses, harness: "pi" }, en)).toEqual([])
  // Under a machine there is no /new.
  expect(Ask.rows({ mode: "commands", request: "/n", harnesses, harness: "pi", machine: "vps" }, en)).toEqual([])
  const ms = plain(Ask.rows({ mode: "machines", request: "@", machines }, en))
  expect(ms.map((r) => [r.id, r.header, r.icon, r.dim])).toEqual([["c:@vps", "Machines", "machine", false], ["c:@work.lan", "", "machine", true]])
  expect(ms.map((r) => r.detail)).toEqual([
    "Only vps\u2019s sessions and folders; new sessions start there",
    "Only work.lan\u2019s sessions and folders; new sessions start there \u00b7 away"
  ])
  expect(Ask.rows({ mode: "machines", request: "@w", machines }, en).map((r) => r.id)).toEqual(["c:@work.lan"])
  // Enter takes the command: it becomes a token.
  const plan = (mode, selected) => plain(Ask.enterPlan({ phase: "typing", mode, request: "/", selected }))
  expect(plan("commands", cmds[2])).toEqual({ act: "apply", apply: { harness: "claude" } })
  expect(plan("commands", cmds[0])).toEqual({ act: "apply", apply: { resume: true } })
  expect(plan("machines", ms[0])).toEqual({ act: "apply", apply: { machine: "vps" } })
  // No TypeSafe call for either list.
  expect(Ask.wantsAnswer(Ask.modeOf("/claude"), "/claude")).toBe(false)
  expect(Ask.wantsAnswer(Ask.modeOf("@vps"), "@vps")).toBe(false)
})

// Slice 5: a machine you add yourself (the Mac's MachineSetup.swift).
test("machine hosts: what ssh takes as one word, and nothing else", () => {
  for (const ok of ["box", "box.lan", "me@box", "10.0.0.2", "box:22", "box-2"]) expect([ok, Ask.validHost(ok)]).toEqual([ok, true])
  for (const bad of ["", "-oProxyCommand=sh", "box;id", "a b", "@box", "box@", "a@b@c", "$(id)", "box\n", "x".repeat(256), null]) {
    expect([bad, Ask.validHost(bad)]).toEqual([bad, false])
  }
  expect(Ask.machineHost("@box")).toBe("box")
  expect(Ask.machineHost("@me@box")).toBe("me@box")
  // A space is a search, not a host; a leading - is someone else's flag.
  expect(Ask.machineHost("@box extra")).toBe("")
  expect(Ask.machineHost("@-x")).toBe("")
  expect(Ask.machineHost("box")).toBe("")
})

test("the helper install.sh copies, with the host as one argument word", () => {
  const helper = "/home/me/.local/share/reflex/bin/reflex-machine-add"
  expect(Ask.machineArgv("/home/me", "test", "box")).toEqual([helper, "--test", "box"])
  expect(Ask.machineArgv("/home/me/", "add", "me@box")).toEqual([helper, "--add", "me@box"])
  expect(Ask.machineArgv("", "test", "box")).toEqual([])
  expect(Ask.machineArgv("/home/me", "remove", "box")).toEqual([])
  expect(Ask.machineArgv("/home/me", "add", "box;id")).toEqual([])
})

test("a verdict: the plain cause, and the one command that fixes it", () => {
  const v = (status, err, action = "test") => plain(Ask.machineVerdict({ status, out: "", err, host: "box", action }))
  expect(v(0, "")).toEqual({ host: "box", state: "ready", cause: "", fix: "" })
  expect(v(0, "", "add")).toEqual({ host: "box", state: "added", cause: "", fix: "" })
  // The sentences linux/bin/reflex-machine-add prints, word for word.
  const table = [
    ["Signed in, but hc isn't on it. Run this in your terminal and answer hc's question: hc machine add box",
      "Signed in, but hc isn't on it.", "hc machine add box"],
    ["That machine doesn't know this one's SSH key yet. Run this once with its password, then run me again: ssh-copy-id box",
      "That machine doesn't know this one's SSH key yet.", "ssh-copy-id box"],
    ["This machine hasn't met that one yet, or its key changed. Run this once and check the fingerprint it shows, then run me again: ssh box",
      "This machine hasn't met that one yet, or its key changed.", "ssh box"],
    ["Nothing answers SSH on it: sshd is off there, or SSH answers on a port ~/.ssh/config doesn't name. On that machine: sudo systemctl start sshd",
      "Nothing answers SSH on it: sshd is off there, or SSH answers on a port ~/.ssh/config doesn't name.", "sudo systemctl start sshd"],
    ["hc didn't add it: different core answers on that machine Run this in a terminal, where you can answer hc's questions: hc machine add box",
      "hc didn't add it: different core answers", "hc machine add box"]
  ]
  for (const [err, cause, fix] of table) expect([err, v(1, err)]).toEqual([err, { host: "box", state: "blocked", cause: cause, fix: fix }])
  // Nothing to fix: its own words are the cause, and there is no command.
  const refused = "It let you in, then closed the connection: its sshd allows only some users (AllowUsers or AllowGroups in /etc/ssh/sshd_config). Ask its owner to add your user."
  expect(v(1, refused)).toEqual({ host: "box", state: "blocked", cause: refused, fix: "" })
  // Long, and one line.
  expect(v(1, "x".repeat(400)).cause.length).toBe(240)
  expect(v(1, "a\nb\n").cause).toBe("a b")
})

test("adding a machine: Test, then Add once it is ready for this host", () => {
  const rowsFor = (list, request, verdict, busy) => plain(Ask.rows({ mode: "machines", request, machines: list, verdict, busy }, en))
  const fresh = rowsFor([], "@box", null, "")
  expect(fresh.map((r) => [r.id, r.title, r.action, r.off])).toEqual([
    ["m:test:box", "Test box", "test", false],
    ["m:add:box", "Add box", "add", true]
  ])
  expect(fresh.map((r) => r.detail)).toEqual(["Sign in over ssh and look for hc on it", "Test it first"])
  expect(fresh.map((r) => r.header)).toEqual(["Machines", ""])
  expect(fresh[0]).toMatchObject({ kind: "command", icon: "machine", host: "box", fix: "" })
  // Testing… / Adding…, and nothing else acts meanwhile.
  expect(rowsFor([], "@box", null, "test").map((r) => [r.title, r.off])).toEqual([["Testing\u2026", true], ["Add box", true]])
  expect(rowsFor([], "@box", null, "add").map((r) => [r.title, r.off])).toEqual([["Test box", true], ["Adding\u2026", true]])
  // Ready for this host: the cause gives way to what Add will do.
  const ready = rowsFor([], "@box", { host: "box", state: "ready", cause: "", fix: "" }, "")
  expect(ready.map((r) => [r.title, r.detail, r.fix, r.off])).toEqual([
    ["Test box", "Signed in, and hc is there", "", false],
    ["Add box", "hc keeps a tunnel to it from then on", "", false]
  ])
  // A verdict for another host is not this host's: Add stays out of reach.
  expect(rowsFor([], "@box", { host: "me@box", state: "ready", cause: "", fix: "" }, "").map((r) => r.off)).toEqual([false, true])
  // A blocked test: its cause is the row's detail, and its command copies.
  const blocked = rowsFor([], "@box", plain(Ask.machineVerdict({ status: 1, out: "", err: "That machine doesn't know this one's SSH key yet. Run this once with its password, then run me again: ssh-copy-id box", host: "box", action: "test" })), "")
  expect(blocked.map((r) => [r.detail, r.fix, r.off])).toEqual([
    ["That machine doesn't know this one's SSH key yet.", "ssh-copy-id box", false],
    ["Test it first", "", true]
  ])
  // Enter: Test runs the command, Add only when it is ready.
  const plan = (selected) => plain(Ask.enterPlan({ phase: "typing", mode: "machines", request: "@box", selected }))
  expect(plan(fresh[0])).toEqual({ act: "machine", action: "test", host: "box" })
  expect(plan(fresh[1])).toEqual({ act: "none" })
  expect(plan(ready[1])).toEqual({ act: "machine", action: "add", host: "box" })
  // A machine reflexd already has is one to use, not one to add.
  expect(rowsFor([{ name: "box", state: "connected" }], "@box", null, "").map((r) => r.id)).toEqual(["c:@box"])
  // What is not a host gets no row at all (two @s is a typo, not user@host).
  for (const bad of ["@-oProxyCommand=sh", "@box;id", "@a@b@c", "@box extra"]) expect(rowsFor([], bad, null, "")).toEqual([])
  // user@host is one word ssh takes (the helper's own `valid`, and `--add
  // me@box` in tests/test-machine-add.sh), so it gets the two rows, keyed by
  // what you typed.
  expect(rowsFor([], "@me@box", null, "").map((r) => [r.id, r.host])).toEqual([
    ["m:test:me@box", "me@box"],
    ["m:add:me@box", "me@box"]
  ])
  // What the footer says with no machine at all: the three things it needs.
  expect(plain(Ask.footer({ mode: "machines", text: "@", count: 0, selected: null }, en)).hints).toEqual([
    { key: "1", what: "On that machine, turn sshd on: sudo systemctl enable --now sshd" },
    { key: "2", what: "Let this machine in once: ssh-copy-id HOST" },
    { key: "3", what: "Then type @HOST and press enter" }
  ])
})

test("a machine token: its sessions, its folders before you type, no new folder", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const vps = Ask.scoped(s, tok({ machine: "vps" }))
  expect(vps.map((x) => x.pane)).toEqual(["vps/t3"])
  expect(Ask.scoped(s, tok({ harness: "claude" })).map((x) => x.pane)).toEqual(["t9"])
  expect(Ask.scoped(s, tok()).length).toBe(5)
  const vf = Ask.folders(folderList).filter((f) => f.machine === "vps")
  const rows = plain(Ask.rows({ mode: "search", request: "", sessions: vps, folders: vf, machine: "vps", kind: "pi" }, en))
  expect(rows.map((r) => [r.id, r.header])).toEqual([["s:vps/t3", "Open a session"], ["f:vps:/home/u/jev-fabric", "Start in a folder"]])
  // With no token and nothing typed, no folders (board 1).
  expect(Ask.rows({ mode: "search", request: "", sessions: [], folders: vf, kind: "pi" }, en)).toEqual([])
  // Asking on vps: no new folder, and TypeSafe's "nothing fits" is no new folder either.
  const ask = Ask.rows({ mode: "ask", request: words, sessions: vps, folders: vf, machine: "vps", parent: "/mnt/hdd2/projects" }, en)
  expect(ask.some((r) => r.kind === "newFolder")).toBe(false)
  expect(Ask.placeholder(tok({ machine: "vps" }), en)).toBe("Search or ask on vps\u2026")
  expect(Ask.placeholder(tok({ machine: "vps", harness: "claude" }), en)).toBe("Ask a new claude session, or your agents\u2026")
  expect(Ask.placeholder(tok({ harness: "claude", newFolder: true }), en)).toBe("What\u2019s the new project for?")
  expect(Ask.placeholder(tok(), en)).toBe("Search sessions, or ask your agents\u2026")
})

test("new folder: a row after the folders; /new is the row alone, on top, yours", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const local = Ask.folders(folderList)
  const o = { mode: "ask", request: "a status page for the vps", sessions: s, folders: local, kind: "pi", home: "/home/me", parent: "/mnt/hdd2/projects" }
  const rows = plain(Ask.rows(o, en))
  // The new folder is after the folders, and the folder picker after it,
  // sharing its "Other" section header (CommandBar.swift:1628-1635).
  const last = rows[rows.length - 1]
  expect(last.id).toBe("choose")
  expect(last).toEqual({
    id: "choose", kind: "chooseFolder", title: "Choose folder\u2026", detail: "any folder on this desktop \u00b7 a new one joins your projects",
    chip: "", mark: "", bp: null, pick: false, label: "Choose folder\u2026", header: ""
  })
  const newRow = rows[rows.length - 2]
  expect(newRow).toEqual({
    id: "new", kind: "newFolder", name: "status-page-vps", path: "/mnt/hdd2/projects/status-page-vps",
    title: "New folder \u201cstatus-page-vps\u201d", detail: "new pi \u00b7 /mnt/hdd2/projects/status-page-vps", chip: "", mark: "",
    bp: null, pick: false, label: "pi in status-page-vps", header: "Other"
  })
  // Nowhere to put it, or nothing typed: no row.
  expect(Ask.rows({ ...o, parent: "" }, en).some((r) => r.id === "new")).toBe(false)
  expect(Ask.rows({ ...o, request: "" }, en).some((r) => r.id === "new")).toBe(false)
  // TypeSafe finds nothing close: the new folder is its guess, on top.
  const weak = { ok: true, ms: 200, decision: { decision: "choose" }, ranked: [{ bp: 900, action: { type: "prompt", pane: "t7" } }] }
  const pick = Ask.pickOf({ mode: "ask", request: o.request, answer: weak, answerText: o.request, indexed: true, machine: "" })
  expect(pick).toBe("new")
  const guess = Ask.rows({ ...o, pick, unsure: true }, en)
  expect([guess[0].id, guess[0].header, guess[0].pick, guess[1].header]).toEqual(["new", "TypeSafe\u2019s best guess", true, "Sessions"])
  // /new: the row alone, under Other, no pill, whatever TypeSafe says.
  const forced = { ...o, newFolder: true, pick: Ask.pickOf({ mode: "ask", request: o.request, newFolder: true, machine: "" }) }
  expect(forced.pick).toBe("new")
  expect(plain(Ask.rows(forced, en)).map((r) => [r.id, r.header, r.pick])).toEqual([["new", "Other", false]])
  expect(Ask.rows({ ...forced, request: "" }, en)).toEqual([])
  // /new makes no TypeSafe call: the pick is yours.
  expect(Ask.wantsAnswer("ask", o.request, tok({ newFolder: true }))).toBe(false)
  expect(Ask.wantsAnswer("ask", o.request, tok({ harness: "claude" }))).toBe(true)
})

test("new folder: its name from your words, cleaned as you type, checked before it is made", () => {
  expect(Ask.suggestedName("a status page for the vps")).toBe("status-page-vps")
  expect(Ask.suggestedName("make me a new project")).toBe("new-project")
  expect(Ask.suggestedName("")).toBe("new-project")
  expect(Ask.suggestedName("e2e scratch 2391467, reflex")).toBe("e2e-scratch-2391467")
  expect(Ask.suggestedName("Rust TUI: herdr's rail")).toBe("rust-tui-herdr")
  expect(Ask.suggestedName("x".repeat(80)).length).toBe(64)
  expect(Ask.cleanName("my app")).toBe("my-app")
  expect(Ask.cleanName("a/b")).toBe("a-b")
  expect(Ask.cleanName("rm -rf ~; $(x)")).toBe("rm--rf--x")
  expect(Ask.cleanName("\u540d\u524d")).toBe("")
  const table = [["status-page", true], ["ok.v2_x-y", true], ["_x", true], ["7", true], ["x".repeat(64), true],
    ["", false], [".hidden", false], ["..", false], ["..-x", false], ["-rf", false], ["a b", false], ["a/b", false], ["x".repeat(65), false]]
  for (const [name, ok] of table) expect([name, Ask.validName(name)]).toEqual([name, ok])
  // Where new folders go: REFLEX_NEW_ROOT, else the first of REFLEX_ROOTS, else home.
  expect(Ask.newParent("/mnt/hdd2/projects/", "auto", "/home/me")).toBe("/mnt/hdd2/projects")
  expect(Ask.newParent("", "/src:/work", "/home/me")).toBe("/src")
  expect(Ask.newParent("", "auto", "/home/me")).toBe("/home/me")
  expect(Ask.newParent("relative", "auto:x", "/home/me")).toBe("/home/me")
  expect(Ask.newParent("/", "", "")).toBe("")
  // Read from reflexd.env, last wins, quoted or not; commented out is unset.
  const env = "# REFLEX_NEW_ROOT=/nope\nREFLEX_TOKEN=rx1\nREFLEX_ROOTS=auto\nREFLEX_NEW_ROOT='/old'\nREFLEX_NEW_ROOT=\"/mnt/hdd2/projects\"\n"
  expect(plain(Ask.envPaths(env))).toEqual({ newRoot: "/mnt/hdd2/projects", roots: "auto" })
  expect(plain(Ask.envPaths("REFLEX_ROOTS=/src:/work\n"))).toEqual({ newRoot: "", roots: "/src:/work" })
  expect(plain(Ask.envPaths(null))).toEqual({ newRoot: "", roots: "" })
})

test("new folder: Enter names it, Enter again makes it and starts there with your request", () => {
  const row = Ask.newRow({ request: "a status page for the vps", parent: "/mnt/hdd2/projects", kind: "claude" }, en)
  const base = { phase: "typing", mode: "ask", request: "a status page for the vps", selected: row, userPicked: false, thinking: false, wants: false, kind: "claude", parent: "/mnt/hdd2/projects" }
  const plan = (over) => plain(Ask.enterPlan({ ...base, ...over }))
  expect(plan({})).toEqual({ act: "name", name: "status-page-vps" })
  expect(plan({ naming: true, name: "status-page" })).toEqual({
    act: "start", path: "/mnt/hdd2/projects/status-page", text: "a status page for the vps", open: false,
    label: "new folder \u00b7 claude in status-page", isNew: true
  })
  for (const name of ["", ".x", "-rf", "a/b", ".."]) expect([name, plan({ naming: true, name }).act]).toEqual([name, "badName"])
  expect(plan({ naming: true, name: "ok", parent: "" }).act).toBe("badName")
  // Sending: nothing.
  expect(plan({ phase: "sending", naming: true, name: "ok" }).act).toBe("none")
})

test("any folder: a picker row, Enter opens it, never TypeSafe's pick", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const local = Ask.folders(folderList)
  const ask = { mode: "ask", request: words, sessions: s, folders: local, kind: "claude[tom]", harness: "claude[tom]", parent: "/mnt/hdd2/projects" }
  const rows = plain(Ask.rows(ask, en))
  const choose = rows.find((r) => r.id === "choose")
  expect(choose).toEqual({
    id: "choose", kind: "chooseFolder", title: "Choose folder\u2026", detail: "any folder on this desktop \u00b7 a new one joins your projects",
    chip: "", mark: "", bp: null, pick: false, label: "Choose folder\u2026", header: ""
  })
  // Last, after the new folder row (CommandBar.swift:788-793); alone in Other
  // when there is no new-folder row, it carries the "Other" section header.
  expect(rows.map((r) => r.id).slice(-2)).toEqual(["new", "choose"])
  expect(Ask.rows({ ...ask, parent: "" }, en).find((r) => r.id === "choose").header).toBe("Other")
  // Not TypeSafe's to pick, included in a lookup with words, and hidden under @machine.
  expect(rows.some((r) => r.pick)).toBe(false)
  expect(Ask.rows({ ...ask, mode: "search" }, en).some((r) => r.id === "choose")).toBe(true)
  expect(Ask.rows({ ...ask, mode: "search", request: "" }, en).some((r) => r.id === "choose")).toBe(false)
  expect(Ask.rows({ ...ask, machine: "vps" }, en).some((r) => r.id === "choose")).toBe(false)
  // /new stays its row alone (board 7).
  expect(Ask.rows({ ...ask, newFolder: true }, en).map((r) => r.id)).toEqual(["new"])
  // Enter opens the picker, not a send; not while sending, and offline it waits.
  const base = { phase: "typing", mode: "ask", request: words, selected: choose, userPicked: false, thinking: false, wants: false, kind: "pi", parent: "/mnt/hdd2/projects" }
  expect(plain(Ask.enterPlan(base))).toEqual({ act: "choose" })
  expect(Ask.enterPlan({ ...base, phase: "sending" }).act).toBe("none")
  expect(Ask.enterPlan({ ...base, offline: true }).act).toBe("offline")
  expect(Ask.enterPlan({ ...base, selected: null }).act).toBe("none")
  // The footer offers it even with no words (CommandBar.swift:1643).
  expect(Ask.footer({ mode: "ask", text: "", count: 1, selected: choose }, en).enter).toBe("Choose\u2026")
  expect(Ask.footer({ mode: "ask", text: "", count: 1, selected: choose, naming: true }, en).enter).toBe("Choose\u2026")
  expect(Ask.enterLabel("ask", choose, en)).toBe("Choose\u2026")
  // The session it starts is labelled like a folder row.
  expect(Ask.startLabel("claude[tom]", "/mnt/hdd2/projects/reflex")).toBe("claude[tom] in reflex")
  expect(Ask.startLabel("", "/x" )).toBe("pi in x")
  // The dialog's argv: TITLE, ACCEPT, START passed to reflex-pick-folder.
  expect(Ask.folderArgv("/bin/reflex-pick-folder", "Start this request in a folder", "Start here", "/mnt/hdd2/projects/"))
    .toEqual(["/bin/reflex-pick-folder", "Start this request in a folder", "Start here", "/mnt/hdd2/projects"])
  expect(Ask.folderArgv("/bin/reflex-pick-folder", "", "", "relative"))
    .toEqual(["/bin/reflex-pick-folder", "Start a new pi session in a folder", "Start here", ""])
  expect(Ask.folderArgv("", "t", "Start here", "/x")).toEqual([])
  expect(Ask.folderTitle("check auth", "claude[tom]", en)).toBe("Start this request in a folder")
  expect(Ask.folderTitle("   ", "claude[tom]", en)).toBe("Start a new claude[tom] session in a folder")
  expect(Ask.folderTitle("", "", en)).toBe("Start a new pi session in a folder")
  // A chosen folder is local, and not the filesystem root.
  expect(Ask.validFolder("/mnt/hdd2/projects/reflex/" )).toBe(true)
  expect(Ask.validFolder("/")).toBe(false)
  expect(Ask.validFolder("//")).toBe(false)
  expect(Ask.validFolder("///")).toBe(false)
  expect(Ask.validFolder("vps:/home/u/app")).toBe(false)
  expect(Ask.validFolder("relative")).toBe(false)
})

test("footer: commands, machines, naming and a token with nothing typed (board 6)", () => {
  const cmds = Ask.rows({ mode: "commands", request: "/", harnesses, harness: "pi" }, en)
  expect(plain(Ask.footer({ mode: "commands", text: "/", count: 5, selected: cmds[0] }, en))).toEqual({
    tone: "plain", icon: "", status: "", meta: "", hints: [{ key: "\u2191\u2193", what: "choose" }, { key: "@", what: "machines" }], enter: "Use /resume"
  })
  const ms = Ask.rows({ mode: "machines", request: "@", machines }, en)
  expect(plain(Ask.footer({ mode: "machines", text: "@", count: 2, selected: ms[0] }, en))).toEqual({
    tone: "plain", icon: "", status: "", meta: "", hints: [{ key: "\u2191\u2193", what: "choose" }, { key: "/", what: "commands" }], enter: "Use @vps"
  })
  const s = Ask.rows({ mode: "search", request: "", sessions: Ask.scoped(Ask.sessions(state, ord, [], "/home/me"), tok({ machine: "vps" })), folders: [] }, en)
  expect(plain(Ask.footer({ mode: "search", text: "", count: 1, selected: s[0], lastToken: "@vps" }, en)).hints).toEqual([
    { key: "enter", what: "open" }, { key: "backspace", what: "drop @vps" }, { key: "/", what: "commands" }
  ])
  expect(plain(Ask.footer({ mode: "ask", text: "", count: 0, selected: null, lastToken: "/new" }, en)).hints).toEqual([
    { key: "backspace", what: "drop /new" }, { key: "/", what: "commands" }
  ])
  const row = Ask.newRow({ request: "a status page", parent: "/p", kind: "pi" }, en)
  expect(Ask.footer({ mode: "ask", text: "a status page", count: 1, selected: row }, en).enter).toBe("Name the new folder")
  expect(plain(Ask.footer({ mode: "ask", text: "a status page", count: 1, selected: row, naming: true }, en))).toEqual({
    tone: "plain", icon: "", status: "", meta: "", hints: [{ key: "esc", what: "keep looking" }], enter: "Create folder and start"
  })
  // A bad name: the reason, in amber, and nothing on the right.
  expect(plain(Ask.footer({ mode: "ask", text: "a status page", count: 1, selected: row, naming: true, problem: en["ask.badName"] }, en))).toMatchObject({
    tone: "urgent", icon: "warn", status: en["ask.badName"], enter: ""
  })
})

test("reflexd offline (board 6, state 11): no call, terminals still open, sends wait", () => {
  const session = { id: "s:t7", kind: "session", pane: "t7", agent: "pi", label: "pi \u00b7 reflex" }
  const folder = { id: "f:/p/reflex", kind: "folder", path: "/p/reflex", title: "reflex", label: "pi in reflex" }
  const newFolder = { id: "new", kind: "newFolder", name: "rail-test", path: "/p/rail-test" }
  // No TypeSafe call while reflexd is down, whatever you type.
  expect(Ask.wantsAnswer("ask", words, {}, false)).toBe(true)
  expect(Ask.wantsAnswer("ask", words, {}, true)).toBe(false)
  // Enter: a session's terminal opens (hc, not reflexd); anything sent or
  // started waits; tokens still apply.
  const base = { phase: "typing", mode: "search", request: "reflex", selected: session, userPicked: false, thinking: false, wants: false, answerText: "", kind: "pi", offline: true }
  const plan = (over) => plain(Ask.enterPlan({ ...base, ...over }))
  expect(plan({})).toEqual({ act: "open", pane: "t7" })
  expect(plan({ request: "" })).toEqual({ act: "open", pane: "t7" })
  expect(plan({ selected: folder })).toEqual({ act: "offline" })
  expect(plan({ mode: "ask", request: words })).toEqual({ act: "offline" })
  expect(plan({ mode: "ask", request: words, userPicked: true })).toEqual({ act: "offline" })
  expect(plan({ mode: "ask", request: words, selected: folder })).toEqual({ act: "offline" })
  expect(plan({ mode: "ask", request: words, selected: newFolder, naming: true, name: "rail-test", parent: "/p" })).toEqual({ act: "offline" })
  expect(plan({ mode: "commands", request: "/cl", selected: { id: "c:/claude", kind: "command", apply: { harness: "claude" } } })).toEqual({ act: "apply", apply: { harness: "claude" } })
  // Up again: a send goes.
  expect(plan({ offline: false, mode: "ask", request: words, userPicked: true }).act).toBe("send")
  // The footer, as the board: amber, what brings it back, nothing on the right.
  const o = { mode: "search", text: "", count: 3, selected: session, armed: "", problem: "", phase: "typing", offline: true }
  expect(plain(Ask.footer(o, en))).toEqual({
    tone: "urgent", icon: "offline", status: "reflexd offline", meta: "", hints: [{ key: "", what: "systemctl --user start reflexd" }], enter: ""
  })
  // A lookup still says Enter opens; a request says nothing will happen.
  expect(Ask.footer({ ...o, text: "reflex" }, en).enter).toBe("Open terminal")
  expect(Ask.footer({ ...o, text: "reflex", selected: folder }, en).enter).toBe("")
  expect(plain(Ask.footer({ ...o, mode: "ask", text: words, answer: { ok: false, error: "reflexd is not answering" } }, en))).toMatchObject({ status: "reflexd offline", enter: "" })
  // The close warning and "no match" still come first.
  expect(Ask.footer({ ...o, text: "reflex", armed: "pi \u00b7 reflex" }, en).icon).toBe("warn")
  expect(Ask.footer({ ...o, text: "zzz", count: 0, selected: null }, en).icon).toBe("search")
})

test("no decision key (board 6, state 10): amber, no pick, you choose and it still sends", () => {
  const none = { ok: false, error: "no credential" }
  const session = { id: "s:t5", kind: "session", pane: "t5", agent: "pi", label: "pi \u00b7 captain" }
  // No pick: the rows as they are, the first selected.
  expect(Ask.pickOf(ask({ answer: none }))).toBe("")
  const rows = Ask.rows({ ...ask({ answer: none }), sessions: [Ask.sessions({ agents: [agent("t7", "working"), agent("t5", "done")] }, [], [], "/home/me")].flat(), folders: Ask.folders(folderList), kind: "pi", home: "/home/me", pick: "" }, en)
  expect(rows.some((r) => r.pick)).toBe(false)
  expect(rows.every((r) => r.bp === null)).toBe(true)
  expect(Ask.settle({ selection: "", userPicked: false, ids: rows.map((r) => r.id), mode: "ask", text: words, front: "", pick: "" }).selection).toBe(rows[0].id)
  // Enter, TypeSafe having failed for these words: no wait, it sends.
  const plan = plain(Ask.enterPlan({ phase: "typing", mode: "ask", request: words, selected: session, userPicked: false, thinking: false, wants: true, answerText: words, kind: "pi" }))
  expect(plan).toEqual({ act: "send", pane: "t5", text: words, label: "pi \u00b7 captain" })
  // A failure is never remembered: the next pause asks again.
  expect(Object.keys(Ask.remember({}, "k", none, 1))).toEqual([])
})

test("draft: the last request you didn't send, its summary, saved and read back", () => {
  const k = { machine: "", harness: "claude", newFolder: false }
  expect(plain(Ask.draftOf({ mode: "ask", request: "  fix the rail  ", phase: "typing", tokens: k }))).toEqual({ text: "fix the rail", harness: "claude", machine: "", newFolder: false, images: [] })
  expect(Ask.draftOf({ mode: "ask", request: words, phase: "failed", tokens: {} }).text).toBe(words)
  // A lookup, nothing typed, or a request already on its way: nothing to keep.
  expect(Ask.draftOf({ mode: "search", request: "reflex", phase: "typing", tokens: {} })).toBe(null)
  expect(Ask.draftOf({ mode: "ask", request: "  ", phase: "typing", tokens: k })).toBe(null)
  expect(Ask.draftOf({ mode: "ask", request: words, phase: "sending", tokens: {} })).toBe(null)
  expect(Ask.draftOf({ mode: "ask", request: words, phase: "sent", tokens: {} })).toBe(null)
  expect(Ask.draftOf({ mode: "ask", request: "x".repeat(Ask.MAX_DRAFT + 1), phase: "typing", tokens: {} })).toBe(null)
  // Its summary: one line, 36 characters at most.
  expect(Ask.summary({ text: "fix the login page" })).toBe("\u201cfix the login page\u201d")
  expect(Ask.summary({ text: "fix the flaky e2e test in the rail\nand then the peek card" })).toBe("\u201cfix the flaky e2e test in the rail a\u2026\u201d")
  expect(Ask.summary(null)).toBe("")
  // Saved and read back; anything else is no draft.
  const d = Ask.draftOf({ mode: "ask", request: words, phase: "typing", tokens: { machine: "vps", harness: "", newFolder: false } })
  expect(plain(Ask.parseDraft(JSON.stringify(d)))).toEqual(plain(d))
  expect(Ask.parseDraft("null\n")).toBe(null)
  expect(Ask.parseDraft("{")).toBe(null)
  expect(Ask.parseDraft(JSON.stringify({ text: " " }))).toBe(null)
  expect(plain(Ask.parseDraft(JSON.stringify({ text: "go", harness: "Bad Kind", machine: "-x", newFolder: true })))).toEqual({ text: "go", harness: "", machine: "", newFolder: true, images: [] })
  expect(Ask.parseDraft(JSON.stringify({ text: "go", machine: "vps", newFolder: true })).newFolder).toBe(false)
  // The footer on an empty bar: ctrl+z brings it back.
  const f = { mode: "search", text: "", count: 3, selected: null, armed: "", problem: "", phase: "typing", lost: Ask.summary(d) }
  expect(plain(Ask.footer(f, en).hints)).toEqual([{ key: "ctrl+z", what: "bring back \u201cfix the flaky e2e test in the rail\u201d" }, { key: "/", what: "commands" }])
  // Typing, or a token in the field: the usual hints.
  expect(Ask.footer({ ...f, text: "reflex" }, en).hints[0].key).toBe("enter")
  expect(Ask.footer({ ...f, lastToken: "/claude" }, en).hints.some((h) => h.key === "backspace")).toBe(true)
})

test("the bar opens with what it was left holding; a lookup lasts 90 s", () => {
  // A request waits until you send it or Esc lets it go, however long you were away.
  expect(Ask.keepOnOpen({ text: words, tokens: tok(), leftAt: 1000, now: 1000 })).toBe(true)
  expect(Ask.keepOnOpen({ text: words, tokens: tok(), leftAt: 1000, now: 1e12 })).toBe(true)
  // Trimmed as the request is: "why? " is still a question, however late.
  expect(Ask.keepOnOpen({ text: "why? ", tokens: tok(), leftAt: 1000, now: 1000 + Ask.LEFT_MS * 10 })).toBe(true)
  // /new and a harness ask, so they are requests too.
  expect(Ask.keepOnOpen({ text: "", tokens: tok({ harness: "claude" }), leftAt: 0, now: 0 })).toBe(true)
  expect(Ask.keepOnOpen({ text: "", tokens: tok({ newFolder: true }), leftAt: 0, now: 0 })).toBe(true)
  // A lookup is only worth 90 s after you left it.
  expect(Ask.keepOnOpen({ text: "@vps", tokens: tok(), leftAt: 1000, now: 1000 + Ask.LEFT_MS - 1 })).toBe(true)
  expect(Ask.keepOnOpen({ text: "@vps", tokens: tok(), leftAt: 1000, now: 1000 + Ask.LEFT_MS })).toBe(false)
  expect(Ask.keepOnOpen({ text: "reflex", tokens: tok(), leftAt: 1000, now: 1000 + Ask.LEFT_MS * 4 })).toBe(false)
  // Never left, or nothing in it: a fresh bar.
  expect(Ask.keepOnOpen({ text: "reflex", tokens: tok(), leftAt: 0, now: 5 })).toBe(false)
  expect(Ask.keepOnOpen({ text: "  ", tokens: tok(), leftAt: 1, now: 2 })).toBe(false)
  expect(Ask.keepOnOpen({ text: "", tokens: tok(), leftAt: 1, now: 2 })).toBe(false)
  expect(plain(Ask.keepOnOpen({}))).toBe(false)
  // Default target machine (CommandBar.swift:234: machine != Self.defaultMachine):
  // an untouched bar holding only the seeded default machine opens fresh,
  // while clearing or changing that machine counts as something to come back
  // to for 90 s.
  expect(Ask.keepOnOpen({ text: "", tokens: tok({ machine: "vps" }), defaultMachine: "vps", leftAt: 1000, now: 1000 + 5000 })).toBe(false)
  expect(Ask.keepOnOpen({ text: "", tokens: tok({ machine: "" }), defaultMachine: "vps", leftAt: 1000, now: 1000 + Ask.LEFT_MS - 1 })).toBe(true)
  expect(Ask.keepOnOpen({ text: "", tokens: tok({ machine: "" }), defaultMachine: "vps", leftAt: 1000, now: 1000 + Ask.LEFT_MS })).toBe(false)
  expect(Ask.keepOnOpen({ text: "", tokens: tok({ machine: "work" }), defaultMachine: "vps", leftAt: 1000, now: 1000 + Ask.LEFT_MS - 1 })).toBe(true)
  expect(Ask.keepOnOpen({ text: "", tokens: tok({ machine: "work" }), defaultMachine: "vps", leftAt: 1000, now: 1000 + Ask.LEFT_MS })).toBe(false)
  expect(Ask.keepOnOpen({ text: words, tokens: tok({ machine: "vps" }), defaultMachine: "vps", leftAt: 1000, now: 1e12 })).toBe(true)
  expect(Ask.keepOnOpen({ text: "reflex", tokens: tok({ machine: "vps" }), defaultMachine: "vps", leftAt: 1000, now: 1000 + Ask.LEFT_MS - 1 })).toBe(true)
  expect(Ask.keepOnOpen({ text: "reflex", tokens: tok({ machine: "vps" }), defaultMachine: "vps", leftAt: 1000, now: 1000 + Ask.LEFT_MS })).toBe(false)
})

test("↑↓: the caret first, then the rows, and an arrow the list took keeps it", () => {
  const ids = ["s:a", "s:b", "s:c"]
  const middle = Ask.caretKey("one\ntwo\nthree", 8)
  const step = (over = {}) => plain(Ask.arrowStep({ delta: 1, edge: false, here: middle, arrowAt: "", ids, selection: "s:a", ...over }))
  // A middle line: the arrow stays in the text.
  expect(step()).toEqual({ take: false, arrowAt: "" })
  // On the last line ↓ takes the list, remembering where the caret was.
  expect(step({ edge: true })).toEqual({ take: true, arrowAt: middle })
  // ↓ ↓ ↑: the caret has not moved, so the list keeps it and comes back a row.
  expect(step({ delta: -1, arrowAt: middle, selection: "s:b" })).toEqual({ take: true, arrowAt: middle })
  // The caret moved since: back into the text, and the memory goes.
  expect(step({ delta: -1, arrowAt: middle, here: Ask.caretKey("one\ntwo\nthree", 5), selection: "s:b" }))
    .toEqual({ take: false, arrowAt: "" })
  // The list at its end that way: the key is the field's again.
  expect(step({ arrowAt: middle, selection: "s:c" })).toEqual({ take: false, arrowAt: "" })
  // On an edge line with the list at its end: taken, and the memory kept.
  expect(step({ edge: true, arrowAt: middle, selection: "s:c" })).toEqual({ take: true, arrowAt: middle })
  // One line: the arrows are the list's from the start.
  expect(step({ edge: true, here: Ask.caretKey("one", 3) })).toEqual({ take: true, arrowAt: Ask.caretKey("one", 3) })
  // No rows: nothing to take, and no memory.
  expect(plain(Ask.arrowStep({ delta: 1, edge: true, here: middle, arrowAt: "", ids: [], selection: "" })))
    .toEqual({ take: true, arrowAt: "" })
  // The caret's place is part of the key: same words, another place, another key.
  expect(Ask.caretKey("one", 3)).not.toBe(Ask.caretKey("one", 2))
  expect(Ask.caretKey("one", undefined)).toBe(Ask.caretKey("one", 0))
  expect(Ask.caretKey(null, -1)).toBe(Ask.caretKey("", 0))
})

test("the pick button: only when scrolled past TypeSafe's pick for these words", () => {
  const rows = [{ id: "s:t7", title: "Ask bar designs" }, { id: "s:t5", title: "captain" }, { id: "f:/p/reflex", title: "reflex" }]
  const o = { scrolled: true, fresh: true, pick: "s:t7", ids: rows.map((r) => r.id), firstShown: 1, rows, unsure: false }
  expect(plain(Ask.pickAbove(o))).toEqual({ id: "s:t7", title: "Ask bar designs", guess: false })
  expect(Ask.pickAbove({ ...o, unsure: true }).guess).toBe(true)
  // On screen, below, not scrolled, stale, no pick, not listed: no button.
  expect(Ask.pickAbove({ ...o, firstShown: 0 })).toBe(null)
  expect(Ask.pickAbove({ ...o, pick: "f:/p/reflex" })).toBe(null)
  expect(Ask.pickAbove({ ...o, scrolled: false })).toBe(null)
  expect(Ask.pickAbove({ ...o, fresh: false })).toBe(null)
  expect(Ask.pickAbove({ ...o, pick: "" })).toBe(null)
  expect(Ask.pickAbove({ ...o, pick: "s:gone" })).toBe(null)
  expect(Ask.pickAbove({ ...o, firstShown: -1 })).toBe(null)
})

// Starts: the Mac's Sessions.watchStart. Claude asks "Do you trust this
// folder?" before it takes the request: on herdr the receipt waits on you,
// on herdr-core it comes first and the question after it.
const start = (over = {}) => ({ at: 1000, cwd: "/mnt/hdd2/projects/fresh", kind: "claude", open: false, before: { t1: true }, pane: "", seen: false, shown: false, receiptAt: 0, ...over })
const fresh = (status) => agent("t9", status, { cwd: "/mnt/hdd2/projects/fresh" })
const got = (ok = true, detail = "started rx1-4 in t9") => [{ id: 4, ok, detail }]
const at = (agents, receipts = []) => ({ agents, receipts })

test("a start's agent: a new pane at its folder, on its machine", () => {
  const s = start()
  expect(Ask.startedAgent(s, [agent("t1", "working", { cwd: "/mnt/hdd2/projects/fresh" })])).toBe(null)
  expect(Ask.startedAgent(s, [agent("t9", "working", { cwd: "/mnt/hdd2/projects/other" })])).toBe(null)
  expect(Ask.startedAgent(s, [agent("vps/t9", "working", { cwd: "/mnt/hdd2/projects/fresh" })])).toBe(null)
  expect(Ask.startedAgent(s, [agent("t9", "idle", { cwd: "/mnt/hdd2/projects/fresh/" })]).pane).toBe("t9")
  const there = start({ cwd: "vps:/home/me/app" })
  expect(Ask.startedAgent(there, [agent("t9", "idle", { cwd: "/home/me/app" })])).toBe(null)
  expect(Ask.startedAgent(there, [agent("vps/t9", "idle", { cwd: "/home/me/app" })]).pane).toBe("vps/t9")
  expect(Ask.startedAgent(start({ cwd: "relative" }), [agent("t9", "idle", { cwd: "relative" })])).toBe(null)
})

test("a start in a symlinked folder: the kernel's spelling of it still matches", () => {
  // ~/work is a symlink to /mnt/hdd2/projects, and reflexd reports the cwd of
  // the agent it started as the kernel spells it (Sessions.resolved).
  const s = start({ cwd: "/home/me/work", fixed: "/mnt/hdd2/projects" })
  expect(Ask.placesOf(s, "")).toEqual(["/home/me/work", "/mnt/hdd2/projects"])
  expect(Ask.startedAgent(s, [agent("t9", "idle", { cwd: "/home/me/work" })]).pane).toBe("t9")
  expect(Ask.startedAgent(s, [agent("t9", "idle", { cwd: "/mnt/hdd2/projects/" })]).pane).toBe("t9")
  // A folder that only shares the start's leaf is not it.
  expect(Ask.startedAgent(s, [agent("t9", "idle", { cwd: "/mnt/hdd2/projects/fresh" })])).toBe(null)
  // So the trust question opens the terminal, rather than waiting on the receipt.
  expect(Ask.startStep(4, s, at([agent("t9", "blocked", { cwd: "/mnt/hdd2/projects" })]), 2000).open).toBe("t9")
  // A start on another machine keeps the path that machine reports.
  expect(Ask.placesOf(start({ cwd: "vps:/home/me/work", fixed: "/mnt/hdd2/projects" }), "vps")).toEqual(["vps:/home/me/work"])
})

test("a folder keeps the kernel's spelling: a second start in it gets the memo", () => {
  const memo = { "/home/me/work": "/mnt/hdd2/projects" }
  // No realpath for this folder yet.
  expect(plain(Ask.startFolder({ 4: start({ cwd: "/home/me/work" }) }, {}))).toEqual({ cwd: "/home/me/work", path: "" })
  // Already resolved: the kept path comes back, not a skip.
  expect(plain(Ask.startFolder({ 4: start({ cwd: "/home/me/work" }) }, memo))).toEqual({ cwd: "/home/me/work", path: "/mnt/hdd2/projects" })
  // Fixed, listed (it has a pane), on another machine, or no start at all.
  expect(Ask.startFolder({ 4: start({ cwd: "/home/me/work", fixed: "/mnt/hdd2/projects" }) }, memo)).toBe(null)
  expect(Ask.startFolder({ 4: start({ cwd: "/home/me/work", pane: "t9" }) }, memo)).toBe(null)
  expect(Ask.startFolder({ 4: start({ cwd: "vps:/home/me/work" }) }, memo)).toBe(null)
  expect(Ask.startFolder({}, memo)).toBe(null)
  // A path that is not one reflexd would give: nothing to resolve.
  expect(Ask.startFolder({ 4: start({ cwd: "relative" }) }, memo)).toBe(null)
})

test("herdr: no terminal until it stops to ask you something, then once; the receipt ends it", () => {
  let step = Ask.startStep(4, start(), at([agent("t1", "idle")]), 2000)
  expect(plain(step)).toEqual({ start: start(), open: "" })
  step = Ask.startStep(4, step.start, at([fresh("working")]), 3000)
  expect([step.open, step.start.pane, step.start.seen, step.start.shown]).toEqual(["", "t9", true, false])
  step = Ask.startStep(4, step.start, at([fresh("blocked")]), 4000)
  expect([step.open, step.start.shown]).toEqual(["t9", true])
  step = Ask.startStep(4, step.start, at([fresh("blocked")]), 5000)
  expect(step.open).toBe("")
  step = Ask.startStep(4, step.start, at([fresh("working")], got()), 6000)
  expect(plain(step)).toEqual({ start: null, open: "" })
})

test("herdr-core: the receipt first, then the question still opens it, for AFTER_MS", () => {
  // The receipt names t9 before reflexd lists it: still a starting bead.
  let step = Ask.startStep(4, start(), at([agent("t1", "idle")], got()), 2000)
  expect([step.open, step.start.pane, step.start.seen, step.start.receiptAt]).toEqual(["", "t9", false, 2000])
  expect(Ask.starting({ 4: step.start }).length).toBe(1)
  step = Ask.startStep(4, step.start, at([fresh("idle")], got()), 4000)
  expect([step.open, step.start.seen, step.start.receiptAt]).toEqual(["", true, 2000])
  expect(Ask.starting({ 4: step.start }).length).toBe(0)
  const asking = Ask.startStep(4, step.start, at([fresh("blocked")], got()), 6000)
  expect(plain(asking)).toEqual({ start: null, open: "t9" })
  // Nothing asked within AFTER_MS of the receipt: the watch ends quietly.
  expect(Ask.startStep(4, step.start, at([fresh("idle")], got()), 2000 + Ask.AFTER_MS).start).not.toBe(null)
  expect(plain(Ask.startStep(4, step.start, at([fresh("idle")], got()), 2001 + Ask.AFTER_MS))).toEqual({ start: null, open: "" })
  // A failed start: over, nothing to open.
  expect(plain(Ask.startStep(4, start(), at([], got(false, "no such folder")), 2000))).toEqual({ start: null, open: "" })
})

test("a watched start (ctrl+enter): opens when its agent shows, or from the receipt", () => {
  let step = Ask.startStep(4, start({ open: true }), at([fresh("working")]), 2000)
  expect([step.open, step.start.shown]).toEqual(["t9", true])
  // Not listed yet, or never at its folder (another spelling): the receipt names the pane.
  step = Ask.startStep(4, start({ open: true }), at([], got()), 2000)
  expect(plain(step)).toEqual({ start: null, open: "t9" })
  step = Ask.startStep(4, start({ open: true }), at([], got(false, "no such folder")), 2000)
  expect(plain(step)).toEqual({ start: null, open: "" })
  // Another start's receipt is not this one's.
  expect(Ask.startStep(4, start(), at([], [{ id: 5, ok: true, detail: "started x in t9" }]), 2000).start).not.toBe(null)
})

test("a start is watched for 15 minutes at most", () => {
  expect(Ask.startStep(4, start(), at([]), 1000 + Ask.START_MS).start).not.toBe(null)
  expect(Ask.startStep(4, start(), at([]), 1001 + Ask.START_MS).start).toBe(null)
})

test("starting beads: the starts with no agent yet, newest first", () => {
  const starts = {
    4: start({ at: 1000 }),
    5: start({ at: 3000, cwd: "vps:/home/me/app", kind: "pi" }),
    6: start({ at: 2000, pane: "t9", seen: true })
  }
  expect(plain(Ask.starting(starts))).toEqual([
    { id: "5", at: 3000, kind: "pi", folder: "app", machine: "vps" },
    { id: "4", at: 1000, kind: "claude", folder: "fresh", machine: "" }
  ])
  expect(plain(Ask.starting({}))).toEqual([])
  expect(plain(Ask.starting(null))).toEqual([])
})

// Paper board 9: images pasted or dropped on the Ask bar.
test("an image is a file: a drop keeps its path, a pasted one is a PNG", () => {
  expect(Ask.isImageFile("/p/a.png")).toBe(true)
  expect(Ask.isImageFile("/p/a.JPEG")).toBe(true)
  expect(Ask.isImageFile("/p/a.webp")).toBe(true)
  expect(Ask.isImageFile("/p/a.svg")).toBe(false)
  expect(Ask.isImageFile("/p/notes.txt")).toBe(false)
  expect(Ask.isImageFile("")).toBe(false)
  // Paths only, each once, in their order.
  expect(Ask.imagePaths(["/a.png", "/a.png", "", 3, "relative.png", "/b.jpg"])).toEqual(["/a.png", "/b.jpg"])
  expect(plain(Ask.imagePaths(null))).toEqual([])
  // A drop gives a file: URI; a plain path is left as it is.
  expect(Ask.uriPath("file:///home/me/a%20b.png")).toBe("/home/me/a b.png")
  expect(Ask.uriPath("file://localhost/home/me/c.png")).toBe("/home/me/c.png")
  expect(Ask.uriPath("/run/user/1000/reflex/x.png")).toBe("/run/user/1000/reflex/x.png")
  // What reflex-image printed, one path per line.
  expect(Ask.clipPaths("/run/user/1000/reflex/image-1-77c0.png\nfile:///home/me/a%20b.png\n\n")).toEqual([
    "/run/user/1000/reflex/image-1-77c0.png", "/home/me/a b.png"
  ])
  expect(Ask.chipName("/run/user/1000/reflex/image-20261212T093114Z-77c0.png")).toBe("image-20261212T093114Z-77c0.png")
  expect(Ask.fileUrl("/run/user/1000/reflex/a b.png")).toBe("file:///run/user/1000/reflex/a%20b.png")
})

test("the prompt: your words, then one [image: path] per image (Attachments.prompt)", () => {
  expect(Ask.promptWith("fix it", [])).toBe("fix it")
  expect(Ask.promptWith("fix it", null)).toBe("fix it")
  expect(Ask.promptWith("fix it", ["/a.png"])).toBe("fix it [image: /a.png]")
  expect(Ask.promptWith("fix it", ["/a.png", "/b.png"])).toBe("fix it [image: /a.png] [image: /b.png]")
  // An image alone is the whole prompt.
  expect(Ask.promptWith("", ["/a.png"])).toBe("[image: /a.png]")
  // A path reflexd refuses is no part of it.
  expect(Ask.promptWith("fix it", ["nope.png", "/a.png"])).toBe("fix it [image: /a.png]")
  // And the paths go in their order, as the Mac's do.
  expect(Ask.promptWith("go", ["/b.png", "/a.png"])).toBe("go [image: /b.png] [image: /a.png]")
})

test("an image in the bar: it asks, it has its own placeholder, and Enter sends it", () => {
  const k = { machine: "", harness: "", newFolder: false }
  // One or two: a request, however few the words (board 9, state 1).
  expect(Ask.modeOf("", k, 1)).toBe("ask")
  expect(Ask.modeOf("reflex", k, 1)).toBe("ask")
  // The prefixes still list their own things.
  expect(Ask.modeOf("/", k, 1)).toBe("commands")
  expect(Ask.modeOf("@", k, 1)).toBe("machines")
  expect(Ask.placeholder(k, en, 1)).toBe("Say what to do with it\u2026")
  expect(Ask.placeholder(k, en, 2)).toBe("Say what to do with them\u2026")
  expect(Ask.placeholder(k, en, 0)).toBe("Search sessions, or ask your agents\u2026")
  expect(Ask.numberOf(2)).toBe(2)
  expect(Ask.numberOf(["/a.png"])).toBe(1)
  expect(Ask.numberOf(undefined)).toBe(0)
  const session = { id: "s:t7", kind: "session", pane: "t7", agent: "pi", label: "pi \u00b7 reflex" }
  const plan = (over) => plain(Ask.enterPlan({
    phase: "typing", mode: "ask", request: "", selected: session, userPicked: false, thinking: false,
    wants: false, answerText: "", kind: "pi", images: 1, ...over
  }))
  // No words: Enter sends the image itself (board 9, state 1: Send to pi).
  expect(plan({})).toEqual({ act: "send", pane: "t7", text: "", label: "pi \u00b7 reflex" })
  // reflexd down: nothing is sent, and the words and the image stay.
  expect(plan({ offline: true })).toEqual({ act: "offline" })
  // Copying them there (board 9, state 4): Enter again is nothing, or the
  // copy starts over mid-flight.
  expect(plan({ phase: "copying" })).toEqual({ act: "none" })
  // No image and no words: Enter still opens the session's terminal.
  expect(plan({ images: 0, mode: "search" })).toEqual({ act: "open", pane: "t7" })
})

test("its chips: the footer says how, an unreachable machine stops it, a draft keeps them", () => {
  const row = { id: "s:t8", kind: "session", pane: "t8", agent: "pi", label: "pi \u00b7 reflex" }
  const o = { mode: "ask", text: "", count: 2, selected: row, armed: "", problem: "", phase: "typing", kind: "pi" }
  // Board 9, state 1: how an image got there, and how to take it off.
  expect(plain(Ask.footer({ ...o, images: 1 }, en))).toEqual({
    tone: "plain", icon: "", status: "", meta: "", enter: "Send to pi",
    hints: [{ key: "ctrl+v", what: "image" }, { key: "backspace", what: "removes it" }, { key: "", what: "text pastes as text" }]
  })
  // A fresh answer still says what TypeSafe read, and Enter still sends.
  expect(plain(Ask.footer({ ...o, images: 1, text: "fix it", answer: { ok: true, ms: 263 } }, en))).toMatchObject({
    status: "TypeSafe", meta: "263 ms", enter: "Send to pi"
  })
  // Board 9, state 5: the machine isn't connected, so it stops here.
  const blocked = Ask.footer({ ...o, images: 2, text: "the ring clips", imagesBlocked: "vps isn't connected, so the image can't get there." }, en)
  expect(plain(blocked)).toMatchObject({
    tone: "urgent", icon: "warn", status: "vps isn't connected, so the image can't get there.", enter: "Try again", hints: []
  })
  // Board 9, state 6: a draft back with ctrl+z says so, until you type.
  expect(plain(Ask.footer({ ...o, images: 1, text: "fix it", restored: true }, en))).toEqual({
    tone: "plain", icon: "", status: "your request is back \u00b7 esc lets it go", meta: "", enter: "Send to pi", hints: []
  })
  // Board 9, state 4: while they copy, the line above the footer says so
  // and there is nothing to press.
  expect(plain(Ask.footer({ ...o, images: 2, text: "go", phase: "copying" }, en))).toEqual({
    tone: "plain", icon: "", status: "", meta: "", enter: "", hints: []
  })
  // A draft keeps them (board 9, state 6), as long as their paths hold.
  const k = { machine: "", harness: "", newFolder: false }
  const d = Ask.draftOf({ mode: "ask", request: "fix it", phase: "typing", tokens: k, images: ["/run/user/1000/reflex/a.png"] })
  expect(plain(d)).toEqual({ text: "fix it", harness: "", machine: "", newFolder: false, images: ["/run/user/1000/reflex/a.png"] })
  expect(plain(Ask.parseDraft(JSON.stringify(d)))).toEqual(plain(d))
  // Closing the bar while they copy keeps them too (Esc during a copy hands
  // the request back rather than dropping it).
  expect(plain(Ask.draftOf({ mode: "ask", request: "fix it", phase: "copying", tokens: k, images: ["/a.png"] })).images).toEqual(["/a.png"])
  expect(plain(Ask.parseDraft(JSON.stringify({ text: "go", images: ["/a.png", "nope.png", 4] }))).images).toEqual(["/a.png"])
  // Esc let it go with an image and no words: ctrl+z still brings it back.
  expect(Ask.keepOnOpen({ text: "", tokens: k, images: ["/a.png"], leftAt: 0, now: 0 })).toBe(true)
  expect(Ask.keepOnOpen({ text: "", tokens: k, images: [], leftAt: 0, now: 0 })).toBe(false)
  // A machine's state, as /api/config says it: "" when it is not listed.
  const machines = [{ name: "vps", state: "connected" }, { name: "work.lan", state: "asleep" }]
  expect(Ask.machineState(machines, "vps")).toBe("connected")
  expect(Ask.machineState(machines, "work.lan")).toBe("asleep")
  expect(Ask.machineState(machines, "nowhere")).toBe("")
  expect(Ask.machineState(null, "vps")).toBe("")
})

// Panels-1.2 rests on the mask alone, and a mask written on the attached
// object is a silent no-op: Quickshell's WlrLayershell has no `mask` (it
// does have layer, namespace, keyboardFocus, cursorShape, anchors,
// exclusiveZone, exclusionMode, margins), while the window does
// (quickshell-window.qmltypes, WindowInterface). Omarchy sets it on the
// window itself, so the surface really does let the outside click through.
test("Panels-1.2: the bar's mask is the window's own, not an attached write", () => {
  const qml = fs.readFileSync(new URL("../AskBar.qml", import.meta.url), "utf8")
  expect(qml).not.toMatch(/WlrLayershell\.mask/)
  expect(qml).toMatch(/^\s*mask: Region \{ item: bar \}/m)
})

// A move in the Ask bar (D7-move, Boat-1.1): a machine token says where to
// go, and the row hands the agent the Mac's own prompt, so it names what its
// work needs and Reflex copies them.
test("move: a machine token offers the first session as a move to it", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const search = plain(Ask.rows({ mode: "search", request: "hermes", sessions: s, folders: [], machine: "vps", kind: "pi" }, en))
  expect(search.map((r) => r.id)).toEqual(["s:t9", "s:vps/t3", "mv:t9:vps"])
  const mv = search[2]
  expect(mv).toMatchObject({
    kind: "move", pane: "t9", machine: "vps",
    title: "Move claude in .hermes to vps",
    detail: "it works out what its work needs, then moves itself",
    label: "Move claude in .hermes to vps", header: "Move", chip: ""
  })
  // The Mac's words, whole (Boat.movePrompt).
  expect(mv.prompt).toBe(
    "Move this session to vps (my machine vps) with the reflex skill: work out everything this work needs besides this project, then reflex move self --to vps PATH...")
  expect(plain(Ask.enterPlan({ phase: "typing", mode: "search", request: "", selected: mv, userPicked: true })))
    .toEqual({ act: "move", pane: "t9", machine: "vps", prompt: mv.prompt, label: mv.label })
  // Ask turns it into the same act, once you chose it.
  const askRows = plain(Ask.rows({ mode: "ask", request: words, sessions: s, folders: [], machine: "vps", kind: "pi" }, en))
  const askMove = askRows.filter((r) => r.kind === "move")[0]
  expect(askMove.pane).toBe("t9")
  expect(plain(Ask.enterPlan({ phase: "typing", mode: "ask", request: words, selected: askMove, userPicked: true, answerText: words })).act).toBe("move")
  // Back to this machine: "here", in the Mac's words. Only a session on
  // another machine has somewhere to come back from.
  const back = plain(Ask.rows({ mode: "search", request: "migration", sessions: s, folders: [], machine: ".", kind: "pi" }, en)).filter((r) => r.kind === "move")[0]
  expect(back.pane).toBe("vps/t3")
  expect(back.machine).toBe(".")
  expect(back.title).toBe("Move pi in vps-hermes-migration to this machine")
  expect(back.prompt).toContain("Move this session to here (this machine, where Reflex runs)")
  // No token, or already there: nothing to move.
  expect(plain(Ask.rows({ mode: "search", request: "hermes", sessions: s, folders: [] }, en)).filter((r) => r.kind === "move")).toEqual([])
  const onVps = s.filter((x) => x.machine === "vps")
  expect(plain(Ask.rows({ mode: "search", request: "", sessions: onVps, folders: [], machine: "vps", kind: "pi" }, en)).filter((r) => r.kind === "move")).toEqual([])
  // Sessions already here have nowhere to go when the token is this machine,
  // and one that is elsewhere comes back.
  const localOnly = s.filter((x) => x.machine === "")
  expect(plain(Ask.rows({ mode: "search", request: "", sessions: localOnly, folders: [], machine: ".", kind: "pi" }, en)).filter((r) => r.kind === "move")).toEqual([])
  expect(plain(Ask.rows({ mode: "search", request: "", sessions: s, folders: [], machine: ".", kind: "pi" }, en)).filter((r) => r.kind === "move").map((r) => r.id)).toEqual(["mv:vps/t3:."])
  expect(plain(Ask.rows({ mode: "search", request: "", sessions: onVps, folders: [], machine: ".", kind: "pi" }, en)).filter((r) => r.kind === "move").length).toBe(1)
  // reflexd down: nothing is told to anything.
  expect(plain(Ask.enterPlan({ phase: "typing", mode: "search", request: "", selected: mv, offline: true })).act).toBe("offline")

  // Real AskBar.qml pipeline: sessions are scoped by tokens (showing only the
  // target machine's own sessions under Open a session), while moveCandidates
  // emits every eligible session from other machines (capped at MAX_MOVE_ROWS)
  // so the user isn't stuck on only the first session.
  const tVps = tok({ machine: "vps" })
  const scopedVps = Ask.scoped(s, tVps)
  const candVps = Ask.moveCandidates(s, tVps)
  const barRows = plain(Ask.rows({ mode: "search", request: "", sessions: scopedVps, moveSessions: candVps, folders: [], machine: "vps", kind: "pi" }, en))
  expect(barRows.map((r) => [r.id, r.header])).toEqual([
    ["s:vps/t3", "Open a session"],
    ["mv:t9:vps", "Move"],
    ["mv:t7:vps", ""],
    ["mv:t5:vps", ""],
    ["mv:t2:vps", ""]
  ])
  // In ask mode, request words filter moveSessions when matches exist.
  const askFiltered = plain(Ask.rows({
    mode: "ask", request: "pi-fabric-captain",
    sessions: scopedVps, moveSessions: candVps, folders: [], machine: "vps", kind: "pi"
  }, en)).filter((r) => r.kind === "move")
  expect(askFiltered.map((r) => r.pane)).toEqual(["t5"])
  // Move rows are capped at MAX_MOVE_ROWS (6).
  const many = Array.from({ length: 10 }, (_, idx) => ({
    pane: "p" + idx, kind: "claude", session: "s-" + idx, machine: "", folder: "f" + idx, mark: "idle"
  }))
  expect(Ask.moveRows(many, "vps", en).length).toBe(Ask.MAX_MOVE_ROWS)
  // With a /harness token too, only matching harness sessions are offered to move.
  const tVpsPi = tok({ machine: "vps", harness: "pi" })
  const barPiRows = plain(Ask.rows({
    mode: "ask", request: words,
    sessions: Ask.scoped(s, tVpsPi),
    moveSessions: Ask.moveCandidates(s, tVpsPi),
    folders: [], machine: "vps", kind: "pi"
  }, en))
  const barPiMove = barPiRows.filter((r) => r.kind === "move")
  expect(barPiMove.map((r) => r.pane)).toEqual(["t7", "t5", "t2"])
  expect(barPiMove.every((r) => r.agent === "pi" && r.pane !== "vps/t3")).toBe(true)
  // All sessions already on the target machine: no move row.
  expect(Ask.moveCandidates(onVps, tVps)).toEqual([])

  // @here / . token is offered in machineRows only when hasHere is true, parses
  // via @here / @., formats pill/placeholder as @here/"this machine", and scopes
  // local sessions cleanly.
  const mList = [{ name: "vps", state: "connected" }]
  expect(Ask.machineRows({ request: "@", machines: mList, hasHere: true }, en).map((r) => r.id)).toEqual(["c:@here", "c:@vps"])
  expect(Ask.machineRows({ request: "@h", machines: mList, hasHere: true }, en).map((r) => r.id)).toEqual(["c:@here"])
  expect(Ask.machineRows({ request: "@", machines: mList, hasHere: false }, en).map((r) => r.id)).toEqual(["c:@vps"])
  expect(plain(Ask.tokenOf("@here fix", { tokens: {}, machines: mList, hasHere: true })))
    .toEqual({ tokens: { machine: ".", harness: "", newFolder: false, resume: false }, rest: "fix" })
  expect(plain(Ask.tokenOf("@. fix", { tokens: {}, machines: mList, hasHere: true })))
    .toEqual({ tokens: { machine: ".", harness: "", newFolder: false, resume: false }, rest: "fix" })
  expect(Ask.lastToken({ machine: "." })).toBe("@here")
  expect(Ask.scoped(s, tok({ machine: "." })).every((x) => x.machine === "")).toBe(true)
  expect(Ask.placeholder({ machine: "." }, en, 0)).toContain("this machine")
  // Unmovable harnesses (agy, opencode, amp, hermes) and sessions without a known
  // session id are excluded even if they sort first (MoveButton-1.6).
  const mixedState = {
    agents: [
      agent("m1", "blocked", { kind: "agy", session: "s-agy", cwd: "/home/me/a" }),
      agent("m2", "working", { kind: "hermes", session: "s-hermes", cwd: "/home/me/b" }),
      agent("m3", "working", { kind: "opencode", session: "s-oc", cwd: "/home/me/c" }),
      agent("m4", "working", { kind: "amp", session: "s-amp", cwd: "/home/me/d" }),
      agent("m5", "done", { kind: "claude", session: "", cwd: "/home/me/e" }),
      agent("m6", "idle", { kind: "codex", session: "s-codex", cwd: "/home/me/f" }),
    ]
  }
  const mixed = Ask.sessions(mixedState, ["m1", "m2", "m3", "m4", "m5", "m6"], [], "/home/me")
  expect(mixed.find((x) => x.pane === "m6").session).toBe("s-codex")
  const mixedCand = Ask.moveCandidates(mixed, tVps)
  expect(mixedCand.map((x) => x.pane)).toEqual(["m6"])
  const mixedRows = plain(Ask.rows({ mode: "search", request: "", sessions: Ask.scoped(mixed, tVps), moveSessions: mixedCand, folders: [], machine: "vps", kind: "pi" }, en))
  expect(mixedRows.filter((r) => r.kind === "move").map((r) => r.pane)).toEqual(["m6"])
  const unmovableOnly = Ask.sessions({
    agents: [
      agent("u1", "idle", { kind: "hermes", session: "s-h", cwd: "/home/me/h" }),
      agent("u2", "idle", { kind: "pi", session: "", cwd: "/home/me/p" }),
    ]
  }, ["u1", "u2"], [], "/home/me")
  expect(Ask.moveCandidates(unmovableOnly, tVps)).toEqual([])
  expect(plain(Ask.rows({ mode: "search", request: "", sessions: unmovableOnly, folders: [], machine: "vps", kind: "pi" }, en)).filter((r) => r.kind === "move")).toEqual([])
  // AskBar.qml carries all move i18n keys and draws an icon for kind === "move".
  const askQml = fs.readFileSync(new URL("../AskBar.qml", import.meta.url), "utf8")
  for (const k of ["ask.move", "ask.moveRow", "ask.moveRowDetail", "ask.moveSelf", "ask.moveHereWhat", "ask.moveMachineWhat", "move.here"]) {
    expect(askQml).toContain(`"${k}"`)
  }
  expect(askQml).toMatch(/entry\.modelData\.kind === "move"/)
  expect(askQml).toContain("hasHere: hasRemoteMove")
  expect(askQml).toContain('root.tokMachine === "." ? "@here"')
})

// CommandBar-1.6/1.8/1.9: what a fresh bar starts on, when the machines are
// read again, and where the draft lives. All three sit in the QML, so this
// reads the shell's own source: the pieces must stay wired to each other.
test("ask bar state: default target, a fresh machine list on @, a draft that survives a reboot", () => {
  const service = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
  const bar = fs.readFileSync(new URL("../AskBar.qml", import.meta.url), "utf8")
  // 1.6: /api/config's defaultMachine is kept, watched for live settings.json
  // edits, refreshed on a fresh bar open, passed into keepOnOpen, and cleared
  // when openFor() targets an agent on another machine.
  // readConfig takes the machine list through applyMachines, shared with the
  // "@" refresh, and that is where the default target is set.
  expect(service).toMatch(/function readConfig\(machinesOnly\) \{[\s\S]{0,400}?applyMachines\(v\)/)
  expect(service).toMatch(/function applyMachines\(v\) \{[\s\S]{0,800}?root\.defaultMachine = Ask\.defaultMachineOf\(v, root\.machineList\)/)
  expect(service).toMatch(/FileView \{[\s\S]{0,160}?path: root\.dataDir \+ "\/settings\.json"[\s\S]{0,400}?onLoaded: \{[\s\S]{0,160}?root\.newKeyword = Ask\.keywordOf\(text\(\)\)[\s\S]{0,60}?if \(root\.connected\) root\.readConfig\(\)/)
  expect(service).toMatch(/property string newKeyword: "new project"/)
  expect(service).toMatch(/onLoadFailed: \{\n\s*root\.newKeyword = Ask\.keywordOf\(""\)/)
  expect(bar).toContain('keyword: service ? service.newKeyword : ""')
  expect(bar).toMatch(/readonly property string defaultMachine: service \? service\.defaultMachine : ""/)
  expect(bar).toMatch(/function clearRequest\(\) \{\n\s*tokMachine = defaultMachine/)
  expect(bar).toMatch(/Ask\.keepOnOpen\(\{[\s\S]{0,140}?defaultMachine: defaultMachine/)
  expect(bar).toMatch(/function openFor\(pane\) \{[\s\S]{0,420}?var paneMachine = Rail\.machineOf\(pane\)[\s\S]{0,120}?if \(tokMachine !== "" && tokMachine !== paneMachine\) \{[\s\S]{0,100}?tokMachine = ""[\s\S]{0,80}?schedule\(\)[\s\S]{0,80}?settle\(\)/)
  expect(bar).toMatch(/if \(fresh && service && !offline\) \{[\s\S]{0,240}?service\.refreshMachines\(function \(ok\) \{/)
  // 1.8: a lone @ re-reads the machines before it lists them.
  // Through applyMachines, which sets the list and the default (checked above).
  expect(service).toMatch(/function refreshMachines\(done\) \{[\s\S]{0,340}?applyMachines\(v\)/)
  expect(service).toMatch(/function applyMachines\(v\) \{[\s\S]{0,800}?root\.machineList = next[\s\S]{0,120}?root\.defaultMachine = Ask\.defaultMachineOf\(v, root\.machineList\)/)
  expect(bar).toMatch(/if \(text === "@" && root\.service\) root\.service\.refreshMachines\(\)/)
  // 1.9: the draft is under ~/.local/state/reflex, not the runtime dir, so it
  // is still there after a reboot, as the Mac's Draft file is, and an open
  // bar flushes its unsent request on clean shell shutdown.
  expect(service).toMatch(/readonly property string stateDir: Quickshell\.env\("XDG_STATE_HOME"\) \|\| \(Quickshell\.env\("HOME"\) \? Quickshell\.env\("HOME"\) \+ "\/\.local\/state" : ""\)/)
  expect(service).toMatch(/readonly property string draftPath: stateDir !== "" \? stateDir \+ "\/reflex\/ask-draft\.json" : ""/)
  expect(service).not.toMatch(/XDG_RUNTIME_DIR[\s\S]{0,200}?ask-draft\.json/)
  expect(bar).toMatch(/Component\.onDestruction:\s*if \(opened\) keepDraft\(\)/)
})

// CommandBar-3.2 / SessionArchive-1.1: the earlier sessions reflexd serves
// from sessions.tsv (reflex-index writes it) are rows of the bar, and /resume
// searches them.
const earlier = (id, over = {}) => ({
  agent: "claude", id, cwd: "/home/me/apps/reflex", title: "Fix the rail", last: "and the tests",
  ageHours: 3, state: "past", profile: "", ...over
})
const earlierList = (...rows) => Ask.pastsOf({ ok: true, sessions: rows })

test("earlier sessions: /api/sessions as the bar keeps them", () => {
  const list = plain(earlierList(
    earlier("abc"),
    earlier("def", { agent: "pi", cwd: "vps:/home/u/jev-fabric", title: "", last: "", state: "running", ageHours: 0 }),
    earlier("ghi", { state: "weird", ageHours: -2, profile: "tom" }),
    // Nothing reflexd could resume: no id, no agent, a cwd that is neither
    // here nor on a machine.
    earlier(""), earlier("x1", { agent: "" }), earlier("x2", { cwd: "relative/x" }), null, 7
  ))
  expect(list.map((p) => [p.id, p.agent, p.machine, p.state, p.age])).toEqual([
    ["abc", "claude", "", "past", 3],
    ["def", "pi", "vps", "running", 0],
    ["ghi", "claude", "", "past", 0]
  ])
  expect([list[1].spec, list[1].folder]).toEqual(["pi", "jev-fabric"])
  expect(list[2].spec).toBe("claude[tom]")
  expect(Ask.pastsOf({ ok: false })).toEqual([])
  expect(Ask.pastsOf(null)).toEqual([])
})

test("search over earlier sessions: live, then them, then folders; /resume alone", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const local = Ask.folders(folderList)
  const pasts = earlierList(
    earlier("abc", { title: "Rail e2e flakiness" }),
    earlier("def", { agent: "pi", title: "Herdr core restart", cwd: "/home/me/herdr" }),
    earlier("ghi", { title: "Streamvault audio", cwd: "/mnt/hdd2/projects/streamvault" })
  )
  // Match AskBar.qml: harness is always the default ("pi"), manual is only
  // true when a /harness token is active, so all agents appear by default.
  const o = { mode: "search", request: "reflex", sessions: s, pasts, folders: local, kind: "pi", harness: "pi", manual: false }
  // The live match first, then the earlier conversation, then the folder.
  expect(plain(Ask.rows(o, en)).map((r) => [r.id, r.header])).toEqual([
    ["s:t7", "Open a session"],
    ["r:abc", "Resume"],
    ["f:/mnt/hdd2/projects/reflex", "Start in a folder"],
    ["choose", "Other"]
  ])
  // /resume with nothing typed: the earlier sessions alone, one header.
  const only = plain(Ask.rows({ ...o, request: "", resumeOnly: true }, en))
  expect(only.map((r) => [r.id, r.header])).toEqual([["r:abc", "Resume"], ["r:def", ""], ["r:ghi", ""]])
  expect([only[0].kind, only[0].title, only[0].detail, only[0].label]).toEqual([
    "resume", "Rail e2e flakiness", "claude \u00b7 reflex \u00b7 3 h ago", "claude \u00b7 reflex"
  ])
  // Typed: a live session that matches comes first from then on, no folders.
  expect(plain(Ask.rows({ ...o, resumeOnly: true }, en)).map((r) => [r.id, r.header])).toEqual([
    ["s:t7", "Open a session"], ["r:abc", "Resume"]
  ])
  // How it was saved, and a machine that is down: said on the row.
  const states = plain(Ask.rows({ ...o, request: "", resumeOnly: true, machines: [{ name: "vps", state: "asleep" }],
    pasts: earlierList(
      earlier("run1", { state: "running" }),
      earlier("bg1", { state: "background" }),
      earlier("el1", { state: "elsewhere" }),
      earlier("do1", { cwd: "vps:/home/u/x" })
    ) }, en))
  expect(states.map((r) => r.detail)).toEqual([
    "claude \u00b7 reflex \u00b7 3 h ago \u00b7 running in the background",
    "claude \u00b7 reflex \u00b7 3 h ago \u00b7 background, stopped",
    "claude \u00b7 reflex \u00b7 3 h ago \u00b7 open elsewhere \u2014 forks",
    "claude \u00b7 x \u00b7 3 h ago \u00b7 vps is down \u2014 resuming starts it first"
  ])
  expect(states.map((r) => [r.mode, r.chip])).toEqual([["attach", ""], ["resume", ""], ["fork", ""], ["resume", "vps"]])
  // A @ machine and an explicit /harness token (manual: true, kind) scope
  // the earlier sessions; the default harness alone never hides other agents.
  expect(plain(Ask.rows({ ...o, request: "", resumeOnly: true, machine: "vps" }, en)).map((r) => r.id)).toEqual([])
  expect(plain(Ask.rows({ ...o, request: "", resumeOnly: true, manual: true, kind: "claude" }, en)).map((r) => r.id)).toEqual(["r:abc", "r:ghi"])
  expect(plain(Ask.rows({ ...o, request: "", resumeOnly: true, manual: true, kind: "pi" }, en)).map((r) => r.id)).toEqual(["r:def"])
  // Nothing matches, and nothing else comes up in a /resume search.
  expect(Ask.rows({ ...o, request: "zzz", resumeOnly: true }, en)).toEqual([])
})

// CommandBar-2.0 / CommandBar-2.1: TypeSafe's earlier conversations for a
// request, after the folders, and its pick on top of them.
test("a request: TypeSafe's earlier sessions come after the folders, its pick on top", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const pasts = earlierList(earlier("abc", { title: "Fix the rail" }))
  const ans = answer({
    decision: { decision: "go", action: { type: "resume", session: "abc", cwd: "/home/me/apps/reflex", kind: "claude" } },
    ranked: [
      { bp: 9800, action: { type: "resume", session: "abc", cwd: "/home/me/apps/reflex", kind: "claude" } },
      { bp: 9700, action: { type: "prompt", pane: "t7" } },
      { bp: 300, action: { type: "spawn", cwd: "/mnt/hdd2/projects/reflex" } },
      // A session the list no longer holds: still a row, on what it said
      // (daemon/src/route.ts puts label on the ranked entry and profile on action).
      { bp: 2400, label: "pi[work] \u00b7 gone", action: { type: "resume", session: "gone", cwd: "/home/me/gone", kind: "pi", profile: "work" } }
    ]
  })
  const o = { mode: "ask", request: words, sessions: s, pasts, folders: [], answer: ans, answerText: words, kind: "pi" }
  const pick = Ask.pickOf({ ...o, local: [], indexed: true, machine: "" })
  // A decided earlier conversation is the pick the row is there for.
  expect(pick).toBe("r:abc")
  const rows = plain(Ask.rows({ ...o, pick, unsure: false }, en))
  expect([rows[0].id, rows[0].header, rows[0].pick, rows[0].bp]).toEqual(["r:abc", "TypeSafe\u2019s pick", true, 9800])
  expect(rows.map((r) => r.id)).toEqual([
    "r:abc", "s:t7", "s:t9", "s:vps/t3", "s:t5", "s:t2", "f:/mnt/hdd2/projects/reflex", "r:gone", "choose"
  ])
  expect(rows.map((r) => r.header)).toEqual([
    "TypeSafe\u2019s pick", "Sessions", "", "", "", "", "Start in a folder", "Resume", "Other"
  ])
  const gone = rows.find((r) => r.id === "r:gone")
  expect([gone.title, gone.agent, gone.profile, gone.cwd, gone.bp, gone.label]).toEqual([
    "pi[work] \u00b7 gone", "pi", "work", "/home/me/gone", 2400, "pi[work] \u00b7 gone"
  ])
  // Not sure: an earlier conversation is never the guess on Enter.
  const weak = answer({ decision: { decision: "choose" } })
  expect(Ask.pickOf({ ...o, answer: weak, indexed: true, local: [], machine: "" })).toBe("s:t7")
})

// Sessions-1.2 / SessionArchive-1.2: Enter brings it back — attach, fork or
// resume by how it was saved — and ctrl+enter in a lookup forks it.
test("Enter on an earlier session: resume, fork or attach by how it was saved", () => {
  const row = (over = {}) => ({
    id: "r:abc", kind: "resume", session: "abc", agent: "claude", cwd: "/home/me/apps/reflex",
    profile: "", past: "past", mode: "resume", label: "claude \u00b7 reflex", ...over
  })
  const base = { phase: "typing", mode: "search", request: "", selected: row(), userPicked: false, thinking: false, wants: false, answerText: "", kind: "pi" }
  const plan = (over) => plain(Ask.enterPlan({ ...base, ...over }))
  // A lookup: bring it back, and open its terminal once its pane is there.
  expect(plan({})).toEqual({
    act: "resume", session: "abc", cwd: "/home/me/apps/reflex", profile: "", agent: "claude", past: "past",
    mode: "resume", text: "", open: true, label: "claude \u00b7 reflex"
  })
  expect(plan({ selected: row({ mode: "attach", past: "running" }) })).toMatchObject({ mode: "attach", past: "running" })
  expect(plan({ selected: row({ mode: "fork", past: "elsewhere" }) })).toMatchObject({ mode: "fork", past: "elsewhere" })
  // A stopped claude --bg session carries past: "background" in both search
  // and ask plans so AskBar.qml hands background: true to Service.resume().
  expect(plan({ selected: row({ mode: "resume", past: "background" }) })).toMatchObject({ act: "resume", mode: "resume", past: "background", open: true })
  expect(plan({ mode: "ask", request: words, userPicked: true, selected: row({ mode: "resume", past: "background" }) })).toMatchObject({
    act: "resume", mode: "resume", past: "background", text: words, open: false
  })
  // ctrl+enter in a lookup: a fork, not the session itself (forkSelected).
  expect(plan({ fork: true })).toMatchObject({ act: "resume", mode: "fork", open: true, text: "" })
  // From a request: bring it back and send the words there.
  expect(plan({ mode: "ask", request: words, userPicked: true })).toMatchObject({ act: "resume", text: words, open: false, mode: "resume", past: "past" })
  // reflexd down: nothing goes.
  expect(plan({ offline: true })).toEqual({ act: "offline" })
  // The footer's right side says how it comes back.
  expect(Ask.enterLabel("search", row(), en, "pi", false)).toBe("Resume")
  expect(Ask.enterLabel("ask", row(), en, "pi", false)).toBe("Resume and send")
  expect(Ask.enterLabel("search", row({ mode: "fork" }), en, "pi", false)).toBe("Fork")
  expect(Ask.enterLabel("ask", row({ mode: "attach" }), en, "pi", false)).toBe("Attach and send")
  // In search mode (including /resume with nothing typed), a selected resume
  // row advertises ctrl+enter "fork instead" (CommandBar.swift:1703).
  expect(plain(Ask.footer({ mode: "search", text: "reflex", count: 1, selected: row() }, en)).hints).toContainEqual({
    key: "ctrl+enter", what: "fork instead"
  })
  expect(plain(Ask.footer({ mode: "search", text: "", count: 2, selected: row(), lastToken: "/resume" }, en)).hints).toContainEqual({
    key: "ctrl+enter", what: "fork instead"
  })
  expect(plain(Ask.footer({ mode: "ask", text: words, count: 1, selected: row() }, en)).hints).not.toContainEqual({
    key: "ctrl+enter", what: "fork instead"
  })
})

// CommandBar-1.2 / CommandBar-3.2: /resume is a token, and the field asks for
// an earlier session while it is set.
test("/resume: a token that searches earlier sessions, and nothing else", () => {
  const k = { machine: "", harness: "", newFolder: false, resume: true }
  expect(Ask.modeOf("", k)).toBe("search")
  expect(Ask.modeOf("fix the rail", k)).toBe("search")
  expect(Ask.placeholder(k, en, 0)).toBe("Find an earlier session\u2026")
  expect(Ask.lastToken(k)).toBe("/resume")
  // Typing "/resume " makes the token, as choosing the command does.
  expect(plain(Ask.tokenOf("/resume ", { tokens: { machine: "", harness: "", newFolder: false }, harnesses: ["pi"], harness: "pi" })))
    .toEqual({ tokens: k, rest: "" })
  // Backspace takes it off first, then /new, then the harness, then @vps.
  expect(plain(Ask.dropToken({ resume: true, newFolder: true, harness: "claude", machine: "vps" })))
    .toEqual({ machine: "vps", harness: "claude", newFolder: true, resume: false })
  // Its x takes just that one off.
  expect(plain(Ask.removeToken({ machine: "vps", resume: true }, "resume")))
    .toEqual({ machine: "vps", harness: "", newFolder: false, resume: false })
  // Something to come back to: a lookup is only kept for 90 s.
  expect(Ask.keepOnOpen({ text: "", tokens: k, images: [], leftAt: 0, now: 0 })).toBe(false)
  expect(Ask.keepOnOpen({ text: "", tokens: k, images: [], leftAt: 10, now: 20 })).toBe(true)
  // A harness token with /resume still searches.
  expect(Ask.modeOf("", { harness: "claude", resume: true })).toBe("search")
})

// Client-1.3 / Sessions-1.4: the pieces the QML must keep wired — the list
// read, the resume posted with its session and how, and a stopped
// `claude --bg` restarted before it is attached.
test("the bar's /resume is wired end to end: the list, the call, the restart", () => {
  const bar = fs.readFileSync(new URL("../AskBar.qml", import.meta.url), "utf8")
  const service = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
  expect(service).toMatch(/getJson\("\/api\/sessions", function \(status, v\) \{[\s\S]{0,200}?Ask\.pastsOf\(v\)/)
  expect(service).toMatch(/Timer \{\n\s*id: pastsPoll\n\s*interval: 30000[\s\S]{0,160}?root\.refreshPasts\(\)/)
  expect(bar).toMatch(/if \(service\) service\.refreshPasts\(\)/)
  expect(bar).toMatch(/pasts: service \? service\.pasts : \[\]/)
  expect(bar).toMatch(/resumeOnly: tokResume/)
  // CommandBar-1.2 / SessionArchive-1.1: the earlier sessions' search is scoped
  // by a /harness token (manual, with kind as that token's spec), never by the
  // default harness alone, so every agent's past sessions stay findable.
  expect(bar).toMatch(/harness: service \? service\.harness : "pi", manual: tokHarness !== "",/)
  expect(service).toMatch(/post\("\/api\/resume", body, function \(status, v\) \{[\s\S]{0,200}?watchResume\(/)
  expect(service).toMatch(/respawnProc\.command = \[root\.claudeBgBin, "--respawn", id\]/)
  expect(bar).toMatch(/service\.resume\(\{[\s\S]{0,240}?background: plan\.past === "background"/)
  // The memory of where this resume went is the row and the words, as a send's
  // is: nothing else on a plan is remembered.
  expect(bar).toMatch(/remember\("r:" \+ plan\.session, plan\.text\)/)
  expect(bar).toMatch(/if \(name === "ctrl\+enter"\) return mode === "search" \? submit\(true, true\) : submit\(true\)/)
  // The command list carries it, and the tokens row draws it.
  expect(bar).toMatch(/"ask\.placeholderResume"/)
  expect(bar).toMatch(/if \(root\.tokResume\) out\.push\(\{ text: "\/resume"/)
})

// RoutingPane / Onboarding-4.4: dryRoute() must never fall through to a send,
// must clear stale warnings/banners/timers, and must keep meta visible in the footer.
test("AskBar.qml dry-run state machine and footer layout invariants", () => {
  const bar = fs.readFileSync(new URL("../AskBar.qml", import.meta.url), "utf8")
  const dryStart = bar.indexOf("function dryRoute()")
  const landStart = bar.indexOf("function land(")
  expect(dryStart).toBeGreaterThan(-1)
  expect(landStart).toBeGreaterThan(dryStart)
  const dryFn = bar.slice(dryStart, landStart)
  const clearEnd = dryFn.indexOf("if (!service || offline)")
  expect(clearEnd).toBeGreaterThan(-1)
  const dryPrelude = dryFn.slice(0, clearEnd)
  expect(dryPrelude).toContain("sendWhenReady = false")
  expect(dryPrelude).toContain('problem = ""')
  expect(dryPrelude).toContain("disarm()")
  expect(dryPrelude).toContain('imageProblem = ""')
  expect(dryPrelude).toContain("restoredNow = false")
  expect(dryPrelude).toMatch(/if \(phase === "failed"\) \{[^}]*phase = "typing"[^}]*failure = ""[^}]*\}/)
  // dryRoute() must never fall through to a send or session mutation.
  expect(dryFn).not.toMatch(/\b(submit|withImages|runPlan|sendTo|startIn|resumeTo|startCopy)\s*\(/)
  expect(dryFn).not.toMatch(/\bservice\.(send|sendPrompt|spawn|startIn|resume|open|closeAgent|post)\s*\(/)
  // catchUp() runs before checking !fresh, and both /new and !fresh stop askPause
  // inside their own branch (the !fresh branch right before askNow()).
  expect(dryFn).toMatch(/catchUp\(\)[\s\S]+if \(!fresh\)/)
  expect(dryFn).toMatch(/if \(tokNew && !tokMachine\) \{[^}]*askPause\.stop\(\)[^}]*dryData = dryResult\(\)/)
  expect(dryFn).toMatch(/if \(!fresh\) \{[^}]*askPause\.stop\(\)[^}]*askNow\(\)/)
  expect(bar).toMatch(/function applyTokens\([\s\S]{0,300}dryData = null\s+dryWhenReady = false/)
  expect(bar).toMatch(/function schedule\([\s\S]{0,250}dryData = null\s+dryWhenReady = false/)
  expect(bar).toMatch(/function stopAll\([\s\S]{0,300}sendWhenReady = false\s+dryWhenReady = false/)
  expect(bar).toMatch(/function sendTo\([\s\S]{0,200}sendWhenReady = false\s+dryWhenReady = false/)
  expect(bar).toMatch(/function startIn\([\s\S]{0,300}sendWhenReady = false\s+dryWhenReady = false/)
  expect(bar).toMatch(/function resumeTo\([\s\S]{0,200}sendWhenReady = false\s+dryWhenReady = false/)
  expect(bar).toContain("readonly property real statusMax: Math.max(0, width - (metaText.visible ? metaText.implicitWidth + spacing : 0))")
  for (const key of ["ask.dryHead", "ask.dryNoRank", "ask.dryMeta"]) expect(bar).toContain(`"${key}"`)
})

// Board 18.1: profiles in the Ask bar (Profiles-1.1, 1.6, remote-bare, wording, token-cut, footer-token, scroll).
test("Profiles-1.1 & 1.6: signed-in filter, harness order, and Onboarding fallback order", () => {
  const loginsJson = JSON.stringify({
    logins: {
      rows: [
        { profile: "claude[work]", login: "usable", error: null },
        { profile: "claude[tom]", login: "placeholder", error: null },
        { profile: "codex[team]", login: "none", error: null },
        { profile: "codex[bad]", login: "unreadable", error: null },
        { profile: "agy[err]", login: "usable", error: "keychain locked" },
        { profile: "agy[mono]", login: "", error: null }
      ]
    }
  })
  const loginRows = Ask.profileLogins(loginsJson)
  expect(loginRows.length).toBe(6)
  expect(Ask.profileLogins("not json")).toEqual([])
  expect(Ask.profileLogins(null)).toEqual([])

  const raw = ["claude[work]", "claude[tom]", "codex[team]", "codex[bad]", "agy[err]", "agy[mono]", "pi", "pi-fabric", "opencode"]
  const kept = Ask.startable(raw, loginRows)
  expect(kept).toEqual(["claude[work]", "claude[tom]", "agy[mono]", "pi", "pi-fabric", "opencode"])
  const cmds = plain(Ask.rows({ mode: "commands", request: "/", harnesses: kept, harness: "pi" }, en))
  expect(cmds.map((r) => r.id)).toEqual(["c:/resume", "c:/pi", "c:/claude[work]", "c:/claude[tom]", "c:/agy[mono]", "c:/pi-fabric", "c:/opencode", "c:/new", "c:/folder"])

  // No profiles at all: Onboarding order puts agy last, unknown kinds after, stable.
  const rHarnesses = ["claude", "codex", "agy", "pi", "pi-fabric", "opencode", "amp", "grok"]
  expect(Ask.kindsOf({ harness: "pi", choices: rHarnesses })).toEqual(["claude", "codex", "pi", "pi-fabric", "grok", "opencode", "amp", "agy"])
  expect(Ask.kindsOf({ harness: "pi", choices: ["custom1", "agy", "custom2", "claude"] })).toEqual(["claude", "pi", "agy", "custom1", "custom2"])
  // With any profile present, config order is preserved.
  expect(Ask.kindsOf({ harness: "pi", choices: ["claude[tom]", "agy", "pi"] })).toEqual(["claude[tom]", "agy", "pi"])
})

test("Profiles-remote-bare: @vps lists bare harnesses only and accepts typed /harness[profile]", () => {
  // A profile this desktop has and the vps may not, and the bare kinds the vps
  // decides on are still listed: its own profiles and sign-ins are what count
  // there (CommandBar.swift:75 uses all 8 kinds).
  const hs = ["claude[work]", "claude[tom]", "agy[mono]", "pi", "pi-fabric"]
  const cmds = plain(Ask.rows({ mode: "commands", request: "/", harnesses: hs, harness: "claude[tom]", machine: "vps" }, en))
  expect(cmds.map((r) => r.id)).toEqual(["c:/resume", "c:/claude", "c:/codex", "c:/agy", "c:/pi", "c:/pi-fabric", "c:/opencode", "c:/amp", "c:/grok"])
  expect(cmds[1].detail).toBe("Start new sessions with claude (your default)")
  expect(cmds[2].detail).toBe("Start new sessions with codex instead of claude")
  // A kind this desktop knows and the Mac's list does not goes after them.
  const extra = plain(Ask.rows({ mode: "commands", request: "/", harnesses: ["hermes"], harness: "pi", machine: "vps" }, en))
  expect(extra.map((r) => r.id).slice(-2)).toEqual(["c:/grok", "c:/hermes"])

  // @here keeps local profiles and /new.
  const localCmds = plain(Ask.rows({ mode: "commands", request: "/", harnesses: hs, harness: "claude[tom]", machine: "." }, en))
  expect(localCmds.map((r) => r.id)).toContain("c:/claude[tom]")

  const oRemote = { tokens: tok({ machine: "vps" }), harnesses: ["claude[work]", "pi"], harness: "claude[tom]", machines }
  expect(plain(Ask.tokenOf("/claude[tom] ", oRemote))).toEqual({ tokens: tok({ machine: "vps", harness: "claude[tom]" }), rest: "" })
  expect(plain(Ask.tokenOf("/agy[mono] ", oRemote))).toEqual({ tokens: tok({ machine: "vps", harness: "agy[mono]" }), rest: "" })
  expect(plain(Ask.tokenOf("/CLAUDE[Tom] ", oRemote))).toEqual({ tokens: tok({ machine: "vps", harness: "claude[Tom]" }), rest: "" })
  // A bare kind is a token under a machine: that is the only way to pick one
  // there, since the list is bare (CommandBar.swift:432).
  expect(plain(Ask.tokenOf("/codex ", oRemote))).toEqual({ tokens: tok({ machine: "vps", harness: "codex" }), rest: "" })
  expect(plain(Ask.tokenOf("/GROK ", oRemote))).toEqual({ tokens: tok({ machine: "vps", harness: "grok" }), rest: "" })
  expect(Ask.tokenOf("/nope ", oRemote)).toBe(null)
  expect(Ask.tokenOf("/nope[tom] ", oRemote)).toBe(null)
  expect(Ask.tokenOf("/claude[] ", oRemote)).toBe(null)
  // A profile name reflex.sh would refuse is no token here either.
  expect(Ask.tokenOf("/claude[$x] ", oRemote)).toBe(null)
  expect(Ask.tokenOf("/claude[../a] ", oRemote)).toBe(null)
  // Locally without @machine, unlisted profiles are not turned into tokens.
  expect(Ask.tokenOf("/agy[mono] ", { tokens: tok(), harnesses: ["claude[work]", "pi"], harness: "pi", machines })).toBe(null)
})

// The blocking half of this package's review: codex[team] is signed out here,
// so it is not in the local list, and /codex must still show and work on vps.
test("Profiles-remote-bare: a kind signed out here still lists and types on vps", () => {
  const rows = Ask.profileLogins(JSON.stringify({ logins: { rows: [
    { profile: "claude[work]", login: "usable", error: null },
    { profile: "codex[team]", login: "none", error: null },
    { profile: "pi", login: "usable", error: null }
  ] } }))
  const local = Ask.startable(["claude[work]", "codex[team]", "pi", "pi-fabric", "opencode"], rows, ["claude", "codex", "pi", "pi-fabric", "opencode"])
  expect(local).toEqual(["claude[work]", "pi", "pi-fabric", "opencode"])
  const cmds = plain(Ask.rows({ mode: "commands", request: "/", harnesses: local, harness: "pi", machine: "vps" }, en))
  expect(cmds.map((r) => r.id)).toEqual(["c:/resume", "c:/pi", "c:/claude", "c:/codex", "c:/agy", "c:/pi-fabric", "c:/opencode", "c:/amp", "c:/grok"])
  const o = { tokens: tok({ machine: "vps" }), harnesses: local, harness: "pi", machines }
  expect(plain(Ask.tokenOf("/codex ", o))).toEqual({ tokens: tok({ machine: "vps", harness: "codex" }), rest: "" })
  expect(plain(Ask.tokenOf("/codex[team] ", o))).toEqual({ tokens: tok({ machine: "vps", harness: "codex[team]" }), rest: "" })
  // Typing narrows to it too.
  expect(plain(Ask.rows({ mode: "commands", request: "/code", harnesses: local, harness: "pi", machine: "vps" }, en)).map((r) => r.id)).toEqual(["c:/codex"])
})

// Profiles.swift:61-62: drop the signed-out profiles, and with no profile left
// fall back to the bare kinds on PATH in Onboarding's order.
test("Profiles-1.1 fallback: every profile signed out leaves the bare kinds on PATH", () => {
  const rows = Ask.profileLogins(JSON.stringify({ logins: { rows: [
    { profile: "claude[tom]", login: "none", error: null },
    { profile: "codex[team]", login: "unreadable", error: null }
  ] } }))
  const specs = ["claude[tom]", "codex[team]", "pi", "pi-fabric", "opencode"]
  // Without the PATH kinds it falls back to the kinds it was given, bare.
  expect(Ask.startable(specs, rows)).toEqual(["claude", "codex", "pi", "pi-fabric", "opencode"])
  // With the PATH kinds to hand, only those that are really on PATH come back,
  // and agy, on PATH but missing from the specs, is last.
  const pathKinds = ["agy", "claude", "codex", "pi", "pi-fabric", "opencode"]
  expect(Ask.startable(specs, rows, pathKinds)).toEqual(["claude", "codex", "pi", "pi-fabric", "opencode", "agy"])
  expect(Ask.startable(specs, rows, ["pi", "opencode"])).toEqual(["pi", "opencode"])
  expect(plain(Ask.rows({ mode: "commands", request: "/", harnesses: Ask.startable(specs, rows, pathKinds), harness: "pi" }, en)).map((r) => r.id))
    .toEqual(["c:/resume", "c:/pi", "c:/claude", "c:/codex", "c:/pi-fabric", "c:/opencode", "c:/agy", "c:/new", "c:/folder"])
  // A signed-in profile keeps the list as it was, and bare-only input is untouched.
  expect(Ask.startable(["claude[tom]", "pi"], [], pathKinds)).toEqual(["claude[tom]", "pi"])
  expect(Ask.startable(["pi", "pi-fabric"], rows, [])).toEqual(["pi", "pi-fabric"])
  // The check asks for every known kind bare, so it can answer for claude.
  expect(Ask.probeKinds(["claude[tom]", "pi"])).toEqual(["claude", "pi", "codex", "agy", "pi-fabric", "opencode", "amp", "grok"])
  // Partial sign-out: a bare-allowed harness (pi) whose profile(s) were all
  // dropped comes back bare in HARNESS_ORDER when on PATH, while a signed-in
  // profile (claude[work]) stays.
  const partialRows = Ask.profileLogins(JSON.stringify({ logins: { rows: [
    { profile: "claude[work]", login: "usable", error: null },
    { profile: "pi[work]", login: "none", error: null }
  ] } }))
  expect(Ask.startable(["claude[work]", "pi[work]", "opencode"], partialRows, ["claude", "pi", "opencode"]))
    .toEqual(["claude[work]", "pi", "opencode"])
  expect(Ask.startable(["claude[work]", "pi[work]", "opencode"], partialRows, ["claude", "opencode"]))
    .toEqual(["claude[work]", "opencode"])
  expect(Ask.startable(["claude[work]", "pi[work]"], partialRows))
    .toEqual(["claude[work]", "pi"])
})

test("Profiles-wording, token-cut, footer-token, and QML wiring (Board 18.1)", () => {
  const cmds = plain(Ask.rows({ mode: "commands", request: "/", harnesses: ["pi", "claude[tom]", "codex"], harness: "pi" }, en))
  expect(cmds.find((r) => r.id === "c:/pi").detail).toBe("Start new sessions with pi (your default)")
  expect(cmds.find((r) => r.id === "c:/claude[tom]").detail).toBe("Start new sessions with claude, signed in as tom")
  expect(cmds.find((r) => r.id === "c:/codex").detail).toBe("Start new sessions with codex instead of pi")

  expect(Ask.placeholder(tok({ harness: "claude[tom]" }), en)).toBe("Ask tom\u2019s claude sessions, or start a new one\u2026")
  expect(Ask.placeholder(tok({ harness: "claude" }), en)).toBe("Ask a new claude session, or your agents\u2026")

  const s = Ask.sessions(state, ord, [], "/home/me")
  const tomRow = plain(Ask.rows({ mode: "ask", request: "add retries", sessions: s, folders: [] }, en)).find((r) => r.id === "s:t9")
  const piRow = plain(Ask.rows({ mode: "ask", request: "add retries", sessions: s, folders: [] }, en)).find((r) => r.id === "s:t7")
  expect(Ask.enterLabel("ask", tomRow, en, "pi", false)).toBe("Send to claude[tom]")
  expect(Ask.enterLabel("ask", piRow, en, "pi", false)).toBe("Send to pi")

  // tokenLabel cuts a profile to 15 chars plus an ellipsis, 16 in all, as the
  // board draws it (boards-spec-18.md:203).
  expect(Ask.tokenLabel("claude")).toBe("claude")
  expect(Ask.tokenLabel("claude[tom]")).toBe("claude[tom]")
  expect(Ask.tokenLabel("claude[" + "a".repeat(16) + "]")).toBe("claude[" + "a".repeat(16) + "]")
  expect(Ask.tokenLabel("claude[" + "a".repeat(17) + "]")).toBe("claude[" + "a".repeat(15) + "\u2026]")
  expect(Ask.tokenLabel("claude[a-very-long-profile-name]")).toBe("claude[a-very-long-pro\u2026]")
  expect(Ask.tokenLabel(null)).toBe("")

  // Footer with a harness token and no words (Board 18.1 state 2).
  expect(plain(Ask.footer({ mode: "ask", text: "", count: 2, selected: tomRow, lastToken: "/claude[tom]" }, en)).hints).toEqual([
    { key: "\u2191\u2193", what: "choose" },
    { key: "ctrl+enter", what: "send & open" },
    { key: "backspace", what: "drop /claude[tom]" }
  ])
  expect(plain(Ask.footer({ mode: "ask", text: "", count: 2, selected: piRow, lastToken: "/claude" }, en)).hints).toEqual([
    { key: "\u2191\u2193", what: "choose" },
    { key: "ctrl+enter", what: "send & open" },
    { key: "backspace", what: "drop /claude" }
  ])
  expect(plain(Ask.footer({ mode: "ask", text: "", count: 2, selected: tomRow, lastToken: "/claude[a-very-long-profile-name]" }, en)).hints).toEqual([
    { key: "\u2191\u2193", what: "choose" },
    { key: "ctrl+enter", what: "send & open" },
    { key: "backspace", what: "drop /claude[a-very-long-pro\u2026]" }
  ])

  const service = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
  expect(service).toContain('path: root.dataDir + "/web/profiles.json"')
  expect(service).toContain("root.profileLogins = Ask.profileLogins(text())")
  expect(service).toContain("function applyHarnesses()")
  expect(service).toContain("var next = Ask.startable(root.pathHarnesses, root.profileLogins, root.pathKinds)")
  expect(service).toContain("if (JSON.stringify(next) !== JSON.stringify(root.harnesses)) root.harnesses = next")
  expect(service).toContain("root.applyHarnesses()")
  expect(service).toContain("root.pathHarnesses = Ask.onPath(pathProbe.kinds, this.text)")
  // The check is asked for every known kind bare too, so the no-profile
  // fallback can answer for claude (Profiles.swift:62).
  expect(service).toContain("root.pathKinds = Ask.onPath(pathProbe.probeKinds, this.text)")
  expect(service).toContain("pathProbe.command = Ask.pathCheck(probe)")
  expect(service).toContain("var probe = Ask.probeKinds(kinds)")
  // checkedKinds keys on raw kinds (with profiles), not stripped probe, so
  // adding/removing a profile for an existing harness still re-probes.
  expect(service).toContain("if (JSON.stringify(kinds) === root.checkedKinds || pathProbe.running) return")
  expect(service).toContain("root.checkedKinds = JSON.stringify(kinds)")
  // The 30 s machine-only read returns before profilesFile.reload().
  expect(service).toMatch(/if \(machinesOnly === true\) return\s+profilesFile\.reload\(\)/)
  // The logins file is watched, so a sign-in lands without a reload elsewhere.
  expect(service).toMatch(/id: profilesFile[\s\S]{0,200}watchChanges: true[\s\S]{0,900}onFileChanged: reload\(\)/)

  const bar = fs.readFileSync(new URL("../AskBar.qml", import.meta.url), "utf8")
  expect(bar).toContain('"ask.cmdProfile"')
  expect(bar).toContain('"ask.placeholderProfile"')
  expect(bar).toContain('Ask.tokenLabel(root.tokHarness)')
  expect(bar).toContain("id: scrollThumb")
  expect(bar).toContain("list.visibleArea.yPosition")
  expect(bar).toContain("list.visibleArea.heightRatio")
  expect(bar).toContain("visible: list.visible && list.interactive")
  expect(bar).toContain("height: 40")
  expect(bar).toContain("width: 2")
  expect(bar).toContain("root.fade(root.foreground, 0.3)")
  // The thumb is in the list, not under it: its place comes from where the
  // list has scrolled, and it never leaves the list's own box.
  expect(bar).toContain("readonly property real range: 1 - list.visibleArea.heightRatio")
  expect(bar).toContain("x: list.x + list.width - width - 2")
  expect(bar).toContain("y: list.y + list.topMargin + progress * Math.max(0, list.height - list.topMargin - list.bottomMargin - height)")
})

// H-ask-remember (Board 18.2): default machine hint/away, "@" reading spinner
// & timeout, restoreTokens dropping stale tokens, and away machine rows.
test("ask bar remembers: default hint, away warning, machine reading spinner, and restoreTokens", () => {
  const ms = [
    { name: "vps", state: "connected" },
    { name: "t7", state: "disconnected" },
    { name: "t70", state: "connected" },
    { name: "asleep", state: "asleep" }
  ]
  const vpsFolder = { id: "f:vps:/root/app", kind: "folder", path: "vps:/root/app", title: "app", label: "pi in app on vps" }
  const t7Folder = { id: "f:t7:/srv/backups", kind: "folder", path: "t7:/srv/backups", title: "backups", label: "pi in backups on t7" }
  const t7New = { id: "new", kind: "newFolder", name: "backups", title: "New folder \u201cbackups\u201d" }
  const t7Session = { id: "s:t7/p1", kind: "session", pane: "t7/p1", agent: "pi", title: "Logs", label: "pi \u00b7 logs on t7" }
  const vpsRow = { id: "c:@vps", kind: "command", title: "@vps", apply: { machine: "vps" } }

  // 1.6-away: machineAway checks connected vs away states, ignores local / unknown.
  expect(Ask.machineAway(ms, "vps")).toBe(false)
  expect(Ask.machineAway(ms, "t7")).toBe(true)
  expect(Ask.machineAway(ms, "asleep")).toBe(true)
  expect(Ask.machineAway(ms, "gone")).toBe(false)
  expect(Ask.machineAway(ms, "")).toBe(false)
  expect(Ask.machineAway(ms, ".")).toBe(false)
  expect(Ask.machineAway(null, "t7")).toBe(false)

  // State 1: opens on default machine @vps (connected) -> default hint, no "/ commands".
  const defFoot = plain(Ask.footer({
    mode: "search", text: "", count: 2, selected: vpsFolder,
    lastToken: "@vps", defaultMachine: "vps"
  }, en))
  expect(defFoot.tone).toBe("plain")
  expect(defFoot.hints).toEqual([
    { key: "enter", what: "open" },
    { key: "backspace", what: "drop @vps" },
    { key: "", what: "vps is your default" }
  ])
  // Non-default machine token still keeps "/ commands".
  expect(plain(Ask.footer({
    mode: "search", text: "", count: 2, selected: vpsFolder,
    lastToken: "@t70", defaultMachine: "vps"
  }, en)).hints).toEqual([
    { key: "enter", what: "open" },
    { key: "backspace", what: "drop @t70" },
    { key: "/", what: "commands" }
  ])
  // State 5: after reboot / Esc, ctrl+z brings back draft even when seeded on default @vps.
  expect(plain(Ask.footer({
    mode: "search", text: "", count: 2, selected: vpsFolder,
    lastToken: "@vps", defaultMachine: "vps", lost: "\u201cfix flaky test\u201d"
  }, en)).hints).toEqual([
    { key: "ctrl+z", what: "bring back \u201cfix flaky test\u201d" },
    { key: "/", what: "commands" }
  ])

  // State 2: away machine -> amber footer, folder enter cleared, live session enter kept.
  const awayFolderFoot = plain(Ask.footer({
    phase: "typing", mode: "ask", text: "deploy", count: 2, selected: t7Folder,
    lastToken: "@t7", defaultMachine: "t7", away: "t7", kind: "pi"
  }, en))
  expect(awayFolderFoot.tone).toBe("urgent")
  expect(awayFolderFoot.icon).toBe("warn")
  expect(awayFolderFoot.status).toBe("t7 is away, so nothing can start there \u00b7 backspace to use this desktop")
  expect(awayFolderFoot.enter).toBe("")
  const awaySessFoot = plain(Ask.footer({
    phase: "typing", mode: "ask", text: "deploy", count: 2, selected: t7Session,
    lastToken: "@t7", defaultMachine: "t7", away: "t7", kind: "pi"
  }, en))
  expect(awaySessFoot.tone).toBe("urgent")
  expect(awaySessFoot.enter).toBe("Send to pi")
  // Typing "@" (machines mode) takes precedence over away warning.
  expect(plain(Ask.footer({
    phase: "typing", mode: "machines", text: "@", count: 2, selected: vpsRow,
    machinesReading: true, away: "t7"
  }, en))).toMatchObject({ tone: "plain", icon: "spinner", status: "Asking hc for your machines\u2026", enter: "Use @vps" })

  // enterPlan returns { act: "away" } for folder/newFolder when away, allows live session.
  expect(plain(Ask.enterPlan({ phase: "typing", mode: "search", request: "", selected: t7Folder, away: true }))).toEqual({ act: "away" })
  expect(plain(Ask.enterPlan({ phase: "typing", mode: "ask", request: "deploy logs now", selected: t7Folder, userPicked: true, away: true }))).toEqual({ act: "away" })
  expect(plain(Ask.enterPlan({ phase: "typing", mode: "ask", request: "make backups", selected: t7New, userPicked: true, away: true }))).toEqual({ act: "away" })
  expect(plain(Ask.enterPlan({ phase: "typing", mode: "search", request: "", selected: t7Session, away: true }))).toEqual({ act: "open", pane: "t7/p1" })
  expect(plain(Ask.enterPlan({ phase: "typing", mode: "machines", request: "@", selected: vpsRow, away: true }))).toEqual({ act: "apply", apply: { machine: "vps" } })

  // State 3-4: machine rows, away dimming + folder dimming, and selection stability.
  const folderList = Ask.folders({ ok: true, folders: [{ path: "t7:/srv/backups", short: "t7:/srv/backups", desc: "" }, { path: "vps:/root/app", short: "vps:/root/app", desc: "" }] })
  const searchedFolders = plain(Ask.rows({ mode: "search", request: "a", sessions: [], folders: folderList, machines: ms, kind: "pi" }, en))
  expect(searchedFolders.find((r) => r.path === "t7:/srv/backups").dim).toBe(true)
  expect(searchedFolders.find((r) => r.path === "vps:/root/app").dim).toBe(false)
  expect(plain(Ask.settle({ selection: "c:@vps", userPicked: false, ids: ["c:@t9", "c:@vps", "c:@t7"], mode: "machines", text: "@" }))).toEqual({ selection: "c:@vps", userPicked: false })
  expect(plain(Ask.settle({ selection: "c:@gone", userPicked: false, ids: ["c:@t9", "c:@vps"], mode: "machines", text: "@" }))).toEqual({ selection: "c:@t9", userPicked: false })

  // 1.9-restore-fit: restoreTokens drops gone machine (never prefix-matches t7 -> t70) or gone profile.
  const harnesses = ["pi", "claude[work]", "claude[tom]"]
  expect(plain(Ask.restoreTokens({ machine: "vps", harness: "claude[tom]", newFolder: false }, ms, harnesses))).toEqual({ machine: "vps", harness: "claude[tom]", newFolder: false, resume: false })
  expect(plain(Ask.restoreTokens({ machine: "t7", harness: "claude[gone]", newFolder: false }, ms, harnesses))).toEqual({ machine: "t7", harness: "", newFolder: false, resume: false })
  expect(plain(Ask.restoreTokens({ machine: "t", harness: "claude[gone]", newFolder: true }, ms, harnesses))).toEqual({ machine: "", harness: "", newFolder: true, resume: false })
  expect(plain(Ask.restoreTokens({ machine: "gone", harness: "claude", newFolder: true }, ms, harnesses))).toEqual({ machine: "", harness: "claude", newFolder: true, resume: false })
  expect(plain(Ask.restoreTokens({ machine: ".", harness: "claude[work]", newFolder: true }, ms, harnesses))).toEqual({ machine: ".", harness: "claude[work]", newFolder: false, resume: false })
  expect(plain(Ask.restoreTokens(null, ms, harnesses))).toEqual({ machine: "", harness: "", newFolder: false, resume: false })

  // QML wiring assertions in Service.qml and AskBar.qml.
  const service = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
  expect(service).toContain("property bool machinesReading: false")
  expect(service).toContain("property int machinesReq: 0")
  expect(service).toMatch(/id: machinesTimeout[\s\S]{0,120}?interval: 3000[\s\S]{0,120}?root\.machinesReq\+\+/)
  expect(service).toContain("function finishMachines(req)")

  const bar = fs.readFileSync(new URL("../AskBar.qml", import.meta.url), "utf8")
  for (const k of ["ask.away", "ask.defaultHint", "ask.defaultAway", "ask.machinesReading"]) {
    expect(bar).toContain(`"${k}"`)
  }
  expect(bar).toContain("readonly property bool machineAway:")
  expect(bar).toContain("Ask.restoreTokens(d, service.machineList, service.harnesses)")
  expect(bar).toContain('if (plan.act === "away")')
  expect(bar).toContain("id: footerSpinner")
  expect(bar).toContain("add: Transition")
  expect(bar).toContain("duration: Style.duration(160)")
  expect(bar).toContain("opacity: modelData.dim ? 0.5 : 1")
  expect(bar).toContain("opacity: entry.modelData.dim ? 0.5 : 1")
})

// Board 18.3-18.4: /folder, portal chooser titles + Start here, Added to your projects, problem wording, choose row.
test("H-ask-folder: /folder command, folderTitle, search choose row, and QML wiring", () => {
  const cmds = plain(Ask.rows({ mode: "commands", request: "/fo", harnesses, harness: "pi" }, en))
  expect(cmds.map((r) => [r.id, r.detail])).toEqual([["c:/folder", "Choose any folder to start in"]])
  expect(plain(Ask.enterPlan({ phase: "typing", mode: "commands", request: "/fo", selected: cmds[0] })))
    .toEqual({ act: "apply", apply: { folder: true } })
  // Omitted under any machine token (@vps, @here), matching /new.
  expect(Ask.rows({ mode: "commands", request: "/fo", harnesses, harness: "pi", machine: "vps" }, en)).toEqual([])
  expect(Ask.rows({ mode: "commands", request: "/fo", harnesses, harness: "pi", machine: "." }, en)).toEqual([])

  const o = { tokens: tok({ harness: "claude[tom]" }), harnesses, harness: "pi", machines }
  expect(plain(Ask.tokenOf("/folder ", o))).toEqual({ tokens: tok({ harness: "claude[tom]" }), rest: "", choose: true })
  expect(Ask.tokenOf("/folder ", { ...o, tokens: tok({ machine: "vps" }) })).toBe(null)

  expect(Ask.folderTitle("check logs", "pi", en)).toBe("Start this request in a folder")
  expect(Ask.folderTitle("", "pi", en)).toBe("Start a new pi session in a folder")
  expect(Ask.folderTitle("  ", "claude[tom]", en)).toBe("Start a new claude[tom] session in a folder")
  // Lookup/command/machine words are never sent as a prompt or passed to folderTitle.
  expect(Ask.chooseWords("ask", "set up a small notes app")).toBe("set up a small notes app")
  expect(Ask.chooseWords("ask", "   ")).toBe("")
  expect(Ask.chooseWords("search", "notes")).toBe("")
  expect(Ask.chooseWords("commands", "/fo")).toBe("")
  expect(Ask.chooseWords("machines", "@vps")).toBe("")
  expect(Ask.folderTitle(Ask.chooseWords("search", "notes"), "pi", en)).toBe("Start a new pi session in a folder")
  expect(Ask.folderTitle(Ask.chooseWords("ask", "set up a small notes app"), "pi", en)).toBe("Start this request in a folder")
  expect(Ask.startedLabel("pi", "/home/u/scratch/notes")).toBe("pi \u00b7 notes")
  expect(Ask.startedLabel("claude[tom]", "/tmp/app/")).toBe("claude[tom] \u00b7 app")
  expect(Ask.folderArgv("/x/reflex-pick-folder", "Title", "Start here", "/home/u/work/"))
    .toEqual(["/x/reflex-pick-folder", "Title", "Start here", "/home/u/work"])
  expect(Ask.folderArgv("/x/reflex-pick-folder", "Title", "Start here", "/"))
    .toEqual(["/x/reflex-pick-folder", "Title", "Start here", ""])

  // Choose row in lookup: present with words, absent under @machine or /resume or empty words.
  const local = Ask.folders(folderList)
  expect(Ask.rows({ mode: "search", request: "notes", sessions: [], folders: local }, en).map((r) => [r.id, r.header]))
    .toEqual([["choose", "Other"]])
  expect(Ask.rows({ mode: "search", request: "notes", sessions: [], folders: local, resumeOnly: true }, en)).toEqual([])
  expect(Ask.rows({ mode: "search", request: "notes", sessions: [], folders: local, machine: "vps" }, en)).toEqual([])
  expect(Ask.rows({ mode: "search", request: "", sessions: [], folders: local }, en)).toEqual([])

  // Board 18.3 i18n strings.
  expect(en["ask.cmdFolder"]).toBe("Choose any folder to start in")
  expect(en["ask.folderAccept"]).toBe("Start here")
  expect(en["ask.added"]).toBe("Added to your projects")
  expect(en["ask.started"]).toBe("Started")
  expect(en["ask.noPicker"]).toBe("No folder picker opened on this desktop.")
  expect(en["ask.badFolder"]).toBe("That isn't a folder Reflex can start in.")
  expect(en["ask.noFolderHelper"]).toBe("Couldn't add it to your projects. Install Reflex again.")
  expect(en["ask.addFailed"]).toBe("Couldn't add it to your projects. Install Reflex again.")
  expect(en["ask.chooseFolderDetail"]).toBe("any folder on this desktop \u00b7 a new one joins your projects")

  // Service.qml and AskBar.qml wiring.
  const service = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
  expect(service).toContain("var isNew = code === 0")
  expect(service).toContain("d(code === 0, isNew)")

  const bar = fs.readFileSync(new URL("../AskBar.qml", import.meta.url), "utf8")
  expect(bar).not.toContain("pickerProbe")
  expect(bar).not.toContain("startedSent")
  expect(bar).toContain('/bin/reflex-pick-folder')
  expect(bar).toContain("if (plan.apply.folder)")
  expect(bar).toContain("if (tk.choose)")
  expect(bar).toContain("Ask.chooseWords(mode, request)")
  expect(bar).toContain("plan.restore !== undefined ? plan.restore : plan.words")
  expect(bar).toContain('field.text = String(plan.restore || plan.words || "")')
  expect(bar).toContain("if (code === 3 || code === 127)")
  expect(bar).toContain("property bool gotExit: false")
  expect(bar).toContain("onRunningChanged:")
  expect(bar).toContain('t("ask.noPicker")')
  expect(bar).toContain('t("ask.addFailed")')
  expect(bar).toContain('t("ask.badFolder")')
  expect(bar).toContain('root.t("ask.added")')
  expect(bar).toContain("addedNew ? Ask.startedLabel(k, path)")
  expect(bar).toContain('root.addedNote ? root.t("ask.started") : root.t("ask.sent")')
  expect(bar).toContain("radiusX: 5; radiusY: 5")
  expect(bar).toContain("width: 12")
  expect(bar).toContain("property bool addedNote: false")
})

test("New project keyword: read from settings.json under the daemon's rule", () => {
  // Missing, empty, broken, or not the file's shape: the daemon's default.
  for (const text of [undefined, null, "", "  ", "{not json", "{}", "null", "[]", '"new project"'])
    expect([text, Ask.keywordOf(text)]).toEqual([text, "new project"])
  // The phrase, kept as typed; "" turns it off, as in settings-store.ts.
  expect(Ask.keywordOf('{"newKeyword":""}')).toBe("")
  expect(Ask.keywordOf('{"newKeyword":"Fresh Start"}')).toBe("Fresh Start")
  expect(Ask.keywordOf('{"newKeyword":"  new project  "}')).toBe("  new project  ")
  expect(Ask.keywordOf('{"newKeyword":"start fresh","harness":"pi"}')).toBe("start fresh")
  // A non-string, longer than 64, or a control character is the default.
  expect(Ask.keywordOf('{"newKeyword":42}')).toBe("new project")
  expect(Ask.keywordOf('{"newKeyword":["new project"]}')).toBe("new project")
  expect(Ask.keywordOf(JSON.stringify({ newKeyword: "x".repeat(64) }))).toBe("x".repeat(64))
  expect(Ask.keywordOf(JSON.stringify({ newKeyword: "x".repeat(65) }))).toBe("new project")
  expect(Ask.keywordOf(JSON.stringify({ newKeyword: "a\nb" }))).toBe("new project")
  expect(Ask.keywordOf(JSON.stringify({ newKeyword: "a\u007fb" }))).toBe("new project")
})

test("New project keyword: a hit is case-insensitive, trimmed, and never empty", () => {
  expect(Ask.keywordHit("new project", "start a New Project for the status page")).toBe(true)
  expect(Ask.keywordHit("  New Project ", "a new project")).toBe(true)
  expect(Ask.keywordHit("fresh thing", "fresh thing for a status page")).toBe(true)
  expect(Ask.keywordHit("new project", "fix the flaky rail test")).toBe(false)
  expect(Ask.keywordHit("", "new project")).toBe(false)
  expect(Ask.keywordHit("   ", "new project")).toBe(false)
  expect(Ask.keywordHit(null, "new project")).toBe(false)
  expect(Ask.keywordHit(undefined, undefined)).toBe(false)
})

test("New project keyword: the folder name is the words after the phrase", () => {
  expect(Ask.suggestedName("new project called status page", "new project")).toBe("status-page")
  expect(Ask.suggestedName("make me a new project", "new project")).toBe("new-project")
  expect(Ask.suggestedName("New Project: ops sheet", "new project")).toBe("ops-sheet")
  expect(Ask.suggestedName("new project", "new project")).toBe("new-project")
  // Trimmed in the phrase too, and only the first match cuts.
  expect(Ask.suggestedName("fresh thing for a status page", "  fresh thing  ")).toBe("status-page")
  expect(Ask.suggestedName("new project x new project y", "new project")).toBe("x-y")
  // A phrase the request lacks, or none: today's words.
  expect(Ask.suggestedName("a status page for the vps", "new project")).toBe("status-page-vps")
  expect(Ask.suggestedName("a status page for the vps")).toBe("status-page-vps")
  expect(Ask.suggestedName("a status page for the vps", "")).toBe("status-page-vps")
  // The same 64-character cut after the phrase.
  expect(Ask.suggestedName("new project " + "x".repeat(80), "new project").length).toBe(64)
})

test("New project keyword: the new folder becomes the best guess, not a token", () => {
  const kw = (over = {}) => ({
    mode: "ask", request: "new project for a status page", keyword: "new project",
    local: Ask.folders(folderList), indexed: true, machine: "", answer: null, answerText: "", ...over
  })
  // Ask mode, this machine, words with the phrase in them: a new folder.
  expect(Ask.pickOf(kw())).toBe("new")
  expect(Ask.keywordHit(kw().keyword, kw().request)).toBe(true)
  // Not a lookup, not without words, not on another machine.
  expect(Ask.pickOf(kw({ mode: "search" }))).toBe("")
  expect(Ask.pickOf(kw({ request: "" }))).toBe("")
  expect(Ask.pickOf(kw({ machine: "vps" }))).toBe("")
  // No phrase (""), or words without it: today's pick.
  expect(Ask.pickOf(kw({ keyword: "", answer: answer(), answerText: kw().request }))).toBe("s:t7")
  expect(Ask.pickOf(kw({ keyword: "fresh thing", answer: answer(), answerText: kw().request }))).toBe("s:t7")
  expect(Ask.pickOf(kw({ keyword: "fresh thing" }))).toBe("")
  // And TypeSafe's answer does not override the phrase.
  expect(Ask.pickOf(kw({ answer: answer(), answerText: kw().request }))).toBe("new")
  // Jev is still asked, and "new" is never confident: the pill says best guess.
  expect(Ask.wantsAnswer("ask", kw().request, tok())).toBe(true)
  const go = { ...kw(), answerText: kw().request, answer: answer({ decision: { decision: "go", action: { type: "prompt", pane: "t5" } } }) }
  expect(Ask.confident(go, "new")).toBe(false)
})

test("New project keyword: the full ask list stays, new folder on top, best guess", () => {
  const s = Ask.sessions(state, ord, [], "/home/me")
  const o = {
    mode: "ask", request: "new project for a status page", sessions: s, folders: Ask.folders(folderList),
    kind: "pi", home: "/home/me", parent: "/mnt/hdd2/projects", keyword: "new project",
    answer: null, answerText: "", indexed: true, machine: ""
  }
  const pick = Ask.pickOf(o)
  expect(pick).toBe("new")
  const rows = plain(Ask.rows({ ...o, pick, unsure: true }, en))
  expect(rows[0].id).toBe("new")
  expect(rows[0].pick).toBe(true)
  expect(rows[0].name).toBe("status-page")
  expect(rows[0].title).toBe("New folder \u201cstatus-page\u201d")
  expect(rows[0].header).toBe(en["ask.bestGuess"])
  expect(rows[0].header).toBe("TypeSafe\u2019s best guess")
  // Sessions and folders are still listed, not the /new-only list.
  expect(rows.some((r) => r.kind === "session")).toBe(true)
  expect(rows.some((r) => r.kind === "folder")).toBe(true)
  expect(rows.filter((r) => r.kind === "newFolder")).toHaveLength(1)
  expect(rows.filter((r) => r.pick)).toHaveLength(1)
  // The inline name field starts with the name cut after the phrase.
  expect(rows[0].name).toBe(Ask.suggestedName(o.request, o.keyword))
})

test("AskBar parity: Set up Routing button, dry-run warming retry, and TypeSafe reason line", () => {
  expect(Ask.needsRoutingSetup({ phase: "failed", failure: "No credential found" })).toBe(true)
  expect(Ask.needsRoutingSetup({ phase: "failed", failure: "Missing provider key" })).toBe(true)
  expect(Ask.needsRoutingSetup({ phase: "typing", text: "fix bug", answer: { ok: false, error: "missing provider key" } })).toBe(true)
  expect(Ask.needsRoutingSetup({ phase: "failed", failure: "pane t7 is gone" })).toBe(false)
  expect(Ask.needsRoutingSetup({ phase: "failed", failure: "No credential", offline: true })).toBe(false)

  expect(Ask.isWarmingError({ ok: false, error: "reflexd is warming up" })).toBe(true)
  expect(Ask.isWarmingError({ ok: false, error: "HTTP 503" })).toBe(true)
  expect(Ask.isWarmingError({ ok: false, error: "missing provider key" })).toBe(false)
  expect(Ask.isWarmingError({ ok: true })).toBe(false)

  expect(Ask.dryReason({
    mode: "ask",
    request: "fix tests",
    answerText: "fix tests",
    answer: { ok: true, decision: { decision: "go", why: "active session in reflex" } }
  })).toBe("active session in reflex")
  expect(Ask.dryReason({
    mode: "search",
    request: "fix tests",
    answerText: "fix tests",
    answer: { ok: true, decision: { decision: "go", why: "active session in reflex" } }
  })).toBe("")

  const bar = fs.readFileSync(new URL("../AskBar.qml", import.meta.url), "utf8")
  expect(bar).toContain('id: setupRoutingBtn')
  expect(bar).toContain('root.t("ask.setupRouting")')
  expect(bar).toContain('id: dryRetryTimer')
  expect(bar).toContain('Ask.isWarmingError(r)')
  expect(bar).toContain('root.dryReason')
})
