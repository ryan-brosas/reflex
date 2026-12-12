import { test, expect } from "bun:test"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import vm from "node:vm"

// Memory.js is a QML JavaScript library: load it the way the shell does,
// minus the pragma, and test what it exports.
const source = fs.readFileSync(new URL("../Memory.js", import.meta.url), "utf8").replace(/^\.pragma library\s*/, "")
const sandbox = { module: { exports: {} } }
vm.runInNewContext(source, sandbox, { filename: "Memory.js" })
const M = sandbox.module.exports
const plain = (v) => JSON.parse(JSON.stringify(v))

const NOW = 1700000000000
const MIN = 60 * 1000
const HOUR = 60 * MIN

test("words: lowercased, three letters on, a plural's s off, filler dropped", () => {
  // "add", "to" and "the" say nothing about what a request is about; the
  // plural loses its "s", so an earlier "parser tests" matches this one.
  expect(M.tokens("Add tests to the parser")).toEqual(["test", "parser"])
  expect(M.tokens("parser tests")).toEqual(["parser", "test"])
  expect(M.tokens("parser parser PARSER")).toEqual(["parser"])
  expect(M.tokens("a ab abc")).toEqual(["abc"])
  expect(M.tokens("fix: the (rail)? broken!")).toEqual(["rail", "broken"])
  expect(M.tokens("also same here")).toEqual([])
  expect(M.tokens("2024 build")).toEqual(["2024", "build"])
  // A word of 4 letters keeps its s ("news"), and "ss" is no plural.
  expect(M.tokens("news boss process")).toEqual(["news", "boss", "process"])
  // Letters outside ASCII are words too, not separators.
  expect(M.tokens("Übersicht Änderungen")).toEqual(["übersicht", "änderungen"])
  expect(M.tokens("")).toEqual([])
  expect(M.tokens(null)).toEqual([])
})

const correction = (at, text, jev, chose) => ({ at, text, jev, chose })

test("similar: shared words, closest first, then the newest, at most three", () => {
  const store = {
    sends: [],
    corrections: [
      correction(NOW - 5 * HOUR, "add tests to the parser", "a new project folder", "the pi session in ~/proj"),
      correction(NOW - 2 * HOUR, "parser tests are flaky", "the claude session in ~/other", "the pi session in ~/proj"),
      correction(NOW - HOUR, "deploy the vps", "the pi session in ~/proj", "the claude session in ~/other")
    ]
  }
  // Both share "parser" and "test"; the newer of the two first.
  expect(plain(M.similar(store, "the parser tests")).map((c) => c.text))
    .toEqual(["parser tests are flaky", "add tests to the parser"])
  // Nothing in common: no correction, and no request means none either.
  expect(plain(M.similar(store, "renew the certificate"))).toEqual([])
  expect(plain(M.similar(store, ""))).toEqual([])
  expect(plain(M.similar(null, "parser tests"))).toEqual([])
  // A short request needs one shared word, not two: "min(words, theirs) <= 2".
  expect(plain(M.similar(store, "vps")).map((c) => c.text)).toEqual(["deploy the vps"])
  // Longer requests need two, so one shared word is not enough.
  const long = { sends: [], corrections: [correction(NOW, "the parser fails completely", "x", "y")] }
  expect(plain(M.similar(long, "parser build tests"))).toEqual([])
  expect(plain(M.similar({ sends: [], corrections: [correction(NOW, "the parser build fails", "x", "y")] }, "parser build tests")).length)
    .toBe(1)
})

test("similar: three at most, and the shared count beats the age", () => {
  const store = {
    sends: [],
    corrections: [
      correction(NOW - 4 * HOUR, "parser tests", "a", "b"),
      correction(NOW - 3 * HOUR, "parser tests", "a", "b"),
      correction(NOW - 2 * HOUR, "parser tests", "a", "b"),
      correction(NOW - HOUR, "parser tests", "a", "b")
    ]
  }
  const got = plain(M.similar(store, "parser tests"))
  expect(got.length).toBe(3)
  expect(got.map((c) => c.at)).toEqual([NOW - HOUR, NOW - 2 * HOUR, NOW - 3 * HOUR])
  // limit: fewer when asked for fewer.
  expect(plain(M.similar(store, "parser tests", 1)).map((c) => c.at)).toEqual([NOW - HOUR])
})

test("context: the newest four sends of six hours, then corrections for these words", () => {
  const store = {
    sends: [
      { at: NOW - 8 * HOUR, text: "too old", target: "the pi session in ~/old" },
      { at: NOW - 5 * HOUR, text: "fifth", target: "t5" },
      { at: NOW - 4 * HOUR, text: "fourth", target: "t4" },
      { at: NOW - 3 * HOUR, text: "third", target: "t3" },
      { at: NOW - 2 * HOUR, text: "second", target: "t2" },
      { at: NOW - 30 * MIN, text: "newest", target: "the pi session in ~/proj" }
    ],
    corrections: [
      correction(NOW - 3 * HOUR, "parser tests are flaky", "a new project folder", "the pi session in ~/proj"),
      correction(NOW - HOUR, "deploy the vps", "the pi session in ~/proj", "the claude session in ~/other")
    ]
  }
  // Newest first, four at most ("fifth" is 5 h old, so it is not one of the
  // newest four, whatever its age), then the correction for similar words.
  expect(M.context(store, "the parser tests", NOW)).toBe(
    'Sent 30 min ago: "newest" \u2192 the pi session in ~/proj\n' +
    'Sent 2 h ago: "second" \u2192 t2\n' +
    'Sent 3 h ago: "third" \u2192 t3\n' +
    'Sent 4 h ago: "fourth" \u2192 t4\n' +
    'For "parser tests are flaky" routing suggested a new project folder; the user chose the pi session in ~/proj instead\n'
  )
  // The same sends and no matching correction: sends only.
  expect(M.context(store, "renew the certificate", NOW).split("\n").filter((l) => l !== "").length).toBe(4)
  // Sends older than six hours never go, and nothing else is said.
  const old = { sends: [{ at: NOW - 7 * HOUR, text: "old", target: "t1" }], corrections: [] }
  expect(M.context(old, "anything at all", NOW)).toBe("")
  expect(M.context(M.empty(), "anything", NOW)).toBe("")
})

test("a send is remembered with where it went, and a correction with both places", () => {
  const one = M.sent(M.empty(), "add tests to the parser", "the pi session in ~/proj", NOW)
  expect(plain(one.sends)).toEqual([
    { at: NOW, text: "add tests to the parser", target: "the pi session in ~/proj" }
  ])
  // Newlines and runs of spaces go: it is one line for Jev.
  expect(plain(M.sent(M.empty(), "fix\n the   rail", "t1", NOW).sends[0].text)).toBe("fix the rail")
  // Nothing to remember is no send.
  expect(plain(M.sent(M.empty(), "   ", "t1", NOW))).toEqual({ sends: [], corrections: [] })
  expect(plain(M.sent(M.empty(), "words", "", NOW))).toEqual({ sends: [], corrections: [] })
  // The store it was given is left alone.
  const before = M.empty()
  M.sent(before, "a", "b", NOW)
  expect(plain(before)).toEqual({ sends: [], corrections: [] })

  const two = M.corrected(one, "add tests to the parser", "a new project folder", "the pi session in ~/proj", NOW)
  expect(plain(two.corrections)).toEqual([
    { at: NOW, text: "add tests to the parser", jev: "a new project folder", chose: "the pi session in ~/proj" }
  ])
  expect(plain(two.sends)).toEqual(plain(one.sends))
  expect(plain(M.corrected(M.empty(), "", "x", "y", NOW))).toEqual({ sends: [], corrections: [] })
  expect(plain(M.corrected(M.empty(), "a", "", "y", NOW))).toEqual({ sends: [], corrections: [] })
  expect(plain(M.corrected(M.empty(), "a", "x", " ", NOW))).toEqual({ sends: [], corrections: [] })
})

test("the file stays small: 40 sends, 200 corrections, the newest kept", () => {
  let s = M.empty()
  for (let i = 0; i < 45; i++) s = M.sent(s, "request " + i, "target " + i, NOW + i)
  expect(s.sends.length).toBe(40)
  expect(s.sends[0].text).toBe("request 5")
  expect(s.sends[39].text).toBe("request 44")
  for (let i = 0; i < 205; i++) s = M.corrected(s, "request " + i, "jev " + i, "chose " + i, NOW + i)
  expect(s.corrections.length).toBe(200)
  expect(s.corrections[0].text).toBe("request 5")
  expect(s.corrections[199].text).toBe("request 204")
  // A pasted file is clipped, not kept whole.
  expect(M.sent(M.empty(), "x".repeat(4000), "t1", NOW).sends[0].text.length).toBe(M.MAX_TEXT)
})

test("memory.json: what we wrote reads back, anything else is an empty store", () => {
  let s = M.sent(M.empty(), "add tests to the parser", "the pi session in ~/proj", NOW)
  s = M.corrected(s, "add tests to the parser", "a new project folder", "the pi session in ~/proj", NOW)
  expect(plain(M.parse(JSON.stringify(s)))).toEqual(plain(s))
  // Nothing there, not a file, not an object.
  expect(plain(M.parse(null))).toEqual({ sends: [], corrections: [] })
  expect(plain(M.parse(""))).toEqual({ sends: [], corrections: [] })
  expect(plain(M.parse("not json"))).toEqual({ sends: [], corrections: [] })
  expect(plain(M.parse("null"))).toEqual({ sends: [], corrections: [] })
  expect(plain(M.parse("[]"))).toEqual({ sends: [], corrections: [] })
  // A send needs its time, words and target; a correction its two places.
  const broken = {
    sends: [
      { text: "no time", target: "t1" },
      { at: 0, text: "time zero", target: "t1" },
      { at: "yesterday", text: "string time", target: "t1" },
      { at: NOW, text: "", target: "t1" },
      { at: NOW, text: "no target" },
      { at: NOW, text: "fine", target: "t1", extra: "dropped" },
      null,
      "nonsense"
    ],
    corrections: [{ at: NOW, text: "no jev", chose: "y" }, { at: NOW, text: "both", jev: "x", chose: "y" }]
  }
  expect(plain(M.parse(JSON.stringify(broken)))).toEqual({
    sends: [{ at: NOW, text: "fine", target: "t1" }],
    corrections: [{ at: NOW, text: "both", jev: "x", chose: "y" }]
  })
  // A file with more than the caps keeps the newest.
  const many = { sends: Array.from({ length: 60 }, (_, i) => ({ at: NOW + i, text: "s" + i, target: "t" })), corrections: [] }
  const read = M.parse(JSON.stringify(many))
  expect(read.sends.length).toBe(40)
  expect(read.sends[39].text).toBe("s59")
})

test("forget all: both lists, and nothing else", () => {
  let s = M.sent(M.empty(), "words", "t1", NOW)
  s = M.corrected(s, "words", "x", "y", NOW)
  expect(plain(M.forget(s))).toEqual({ sends: [], corrections: [] })
})

test("how long ago, on one line, with your home as ~", () => {
  expect(M.ago(NOW - 10 * 1000, NOW)).toBe("just now")
  expect(M.ago(NOW - 89 * 1000, NOW)).toBe("just now")
  expect(M.ago(NOW - 90 * 1000, NOW)).toBe("1 min ago")
  expect(M.ago(NOW - 59 * MIN, NOW)).toBe("59 min ago")
  expect(M.ago(NOW - HOUR, NOW)).toBe("1 h ago")
  expect(M.ago(NOW - 25 * HOUR, NOW)).toBe("25 h ago")
  // A clock that is ahead says nothing worse than "just now".
  expect(M.ago(NOW + 5000, NOW)).toBe("just now")

  expect(M.quote("add tests")).toBe('"add tests"')
  expect(M.quote("fix\n the\r\nrail")).toBe('"fix the rail"')
  expect(M.quote("x".repeat(141))).toBe('"' + "x".repeat(140) + "\u2026\"")
  expect(M.quote("")).toBe('""')

  expect(M.short("/home/me/proj", "/home/me")).toBe("~/proj")
  expect(M.short("/home/me", "/home/me/")).toBe("~")
  expect(M.short("/home/mex", "/home/me")).toBe("/home/mex")
  expect(M.short("/srv/x", "")).toBe("/srv/x")
  expect(M.short(null, "/home/me")).toBe("")
})

test("where a request went, in the words Jev reads", () => {
  expect(M.sessionTarget("pi", "/home/me/proj", "", "/home/me")).toBe("the pi session in ~/proj")
  expect(M.sessionTarget("claude", "/home/me/proj", "Fix the rail", "/home/me"))
    .toBe('the claude session in ~/proj ("Fix the rail")')
  expect(M.sessionTarget("pi", "/srv/x", "a\n  b", "/home/me")).toBe('the pi session in /srv/x ("a b")')
  expect(M.sessionTarget("", "/srv/x", "", "/home/me")).toBe("the agent session in /srv/x")
  expect(M.folderTarget("pi", "/home/me/new", "", "/home/me")).toBe("a new pi session in ~/new")
  expect(M.folderTarget("claude", "vps:/root/x", "vps", "/home/me")).toBe("a new claude session in /root/x on vps")
  expect(M.folderTarget("", "/srv/x", "", "")).toBe("a new agent session in /srv/x")
  expect(M.newFolderTarget()).toBe("a new project folder")
})

test("Service.qml watches external memory.json writes so rail sends never restore forgotten entries", () => {
  const serviceQml = fs.readFileSync(new URL("../Service.qml", import.meta.url), "utf8")
  expect(serviceQml).toMatch(/id:\s*memoryFile[\s\S]{0,220}?watchChanges:\s*true[\s\S]{0,220}?onLoaded:\s*root\.memory = Memory\.parse\(text\(\)\)[\s\S]{0,220}?onLoadFailed:\s*root\.memory = Memory\.empty\(\)[\s\S]{0,220}?onFileChanged:\s*reload\(\)/)
  expect(serviceQml).toMatch(/function onOpenedChanged\(\)\s*\{[\s\S]{0,180}?if \(root\.askOpen\)[\s\S]{0,180}?memoryFile\.reload\(\)/)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memory-watch-"))
  try {
    const dataDir = path.join(dir, "data")
    const queueDir = path.join(dataDir, "actions", "queue")
    const doneDir = path.join(dataDir, "actions", "done")
    fs.mkdirSync(queueDir, { recursive: true })
    const memPath = path.join(dataDir, "memory.json")
    const runnerPath = new URL("../../../bin/reflex-actions", import.meta.url).pathname

    const initial = {
      sends: [
        { at: NOW - 2000, text: "old one", target: "the pi session in ~/a" },
        { at: NOW - 1000, text: "keep two", target: "the pi session in ~/b" }
      ],
      corrections: [
        { at: NOW - 1500, text: "old corr", jev: "a new project folder", chose: "the pi session in ~/a" }
      ]
    }
    fs.writeFileSync(memPath, JSON.stringify(initial) + "\n")

    // External memoryRemove drops send:0; reloading before the next rail send keeps only keep two + new send.
    fs.writeFileSync(
      path.join(queueDir, "1000000000000001.json"),
      JSON.stringify({ id: "1000000000000001", action: "memoryRemove", args: ["send:0"], at: 1, local: true })
    )
    execFileSync(runnerPath, [], { env: { ...process.env, REFLEX_DATA: dataDir } })
    expect(JSON.parse(fs.readFileSync(path.join(doneDir, "1000000000000001.json"), "utf8")).ok).toBe(true)

    let reloaded = M.parse(fs.readFileSync(memPath, "utf8"))
    let afterSend = M.sent(reloaded, "fresh after remove", "the pi session in ~/c", NOW)
    fs.writeFileSync(memPath, JSON.stringify(afterSend) + "\n")
    expect(afterSend.sends.map((s) => s.text)).toEqual(["keep two", "fresh after remove"])
    expect(afterSend.corrections.length).toBe(1)

    // External memoryForget clears memory.json; reloading before the next rail send does not bring old entries back.
    fs.writeFileSync(
      path.join(queueDir, "1000000000000002.json"),
      JSON.stringify({ id: "1000000000000002", action: "memoryForget", args: [], at: 2, local: true })
    )
    execFileSync(runnerPath, [], { env: { ...process.env, REFLEX_DATA: dataDir } })
    expect(JSON.parse(fs.readFileSync(path.join(doneDir, "1000000000000002.json"), "utf8")).ok).toBe(true)

    reloaded = M.parse(fs.readFileSync(memPath, "utf8"))
    expect(plain(reloaded)).toEqual({ sends: [], corrections: [] })
    const postForgetSend = M.sent(reloaded, "fresh after forget", "the pi session in ~/d", NOW + 1000)
    fs.writeFileSync(memPath, JSON.stringify(postForgetSend) + "\n")
    expect(plain(postForgetSend)).toEqual({
      sends: [{ at: NOW + 1000, text: "fresh after forget", target: "the pi session in ~/d" }],
      corrections: []
    })
    const ctx = M.context(postForgetSend, "old corr", NOW + 2000)
    expect(ctx).toContain("fresh after forget")
    expect(ctx).not.toContain("old one")
    expect(ctx).not.toContain("keep two")
    expect(ctx).not.toContain("old corr")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
