.pragma library

// What the Ask bar shows and where. Pure functions, no Qt, so
// tests/ask.test.mjs runs them under bun. AskBar.qml draws the result.

// As approved on Paper (board 5, direction A): 680 wide, centred, its top
// 22% of the way down the screen below the bar. That is the Mac's place:
// ReflexApp.barTop puts the window's top at 78% of the visible frame from
// the bottom, and the field sits 20 px inside the window.
var WIDTH = 680
var DROP = 0.22
var MARGIN = 20

// Where the field goes on a screen `width` x `height` logical pixels whose
// top `reserved` pixels are the bar's (Hyprland's reserved area).
function place(width, height, reserved) {
  var w = Math.max(0, Number(width) || 0)
  var h = Math.max(0, Number(height) || 0)
  var r = Math.max(0, Math.min(Number(reserved) || 0, h))
  var fit = Math.min(WIDTH, w)
  return { x: Math.round((w - fit) / 2), y: Math.round(r + DROP * (h - r) + MARGIN), width: fit }
}

if (typeof module !== "undefined") {
  module.exports = { WIDTH: WIDTH, place: place }
}
