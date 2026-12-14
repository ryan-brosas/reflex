#!/bin/sh
# End to end on this machine, against the live stack: reflexd (systemd), the
# agent core, and the reflex.rail plugin in the real Omarchy bar. A fake agent
# reports states through OSC 7501, as pi does; the rail must show what reflexd
# says: its state is pushed over /ws/state, and the agents the core lost are the
# one thing it reads (GET /api/stopped, every 3 s).
#
# It acts only on agents it started itself: every call that changes anything
# goes through guard.sh by pane, and a key that acts on a row (Peek, Stopped)
# is the plugin's *KeyOn verb, which refuses in the same call when that row is
# not the run's. Your own agents, lost or alive, are never pressed. Keys go over
# IPC into the plugin's own handlers; no keyboard event is made.
#
#   linux/tests/e2e/rail.sh           all steps
#   E2E_DOWN=0 linux/tests/e2e/rail.sh   do not stop reflexd (it is stopped, then
#                                       started, for about 15 s otherwise)
#   E2E_MONITOR=DP-2 linux/tests/e2e/rail.sh   that monitor (default: monitor 1,
#                                       Hyprland's id 0)
# Your pointer is never moved: no cursor warps while it runs, and focus goes to
# the run's monitor by dispatch. Results: passed, failed, skipped (each skip is
# one line saying why, and the last line names them); exit 1 on any failure or
# refused action.
#
# Screenshots of the bar and of the Paper board 2 states go to $E2E_OUT
# (/tmp/reflex-e2e); with the approved board's export at $E2E_BOARD, a
# side-by-side too.
# shellcheck disable=SC2016 # single-quoted jq filters bind $pane in jq, not sh
set -u
cd "$(dirname "$0")/../../.." || exit 1
repo=$PWD
out=${E2E_OUT:-/tmp/reflex-e2e}
mkdir -p "$out"
w=$(mktemp -d)
began=$(date '+%Y-%m-%d %H:%M:%S')
# shellcheck source=/dev/null
. linux/tests/e2e/guard.sh
g_init "$w" || { rm -rf "$w"; exit 2; }
# What has the keyboard, for a failed focus step.
holder() { g_hypr activewindow | jq -r '"\(.class // "nothing") on workspace \(.workspace.name // "-")"'; }
here=$G_MON
stay() { g_stay; }

ok() { g_ok "$1"; }
bad() { g_bad "$1"; [ -s "$w/dump" ] && echo "     rail: $(jq -c '{connected, down, stale, retrying, holding, more, beads: [.beads[] | .pane + ":" + .mark], screens, peek}' "$w/dump" 2> /dev/null)"; }
skip() { g_skip "$1" "$2"; }

agent=""
piagent=""
# The throw-away pane the close-agent step ends.
gone=""
# Peek's pin (board 17.6) as you had it: this run sets it off, because the
# steps below answer, wait for the card to close, and open a terminal.
pinned_was=
cleanup() {
  # Always put the saved pin back, on or off, so an interrupted run never
  # leaves an unpinned user pinned (step 3c3 pins).
  [ -n "${pinned_was:-}" ] && g_ui peekPin "$pinned_was" > /dev/null
  g_cleanup
  rm -rf "$w"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# Type a word into the fake agent and press enter. hc keys, not hc send:
# hc refuses send to an agent that is blocked on you.
type_word() {
  # The fake agent echoes what it is typed, so a screen that does not change
  # means the keys never reached it: say so, and send them once more.
  tw_was=$(g_hcr read "$agent" 2> /dev/null | cksum)
  # shellcheck disable=SC2046 # one key per letter
  g_act keys "$agent" $(printf '%s' "$1" | sed 's/./& /g') enter > /dev/null 2>&1
  tw_i=0
  while [ "$(g_hcr read "$agent" 2> /dev/null | cksum)" = "$tw_was" ] && [ "$tw_i" -lt 8 ]; do
    sleep 0.25
    tw_i=$((tw_i + 1))
  done
  if [ "$tw_i" -ge 8 ]; then
    echo "note: \"$1\" did not reach $agent's screen in 2 s; sent again"
    # shellcheck disable=SC2046 # one key per letter
    g_act keys "$agent" $(printf '%s' "$1" | sed 's/./& /g') enter > /dev/null 2>&1
  fi
}

# What the fake agent's screen ends with, for a failure about its state:
# stray input (a terminal's own replies) shows here as ^[ sequences.
screen_tail() { g_hcr read "$agent" 2> /dev/null | grep -v '^[[:space:]]*$' | tail -n 8 | cat -v | sed 's/^/     | /'; }

dump() { g_read dump "$w/dump"; }
state() { g_get /api/state "$w/state"; }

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
if [ -x "$G_DATA/bin/reflex-open-in" ]; then ok "the sync put reflex-open-in beside the attach helper"; else bad "the sync did not install $G_DATA/bin/reflex-open-in"; fi

# Every notification the notification server gets, for slice 5's checks.
g_watch "$w/notify.log"

# Reflex's notifications for a pane, as the notification server got them:
# one "headline<TAB>description" line each. Arguments in dbus-monitor's
# order: app name, replaces id, icon, headline, description; the Answer
# action's argv rides in the hints.
notes() {
  awk -v want="[\"$G_SHELL\",\"reflex.rail\",\"peekHere\",\"$1\"]" '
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
g_reflexd active || { bad "reflexd is not running"; exit 1; }
if until_rail 15 '.connected and (.retrying | not) and (.holding | not) and (.stale | not) and (.lastError == "")'; then ok "connected to reflexd, no retry or hold timer"; else bad "not connected"; fi
if agrees; then ok "rail agrees with reflexd on $(jq '.beads | length' "$w/dump") beads, on $(jq -r '.screens | keys | join(" and ")' "$w/dump")"; else bad "rail and reflexd disagree"; fi

# 2. A new agent appears, and each state it reports reaches the bead.
agent=$(g_spawn fake reflex-e2e "$repo")
if [ -z "$agent" ]; then bad "could not start the fake agent"; exit 1; fi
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
  [ "$word" = blocked ] && g_act keys "$agent" 1 > /dev/null 2>&1 && until_rail 10 'any(.beads[]; .pane == $pane and .mark == "working")'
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
win() { g_hypr clients | jq -r --arg c "reflex.$agent" '[.[] | select(.class == $c) | .address] | first // empty'; }
active() { g_hypr activewindow | jq -r '.address // empty'; }
wins() { g_hypr clients | jq --arg c "reflex.$agent" '[.[] | select(.class == $c)] | length'; }
stay
was=$(active)
start=$(date +%s%N)
if [ "$(g_act open "$agent" 2> /dev/null)" = ok ]; then
  i=0
  # The window opens first, and hc attach starts inside it a moment later.
  until { [ -n "$(win)" ] && g_attached "$agent" > /dev/null; } || [ "$i" -ge 40 ]; do sleep 0.25; i=$((i + 1)); done
fi
opened=$(win)
if [ -n "$opened" ] && g_attached "$agent" > /dev/null; then
  ok "click opened $agent's terminal (window reflex.$agent, attached) in $((($(date +%s%N) - start) / 1000000)) ms"
else
  bad "click did not open $agent's terminal"
fi
if [ -n "$opened" ]; then
  # Focus goes elsewhere first, or the focus check proves nothing.
  [ -n "$was" ] && g_focus_window "$was"
  sleep 0.3
  [ -n "$was" ] && [ "$(active)" = "$was" ] || bad "could not move focus off $agent's window first"
  g_act open "$agent" > /dev/null 2>&1
  i=0
  until [ "$(active)" = "$opened" ] || [ "$i" -ge 20 ]; do sleep 0.25; i=$((i + 1)); done
  if [ "$(active)" = "$opened" ] && [ "$(wins)" = 1 ]; then ok "second click focused that window, no second one"; else bad "second click: active $(active), $(holder), $(wins) windows"; fi

  # 3b2. Opening it is reading it, and staying in it keeps reading: the
  #      ready item it reported as done went on the open, and a note that
  #      lands while its terminal has the keys is dismissed on the next
  #      state, as the Mac's `if let pane = watching() { seen(pane) }` has
  #      it (Client.swift:511). reflexd's inbox then lists none for it, so
  #      the rail stops counting them.
  if until_rail 10 '.frontPane == $pane'; then ok "the rail sees $agent's terminal as the focused pane"; else bad "the rail does not see $agent's terminal as the focused pane ($(dump && jq -r .frontPane "$w/dump"); keyboard: $(holder))"; fi
  if until_rail 10 '.dismissed > 0' &&
    until_state 10 '(.inbox // []) | map(select(.pane == $pane and .kind != "route" and ((.kind == "ask" and ((.options // []) | length) > 0) | not))) | length == 0'; then
    ok "opening $agent's terminal dismissed its inbox items ($(jq .dismissed "$w/dump") out, none left in reflexd's)"
  else
    bad "opening $agent's terminal left inbox items for it"
  fi
  before=$(jq '.dismissed' "$w/dump")
  g_act note "$agent" "e2e note" "a note while you look"
  if until_rail 10 --argjson n "$before" '.dismissed > $n' &&
    until_state 10 '(.inbox // []) | map(select(.pane == $pane)) | length == 0'; then
    ok "a note that landed while its terminal had the keys was read at once (dismissed $before -> $(jq .dismissed "$w/dump"))"
  else
    bad "a note for the pane whose terminal has the keys stayed in the inbox"
  fi

  [ -n "$was" ] && g_focus_window "$was"
  g_close_windows "$agent"
  i=0
  until [ "$(wins)" = 0 ] || [ "$i" -ge 20 ]; do sleep 0.25; i=$((i + 1)); done
  sleep 0.5
  if [ "$(wins)" = 0 ] && [ "$(g_hcr get "$agent" --json 2> /dev/null | jq -r .state)" = live ] && ! g_attached "$agent" > /dev/null; then
    ok "closing the window detached; $agent still running"
  else
    bad "after close: $(wins) windows, $agent $(g_hcr get "$agent" --json 2> /dev/null | jq -r .state)"
  fi
fi
refused=0
for hostile in '-x' 't1;id' '../t1' 'a/b/c'; do
  [ "$(g_hostile "$hostile")" = refused ] && refused=$((refused + 1))
done
if [ "$refused" = 4 ] && [ "$(g_hypr clients | jq '[.[] | select(.class | startswith("reflex.") and (test("^reflex\\.t[0-9a-z]+$") | not) and (test("^reflex\\.[a-z]+/t[0-9a-z]+$") | not))] | length')" = 0 ]; then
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
  places=$(g_read places "" 2> /dev/null)
  [ -n "$places" ] && [ "$places" != null ] && break
  sleep 0.25
  i=$((i + 1))
done
if printf '%s' "$places" | jq -e '(.targets | map(.id) | .[0]) == "attach"
    and any(.targets[]; .id == "files") and any(.targets[]; .kind == "terminal")
    and (.targets | all(.name != ""))' > /dev/null 2>&1; then
  ok "open in: this machine lists $(printf '%s' "$places" | jq -c '[.targets[].id]') for a bead's folder"
else
  bad "open in: the listing is $places"
fi
# A machine asked while another listing runs is kept and asked again, or its
# menu stays on the terminal-only fallback for the rest of the shell.
g_ui openRefresh "" > /dev/null 2>&1
g_ui openRefresh e2e-nowhere > /dev/null 2>&1
far=""
i=0
while [ "$i" -lt 60 ]; do
  far=$(g_read places e2e-nowhere 2> /dev/null)
  [ -n "$far" ] && [ "$far" != null ] && break
  sleep 0.25
  i=$((i + 1))
done
if printf '%s' "$far" | jq -e 'any(.targets[]; .kind == "terminal")' > /dev/null 2>&1; then
  ok "open in: a machine asked while another listing ran still got listed"
else
  bad "open in: the queued machine's listing is $far"
fi
# Close agent, on a throw-away pane so the fake agent used by the rest of the
# run is never touched: the first press only arms, the second ends it.
gone=$(g_spawn sleep reflex-e2e-close)
if [ -z "$gone" ]; then
  bad "could not start a pane to close"
else
  dump && arms0=$(jq '.arms' "$w/dump") && closed0=$(jq '.closed' "$w/dump")
  said=$(g_act closeArm "$gone" 2> /dev/null)
  dump && armpane=$(jq -r '.closeArmed' "$w/dump") && arms1=$(jq '.arms' "$w/dump")
  if [ "$said" = "armed" ] && [ "$armpane" = "$gone" ] && [ "$arms1" = "$(( ${arms0:-0} + 1 ))" ] &&
    g_hcr get "$gone" --json > /dev/null 2>&1; then
    ok "close agent: the first press only armed it (arms ${arms0:-0} -> $arms1, $gone still there)"
  else
    bad "close agent: first press said \"$said\", closeArmed \"$armpane\", arms $arms0 -> $arms1"
  fi
  # Armed for Ask.CLOSE_MS only: 3 s later it is back to Close agent.
  sleep 3.4
  dump && armpane=$(jq -r '.closeArmed' "$w/dump")
  if [ "$armpane" = "" ]; then ok "close agent: the arming ran out after 3 s"; else bad "close agent: still armed as \"$armpane\" after 3 s"; fi
  said=$(g_act closeArm "$gone" 2> /dev/null)
  said2=$(g_act closeArm "$gone" 2> /dev/null)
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
said=$(g_act askFor "$agent" 2> /dev/null)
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
g_ui askClose > /dev/null 2>&1
stay
g_act askFor "$gone" > /dev/null 2>&1
g_ui askClose > /dev/null 2>&1
g_ui ask > /dev/null 2>&1
i=0
until dump && jq -e '.ask.open' "$w/dump" > /dev/null 2>&1 || [ "$i" -ge 20 ]; do sleep 0.25; i=$((i + 1)); done
sleep 0.5
if dump && jq -e '.ask.open and .ask.selected != "" and .ask.selected != "s:tzzz9" and (.ask.userPicked | not)' "$w/dump" > /dev/null 2>&1; then
  ok "ask: a pin whose row never landed left nothing picked on the next open ($(jq -r '.ask.selected' "$w/dump"))"
else
  bad "ask after a dropped pin: open $(jq -r '.ask.open' "$w/dump" 2> /dev/null), selected \"$(jq -r '.ask.selected' "$w/dump" 2> /dev/null)\""
fi
g_ui askClose > /dev/null 2>&1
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
g_ui peekPin false > /dev/null 2>&1
peek_on() {
  type_word blocked
  until_rail 20 'any(.beads[]; .pane == $pane and .mark == "waiting" and .askId != null)' &&
    [ "$(g_act peek "$agent" "$here" 2> /dev/null)" = ok ] &&
    until_rail 5 '.peek.phase == "ask"'
}
if peek_on && jq -e '.peek.view.via == "reflexd" and .peek.view.question == "Allow e2e edit to notes.txt?" and .peek.view.options == ["1 Yes", "2 No"]' "$w/dump" > /dev/null; then
  ok "peek: the question and its 2 choices, via reflexd, on $(jq -r .peek.screen "$w/dump") (keyboard: $(jq -r .peek.focused "$w/dump"))"
  scr=$(jq -r .peek.screen "$w/dump")
  sleep 0.4 # past the card's fade-in
  g_hypr monitors | jq -r --arg s "$scr" '.[] | select(.name == $s) | "\(.x) \(.y) \((.width / .scale) | floor)"' | while read -r x y lw; do
    grim -g "$((x + lw - 560)),$y 560x240" "$out/peek-ask.png" 2> /dev/null
  done
else
  bad "peek did not show the fake agent's question"
fi
answered=$(jq '.answered' "$w/dump")
start=$(date +%s%N)
g_act peekKeyOn "$agent" 2 > /dev/null 2>&1
if until_rail 10 --argjson n "$answered" '.answered == $n + 1' && until_rail 5 '.peek == null' &&
  g_hcr read "$agent" 2> /dev/null | grep -q 'answered 2'; then
  ok "2 sent from the card in $((($(date +%s%N) - start) / 1000000)) ms; it said sent and closed; the agent got 2"
else
  bad "answer 2 did not reach the agent"
fi
until_rail 10 'any(.beads[]; .pane == $pane and .mark == "working")' || bad "bead did not turn blue after the answer"
if peek_on; then
  g_act keys "$agent" 1 > /dev/null 2>&1
  if until_rail 10 '.peek.phase == "failed" and .peek.failure == "moved"'; then ok "answered in its terminal first: the card says it moved on"; else bad "card did not notice the agent moved on"; fi
  g_nav peek esc > /dev/null 2>&1
  until_rail 5 '.peek == null' || bad "esc did not close the card"
else
  bad "second question did not open"
fi
if peek_on; then
  g_act peekKeyOn "$agent" enter > /dev/null 2>&1
  i=0
  until [ -n "$(win)" ] || [ "$i" -ge 40 ]; do sleep 0.25; i=$((i + 1)); done
  opened=$(win)
  if [ -n "$opened" ] && until_rail 5 '.peek == null'; then ok "enter on the card opened $agent's terminal"; else bad "enter on the card did not open the terminal"; fi
  g_act keys "$agent" 1 > /dev/null 2>&1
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
  [ -n "$was" ] && g_focus_window "$was"
  [ -n "$opened" ] && g_close_windows "$agent"
else
  bad "third question did not open"
fi

# 3c2. A permission prompt (Claude's Bash command block): the card shows
#      the request's kind, the command and the question, and the long
#      "don't ask again" choice in two parts; 3 reaches the agent.
type_word permission
if until_rail 20 'any(.beads[]; .pane == $pane and .mark == "waiting" and .askId != null)' &&
  [ "$(g_act peek "$agent" "$here" 2> /dev/null)" = ok ] &&
  until_rail 5 '.peek.phase == "ask" and .peek.view.code != ""' &&
  jq -e '.peek.view.header == "Command" and (.peek.view.code | startswith("rm -rf /tmp/reflex-e2e-scratch")) and .peek.view.question == "Do you want to proceed?"
    and .peek.view.options == ["1 Yes", "2 Yes, don'"'"'t ask again", "3 No, tell Claude what to do instead"]
    and .peek.view.details[1] == "for rm commands in /mnt/hdd2/projects/reflex/linux/tests/e2e/a-scratch-folder-with-a-long-name"' "$w/dump" > /dev/null; then
  ok "permission card: Command, the command, the question, choice 2 in two parts ($(jq .peek.reads "$w/dump") screen reads)"
  scr=$(jq -r .peek.screen "$w/dump")
  sleep 0.4 # past the card's fade-in
  g_hypr monitors | jq -r --arg s "$scr" '.[] | select(.name == $s) | "\(.x) \(.y) \((.width / .scale) | floor)"' | while read -r x y lw; do
    grim -g "$((x + lw - 560)),$y 560x420" "$out/peek-command.png" 2> /dev/null
  done
else
  bad "permission card: $(jq -c '.peek.view | {header, code, question, options, details}' "$w/dump" 2> /dev/null)"
fi
g_act peekKeyOn "$agent" 3 > /dev/null 2>&1
if until_rail 10 '.peek == null' && sleep 0.3 && g_hcr read "$agent" 2> /dev/null | grep -q 'answered 3'; then ok "3 from the permission card reached the agent"; else bad "3 did not reach the agent"; fi
until_rail 10 'any(.beads[]; .pane == $pane and .mark == "working")' || bad "bead did not turn blue after the permission answer"

# 3c3. The pin (board 17.6): kept open, a click away no longer closes the
#      card, it gives the keys back and stays (your window has them, so an
#      answer key cannot reach it); a click on the card takes them back and
#      still answers. After that the card steps to whatever still waits, or
#      stops on the empty card, and esc closes it.
g_ui peekPin true > /dev/null 2>&1
if peek_on && [ "$(g_ui peekAway 2> /dev/null)" = yielded ] &&
  until_rail 5 '.peekPinned and .peek.yielding and .peek.phase == "ask"'; then
  ok "pinned: a click away yields the keys and keeps the card"
else
  bad "pinned card did not yield: $(jq -c '{peekPinned, peek}' "$w/dump" 2> /dev/null)"
fi
answered=$(jq '.answered' "$w/dump")
said=$(g_act peekKeyOn "$agent" 2)
sleep 1
dump && answered_now=$(jq '.answered' "$w/dump" 2> /dev/null)
if [ "$said" != ok ] && [ "${answered_now:-0}" = "${answered:-0}" ]; then
  ok "yielding: answer key 2 was refused (\"$said\") and nothing was answered"
else
  bad "yielding card took a key: the key said \"$said\", answered $answered -> ${answered_now:-}"
fi
if [ "$(g_ui peekTakeKeys 2> /dev/null)" = ok ] && until_rail 5 '.peek != null and (.peek.yielding | not)'; then
  ok "a click on the card takes the keys back"
else
  bad "peekTakeKeys did not take the keys back: $(jq -c .peek "$w/dump" 2> /dev/null)"
fi
g_act peekKeyOn "$agent" 2 > /dev/null 2>&1
if until_rail 10 --argjson n "${answered:-0}" '.answered == $n + 1' &&
  until_rail 10 '.peek != null and (.peek.phase == "empty" or (.peek.phase == "ask" and .peek.pane != $pane))'; then
  ok "pinned: the answer landed, and the card stepped to $(jq -c '.peek | {phase, pane}' "$w/dump")"
else
  bad "pinned card did not step on: $(jq -c '.peek | {phase, pane, yielding}' "$w/dump" 2> /dev/null)"
fi
g_nav peek esc > /dev/null 2>&1
until_rail 5 '.peek == null' || bad "esc did not close the pinned card"
g_ui peekPin false > /dev/null 2>&1

# 3d. The v1 proof, with a real pi: pi blocks on its own select list
#     ("→ Yes"), which reflexd gives no options for; the card reads the
#     list, 3 goes to pi as down down enter, and pi got "No, tell pi what
#     to do". Skipped without pi, or with E2E_PI=0.
if [ "${E2E_PI:-1}" = 1 ] && command -v pi > /dev/null 2>&1; then
  piout=$w/pi-answer
  piagent=$(g_spawn pi reflex-e2e-pi "$piout")
  i=0
  until [ "$(g_hcr get "$piagent" --json 2> /dev/null | jq -r '.status.state // empty')" = idle ] || [ "$i" -ge 120 ]; do sleep 0.25; i=$((i + 1)); done
  # shellcheck disable=SC2046 # one key per letter
  g_act keys "$piagent" $(printf '/reflexask' | sed 's/./& /g') > /dev/null 2>&1
  sleep 0.5
  g_act keys "$piagent" enter > /dev/null 2>&1
  if until_rail 30 --arg p "$piagent" 'any(.beads[]; .pane == $p and .mark == "waiting" and .askId != null)' &&
    [ "$(g_act peek "$piagent" "$here" 2> /dev/null)" = ok ] &&
    until_rail 5 '.peek.phase == "ask" and .peek.view.via == "keys" and .peek.view.question == "Allow edit to daemon/src/main.ts?" and (.peek.view.options | length) == 3'; then
    ok "real pi ($piagent) blocked; the card shows its question and its 3 choices"
  else
    bad "real pi's question did not reach the card"
  fi
  start=$(date +%s%N)
  g_act peekKeyOn "$piagent" 3 > /dev/null 2>&1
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
  g_act kill "$piagent" > /dev/null 2>&1
  g_act rm "$piagent" > /dev/null 2>&1
  piagent=""
else
  skip "real pi question (3d)" "pi is not installed, or E2E_PI=0"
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
if until_rail 20 --argjson n "${arrived:-0}" 'any(.beads[]; .pane == $pane and .mark == "waiting") and .arrivals == $n + 1' && until_notes 5 "$agent" "$heard"; then
  ok "a new question after 10 s quiet: the bead bumped (arrival $(jq .arrivals "$w/dump")) and one notification went"
else
  bad "new question after 10 s quiet: arrivals $(jq .arrivals "$w/dump" 2> /dev/null) (was ${arrived:-0}), $(notes "$agent" | grep -c .) notifications, want $heard"
  screen_tail
fi
g_ui reconnect > /dev/null 2>&1
sleep 0.5
if until_rail 10 '.connected and .settled' && sleep 2 && [ "$(notes "$agent" | grep -c .)" = "$heard" ] && dump && jq -e --argjson n "${arrived:-0}" '.arrivals == $n + 1' "$w/dump" > /dev/null; then
  ok "still waiting, then a reconnect: no notification again"
else
  bad "a reconnect announced again: $(notes "$agent" | grep -c .) notifications, want $heard"
fi
# The Answer action, as the notification server got it, then run as it would.
argv=$(awk '/string "omarchy-exec-argv"/ { getline; v = $0 } END { print v }' "$w/notify.log" | sed 's/^ *variant *string "//; s/"$//')
expect="[\"$G_SHELL\",\"reflex.rail\",\"peekHere\",\"$agent\"]"
stay
focused=$(g_hypr monitors | jq -r '.[] | select(.focused) | .name')
said=""
if [ "$argv" = "$expect" ] && said=$(g_act peekHere "$agent" 2> /dev/null) && [ "$said" = ok ] &&
  until_rail 5 --arg s "$focused" '.peek.phase == "ask" and .peek.pane == $pane and .peek.screen == $s'; then
  ok "Answer (peekHere $agent) opened Peek for $agent on the focused monitor, $focused"
else
  bad "Answer: argv $argv, peekHere said \"$said\", peek $(jq -c .peek "$w/dump" 2> /dev/null)"
fi
g_act peekKeyOn "$agent" 1 > /dev/null 2>&1
until_rail 10 '.peek == null and any(.beads[]; .pane == $pane and .mark == "working")' || bad "answer from the notification's Peek did not land"
# Waiting again at once, for the reflexd restarts in step 5: within 10 s of
# the question just answered, so the bead turns waiting with no bump and no
# notification.
dump && arrived=$(jq .arrivals "$w/dump")
type_word blocked
if until_rail 10 'any(.beads[]; .pane == $pane and .mark == "waiting")' && sleep 3 && dump &&
  jq -e --argjson n "${arrived:-0}" '.arrivals == $n' "$w/dump" > /dev/null && [ "$(notes "$agent" | grep -c .)" = "$heard" ]; then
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
lostdir=$w/stopped
mkdir -p "$lostdir"
lost=$(g_spawn lost reflex-e2e-lost1 "$lostdir")
lost2=$(g_spawn lost reflex-e2e-lost2 "$lostdir")
[ -n "$lost" ] || bad "could not start lost agent 1"
[ -n "$lost2" ] || bad "could not start lost agent 2"
# The row of a pane in the card, as the plugin lists them (/api/stopped's order),
# and the selection moved onto it. Arrows act on no agent; the keys that do
# (a digit, del, enter) are the plugin's stoppedKeyOn, by pane, below. Your own
# lost agents, which are listed first after a reboot, are walked past and never
# pressed.
row_of() { dump && jq -r --arg p "$1" '[.stopped[] | split(" ")[0]] | index($p) // empty' "$w/dump"; }
select_row() {
  sr_at=$(row_of "$1")
  [ -n "$sr_at" ] || return 1
  sr_i=0
  while [ "$sr_i" -le "$(jq '.stopped | length' "$w/dump")" ]; do g_nav stopped up > /dev/null; sr_i=$((sr_i + 1)); done
  sr_i=0
  while [ "$sr_i" -lt "$sr_at" ]; do g_nav stopped down > /dev/null; sr_i=$((sr_i + 1)); done
  until_rail 3 --argjson n "$sr_at" '.stoppedSel == $n'
}
if [ -n "$lost" ] && [ -n "$lost2" ]; then
  i=0
  until state && jq -e --arg p "$lost" --arg q "$lost2" '([.agents[].pane] | index($p) != null and index($q) != null)' "$w/state" > /dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -lt 80 ] || break
    sleep 0.25
  done
  died=0
  for p in "$lost" "$lost2"; do
    if g_act crash "$p"; then died=$((died + 1)); fi
  done
  if [ "$died" = 2 ]; then ok "two agents killed from outside the core, as a crash"; else bad "could not kill both agents ($died of 2)"; fi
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
    ok "lost agents: one empty ring after the live beads, count ${ringcount:-?}"
    if agrees; then ok "rail agrees with reflexd with the stopped ring drawn"; else bad "the stopped ring broke the rail/reflexd agreement"; fi
  else
    bad "/api/stopped did not list the lost agents: $(dump && jq -c '{stopped, beads: [.beads[] | .pane + ":" + .mark]}' "$w/dump" 2> /dev/null)"
  fi
  # The arrival sent one notification per lost agent, its Resume and Dismiss
  # actions the argv the shell runs: the pane rides after --with, so both
  # actions carry it.
  resume_argv=$(printf '["%s","reflex.rail","stoppedResume","%s"]' "$G_SHELL" "$lost")
  dismiss_argv=$(printf '["%s","reflex.rail","stoppedDismiss","%s"]' "$G_SHELL" "$lost2")
  i=0
  until grep -qF "$resume_argv" "$w/notify.log" 2> /dev/null && grep -qF "$dismiss_argv" "$w/notify.log" 2> /dev/null; do
    i=$((i + 1))
    [ "$i" -lt 40 ] || break
    sleep 0.25
  done
  if grep -qF "$resume_argv" "$w/notify.log" && grep -qF "$dismiss_argv" "$w/notify.log"; then
    ok "a lost agent notified once: Resume ($resume_argv) and Dismiss ($dismiss_argv)"
  else
    bad "the stopped notification's actions: $(grep -o "$G_SHELL.\{0,60\}" "$w/notify.log" 2> /dev/null | sort -u | tr '\n' ' ')"
  fi
  # The card: the ring's click (stoppedHere), every row, and their keys.
  count=$(dump && jq '.stopped | length' "$w/dump")
  said=$(g_ui stoppedHere "$here")
  if [ "$said" = ok ] && until_rail 5 --argjson n "${count:-0}" '.stoppedOpen and .stoppedCard.count == $n and (.stoppedCard.rows | length) == $n'; then
    ok "the ring opened the stopped card on $(jq -r .stoppedScreen "$w/dump"): $count rows, Resume and ×"
  else
    bad "stoppedHere said \"$said\": $(dump && jq -c '{stoppedOpen, stoppedCard}' "$w/dump" 2> /dev/null)"
  fi
  # The selection moves onto the second lost agent's row, and del twice forgets
  # that row: a selection stuck elsewhere would be refused by the plugin, and
  # one stuck at 0 would dismiss another agent were the key not held to the
  # pane. Each press keeps its own variable and the two are compared after the
  # fact: the same words twice chained with && read as always false to the
  # linter (SC2333) even though the second press runs against a rail the first
  # one armed.
  if select_row "$lost2"; then ok "the card's selection moved to $lost2's row, $(jq .stoppedSel "$w/dump") of $count"; else bad "the card's selection did not reach $lost2: $(dump && jq -c '{stoppedSel, stoppedArm, stopped}' "$w/dump" 2> /dev/null)"; fi
  del_armed=$(g_act stoppedKeyOn "$lost2" del)
  del_gone=$(g_act stoppedKeyOn "$lost2" del)
  if [ "$del_armed" = armed ] && [ "$del_gone" = dismissed ]; then
    ok "del twice dismissed $lost2's row (armed, then gone)"
  else
    bad "$lost2's row not dismissed (said \"$del_armed\", then \"$del_gone\")"
  fi
  i=0
  dropped=0
  while [ "$i" -lt 80 ]; do
    if dump && jq -e --arg p "$lost" --arg q "$lost2" '
      (.stopped | map(split(" ")[0])) as $s
      | ($s | index($q)) == null and ($s | index($p)) != null' "$w/dump" > /dev/null 2>&1; then
      dropped=1
      break
    fi
    sleep 0.25
    i=$((i + 1))
  done
  if [ "$dropped" = 1 ]; then ok "dismissed $lost2: /api/stopped no longer lists it, $lost still listed"; else bad "dismissed $lost2's row but /api/stopped still lists it (or dropped $lost)"; fi
  # The row left resumes (a digit when it is one of the first nine, else enter
  # on the selected row), the lost pane is forgotten once its close lands, and
  # the last row of the run leaving closes the card unless your own are listed.
  # Skipped without a real pi (the resumed harness's own CLI), as step 3d is.
  if command -v pi > /dev/null 2>&1; then
    if select_row "$lost"; then
      at=$(row_of "$lost")
      key=enter
      [ "$at" -lt 9 ] && key=$((at + 1))
      said=$(g_act stoppedKeyOn "$lost" "$key")
    else
      said="not on its row"
    fi
    if [ "$said" = ok ] && until_rail 30 '.resumed >= 1'; then
      ok "$key resumed $lost: /api/resume took it ($(jq .resumed "$w/dump") resumed)"
    else
      bad "resume said \"$said\": $(dump && jq -c '{resumed, stoppedBusy, stoppedFailed, stoppedError}' "$w/dump" 2> /dev/null)"
    fi
    # Left the list; with none of your own listed, the ring is gone and the card closed.
    gonef='(.stopped | map(split(" ")[0]) | index($p) == null) and (if (.stopped | length) == 0 then ((.stoppedOpen | not) and ([.beads[] | select(.stopped)] | length == 0)) else true end)'
    i=0
    while [ "$i" -lt 80 ]; do
      dump && jq -e --arg p "$lost" "$gonef" "$w/dump" > /dev/null 2>&1 && break
      sleep 0.25
      i=$((i + 1))
    done
    if dump && jq -e --arg p "$lost" "$gonef" "$w/dump" > /dev/null 2>&1; then
      ok "resumed $lost: the lost pane was closed and left the list$(jq -r 'if (.stopped | length) == 0 then ", the ring is gone, the card closed" else "" end' "$w/dump")"
    else
      bad "after resume: $(dump && jq -c '{stopped, stoppedOpen}' "$w/dump" 2> /dev/null)"
    fi
    # Its new terminal's agent (in the throwaway folder) is the run's, and is
    # ended at the end.
    i=0
    while [ "$i" -lt 80 ]; do
      p=$(state && jq -r --arg d "$lostdir" '[.agents[] | select(.cwd == $d) | .pane] | first // empty' "$w/state" 2> /dev/null)
      [ -n "$p" ] && break
      sleep 0.25
      i=$((i + 1))
    done
    g_own "${p:-}"
    g_nav stopped esc > /dev/null
  else
    skip "stopped card resume" "pi is not installed, so the resumed harness cannot start"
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
  if [ "$(g_ui find 2> /dev/null)" = ok ] &&
    until_rail 5 --argjson n "${total_before:-0}" '.railKeys.held and .railKeys.shown and .railKeys.query == "" and .railKeys.found.of == $n and .railKeys.found.n == $n'; then
    ok "find holds rail keys ($total_before agents)"
  else
    bad "find did not hold rail keys"
  fi
  g_ui beadsType re > /dev/null 2>&1
  if until_rail 5 --argjson d "${drawn_before:-0}" --argjson of "${total_before:-0}" '.railKeys.query == "re" and .railKeys.drawn == $d and .railKeys.found.of == $of and (.railKeys.found.n >= 0) and (.railKeys.found.n <= $of) and (([.beads[] | if (.state == true or .stopped == true) then (.matches // 0) else (if .dim == true then 0 else 1 end) end] | add // 0) == .railKeys.found.n) and all(.beads[] | select(.state == true or .stopped == true); (.dim == true) == ((.matches // 0) == 0)) and (if .railKeys.found.n > 0 then (.railKeys.sel >= 0 and .beads[.railKeys.sel].dim != true) else (.railKeys.sel == -1) end)'; then
    ok "find keeps all $drawn_before beads drawn for 're'"
  else
    bad "find 're' changed drawn count or found count"
  fi
  g_nav beads esc > /dev/null 2>&1
  g_ui beadsType zzzzzz > /dev/null 2>&1
  if until_rail 5 --argjson d "${drawn_before:-0}" '.railKeys.query == "zzzzzz" and .railKeys.drawn == $d and .railKeys.found.n == 0 and .railKeys.sel == -1 and all(.beads[]; .dim == true)'; then
    ok "find no-match dims every bead with sel -1"
  else
    bad "find no-match did not dim every bead"
  fi
  g_nav beads esc > /dev/null 2>&1
  if until_rail 5 '.railKeys.held and .railKeys.shown and .railKeys.query == ""'; then
    g_ui beadsType re > /dev/null 2>&1
    if until_rail 5 '.railKeys.query == "re"' &&
      [ "$(g_ui find 2> /dev/null)" = ok ] &&
      until_rail 5 '.railKeys.held and .railKeys.query == "re"'; then
      ok "re-invoking find on the same screen preserves the query"
    else
      bad "re-invoking find on the same screen dropped the query"
    fi
    g_nav beads esc > /dev/null 2>&1
    g_nav beads esc > /dev/null 2>&1
    if until_rail 5 '(.railKeys.held | not) and (.railKeys.shown | not) and .railKeys.query == ""'; then
      ok "esc clears query then releases rail keys"
    else
      bad "second esc did not release rail keys"
    fi
  else
    bad "first esc did not clear find query while keeping Find open"
    g_ui beadsRelease > /dev/null 2>&1
  fi

  # Focus loss releases Find on the same monitor: the run's own terminal opens
  # in front of it (a dispatch from here, never the pointer).
  stay
  if [ "$(g_ui find)" = ok ] &&
    until_rail 5 '.railKeys.held and .railKeys.shown and .railKeys.focused'; then
    g_ui beadsType re > /dev/null
    sleep 0.2
    g_act open "$agent" > /dev/null
    if until_rail 5 '(.railKeys.held | not) and (.railKeys.shown | not) and .railKeys.query == ""'; then
      ok "focus loss releases Find (the run's own terminal opened in front of it)"
    else
      bad "focus loss left Find open: $(dump && jq -c .railKeys "$w/dump" 2> /dev/null)"
      g_ui beadsRelease > /dev/null
    fi
    [ -n "$was" ] && g_focus_window "$was"
    g_close_windows "$agent"
  else
    bad "find did not take keyboard focus before the focus-loss check"
    g_ui beadsRelease > /dev/null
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
  g_reflexd stop
  if until_rail 5 --argjson n "${shown:-0}" '.down and .retrying and .stale and .holding and ((.beads | length) + .more == $n)'; then
    ok "reflexd down: its last $shown beads held, dimmed, retrying"
  else
    bad "rail did not hold its beads when reflexd went down"
  fi
  if until_rail 20 '.down and (.beads | length == 0) and (.stale | not) and (.holding | not)'; then ok "still down after 15 s: rail empty"; else bad "held beads outlived 15 s"; fi
  g_reflexd start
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
  g_reflexd restart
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
else
  skip "reflexd down and restarts (step 5)" "E2E_DOWN=0"
fi

# 4. The agent goes, and so does its bead.
g_act kill "$agent" > /dev/null 2>&1
g_act rm "$agent" > /dev/null 2>&1
if until_rail 20 'all(.beads[]; .pane != $pane)'; then ok "bead left with its agent"; else bad "bead stayed after its agent went"; fi
agent=""

# 6. Drawn as approved, on the run's monitor in logical px (a 1.5x monitor's
#    pixels divided by 1.5; with all, the 1x one): beads 18 px apart, 12-13 px clear
#    of the Ask glyph, centred on its line, none wider than its 12 px box
#    (Paper board 2, measured: 17.5-18 apart, 12.5 clear). The lost agents'
#    ring is the last bead, so it measures as one; from two lost its count
#    draws just after it and takes the Ask glyph's place in the last check.
#    No state row may be drawn: a glyph and its count are not an 18 px bead.
sleep 1
one=$(g_hypr monitors | jq -r --arg m "$G_MON" '(map(select(.name == $m)) | first) // empty | "\(.x) \(.y) \((.width / .scale) | floor) \(.scale)"')
if [ -z "$one" ] || [ "$one" = null ]; then
  bad "drawn as approved: no monitor $G_MON to measure"
elif ! dump; then
  bad "drawn as approved: the rail's dump could not be read"
elif [ "$(jq '[.beads[] | select(.state == true)] | length' "$w/dump")" != 0 ]; then
  skip "drawn as approved" "the rail is full, so it draws a state row, which is not an 18 px bead"
else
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
# count ("2" and up), on one run, or nothing. The ring itself is a bead.
label, ask = runs[n:-1], runs[-1]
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
fi

# 7. Paper board 2's states, drawn by the plugin itself (look's preview),
#    and set beside the approved board when its export is at $E2E_BOARD.
b() { printf '{"pane":"t%s","machine":"%s","kind":"pi","folder":"reflex","mark":"%s"}' "$1" "$2" "$3"; }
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
g_hypr monitors | jq -r --arg m "$G_MON" '.[] | select(.name == $m) | "\(.name) \(.x) \(.y) \((.width / .scale) | floor)"' | while read -r name x y lw; do
  grim -g "$((x + lw - 640)),$y 640x26" "$out/rail-$name.png" 2> /dev/null && echo "shot $out/rail-$name.png"
done

# Answers from a browser (the Reflex web app) during the run are someone
# answering this test's agents by hand; they can fail the steps above.
n=$(journalctl --user -u reflexd --since "$began" --no-pager 2> /dev/null | grep 'answer item' | grep -c 'Chrome/')
[ "${n:-0}" -gt 0 ] && echo "note: a browser (the Reflex web app) answered during this run, $n time(s); a step above can fail from that, not from the rail"

g_done rail
