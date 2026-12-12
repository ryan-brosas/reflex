#!/bin/sh
# Test linux/bin/reflex-machines.sh with a fake hc and curl: which machines it
# scans, the folder file it writes, when it tells reflexd, that a failed scan
# keeps the last good list, and that the far scan gets this box's roots under
# that machine's home. Machine "box" runs the real reflex-scan.sh here, under a
# throwaway home holding one git repository.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-machines.sh

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
# A throwaway home, so the roots this box passes on can be under it.
export HOME="$d/home"
mkdir -p "$d/bin" "$d/data" "$HOME" "$d/box/VCS/proj"
export REFLEX_DATA="$d/data" LOG="$d/log"
export PATH="$d/bin:$PATH"
: > "$LOG"
export REFLEX_SCAN="$PWD/scripts/reflex-scan.sh"
git -C "$d/box/VCS/proj" init -q
git -C "$d/box/VCS/proj" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
printf '# settings\nREFLEX_TOKEN=tok123\nREFLEX_PORT=47999\nREFLEX_ROOTS=%s\n' "$HOME/VCS" > "$d/data/reflexd.env"
printf 'vps:/home/u/app\nvps:/home/u/app\n/mnt/local/app\n' > "$d/data/usage.tsv"

TAB=$(printf '\t')
cat > "$d/bin/hc" <<EOF
#!/bin/sh
echo "hc \$*" >> "\$LOG"
env | grep -q '^REFLEX_TOKEN=' && echo "hc saw token" >> "\$LOG"
printf 'hc env session=%s term=%s sock=%s\n' "\${HC_SESSION:-<none>}" "\${HC_TERMINAL_ID-<unset>}" "\${HC_SOCKET-<unset>}" >> "\$LOG"
case "\$1 \$2" in
  "machine ls") [ -n "\${STUB_HC_DOWN:-}" ] && exit 1; echo '{"machines":[{"name":"vps","state":"connected"},{"name":"box","state":"connected"},{"name":"old","state":"disconnected"}]}' ;;
  "exec --on")
    if [ "\$3" = box ]; then shift 6; HOME="$d/box" exec "\$@"; fi
    cat > /dev/null
    [ -n "\${STUB_FAIL:-}" ] && exit 3
    printf '/home/u/app${TAB}app${TAB}2${TAB}main${TAB}0${TAB}An app${TAB}fix\n'
    printf '/home/u/lib${TAB}lib${TAB}9${TAB}main${TAB}0${TAB}${TAB}\n'
    printf 'relative/x${TAB}x${TAB}1${TAB}main${TAB}0${TAB}${TAB}\n'
    printf 'short line\n' ;;
esac
EOF
cat > "$d/bin/curl" <<'EOF'
#!/bin/sh
echo "curl $* | $(cat)" >> "$LOG"
EOF
chmod +x "$d/bin/hc" "$d/bin/curl"

fail() { echo "FAIL: $1"; echo "--- log"; cat "$LOG"; exit 1; }
count() { grep -c "$1" "$LOG" || true; }
folders=$d/data/machines/vps.folders

# A connected machine is scanned and written as <machine>:<path>, with its
# uses counted from usage.tsv; other lines are dropped.
"$subject" || fail "first run exited $?"
want=$(printf 'vps:/home/u/app\tapp\t2\tmain\t2\tAn app\tfix\nvps:/home/u/lib\tlib\t9\tmain\t0\t\t')
[ "$(cat "$folders")" = "$want" ] || fail "vps.folders was:
$(cat "$folders")"
[ ! -e "$d/data/machines/old.folders" ] || fail "scanned a disconnected machine"
[ "$(count 'hc exec --on vps')" = 1 ] || fail "expected one scan on vps"
[ "$(count 'hc exec --on old')" = 0 ] || fail "scanned old"
[ "$(cut -f1 "$d/data/machines/box.folders")" = "box:$d/box/VCS/proj" ] || fail "box.folders (real scan) was:
$(cat "$d/data/machines/box.folders")"

# reflexd is told once, on its port, with the token on stdin, not in argv.
[ "$(count '^curl')" = 1 ] || fail "expected one reindex call"
grep -q 'http://127.0.0.1:47999/api/reindex' "$LOG" || fail "wrong reindex url"
grep -q '"machines":true' "$LOG" || fail "reindex body"
grep -q 'X-Reflex-Token: tok123' "$LOG" || fail "token header"
grep '^curl' "$LOG" | cut -d'|' -f1 | grep -q tok123 && fail "token in curl argv"
[ "$(count 'hc saw token')" = 0 ] || fail "hc got the token in its environment"

# Nothing changed: no rewrite, no reindex call.
"$subject" || fail "second run exited $?"
[ "$(count '^curl')" = 1 ] || fail "reindexed with nothing changed"

# A failed scan keeps the last list and reports failure.
if STUB_FAIL=1 "$subject" 2>/dev/null; then fail "failed scan exited 0"; fi
[ "$(cat "$folders")" = "$want" ] || fail "failed scan changed vps.folders"
[ "$(count '^curl')" = 1 ] || fail "reindexed after a failed scan"

# hc itself failing (herdr-core down) is a failure, not "no machines":
# nonzero, the lists kept, reflexd not told.
if STUB_HC_DOWN=1 "$subject" 2>/dev/null; then fail "hc down exited 0"; fi
[ "$(cat "$folders")" = "$want" ] || fail "hc down changed vps.folders"
[ "$(count '^curl')" = 1 ] || fail "reindexed with hc down"

# A fresh install has no usage.tsv yet: folders are still written.
mkdir -p "$d/fresh"
cp "$d/data/reflexd.env" "$d/fresh/"
REFLEX_DATA="$d/fresh" "$subject" || fail "fresh run exited $?"
[ "$(cut -f1 "$d/fresh/machines/box.folders")" = "box:$d/box/VCS/proj" ] || fail "fresh install wrote no folders:
$(cat "$d/fresh/machines/box.folders")"

# This box's roots go to the machine as the same places under its home
# (RemoteIndex.folders): a root outside your home has no twin there and is not
# passed on, and $HOME itself stays $HOME.
mkdir -p "$d/roots"
printf 'REFLEX_TOKEN=tok123\nREFLEX_ROOTS=%s\n' "$HOME/VCS:$HOME/projects:/mnt/work:$HOME" > "$d/roots/reflexd.env"
: > "$LOG"
REFLEX_DATA="$d/roots" "$subject" || fail "roots run exited $?"
grep -qF "REFLEX_ROOTS=\"\$HOME/VCS:\$HOME/projects:\$HOME\"" "$LOG" || fail "roots not rewritten as \$HOME-relative:
$(grep -o 'REFLEX_ROOTS="[^"]*"' "$LOG")"

# A root with a character the sh -c word cannot carry (a space, a quote) is
# dropped, and says so: otherwise the far list just narrows with no reason.
printf 'REFLEX_TOKEN=tok123\nREFLEX_ROOTS=%s\n' "$HOME/VCS:$HOME/my work" > "$d/roots/reflexd.env"
: > "$LOG"
if ! REFLEX_DATA="$d/roots" "$subject" 2> "$d/err"; then fail "unsupported root run exited nonzero"; fi
grep -qF "REFLEX_ROOTS=\"\$HOME/VCS\"" "$LOG" || fail "unsupported root not dropped:
$(grep -o 'REFLEX_ROOTS="[^"]*"' "$LOG")"
grep -qxF "reflex-machines: $HOME/my work: not passed to other machines (unsupported character)" "$d/err" ||
  fail "unsupported root not reported:
$(cat "$d/err")"

# auto is this box's default and names nothing under home, so the far scan gets
# $HOME/VCS, the scan's own default, as the Mac's folders do.
printf 'REFLEX_TOKEN=tok123\nREFLEX_ROOTS=auto\n' > "$d/roots/reflexd.env"
: > "$LOG"
REFLEX_DATA="$d/roots" "$subject" || fail "auto run exited $?"
grep -qF "REFLEX_ROOTS=\"\$HOME/VCS\"" "$LOG" || fail "auto not narrowed to \$HOME/VCS:
$(grep -o 'REFLEX_ROOTS="[^"]*"' "$LOG")"

# No readable root under home either: still $HOME/VCS, never an empty list.
printf 'REFLEX_TOKEN=tok123\nREFLEX_ROOTS=/mnt/work\n' > "$d/roots/reflexd.env"
: > "$LOG"
REFLEX_DATA="$d/roots" "$subject" || fail "outside-home run exited $?"
grep -qF "REFLEX_ROOTS=\"\$HOME/VCS\"" "$LOG" || fail "outside-home roots not narrowed to \$HOME/VCS:
$(grep -o 'REFLEX_ROOTS="[^"]*"' "$LOG")"

# The core reflexd watches: its session and its socket reach every hc call, so
# the scan lists the machines of the core reflexd shows and of no other one
# (HerdrCore.prime, HerdrCore.socketPath: HC_SOCKET first), and no call thinks
# it runs inside a core terminal.
printf 'REFLEX_TOKEN=tok123\nHC_SESSION=work\nREFLEX_CORE_SOCKET=%s/core.sock\nREFLEX_ROOTS=%s\n' "$d" "$HOME/VCS" > "$d/roots/reflexd.env"
: > "$LOG"
REFLEX_DATA="$d/roots" "$subject" || fail "core run exited $?"
grep -qx "hc env session=work term=<unset> sock=$d/core.sock" "$LOG" || fail "hc did not get reflexd's core:
$(grep 'hc env' "$LOG")"

echo "ok: reflex-machines"
