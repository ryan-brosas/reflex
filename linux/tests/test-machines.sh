#!/bin/sh
# Test linux/bin/reflex-machines.sh with fake hc, herdr, ssh and curl:
# - reaches connected hc machines via `hc exec` AND enabled herdr-only machines
#   via ssh, deduplicating overlapping machines like reflex-machines-ui;
# - runs scripts/reflex-remote.sh with __KNOWN__ lines, decodes F/S/A rows into
#   $REFLEX_DATA/machines/<m>.sessions with <m>:<path> cwd, percent-decodes
#   file:// URIs, marks active claude agents `elsewhere`, and omits `background`;
# - throttles scripts/reflex-scan.sh folder scans to >= 900s via .folders.at;
# - preserves existing sessions on failure and prunes .sessions only when absent
#   from both hc and herdr;
# - passes $HOME-relative roots, HC_SESSION, and REFLEX_CORE_SOCKET cleanly.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-machines.sh

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home"
mkdir -p "$d/bin" "$d/data" "$HOME" "$d/box/.claude/projects/proj" "$d/box/VCS/proj"
export REFLEX_DATA="$d/data" LOG="$d/log"
export PATH="$d/bin:$PATH"
: > "$LOG"
export REFLEX_SCAN="$PWD/scripts/reflex-scan.sh"
export REFLEX_REMOTE_SCRIPT="$PWD/scripts/reflex-remote.sh"
git -C "$d/box/VCS/proj" init -q
git -C "$d/box/VCS/proj" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
printf '{"type":"user","cwd":"%s/VCS/proj","message":{"role":"user","content":"Box task"}}\n' "$d/box" \
  > "$d/box/.claude/projects/proj/box1.jsonl"
printf '# settings\nREFLEX_TOKEN=tok123\nREFLEX_PORT=47999\nREFLEX_ROOTS=%s\n' "$HOME/VCS" > "$d/data/reflexd.env"
printf 'vps:/home/u/app\nvps:/home/u/app\n/mnt/local/app\n' > "$d/data/usage.tsv"

# Sample Claude JSONL payload for stubbed F rows on vps
printf '{"type":"user","cwd":"/home/u/app","message":{"role":"user","content":"Remote title"}}\n' > "$d/vps1.jsonl"
printf '{"type":"user","cwd":"/home/u/bg","message":{"role":"user","content":"BG title"}}\n' > "$d/vps_bg.jsonl"
vps1_b64=$(base64 < "$d/vps1.jsonl" | tr -d '\n')
vpsbg_b64=$(base64 < "$d/vps_bg.jsonl" | tr -d '\n')

cat > "$d/bin/hc" <<EOF
#!/bin/sh
echo "hc \$*" >> "\$LOG"
env | grep -q '^REFLEX_TOKEN=' && echo "hc saw token" >> "\$LOG"
printf 'hc env session=%s term=%s sock=%s\n' "\${HC_SESSION:-<none>}" "\${HC_TERMINAL_ID-<unset>}" "\${HC_SOCKET-<unset>}" >> "\$LOG"
case "\$1 \$2" in
  "machine ls")
    [ -n "\${STUB_HC_DOWN:-}" ] && exit 1
    echo '{"machines":[{"name":"vps","target":"me@vps","state":"connected"},{"name":"box","target":"me@box","state":"connected"},{"name":"old","target":"me@old","state":"disconnected"}]}'
    ;;
  "exec --on")
    if [ "\$3" = box ]; then shift 6; HOME="$d/box" exec "\$@"; fi
    body=\$(cat)
    case "\$body" in
      *__KNOWN__*)
        printf 'known=%s\n' "\$(printf '%s\n' "\$body" | sed -n '/^__KNOWN__\$/,\$p' | sed 1d | tr '\n' ';')" >> "\$LOG"
        [ -n "\${STUB_SESS_FAIL:-}" ] && exit 3
        if printf '%s\n' "\$body" | grep -q '1000	/home/u/vps1.jsonl'; then
          printf 'F\tclaude\t1000\t/home/u/vps1.jsonl\t\t\n'
        else
          printf 'F\tclaude\t1000\t/home/u/vps1.jsonl\t%s\t\n' "$vps1_b64"
        fi
        printf 'F\tclaude\t1001\t/home/u/vps_bg.jsonl\t%s\t\n' "$vpsbg_b64"
        printf 'S\tagy\tag1\t1002\tfile:///home/u/my%%20app\tAgy title\t\twork\n'
        printf 'S\tpi\tvv2\t1003\t/home/u/two\tOpen elsewhere\t\ttom\n'
        printf 'A\t[{"sessionId":"vv2","pid":42},{"sessionId":"vps_bg","kind":"background","state":"running"}]\n'
        exit 0
        ;;
    esac
    [ -n "\${STUB_FAIL:-}" ] && exit 3
    printf '/home/u/app\tapp\t2\tmain\t0\tAn app\tfix\n'
    printf '/home/u/lib\tlib\t9\tmain\t0\t\t\n'
    printf 'relative/x\tx\t1\tmain\t0\t\t\n'
    printf 'short line\n'
    ;;
esac
EOF

cat > "$d/bin/herdr" <<'EOF'
#!/bin/sh
echo "herdr $*" >> "$LOG"
[ -n "${STUB_HERDR_DOWN:-}" ] && exit 1
[ -n "${STUB_WITH_HERDR:-}" ] || exit 1
case "$1 $2 $3" in
  "machine list --json")
    echo '{"machines":[{"id":"vps-id","label":"vps","target":"me@vps","session":"main","enabled":true},{"id":"sshbox-id","label":"sshbox","target":"dev@sshbox","session":"main","enabled":true},{"id":"off-id","label":"disabledbox","target":"dev@disabled","session":"main","enabled":false},{"id":"kept-id","label":"herdrkept","target":"dev@kept","session":"main","enabled":false}]}'
    ;;
  *) exit 1 ;;
esac
EOF

cat > "$d/bin/ssh" <<EOF
#!/bin/sh
echo "ssh \$*" >> "\$LOG"
body=\$(cat)
case "\$body" in
  *__KNOWN__*)
    printf 'S\topencode\toc1\t2000\t/srv/sshbox\tSSH session\t\t\n'
    exit 0
    ;;
esac
printf '/srv/sshbox\tsshbox\t1\tmain\t0\t\t\n'
EOF

cat > "$d/bin/curl" <<'EOF'
#!/bin/sh
echo "curl $* | $(cat)" >> "$LOG"
EOF
chmod +x "$d/bin/hc" "$d/bin/herdr" "$d/bin/ssh" "$d/bin/curl"

fail() { echo "FAIL: $1"; echo "--- log"; cat "$LOG"; exit 1; }
count() { grep -c "$1" "$LOG" || true; }
folders=$d/data/machines/vps.folders

# 1. Connected hc machines are scanned, folders written with <machine>:<path> & usage.tsv counts,
# and reflex-remote.sh F/S/A rows produce vps.sessions (percent-decoded file://, elsewhere, no bg)
# plus real box.sessions and box.folders.
"$subject" || fail "first run exited $?"
want=$(printf 'vps:/home/u/app\tapp\t2\tmain\t2\tAn app\tfix\nvps:/home/u/lib\tlib\t9\tmain\t0\t\t')
[ "$(cat "$folders")" = "$want" ] || fail "vps.folders was:
$(cat "$folders")"
[ ! -e "$d/data/machines/old.folders" ] || fail "scanned a disconnected machine"
[ "$(count 'hc exec --on vps')" = 2 ] || fail "expected reflex-remote + scan on vps"
[ "$(count 'hc exec --on old')" = 0 ] || fail "scanned old"
[ "$(cut -f1 "$d/data/machines/box.folders")" = "box:$d/box/VCS/proj" ] || fail "box.folders (real scan) was:
$(cat "$d/data/machines/box.folders")"
grep -q '^claude	box1	box:'"$d/box"'/VCS/proj	Box task' "$d/data/machines/box.sessions" ||
  fail "real reflex-remote.sh on box failed: $(cat "$d/data/machines/box.sessions" 2>/dev/null)"

sess=$d/data/machines/vps.sessions
[ -f "$sess" ] || fail "vps.sessions was not written"
grep -q '^claude	vps1	vps:/home/u/app	Remote title	Remote title	.*	past	$' "$sess" || fail "missing F row in vps.sessions: $(cat "$sess")"
grep -q '^agy	ag1	vps:/home/u/my app	Agy title		.*	past	work$' "$sess" || fail "missing decoded S URI/profile in vps.sessions: $(cat "$sess")"
grep -q '^pi	vv2	vps:/home/u/two	Open elsewhere		.*	elsewhere	tom$' "$sess" || fail "vv2 not marked elsewhere: $(cat "$sess")"
! grep -q 'vps_bg' "$sess" || fail "background claude agent leaked into vps.sessions: $(cat "$sess")"

# 2. reflexd is told once with token on stdin (never argv or hc env).
[ "$(count '^curl')" = 1 ] || fail "expected one reindex call"
grep -q 'http://127.0.0.1:47999/api/reindex' "$LOG" || fail "wrong reindex url"
grep -q '"machines":true' "$LOG" || fail "reindex body"
grep -q 'X-Reflex-Token: tok123' "$LOG" || fail "token header"
grep '^curl' "$LOG" | cut -d'|' -f1 | grep -q tok123 && fail "token in curl argv"
[ "$(count 'hc saw token')" = 0 ] || fail "hc got the token in its environment"

# 3. Within 900s TTL, second run skips folder scan (only runs reflex-remote.sh with __KNOWN__!)
: > "$LOG"
"$subject" || fail "second run exited $?"
[ "$(count 'hc exec --on vps')" = 1 ] || fail "expected folder scan to be throttled (< 900s), got: $(count 'hc exec --on vps')"
grep -q 'known=.*1000	/home/u/vps1.jsonl' "$LOG" || fail "__KNOWN__ did not send cached mtime/path: $(cat "$LOG")"
[ "$(count '^curl')" = 0 ] || fail "reindexed when folder scan throttled"

# 4. Failed folder scan (when TTL=0 forces scan) keeps last folders & exits nonzero.
if REFLEX_SCAN_TTL=0 STUB_FAIL=1 "$subject" 2>/dev/null; then fail "failed scan exited 0"; fi
[ "$(cat "$folders")" = "$want" ] || fail "failed scan changed vps.folders"

# 5. Both hc and herdr down exits nonzero; failed sessions keeps last vps.sessions.
if REFLEX_SCAN_TTL=0 STUB_HC_DOWN=1 STUB_HERDR_DOWN=1 "$subject" 2>/dev/null; then fail "both down exited 0"; fi
[ "$(cat "$folders")" = "$want" ] || fail "hc down changed vps.folders"

if ! STUB_SESS_FAIL=1 "$subject" 2> "$d/err"; then fail "a failed sessions read exited nonzero"; fi
grep -q '^claude	vps1	vps:/home/u/app' "$sess" || fail "failed sessions read wiped vps.sessions"
grep -qx "reflex-machines: vps: sessions failed, keeping its last list" "$d/err" || fail "missing sessions fail warning"

# 6. herdr deduplication + ssh fallback + pruning across both hc and herdr.
printf 'claude\tzz1\t/home/u/old\tOld\t\t9\tpast\t\n' > "$d/data/machines/old.sessions"
printf 'claude\tzz2\t/home/u/kept\tKept\t\t9\tpast\t\n' > "$d/data/machines/herdrkept.sessions"
printf 'claude\tzz3\t/home/u/gone\tGone\t\t9\tpast\t\n' > "$d/data/machines/gone.sessions"
: > "$LOG"
STUB_WITH_HERDR=1 "$subject" || fail "herdr+hc run exited $?"
# vps is in BOTH hc (connected) and herdr: must NOT be scanned over ssh!
! grep -q 'ssh .*me@vps' "$LOG" || fail "vps was scanned twice (ssh after hc): $(cat "$LOG")"
grep -q "ssh -o BatchMode=yes -o ConnectTimeout=15 -o Compression=yes -- dev@sshbox sh -c '.*" "$LOG" ||
  fail "herdr-only machine did not pass -- and single-quoted sh -c over ssh: $(cat "$LOG")"
! grep -q 'disabled' "$LOG" || fail "disabled herdr machine was reached"
grep -q '^opencode	oc1	sshbox:/srv/sshbox	SSH session' "$d/data/machines/sshbox.sessions" ||
  fail "sshbox.sessions missing ssh output"
[ "$(cut -f1 "$d/data/machines/sshbox.folders")" = "sshbox:/srv/sshbox" ] || fail "sshbox.folders missing"
[ -f "$d/data/machines/old.sessions" ] || fail "hc-known machine lost its sessions while asleep"
[ -f "$d/data/machines/herdrkept.sessions" ] || fail "herdr-known machine lost its sessions"
[ ! -e "$d/data/machines/gone.sessions" ] || fail "machine absent from both hc and herdr kept its sessions"

# 7. Fresh install & REFLEX_ROOTS forwarding (REFLEX_SCAN_TTL=0 ensures each test triggers scan).
mkdir -p "$d/fresh"
cp "$d/data/reflexd.env" "$d/fresh/"
REFLEX_DATA="$d/fresh" "$subject" || fail "fresh run exited $?"
[ "$(cut -f1 "$d/fresh/machines/box.folders")" = "box:$d/box/VCS/proj" ] || fail "fresh install wrote no folders"

mkdir -p "$d/roots"
printf 'REFLEX_TOKEN=tok123\nREFLEX_ROOTS=%s\n' "$HOME/VCS:$HOME/projects:/mnt/work:$HOME" > "$d/roots/reflexd.env"
: > "$LOG"
REFLEX_SCAN_TTL=0 REFLEX_DATA="$d/roots" "$subject" || fail "roots run exited $?"
grep -qF "REFLEX_ROOTS=\"\$HOME/VCS:\$HOME/projects:\$HOME\"" "$LOG" || fail "roots not rewritten as \$HOME-relative"

printf 'REFLEX_TOKEN=tok123\nREFLEX_ROOTS=%s\n' "$HOME/VCS:$HOME/my work" > "$d/roots/reflexd.env"
: > "$LOG"
if ! REFLEX_SCAN_TTL=0 REFLEX_DATA="$d/roots" "$subject" 2> "$d/err"; then fail "unsupported root run exited nonzero"; fi
grep -qF "REFLEX_ROOTS=\"\$HOME/VCS\"" "$LOG" || fail "unsupported root not dropped"
grep -qxF "reflex-machines: $HOME/my work: not passed to other machines (unsupported character)" "$d/err" ||
  fail "unsupported root not reported"

printf 'REFLEX_TOKEN=tok123\nREFLEX_ROOTS=auto\n' > "$d/roots/reflexd.env"
: > "$LOG"
REFLEX_SCAN_TTL=0 REFLEX_DATA="$d/roots" "$subject" || fail "auto run exited $?"
grep -qF "REFLEX_ROOTS=\"\$HOME\"" "$LOG" || fail "auto not passed as \$HOME"

printf 'REFLEX_TOKEN=tok123\n' > "$d/roots/reflexd.env"
: > "$LOG"
REFLEX_SCAN_TTL=0 REFLEX_DATA="$d/roots" "$subject" || fail "unset roots run exited $?"
grep -qF "REFLEX_ROOTS=\"\$HOME\"" "$LOG" || fail "unset roots not passed as \$HOME"

printf 'REFLEX_TOKEN=tok123\nREFLEX_ROOTS=/mnt/work\n' > "$d/roots/reflexd.env"
: > "$LOG"
REFLEX_SCAN_TTL=0 REFLEX_DATA="$d/roots" "$subject" || fail "outside-home run exited $?"
grep -qF "REFLEX_ROOTS=\"\$HOME/VCS\"" "$LOG" || fail "outside-home roots not narrowed to \$HOME/VCS"

printf 'REFLEX_TOKEN=tok123\nHC_SESSION=work\nREFLEX_CORE_SOCKET=%s/core.sock\nREFLEX_ROOTS=%s\n' "$d" "$HOME/VCS" > "$d/roots/reflexd.env"
: > "$LOG"
REFLEX_SCAN_TTL=0 REFLEX_DATA="$d/roots" "$subject" || fail "core run exited $?"
grep -qx "hc env session=work term=<unset> sock=$d/core.sock" "$LOG" || fail "hc did not get reflexd's core"

echo "ok: reflex-machines"
