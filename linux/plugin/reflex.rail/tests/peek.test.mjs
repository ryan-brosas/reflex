import { test, expect } from "bun:test"
import fs from "node:fs"
import vm from "node:vm"

const source = fs.readFileSync(new URL("../Rail.js", import.meta.url), "utf8").replace(/^\.pragma library\s*/, "")
const sandbox = { module: { exports: {} } }
vm.runInNewContext(source, sandbox, { filename: "Rail.js" })
const Rail = sandbox.module.exports

test("peek gate line: none while the guard is off (CHOICES P1)", () => {
  expect(Rail.peekGateText("off", "", "")).toBe("")
  expect(Rail.peekGateText("", "", "")).toBe("")
  expect(Rail.peekGateText("off", "", "Approved by Permission Guard.")).toBe("")
})

test("peek gate line: the countdown, else the last verdict, while the guard is on", () => {
  expect(Rail.peekGateText("harmless", "", "Escalated to you.")).toBe("Escalated to you.")
  expect(Rail.peekGateText("intent", "Approves in 2 s", "Escalated to you.")).toBe("Approves in 2 s")
  expect(Rail.peekGateText("harmless", "", "")).toBe("")
})

const watch = (extra = {}) => ({ id: 7, at: 1000, receiptAt: 0, newPane: "", listed: false, ...extra })
const st = (receipts, agents) => ({ receipts, agents })

test("resume: waits for the receipt, then for the agent to report", () => {
  let s = Rail.resumeStep(watch(), st([], []), 1500)
  expect(s.verdict).toBe("")
  s = Rail.resumeStep(s.w, st([{ id: 7, ok: true, detail: "started rx1-5307 in t3" }], []), 2000)
  expect(s.verdict).toBe("")
  expect(s.w.newPane).toBe("t3")
  s = Rail.resumeStep(s.w, st([], [{ pane: "t3", status: "unknown" }]), 2500)
  expect(s.verdict).toBe("")
  expect(Rail.resumeStep(s.w, st([], [{ pane: "t3", status: "idle" }]), 3000).verdict).toBe("live")
})

test("resume: a failed receipt is couldn't resume", () => {
  expect(Rail.resumeStep(watch(), st([{ id: 7, ok: false, detail: "spawn_failed" }], []), 1500).verdict).toBe("failed")
})

test("resume: a harness that exits at once is couldn't resume", () => {
  let s = Rail.resumeStep(watch(), st([{ id: 7, ok: true, detail: "started rx1 in t3" }], [{ pane: "t3", status: "unknown" }]), 1500)
  expect(s.verdict).toBe("")
  const gone = Rail.resumeStep(s.w, st([], []), 2500)
  expect(gone.verdict).toBe("")
  expect(Rail.resumeStep(gone.w, st([], [{ pane: "t3", status: "unknown" }]), 9000).verdict).toBe("")
  expect(Rail.resumeStep(gone.w, st([], []), 2500 + 11000).verdict).toBe("failed")
  const never = Rail.resumeStep(watch(), st([{ id: 7, ok: true, detail: "started rx1 in t3" }], []), 1500)
  expect(Rail.resumeStep(never.w, st([], []), 1500 + 29000).verdict).toBe("")
  expect(Rail.resumeStep(never.w, st([], []), 1500 + 31000).verdict).toBe("failed")
})

test("resume: listed but silent at the deadline counts as live", () => {
  const s = Rail.resumeStep(watch(), st([{ id: 7, ok: true, detail: "started rx1 in t3" }], [{ pane: "t3", status: "unknown" }]), 1500)
  expect(Rail.resumeStep(s.w, st([], [{ pane: "t3", status: "unknown" }]), 1500 + 31000).verdict).toBe("live")
})

test("resume tick: an agent that shows then quits fails after the 10 s grace, not the 30 s deadline", () => {
  let resumes = { t1: watch() }
  const done = []
  const tick = (state, now) => {
    const r = Rail.resumeTick(resumes, state, now)
    if (r.next) resumes = r.next
    for (const d of r.done) done.push({ now, ...d })
  }
  tick(st([{ id: 7, ok: true, detail: "started rx1 in t3" }], []), 1000)
  tick(st([], [{ pane: "t3", status: "unknown" }]), 2000)
  for (let t = 3000; t <= 40000 && !done.length; t += 1000) tick(st([], []), t)
  expect(done).toEqual([{ now: 14000, pane: "t1", verdict: "failed" }])
  expect(resumes).toEqual({})
})

test("resume tick: no new map while nothing in a watch changed", () => {
  const resumes = { t1: watch() }
  expect(Rail.resumeTick(resumes, st([], []), 1500)).toEqual({ next: null, done: [] })
})

const box = [{ name: "box", state: "connected" }]

test("bead menu: 'No other machine' only when there is none, whatever the session", () => {
  const noSession = Rail.moveReadiness({ kind: "pi", status: "idle", session: "" }, {})
  expect(Rail.moveNoMachine(noSession, Rail.movePlaces(box, "", {}))).toBe(false)
  expect(Rail.moveNoMachine(noSession, Rail.movePlaces([], "", {}))).toBe(true)
  const ready = Rail.moveReadiness({ kind: "pi", status: "idle", session: "s1" }, {})
  expect(Rail.moveNoMachine(ready, Rail.movePlaces(box, "", {}))).toBe(false)
  expect(Rail.moveNoMachine(ready, [])).toBe(true)
  expect(Rail.moveNoMachine(Rail.moveReadiness({ kind: "hermes" }, {}), [])).toBe(false)
  expect(Rail.moveNoMachine(null, [])).toBe(false)
})
