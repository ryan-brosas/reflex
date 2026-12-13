import { test, expect } from "bun:test"
import fs from "node:fs"
import vm from "node:vm"

const load = (file) => {
  const source = fs.readFileSync(new URL("../" + file, import.meta.url), "utf8").replace(/^\.pragma library\s*/, "")
  const sandbox = { module: { exports: {} } }
  vm.runInNewContext(source, sandbox, { filename: file })
  return sandbox.module.exports
}

const Rail = load("Rail.js")
const plain = (v) => JSON.parse(JSON.stringify(v))
const ag = (pane, status = "working") => ({ pane, name: pane, kind: "pi", status, cwd: "/home/u/reflex", title: "", seq: 1 })
const panes = (xs) => new Set(xs.map((a) => a.pane))

test("MissingHold parity with app/Tests/MissingHoldHarness/main.swift", () => {
  const t0 = 1_700_000_000_000
  const up = ["boat"]
  const all = [ag("t1"), ag("boat/t1"), ag("boat/t2")]
  let h = Rail.emptyHold()

  let r = Rail.holdApply(h, all, up, t0)
  h = r.hold

  // A slow answer: boat listed nothing while connected.
  r = Rail.holdApply(h, [ag("t1")], up, t0 + 2000)
  h = r.hold
  expect(panes(r.agents)).toEqual(panes(all))
  expect(plain(r.started)).toEqual({ boat: 2 })

  // Still kept 30 s on, not reported again.
  r = Rail.holdApply(h, [ag("t1")], up, t0 + 30000)
  h = r.hold
  expect(panes(r.agents)).toEqual(panes(all))
  expect(plain(r.started)).toEqual({})

  // Back: the list's own agents, and the next gap is timed afresh.
  r = Rail.holdApply(h, [ag("t1"), ag("boat/t1")], up, t0 + 40000)
  h = r.hold
  expect(panes(r.agents)).toEqual(new Set(["t1", "boat/t1"]))

  r = Rail.holdApply(h, [ag("t1")], up, t0 + 200000)
  h = r.hold
  expect(panes(r.agents)).toEqual(new Set(["t1", "boat/t1"]))
  expect(plain(r.started)).toEqual({ boat: 1 })

  // Past the 90 s limit: it really has none and stays gone.
  r = Rail.holdApply(h, [ag("t1")], up, t0 + 200000 + Rail.HOLD_MS + 1000)
  h = r.hold
  expect(panes(r.agents)).toEqual(new Set(["t1"]))

  r = Rail.holdApply(h, [ag("t1")], up, t0 + 400000)
  expect(panes(r.agents)).toEqual(new Set(["t1"]))

  // Not connected: nothing held (daemon keeps a down machine's itself).
  let d = Rail.emptyHold()
  d = Rail.holdApply(d, all, up, t0).hold
  r = Rail.holdApply(d, [ag("t1")], [], t0 + 2000)
  expect(panes(r.agents)).toEqual(new Set(["t1"]))

  // Local agents are never held.
  let l = Rail.emptyHold()
  l = Rail.holdApply(l, all, up, t0).hold
  r = Rail.holdApply(l, [ag("boat/t1"), ag("boat/t2")], up, t0 + 2000)
  expect(panes(r.agents)).toEqual(new Set(["boat/t1", "boat/t2"]))

  // Intentionally closing the last agent on a connected remote machine: not resurrected.
  let c = Rail.emptyHold()
  c = Rail.holdApply(c, [ag("t1"), ag("boat/t1")], up, t0).hold
  c = Rail.holdForget(c, "boat/t1", t0)
  r = Rail.holdApply(c, [ag("t1")], up, t0 + 1000)
  expect(panes(r.agents)).toEqual(new Set(["t1"]))
  expect(plain(r.started)).toEqual({})

  // Forgetting one of two remote agents: if the machine then lags, only the live one is held.
  let c2 = Rail.emptyHold()
  c2 = Rail.holdApply(c2, [ag("t1"), ag("boat/t1"), ag("boat/t2")], up, t0).hold
  c2 = Rail.holdForget(c2, "boat/t1", t0)
  r = Rail.holdApply(c2, [ag("t1")], up, t0 + 1000)
  c2 = r.hold
  expect(panes(r.agents)).toEqual(new Set(["t1", "boat/t2"]))
  expect(plain(r.started)).toEqual({ boat: 1 })

  // Forgetting a whole machine drops held agents immediately.
  c2 = Rail.holdForgetMachine(c2, "boat")
  r = Rail.holdApply(c2, [ag("t1")], up, t0 + 2000)
  expect(panes(r.agents)).toEqual(new Set(["t1"]))
  expect(Rail.heldOn(c2, "boat")).toEqual([])
})

test("Service.qml wires MissingHold state machine and probes held remote panes", () => {
  const svc = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
  expect(svc).toContain("Rail.emptyHold()")
  expect(svc).toContain("Rail.holdApply(missingHold")
  expect(svc).toContain("Rail.holdForget(missingHold")
  expect(svc).toContain("Rail.holdForgetMachine(root.missingHold")
  expect(svc).toContain("holdTickTimer")
})
