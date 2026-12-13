#!/bin/sh
# Test linux/bin/reflex-rail-sync with a fake shell: it installs the plugin
# without its tests, restarts only when the code changed, and when a build
# does not load it puts the one it replaced back and says so, so the rail
# never stays off the bar. The fake shell's restart loads whatever
# reflex.rail holds, 0.3 s later as a real one, unless its Service.qml says
# BROKEN: then it logs the load error to a fake journal, unless QUIET (a
# shell that logs nothing).
# shellcheck disable=SC2015 # `check && check || fail`: fail exits
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-rail-sync

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
repo=$d/repo
mkdir -p "$repo/linux/bin" "$repo/linux/plugin/reflex.rail/tests" "$d/bin" "$d/home"
cp "$subject" "$repo/linux/bin/reflex-rail-sync"
printf '{"id":"reflex.rail"}\n' > "$repo/linux/plugin/reflex.rail/manifest.json"
printf 'unit\n' > "$repo/linux/plugin/reflex.rail/tests/x.test.mjs"
export HOME="$d/home" XDG_CONFIG_HOME="$d/cfg" XDG_STATE_HOME="$d/state" LOG="$d/log" LIVE="$d/live" LIVE_NO_SCREENS="$d/live_no_screens" JOURNAL="$d/journal" REFLEX_SYNC_WAIT=3
: > "$JOURNAL"
: > "$LIVE_NO_SCREENS"
export PATH="$d/bin:$PATH"
plugin=$XDG_CONFIG_HOME/omarchy/plugins/reflex.rail

cat > "$d/bin/omarchy-shell" <<'EOF'
#!/bin/sh
case "$1 $2" in
  "shell ping") exit 0 ;;
  "reflex.rail dump")
    [ -s "$LIVE" ] || exit 1
    if [ -s "$LIVE_NO_SCREENS" ]; then
      printf '{"build":"%s","screens":{}}\n' "$(cat "$LIVE")"
    else
      printf '{"build":"%s","screens":{"DP-1":1}}\n' "$(cat "$LIVE")"
    fi
    ;;
  *) exit 2 ;;
esac
EOF
cat > "$d/bin/omarchy-restart-shell" <<'EOF'
#!/bin/sh
echo restart >> "$LOG"
# The shell loads every folder here; a second reflex.rail would clash.
ls "$XDG_CONFIG_HOME/omarchy/plugins" | grep -vx reflex.rail | sed 's/^/loaded extra /' >> "$LOG"
p=$XDG_CONFIG_HOME/omarchy/plugins/reflex.rail
if grep -q BROKEN "$p/Service.qml" 2> /dev/null; then
  : > "$LIVE"
  : > "$LIVE_NO_SCREENS"
  [ -n "${QUIET:-}" ] || printf '\033[33m WARN\033[0m qml: service plugin load failed for reflex.rail: %s/Service.qml:24:12: Illegal method name\n' "$p" >> "$JOURNAL"
elif grep -q WIDGET_BROKEN "$p/Service.qml" "$p/BarWidget.qml" 2> /dev/null; then
  : > "$LIVE"
  printf '1\n' > "$LIVE_NO_SCREENS"
  b=$(cat "$p/.build")
  printf '\033[33m WARN\033[0m qml: Plugin widget reflex.rail failed: qs://%s/BarWidget.qml:606:3: Type Inbox unavailable\nqs://%s/Inbox.qml:748:17: Invalid property assignment: "data" is a read-only property\n' "$p" "$p" >> "$JOURNAL"
  (sleep 0.1 && printf '%s\n' "$b" > "$LIVE") > /dev/null 2>&1 &
elif [ -n "${STALE_OLD_ERR:-}" ]; then
  : > "$LIVE"
  : > "$LIVE_NO_SCREENS"
  b=$(cat "$p/.build")
  printf '\033[33m WARN\033[0m qml: Plugin widget reflex.rail failed: qs://%s/BarWidget.qml:606:3: Type Inbox unavailable\nqs://%s/Inbox.qml:748:17: Invalid property assignment: "data" is a read-only property\n' "$p" "$p" >> "$JOURNAL"
  printf '  INFO: Launching config: "/usr/share/omarchy/shell/shell.qml"\n' >> "$JOURNAL"
  (sleep 0.6 && printf '%s\n' "$b" > "$LIVE") > /dev/null 2>&1 &
else
  : > "$LIVE"
  : > "$LIVE_NO_SCREENS"
  b=$(cat "$p/.build")
  (sleep 0.3 && printf '%s\n' "$b" > "$LIVE") > /dev/null 2>&1 &
fi
EOF
# A journal of lines; the cursor is the line count.
cat > "$d/bin/journalctl" <<'EOF'
#!/bin/sh
case "$*" in
  *--show-cursor*) echo "-- cursor: $(wc -l < "$JOURNAL")" ;;
  *--after-cursor=*) c=$(printf '%s\n' "$*" | sed 's/.*--after-cursor=\([0-9]*\).*/\1/'); tail -n +"$((c + 1))" "$JOURNAL" ;;
esac
EOF
chmod +x "$d"/bin/*

fail() { echo "FAIL: $1"; echo "--- out"; cat "$d/out" 2> /dev/null; echo "--- log"; cat "$LOG" 2> /dev/null; exit 1; }
restarts() { grep -c '^restart' "$LOG" 2> /dev/null || true; }
sync() { : > "$LOG"; "$repo/linux/bin/reflex-rail-sync" "$@" > "$d/out" 2>&1; }
put() { printf '%s\n' "$1" > "$repo/linux/plugin/reflex.rail/Service.qml"; }

# First install: copied without tests, one restart, running its hash.
put 'good 1'
sync || fail "first install exited $?"
h1=$(cat "$plugin/.build")
[ -n "$h1" ] && [ ! -e "$plugin/tests" ] || fail "installed with tests or no hash"
[ "$(restarts)" = 1 ] && [ "$(cat "$LIVE")" = "$h1" ] || fail "first install: restarts $(restarts)"
grep -qx "reflex-rail-sync: running $h1" "$d/out" || fail "first install did not say running"

# Same code: nothing installed, no restart.
sync || fail "same code exited $?"
[ "$(restarts)" = 0 ] || fail "restarted for unchanged code"

# A bead click's binaries: reflex-open-in, which a click runs, and the
# reflex-attach it runs for the terminal, both from this checkout (a click on
# a missing file queues nothing and the rail looks dead).
mkdir -p "$HOME/.local/share/reflex/bin"
printf '#!/bin/sh\necho old\n' > "$HOME/.local/share/reflex/bin/reflex-attach"
printf '#!/bin/sh\n' > "$repo/linux/bin/reflex-attach"
printf '#!/bin/sh\necho open in\n' > "$repo/linux/bin/reflex-open-in"
sync || fail "bin sync exited $?"
[ -x "$HOME/.local/share/reflex/bin/reflex-open-in" ] || fail "reflex-open-in was not installed beside reflex-attach"
cmp -s "$repo/linux/bin/reflex-attach" "$HOME/.local/share/reflex/bin/reflex-attach" || fail "reflex-attach was not updated"
grep -qx 'reflex-rail-sync: installed reflex-open-in' "$d/out" || fail "the new binary was not reported"
# Same again: neither is copied twice.
sync || fail "second bin sync exited $?"
grep -q 'installed reflex-' "$d/out" && fail "unchanged binaries were installed again"
[ "$(restarts)" = 0 ] || fail "installing the binaries restarted the shell"

# A change that loads: the new hash runs, nothing kept back.
put 'good 2'
sync || fail "good change exited $?"
h2=$(cat "$plugin/.build")
[ "$h2" != "$h1" ] && [ "$(cat "$LIVE")" = "$h2" ] && [ ! -e "$XDG_STATE_HOME/reflex-rail-sync/prev" ] || fail "good change not running, or prev left"

# A change that does not load: exit 1, the last build is back and running,
# after a second restart; nothing extra left in the plugins folder. The
# journal tells within a second, long before the 10 s wait runs out, and the
# shell's error is shown without colour.
put 'BROKEN'
t0=$(date +%s)
if REFLEX_SYNC_WAIT=10 sync; then fail "broken build exited 0"; fi
[ $(($(date +%s) - t0)) -le 3 ] || fail "waited $(($(date +%s) - t0)) s with the error in the journal"
grep -q '^  WARN qml: service plugin load failed for reflex.rail: .*Service.qml:24:12: Illegal method name$' "$d/out" || fail "shell's error not shown plainly"
[ "$(cat "$plugin/.build")" = "$h2" ] && [ "$(cat "$LIVE")" = "$h2" ] || fail "broken build not replaced by $h2"
grep -qx 'good 2' "$plugin/Service.qml" || fail "plugin files are not the good build's"
[ "$(restarts)" = 2 ] || fail "broken build: restarts $(restarts)"
grep -q 'loaded extra' "$LOG" && fail "the shell saw a second plugin folder"
grep -q "did not load" "$d/out" && grep -q "put back $h2, which is running" "$d/out" || fail "broken build: message"
[ "$(ls "$XDG_CONFIG_HOME/omarchy/plugins")" = reflex.rail ] || fail "left $(ls "$XDG_CONFIG_HOME/omarchy/plugins")"

# A shell that logs nothing: found by the wait running out, put back too.
put 'BROKEN quiet'
if QUIET=1 REFLEX_SYNC_WAIT=1 sync; then fail "quiet broken build exited 0"; fi
grep -q 'did not load in 1 s' "$d/out" && grep -q "put back $h2, which is running" "$d/out" || fail "quiet broken build: message"
[ "$(cat "$LIVE")" = "$h2" ] || fail "quiet broken build not replaced"

# A BarWidget crash where Service.qml still answers dump with screens: {}: exit 1 quickly and roll back.
put 'good 2'
printf 'WIDGET_BROKEN\n' > "$repo/linux/plugin/reflex.rail/BarWidget.qml"
t0=$(date +%s)
if REFLEX_SYNC_WAIT=10 sync; then fail "widget broken build exited 0"; fi
[ $(($(date +%s) - t0)) -le 3 ] || fail "waited $(($(date +%s) - t0)) s with widget error in the journal"
grep -q '^  WARN qml: Plugin widget reflex\.rail failed:' "$d/out" || fail "widget failure not shown"
grep -q 'Inbox\.qml:748:17: Invalid property assignment' "$d/out" || fail "Inbox.qml error line not shown"
[ "$(cat "$plugin/.build")" = "$h2" ] && [ "$(cat "$LIVE")" = "$h2" ] || fail "widget broken build not replaced by $h2"
rm -f "$repo/linux/plugin/reflex.rail/BarWidget.qml"

# Stale hot-reload failure logged by the dying old shell before "INFO: Launching config:" must not roll back a good build.
put 'good stale-old-err'
STALE_OLD_ERR=1 sync || fail "stale old error caused rollback"
h_stale=$(cat "$plugin/.build")
[ "$(cat "$LIVE")" = "$h_stale" ] || fail "stale old error prevented new build from going live"
grep -qx "reflex-rail-sync: running $h_stale" "$d/out" || fail "stale old error did not report running $h_stale"

# The next good change installs over it as usual.
put 'good 3'
sync || fail "good change after a rollback exited $?"
[ "$(cat "$LIVE")" = "$(cat "$plugin/.build")" ] || fail "good 3 not running"

# Broken with nothing before it: exit 1, says there is nothing to put back.
rm -rf "$XDG_CONFIG_HOME" "$XDG_STATE_HOME"
: > "$LIVE"
put 'BROKEN'
if sync; then fail "fresh broken build exited 0"; fi
grep -q 'nothing to put back' "$d/out" || fail "fresh broken build: message"

# --no-wait installs and restarts nothing.
put 'good 4'
sync --no-wait || fail "--no-wait exited $?"
[ "$(restarts)" = 0 ] && grep -qx 'good 4' "$plugin/Service.qml" || fail "--no-wait"

# Installed layout ($share/bin/reflex-rail-sync + $share/plugin/reflex.rail, no linux/ checkout).
inst=$d/share
mkdir -p "$inst/bin" "$inst/plugin/reflex.rail"
cp "$subject" "$inst/bin/reflex-rail-sync"
cp "$repo/linux/plugin/reflex.rail/manifest.json" "$inst/plugin/reflex.rail/"
printf 'installed build\n' > "$inst/plugin/reflex.rail/Service.qml"
: > "$LOG"
"$inst/bin/reflex-rail-sync" > "$d/out" 2>&1 || fail "installed layout sync exited $?"
grep -qx 'installed build' "$plugin/Service.qml" || fail "installed layout did not copy plugin"
[ "$(cat "$LIVE")" = "$(cat "$plugin/.build")" ] || fail "installed layout build not running"

echo "test-rail-sync: ok"
