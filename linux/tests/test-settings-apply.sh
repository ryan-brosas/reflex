#!/bin/sh
# Hermetic tests for `reflex-settings apply`, systemd units, and install.sh wiring.
set -eu

repo=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
subject="$repo/linux/bin/reflex-settings"

tmp=$(mktemp -d "${TMPDIR:-/tmp}/test-settings-apply.XXXXXX")
trap 'rm -rf -- "$tmp"' EXIT HUP INT TERM

export HOME="$tmp/home"
export REFLEX_DATA="$tmp/data"
export TEST_CALLS="$tmp/calls.log"
export TS_STATE_FILE="$tmp/ts.state"
export ROUTE_STATE_FILE="$tmp/route.provider"
export STUB_ROUTE_FAIL=0
mkdir -p "$HOME" "$tmp/bin"

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  if [ -f "$TEST_CALLS" ]; then
    printf '%s\n' '--- calls ---' >&2
    cat "$TEST_CALLS" >&2 || true
  fi
  exit 1
}

assert_mode() {
  [ "$(stat -c '%a' "$1")" = "$2" ] || fail "$1: expected mode $2, got $(stat -c '%a' "$1")"
}

inode_of() {
  stat -c '%i' "$1"
}

cat >"$tmp/bin/guard.sh" <<'SH'
[ -z "${REFLEX_TOKEN:-}" ] || { echo "LEAKED REFLEX_TOKEN" >&2; exit 98; }
[ -z "${HC_TERMINAL_ID:-}" ] || { echo "LEAKED HC_TERMINAL_ID" >&2; exit 98; }
SH

cat >"$tmp/bin/tailscale" <<EOF
#!/bin/sh
set -eu
. "$tmp/bin/guard.sh"
printf 'tailscale %s\n' "\$*" >>"$TEST_CALLS"
[ "\${1:-}" = "status" ] && [ "\${2:-}" = "--json" ] || { echo "bad tailscale args: \$*" >&2; exit 2; }
state=\$(cat "$TS_STATE_FILE" 2>/dev/null || printf 'Stopped')
if [ "\$state" = "missing" ]; then
  exit 1
fi
printf '{"BackendState":"%s"}\n' "\$state"
EOF

cat >"$tmp/bin/reflex-roots" <<EOF
#!/bin/sh
set -eu
. "$tmp/bin/guard.sh"
{
  printf 'reflex-roots'
  for a in "\$@"; do printf '|%s' "\$a"; done
  printf '\n'
} >>"$TEST_CALLS"
[ "\${1:-}" = "set" ] || { echo "bad reflex-roots subcmd: \${1:-}" >&2; exit 2; }
shift
if [ "\${1:-}" = "--no-restart" ]; then
  shift
fi
[ \$# -ge 1 ] || { echo "reflex-roots set missing args" >&2; exit 2; }
if [ \$# -eq 1 ] && [ "\$1" = "auto" ]; then
  exit 0
fi
for p in "\$@"; do
  case \$p in
    '' | *:* | *\'* | *\"* | *\\\\*) echo "bad root: \$p" >&2; exit 1 ;;
    /*) ;;
    *) echo "bad root: \$p" >&2; exit 1 ;;
  esac
done
EOF

cat >"$tmp/bin/reflex-route" <<EOF
#!/bin/sh
set -eu
. "$tmp/bin/guard.sh"
printf 'reflex-route|%s|%s\n' "\${1:-}" "\${2:-}" >>"$TEST_CALLS"
[ "\${STUB_ROUTE_FAIL:-0}" = "0" ] || exit 1
case "\${1:-}" in
  use)
    [ \$# -eq 2 ] || exit 2
    case "\$2" in
      typesafe|gemini|openai|subq|openrouter|vercel) printf '%s\n' "\$2" >"$ROUTE_STATE_FILE" ;;
      *) echo "unknown provider: \$2" >&2; exit 2 ;;
    esac
    ;;
  long-context)
    [ \$# -eq 2 ] || exit 2
    prov=\$(cat "$ROUTE_STATE_FILE" 2>/dev/null || printf 'typesafe')
    case "\$2" in
      on)
        [ "\$prov" = "typesafe" ] || { echo "long-context on rejected for \$prov" >&2; exit 2; }
        ;;
      off) ;;
      *) exit 2 ;;
    esac
    ;;
  *) exit 2 ;;
esac
if [ -n "\${STUB_ROUTE_REWRITE:-}" ] && [ -f "\$STUB_ROUTE_REWRITE" ]; then
  mv "\$STUB_ROUTE_REWRITE" "\$REFLEX_DATA/settings.json"
fi
if [ -n "\${STUB_ROUTE_CHURN:-}" ] && [ -f "\$STUB_ROUTE_CHURN" ]; then
  rem=\$(cat "\$STUB_ROUTE_CHURN" 2>/dev/null || printf '0')
  case \$rem in
    ''|*[!0-9]*) rem=0 ;;
  esac
  if [ "\$rem" -gt 0 ]; then
    printf '%s\n' "\$((rem - 1))" >"\$STUB_ROUTE_CHURN"
    cur_p=\$(jq -r '.jevProvider // "typesafe"' "\$REFLEX_DATA/settings.json" 2>/dev/null || printf 'typesafe')
    if [ "\$cur_p" = "typesafe" ]; then
      next_p=gemini
    else
      next_p=typesafe
    fi
    jq --arg p "\$next_p" '. + {"jevProvider": \$p}' "\$REFLEX_DATA/settings.json" >"\$REFLEX_DATA/settings.json.churn" &&
      mv "\$REFLEX_DATA/settings.json.churn" "\$REFLEX_DATA/settings.json"
  fi
fi
EOF

cat >"$tmp/bin/reflex-tailscale" <<EOF
#!/bin/sh
set -eu
. "$tmp/bin/guard.sh"
printf 'reflex-tailscale|%s\n' "\$*" >>"$TEST_CALLS"
state=\$(cat "$TS_STATE_FILE" 2>/dev/null || printf 'Stopped')
case "\${1:-}" in
  --on)
    [ \$# -eq 1 ] || exit 2
    [ "\$state" = "Running" ] || exit 1
    ;;
  --off)
    [ \$# -eq 1 ] || exit 2
    [ "\$state" = "Running" ] || exit 1
    ;;
  *) exit 2 ;;
esac
EOF

cat >"$tmp/bin/reflex-remote" <<EOF
#!/bin/sh
set -eu
. "$tmp/bin/guard.sh"
printf 'reflex-remote|%s\n' "\$*" >>"$TEST_CALLS"
[ \$# -eq 1 ] || exit 2
case "\$1" in
  on|off) ;;
  *) exit 2 ;;
esac
EOF

chmod +x "$tmp"/bin/*
export PATH="$tmp/bin:$PATH"
: >"$TEST_CALLS"
printf 'Stopped\n' >"$TS_STATE_FILE"
printf 'typesafe\n' >"$ROUTE_STATE_FILE"

run_apply() {
  REFLEX_TOKEN="secret-tok-xyz" HC_TERMINAL_ID="t99" "$subject" apply </dev/null
}

# 1. Missing settings.json is a clean no-op
run_apply || fail "missing settings.json failed"
[ ! -e "$REFLEX_DATA" ] || fail "missing settings.json created $REFLEX_DATA"
[ ! -s "$TEST_CALLS" ] || fail "missing settings.json ran helpers"

# 2. Env keys mirror into reflexd.env atomically at mode 0600, preserving token & comments
mkdir -p "$REFLEX_DATA"
cat >"$REFLEX_DATA/reflexd.env" <<'ENV'
# Reflex user env
REFLEX_TOKEN=tok-keep-me
REFLEX_AWAKE_MODE=agents
ENV
chmod 600 "$REFLEX_DATA/reflexd.env"

cat >"$REFLEX_DATA/settings.json" <<'JSON'
{
  "startCore": false,
  "awakeMode": "always",
  "awakeBattery": 30,
  "awakeDisplay": true,
  "newRoot": "/mnt/hdd2/projects"
}
JSON
chmod 600 "$REFLEX_DATA/settings.json"

run_apply || fail "env keys apply failed"
assert_mode "$REFLEX_DATA/reflexd.env" 600
assert_mode "$REFLEX_DATA/settings.applied.json" 600
grep -qFx '# Reflex user env' "$REFLEX_DATA/reflexd.env" || fail "comment dropped from reflexd.env"
grep -qFx 'REFLEX_TOKEN=tok-keep-me' "$REFLEX_DATA/reflexd.env" || fail "REFLEX_TOKEN dropped"
grep -qFx 'REFLEX_START_CORE=0' "$REFLEX_DATA/reflexd.env" || fail "missing REFLEX_START_CORE=0"
grep -qFx 'REFLEX_AWAKE_MODE=always' "$REFLEX_DATA/reflexd.env" || fail "missing REFLEX_AWAKE_MODE=always"
[ "$(grep -c '^REFLEX_AWAKE_MODE=' "$REFLEX_DATA/reflexd.env")" = 1 ] || fail "duplicate REFLEX_AWAKE_MODE"
grep -qFx 'REFLEX_AWAKE_BATTERY=30' "$REFLEX_DATA/reflexd.env" || fail "missing REFLEX_AWAKE_BATTERY=30"
grep -qFx 'REFLEX_AWAKE_DISPLAY=1' "$REFLEX_DATA/reflexd.env" || fail "missing REFLEX_AWAKE_DISPLAY=1"
grep -qFx 'REFLEX_NEW_ROOT=/mnt/hdd2/projects' "$REFLEX_DATA/reflexd.env" || fail "missing REFLEX_NEW_ROOT"
[ ! -s "$TEST_CALLS" ] || fail "env keys ran unexpected helpers"

# 3. Second apply with no changes is a strict no-op (inodes and log untouched)
env_ino=$(inode_of "$REFLEX_DATA/reflexd.env")
app_ino=$(inode_of "$REFLEX_DATA/settings.applied.json")
run_apply || fail "second no-op apply failed"
[ "$(inode_of "$REFLEX_DATA/reflexd.env")" = "$env_ino" ] || fail "second apply rewrote reflexd.env"
[ "$(inode_of "$REFLEX_DATA/settings.applied.json")" = "$app_ino" ] || fail "second apply rewrote settings.applied.json"
[ ! -s "$TEST_CALLS" ] || fail "second apply ran helpers"

# Flip env values back
cat >"$REFLEX_DATA/settings.json" <<'JSON'
{
  "startCore": true,
  "awakeMode": "off",
  "awakeBattery": 0,
  "awakeDisplay": false,
  "newRoot": ""
}
JSON
run_apply || fail "flip env keys failed"
assert_mode "$REFLEX_DATA/reflexd.env" 600
grep -qFx 'REFLEX_START_CORE=1' "$REFLEX_DATA/reflexd.env" || fail "missing REFLEX_START_CORE=1"
grep -qFx 'REFLEX_AWAKE_MODE=off' "$REFLEX_DATA/reflexd.env" || fail "missing REFLEX_AWAKE_MODE=off"
grep -qFx 'REFLEX_AWAKE_BATTERY=0' "$REFLEX_DATA/reflexd.env" || fail "missing REFLEX_AWAKE_BATTERY=0"
grep -qFx 'REFLEX_AWAKE_DISPLAY=0' "$REFLEX_DATA/reflexd.env" || fail "missing REFLEX_AWAKE_DISPLAY=0"
grep -qFx 'REFLEX_NEW_ROOT=' "$REFLEX_DATA/reflexd.env" || fail "missing empty REFLEX_NEW_ROOT="

# 4. openIn -> open-in.json {preferred} (empty -> attach)
jq '. + {"openIn": "zed"}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "openIn zed failed"
[ "$(jq -r '.preferred' "$REFLEX_DATA/open-in.json")" = "zed" ] || fail "open-in.json preferred != zed"
assert_mode "$REFLEX_DATA/open-in.json" 600
oi_ino=$(inode_of "$REFLEX_DATA/open-in.json")
run_apply || fail "openIn no-op failed"
[ "$(inode_of "$REFLEX_DATA/open-in.json")" = "$oi_ino" ] || fail "no-op rewrote open-in.json"

jq '. + {"openIn": ""}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "openIn empty failed"
[ "$(jq -r '.preferred' "$REFLEX_DATA/open-in.json")" = "attach" ] || fail "openIn empty did not map to attach"

# 5. roots -> reflex-roots set (with spaces preserved in argv), auto, and []
: >"$TEST_CALLS"
jq '. + {"roots": ["/src", "/home/user/My Projects"]}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "roots array failed"
grep -qFx 'reflex-roots|set|/src|/home/user/My Projects' "$TEST_CALLS" || fail "roots argv mismatch"

: >"$TEST_CALLS"
run_apply || fail "roots second apply failed"
[ ! -s "$TEST_CALLS" ] || fail "unchanged roots re-ran reflex-roots"

: >"$TEST_CALLS"
jq '. + {"roots": "auto"}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "roots auto failed"
grep -qFx 'reflex-roots|set|auto' "$TEST_CALLS" || fail "roots auto argv mismatch"

: >"$TEST_CALLS"
jq '. + {"roots": []}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "roots empty array failed"
grep -qFx 'reflex-roots|set|auto' "$TEST_CALLS" || fail "roots [] did not map to auto"

# 6. jevProvider & jevLongContext (ordering: use before long-context)
: >"$TEST_CALLS"
jq '. + {"jevProvider": "gemini"}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "jevProvider gemini failed"
grep -qFx 'reflex-route|use|gemini' "$TEST_CALLS" || fail "missing reflex-route use gemini"

: >"$TEST_CALLS"
jq '. + {"jevProvider": "typesafe", "jevLongContext": true}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "jevProvider typesafe + jevLongContext true failed"
[ "$(grep '^reflex-route|' "$TEST_CALLS" | tr '\n' ',')" = "reflex-route|use|typesafe,reflex-route|long-context|on," ] || fail "wrong reflex-route order"

: >"$TEST_CALLS"
jq '. + {"jevLongContext": false}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "jevLongContext false failed"
[ "$(grep -c '^reflex-route|' "$TEST_CALLS")" = 1 ] || fail "jevLongContext false ran extra commands"
grep -qFx 'reflex-route|long-context|off' "$TEST_CALLS" || fail "missing reflex-route long-context off"

: >"$TEST_CALLS"
run_apply || fail "jev no-op failed"
[ ! -s "$TEST_CALLS" ] || fail "jev second apply ran helpers"

# 7. remote & remoteLAN with Tailscale Running vs Stopped
printf 'Running\n' >"$TS_STATE_FILE"
: >"$TEST_CALLS"
jq '. + {"remote": true, "remoteLAN": false}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "remote true (tailscale running) failed"
grep -qFx 'reflex-tailscale|--on' "$TEST_CALLS" || fail "missing reflex-tailscale --on"
! grep -q '^reflex-remote|' "$TEST_CALLS" || fail "tailscale running should not call reflex-remote on"

: >"$TEST_CALLS"
jq '. + {"remote": false}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "remote false (tailscale running) failed"
grep -qFx 'reflex-tailscale|--off' "$TEST_CALLS" || fail "missing reflex-tailscale --off"
grep -qFx 'reflex-remote|off' "$TEST_CALLS" || fail "missing reflex-remote off"

printf 'Stopped\n' >"$TS_STATE_FILE"
: >"$TEST_CALLS"
jq '. + {"remote": true, "remoteLAN": false}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "remote true without remoteLAN (tailscale stopped) failed"
! grep -q '^reflex-tailscale|' "$TEST_CALLS" || fail "tailscale stopped called reflex-tailscale --on"
! grep -q '^reflex-remote|' "$TEST_CALLS" || fail "remoteLAN=false called reflex-remote on"

: >"$TEST_CALLS"
jq '. + {"remoteLAN": true}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "remoteLAN true (tailscale stopped) failed"
grep -qFx 'reflex-remote|on' "$TEST_CALLS" || fail "missing reflex-remote on"
! grep -q '^reflex-tailscale|' "$TEST_CALLS" || fail "tailscale stopped called reflex-tailscale"

: >"$TEST_CALLS"
jq '. + {"remoteLAN": false}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "remoteLAN false while remote true failed"
grep -qFx 'reflex-remote|off' "$TEST_CALLS" || fail "disabling remoteLAN did not call reflex-remote off"

: >"$TEST_CALLS"
jq '. + {"remoteLAN": true}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "re-enable remoteLAN failed"
: >"$TEST_CALLS"
jq '. + {"remote": false}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "remote false (tailscale stopped) failed"
grep -qFx 'reflex-tailscale|--off' "$TEST_CALLS" || fail "remote false did not attempt reflex-tailscale --off"
grep -qFx 'reflex-remote|off' "$TEST_CALLS" || fail "remote false did not call reflex-remote off"

# Toggling remoteLAN while remote remains false runs nothing
: >"$TEST_CALLS"
jq '. + {"remoteLAN": false}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "remoteLAN toggle while remote=false failed"
! grep -q '^reflex-tailscale|' "$TEST_CALLS" || fail "remote=false ran reflex-tailscale"
! grep -q '^reflex-remote|' "$TEST_CALLS" || fail "remote=false ran reflex-remote"

# 8. Non-mirrored keys run nothing and do not rewrite reflexd.env
env_ino=$(inode_of "$REFLEX_DATA/reflexd.env")
: >"$TEST_CALLS"
jq '. + {"harness": "codex", "defaultMachine": "vps", "newKeyword": "brand new", "moveApproval": "made"}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "non-mirrored keys failed"
[ "$(inode_of "$REFLEX_DATA/reflexd.env")" = "$env_ino" ] || fail "non-mirrored keys rewrote reflexd.env"
[ ! -s "$TEST_CALLS" ] || fail "non-mirrored keys ran helpers"

# 9. Corrupt JSON and invalid key values are rejected cleanly
cp "$REFLEX_DATA/settings.json" "$tmp/good.settings.json"
cp "$REFLEX_DATA/reflexd.env" "$tmp/good.env"
cp "$REFLEX_DATA/settings.applied.json" "$tmp/good.applied"

printf '{bad json' >"$REFLEX_DATA/settings.json"
if run_apply 2>/dev/null; then fail "corrupt JSON accepted"; fi
cmp -s "$REFLEX_DATA/reflexd.env" "$tmp/good.env" || fail "corrupt JSON changed reflexd.env"
cmp -s "$REFLEX_DATA/settings.applied.json" "$tmp/good.applied" || fail "corrupt JSON changed settings.applied.json"

for bad in \
  '{"jevProvider":"bogus"}' \
  '{"roots":["rel/path"]}' \
  '{"newRoot":"/bad\nREFLEX_TOKEN=x"}' \
  '{"awakeBattery":99}' \
  '{"openIn":"-bad"}'; do
  jq ". + $bad" "$tmp/good.settings.json" >"$REFLEX_DATA/settings.json"
  : >"$TEST_CALLS"
  if run_apply 2>/dev/null; then fail "invalid patch accepted: $bad"; fi
  cmp -s "$REFLEX_DATA/reflexd.env" "$tmp/good.env" || fail "invalid patch modified reflexd.env: $bad"
  [ ! -s "$TEST_CALLS" ] || fail "invalid patch ran helpers: $bad"
done

# 10. Partial failure recovery: succeeded key stays applied, failed key retries on next run
jq '. + {"awakeMode": "agents", "jevProvider": "openai"}' "$tmp/good.settings.json" >"$REFLEX_DATA/settings.json"
: >"$TEST_CALLS"
if STUB_ROUTE_FAIL=1 run_apply 2>/dev/null; then fail "partial failure exited 0"; fi
grep -qFx 'REFLEX_AWAKE_MODE=agents' "$REFLEX_DATA/reflexd.env" || fail "awakeMode was not saved on partial failure"
[ "$(jq -r '.awakeMode' "$REFLEX_DATA/settings.applied.json")" = "agents" ] || fail "awakeMode not recorded in settings.applied.json"
[ "$(jq -r '.jevProvider' "$REFLEX_DATA/settings.applied.json")" != "openai" ] || fail "failed jevProvider recorded as applied"

: >"$TEST_CALLS"
env_ino=$(inode_of "$REFLEX_DATA/reflexd.env")
STUB_ROUTE_FAIL=0 run_apply || fail "retry after partial failure failed"
[ "$(inode_of "$REFLEX_DATA/reflexd.env")" = "$env_ino" ] || fail "retry rewrote reflexd.env for already applied awakeMode"
grep -qFx 'reflex-route|use|openai' "$TEST_CALLS" || fail "retry did not apply jevProvider"
[ "$(jq -r '.jevProvider' "$REFLEX_DATA/settings.applied.json")" = "openai" ] || fail "retry did not mark jevProvider applied"

# 11. Concurrent rewrite during apply: second save during helper run is picked up in the same apply
jq '. + {"jevProvider": "gemini", "jevLongContext": false}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "baseline before concurrent rewrite failed"

jq '. + {"jevProvider": "typesafe", "jevLongContext": false}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
jq '. + {"jevProvider": "typesafe", "jevLongContext": true, "awakeMode": "always"}' "$REFLEX_DATA/settings.json" >"$tmp/rewrite.json"
: >"$TEST_CALLS"
STUB_ROUTE_REWRITE="$tmp/rewrite.json" run_apply || fail "concurrent rewrite apply failed"
[ "$(grep -c '^reflex-route|use|typesafe$' "$TEST_CALLS")" = 1 ] || fail "concurrent rewrite re-ran reflex-route use typesafe"
grep -qFx 'reflex-route|long-context|on' "$TEST_CALLS" || fail "concurrent rewrite missed jevLongContext=true"
grep -qFx 'REFLEX_AWAKE_MODE=always' "$REFLEX_DATA/reflexd.env" || fail "concurrent rewrite missed awakeMode=always"
[ "$(jq -r '.jevProvider' "$REFLEX_DATA/settings.applied.json")" = "typesafe" ] || fail "concurrent rewrite applied jevProvider mismatch"
[ "$(jq -r '.jevLongContext' "$REFLEX_DATA/settings.applied.json")" = "true" ] || fail "concurrent rewrite applied jevLongContext mismatch"
[ "$(jq -r '.awakeMode' "$REFLEX_DATA/settings.applied.json")" = "always" ] || fail "concurrent rewrite applied awakeMode mismatch"

# 12. Bounded re-check loop caps at 5 passes when settings.json keeps changing
jq '. + {"jevLongContext": false}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "baseline before churn cap failed"
printf '10\n' >"$tmp/churn.count"
jq '. + {"jevProvider": "gemini"}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
: >"$TEST_CALLS"
if STUB_ROUTE_CHURN="$tmp/churn.count" run_apply 2>/dev/null; then fail "churn cap should have exited non-zero"; fi
[ "$(grep -c '^reflex-route|use|' "$TEST_CALLS")" = 5 ] || fail "churn cap did not stop at 5 passes"
jq '. + {"jevProvider": "typesafe", "jevLongContext": false}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "recovery after churn cap failed"

# 13. Deferred roots restart: --no-restart when another helper restarts, fallback when it fails
: >"$TEST_CALLS"
jq '. + {"roots": ["/src/a"], "jevProvider": "gemini"}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "deferred roots + jevProvider failed"
grep -qFx 'reflex-roots|set|--no-restart|/src/a' "$TEST_CALLS" || fail "deferred roots did not pass --no-restart"
grep -qFx 'reflex-route|use|gemini' "$TEST_CALLS" || fail "deferred roots skipped reflex-route"
[ "$(grep -c '^reflex-roots|' "$TEST_CALLS")" = 1 ] || fail "deferred roots ran reflex-roots more than once"
[ "$(jq -r '.roots[0]' "$REFLEX_DATA/settings.applied.json")" = "/src/a" ] || fail "deferred roots not marked applied"
[ "$(jq -r '.jevProvider' "$REFLEX_DATA/settings.applied.json")" = "gemini" ] || fail "deferred jevProvider not marked applied"

: >"$TEST_CALLS"
jq '. + {"roots": ["/src/b"], "jevProvider": "openai"}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
if STUB_ROUTE_FAIL=1 run_apply 2>/dev/null; then fail "deferred roots with failing route exited 0"; fi
grep -qFx 'reflex-roots|set|--no-restart|/src/b' "$TEST_CALLS" || fail "deferred roots missing initial --no-restart"
grep -qFx 'reflex-route|use|openai' "$TEST_CALLS" || fail "deferred roots missing route call"
grep -qFx 'reflex-roots|set|/src/b' "$TEST_CALLS" || fail "deferred roots missing fallback restart"
[ "$(jq -r '.roots[0]' "$REFLEX_DATA/settings.applied.json")" = "/src/b" ] || fail "fallback roots not marked applied"
[ "$(jq -r '.jevProvider' "$REFLEX_DATA/settings.applied.json")" != "openai" ] || fail "failed jevProvider recorded as applied"
STUB_ROUTE_FAIL=0 run_apply || fail "cleanup apply after deferred fallback failed"

# 14. Reset earlier LAN bind when Tailscale is running and remoteLAN is off
printf 'Stopped\n' >"$TS_STATE_FILE"
jq '. + {"remote": true, "remoteLAN": true}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "enable remote + remoteLAN with tailscale stopped failed"

printf 'Running\n' >"$TS_STATE_FILE"
: >"$TEST_CALLS"
jq '. + {"remoteLAN": false}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "clear remoteLAN while tailscale running failed"
grep -qFx 'reflex-tailscale|--on' "$TEST_CALLS" || fail "missing reflex-tailscale --on when clearing remoteLAN"
grep -qFx 'reflex-remote|off' "$TEST_CALLS" || fail "missing reflex-remote off when clearing remoteLAN"

jq '. + {"remote": false, "remoteLAN": false}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "disable remote failed"
printf 'REFLEX_BIND=0.0.0.0\n' >>"$REFLEX_DATA/reflexd.env"
: >"$TEST_CALLS"
jq '. + {"remote": true}' "$REFLEX_DATA/settings.json" >"$tmp/s.json" && mv "$tmp/s.json" "$REFLEX_DATA/settings.json"
run_apply || fail "enable remote with stale REFLEX_BIND=0.0.0.0 failed"
grep -qFx 'reflex-tailscale|--on' "$TEST_CALLS" || fail "missing reflex-tailscale --on with stale REFLEX_BIND"
grep -qFx 'reflex-remote|off' "$TEST_CALLS" || fail "missing reflex-remote off with stale REFLEX_BIND=0.0.0.0"

# 15. Systemd units & install.sh wiring
path_unit="$repo/linux/systemd/reflex-settings-apply.path"
svc_unit="$repo/linux/systemd/reflex-settings-apply.service"
[ -f "$path_unit" ] || fail "missing reflex-settings-apply.path"
[ -f "$svc_unit" ] || fail "missing reflex-settings-apply.service"
grep -qFx 'PathChanged=%h/.local/share/reflex/settings.json' "$path_unit" || fail "path unit missing PathChanged"
grep -qFx 'WantedBy=default.target' "$path_unit" || fail "path unit missing WantedBy=default.target"
! grep -q '^MakeDirectory=' "$path_unit" || fail "path unit must not set MakeDirectory on file PathChanged"
grep -qFx 'Type=oneshot' "$svc_unit" || fail "service unit missing Type=oneshot"
grep -qFx 'ExecStart=%h/.local/share/reflex/bin/reflex-settings apply' "$svc_unit" || fail "service unit missing ExecStart"
awk '
  /^\[Unit\]/ { sec = "unit"; next }
  /^\[/ { sec = "other"; next }
  sec == "unit" && /^StartLimitIntervalSec=0$/ { ok = 1 }
  END { exit !ok }
' "$svc_unit" || fail "service unit missing StartLimitIntervalSec=0 under [Unit]"

grep -q 'reflex-settings-apply\.path' "$repo/linux/install.sh" || fail "install.sh missing reflex-settings-apply.path"
grep -q 'reflex-settings-apply\.service' "$repo/linux/install.sh" || fail "install.sh missing reflex-settings-apply.service"

if command -v systemd-analyze >/dev/null 2>&1; then
  u="$tmp/unit"
  mkdir -p "$u/run" "$u/.local/share/reflex/bin"
  printf '#!/bin/sh\n' >"$u/.local/share/reflex/bin/reflex-settings"
  chmod +x "$u/.local/share/reflex/bin/reflex-settings"
  env -u DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR="$u/run" HOME="$u" \
    systemd-analyze --user verify "$path_unit" "$svc_unit" >/dev/null 2>&1 || fail "systemd-analyze verify failed"
fi

echo "PASS: test-settings-apply"
