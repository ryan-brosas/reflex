#!/bin/sh
# End to end for the Ask bar on this machine, against the live shell: the
# reflex.rail plugin as installed by reflex-rail-sync. Opens the bar on every
# monitor in turn over IPC (what SUPER+R runs), checks where it is, that it
# has the keyboard, and that closing gives focus back. Keys go over IPC
# (askType, askKey), never typed: the bar takes the keyboard, and typed keys
# would land in your windows if focus moved. Puts monitor and window focus
# back as it found them.
#
#   linux/tests/e2e/ask.sh
#
# Screenshots of the bar on each monitor go to $E2E_OUT (/tmp/reflex-e2e).
# shellcheck disable=SC2016 # single-quoted jq filters bind $vars in jq, not sh
# shellcheck disable=SC2015 # `check && ok || bad`: ok only echoes and never fails
set -u
cd "$(dirname "$0")/../../.." || exit 1
out=${E2E_OUT:-/tmp/reflex-e2e}
mkdir -p "$out"
w=$(mktemp -d)

passed=0
failed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1"; [ -s "$w/dump" ] && echo "     ask: $(jq -c .ask "$w/dump" 2> /dev/null)"; }

start_monitor=$(hyprctl monitors -j | jq -r '.[] | select(.focused) | .name')
start_window=$(hyprctl activewindow -j 2> /dev/null | jq -r '.address // empty')

focus_monitor() {
  hyprctl dispatch "hl.dsp.focus({ monitor = \"$1\" })" > /dev/null 2>&1 ||
    hyprctl dispatch focusmonitor "$1" > /dev/null 2>&1
}
focus_window() {
  [ -n "$1" ] || return 0
  hyprctl dispatch "hl.dsp.focus({ window = \"address:$1\" })" > /dev/null 2>&1 ||
    hyprctl dispatch focuswindow "address:$1" > /dev/null 2>&1
}

cleanup() {
  omarchy-shell reflex.rail askClose > /dev/null 2>&1
  [ -n "$start_monitor" ] && focus_monitor "$start_monitor"
  focus_window "$start_window"
  rm -rf "$w"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

dump() { omarchy-shell reflex.rail dump > "$w/dump" 2> /dev/null && jq -e .ask "$w/dump" > /dev/null 2>&1; }

# until <seconds> <jq test on the dump>
until_ask() {
  t=$1
  shift
  i=0
  while [ "$i" -lt $((t * 10)) ]; do
    dump && jq -e "$@" "$w/dump" > /dev/null 2>&1 && return 0
    sleep 0.1
    i=$((i + 1))
  done
  return 1
}

# Monitors the reflex-ask layer is on, one name per line.
ask_layers() { hyprctl layers -j | jq -r 'to_entries[] | select([.value.levels[][] | .namespace] | index("reflex-ask")) | .key'; }

# 1. The plugin in the shell is this checkout.
if linux/bin/reflex-rail-sync > "$w/sync" 2>&1; then ok "plugin in the shell is this checkout ($(tail -n 1 "$w/sync" | awk '{print $NF}'))"; else bad "sync: $(cat "$w/sync")"; exit 1; fi

# 2. Closed: nothing mapped.
omarchy-shell reflex.rail askClose > /dev/null 2>&1
if until_ask 2 '.ask.open == false and .ask.visible == false' && [ -z "$(ask_layers)" ]; then
  ok "closed: no window mapped"
else bad "closed: still mapped on $(ask_layers | tr '\n' ' ')"; fi
[ "$(omarchy-shell reflex.rail askType x 2> /dev/null)" = closed ] && ok "closed: typing goes nowhere" || bad "closed: askType took text"

# 3. Each monitor: opens there, in the board's place, with the keyboard;
#    SUPER+R again closes it and focus goes back to the window you were in.
#    The place is written out here on its own: centred, 680 wide, the field's
#    top 22% down below the bar's reserved strip, plus 20.
hyprctl monitors -j | jq -c '.[] | {name, x, y, w: (.width / .scale), h: (.height / .scale), r: .reserved[1]}' > "$w/monitors"
while read -r m; do
  name=$(printf '%s' "$m" | jq -r .name)
  focus_monitor "$name"
  sleep 0.2
  if [ "$(hyprctl monitors -j | jq -r '.[] | select(.focused) | .name')" != "$name" ]; then bad "$name: could not focus it"; continue; fi
  before=$(hyprctl activewindow -j 2> /dev/null | jq -r '.address // empty')
  r=$(omarchy-shell reflex.rail ask 2> /dev/null)
  if [ "$r" = open ] && until_ask 3 '.ask.revealed'; then ok "$name: SUPER+R's call opens it"; else bad "$name: ask said '$r', not revealed"; fi
  layers=$(ask_layers | tr '\n' ' ')
  [ "$layers" = "$name " ] && ok "$name: on this monitor only" || bad "$name: layer on '$layers'"
  if jq -e --argjson m "$m" '.ask as $a
      | ($m.w - 680) / 2 | round as $x
      | ($m.r + 0.22 * ($m.h - $m.r) + 20) | round as $y
      | $a.screen == $m.name and $a.width == 680 and $a.x == $x and $a.y == $y and $a.reserved == $m.r' "$w/dump" > /dev/null; then
    ok "$name: centred, 680 wide, at y $(jq .ask.y "$w/dump") under a $(printf '%s' "$m" | jq .r) px bar"
  else bad "$name: placed wrong (monitor $m)"; fi
  jq -e '.ask.focused' "$w/dump" > /dev/null && ok "$name: the field has the keyboard" || bad "$name: field not focused"
  printf '%s' "$m" | jq -r --slurpfile d "$w/dump" '"\((.x + $d[0].ask.x - 20) | floor),\((.y + $d[0].ask.y - 20) | floor) 720x\($d[0].ask.height + 40)"' > "$w/geo"
  # Revealed is the frame Qt drew; give the compositor a moment to show it.
  sleep 0.3
  grim -g "$(cat "$w/geo")" "$out/ask-$name.png" 2> /dev/null && echo "     shot $out/ask-$name.png"
  r=$(omarchy-shell reflex.rail ask 2> /dev/null)
  if [ "$r" = closed ] && until_ask 2 '.ask.visible == false' && [ -z "$(ask_layers)" ]; then ok "$name: pressed again, it closes"; else bad "$name: toggle said '$r'"; fi
  sleep 0.2
  after=$(hyprctl activewindow -j 2> /dev/null | jq -r '.address // empty')
  [ "$after" = "$before" ] && ok "$name: focus back on the window you were in" || bad "$name: focus went from '$before' to '$after'"
done < "$w/monitors"

# 4. Esc clears what you typed, then closes.
focus_monitor "$start_monitor"
omarchy-shell reflex.rail ask > /dev/null 2>&1
until_ask 3 '.ask.revealed' > /dev/null
omarchy-shell reflex.rail askType 'fix the flaky e2e test in the rail' > /dev/null
until_ask 1 '.ask.chars == 34' && ok "typed text lands in the field" || bad "typed text missing"
geo=$(jq -r --slurpfile d "$w/dump" 'select(.name == $d[0].ask.screen) | "\((.x + $d[0].ask.x - 20) | floor),\((.y + $d[0].ask.y - 20) | floor) 720x\($d[0].ask.height + 40)"' "$w/monitors")
[ -n "$geo" ] && grim -g "$geo" "$out/ask-typed.png" 2> /dev/null && echo "     shot $out/ask-typed.png"
omarchy-shell reflex.rail askKey esc > /dev/null
until_ask 1 '.ask.open and .ask.chars == 0' && ok "esc clears the text and stays open" || bad "esc did not clear"
omarchy-shell reflex.rail askKey esc > /dev/null
until_ask 2 '.ask.open == false and .ask.visible == false' && [ -z "$(ask_layers)" ] && ok "esc on an empty field closes it" || bad "second esc did not close"

# 5. The rail is still there and still connected.
dump && jq -e '.connected and (.beads | length) > 0' "$w/dump" > /dev/null && ok "rail still connected, $(jq '.beads | length' "$w/dump") beads" || bad "rail lost"

echo "e2e ask: $passed passed, $failed failed"
[ "$failed" = 0 ]
