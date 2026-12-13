#!/bin/sh
# Test linux/bin/reflex-profiles and linux/bin/reflex-settings with a fake
# reflex, reflex-keys, hc and curl: the profiles.json the web Settings page's
# Profiles section reads (this desktop's profiles and defaults, the machines hc
# reaches, which logins work), and the settings.json reflexd reads for new
# work.
set -eu
cd "$(dirname "$0")/../.."
profiles=$PWD/linux/bin/reflex-profiles
settings=$PWD/linux/bin/reflex-settings

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home"
export REFLEX_DATA="$d/data"
# The reflexd user unit exports REFLEX_WEB (%h/.local/share/reflex/web), so a
# shell that has it would send the snapshot this test writes into that real
# install instead of $REFLEX_DATA/web, where the assertions look for it.
unset REFLEX_WEB
export LOG="$d/log"
export PATH="$d/bin:$PATH"
mkdir -p "$d/bin" "$REFLEX_DATA/web" "$HOME"
: > "$LOG"
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47998\n' > "$REFLEX_DATA/reflexd.env"

# One connected machine and one that is away.
cat > "$d/bin/curl" <<'EOF'
#!/bin/sh
echo "curl $* | $(cat)" >> "$LOG"
[ -n "${STUB_NO_DAEMON:-}" ] && exit 7
printf '%s\n' '{"ok":true,"harness":"claude[work]","defaultMachine":"","choices":["claude","claude[work]","claude[tom]","codex[team]","pi"],"defaults":{"claude":"work"},"machines":["vps","t7"],"machineStates":{"vps":"connected","t7":"disconnected"}}'
EOF
cat > "$d/bin/hc" <<'EOF'
#!/bin/sh
echo "hc $*" >> "$LOG"
env | grep -q '^REFLEX_TOKEN=' && echo "hc saw token" >> "$LOG"
if [ "$1 $2" = 'exec --on' ]; then
  case $3 in
    vps) printf 'claude[tom]\tdefault here\ncodex[team]\n'; exit 0 ;;
    *) exit 3 ;;
  esac
fi
exit 1
EOF
cat > "$d/bin/reflex" <<'EOF'
#!/bin/sh
echo "reflex $*" >> "$LOG"
case "$1 $2" in
  'profile ls') printf 'claude[work]\tdefault here\nclaude[tom]\ncodex[team]\n' ;;
  'profile default') echo "here starts as $3" ;;
  *) exit 2 ;;
esac
EOF
cat > "$d/bin/reflex-keys" <<'EOF'
#!/bin/sh
echo "reflex-keys $*" >> "$LOG"
env | grep -q '^REFLEX_TOKEN=' && echo "reflex-keys saw token" >> "$LOG"
if [ "$1 $2" = 'usage --json' ]; then
  case ${KEYS_USAGE:-ok} in
    fail)
      echo "usage failed" >&2
      exit 1
      ;;
    junk)
      echo nope
      exit 0
      ;;
  esac
  printf '%s\n' '[{"profile":"claude[work]","plan":"Max 20x","windows":[{"label":"Week","percent":31,"resetsAt":null},{"label":"5 hours","percent":47,"resetsAt":null}],"at":1700000000000},{"profile":"claude","plan":"Pro","windows":[],"at":1700000000000},{"profile":42,"plan":null,"windows":[],"at":0}]'
  exit 0
fi
[ "$1 $2" = 'status --json' ] || exit 2
printf '%s\n' '[{"profile":"claude[work]","holder":"this desktop","here":"holder","login":"usable","expires":null,"loginEnds":null,"current":[],"behind":[],"warnings":[]},{"profile":"codex[team]","holder":"vps","here":"receiver","login":"placeholder","expires":null,"loginEnds":null,"current":[],"behind":[],"warnings":[]}]'
EOF
chmod +x "$d/bin/curl" "$d/bin/hc" "$d/bin/reflex" "$d/bin/reflex-keys"

fail() {
  echo "FAIL: $1"
  echo "--- log"
  cat "$LOG"
  exit 1
}
count() { grep -c "$1" "$LOG" || true; }
js=$REFLEX_DATA/web/profiles.json

# `reflex settings` and `reflex profiles` exec these two beside the reflex
# command, so both must be executable and both must be installed: a missing
# exec bit or a missing install line is the failure to name here.
for s in "$profiles" "$settings"; do
  [ -x "$s" ] || fail "$s is not executable (chmod 755 it)"
done
grep -q 'linux/bin/reflex-profiles' linux/install.sh || fail "install.sh does not install reflex-profiles"
grep -q 'linux/bin/reflex-settings' linux/install.sh || fail "install.sh does not install reflex-settings"
# The page's Profiles section is drawn only when profiles.json exists (that is
# also how a Mac, which ships web/, shows nothing there), so install.sh has to
# write this desktop's first one, not just install the command.
grep -qF "\"\$share/bin/reflex-profiles\" > /dev/null" linux/install.sh ||
  fail "install.sh does not write the first profiles.json"

# The page's data: this desktop's profiles and default, the machine hc reaches,
# the one that is away, and which logins work.
"$profiles" || fail "reflex-profiles exited $?"
[ -f "$js" ] || fail "no profiles.json"
[ "$(jq -r '.ok' "$js")" = "true" ] || fail "profiles.json: $(cat "$js")"
[ "$(jq -r '.keys.available' "$js")" = "true" ] || fail "reflex-keys wasn't read"
[ "$(jq -r '.logins.rows | length' "$js")" = "2" ] || fail "logins: $(cat "$js")"
[ "$(jq -r '.logins.rows[1].login' "$js")" = "placeholder" ] || fail "a receiver's placeholder login was lost"
[ "$(jq -r '.places[0].name' "$js")" = "" ] || fail "this desktop isn't first"
[ "$(jq -r '.places[0].profiles | join(",")' "$js")" = "claude[work],claude[tom],codex[team]" ] ||
  fail "this desktop's profiles: $(cat "$js")"
[ "$(jq -r '.places[0].defaults.claude' "$js")" = "work" ] || fail "this desktop's claude default"
[ "$(jq -r '.places[1].name' "$js")" = "vps" ] || fail "no vps row: $(cat "$js")"
[ "$(jq -r '.places[1].read' "$js")" = "true" ] || fail "vps should have been read"
[ "$(jq -r '.places[1].defaults.claude' "$js")" = "tom" ] || fail "vps's claude default"
[ "$(jq -r '[.places[] | select(.name == "t7")][0].connected' "$js")" = "false" ] || fail "t7 should be away"
[ "$(count 'hc exec --on vps')" = 1 ] || fail "expected one read on vps"
[ "$(count 'hc exec --on t7')" = 0 ] || fail "read a machine that is away"

# The token is read from the env file for curl only: on curl's stdin, never in
# its arguments, and never in hc's environment.
grep -q 'X-Reflex-Token: tok123' "$LOG" || fail "curl got no token"
grep '^curl' "$LOG" | cut -d'|' -f1 | grep -q tok123 && fail "token in curl argv"
[ "$(count 'hc saw token')" = 0 ] || fail "hc got the token"

# --json prints the same and writes nothing.
rm -f "$js"
"$profiles" --json > "$d/out.json" || fail "--json exited $?"
[ "$(jq -r '.ok' "$d/out.json")" = "true" ] || fail "--json printed $(cat "$d/out.json")"
[ ! -e "$js" ] || fail "--json wrote the file"

# reflexd down: this desktop still shows, with no machine rows, and no failure.
: > "$LOG"
STUB_NO_DAEMON=1 "$profiles" || fail "reflexd down exited $?"
[ "$(jq -r '.places | length' "$js")" = "1" ] || fail "reflexd down: $(cat "$js")"
[ "$(count '^hc')" = 0 ] || fail "asked hc with reflexd down"

# A default is set through the shared command, here or on a machine.
: > "$LOG"
"$profiles" default 'claude[tom]' || fail "default exited $?"
grep -qF 'reflex profile default claude[tom]' "$LOG" || fail "no reflex profile default"
"$profiles" default --on vps 'claude[tom]' || fail "default --on exited $?"
grep -qF 'hc exec --on vps --timeout 30 -- sh -c' "$LOG" || fail "no hc exec for the default"
grep -qF "profile default 'claude[tom]'" "$LOG" || fail "the far default isn't the spec"
if "$profiles" default 'claude' 2>/dev/null; then fail "accepted a spec with no profile name"; fi
if "$profiles" default "claude[a'; rm -rf /]" 2>/dev/null; then fail "accepted a quoted spec"; fi
if "$profiles" bogus 2>/dev/null; then fail "accepted an unknown subcommand"; fi

# Plan usage for the Accounts cards: reflex-keys' answer is saved as the
# Mac's [LoginUsage], named profiles only, private, and a failed read leaves
# the last one alone.
ujs=$REFLEX_DATA/profile-usage.json
: > "$LOG"
REFLEX_TOKEN=leak "$profiles" usage || fail "profiles usage exited $?"
[ -f "$ujs" ] || fail "no profile-usage.json"
[ "$(jq -r 'length' "$ujs")" = 1 ] || fail "usage rows: $(cat "$ujs")"
[ "$(jq -r '.[0].profile' "$ujs")" = 'claude[work]' ] || fail "the named profile was lost"
[ "$(stat -c %a "$ujs")" = 600 ] || fail "profile-usage.json isn't private"
[ "$(count '^reflex-keys usage --json$')" = 1 ] || fail "expected one reflex-keys usage call"
[ "$(count 'reflex-keys saw token')" = 0 ] || fail "reflex-keys got REFLEX_TOKEN"
[ "$(count '^curl')" = 0 ] || fail "usage called curl"
[ "$(count '^hc')" = 0 ] || fail "usage called hc"
cp "$ujs" "$d/usage.keep"
KEYS_USAGE=fail "$profiles" usage || fail "usage with a failed read exited $?"
cmp -s "$ujs" "$d/usage.keep" || fail "a failed read changed profile-usage.json"
KEYS_USAGE=junk "$profiles" usage || fail "usage with bad JSON exited $?"
cmp -s "$ujs" "$d/usage.keep" || fail "bad JSON changed profile-usage.json"
rm -f "$ujs"
mkdir -p "$d/empty"
PATH="$d/empty" "$profiles" usage || fail "usage without reflex-keys exited $?"
[ ! -e "$ujs" ] || fail "usage without reflex-keys wrote a file"

# The settings reflexd reads for new work.
f=$REFLEX_DATA/settings.json
[ "$("$settings" | jq -r '.harness // "none"')" = "none" ] || fail "settings with no file"
"$settings" harness 'claude[tom]' > /dev/null || fail "harness exited $?"
[ "$(jq -r '.harness' "$f")" = "claude[tom]" ] || fail "harness not written: $(cat "$f")"
[ "$(stat -c %a "$f")" = 600 ] || fail "settings.json isn't private"
"$settings" machine vps > /dev/null || fail "machine exited $?"
[ "$(jq -r '.defaultMachine' "$f")" = "vps" ] || fail "machine not written"
[ "$(jq -r '.harness' "$f")" = "claude[tom]" ] || fail "machine dropped the harness"
"$settings" machine - > /dev/null || fail "machine - exited $?"
[ "$(jq -r '.defaultMachine' "$f")" = "" ] || fail "machine - didn't clear it"
"$settings" choices pi 'claude[work]' > /dev/null || fail "choices exited $?"
[ "$(jq -r '.choices | join(",")' "$f")" = "pi,claude[work]" ] || fail "choices not written"
"$settings" choices > /dev/null || fail "choices clear exited $?"
[ "$(jq -r 'has("choices")' "$f")" = "false" ] || fail "choices not cleared"

# A setting Reflex cannot start is refused, and the file left alone.
cp "$f" "$d/keep.json"
if "$settings" harness cobol 2>/dev/null; then fail "accepted a harness Reflex can't start"; fi
cmp -s "$f" "$d/keep.json" || fail "a refused harness changed settings.json"
if "$settings" machine 'a b' 2>/dev/null; then fail "accepted a machine name with a space"; fi
if "$settings" harness 'claude[a b]' 2>/dev/null; then fail "accepted a profile name with a space"; fi
cmp -s "$f" "$d/keep.json" || fail "a refused setting changed settings.json"

echo "test-profiles: ok"
