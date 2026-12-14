import { test, expect } from "bun:test"
import fs from "node:fs"
import vm from "node:vm"

// Question.js is a QML JavaScript library: load it the way the shell does,
// minus the pragma. The screens are the Mac's own fixtures
// (scripts/test-asks.sh, which runs Asks.swift on macOS), so both read a
// screen the same way; the transcript cases (7, 15) are Mac-only.
const load = (file) => {
  const source = fs.readFileSync(new URL("../" + file, import.meta.url), "utf8").replace(/^\.pragma library\s*/, "")
  const sandbox = { module: { exports: {} } }
  vm.runInNewContext(source, sandbox, { filename: file })
  return sandbox.module.exports
}
const Q = load("Question.js")
const plain = (v) => JSON.parse(JSON.stringify(v))
const opts = (...labels) => labels.map((label, i) => ({ key: String(i + 1), label }))

test("agy command with a reason, older numbered prose above it (Mac case 1)", () => {
  const screen = `Why option B loses badly on cost
1. Enable auto-suspend on staging-demo: currently set to 0
2. Tighten auto-suspend from 30m to 10m on batch boxes
3. Check whether you need Team vs. Builder

\u25cf Running (printf 'echo ok') (ctrl+o to expand)
Command
\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
Reason: The install script quits any running app process, overwrites /Applications/Example.app outside the workspace, and deletes its backup.
Requesting permission for:
  HOME=/Users/dev sh build/install-release.sh 0.1.118 abcdef123456 95af305 build/App-0.1.118.dmg

Run this command?
> 1. Yes, run command
  2. Yes, and always allow in this conversation for commands that start with 'sh build/install-release.sh 0.1.118 ...'
  3. Yes, and always allow for commands that start with 'sh build/install-release.sh 0.1.118 ...' (Persist to settings.json)
  4. No, cancel

\u2191/\u2193 Navigate \u00b7 tab Amend \u00b7 ctrl+g edit/expand command
esc to cancel`
  const d = Q.detail(screen, opts(
    "Yes, run command",
    "Yes, and always allow in this conversation for commands that start with 'sh build/install-release.sh 0.1.118 ...'",
    "Yes, and always allow for commands that start with 'sh build/install-release.sh 0.1.118 ...' (Persist to settings.json)",
    "No, cancel"))
  expect(d.header).toBe("Command")
  expect(d.question).toBe("The install script quits any running app process, overwrites /Applications/Example.app outside the workspace, and deletes its backup.")
  expect(d.code).toBe("HOME=/Users/dev sh build/install-release.sh 0.1.118 abcdef123456 95af305 build/App-0.1.118.dmg")
  expect(plain(d.choices)).toEqual({
    1: { label: "Yes, run command", detail: "" },
    2: { label: "Yes, always allow in this conversation", detail: "for commands that start with 'sh build/install-release.sh 0.1.118 ...'" },
    3: { label: "Yes, always allow (persist)", detail: "for commands that start with 'sh build/install-release.sh 0.1.118 ...'" },
    4: { label: "No, cancel", detail: "" }
  })
})

test("agy command without a reason (Mac case 2)", () => {
  const d = Q.detail(`Command
\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
Requesting permission for:
  git push origin main

Run this command?
> 1. Yes, run command
  2. No, cancel`, opts("Yes, run command", "No, cancel"))
  expect([d.header, d.question, d.code]).toEqual(["Command", "Run this command?", "git push origin main"])
})

test("Codex command with a reason and key hints (Mac case 3)", () => {
  const d = Q.detail(`Summary:
1. Updated parser
2. Added tests

Would you like to run the following command?

Reason: Push the release commit to origin.

$ git push origin main

\u203a 1. Yes, proceed (y)
  2. Yes, and don't ask again for commands that start with \`git push\` (p)
  3. No, and tell Codex what to do differently (esc)

Press enter to confirm or esc to cancel`, opts(
    "Yes, proceed (y)",
    "Yes, and don't ask again for commands that start with `git push` (p)",
    "No, and tell Codex what to do differently (esc)"))
  expect([d.header, d.question, d.code]).toEqual(["Command", "Push the release commit to origin.", "git push origin main"])
  expect(plain(d.choices)).toEqual({
    1: { label: "Yes, proceed", detail: "" },
    2: { label: "Yes, don't ask again", detail: "for commands that start with `git push`" },
    3: { label: "No, tell Codex what to do instead", detail: "" }
  })
})

const claudeBash = `Plan:
1. Build release binary
2. Publish artifact

\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
 Bash command

   npm run deploy -- --env staging
   Deploy staging build

 Do you want to proceed?
 \u276f 1. Yes
   2. Yes, and don't ask again for npm run deploy commands in /Users/dev/app
   3. No`
const claudeOpts = opts("Yes", "Yes, and don't ask again for npm run deploy commands in /Users/dev/app", "No")

test("Claude Bash permission, screen only (Mac case 4)", () => {
  const d = Q.detail(claudeBash, claudeOpts)
  expect([d.header, d.question]).toEqual(["Command", "Do you want to proceed?"])
  expect(d.code).toContain("npm run deploy -- --env staging")
  expect(d.choices[2].label).toBe("Yes, don't ask again")
  expect(d.choices[2].detail).toBe("for npm run deploy commands in /Users/dev/app")
})

test("a trust menu with numbered prose above it (Mac case 5)", () => {
  const d = Q.detail(`Notes:
1. First note
2. Second note

Quick safety check: Is this a project you created or one you trust?

Claude Code'll be able to read, edit, and execute files here.

Security guide

 \u276f No, exit
   Yes, I trust this folder

 Enter to confirm \u00b7 Esc to cancel`, opts("No, exit", "Yes, I trust this folder"))
  expect(d.question).toBe("Quick safety check: Is this a project you created or one you trust?")
  expect(d.code).toBe("")
})

test("a multi-select question under its tab bar (Mac case 6)", () => {
  const d = Q.detail(`\u2190  \u2612 Season  \u2610 Fruits  \u2714 Submit  \u2192

Which fruits do you like?

\u276f 1. [\u2714] Apple
         Crisp and sweet.
  2. [ ] Banana
         Soft.`, opts("[\u2714] Apple", "[ ] Banana"))
  expect(d.question).toBe("Which fruits do you like?")
})

test("Claude 2.1+ command between dashed rules, with a warning (Mac case 8)", () => {
  const dash = "\u254c".repeat(40)
  const d = Q.detail(`\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
 Bash command
 Run shell command
${dash}
 S=/tmp/work; rm -rf $S/gate
 instabox push lane $S/gate/changed.tgz /data/gate/changed.tgz
${dash}
 Dangerous rm operation targeting variable path
 \u26a0 Claude Code will automatically block this request in 0:42, to avoid holding up an unattended session

 Do you want to proceed?
 \u276f 1. Yes
   2. No`, opts("Yes", "No"))
  expect(d.header).toBe("Command")
  expect(d.code).toBe("S=/tmp/work; rm -rf $S/gate\ninstabox push lane $S/gate/changed.tgz /data/gate/changed.tgz")
  expect(d.question).toBe("Do you want to proceed?")
})

test("agy subagent approval card (Mac case 13)", () => {
  const rule = "\u2500".repeat(40)
  const d = Q.detail(`\u2502 self needs approval for Bash
\u2502 ${rule}
\u2502
\u2502 \u25cf Bash(gh pr edit 2455 --repo katalon-studio/ai-platform-private --add-reviewer sonkatalon)
\u2502
\u2502 ctrl+k approve \u00b7 alt+j manage
${rule}
>
${rule}
  \u25cf Agent(self \u00b7 Codebase Researcher)  needs approval
  \u25cf Agent(self \u00b7 Tests)                running
  ? for shortcuts`, opts("Approve (ctrl+k)", "Manage (alt+j)"))
  expect([d.header, d.question]).toEqual(["Subagent \u00b7 Bash", "self needs approval for Bash"])
  expect(d.code).toBe("gh pr edit 2455 --repo katalon-studio/ai-platform-private --add-reviewer sonkatalon")
  expect(plain(d.choices)).toEqual({ 1: { label: "Approve", detail: "ctrl+k" }, 2: { label: "Manage in terminal", detail: "alt+j" } })
})

test("agy subagent question card (Mac case 14)", () => {
  const rule = "\u2500".repeat(40)
  const d = Q.detail(`\u2502 research has a question
\u2502 ${rule}
\u2502
\u2502 Should we preserve backwards compatibility with v1 hooks?
\u2502
\u2502 ctrl+k answer \u00b7 alt+j manage
${rule}
>
${rule}
  ? for shortcuts`, opts("Answer (ctrl+k)", "Manage (alt+j)"))
  expect([d.header, d.question, d.code]).toEqual(["Subagent \u00b7 Question", "research: Should we preserve backwards compatibility with v1 hooks?", ""])
  expect(plain(d.choices[1])).toEqual({ label: "Open question picker", detail: "ctrl+k" })
})

test("pi's arrow list: the question above it, nothing else claimed", () => {
  const d = Q.detail(`  Earlier output

  Delete the build folder?
  This removes build/ and its 3 binaries.

  \u2192 Yes
    No, tell pi what to do

  \u2191\u2193 navigate \u2022 enter select \u2022 esc cancel`, opts("Yes", "No, tell pi what to do"))
  expect(d.question).toBe("Delete the build folder? This removes build/ and its 3 binaries.")
  expect([d.header, d.code]).toEqual(["", ""])
})

test("no choices on screen: nothing to read", () => {
  expect(Q.detail("just output\nmore output", opts("Yes"))).toBe(null)
  expect(Q.detail("", [])).toBe(null)
})

test("choice wording, as the Mac shortens it", () => {
  expect(plain(Q.choice("Yes, and don't ask again for rm commands in /tmp"))).toEqual({ label: "Yes, don't ask again", detail: "for rm commands in /tmp" })
  expect(plain(Q.choice("No, and tell Claude what to do differently (esc)"))).toEqual({ label: "No, tell Claude what to do instead", detail: "" })
  expect(plain(Q.choice("Yes (y)"))).toEqual({ label: "Yes", detail: "" })
})

const peekView = (options) => ({ pane: "t1", itemId: 7, question: "Do you want to proceed?", via: "reflexd", options })

test("view: the card gains the command, and each choice its two parts", () => {
  const v = peekView([
    { key: "1", label: "Yes", keys: null },
    { key: "2", label: "Yes, and don't ask again for npm run deploy commands in /Users/dev\u2026", full: "Yes, and don't ask again for npm run deploy commands in /Users/dev/app", keys: null },
    { key: "3", label: "No", keys: null }
  ])
  const out = Q.view(v, claudeBash)
  expect([out.header, out.question, out.note]).toEqual(["Command", "Do you want to proceed?", ""])
  expect(out.code).toContain("npm run deploy -- --env staging")
  expect(plain(out.options.map((o) => [o.key, o.label, o.detail]))).toEqual([
    ["1", "Yes", ""],
    ["2", "Yes, don't ask again", "for npm run deploy commands in /Users/dev/app"],
    ["3", "No", ""]
  ])
  // The card Rail.peek made is left as it was.
  expect(v.options[1].label).toContain("\u2026")
  expect(v.header).toBeUndefined()
})

test("view: no screen yet, or one with no choices, keeps the card as it was", () => {
  const v = peekView([{ key: "1", label: "Yes", keys: null }, { key: "\u21e5", label: "Next", keys: null }])
  for (const s of ["", "no prompt here"]) {
    const out = Q.view(v, s)
    expect([out.header, out.code, out.note, out.question]).toEqual(["", "", "", "Do you want to proceed?"])
    expect(plain(out.options)).toEqual([{ key: "1", label: "Yes", detail: "" }, { key: "\u21e5", label: "Next", detail: "" }])
  }
  expect(Q.view(null, claudeBash)).toBe(null)
})

test("view: a multi-select question keeps the pane's last read while its item is replaced", () => {
  // Ticking a box re-asks and changes the item's id; the card keeps the
  // detail it already has (Asks.ask's isMulti) instead of blanking.
  const multi = {
    pane: "t1", itemId: 9, question: "Which of these?", via: "reflexd",
    options: [{ key: "1", label: "[ ] Tests", keys: null }, { key: "2", label: "[\u2714] Docs", keys: null }, { key: "\u21e5", label: "Next", keys: null }]
  }
  const read = { pane: "t1", item: 7, text: "the screen as it was" }
  expect(Q.boxes(multi)).toBe(true)
  expect(Q.boxes({ options: [{ key: "1", label: "Yes", keys: null }] })).toBe(false)
  expect(Q.boxes({ options: [{ key: "1", label: "[x] Tests", full: "[x] Tests", keys: null }] })).toBe(true)
  expect(Q.boxes(null)).toBe(false)
  expect(Q.screenOf(multi, read)).toBe("the screen as it was")
  // A new prompt falls back at once; this item's own read, and only its pane's, is used.
  expect(Q.screenOf({ ...multi, options: [{ key: "1", label: "Yes", keys: null }] }, read)).toBe("")
  expect(Q.screenOf({ ...multi, itemId: 7 }, read)).toBe("the screen as it was")
  expect(Q.screenOf(multi, { ...read, pane: "t2" })).toBe("")
  expect(Q.screenOf(multi, { pane: "t1", item: 7, text: "" })).toBe("")
  expect(Q.screenOf(multi, null)).toBe("")
  expect(Q.screenOf(null, read)).toBe("")
})

test("bodyOf: the item's own text, by its id", () => {
  const inbox = [
    { id: 7, pane: "t1", body: "Command\nnpm run deploy -- --env staging\n\nRun this command?\n1. Yes\n2. No" },
    { id: 8, pane: "t9", body: 3 }
  ]
  expect(Q.bodyOf(inbox, 7)).toContain("npm run deploy")
  expect(Q.bodyOf(inbox, 8)).toBe("")
  expect(Q.bodyOf(inbox, 9)).toBe("")
  expect(Q.bodyOf(null, 7)).toBe("")
})

test("view: a long command is cut at MAX_CODE", () => {
  const long = "x".repeat(5000)
  const screen = claudeBash.replace("npm run deploy -- --env staging", long)
  const out = Q.view(peekView([{ key: "1", label: "Yes", keys: null }]), screen)
  expect(out.code.length).toBe(Q.MAX_CODE)
  expect(out.code.endsWith("\u2026")).toBe(true)
})

test("detail/view: Codex folder access prompt parses header, question, folder code, and note", () => {
  const opts = [
    { key: "1", label: "Trust and continue", keys: null },
    { key: "2", label: "Back to Agent Command Center", keys: null }
  ]
  const body = "Trust this folder?\n/mnt/hdd2/projects/reflex\nOnly trust folders you know."
  const d = Q.detail(body, opts)
  expect(plain(d)).toEqual({
    header: "Folder access",
    question: "Trust this folder?",
    code: "/mnt/hdd2/projects/reflex",
    note: "Only trust folders you know.",
    choices: {
      1: { label: "Trust and continue", detail: "" },
      2: { label: "Back to Agent Command Center", detail: "" }
    }
  })
  const v = Q.view(peekView(opts), body)
  expect(v.header).toBe("Folder access")
  expect(v.question).toBe("Trust this folder?")
  expect(v.code).toBe("/mnt/hdd2/projects/reflex")
  expect(v.note).toBe("Only trust folders you know.")
})

test("Write questions check file existence from reflex-question (#exists vs #missing)", () => {
  const existingCall = JSON.stringify({
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "tool_use", id: "tw1", name: "Write", input: { file_path: "/home/u/app/existing.txt", content: "one\ntwo" } }]
    }
  })
  const missingCall = JSON.stringify({
    type: "assistant",
    message: {
      role: "assistant",
      content: [{ type: "tool_use", id: "tw2", name: "Write", input: { file_path: "/home/u/app/new.txt", content: "one" } }]
    }
  })
  const text1 = `#file /home/u/.claude/projects/-work-app/z1.jsonl\n${existingCall}\n#exists /home/u/app/existing.txt\n`
  const text2 = `#file /home/u/.claude/projects/-work-app/z2.jsonl\n${missingCall}\n#missing /home/u/app/new.txt\n`

  const screen1 = "Write file /home/u/app/existing.txt\nDo you want to proceed?\n1. Yes\n2. No"
  const screen2 = "Write file /home/u/app/new.txt\nDo you want to proceed?\n1. Yes\n2. No"
  const v1 = Q.view({ pane: "t1", itemId: 1, question: "Do you want to proceed?", via: "reflexd", options: opts("Yes", "No") }, screen1, text1)
  const v2 = Q.view({ pane: "t1", itemId: 2, question: "Do you want to proceed?", via: "reflexd", options: opts("Yes", "No") }, screen2, text2)
  expect([v1.header, v1.question, v1.note]).toEqual(["Write", "Overwrite existing.txt?", "2 lines"])
  expect([v2.header, v2.question, v2.note]).toEqual(["Write", "Create new.txt?", "1 line"])
})

test("abbreviatingHome shortens $HOME paths and Peek QML wires choice preview, close footer, and selectable codeBox", () => {
  expect(Q.abbreviatingHome("/home/alice/repo/x.ts", "/home/alice")).toBe("~/repo/x.ts")
  expect(Q.abbreviatingHome("/home/alice", "/home/alice")).toBe("~")
  expect(Q.abbreviatingHome("/home/alice2/repo/x.ts", "/home/alice")).toBe("/home/alice2/repo/x.ts")
  expect(Q.abbreviatingHome("/tmp/other.ts", "/home/alice")).toBe("/tmp/other.ts")

  const call = [{ name: "Edit", input: { file_path: "/home/alice/app/src/main.ts", old_string: "a", new_string: "b" } }]
  const screen = "Edit file\nDo you want to proceed?\n1. Yes\n2. No"
  const out = Q.view({ pane: "t1", itemId: 1, question: "Do you want to proceed?", via: "reflexd", options: opts("Yes", "No") }, screen, call, "/home/alice")
  expect(out.code).toBe("~/app/src/main.ts")

  const peekQml = fs.readFileSync(new URL("../Peek.qml", import.meta.url), "utf8")
  // Bug 1: "Preview in terminal" lives inside the choice delegate words Column, not codeBox.
  const choiceStart = peekQml.indexOf("id: choiceRow")
  const askFooterStart = peekQml.indexOf("id: closeKeys")
  const previewAt = peekQml.indexOf('panel.t("peek.preview")')
  expect(previewAt).toBeGreaterThan(choiceStart)
  expect(previewAt).toBeLessThan(askFooterStart)
  // Bug 2: closeLabel/closeHit live inside askColumn footer right after closeKeys.
  expect(peekQml.indexOf("id: closeLabel")).toBeGreaterThan(askFooterStart)
  expect(peekQml.indexOf("id: closeHit")).toBeGreaterThan(askFooterStart)
  // Scrollable & selectable codeBox when expanded.
  expect(peekQml).toContain("Flickable {")
  expect(peekQml).toContain("TextEdit {")
  expect(peekQml).toContain("selectByMouse: true")
  expect(peekQml).toContain("textFormat: TextEdit.PlainText")
  // Restored Paper Boards 7, 13, 17.6 + Omarchy native Ui & qmllint fixes.
  expect(peekQml).toContain("stoppedColumn")
  expect(peekQml).toContain("emptyBox")
  expect(peekQml).not.toContain("decVeto")
  expect(peekQml).toContain("pinCap")
  expect(peekQml).toContain("gateRule")
  expect(peekQml).toContain("PanelSeparator")
  expect(peekQml).toContain("PanelToolTip")
  expect(peekQml).toContain("readonly property bool isLong:")
  expect(peekQml).not.toContain("readonly property bool long:")
})
