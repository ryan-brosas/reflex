#!/bin/sh
# End to end on this machine, against the live stack: reflexd (systemd), hc,
# and the reflex.rail plugin in the real Omarchy bar. A fake agent reports
# states to hc through OSC 7501, as pi does; the rail must show what reflexd
# says, on every monitor: its state is pushed over /ws/state, and the agents
# hc lost are the one thing it reads (GET /api/stopped, every 3 s). Leaves
# nothing behind: the fake agents are removed and reflexd is running again at
# the end.
#
# It acts only on agents it created (guard.sh): every pane it starts is
# recorded, and answering, sending keys, killing, removing, dismissing,
# resuming and closing all refuse any other pane. A step whose result your own
# agents would change (lost agents on the Stopped card, agents waiting) is
# skipped with a "skip:" line, counted in the last line.
#
#   linux/tests/e2e/rail.sh           all steps
#   E2E_DOWN=0 linux/tests/e2e/rail.sh   skip stopping reflexd
#   E2E_MONITOR=DP-2 linux/tests/e2e/rail.sh   only DP-2 (default: monitor 1,
#                                       Hyprland's id 0; all: every one)
#   E2E_POINTER=1 linux/tests/e2e/rail.sh   let Find's click-away move your
#                                       pointer (wlrctl or ydotool); off, it
#                                       moves focus instead
# Your pointer stays where you leave it: no cursor warps while it runs, and
# focus goes to the run's monitor by dispatch, never by moving the pointer.
# Focus follows your pointer, so if you move it onto another monitor during
# the run, every step that reports while focus is there is a "skip:" line
# naming that monitor (never a pass); focus anywhere else is a failure.
#
# Screenshots of the bar it ran on, and of the Paper board 2 states drawn by
# the plugin itself, go to $E2E_OUT (/tmp/reflex-e2e); with the approved
# board's export at $E2E_BOARD, a side-by-side for review too.
# shellcheck disable=SC2016 # single-quoted jq filters bind $pane in jq, not sh
set -u
e2e=$(cd "$(dirname "$0")" && pwd)
cd "$(dirname "$0")/../../.." || exit 1
repo=$PWD
data=${REFLEX_DATA:-$HOME/.local/share/reflex}
envfile=$data/reflexd.env
out=${E2E_OUT:-/tmp/reflex-e2e}
mkdir -p "$out"
w=$(mktemp -d)
# shellcheck source=/dev/null
. "$e2e/guard.sh"
guard_init "$w/own"
began=$(date '+%Y-%m-%d %H:%M:%S')
# hyprctl finds Hyprland by HYPRLAND_INSTANCE_SIGNATURE, which a shell started
# outside the session (an agent's, a service's) lacks: use the running one's.
if [ -z "${HYPRLAND_INSTANCE_SIGNATURE:-}" ]; then
  for hy in "${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"/hypr/*/; do
    [ -S "$hy.socket.sock" ] && HYPRLAND_INSTANCE_SIGNATURE=$(basename "$hy")
  done
  export HYPRLAND_INSTANCE_SIGNATURE
fi
# The run keeps to one monitor: its terminals, Peek, Find, the drawing check
# and the screenshots are there, and the other monitors are left alone.
# E2E_MONITOR names it; unset: monitor 1 (Hyprland id 0), wherever your
# pointer is; all: every one.
start_monitor=$(hyprctl monitors -j | jq -r '.[] | select(.focused) | .name')
e2e_mon=$(run_monitor)
if [ "$e2e_mon" != all ] && ! hyprctl monitors -j | jq -e --arg m "$e2e_mon" 'any(.[]; .name == $m)' > /dev/null; then
  echo "E2E_MONITOR=$e2e_mon: no such monitor; there are $(hyprctl monitors -j | jq -r '[.[].name] | join(", ")'), or all" >&2
  rm -rf "$w"
  exit 2
fi
focus_monitor() {
  hyprctl dispatch "hl.dsp.focus({ monitor = \"$1\" })" > /dev/null 2>&1 ||
    hyprctl dispatch focusmonitor "$1" > /dev/null 2>&1
}
# What has the keyboard, for a failed focus step: a window on another
# monitor there is most likely someone using it during the run.
holder() { hyprctl activewindow -j 2> /dev/null | jq -r '"\(.class // "nothing") on workspace \(.workspace.name // "-")"'; }
# Peek and the stopped card name their monitor; the Ask bar, Find, a
# notification's Answer and a new terminal open on the focused one, so focus
# goes back to the run's monitor first if it left (focus follows the mouse).
here=$e2e_mon
[ "$here" = all ] && here=""
# The monitor a step reports against (guard.sh pointer_holds).
focus_want=$here
stay() {
  [ -n "$here" ] || return 0
  [ "$(hyprctl monitors -j | jq -r '.[] | select(.focused) | .name')" = "$here" ] && return 0
  echo "note: focus was on $(holder), not $here; moved back"
  focus_monitor "$here"
  sleep 0.3
}

setting() { sed -n "s/^$1=[\"']\{0,1\}\([^\"']*\)[\"']\{0,1\}\$/\1/p" "$envfile" 2>/dev/null | tail -n 1; }
port=$(setting REFLEX_PORT)
port=${port:-47823}

passed=0
failed=0
focus_unverified=0
# Non-focus checks are always judged as found; only focus/placement checks
# (ok_focus / bad_focus) skip when your pointer holds focus on another monitor
# (focus follows the pointer). A failed focus check turned into a skip marks
# the run NOT VERIFIED.
ok() {
  passed=$((passed + 1))
  echo "ok   $1"
}
bad() {
  failed=$((failed + 1))
  echo "FAIL $1"
  [ -s "$w/dump" ] && echo "     rail: $(jq -c '{connected, down, stale, retrying, holding, more, beads: [.beads[] | .pane + ":" + .mark], screens, peek}' "$w/dump" 2>/dev/null)"
}
ok_focus() {
  if ph=$(pointer_holds "$focus_want"); then
    skip "$1 [not counted: focus is on $ph, where your pointer is, not on $focus_want; focus follows the pointer]"
    return 0
  fi
  ok "$1"
}
bad_focus() {
  if ph=$(pointer_holds "$focus_want"); then
    focus_unverified=$((focus_unverified + 1))
    skip "$1 [NOT VERIFIED: focus is on $ph, where your pointer is, not on $focus_want; focus follows the pointer]"
    return 0
  fi
  bad "$1"
}

agent=""
piagent=""
# Every pane the run starts (and the one step 3f resumes) is recorded by own
# (guard.sh) and killed and removed at the end; no other pane is ever touched.
# The throw-away pane the close-agent step ends is one of them.
gone=""
stopped=0
mon=""
# Peek's pin (board 17.6) as you had it: this run sets it off, because the
# steps below answer, wait for the card to close, and open a terminal.
pinned_was=
cleanup() {
  [ -n "$mon" ] && kill "$mon" 2> /dev/null
  omarchy-shell reflex.rail peekKey esc > /dev/null 2>&1
  # Always put the saved pin back, on or off, so an interrupted run never
  # leaves an unpinned user pinned (step 3c3 pins).
  [ -n "${pinned_was:-}" ] && omarchy-shell reflex.rail peekPin "$pinned_was" > /dev/null 2>&1
  omarchy-shell reflex.rail stoppedKey esc > /dev/null 2>&1
  omarchy-shell reflex.rail askClose > /dev/null 2>&1
  omarchy-shell reflex.rail beadsRelease > /dev/null 2>&1
  # The run's own lost panes leave the Stopped card (dismissed by pane, which
  # also closes the kept terminal) and are then removed with everything else
  # it made. A lost pane of yours is not in the list and is not touched.
  if [ -f "$w/own" ]; then
    own_list=$(cat "$w/own")
    for a in $own_list; do
      g_rail stoppedDismiss "$a" > /dev/null 2>&1
      g_close_windows "$a" > /dev/null 2>&1
      g_hc kill "$a" > /dev/null 2>&1
      g_hc rm "$a" > /dev/null 2>&1
    done
  fi
  [ "$stopped" = 1 ] && systemctl --user start reflexd
  # Back to the monitor you were on, if the run moved off it.
  [ "$e2e_mon" != all ] && [ "$e2e_mon" != "$start_monitor" ] && focus_monitor "$start_monitor"
  hyprctl eval "hl.config({ cursor = { no_warps = $warps } })" > /dev/null 2>&1
  rm -rf "$w"
}
# Focus moves to the run's monitor, never your pointer: no cursor warps
# while it runs, put back as they were at the end.
warps=$(hyprctl getoption cursor:no_warps -j 2> /dev/null | jq -r '.bool')
case $warps in true | false) ;; *) warps=false ;; esac
trap cleanup EXIT
trap 'exit 130' INT TERM
hyprctl eval 'hl.config({ cursor = { no_warps = true } })' > /dev/null 2>&1
[ "$e2e_mon" = all ] || focus_monitor "$e2e_mon"

# Type a word into the fake agent and press enter. hc keys, not hc send:
# hc refuses send to an agent that is blocked on you.
type_word() {
  # The fake agent echoes what it is typed, so a screen that does not change
  # means the keys never reached it: say so, and send them once more.
  tw_was=$(hc read "$agent" 2> /dev/null | cksum)
  # shellcheck disable=SC2046 # one key per letter
  g_hc keys "$agent" $(printf '%s' "$1" | sed 's/./& /g') enter > /dev/null 2>&1
  tw_i=0
  while [ "$(hc read "$agent" 2> /dev/null | cksum)" = "$tw_was" ] && [ "$tw_i" -lt 8 ]; do
    sleep 0.25
    tw_i=$((tw_i + 1))
  done
  if [ "$tw_i" -ge 8 ]; then
    echo "note: \"$1\" did not reach $agent's screen in 2 s; sent again"
    # shellcheck disable=SC2046 # one key per letter
    g_hc keys "$agent" $(printf '%s' "$1" | sed 's/./& /g') enter > /dev/null 2>&1
  fi
}

# What the fake agent's screen ends with, for a failure about its state:
# stray input (a terminal's own replies) shows here as ^[ sequences.
screen_tail() { hc read "$agent" 2> /dev/null | grep -v '^[[:space:]]*$' | tail -n 8 | cat -v | sed 's/^/     | /'; }

dump() { omarchy-shell reflex.rail dump > "$w/dump" 2> /dev/null && jq -e . "$w/dump" > /dev/null 2>&1; }
state() { printf 'X-Reflex-Token: %s\n' "$(setting REFLEX_TOKEN)" | curl -fsS -m 5 -H @- "http://127.0.0.1:$port/api/state" > "$w/state" 2> /dev/null; }

# until <seconds> <jq test on the rail dump, $pane bound>
until_rail() {
  t=$1
  shift
  i=0
  while [ "$i" -lt $((t * 4)) ]; do
    dump && jq -e --arg pane "$agent" "$@" "$w/dump" > /dev/null 2>&1 && return 0
    sleep 0.25
    i=$((i + 1))
  done
  return 1
}

# until_state <seconds> <jq test on reflexd's state, $pane bound>
until_state() {
  t=$1
  shift
  i=0
  while [ "$i" -lt $((t * 4)) ]; do
    state && jq -e --arg pane "$agent" "$@" "$w/state" > /dev/null 2>&1 && return 0
    sleep 0.25
    i=$((i + 1))
  done
  return 1
}

# The rail agrees with reflexd: every live bead's mark is its agent's status
# in reflexd's words, the beads plus the counts on the state rows count every
# agent, and every monitor drew every bead. reflexd's status mapping is written
# out here on its own, not taken from Rail.js. The folded stopped ring is not
# an agent: it is marked stopped, with pane "", so it is left out of the
# per-bead checks and of the count (either test would do it; both say why), and
# screen counts still include it (it is drawn).
agrees() {
  i=0
  while [ "$i" -lt 40 ]; do
    if dump && state && jq -e -n --slurpfile d "$w/dump" --slurpfile s "$w/state" '
      def mark: if . == "working" then "working" elif . == "blocked" then "waiting"
        elif . == "done" or . == "finished" then "done" else "idle" end;
      ($s[0].agents | map({key: .pane, value: (.status | mark)}) | from_entries) as $want
      | $d[0] as $r
      | ($r.beads | map(select((.starting | not) and (.stopped | not) and (.state | not) and .pane != ""))) as $beads
      | ($r.beads | map(select(.state == true) | .count) | add // 0) as $folded
      | ($beads | all(.pane as $p | $want[$p] == .mark))
        and (($beads | length) + $folded == ($want | length))
        and (($r.screens | length) >= 1)
        and ($r.screens | to_entries | all(.value == ($r.beads | length)))' > /dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
    i=$((i + 1))
  done
  return 1
}

# 0. The checkout's plugin is the code running in the bar.
if linux/bin/reflex-rail-sync > "$w/sync" 2>&1; then ok "plugin in the bar is this checkout ($(tail -n 1 "$w/sync" | awk '{print $NF}'))"; else bad "sync: $(cat "$w/sync")"; exit 1; fi
# A bead click runs reflex-open-in, so it is installed beside reflex-attach.
if [ -x "$data/bin/reflex-open-in" ]; then ok "the sync put reflex-open-in beside reflex-attach"; else bad "the sync did not install $data/bin/reflex-open-in"; fi

# Every notification the notification server gets, for slice 5's checks.
dbus-monitor --session "type='method_call',interface='org.freedesktop.Notifications',member='Notify'" > "$w/notify.log" 2>&1 &
mon=$!

# Reflex's notifications for a pane, as the notification server got them:
# one "headline<TAB>description" line each. Arguments in dbus-monitor's
# order: app name, replaces id, icon, headline, description; the Answer
# action's argv rides in the hints.
notes() {
  awk -v want="[\"omarchy-shell\",\"reflex.rail\",\"peekHere\",\"$1\"]" '
    function flush() { if (app == "Reflex" && hit) print sum "\t" body; app = ""; sum = ""; body = ""; hit = 0; n = 0 }
    /^method call/ { flush(); next }
    /^   string "/ { n++; v = substr($0, 12, length($0) - 12); if (n == 1) app = v; else if (n == 3) sum = v; else if (n == 4) body = v; next }
    index($0, want) { hit = 1 }
    END { flush() }' "$w/notify.log"
}
# until <seconds> <pane> <count>: that many notifications for it.
until_notes() {
  i=0
  while [ "$i" -lt $(($1 * 4)) ]; do
    [ "$(notes "$2" | grep -c .)" -ge "$3" ] && return 0
    sleep 0.25
    i=$((i + 1))
  done
  return 1
}

# 1. Connected, and nothing running while connected but the socket.
systemctl --user is-active --quiet reflexd || { bad "reflexd is not running"; exit 1; }
if until_rail 15 '.connected and (.retrying | not) and (.holding | not) and (.stale | not) and (.lastError == "")'; then ok "connected to reflexd, no retry or hold timer"; else bad "not connected"; fi
if agrees; then ok "rail agrees with reflexd on $(jq '.beads | length' "$w/dump") beads, on $(jq -r '.screens | keys | join(" and ")' "$w/dump")"; else bad "rail and reflexd disagree"; fi

# 2. A new agent appears, and each state it reports reaches the bead.
agent=$(hc run --bg --json --name reflex-e2e --no-parent --no-notify --label reflex.e2e=1 sh "$repo/linux/tests/e2e/fake-agent.sh" 2> /dev/null | jq -r '.address // empty')
if [ -z "$agent" ]; then bad "could not start the fake agent"; exit 1; fi
own "$agent"
if state; then
  others=$(jq -r --arg a "$agent" '[.agents[] | select(.pane != $a)] | length' "$w/state")
  [ "${others:-0}" -gt 0 ] && echo "note: reflexd has $others other agents; this run acts on $agent and the panes it starts, and on no other"
fi
# A full rail (more than 12 agents) keeps a bead for working and waiting and
# folds done and idle into one row per state with its count, so there the fake
# agent's idle and done are checked in that row; agrees still counts every
# agent.
dump && full=$(jq --arg p "$agent" '((.beads | map(select(.state == true) | .count) | add // 0) + (.beads | map(select((.state | not) and (.stopped | not) and .pane != $p)) | length)) >= 12' "$w/dump")
[ "$full" = true ] && echo "note: the rail is full: done and idle are one row per state ($(jq -c '[.beads[] | select(.state == true) | .mark + ":" + (.count | tostring)]' "$w/dump"))"
shows() {
  if [ "${full:-false}" = true ] && { [ "$1" = idle ] || [ "$1" = "done" ]; }; then
    # Folded: reflexd has it in that state, and the rail counts it in the row
    # for that state.
    i=0
    while [ "$i" -lt 80 ]; do
      if state && dump && jq -e --arg p "$agent" --arg m "$1" '[.agents[] | select(.pane == $p) | .status | if . == "finished" then "done" else . end] == [$m]' "$w/state" > /dev/null &&
        jq -e --arg p "$agent" --arg m "$1" 'all(.beads[]; .pane != $p) and any(.beads[]; .state == true and .mark == $m and .count > 0)' "$w/dump" > /dev/null; then return 0; fi
      sleep 0.25
      i=$((i + 1))
    done
    return 1
  fi
  until_rail 20 --arg mark "$1" 'any(.beads[]; .pane == $pane and .mark == $mark)'
}
if shows idle; then ok "new agent $agent shows idle$([ "$full" = true ] && echo ', in its state row')"; else bad "new agent $agent never showed"; fi
for step in working:working blocked:waiting done:done; do
  word=${step%%:*}
  mark=${step#*:}
  start=$(date +%s%N)
  type_word "$word"
  if shows "$mark"; then
    ok "$word reaches the bead as $mark in $((($(date +%s%N) - start) / 1000000)) ms"
  else
    bad "$word never reached the bead as $mark"
  fi
  agrees || bad "rail and reflexd disagree after $word"
  # Blocked, it waits for one key (its question's answer) before more words.
  [ "$word" = blocked ] && g_hc keys "$agent" 1 > /dev/null 2>&1 && until_rail 10 'any(.beads[]; .pane == $pane and .mark == "working")'
done

# 3. The rail is ordered by state: waiting, then working, done, idle (the Mac's
#    Rail.ordered), the folded states' rows after the beads, and the stopped
#    ring last (it is not an agent). A state change moves a bead now, so its
#    place inside its state — the recents tie-break — is not checked here.
#    A pane an agent started sits under its starter whatever its state
#    (Models-1.6, the Mac's nest), so only depth 0 rows are ranked here.
if dump && jq -e --arg pane "$agent" '
    def rank: if . == "waiting" then 0 elif . == "working" then 1 elif . == "done" then 2 elif . == "idle" then 3 else 4 end;
    ([.beads[] | select(.mark != "stopped") | select((.depth // 0) == 0) | .mark | rank]) as $r
    | ($r == ($r | sort))
      and ([.beads[] | select(.mark == "stopped") | .mark] as $ring
        | if ($ring | length) == 0 then true else (.beads | last | .mark) == "stopped" end)
      and (any(.beads[]; .pane == $pane) or any(.beads[]; .state == true))' "$w/dump" > /dev/null; then
  ok "the rail is ordered by state (waiting, working, done, idle), and $agent is on it"
else bad "the rail is not ordered by state"; fi

# 3b. Click, through open(), the call a bead click makes: its
#     terminal opens in one window of class reflex.<pane> running hc attach;
#     the next click focuses that window, never a second; closing the
#     window leaves the agent running. Hostile ids are refused.
win() { hyprctl clients -j | jq -r --arg c "reflex.$agent" '[.[] | select(.class == $c) | .address] | first // empty'; }
active() { hyprctl activewindow -j | jq -r '.address // empty'; }
wins() { hyprctl clients -j | jq --arg c "reflex.$agent" '[.[] | select(.class == $c)] | length'; }
stay
was=$(active)
start=$(date +%s%N)
if [ "$(g_rail open "$agent" 2> /dev/null)" = ok ]; then
  i=0
  # The window opens first, and hc attach starts inside it a moment later.
  until { [ -n "$(win)" ] && pgrep -fx "hc attach $agent" > /dev/null; } || [ "$i" -ge 40 ]; do sleep 0.25; i=$((i + 1)); done
fi
opened=$(win)
if [ -n "$opened" ] && pgrep -fx "hc attach $agent" > /dev/null; then
  ok "click opened $agent's terminal (window reflex.$agent, hc attach) in $((($(date +%s%N) - start) / 1000000)) ms"
else
  bad "click did not open $agent's terminal"
fi
if [ -n "$opened" ]; then
  # Focus goes elsewhere first, or the focus check proves nothing.
  [ -n "$was" ] && hyprctl dispatch "hl.dsp.focus({ window = \"address:$was\" })" > /dev/null 2>&1
  sleep 0.3
  [ -n "$was" ] && [ "$(active)" = "$was" ] || bad_focus "could not move focus off $agent's window first"
  g_rail open "$agent" > /dev/null 2>&1
  i=0
  until [ "$(active)" = "$opened" ] || [ "$i" -ge 20 ]; do sleep 0.25; i=$((i + 1)); done
  if [ "$(active)" = "$opened" ] && [ "$(wins)" = 1 ]; then ok_focus "second click focused that window, no second one"; else bad_focus "second click: active $(active), $(holder), $(wins) windows"; fi

  # 3b2. Opening it is reading it, and staying in it keeps reading: the
  #      ready item it reported as done went on the open, and a note that
  #      lands while its terminal has the keys is dismissed on the next
  #      state, as the Mac's `if let pane = watching() { seen(pane) }` has
  #      it (Client.swift:511). reflexd's inbox then lists none for it, so
  #      the rail stops counting them.
  if until_rail 10 '.frontPane == $pane'; then ok_focus "the rail sees $agent's terminal as the focused pane"; else bad_focus "the rail does not see $agent's terminal as the focused pane ($(dump && jq -r .frontPane "$w/dump"); keyboard: $(holder))"; fi
  if until_rail 10 '.dismissed > 0' &&
    until_state 10 '(.inbox // []) | map(select(.pane == $pane and .kind != "route" and ((.kind == "ask" and ((.options // []) | length) > 0) | not))) | length == 0'; then
    ok_focus "opening $agent's terminal dismissed its inbox items ($(jq .dismissed "$w/dump") out, none left in reflexd's)"
  else
    bad_focus "opening $agent's terminal left inbox items for it"
  fi
  before=$(jq '.dismissed' "$w/dump")
  printf 'X-Reflex-Token: %s\n' "$(setting REFLEX_TOKEN)" |
    curl -fsS -m 5 -H @- -H "Content-Type: application/json" \
      --data "$(jq -nc --arg p "$agent" '{pane: $p, agent: "reflex e2e", title: "e2e note", body: "a note while you look"}')" \
      "http://127.0.0.1:$port/api/note" > /dev/null
  if until_rail 10 --argjson n "$before" '.dismissed > $n' &&
    until_state 10 '(.inbox // []) | map(select(.pane == $pane)) | length == 0'; then
    ok_focus "a note that landed while its terminal had the keys was read at once (dismissed $before -> $(jq .dismissed "$w/dump"))"
  else
    bad_focus "a note for the pane whose terminal has the keys stayed in the inbox"
  fi

  g_close_windows "$agent"
  i=0
  until [ "$(wins)" = 0 ] || [ "$i" -ge 20 ]; do sleep 0.25; i=$((i + 1)); done
  sleep 0.5
  if [ "$(wins)" = 0 ] && [ "$(hc get "$agent" --json 2> /dev/null | jq -r .state)" = live ] && ! pgrep -fx "hc attach $agent" > /dev/null; then
    ok "closing the window detached; $agent still running"
  else
    bad "after close: $(wins) windows, $agent $(hc get "$agent" --json 2> /dev/null | jq -r .state)"
  fi
  [ -n "$was" ] && hyprctl dispatch "hl.dsp.focus({ window = \"address:$was\" })" > /dev/null 2>&1
fi
# The windows with an odd reflex.* class, counted before and after: yours (a
# window another tool names reflex.something) are in both counts, so only a
# window the hostile ids opened changes it.
odd_wins() { hyprctl clients -j | jq '[.[] | select(.class | startswith("reflex.") and (test("^reflex\\.t[0-9a-z]+$") | not) and (test("^reflex\\.[a-z]+/t[0-9a-z]+$") | not))] | length'; }
odd_before=$(odd_wins)
refused=0
for hostile in '-x' 't1;id' '../t1' 'a/b/c'; do
  [ "$(omarchy-shell reflex.rail open "$hostile" 2> /dev/null)" = refused ] && refused=$((refused + 1))
done
if [ "$refused" = 4 ] && [ "$(odd_wins)" = "$odd_before" ]; then
  ok "hostile ids refused before any command"
else
  bad "hostile ids: $refused of 4 refused"
fi

# 3b2. The two halves of a bead's right-click menu that open no window: the
#      places this machine has (reflex-open-in --list, installed by the sync
#      in step 0), a machine asked while another listing is in flight, Close
#      agent's two presses (Sessions-1.3, AgentPopout-3.0) and its 3 s
#      arming, and the Ask bar aimed at one session (ReflexApp-3.3).
places=""
i=0
while [ "$i" -lt 40 ]; do
  places=$(omarchy-shell reflex.rail openPlaces "" 2> /dev/null)
  [ -n "$places" ] && [ "$places" != null ] && break
  sleep 0.25
  i=$((i + 1))
done
if printf '%s' "$places" | jq -e '(.targets | map(.id) | .[0]) == "attach"
    and any(.targets[]; .id == "files") and any(.targets[]; .id == "shell")
    and (.targets | all(.name != ""))' > /dev/null 2>&1; then
  ok "open in: this machine lists $(printf '%s' "$places" | jq -c '[.targets[].id]') for a bead's folder"
else
  bad "open in: the listing is $places"
fi
# A machine asked while another listing runs is kept and asked again, or its
# menu stays on the terminal-only fallback for the rest of the shell.
omarchy-shell reflex.rail openRefresh "" > /dev/null 2>&1
omarchy-shell reflex.rail openRefresh e2e-nowhere > /dev/null 2>&1
far=""
i=0
while [ "$i" -lt 60 ]; do
  far=$(omarchy-shell reflex.rail openPlaces e2e-nowhere 2> /dev/null)
  [ -n "$far" ] && [ "$far" != null ] && break
  sleep 0.25
  i=$((i + 1))
done
if printf '%s' "$far" | jq -e 'any(.targets[]; .id == "shell")' > /dev/null 2>&1; then
  ok "open in: a machine asked while another listing ran still got listed"
else
  bad "open in: the queued machine's listing is $far"
fi
# Close agent, on a throw-away pane so the fake agent used by the rest of the
# run is never touched: the first press only arms, the second ends it.
gone=$(hc run --bg --json --name reflex-e2e-close --no-parent --no-notify --label reflex.e2e=1 -- sh -c 'sleep 120' 2> /dev/null | jq -r '.address // empty')
if [ -z "$gone" ]; then
  bad "could not start a pane to close"
else
  own "$gone"
  dump && arms0=$(jq '.arms' "$w/dump") && closed0=$(jq '.closed' "$w/dump")
  said=$(g_rail closeArm "$gone" 2> /dev/null)
  dump && armpane=$(jq -r '.closeArmed' "$w/dump") && arms1=$(jq '.arms' "$w/dump")
  if [ "$said" = "armed" ] && [ "$armpane" = "$gone" ] && [ "$arms1" = "$(( ${arms0:-0} + 1 ))" ] &&
    hc get "$gone" --json > /dev/null 2>&1; then
    ok "close agent: the first press only armed it (arms ${arms0:-0} -> $arms1, $gone still there)"
  else
    bad "close agent: first press said \"$said\", closeArmed \"$armpane\", arms $arms0 -> $arms1"
  fi
  # Armed for Ask.CLOSE_MS only: 3 s later it is back to Close agent.
  sleep 3.4
  dump && armpane=$(jq -r '.closeArmed' "$w/dump")
  if [ "$armpane" = "" ]; then ok "close agent: the arming ran out after 3 s"; else bad "close agent: still armed as \"$armpane\" after 3 s"; fi
  said=$(g_rail closeArm "$gone" 2> /dev/null)
  said2=$(g_rail closeArm "$gone" 2> /dev/null)
  # On a full rail an idle pane has no bead of its own, so its bead being
  # gone proves nothing: wait for reflexd's answer, which `closed` counts.
  if [ "$said" = "armed" ] && [ "$said2" = "closing" ] &&
    until_rail 20 --arg q "$gone" --argjson c "${closed0:-0}" 'all(.beads[]; .pane != $q) and .closeArmed == "" and .closed > $c' &&
    dump && [ "$(jq '.closed' "$w/dump")" -gt "${closed0:-0}" ]; then
    ok "close agent: the second press ended $gone, its bead left (closed $(jq '.closed' "$w/dump"))"
  else
    bad "close agent: presses said \"$said\", \"$said2\"; closed $(jq '.closed' "$w/dump" 2> /dev/null) was ${closed0:-0}"
  fi
fi
# Ask this agent: the bar opens with that session picked (QML's
# AskBar.openFor, board 8's "Ask this agent…"), and the pin belongs to that
# bar only: a plain open afterwards starts from nothing picked, not from the
# pane a bead asked for.
stay
said=$(g_rail askFor "$agent" 2> /dev/null)
i=0
while [ "$i" -lt 40 ]; do
  dump && jq -e --arg s "s:$agent" '.ask.open and .ask.selected == $s' "$w/dump" > /dev/null 2>&1 && break
  sleep 0.25
  i=$((i + 1))
done
if dump && jq -e --arg s "s:$agent" '.ask.open and .ask.selected == $s' "$w/dump" > /dev/null 2>&1; then
  ok "ask this agent: the bar opened on $agent (\"$said\")"
else
  bad "ask this agent: said \"$said\", ask $(jq -c '.ask | {open, selected}' "$w/dump" 2> /dev/null)"
fi
omarchy-shell reflex.rail askClose > /dev/null 2>&1
stay
omarchy-shell reflex.rail askFor tzzz9 > /dev/null 2>&1
omarchy-shell reflex.rail askClose > /dev/null 2>&1
omarchy-shell reflex.rail ask > /dev/null 2>&1
i=0
until dump && jq -e '.ask.open' "$w/dump" > /dev/null 2>&1 || [ "$i" -ge 20 ]; do sleep 0.25; i=$((i + 1)); done
sleep 0.5
if dump && jq -e '.ask.open and .ask.selected != "" and .ask.selected != "s:tzzz9" and (.ask.userPicked | not)' "$w/dump" > /dev/null 2>&1; then
  ok "ask: a pin whose row never landed left nothing picked on the next open ($(jq -r '.ask.selected' "$w/dump"))"
else
  bad "ask after a dropped pin: open $(jq -r '.ask.open' "$w/dump" 2> /dev/null), selected \"$(jq -r '.ask.selected' "$w/dump" 2> /dev/null)\""
fi
omarchy-shell reflex.rail askClose > /dev/null 2>&1
until_rail 5 '.ask.open == false' || bad "the Ask bar did not close"

# 3c. Peek through reflexd: the fake agent asks a numbered
#     question; the card shows it with its choices; 2 is sent, the card
#     says so and closes, and the agent got 2. Answered in its terminal
#     first, the card says it moved on. Enter opens the terminal. Keys go
#     through peekKey, the call the card's keys make: typing into the card
#     for real would type into your windows if focus moved.
# The pin is a lasting choice: save yours, run these steps unpinned as they
# were written, and put it back in cleanup.
if dump; then
  if jq -e '.peekPinned == true' "$w/dump" > /dev/null 2>&1; then pinned_was=true; else pinned_was=false; fi
fi
omarchy-shell reflex.rail peekPin false > /dev/null 2>&1
peek_on() {
  type_word blocked
  until_rail 20 'any(.beads[]; .pane == $pane and .mark == "waiting" and .askId != null)' &&
    [ "$(g_rail peek "$agent" "$here" 2> /dev/null)" = ok ] &&
    until_rail 5 '.peek.phase == "ask"'
}
if peek_on && jq -e '.peek.view.via == "reflexd" and .peek.view.question == "Allow e2e edit to notes.txt?" and .peek.view.options == ["1 Yes", "2 No"]' "$w/dump" > /dev/null; then
  ok "peek: the question and its 2 choices, via reflexd, on $(jq -r .peek.screen "$w/dump") (keyboard: $(jq -r .peek.focused "$w/dump"))"
  scr=$(jq -r .peek.screen "$w/dump")
  sleep 0.4 # past the card's fade-in
  hyprctl monitors -j | jq -r --arg s "$scr" '.[] | select(.name == $s) | "\(.x) \(.y) \((.width / .scale) | floor)"' | while read -r x y lw; do
    grim -g "$((x + lw - 560)),$y 560x240" "$out/peek-ask.png" 2> /dev/null
  done
else
  bad "peek did not show the fake agent's question"
fi
answered=$(jq '.answered' "$w/dump")
start=$(date +%s%N)
g_answer 2 > /dev/null 2>&1
if until_rail 10 --argjson n "$answered" '.answered == $n + 1' && until_rail 5 '.peek == null' &&
  hc read "$agent" 2> /dev/null | grep -q 'answered 2'; then
  ok "2 sent from the card in $((($(date +%s%N) - start) / 1000000)) ms; it said sent and closed; the agent got 2"
else
  bad "answer 2 did not reach the agent"
fi
until_rail 10 'any(.beads[]; .pane == $pane and .mark == "working")' || bad "bead did not turn blue after the answer"
if peek_on; then
  g_hc keys "$agent" 1 > /dev/null 2>&1
  if until_rail 10 '.peek.phase == "failed" and .peek.failure == "moved"'; then ok "answered in its terminal first: the card says it moved on"; else bad "card did not notice the agent moved on"; fi
  omarchy-shell reflex.rail peekKey esc > /dev/null 2>&1
  until_rail 5 '.peek == null' || bad "esc did not close the card"
else
  bad "second question did not open"
fi
if peek_on; then
  g_peek_key enter > /dev/null 2>&1
  i=0
  until [ -n "$(win)" ] || [ "$i" -ge 40 ]; do sleep 0.25; i=$((i + 1)); done
  opened=$(win)
  if [ -n "$opened" ] && until_rail 5 '.peek == null'; then ok "enter on the card opened $agent's terminal"; else bad "enter on the card did not open the terminal"; fi
  g_hc keys "$agent" 1 > /dev/null 2>&1
  # Its question stays listed while its terminal has the keys (Asks.swift
  # clearsOnFocus, a348ebd) until reflexd sees the answer land: wait for that,
  # so the next card opens on the next question, not on this one. reflexd
  # holds an answer typed in the terminal for up to 10 s while the same prompt
  # is still painted (main.ts stabilizeBlockedAgent), and this agent leaves it.
  if ! { until_rail 15 'any(.beads[]; .pane == $pane and .mark == "working")' &&
    until_state 15 '(.inbox // []) | map(select(.pane == $pane and .kind == "ask")) | length == 0'; }; then
    bad "the question answered in its terminal stayed listed"
    screen_tail
  fi
  [ -n "$opened" ] && g_close_windows "$agent"
  [ -n "$was" ] && hyprctl dispatch "hl.dsp.focus({ window = \"address:$was\" })" > /dev/null 2>&1
else
  bad "third question did not open"
fi

# 3c2. A permission prompt (Claude's Bash command block): the card shows
#      the request's kind, the command and the question, and the long
#      "don't ask again" choice in two parts; 3 reaches the agent.
type_word permission
if until_rail 20 'any(.beads[]; .pane == $pane and .mark == "waiting" and .askId != null)' &&
  [ "$(g_rail peek "$agent" "$here" 2> /dev/null)" = ok ] &&
  until_rail 5 '.peek.phase == "ask" and .peek.view.code != ""' &&
  jq -e '.peek.view.header == "Command" and (.peek.view.code | startswith("rm -rf /tmp/reflex-e2e-scratch")) and .peek.view.question == "Do you want to proceed?"
    and .peek.view.options == ["1 Yes", "2 Yes, don'"'"'t ask again", "3 No, tell Claude what to do instead"]
    and .peek.view.details[1] == "for rm commands in /mnt/hdd2/projects/reflex/linux/tests/e2e/a-scratch-folder-with-a-long-name"' "$w/dump" > /dev/null; then
  ok "permission card: Command, the command, the question, choice 2 in two parts ($(jq .peek.reads "$w/dump") screen reads)"
  scr=$(jq -r .peek.screen "$w/dump")
  sleep 0.4 # past the card's fade-in
  hyprctl monitors -j | jq -r --arg s "$scr" '.[] | select(.name == $s) | "\(.x) \(.y) \((.width / .scale) | floor)"' | while read -r x y lw; do
    grim -g "$((x + lw - 560)),$y 560x420" "$out/peek-command.png" 2> /dev/null
  done
else
  bad "permission card: $(jq -c '.peek.view | {header, code, question, options, details}' "$w/dump" 2> /dev/null)"
fi
g_answer 3 > /dev/null 2>&1
if until_rail 10 '.peek == null' && sleep 0.3 && hc read "$agent" 2> /dev/null | grep -q 'answered 3'; then ok "3 from the permission card reached the agent"; else bad "3 did not reach the agent"; fi
until_rail 10 'any(.beads[]; .pane == $pane and .mark == "working")' || bad "bead did not turn blue after the permission answer"

# 3c3. The pin (board 17.6): kept open, a click away no longer closes the
#      card, it gives the keys back and stays (your window has them, so an
#      answer key cannot reach it); a click on the card takes them back and
#      still answers. After that the card steps to whatever still waits, or
#      stops on the empty card, and esc closes it.
omarchy-shell reflex.rail peekPin true > /dev/null 2>&1
if peek_on && [ "$(omarchy-shell reflex.rail peekAway 2> /dev/null)" = yielded ] &&
  until_rail 5 '.peekPinned and .peek.yielding and .peek.phase == "ask"'; then
  ok "pinned: a click away yields the keys and keeps the card"
else
  bad "pinned card did not yield: $(jq -c '{peekPinned, peek}' "$w/dump" 2> /dev/null)"
fi
answered=$(jq '.answered' "$w/dump")
said=$(g_answer 2 2> /dev/null)
sleep 1
dump && answered_now=$(jq '.answered' "$w/dump" 2> /dev/null)
if [ "$said" != ok ] && [ "${answered_now:-0}" = "${answered:-0}" ]; then
  ok "yielding: answer key 2 was refused (\"$said\") and nothing was answered"
else
  bad "yielding card took a key: peekKey said \"$said\", answered $answered -> ${answered_now:-}"
fi
if [ "$(omarchy-shell reflex.rail peekTakeKeys 2> /dev/null)" = ok ] && until_rail 5 '.peek != null and (.peek.yielding | not)'; then
  ok "a click on the card takes the keys back"
else
  bad "peekTakeKeys did not take the keys back: $(jq -c .peek "$w/dump" 2> /dev/null)"
fi
g_answer 2 > /dev/null 2>&1
if until_rail 10 --argjson n "${answered:-0}" '.answered == $n + 1' &&
  until_rail 10 '.peek != null and (.peek.phase == "empty" or (.peek.phase == "ask" and .peek.pane != $pane))'; then
  ok "pinned: the answer landed, and the card stepped to $(jq -c '.peek | {phase, pane}' "$w/dump")"
else
  bad "pinned card did not step on: $(jq -c '.peek | {phase, pane, yielding}' "$w/dump" 2> /dev/null)"
fi
omarchy-shell reflex.rail peekKey esc > /dev/null 2>&1
until_rail 5 '.peek == null' || bad "esc did not close the pinned card"
omarchy-shell reflex.rail peekPin false > /dev/null 2>&1

# 3d. The v1 proof, with a real pi: pi blocks on its own select list
#     ("→ Yes"), which reflexd gives no options for; the card reads the
#     list, 3 goes to pi as down down enter, and pi got "No, tell pi what
#     to do". Skipped without pi, or with E2E_PI=0.
if [ "${E2E_PI:-1}" = 1 ] && command -v pi > /dev/null 2>&1; then
  piout=$w/pi-answer
  piagent=$(cd "$w" && hc run --bg --json --name reflex-e2e-pi --no-parent --no-notify --label reflex.e2e=1 env REFLEX_E2E_OUT="$piout" pi --no-session -e "$repo/linux/tests/e2e/pi-ask.ts" 2> /dev/null | jq -r '.address // empty')
  own "$piagent"
  i=0
  until [ "$(hc get "$piagent" --json 2> /dev/null | jq -r '.status.state // empty')" = idle ] || [ "$i" -ge 120 ]; do sleep 0.25; i=$((i + 1)); done
  # shellcheck disable=SC2046 # one key per letter
  g_hc keys "$piagent" $(printf '/reflexask' | sed 's/./& /g') > /dev/null 2>&1
  sleep 0.5
  g_hc keys "$piagent" enter > /dev/null 2>&1
  if until_rail 30 --arg p "$piagent" 'any(.beads[]; .pane == $p and .mark == "waiting" and .askId != null)' &&
    [ "$(g_rail peek "$piagent" "$here" 2> /dev/null)" = ok ] &&
    until_rail 5 '.peek.phase == "ask" and .peek.view.via == "keys" and .peek.view.question == "Allow edit to daemon/src/main.ts?" and (.peek.view.options | length) == 3'; then
    ok "real pi ($piagent) blocked; the card shows its question and its 3 choices"
  else
    bad "real pi's question did not reach the card"
  fi
  start=$(date +%s%N)
  g_answer 3 > /dev/null 2>&1
  i=0
  until grep -q . "$piout" 2> /dev/null || [ "$i" -ge 40 ]; do sleep 0.25; i=$((i + 1)); done
  if [ "$(cat "$piout" 2> /dev/null)" = "No, tell pi what to do" ] && until_rail 5 '.peek == null'; then
    ok "answered pi from the card: it picked \"No, tell pi what to do\" in $((($(date +%s%N) - start) / 1000000)) ms"
  else
    bad "pi did not get the answer: $(cat "$piout" 2> /dev/null)"
  fi
  if [ "$(notes "$piagent")" = "pi is waiting · $(basename "$w")	Allow edit to daemon/src/main.ts?" ]; then
    ok "pi's wait: one notification, with its question"
  else
    bad "pi's notifications: $(notes "$piagent" | tr '\t\n' '|;')"
  fi
  g_end "$piagent"
  piagent=""
fi

# 3e. Waiting signal, by the Mac's rule (Asks.swift shouldSurface, a348ebd):
#     a new question sends one notification, "pi is waiting · <folder>" over
#     its question, whose Answer runs omarchy-shell reflex.rail peekHere
#     <pane>, and bumps the bead (arrivals counts them). A question within
#     10 s of the pane's last one is not news (a redraw or an edit renumbers
#     the same prompt); staying blocked and reconnecting send none. How many
#     of the waits so far (step 2, 3c, 3c2) were news depends on how far apart
#     they came, so this counts from here: each notification so far is the
#     fake agent's question.
until_rail 15 'any(.beads[]; .pane == $pane and .mark == "working")' || bad "fake agent did not get back to work"
# The arrival counter (.arrivals) counts every agent's new questions, yours
# too, so it is asserted only while none of yours is waiting: a question one
# of them asks mid-step would move it, and that is not the rail's fault.
arr=true
if state; then
  fw=$(foreign_of "$w/state" '.agents[]? | select(.status == "blocked") | .pane' | tr '\n' ' ' | sed 's/ $//')
  if [ -n "$fw" ]; then
    arr=false
    skip "arrival counter (.arrivals) in the waiting steps: agents this run did not create are waiting ($fw), their questions would move it; its notifications and beads are still checked"
  fi
fi
printf 'pi is waiting · %s\tAllow e2e edit to notes.txt?\npi is waiting · %s\tDo you want to proceed?\n' "$(basename "$repo")" "$(basename "$repo")" > "$w/want"
heard=$(notes "$agent" | grep -c .)
if [ "$heard" -ge 1 ] && ! notes "$agent" | grep -qvxF -f "$w/want"; then
  ok "$heard notifications for the waits so far, each its question: \"$(notes "$agent" | tail -n 1 | tr '\t' '/')\""
else
  bad "notifications for the waits so far: $(notes "$agent" | tr '\t\n' '|;')"
fi
# Quiet for longer than the window, then a new question: news.
sleep 11
dump && arrived=$(jq .arrivals "$w/dump")
type_word blocked
heard=$((heard + 1))
if until_rail 20 --argjson n "${arrived:-0}" --argjson arr "$arr" 'any(.beads[]; .pane == $pane and .mark == "waiting") and (.arrivals == $n + 1 or ($arr | not))' && until_notes 5 "$agent" "$heard"; then
  ok "a new question after 10 s quiet: the bead bumped (arrival $(jq .arrivals "$w/dump")) and one notification went"
else
  bad "new question after 10 s quiet: arrivals $(jq .arrivals "$w/dump" 2> /dev/null) (was ${arrived:-0}), $(notes "$agent" | grep -c .) notifications, want $heard"
  screen_tail
fi
omarchy-shell reflex.rail reconnect > /dev/null 2>&1
sleep 0.5
if until_rail 10 '.connected and .settled' && sleep 2 && [ "$(notes "$agent" | grep -c .)" = "$heard" ] && dump && jq -e --argjson n "${arrived:-0}" --argjson arr "$arr" '.arrivals == $n + 1 or ($arr | not)' "$w/dump" > /dev/null; then
  ok "still waiting, then a reconnect: no notification again"
else
  bad "a reconnect announced again: $(notes "$agent" | grep -c .) notifications, want $heard"
fi
# The Answer action, as the notification server got it, then run as it would.
argv=$(awk '/string "omarchy-exec-argv"/ { getline; v = $0 } END { print v }' "$w/notify.log" | sed 's/^ *variant *string "//; s/"$//')
expect="[\"omarchy-shell\",\"reflex.rail\",\"peekHere\",\"$agent\"]"
stay
focused=$(hyprctl monitors -j | jq -r '.[] | select(.focused) | .name')
said=""
if [ "$argv" = "$expect" ] && said=$(g_rail peekHere "$agent" 2> /dev/null) && [ "$said" = ok ] &&
  until_rail 5 --arg s "$focused" '.peek.phase == "ask" and .peek.pane == $pane and .peek.screen == $s'; then
  ok_focus "Answer (omarchy-shell reflex.rail peekHere $agent) opened Peek for $agent on the focused monitor, $focused"
else
  bad_focus "Answer: argv $argv, peekHere said \"$said\", peek $(jq -c .peek "$w/dump" 2> /dev/null)"
fi
g_answer 1 > /dev/null 2>&1
until_rail 10 '.peek == null and any(.beads[]; .pane == $pane and .mark == "working")' || bad "answer from the notification's Peek did not land"
# Waiting again at once, for the reflexd restarts in step 5: within 10 s of
# the question just answered, so the bead turns waiting with no bump and no
# notification.
dump && arrived=$(jq .arrivals "$w/dump")
type_word blocked
if until_rail 10 'any(.beads[]; .pane == $pane and .mark == "waiting")' && sleep 3 && dump &&
  jq -e --argjson n "${arrived:-0}" --argjson arr "$arr" '.arrivals == $n or ($arr | not)' "$w/dump" > /dev/null && [ "$(notes "$agent" | grep -c .)" = "$heard" ]; then
  ok "a question within 10 s of the last one: waiting, no bump, no notification"
else
  bad "a question within 10 s of the last one: arrivals $(jq .arrivals "$w/dump" 2> /dev/null) (was ${arrived:-0}), $(notes "$agent" | grep -c .) notifications, want $heard"
  screen_tail
fi


# 3f. Stopped (Paper board 7): the agents hc lost. Two fake agents started
#     with a known kind are killed from outside hc (a signal is a loss; an
#     exit or hc's own kill is an end, hc.ts lostWhy), so /api/stopped lists
#     them: the rail folds them into one empty ring after the live beads with
#     its count, the arrival sends one notification whose Resume and Dismiss
#     actions carry the pane, and the card under the ring dismisses one and
#     resumes the other (POST /api/resume, then /api/close on the lost pane).
#     A resumed harness starts in the throwaway folder, never the repo.
#     The card lists every lost agent, yours too (after a reboot or a hc
#     restart, a dozen): the rows are chosen by pane, never by position, and
#     when /api/stopped lists a pane this run did not create, the steps that
#     act on the card (dismiss, resume) are skipped, not run on your rows. The
#     run's own two are dismissed by pane instead, so they do not linger.
lostdir=$w/stopped
mkdir -p "$lostdir"
lost=""
lost2=""
for n in 1 2; do
  p=$(cd "$lostdir" && hc run --bg --json --name "reflex-e2e-lost$n" --no-parent --no-notify \
    --label reflex.e2e=1 --label reflex.kind=pi sh "$repo/linux/tests/e2e/fake-agent.sh" 2> /dev/null | jq -r '.address // empty')
  if [ -z "$p" ]; then
    bad "could not start lost agent $n"
  elif [ "$n" = 1 ]; then
    lost=$p
    own "$p"
  else
    lost2=$p
    own "$p"
  fi
done
if [ -n "$lost" ] && [ -n "$lost2" ]; then
  i=0
  until state && jq -e --arg p "$lost" --arg q "$lost2" '([.agents[].pane] | index($p) != null and index($q) != null)' "$w/state" > /dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -lt 80 ] || break
    sleep 0.25
  done
  died=0
  for p in "$lost" "$lost2"; do
    if g_signal "$p"; then died=$((died + 1)); fi
  done
  if [ "$died" = 2 ]; then ok "two agents killed from outside hc, as a crash"; else bad "could not kill both agents ($died of 2; hc get keys: $(hc get "$lost" --json 2> /dev/null | jq -c 'keys' 2> /dev/null))"; fi
  # The ring: reflexd lists them (GET /api/stopped), the rail draws one empty
  # bead after the live ones, its count the number listed.
  ring=0
  i=0
  while [ "$i" -lt 80 ]; do
    if dump && jq -e --arg p "$lost" --arg q "$lost2" '
      . as $r
      | ([.stopped[] | split(" ")[0]] | index($p) != null and index($q) != null)
        and any($r.beads[]; .stopped and .count == ($r.stopped | length))' "$w/dump" > /dev/null 2>&1; then
      ring=1
      break
    fi
    sleep 0.25
    i=$((i + 1))
  done
  if [ "$ring" = 1 ]; then
    ringcount=$(dump && jq '.beads[-1].count // 0' "$w/dump")
    ok "two lost agents: one empty ring after the live beads, count ${ringcount:-?}"
    if agrees; then ok "rail agrees with reflexd with the stopped ring drawn"; else bad "the stopped ring broke the rail/reflexd agreement"; fi
  else
    bad "/api/stopped did not list the lost agents: $(dump && jq -c '{stopped, beads: [.beads[] | .pane + ":" + .mark]}' "$w/dump" 2> /dev/null)"
  fi
  # The arrival sent one notification per lost agent, its Resume and Dismiss
  # actions the argv omarchy-shell runs: the pane rides after --with, so both
  # actions carry it.
  resume_argv=$(printf '["omarchy-shell","reflex.rail","stoppedResume","%s"]' "$lost")
  dismiss_argv=$(printf '["omarchy-shell","reflex.rail","stoppedDismiss","%s"]' "$lost2")
  i=0
  until grep -qF "$resume_argv" "$w/notify.log" 2> /dev/null && grep -qF "$dismiss_argv" "$w/notify.log" 2> /dev/null; do
    i=$((i + 1))
    [ "$i" -lt 40 ] || break
    sleep 0.25
  done
  if grep -qF "$resume_argv" "$w/notify.log" && grep -qF "$dismiss_argv" "$w/notify.log"; then
    ok "a lost agent notified once: Resume ($resume_argv) and Dismiss ($dismiss_argv)"
  else
    bad "the stopped notification's actions: $(grep -o 'omarchy-shell.\{0,60\}' "$w/notify.log" 2> /dev/null | sort -u | tr '\n' ' ')"
  fi
  # The card: the ring's click (stoppedHere), both rows, and their keys.
  count=$(dump && jq '.stopped | length' "$w/dump")
  said=$(omarchy-shell reflex.rail stoppedHere "$here" 2> /dev/null)
  if [ "$said" = ok ] && until_rail 5 --argjson n "${count:-0}" '.stoppedOpen and .stoppedCard.count == $n and (.stoppedCard.rows | length) == $n'; then
    ok_focus "the ring opened the stopped card on $(jq -r .stoppedScreen "$w/dump"): $count rows, Resume and ×"
  else
    bad_focus "stoppedHere said \"$said\": $(dump && jq -c '{stoppedOpen, stoppedCard}' "$w/dump" 2> /dev/null)"
  fi
  # What /api/stopped lists now. Lost agents of yours (a reboot, a hc restart:
  # a dozen is usual) are listed too, in hc's order, so the two this run made
  # are not rows 1 and 2. With any pane in it that this run did not create the
  # steps that act on the card are left out; with only its own they run, by
  # pane: the guard refuses a key whose row is not one of the run's.
  printf 'X-Reflex-Token: %s\n' "$(setting REFLEX_TOKEN)" | curl -fsS -m 5 -H @- "http://127.0.0.1:$port/api/stopped" > "$w/stopped.json" 2> /dev/null
  plan=$(stopped_plan "$w/stopped.json")
  keeper=""
  victim=""
  if [ "$plan" = act ] && dump; then
    keeper=$(own_of "$w/dump" '.stopped[] | split(" ")[0]' | sed -n 1p)
    victim=$(own_of "$w/dump" '.stopped[] | split(" ")[0]' | sed -n 2p)
  fi
  if [ "$plan" = act ] && { [ -z "$keeper" ] || [ -z "$victim" ]; }; then
    bad "the stopped card does not list both of this run's lost agents: $(dump && jq -c .stopped "$w/dump" 2> /dev/null)"
    g_stopped_key esc > /dev/null 2>&1
  elif [ "$plan" = act ]; then
    # Down selects the second row without resuming it, and del twice forgets
    # the row the Dismiss is drawn on, not row 1: with two agents lost, the
    # selection has to move and the second row's × has to forget the second
    # agent (a select stuck at 0 would dismiss the wrong one). The second row
    # is found by its pane, not by its place. Each press keeps its own
    # variable and the three are compared after the fact: the same words
    # twice, chained with &&, read as always false to shellcheck (SC2333) even
    # though the second press runs against a rail the first one armed.
    moved=$(g_stopped_select "$victim" 2> /dev/null)
    if until_rail 2 --arg v "$victim" '.stoppedSel == 1 and ((.stopped | map(split(" ")[0]))[.stoppedSel]) == $v'; then ok "the card's selection moved to row 2, $victim's"; else bad "the card's selection did not move to $victim: $(dump && jq -c '{stoppedSel, stoppedArm, stopped}' "$w/dump" 2> /dev/null)"; fi
    del_armed=$(g_stopped_key del 2> /dev/null)
    del_gone=$(g_stopped_key del 2> /dev/null)
    if [ "$moved" = moved ] && [ "$del_armed" = armed ] && [ "$del_gone" = dismissed ]; then
      ok "down moved the selection to row 2, del twice dismissed that row (armed, then gone)"
    else
      bad "row 2 not reached and dismissed (said \"$moved\", then \"$del_armed\", then \"$del_gone\")"
    fi
    i=0
    # Not $gone: that is the throw-away pane the close-agent step ends, and
    # cleanup kills it on the way out.
    dropped=0
    while [ "$i" -lt 80 ]; do
      if dump && jq -e --arg p "$keeper" --arg q "$victim" '
        (.stopped | map(split(" ")[0])) as $s
        | ($s | index($q)) == null and ($s | index($p)) != null' "$w/dump" > /dev/null 2>&1; then
        dropped=1
        break
      fi
      sleep 0.25
      i=$((i + 1))
    done
    if [ "$dropped" = 1 ]; then ok "dismissed $victim: /api/stopped no longer lists it, $keeper still listed"; else bad "dismissed row 2 but /api/stopped still lists $victim (or dropped $keeper)"; fi
    # The key of the row left (its number, found by its pane) resumes it, the
    # lost pane is forgotten once its close lands, and the last row leaving
    # closes the card. Skipped without a real pi (the resumed harness's own
    # CLI), as step 3d is.
    if command -v pi > /dev/null 2>&1; then
      dump && krow=$(jq -r --arg p "$keeper" '(.stopped | map(split(" ")[0]) | index($p)) as $i | if $i == null then empty else $i + 1 end' "$w/dump")
      if [ -n "${krow:-}" ] && [ "$(g_stopped_key "$krow" 2> /dev/null)" = ok ] && until_rail 30 '.resumed >= 1'; then
        ok "$krow resumed $keeper: /api/resume took it ($(jq .resumed "$w/dump") resumed)"
      else
        bad "resume: $(dump && jq -c '{resumed, stoppedBusy, stoppedFailed, stoppedError}' "$w/dump" 2> /dev/null)"
      fi
      i=0
      while [ "$i" -lt 80 ]; do
        if dump && jq -e --arg p "$keeper" '(.stopped | map(split(" ")[0]) | index($p) == null) and (.stoppedOpen | not)' "$w/dump" > /dev/null 2>&1; then
          break
        fi
        sleep 0.25
        i=$((i + 1))
      done
      if dump && jq -e --arg p "$keeper" '(.stopped | map(split(" ")[0]) | index($p) == null) and (.stoppedOpen | not) and ([.beads[] | select(.stopped)] | length == 0)' "$w/dump" > /dev/null 2>&1; then
        ok "resumed $keeper: the lost pane was closed, the ring is gone, the card closed"
      else
        bad "after resume: $(dump && jq -c '{stopped, stoppedOpen}' "$w/dump" 2> /dev/null)"
      fi
      # Its new terminal's agent (in the throwaway folder, which only this run
      # has) is the run's too, and is killed at the end.
      i=0
      p=""
      while [ "$i" -lt 80 ]; do
        for c in $(state && jq -r --arg d "$lostdir" '.agents[] | select(.cwd == $d) | .pane' "$w/state" 2> /dev/null); do
          owns "$c" || {
            p=$c
            break
          }
        done
        [ -n "$p" ] && break
        sleep 0.25
        i=$((i + 1))
      done
      own "$p"
    else
      echo "note: pi is not installed; resume (step 3f) not tried"
    fi
  else
    case $plan in
      "skip unreadable") why="/api/stopped could not be read" ;;
      *) why="/api/stopped lists lost agents this run did not create (${plan#skip foreign }), yours" ;;
    esac
    skip "Stopped card, select/dismiss/resume (step 3f): $why; no row is selected, dismissed or resumed, and this run's two lost agents are dismissed by pane instead"
    g_stopped_key esc > /dev/null 2>&1
    g_rail stoppedDismiss "$lost" > /dev/null 2>&1
    g_rail stoppedDismiss "$lost2" > /dev/null 2>&1
  fi
  lost=""
  lost2=""
fi

# 3g. Find on the rail (ReflexApp-2.5, EdgeStrip-2.0/1.8, Panels-1.6):
#     SUPER+SHIFT+R (ipc find) holds keys on empty query; typing dims
#     non-matches without removing them; double esc clears then releases.
if dump; then
  drawn_before=$(jq '.beads | length' "$w/dump")
  total_before=$(jq '.railKeys.found.of' "$w/dump")
  stay
  if [ "$(omarchy-shell reflex.rail find 2> /dev/null)" = ok ] &&
    until_rail 5 --argjson n "${total_before:-0}" '.railKeys.held and .railKeys.shown and .railKeys.query == "" and .railKeys.found.of == $n and .railKeys.found.n == $n'; then
    ok_focus "find holds rail keys ($total_before agents)"
  else
    bad_focus "find did not hold rail keys"
  fi
  omarchy-shell reflex.rail beadsType re > /dev/null 2>&1
  if until_rail 5 --argjson d "${drawn_before:-0}" --argjson of "${total_before:-0}" '.railKeys.query == "re" and .railKeys.drawn == $d and .railKeys.found.of == $of and (.railKeys.found.n >= 0) and (.railKeys.found.n <= $of) and (([.beads[] | if (.state == true or .stopped == true) then (.matches // 0) else (if .dim == true then 0 else 1 end) end] | add // 0) == .railKeys.found.n) and all(.beads[] | select(.state == true or .stopped == true); (.dim == true) == ((.matches // 0) == 0)) and (if .railKeys.found.n > 0 then (.railKeys.sel >= 0 and .beads[.railKeys.sel].dim != true) else (.railKeys.sel == -1) end)'; then
    ok "find keeps all $drawn_before beads drawn for 're'"
  else
    bad "find 're' changed drawn count or found count"
  fi
  omarchy-shell reflex.rail beadsKey esc > /dev/null 2>&1
  omarchy-shell reflex.rail beadsType zzzzzz > /dev/null 2>&1
  if until_rail 5 --argjson d "${drawn_before:-0}" '.railKeys.query == "zzzzzz" and .railKeys.drawn == $d and .railKeys.found.n == 0 and .railKeys.sel == -1 and all(.beads[]; .dim == true)'; then
    ok "find no-match dims every bead with sel -1"
  else
    bad "find no-match did not dim every bead"
  fi
  omarchy-shell reflex.rail beadsKey esc > /dev/null 2>&1
  if until_rail 5 '.railKeys.held and .railKeys.shown and .railKeys.query == ""'; then
    omarchy-shell reflex.rail beadsType re > /dev/null 2>&1
    # find holds on the focused monitor (Service.qml startFind), and a call on
    # another screen than the held one starts over with no query: the second
    # call has to find the focus where the first one left it.
    stay
    if until_rail 5 '.railKeys.query == "re"' &&
      [ "$(omarchy-shell reflex.rail find 2> /dev/null)" = ok ] &&
      until_rail 5 '.railKeys.held and .railKeys.query == "re"'; then
      ok_focus "re-invoking find on the same screen preserves the query"
    else
      bad_focus "re-invoking find on the same screen dropped the query"
    fi
    omarchy-shell reflex.rail beadsKey esc > /dev/null 2>&1
    omarchy-shell reflex.rail beadsKey esc > /dev/null 2>&1
    if until_rail 5 '(.railKeys.held | not) and (.railKeys.shown | not) and .railKeys.query == ""'; then
      ok "esc clears query then releases rail keys"
    else
      bad "second esc did not release rail keys"
    fi
  else
    bad "first esc did not clear find query while keeping Find open"
    omarchy-shell reflex.rail beadsRelease > /dev/null 2>&1
  fi

  # Click-away / focus loss releases Find on the same monitor.
  stay
  prev_win=$(active)
  if [ "$(omarchy-shell reflex.rail find 2> /dev/null)" = ok ] &&
    until_rail 5 '.railKeys.held and .railKeys.shown and .railKeys.focused'; then
    omarchy-shell reflex.rail beadsType re > /dev/null 2>&1
    sleep 0.2
    find_scr=$(jq -r '.railKeys.screen // empty' "$w/dump")
    released=0
    if [ "${E2E_POINTER:-0}" = 1 ] && { command -v wlrctl > /dev/null 2>&1 || command -v ydotool > /dev/null 2>&1; }; then
      coords=$(hyprctl monitors -j 2> /dev/null | jq -r --arg s "$find_scr" '[.[] | select(.name == $s) | "\(.x + 40) \(.y + ((.height / .scale) | floor) - 40)"][0] // empty')
      if [ -n "$coords" ]; then
        cx=${coords%% *}
        cy=${coords##* }
        if command -v wlrctl > /dev/null 2>&1; then
          wlrctl pointer move "$cx" "$cy" > /dev/null 2>&1 && sleep 0.1 && wlrctl pointer click left > /dev/null 2>&1
        else
          ydotool mousemove --absolute -x "$cx" -y "$cy" > /dev/null 2>&1 && sleep 0.1 && ydotool click 1 > /dev/null 2>&1
        fi
        released=1
      fi
    fi
    tmp_win=""
    if [ "$released" = 0 ]; then
      # The window that takes the focus is this run's own terminal, on this
      # monitor: never one of yours, which could be on another monitor and
      # would be left holding the focus when the run moves it back.
      target_win=""
      if [ -n "$agent" ]; then
        linux/bin/reflex-attach "$agent" > /dev/null 2>&1
        i=0
        while [ "$i" -lt 20 ]; do
          tmp_win=$(win)
          [ -n "$tmp_win" ] && break
          sleep 0.25
          i=$((i + 1))
        done
        target_win=$tmp_win
      fi
      [ -n "$target_win" ] || target_win=$prev_win
      if [ -n "$target_win" ]; then
        hyprctl dispatch "hl.dsp.focus({ window = \"address:$target_win\" })" > /dev/null 2>&1 ||
          hyprctl dispatch focuswindow "address:$target_win" > /dev/null 2>&1
        released=1
      fi
    fi
    if [ "$released" = 1 ] && until_rail 5 '(.railKeys.held | not) and (.railKeys.shown | not) and .railKeys.query == ""'; then
      ok_focus "click-away / focus loss releases Find"
    else
      bad_focus "click-away / focus loss left Find open: $(dump && jq -c .railKeys "$w/dump" 2> /dev/null)"
      omarchy-shell reflex.rail beadsRelease > /dev/null 2>&1
    fi
    if [ -n "$tmp_win" ]; then
      g_close_windows "$agent"
    fi
    if [ -n "$prev_win" ]; then
      hyprctl dispatch "hl.dsp.focus({ window = \"address:$prev_win\" })" > /dev/null 2>&1
    fi
  else
    bad_focus "find did not take keyboard focus before click-away check"
    omarchy-shell reflex.rail beadsRelease > /dev/null 2>&1
  fi
else
  bad "dump failed before find test"
fi

# 5. reflexd down: the last beads stay, dimmed, while it retries; still
#    down after 15 s, the rail empties. Back up, it reconnects and the retry
#    timer stops.
if [ "${E2E_DOWN:-1}" = 1 ]; then
  state && before=$(jq '.agents | length' "$w/state")
  dump && shown=$(jq '(.beads | length) + .more' "$w/dump")
  systemctl --user stop reflexd
  stopped=1
  if until_rail 5 --argjson n "${shown:-0}" '.down and .retrying and .stale and .holding and ((.beads | length) + .more == $n)'; then
    ok "reflexd down: its last $shown beads held, dimmed, retrying"
  else
    bad "rail did not hold its beads when reflexd went down"
  fi
  if until_rail 20 '.down and (.beads | length == 0) and (.stale | not) and (.holding | not)'; then ok "still down after 15 s: rail empty"; else bad "held beads outlived 15 s"; fi
  systemctl --user start reflexd
  stopped=0
  if until_rail 45 '.connected and (.retrying | not)'; then ok "reflexd back: reconnected, retry timer stopped"; else bad "no reconnect after reflexd came back"; fi
  # A restarted reflexd lists no agents until its first hc poll; wait for it,
  # so the check below compares real beads, not 0 with 0.
  i=0
  until state && [ "$(jq '.agents | length' "$w/state")" -ge "${before:-1}" ]; do
    i=$((i + 1))
    [ "$i" -lt 120 ] || break
    sleep 0.25
  done
  if agrees && [ "$(jq '(.beads | map(select(.state == true) | .count) | add // 0) + (.beads | map(select((.starting | not) and (.stopped | not) and (.state | not))) | length)' "$w/dump")" -ge "${before:-1}" ]; then
    ok "rail agrees with reflexd after the restart, ${before:-0} agents back"
  else
    bad "rail and reflexd disagree after the restart"
  fi

  # A quick restart, the usual case: the rail never flashes empty while
  # reflexd comes back and lists its agents again.
  systemctl --user restart reflexd
  start=$(date +%s%N)
  empty=0
  held=0
  back=0
  i=0
  while [ "$i" -lt 160 ]; do
    if dump; then
      jq -e '(.beads | length) + .more == 0' "$w/dump" > /dev/null && empty=$((empty + 1))
      jq -e '.stale' "$w/dump" > /dev/null && held=$((held + 1))
      if jq -e '.connected and (.stale | not) and ((.beads | length) + .more > 0)' "$w/dump" > /dev/null; then
        back=1
        break
      fi
    fi
    sleep 0.25
    i=$((i + 1))
  done
  if [ "$back" = 1 ] && [ "$empty" = 0 ] && [ "$held" -gt 0 ]; then
    ok "quick restart: beads held dimmed, live again in $((($(date +%s%N) - start) / 1000000)) ms, never empty"
  else
    bad "quick restart: back=$back, empty samples=$empty, held samples=$held"
  fi
  if agrees; then ok "rail agrees with reflexd after the quick restart"; else bad "rail and reflexd disagree after the quick restart"; fi
  sleep 2
  n=$(notes "$agent" | grep -c .)
  if [ "$n" = "$heard" ] && dump && jq -e '.settled and any(.beads[]; .pane == $pane and .mark == "waiting")' --arg pane "$agent" "$w/dump" > /dev/null; then
    ok "reflexd restarted twice under a waiting agent: no notification again ($n, as before)"
  else
    bad "notifications after reflexd restarts: $n, want $heard"
    screen_tail
  fi
fi

# 4. The agent goes, and so does its bead.
g_end "$agent"
if until_rail 20 'all(.beads[]; .pane != $pane)'; then ok "bead left with its agent"; else bad "bead stayed after its agent went"; fi
agent=""

# 6. Drawn as approved, on the run's monitor in logical px (a 1.5x monitor's
#    pixels divided by 1.5; with all, the 1x one): beads 18 px apart, 12-13 px clear
#    of the Ask glyph, centred on its line, none wider than its 12 px box
#    (Paper board 2, measured: 17.5-18 apart, 12.5 clear). The lost agents'
#    ring is the last bead, so it measures as one; from two lost its count
#    draws just after it and takes the Ask glyph's place in the last check.
#    No state row may be drawn: a glyph and its count are not an 18 px bead
#    (more than 12 agents, yours included: skipped, not failed). The crop is
#    the right-most 640 px of the monitor, which holds more than the rail:
#    the bar's other widgets sit beyond the Ask glyph. So the Ask glyph is
#    found by its distance from the last bead (a count is within 8 px of the
#    bead's box, the glyph is 11 px or more clear), and nothing after it is
#    counted.
sleep 1
one=$(hyprctl monitors -j | jq -r --arg m "$e2e_mon" '(map(select(if $m == "all" then .scale == 1 else .name == $m end)) | first) // empty | "\(.x) \(.y) \((.width / .scale) | floor) \(.scale)"')
if [ -n "$one" ] && [ "$one" != null ] && dump && [ "$(jq '[.beads[] | select(.state == true)] | length' "$w/dump")" = 0 ]; then
  read -r ox oy ow osc <<EOF
$one
EOF
  grim -g "$((ox + ow - 640)),$oy 640x26" "$w/one.png" 2> /dev/null
  if python3 - "$w/one.png" "$(jq '.beads | length' "$w/dump")" "$osc" > "$w/geom" 2>&1 <<'PY'
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert("RGB")
n = int(sys.argv[2])
sc = float(sys.argv[3])  # the monitor's pixels per logical px
ink = lambda x, y: max(im.getpixel((x, y))) > 60
cols = [x for x in range(im.width) if any(ink(x, y) for y in range(round(2 * sc), round(24 * sc)))]
runs, s, p = [], None, None
for x in cols:
    if s is None: s = x
    elif x != p + 1: runs.append((s, p)); s = x
    p = x
runs.append((s, p))
beads = runs[:n]
# What is drawn between the last bead and the Ask glyph: the folded ring's
# count ("2" and up), one or two runs, or nothing. The ring itself is a bead.
# The Ask glyph is the next run after that; the bar's widgets beyond it are
# not the rail's and are not looked at.
box = (beads[-1][0] + beads[-1][1]) / 2 / sc + 6
label, k, prev = [], n, box
while k < len(runs) and runs[k][0] / sc - prev < (4 if label else 8):
    label.append(runs[k])
    prev = runs[k][1] / sc
    k += 1
assert k < len(runs), "ask glyph"
ask = runs[k]
def rows(a, b):
    ys = [y for y in range(im.height) if any(ink(x, y) for x in range(a, b + 1))]
    return (ys[0] + ys[-1]) / 2
centres = [(a + b) / 2 / sc for a, b in beads]
pitch = [round(b - a, 1) for a, b in zip(centres, centres[1:])]
# From the last bead's 12 px box, not its ink: an idle dot is 4 px in the
# middle of its box, a ring fills it. With a count the bar puts it 3 px after
# the ring's box; without one, the next thing is the Ask glyph, 12 px clear.
gap = (label[0][0] if label else ask[0]) / sc - (centres[-1] + 6)
widths = [(b - a + 1) / sc for a, b in beads]
drift = [abs(rows(a, b) - rows(*ask)) / sc for a, b in beads]
print(f"pitch {sorted(set(pitch))} gap {round(gap, 1)} widest {round(max(widths), 1)} drift {round(max(drift), 1)} at {sc:g}x")
assert len(label) <= 2, "count"
assert all(17 <= d <= 19 for d in pitch), "pitch"
if label:
    assert 1 <= gap <= 5, "count gap"
else:
    assert 11 <= gap <= 14, "gap"
assert max(widths) <= 12, "width"
assert max(drift) <= 1, "vertical"
PY
  then ok "drawn as approved: $(cat "$w/geom")"; else bad "geometry: $(tail -n 2 "$w/geom" | tr '\n' ' ')"; fi
elif [ -n "$one" ] && [ "$one" != null ] && dump; then
  skip "drawn as approved (step 6): the rail draws $(jq '[.beads[] | select(.state == true)] | length' "$w/dump") state rows (more than 12 agents, yours included), and a glyph with its count is not an 18 px bead"
fi

# 7. Paper board 2's states, drawn by the plugin itself (look's preview),
#    and set beside the approved board when its export is at $E2E_BOARD.
b() { printf '{"pane":"t%s","machine":"%s","kind":"pi","folder":"herdr","mark":"%s"}' "$1" "$2" "$3"; }
sr() { printf '{"state":true,"mark":"%s","count":%s,"machine":"","pane":""}' "$1" "$2"; }
calm="[$(b 1 '' working),$(b 2 '' working),$(b 3 '' idle),$(b 4 '' working),$(b 5 '' "done")]"
waiting="[$(b 1 '' working),$(b 2 '' waiting),$(b 3 '' working),$(b 4 '' idle),$(b 5 '' "done")]"
many="[$(b 3 '' waiting),$(b 1 '' working),$(b 2 vps working),$(b 4 '' working),$(b 5 vps working),$(b 6 '' working),$(b 7 '' working),$(sr "done" 3),$(sr idle 5)]"
for s in "calm:$calm:0:false" "waiting:$waiting:0:false" "many:$many:0:false" "empty:[]:0:false" "down:[]:0:true"; do
  name=${s%%:*}
  rest=${s#*:}
  down=${rest##*:}
  rest=${rest%:*}
  more=${rest##*:}
  beads=${rest%:*}
  if omarchy agent look plugin linux/plugin/reflex.rail --set "preview={\"beads\":$beads,\"more\":$more,\"down\":$down,\"stale\":false}" --out "$out/board-$name.png" > "$w/look" 2>&1 &&
    ! grep -qiE 'error|warn' "$w/look"; then
    ok "board 2 $name: drawn, no QML errors"
  else
    bad "board 2 $name: $(tail -n 3 "$w/look" | tr '\n' ' ')"
  fi
done
board=${E2E_BOARD:-$repo/linux/docs/design/boards/board-2.jpg}
if [ -f "$board" ] && python3 - "$board" "$out" <<'PY'
import sys
from PIL import Image
paper, out = Image.open(sys.argv[1]).convert("RGB"), sys.argv[2]
names = ["calm", "waiting", "many", "empty", "down"]
shots = [Image.open(f"{out}/board-{n}.png").convert("RGB") for n in names]
w = paper.width + max(s.width for s in shots) * 2 + 40
sheet = Image.new("RGB", (w, max(paper.height, sum(s.height * 2 + 20 for s in shots))), (28, 28, 28))
sheet.paste(paper, (0, 0))
y = 0
for s in shots:
    sheet.paste(s.resize((s.width * 2, s.height * 2), Image.NEAREST), (paper.width + 40, y))
    y += s.height * 2 + 20
sheet.save(f"{out}/board-2-side-by-side.png")
PY
then echo "side by side: $out/board-2-side-by-side.png"; fi

# 8. What it looks like: the right end of the bar on the run's monitor(s).
hyprctl monitors -j | jq -r --arg m "$e2e_mon" '.[] | select($m == "all" or .name == $m) | "\(.name) \(.x) \(.y) \((.width / .scale) | floor)"' | while read -r name x y lw; do
  grim -g "$((x + lw - 640)),$y 640x26" "$out/rail-$name.png" 2> /dev/null && echo "shot $out/rail-$name.png"
done

# Answers from a browser (the Reflex web app) during the run are someone
# answering this test's agents by hand; they can fail the steps above.
n=$(journalctl --user -u reflexd --since "$began" --no-pager 2> /dev/null | grep 'answer item' | grep -c 'Chrome/')
[ "${n:-0}" -gt 0 ] && echo "note: a browser (the Reflex web app) answered during this run, $n time(s); a step above can fail from that, not from the rail"

# A refusal means a step reached for a pane the run did not create: the run
# is wrong, not your agent, and the line says which.
[ "$(tally refused)" != 0 ] && sed 's/^/     /' "$w/own.refused"
echo "e2e rail: $passed passed, $failed failed$(summary)$([ "$focus_unverified" -gt 0 ] && echo ", NOT VERIFIED ($focus_unverified focus check(s) skipped)")"
[ "$failed" = 0 ] && [ "$(tally refused)" = 0 ]
