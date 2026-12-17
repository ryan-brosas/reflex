.pragma library

// What a waiting agent asks, read from the bottom of its screen, for Peek:
// the kind of request ("Command", "Edit"), the question, the command, file
// or address it wants, a note beside it, and each choice in fewer words
// with the rest under it. A port of the Mac's reading
// (app/Sources/Reflex/Asks.swift fromScreen, choice, prompting). For a
// Claude agent the card is built from Claude's own session file first
// (Asks.read: pending, question, permission, tool), which the reader
// linux/bin/reflex-question prints, and the screen is the fallback and the
// check: a choice's key is still the one you press on screen.
// Linux adds pi's "\u2192" lists to the arrow menus.

var BORDER = "\u2502\u2503\u2551\u256d\u256e\u2570\u256f"
var RULE = "\u2500\u2501\u2550-_\u254c\u2504"
var NUM_MARKERS = "\u276f>\u203a\u25b6\u25cf"
var ARROW_MARKERS = "\u276f>\u203a\u25b6\u2192"
var MAX_CODE = 2000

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

function endsAsking(lines) {
  var last = ws(lines[lines.length - 1])
  return last.charAt(last.length - 1) === "?"
}

// The question as the Mac reads it, whole, and the same paragraph cut after
// its last line that ends in "?" ("Allow edit to x?" over "+14 lines in
// load()"), which is how Paper draws the card.
function questionParagraph(lines) {
  var paras = splitParagraphs(lines)
  if (!paras.length) return null
  var pick = paras[paras.length - 1]
  if (!endsAsking(pick)) {
    for (var i = paras.length - 1; i >= 0; i--) if (endsAsking(paras[i])) { pick = paras[i]; break }
  }
  var at = pick.length
  for (var k = pick.length - 2; k >= 0; k--) {
    var t = ws(pick[k])
    if (t.charAt(t.length - 1) === "?") { at = k + 1; break }
  }
  var cut = at < pick.length ? { question: joinProse(pick.slice(0, at)), note: joinProse(pick.slice(at)) } : null
  return { question: joinProse(pick), split: cut }
}

// Claude's session file
// ---------------------
// Claude writes the call it is waiting on to its session file before it
// asks, so the card can take the whole question, each choice's description
// and the command's own one-line summary from there, and the screen only has
// to say which call (Asks: pending, permission, question, tool). The rail
// gets those lines from linux/bin/reflex-question, which prints one
// "#file <path>" section per transcript, the agent's own first.

// One transcript line as an object, or null: the first line of a cut tail
// and any line the reader dropped are not JSON.
function jsonLine(line) {
  try {
    var v = JSON.parse(line)
    return v !== null && typeof v === "object" ? v : null
  } catch (e) {
    return null
  }
}

// Whether reflex-question saw each Write file_path on disk (#exists / #missing).
function writeExistsMap(text) {
  var map = {}
  var ls = String(text === undefined || text === null ? "" : text).split("\n")
  for (var i = 0; i < ls.length; i++) {
    var l = ls[i]
    if (l.indexOf("#exists ") === 0) map[l.slice(8)] = true
    else if (l.indexOf("#missing ") === 0) map[l.slice(9)] = false
  }
  return map
}

// The reader's sections: [{path, lines}], the agent's own transcript first.
function transcript(text) {
  var out = []
  var cur = null
  var ls = String(text === undefined || text === null ? "" : text).split("\n")
  for (var i = 0; i < ls.length; i++) {
    var l = ls[i]
    if (l.indexOf("#file ") === 0) {
      cur = { path: ws(l.slice(6)), lines: [] }
      out.push(cur)
      continue
    }
    if (l.indexOf("#exists ") === 0 || l.indexOf("#missing ") === 0) continue
    if (!cur || ws(l) === "") continue
    var v = jsonLine(l)
    if (v) cur.lines.push(v)
  }
  return out
}

// A message's text (SessionArchive.text): a string, or its text parts.
function textOf(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return null
  var parts = []
  for (var i = 0; i < content.length; i++) {
    var p = content[i]
    if (p && (p.type === "text" || p.type === "input_text") && typeof p.text === "string") parts.push(p.text)
  }
  return parts.join(" ")
}

// A real prompt, not tool output, a compaction summary or injected context
// (SessionArchive.prompt). It ends the list of calls the agent waits on.
function promptText(s) {
  if (typeof s !== "string") return null
  var t = ws(s)
  while (t.charAt(0) === ">") t = ws(t.slice(1))
  if (t === "" || t.charAt(0) === "<") return null
  if (t.indexOf("This session is being continued") === 0 || t.indexOf("Caveat:") === 0) return null
  return t.slice(0, 300)
}

// Without whitespace, box edges included: a wrapped, indented command still
// matches the screen (Asks.squash).
function squash(s) { return String(s === undefined || s === null ? "" : s).replace(/[\s\u2502\u2503\u2551]+/g, "") }

// Markdown as prose (Replies.plain): no code fences, tables, rules or
// emphasis marks; a list item on a line of its own, a paragraph joined.
// A plan is markdown, unlike a command, so the card flattens it first.
var MAX_PLAIN = 1200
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
  return s.length > MAX_PLAIN ? s.slice(0, MAX_PLAIN) : s
}

// The calls one transcript has made and not been answered (Asks.pending):
// a tool_use with no tool_result for its id. reset: the agent's own
// transcript, where your last real prompt empties the list and where a
// sidechain line is another agent's call, not this one's (Asks.swift:108).
// A subagent's own file is read whole: every line in it is a sidechain, and
// the Mac's subagent loop keeps them (Asks.swift:196), so the propagated
// prompt gets the same question, command and choices.
function pendingOf(ls, reset) {
  var calls = []
  var answered = {}
  var list = Array.isArray(ls) ? ls : []
  for (var i = 0; i < list.length; i++) {
    var ln = list[i]
    if (!ln || (reset && ln.isSidechain === true)) continue
    if (ln.type !== "assistant" && ln.type !== "user") continue
    var m = ln.message
    if (!m || typeof m !== "object") continue
    var parts = Array.isArray(m.content) ? m.content : []
    if (m.role === "user") {
      var results = 0
      for (var p = 0; p < parts.length; p++) {
        var part = parts[p]
        if (!part || part.type !== "tool_result") continue
        results++
        if (typeof part.tool_use_id === "string") answered[part.tool_use_id] = true
      }
      if (reset && results === 0 && ln.isMeta !== true && promptText(textOf(m.content)) !== null) {
        calls = []
        answered = {}
      }
      continue
    }
    for (var q = 0; q < parts.length; q++) {
      var call = parts[q]
      if (!call || call.type !== "tool_use") continue
      if (typeof call.id !== "string" || typeof call.name !== "string") continue
      calls.push({ id: call.id, name: call.name, input: call.input && typeof call.input === "object" ? call.input : {} })
    }
  }
  var out = []
  for (var j = 0; j < calls.length; j++) if (answered[calls[j].id] !== true) out.push({ name: calls[j].name, input: calls[j].input })
  return out
}

// Every call still waiting, from the reader's text: the agent's own
// transcript first (prompt reset), then its subagents'.
function pending(text) {
  var files = transcript(text)
  var existsMap = writeExistsMap(text)
  var out = []
  for (var i = 0; i < files.length; i++) out = out.concat(pendingOf(files[i].lines, i === 0))
  for (var j = 0; j < out.length; j++) {
    if (out[j].name === "Write" && out[j].input && typeof out[j].input.file_path === "string") {
      var fp = out[j].input.file_path
      if (Object.prototype.hasOwnProperty.call(existsMap, fp)) out[j].exists = existsMap[fp]
    }
  }
  return out
}

// The calls to read a card with: a list already parsed, or the reader's
// text. [] when there is nothing to read.
function callsOf(calls) {
  if (Array.isArray(calls)) return calls
  var t = String(calls === undefined || calls === null ? "" : calls)
  return t === "" ? [] : pending(t)
}

// The last part of a path.
function baseName(p) {
  var parts = String(p === undefined || p === null ? "" : p).split("/")
  return parts[parts.length - 1]
}

// AskUserQuestion: the question whose every choice is on screen, and, when
// two share their choices, the one whose words are (Asks.question).
// shown: [{key, label}] as the card lists them, the key being the one you
// press. detail: {header, question, step, code, note, choices} or null.
function askQuestion(input, shown, screen) {
  var qs = input && Array.isArray(input.questions) ? input.questions : []
  var keys = Array.isArray(shown) ? shown : []
  var fits = []
  for (var i = 0; i < qs.length; i++) {
    var q = qs[i]
    var opts = q && Array.isArray(q.options) ? q.options : []
    if (!opts.length) continue
    var choices = {}
    var ok = true
    for (var o = 0; o < opts.length && ok; o++) {
      var opt = opts[o]
      if (!opt || typeof opt.label !== "string") { ok = false; break }
      var key = null
      for (var s = 0; s < keys.length; s++) {
        if (same(keys[s].label, opt.label)) { key = keys[s].key; break }
      }
      if (key === null) { ok = false; break }
      var desc = typeof opt.description === "string" ? ws(opt.description) : ""
      choices[key] = { label: opt.label, detail: desc, preview: typeof opt.preview === "string" && opt.preview !== "" }
    }
    if (!ok) continue
    var count = 0
    for (var c in choices) if (Object.prototype.hasOwnProperty.call(choices, c)) count++
    if (count !== opts.length) continue
    if (typeof q.question !== "string") continue
    fits.push({
      header: typeof q.header === "string" && q.header !== "" ? q.header : null,
      question: ws(q.question),
      step: qs.length > 1 ? { n: i + 1, of: qs.length } : null,
      code: "", note: "", choices: choices
    })
  }
  var flat = squash(screen)
  for (var f = 0; f < fits.length; f++) if (flat.indexOf(squash(fits[f].question.slice(0, 40))) >= 0) return fits[f]
  return fits.length ? fits[0] : null
}

// Home-directory abbreviation for file paths shown on a Peek card
// (Asks.abbreviatingHome): "/home/alice/repo/x.ts" -> "~/repo/x.ts".
function abbreviatingHome(path, home) {
  var p = path === undefined || path === null ? "" : String(path)
  if (!p) return ""
  var h = home === undefined || home === null ? "" : String(home).replace(/\/+$/, "")
  if (!h) return p
  if (p === h) return "~"
  if (p.indexOf(h + "/") === 0) return "~" + p.slice(h.length)
  return p
}

// A tool waiting for your OK, as words taken from the call itself
// (Asks.tool): the kind of request, what it is for, the command, plan, file
// or address it would use, and a note ("+12 \u22123", "40 lines").
function askTool(call, shown, home) {
  var i = call && call.input && typeof call.input === "object" ? call.input : {}
  var name = String(call && call.name ? call.name : "")
  function s(k) {
    var v = i[k]
    return typeof v === "string" && ws(v) !== "" ? v : null
  }
  // The Mac's lines(_:): nothing, or an empty string, is 0 lines.
  function count(t) { return t === null || t === undefined || t === "" ? 0 : String(t).split("\n").length }
  var file = s("file_path") !== null ? baseName(s("file_path")) : null
  var d
  switch (name) {
    case "Bash":
      d = { header: "Command", question: s("description") !== null ? ws(s("description")) : "Run this command?", code: s("command") || "", note: "" }
      break
    case "Edit":
    case "MultiEdit":
      var edits = Array.isArray(i.edits) ? i.edits : [i]
      var gone = 0
      var added = 0
      for (var e = 0; e < edits.length; e++) {
        var ed = edits[e] && typeof edits[e] === "object" ? edits[e] : {}
        gone += count(ed.old_string === undefined || ed.old_string === null ? null : String(ed.old_string))
        added += count(ed.new_string === undefined || ed.new_string === null ? null : String(ed.new_string))
      }
      d = {
        header: "Edit", question: "Edit " + (file !== null ? file : "a file") + "?",
        code: abbreviatingHome(s("file_path") || "", home), note: "+" + added + " \u2212" + gone
      }
      break
    case "Write":
      var n = count(s("content"))
      var writeVerb = call && typeof call.exists === "boolean"
        ? (call.exists ? "Overwrite" : "Create")
        : "Write"
      d = {
        header: "Write", question: writeVerb + " " + (file !== null ? file : "a file") + "?",
        code: abbreviatingHome(s("file_path") || "", home), note: n === 1 ? "1 line" : n + " lines"
      }
      break
    case "NotebookEdit":
      d = {
        header: "Edit", question: "Edit " + (s("notebook_path") !== null ? baseName(s("notebook_path")) : "a notebook") + "?",
        code: abbreviatingHome(s("notebook_path") || "", home), note: ""
      }
      break
    case "WebFetch":
      var host = "a page"
      var url = s("url")
      if (url !== null) {
        var m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^\/?#]+)/.exec(url)
        if (m && m[1] !== "") host = m[1].replace(/^[^@]*@/, "")
      }
      d = { header: "Fetch", question: "Fetch " + host + "?", code: url || "", note: "" }
      break
    case "WebSearch":
      d = { header: "Search", question: "Search the web?", code: s("query") || "", note: "" }
      break
    case "ExitPlanMode":
      d = { header: "Plan", question: "Start on this plan?", code: s("plan") !== null ? plainMd(s("plan")) : "", note: "" }
      break
    default:
      // An MCP tool: mcp__server__tool.
      var bits = name.split("__")
      var tool = bits.length >= 3 ? bits.slice(2).join("__") + " from " + bits[1] : name
      var body = ""
      try { body = JSON.stringify(i) } catch (err) { body = "" }
      d = { header: "Tool", question: s("description") !== null ? ws(s("description")) : "Use " + tool + "?", code: body.slice(0, MAX_CODE), note: "" }
      break
  }
  var keys = Array.isArray(shown) ? shown : []
  if (!d.choices) d.choices = {}
  for (var o2 = 0; o2 < keys.length; o2++) d.choices[keys[o2].key] = choice(bare(keys[o2].label))
  return d
}

// Which waiting call the screen's prompt is about (Asks.permission): the one
// whose command, file or address is on screen, else the plan for a "proceed",
// else the only call that could be asking.
var QUIET = ["Read", "Grep", "Glob", "LS", "TodoWrite", "ToolSearch", "AskUserQuestion"]

function askPermission(calls, screen) {
  var list = Array.isArray(calls) ? calls : []
  var asking = list.filter(function (c) { return QUIET.indexOf(c && c.name ? c.name : "") < 0 })
  var flat = squash(screen)
  for (var i = 0; i < asking.length; i++) {
    var input = asking[i].input && typeof asking[i].input === "object" ? asking[i].input : {}
    var mark = null
    if (typeof input.command === "string") mark = input.command
    else if (typeof input.file_path === "string") mark = input.file_path
    else if (typeof input.url === "string") mark = input.url
    if (mark === null) continue
    var m = squash(mark.slice(0, 40))
    if (m !== "" && flat.indexOf(m) >= 0) return asking[i]
  }
  if (String(screen).indexOf("Would you like to proceed") >= 0) {
    for (var p = 0; p < asking.length; p++) if (asking[p].name === "ExitPlanMode") return asking[p]
  }
  return asking.length === 1 ? asking[0] : null
}

// The bottom of the screen holding the live prompt, and nothing older
// (Asks.activeRegion): what a match against the transcript may look at.
function activeRegion(screen, options) {
  var lines = String(screen === undefined || screen === null ? "" : screen).split("\n")
  var anchor = optionsAnchor(lines, options)
  if (!anchor) return lines.slice(Math.max(0, lines.length - 30)).join("\n")
  var alert = alertBounds(lines, anchor.start)
  if (alert) return lines.slice(alert.headerIndex).join("\n")
  var sec = extractSection(lines, anchor.start)
  return lines.slice(Math.min(sec.startIndex, anchor.start)).join("\n")
}

// What the card shows for this item (Asks.read): Claude's pending calls
// first -- its AskUserQuestion, or the tool the screen's prompt is about --
// and the screen alone when neither fits.
function askRead(options, screen, calls, home) {
  var shown = Array.isArray(options) ? options : []
  var list = Array.isArray(calls) ? calls : []
  var text = String(screen === undefined || screen === null ? "" : screen)
  var pressed = []
  for (var i = 0; i < shown.length; i++) pressed.push({ key: shown[i].key, label: bareLabel(shown[i].label) })
  var active = activeRegion(text, shown)
  for (var q = 0; q < list.length; q++) {
    if (!list[q] || list[q].name !== "AskUserQuestion") continue
    var d = askQuestion(list[q].input, pressed, active)
    if (d) return d
    break
  }
  if (prompting(active)) {
    var call = askPermission(list, active)
    if (call) return askTool(call, shown, home)
  }
  return detail(text, shown)
}

// What the screen asks, or null: { header, question, code, note, choices }
// where choices maps an option key to { label, detail } when the card words
// it differently. options: reflexd's (or the pi list's) [{ key, label }].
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
    bare(opts[0] && opts[0].label) === "Trust and continue" &&
    bare(opts[1] && opts[1].label) === "Back to Agent Command Center") {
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
  var out = { header: canonicalHeader(sec.ruleHeader) || "", question: q.question, code: "", note: "", choices: formatted(isPerm) }
  if (q.split) out.split = q.split
  return out
}

var MAX_QUESTION = 600
var MAX_LABEL = 120
var MAX_DETAIL = 240
var MAX_HEADER = 40
var MAX_NOTE = 240

// As Rail.clip: never half an emoji at the cut.
function clip(text, max) {
  var s = text === undefined || text === null ? "" : String(text)
  if (s.length <= max) return s
  var end = max - 1
  var c = s.charCodeAt(end - 1)
  if (c >= 0xd800 && c <= 0xdbff) end--
  return s.slice(0, end) + "\u2026"
}

// The Peek card (Rail.peek) with what the ask says: header, code and note
// ("" when none), the question in full, "Question 2 of 3" when the agent
// asked several at once, and each choice's label, detail and preview.
// screen: the pane's last lines, read for this ask item; calls: the reader's
// pending calls (Question.pending), "" or a list for none. "" screen leaves
// the card as Rail.peek made it, with detail "" on every choice.
function view(v, screen, calls, home) {
  if (!v) return v
  var out = {}
  for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) out[k] = v[k]
  out.header = ""
  out.code = ""
  out.note = ""
  out.step = null
  var given = Array.isArray(v.options) ? v.options : []
  var raw = given.map(function (o) { return { key: o.key, label: typeof o.full === "string" ? o.full : o.label } })
  var numbered = raw.filter(function (o) { return o.key !== "\u21e5" })
  var list = callsOf(calls)
  // Claude's own session file first, and the screen after it; the screen
  // says which call (and which choice's key) the card is about.
  var d = list.length ? (screen ? askRead(numbered, screen, list, home) : null) : (screen ? detail(screen, numbered) : null)
  out.options = given.map(function (o) {
    var c = d && Object.prototype.hasOwnProperty.call(d.choices, o.key) ? d.choices[o.key] : null
    var showed = { key: o.key, label: c ? clip(c.label, MAX_LABEL) : o.label, detail: c ? clip(c.detail, MAX_DETAIL) : "" }
    if (c && c.preview) showed.preview = true
    return showed
  })
  if (!d) return out
  out.header = clip(d.header, MAX_HEADER)
  out.question = clip(d.split ? d.split.question : d.question, MAX_QUESTION)
  out.step = d.step ? { n: d.step.n, of: d.step.of } : null
  out.code = d.code && d.code.length > MAX_CODE ? d.code.slice(0, MAX_CODE - 1) + "\u2026" : (d.code || "")
  out.note = clip(d.split ? d.split.note : d.note, MAX_NOTE)
  return out
}

// Whether the card's choices carry multi-select boxes, "[ ]" and "[✔]":
// ticking one replaces the item (its id changes, its choices do not), as on
// the Mac (Asks.ask's isMulti).
var BOX = /^\[[ \u2714\u2713xX\u00d7]\]/
function boxes(v) {
  var given = v && Array.isArray(v.options) ? v.options : []
  for (var i = 0; i < given.length; i++) {
    var o = given[i]
    if (!o || o.key === "\u21e5") continue
    var l = ws(String(typeof o.full === "string" ? o.full : o.label === undefined || o.label === null ? "" : o.label))
    if (BOX.test(l)) return true
  }
  return false
}

// The screen to read for a card: the pane's last read when it is this ask
// item's. A multi-select item is replaced while you tick it, and the Mac's
// Asks.ask keeps the detail it already has rather than blanking the card
// (a new prompt falls back at once). "" when there is nothing to read.
// read: {pane, item, text}, the last read that landed.
function screenOf(v, read) {
  if (!v || !read || read.pane !== v.pane || typeof read.text !== "string" || read.text === "") return ""
  if (read.item === v.itemId) return read.text
  return boxes(v) ? read.text : ""
}

// The item's own text, kept by reflexd, as the card's screen when the pane's
// read comes back empty (Asks.read: "screen.isEmpty ? item.body : screen").
// inbox: reflexd's state.inbox. "" when the item is not listed.
function bodyOf(inbox, itemId) {
  var list = Array.isArray(inbox) ? inbox : []
  for (var i = 0; i < list.length; i++) {
    var it = list[i]
    if (it && it.id === itemId) return typeof it.body === "string" ? it.body : ""
  }
  return ""
}

if (typeof module !== "undefined") {
  module.exports = {
    detail: detail, choice: choice, prompting: prompting, view: view, bareLabel: bareLabel,
    canonicalHeader: canonicalHeader, MAX_CODE: MAX_CODE, boxes: boxes, screenOf: screenOf, bodyOf: bodyOf,
    transcript: transcript, pending: pending, pendingOf: pendingOf, askRead: askRead, askQuestion: askQuestion,
    askTool: askTool, askPermission: askPermission, activeRegion: activeRegion, squash: squash, promptText: promptText,
    plainMd: plainMd, abbreviatingHome: abbreviatingHome
  }
}
