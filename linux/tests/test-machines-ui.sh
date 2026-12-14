#!/bin/sh
# Test linux/bin/reflex-machines-ui with a fake herdr and hc: one row per saved
# and per hc-listed machine, the link word and reason from the tunnel's
# machines/<key>.link files (a word it never writes reads as off), hc's
# state/why/version beside it, machines.json published 0600 and left alone when
# neither list answers, a retry that clears the failures and reopen the tunnel
# now (a USR1 wakes the helper instead of its next tick), and a remove that
# forgets the machine in herdr and drops only its tunnel — its sockets, link,
# record and folder list — while its agents keep running there.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-machines-ui
tunnel=$PWD/linux/bin/reflex-machines-tunnel

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home"
mkdir -p "$d/bin" "$d/data" "$HOME" "$d/run"
export REFLEX_DATA="$d/data" LOG="$d/log" PATH="$d/bin:$PATH" XDG_RUNTIME_DIR="$d/run"
: > "$LOG"
# reflexd's token has no use for herdr or hc: an hc call keeps the environment
# it starts a stopped core with, so no agent terminal gets it.
unset REFLEX_TOKEN
printf '# settings\nREFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"

cat > "$d/machines.json" <<'JSON'
[
  {"id": "work-id", "label": "Work Bench", "target": "me@work", "session": "main", "enabled": true},
  {"id": "box-id", "label": "box", "target": "me@box", "session": "", "enabled": true},
  {"id": "lap-id", "label": "lap", "target": "me@lap", "session": "", "enabled": true},
  {"id": "dup-id", "label": "Work Bench", "target": "me@dup", "session": "", "enabled": true},
  {"id": "off-id", "label": "off", "target": "me@off", "session": "", "enabled": false}
]
JSON
cat > "$d/hc.json" <<'JSON'
{"machines": [
  {"name": "work", "target": "me@work", "state": "connected", "why": "", "version": "0.4.2"},
  {"name": "box", "target": "me@box", "state": "disconnected", "why": "needs_login", "version": "0.4.1"},
  {"name": "far", "target": "me@far", "state": "disconnected", "why": "needs_update", "version": "0.3.9"},
  {"name": "signals", "target": "me@signals", "state": "connected", "why": "", "version": "0.4.0"},
  {"name": "dialing", "target": "me@dialing", "state": "connecting", "why": null, "version": "0.4.2"},
  {"name": "locked", "target": "me@locked", "state": "needs_login", "why": null, "version": "0.4.1"},
  {"name": "Bench", "target": "me@bench", "state": "connected", "why": "", "version": "0.4.2"}
]}
JSON

# herdr's own list and its own remove: a machine it does not have is refused,
# as the real one refuses it.
cat > "$d/bin/herdr" <<EOF
#!/bin/sh
printf 'herdr %s\n' "\$*" >> "\$LOG"
case "\$*" in
  'machine list --json')
    [ -f "$d/down" ] && exit 1
    cat "$d/machines.json"
    ;;
  'machine remove '*)
    id=\${3:-}
    n=\$(grep -c "\"id\": \"\$id\"" "$d/machines.json" || true)
    [ "\$n" = 1 ] || {
      echo "herdr: no machine named \$id" >&2
      exit 1
    }
    jq --arg id "\$id" '[.[] | select(.id != \$id)]' "$d/machines.json" > "$d/next.json" &&
      mv "$d/next.json" "$d/machines.json"
    ;;
esac
EOF
cat > "$d/bin/hc" <<EOF
#!/bin/sh
printf 'hc %s\n' "\$*" >> "\$LOG"
env | grep -q '^REFLEX_TOKEN=' && echo 'hc saw token' >> "\$LOG"
env | grep '^HC_SESSION=' | sed 's/^/hc saw /' >> "\$LOG"
case "\$*" in
  'machine ls --json')
    [ -f "$d/hcdown" ] && exit 1
    cat "$d/hc.json"
    ;;
  'machine rm '*--json)
    [ -f "$d/hcdown" ] && exit 1
    name=\${3:-}
    if [ -f "$d/hcrmfail" ]; then
      jq -cn --arg n "\$name" '{error:{hint:"Try again later",kind:"machine_busy",message:("cannot remove \"" + \$n + "\" right now")}}'
      exit 4
    fi
    if ! jq -e --arg n "\$name" '.machines[] | select(.name == \$n)' "$d/hc.json" > /dev/null 2>&1; then
      jq -cn --arg n "\$name" '{error:{hint:"Run hc machine ls to see known machines",kind:"machine_unknown",message:("unknown machine \"" + \$n + "\"")}}'
      exit 4
    fi
    jq --arg n "\$name" '{machines: [.machines[] | select(.name != \$n)]}' "$d/hc.json" > "$d/hc-next.json" &&
      mv "$d/hc-next.json" "$d/hc.json"
    printf '{"removed":true}\n'
    ;;
  connect)
    [ -f "$d/hcdown" ] && exit 1
    req=\$(cat)
    method=\$(printf '%s\n' "\$req" | jq -r '.method // ""' 2> /dev/null || true)
    mach=\$(printf '%s\n' "\$req" | jq -r '.params.machine // ""' 2> /dev/null || true)
    printf 'hc connect %s %s\n' "\$method" "\$mach" >> "\$LOG"
    if [ "\$method" != machine.connect ] || [ -z "\$mach" ] || [ -f "$d/hcconnectfail" ] ||
      ! jq -e --arg n "\$mach" '.machines[] | select(.name == \$n)' "$d/hc.json" > /dev/null 2>&1; then
      jq -cn --arg m "\$mach" '{id:1,jsonrpc:"2.0",error:{code:-32000,data:{kind:"machine_unknown"},message:("unknown machine \"" + \$m + "\"")}}'
      exit 0
    fi
    jq -c --arg n "\$mach" '{id:1,jsonrpc:"2.0",result:(.machines[] | select(.name == \$n))}' "$d/hc.json"
    ;;
  *) exit 1 ;;
esac
EOF
# A tunnel that stays up loops, so its pid is the script's own (the remove test
# needs one whose words match a tunnel's).
cat > "$d/bin/ssh" <<EOF
#!/bin/sh
printf 'ssh %s\n' "\$*" >> "\$LOG"
case "\$*" in
  *"status server --json"*) printf '{"socket":"/run/herdr.sock"}\n'; exit 0 ;;
esac
while :; do sleep 1; done
EOF
cat > "$d/bin/reflex-machines.sh" <<EOF
#!/bin/sh
printf 'reflex-machines.sh\n' >> "\$LOG"
: > "$d/machines-refreshed"
EOF
chmod +x "$d"/bin/*

fail() {
  echo "FAIL: $1" >&2
  echo "--- log" >&2
  cat "$LOG" >&2
  echo "--- rows" >&2
  "$subject" --json 2>&1 >&2 || true
  exit 1
}
rows() { "$subject" --json; }
# shellcheck disable=SC2016 # $k binds in jq, not sh
field() { rows | jq -r --arg k "$1" '.rows[] | select(.key == $k) | .'"$2"; }
# Alive, and not a zombie, as the helper reads a process.
alive() {
  case "$(ps -o stat= -p "$1" 2> /dev/null)" in
    '' | Z*) return 1 ;;
  esac
  return 0
}
# Wait for a file to hold a line, up to ~10 s.
waitfor() {
  i=0
  while [ ! -s "$1" ] && [ "$i" -lt 100 ]; do
    i=$((i + 1))
    sleep 0.1
  done
  [ -s "$1" ]
}

# --- the rows themselves ---
# Ten rows: herdr's five, one of them disabled and so with no key, and hc's
# "far", "signals", "dialing", "locked" and "Bench", which herdr never saved.
# "Bench" is also a word inside herdr's multi-word label "Work Bench" and must
# not be omitted as covered. A label becomes the key its socket is named after
# (a repeated one takes the -xxxx suffix the tunnel gives it), and hc is
# matched by the host part of the ssh target.
n=$(rows | jq '.rows | length')
[ "$n" = 10 ] || fail "expected 10 rows, got $n: $(rows | jq -c '[.rows[].key]')"
[ "$(field bench link)" = connected ] || fail "hc machine matching a word of a multi-word herdr label was omitted"
[ "$(field work-bench link)" = off ] || fail "a machine with no .link file is not off"
[ "$(field work-bench target)" = me@work ] || fail "the ssh target is not carried"
[ "$(field work-bench session)" = main ] || fail "the session is not carried"
[ "$(field work-bench state)" = connected ] || fail "hc's state is not carried"
[ "$(field work-bench version)" = 0.4.2 ] || fail "hc's version is not carried"
[ "$(field box why)" = needs_login ] || fail "hc's why is not carried"
[ "$(field box state)" = disconnected ] || fail "hc's state is not carried for a herdr machine"
[ "$(field far link)" = down ] || fail "an hc-only machine that is not connected is not down"
[ "$(field far reason)" = '' ] || fail "an hc-only machine duplicated why into reason"
[ "$(field far why)" = needs_update ] || fail "an hc-only machine lost its why"
[ "$(field far state)" = disconnected ] || fail "an hc-only machine's state is not carried"
[ "$(field dialing link)" = connecting ] || fail "a connecting hc-only machine is not connecting"
[ "$(field dialing reason)" = '' ] || fail "a connecting hc-only machine has a spurious reason"
[ "$(field dialing state)" = connecting ] || fail "a connecting hc-only machine lost its state"
[ "$(field locked link)" = down ] || fail "a needs_login hc-only machine is not down"
[ "$(field locked reason)" = '' ] || fail "a needs_login hc-only machine with why=null has a spurious reason"
[ "$(field locked state)" = needs_login ] || fail "a needs_login hc-only machine lost its state"
[ "$(field locked why)" = '' ] || fail "a needs_login hc-only machine with why=null did not produce empty why"
[ "$(rows | jq -r '.rows[] | select(.id == "off-id") | .key')" = '' ] ||
  fail "a disabled machine was given a key"
[ "$(field signals link)" = connected ] || fail "a connected hc-only machine is not connected"
# hc lists the core reflexd watches, and never gets reflexd's token.
grep -q '^hc saw HC_SESSION=' "$LOG" || fail "hc was not given a session"
grep -qF 'hc saw token' "$LOG" && fail "reflexd's token was handed to hc"

# --- the link word and reason the tunnel writes ---
mkdir -p "$d/data/machines"
printf 'connected\t\n' > "$d/data/machines/work-bench.link"
printf 'down\t%s\n' "Can't reach herdr on it over ssh (asleep, offline, or herdr isn't running)." > "$d/data/machines/box.link"
printf 'connecting\t\n' > "$d/data/machines/lap.link"
printf 'connected\t\n' > "$d/data/machines/work-bench-dup-.link"
[ "$(field work-bench link)" = connected ] || fail "a connected link file is not connected"
[ "$(field box link)" = down ] || fail "a down link file is not down"
reason=$(field box reason)
case $reason in
  *"asleep, offline"*) ;;
  *) fail "a down machine keeps no reason: '$reason'" ;;
esac
[ "$(field lap link)" = connecting ] || fail "a connecting link file is not connecting"
# A repeated label is filed under the key the tunnel gave it, so that is where
# its link word is read. A word the tunnel never writes says nothing at all,
# rather than a state the page would have to guess at.
printf 'up\n' > "$d/data/machines/work-bench-dup-.link"
[ "$(field work-bench-dup- link)" = off ] || fail "an unknown link word did not read as off"
# An hc machine herdr never saved has no tunnel, so its word is hc's own.
[ "$(field far link)" = down ] || fail "an hc-only machine's link is not hc's state"

# --- machines.json, what web Settings reads ---
rm -f "$d/data/machines.json"
# --json is a read: it writes nothing beside the page.
"$subject" --json > /dev/null || fail "--json exited $?"
[ ! -f "$d/data/machines.json" ] || fail "--json wrote the card's file"
"$subject" || fail "publish exited $?"
[ -f "$d/data/machines.json" ] || fail "no machines.json was written"
[ "$(stat -c %a "$d/data/machines.json")" = 600 ] ||
  fail "machines.json is $(stat -c %a "$d/data/machines.json"), not 600"
jq -e '.rows | length == 10' "$d/data/machines.json" > /dev/null || fail "machines.json does not carry the rows"
jq -e '.rows[] | select(.key == "box") | .link == "down"' "$d/data/machines.json" > /dev/null ||
  fail "machines.json does not carry the link word"
grep -qF tok123 "$d/data/machines.json" && fail "reflexd's token reached machines.json"
# Neither list answering is not "no machines" (Machines.tick keeps its rows).
before=$(cksum "$d/data/machines.json")
: > "$d/down"
: > "$d/hcdown"
"$subject" || fail "publish with both lists down exited $?"
[ "$(cksum "$d/data/machines.json")" = "$before" ] || fail "a timed-out list wiped the card"
rm -f "$d/data/machines.json"
"$subject" || fail "publish with both lists down and no file exited $?"
[ -f "$d/data/machines.json" ] && fail "an empty card was written for two lists that did not answer"
rm -f "$d/down" "$d/hcdown"

# --- Try again (Machines.reconnect) ---
mkdir -p "$d/data/machines/.tunnels"
printf 'pid=0\ntarget=me@box\nsession=\nstarted=1\nlast_up=1\nfailures=5\nnext_try=9999999999\nproblem=\napi=/run/herdr.sock\nclient=/run/herdr-client.sock\n' \
  > "$d/data/machines/.tunnels/box"
printf 'sock' > "$d/data/machines/box.sock"
printf 'sock' > "$d/data/machines/box-client.sock"
: > "$LOG"
"$subject" --retry box 2> "$d/err" || fail "retry box exited $?"
grep -q 'trying box again' "$d/err" || fail "a retry said nothing"
rec=$d/data/machines/.tunnels/box
[ "$(sed -n 's/^failures=//p' "$rec")" = 0 ] || fail "a retry kept the failure count"
[ "$(sed -n 's/^next_try=//p' "$rec")" = 0 ] || fail "a retry kept the backoff"
[ "$(sed -n 's/^target=//p' "$rec")" = me@box ] || fail "a retry lost the target"
[ "$(sed -n 's/^session=//p' "$rec")" = '' ] || fail "a retry forgot which session it has"
[ ! -e "$d/data/machines/box.sock" ] || fail "a retry kept the old socket"
[ ! -e "$d/data/machines/box-client.sock" ] || fail "a retry kept the old client socket"
# It asks for the socket pair again, so a herdr that moved is found.
[ "$(sed -n 's/^api=//p' "$rec")" = '' ] || fail "a retry kept the old socket path"
grep -q '^connecting' "$d/data/machines/box.link" || fail "a retry did not mark box.link as connecting"
jq -e '.rows[] | select(.key == "box") | .link == "connecting"' "$d/data/machines.json" > /dev/null ||
  fail "a retry did not publish link=connecting immediately"
grep -qx 'hc connect machine.connect box' "$LOG" || fail "a retry of a dual disconnected machine did not also dial hc"
grep -q 'machine remove' "$LOG" && fail "a retry removed a machine"
# By label, and by the spelling a person types.
"$subject" --retry 'Work Bench' 2> /dev/null || fail "a retry by label exited $?"
[ "$(sed -n 's/^failures=//p' "$d/data/machines/.tunnels/work-bench")" = 0 ] ||
  fail "a retry by label did not clear the failures"
if "$subject" --retry nope 2> "$d/err2"; then fail "a retry of an unknown machine exited 0"; fi
grep -q 'no machine named nope' "$d/err2" || fail "wrong words for an unknown machine"
if "$subject" --retry off 2> "$d/err3"; then fail "a retry of a disabled machine exited 0"; fi
grep -q 'turned off in herdr' "$d/err3" || fail "wrong words for a disabled machine"

# --- a retry wakes the one helper instead of waiting for its next tick ---
# The tick is the real 10 s here, so a second look at box within three seconds
# can only come from the USR1 the retry sends.
: > "$LOG"
REFLEX_TUNNEL_TICK=10 "$tunnel" 2> "$d/terr" &
tpid=$!
waitfor "$d/data/machines/list" || fail "the tunnel listed no machine: $(cat "$d/terr")"
probes=$(grep -c 'me@box PATH=' "$LOG" || true)
[ "$probes" -ge 1 ] || fail "the tunnel never probed box"
"$subject" --retry box 2> /dev/null || fail "a retry while the tunnel runs exited $?"
i=0
while [ "$(grep -c 'me@box PATH=' "$LOG" || true)" = "$probes" ] && [ "$i" -lt 30 ]; do
  i=$((i + 1))
  sleep 0.1
done
[ "$(grep -c 'me@box PATH=' "$LOG" || true)" != "$probes" ] ||
  fail "a retry did not make the tunnel try at once (its tick is 10 s)"
kill "$tpid" 2> /dev/null || true
wait "$tpid" 2> /dev/null || true

# --- Remove (Machines.remove) ---
# Its tunnel is one the helper would own (it forwards into machines/), so it is
# killed with it; a process that only looks like one is not.
"$d/bin/ssh" -N -o BatchMode=yes -L "$d/data/machines/box.sock:/run/x.sock" me@box &
bpid=$!
sleep 0.3
mkdir -p "$d/data/machines/.tunnels"
printf 'pid=%s\ntarget=me@box\nsession=\nstarted=1\nlast_up=1\nfailures=0\nnext_try=0\nproblem=\napi=/run/x.sock\nclient=/run/x-client.sock\n' \
  "$bpid" > "$d/data/machines/.tunnels/box"
printf 'sock' > "$d/data/machines/box-client.sock"
printf 'connected\t\n' > "$d/data/machines/box.link"
printf 'box\t/home/me/x\t/home/me/x\tfolder\t1\t2\t3\n' > "$d/data/machines/box.folders"
: > "$LOG"
"$subject" --remove box-id 2> "$d/err" || fail "remove box-id exited $?"
grep -q 'removed box; its agents keep running there' "$d/err" || fail "a remove did not say the agents keep running"
grep -qx 'herdr machine remove box-id' "$LOG" || fail "herdr was not asked to forget it"
grep -qx 'hc machine rm box --json' "$LOG" || fail "dual machine remove did not also forget box in hc"
alive "$bpid" && fail "its tunnel outlived the remove"
for f in box.sock box-client.sock box.link; do
  if [ -e "$d/data/machines/$f" ]; then fail "a remove kept $f"; fi
done
if [ -e "$d/data/machines/.tunnels/box" ]; then fail "a remove kept the tunnel's record"; fi
if [ -e "$d/data/machines/box.folders" ]; then fail "a remove kept its folder list, which stays in the Ask bar"; fi
if jq -e '.rows[] | select(.id == "box-id" or .key == "box")' "$d/data/machines.json" > /dev/null; then
  fail "the card still lists the machine herdr/hc forgot"
fi
# herdr's own refusal is said in its own words, and nothing is dropped.
printf 'connected\t\n' > "$d/data/machines/box.link"
if "$subject" --remove nope 2> "$d/err2"; then fail "a remove of an unknown machine exited 0"; fi
grep -q 'no machine named nope' "$d/err2" || fail "herdr's words for an unknown machine are not passed on"
[ -e "$d/data/machines/box.link" ] || fail "a failed remove dropped a tunnel"
# A name that could be another program's command line never reaches herdr.
if "$subject" --remove '-rf' 2> "$d/err3"; then fail "a leading - reached herdr"; fi
grep -q 'refusing to remove' "$d/err3" || fail "a leading - was not refused in words"

# --- hc-only retry and remove with herdr absent (real Linux install) ---
mkdir -p "$d/bin-noherdr"
ln -s "$d/bin/hc" "$d/bin-noherdr/hc"
noherdr_path="$d/bin-noherdr:/usr/bin:/bin"
: > "$LOG"
PATH="$noherdr_path" "$subject" --retry far 2> "$d/err-hc-retry" || fail "hc-only retry far exited $?"
grep -q 'trying far again' "$d/err-hc-retry" || fail "hc-only retry said nothing"
grep -qx 'hc connect machine.connect far' "$LOG" || fail "hc-only retry did not call machine.connect via hc connect"
# A JSON-RPC error returned with exit 0 from hc connect must fail --retry.
: > "$d/hcconnectfail"
if PATH="$noherdr_path" "$subject" --retry locked 2> "$d/err-hc-fail"; then
  fail "hc connect JSON-RPC error exited 0"
fi
grep -q "hc couldn't reconnect locked" "$d/err-hc-fail" || fail "hc connect error was not reported"
rm -f "$d/hcconnectfail"
if PATH="$noherdr_path" "$subject" --retry nope 2> "$d/err-hc-nope"; then
  fail "hc-only retry of unknown machine exited 0"
fi
grep -q 'no machine named nope' "$d/err-hc-nope" || fail "wrong words for unknown hc machine"

# Remove an hc-only machine with herdr absent: runs hc machine rm, drops folders, updates machines.json.
printf 'far\t/home/me/r\t/home/me/r\tfolder\t1\t2\t3\n' > "$d/data/machines/far.folders"
: > "$LOG"
PATH="$noherdr_path" "$subject" --remove far 2> "$d/err-hc-rm" || fail "hc-only remove far exited $?"
grep -q 'removed far; its agents keep running there' "$d/err-hc-rm" || fail "hc-only remove message wrong"
grep -qx 'hc machine rm far --json' "$LOG" || fail "hc-only remove did not run hc machine rm"
[ ! -e "$d/data/machines/far.folders" ] || fail "hc-only remove kept far.folders"
if jq -e '.rows[] | select(.id == "far" or .key == "far")' "$d/data/machines.json" > /dev/null; then
  fail "machines.json still lists removed hc-only machine far"
fi
if PATH="$noherdr_path" "$subject" --remove nope 2> "$d/err-hc-rm-nope"; then
  fail "hc-only remove of unknown machine exited 0"
fi
grep -q 'unknown machine "nope"' "$d/err-hc-rm-nope" || fail "hc refusal was not passed on: $(cat "$d/err-hc-rm-nope")"
if grep -q '"error"' "$d/err-hc-rm-nope"; then
  fail "hc JSON error leaked raw JSON to stderr: $(cat "$d/err-hc-rm-nope")"
fi
# A known hc machine whose `hc machine rm --json` fails must also unwrap .error.message.
: > "$d/hcrmfail"
if PATH="$noherdr_path" "$subject" --remove signals 2> "$d/err-hc-rm-busy"; then
  fail "hc machine rm JSON error exited 0"
fi
rm -f "$d/hcrmfail"
grep -q 'cannot remove "signals" right now' "$d/err-hc-rm-busy" || fail "hc rm error message not extracted: $(cat "$d/err-hc-rm-busy")"
if grep -q '"error"' "$d/err-hc-rm-busy"; then
  fail "hc rm JSON error leaked raw JSON to stderr: $(cat "$d/err-hc-rm-busy")"
fi
if PATH="$noherdr_path" "$subject" --remove '-rf' 2> "$d/err-hc-rm-bad"; then
  fail "leading - reached hc machine rm"
fi
grep -q 'refusing to remove' "$d/err-hc-rm-bad" || fail "leading - was not refused without herdr"

# --- removing the final machine clears machines.json to rows: [] ---
for m in work signals dialing locked Bench; do
  PATH="$noherdr_path" "$subject" --remove "$m" 2> /dev/null || fail "removing $m failed"
done
jq -e '.rows == []' "$d/data/machines.json" > /dev/null ||
  fail "removing the final machine left machines.json stale: $(cat "$d/data/machines.json")"
# When both herdr (absent) and hc (down) fail, an existing machines.json stays untouched.
printf '{"at":1,"rows":[{"id":"keep","key":"keep","label":"keep","target":"me@keep","session":"","enabled":true,"link":"connected","reason":"","state":"connected","why":"","version":"0.4.0"}]}\n' > "$d/data/machines.json"
before=$(cksum "$d/data/machines.json")
: > "$d/hcdown"
PATH="$noherdr_path" "$subject" || fail "publish with herdr absent and hc down exited $?"
[ "$(cksum "$d/data/machines.json")" = "$before" ] || fail "failed tools overwrote machines.json"
rm -f "$d/hcdown"
PATH="$noherdr_path" "$subject" || fail "publish with empty hc list exited $?"
jq -e '.rows == []' "$d/data/machines.json" > /dev/null ||
  fail "valid empty hc list did not clear machines.json to rows: []"

# --- what web Settings reads, and what the units run ---
grep -qF 'ln -sfn ../machines.json' linux/install.sh &&
  fail "install.sh links machines.json into web/, which reflexd serves without a token"
grep -qF "dataFile('machines.json')" web/app.js || fail "the web UI never reads machines.json through /api/data"
grep -qF 'renderMachinesSection' web/app.js || fail "there is no Machines card"
awk '/if \(linuxHubHere\(\)\) \{/{g=NR} /h \+= renderMachinesSection\(\)/{if (g && NR - g == 1) ok=1} END{exit !ok}' web/app.js ||
  fail "renderMachinesSection is not gated on linuxHubHere()"
if grep -qF 'isLinuxClient' web/app.js; then
  fail "web/app.js still contains unused UA-based isLinuxClient()"
fi
awk '/\.machine-actions \.btn\.danger \{/{d=NR} /color: var\(--red\);/{if (d && NR - d <= 2) ok=1} END{exit !ok}' web/styles.css ||
  fail ".machine-actions .btn.danger does not use var(--red)"
grep -qF 'Copy Reconnect' web/app.js || fail "the Machines card has no Reconnect"
grep -qF 'Copy Remove' web/app.js || fail "the Machines card has no Remove"
grep -qF 'This desktop' web/app.js || fail "this desktop is not the card's first row"
grep -qF 'class="machine-tile"' web/app.js || fail "a machine card has no tile"
if grep -qF '.machine-chip {' web/styles.css; then
  fail "web/styles.css still has the dead .machine-chip rule (no card draws it since board 15h)"
fi
grep -qF 'data-copy-cmd' web/app.js || fail "the card claims to run what a page cannot"
grep -qF 'MACHINE_ARG_RE' web/app.js || fail "web/app.js does not validate machine command arguments"
grep -qF 'r.state' web/app.js web/settings-panes.js || fail "web/app.js does not use r.state"
grep -qF 'r.enabled === false' web/app.js web/settings-panes.js || fail "web/app.js does not distinguish disabled rows from link=off"
grep -qF 'data-open-settings-pane="machines"' web/app.js || fail "Desktops All Settings link does not open machines pane directly"
# The words the tunnel writes and the card reads are one list.
helper_words=$(grep -F 'connected | connecting | off | down)' linux/bin/reflex-machines-ui |
  awk -F '[|) ]+' '{ for (i = 1; i <= NF; i++) if ($i ~ /^[a-z]+$/) print $i }' | sort -u)
web_words=$(awk '/const MACHINE_LINKS = \[/{f=1} f{print} f&&/\]/{exit}' web/app.js |
  tr "'" '\n' | sed -n 's/^\([a-z][a-z]*\)$/\1/p' | sort -u)
[ -n "$helper_words" ] || fail "no link words found in reflex-machines-ui"
[ "$helper_words" = "$web_words" ] ||
  fail "link words differ: helper [$(printf '%s' "$helper_words" | tr '\n' ' ')]web [$(printf '%s' "$web_words" | tr '\n' ' ')]"
for w in connected connecting down; do
  grep -qF "lw=$w" linux/bin/reflex-machines-tunnel || fail "the tunnel never writes $w"
done
grep -qF '.link' linux/bin/reflex-machines-tunnel || fail "the tunnel writes no machines/<key>.link"
grep -qF 'trap' linux/bin/reflex-machines-tunnel || fail "the tunnel cannot be woken"
grep -qx 'OnUnitActiveSec=30s' linux/systemd/reflex-machines-ui.timer || fail "the Machines timer is not 30 s"
grep -qx 'ExecStart=%h/.local/share/reflex/bin/reflex-machines-ui' linux/systemd/reflex-machines-ui.service ||
  fail "the units do not run reflex-machines-ui"
grep -q 'reflex-machines-ui' linux/install.sh || fail "install.sh does not ship reflex-machines-ui"

# --- --retry and connected transition trigger reflex-machines.sh in background ---
rm -f "$d/machines-refreshed"
printf '{"machines":[{"name":"vps","target":"me@vps","state":"disconnected","why":"","version":"0.4.2"}]}\n' > "$d/hc.json"
printf '[]\n' > "$d/machines.json"
"$subject" || fail "disconnected publish exited $?"
sleep 0.2
[ ! -f "$d/machines-refreshed" ] || fail "refreshed when nothing connected"

printf '{"machines":[{"name":"vps","target":"me@vps","state":"connected","why":"","version":"0.4.2"}]}\n' > "$d/hc.json"
"$subject" || fail "connected transition publish exited $?"
i=0
while [ "$i" -lt 30 ] && [ ! -f "$d/machines-refreshed" ]; do sleep 0.05; i=$((i + 1)); done
[ -f "$d/machines-refreshed" ] || fail "machine transition to connected did not trigger reflex-machines.sh"

rm -f "$d/machines-refreshed"
"$subject" --retry vps 2> /dev/null || fail "--retry vps exited $?"
i=0
while [ "$i" -lt 30 ] && [ ! -f "$d/machines-refreshed" ]; do sleep 0.05; i=$((i + 1)); done
[ -f "$d/machines-refreshed" ] || fail "--retry success did not trigger reflex-machines.sh"

# --- Boat machine removal uses `reflex machine rm` instead of `herdr machine remove` ---
cat > "$d/bin/reflex" <<'EOF'
#!/bin/sh
echo "reflex $*" >> "$LOG"
EOF
chmod +x "$d/bin/reflex"
mkdir -p "$d/data/boat/machines/boat1" "$d/data/machines"
: > "$d/data/machines/boat1.folders"
: > "$d/data/machines/boat1.sessions"
: > "$LOG"
PATH="$d/bin:$PATH" "$subject" --remove boat1 2> "$d/err-boat" || fail "--remove boat1 exited $?"
grep -qx 'reflex machine rm boat1' "$LOG" || fail "boat machine remove did not call reflex machine rm: $(cat "$LOG")"
if grep -q 'herdr machine remove' "$LOG"; then fail "boat machine remove called herdr machine remove"; fi
[ ! -e "$d/data/machines/boat1.folders" ] || fail "boat machine remove kept boat1.folders"
[ ! -e "$d/data/machines/boat1.sessions" ] || fail "boat machine remove kept boat1.sessions"

echo "ok: reflex-machines-ui"
