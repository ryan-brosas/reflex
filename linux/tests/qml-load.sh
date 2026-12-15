#!/bin/sh
# qml-load.sh: compile every rail plugin .qml with the real Quickshell, so a
# component that cannot compile (a Timer inside a KeyboardPanel's default
# property, a fractional font.pixelSize, a missing import) fails here and not
# in the live bar. It catches compile-time component errors (bad types,
# missing modules, unknown properties, literal fractional sizes), not runtime
# binding errors: components are only compiled (Qt.createComponent), nothing is
# instantiated. Quickshell runs on a private Xvfb with WAYLAND_DISPLAY,
# HYPRLAND_INSTANCE_SIGNATURE and DBUS_SESSION_BUS_ADDRESS unset and a private
# XDG_RUNTIME_DIR, so it cannot reach a running desktop shell. HOME and the
# XDG cache, config, data and state dirs are private too, so it never writes
# into the quickshell cache the live shell uses.
#
#   linux/tests/qml-load.sh [DIR]   DIR defaults to linux/plugin/reflex.rail
#
# OMARCHY_SHELL_DIR  the Omarchy shell mapped as `qs` (default /usr/share/omarchy/shell)
# REQUIRE_QML_LOAD=1 a missing quickshell, Xvfb or shell dir fails instead of
#                    skipping (CI sets it)
#
# Exit 0 every file loads or skipped, 1 a compile error (or a missing tool
# with REQUIRE_QML_LOAD=1).
set -u
repo=$(cd "$(dirname "$0")/../.." && pwd)
dir=${1:-$repo/linux/plugin/reflex.rail}
shell_dir=${OMARCHY_SHELL_DIR:-/usr/share/omarchy/shell}

unavailable() {
  if [ "${REQUIRE_QML_LOAD:-0}" = 1 ]; then
    echo "FAIL: qml-load: $1 (REQUIRE_QML_LOAD=1)" >&2
    exit 1
  fi
  echo "SKIP: qml-load: $1"
  exit 0
}

nl=$(printf '\n_')
nl=${nl%_}
unsafe_name() {
  case $1 in
    *'"'* | *\\* | *"$nl"*) return 0 ;;
  esac
  return 1
}
refuse() {
  echo "FAIL: qml-load: refusing $1 with a double quote, backslash or newline in it (it goes into the generated QML string): $2" >&2
  exit 1
}

command -v quickshell > /dev/null 2>&1 || unavailable "quickshell not installed"
command -v Xvfb > /dev/null 2>&1 || unavailable "Xvfb not installed"
[ -f "$shell_dir/shell.qml" ] || unavailable "no Omarchy shell at $shell_dir (set OMARCHY_SHELL_DIR)"
[ -d "$dir" ] || {
  echo "FAIL: qml-load: no such folder $dir" >&2
  exit 1
}
dir=$(cd "$dir" && pwd)
unsafe_name "$dir" && refuse "a plugin dir" "$dir"
shell_dir=$(cd "$shell_dir" && pwd)

tmp=$(mktemp -d)
xpid=""
qpid=""
cleanup() {
  [ -z "$qpid" ] || kill "$qpid" 2> /dev/null
  [ -z "$xpid" ] || kill "$xpid" 2> /dev/null
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM

files=""
n=0
for f in "$dir"/*.qml; do
  [ -e "$f" ] || continue
  unsafe_name "$f" && refuse "a file name" "$f"
  files="$files\"$(basename "$f")\","
  n=$((n + 1))
done
[ "$n" -gt 0 ] || {
  echo "FAIL: qml-load: no .qml files in $dir" >&2
  exit 1
}

root=$tmp/root
mkdir -p "$root" "$tmp/xdg" "$tmp/home/cache" "$tmp/home/config" "$tmp/home/data" "$tmp/home/state"
chmod 700 "$tmp/xdg"
for e in "$shell_dir"/*; do
  [ "$(basename "$e")" = shell.qml ] || ln -s "$e" "$root/$(basename "$e")"
done
cat > "$root/shell.qml" << QML
import QtQuick
import Quickshell

ShellRoot {
  Component.onCompleted: {
    var dir = "$dir";
    var files = [${files%,}];
    for (var i = 0; i < files.length; i++) {
      var c = Qt.createComponent("file://" + dir + "/" + files[i]);
      if (c.status === Component.Ready) console.log("QLOAD ok " + files[i]);
      else console.log("QLOAD FAIL " + files[i] + "\\n" + c.errorString() + "\\nQLOAD END");
    }
    console.log("QLOAD DONE");
  }
}
QML

Xvfb -screen 0 1280x720x24 -nolisten tcp -ac -displayfd 3 3> "$tmp/disp" > "$tmp/xvfb.log" 2>&1 &
xpid=$!
i=0
while [ ! -s "$tmp/disp" ] && [ $i -lt 100 ]; do
  sleep 0.1
  i=$((i + 1))
done
[ -s "$tmp/disp" ] || {
  echo "FAIL: qml-load: Xvfb did not start" >&2
  cat "$tmp/xvfb.log" >&2
  exit 1
}
disp=$(head -n1 "$tmp/disp")

env -u WAYLAND_DISPLAY -u HYPRLAND_INSTANCE_SIGNATURE -u XAUTHORITY -u DBUS_SESSION_BUS_ADDRESS \
  HOME="$tmp/home" XDG_CACHE_HOME="$tmp/home/cache" XDG_CONFIG_HOME="$tmp/home/config" \
  XDG_DATA_HOME="$tmp/home/data" XDG_STATE_HOME="$tmp/home/state" \
  DISPLAY=":$disp" QT_QPA_PLATFORM=xcb XDG_RUNTIME_DIR="$tmp/xdg" \
  timeout 60 quickshell -p "$root/shell.qml" > "$tmp/log" 2>&1 &
qpid=$!
i=0
while ! grep -q 'QLOAD DONE' "$tmp/log" && kill -0 "$qpid" 2> /dev/null && [ $i -lt 650 ]; do
  sleep 0.1
  i=$((i + 1))
done

if ! grep -q 'QLOAD DONE' "$tmp/log"; then
  echo "FAIL: qml-load: quickshell never finished compiling $dir" >&2
  tail -n 40 "$tmp/log" >&2
  exit 1
fi
bad=$(grep -c 'QLOAD FAIL ' "$tmp/log")
good=$(grep -c 'QLOAD ok ' "$tmp/log")
if [ "$bad" -gt 0 ] || [ "$good" -ne "$n" ]; then
  sed -n '/QLOAD FAIL /,/QLOAD END/p' "$tmp/log" | grep -v 'QLOAD END'
  echo "FAIL: qml-load: $bad of $n file(s) failed to load in $dir" >&2
  exit 1
fi
echo "qml-load: $n files load with quickshell $(quickshell --version 2> /dev/null | head -n1)"
