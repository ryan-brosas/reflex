import QtQuick
import Quickshell
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Ask.js" as Ask

// The Ask bar (Paper boards 5 and 6, direction A), one per shell, made by
// the service. SUPER+R runs `omarchy-shell reflex.rail ask`, which toggles
// it. Omarchy's OverlayWindow maps a fresh fullscreen surface on the
// focused output and takes the keyboard while it shows; closed, nothing is
// mapped and nothing here runs. No scrim, as on the board: the screen stays
// as it was, and a click anywhere outside the bar closes it.
//
// Slice 1 (tracer): the field. The list, modes and sending come next.
Item {
  id: root

  property var strings: null
  property bool opened: false

  // Omarchy's menu surface, so a theme that styles the menu styles this.
  property string fontFamily: Style.font.menuFamily
  property color background: Commons.Color.menu.background
  property color foreground: Commons.Color.menu.text
  property color border: Commons.Color.menu.border
  readonly property color secondary: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.75)
  readonly property color muted: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.44)
  // 2 px as on the board, not Style.space(2): Style.space draws less at
  // this bar's font size.
  property var borderSpec: Border.surfaceSpec("menu", "border", border, 2)

  // The bar's reserved strip on the monitor it opened on.
  readonly property int reserved: {
    var m = window.targetMonitor
    var o = m ? m.lastIpcObject : null
    // [left, top, right, bottom]; a QVariantList, not a JS Array.
    return o && o.reserved && o.reserved.length >= 2 ? Number(o.reserved[1]) || 0 : 0
  }
  readonly property var spot: Ask.place(window.width, window.height, reserved)

  function t(key) { return strings ? strings.t(key) : key }

  function open() {
    field.text = ""
    opened = true
    Qt.callLater(function () { field.forceActiveFocus() })
  }

  function close() {
    opened = false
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

  // For the e2e: text as if typed, and a key as if pressed.
  function typeIn(text) {
    if (!opened) return "closed"
    field.insert(field.length, String(text))
    return "ok"
  }

  function key(name) {
    if (!opened) return "closed"
    if (name === "esc") {
      clearOrClose()
      return "ok"
    }
    return "no such key"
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
      focused: field.activeFocus,
      chars: field.length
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

    Item {
      id: bar
      x: root.spot.x
      y: root.spot.y
      width: root.spot.width
      height: surface.height

      // The field: mode glyph, then what you type (board 6, state 1).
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

          // Search: a magnifier (nf-oct-search).
          Text {
            id: glyph
            width: 20
            height: 28
            horizontalAlignment: Text.AlignHCenter
            verticalAlignment: Text.AlignVCenter
            textFormat: Text.PlainText
            text: "\uf422"
            color: root.secondary
            font.family: root.fontFamily
            font.pixelSize: 15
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
            selectionColor: Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.25)
            selectedTextColor: root.foreground
            font.family: root.fontFamily
            font.pixelSize: 16
            focus: true
            cursorDelegate: Rectangle {
              width: 2
              color: root.foreground
              visible: field.activeFocus
            }

            Keys.priority: Keys.BeforeItem
            Keys.onPressed: function (event) {
              // Alt and Super chords are shortcuts, never text.
              if (event.modifiers & (Qt.AltModifier | Qt.MetaModifier)) {
                event.accepted = true
              } else if (event.key === Qt.Key_Escape) {
                root.clearOrClose()
                event.accepted = true
              } else if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter) && !(event.modifiers & Qt.ShiftModifier)) {
                // Enter acts on the selected row (next slices); never a new line.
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
    }
  }
}
