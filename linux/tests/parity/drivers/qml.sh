#!/bin/sh
# Drives the Ask bar boards: a private headless sway, the real Quickshell and the pinned Omarchy shell's modules,
# the real linux/plugin/reflex.rail/Service.qml (no patch), and drivers/fake-reflexd.mjs as reflexd. Per state it
# opens the bar, runs the state's IPC steps, then saves capture-full.png (grim), tree.json (the plugin's own
# `tree ask` IPC) and env.json under OUT/STATE. Wayland, because the bar is a layer-shell surface.
# Everything is private (XDG_RUNTIME_DIR, HOME, XDG dirs, no session bus, no Hyprland), so it never reaches a
# running desktop shell or the live reflexd on 47823.
#
#   drivers/qml.sh BOARD_DIR OUT_DIR [STATE...]
#
# OMARCHY_SHELL_DIR  the Omarchy shell (default /usr/share/omarchy/shell)
# PARITY_PLUGIN      the plugin dir to load (default linux/plugin/reflex.rail of this checkout; ci.sh points it at the base)
# PARITY_QML_MODE    sway output mode (default 3840x2160, at scale 1.5)
# Exit 0 captured, 3 a missing tool or shell dir, 1 a state that could not be captured.
set -u
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../../.." && pwd)
shell_dir=${OMARCHY_SHELL_DIR:-/usr/share/omarchy/shell}
[ $# -ge 2 ] || { echo "usage: $0 BOARD_DIR OUT_DIR [STATE...]" >&2; exit 2; }
board=$1
out=$2
shift 2
for tool in quickshell sway grim node; do
  command -v "$tool" > /dev/null 2>&1 || { echo "missing tool: $tool" >&2; exit 3; }
done
[ -f "$shell_dir/shell.qml" ] || { echo "missing tool: no Omarchy shell at $shell_dir (set OMARCHY_SHELL_DIR)" >&2; exit 3; }
shell_dir=$(cd "$shell_dir" && pwd)
mkdir -p "$out"
out=$(cd "$out" && pwd)
board=$(cd "$board" && pwd)

tmp=$(mktemp -d)
spid=""
cleanup() {
  [ -z "$spid" ] || kill "$spid" 2> /dev/null
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM

mkdir -p "$tmp/xdg" "$tmp/home/cache" "$tmp/home/config" "$tmp/home/data" "$tmp/home/.local/state/omarchy/current/theme"
chmod 700 "$tmp/xdg"
cp "$here/../theme/"*.toml "$tmp/home/.local/state/omarchy/current/theme/"
mode=${PARITY_QML_MODE:-3840x2160}
printf 'output * mode %s scale 1.5\ndefault_border none\n' "$mode" > "$tmp/sway.conf"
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
[ -n "$wl" ] || { echo "FAIL: headless sway did not start" >&2; tail -n 20 "$tmp/sway.log" >&2; exit 1; }

env -u DISPLAY -u SWAYSOCK -u HYPRLAND_INSTANCE_SIGNATURE -u XAUTHORITY -u DBUS_SESSION_BUS_ADDRESS \
  HOME="$tmp/home" XDG_CACHE_HOME="$tmp/home/cache" XDG_CONFIG_HOME="$tmp/home/config" \
  XDG_DATA_HOME="$tmp/home/data" XDG_STATE_HOME="$tmp/home/.local/state" \
  WAYLAND_DISPLAY="$wl" QT_QPA_PLATFORM=wayland XDG_RUNTIME_DIR="$tmp/xdg" LANG=C.UTF-8 \
  OMARCHY_PATH="$(dirname "$shell_dir")" PARITY_QML_MODE="$mode" \
  node "$here/qml.mjs" --board "$board" --out "$out" --shell "$shell_dir" --plugin "${PARITY_PLUGIN:-$repo/linux/plugin/reflex.rail}" --states "$*"
