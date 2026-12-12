.pragma library

// What Jev should know beyond the one request in front of it: where your
// last few requests went, so "also add tests there" lands where the last
// one did, and where you overrode TypeSafe's pick, so a similar request
// goes where you sent it next time. The Mac's Memory.swift, ported.
//
// Pure functions, no Qt: tests/memory.test.mjs runs them under bun. The
// store is a plain object ({ sends, corrections }) that Service.qml keeps
// in <data>/memory.json through a FileView, as the Mac keeps memory.json in
// its support folder. It is a few KB at most, and Jev reads it as a few
// lines with the rest of the state (reflexd's route.ts puts a `memory`
// section in the prompt; only the client has to fill it in).
//
// The lines are written for Jev, not for you, so they stay in English like
// the rest of that request, as the Mac's do.

// The whole file stays small: the Mac's caps (Memory.sent/corrected).
var MAX_SENDS = 40
var MAX_CORRECTIONS = 200

// What goes in a request: the newest sends of the past six hours, at most
// four, and up to three corrections for similar words (Memory.context).
var WINDOW_MS = 6 * 3600 * 1000
var CONTEXT_SENDS = 4
var SIMILAR = 3

// The Mac stores the words as they were typed; a pasted file would bloat
// memory.json, so each text is kept to its first 1000 characters.
var MAX_TEXT = 1000

// A word of three letters or more, without the words every request has
// (Memory.stop, as is).
function setOf(list) {
  var s = Object.create(null)
  for (var i = 0; i < list.length; i++) s[list[i]] = true
  return s
}

var STOP = setOf([
  "the", "and", "for", "with", "that", "this", "these", "those", "there", "here", "then", "than",
  "can", "you", "your", "please", "could", "would", "should", "will", "just", "also", "again",
  "same", "now", "some", "any", "all", "but", "not", "are", "was", "were", "has", "have", "had",
  "its", "into", "from", "out", "about", "what", "why", "how", "when", "where", "which", "who",
  "let", "lets", "make", "add", "fix", "update", "change", "check", "run", "use", "get", "set",
  "new", "one", "more", "too", "very", "really", "still", "need", "want", "like", "via"
])

// An empty store.
function empty() {
  return { sends: [], corrections: [] }
}

// A copy of the store's two lists, never the caller's arrays.
function copy(store) {
  return { sends: listOf(store, "sends").slice(), corrections: listOf(store, "corrections").slice() }
}

function listOf(store, key) {
  return store && Array.isArray(store[key]) ? store[key] : []
}

// A stored string: trimmed, and no longer than a text.
function clipText(text) {
  return String(text === undefined || text === null ? "" : text).replace(/\s+/g, " ").trim().slice(0, MAX_TEXT)
}

// The words that say what a request is about (Memory.tokens): lowercased,
// three letters or more, a plural's trailing "s" off, without the words
// every request has. Not the folder-naming words in Ask.suggestedName:
// that list is about names, this one about meaning.
function tokens(text) {
  var s = String(text === undefined || text === null ? "" : text).toLowerCase()
  var out = []
  var seen = Object.create(null)
  var word = ""
  for (var i = 0; i <= s.length; i++) {
    var ch = i < s.length ? s.charAt(i) : " "
    if (isWordChar(ch)) {
      word += ch
      continue
    }
    var t = tokenOf(word)
    word = ""
    if (t === "" || seen[t] === true) continue
    seen[t] = true
    out.push(t)
  }
  return out
}

// A letter or a number in any script (Swift's isLetter/isNumber): ASCII by
// its own test, anything else by lowercasing to something else.
function isWordChar(ch) {
  return /[A-Za-z0-9]/.test(ch) || ch.toLowerCase() !== ch.toUpperCase()
}

function tokenOf(word) {
  if (word.length < 3 || STOP[word] === true) return ""
  if (word.length > 4 && word.charAt(word.length - 1) === "s" && word.slice(-2) !== "ss") return word.slice(0, -1)
  return word
}

// Corrections whose request shares enough words with this one: two, or one
// when either side is that short. The closest first, then the newest, at
// most `limit` (Memory.similar).
function similar(store, request, limit) {
  var words = tokens(request)
  if (words.length === 0) return []
  var list = listOf(store, "corrections")
  var keep = []
  for (var i = 0; i < list.length; i++) {
    var theirs = tokens(list[i].text)
    var shared = 0
    for (var j = 0; j < words.length; j++) if (theirs.indexOf(words[j]) >= 0) shared++
    var needed = Math.min(words.length, theirs.length) <= 2 ? 1 : 2
    if (shared >= needed) keep.push({ c: list[i], n: shared, i: i })
  }
  keep.sort(function (a, b) { return a.n !== b.n ? b.n - a.n : b.i - a.i })
  var max = typeof limit === "number" && limit > 0 ? limit : SIMILAR
  return keep.slice(0, max).map(function (e) { return e.c })
}

// The lines reflexd puts under "What the user did before", for `request`:
// the newest four sends of the past six hours, then up to three corrections
// for similar words. "" when there is nothing worth saying (Memory.context).
function context(store, request, now) {
  var at = Number(now) || 0
  var out = ""
  // The newest four, then the window: an old send never misleads a new
  // request. (The Mac's prefix(4) comes before its age check.)
  var sends = listOf(store, "sends").slice(-CONTEXT_SENDS).reverse()
  for (var i = 0; i < sends.length; i++) {
    if (at - sends[i].at >= WINDOW_MS) continue
    out += "Sent " + ago(sends[i].at, at) + ": " + quote(sends[i].text) + " \u2192 " + sends[i].target + "\n"
  }
  var cs = similar(store, request, SIMILAR)
  for (var j = 0; j < cs.length; j++) {
    out += "For " + quote(cs[j].text) + " routing suggested " + cs[j].jev + "; the user chose " + cs[j].chose + " instead\n"
  }
  return out
}

// A send: where these words went, kept newest last (Memory.sent).
function sent(store, text, target, now) {
  var words = clipText(text)
  var to = clipText(target)
  if (words === "" || to === "") return copy(store)
  var next = listOf(store, "sends").slice()
  next.push({ at: at0(now), text: words, target: to })
  return { sends: next.slice(-MAX_SENDS), corrections: listOf(store, "corrections").slice() }
}

// A correction: where TypeSafe suggested, and where you sent it instead
// (Memory.corrected).
function corrected(store, text, jev, chose, now) {
  var words = clipText(text)
  var suggested = clipText(jev)
  var picked = clipText(chose)
  if (words === "" || suggested === "" || picked === "") return copy(store)
  var next = listOf(store, "corrections").slice()
  next.push({ at: at0(now), text: words, jev: suggested, chose: picked })
  return { sends: listOf(store, "sends").slice(), corrections: next.slice(-MAX_CORRECTIONS) }
}

// Forget all routing memory (Memory.forget): learned corrections and
// recent sends together.
function forget() {
  return empty()
}

function at0(now) {
  var t = Number(now)
  return isFinite(t) && t > 0 ? t : Date.now()
}

// memory.json as this store, or an empty one for anything else that is not
// a file we wrote: a send needs a time, words and a target, a correction
// needs a time, words, TypeSafe's suggestion and your pick.
function parse(text) {
  var v = null
  try { v = JSON.parse(String(text || "")) } catch (e) { return empty() }
  if (!v || typeof v !== "object") return empty()
  var sends = []
  var rawSends = Array.isArray(v.sends) ? v.sends : []
  for (var i = 0; i < rawSends.length; i++) {
    var s = entry(rawSends[i], ["text", "target"])
    if (s) sends.push(s)
  }
  var corrections = []
  var rawCorrections = Array.isArray(v.corrections) ? v.corrections : []
  for (var j = 0; j < rawCorrections.length; j++) {
    var c = entry(rawCorrections[j], ["text", "jev", "chose"])
    if (c) corrections.push(c)
  }
  return { sends: sends.slice(-MAX_SENDS), corrections: corrections.slice(-MAX_CORRECTIONS) }
}

function entry(v, fields) {
  if (!v || typeof v !== "object") return null
  var at = typeof v.at === "number" && isFinite(v.at) ? v.at : NaN
  if (!(at > 0)) return null
  var out = { at: at }
  for (var i = 0; i < fields.length; i++) {
    var s = clipText(v[fields[i]])
    if (s === "") return null
    out[fields[i]] = s
  }
  return out
}

// "just now", "5 min ago", "3 h ago": how long ago a send went, as Jev
// reads it (Memory.ago).
function ago(at, now) {
  var s = Math.floor((Number(now) - Number(at)) / 1000)
  if (!(s >= 90)) return "just now"
  if (s < 3600) return Math.floor(s / 60) + " min ago"
  return Math.floor(s / 3600) + " h ago"
}

// "your words" on one line, 140 characters at most (Memory.quote). A line
// break becomes one space, as on the Mac, and so does a run of them.
function quote(text) {
  var t = String(text === undefined || text === null ? "" : text).replace(/\s+/g, " ")
  return "\"" + (t.length > 140 ? t.slice(0, 140) + "\u2026" : t) + "\""
}

// A folder with your home as "~", as Jev sees folders (Memory.short).
function short(path, home) {
  var p = String(path === undefined || path === null ? "" : path)
  var h = String(home === undefined || home === null ? "" : home).replace(/\/+$/, "")
  if (p !== "" && h !== "" && (p === h || p.indexOf(h + "/") === 0)) return "~" + p.slice(h.length)
  return p
}

// Where a request went, as Jev reads it (CommandBar.describe): the session's
// kind and folder, with its title when it has one.
function sessionTarget(kind, cwd, title, home) {
  var name = String(title === undefined || title === null ? "" : title).replace(/\s+/g, " ").trim()
  return "the " + (String(kind || "") || "agent") + " session in " + short(cwd, home) +
    (name === "" ? "" : " (\"" + (name.length > 80 ? name.slice(0, 80) + "\u2026" : name) + "\")")
}

// A folder to start a new session in, and the machine when it is not this
// one; path is as reflexd gives it, "vps:/home/u/x" there.
function folderTarget(kind, path, machine, home) {
  var m = String(machine === undefined || machine === null ? "" : machine)
  var p = String(path === undefined || path === null ? "" : path)
  var here = m !== "" && p.indexOf(m + ":") === 0 ? p.slice(m.length + 1) : p
  return "a new " + (String(kind || "") || "agent") + " session in " + short(here, home) + (m === "" ? "" : " on " + m)
}

// The new folder TypeSafe's "new" pick means, as the Mac words it.
function newFolderTarget() {
  return "a new project folder"
}

// An earlier conversation brought back, as Jev reads it (CommandBar.describe,
// case .resume): its harness, its title and its folder, on another machine
// when it was saved there.
function pastTarget(spec, title, cwd, machine, home) {
  var m = String(machine === undefined || machine === null ? "" : machine)
  var p = String(cwd === undefined || cwd === null ? "" : cwd)
  var here = m !== "" && p.indexOf(m + ":") === 0 ? p.slice(m.length + 1) : p
  var name = String(title === undefined || title === null ? "" : title).replace(/\s+/g, " ").trim()
  return "the earlier " + (String(spec || "") || "agent") + " conversation \"" +
    (name.length > 80 ? name.slice(0, 80) + "\u2026" : name) + "\" in " + short(here, home) +
    (m === "" ? "" : " on " + m)
}

if (typeof module !== "undefined") {
  module.exports = {
    MAX_SENDS: MAX_SENDS, MAX_CORRECTIONS: MAX_CORRECTIONS, WINDOW_MS: WINDOW_MS, CONTEXT_SENDS: CONTEXT_SENDS,
    SIMILAR: SIMILAR, MAX_TEXT: MAX_TEXT, STOP: STOP, empty: empty, copy: copy, tokens: tokens, similar: similar,
    context: context, sent: sent, corrected: corrected, forget: forget, parse: parse, clipText: clipText,
    ago: ago, quote: quote, short: short, sessionTarget: sessionTarget, folderTarget: folderTarget,
    newFolderTarget: newFolderTarget, pastTarget: pastTarget
  }
}
