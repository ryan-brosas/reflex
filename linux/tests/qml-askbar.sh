#!/bin/sh
# qml-askbar.sh: make the Ask bar with the real Quickshell on a private
# headless sway, open it, give it a machine token and a pasted image, and
# check what is drawn: the cluster before the text is shown and as wide as
# its image chip and token pill, and a pill's hover x never sits over the
# token's text. qml-load.sh only compiles; this one instantiates, because
# the bug it guards (tokens and chips built but never drawn: the cluster's
# width read its rows' visibility, which stays false while the cluster is
# hidden) is a runtime binding, not a compile error. Wayland, not Xvfb: the
# bar is an OverlayWindow, a layer-shell surface X11 cannot make.
# Everything is private (XDG_RUNTIME_DIR, HOME, the XDG dirs, no session bus,
# no Hyprland), so it never reaches a running desktop shell.
#
#   linux/tests/qml-askbar.sh [DIR]   DIR defaults to linux/plugin/reflex.rail
#
# OMARCHY_SHELL_DIR     the Omarchy shell mapped as `qs` (default /usr/share/omarchy/shell)
# REQUIRE_QML_ASKBAR=1  a missing quickshell, sway or shell dir fails instead
#                       of skipping (CI sets it)
#
# Exit 0 pass or skipped, 1 a failed check (or a missing tool with
# REQUIRE_QML_ASKBAR=1).
set -u
repo=$(cd "$(dirname "$0")/../.." && pwd)
dir=${1:-$repo/linux/plugin/reflex.rail}
shell_dir=${OMARCHY_SHELL_DIR:-/usr/share/omarchy/shell}

unavailable() {
  if [ "${REQUIRE_QML_ASKBAR:-0}" = 1 ]; then
    echo "FAIL: qml-askbar: $1 (REQUIRE_QML_ASKBAR=1)" >&2
    exit 1
  fi
  echo "SKIP: qml-askbar: $1"
  exit 0
}

command -v quickshell > /dev/null 2>&1 || unavailable "quickshell not installed"
command -v sway > /dev/null 2>&1 || unavailable "sway not installed"
[ -f "$shell_dir/shell.qml" ] || unavailable "no Omarchy shell at $shell_dir (set OMARCHY_SHELL_DIR)"
[ -f "$dir/AskBar.qml" ] || {
  echo "FAIL: qml-askbar: no AskBar.qml in $dir" >&2
  exit 1
}
dir=$(cd "$dir" && pwd)
case $dir in
  *'"'* | *\\*)
    echo "FAIL: qml-askbar: refusing a plugin dir with a double quote or backslash in it: $dir" >&2
    exit 1
    ;;
esac
shell_dir=$(cd "$shell_dir" && pwd)

tmp=$(mktemp -d)
spid=""
qpid=""
cleanup() {
  [ -z "$qpid" ] || kill "$qpid" 2> /dev/null
  [ -z "$spid" ] || kill "$spid" 2> /dev/null
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM

root=$tmp/root
mkdir -p "$root" "$tmp/xdg" "$tmp/home/cache" "$tmp/home/config" "$tmp/home/data" "$tmp/home/state"
chmod 700 "$tmp/xdg"
for e in "$shell_dir"/*; do
  [ "$(basename "$e")" = shell.qml ] || ln -s "$e" "$root/$(basename "$e")"
done
# A 1 x 1 PNG, the pasted image.
echo 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' | base64 -d > "$tmp/pasted.png"

cat > "$root/shell.qml" << QML
import QtQuick
import Quickshell

ShellRoot {
  id: top
  property var bar: null
  property var fails: []

  function find(o, text, depth) {
    if (!o || depth > 60) return null
    if (o.text === text) return o
    var lists = [o.contentItem ? [o.contentItem] : [], o.data || [], o.children || []]
    for (var l = 0; l < lists.length; l++)
      for (var i = 0; i < lists[l].length; i++) {
        var f = find(lists[l][i], text, depth + 1)
        if (f) return f
      }
    return null
  }
  function expect(ok, what) { if (!ok) fails.push(what) }

  Timer {
    id: settle
    interval: 600
    onTriggered: {
      var token = top.find(top.bar, "@vps", 0)
      if (!token) {
        console.log("QASKBAR FAIL no @vps token text in the bar")
      } else {
        var pill = token.parent
        var cluster = pill.parent.parent
        var chips = cluster.children[0]
        chips.forceLayout()
        pill.parent.forceLayout()
        top.expect(cluster.visible, "the token and chip cluster is hidden")
        top.expect(cluster.width > 0, "the token and chip cluster is " + cluster.width + " wide")
        top.expect(chips.width >= 34, "the image chip row is " + chips.width + " wide, not one 34 px chip")
        top.expect(cluster.width >= chips.width + 6 + pill.width, "the cluster (" + cluster.width + ") is narrower than chip + 6 + pill (" + (chips.width + 6 + pill.width) + ")")
        var x = top.find(pill, "\u00d7", 0)
        if (!x) top.fails.push("no hover x on the token")
        else {
          var box = x.parent === pill ? x : x.parent
          top.expect(box.x >= token.x + token.width - 0.5, "the hover x starts at " + box.x + ", over the token text that ends at " + (token.x + token.width))
        }
        for (var i = 0; i < top.fails.length; i++) console.log("QASKBAR FAIL " + top.fails[i])
        if (top.fails.length === 0) console.log("QASKBAR ok cluster " + cluster.width + " chips " + chips.width + " pill " + pill.width)
      }
      console.log("QASKBAR DONE")
    }
  }

  Component.onCompleted: {
    var c = Qt.createComponent("file://$dir/AskBar.qml")
    if (c.status === Component.Ready) bar = c.createObject(top, { opened: true })
    if (!bar) {
      console.log("QASKBAR FAIL AskBar.qml: " + c.errorString())
      console.log("QASKBAR DONE")
      return
    }
    bar.tokMachine = "vps"
    bar.images = ["$tmp/pasted.png"]
    settle.start()
  }
}
QML

printf 'output * resolution 1280x720\n' > "$tmp/sway.conf"
# Arch's sway carries cap_sys_nice; a container that cannot grant it refuses
# the exec. cp drops file capabilities, so run the copy.
cp "$(command -v sway)" "$tmp/sway"
env -u WAYLAND_DISPLAY -u DISPLAY -u SWAYSOCK -u HYPRLAND_INSTANCE_SIGNATURE -u DBUS_SESSION_BUS_ADDRESS \
  HOME="$tmp/home" XDG_RUNTIME_DIR="$tmp/xdg" XDG_CONFIG_HOME="$tmp/home/config" \
  WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1 \
  "$tmp/sway" -c "$tmp/sway.conf" > "$tmp/sway.log" 2>&1 &
spid=$!
wl=""
i=0
while [ -z "$wl" ] && kill -0 "$spid" 2> /dev/null && [ $i -lt 100 ]; do
  sleep 0.1
  for s in "$tmp/xdg"/wayland-*; do
    case $s in *.lock) ;; *) [ -S "$s" ] && wl=$(basename "$s") ;; esac
  done
  i=$((i + 1))
done
[ -n "$wl" ] || {
  echo "FAIL: qml-askbar: headless sway did not start" >&2
  tail -n 20 "$tmp/sway.log" >&2
  exit 1
}

env -u DISPLAY -u SWAYSOCK -u HYPRLAND_INSTANCE_SIGNATURE -u XAUTHORITY -u DBUS_SESSION_BUS_ADDRESS \
  HOME="$tmp/home" XDG_CACHE_HOME="$tmp/home/cache" XDG_CONFIG_HOME="$tmp/home/config" \
  XDG_DATA_HOME="$tmp/home/data" XDG_STATE_HOME="$tmp/home/state" \
  WAYLAND_DISPLAY="$wl" QT_QPA_PLATFORM=wayland XDG_RUNTIME_DIR="$tmp/xdg" \
  timeout 60 quickshell -p "$root/shell.qml" > "$tmp/log" 2>&1 &
qpid=$!
i=0
while ! grep -q 'QASKBAR DONE' "$tmp/log" && kill -0 "$qpid" 2> /dev/null && [ $i -lt 650 ]; do
  sleep 0.1
  i=$((i + 1))
done

if ! grep -q 'QASKBAR DONE' "$tmp/log"; then
  echo "FAIL: qml-askbar: quickshell never finished with the Ask bar" >&2
  tail -n 40 "$tmp/log" >&2
  exit 1
fi
if grep -q 'QASKBAR FAIL' "$tmp/log" || ! grep -q 'QASKBAR ok' "$tmp/log"; then
  sed -n 's/.*QASKBAR FAIL /FAIL: qml-askbar: /p' "$tmp/log" >&2
  exit 1
fi
echo "qml-askbar: $(sed -n 's/.*QASKBAR ok /the Ask bar draws its tokens and chips: /p' "$tmp/log")"
