#!/bin/sh
# Test linux/bin/reflex-decision-key with fake secret-tool and curl: the key
# reaches secret-tool on stdin only, never an argument or the screen; nothing
# is stored for an empty answer; Enter keeps a stored key; only a new key
# restarts reflexd; the token reaches curl on stdin; the exit code follows
# reflexd's live check.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-decision-key

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/data"
export REFLEX_DATA="$d/data" LOG="$d/log" STORE="$d/stored"
export PATH="$d/bin:$PATH"
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"
key=sk-test-0123456789

cat > "$d/bin/secret-tool" <<'EOF'
#!/bin/sh
echo "secret-tool $*" >> "$LOG"
case $1 in
  lookup) [ -f "$STORE" ] && cat "$STORE" ;;
  store) cat > "$STORE" ;;
esac
EOF
cat > "$d/bin/curl" <<'EOF'
#!/bin/sh
echo "curl $* | $(cat)" >> "$LOG"
[ -n "${STUB_DOWN:-}" ] && exit 7
printf '%s' "${STUB_PING:-{\"ok\":true,\"ms\":42\}}"
EOF
cat > "$d/bin/systemctl" <<'EOF'
#!/bin/sh
echo "systemctl $*" >> "$LOG"
EOF
# jev-fabric is what reflexd routes each task through; it is installed here, so
# this test exercises the key only (reflex-tools' installer has its own test).
cat > "$d/bin/jev-fabric" <<'EOF'
#!/bin/sh
echo "jev-fabric 1.0.0"
EOF
chmod +x "$d"/bin/*

fail() {
  echo "FAIL: $1" >&2
  echo "--- output" >&2
  cat "$d/out" >&2
  echo "--- log" >&2
  cat "$LOG" >&2
  exit 1
}
run() {
  : > "$LOG"
  printf '%s\n' "$1" | "$subject" ${2:+"$2"} > "$d/out" 2>&1 && code=0 || code=$?
}

# A key is stored from stdin only, then checked live.
run "$key"
[ "$code" = 0 ] || fail "a working key should exit 0"
[ "$(cat "$STORE")" = "$key" ] || fail "key not stored exactly"
grep -q "secret-tool store --label=Reflex decision key service dev.reflex.jev" "$LOG" || fail "wrong store call"
! grep -q "$key" "$LOG" || fail "key appeared in an argument"
! grep -q "$key" "$d/out" || fail "key appeared on screen"
grep -q "curl .*api/decision/ping | X-Reflex-Token: tok123" "$LOG" || fail "token not sent on stdin"
! grep -q "curl .*tok123.*|" "$LOG" || fail "token appeared in curl arguments"
grep -q "^ok: " "$d/out" || fail "no ok line"
grep -q "systemctl --user restart reflexd" "$LOG" || fail "new key did not restart reflexd"

# Pasted whitespace is dropped.
run "  $key  "
[ "$(cat "$STORE")" = "$key" ] || fail "whitespace kept"

# Enter keeps a stored key and still checks it.
run ""
[ "$code" = 0 ] || fail "Enter with a stored key should keep it and pass"
! grep -q "secret-tool store" "$LOG" || fail "Enter replaced the stored key"
grep -q "Kept the stored key" "$d/out" || fail "no kept message"
! grep -q "restart" "$LOG" || fail "keeping the key restarted reflexd"

# Enter with nothing stored stores nothing and fails.
rm -f "$STORE"
run ""
[ "$code" = 1 ] || fail "empty answer with no key should exit 1"
[ ! -f "$STORE" ] || fail "empty answer stored something"
! grep -q curl "$LOG" || fail "empty answer still called reflexd"

# A failed live check fails and shows reflexd's reason.
STUB_PING='{"ok":false,"ms":3,"error":"unauthorized"}' run "$key"
[ "$code" = 1 ] || fail "a rejected key should exit 1"
grep -q "The check failed: unauthorized" "$d/out" || fail "reason not shown"

# reflexd down says so.
STUB_DOWN=1 run "$key"
[ "$code" = 1 ] || fail "reflexd down should exit 1"
grep -q "reflexd is not running" "$d/out" || fail "no not-running message"

# --check reads nothing and stores nothing.
run "other-key" --check
[ "$code" = 0 ] || fail "--check should pass on a good ping"
! grep -q "secret-tool store" "$LOG" || fail "--check stored a key"
[ "$(cat "$STORE")" = "$key" ] || fail "--check changed the stored key"
! grep -q "restart" "$LOG" || fail "--check restarted reflexd"

# --check works without secret-tool: it never touches the keyring.
mkdir "$d/bare"
for t in curl systemctl; do ln -s "$d/bin/$t" "$d/bare/$t"; done
for t in bash env sed tail head cat grep tr jq printf sleep; do
  p=$(command -v "$t" 2> /dev/null) && case $p in /*) ln -s "$p" "$d/bare/$t" ;; esac
done
: > "$LOG"
PATH="$d/bare" "$subject" --check > "$d/out" 2>&1 && code=0 || code=$?
[ "$code" = 0 ] || fail "--check without secret-tool should pass on a good ping (exit $code)"
! grep -q "secret-tool is missing" "$d/out" || fail "--check asked for secret-tool"

echo "ok: reflex-decision-key"
