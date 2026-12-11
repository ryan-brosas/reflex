import { test, expect } from "bun:test"
import fs from "node:fs"
import vm from "node:vm"

// Ask.js is a QML JavaScript library: load it the way the shell does, minus
// the pragma, and test what it exports.
const source = fs.readFileSync(new URL("../Ask.js", import.meta.url), "utf8").replace(/^\.pragma library\s*/, "")
const sandbox = { module: { exports: {} } }
vm.runInNewContext(source, sandbox, { filename: "Ask.js" })
const Ask = sandbox.module.exports
const plain = (v) => JSON.parse(JSON.stringify(v))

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
