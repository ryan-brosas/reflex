import { test, expect } from "bun:test"
import fs from "node:fs"
import vm from "node:vm"

const load = (file) => {
  const source = fs.readFileSync(new URL("../" + file, import.meta.url), "utf8").replace(/^\.pragma library\s*/, "")
  const sandbox = { module: { exports: {} } }
  vm.runInNewContext(source, sandbox, { filename: file })
  return sandbox.module.exports
}
const Q = load("Question.js")
const plain = (v) => JSON.parse(JSON.stringify(v))
const rule = "\u2500".repeat(60)
const yesNo = [{ key: "1", label: "Yes" }, { key: "2", label: "No" }]
const reflexdTail = (s) => s.split("\n").filter((l) => l.trim() !== "").slice(-24).join("\n")

const bash = [
  " \u23fa Running the api tests now.",
  rule,
  " Bash command",
  "",
  "   cd ~/code/api",
  "   npm test -- auth \\",
  "     --runInBand",
  "   Run the api auth tests",
  "",
  " Do you want to proceed?",
  " \u276f 1. Yes",
  "   2. Yes, and don't ask again for npm test commands in ~/code/api",
  "   3. No, and tell Claude what to do differently (esc)"
].join("\n")
const bashOptions = [
  { key: "1", label: "Yes" },
  { key: "2", label: "Yes, and don't ask again for npm test commands in ~/code/api" },
  { key: "3", label: "No, and tell Claude what to do differently (esc)" }
]

test("a Claude Code Bash ask reads the same once reflexd has dropped its blank lines", () => {
  const full = Q.detail(bash, bashOptions)
  expect(full.header).toBe("Command")
  expect(full.question).toBe("Do you want to proceed?")
  expect(full.code).toBe("cd ~/code/api\nnpm test -- auth \\\n  --runInBand\nRun the api auth tests")
  expect(plain(Q.detail(reflexdTail(bash), bashOptions))).toEqual(plain(full))
})

test("a long command whose title fell off the saved tail still reads as a command", () => {
  const script = Array.from({ length: 26 }, (_, i) => "   echo step " + i)
  const screen = [rule, " Bash command", ...script, " Do you want to proceed?", " \u276f 1. Yes", "   2. No"].join("\n")
  const d = Q.detail(reflexdTail(screen), yesNo)
  expect(d.question).toBe("Do you want to proceed?")
  expect(d.code.split("\n")).toEqual(script.slice(-21).map((l) => l.trim()))
})

test("a question wrapped at the title's indent stays one question", () => {
  const screen = [rule, " Edit file", "   web/app.js", " Do you want to make this edit to", " app.js?", " \u276f 1. Yes", "   2. No"].join("\n")
  const d = Q.detail(screen, yesNo)
  expect(d.header).toBe("Edit")
  expect(d.code).toBe("web/app.js")
  expect(d.question).toBe("Do you want to make this edit to app.js?")
})

test("a one-line ask with a second sentence after its question mark stays one question", () => {
  const screen = [" Overwrite Peek.qml? It changed on disk.", " \u276f 1. Yes", "   2. No"].join("\n")
  const d = Q.detail(screen, yesNo)
  expect(d.header).toBe("")
  expect(d.code).toBe("")
  expect(d.split).toBeUndefined()
  expect(d.question).toBe("Overwrite Peek.qml? It changed on disk.")
})

test("a line under the question is the detail, not part of the question (Paper aCP, aCQ)", () => {
  const screen = [" Allow edit to daemon/src/main.ts?", " +14 lines in load()", " \u276f 1. Yes", "   2. Yes, don't ask again this session", "   3. No, tell pi what to do"].join("\n")
  const d = Q.detail(screen, [{ key: "1", label: "Yes" }, { key: "2", label: "Yes, don't ask again this session" }, { key: "3", label: "No, tell pi what to do" }])
  expect(d.split).toEqual({ question: "Allow edit to daemon/src/main.ts?", note: "+14 lines in load()" })
  expect(d.question).toBe("Allow edit to daemon/src/main.ts? +14 lines in load()")
  expect(d.code).toBe("")
})

test("the lines under the question join into one detail", () => {
  const screen = [" Restore the plugins?", " This stops the gateway", " and copies 3 plugins.", " \u276f 1. Yes", "   2. No"].join("\n")
  const d = Q.detail(screen, yesNo)
  expect(d.split).toEqual({ question: "Restore the plugins?", note: "This stops the gateway and copies 3 plugins." })
})

test("a question wrapped over two lines is still one question with no detail", () => {
  const screen = [" Do you want to restore the jev plugins on", " the vps host now?", " \u276f 1. Yes", "   2. No"].join("\n")
  const d = Q.detail(screen, yesNo)
  expect(d.question).toBe("Do you want to restore the jev plugins on the vps host now?")
  expect(d.split).toBeUndefined()
})

test("a question with no question mark keeps every line", () => {
  const screen = [" Pick a theme", " for the terminal", " \u276f 1. Dark", "   2. Light"].join("\n")
  const d = Q.detail(screen, [{ key: "1", label: "Dark" }, { key: "2", label: "Light" }])
  expect(d.question).toBe("Pick a theme for the terminal")
  expect(d.split).toBeUndefined()
})

test("view carries the detail as the card's note", () => {
  const screen = [" Allow edit to daemon/src/main.ts?", " +14 lines in load()", " \u276f 1. Yes", "   2. No"].join("\n")
  const v = Q.view({ options: [{ key: "1", label: "Yes" }, { key: "2", label: "No" }] }, screen, "")
  expect(v.question).toBe("Allow edit to daemon/src/main.ts?")
  expect(v.note).toBe("+14 lines in load()")
  expect(v.code).toBe("")
})
