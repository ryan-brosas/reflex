import { test, expect } from "bun:test"
import fs from "node:fs"
import vm from "node:vm"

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
const qml = fs.readFileSync(new URL("../AskBar.qml", import.meta.url), "utf8")
const words = "fix the flaky e2e test in the rail"

const answer = (over = {}) => ({
  ok: true, ms: 263,
  decision: { decision: "choose", label: "", why: "", action: null },
  ranked: [
    { bp: 9700, label: "\u2192 pi \u00b7 reflex", action: { type: "prompt", pane: "t7" } },
    { bp: 4100, label: "new pi in reflex", action: { type: "spawn", cwd: "/mnt/hdd2/projects/reflex" } },
    { bp: 1200, label: "Why is it flaky", action: { type: "resume", session: "abc" } },
    { bp: 300, label: "pi \u00b7 captain", action: { type: "prompt", pane: "t5" } },
    { bp: 100, label: "fifth", action: { type: "prompt", pane: "t9" } }
  ],
  ...over
})

test("/try is the last command, under a machine too, and a finished '/try ' becomes the token", () => {
  const ids = (o) => Ask.commands(o).map((c) => c.token)
  expect(ids({ harnesses: ["pi"], harness: "pi" }).slice(-1)).toEqual(["/try"])
  expect(ids({ harnesses: ["pi"], harness: "pi", machine: "vps" }).slice(-1)).toEqual(["/try"])
  const tk = Ask.tokenOf("/try ", { tokens: {}, harnesses: ["pi"], harness: "pi", machines: [] })
  expect(plain(tk).tokens.try).toBe(true)
  expect(Ask.lastToken({ try: true, resume: true })).toBe("/try")
  expect(plain(Ask.dropToken({ try: true, machine: "vps" }))).toMatchObject({ try: false, machine: "vps" })
  expect(plain(Ask.removeToken({ try: true }, "try")).try).toBe(false)
  expect(Ask.modeOf("anything", { try: true })).toBe("ask")
  expect(Ask.modeOf("/", { try: true })).toBe("commands")
  expect(Ask.placeholder({ try: true }, en, 0)).toBe("Type a request to see where it would go\u2026")
  expect(Ask.wantsAnswer("ask", words, { try: true }, false)).toBe(false)
})

test("/try: Enter routes, never sends, with or without rows", () => {
  const row = { kind: "session", pane: "t7", id: "s:t7" }
  expect(Ask.enterPlan({ phase: "typing", mode: "ask", request: words, selected: row, try: true })).toEqual({ act: "try" })
  expect(Ask.enterPlan({ phase: "typing", mode: "ask", request: words, selected: null, try: true })).toEqual({ act: "try" })
  expect(Ask.enterPlan({ phase: "sending", mode: "ask", request: words, selected: row, try: true })).toEqual({ act: "none" })
  expect(Ask.enterPlan({ phase: "typing", mode: "ask", request: words, selected: row, try: false, wants: true }).act).toBe("wait")
})

test("/try footer: route hints while typing, Dry run and Route again after", () => {
  const typing = plain(Ask.footer({ mode: "ask", text: words, try: true, count: 3, lastToken: "/try" }, en))
  expect(typing.hints).toEqual([{ key: "enter", what: "route" }, { key: "backspace", what: "drop /try" }])
  expect(typing.enter).toBe("Route \u00b7 nothing sent")
  const bare = plain(Ask.footer({ mode: "ask", text: "", try: true, count: 0, lastToken: "/try" }, en))
  expect(bare.enter).toBe("")
  const dry = Ask.dryOf({ mode: "ask", request: words, answer: answer(), answerText: words, rows: [], pick: "s:t7" }, en)
  const after = plain(Ask.footer({ mode: "ask", text: words, try: true, dry, count: 3 }, en))
  expect([after.status, after.enter, after.hints]).toEqual(["Dry run \u00b7 nothing sent", "Route again", []])
  const asking = plain(Ask.footer({ mode: "ask", text: words, try: true, thinking: true, count: 3 }, en))
  expect([asking.status, asking.enter]).toEqual(["Dry run \u00b7 nothing sent", ""])
})

test("dry card data: top four, percent, violet only on a first pick TypeSafe was sure of", () => {
  const unsure = Ask.dryOf({ mode: "ask", request: words, answer: answer(), answerText: words, rows: [], pick: "s:t7" }, en)
  expect(unsure.unsure).toBe(true)
  expect(unsure.msLabel).toBe("263 ms")
  expect(plain(unsure.rows).map((r) => [r.icon, r.label, r.pct, r.violet, r.first])).toEqual([
    ["live", "pi \u00b7 reflex", 97, false, true],
    ["new", "new pi in reflex", 41, false, false],
    ["past", "Why is it flaky", 12, false, false],
    ["live", "pi \u00b7 captain", 3, false, false]
  ])
  const sure = answer({ decision: { decision: "go", why: "names the folder", action: { type: "prompt", pane: "t7" } } })
  const go = Ask.dryOf({ mode: "ask", request: words, answer: sure, answerText: words, rows: [], pick: "s:t7" }, en)
  expect(go.unsure).toBe(false)
  expect(go.reason).toBe("names the folder")
  expect(go.rows[0].violet).toBe(true)
  expect(go.rows[1].violet).toBe(false)
  const failed = Ask.dryOf({ mode: "ask", request: words, answer: { ok: false, error: "no key" }, answerText: words, rows: [] }, en)
  expect([failed.failed, failed.msLabel, failed.rows.length]).toEqual([true, "\u2014 ms", 0])
})

test("a resume row on an away machine: dimmed, says away, Enter nudges instead of resuming", () => {
  const p = { id: "s1", agent: "claude", cwd: "t7:/home/me/app", profile: "", state: "past", title: "Old", spec: "claude", folder: "app", age: 3 }
  const down = plain(Ask.resumeRow(p, en, null, [{ name: "t7", state: "asleep" }]))
  expect([down.dim, down.away]).toEqual([true, true])
  expect(down.detail.endsWith(" \u00b7 t7 is away")).toBe(true)
  const up = plain(Ask.resumeRow(p, en, null, [{ name: "t7", state: "connected" }]))
  expect([!!up.dim, !!up.away]).toEqual([false, false])
  expect(Ask.enterPlan({ phase: "typing", mode: "search", request: "", selected: down })).toEqual({ act: "away", machine: "t7" })
  expect(Ask.enterPlan({ phase: "typing", mode: "ask", request: words, selected: down })).toEqual({ act: "away", machine: "t7" })
  expect(Ask.enterPlan({ phase: "typing", mode: "search", request: "", selected: up }).act).toBe("resume")
  expect(en["ask.resumeAway"].replace(/\{machine\}/g, "t7")).toBe("t7 is away. Bring it back when t7 is.")
})

test("footer names what Enter does on a resume row", () => {
  const row = (mode) => ({ kind: "resume", mode })
  const hint = (selected) => plain(Ask.footer({ mode: "search", text: "", count: 2, selected, lastToken: "/resume" }, en)).hints[0]
  expect(hint(row("resume"))).toEqual({ key: "enter", what: "resume" })
  expect(hint(row("attach"))).toEqual({ key: "enter", what: "attach" })
  expect(hint(row("fork"))).toEqual({ key: "enter", what: "fork" })
  expect(hint({ kind: "session" })).toEqual({ key: "enter", what: "open" })
})

test("sending and sent lead with the plan's verb pair", () => {
  expect(Ask.verbsOf("resume")).toEqual({ going: "ask.resuming", gone: "ask.resumed" })
  expect(Ask.verbsOf("fork")).toEqual({ going: "ask.forking", gone: "ask.forked" })
  expect(Ask.verbsOf("attach")).toEqual({ going: "ask.attaching", gone: "ask.attached" })
  expect([en["ask.resuming"], en["ask.forked"], en["ask.attached"], en["ask.startingVerb"], en["ask.started"]]).toEqual(["Resuming", "Forked", "Attached", "Starting", "Started"])
})

test("a resume that fails says why in plain words, and the receipt is watched", () => {
  expect(Ask.resumeFailure("claude", "no such session abc", en)).toBe("Couldn\u2019t bring it back: claude no longer has that session.")
  expect(Ask.resumeFailure("pi[work]", "", en)).toBe("Couldn\u2019t bring it back: pi no longer has that session.")
  expect(Ask.resumeFailure("claude", "reflexd is not answering", en)).toBe("Couldn\u2019t bring it back: reflexd is not answering")
  expect(qml).toContain("pendingResume")
  expect(qml).toContain("Ask.resumeFailure(plan.agent, error, root.words)")
})

test("resume empty and reading lines, and the try card, are drawn", () => {
  expect(en["ask.resumeEmpty"]).toBe("No earlier sessions yet. They show here once you\u2019ve used claude, pi, pi-fabric or codex.")
  expect(en["ask.resumeReading"]).toBe("Reading your earlier sessions\u2026")
  expect(qml).toContain("resumeReading")
  expect(qml).toContain("root.resumeEmpty")
  expect(qml).toContain("id: dryCard")
  expect(qml).toContain("root.dryStale ? 0.5 : 1")
  expect(qml).toContain('which: "try"')
  expect(en["ask.dryFailMsg"]).toBe("TypeSafe isn\u2019t answering, so it couldn\u2019t rank this. Nothing was sent.")
  expect(en["ask.dryFailFix"]).toBe("Add or check the key in Settings \u203a Routing.")
})

test("failure sentences use the curly apostrophe", () => {
  for (const k of ["ask.imageNotConnected", "ask.imageNotCopied", "ask.couldNotRead", "ask.badFolder", "ask.noFolderHelper", "ask.addFailed"]) {
    expect(en[k]).not.toContain("'")
  }
})

test("resume rows draw the board's rotate-ccw and moon strokes, not font glyphs", () => {
  expect(qml).toContain('kind: entry.modelData.icon === "background" ? "moon" : "past"')
  expect(qml).not.toContain('"\\uf1da"')
  expect(qml).toContain("M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z")
})

const tryInput = (over = {}) => ({ mode: "ask", request: words, answer: answer(), answerText: words, local: [], indexed: true, machine: "", ...over })

test("/try carries no pick, and its list ignores TypeSafe's answer, in Ask.js", () => {
  expect(Ask.pickOf(tryInput())).toBe("s:t7")
  expect(Ask.pickOf(tryInput({ try: true }))).toBe("")
  expect(Ask.pickOf(tryInput({ try: false }))).toBe("s:t7")
  const base = { mode: "ask", request: words, answerText: words, folders: [], sessions: [], kind: "pi", harnesses: ["pi"], harness: "pi", machines: [] }
  const masked = Ask.rows({ ...base, answer: answer(), pick: "s:t7", unsure: true, try: true }, en)
  const none = Ask.rows({ ...base, answer: null, pick: "", unsure: false }, en)
  expect(plain(masked)).toEqual(plain(none))
  const ranked = Ask.rows({ ...base, answer: answer(), pick: "s:t7", unsure: true }, en)
  expect(plain(ranked)).not.toEqual(plain(none))
  expect(qml).not.toContain("tokTry ? \"\" : truePick")
  expect(qml).not.toContain("answer: tokTry ? null : answer")
})

test("the note banners that hide the list come from one pure state", () => {
  const base = { try: false, resume: false, mode: "ask", request: "x", rowCount: 3, hasDry: false, dryWords: "", dryWhenReady: false, busy: false, connected: true, pastsReads: 1, pastCount: 0 }
  expect(plain(Ask.noteState(base)).noteShown).toBe(false)
  expect(plain(Ask.noteState({ ...base, try: true, hasDry: true, dryWords: "x" }))).toMatchObject({ dryShown: true, dryStale: false, noteShown: true })
  expect(plain(Ask.noteState({ ...base, try: true, hasDry: true, dryWords: "y" }))).toMatchObject({ dryShown: true, dryStale: true, noteShown: true })
  expect(plain(Ask.noteState({ ...base, try: true, hasDry: true, busy: true })).noteShown).toBe(false)
  expect(plain(Ask.noteState({ ...base, try: true, dryWhenReady: true }))).toMatchObject({ dryAsking: true, noteShown: true })
  const resume = { ...base, resume: true, mode: "search", request: "", rowCount: 0 }
  expect(plain(Ask.noteState({ ...resume, pastsReads: 0 }))).toMatchObject({ resumeReading: true, resumeEmpty: false, noteShown: true })
  expect(plain(Ask.noteState(resume))).toMatchObject({ resumeReading: false, resumeEmpty: true, noteShown: true })
  expect(plain(Ask.noteState({ ...resume, rowCount: 2 })).noteShown).toBe(false)
  expect(qml).toContain("Ask.noteState(")
})

test("while a note card hides the list, ctrl+w, ctrl+N and arrows leave its rows alone", () => {
  const body = (name) => qml.slice(qml.indexOf("function " + name + "("), qml.indexOf("function " + name + "(") + 400)
  expect(body("move")).toContain("noteShown")
  expect(body("pickRow")).toContain("if (noteShown) return")
  expect(body("closeSelected")).toContain("noteShown ||")
})
