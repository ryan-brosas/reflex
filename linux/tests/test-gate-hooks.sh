#!/bin/sh
# Test the Permission Guard surface Linux adds (board 13): the two helpers
# under linux/bin. reflex-gate-hooks is what linux/install.sh and Peek's chips
# run, so a harness that is not on PATH is never written to, `--json` is
# passed through for machines to read, and codex's "tui" says TUI the way the
# Mac's row does. reflex-gate-idle is what the rail pushes as idleSec: an idle
# time it cannot read is 0 and says so with exit 3 (never "away"), and it asks
# the session bus, then logind, then Hyprland's screens.
#
# A fake `reflex` stands in for scripts/reflex-gate.sh: it records every call
# and prints the status object. Only claude and pi are on PATH; agy, opencode
# and codex are not.
set -eu
cd "$(dirname "$0")/../.."
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

share=$d/share/bin
mkdir -p "$share" "$d/harness" "$d/home/.local/bin"
cp linux/bin/reflex-gate-hooks linux/bin/reflex-gate-idle "$share/"
chmod +x "$share/reflex-gate-hooks" "$share/reflex-gate-idle"

status='{"agy":false,"claude":true,"pi":false,"opencode":false,"codex":"tui"}'

cat > "$share/reflex" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$CALLS"
[ -z "${FAIL:-}" ] || {
  echo "no reflexd here" >&2
  exit 1
}
case ${2:-} in
  status) ;;
  install | uninstall) [ "${4:-}" = "--json" ] || {
    echo "reflex: $2 wants --json" >&2
    exit 2
  } ;;
  *) exit 2 ;;
esac
if [ -n "${JSON:-}" ]; then
  printf '%s\n' "$JSON"
else
  echo '{"agy":false,"claude":true,"pi":false,"opencode":false,"codex":"tui"}'
fi
EOF
chmod +x "$share/reflex"

# The harnesses this machine runs: claude and pi, nothing else.
for h in claude pi; do
  printf '#!/bin/sh\n' > "$d/harness/$h"
  chmod +x "$d/harness/$h"
done

calls=$d/calls
: > "$calls"
export HOME="$d/home" CALLS="$calls" JSON="$status"
# The system tools the test and the code under test run, linked into one
# private dir. PATH never names /usr/bin or /bin, so which harnesses are on
# PATH is only what $d/harness holds, whatever this machine has installed.
tools=$d/sys
mkdir -p "$tools"
for t in awk cat chmod date dirname grep head jq ln mkdir rm sed tr wc; do
  src=$(command -v "$t" 2> /dev/null) || {
    echo "test-gate-hooks: needs $t on the host" >&2
    exit 1
  }
  ln -s "$src" "$tools/$t"
done
PATH=$share:$d/harness:$tools
export PATH

fail() {
  echo "FAIL: $1" >&2
  echo "--- out" >&2
  cat "$d/out" >&2 2> /dev/null || true
  echo "--- calls" >&2
  cat "$calls" >&2 2> /dev/null || true
  exit 1
}

# Every harness on PATH gets its hook; every other one is left alone.
: > "$calls"
"$share/reflex-gate-hooks" install > "$d/out"
[ "$(wc -l < "$calls" | tr -d ' ')" = 2 ] || fail "install did not call reflex once per harness on PATH"
[ "$(sed -n 1p "$calls")" = "gate install claude --json" ] || fail "install skipped claude or lost --json"
[ "$(sed -n 2p "$calls")" = "gate install pi --json" ] || fail "install skipped pi"
for h in agy codex opencode; do
  grep -qx "$h: not on PATH, left alone" "$d/out" || fail "install did not say $h was left alone"
  if grep -q "gate install $h" "$calls"; then
    fail "install wrote a hook for $h, which is not on PATH"
  fi
done
grep -q '"codex":"tui"' "$d/out" || fail "install did not print the status it ended with"

# One named harness, and the same for removing it.
: > "$calls"
"$share/reflex-gate-hooks" uninstall claude > "$d/out"
[ "$(cat "$calls")" = "gate uninstall claude --json" ] || fail "uninstall did not call reflex once for claude"

# A harness that is not there is skipped, not failed.
: > "$calls"
"$share/reflex-gate-hooks" install codex > "$d/out"
if [ -s "$calls" ]; then
  fail "install wrote a hook for codex, which is not on PATH"
fi
grep -qx "codex: not on PATH, left alone" "$d/out" || fail "install did not say codex was left alone"

# People read installed / not installed, and codex's Hook or TUI.
"$share/reflex-gate-hooks" status > "$d/out"
grep -qx "claude: installed" "$d/out" || fail "status did not say claude is installed"
grep -qx "agy: not installed" "$d/out" || fail "status did not say agy is not installed"
grep -qx "codex: TUI" "$d/out" || fail "status did not map codex's tui to TUI"

# Machines read the JSON, unchanged: it is scripts/reflex-gate.sh's own.
"$share/reflex-gate-hooks" status --json > "$d/out"
[ "$(cat "$d/out")" = "$status" ] || fail "status --json did not pass the JSON through"
JSON='{"agy":false,"claude":false,"pi":false,"opencode":false,"codex":"hook"}' \
  "$share/reflex-gate-hooks" status > "$d/out"
grep -qx "codex: Hook" "$d/out" || fail "status did not map codex's hook to Hook"

# Only the harnesses the Mac has, and no shell metacharacters among them.
: > "$calls"
if "$share/reflex-gate-hooks" install 'claude; rm -rf ~' > "$d/out" 2>&1; then
  fail "install accepted a name that is not a harness"
fi
grep -q 'not a harness' "$d/out" || fail "install did not say the name is not a harness"
if [ -s "$calls" ]; then
  fail "install called reflex with a name that is not a harness"
fi

# reflex failing is said, and exits non-zero, so install.sh can report it.
: > "$calls"
if FAIL=1 "$share/reflex-gate-hooks" install claude > "$d/out" 2>&1; then
  fail "install exited 0 when reflex failed"
fi
grep -q 'could not install the claude hook' "$d/out" || fail "install did not say which harness failed"

# The idle time the away rule reads: milliseconds from the session bus become
# seconds; an answer that never comes is 0 and exit 3, never "away"; and when
# the bus cannot answer (Omarchy: Hyprland exports no screensaver name) logind's
# own idle mark does, then Hyprland's own screens. A machine with none of those
# answers says so rather than claiming you are here.
mkdir -p "$d/dbus" "$d/nologind" "$d/logind" "$d/nohypr" "$d/hypr"
cat > "$d/nologind/loginctl" <<'EOF'
#!/bin/sh
exit 1
EOF
cat > "$d/logind/loginctl" <<'EOF'
#!/bin/sh
if [ "${1:-}" = "list-sessions" ]; then
  printf '51 1000 %s seat0 tty1\n' "${USER:-}"
  exit 0
fi
case ${4:-} in
  IdleSinceHint) printf 'IdleSinceHint=%s\n' "${SINCE:-0}" ;;
  IdleHint) printf 'IdleHint=%s\n' "${HINT:-no}" ;;
  *) exit 1 ;;
esac
EOF
# hyprctl here answers with no monitors at all, so the test controls it.
cat > "$d/nohypr/hyprctl" <<'EOF'
#!/bin/sh
printf '[]\n'
EOF
cat > "$d/hypr/hyprctl" <<'EOF'
#!/bin/sh
printf '[{"name":"eDP-1","dpmsStatus":%s}]\n' "${DPMS:-true}"
EOF
chmod +x "$d/nologind/loginctl" "$d/logind/loginctl" "$d/nohypr/hyprctl" "$d/hypr/hyprctl"

# No session bus behind the logind and Hyprland sources: those tests are about
# what answers when the bus has nothing, whatever the machine running them has.
mkdir -p "$d/nobus"
for v in dbus-send gdbus; do
  printf '#!/bin/sh\nexit 1\n' > "$d/nobus/$v"
  chmod +x "$d/nobus/$v"
done

# The bus alone: no logind and no Hyprland answer behind it. The bus answers
# with real seconds, so it never falls back to the away threshold and the
# helper needs no argument here.
bus() { PATH=$d/dbus:$d/nologind:$d/nohypr:$tools "$share/reflex-gate-idle"; }

cat > "$d/dbus/dbus-send" <<'EOF'
#!/bin/sh
printf 'method return time=1.2 sender=:1.3 -> destination=:1.4 serial=5 reply_serial=2\n'
printf '   uint32 125000\n'
EOF
chmod +x "$d/dbus/dbus-send"
bus > "$d/out" || fail "reflex-gate-idle exited nonzero on the bus's answer"
[ "$(cat "$d/out")" = 125 ] || fail "reflex-gate-idle did not read the bus's milliseconds"

cat > "$d/dbus/dbus-send" <<'EOF'
#!/bin/sh
echo "Error org.freedesktop.DBus.Error.ServiceUnknown: nothing here" >&2
exit 1
EOF
chmod +x "$d/dbus/dbus-send"
code=0
bus > "$d/out" || code=$?
[ "$code" = 3 ] || fail "an unreadable idle time did not exit 3 (exited $code)"
[ "$(cat "$d/out")" = 0 ] || fail "an unreadable idle time did not read as 0"

cat > "$d/dbus/dbus-send" <<'EOF'
#!/bin/sh
printf '   uint32 not-a-number\n'
EOF
chmod +x "$d/dbus/dbus-send"
code=0
bus > "$d/out" || code=$?
[ "$code" = 3 ] || fail "a bad idle answer did not exit 3 (exited $code)"
[ "$(cat "$d/out")" = 0 ] || fail "a bad idle answer did not read as 0"

# logind, and no Hyprland answer behind it.
logind() { PATH=$d/nobus:$d/logind:$d/nologind:$d/nohypr:$tools "$share/reflex-gate-idle" "$@"; }

# logind's IdleSinceHint is a microsecond timestamp: now minus it is seconds.
now=$(date +%s)
SINCE=$(((now - 125) * 1000000)) XDG_SESSION_ID=51 logind > "$d/out" ||
  fail "reflex-gate-idle failed on logind's answer"
idle=$(cat "$d/out")
case $idle in
  1[12][0-9]) ;;
  *) fail "logind's IdleSinceHint was not read as seconds (said $idle)" ;;
esac

# No XDG_SESSION_ID: the session listed for this user is the one asked about.
(
  unset XDG_SESSION_ID
  SINCE=$(((now - 300) * 1000000)) logind
) > "$d/out" || fail "reflex-gate-idle failed without XDG_SESSION_ID"
idle=$(cat "$d/out")
case $idle in
  29[5-9] | 30[0-5]) ;;
  *) fail "the listed session's idle time was not read (said $idle)" ;;
esac

# IdleHint is only yes or no. yes answers with the away threshold (what the
# rule waits for); no is not an answer, because nothing on Hyprland ever sets it
# -- so it falls through to the screens, and with no answer behind it that is 0
# and exit 3, never "you are here". A threshold under reflexd's floor is raised
# to it.
SINCE=0 HINT=yes XDG_SESSION_ID=51 logind > "$d/out" || fail "reflex-gate-idle failed on IdleHint=yes"
[ "$(cat "$d/out")" = 600 ] || fail "IdleHint=yes did not answer with the default threshold"
SINCE=0 HINT=yes XDG_SESSION_ID=51 logind 120 > "$d/out" || fail "reflex-gate-idle failed on a given threshold"
[ "$(cat "$d/out")" = 120 ] || fail "IdleHint=yes did not answer with the away threshold it was given"
SINCE=0 HINT=yes XDG_SESSION_ID=51 logind 5 > "$d/out" || fail "reflex-gate-idle failed on a threshold under 30"
[ "$(cat "$d/out")" = 30 ] || fail "a threshold under reflexd's floor was not raised to 30"
code=0
SINCE=0 HINT=no XDG_SESSION_ID=51 logind > "$d/out" 2> /dev/null || code=$?
[ "$code" = 3 ] || fail "IdleHint=no was taken as an answer (exited $code)"
[ "$(cat "$d/out")" = 0 ] || fail "IdleHint=no did not read as 0"

# Hyprland's screens are the last source: DPMS off everywhere is away, a screen
# still on is you here, and one of several still on wins. hyprctl prints compact
# JSON, so these fixtures do too (no space after the colon).
hypr() { PATH=$d/nobus:$d/hypr:$d/nologind:$d/nohypr:$tools "$share/reflex-gate-idle" "$@"; }
DPMS=false hypr > "$d/out" || fail "reflex-gate-idle failed with every screen off"
[ "$(cat "$d/out")" = 600 ] || fail "every screen off did not answer with the away threshold"
DPMS=false hypr 120 > "$d/out" || fail "reflex-gate-idle failed with a given threshold"
[ "$(cat "$d/out")" = 120 ] || fail "every screen off did not answer with the threshold it was given"
DPMS=true hypr > "$d/out" || fail "reflex-gate-idle failed with the screen on"
[ "$(cat "$d/out")" = 0 ] || fail "a screen that is still on did not read as 0"
cat > "$d/hypr/hyprctl" <<'EOF'
#!/bin/sh
printf '[{"name":"eDP-1","dpmsStatus":true},{"name":"DP-1","dpmsStatus":false}]\n'
EOF
chmod +x "$d/hypr/hyprctl"
hypr > "$d/out" || fail "reflex-gate-idle failed with one screen of two on"
[ "$(cat "$d/out")" = 0 ] || fail "a screen of two still on did not read as 0"

# The spacing jq would print answers the same way, so a pretty-printed monitor
# list is not a source that silently stops working.
cat > "$d/hypr/hyprctl" <<'EOF'
#!/bin/sh
printf '[{"name":"eDP-1","dpmsStatus": false}]\n'
EOF
chmod +x "$d/hypr/hyprctl"
hypr 120 > "$d/out" || fail "reflex-gate-idle failed on a spaced monitor list"
[ "$(cat "$d/out")" = 120 ] || fail "a spaced monitor list did not read as every screen off"

# logind answering "no" (what it always says on Hyprland, which never sets its
# idle hint) with every screen off: the screens answer, and the away rule trips
# instead of Peek showing Present for ever.
both() { PATH=$d/nobus:$d/logind:$d/hypr:$tools "$share/reflex-gate-idle" "$@"; }
cat > "$d/hypr/hyprctl" <<'EOF'
#!/bin/sh
printf '[{"name":"eDP-1","dpmsStatus":%s},{"name":"DP-1","dpmsStatus":%s}]\n' "${DPMS:-true}" "${DPMS:-true}"
EOF
chmod +x "$d/hypr/hyprctl"
SINCE=0 HINT=no XDG_SESSION_ID=51 DPMS=false both > "$d/out" ||
  fail "reflex-gate-idle failed on IdleHint=no with every screen off"
[ "$(cat "$d/out")" = 600 ] || fail "IdleHint=no did not fall through to Hyprland's screens"
SINCE=0 HINT=no XDG_SESSION_ID=51 DPMS=false both 120 > "$d/out" ||
  fail "reflex-gate-idle failed on IdleHint=no with a given threshold"
[ "$(cat "$d/out")" = 120 ] || fail "IdleHint=no did not answer with the threshold it was given"
SINCE=0 HINT=no XDG_SESSION_ID=51 DPMS=true both > "$d/out" ||
  fail "reflex-gate-idle failed on IdleHint=no with the screens on"
[ "$(cat "$d/out")" = 0 ] || fail "IdleHint=no with the screens on did not read as 0"

# A logind that answers neither property is no source at all: 0 and exit 3.
code=0
SINCE=0 HINT=maybe XDG_SESSION_ID=51 logind > "$d/out" 2> /dev/null || code=$?
[ "$code" = 3 ] || fail "an unanswered idle time did not exit 3 (exited $code)"
[ "$(cat "$d/out")" = 0 ] || fail "an unanswered idle time did not read as 0"

echo "test-gate-hooks: ok"
