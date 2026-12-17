#!/bin/sh
# Test linux/bin/reflex-web with fake curl and Omarchy launchers: it focuses
# an open window without minting a grant, opens a new one on a single-use
# grant (at the base reflexd names when it names one), never puts the token in
# an argument, and says so when reflexd is down or answers with something that
# isn't a grant. Then linux/bin/reflex-tailscale with a fake tailscale: the
# tailnet is read, Serve is inspected before it is touched, only a free port is
# taken, only Reflex's port is removed, and the fixable states say what to fix
# (an unreadable Serve status refuses instead of taking 443). reflexd's bind
# decides which addresses the base may use: a loopback bind reaches no phone
# over plain http, so the tailnet name and the LAN IP are not offered there and
# --check says so instead of promising a dead link.
#
# --pane PANE opens the page's terminal on that pane, beside the single-use
# grant, in a window of its own (a pane on another machine is sent here by
# reflex-attach, OptimisticEcho-1.0), and refuses anything the rail would not
# take as a pane. The page opens it only behind the rail's own pane check.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-web

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/data"
export REFLEX_DATA="$d/data" LOG="$d/log"
export PATH="$d/bin:$PATH"
: > "$LOG"
printf '# settings\nREFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"
grant=0123456789abcdef0123456789abcdef

cat > "$d/bin/curl" <<EOF
#!/bin/sh
echo "curl \$* | \$(cat)" >> "\$LOG"
[ -n "\${STUB_DOWN:-}" ] && exit 7
case "\$*" in *auth/grant*) [ -n "\${STUB_REFUSED:-}" ] && exit 22 ;; esac
if [ -n "\${STUB_BASE:-}" ]; then
  printf '{"ok":true,"grant":"%s","baseUrl":"%s"}' "\${STUB_GRANT:-$grant}" "\$STUB_BASE"
else
  printf '{"ok":true,"grant":"%s"}' "\${STUB_GRANT:-$grant}"
fi
EOF
cat > "$d/bin/omarchy-launch-or-focus" <<'EOF'
#!/bin/sh
echo "focus $*" >> "$LOG"
[ -n "${STUB_OPEN:-}" ] && exit 0
shift 2
exec "$@"
EOF
cat > "$d/bin/omarchy-webapp-window-class" <<'EOF'
#!/bin/sh
echo "chrome:$1"
EOF
# What linux/bin/reflex-tailscale last found: the focus path reads this base so
# an open window is matched by the class it was opened with (Tailnet-1.0).
printf '{"at":1,"state":"on","host":"box.tailnet-abc.ts.net","base":"https://box.tailnet-abc.ts.net:8443"}\n' \
  > "$d/data/tailscale.json"
for t in omarchy-launch-webapp omarchy-notification-send reflex-tailscale; do
  # shellcheck disable=SC2016 # $* and $LOG expand in the fake, not here
  printf '#!/bin/sh\necho "%s $*" >> "$LOG"\n' "$t" > "$d/bin/$t"
done
chmod +x "$d"/bin/*

fail() { echo "FAIL: $1"; echo "--- log"; cat "$LOG"; exit 1; }
count() { grep -c "$1" "$LOG" || true; }
reset() { : > "$LOG"; }

# No window yet: launch-or-focus on the web app's class, which reruns it with
# --open; that mints a grant and opens a URL with it, on this port.
"$subject" || fail "open exited $?"
grep -q "^focus chrome:https://box.tailnet-abc.ts.net:8443/ -- $subject --open\$" "$LOG" || fail "focus call"
[ "$(count '^curl')" = 1 ] || fail "expected one grant request"
grep -q '^curl .*http://127.0.0.1:47999/api/auth/grant' "$LOG" || fail "grant url"
grep -q 'X-Reflex-Token: tok123' "$LOG" || fail "token header on stdin"
grep -qx "omarchy-launch-webapp https://box.tailnet-abc.ts.net:8443/?g=$grant" "$LOG" || fail "opened url"

# A pane on another machine opens this page's terminal on that pane
# (OptimisticEcho-1.0): no focus first, because a window of this app cannot be
# told to show another pane, and the pane rides beside the grant in the URL.
reset
"$subject" --pane vps/r7 || fail "machine pane exited $?"
[ "$(count '^focus')" = 0 ] || fail "focused a window instead of opening the pane"
grep -qx "omarchy-launch-webapp https://box.tailnet-abc.ts.net:8443/?g=$grant&pane=vps/r7" "$LOG" ||
  fail "machine pane url"
reset
"$subject" --pane t7 || fail "local pane exited $?"
grep -qx "omarchy-launch-webapp https://box.tailnet-abc.ts.net:8443/?g=$grant&pane=t7" "$LOG" ||
  fail "local pane url"

# Anything but a pane the rail would take is refused before a grant is minted,
# so nothing else can be appended to the URL the browser gets.
reset
if "$subject" --pane '../../etc/passwd' 2> /dev/null; then fail "a traversal pane exited 0"; fi
if "$subject" --pane 'vps/r7;rm -rf x' 2> /dev/null; then fail "a shell word as a pane exited 0"; fi
if "$subject" --pane 2> /dev/null; then fail "--pane with no pane exited 0"; fi
rc=0
"$subject" --pane '' 2> /dev/null || rc=$?
[ "$rc" = 2 ] || fail "--pane '' exited $rc, expected 2"
if "$subject" --wat 2> /dev/null; then fail "an unknown option exited 0"; fi
[ "$(count '^curl')" = 0 ] || fail "minted a grant for a bad pane"
[ "$(count '^omarchy-launch-webapp')" = 0 ] || fail "opened a bad pane"

# reflexd names the base in the grant's baseUrl (main.ts:1843): a real host wins,
# a loopback or unusable answer falls to the tailnet name reflex-tailscale knows,
# and loopback is only for a machine no phone can reach (Tailnet-1.0).
reset
STUB_BASE=https://elsewhere.example "$subject" --open || fail "daemon base exited $?"
grep -qx "omarchy-launch-webapp https://elsewhere.example/?g=$grant" "$LOG" || fail "opened the daemon base"
reset
STUB_BASE='file:///etc/passwd' "$subject" --open || fail "bad scheme exited $?"
grep -qx "omarchy-launch-webapp https://box.tailnet-abc.ts.net:8443/?g=$grant" "$LOG" || fail "opened a non-http base"
reset
STUB_BASE='https://x.example/?q=1' "$subject" --open || fail "query base exited $?"
grep -qx "omarchy-launch-webapp https://box.tailnet-abc.ts.net:8443/?g=$grant" "$LOG" || fail "opened a base with a query"
reset
STUB_BASE=http://127.0.0.1:47999 "$subject" --open || fail "loopback base exited $?"
grep -qx "omarchy-launch-webapp https://box.tailnet-abc.ts.net:8443/?g=$grant" "$LOG" || fail "kept a loopback base over the tailnet name"
reset
mv "$d/data/tailscale.json" "$d/data/tailscale.off"
"$subject" --open || fail "no tailnet exited $?"
grep -qx "omarchy-launch-webapp http://127.0.0.1:47999/?g=$grant" "$LOG" || fail "opened loopback with no tailnet"
reset
printf '{"at":1,"state":"serve-off","base":"http://box.tailnet-abc.ts.net:47999"}\n' > "$d/data/tailscale.json"
"$subject" --open || fail "serve-off exited $?"
grep -qx "omarchy-launch-webapp http://127.0.0.1:47999/?g=$grant" "$LOG" || fail "opened a serve-off base"
grep -v '^curl' "$LOG" | grep -q tok123 && fail "token in an argument"
grep '^curl' "$LOG" | cut -d'|' -f1 | grep -q tok123 && fail "token in curl argv"

# Window already open: focus only, no grant minted.
reset
STUB_OPEN=1 "$subject" || fail "focus exited $?"
[ "$(count '^focus')" = 1 ] || fail "expected a focus call"
[ "$(count '^curl')" = 0 ] || fail "minted a grant for an open window"
[ "$(count '^omarchy-launch-webapp')" = 0 ] || fail "opened a second window"

# reflexd down: one notification, nothing opened, nonzero exit.
reset
if STUB_DOWN=1 "$subject" --open 2>/dev/null; then fail "down exited 0"; fi
[ "$(count '^omarchy-notification-send')" = 1 ] || fail "expected one notification"
grep -q 'not running' "$LOG" || fail "notification text"
[ "$(count '^omarchy-launch-webapp')" = 0 ] || fail "opened with reflexd down"

# Up but refusing the token: says so, not "not running".
reset
if STUB_REFUSED=1 "$subject" --open 2>/dev/null; then fail "refused exited 0"; fi
grep -q 'refused its token' "$LOG" || fail "refused: wrong notification"
! grep -q 'not running' "$LOG" || fail "refused: said not running"
[ "$(count '^omarchy-launch-webapp')" = 0 ] || fail "opened with the token refused"
! grep -q 'omarchy-notification-send.*tok123' "$LOG" || fail "token in the notification"

# Anything but 32 hex digits is refused, never opened.
reset
if STUB_GRANT='abc";rm -rf x;"' "$subject" --open 2>/dev/null; then fail "bad grant exited 0"; fi
[ "$(count '^omarchy-launch-webapp')" = 0 ] || fail "opened a bad grant"

# web/ is shipped to the Mac app as well (scripts/build-app.sh copies it), so
# the Permission Guard's Settings section has to hang off the platform check: a
# Mac that sees it would offer knobs it does not have.
! grep -qF 'isLinuxHost' web/app.js || fail "web/app.js still gates Linux UI on browser user-agent"
grep -qF "if (wants('guard') && linuxHubHere())" web/app.js || fail "the Permission Guard section is not gated on linuxHubHere()"
# Opening Settings reads the Guard only on Linux (the settings branch also
# reads rows every platform has, so the check sits on the call itself).
grep -qF 'if (linuxHubHere()) void loadGate()' web/app.js || fail "the Permission Guard is read on non-Linux hubs"
# The guard's pane after the Mac's RoutingPane (2.1, 2.4, 2.5, 2.6, 3.1): the
# three mode cards each with its own words, the Off/Active/Shadow and
# Present/Away pills, every TUI undo step, and the decisions list with its
# total, its Deferred only filter, a refresh, Show all and expandable rows.
grep -qF 'class="gate-mode"' web/app.js || fail "the guard has no mode cards"
grep -qF 'overrides cautious harness blocks' web/app.js || fail "the Intent-aligned card says no more than its name"
! grep -qF "seg('data-gate-mode'" web/app.js || fail "the modes are a plain segmented control, not the Mac's cards"
grep -qF 'gate-pills' web/app.js || fail "the guard header shows no Off/Active/Shadow pill"
grep -qF "st.isAway ? 'Away' : 'Present'" web/app.js || fail "the guard header never says Away or Present"
grep -qF 'Switches to Away after' web/app.js || fail "When away never says when it switches"
grep -qF "['5000', '5 s']" web/app.js || fail "the TUI undo delay stops short of the Mac's five seconds"
grep -qF '/api/gate/log?limit=50' web/app.js || fail "Recent decisions reads fewer than the last 50"
grep -qF '&verdict=defer,reject_hard' web/app.js || fail "Deferred only does not use the log's verdict filter"
for attr in data-gate-filter data-gate-refresh data-gate-showall data-gate-expand; do
  grep -qF "$attr" web/app.js || fail "Recent decisions has no $attr"
done
grep -qF 'setInterval(() => void loadGate(), 4000)' web/app.js || fail "the guard is not re-read every 4 s while it is on"
grep -qF 'linuxHubHere() && gatePaneVisible()' web/app.js || fail "gateLoop is not gated on linuxHubHere(), authed, and the Guard pane"
grep -qF 'if (gatePaneVisible() && gateSnapshot() !== before) render()' web/app.js || fail "loadGate re-renders unchanged state or other Settings panes"
grep -qF 'class="pref-row gate-stack"' web/app.js || fail "When away and TUI undo delay do not stack on narrow panes"
grep -qF '.pref-row.gate-stack {' web/styles.css || fail "web/styles.css lacks .pref-row.gate-stack"
grep -qF '.pref-row.gate-decision {' web/styles.css || fail "web/styles.css lets .pref-row override .gate-decision"
awk '/gateNote \? /{n=NR} /Hard-blocked destructive commands/{d=NR} END{exit !(n && d && d - n <= 2)}' web/app.js ||
  fail "gateNote is hidden inside the k.mode === off branch"

# Settings is a System Settings-style pane window (SettingsView-1.3): the
# shared page loads the pane registry before app.js, and app.js draws the
# sidebar, its search and the back/forward steps from it.
grep -qF '<script src="/settings-panes.js"></script>' web/index.html || fail "index.html does not load the settings pane registry"
awk '/settings-panes.js/{s=NR} /src="\/app.js"/{a=NR} END{exit !(s && a && s < a)}' web/index.html ||
  fail "settings-panes.js loads after app.js"
grep -qF 'data-set-pane=' web/app.js || fail "no settings pane sidebar"
grep -qF 'data-set-search' web/app.js || fail "no settings search"
grep -qF 'data-set-back' web/app.js || fail "no settings back step"
grep -qF 'data-set-forward' web/app.js || fail "no settings forward step"
# Every pane the Mac has is in the registry and draws something: a section
# dropped in a split would leave a blank window.
for pane in general rail terminal routing projects machines profiles phone setup about guard; do
  grep -qF "id: '$pane'" web/settings-panes.js || fail "pane $pane is missing from the registry"
  grep -qF "wants('$pane')" web/app.js || fail "pane $pane draws no section"
done
# Sidebar keeps every pane in the DOM with hidden toggled so clearing search
# after a re-render restores the other panes.
grep -Eq '(rx\.PANES|panes)\.map\(row\)' web/app.js || fail "settings sidebar drops filtered panes from the DOM"
grep -qF "ids.has(p.id) ? '' : ' hidden'" web/app.js || fail "settings sidebar does not preserve filtered panes via hidden"
# Scan now calls reflexd's /api/reindex instead of copying read-only reflex-scan,
# and Rail never offers the repo-only reflex-rail-sync path.
grep -qF "api('/api/reindex'" web/app.js || fail "Projects Scan now does not call /api/reindex"
! grep -qF 'bin/reflex-rail-sync' web/app.js || fail "Rail offers nonexistent installed reflex-rail-sync"
! grep -qF 'bin/reflex-scan' web/app.js || fail "Projects offers read-only reflex-scan as Scan now"
# Keep awake is Linux-only and must stay hidden on a Mac.
grep -qF "if (linuxHubHere() && wants('general'))" web/app.js || fail "Keep awake section is not gated on linuxHubHere()"

# --tab foryou opens a new window on the For You tab, never focuses another
# one, and takes nothing else.
: > "$LOG"
sh "$subject" --tab foryou > /dev/null 2>&1 || fail "--tab foryou exited $?"
grep -q "omarchy-launch-webapp http://127.0.0.1:47999/?g=$grant#foryou" "$LOG" || fail "no For You url: $(cat "$LOG")"
if grep -q '^focus' "$LOG"; then fail "--tab focused another window"; fi
if sh "$subject" --tab 'x#y' > /dev/null 2>&1; then fail "--tab took a free word"; fi

# A pane on another machine is opened in this page by reflex-attach
# (OptimisticEcho-1.0): reflex-web passes it as pane=<pane> beside the grant, and
# the page opens it only when it is a pane the rail would take.
grep -qF "const paneLink = GATE_PANE.test(paneQS) ? paneQS : ''" web/app.js ||
  fail "a machine's pane is not checked against the rail's pane shape"
grep -qF 'openSession(paneLink)' web/app.js || fail "a machine's pane is not opened in the terminal"

# The For You feed's keys are the Mac InboxView's (G-feed-keys): run the
# sandboxed web/app.js behavioral suite covering Enter, 1-9, e, Escape unwind
# (reply focus -> comments -> HUD -> exit, plus fullscreen grace), modifier
# guards, open overlays, and in-place data-pane reconciliation.
node linux/tests/feed-keys.test.mjs || fail "feed keyboard shortcuts"
node linux/tests/feed-compose.test.mjs || fail "feed composer states and held video bar"
node linux/tests/agents-tab.test.mjs || fail "agents tab grouping, starting, and fleet summary"
# The secret-prompt check reads the row by character, as the Mac does
# (OptimisticEcho-1.8): a wide glyph or an emoji before a marker must not
# shorten the inspected prefix.
node linux/tests/optimistic-echo.test.mjs || fail "optimistic echo secret-prompt check"
# A link in an agent's output opens on a click, an OSC 8 hyperlink or a URL
# printed plain (AgentPopout-2.3): web/links.js holds the Mac's rules for both
# (its row/column reading, the punctuation after a link, and the schemes that
# open), and term.js asks it for the cell a tap lands on.
node linux/tests/term-links.test.mjs || fail "terminal link rules"
# A stream's sound starts on the first key or click (DesktopsPanel-2.3): the
# stream window comes from window.open, so Chromium counts no gesture in it and
# voxl's AudioContext stays suspended. voxl-overlay.js tracks the contexts voxl
# builds, starts them on a trusted gesture anywhere on the page, and the overlay
# says why the sound is off until then.
node linux/tests/voxl-sound.test.mjs || fail "stream sound starts on the first key or click"
# The web-links addon is vendored beside the other addons, so the page needs no
# CDN under the served CSP; a page that names it and a folder without it would
# leave a URL printed on a row with no underline and no hand.
grep -qx '<script src="/xterm-addon-web-links-0.13.0.js"></script>' web/index.html ||
  fail "the web page does not load the vendored web-links addon"
[ -s web/xterm-addon-web-links-0.13.0.js ] || fail "the web-links addon is not vendored in web/"
grep -qF "window.WebLinksAddon.WebLinksAddon" web/term.js ||
  fail "the terminal never loads the web-links addon"
grep -qF "registerLinkProvider" web/xterm-addon-web-links-0.13.0.js ||
  fail "the vendored web-links addon is not the addon (no link provider in it)"

# The Ask bar's chord on Linux (SettingsView-1.4, Hotkey-1.1/1.2): Settings
# reads ask-key, which install.sh records and links into web/, and prints the
# exact o.bind line for ~/.config/hypr/bindings.lua. The card hangs off the
# Linux install marker, so the Mac app's copy of web/ never shows it.
grep -qF "fetch('ask-key', {cache: 'no-store'})" web/app.js || fail "web Settings does not read ask-key"
grep -qF 'function renderAskHotkeySection(' web/app.js || fail "no Ask hotkey card"
grep -qF 'renderAskHotkeySection(askBound, true)' web/app.js ||
  fail "the Rail pane does not draw the Ask bar row in its In the bar card"
grep -qF "h += askRow ? '' : renderAskHotkeySection(askBound)" web/app.js ||
  fail "the Rail pane does not fall back to the Ask bar card when no bind is recorded"
grep -qF "On a Mac the rail is the tab at the right edge of the screen" web/app.js ||
  fail "the Ask bar card is not behind the Linux-only rail pane"
grep -qF 'ipc = "reflex.rail.ask"' web/app.js || fail "the card does not print the bind line"

echo "ok: reflex-web"

# reflex-tailscale: the tailnet is read from tailscaled (never guessed from an
# interface), Serve is inspected before it is touched, only the first free port
# of 443, 8443, 10000 is taken, --off removes only Reflex's own port, and the
# four fixable states say what to fix. A fake tailscale stands in for the real
# one: this box has /usr/bin/tailscale and must not be asked anything. It
# answers from JSON fixtures in $d/ts, so each scenario writes a file instead
# of quoting JSON into an environment variable.
helper=$PWD/linux/bin/reflex-tailscale
mkdir -p "$d/tsbin" "$d/ts"
printf 'REFLEX_PORT=47824\n' > "$d/ts/reflexd.env"
LOG="$d/ts.log"
TS_LOG="$LOG"
TS_STATUS_FILE=$d/ts/status.json
TS_SERVE_FILE=$d/ts/serve.json
TS_SERVE_FAIL_FILE=$d/ts/serve-fail
TS_SERVE_UNREADABLE=$d/ts/serve-unreadable
export LOG TS_LOG TS_STATUS_FILE TS_SERVE_FILE TS_SERVE_FAIL_FILE TS_SERVE_UNREADABLE
: > "$TS_STATUS_FILE"
: > "$TS_SERVE_FILE"
: > "$TS_SERVE_FAIL_FILE"
: > "$TS_SERVE_UNREADABLE"
status_json() { printf '%s\n' "$1" > "$TS_STATUS_FILE"; }
serve_json() { printf '%s\n' "$1" > "$TS_SERVE_FILE"; }
serve_fail() { printf '%s\n' "$1" > "$TS_SERVE_FAIL_FILE"; }
serve_unreadable() { printf 'x\n' > "$TS_SERVE_UNREADABLE"; }
cat > "$d/tsbin/tailscale" <<'EOF'
#!/bin/sh
echo "tailscale $*" >> "$TS_LOG"
case "$*" in
  'status --json') cat "$TS_STATUS_FILE" 2> /dev/null ;;
  'serve status --json')
    if [ -s "$TS_SERVE_UNREADABLE" ]; then
      exit 1
    fi
    cat "$TS_SERVE_FILE" 2> /dev/null ;;
  'serve --bg --yes '*)
    if [ -s "$TS_SERVE_FAIL_FILE" ]; then
      cat "$TS_SERVE_FAIL_FILE" >&2
      exit 1
    fi
    ;;
  'serve --https='*' off') ;;
esac
exit 0
EOF
chmod +x "$d/tsbin/tailscale"
# This box's LAN, deterministically: lan_ip asks `ip -4 route get 1.1.1.1`.
cat > "$d/tsbin/ip" <<'EOF'
#!/bin/sh
echo '1.1.1.1 via 192.168.1.1 dev wlan0 src 192.168.1.42 uid 1000'
EOF
chmod +x "$d/tsbin"/*

status_json '{"BackendState":"Running","TUN":true,"Self":{"DNSName":"box.tail.ts.net.","TailscaleIPs":["100.64.0.5","fd7a::1"]}}'
serve_json '{"TCP":{},"Web":{"box.tail.ts.net:8443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:47824"}}}}}'
run_helper() { PATH=$d/tsbin:$PATH REFLEX_DATA=$d/ts "$helper" "$@"; }

# An existing handler for reflexd: reuse it, do not run serve again.
reset
out=$(run_helper --status) || fail "ts status exited $?"
printf '%s\n' "$out" | grep -qx 'Tailscale HTTPS: https://box.tail.ts.net:8443' || fail "ts https line"
printf '%s\n' "$out" | grep -qx 'Tailscale: box.tail.ts.net (100.64.0.5)' || fail "ts host line"
jq -e '.state == "on" and .base == "https://box.tail.ts.net:8443" and .host == "box.tail.ts.net" and .ip == "100.64.0.5"' \
  "$d/ts/tailscale.json" > /dev/null || fail "ts state json"
[ "$(count '^tailscale serve ')" = 1 ] || fail "ts status changed serve"
[ "$(run_helper --base)" = https://box.tail.ts.net:8443 ] || fail "ts base"

# 443 belongs to another service: take 8443, and only that port.
reset
serve_json '{"TCP":{"443":{"HTTPS":true}}}'
out=$(run_helper --on) || fail "ts on exited $?"
grep -qx 'tailscale serve --bg --yes --https=8443 http://127.0.0.1:47824' "$LOG" || fail "ts serve args"
printf '%s\n' "$out" | grep -q 'https://box.tail.ts.net:8443' || fail "ts on line"
jq -e '.state == "on" and .port == 8443' "$d/ts/tailscale.json" > /dev/null || fail "ts on json"

# Every preferred port taken: say so and take nothing.
reset
serve_json '{"TCP":{"443":{},"8443":{},"10000":{}}}'
if run_helper --on 2> "$d/ts.err"; then fail "ts ports-taken exited 0"; fi
grep -q 'already in use' "$d/ts.err" || fail "ts ports-taken message"
[ "$(count '^tailscale serve --bg')" = 0 ] || fail "ts ran serve with every port taken"

# No MagicDNS: the phone name would not resolve, so say what to enable.
serve_json '{}'
status_json '{"BackendState":"Running","Self":{"DNSName":"","TailscaleIPs":["100.64.0.5"]}}'
if run_helper --on 2> "$d/ts.err"; then fail "ts no-magicdns exited 0"; fi
grep -q 'MagicDNS' "$d/ts.err" || fail "ts magicdns message"
jq -e '.state == "no-magicdns"' "$d/ts/tailscale.json" > /dev/null || fail "ts magicdns state"

# tailscale serve refuses because certificates are off: the Mac's sentence.
status_json '{"BackendState":"Running","Self":{"DNSName":"box.tail.ts.net.","TailscaleIPs":["100.64.0.5"]}}'
serve_fail 'HTTPS is not enabled on your tailnet'
if run_helper --on 2> "$d/ts.err"; then fail "ts no-https exited 0"; fi
grep -q "HTTPS certificates are not enabled" "$d/ts.err" || fail "ts no-https message"
: > "$TS_SERVE_FAIL_FILE"

# Serve status that cannot be read is not an empty Serve config: with no list of
# taken ports, 443 may belong to another service, so --on and --off refuse.
reset
serve_unreadable
if run_helper --on 2> "$d/ts.err"; then fail "ts serve-unreadable exited 0"; fi
grep -q 'Could not read' "$d/ts.err" || fail "ts serve-unreadable message"
jq -e '.state == "serve-unreadable"' "$d/ts/tailscale.json" > /dev/null || fail "ts serve-unreadable state"
if run_helper --off 2> "$d/ts.err"; then fail "ts off serve-unreadable exited 0"; fi
[ "$(count '^tailscale serve --')" = 0 ] || fail "ts touched serve with an unreadable status"
: > "$TS_SERVE_UNREADABLE"

# --off removes Reflex's port only, never the other service's.
reset
serve_json '{"TCP":{"443":{"HTTPS":true}},"Web":{"other.local:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:9000"}}},"box.tail.ts.net:8443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:47824"}}}}}'
out=$(run_helper --off) || fail "ts off exited $?"
grep -qx 'tailscale serve --https=8443 off' "$LOG" || fail "ts off port"
[ "$(count '^tailscale serve --https=')" = 1 ] || fail "ts off touched another port"
printf '%s\n' "$out" | grep -q 'port 8443 removed' || fail "ts off line"

# A turn-off with nothing of Reflex's: no serve command at all.
reset
serve_json '{"TCP":{"443":{"HTTPS":true}}}'
run_helper --off > /dev/null || fail "ts off-empty exited $?"
[ "$(count '^tailscale serve --')" = 0 ] || fail "ts off ran serve with nothing of ours"

# reflexd's bind decides which rungs are reachable. linux/systemd/reflexd.service
# pins REFLEX_BIND=127.0.0.1 and install.sh's env file never overrides it, so on
# the default install neither the tailnet name nor the LAN IP can be opened even
# though both exist (Pairing-1.2); only Serve HTTPS, or userspace tailscaled
# forwarding tailnet connections to localhost, reaches a loopback bind.
mkdir -p "$d/tsbind"
printf 'REFLEX_PORT=47824\nREFLEX_BIND=0.0.0.0\n' > "$d/tsbind/reflexd.env"
run_bind() { PATH=$d/tsbin:$PATH REFLEX_DATA=$d/tsbind "$helper" "$@"; }
serve_json '{}'
status_json '{"BackendState":"Running","TUN":true,"Self":{"DNSName":"box.tail.ts.net.","TailscaleIPs":["100.64.0.5"]}}'
reset
[ "$(run_helper --base)" = http://127.0.0.1:47824 ] || fail "ts loopback bind base"
if run_helper --check > "$d/ts.chk" 2>&1; then fail "ts loopback bind check exited 0"; fi
grep -q 'cannot reach this machine yet' "$d/ts.chk" || fail "ts loopback bind check message"
grep -q 'REFLEX_BIND=0.0.0.0' "$d/ts.chk" || fail "ts loopback bind check hint"
# Same box, bind 0.0.0.0: the tailnet name is the address a phone opens.
[ "$(run_bind --base)" = http://box.tail.ts.net:47824 ] || fail "ts bind 0.0.0.0 base"
run_bind --check || fail "ts bind 0.0.0.0 check"
# No tailnet running, a LAN address and a non-loopback bind: the LAN IP.
status_json '{"BackendState":"Stopped"}'
[ "$(run_bind --base)" = http://192.168.1.42:47824 ] || fail "ts lan base"
run_bind --check || fail "ts lan check"
# The same LAN address beside a loopback bind reaches nothing.
[ "$(run_helper --base)" = http://127.0.0.1:47824 ] || fail "ts lan on loopback bind"
if run_helper --check > /dev/null 2>&1; then fail "ts lan on loopback bind check exited 0"; fi
# Userspace tailscaled: tailnet connections arrive on localhost, so a loopback
# bind is reachable from the tailnet after all.
status_json '{"BackendState":"Running","TUN":false,"Self":{"DNSName":"box.tail.ts.net.","TailscaleIPs":["100.64.0.5"]}}'
[ "$(run_helper --base)" = http://box.tail.ts.net:47824 ] || fail "ts userspace base"
run_helper --check || fail "ts userspace check"

# The helper only reaches a screen if install.sh installs it, links it into
# ~/.local/bin and serves its state file beside the web UI, and a box no phone
# can reach has to say so during install (Pairing-1.3).
grep -Fq 'linux/bin/reflex-tailscale' linux/install.sh || fail "install.sh does not install reflex-tailscale"
# shellcheck disable=SC2016 # the literal $share/$bin are install.sh's
grep -Fq 'ln -sfn "$share/bin/reflex-tailscale" "$bin/reflex-tailscale"' linux/install.sh ||
  fail "install.sh does not link reflex-tailscale into ~/.local/bin"
# shellcheck disable=SC2016
grep -Fq 'ln -sfn ../tailscale.json "$share/web/tailscale.json"' linux/install.sh ||
  fail "install.sh does not serve tailscale.json to the web UI"
grep -Fq 'reflex-tailscale" --check' linux/install.sh ||
  fail "install.sh never says why a phone cannot reach this box"

# Every state the helper writes has to be one web Settings can render: a state
# app.js does not name is dropped by parseTailscale, the row falls to "—" with
# the generic note, and the fix never reaches the screen (Tailnet-1.4,
# SettingsView-3.5). The list drifting cost exactly the fresh-box state: 'off',
# written on every --status run, read "Tailscale is installed but not answering"
# and threw it away. Compare both directions so neither side can grow alone.
helper_states=$(sed -n 's/^[[:space:]]*kind=\([a-z][a-z-]*\)[[:space:]]*$/\1/p' linux/bin/reflex-tailscale | sort -u)
# The declaration is one line today, and a sed address range does not test its
# end address on the line that opened it: that read on past the closing bracket,
# through parseTailscale's `typeof ... 'object'` and `typeof ... 'string'`, and
# reported two states app.js never names. Read to the closing bracket instead, so
# a one-line and a wrapped list both yield exactly the quoted names.
web_states=$(awk '/const TAILSCALE_STATES = \[/{f=1} f{print} f&&/\]/{exit}' web/app.js |
  tr "'" '\n' | sed -n 's/^\([a-z][a-z-]*\)$/\1/p' | sort -u)
[ -n "$helper_states" ] || fail "no states found in reflex-tailscale"
[ -n "$web_states" ] || fail "no states found in web/app.js"
[ "$helper_states" = "$web_states" ] || fail "tailscale states differ: helper [$(printf '%s' "$helper_states" | tr '\n' ' ')]web [$(printf '%s' "$web_states" | tr '\n' ' ')]"
# The state a fresh Linux box is in says what to start, not "Needs a fix".
grep -F "s.state === 'off'" web/app.js | grep -Fq 'Not running' || fail "off state has no label"

echo "ok: reflex-tailscale"
