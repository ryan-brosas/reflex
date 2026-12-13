#!/bin/sh
# guard.sh: what the live e2e tests (rail.sh, ask.sh) share so that a run acts
# only on the agents it made. Sourced, never run; linux/tests/test-e2e-guard.sh
# drives it hermetically with stubs for hc, omarchy-shell and hyprctl.
#
# The run records every pane it creates (own) the moment it exists, in a file,
# so a pane recorded inside $( ) still counts. Every action that changes an
# agent (answer, send keys, kill, remove, dismiss, resume, close, end its
# window) goes through guard, which refuses any pane that is not in that list
# and writes the refusal to a log the run prints at the end. A key on a card or
# bar that acts on "the selected row" or "row N" first reads which pane that is
# and guards that pane, so a row that is somebody else's is never pressed.
# Rows are chosen by pane, never by position.
#
# A key that acts on a row reads the row twice, the second time right before
# the key, and refuses if it changed; then it reads what the plugin says
# happened and fails loudly if the key landed on anything but the run's pane.
# Where the plugin has an IPC addressed by row id (askEnterOn) that is used
# instead, as it cannot land on another row.
#
# Needs: guard_init FILE before anything else; hc, omarchy-shell, hyprctl, jq.
# shellcheck disable=SC2016 # single-quoted jq filters bind $vars in jq, not sh

guard_init() {
  own_file=$1
  : > "$own_file"
  : > "$own_file.refused"
  : > "$own_file.skipped"
}

# own PANE: this run created it.
own() {
  [ -n "${1:-}" ] && printf '%s\n' "$1" >> "$own_file"
  return 0
}

# forget PANE: the run ended it and removed it; its id is not its to touch again.
forget() {
  { grep -vxF -- "$1" "$own_file" || true; } > "$own_file.tmp"
  mv "$own_file.tmp" "$own_file"
}

owns() {
  case ${1:-} in
    "" | *[!A-Za-z0-9._:/-]*) return 1 ;;
  esac
  grep -qxF -- "$1" "$own_file" 2> /dev/null
}

# tally NAME: how many lines NAME's log has (refused, skipped).
tally() { wc -l < "$own_file.$1" | tr -d ' '; }

# guard ACTION PANE: 0 for a pane this run created; otherwise 1 and one line
# in the refused log and on stderr.
guard() {
  if owns "$2"; then return 0; fi
  echo "refused: $1 on '$2': this run did not create it" | tee -a "$own_file.refused" >&2
  return 1
}

# skip WHY: a step left out because the machine's own state would change its
# result. One line, counted, and part of the summary.
skip() {
  echo "skip: $1" | tee -a "$own_file.skipped"
}

# summary: ", N skipped" and ", N refused" for the last line of a run.
summary() {
  sm=""
  [ "$(tally skipped)" != 0 ] && sm="$sm, $(tally skipped) skipped"
  [ "$(tally refused)" != 0 ] && sm="$sm, $(tally refused) refused"
  printf '%s' "$sm"
}

# The actions. Each takes the pane first, so the guard reads the same word the
# command does.

# g_hc VERB PANE [ARGS...]: hc kill|rm|keys on a pane this run made.
g_hc() {
  gh_verb=$1
  gh_pane=$2
  shift 2
  guard "hc $gh_verb" "$gh_pane" || return 1
  hc "$gh_verb" "$gh_pane" "$@"
}

# g_rail VERB PANE [ARGS...]: omarchy-shell reflex.rail VERB PANE ARGS (open,
# peek, peekHere, closeArm, askFor, stoppedResume, stoppedDismiss).
g_rail() {
  gr_verb=$1
  gr_pane=$2
  shift 2
  guard "rail $gr_verb" "$gr_pane" || return 1
  omarchy-shell reflex.rail "$gr_verb" "$gr_pane" "$@"
}

# g_close_windows PANE: close the terminal windows of a pane this run made
# (reflex-attach names them reflex.<pane>).
g_close_windows() {
  guard "close windows" "$1" || return 1
  for gw in $(hyprctl clients -j 2> /dev/null | jq -r --arg c "reflex.$1" '.[] | select(.class == $c) | .address' 2> /dev/null); do
    hyprctl dispatch "hl.dsp.window.close({ window = \"address:$gw\" })" > /dev/null 2>&1
  done
  return 0
}

# g_signal PANE: kill -9 the process of a pane this run made (hc counts a
# signal as a loss, an exit or hc's own kill as an end).
g_signal() {
  guard "kill -9" "$1" || return 1
  gs_pid=$(hc get "$1" --json 2> /dev/null | jq -r '.pid // empty' 2> /dev/null)
  [ -n "$gs_pid" ] && kill -9 "$gs_pid" 2> /dev/null
}

# g_end PANE: close its windows, kill it, remove it, and forget it.
g_end() {
  [ -n "${1:-}" ] || return 0
  guard end "$1" || return 1
  g_close_windows "$1"
  hc kill "$1" > /dev/null 2>&1
  hc rm "$1" > /dev/null 2>&1
  forget "$1"
}

# rail_dump: the plugin's account of itself, one JSON document.
rail_dump() { omarchy-shell reflex.rail dump 2> /dev/null; }

# g_refuse WHAT WHY: a refusal in guard's own shape, for a key that was held back
# because the row moved, or that landed where it was not meant to. Always 1.
g_refuse() {
  echo "refused: $1: $2" | tee -a "$own_file.refused" >&2
  return 1
}

# settle CHECK...: run CHECK until it passes, every 0.2 s, at most G_SETTLE
# times (25: 5 s). The plugin hears a key at once and the state it shows (a
# bead, a window) follows a moment later.
settle() {
  st_i=0
  until "$@"; do
    st_i=$((st_i + 1))
    [ "$st_i" -ge "${G_SETTLE:-25}" ] && return 1
    sleep 0.2
  done
}

# The classes of the windows reflex-attach opened (reflex.<pane>), one per line.
reflex_windows() {
  hyprctl clients -j 2> /dev/null | jq -r '.[] | select(.class | startswith("reflex.")) | .class' 2> /dev/null | sort -u
}

# new_windows BEFORE PANE: the reflex.* windows there are now that were not in
# BEFORE and are not PANE's.
new_windows() {
  reflex_windows | while IFS= read -r nw; do
    [ "$nw" = "reflex.$2" ] && continue
    printf '%s\n' "$1" | grep -qxF -- "$nw" || echo "$nw"
  done
}

# The waiting beads, "pane askId" each, as a JSON list.
waiting_of() {
  jq -c '[.beads[]? | select(.mark == "waiting") | "\(.pane) \(.askId // "")"] | sort' 2> /dev/null
}

# g_peek_key KEY: a key on Peek's card. esc and backtab move nothing that is an
# agent's and go through; every other key (a number, tab, r, enter, del, space)
# acts on the pane the card shows, which has to be one this run made, read
# twice, the second time right before the key. After it: an answer has to have
# taken that pane's question and no other waiting agent's; enter has to have
# opened that pane's terminal and no other; del leaves no receipt in the dump,
# so only the two reads stand for it.
g_peek_key() {
  case $1 in
    esc | backtab)
      omarchy-shell reflex.rail peekKey "$1"
      return
      ;;
  esac
  gp_pane=$(rail_dump | jq -r '.peek.pane // empty' 2> /dev/null)
  guard "peek key $1" "$gp_pane" || return 1
  gp_dump=$(rail_dump)
  gp_again=$(printf '%s' "$gp_dump" | jq -r '.peek.pane // empty' 2> /dev/null)
  if [ "$gp_again" != "$gp_pane" ]; then
    g_refuse "peek key $1" "the card moved from '$gp_pane' to '$gp_again' before the key"
    return 1
  fi
  gp_wait=$(printf '%s' "$gp_dump" | waiting_of)
  gp_wait=${gp_wait:-[]}
  gp_wins=$(reflex_windows)
  gp_said=$(omarchy-shell reflex.rail peekKey "$1")
  printf '%s\n' "$gp_said"
  [ "$gp_said" = ok ] || return 0
  case $1 in
    del) ;;
    enter) peek_opened "$1" ;;
    *) peek_answered "$1" ;;
  esac
}

# g_answer KEY: a number on Peek's card, only while the card is on a pane this
# run made.
g_answer() { g_peek_key "$1"; }

# peek_taken: 0 once PANE (gp_pane)'s question is no longer waiting as it was
# before the key, with every other waiting agent's question as it was.
peek_taken() {
  pt_after=$(rail_dump | waiting_of)
  [ -n "$pt_after" ] || return 1
  jq -en --argjson b "$gp_wait" --argjson a "$pt_after" --arg p "$gp_pane" '
    ($b | map(select(startswith($p + " ")))) as $mine
    | ($mine | length) == 0 or (($mine - $a) | length) > 0' > /dev/null
}

peek_answered() {
  if ! settle peek_taken; then
    g_refuse "peek key $1" "the answer did not take $gp_pane's question: it is still waiting"
    return 1
  fi
  sleep "${G_GRACE:-0.3}"
  pa_after=$(rail_dump | waiting_of)
  pa_lost=$(jq -rn --argjson b "$gp_wait" --argjson a "${pa_after:-[]}" --arg p "$gp_pane" '
    ($b - ($b | map(select(startswith($p + " ")))) - $a) | map(split(" ")[0]) | join(" ")')
  if [ -n "$pa_lost" ]; then
    g_refuse "peek key $1" "the answer for $gp_pane's card also took the question of $pa_lost"
    return 1
  fi
}

# opened PANE's terminal, and no other reflex window appeared.
peek_window() { reflex_windows | grep -qxF -- "reflex.$gp_pane"; }

peek_opened() {
  if ! settle peek_window; then
    g_refuse "peek key $1" "no terminal opened for $gp_pane"
    return 1
  fi
  po_new=$(new_windows "$gp_wins" "$gp_pane" | tr '\n' ' ' | sed 's/ $//')
  if [ -n "$po_new" ]; then
    g_refuse "peek key $1" "the card on $gp_pane also opened $po_new"
    return 1
  fi
}

# stopped_target KEY < dump: the pane a key on the stopped card acts on, or
# nothing: del and enter act on the selected row, a digit on that row.
stopped_target() {
  jq -r --arg k "$1" '
    (.stopped | map(split(" ")[0])) as $p
    | if ($k == "del" or $k == "x" or $k == "enter") then ($p[.stoppedSel] // "")
      elif ($k | test("^[1-9]$")) then ($p[($k | tonumber) - 1] // "")
      else "" end' 2> /dev/null
}

# g_stopped_key KEY: moving the selection or closing the card is always fine;
# every other key (del, x, enter, 1-9) acts on a row, so that row's pane has to
# be one this run made. An unknown key is a key that acts.
g_stopped_key() {
  case $1 in
    esc | down | up | left | right)
      omarchy-shell reflex.rail stoppedKey "$1"
      return
      ;;
  esac
  gk_pane=$(rail_dump | stopped_target "$1")
  guard "stopped key $1" "$gk_pane" || return 1
  # The list moves under an index: an agent of yours lost, reflexd's next push.
  # Read it again right before the key, and hold the key back if the row is
  # not the same pane now.
  gk_dump=$(rail_dump)
  gk_again=$(printf '%s' "$gk_dump" | stopped_target "$1")
  if [ "$gk_again" != "$gk_pane" ]; then
    g_refuse "stopped key $1" "the row moved from '$gk_pane' to '$gk_again' before the key"
    return 1
  fi
  gk_before=$(printf '%s' "$gk_dump" | stopped_state)
  if [ -z "$gk_before" ]; then
    g_refuse "stopped key $1" "could not read the card before the key"
    return 1
  fi
  gk_said=$(omarchy-shell reflex.rail stoppedKey "$1")
  printf '%s\n' "$gk_said"
  stopped_landed "$1" "$gk_pane" "$gk_said" "$gk_before"
}

# stopped_state < dump: the card as the checks after a key read it.
stopped_state() {
  jq -c '{stopped: [.stopped[]? | split(" ")[0]], arm: (.stoppedArm // ""), busy: (.stoppedBusy // [])}' 2> /dev/null
}

# stopped_landed KEY PANE SAID BEFORE: what the card says after the key. The key
# was meant for PANE: nothing else may have left the list or started to resume,
# an armed Dismiss is PANE's, a dismissed row is gone, a resume has begun.
stopped_landed() {
  sl_after=$(rail_dump | stopped_state)
  if [ -z "$sl_after" ]; then
    g_refuse "stopped key $1" "could not read the card after the key, so it is not known where it landed"
    return 1
  fi
  sl_why=$(jq -rn --arg p "$2" --arg k "$1" --arg said "$3" --argjson b "$4" --argjson a "$sl_after" '
    (($b.stopped - [$p]) - $a.stopped) as $lost
    | (($a.busy - $b.busy) - [$p]) as $busier
    | if ($lost | length) > 0 then "also dropped " + ($lost | join(" "))
      elif ($busier | length) > 0 then "also resumed " + ($busier | join(" "))
      elif ($k == "del" or $k == "x") and $said == "armed" and $a.arm != $p then "armed " + (if $a.arm == "" then "nothing" else $a.arm end)
      elif ($k == "del" or $k == "x") and $said == "dismissed" and ($a.stopped | index($p)) != null then "did not drop " + $p
      elif $said == "ok" and ($a.busy | index($p)) == null and ($a.stopped | index($p)) != null then "did not start resuming " + $p
      else "" end') || sl_why="the card could not be judged"
  if [ -n "$sl_why" ]; then
    g_refuse "stopped key $1" "it landed wrong, $sl_why (meant for $2)"
    return 1
  fi
}

# g_stopped_select PANE: move the card's selection onto that pane's row, by
# the pane and never by a count. Prints what the last press said ("moved"), or
# "here" when it was there already; 1 when the pane has no row.
g_stopped_select() {
  guard "select" "$1" || return 1
  gx_said=here
  gx_i=0
  while [ "$gx_i" -lt 30 ]; do
    gx_way=$(omarchy-shell reflex.rail dump 2> /dev/null | jq -r --arg p "$1" '
      (.stopped | map(split(" ")[0])) as $r
      | ($r | index($p)) as $i
      | if $i == null then "none" elif $i == .stoppedSel then "here" elif $i > .stoppedSel then "down" else "up" end' 2> /dev/null)
    case $gx_way in
      here)
        echo "$gx_said"
        return 0
        ;;
      down | up) gx_said=$(omarchy-shell reflex.rail stoppedKey "$gx_way") ;;
      *) return 1 ;;
    esac
    gx_i=$((gx_i + 1))
  done
  return 1
}

# ask_target KEY < dump: the row id a key on the Ask bar acts on, or nothing.
ask_target() {
  jq -r --arg k "$1" '
    .ask as $a
    | if ($k == "enter" or $k == "ctrl+enter" or $k == "ctrl+shift+backspace") then ($a.selected // "")
      elif ($k | test("^ctrl\\+[1-9]$")) then ($a.rows[($k[5:] | tonumber) - 1].id // "")
      else "" end' 2> /dev/null
}

# guard_row ACTION ID: a session row (s:<pane>) acts on that pane, which has to
# be this run's; a resume (r:) or move (mv:) row would start or move one of
# your sessions and is never pressed; the rest (a command, the new folder, the
# folder chooser) touch no agent.
guard_row() {
  case $2 in
    s:*) guard "$1" "${2#s:}" ;;
    r:* | mv:*) guard "$1" "$2" ;;
    *) return 0 ;;
  esac
}

# g_ask_key KEY: enter, ctrl+enter, ctrl+shift+backspace and ctrl+N act on a
# row of the bar; the row's pane has to be this run's.
g_ask_key() {
  gq_dump0=$(rail_dump)
  gq_id=$(printf '%s' "$gq_dump0" | ask_target "$1")
  guard_row "ask key $1" "$gq_id" || return 1
  case $1 in
    ctrl+[1-9])
      gq_dump=$(rail_dump)
      gq_again=$(printf '%s' "$gq_dump" | ask_target "$1")
      if [ -z "$gq_id" ]; then
        if [ -n "$gq_again" ]; then
          g_refuse "ask key $1" "a row '$gq_again' arrived after read"
          return 1
        fi
        gq_said=$(omarchy-shell reflex.rail askKey "$1")
        printf '%s\n' "$gq_said"
        [ "$gq_said" = "no such row" ] || g_refuse "ask key $1" "there was no such row when read, yet the bar said '$gq_said'"
        return
      fi
      if [ "$gq_again" != "$gq_id" ]; then
        g_refuse "ask key $1" "the row moved from '$gq_id' to '$gq_again' before the key"
        return 1
      fi
      gq_wins=$(reflex_windows)
      gq_said=$(omarchy-shell reflex.rail askKey "$1")
      printf '%s\n' "$gq_said"
      case $gq_id in s:*) ask_landed "$1" "${gq_id#s:}" "$gq_said" ;; esac
      return
      ;;
    enter | ctrl+enter)
      if printf '%s' "$gq_dump0" | jq -e '.ask.mode == "ask" and (.ask.userPicked | not)' > /dev/null 2>&1; then
        g_refuse "ask key $1" "ask mode without userPicked could send to another agent after TypeSafe"
        return 1
      fi
      ;;
    ctrl+shift+backspace) ;;
    *)
      omarchy-shell reflex.rail askKey "$1"
      return
      ;;
  esac
  gq_dump=$(rail_dump)
  gq_again=$(printf '%s' "$gq_dump" | ask_target "$1")
  if [ "$gq_again" != "$gq_id" ]; then
    g_refuse "ask key $1" "the row moved from '$gq_id' to '$gq_again' before the key"
    return 1
  fi
  gq_before=$(printf '%s' "$gq_dump" | jq -c '{armed: (.ask.armed // ""), dropped: (.ask.dropped // [])}' 2> /dev/null)
  if [ -z "$gq_before" ]; then
    g_refuse "ask key $1" "could not read the bar before the key"
    return 1
  fi
  gq_wins=$(reflex_windows)
  gq_said=$(omarchy-shell reflex.rail askKey "$1")
  printf '%s\n' "$gq_said"
  case $gq_id in s:*) ask_landed "$1" "${gq_id#s:}" "$gq_said" ;; esac
}

# ask_landed KEY PANE SAID: the bar's own receipts for the key it just took. An
# armed close names its pane, a closing one holds that pane's row back and no
# other, and an opened terminal is PANE's and no other window.
ask_landed() {
  case $1:$3 in
    ctrl+shift+backspace:armed)
      al_armed=$(rail_dump | jq -r '.ask.armed // ""' 2> /dev/null)
      [ "$al_armed" = "$2" ] || g_refuse "ask key $1" "it armed '$al_armed', not $2"
      ;;
    ctrl+shift+backspace:closing)
      al_held=$(rail_dump | jq -r --arg p "$2" --argjson b "$gq_before" '
        (.ask.dropped // []) as $d
        | if ($d | index($p)) == null then "nothing held back for " + $p
          elif ((($d - $b.dropped) - [$p]) | length) > 0 then "also held back " + ((($d - $b.dropped) - [$p]) | join(" "))
          else "" end' 2> /dev/null) || al_held="the bar could not be read"
      [ -z "$al_held" ] || g_refuse "ask key $1" "the close landed wrong, $al_held (meant for $2)"
      ;;
    enter:waiting | ctrl+enter:waiting | ctrl+[1-9]:waiting)
      g_refuse "ask key $1" "the bar waited on TypeSafe instead of opening $2"
      return 1
      ;;
    enter:opened | ctrl+enter:opened | ctrl+[1-9]:opened)
      gp_pane=$2
      if ! settle peek_window; then
        g_refuse "ask key $1" "no terminal opened for $2"
        return 1
      fi
      al_new=$(new_windows "$gq_wins" "$2" | tr '\n' ' ' | sed 's/ $//')
      [ -z "$al_new" ] || g_refuse "ask key $1" "Enter on $2 also opened $al_new"
      ;;
  esac
}

# g_ask_enter ID [open]: Enter on one row, by id (a request reaches only it).
g_ask_enter() {
  guard_row "ask enter" "$1" || return 1
  if [ "${2:-}" = open ]; then
    omarchy-shell reflex.rail askEnterOpenOn "$1"
  else
    omarchy-shell reflex.rail askEnterOn "$1"
  fi
}

# own_of FILE FILTER / foreign_of FILE FILTER: the panes a jq filter lists in a
# JSON file, split by whether this run made them, in the order listed.
own_of() { jq -r "$2" "$1" 2> /dev/null | while IFS= read -r op; do owns "$op" && echo "$op"; done; }
foreign_of() { jq -r "$2" "$1" 2> /dev/null | while IFS= read -r fp; do owns "$fp" || echo "$fp"; done; }

# stopped_plan FILE: FILE is GET /api/stopped. "act" when every pane it lists
# is one this run made; else "skip foreign" and the panes that are not, or
# "skip unreadable", so the steps that act on the Stopped card do not run.
stopped_plan() {
  if ! jq -e '.ok == true and (.stopped | type == "array")' "$1" > /dev/null 2>&1; then
    echo "skip unreadable"
    return 0
  fi
  sp=$(foreign_of "$1" '.stopped[]?.pane' | tr '\n' ' ' | sed 's/ $//')
  if [ -z "$sp" ]; then echo act; else echo "skip foreign $sp"; fi
}

# The monitor the run keeps to: E2E_MONITOR when set (a name, or all), else
# monitor 1, Hyprland's id 0. Never the pointer's: the run puts focus there by
# dispatch and leaves your pointer where it is.
run_monitor() {
  if [ -n "${E2E_MONITOR:-}" ]; then
    printf '%s\n' "$E2E_MONITOR"
    return 0
  fi
  hyprctl monitors -j 2> /dev/null | jq -r '.[] | select(.id == 0) | .name' 2> /dev/null | head -n 1
}

# The monitor with focus, or nothing.
focused_monitor() {
  hyprctl monitors -j 2> /dev/null | jq -r '.[] | select(.focused) | .name' 2> /dev/null | head -n 1
}

# pointer_holds WANT: succeeds, and prints the monitor, when focus is not on WANT
# and your pointer is on the monitor that has it. Focus follows the pointer, so
# a step that finds it there was moved by you and is a skip that says so. Focus
# off WANT with the pointer anywhere else (or off every monitor, or unreadable)
# is not the pointer's doing: it fails, and the step is judged as it is.
pointer_holds() {
  ph_want=${1:-}
  { [ -n "$ph_want" ] && [ "$ph_want" != all ]; } || return 1
  ph_focus=$(focused_monitor)
  { [ -n "$ph_focus" ] && [ "$ph_focus" != "$ph_want" ]; } || return 1
  ph_ptr=$(pointer_monitor)
  { [ -n "$ph_ptr" ] && [ "$ph_ptr" = "$ph_focus" ]; } || return 1
  printf '%s\n' "$ph_focus"
}

# The monitor the focused window is on, or nothing.
active_window_monitor() {
  awm_id=$(hyprctl activewindow -j 2> /dev/null | jq -r '.monitor // empty' 2> /dev/null)
  [ -n "$awm_id" ] || return 0
  hyprctl monitors -j 2> /dev/null | jq -r --argjson i "$awm_id" '.[] | select(.id == $i) | .name' 2> /dev/null | head -n 1
}

# The monitor the pointer is on, or nothing. Read to say where your pointer is
# when a step finds focus off the run's monitor (pointer_holds), never to pick
# the run's monitor and never moved.
pointer_monitor() {
  pm_xy=$(hyprctl cursorpos -j 2> /dev/null | jq -r '"\(.x | floor) \(.y | floor)"' 2> /dev/null) || return 0
  [ -n "$pm_xy" ] || return 0
  hyprctl monitors -j 2> /dev/null | jq -r --arg xy "$pm_xy" '
    ($xy | split(" ") | map(tonumber)) as $c
    | [.[] | select($c[0] >= .x and $c[0] < .x + (.width / .scale) and $c[1] >= .y and $c[1] < .y + (.height / .scale)) | .name] | first // empty' 2> /dev/null
}
