import QtQuick
import Quickshell
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Rail.js" as Rail

// The rail: one bead per agent, "+N" for folded ones, then Ask. Every
// monitor's bar builds its own copy; they all draw what the one service
// holds, and tell it how many beads they drew (the e2e test reads that).
// preview, when set, is drawn instead of the service's view: the board
// states for `omarchy agent look plugin --set preview=...`.
BarWidget {
  id: root
  moduleName: "reflex.rail"

  property var rail: null
  property var preview: null
  readonly property var railView: preview ? preview : rail ? rail.view : null
  readonly property var beads: railView ? railView.beads : []
  readonly property int more: railView ? railView.more : 0
  readonly property bool down: !railView || railView.down
  readonly property bool stale: !!railView && railView.stale === true
  readonly property color ground: bar ? bar.background : Commons.Color.bar.background
  readonly property string screenName: QsWindow.window && QsWindow.window.screen ? QsWindow.window.screen.name : ""
  readonly property color foreground: bar ? bar.barForeground : Commons.Color.foreground

  // The folded ring and how many agents hc lost (board 7): the ring is the
  // last bead, its count sits just after it.
  readonly property var stoppedBead: {
    for (var i = 0; i < beads.length; i++) if (beads[i].stopped) return beads[i]
    return null
  }
  readonly property int stoppedCount: stoppedBead ? stoppedBead.count : 0

  implicitWidth: row.implicitWidth
  implicitHeight: barSize

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  function attach() {
    if (!rail && bar && bar.shell) rail = bar.shell.serviceFor("reflex.rail")
  }

  function tip(bead) {
    var words = {
      working: strings.t("working"),
      waiting: strings.t("waiting"),
      done: strings.t("done"),
      idle: strings.t("idle"),
      stopped: strings.t("stopped"),
      starting: strings.t("starting"),
      // The ring's tooltip (board 7): how many were lost, why, and what a
      // click does.
      restart: strings.t("stopped.lostRestart"),
      crashed: strings.t("stopped.crashed"),
      holderLost: strings.t("stopped.lostHolder"),
      shutdown: strings.t("stopped.lostShutdown"),
      stoppedCount: strings.t("stopped.count"),
      stoppedHint: strings.t("stopped.hint")
    }
    var since = rail && rail.receivedAt > 0 ? Date.now() - rail.receivedAt : 0
    var text = Rail.tooltip(bead, words, since)
    return stale ? text + " \u00b7 " + strings.t("reconnecting") : text
  }

  // A bead's click: a waiting one with a question opens Peek on this
  // monitor; the ring opens the agents hc lost; any other opens or focuses
  // its terminal.
  function clicked(bead) {
    if (!rail || preview || !bead || bead.starting) return
    if (bead.stopped) {
      rail.openStopped(screenName)
      return
    }
    if (bead.mark === "waiting" && bead.askId !== null && !stale && rail.openPeek(bead.pane, screenName, "click")) return
    rail.open(bead.pane)
  }

  // KeyboardPanel's owner: the bar closes it this way when another panel
  // opens, and so does a click outside the card.
  property bool popoutSwitchClosing: false
  function close() {
    if (!rail) return
    if (rail.stoppedOpen && rail.stoppedScreen === screenName) rail.closeStopped()
    else if (rail.peekScreen === screenName) rail.closePeek()
  }
  function closeForPopoutSwitch() {
    popoutSwitchClosing = true
    close()
    Qt.callLater(function () { root.popoutSwitchClosing = false })
  }

  // Where Peek hangs: over its bead, found by pane, so it stays put while
  // the beads are rebuilt on every state change. The stopped list hangs over
  // the ring instead.
  readonly property int peekIndex: {
    if (!rail) return -1
    if (rail.stoppedOpen) {
      for (var j = 0; j < beads.length; j++) if (beads[j].stopped) return j
      return -1
    }
    if (rail.peekPane === "") return -1
    for (var i = 0; i < beads.length; i++) if (beads[i].pane === rail.peekPane) return i
    return -1
  }

  function report() {
    if (rail && screenName !== "") rail.report(screenName, beads.length)
  }

  // The service may register after the bar builds this copy; look again
  // until it's there, then stop.
  Timer {
    interval: 500
    repeat: true
    running: !root.rail
    onTriggered: root.attach()
  }

  Component.onCompleted: attach()
  Component.onDestruction: if (rail && screenName !== "") rail.report(screenName, -1)
  onBeadsChanged: report()
  onRailChanged: report()
  onScreenNameChanged: report()

  // Over its bead while the bead is drawn; where it last was when it is
  // not (folded into "+N", or gone), without reading its own x.
  readonly property real peekBeadX: peekIndex >= 0 ? row.x + beadRow.x + beadRow.leftPadding + peekIndex * 18 : -1
  property real peekX: 0
  onPeekBeadXChanged: if (peekBeadX >= 0) peekX = peekBeadX

  Item {
    id: peekAnchor
    x: root.peekX
    y: (root.height - height) / 2
    width: 12
    height: 12
  }

  Peek {
    anchorItem: peekAnchor
    bar: root.bar
    owner: root
    rail: root.rail
    strings: strings
    fontFamily: root.bar ? root.bar.fontFamily : Style.font.family
    open: !!root.rail && root.screenName !== "" && (
      (root.rail.peekPhase !== "" && root.rail.peekScreen === root.screenName) ||
      (root.rail.stoppedOpen && root.rail.stoppedScreen === root.screenName))
  }

  Row {
    id: row
    anchors.verticalCenter: parent.verticalCenter

    // Sizes as approved on Paper against this bar (boards 1 and 2): a 12 px
    // bead, 6 px apart, 12 px clear of the Ask glyph. Fixed, not
    // Style.space(): at this bar's font size that would draw them at 10 and 5.
    Row {
      id: beadRow
      readonly property bool shown: root.beads.length > 0 || root.more > 0
      anchors.verticalCenter: parent.verticalCenter
      leftPadding: shown ? 6 : 0
      rightPadding: shown ? 6 : 0
      spacing: 6

      Repeater {
        model: root.beads

        delegate: Bead {
          id: bead
          required property var modelData
          // The bar asks its target this before it shows a tooltip.
          readonly property bool tooltipHovered: hover.containsMouse
          anchors.verticalCenter: parent.verticalCenter
          width: 12
          height: width
          mark: modelData.mark
          remote: modelData.machine !== ""
          bumpedAt: root.rail && !root.preview ? (root.rail.bumps[modelData.pane] || 0) : 0
          foreground: root.foreground
          ground: root.ground
          opacity: root.stale ? 0.4 : 1

          MouseArea {
            id: hover
            anchors.fill: parent
            anchors.margins: -3
            hoverEnabled: true
            acceptedButtons: Qt.LeftButton
            cursorShape: Qt.PointingHandCursor
            onClicked: root.clicked(bead.modelData)
            onEntered: if (root.bar) root.bar.showTooltip(bead, root.tip(bead.modelData))
            onExited: if (root.bar) root.bar.hideTooltip(bead)
          }
        }
      }

      // From two, how many are stopped: 3 px after the ring (the row's 6 px
      // less 3, board 7). Its tooltip is the ring's, and a click opens the
      // list as the ring does.
      Item {
        id: stoppedCountBox
        readonly property bool tooltipHovered: stoppedCountHover.containsMouse
        anchors.verticalCenter: parent.verticalCenter
        visible: root.stoppedCount > 1
        width: stoppedCountText.implicitWidth
        height: stoppedCountText.implicitHeight

        Text {
          id: stoppedCountText
          x: -3
          textFormat: Text.PlainText
          text: String(root.stoppedCount)
          color: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.7)
          opacity: root.stale ? 0.4 : 1
          font.family: root.bar ? root.bar.fontFamily : Style.font.family
          font.pixelSize: Style.font.bodySmall
          font.bold: true
        }

        MouseArea {
          id: stoppedCountHover
          anchors.fill: parent
          hoverEnabled: true
          cursorShape: Qt.PointingHandCursor
          onClicked: root.clicked(root.stoppedBead)
          onEntered: if (root.bar && root.stoppedBead) root.bar.showTooltip(stoppedCountBox, root.tip(root.stoppedBead))
          onExited: if (root.bar) root.bar.hideTooltip(stoppedCountBox)
        }
      }

      Text {
        id: moreLabel
        readonly property bool tooltipHovered: moreHover.containsMouse
        anchors.verticalCenter: parent.verticalCenter
        visible: root.more > 0
        textFormat: Text.PlainText
        text: "+" + root.more
        color: root.foreground
        opacity: root.stale ? 0.4 : 1
        font.family: root.bar ? root.bar.fontFamily : Style.font.family
        font.pixelSize: Style.font.body

        MouseArea {
          id: moreHover
          anchors.fill: parent
          hoverEnabled: true
          onEntered: if (root.bar) root.bar.showTooltip(moreLabel, strings.t("more").replace("{n}", root.more))
          onExited: if (root.bar) root.bar.hideTooltip(moreLabel)
        }
      }
    }
    WidgetButton {
      id: ask
      anchors.verticalCenter: parent.verticalCenter
      bar: root.bar
      text: "\uf08e"
      dimmed: root.down
      tooltipText: root.down ? strings.t("down") : strings.t("askTip")
      // The Ask bar; a right click, the web app (inbox, feed, settings).
      onPressed: function (mouseButton) {
        if (mouseButton === Qt.RightButton || !root.rail || root.preview) Util.execArgv([Quickshell.env("HOME") + "/.local/share/reflex/bin/reflex-web"])
        else root.rail.toggleAsk()
      }
    }
  }
}
