#!/bin/sh
# Test linux/bin/reflex-bus: the Linux end of Reflex's machine bus.
# Hermetic: a throwaway home with requests already on the bus, a `reflex` that
# listens, claims and replies the way scripts/reflex.sh does (and copies,
# lists and runs where the helper asks it to), and a curl that answers for
# reflexd and writes down the argv it was given. Nothing touches the network,
# your home or a real reflexd.
#
# What it pins: each request is answered once and only after a claim; a verb
# the helper doesn't serve is refused in one plain line and at once; run, ls,
# fetch and move wait for you (Run / Send / Show / Move, or Not Now in Peek)
# and their answer lands in bus/in/<id>.json; a command's output comes back on
# stdin, its end only when it is long (a body that long in argv is what execve
# refuses); a fetched file arrives at the same ~ path on the machine that
# asked, whether the file is there or was read from another machine; a request
# whose session stopped waiting is answered in the Mac's words and nothing is
# run for it; a machine the request names
# (`reflex on MACHINE ...`) is the machine its files are on, and one reflexd
# does not list is answered at once; a request waiting on another machine (one
# of the machines the helper keeps a listener on, not just this one) is claimed
# and answered there, where its agent waits; a lane asked for on another machine
# is made from that machine, and a move asked for there reads that machine's
# files, names its pane the way reflexd does, copies the conversation again
# after the close, waits out a turn that started, and goes back here for
# `--to here`; the permission log's --mine becomes the asking pane as reflexd
# here knows it ("vps/t1" for one that asked there), and --mine with no pane
# stays --mine; the machine list marks what Reflex made as a Mac does
# ("(instabox lane)", "(sandbox)") and leaves another tool's short-lived
# machine bare; a post from another machine names its author pane and its
# machine; a lane keeps the arguments it was asked for and is never --force'd;
# a post's text reaches `reflex post`; what Settings allows from another machine
# (settings.json fileApproval/runApproval) is served at once and everything else
# is held for you, a missing or unreadable file and an hc that cannot answer
# meaning ask; the token goes to curl on stdin, never in argv, a URL or anything
# this helper prints.
# shellcheck disable=SC2016 # $4, $5 and $HOME are the stubs' and jq's
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-bus

d=$(mktemp -d)
pid=
feedpid=
cleanup() {
  if [ -n "$pid" ]; then
    kill "$pid" 2> /dev/null || true
    wait "$pid" 2> /dev/null || true
  fi
  if [ -n "$feedpid" ]; then
    kill "$feedpid" 2> /dev/null || true
  fi
  # (The helper's listeners stop on their next turn once it is gone
  # (reflex-bus: kill -0 $$), so one may still write under $d till then.)
  i=0
  until rm -rf "$d" 2> /dev/null; do
    i=$((i + 1))
    [ "$i" -lt 50 ] || { rm -rf "$d"; return; }
    sleep 0.1
  done
}
trap cleanup EXIT

export HOME="$d/home"
export REFLEX_DATA="$d/data"
export LOG="$d/log"
shim=$d/bin
mkdir -p "$HOME/.reflex/bus/out" "$HOME/.reflex/bus/in" "$HOME/.reflex/bus/alive" \
  "$HOME/.reflex/machines/vps/bus/out" "$HOME/.reflex/machines/vps/bus/alive" \
  "$REFLEX_DATA" "$shim"
: > "$LOG"
export PATH="$shim:$PATH"
printf 'REFLEX_TOKEN=sekrit\nREFLEX_PORT=47823\n' > "$REFLEX_DATA/reflexd.env"
printf 'here\n' > "$HOME/here.txt"
# Reflex's own records of the machines it made (scripts/reflex.sh's `record`):
# far is a box it made, lane-x a lane of it. task-box is another tool's.
mkdir -p "$REFLEX_DATA/boat/machines"
printf 'bx_far\n' > "$REFLEX_DATA/boat/machines/far"
printf 'bx_lane\n' > "$REFLEX_DATA/boat/machines/lane-x"

# reflexd: the config the machine list comes from, and a state with an agent
# of another machine in it (the pane spelled as reflexd knows it there).
cat > "$shim/curl" <<'EOF'
#!/bin/sh
echo "curl $* | $(cat)" >> "$LOG"
case "$*" in
  *api/config*) echo '{"machines":["vps","far","lane-x","task-box","gone"],"machineStates":{"vps":"connected","far":"connected","lane-x":"connected","task-box":"connected","gone":"disconnected"},"harness":"pi"}' ;;
  *api/state*)
    if [ -f "$HOME/state.json" ]; then cat "$HOME/state.json"; else echo '{"agents":[]}'; fi
    ;;
  *) echo '{"ok":true}' ;;
esac
EOF

# The shared script's bus verbs, and the ones a granted request runs.
cat > "$shim/reflex" <<'EOF'
#!/bin/sh
echo "reflex $*" >> "$LOG"
case ${1:-} in
  bus)
    # The bus of the machine named: this one, or the one it has over
    # herdr-core (a directory of its own here, nothing on the network).
    d=$HOME/.reflex/bus
    [ "$3" = . ] || d=$HOME/.reflex/machines/$3/bus
    case ${2:-} in
      listen)
        # (Once per machine: the helper's loop would otherwise spin on the
        # same lines.)
        [ -f "$d/.printed" ] && { sleep 1; exit 0; }
        mkdir -p "$d/out"
        : > "$d/.printed"
        for f in "$d"/out/*.json; do
          [ -f "$f" ] && cat "$f"
        done
        ;;
      claim)
        mkdir -p "$d/taken"
        mv "$d/out/$4.json" "$d/taken/$4.json"
        ;;
      reply)
        # (The body on stdin, as the real `reflex bus reply` reads it when it is
        # not the next argument: a body over MAX_ARG_STRLEN (128 KiB) is what
        # execve refuses, so this one refuses it too.)
        mkdir -p "$d/in"
        if [ $# -ge 5 ]; then
          if [ "${#5}" -gt 131072 ]; then
            echo "reflex: bus reply: argument list too long" >&2
            exit 1
          fi
          printf '%s\n' "$5" > "$d/in/$4.json.tmp"
        else
          cat > "$d/in/$4.json.tmp"
        fi
        # (Written whole, then moved in, as scripts/reflex.sh's bus_reply does:
        # a reader that sees the answer sees all of it.)
        mv "$d/in/$4.json.tmp" "$d/in/$4.json"
        ;;
      alive)
        # The asker's heartbeat, fresh within 15 s, as scripts/reflex.sh's
        # bus_alive reads it.
        a=$d/alive/$4
        [ -f "$a" ] && [ $(( $(date +%s) - $(stat -c %Y "$a" 2>/dev/null || stat -f %m "$a") )) -le 15 ]
        ;;
    esac
    ;;
  copy)
    # copy MACHINE PATH... --from SRC: MACHINE is where it goes (the machine
    # that asked: "." for this one), SRC where the file is. A path that is not
    # on SRC is refused, as the real one dies over it.
    dm=$2
    # (Two that fail with words of their own, one slowly: they overlap.)
    case "$*" in
      *slowfail*) echo "slow-error" >&2; sleep 2; exit 1 ;;
      *quickfail*) echo "quick-error" >&2; exit 1 ;;
    esac
    for a in "$@"; do
      case $a in
        "~/"*)
          src=$HOME/${a#"~/"}
          if [ "${5:-.}" = . ] && [ ! -e "$src" ]; then
            echo "copy: no ${a}" >&2
            exit 1
          fi
          if [ "$dm" = . ]; then dst=$src; else dst=$HOME/machines/$dm/${a#"~/"}; fi
          mkdir -p "$(dirname "$dst")"
          printf 'from %s\n' "${5:-.}" > "$dst"
          echo "$dst"
          ;;
      esac
    done
    ;;
  run-at)
    # (A long one, for the answer that has to go on stdin: 200 000 bytes and
    # the line after them.)
    case "$*" in
      *big*)
        i=0
        while [ "$i" -lt 2000 ]; do
          printf '%s' "0123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789"
          i=$((i + 1))
        done
        echo "END"
        ;;
      *) echo "hi from the run" ;;
    esac
    ;;
  session) printf '%s\t%s\n' "$5" "$4" ;;
  list) echo "-rw-r--r-- 1 u u 3 here.txt" ;;
  *) : ;;
esac
EOF
chmod +x "$shim/curl" "$shim/reflex"
# herdr-core's machines: vps is one you added, far is short-lived (a box
# Reflex made, so a Mac marks it "(sandbox)"), lane-x a lane, and task-box
# another tool's short-lived machine, which stays bare however short-lived
# herdr-core calls it. This is what the helper must not trust for a mark.
cat > "$shim/hc" <<'EOF'
#!/bin/sh
echo "hc $*" >> "$LOG"
# (A core that cannot answer: -f $HOME/.hc-fail. It says nothing, exits 1.)
[ -f "$HOME/.hc-fail" ] && exit 1
case "$1 $2" in
  "machine ls") echo '{"machines":[{"name":"vps","state":"connected","host":"vps.example","temporary":false},{"name":"far","state":"connected","host":"far.example","temporary":true},{"name":"lane-x","state":"connected","temporary":true},{"name":"task-box","state":"connected","temporary":true}]}' ;;
  *) : ;;
esac
EOF
chmod +x "$shim/hc"
# instabox, so a lane can be made here (the helper refuses without it).
printf '#!/bin/sh\nexit 0\n' > "$shim/instabox"
chmod +x "$shim/instabox"

now=$(date +%s)
ends=$((now + 600))
# 1-a: answered at once. 2-b: a verb nothing here serves. 3-c to 6-f: yours.
printf '{"op":"machines","id":"1-a","pane":"","cwd":"/tmp","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/1-a.json"
printf '{"op":"nonsense","id":"2-b","pane":"t1","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/2-b.json"
printf '{"op":"fetch","id":"3-c","pane":"t1","paths":["~/copied.txt"],"origin":"vps","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/3-c.json"
printf '{"op":"fetch","id":"4-d","pane":"t1","paths":["~/here.txt"],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/4-d.json"
printf '{"op":"run","id":"5-e","pane":"t1","command":"echo hi","dir":"~","timeout":"5","origin":"vps","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/5-e.json"
printf '{"op":"ls","id":"6-f","pane":"t1","paths":["~"],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/6-f.json"
# 7-g to 9-i: the same verbs, with the machine named (`reflex on vps ...`).
# a-j: a machine reflexd does not list. b-k: the permission log. c-l and d-m:
# lanes. e-n: a post. a-j to d-m are answered at once, without you.
printf '{"op":"run","id":"7-g","pane":"t1","command":"echo two","dir":"~","timeout":"7","on":"vps","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/7-g.json"
printf '{"op":"ls","id":"8-h","pane":"t1","paths":["~"],"on":"vps","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/8-h.json"
printf '{"op":"fetch","id":"9-i","pane":"t1","paths":["~/on.txt"],"on":"vps","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/9-i.json"
printf '{"op":"run","id":"a-j","pane":"t1","command":"echo three","dir":"~","on":"nope","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/a-j.json"
printf '{"op":"gate_log","id":"b-k","pane":"t9","paths":["log","--mine","-n","5"],"at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/b-k.json"
printf '{"op":"lane","id":"c-l","pane":"t1","paths":["new","--name","x","--force"],"at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/c-l.json"
printf '{"op":"lane","id":"d-m","pane":"t1","paths":["new","--name","x"],"at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/d-m.json"
# f-o and g-p wait on another machine's bus, where a session this machine
# moved there asks: the listener at that end claims and answers them there.
printf '{"op":"machines","id":"f-o","pane":"","cwd":"/tmp","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/machines/vps/bus/out/f-o.json"
printf '{"op":"ls","id":"g-p","pane":"t1","paths":["~"],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/machines/vps/bus/out/g-p.json"
# h-q: a lane asked for by a box with no instabox login of its own, so it is
# made from that box. i-r: a move asked for there, whose pane is that box's
# own id (reflexd here knows it as vps/t1) and whose files are read there.
printf '{"op":"lane","id":"h-q","pane":"t1","paths":["new","--name","x"],"at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/machines/vps/bus/out/h-q.json"
printf '{"op":"move","id":"i-r","pane":"t1","to":"far","paths":["~/notes.txt"],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/machines/vps/bus/out/i-r.json"
# k-s and l-t: the permission log from another machine (its --mine is that
# machine's pane, as reflexd knows it) and with no pane (--mine stays). They
# are answered at once, without you.
printf '{"op":"gate_log","id":"k-s","pane":"t1","paths":["log","--mine","-n","5"],"at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/machines/vps/bus/out/k-s.json"
printf '{"op":"gate_log","id":"l-t","pane":"","paths":["log","--mine"],"at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/l-t.json"
# n-w: a file that is here, asked for by a session this machine moved to vps:
# it goes to vps, where the session waits, not to this machine (a Mac copies to
# r.machine, the bus the request was read on, Mesh.swift:289).
printf '{"op":"fetch","id":"n-w","pane":"t1","paths":["~/here.txt"],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/machines/vps/bus/out/n-w.json"
# o-x: a run whose asker has gone (no heartbeat below): approving it must run
# nothing and answer in the Mac's words.
printf '{"op":"run","id":"o-x","pane":"t1","command":"echo never","dir":"~","origin":"vps","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/o-x.json"
# q-q: a run whose output is longer than one argument may be (128 KiB).
printf '{"op":"run","id":"q-q","pane":"t1","command":"big","dir":"~","origin":".","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/q-q.json"
# p-z and j-y: moves asked for on vps's bus, one to far (while its turn is on,
# then after it) and one back here ("here" is what `reflex home machines`
# calls this machine).
printf '{"op":"move","id":"p-z","pane":"t1","to":"far","paths":[],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/machines/vps/bus/out/p-z.json"
printf '{"op":"move","id":"j-y","pane":"t1","to":"here","paths":[],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/machines/vps/bus/out/j-y.json"
# Each asker's heartbeat, which ask_home keeps while it waits: without it the
# helper treats the session as gone (as a Mac's bus alive does). o-x has none.
for id in 1-a 2-b 3-c 4-d 5-e 6-f 7-g 8-h 9-i a-j b-k c-l d-m e-n l-t q-q; do
  : > "$HOME/.reflex/bus/alive/$id"
done
for id in f-o g-p h-q i-r j-y k-s m-u n-w p-z; do
  : > "$HOME/.reflex/machines/vps/bus/alive/$id"
done
# reflexd's own state: an agent of the machine the moves come from, finished
# with its turn (a move waits for one that is not).
printf '{"agents":[{"pane":"vps/t1","kind":"pi","cwd":"~/w","session":"sess-1","profile":"","status":"idle"}]}\n' > "$HOME/state.json"

# A post, for when a feed socket can be had (a real unix socket here, nothing
# on the network): its text and its flags have to reach `reflex post`.
if command -v python3 > /dev/null 2>&1; then
  export REFLEX_FEED_SOCKET="$d/feed.sock"
  python3 - "$REFLEX_FEED_SOCKET" <<'EOF' &
import socket, sys, time
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.bind(sys.argv[1])
s.listen(8)
time.sleep(30)
EOF
  feedpid=$!
  i=0
  while [ ! -S "$REFLEX_FEED_SOCKET" ] && [ "$i" -lt 200 ]; do
    i=$((i + 1))
    sleep 0.02
  done
  if [ -S "$REFLEX_FEED_SOCKET" ]; then
    printf '{"op":"feed","id":"e-n","pane":"t1","paths":["post","a post from vps","--pane","t1"],"at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/bus/out/e-n.json"
    # m-u: a post from another machine, which names its own author pane and
    # the machine it asked from.
    printf '{"op":"feed","id":"m-u","pane":"t1","paths":["post","hi from vps"],"at":%s,"until":%s}\n' "$now" "$ends" > "$HOME/.reflex/machines/vps/bus/out/m-u.json"
  fi
fi

# The unit's own line: the helper, with nothing to say on stdin.
sh "$subject" > "$d/helper.log" 2>&1 &
pid=$!

fail() {
  echo "FAIL: $1" >&2
  echo "--- helper" >&2
  sed 's/^/  /' "$d/helper.log" >&2 || true
  echo "--- log" >&2
  cat "$LOG" >&2 || true
  exit 1
}
# A reply from the helper, or a failure saying which one never came.
wait_for() {
  i=0
  while [ ! -f "$1" ]; do
    i=$((i + 1))
    [ "$i" -lt 150 ] || fail "$2"
    sleep 0.1
  done
}
count() { grep -c "$1" "$LOG" 2> /dev/null || true; }
# The askers' heartbeats again: `bus alive` wants one within 15 s, and a slow
# test run can outlast the ones written with the requests.
beat() {
  for id in "$@"; do
    : > "$HOME/.reflex/bus/alive/$id"
    : > "$HOME/.reflex/machines/vps/bus/alive/$id"
  done
}
wait_for "$HOME/.reflex/bus/in/1-a.json" "the machine list was never answered"
wait_for "$HOME/.reflex/bus/in/2-b.json" "the refused request was never answered"

# The machine list: this machine first, then every connected machine, and
# each request claimed before it was answered and answered once.
grep -q '"ok":1' "$HOME/.reflex/bus/in/1-a.json" || fail "machines was not ok"
grep -q 'Machines Reflex reaches:' "$HOME/.reflex/bus/in/1-a.json" || fail "machines: no message"
grep -q 'here (' "$HOME/.reflex/bus/in/1-a.json" || fail "machines: this machine is not first"
# (The answer is JSON, so the list's newline sits in it as `\n`: read it
# back the way the asking agent does, and vps is the line after this machine.)
list=$(jq -r '.output' "$HOME/.reflex/bus/in/1-a.json")
[ "$(printf '%s\n' "$list" | sed -n 2p)" = vps ] || fail "machines: vps is missing:
$list"
# (Each marked as a Mac marks what Reflex made: a lane is an instabox lane,
# another one Reflex made a sandbox, one you added bare. Another tool's
# short-lived machine stays bare however short-lived herdr-core calls it.)
[ "$(printf '%s\n' "$list" | sed -n 3p)" = 'far (sandbox)' ] || fail "machines: far is not marked as a sandbox:
$list"
[ "$(printf '%s\n' "$list" | sed -n 4p)" = 'lane-x (instabox lane)' ] || fail "machines: lane-x is not marked as an instabox lane:
$list"
[ "$(printf '%s\n' "$list" | sed -n 5p)" = 'task-box' ] || fail "machines: another tool's sandbox was marked as Reflex's:
$list"
grep -q 'gone' "$HOME/.reflex/bus/in/1-a.json" && fail "machines: listed a disconnected machine"
[ "$(count '^reflex bus claim \. 1-a$')" = 1 ] || fail "machines: not claimed exactly once"
# (The answer's body goes on stdin, so the argv is the machine and the id.)
[ "$(count '^reflex bus reply \. 1-a$')" = 1 ] || fail "machines: answered more than once"
[ -f "$HOME/.reflex/bus/taken/1-a.json" ] || fail "the claimed request is not in bus/taken"

# Another machine's line: a request waiting there is claimed and answered
# there, where its agent waits, and not on this machine.
wait_for "$HOME/.reflex/machines/vps/bus/in/f-o.json" "a request on another machine was never answered"
grep -q '"ok":1' "$HOME/.reflex/machines/vps/bus/in/f-o.json" || fail "another machine's answer is not ok"
[ "$(count '^reflex bus claim vps f-o$')" = 1 ] || fail "another machine's request was not claimed there"
[ "$(count '^reflex bus reply vps f-o$')" = 1 ] || fail "another machine's request was not answered there"
[ -f "$HOME/.reflex/machines/vps/bus/taken/f-o.json" ] || fail "another machine's request is not in that machine's bus/taken"

# A verb nothing here serves: one plain line, at once, not a wait.
[ "$(wc -l < "$HOME/.reflex/bus/in/2-b.json")" = 1 ] || fail "the refusal is not one line"
grep -q '"message":"Reflex doesn'"'"'t know nonsense"' "$HOME/.reflex/bus/in/2-b.json" ||
  fail "the refusal does not say what it doesn't know:
$(cat "$HOME/.reflex/bus/in/2-b.json")"
grep -q '"ok":0' "$HOME/.reflex/bus/in/2-b.json" || fail "the refusal is not ok:0"

# Fetch, run, ls and a move wait for you: held, unanswered, and listed by
# `pending`.
wait_for "$REFLEX_DATA/bus-held/9-i.json" "the named-machine requests were never held"
wait_for "$REFLEX_DATA/bus-held/i-r.json" "a move asked for on another machine was never held"
wait_for "$REFLEX_DATA/bus-held/n-w.json" "a fetch asked for on another machine was never held"
for id in 3-c 4-d 5-e 6-f 7-g 8-h 9-i g-p i-r j-y n-w o-x p-z q-q; do
  [ -f "$REFLEX_DATA/bus-held/$id.json" ] || fail "$id was not held for you"
  [ ! -e "$HOME/.reflex/bus/in/$id.json" ] || fail "$id was answered without you"
done
[ ! -e "$HOME/.reflex/machines/vps/bus/in/g-p.json" ] || fail "a far request was answered without you"
# (A move is accepted at once, where it was asked, then waits for you.)
wait_for "$HOME/.reflex/machines/vps/bus/in/i-r.json" "a move from another machine was never accepted"
grep -q 'Reflex has it' "$HOME/.reflex/machines/vps/bus/in/i-r.json" ||
  fail "the move was not accepted in the Mac's words"
# (A request held from another machine says which one: its answer goes there,
# and its pane is that machine's own named the way reflexd here knows it.)
[ "$(jq -r .machine "$REFLEX_DATA/bus-held/g-p.json")" = vps ] ||
  fail "a held request does not say which machine it was found on:$(jq -c . "$REFLEX_DATA/bus-held/g-p.json")"
[ "$(jq -r .pane "$REFLEX_DATA/bus-held/g-p.json")" = vps/t1 ] ||
  fail "a held request does not name its pane as reflexd knows it:$(jq -c . "$REFLEX_DATA/bus-held/g-p.json")"
pending=$(sh "$subject" pending)
[ "$(printf '%s\n' "$pending" | grep -c '"id"')" = 14 ] || fail "pending did not list the fourteen requests:
$pending"
printf '%s\n' "$pending" | grep -q '"id":"5-e"' || fail "pending lost the run request"
printf '%s\n' "$pending" | grep -q '"pane":"vps/t1"' || fail "pending did not name the far pane as reflexd knows it:
$pending"
beat 3-c 4-d 5-e 6-f 7-g 8-h 9-i g-p i-r j-y n-w p-z q-q

# Sending a fetched file: from where it was, to the same ~ path here.
sh "$subject" approve 3-c || fail "approve 3-c exited $?"
[ -f "$HOME/.reflex/bus/in/3-c.json" ] || fail "the fetch was not answered"
[ -f "$HOME/copied.txt" ] || fail "the fetched file did not arrive at the same ~ path"
grep -q '"ok":1' "$HOME/.reflex/bus/in/3-c.json" || fail "the fetch was not ok"
grep -q 'Copied from vps, each to the same path here:' "$HOME/.reflex/bus/in/3-c.json" || fail "the fetch answer"
[ ! -e "$REFLEX_DATA/bus-held/3-c.json" ] || fail "the answered request is still held"

# A file already here is not copied again: the same ~ path is the same file.
copies=$(count '^reflex copy ')
sh "$subject" approve 4-d || fail "approve 4-d exited $?"
grep -q '"ok":1' "$HOME/.reflex/bus/in/4-d.json" || fail "the local fetch was not ok"
[ "$(count '^reflex copy ')" = "$copies" ] || fail "a file already here was copied again"

# Run: the command here, its output and exit code back to the agent.
sh "$subject" approve 5-e || fail "approve 5-e exited $?"
grep -q 'Ran on vps (exit 0):' "$HOME/.reflex/bus/in/5-e.json" || fail "the run answer"
grep -q 'hi from the run' "$HOME/.reflex/bus/in/5-e.json" || fail "the run output is missing"
grep -q '"code":0' "$HOME/.reflex/bus/in/5-e.json" || fail "the run exit code is missing"
grep -q '^reflex run-at --from vps --cwd ~ --timeout 5 -- echo hi$' "$LOG" || fail "run-at was not asked for that command"

# A machine the request names is the machine its files are on: run-at, list
# and copy are asked for that one, not for this machine.
sh "$subject" approve 7-g || fail "approve 7-g exited $?"
grep -q '^reflex run-at --from vps --cwd ~ --timeout 7 -- echo two$' "$LOG" ||
  fail "a named machine's run did not go there"
grep -q 'Ran on vps (exit 0):' "$HOME/.reflex/bus/in/7-g.json" || fail "the named run answer"
sh "$subject" approve 8-h || fail "approve 8-h exited $?"
grep -q '^reflex list ~ --from vps$' "$LOG" || fail "a named machine's list did not go there"
grep -q '"ok":1' "$HOME/.reflex/bus/in/8-h.json" || fail "the named list answer"
# One held from another machine is answered there, where the agent waits.
sh "$subject" approve g-p || fail "approve g-p exited $?"
wait_for "$HOME/.reflex/machines/vps/bus/in/g-p.json" "a request from another machine was never answered"
grep -q '"ok":1' "$HOME/.reflex/machines/vps/bus/in/g-p.json" || fail "the far machine's list answer"
[ ! -e "$HOME/.reflex/bus/in/g-p.json" ] || fail "a far request was answered on this machine"
sh "$subject" approve 9-i || fail "approve 9-i exited $?"
grep -q '^reflex copy \. ~/on\.txt --from vps$' "$LOG" || fail "a named machine's copy did not go there"
[ -f "$HOME/on.txt" ] || fail "the file fetched from the named machine did not arrive"
# A file that is here, asked for from another machine's bus, goes to that
# machine: the session asking waits there, and a Mac copies to r.machine.
sh "$subject" approve n-w || fail "approve n-w exited $?"
grep -q '^reflex copy vps ~/here\.txt --from \.$' "$LOG" ||
  fail "a fetch from here went to the wrong machine:
$(grep '^reflex copy ' "$LOG" || true)"
[ -f "$HOME/machines/vps/here.txt" ] || fail "the file did not arrive on the machine that asked"
grep -q '"ok":1' "$HOME/.reflex/machines/vps/bus/in/n-w.json" || fail "the far fetch was not ok"

# A request whose session stopped waiting is not served: nothing runs, the
# Mac's one line goes back, and the card says so instead of "sent".
sh "$subject" approve o-x 2> "$d/o-x.err" && fail "a request nobody waits for was served"
grep -q 'the session stopped waiting for this' "$d/o-x.err" ||
  fail "approving it said nothing about the asker that had gone:
$(cat "$d/o-x.err")"
grep -q 'The session stopped waiting for this; nothing was run.' "$HOME/.reflex/bus/in/o-x.json" ||
  fail "the agent was not told its session stopped waiting:
$(cat "$HOME/.reflex/bus/in/o-x.json")"
[ ! -e "$REFLEX_DATA/bus-held/o-x.json" ] || fail "a request nobody waits for is still held"
[ "$(count '^reflex run-at .*echo never')" = 0 ] || fail "a command ran for a session that was gone"

# A long output: the answer goes on stdin (a body that long in argv is what
# execve refuses), and only its end travels, as a Mac tails it (Mesh.swift:278).
sh "$subject" approve q-q || fail "approve q-q exited $?"
grep -q 'END' "$HOME/.reflex/bus/in/q-q.json" || fail "the end of a long output was lost"
size=$(wc -c < "$HOME/.reflex/bus/in/q-q.json" | tr -d ' ')
[ "$size" -gt 100000 ] || fail "a long output did not arrive ($size bytes)"
[ "$size" -lt 202000 ] || fail "a long output was not capped ($size bytes)"
grep -q '"ok":1' "$HOME/.reflex/bus/in/q-q.json" || fail "the long run was not ok"
[ ! -e "$REFLEX_DATA/bus-held/q-q.json" ] || fail "the answered long run is still held"

# A move asked for on another machine: its pane is that machine's own id
# (reflexd here knows it as vps/t1), and the project, the files it named and
# its conversation are all read there, not here.
beat 3-c 4-d 5-e 6-f 7-g 8-h 9-i g-p i-r j-y n-w p-z q-q
sh "$subject" approve i-r || fail "approve i-r exited $?"
grep -q '^reflex sync far ~/w --from vps$' "$LOG" ||
  fail "a move did not read the project from where it was"
grep -q '^reflex bring far ~/notes\.txt --from vps$' "$LOG" ||
  fail "a move did not bring what the agent named from where it was"
grep -q '^reflex session far pi sess-1 ~/w --from vps$' "$LOG" ||
  fail "a move did not carry the conversation from where it was"
grep -q '"pane":"vps/t1"' "$LOG" ||
  fail "a move did not name the pane the way reflexd knows it"
grep -q '"cwd":"far:~/w"' "$LOG" || fail "the move was not resumed on the machine it went to"
[ ! -e "$REFLEX_DATA/bus-held/i-r.json" ] || fail "the moved request is still held"
# (Its conversation again after the close: the lines it wrote since.)
[ "$(count '^reflex session far pi sess-1 ~/w --from vps$')" = 2 ] ||
  fail "the conversation was not copied again after the close"
[ "$(count 'api/close')" = 1 ] || fail "a move closed the session more than once"

# A turn that started while the files went is waited out: nothing is closed
# mid-turn, and the request stays yours to approve (the Mac waits too,
# HerdrMove.swift:249).
printf '{"agents":[{"pane":"vps/t1","kind":"pi","cwd":"~/w","session":"sess-1","profile":"","status":"working"}]}\n' > "$HOME/state.json"
sh "$subject" approve p-z 2> "$d/p-z.err" && fail "a move was made mid-turn"
grep -q 'started working: move it once' "$d/p-z.err" || fail "a mid-turn move did not say why:
$(cat "$d/p-z.err")"
[ -f "$REFLEX_DATA/bus-held/p-z.json" ] || fail "a mid-turn move was dropped"
[ "$(count 'api/close')" = 1 ] || fail "a mid-turn move closed the session"
printf '{"agents":[{"pane":"vps/t1","kind":"pi","cwd":"~/w","session":"sess-1","profile":"","status":"idle"}]}\n' > "$HOME/state.json"
sh "$subject" approve p-z || fail "approve p-z exited $?"
grep -q '"cwd":"far:~/w"' "$LOG" || fail "a move after the turn did not go where it was sent"
[ ! -e "$REFLEX_DATA/bus-held/p-z.json" ] || fail "the moved request is still held"
[ "$(count 'api/close')" = 2 ] || fail "a move after the turn did not close the session"

# To here, from a session this machine moved to vps: it is copied in this
# direction too (HerdrMove.swift:225), and resumed in its own folder, with no
# "<machine>:" prefix.
sh "$subject" approve j-y || fail "approve j-y exited $?"
grep -q '^reflex sync \. ~/w --from vps$' "$LOG" || fail "a move back here did not copy the project from vps"
grep -q '^reflex session \. pi sess-1 ~/w --from vps$' "$LOG" ||
  fail "a move back here did not read the conversation from vps"
grep -q '"cwd":"~/w"' "$LOG" || fail "a move here was not resumed in its own folder"
grep -q '"cwd":"\.:~/w"' "$LOG" && fail "a move here was resumed with a machine prefix"
[ ! -e "$REFLEX_DATA/bus-held/j-y.json" ] || fail "a move here is still held"

# A machine reflexd does not list: the Mac's one line, at once, and nothing
# run here.
wait_for "$HOME/.reflex/bus/in/a-j.json" "a machine reflexd does not list was never answered"
[ "$(wc -l < "$HOME/.reflex/bus/in/a-j.json")" = 1 ] || fail "the unknown machine is not one line"
grep -q '"ok":0' "$HOME/.reflex/bus/in/a-j.json" || fail "the unknown machine is not ok:0"
grep -q 'No machine called nope here' "$HOME/.reflex/bus/in/a-j.json" ||
  fail "the unknown machine does not say so:
$(cat "$HOME/.reflex/bus/in/a-j.json")"
[ ! -e "$REFLEX_DATA/bus-held/a-j.json" ] || fail "an unknown machine was held for you"
[ "$(count '^reflex run-at .*echo three')" = 0 ] || fail "an unknown machine ran the command here"

# The permission log here: read-only, and --mine is the pane that asked.
wait_for "$HOME/.reflex/bus/in/b-k.json" "the permission log was never answered"
grep -q '^reflex gate log -n 5 --pane t9$' "$LOG" ||
  fail "--mine was not rewritten to the asking pane"
grep -q '"ok":1' "$HOME/.reflex/bus/in/b-k.json" || fail "the permission log answer"
[ ! -e "$REFLEX_DATA/bus-held/b-k.json" ] || fail "the permission log was held for you"
# The same asked from another machine: its own pane is that machine's, which
# reflexd here knows as vps/t1, so that is the log read.
wait_for "$HOME/.reflex/machines/vps/bus/in/k-s.json" "another machine's permission log was never answered"
grep -q '^reflex gate log -n 5 --pane vps/t1$' "$LOG" ||
  fail "--mine from another machine was not that machine's pane:
$(grep '^reflex gate ' "$LOG" || true)"
grep -q '"ok":1' "$HOME/.reflex/machines/vps/bus/in/k-s.json" || fail "the far permission log answer"
[ ! -e "$REFLEX_DATA/bus-held/k-s.json" ] || fail "the far permission log was held for you"
# With no pane, --mine is left as it is: this machine's own log, all of it.
wait_for "$HOME/.reflex/bus/in/l-t.json" "a --mine with no pane was never answered"
grep -q '^reflex gate log --mine$' "$LOG" ||
  fail "--mine with no pane was dropped"

# A lane: never --force from here, and the arguments it was asked for stay.
wait_for "$HOME/.reflex/bus/in/c-l.json" "the lane --force refusal was never answered"
grep -q '"ok":0' "$HOME/.reflex/bus/in/c-l.json" || fail "lane --force was not refused"
grep -q 'rm --force only from your desktop' "$HOME/.reflex/bus/in/c-l.json" ||
  fail "the lane --force refusal does not say why"
grep -q '^reflex lane .*--force' "$LOG" && fail "lane --force ran a lane anyway"
wait_for "$HOME/.reflex/bus/in/d-m.json" "a lane here was never answered"
grep -q '^reflex lane new --name x --from \.$' "$LOG" ||
  fail "a lane here did not keep this machine as where it comes from"
grep -q '"ok":1' "$HOME/.reflex/bus/in/d-m.json" || fail "the lane here was not ok"
# A lane asked for on another machine (a box with no instabox login of its
# own) is made from that machine, where its repository is.
wait_for "$HOME/.reflex/machines/vps/bus/in/h-q.json" "a lane from another machine was never answered"
grep -q '^reflex lane new --name x --from vps$' "$LOG" ||
  fail "a lane was not made from the machine that asked for it"
grep -q '"ok":1' "$HOME/.reflex/machines/vps/bus/in/h-q.json" || fail "the far lane was not ok"

# A post from another machine: its text and its flags reach `reflex post`.
if [ -n "${REFLEX_FEED_SOCKET:-}" ] && [ -S "$REFLEX_FEED_SOCKET" ]; then
  wait_for "$HOME/.reflex/bus/in/e-n.json" "a post from another machine was never answered"
  grep -q '^reflex post a post from vps --pane t1$' "$LOG" ||
    fail "a post's own arguments did not reach reflex post"
  grep -q '"ok":1' "$HOME/.reflex/bus/in/e-n.json" || fail "the post was not ok"
  # A post from another machine names its author pane, as reflexd knows it,
  # and the machine it asked from.
  wait_for "$HOME/.reflex/machines/vps/bus/in/m-u.json" "a post from another machine was never answered"
  grep -q '^reflex post hi from vps --pane vps/t1 --machine vps$' "$LOG" ||
    fail "a post from another machine did not name its author and machine:
$(grep '^reflex post ' "$LOG" || true)"
  grep -q '"ok":1' "$HOME/.reflex/machines/vps/bus/in/m-u.json" || fail "the far post was not ok"
else
  echo "skip: the feed op (no python3)"
fi

# Not Now: the agent is told, in one line, and the request goes.
sh "$subject" decline 6-f || fail "decline 6-f exited $?"
grep -q "The user didn't send it." "$HOME/.reflex/bus/in/6-f.json" || fail "the decline answer"
[ ! -e "$REFLEX_DATA/bus-held/6-f.json" ] || fail "a declined request is still held"

# A request is one Reflex's only once it is claimed: a second claim takes
# nothing, so two listeners never answer one request.
reflex bus claim . 1-a 2> /dev/null && fail "a request was claimable twice"

# ---------------------------------------------------------------------------
# What agents elsewhere may do (Mesh-1.2). A Mac serves a request at once when
# Settings allows it, before it asks anyone (Mesh.swift:209-240): runApproval
# "always", or "macs" for a machine hc lists that is not short-lived and that
# Reflex did not make; fileApproval "always", or "made" for a machine Reflex
# made (boat/machines, not boat/shared). Everything else is held for you, as
# above. On this side the file is $REFLEX_DATA/settings.json, which reflexd
# writes through the allowlisted POST /api/settings (ADR 0004), and reflex-bus
# reads it on each request, so a change needs no restart.
kill "$pid" 2> /dev/null || true
wait "$pid" 2> /dev/null || true
pid=
sleep 1
mkdir -p "$HOME/.reflex/machines/far/bus/out" "$HOME/.reflex/machines/far/bus/in" \
  "$HOME/.reflex/machines/far/bus/alive" "$HOME/.reflex/machines/task-box/bus/out" \
  "$HOME/.reflex/machines/task-box/bus/in" "$HOME/.reflex/machines/task-box/bus/alive"
printf '{"fileApproval":"made","runApproval":"macs"}\n' > "$REFLEX_DATA/settings.json"
printf 'sent\n' > "$HOME/sent.txt"

# Every asker's heartbeat, on the bus it asks from.
beat_all() {
  for m in . vps far task-box; do
    case $m in
      .) a=$HOME/.reflex/bus/alive ;;
      *) a=$HOME/.reflex/machines/$m/bus/alive ;;
    esac
    for id in "$@"; do
      : > "$a/$id"
    done
  done
}

# A request written into place: a listener's pass never reads half of one.
drop() { # drop BUSDIR ID  (the request on stdin)
  cat > "$1/out/$2.json.tmp" && mv "$1/out/$2.json.tmp" "$1/out/$2.json"
}

# The same beside a listener that is already running: once the request is
# there, .printed goes, so the next pass prints it.
bus_req() { # bus_req BUSDIR ID  (the request on stdin)
  drop "$1" "$2"
  rm -f "$1/.printed"
}

# s1: a run from vps, which hc lists and does not call short-lived, allowed by
# "macs". s2: far, a box Reflex made (temporary), held. s3: task-box, another
# tool's short-lived box, held. s4: this machine's own bus, always held. s5: a
# fetch from far, allowed by "made". s6: an ls from vps, held. s7: an ls asked on
# this machine's bus, held. s8: an allowed run whose asker has no heartbeat.
beat_all s1 s2 s3 s4 s5 s6 s7
printf '{"op":"run","id":"s1","pane":"t1","command":"echo allowed","dir":"~","origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  drop "$HOME/.reflex/machines/vps/bus" s1
printf '{"op":"run","id":"s2","pane":"t1","command":"echo held","dir":"~","origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  drop "$HOME/.reflex/machines/far/bus" s2
printf '{"op":"run","id":"s3","pane":"t1","command":"echo held","dir":"~","origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  drop "$HOME/.reflex/machines/task-box/bus" s3
printf '{"op":"run","id":"s4","pane":"t1","command":"echo held","dir":"~","origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  drop "$HOME/.reflex/bus" s4
printf '{"op":"fetch","id":"s5","pane":"t1","paths":["~/sent.txt"],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  drop "$HOME/.reflex/machines/far/bus" s5
printf '{"op":"ls","id":"s6","pane":"t1","paths":["~"],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  drop "$HOME/.reflex/machines/vps/bus" s6
printf '{"op":"ls","id":"s7","pane":"t1","paths":["~"],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  drop "$HOME/.reflex/bus" s7
printf '{"op":"run","id":"s8","pane":"t1","command":"echo ghost","dir":"~","origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  drop "$HOME/.reflex/machines/vps/bus" s8
rm -f "$HOME/.reflex/bus/.printed" "$HOME/.reflex/machines/vps/bus/.printed" \
  "$HOME/.reflex/machines/far/bus/.printed" "$HOME/.reflex/machines/task-box/bus/.printed"
sh "$subject" >> "$d/helper.log" 2>&1 < /dev/null &
pid=$!

wait_for "$HOME/.reflex/machines/vps/bus/in/s1.json" "a run from a machine hc lists as yours was never served"
grep -q '"ok":1' "$HOME/.reflex/machines/vps/bus/in/s1.json" || fail "an allowed run was not ok"
grep -q '"code":0' "$HOME/.reflex/machines/vps/bus/in/s1.json" || fail "an allowed run did not return its exit code"
grep -q '^reflex run-at --from \. --cwd ~ --timeout 120 -- echo allowed$' "$LOG" ||
  fail "an allowed run was not run here:
$(grep '^reflex run-at' "$LOG" || true)"
grep -q '^hc machine ls --json$' "$LOG" || fail "runApproval macs did not ask hc which machines are yours"
[ ! -e "$REFLEX_DATA/bus-held/s1.json" ] || fail "an allowed run was held for you"

wait_for "$REFLEX_DATA/bus-held/s2.json" "a run on a box Reflex made was not held"
wait_for "$REFLEX_DATA/bus-held/s3.json" "a run on another tool's short-lived box was not held"
wait_for "$REFLEX_DATA/bus-held/s4.json" "a run on this machine's own bus was not held"
wait_for "$REFLEX_DATA/bus-held/s6.json" "an ls from a machine Reflex did not make was not held"
wait_for "$REFLEX_DATA/bus-held/s7.json" "an ls asked on this machine's bus was not held"
for id in s2 s3 s4 s6 s7; do
  [ ! -e "$HOME/.reflex/machines/vps/bus/in/$id.json" ] || fail "$id was answered although Settings does not allow it"
  [ ! -e "$HOME/.reflex/machines/far/bus/in/$id.json" ] || fail "$id was answered although Settings does not allow it"
done
[ ! -e "$HOME/.reflex/bus/in/s4.json" ] || fail "a run from this machine's own bus was answered"
[ ! -e "$HOME/.reflex/bus/in/s7.json" ] || fail "an ls asked on this machine's own bus was answered"
[ ! -e "$HOME/.reflex/machines/task-box/bus/in/s3.json" ] || fail "a run on another tool's sandbox was answered"
[ ! -e "$HOME/.reflex/machines/far/bus/in/s2.json" ] || fail "a run on a box Reflex made was answered"

wait_for "$HOME/.reflex/machines/far/bus/in/s5.json" "a fetch from a box Reflex made was never served"
grep -q '^reflex copy far ~/sent\.txt --from \.$' "$LOG" ||
  fail "an allowed fetch did not copy to the machine that asked:
$(grep '^reflex copy ' "$LOG" || true)"
[ -f "$HOME/machines/far/sent.txt" ] || fail "an allowed fetch did not arrive"
[ ! -e "$REFLEX_DATA/bus-held/s5.json" ] || fail "an allowed fetch was held for you"

# A run whose session has gone is nobody's: the Mac's words, and nothing run.
wait_for "$HOME/.reflex/machines/vps/bus/in/s8.json" "an allowed run nobody waits for was never answered"
grep -q 'The session stopped waiting for this; nothing was run\.' "$HOME/.reflex/machines/vps/bus/in/s8.json" ||
  fail "an allowed run for a session that had gone did not say so:
$(cat "$HOME/.reflex/machines/vps/bus/in/s8.json")"
[ "$(count 'echo ghost')" = 0 ] || fail "a command ran for a session that had gone"
[ ! -e "$REFLEX_DATA/bus-held/s8.json" ] || fail "a run whose asker had gone was still held"

# Always allow: every op is served, including this machine's own bus.
beat_all t1 t2
printf '{"runApproval":"always","fileApproval":"always"}\n' > "$REFLEX_DATA/settings.json"
printf '{"op":"run","id":"t1","pane":"t1","command":"echo aye","dir":"~","origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  bus_req "$HOME/.reflex/machines/far/bus" t1
printf '{"op":"ls","id":"t2","pane":"t1","paths":["~"],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  bus_req "$HOME/.reflex/bus" t2
wait_for "$HOME/.reflex/machines/far/bus/in/t1.json" "runApproval always did not serve a run on a box Reflex made"
grep -q '^reflex run-at --from \. --cwd ~ --timeout 120 -- echo aye$' "$LOG" ||
  fail "an always-allowed run was not run here"
[ ! -e "$REFLEX_DATA/bus-held/t1.json" ] || fail "an always-allowed run was held for you"
wait_for "$HOME/.reflex/bus/in/t2.json" "fileApproval always did not serve an ls on this machine's bus"
grep -q '^reflex list ~ --from \.$' "$LOG" || fail "an always-allowed ls was not listed here"
[ ! -e "$REFLEX_DATA/bus-held/t2.json" ] || fail "an always-allowed ls was held for you"

# Two allowed fetches that fail at once each get their own error text: they run
# in background subshells of one process, so a file named for its pid is shared.
beat_all u1 u2
printf '{"op":"fetch","id":"u1","pane":"t1","paths":["~/slowfail.txt"],"origin":"vps","at":%s,"until":%s}\n' "$now" "$ends" |
  drop "$HOME/.reflex/machines/far/bus" u1
printf '{"op":"fetch","id":"u2","pane":"t1","paths":["~/quickfail.txt"],"origin":"vps","at":%s,"until":%s}\n' "$now" "$ends" |
  drop "$HOME/.reflex/machines/far/bus" u2
rm -f "$HOME/.reflex/machines/far/bus/.printed"
wait_for "$HOME/.reflex/machines/far/bus/in/u1.json" "a fetch that failed slowly was never answered"
wait_for "$HOME/.reflex/machines/far/bus/in/u2.json" "a fetch that failed quickly was never answered"
grep -q "slow-error" "$HOME/.reflex/machines/far/bus/in/u1.json" ||
  fail "a fetch lost its own error text to another's: $(cat "$HOME/.reflex/machines/far/bus/in/u1.json")"
grep -q "quick-error" "$HOME/.reflex/machines/far/bus/in/u2.json" ||
  fail "a fetch did not say its own error: $(cat "$HOME/.reflex/machines/far/bus/in/u2.json")"
[ -z "$(find "$REFLEX_DATA" -maxdepth 1 -name 'copy.*')" ] || fail "a fetch left its error file behind"

# A value from the other picker ("made" for runApproval), or one neither names
# ("yes" for fileApproval), is no answer: both stay held.
beat_all t3 t4
printf '{"runApproval":"made","fileApproval":"yes"}\n' > "$REFLEX_DATA/settings.json"
printf '{"op":"run","id":"t3","pane":"t1","command":"echo notforrun","dir":"~","origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  bus_req "$HOME/.reflex/machines/vps/bus" t3
printf '{"op":"ls","id":"t4","pane":"t1","paths":["~"],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  bus_req "$HOME/.reflex/machines/vps/bus" t4
wait_for "$REFLEX_DATA/bus-held/t3.json" "runApproval made, a file picker's value, let a run through"
wait_for "$REFLEX_DATA/bus-held/t4.json" "fileApproval yes let an ls through"
[ ! -e "$HOME/.reflex/machines/vps/bus/in/t3.json" ] || fail "a run was served on a value runApproval does not name"
[ ! -e "$HOME/.reflex/machines/vps/bus/in/t4.json" ] || fail "an ls was served on a value fileApproval does not name"

# hc not answering is not a yes: the request is asked (fail closed).
beat_all t5
printf '{"runApproval":"macs","fileApproval":"ask"}\n' > "$REFLEX_DATA/settings.json"
: > "$HOME/.hc-fail"
printf '{"op":"run","id":"t5","pane":"t1","command":"echo unchecked","dir":"~","origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  bus_req "$HOME/.reflex/machines/vps/bus" t5
wait_for "$REFLEX_DATA/bus-held/t5.json" "a run was served while hc could not answer"
[ ! -e "$HOME/.reflex/machines/vps/bus/in/t5.json" ] || fail "a run was served while hc could not answer"
[ "$(count 'echo unchecked')" = 0 ] || fail "a run was served while hc could not answer"
rm -f "$HOME/.hc-fail"

# moveApproval: "ask" holds in bus-held/, "made" auto-approves sandboxes Reflex
# made (boat/machines/<to>) and holds others, and "always" auto-approves all.
printf '{"moveApproval":"made"}\n' > "$REFLEX_DATA/settings.json"
printf '{"agents":[{"pane":"vps/t1","kind":"pi","cwd":"~/w","session":"sess-1","profile":"","status":"idle"}]}\n' > "$HOME/state.json"
printf '{"op":"move","id":"m1","pane":"t1","to":"far","paths":[],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  bus_req "$HOME/.reflex/machines/vps/bus" m1
wait_for "$HOME/.reflex/machines/vps/bus/in/m1.json" "moveApproval made did not auto-approve move to far"
[ ! -e "$REFLEX_DATA/bus-held/m1.json" ] || fail "auto-approved move to far was held"

printf '{"op":"move","id":"m2","pane":"t1","to":"vps","paths":[],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  bus_req "$HOME/.reflex/machines/vps/bus" m2
wait_for "$REFLEX_DATA/bus-held/m2.json" "moveApproval made did not hold move to non-made machine vps"
wait_for "$HOME/.reflex/machines/vps/bus/in/m2.json" "held move m2 did not get initial reply"
rm -f "$HOME/.reflex/machines/vps/bus/in/m2.json"
sh "$subject" decline m2 || fail "decline m2 exited $?"
[ ! -e "$REFLEX_DATA/bus-held/m2.json" ] || fail "declined move m2 stayed held"
[ ! -e "$HOME/.reflex/machines/vps/bus/in/m2.json" ] || fail "decline on held move sent a second reply"

mkdir -p "$REFLEX_DATA/boat/shared"
: > "$REFLEX_DATA/boat/shared/task-box"
printf '{"agents":[{"pane":"vps/t1","kind":"pi","cwd":"~/w","session":"sess-1","profile":"","status":"working"}]}\n' > "$HOME/state.json"
# Shared-machine destination auto-approves under moveApproval=made; when pane stays working
# it replies once and posts an inbox note instead of double-replying.
printf '{"op":"move","id":"m4","pane":"t1","to":"task-box","paths":[],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  bus_req "$HOME/.reflex/machines/vps/bus" m4
wait_for "$HOME/.reflex/machines/vps/bus/in/m4.json" "moveApproval made did not auto-approve shared machine task-box"
[ ! -e "$REFLEX_DATA/bus-held/m4.json" ] || fail "moveApproval made held shared machine m4"
grep -q 'Reflex has it' "$HOME/.reflex/machines/vps/bus/in/m4.json" || fail "m4 did not reply Reflex has it"

printf '{"moveApproval":"always"}\n' > "$REFLEX_DATA/settings.json"
printf '{"agents":[{"pane":"vps/t1","kind":"pi","cwd":"~/w","session":"sess-1","profile":"","status":"idle"}]}\n' > "$HOME/state.json"
printf '{"op":"move","id":"m3","pane":"t1","to":"vps","paths":[],"origin":".","at":%s,"until":%s}\n' "$now" "$ends" |
  bus_req "$HOME/.reflex/machines/vps/bus" m3
wait_for "$HOME/.reflex/machines/vps/bus/in/m3.json" "moveApproval always did not auto-approve move to vps"
[ ! -e "$REFLEX_DATA/bus-held/m3.json" ] || fail "moveApproval always held m3"
sleep 0.3
grep -q 'Reflex has it' "$HOME/.reflex/machines/vps/bus/in/m3.json" || fail "m3 overwrote Reflex has it with a second reply: $(cat "$HOME/.reflex/machines/vps/bus/in/m3.json")"

# The token: to curl on stdin, never in argv, a URL, the reply or the log.
grep '^curl' "$LOG" | cut -d'|' -f1 | grep -q sekrit && fail "the token was in curl's argv"
grep '^curl' "$LOG" | grep -qE 'https?://[^ ]*sekrit' && fail "the token was in a URL"
grep -q 'X-Reflex-Token: sekrit' "$LOG" || fail "the token did not go to curl on stdin"
grep -q sekrit "$d/helper.log" && fail "the helper printed the token"
grep -q sekrit "$HOME/.reflex/bus/in/"*.json 2> /dev/null && fail "a reply holds the token"

echo "ok: bus"
