#!/bin/sh
# Test linux/bin/reflex-machines.sh with a fake hc and curl: which machines it
# scans, the folder file it writes, when it tells reflexd, and that a failed
# scan keeps the last good list. Machine "box" runs the real reflex-scan.sh
# here, under a throwaway home holding one git repository.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-machines.sh

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/data"
export REFLEX_DATA="$d/data" LOG="$d/log"
export PATH="$d/bin:$PATH"
: > "$LOG"
export REFLEX_SCAN="$PWD/scripts/reflex-scan.sh"
mkdir -p "$d/box/proj"
git -C "$d/box/proj" init -q
git -C "$d/box/proj" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
printf '# settings\nREFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"
printf 'vps:/home/u/app\nvps:/home/u/app\n/mnt/local/app\n' > "$d/data/usage.tsv"

TAB=$(printf '\t')
cat > "$d/bin/hc" <<EOF
#!/bin/sh
echo "hc \$*" >> "\$LOG"
env | grep -q '^REFLEX_TOKEN=' && echo "hc saw token" >> "\$LOG"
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
[ "$(cut -f1 "$d/data/machines/box.folders")" = "box:$d/box/proj" ] || fail "box.folders (real scan) was:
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
[ "$(cut -f1 "$d/fresh/machines/box.folders")" = "box:$d/box/proj" ] || fail "fresh install wrote no folders:
$(cat "$d/fresh/machines/box.folders")"

echo "ok: reflex-machines"
