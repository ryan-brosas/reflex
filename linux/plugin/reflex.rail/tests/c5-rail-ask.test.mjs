import { test, expect } from "bun:test"
import fs from "node:fs"

const qml = (file) => fs.readFileSync(new URL("../" + file, import.meta.url), "utf8")
const bar = qml("BarWidget.qml")
const ask = qml("AskBar.qml")

test("the bead menu's checked row draws a vector check, not a font glyph", () => {
  expect(bar).toContain("import QtQuick.Shapes")
  expect(bar).toContain('PathSvg { path: "M2.5 6.3L5 8.7L9.5 3.6" }')
  expect(bar).not.toContain("\\uf00c")
})

test("an armed Close row is Paper's red with a Close button and a grey note", () => {
  expect(bar).toContain('readonly property color closeRed: "#F25F66"')
  expect(bar).toContain("pillText: root.menuArmed ? root.closeButtonText : \"\"")
  expect(bar).toContain("color: root.popupSecondary")
  expect(bar).toContain("armed: root.menuArmed")
})

test("the Ask bar keycap is 45 px for enter and the ctrl N hint is Paper's grey", () => {
  expect(ask).toContain("width: cap.implicitWidth + 12")
  expect(ask).toContain('readonly property color shortcutGrey: "#686163"')
  expect(ask).toContain("color: root.shortcutGrey")
})

test("the tree hooks from the parity scorer stay in place", () => {
  expect(bar).toContain("function treeJson() { return Tree.walk(root) }")
  expect(bar).toContain('rail.addTree("rail", root)')
  expect(bar).toContain('rail.dropTree("rail", root)')
})
