.pragma library

var REDACTED = "[redacted]"
var SECRET_WORD = /\b(token|password|passwd|secret|key|credential)\b/
var HIDDEN_TEXT_HINT = 1

function hex(c) {
  if (c === undefined || c === null) return null
  if (typeof c === "string") return c
  if (c.r === undefined) return null
  var h = function (v) { var s = Math.round(v * 255).toString(16); return s.length < 2 ? "0" + s : s }
  return "#" + h(c.r) + h(c.g) + h(c.b) + (c.a < 1 ? " a" + Math.round(c.a * 100) / 100 : "")
}

function typeOf(it) {
  var s = String(it)
  var m = s.match(/^([A-Za-z0-9]+?)(_QMLTYPE.*|_QML_.*|\(0x.*)$/)
  return m ? m[1].replace(/^QQuick/, "") : s.slice(0, 24)
}

function num(v) { return typeof v === "number" ? Math.round(v * 100) / 100 : null }

function secretName(name) {
  if (typeof name !== "string" || name === "") return false
  return SECRET_WORD.test(name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-]+/g, " ").toLowerCase())
}

function hidesText(it) {
  if (typeof it.echoMode === "number" && it.echoMode !== 0) return true
  if (typeof it.inputMethodHints === "number" && (it.inputMethodHints & HIDDEN_TEXT_HINT) !== 0) return true
  return secretName(it.objectName)
}

function plainSource(source) {
  return String(source).split(/[?#]/)[0].slice(0, 80)
}

function node(it, index, parent, depth, effOpacity, redact) {
  var p = it.mapToItem(null, 0, 0)
  var o = {
    i: index, p: parent, d: depth, type: typeOf(it),
    x: num(p.x), y: num(p.y), w: num(it.width), h: num(it.height),
    visible: it.visible === true, opacity: num(it.opacity), effOpacity: num(effOpacity * it.opacity)
  }
  if (typeof it.objectName === "string" && it.objectName !== "") o.name = it.objectName
  if (typeof it.text === "string") {
    if (redact) {
      o.text = REDACTED
      o.painted = null
      o.redacted = true
    } else {
      o.text = it.text
      o.painted = [num(it.paintedWidth), num(it.paintedHeight)]
    }
  }
  var c = it.color
  if (c !== undefined) o.color = hex(c)
  if (it.font && it.font.pixelSize !== undefined) {
    o.px = it.font.pixelSize
    o.weight = it.font.weight
    o.family = it.font.family
  }
  if (it.radius !== undefined) o.radius = num(it.radius)
  if (it.border && it.border.width !== undefined) {
    o.borderW = num(it.border.width)
    o.borderColor = hex(it.border.color)
  }
  if (it.source !== undefined) o.source = plainSource(it.source)
  if (it.fillColor !== undefined) o.fill = hex(it.fillColor)
  if (it.strokeColor !== undefined) o.stroke = hex(it.strokeColor)
  return o
}

function walk(top) {
  var out = []
  if (!top) return "[]"
  function visit(it, parent, depth, effOpacity, inherited) {
    var redact = inherited || hidesText(it)
    var o = node(it, out.length, parent, depth, effOpacity, redact)
    out.push(o)
    var kids = it.children
    for (var j = 0; j < kids.length; j++) visit(kids[j], o.i, depth + 1, effOpacity * it.opacity, secretName(it.objectName) || inherited)
  }
  visit(top, -1, 0, 1, false)
  return JSON.stringify(out)
}

function walkWindow(item) {
  if (!item) return "[]"
  var top = item
  while (top.parent) top = top.parent
  return walk(top)
}

if (typeof module !== "undefined") {
  module.exports = { REDACTED: REDACTED, hex: hex, typeOf: typeOf, secretName: secretName, hidesText: hidesText, walk: walk, walkWindow: walkWindow }
}
