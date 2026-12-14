#!/bin/sh
# Test linux/bin/reflex-machines-ui's one-time "stopped answering" note
# (I-machine-notices, Boat-2.8, app/Sources/Reflex/Boat.swift:495 and :848-883).
# A machine hc calls connected is remembered in machines/.answering; once it
# stops answering for 10 minutes (errorGrace = 600 s) exactly one /api/note is
# posted, with agent reflex and pane "", and the item number is kept. A further
# tick posts nothing; a connecting/unreachable flip keeps the clock. When the
# machine answers again the note is dismissed through /api/dismiss, but only if
# /api/state still shows that id as a note with our title. needs_login and
# needs_update are answers, not silence, and a machine never seen connected
# does not arm the latch. hc ls failing leaves the file byte-for-byte alone.
# A dismiss reflexd could not be asked to make keeps its item for the next tick.
# A tick hours after the last one (a suspend) restarts the clock instead of
# posting at once, and a note already in the inbox (a lost POST reply) is reused
# rather than posted twice. The tick file and .answering are both mode 600.
# A machine that leaves hc's list after its note (hc forgot it, or --remove)
# has the note dismissed and its row dropped; a dismiss reflexd could not be
# asked for keeps the row for the next tick.
# --json and --retry change nothing. The token rides curl's stdin
# header, and is in neither curl's argv nor a URL.
# Hermetic: fake herdr, hc and curl in a temp REFLEX_DATA.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-machines-ui

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home"
mkdir -p "$d/bin" "$d/data/machines" "$HOME" "$d/api"
export REFLEX_DATA="$d/data" LOG="$d/log" API="$d/api"
export HC_FILE="$d/hc.json" HC_DOWN="$d/hcdown"
export PATH="$d/bin:$PATH"
: > "$LOG"
unset REFLEX_TOKEN
printf '# settings\nREFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"
printf '{"inbox":[]}\n' > "$API/state.json"
tab=$(printf '\t')
answering=$d/data/machines/.answering

cat > "$d/bin/herdr" << 'EOF'
#!/bin/sh
case $* in
  'machine list --json') printf '[]\n' ;;
  *) exit 1 ;;
esac
EOF

cat > "$d/bin/hc" << 'EOF'
#!/bin/sh
printf 'hc %s\n' "$*" >> "$LOG"
case $* in
  'machine ls --json')
    [ -f "$HC_DOWN" ] && exit 1
    cat "$HC_FILE"
    ;;
  'machine rm '*--json)
    rm -f "$HC_FILE"
    printf '{"removed":true}\n'
    ;;
  connect)
    cat > /dev/null
    printf '{"jsonrpc":"2.0","id":1,"result":{}}\n'
    ;;
  *) exit 1 ;;
esac
EOF

# curl: the token arrives on stdin, /api/state answers $API/state.json, and a
# note or a dismiss is answered (or refused, when its rc file is there) with the
# body it was given. An endpoint this helper should not call is refused loudly.
cat > "$d/bin/curl" << 'EOF'
#!/bin/sh
argv="$*"
url= data= header=
while [ $# -gt 0 ]; do
  case $1 in
    -H)
      shift
      case ${1:-} in @-) header=stdin ;; esac
      ;;
    -d | --data-binary)
      shift
      data=${1:-}
      ;;
    http://* | https://*) url=$1 ;;
  esac
  shift
done
[ "$header" = stdin ] && header=$(cat)
printf 'argv %s\n' "$argv" >> "$LOG"
printf 'curl %s | %s | %s\n' "$url" "$header" "$data" >> "$LOG"
[ -f "$API/down" ] && exit 7
case $url in
  */api/state) cat "$API/state.json" ;;
  */api/note)
    [ -f "$API/note.rc" ] && exit "$(cat "$API/note.rc")"
    [ -f "$API/note.json" ] && cat "$API/note.json" || printf '{"ok":true,"item":7}\n'
    ;;
  */api/dismiss)
    [ -f "$API/dismiss.rc" ] && exit "$(cat "$API/dismiss.rc")"
    printf '{"ok":true}\n'
    ;;
  */api/reindex) printf '{"ok":true}\n' ;;
  *)
    printf 'curl: unexpected %s\n' "$url" >&2
    exit 7
    ;;
esac
EOF
cat > "$d/bin/reflex-machines.sh" << 'EOF'
#!/bin/sh
exit 0
EOF
chmod +x "$d/bin/herdr" "$d/bin/hc" "$d/bin/curl" "$d/bin/reflex-machines.sh"

fail() {
  echo "FAIL: $1" >&2
  echo "--- log" >&2
  cat "$LOG" >&2
  [ -f "$answering" ] && {
    echo "--- answering" >&2
    cat -vet "$answering" >&2
  }
  exit 1
}

# hc's list: the vps in one state, or a second machine beside it.
hc() { # hc STATE [WHY]
  # shellcheck disable=SC2016 # $s and $w bind in jq, not sh
  jq -cn --arg s "$1" --arg w "${2:-}" \
    '{machines: [{name: "vps", target: "me@vps", state: $s, why: $w, version: "0.4.2"}]}' \
    > "$HC_FILE"
}
state() { # state JSON-INBOX
  printf '{"inbox": %s}\n' "$1" > "$API/state.json"
}

run() { "$subject" || fail "publish exited $?"; }
clear_log() { : > "$LOG"; }
posts() { grep -c '^curl .*/api/note' "$LOG" || true; }
dismisses() { grep -c '^curl .*/api/dismiss' "$LOG" || true; }
has_row() {
  [ -f "$answering" ] || return 1
  want=$(printf '%s\t%s\t%s\t%s' "$@")
  grep -qxF "$want" "$answering"
}
row_field() { cut -f "$1" "$answering" 2> /dev/null | head -n 1; }
down_row() { printf '%s\tdown\t%s\t%s\n' vps "$1" "${2:-}" > "$answering"; }

reset() {
  rm -f "$answering" "$API/note.rc" "$API/dismiss.rc" "$API/down" "$API/note.json" "$HC_DOWN"
  state '[]'
  hc connected
  : > "$LOG"
}

now=$(date +%s)
reset
run
has_row vps up 0 '' || fail "a connected vps was not written up (a): $(cat "$answering" 2> /dev/null)"
[ "$(posts)" = 0 ] || fail "a connected vps posted a note (a)"

# (b) It stops answering: down with since about now, and no note yet.
hc unreachable
run
[ "$(row_field 2)" = down ] || fail "an unreachable vps is not down (b): $(cat "$answering")"
has_row vps down "$(row_field 3)" '' || fail "a down vps has no since (b)"
since=$(row_field 3)
case $since in '' | *[!0-9]*) fail "since is not a clock: $since" ;; esac
[ "$since" -ge "$now" ] || fail "since is before this run: $since"
[ "$since" -le "$((now + 5))" ] || fail "since is not about now: $since"
[ "$(posts)" = 0 ] || fail "a note was posted before 600 s (b)"
clear_log

# (c) Past the grace: exactly one note, its words, its body, and the item kept.
down_row "$((now - 601))"
run
[ "$(posts)" = 1 ] || fail "one note was not posted past 600 s (c): $(cat "$LOG")"
grep -qF '"title":"vps stopped answering"' "$LOG" || fail "wrong note title (c)"
grep -qF '"agent":"reflex"' "$LOG" || fail "wrong note agent (c)"
grep -qF '"pane":""' "$LOG" || fail "the note has a pane (c)"
grep -qF 'waiting questions stay in your inbox' "$LOG" || fail "the note body does not say questions are kept (c)"
grep -qF 'Reconnect' "$LOG" || fail "the note body does not name the card's Reconnect button (c)"
grep -q '^argv -fsS' "$LOG" || fail "the fake curl logged no argv (c)"
grep -q 'X-Reflex-Token: tok123' "$LOG" || fail "the token did not go to curl on stdin (c)"
grep -q '^argv .*tok123' "$LOG" && fail "the token was in curl's argv (c)"
grep -q '^curl [^|]*tok123' "$LOG" && fail "the token was in a URL (c)"
grep -q 'Content-Type: application/json' "$LOG" || fail "the note was not sent as JSON (c)"
has_row vps down "$((now - 601))" 7 || fail "item 7 was not kept (c): $(cat "$answering")"
clear_log

# (d) Still down: nothing more, and no second post attempt.
run
[ "$(posts)" = 0 ] || fail "a second tick posted again (d)"
has_row vps down "$((now - 601))" 7 || fail "the item changed on a quiet tick (d)"

# (e) connecting then unreachable: one outage, one clock.
hc connecting ''
run
[ "$(row_field 3)" = "$((now - 601))" ] || fail "connecting restarted the clock (e)"
hc unreachable
run
[ "$(row_field 3)" = "$((now - 601))" ] || fail "unreachable restarted the clock (e)"
[ "$(posts)" = 0 ] || fail "the flip posted again (e)"

# (f) Answered: the note is dismissed (guarded by /api/state) and the row is up.
down_row "$((now - 601))" 7
state '[{"id": 7, "kind": "note", "title": "vps stopped answering"}]'
hc connected
run
[ "$(dismisses)" = 1 ] || fail "the note was not dismissed when vps answered (f)"
grep -qF '{"item":7}' "$LOG" || fail "the dismiss did not name item 7 (f)"
has_row vps up 0 '' || fail "vps did not go back up (f)"
clear_log
# reflexd dropped that item; a later drop past the grace posts a second note.
state '[]'
hc unreachable
run
[ "$(posts)" = 0 ] || fail "the new drop was noted at once (f)"
down_row "$((now - 601))"
run
[ "$(posts)" = 1 ] || fail "the second outage posted no note (f)"
has_row vps down "$((now - 601))" 7 || fail "the second item was not kept (f)"

# (g) Item 7 is a note with another title: not ours, so not dismissed.
state '[{"id": 7, "kind": "note", "title": "vps started"}]'
clear_log
hc connected
run
[ "$(dismisses)" = 0 ] || fail "a reused inbox id was dismissed (g)"
has_row vps up 0 '' || fail "vps did not go up (g)"

# (h) hc ls fails: the state file is untouched, byte for byte, and nothing is posted.
before=$(cksum "$answering")
: > "$HC_DOWN"
clear_log
run
[ "$(posts)" = 0 ] || fail "a note was posted on an hc failure (h)"
[ "$(cksum "$answering")" = "$before" ] || fail ".answering changed when hc did not answer (h)"
rm -f "$HC_DOWN"

# (i) needs_login and needs_update are answers: no note, and the latch is up.
answers() { # answers STATE WHY LABEL
  rm -f "$answering"
  hc "$1" "$2"
  clear_log
  run
  [ "$(posts)" = 0 ] || fail "$3 posted a note (i)"
  has_row vps up 0 '' || fail "$3 did not count as answering (i)"
}
answers needs_login '' needs_login
answers disconnected needs_login 'disconnected needs_login'
answers disconnected needs_update 'disconnected needs_update'

# (j) A machine first seen unreachable has never answered: no row, no note.
rm -f "$answering"
hc unreachable
clear_log
run
[ "$(posts)" = 0 ] || fail "a machine never seen connected armed the latch (j)"
if [ -f "$answering" ] && grep -q "^vps$tab" "$answering"; then fail "a never-connected vps was written (j)"; fi

# (k) reflexd refuses the note: ITEM stays empty, the next accepted tick posts once.
rm -f "$answering"
hc connected
run
hc unreachable
down_row "$((now - 601))"
printf '22\n' > "$API/note.rc"
clear_log
run
[ "$(posts)" = 1 ] || fail "the refused tick did not try the note (k)"
[ "$(row_field 4)" = '' ] || fail "a refused note was recorded as posted (k)"
rm -f "$API/note.rc"
clear_log
run
[ "$(posts)" = 1 ] || fail "the tick after a refusal did not post once (k)"
[ "$(row_field 4)" = 7 ] || fail "the accepted note's item was not kept (k)"

# (l) A machine hc no longer lists loses its row.
printf 'vps\tup\t0\t\nmini\tup\t0\t\n' > "$answering"
hc connected
clear_log
run
has_row vps up 0 '' || fail "vps lost its row (l)"
! grep -q "^mini$tab" "$answering" || fail "a machine hc dropped kept its row (l)"

# (m) The one-off calls never post and never touch the latch.
down_row "$((now - 601))"
hc unreachable
before=$(cat "$answering")
clear_log
"$subject" --json > /dev/null
[ "$(posts)" = 0 ] || fail "--json posted a note (m)"
[ "$(cat "$answering")" = "$before" ] || fail "--json changed .answering (m)"
"$subject" --retry vps > /dev/null 2>&1 || fail "--retry vps exited $? (m)"
[ "$(posts)" = 0 ] || fail "--retry posted a note (m)"
grep -q '^hc connect' "$LOG" || fail "--retry did not dial vps (m)"
[ "$(cat "$answering")" = "$before" ] || fail "--retry changed .answering (m)"
hc connected
clear_log
"$subject" --remove vps > /dev/null 2>&1 || fail "--remove vps exited $? (m)"
[ "$(posts)" = 0 ] || fail "--remove posted a note (m)"
grep -q '^hc machine rm vps --json' "$LOG" || fail "--remove did not forget vps (m)"
[ "$(cat "$answering")" = "$before" ] || fail "--remove changed .answering (m)"

# (n) The state file is private.
hc connected
run
[ "$(stat -c %a "$answering")" = 600 ] || fail ".answering is $(stat -c %a "$answering"), not 600 (n)"

# (o) reflexd cannot be asked when the machine answers: the item is kept, and
# the first tick that reaches reflexd dismisses it.
state '[{"id": 7, "kind": "note", "title": "vps stopped answering"}]'
down_row "$((now - 601))" 7
: > "$API/down"
hc connected
clear_log
run
[ "$(dismisses)" = 0 ] || fail "a dismiss was sent with reflexd down (o)"
has_row vps down "$((now - 601))" 7 || fail "the item was dropped when reflexd was down (o)"
rm -f "$API/down"
clear_log
run
[ "$(dismisses)" = 1 ] || fail "the kept item was not dismissed once reflexd answered (o)"
has_row vps up 0 '' || fail "vps did not go up after the kept dismiss (o)"
clear_log

# (p) A tick hours after the last one (the laptop slept) restarts the clock, so
# an outage nobody watched posts no note.
hc unreachable
down_row "$((now - 601))"
printf '%s\n' "$((now - 3600))" > "$d/data/machines/.answering.tick"
state '[]'
clear_log
run
[ "$(posts)" = 0 ] || fail "a tick after a long gap posted a note (p)"
since=$(row_field 3)
[ "$since" -ge "$((now - 2))" ] || fail "a tick after a long gap kept the old since (p): $since"
has_row vps down "$since" '' || fail "the restarted since was not kept (p)"

# (q) The note landed but its reply was lost: the inbox already holds it, so the
# next tick keeps that item instead of posting a second note.
down_row "$((now - 601))"
state '[{"id": 9, "kind": "note", "title": "vps stopped answering"}]'
clear_log
run
[ "$(posts)" = 0 ] || fail "a note already in the inbox was posted again (q)"
has_row vps down "$((now - 601))" 9 || fail "the inbox note's item was not kept (q)"

# (r) The tick file is private.
[ "$(stat -c %a "$d/data/machines/.answering.tick")" = 600 ] ||
  fail ".answering.tick is $(stat -c %a "$d/data/machines/.answering.tick"), not 600 (r)"

# (s) The machine hc listed is gone after its note was posted: the note is
# dismissed and the row dropped, not left in the inbox for good.
mini_only() {
  jq -cn '{machines: [{name: "mini", target: "me@mini", state: "connected", why: "", version: "0.4.2"}]}' > "$HC_FILE"
}
down_row "$((now - 601))" 7
state '[{"id": 7, "kind": "note", "title": "vps stopped answering"}]'
mini_only
clear_log
run
[ "$(dismisses)" = 1 ] || fail "the note of a machine hc dropped was not dismissed (s)"
grep -qF '{"item":7}' "$LOG" || fail "the dismiss did not name item 7 (s)"
! grep -q "^vps$tab" "$answering" || fail "a dropped machine kept its row (s)"
has_row mini up 0 '' || fail "the machine hc still lists lost its row (s)"

# (t) reflexd cannot be asked when the machine drops: the row (and item) stay,
# and the next tick that reaches reflexd dismisses it.
down_row "$((now - 601))" 7
: > "$API/down"
clear_log
run
[ "$(dismisses)" = 0 ] || fail "a dismiss was sent with reflexd down (t)"
has_row vps down "$((now - 601))" 7 || fail "the row of a dropped machine was lost with reflexd down (t)"
rm -f "$API/down"
clear_log
run
[ "$(dismisses)" = 1 ] || fail "the kept note was not dismissed once reflexd answered (t)"
! grep -q "^vps$tab" "$answering" || fail "the dropped machine kept its row after the dismiss (t)"

# (u) hc failing is not hc forgetting: nothing is dismissed.
down_row "$((now - 601))" 7
hc connected
: > "$HC_DOWN"
clear_log
run
[ "$(dismisses)" = 0 ] || fail "a dismiss was sent while hc did not answer (u)"
has_row vps down "$((now - 601))" 7 || fail "hc failing dropped a row (u)"
rm -f "$HC_DOWN"

# (v) --remove NAME clears the note now, not on a later tick.
down_row "$((now - 601))" 7
state '[{"id": 7, "kind": "note", "title": "vps stopped answering"}]'
hc unreachable
clear_log
"$subject" --remove vps > /dev/null 2>&1 || fail "--remove vps exited $? (v)"
grep -q '^hc machine rm vps --json' "$LOG" || fail "--remove did not forget vps (v)"
[ "$(dismisses)" = 1 ] || fail "--remove left the machine's note in the inbox (v)"
grep -qF '{"item":7}' "$LOG" || fail "--remove's dismiss did not name item 7 (v)"
! grep -q "^vps$tab" "$answering" || fail "--remove kept the machine's row (v)"
[ ! -d "$d/data/machines/.answering.lock" ] || fail "--remove left the lock behind (v)"

echo "ok: machines notice"
