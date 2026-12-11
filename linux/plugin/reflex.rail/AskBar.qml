import QtQuick
import QtQuick.Shapes
import Quickshell
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Ask.js" as Ask
import "Rail.js" as Rail

// The Ask bar (Paper boards 5 and 6, direction A), one per shell, made by
// the service. SUPER+R runs `omarchy-shell reflex.rail ask`, which toggles
// it. Omarchy's OverlayWindow maps a fresh fullscreen surface on the
// focused output and takes the keyboard while it shows; closed, nothing is
// mapped and nothing here runs. No scrim, as on the board: the screen stays
// as it was, and a click anywhere outside the bar closes it.
//
// Slice 2: search. Live sessions, most recent first; a few words find one,
// Enter opens its terminal. Sending comes next.
Item {
  id: root

  property var strings: null
  property var service: null
  property bool opened: false

  // Omarchy's menu surface, so a theme that styles the menu styles this.
  property string fontFamily: Style.font.menuFamily
  property color background: Commons.Color.menu.background
  property color foreground: Commons.Color.menu.text
  property color border: Commons.Color.menu.border
  readonly property color secondary: fade(foreground, 0.75)
  readonly property color muted: fade(foreground, 0.44)
  readonly property color dim: fade(foreground, 0.52)
  // 2 px as on the board, not Style.space(2): Style.space draws less at
  // this bar's font size.
  property var borderSpec: Border.surfaceSpec("menu", "border", border, 2)

  function fade(c, a) { return Qt.rgba(c.r, c.g, c.b, a) }

  // The bar's reserved strip on the monitor it opened on.
  readonly property int reserved: {
    var m = window.targetMonitor
    var o = m ? m.lastIpcObject : null
    // [left, top, right, bottom]; a QVariantList, not a JS Array.
    return o && o.reserved && o.reserved.length >= 2 ? Number(o.reserved[1]) || 0 : 0
  }
  readonly property var spot: Ask.place(window.width, window.height, reserved)

  function t(key) { return strings ? strings.t(key) : key }

  readonly property var words: ({
    working: t("working"), waiting: t("waiting"), done: t("done"), idle: t("idle"), stopped: t("stopped"),
    "ask.openSession": t("ask.openSession"), "ask.sessions": t("ask.sessions"), "ask.open": t("ask.open"),
    "ask.close": t("ask.close"), "ask.choose": t("ask.choose"), "ask.openTerminal": t("ask.openTerminal"),
    "ask.noMatch": t("ask.noMatch"), "ask.closeAgain": t("ask.closeAgain")
  })

  readonly property string home: Quickshell.env("HOME") || ""

  // While open: what you typed, the rows it gives, and the selection, which
  // only you move (Ask.settle). Closed, rows is empty and nothing derives.
  readonly property string request: field.text.trim()
  readonly property string mode: Ask.modeOf(request)
  readonly property var listed: opened && service ? Ask.sessions(service.agentState, service.order, service.recents, home) : []
  readonly property var rows: opened ? Ask.rows(mode, request, listed, words) : []
  readonly property var ids: rows.map(function (r) { return r.id })
  property string selection: ""
  property bool userPicked: false
  // The terminal in front when the bar opened, for the alt+tab rule.
  property string front: ""
  // When the rows last changed under the pointer: a click right after is
  // taken as meant for the row that was there, and ignored.
  property real reorderedAt: 0
  readonly property var selected: {
    for (var i = 0; i < rows.length; i++) if (rows[i].id === selection) return rows[i]
    return rows.length ? rows[0] : null
  }
  // Closing a session: armed by one press, done by a second within 3 s.
  property string armed: ""
  property string armedLabel: ""
  property string problem: ""
  property int closing: 0
  readonly property var foot: Ask.footer({
    mode: mode, text: request, count: rows.length, selected: selected,
    armed: armed !== "" ? armedLabel : "", problem: problem, multiline: field.lineCount > 1
  }, words)

  onRowsChanged: {
    reorderedAt = Date.now()
    settle()
  }

  function settle() {
    var s = Ask.settle({ selection: selection, userPicked: userPicked, ids: ids, mode: mode, text: request, front: front })
    userPicked = s.userPicked
    selection = s.selection
  }

  onSelectionChanged: {
    var i = ids.indexOf(selection)
    if (i >= 0) list.positionViewAtIndex(i, ListView.Contain)
  }

  function disarm() {
    armed = ""
    armedLabel = ""
    disarming.stop()
  }

  function open() {
    field.text = ""
    selection = ""
    userPicked = false
    problem = ""
    disarm()
    front = service ? service.frontPane : ""
    opened = true
    settle()
    Qt.callLater(function () { field.forceActiveFocus() })
  }

  function close() {
    opened = false
    disarm()
  }

  function toggle() {
    if (opened) close()
    else open()
    return opened ? "open" : "closed"
  }

  // Esc clears what you typed, then closes.
  function clearOrClose() {
    if (field.text !== "") field.text = ""
    else close()
  }

  function move(delta) {
    if (!rows.length) return
    selection = Ask.move(ids, selected ? selected.id : "", delta)
    userPicked = true
    disarm()
  }

  // Enter on the selected row. Search: a session's terminal (reflex-attach
  // focuses the window showing it, or opens one), and the bar closes.
  function submit() {
    var r = selected
    if (!r) return "nothing"
    if (mode === "search" && r.kind === "session") {
      if (!service || !service.open(r.pane)) return "refused"
      close()
      return "opened"
    }
    return "not yet"
  }

  // ctrl+1..9: that row, deliberately.
  function pickRow(n) {
    if (n < 1 || n > rows.length) return "no such row"
    selection = rows[n - 1].id
    userPicked = true
    disarm()
    return submit()
  }

  // A click selects; a double click is Enter. Ignored just after the rows
  // moved, so it lands on the row you aimed at or nowhere.
  function click(id, count) {
    field.forceActiveFocus()
    if (Date.now() - reorderedAt < 350) return
    selection = id
    userPicked = true
    disarm()
    if (count >= 2) submit()
  }

  // Twice within 3 s on the same session: reflexd closes its pane, which
  // ends the agent.
  function closeSelected() {
    var r = selected
    if (!r || r.kind !== "session" || !service) return "no session"
    if (armed === r.pane) {
      var pane = r.pane
      var label = r.label
      disarm()
      closing++
      service.closeAgent(pane, function (ok, error) {
        if (!ok) root.problem = Rail.fill(root.t("ask.couldNotClose"), { label: label, error: error })
      })
      return "closing"
    }
    armed = r.pane
    armedLabel = r.label
    disarming.restart()
    return "armed"
  }

  Timer {
    id: disarming
    interval: Ask.CLOSE_MS
    onTriggered: root.disarm()
  }

  // One path for every key, pressed or sent over IPC (askKey) by the e2e.
  function act(name) {
    if (!opened) return "closed"
    if (name === "esc") { clearOrClose(); return "ok" }
    if (name === "enter") return submit()
    if (name === "up" || name === "backtab" || name === "ctrl+p") { move(-1); return "ok" }
    if (name === "down" || name === "tab" || name === "ctrl+n") { move(1); return "ok" }
    if (name === Ask.CLOSE_KEY) return closeSelected()
    var m = /^ctrl\+([1-9])$/.exec(name)
    if (m) return pickRow(Number(m[1]))
    return "no such key"
  }

  // For the e2e: text as if typed, and a key as if pressed.
  function typeIn(text) {
    if (!opened) return "closed"
    field.insert(field.length, String(text))
    return "ok"
  }

  function key(name) {
    return act(String(name))
  }

  // Up and down walk the lines of a request of several lines until the
  // caret is on its first or last line; then they choose.
  function onEdgeLine(delta) {
    if (field.lineCount <= 1) return true
    var c = field.cursorRectangle
    return delta < 0 ? c.y < 1 : c.y + c.height >= field.contentHeight - 1
  }

  function dump() {
    return {
      open: opened,
      visible: window.visible,
      revealed: window.contentRevealed,
      screen: window.screen ? String(window.screen.name) : "",
      reserved: reserved,
      x: Math.round(bar.x),
      y: Math.round(bar.y),
      width: Math.round(bar.width),
      height: Math.round(bar.height),
      listHeight: Math.round(list.height),
      focused: field.activeFocus,
      chars: field.length,
      mode: mode,
      front: front,
      rows: rows.map(function (r) { return { id: r.id, header: r.header, title: r.title, detail: r.detail, chip: r.chip, mark: r.mark } }),
      selected: selected ? selected.id : "",
      userPicked: userPicked,
      armed: armed,
      closing: closing,
      footer: foot
    }
  }

  OverlayWindow {
    id: window
    shown: root.opened
    WlrLayershell.namespace: "reflex-ask"

    MouseArea {
      anchors.fill: parent
      onClicked: root.close()
    }

    Column {
      id: bar
      x: root.spot.x
      y: root.spot.y
      width: root.spot.width
      spacing: 10

      // The field: mode glyph, then what you type (board 6).
      BorderSurface {
        id: surface
        width: parent.width
        height: contentTopInset + line.height + contentBottomInset
        radius: Style.cornerRadius
        color: root.background
        borderSpec: root.borderSpec
        topPadding: 16
        bottomPadding: 16
        leftPadding: 18
        rightPadding: 18

        // A click on the bar stays in it.
        MouseArea {
          anchors.fill: parent
          onClicked: field.forceActiveFocus()
        }

        Item {
          id: line
          x: surface.contentLeftInset
          y: surface.contentTopInset
          width: surface.width - surface.contentLeftInset - surface.contentRightInset
          height: Math.max(28, field.contentHeight)

          // Search: a magnifier (nf-oct-search). Ask: the board's sparkle.
          Item {
            id: glyph
            width: 20
            height: 28

            Text {
              anchors.fill: parent
              visible: root.mode === "search"
              horizontalAlignment: Text.AlignHCenter
              verticalAlignment: Text.AlignVCenter
              textFormat: Text.PlainText
              text: "\uf422"
              color: root.secondary
              font.family: root.fontFamily
              font.pixelSize: 15
            }

            Shape {
              visible: root.mode === "ask"
              x: 2
              y: 6
              width: 16
              height: 16
              preferredRendererType: Shape.CurveRenderer
              ShapePath {
                strokeWidth: -1
                fillColor: root.secondary
                PathSvg { path: "M8 1.5C8.5 5.2 10.8 7.5 14.5 8C10.8 8.5 8.5 10.8 8 14.5C7.5 10.8 5.2 8.5 1.5 8C5.2 7.5 7.5 5.2 8 1.5Z" }
              }
            }
          }

          TextEdit {
            id: field
            anchors.left: glyph.right
            anchors.leftMargin: 10
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            textFormat: TextEdit.PlainText
            wrapMode: TextEdit.Wrap
            color: root.foreground
            selectionColor: root.fade(root.foreground, 0.25)
            selectedTextColor: root.foreground
            font.family: root.fontFamily
            font.pixelSize: 16
            focus: true
            cursorDelegate: Rectangle {
              width: 2
              color: root.foreground
              visible: field.activeFocus
            }

            onTextChanged: {
              root.disarm()
              root.problem = ""
            }

            Keys.priority: Keys.BeforeItem
            Keys.onPressed: function (event) {
              var ctrl = (event.modifiers & Qt.ControlModifier) !== 0
              var shift = (event.modifiers & Qt.ShiftModifier) !== 0
              var k = event.key
              // Alt and Super chords are shortcuts, never text.
              if (event.modifiers & (Qt.AltModifier | Qt.MetaModifier)) {
                event.accepted = true
              } else if (k === Qt.Key_Escape) {
                root.act("esc")
                event.accepted = true
              } else if (k === Qt.Key_Return || k === Qt.Key_Enter) {
                // Shift+Enter is a new line; Enter acts on the selected row.
                if (shift) return
                if (!ctrl) root.act("enter")
                event.accepted = true
              } else if ((k === Qt.Key_Up || k === Qt.Key_Down) && !shift && !ctrl) {
                var delta = k === Qt.Key_Up ? -1 : 1
                if (!root.onEdgeLine(delta)) return
                root.move(delta)
                event.accepted = true
              } else if (k === Qt.Key_Tab && !ctrl) {
                root.act("tab")
                event.accepted = true
              } else if (k === Qt.Key_Backtab) {
                root.act("backtab")
                event.accepted = true
              } else if (ctrl && !shift && (k === Qt.Key_N || k === Qt.Key_P)) {
                root.act(k === Qt.Key_N ? "ctrl+n" : "ctrl+p")
                event.accepted = true
              } else if (ctrl && shift && k === Qt.Key_Backspace) {
                // A held key repeats: never let a repeat be the second press.
                if (!event.isAutoRepeat) root.act(Ask.CLOSE_KEY)
                event.accepted = true
              } else if (ctrl && !shift && k >= Qt.Key_1 && k <= Qt.Key_9) {
                root.act("ctrl+" + (k - Qt.Key_0))
                event.accepted = true
              }
            }
          }

          // After the caret, as on the board.
          Text {
            anchors.fill: field
            anchors.leftMargin: 4
            visible: field.length === 0 && field.preeditText === ""
            textFormat: Text.PlainText
            elide: Text.ElideRight
            text: root.t("ask.placeholder")
            color: root.muted
            font.family: root.fontFamily
            font.pixelSize: 16
          }
        }
      }

      // The list and its footer (board 6): rows up to 340 tall, then it
      // scrolls; the footer says what the keys do and what Enter will do.
      BorderSurface {
        id: listSurface
        width: parent.width
        height: contentTopInset + list.height + footer.height + contentBottomInset
        radius: Style.cornerRadius
        color: root.background
        borderSpec: root.borderSpec

        MouseArea {
          anchors.fill: parent
          onClicked: field.forceActiveFocus()
        }

        ListView {
          id: list
          x: listSurface.contentLeftInset
          y: listSurface.contentTopInset
          width: listSurface.width - listSurface.contentLeftInset - listSurface.contentRightInset
          height: count > 0 ? Math.min(contentHeight + topMargin + bottomMargin, 340) : 0
          topMargin: 6
          bottomMargin: 6
          clip: true
          interactive: contentHeight + topMargin + bottomMargin > height
          boundsBehavior: Flickable.StopAtBounds
          model: root.rows

          delegate: Item {
            id: entry
            required property var modelData
            required property int index
            readonly property bool chosen: root.selected !== null && root.selected.id === modelData.id
            x: 6
            width: ListView.view.width - 12
            height: head.height + body.height

            // A group's header: 8 above, 4 below, small caps.
            Item {
              id: head
              width: parent.width
              height: entry.modelData.header !== "" ? 26 : 0
              visible: height > 0

              Text {
                x: 10
                y: 8
                width: parent.width - 20
                height: 14
                verticalAlignment: Text.AlignVCenter
                textFormat: Text.PlainText
                text: entry.modelData.header
                color: root.dim
                font.family: root.fontFamily
                font.pixelSize: 11
                font.bold: true
                font.letterSpacing: 0.88
                font.capitalization: Font.AllUppercase
              }
            }

            Rectangle {
              id: body
              y: head.height
              width: parent.width
              height: 46
              color: entry.chosen ? root.fade(root.foreground, 0.08) : (hover.containsMouse ? root.fade(root.foreground, 0.04) : "transparent")

              MouseArea {
                id: hover
                anchors.fill: parent
                hoverEnabled: true
                onClicked: root.click(entry.modelData.id, 1)
                onDoubleClicked: root.click(entry.modelData.id, 2)
              }

              // The session's bead, as on the rail.
              Item {
                id: icon
                x: 10
                width: 22
                height: 22
                anchors.verticalCenter: parent.verticalCenter

                Bead {
                  anchors.centerIn: parent
                  width: 12
                  height: 12
                  mark: entry.modelData.mark
                  remote: entry.modelData.chip !== ""
                  foreground: root.foreground
                  ground: root.background
                }
              }

              Column {
                x: icon.x + icon.width + 10
                width: slot.x - 10 - 36 - 10 - x
                anchors.verticalCenter: parent.verticalCenter
                spacing: 1

                Row {
                  width: parent.width
                  spacing: 6

                  Text {
                    width: Math.min(implicitWidth, parent.width - (chip.visible ? chip.width + 6 : 0))
                    height: 18
                    verticalAlignment: Text.AlignVCenter
                    textFormat: Text.PlainText
                    elide: Text.ElideRight
                    text: entry.modelData.title
                    color: root.foreground
                    font.family: root.fontFamily
                    font.pixelSize: 13
                    font.bold: true
                  }

                  // Another machine's session wears its name (board 6).
                  Rectangle {
                    id: chip
                    visible: entry.modelData.chip !== ""
                    anchors.verticalCenter: parent.verticalCenter
                    width: chipText.implicitWidth + 10
                    height: 14
                    color: root.fade(Rail.colour("machine"), 0.18)

                    Text {
                      id: chipText
                      anchors.centerIn: parent
                      textFormat: Text.PlainText
                      text: entry.modelData.chip
                      color: Rail.colour("machine")
                      font.family: root.fontFamily
                      font.pixelSize: 10
                      font.bold: true
                    }
                  }
                }

                Text {
                  width: parent.width
                  height: 15
                  verticalAlignment: Text.AlignVCenter
                  textFormat: Text.PlainText
                  elide: Text.ElideMiddle
                  text: entry.modelData.detail
                  color: root.secondary
                  font.family: root.fontFamily
                  // 11.5 px; pixelSize takes whole pixels only.
                  font.pointSize: 11.5 * 0.75
                }
              }

              // ctrl+1..9 on the selected (or hovered) row; past 9 the slot
              // stays, empty, so the columns line up.
              Text {
                id: slot
                x: parent.width - 10 - width
                width: 44
                anchors.verticalCenter: parent.verticalCenter
                horizontalAlignment: Text.AlignRight
                textFormat: Text.PlainText
                text: entry.index < 9 ? "ctrl " + (entry.index + 1) : ""
                visible: entry.chosen || hover.containsMouse
                color: root.muted
                font.family: root.fontFamily
                font.pointSize: 10.5 * 0.75
                font.bold: true
              }
            }
          }
        }

        // The footer: status or hints on the left, Enter's action on the
        // right. A faint band with a line above.
        Rectangle {
          id: footer
          x: listSurface.contentLeftInset
          y: list.y + list.height
          width: list.width
          height: 38
          color: root.fade(root.foreground, 0.03)

          Rectangle {
            width: parent.width
            height: 1
            visible: list.height > 0
            color: root.fade(root.foreground, 0.12)
          }

          Row {
            id: left
            x: 16
            width: parent.width - 32 - (right.visible ? right.width + 12 : 0)
            anchors.verticalCenter: parent.verticalCenter
            spacing: 12
            clip: true

            Row {
              visible: root.foot.status !== ""
              spacing: 6
              width: Math.min(implicitWidth, left.width)

              Text {
                id: statusIcon
                visible: root.foot.icon !== ""
                height: 16
                verticalAlignment: Text.AlignVCenter
                textFormat: Text.PlainText
                // nf-fa-warning; nf-oct-search.
                text: root.foot.icon === "warn" ? "\uf071" : "\uf422"
                // Amber, as the board's warnings: this theme's urgent is grey.
                color: root.foot.tone === "urgent" ? Rail.colour("waiting") : root.muted
                font.family: root.fontFamily
                font.pixelSize: 12
              }

              Text {
                width: Math.min(implicitWidth, left.width - (statusIcon.visible ? statusIcon.width + 6 : 0))
                height: 16
                verticalAlignment: Text.AlignVCenter
                textFormat: Text.PlainText
                elide: Text.ElideRight
                text: root.foot.status
                color: root.foot.tone === "urgent" ? root.foreground : root.secondary
                font.family: root.fontFamily
                font.pixelSize: 12
              }
            }

            Repeater {
              model: root.foot.hints

              Row {
                required property var modelData
                spacing: 4

                Text {
                  height: 16
                  verticalAlignment: Text.AlignVCenter
                  textFormat: Text.PlainText
                  text: parent.modelData.key
                  color: root.secondary
                  font.family: root.fontFamily
                  font.pixelSize: 11
                  font.bold: true
                }

                Text {
                  height: 16
                  verticalAlignment: Text.AlignVCenter
                  textFormat: Text.PlainText
                  text: parent.modelData.what
                  color: root.muted
                  font.family: root.fontFamily
                  font.pixelSize: 12
                }
              }
            }
          }

          Row {
            id: right
            visible: root.foot.enter !== ""
            anchors.right: parent.right
            anchors.rightMargin: 16
            anchors.verticalCenter: parent.verticalCenter
            spacing: 8

            Text {
              height: 18
              verticalAlignment: Text.AlignVCenter
              textFormat: Text.PlainText
              text: root.foot.enter
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: 12
            }

            // The keycap.
            Rectangle {
              width: cap.implicitWidth + 10
              height: 18
              color: root.fade(root.foreground, 0.16)
              border.width: 1
              border.color: root.fade(root.foreground, 0.2)

              Text {
                id: cap
                anchors.centerIn: parent
                textFormat: Text.PlainText
                text: "enter"
                color: root.foreground
                font.family: root.fontFamily
                font.pixelSize: 11
                font.bold: true
              }
            }
          }
        }
      }
    }
  }
}
