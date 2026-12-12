import { test, expect } from "bun:test"
import fs from "node:fs"
import vm from "node:vm"

// Question.js is a QML JavaScript library: load it the way the shell does,
// minus the pragma. The transcript lines here are Claude's own JSONL, one
// object per line, as linux/bin/reflex-question prints them after a
// "#file <path>" line (the Mac reads the same lines in Asks.pending).
const load = (file) => {
  const source = fs.readFileSync(new URL("../" + file, import.meta.url), "utf8").replace(/^\.pragma library\s*/, "")
  const sandbox = { module: { exports: {} } }
  vm.runInNewContext(source, sandbox, { filename: file })
  return sandbox.module.exports
}
const Q = load("Question.js")
const plain = (v) => JSON.parse(JSON.stringify(v))

const prompt = (text) => ({ type: "user", message: { role: "user", content: text } })
const call = (id, name, input) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } })
const answered = (id) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } })
const transcriptText = (ls, path = "/home/u/.claude/projects/-work-app/za1.jsonl") =>
  "#file " + path + "\n" + ls.map((o) => (typeof o === "string" ? o : JSON.stringify(o))).join("\n")

test("pending: a call with no answer waiting, an answered one gone, the list reset at your prompt", () => {
  const text = transcriptText([prompt("ship it"), call("t1", "Bash", { command: "npm run deploy" })])
  expect(plain(Q.pending(text))).toEqual([{ name: "Bash", input: { command: "npm run deploy" } }])
  expect(plain(Q.pending(transcriptText([prompt("ship it"), call("t1", "Bash", {}), answered("t1")])))).toEqual([])
  // Your last real prompt ends the list: a call from the turn before is not
  // waiting any more, and neither is anything its tool_result answered.
  const turns = transcriptText([call("old", "Bash", {}), prompt("do it again"), call("new", "Read", { file_path: "/x" })])
  expect(plain(Q.pending(turns)).map((c) => c.name)).toEqual(["Read"])
  // A sidechain's call is not this agent's question.
  const side = { ...call("s", "Bash", {}), isSidechain: true }
  expect(plain(Q.pending(transcriptText([prompt("a"), side])))).toEqual([])
  // An injected context block is not a prompt, so it does not reset the list.
  const meta = { ...prompt("Caveat: files changed on disk"), isMeta: true }
  expect(plain(Q.pending(transcriptText([call("a", "Bash", {}), meta]))).map((c) => c.name)).toEqual(["Bash"])
  expect(plain(Q.pending(""))).toEqual([])
})

test("transcript: one section per file, the agent's first, a cut line dropped", () => {
  const text =
    transcriptText([prompt("a"), call("a1", "Bash", { command: "one" })]) +
    "\n#file /home/u/.claude/projects/-work-app/za1/subagents/agent-1.jsonl\n" +
    // A real subagent line carries isSidechain: the file is read whole
    // (Asks.swift:196), while the same flag in the agent's own transcript is
    // another agent's call and is dropped (Asks.swift:108).
    JSON.stringify({ ...call("s1", "Edit", { file_path: "/x/y.ts" }), isSidechain: true })
  const files = Q.transcript(text)
  expect(files.map((f) => f.path)).toEqual([
    "/home/u/.claude/projects/-work-app/za1.jsonl",
    "/home/u/.claude/projects/-work-app/za1/subagents/agent-1.jsonl"
  ])
  expect(files.map((f) => f.lines.length)).toEqual([2, 1])
  // The first line of a tail the reader cut is not JSON; it is skipped, not fatal.
  expect(plain(Q.pending("#file /x.jsonl\n{\"type\":\"assis\n" + JSON.stringify(call("a", "Bash", {}))))).toEqual([{ name: "Bash", input: {} }])
  // A subagent's calls are read even though its file has no prompt of its own,
  // and every line in it is a sidechain.
  expect(plain(Q.pending(text)).map((c) => c.name)).toEqual(["Bash", "Edit"])
})

const options = (...labels) => labels.map((label, i) => ({ key: String(i + 1), label }))
// Claude's question card: the header chip, the question, the numbered
// choices with their descriptions, and the keys' hint bar.
const questionScreen = `\u2610 Approach

 How should the config be stored?

 \u276f 1. One JSON file
      A single config.json in the repo, read at start.
   2. Environment only
      Everything from env vars, nothing on disk.
   3. Both, file wins
      A file when it exists, env vars otherwise.

 Enter to select \u00b7 \u2191/\u2193 to navigate \u00b7 Esc to cancel`
const shown = options("One JSON file", "Environment only", "Both, file wins")

const twoQuestions = {
  name: "AskUserQuestion",
  input: {
    questions: [
      {
        question: "Which database should the service use?",
        header: "Database",
        options: [{ label: "Postgres" }, { label: "SQLite" }]
      },
      {
        question: "How should the config be stored?",
        header: "Approach",
        options: [
          { label: "One JSON file", description: "A single config.json in the repo, read at start." },
          { label: "Environment only", description: "Everything from env vars, nothing on disk." },
          { label: "Both, file wins", description: "A file when it exists, env vars otherwise.", preview: "a diagram of the merge order" }
        ]
      }
    ]
  }
}

test("askQuestion: the question whose choices and words are on screen, with its step", () => {
  const d = Q.askQuestion(twoQuestions.input, shown, questionScreen)
  expect([d.header, d.question]).toEqual(["Approach", "How should the config be stored?"])
  expect(plain(d.step)).toEqual({ n: 2, of: 2 })
  // The first question's choices are not on screen, so it is not this card.
  expect(plain(d.choices["1"])).toEqual({ label: "One JSON file", detail: "A single config.json in the repo, read at start.", preview: false })
  expect(plain(d.choices["3"])).toEqual({ label: "Both, file wins", detail: "A file when it exists, env vars otherwise.", preview: true })
  // A single question has no step to show.
  const one = Q.askQuestion({ questions: [twoQuestions.input.questions[1]] }, shown, questionScreen)
  expect(one.step).toBe(null)
  // A choice whose label the screen does not offer cannot be pressed here.
  expect(Q.askQuestion(twoQuestions.input, options("Something else"), questionScreen)).toBe(null)
})

test("askTool: a Bash call's own description, command and choice wording", () => {
  const perm = options("Yes", "Yes, and don't ask again for npm run deploy commands in /home/u/app", "No")
  const d = Q.askTool({ name: "Bash", input: { command: "npm run deploy -- --env staging", description: "Deploy the staging build" } }, perm)
  expect([d.header, d.question, d.code]).toEqual(["Command", "Deploy the staging build", "npm run deploy -- --env staging"])
  expect(plain(d.choices["2"])).toEqual({ label: "Yes, don't ask again", detail: "for npm run deploy commands in /home/u/app" })
  // No description on the call: the generic question, as before.
  expect(Q.askTool({ name: "Bash", input: { command: "git push" } }, options("Yes")).question).toBe("Run this command?")
})

test("askTool: what an Edit adds and removes, a Write's line count", () => {
  const edit = Q.askTool({
    name: "Edit",
    input: { file_path: "/home/u/app/src/App.ts", old_string: "a\nb", new_string: "a\nb\nc\nd" }
  }, options("Yes", "No"))
  expect([edit.header, edit.question, edit.code]).toEqual(["Edit", "Edit App.ts?", "/home/u/app/src/App.ts"])
  expect(edit.note).toBe("+4 \u22122")
  // MultiEdit counts every edit's lines.
  const multi = Q.askTool({
    name: "MultiEdit",
    input: { file_path: "/x/y.ts", edits: [{ old_string: "a", new_string: "a\nb" }, { old_string: "c\nd\ne", new_string: "c" }] }
  }, options("Yes"))
  expect(multi.note).toBe("+3 \u22124")
  // An empty side is 0 lines, as on the Mac: deleting a block, inserting into nothing.
  const del = Q.askTool({ name: "Edit", input: { file_path: "/x/y.ts", old_string: "a\nb\nc", new_string: "" } }, options("Yes"))
  expect(del.note).toBe("+0 \u22123")
  const ins = Q.askTool({ name: "Edit", input: { file_path: "/x/y.ts", old_string: "", new_string: "a\nb" } }, options("Yes"))
  expect(ins.note).toBe("+2 \u22120")
  const write = Q.askTool({ name: "Write", input: { file_path: "/home/u/app/new.txt", content: "one\ntwo\nthree" } }, options("Yes"))
  expect([write.header, write.question, write.note]).toEqual(["Write", "Write new.txt?", "3 lines"])
  expect(Q.askTool({ name: "Write", input: { file_path: "/x/one.txt", content: "one" } }, options("Yes")).note).toBe("1 line")
})

test("askTool: Fetch, Search, Plan and an MCP tool", () => {
  const fetch = Q.askTool({ name: "WebFetch", input: { url: "https://docs.example.com/a/b?q=1" } }, options("Yes"))
  expect([fetch.header, fetch.question, fetch.code]).toEqual(["Fetch", "Fetch docs.example.com?", "https://docs.example.com/a/b?q=1"])
  expect(Q.askTool({ name: "WebSearch", input: { query: "qml positioners" } }, options("Yes")).question).toBe("Search the web?")
  // A plan is markdown, so it reaches the card as prose (Replies.plain): no
  // "##" heading marks and no list marker of markdown's own.
  const plan = Q.askTool({ name: "ExitPlanMode", input: { plan: "## Steps\n1. Do it" } }, options("Yes", "No"))
  expect([plan.header, plan.question, plan.code]).toEqual(["Plan", "Start on this plan?", "Steps\n1. Do it"])
  expect(Q.plainMd("**One** plan\n\n```\ncode\n```\n- a step")).toBe("One plan\n\u2022 a step")
  const mcp = Q.askTool({ name: "mcp__github__create_issue", input: { title: "Bug", description: "File the bug" } }, options("Yes"))
  expect([mcp.header, mcp.question]).toEqual(["Tool", "File the bug"])
  expect(mcp.code).toContain('"title":"Bug"')
})

test("askPermission: the call whose command is on screen, the plan for a proceed", () => {
  const calls = [
    { name: "Read", input: { file_path: "/x" } },
    { name: "Bash", input: { command: "npm run deploy -- --env staging" } },
    { name: "Bash", input: { command: "rm -rf /" } }
  ]
  expect(Q.askPermission(calls, "   npm run deploy -- --env\n staging").input.command).toBe("npm run deploy -- --env staging")
  // Only one call could be asking: it is that one, whatever the screen says.
  expect(Q.askPermission([{ name: "Edit", input: { file_path: "/x/y.ts" } }], "Do you want to proceed?").name).toBe("Edit")
  // Several, none on screen: a plain "proceed" is the plan.
  const plan = [
    { name: "ExitPlanMode", input: { plan: "steps" } },
    { name: "Bash", input: { command: "rm -rf /" } }
  ]
  expect(Q.askPermission(plan, "Would you like to proceed?").name).toBe("ExitPlanMode")
  expect(Q.askPermission(plan, "Do you want to proceed?")).toBe(null)
})

const peekView = (voptions, question) => ({ pane: "t1", itemId: 7, question, via: "reflexd", options: voptions })

test("view: a Claude question read from its file, with the step and its preview", () => {
  const v = peekView(shown.map((o) => ({ key: o.key, label: o.label, keys: null })), "How should the config be stored?")
  const out = Q.view(v, questionScreen, [twoQuestions])
  expect([out.header, out.question]).toEqual(["Approach", "How should the config be stored?"])
  expect(plain(out.step)).toEqual({ n: 2, of: 2 })
  expect(plain(out.options.map((o) => [o.key, o.label, o.detail, o.detail === "" ? null : o.preview]))).toEqual([
    ["1", "One JSON file", "A single config.json in the repo, read at start.", null],
    ["2", "Environment only", "Everything from env vars, nothing on disk.", null],
    ["3", "Both, file wins", "A file when it exists, env vars otherwise.", true]
  ])
  // The same card with the reader's text instead of the parsed calls: one
  // transcript line as reflex-question prints it (an assistant's tool_use), a
  // bare call being a shape its awk filter never emits.
  const fromText = Q.view(v, questionScreen, transcriptText([call("q1", "AskUserQuestion", twoQuestions.input)]))
  expect(plain(fromText.step)).toEqual({ n: 2, of: 2 })
  expect(fromText.options[2].preview).toBe(true)
})

test("view: a permission read from its file, screen keys kept", () => {
  const perm = options("Yes", "Yes, and don't ask again for npm run deploy commands in /home/u/app", "No")
  const screen = `\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\n Bash command

   npm run deploy -- --env staging
   Deploy staging build

 Do you want to proceed?
 \u276f 1. Yes
   2. Yes, and don't ask again for npm run deploy commands in /home/u/app
   3. No`
  const v = peekView(perm.map((o) => ({ key: o.key, label: o.label, full: o.label, keys: null })), "Do you want to proceed?")
  const calls = [{ name: "Bash", input: { command: "npm run deploy -- --env staging", description: "Deploy the staging build" } }]
  const out = Q.view(v, screen, calls)
  expect([out.header, out.question]).toEqual(["Command", "Deploy the staging build"])
  expect(out.code).toBe("npm run deploy -- --env staging")
  expect(out.step).toBe(null)
  expect(plain(out.options[1])).toEqual({ key: "2", label: "Yes, don't ask again", detail: "for npm run deploy commands in /home/u/app", keys: null })
})

test("view: a file that says nothing leaves the screen doing the reading", () => {
  const perm = options("Yes", "Yes, and don't ask again for npm run deploy commands in /home/u/app", "No")
  const screen = `\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\n Bash command

   npm run deploy -- --env staging
   Deploy staging build

 Do you want to proceed?
 \u276f 1. Yes
   2. Yes, and don't ask again for npm run deploy commands in /home/u/app
   3. No`
  const v = peekView(perm.map((o) => ({ key: o.key, label: o.label, full: o.label, keys: null })), "Do you want to proceed?")
  // A call the screen's prompt is not about (a Read, which never asks) is
  // not turned into a card; the screen is.
  const out = Q.view(v, screen, [{ name: "Read", input: { file_path: "/x" } }])
  expect([out.header, out.question]).toEqual(["Command", "Do you want to proceed?"])
  expect(out.options[1].detail).toBe("for npm run deploy commands in /home/u/app")
  // Neither a screen nor a file: the card Rail.peek made stays as it was.
  expect(plain(Q.view(v, "", []).options[0])).toEqual({ key: "1", label: "Yes", detail: "", keys: null })
})
