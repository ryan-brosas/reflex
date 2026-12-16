// What a waiting agent asks, read from the bottom of its screen, for the web
// feed's live prompt card (G-feed-reel). A browser port of the rail's reading
// (linux/plugin/reflex.rail/Question.js: detail, choice, canonicalHeader),
// which is itself a port of the Mac's app/Sources/Reflex/Asks.swift. The rail
// keeps its copy behind `.pragma library`, which only QML understands, so the
// browser gets this one: the same algorithm and the same limits, because a
// card that worded the ask differently from Peek would be two readings of one
// prompt. `detail` is what Asks.fromScreen(item, body) is on the Mac
// (InboxView.swift:2052): the ask header, the question, the command, a note and
// each choice in fewer words with the rest under it.
//
//   var d = ReflexQuestion.view(item.body, item.options)
//   // { header: "Subagent · Bash", question: "...", code: "...", note: "",
//   //   choices: { "1": { label: "Yes, don't ask again", detail: "for npm" } } }
//
// item.body is the screen reflexd saved for that prompt and item.options are
// its [{key, label}]; view is null when nothing at the bottom of the screen
// asks anything, and the card falls back to InboxText.gist(item.body) then.

(function (root) {
var BORDER = "\u2502\u2503\u2551\u256d\u256e\u2570\u256f"
var RULE = "\u2500\u2501\u2550-_\u254c\u2504"
var NUM_MARKERS = "\u276f>\u203a\u25b6\u25cf"
var ARROW_MARKERS = "\u276f>\u203a\u25b6\u2192"
var MAX_CODE = 2000
var MAX_QUESTION = 600
var MAX_LABEL = 120
var MAX_DETAIL = 240
var MAX_HEADER = 40
var MAX_NOTE = 240

function has(set, ch) { return ch !== undefined && ch !== "" && set.indexOf(ch) >= 0 }
function ws(s) { return String(s).replace(/^[ \t]+|[ \t]+$/g, "") }

// ANSI colour codes out (String.bare on the Mac).
function bare(s) { return String(s === undefined || s === null ? "" : s).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "") }

function stripBoxKeepIndent(s) {
  var c = String(s)
  var end = c.length
  while (end > 0 && ("\r \t".indexOf(c.charAt(end - 1)) >= 0 || has(BORDER, c.charAt(end - 1)))) end--
  c = c.slice(0, end)
  var lead = 0
  while (lead < c.length && c.charAt(lead) === " ") lead++
  if (lead < c.length && has(BORDER, c.charAt(lead))) {
    c = c.slice(lead)
    while (c.length && has(BORDER, c.charAt(0))) c = c.slice(1)
  }
  return c
}

function stripBox(s) { return ws(stripBoxKeepIndent(s)) }

function every(t, set) {
  for (var i = 0; i < t.length; i++) if (!has(set, t.charAt(i))) return false
  return true
}

function isRule(t) { return t.length >= 4 && every(t, RULE) }
function isDashedRule(t) { return t.length >= 4 && every(t, "\u254c\u2504") }

function isTabBar(t) {
  return t.indexOf("\u2610") >= 0 || t.indexOf("\u2612") >= 0 || t.indexOf("\u2714 Submit") >= 0 || t.indexOf("\u2190") === 0
}

var BOUNDARIES = ["\u25cf ", "\u2022 ", "\u25e6 ", "\u25b8 ", "\u23fa ", "\u273b ", "\u273d ", "\u2736 ", "\u2733 ", "\u2722 ", "\u23bf ", "\u23f5"]

function isTranscriptBoundary(t) {
  for (var i = 0; i < BOUNDARIES.length; i++) if (t.indexOf(BOUNDARIES[i]) === 0) return true
  return t === "\u276f" || t.indexOf("\u276f ") === 0
}

function isShortHeader(t) {
  if (!t || t.length > 32) return false
  if (isRule(t) || isTabBar(t) || isTranscriptBoundary(t)) return false
  if (parseNumberedOption(t)) return false
  if (t.split(/\s+/).filter(function (w) { return w !== "" }).length > 4) return false
  if (has("\u25cf\u2022\u25e6\u25b8\u23fa\u273b\u276f>\u203a$-*#", t.charAt(0))) return false
  if (has(".?:,;", t.charAt(t.length - 1))) return false
  return true
}

function parseNumberedOption(line) {
  var t = stripBox(line)
  if (!t) return null
  var marked = false
  if (has(NUM_MARKERS, t.charAt(0))) {
    marked = true
    t = ws(t.slice(1))
  }
  if (t.length < 3 || !/^[1-9][.)] /.test(t)) return null
  return { num: t.charCodeAt(0) - 48, marked: marked, label: ws(t.slice(3)) }
}

function capFirst(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s }

function parseHotkeyBar(lines, idx) {
  var cleaned = stripBox(lines[idx]).replace(/\s+\(?(?:\+\d+\s+more|\d+\/\d+)\)?$/i, "")
  var lower = cleaned.toLowerCase()
  if (!cleaned || lower.indexOf("ctrl+k") < 0 || lower.indexOf("alt+j") < 0) return null
  var segs = cleaned.split(/[\u00b7\u2022|]/).map(ws).filter(function (s) { return s !== "" })
  if (segs.length < 2) return null
  var firstLabel = null
  var ctrlK = false
  var altJ = false
  for (var i = 0; i < segs.length; i++) {
    var m = /^(\S+)\s+(.+)$/.exec(segs[i])
    if (!m) {
      if (/^\(?(?:\+?\d+\s*(?:more|pending|waiting|alerts?)|\d+\/\d+)\)?$/i.test(segs[i])) continue
      return null
    }
    var key = m[1].toLowerCase()
    var verb = ws(m[2])
    if (!verb || !/^(?:(?:ctrl|alt|shift|meta)\+[a-z0-9]|esc|enter|tab)$/.test(key)) return null
    if (key === "ctrl+k") ctrlK = true
    if (key === "alt+j") altJ = true
    if (firstLabel === null) firstLabel = capFirst(verb) + " (" + key + ")"
  }
  if (!ctrlK || !altJ || firstLabel === null) return null
  var b = alertBounds(lines, idx)
  return b ? { firstLabel: firstLabel, headerIndex: b.headerIndex } : null
}

// A bordered subagent alert (agy): "<agent> needs approval for <Tool>" or
// "<agent> has a question" up to 24 lines above its hotkey bar.
function alertBounds(lines, footer) {
  var lo = Math.max(0, footer - 24)
  for (var j = footer - 1; j >= lo; j--) {
    if (isRule(ws(lines[j]))) break
    var bt = stripBox(lines[j])
    var low = bt.toLowerCase()
    var r = low.indexOf(" has a question")
    if (r >= 0) {
      var who = ws(bt.slice(0, r))
      if (who) return { headerIndex: j, isQuestion: true, agent: who, tool: "" }
    }
    var p = low.indexOf(" needs approval for ")
    if (p >= 0) {
      var agent = ws(bt.slice(0, p))
      var tool = ws(bt.slice(p + " needs approval for ".length)).replace(/\s+(?:\(\+\d+\s+more\)|\d+\/\d+)$/i, "")
      if (agent && tool) return { headerIndex: j, isQuestion: false, agent: agent, tool: tool }
    }
  }
  return null
}

// An option's label without its multi-select box.
function bareLabel(s) {
  return ws(bare(s)).replace(/^\[[ \u2714\u2713xX\u00d7]\]\s*/, "")
}

function same(screen, record) {
  var s = String(screen).replace(/^[ \u2026.]+|[ \u2026.]+$/g, "")
  return s !== "" && (record === s || record.indexOf(s) === 0)
}

// Where the active choices are: the bottom-most numbered group, arrow menu
// or alert hotkey bar, preferring the one whose first choice is reflexd's.
function optionsAnchor(lines, options) {
  var groups = []
  var cur = null
  for (var i = 0; i < lines.length; i++) {
    var opt = parseNumberedOption(lines[i])
    if (!opt) continue
    if (opt.num === 1) {
      if (cur) groups.push(cur)
      cur = { start: i, end: i, marked: opt.marked, firstLabel: opt.label, count: 1 }
    } else if (cur && opt.num === cur.count + 1 && i - cur.end <= 10) {
      cur.end = i
      cur.marked = cur.marked || opt.marked
      cur.count++
    }
  }
  if (cur) groups.push(cur)
  var valid = groups.filter(function (g) { return g.count >= 2 || (g.count === 1 && g.marked) })

  var menus = []
  var col = -1
  var run = []
  function flush() {
    if (run.length >= 2 && run.filter(function (l) { return l.sel }).length === 1) {
      menus.push({ start: run[0].idx, end: run[run.length - 1].idx, firstLabel: run[0].text })
    }
    col = -1
    run = []
  }
  for (var k = 0; k < lines.length; k++) {
    var cleaned = stripBoxKeepIndent(lines[k])
    var lead = cleaned.length - cleaned.replace(/^ +/, "").length
    var t = ws(cleaned)
    if (!t || parseNumberedOption(lines[k])) {
      flush()
      continue
    }
    var ml = t.length >= 2 && has(ARROW_MARKERS, t.charAt(0)) && t.charAt(1) === " "
      ? { idx: k, col: lead + 2, text: ws(t.slice(2)), sel: true }
      : { idx: k, col: lead, text: t, sel: false }
    if (ml.col === col) run.push(ml)
    else {
      flush()
      col = ml.col
      run = [ml]
    }
  }
  flush()

  function after(idx) {
    var n = 0
    for (var a = idx + 1; a < lines.length; a++) if (stripBox(lines[a]) !== "") n++
    return n
  }

  var hot = []
  for (var h = lines.length - 1; h >= 0; h--) {
    if (after(h) > 16) break
    var hb = parseHotkeyBar(lines, h)
    if (hb) hot.unshift({ idx: h, firstLabel: hb.firstLabel })
  }

  function last(list, ok) {
    for (var x = list.length - 1; x >= 0; x--) if (ok(list[x])) return list[x]
    return null
  }

  var first = Array.isArray(options) && options.length ? options[0] : null
  if (first) {
    var want = bareLabel(first.label)
    var mNum = first.key === "1" ? last(valid, function (g) { var l = bareLabel(g.firstLabel); return same(l, want) || same(want, l) }) : null
    var mMenu = last(menus, function (m) { return same(m.firstLabel, want) || same(want, m.firstLabel) })
    var mHot = last(hot, function (o) { return same(o.firstLabel, want) || same(want, o.firstLabel) })
    var best = null
    if (mNum) best = { start: mNum.start, end: mNum.end }
    if (mMenu && (!best || mMenu.start > best.end)) best = { start: mMenu.start, end: mMenu.end }
    if (mHot && (!best || mHot.idx > best.end)) best = { start: mHot.idx, end: mHot.idx }
    if (best) return best
  }

  var lastMarked = last(valid, function (g) { return g.marked })
  var lastUnmarked = last(valid, function (g) { return !g.marked && after(g.end) <= 6 })
  var num = lastMarked && lastUnmarked ? (lastUnmarked.start > lastMarked.end ? lastUnmarked : lastMarked) : (lastMarked || lastUnmarked)
  var menu = last(menus, function (m) { return after(m.end) <= 8 })
  var lastHot = hot.length ? hot[hot.length - 1] : null
  if (menu && (!num || menu.start > num.end) && (!lastHot || menu.start > lastHot.idx)) return { start: menu.start, end: menu.end }
  if (num && (!lastHot || num.start > lastHot.idx)) return { start: num.start, end: num.end }
  if (lastHot) return { start: lastHot.idx, end: lastHot.idx }
  return null
}

// The block just above the choices, up to a rule (whose short title above it
// is the header), a tab bar or the transcript before it.
function extractSection(lines, optStart) {
  var got = []
  var ruleHeader = null
  var hitRule = false
  var startIndex = optStart
  var inDashed = false
  var i = optStart - 1
  while (i >= 0 && got.length < 40) {
    var raw = stripBoxKeepIndent(lines[i])
    var t = ws(raw)
    if (isDashedRule(t)) {
      if (inDashed) {
        inDashed = false
        got.unshift(raw)
        startIndex = i
        i--
        continue
      }
      // Claude Code 2.1+ puts a command between two "\u254c" rules: keep
      // walking past the inner box so its title stays in the section.
      var top = false
      var lo = Math.max(0, i - 35)
      for (var k = i - 1; k >= lo; k--) {
        var kt = stripBox(lines[k])
        if (isDashedRule(kt)) { top = true; break }
        if (isRule(kt) || isTabBar(kt) || isTranscriptBoundary(kt)) break
      }
      if (top) {
        inDashed = true
        got.unshift(raw)
        startIndex = i
        i--
        continue
      }
    }
    if (isRule(t)) {
      hitRule = true
      var j = i - 1
      while (j >= 0 && stripBox(lines[j]) === "") j--
      if (j >= 0 && isShortHeader(stripBox(lines[j]))) ruleHeader = stripBox(lines[j])
      break
    }
    if (!inDashed && (isTabBar(t) || isTranscriptBoundary(t))) break
    got.unshift(raw)
    startIndex = i
    i--
  }
  while (got.length && ws(got[0]) === "") {
    got.shift()
    startIndex++
  }
  while (got.length && ws(got[got.length - 1]) === "") got.pop()
  return { lines: got, startIndex: startIndex, ruleHeader: ruleHeader, hitRule: hitRule }
}

function splitParagraphs(lines) {
  var paras = []
  var cur = []
  for (var i = 0; i < lines.length; i++) {
    if (ws(lines[i]) === "") {
      if (cur.length) { paras.push(cur); cur = [] }
    } else cur.push(lines[i])
  }
  if (cur.length) paras.push(cur)
  return paras
}

function paragraphsOrIndentRuns(lines) {
  var paras = splitParagraphs(lines)
  if (paras.length !== 1) return paras
  var base = Math.min.apply(null, paras[0].map(indentOf))
  var out = []
  var deep = null
  for (var i = 0; i < paras[0].length; i++) {
    var d = indentOf(paras[0][i]) > base
    if (d !== deep) out.push([])
    deep = d
    out[out.length - 1].push(paras[0][i])
  }
  return out
}

function joinProse(lines) {
  return lines.map(ws).join(" ").replace(/\s+/g, " ").trim()
}

function indentOf(l) { return l.length - l.replace(/^ +/, "").length }

function dedent(lines) {
  var full = lines.filter(function (l) { return ws(l) !== "" })
  var min = full.length ? Math.min.apply(null, full.map(indentOf)) : 0
  return lines.map(function (l) { return ws(l) === "" ? "" : l.slice(Math.min(min, l.length)) }).join("\n").trim()
}

var GENERIC = ["run this command?", "do you want to proceed?", "proceed?", "allow this command?", "allow this action?",
  "would you like to run the following command?", "would you like to proceed?", "approve this command?"]

function isGenericPrompt(s) { return GENERIC.indexOf(String(s).trim().toLowerCase()) >= 0 }

function startsWith(s, p) { return s.indexOf(p) === 0 }

// A tool's own title as the card's header (Asks.canonicalHeader).
function canonicalHeader(raw) {
  if (raw === null || raw === undefined) return null
  var t = String(raw).trim()
  if (!t) return null
  var l = t.toLowerCase()
  if (l === "bash command" || l === "shell command" || l === "run command" || l === "command"
      || startsWith(l, "bash command (") || startsWith(l, "run command (")) return "Command"
  if (startsWith(l, "edit") || startsWith(l, "update file") || startsWith(l, "patch")) return "Edit"
  if (startsWith(l, "write") || startsWith(l, "create file")) return "Write"
  if (startsWith(l, "read file")) return "Read"
  if (startsWith(l, "webfetch") || startsWith(l, "fetch")) return "Fetch"
  if (startsWith(l, "websearch") || startsWith(l, "search")) return "Search"
  if (startsWith(l, "mcp") || l === "tool") return "Tool"
  return t
}

// A tool permission prompt is on screen (Asks.prompting).
var PROMPTING = ["Do you want to", "Would you like to proceed", "Would you like to run", "Would you like to make",
  "Would you like to allow", "Would you like to grant", "Do you want to approve", "Codex wants to edit",
  "Run this command?", "Requesting permission for:", "needs approval for", "needs permission for",
  "needs approval (asked by", "needs your approval", "Approval requested"]

function prompting(screen) {
  for (var i = 0; i < PROMPTING.length; i++) if (String(screen).indexOf(PROMPTING[i]) >= 0) return true
  return false
}

function stripPrefix(t, p) { return startsWith(t, p) ? t.slice(p.length) : null }

// A permission choice in fewer words, the rest under it: "Yes, and don't
// ask again for npm test commands in /x" -> "Yes, don't ask again" over
// "for npm test commands in /x". Claude, agy and Codex wordings.
function choice(label) {
  var t = ws(String(label)).replace(/\s*\((esc|shift\+tab|tab|[ypan])\)$/i, "")
  var rest = stripPrefix(t, "Yes, and don't ask again for ")
  if (rest !== null) return { label: "Yes, don't ask again", detail: "for " + rest }
  rest = stripPrefix(t, "Yes, and always allow in this conversation for ")
  if (rest !== null) return { label: "Yes, always allow in this conversation", detail: "for " + rest }
  rest = stripPrefix(t, "Yes, and always allow for ")
  if (rest !== null) {
    var persist = / \(Persist to settings\.json\)$/.test(rest)
    if (persist) rest = rest.slice(0, rest.length - " (Persist to settings.json)".length)
    return { label: persist ? "Yes, always allow (persist)" : "Yes, always allow", detail: "for " + rest }
  }
  if (startsWith(t, "No, and tell Claude what to do differently")) return { label: "No, tell Claude what to do instead", detail: "" }
  if (startsWith(t, "No, and tell Codex what to do differently")) return { label: "No, tell Codex what to do instead", detail: "" }
  return { label: t, detail: "" }
}

// Markdown as prose (Replies.plain): no code fences, tables, rules or
// emphasis marks; a list item on a line of its own, a paragraph joined.
// A plan is markdown, unlike a command, so the card flattens it first.
function plainMd(md) {
  var out = []
  var para = ""
  var code = false
  function flush() {
    if (para !== "") out.push(para)
    para = ""
  }
  var ls = String(md === undefined || md === null ? "" : md).split("\n")
  for (var i = 0; i < ls.length; i++) {
    var t = ws(ls[i])
    if (t.indexOf("```") === 0) { code = !code; flush(); continue }
    if (code) continue
    if (t === "" || t.charAt(0) === "|" || every(t, "-*_=")) { flush(); continue }
    while (t.charAt(0) === "#" || t.charAt(0) === ">") t = ws(t.slice(1))
    t = t.split("**").join("").split("__").join("").split("`").join("")
    var bullet = t.indexOf("- ") === 0 || t.indexOf("* ") === 0
    if (bullet || (/^[0-9]/.test(t) && t.indexOf(". ") >= 0 && t.slice(0, 4).indexOf(".") >= 0)) {
      flush()
      para = bullet ? "\u2022 " + t.slice(2) : t
      continue
    }
    para += para === "" ? t : " " + t
  }
  flush()
  var s = out.join("\n")
  return s.length > 1200 ? s.slice(0, 1200) : s
}

// agy: a bordered alert above its hotkey bar, and the commands each choice
// carries (Asks.parseSubagentAlert). The header is "Subagent \u00b7 <tool>",
// which is what the live card's badge shows.
function parseSubagentAlert(lines, footer, options) {
  if (!parseHotkeyBar(lines, footer)) return null
  var b = alertBounds(lines, footer)
  if (!b) return null
  var body = []
  var reason = []
  for (var i = b.headerIndex + 1; i < footer; i++) {
    var raw = stripBoxKeepIndent(lines[i])
    var t = ws(raw)
    if (!t || isRule(t)) continue
    if (t.toLowerCase().indexOf("reason:") === 0) {
      var r = ws(t.slice("reason:".length))
      if (r) reason.push(r)
      continue
    }
    body.push(raw)
  }
  var choices = {}
  var opts = Array.isArray(options) ? options : []
  for (var o = 0; o < opts.length; o++) {
    var lab = ws(bare(opts[o].label))
    var open = lab.lastIndexOf("(")
    if (open >= 0 && lab.charAt(lab.length - 1) === ")") {
      var verb = ws(lab.slice(0, open))
      var hint = lab.slice(open + 1, lab.length - 1).toLowerCase()
      if (hint === "ctrl+k") choices[opts[o].key] = { label: b.isQuestion ? "Open question picker" : verb, detail: hint }
      else if (hint === "alt+j") choices[opts[o].key] = { label: "Manage in terminal", detail: hint }
      else choices[opts[o].key] = { label: verb, detail: hint }
    } else choices[opts[o].key] = { label: lab, detail: "" }
  }
  if (b.isQuestion) {
    var said = joinProse(body)
    return { header: "Subagent \u00b7 Question", question: said ? b.agent + ": " + said : b.agent + " has a question", code: "", note: "", choices: choices }
  }
  var widths = body.map(function (l) { return l.replace(/\s+$/, "").length })
  var maxInner = widths.length ? Math.max.apply(null, widths) : 0
  var joined = ""
  for (var k = 0; k < body.length; k++) {
    var tk = ws(body[k])
    if (k === 0) { joined = tk; continue }
    var prev = ws(body[k - 1])
    var hitMargin = widths[k - 1] >= Math.max(50, maxInner - 6)
    if (hitMargin && has("/_.-:=", prev.charAt(prev.length - 1)) && /^[A-Za-z0-9\u00c0-\uffff._\/~=-]/.test(tk)) joined += tk
    else joined += " " + tk
  }
  var cleaned = ws(joined)
  var marks = ["\u25cf ", "\u23fa ", "\u2022 "]
  for (var m = 0; m < marks.length; m++) if (startsWith(cleaned, marks[m])) { cleaned = cleaned.slice(marks[m].length); break }
  var code = cleaned
  var lp = cleaned.indexOf("(")
  if (lp >= 0 && cleaned.charAt(cleaned.length - 1) === ")") {
    var fn = ws(cleaned.slice(0, lp)).toLowerCase()
    var inner = ws(cleaned.slice(lp + 1, cleaned.length - 1))
    var shells = ["bash", "command", "run", "run_command", "shell", "shell_command", "exec_command", "local_shell"]
    if (inner && (shells.indexOf(fn) >= 0 || fn === b.tool.toLowerCase())) code = inner
  }
  return {
    header: "Subagent \u00b7 " + b.tool, question: b.agent + " needs approval for " + b.tool,
    code: code, note: reason.length ? joinProse(reason) : "", choices: choices
  }
}

// agy: "Reason: ...", "Requesting permission for:" and the command, "Run this command?".
function parsePermissionBlock(lines, ruleHeader) {
  var reason = []
  var code = []
  var prompt = []
  var mode = "none"
  var sawPerm = false
  for (var i = 0; i < lines.length; i++) {
    var raw = lines[i]
    var t = ws(raw)
    if (!t) { mode = "none"; continue }
    var low = t.toLowerCase()
    if (startsWith(low, "reason:")) {
      mode = "reason"
      var r = ws(t.slice("reason:".length))
      if (r) reason.push(r)
      continue
    }
    if (startsWith(low, "requesting permission for:")) {
      sawPerm = true
      mode = "code"
      var c = ws(t.slice("requesting permission for:".length))
      if (c) code.push(c)
      continue
    }
    if (startsWith(t, "$ ") && !sawPerm) return null
    if (mode === "reason") {
      if (t.charAt(t.length - 1) === "?") { mode = "other"; prompt.push(t) } else reason.push(t)
    } else if (mode === "code") {
      if (t.charAt(t.length - 1) === "?" && !startsWith(raw, "  ")) { mode = "other"; prompt.push(t) } else code.push(raw)
    } else prompt.push(t)
  }
  if (!sawPerm && !(reason.length && ruleHeader !== null)) return null
  var why = reason.length ? joinProse(reason) : null
  var promptQ = prompt.length ? joinProse(prompt) : null
  var header = canonicalHeader(ruleHeader) || (promptQ && promptQ.toLowerCase().indexOf("command") >= 0 ? "Command" : "Permission")
  var out = { header: header, question: "", code: code.length ? dedent(code) : "", note: "" }
  if (why !== null) {
    if (promptQ === null || isGenericPrompt(promptQ)) out.question = why
    else { out.question = promptQ; out.note = why }
  } else out.question = promptQ !== null ? promptQ : (header === "Command" ? "Run this command?" : "Allow this action?")
  return out
}

// Codex: "Would you like to run the following command?", "Reason: ...", "$ <command>".
function parseDollarCommandBlock(lines, ruleHeader) {
  var paras = splitParagraphs(lines)
  var at = -1
  for (var i = paras.length - 1; i >= 0; i--) if (startsWith(ws(paras[i][0]), "$ ")) { at = i; break }
  if (at < 0) return null
  var cmd = paras[at].slice()
  cmd[0] = ws(cmd[0]).slice(2)
  var code = dedent(cmd)
  if (!code) return null
  var why = null
  var promptQ = null
  for (var p = 0; p < paras.length; p++) {
    if (p === at) continue
    var text = joinProse(paras[p])
    if (startsWith(text.toLowerCase(), "reason:")) {
      var r = ws(text.slice("reason:".length))
      if (r) why = r
    } else promptQ = text
  }
  var out = { header: canonicalHeader(ruleHeader) || "Command", question: "", code: code, note: "" }
  if (why !== null) {
    if (promptQ === null || isGenericPrompt(promptQ)) out.question = why
    else { out.question = promptQ; out.note = why }
  } else out.question = promptQ !== null ? promptQ : "Run this command?"
  return out
}

var KNOWN_TOOLS = ["bash command", "shell command", "run command", "command", "edit file", "update file", "write file",
  "create file", "read file", "webfetch", "websearch", "mcp"]

// Claude: a title ("Bash command", "Edit file x"), the command or file, then
// "Do you want to proceed?"; also 2.1+'s command between two dashed rules.
function parseTitledBlock(lines, ruleHeader) {
  var openDash = -1
  var closeDash = -1
  for (var i = 0; i < lines.length; i++) {
    if (isDashedRule(ws(lines[i]))) {
      if (openDash < 0) openDash = i
      closeDash = i
    }
  }
  if (openDash >= 0 && closeDash > openDash) {
    var above = lines.slice(0, openDash).map(ws).filter(function (l) { return l !== "" })
    var inside = lines.slice(openDash + 1, closeDash)
    var below = lines.slice(closeDash + 1)
    var header = canonicalHeader(above.length ? above[0] : null) || canonicalHeader(ruleHeader) || "Command"
    var desc = above.slice(1).filter(function (l) { return l.toLowerCase() !== "run shell command" })
    var code = dedent(inside)
    var belowParas = splitParagraphs(below).map(joinProse).filter(function (s) { return s !== "" })
    var promptQ = belowParas.length ? belowParas[belowParas.length - 1] : null
    var why = desc.length ? joinProse(desc) : null
    var notes = belowParas.length > 1 ? belowParas.slice(0, belowParas.length - 1) : []
    var question
    var note
    if (why !== null && (promptQ === null || isGenericPrompt(promptQ))) {
      question = why
      note = notes.join("\n")
    } else {
      question = promptQ !== null ? promptQ : (why !== null ? why : "Run this command?")
      note = (why !== null ? [why] : []).concat(notes).join("\n")
    }
    if (code) return { header: header, question: question, code: code, note: note }
  }

  var paras = paragraphsOrIndentRuns(lines)
  if (paras.length < 2) return null
  var firstText = joinProse(paras[0])
  var lastText = joinProse(paras[paras.length - 1])
  if (!lastText) return null
  var fl = firstText.toLowerCase()
  var known = KNOWN_TOOLS.some(function (k) { return fl === k || startsWith(fl, k + " ") })
  if (known) {
    var h = canonicalHeader(firstText) || canonicalHeader(ruleHeader)
    var mid = paras.slice(1, paras.length - 1)
    var c = ""
    if (mid.length) c = mid.map(dedent).join("\n\n")
    else {
      var titled = ["Edit file ", "Update file ", "Write file ", "Create file ", "Read file "]
      for (var p = 0; p < titled.length; p++) {
        if (startsWith(firstText, titled[p])) {
          var target = ws(firstText.slice(titled[p].length))
          if (target) c = target
        }
      }
    }
    return { header: h || "", question: lastText, code: c, note: "" }
  }
  var rh = canonicalHeader(ruleHeader)
  if (rh && lastText.charAt(lastText.length - 1) === "?") {
    return { header: rh, question: lastText, code: paras.slice(0, paras.length - 1).map(dedent).join("\n\n"), note: "" }
  }
  var titleFellOffTail = lines.every(function (l) { return ws(l) !== "" })
  if (titleFellOffTail && paras.length === 2 && indentOf(paras[0][0]) > indentOf(paras[1][0]) && lastText.charAt(lastText.length - 1) === "?") {
    return { header: "", question: lastText, code: dedent(paras[0]), note: "" }
  }
  return null
}

function questionParagraph(lines) {
  var paras = splitParagraphs(lines).map(joinProse).filter(function (s) { return s !== "" })
  if (!paras.length) return null
  var lastP = paras[paras.length - 1]
  if (lastP.charAt(lastP.length - 1) !== "?") {
    for (var i = paras.length - 1; i >= 0; i--) if (paras[i].charAt(paras[i].length - 1) === "?") return paras[i]
  }
  return lastP
}

// What the screen asks, or null: { header, question, code, note, choices }
// where choices maps an option key to { label, detail } when the card words
// it differently. options: reflexd's [{ key, label }].
function detail(screen, options) {
  var opts = Array.isArray(options) ? options : []
  function formatted(force) {
    var out = {}
    for (var i = 0; i < opts.length; i++) {
      var raw = bare(opts[i].label)
      var c = choice(raw)
      if (force || c.detail || c.label !== ws(raw)) out[opts[i].key] = c
    }
    return out
  }
  function full(p) {
    return { header: p.header || "", question: p.question, code: p.code || "", note: p.note || "", choices: formatted(true) }
  }
  if (String(screen || "").indexOf("Trust this folder?\n/") === 0 &&
    opts.length === 2 &&
    ws(bare(opts[0] && opts[0].label)) === "Trust and continue" &&
    ws(bare(opts[1] && opts[1].label)) === "Back to Agent Command Center") {
    var parts = String(screen).split("\n")
    return full({
      header: "Folder access",
      question: parts[0] || "Trust this folder?",
      code: parts[1] || "",
      note: parts.slice(2).join(" ").trim()
    })
  }
  var lines = String(screen || "").split("\n")
  var anchor = optionsAnchor(lines, options)
  if (!anchor) return null
  var sec = extractSection(lines, anchor.start)
  var isPerm = prompting(sec.lines.join("\n")) || sec.ruleHeader !== null
  var alert = parseSubagentAlert(lines, anchor.start, opts)
  if (alert) return alert
  var p = parsePermissionBlock(sec.lines, sec.ruleHeader)
  if (p) return full(p)
  p = parseDollarCommandBlock(sec.lines, sec.ruleHeader)
  if (p) return full(p)
  if (sec.hitRule || isPerm) {
    p = parseTitledBlock(sec.lines, sec.ruleHeader)
    if (p) return full(p)
  }
  var q = questionParagraph(sec.lines)
  if (q === null) return null
  return { header: canonicalHeader(sec.ruleHeader) || "", question: q, code: "", note: "", choices: formatted(isPerm) }
}

// As Rail.clip: never half an emoji at the cut.
function clip(text, max) {
  var s = text === undefined || text === null ? "" : String(text)
  if (s.length <= max) return s
  var end = max - 1
  var c = s.charCodeAt(end - 1)
  if (c >= 0xd800 && c <= 0xdbff) end--
  return s.slice(0, end) + "\u2026"
}

// The live card's reading (Question.view): the detail, clipped, and every
// listed choice's words in fewer, with the rest under it. A choice the ask
// does not reword keeps the label reflexd sent. null when nothing asks.
function view(screen, options) {
  var d = detail(screen, options)
  if (!d) return null
  var opts = Array.isArray(options) ? options : []
  var choices = {}
  for (var i = 0; i < opts.length; i++) {
    var key = opts[i].key
    var c = d.choices && Object.prototype.hasOwnProperty.call(d.choices, key) ? d.choices[key] : null
    choices[key] = c
      ? { label: clip(c.label, MAX_LABEL), detail: clip(c.detail, MAX_DETAIL) }
      : { label: opts[i].label, detail: "" }
  }
  return {
    header: clip(d.header, MAX_HEADER),
    question: clip(d.question, MAX_QUESTION),
    code: d.code && d.code.length > MAX_CODE ? d.code.slice(0, MAX_CODE - 1) + "\u2026" : (d.code || ""),
    note: clip(d.note, MAX_NOTE),
    choices: choices
  }
}

// Attach only ReflexQuestion to globalThis (and module.exports when present)
// so internal helpers do not leak onto window.
var ReflexQuestion = {
  detail: detail, view: view, choice: choice, plainMd: plainMd,
  canonicalHeader: canonicalHeader, prompting: prompting, bareLabel: bareLabel, MAX_CODE: MAX_CODE
}
if (root) root.ReflexQuestion = ReflexQuestion
if (typeof module !== "undefined" && module.exports) module.exports = ReflexQuestion
})(typeof globalThis !== "undefined" ? globalThis : typeof window !== "undefined" ? window : this)

