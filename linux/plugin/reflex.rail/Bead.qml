import QtQuick
import QtQuick.Shapes
import qs.Commons
import "Rail.js" as Rail

// One agent's mark, as approved on Paper (board 3, direction A): the
// Mac's marks (EdgeStrip.swift AgentGlyph) in a 12-unit box. Rings are drawn
// inside the box (working r 4.9, waiting r 5.0), so their strokes end at 5.7
// of 6 and nothing is cut off. Another machine's agent gets a teal badge at
// its shoulder, outside the box, as on the Mac.
Item {
  id: root

  property string mark: "idle"
  property bool remote: false
  // The bead a right click opened its menu on: a text-12% plate behind it
  // (Paper board 8), so the menu says which bead it belongs to.
  property bool plated: false
  property color foreground: "#efefef"
  property color ground: "#000000"
  readonly property real u: width / 12

  readonly property color working: Rail.colour("working")
  readonly property color waiting: Rail.colour("waiting")
  readonly property color done: Rail.colour("done")
  readonly property color machine: Rail.colour("machine")

  implicitWidth: 12
  implicitHeight: 12

  // A wait's arrival (Service bumps): one soft bump, the only bounce (Mac
  // Motion.arrive, a 0.35 s spring with 0.35 bounce): up to 1.24, a small
  // dip, back to 1, about the centre so nothing beside it moves. A bead
  // rebuilt mid-bump carries on from where it was. Reduced motion: none.
  property real bumpedAt: 0
  readonly property int bumpMs: 350
  property real bumpT: 1
  scale: 1 + 0.4 * Math.sin(1.5 * Math.PI * bumpT) * Math.pow(1 - bumpT, 1.5)

  function bump() {
    var t = bumpedAt > 0 ? (Date.now() - bumpedAt) / bumpMs : 1
    if (t < 0 || t >= 1 || Style.reduceMotion) return
    bumping.stop()
    bumpT = t
    bumping.duration = Math.max(1, Math.round((1 - t) * bumpMs))
    bumping.start()
  }
  onBumpedAtChanged: bump()
  Component.onCompleted: bump()

  NumberAnimation {
    id: bumping
    target: root
    property: "bumpT"
    to: 1
  }

  function fade(c, a) {
    return Qt.rgba(c.r, c.g, c.b, a)
  }

  // A filled circle of radius r units.
  component Dot: Rectangle {
    property real r: 3
    x: (6 - r) * root.u
    y: x
    width: 2 * r * root.u
    height: width
    radius: width / 2
    antialiasing: true
  }

  // A stroke w units wide, centred on radius r.
  component Ring: Rectangle {
    property real r: 5
    property real w: 1.2
    x: (6 - r - w / 2) * root.u
    y: x
    width: (2 * r + w) * root.u
    height: width
    radius: width / 2
    color: "transparent"
    border.width: w * root.u
    antialiasing: true
  }

  // The plate, behind every mark: 16 units on the 12-unit box.
  Rectangle {
    visible: root.plated
    x: -3 * root.u
    y: -3 * root.u
    width: 18 * root.u
    height: width
    radius: Style.cornerRadius > 0 ? 4 * root.u : 0
    color: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.12)
    antialiasing: true
  }

  // working: a blue track at 25% and a 72% arc that turns once every 0.9 s,
  // in step with the clock, so every arc on the bar turns together (Mac).
  Ring {
    visible: root.mark === "working"
    r: 4.9
    w: 1.6
    border.color: root.fade(root.working, 0.25)
  }

  Shape {
    id: arc
    visible: root.mark === "working"
    anchors.fill: parent
    preferredRendererType: Shape.CurveRenderer

    property real phase: 0
    function sync() { phase = (Date.now() % 900) / 900 * 360 }
    Component.onCompleted: sync()
    onVisibleChanged: if (visible) sync()

    ShapePath {
      strokeColor: root.working
      strokeWidth: 1.6 * root.u
      fillColor: "transparent"
      capStyle: ShapePath.RoundCap

      PathAngleArc {
        centerX: 6 * root.u
        centerY: 6 * root.u
        radiusX: 4.9 * root.u
        radiusY: 4.9 * root.u
        startAngle: -90
        sweepAngle: 0.72 * 360
      }
    }

    RotationAnimator on rotation {
      from: arc.phase
      to: arc.phase + 360
      duration: Style.duration(900)
      loops: Animation.Infinite
      running: arc.visible && !Style.reduceMotion
    }
  }

  // waiting: an amber dot with a ring.
  Ring {
    visible: root.mark === "waiting"
    r: 5
    w: 1.2
    border.color: root.fade(root.waiting, 0.45)
  }

  Dot {
    visible: root.mark === "waiting"
    r: 3.6
    color: root.waiting
  }

  // done: a green dot.
  Dot {
    visible: root.mark === "done"
    r: 3.7
    color: root.done
  }

  // stopped (lost by hc): an empty ring.
  Ring {
    visible: root.mark === "stopped"
    r: 3.1
    w: 1.2
    border.color: root.fade(root.foreground, 0.32)
  }

  // idle (and anything else): a small dot in the bar's text colour.
  Dot {
    visible: ["working", "waiting", "done", "stopped"].indexOf(root.mark) < 0
    r: 3
    color: root.fade(root.foreground, 0.28)
  }

  // On another machine: 5 units, 2 past the top right corner, edged in the
  // bar's background so it reads as separate from the mark.
  Rectangle {
    visible: root.remote
    x: 9 * root.u
    y: -2 * root.u
    width: 5 * root.u
    height: width
    radius: width / 2
    color: root.machine
    border.width: 0.8 * root.u
    border.color: root.ground
    antialiasing: true
  }
}
