#!/bin/sh
# Test linux/bin/reflex-doctor with fake hc, secret-tool, curl, omarchy, ss and
# a fake gate: one line per check in plain words, the one fixing command on a
# failure, the token and the stored key never printed, warnings that do not
# make it unready, --quiet printing only what is wrong, and the session
# reflexd uses for hc. Also: jev-fabric present and new enough for the provider
# in use, its version read as the Mac reads it, an unread version said out
# loud when a floor applies and --jev printing only those rows, who holds
# reflexd's port when it does not answer (including the default port a stock
# install never writes into the env file), the pi extension, an unreadable
# agent list, jq missing, and the Ask bar read from the bindings file rather
# than a marker, with no omarchy CLI needed. Lastly, install.sh ships and runs
# the doctor, requires jev-fabric, installs the pi extension and the reflex
# skill, and reads the bind line instead of the marker.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-doctor

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/data/bin" "$d/data/scripts" "$d/data/integrations" "$d/home"
unset XDG_CONFIG_HOME
export REFLEX_DATA="$d/data" LOG="$d/log" STORE="$d/stored" HOME="$d/home"
export PATH="$d/bin:$PATH"
# Where a test writes the answer a stub should give instead of its own: a file,
# so no JSON ever rides through an exported variable (see reset_stubs).
export STUB_ANSWERS="$d/answers"
: > "$LOG"
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"
key=sk-test-0123456789
printf '%s' "$key" > "$STORE"
mkdir -p "$d/home/.pi/agent/skills/reflex" "$d/home/.pi/agent/extensions" "$d/home/.config/hypr"
printf 'the reflex skill\n' > "$d/home/.pi/agent/skills/reflex/SKILL.md"
printf 'export default\n' > "$d/home/.pi/agent/extensions/reflex-shells.ts"
printf 'export default\n' > "$d/data/integrations/reflex-shells.ts"
binds=$d/home/.config/hypr/bindings.lua
# A ready machine has the Ask bar's bind among your own: install.sh writes
# that line into this file and the doctor reads the file, never a marker.
printf 'o.bind("SUPER + B", "Browser", { "browser" })\no.bind("SUPER + R", "Reflex Ask", { ipc = "reflex.rail.ask" })\n' > "$binds"

cat > "$d/bin/hc" <<'EOF'
#!/bin/sh
echo "hc $* [${HC_SESSION:-}]" >> "$LOG"
if [ "${1:-}" = server ] && [ -n "${STUB_CORE_DOWN:-}" ]; then exit 1; fi
if [ "${1:-} ${2:-}" = "machine ls" ]; then
  # Your other machines, unless a test wrote its own answer.
  if [ -f "$STUB_ANSWERS/machines" ]; then cat "$STUB_ANSWERS/machines"
  else printf '%s' '{"machines":[{"name":"vps","state":"connected"},{"name":"old","state":"disconnected"}]}'
  fi
fi
exit 0
EOF
cat > "$d/bin/secret-tool" <<'EOF'
#!/bin/sh
echo "secret-tool $*" >> "$LOG"
case ${1:-} in
  lookup)
    if [ -f "$STORE" ]; then cat "$STORE"; exit 0; fi
    exit 1 ;;
esac
exit 0
EOF
cat > "$d/bin/curl" <<'EOF'
#!/bin/sh
# Real curl reads stdin only for an @- argument, so the fake does too: one
# that always read it would wait on the terminal when the test runs there.
case " $* " in *" @- "*) in=$(cat) ;; *) in= ;; esac
echo "curl $* | $in" >> "$LOG"
# A ready machine's answers, each one a plain single-quoted string set here
# rather than in an exported variable: no quotes inside ${...} for a shell to
# lose on the way, and nothing to re-quote on the way out. A test that wants a
# different answer writes it into $STUB_ANSWERS first.
answer() {
  if [ -f "$STUB_ANSWERS/$1" ]; then cat "$STUB_ANSWERS/$1"; else printf '%s' "$2"; fi
}
case $* in
  *api/health*) [ -n "${STUB_DOWN:-}" ] && exit 7; exit 0 ;;
  *api/config*) answer config '{"ok":true,"harness":"pi","choices":["pi"]}' ;;
  *api/state*) answer state '{"folders":4,"agents":[],"herdr":true}' ;;
  *api/decision/ping*) answer ping '{"ok":true,"ms":42}' ;;
esac
exit 0
EOF
cat > "$d/bin/jev-fabric" <<'EOF'
#!/bin/sh
echo "jev-fabric $*" >> "$LOG"
# Both argv forms: the Mac and reflexd use `jev-fabric -- --version`, and a
# bare --version is the fallback. STUB_JEV_VERSION set but empty prints no
# version, the way a build that answers nothing else does.
if [ "${1:-}" = --version ] || { [ "${1:-}" = -- ] && [ "${2:-}" = --version ]; }; then
  printf 'jev-fabric %s\n' "${STUB_JEV_VERSION-0.11.2}"
fi
exit 0
EOF
cat > "$d/bin/ss" <<'EOF'
#!/bin/sh
echo "ss $*" >> "$LOG"
# Someone holding the port, if a test wrote one.
[ -f "$STUB_ANSWERS/ss" ] && cat "$STUB_ANSWERS/ss"
exit 0
EOF
cat > "$d/bin/systemctl" <<'EOF'
#!/bin/sh
echo "systemctl $*" >> "$LOG"
EOF
cat > "$d/bin/omarchy-shell" <<'EOF'
#!/bin/sh
exit 0
EOF
cat > "$d/bin/omarchy" <<'EOF'
#!/bin/sh
case ${1:-} in
  plugin)
    # What `omarchy plugin list --json` prints, built the same way the hc stub
    # builds its own answer: a plain single-quoted string in the stub, with no
    # escaped quotes inside ${...}, which shells do not agree on.
    if [ -f "$STUB_ANSWERS/rail" ]; then cat "$STUB_ANSWERS/rail"
    else printf '%s\n' '[{"id":"reflex.rail","enabled":true}]'
    fi ;;
esac
exit 0
EOF
# The doctor only runs the gate when python3 is there; the gate itself is a
# fake, so this only has to exist.
cat > "$d/bin/python3" <<'EOF'
#!/bin/sh
exit 0
EOF
cat > "$d/bin/pi" <<'EOF'
#!/bin/sh
exit 0
EOF
cat > "$d/data/scripts/reflex-gate.sh" <<'EOF'
#!/bin/sh
# Every hook on, unless a test wrote its own answer.
if [ -f "$STUB_ANSWERS/hooks" ]; then cat "$STUB_ANSWERS/hooks"
else printf '%s' '{"agy":false,"claude":true,"pi":true,"opencode":false,"codex":"tui"}'
fi
exit 0
EOF
chmod +x "$d"/bin/* "$d/data/scripts/reflex-gate.sh"

fail() {
  echo "FAIL: $1" >&2
  echo "--- output" >&2
  cat "$d/out" >&2
  exit 1
}
# Each stub setting below is written in front of `run`, and shells disagree
# on whether that assignment outlives the call: POSIX keeps it, bash drops it.
# Clear them after every run, so a block that sets one thing (reflexd down, an
# old jev-fabric) does not leak into the next. A stub answers as a ready
# machine on its own, with the JSON written into the stub as a plain
# single-quoted string; a test that wants another answer writes it into
# $STUB_ANSWERS, and those files are cleared here too. Either way no JSON
# rides through an exported variable, where its quotes and backslashes do not
# survive the way the writing shell meant them to. The three below are
# exported because the stubs read them, never this file.
reset_stubs() {
  rm -rf "${STUB_ANSWERS:?}"
  mkdir -p "$STUB_ANSWERS"
  STUB_DOWN=
  STUB_CORE_DOWN=
  STUB_JEV_VERSION=0.11.2
  export STUB_DOWN STUB_CORE_DOWN STUB_JEV_VERSION
}
run() {
  : > "$LOG"
  sh "$subject" "$@" > "$d/out" 2>&1 && code=0 || code=$?
  reset_stubs
}
reset_stubs

# Ready: one ok line per thing, a word for the optional ones, ready at the
# end, and neither the token nor the stored key on screen.
run
[ "$code" = 0 ] || fail "a ready machine should exit 0"
for row in "ok: hc" "ok: herdr-core" "machines" "ok: reflexd" "ok: your token" \
  "ok: agents" "ok: folders" "ok: jev-fabric" "ok: decision key" "guard hooks" \
  "skill" "pi extension" "sandboxes" "rail" "Ask bar"; do
  grep -q "$row" "$d/out" || fail "missing row: $row"
done
grep -q "ok: agents *pi on PATH" "$d/out" || fail "agents row does not name pi"
grep -q "ok: jev-fabric *0.11.2 at $d/bin/jev-fabric" "$d/out" || fail "jev row does not name the version"
grep -qx 'jev-fabric -- --version' "$LOG" || fail "the version was not read the Mac's way"
grep -q "machines *vps (hc machine ls)" "$d/out" || fail "machines row does not name the connected one"
grep -q "guard hooks *claude, pi" "$d/out" || fail "hooks row does not name them"
grep -q "pi extension *background shells keep" "$d/out" || fail "pi extension row missing"
grep -q "Ask bar *SUPER+R opens it" "$d/out" || fail "no bound Ask bar row"
grep -q "ready: everything Reflex needs is here" "$d/out" || fail "no ready line"
! grep -q "$key" "$d/out" || fail "the stored key appeared"
! grep -q tok123 "$d/out" || fail "the token appeared"
grep -q "api/config | X-Reflex-Token: tok123" "$LOG" || fail "token not sent on stdin"
! grep -q "curl .*tok123.*|" "$LOG" || fail "token in curl arguments"
grep -qx "hc server status \[default\]" "$LOG" || fail "herdr-core not asked for reflexd's session"

# --quiet: nothing to say when all is well.
run --quiet
[ "$code" = 0 ] || fail "--quiet on a ready machine should exit 0"
[ ! -s "$d/out" ] || fail "--quiet said something when all is well"

# reflexd down: one failure, the command that starts it, and no token check.
STUB_DOWN=1 run
[ "$code" = 1 ] || fail "reflexd down should exit 1"
grep -q "FAIL: reflexd *not answering" "$d/out" || fail "no reflexd failure"
grep -q "fix: systemctl --user start reflexd" "$d/out" || fail "no reflexd fix"
! grep -q "ok: reflexd" "$d/out" || fail "called a dead reflexd ok"
! grep -q "ok: your token" "$d/out" || fail "checked the token with reflexd down"
grep -q "not ready: 1 to fix above" "$d/out" || fail "wrong summary"

# Someone else holds the port: name them instead of the restart loop that
# cannot work.
printf '%s' 'LISTEN 0 511 127.0.0.1:47999 0.0.0.0:* users:(("reflexd",pid=4242,fd=21))' > "$STUB_ANSWERS/ss"
STUB_DOWN=1 run
[ "$code" = 1 ] || fail "a held port should exit 1"
grep -q "FAIL: reflexd *not answering on http://127.0.0.1:47999: another process (pid 4242) holds the port" "$d/out" ||
  fail "no port-holder failure"
grep -q "fix: kill 4242, or: systemctl --user stop reflexd" "$d/out" || fail "no port-holder fix"
! grep -q "fix: systemctl --user start reflexd" "$d/out" || fail "offered the start line with the port held"

# A stock install never writes REFLEX_PORT into the env file (the port lives
# in reflexd.service), so the port falls back to 47823 and the holder is
# looked for there: the Daemon-1.5 row this package exists for.
printf 'REFLEX_TOKEN=tok123\n' > "$d/data/reflexd.env"
printf '%s' 'LISTEN 0 511 127.0.0.1:47823 0.0.0.0:* users:(("reflexd",pid=4242,fd=21))' > "$STUB_ANSWERS/ss"
STUB_DOWN=1 run
[ "$code" = 1 ] || fail "a held default port should exit 1"
grep -q "FAIL: reflexd *not answering on http://127.0.0.1:47823: another process (pid 4242) holds the port" "$d/out" ||
  fail "no default-port holder failure"
grep -q "ss -ltnp sport = :47823" "$LOG" || fail "asked ss for an empty port"
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"

# Up but refusing the token: says so, and names the file and the restart.
printf '%s' '{"ok":false,"error":"bad token"}' > "$STUB_ANSWERS/state"
printf '%s' '{"ok":false,"error":"bad token"}' > "$STUB_ANSWERS/config"
run
[ "$code" = 1 ] || fail "a refused token should exit 1"
grep -q "FAIL: your token *reflexd is up but does not accept it" "$d/out" || fail "no token failure"
grep -q "check REFLEX_TOKEN in $d/data/reflexd.env" "$d/out" || fail "does not name the env file"
! grep -q "ok: your token" "$d/out" || fail "called a refused token ok"
! grep -Eq "ok: agents|ok: folders" "$d/out" || fail "read the rest without the config"

# herdr-core down: the failure names the core, the fix starts it.
STUB_CORE_DOWN=1 run
[ "$code" = 1 ] || fail "herdr-core down should exit 1"
grep -q "FAIL: herdr-core *not answering" "$d/out" || fail "no herdr-core failure"
grep -q "fix: hc server start" "$d/out" || fail "no herdr-core fix"

# A stored key that the decision model rejects: the reason and the check
# that prints it again.
printf '%s' '{"ok":false,"ms":3,"error":"unauthorized"}' > "$STUB_ANSWERS/ping"
run
[ "$code" = 1 ] || fail "a rejected key should exit 1"
grep -q "FAIL: decision key *stored, but the decision model did not answer: unauthorized" "$d/out" || fail "no rejected-key failure"
grep -q "fix: $d/data/bin/reflex-decision-key --check" "$d/out" || fail "no rejected-key fix"

# No key stored: the fix is the script that stores one, and its name never
# shows up.
mv "$STORE" "$d/stored.bak"
run
[ "$code" = 1 ] || fail "no key should exit 1"
grep -q "FAIL: decision key *none stored" "$d/out" || fail "no key failure"
grep -q "fix: $d/data/bin/reflex-decision-key" "$d/out" || fail "no key fix"
mv "$d/stored.bak" "$STORE"

# jev-fabric missing: nothing can route, the install command is the fix, and
# the key is not blamed with a pointless live call. The rows below are about
# which jev-fabric reflexd would spawn, so they run on the stubs and the
# system dirs only: the real one in your own bin folder must not stand in for
# the missing one (test-attach.sh narrows the PATH the same way for hc).
mv "$d/bin/jev-fabric" "$d/jev-fabric.bak"
mkdir -p "$d/nojev"
for t in "$d"/bin/*; do
  case ${t##*/} in jev-fabric) continue ;; esac
  ln -s "$t" "$d/nojev/${t##*/}"
done
stub_path=$PATH
PATH=$d/nojev:/usr/bin:/bin
run
[ "$code" = 1 ] || fail "no jev-fabric should exit 1"
grep -q "FAIL: jev-fabric *not installed, so nothing can route a task" "$d/out" || fail "no jev-fabric failure"
grep -q "raw.githubusercontent.com/fabric-runtime/jev-fabric/main/install.sh" "$d/out" || fail "no jev-fabric install command"
grep -q "ok: decision key *stored in your keyring" "$d/out" || fail "did not report the stored key without jev"
! grep -q "api/decision/ping" "$LOG" || fail "pinged the key with no jev-fabric present"
PATH=$stub_path
mv "$d/jev-fabric.bak" "$d/bin/jev-fabric"

# Too old for the provider in use: the Onboarding-2.3 line, with the version
# and the floor, and the same install command updates it.
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\nDECISION_PROVIDER=gemini\n' > "$d/data/reflexd.env"
STUB_JEV_VERSION=0.9.0 run
[ "$code" = 1 ] || fail "an old jev-fabric should exit 1"
grep -q "FAIL: jev-fabric *This is 0.9.0. Gemini Decision needs 0.10.0 or later." "$d/out" ||
  fail "no too-old jev row"
! grep -q "api/decision/ping" "$LOG" || fail "pinged through an old jev-fabric"

# A jev-fabric whose version cannot be read while a floor applies is said out
# loud, never an unqualified pass (Onboarding-2.3), and one live call still
# decides, so the machine stays ready. Set and empty (not unset), which the
# stub reads as "prints no version" (SC1007: the quotes say empty on purpose).
STUB_JEV_VERSION='' run
[ "$code" = 0 ] || fail "an unread jev version should not make it unready"
grep -q "warn: jev-fabric *installed at $d/bin/jev-fabric, but its version could not be read" "$d/out" ||
  fail "no unreadable-version warning"
grep -q "Gemini Decision's floor (0.10.0 or later) is unchecked" "$d/out" || fail "no floor named"
grep -qx 'jev-fabric -- --version' "$LOG" || fail "did not try the Mac's argv"
grep -qx 'jev-fabric --version' "$LOG" || fail "did not fall back to the bare form"

# --jev: only those rows, for reflex-decision-key, and a floor miss exits 1
# without touching the daemon.
STUB_JEV_VERSION=0.9.0 run --jev
[ "$code" = 1 ] || fail "--jev on an old jev should exit 1"
grep -q "FAIL: jev-fabric *This is 0.9.0. Gemini Decision needs 0.10.0 or later." "$d/out" ||
  fail "--jev did not name the floor"
! grep -q "reflexd" "$d/out" || fail "--jev ran other rows"
! grep -q "api/health" "$LOG" || fail "--jev asked the daemon"
STUB_JEV_VERSION=0.11.2 run --jev
[ "$code" = 0 ] || fail "--jev on a good jev should exit 0"
grep -q "ok: jev-fabric *0.11.2 at $d/bin/jev-fabric" "$d/out" || fail "--jev did not name the version"

# TypeSafe has no floor, unless you turned on its long context.
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\nDECISION_PROVIDER=typesafe\n' > "$d/data/reflexd.env"
STUB_JEV_VERSION=0.5.0 run
[ "$code" = 0 ] || fail "TypeSafe without a floor should not fail on an old jev"
grep -q "ok: jev-fabric *0.5.0" "$d/out" || fail "old jev-fabric not accepted for TypeSafe"
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\nDECISION_PROVIDER=typesafe\nREFLEX_JEV_LONG_CONTEXT=true\n' > "$d/data/reflexd.env"
STUB_JEV_VERSION=0.5.0 run
[ "$code" = 1 ] || fail "TypeSafe long context has a floor"
grep -q "FAIL: jev-fabric *This is 0.5.0. TypeSafe needs 0.10.0 or later." "$d/out" ||
  fail "no TypeSafe long-context floor"
# "yes" is not long context for reflexd (daemon/src/main.ts reads exactly
# "true" or "1"), so it must not turn the floor on here either.
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\nDECISION_PROVIDER=typesafe\nREFLEX_JEV_LONG_CONTEXT=yes\n' > "$d/data/reflexd.env"
STUB_JEV_VERSION=0.5.0 run
[ "$code" = 0 ] || fail "yes is not long context for reflexd"
grep -q "ok: jev-fabric *0.5.0" "$d/out" || fail "yes turned the TypeSafe floor on"
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"

# The default agent is not on PATH: one command to fix, one to change it.
printf '%s' '{"ok":true,"harness":"zzzreflexprobe","choices":["zzzreflexprobe","pi"]}' > "$STUB_ANSWERS/config"
run
[ "$code" = 1 ] || fail "a missing default agent should exit 1"
grep -q "FAIL: agents *zzzreflexprobe is what a new agent starts as" "$d/out" || fail "no agents failure"
grep -q "fix: install zzzreflexprobe, or set REFLEX_HARNESS in $d/data/reflexd.env" "$d/out" || fail "no agents fix"

# No agent at all on PATH: the fix is to install one.
printf '%s' '{"ok":true,"harness":"zzzreflexprobe","choices":["zzzreflexprobe"]}' > "$STUB_ANSWERS/config"
run
[ "$code" = 1 ] || fail "no agent at all should exit 1"
grep -q "FAIL: agents *no agent Reflex knows is on PATH" "$d/out" || fail "no no-agent failure"

# The token is good but the agent list could not be read: said out loud, not
# skipped into a ready line.
printf '%s' '{}' > "$STUB_ANSWERS/config"
run
[ "$code" = 0 ] || fail "an unreadable agent list is a warning"
grep -q "warn: agents *could not read the agent list from reflexd" "$d/out" || fail "no unreadable-config warning"
grep -q "ready, with 1 to look at above" "$d/out" || fail "the skip still read as ready"

# No folders yet: a warning, still ready.
printf '%s' '{"folders":0}' > "$STUB_ANSWERS/state"
run
[ "$code" = 0 ] || fail "a warning should not make it unready"
grep -q "warn: folders *none yet" "$d/out" || fail "no folders warning"
grep -q "ready, with 1 to look at above" "$d/out" || fail "wrong summary with a warning"

# Guard hooks off: said, not failed.
printf '%s' '{"agy":false,"claude":false,"pi":false,"opencode":false,"codex":"tui"}' > "$STUB_ANSWERS/hooks"
run
[ "$code" = 0 ] || fail "hooks off should not make it unready"
grep -q "guard hooks *off (optional:" "$d/out" || fail "hooks off not reported"

# The pi extension is what keeps a background shell from reading as done:
# its absence is a warning with the install that fixes it.
mv "$d/home/.pi/agent/extensions/reflex-shells.ts" "$d/reflex-shells.bak"
run
[ "$code" = 0 ] || fail "a missing pi extension is a warning"
grep -q "warn: pi extension *not installed" "$d/out" || fail "no pi extension warning"
grep -q "fix: install -m 644 $d/data/integrations/reflex-shells.ts" "$d/out" || fail "no pi extension fix"
mv "$d/reflex-shells.bak" "$d/home/.pi/agent/extensions/reflex-shells.ts"

# The Ask bar is the bind line in your Hyprland config, asked again every run
# (AccessGuide-1.0): present says bound, deleted says not bound, and the old
# marker decides nothing either way.
: > "$d/data/ask-key"
grep -v 'reflex.rail.ask' "$binds" > "$d/binds.tmp" && mv "$d/binds.tmp" "$binds"
run
grep -q "Ask bar *not bound" "$d/out" || fail "a deleted bind still read as bound"
rm -f "$d/data/ask-key"
printf 'o.bind("SUPER + R", "Reflex Ask", { ipc = "reflex.rail.ask" })\n' >> "$binds"
run
grep -q "Ask bar *SUPER+R opens it" "$d/out" || fail "the bind line did not read as bound"

# The chord the line names is the one reported (Hotkey-1.1): a machine on the
# SUPER+ALT+R fallback must not be told SUPER+R works, and Omarchy's o.rebind
# helper is read the same way as o.bind.
grep -v 'reflex\.rail\.ask' "$binds" > "$d/binds.tmp" && mv "$d/binds.tmp" "$binds"
printf 'o.bind("SUPER + ALT + R", "Reflex Ask", { ipc = "reflex.rail.ask" })\n' >> "$binds"
run
grep -q "Ask bar *SUPER+ALT+R opens it" "$d/out" || fail "the fallback chord was not named"
grep -v 'reflex\.rail\.ask' "$binds" > "$d/binds.tmp" && mv "$d/binds.tmp" "$binds"
printf 'o.rebind("SUPER + SEMICOLON", "Reflex Ask", { ipc = "reflex.rail.ask" })\n' >> "$binds"
run
grep -q "Ask bar *SUPER+SEMICOLON opens it" "$d/out" || fail "o.rebind named chord was not read"
grep -v 'reflex\.rail\.ask' "$binds" > "$d/binds.tmp" && mv "$d/binds.tmp" "$binds"
printf 'o.bind("SUPER + R", "Reflex Ask", { ipc = "reflex.rail.ask" })\n' >> "$binds"

# The Ask bar row needs no omarchy CLI: it only reads your bindings file, and
# a bind you deleted is a warning, so --quiet and the count see it too.
# Hide every omarchy CLI, the host's own in /usr/bin too, so this run never
# asks the real desktop: each PATH dir holding one is swapped for a dir of
# links to everything else in it.
hidden=
old_ifs=$IFS
IFS=:
for p in $PATH; do
  if [ -e "$p/omarchy" ] || [ -e "$p/omarchy-shell" ]; then
    farm=$d/hide$(printf '%s' "$p" | tr / _)
    mkdir -p "$farm"
    cp -s "$p"/* "$farm"/ 2> /dev/null || :
    rm -f "$farm/omarchy" "$farm/omarchy-shell"
    p=$farm
  fi
  hidden=${hidden:+$hidden:}$p
done
IFS=$old_ifs
saved_path=$PATH
grep -v 'reflex.rail.ask' "$binds" > "$d/binds.tmp" && mv "$d/binds.tmp" "$binds"
PATH=$hidden
run
PATH=$saved_path
! grep -qE '^(warn: )?rail ' "$d/out" || fail "an omarchy CLI answered a run that hides them"
[ "$code" = 0 ] || fail "a missing Ask bar bind is a warning, not a failure"
grep -q "warn: Ask bar *not bound" "$d/out" || fail "no Ask bar row without omarchy"
grep -q "ready, with 1 to look at above" "$d/out" || fail "a missing bind did not count"
run --quiet
grep -q "warn: Ask bar" "$d/out" || fail "--quiet hid the missing bind"
printf 'o.bind("SUPER + R", "Reflex Ask", { ipc = "reflex.rail.ask" })\n' >> "$binds"

# No hc at all: says what to install, and never asks herdr-core anything.
mkdir "$d/bare"
for t in sh sed awk tail jq cat head cut; do
  p=$(command -v "$t") && case $p in /*) ln -s "$p" "$d/bare/$t" ;; esac
done
for t in curl secret-tool python3; do ln -s "$d/bin/$t" "$d/bare/$t"; done
: > "$LOG"
PATH="$d/bare" sh "$subject" > "$d/out" 2>&1 && code=0 || code=$?
[ "$code" = 1 ] || fail "no hc should exit 1"
grep -q "FAIL: hc *not on PATH" "$d/out" || fail "no hc failure"
grep -q "releases.herdr.dev/core/install.sh" "$d/out" || fail "no install command for hc"
! grep -q '^hc ' "$LOG" || fail "asked hc without hc on PATH"

# No jq: stop before the rows instead of letting every read print nothing and
# a good token look refused.
mkdir "$d/nojq"
for t in sh sed awk tail cat head cut; do
  p=$(command -v "$t") && case $p in /*) ln -s "$p" "$d/nojq/$t" ;; esac
done
PATH="$d/nojq" sh "$subject" > "$d/out" 2>&1 && code=0 || code=$?
[ "$code" = 1 ] || fail "no jq should exit 1"
grep -q "FAIL: jq *missing" "$d/out" || fail "no jq failure"
grep -q "fix: sudo pacman -S jq" "$d/out" || fail "no jq fix"
! grep -q "your token" "$d/out" || fail "ran the rows without jq"

# The session reflexd uses reaches hc, so the core it checks is the live one.
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\nHC_SESSION=mine\n' > "$d/data/reflexd.env"
run
grep -qx "hc server status \[mine\]" "$LOG" || fail "did not ask hc for reflexd's session"
printf 'REFLEX_TOKEN=tok123\nREFLEX_PORT=47999\n' > "$d/data/reflexd.env"

# --json: the same rows as one JSON array, for web Settings (SettingsView-1.1),
# which redraws the badge and the list from them. No model call: Settings asks
# again every 10 s and each ping would queue behind your own actions.
run --json
[ "$code" = 0 ] || fail "--json on a ready machine should exit 0"
jq -e 'type == "array"' "$d/out" > /dev/null || fail "--json printed no array"
jq -e 'all(.[]; (.id|type) == "string" and (.title|type) == "string" and (.state|type) == "string" and (.detail|type) == "string" and (.fix|type) == "string" and (.ok|type) == "boolean")' "$d/out" > /dev/null ||
  fail "--json rows are not {id, title, state, ok, detail, fix}"
jq -r '.[].id' "$d/out" > "$d/ids"
for id in hc herdr-core machines reflexd your-token agents folders jev-fabric decision-key guard-hooks skill pi-extension sandboxes rail ask-bar; do
  grep -qx "$id" "$d/ids" || fail "--json has no $id row"
done
! grep -q 'api/decision/ping' "$LOG" || fail "--json pinged the decision model"
! grep -q tok123 "$d/out" || fail "--json printed the token"
! grep -q "$key" "$d/out" || fail "--json printed the stored key"
! grep -Eq '^(ok|warn|FAIL):' "$d/out" || fail "--json printed text rows"

# Two missing, the core down and the rail off, and each carries its fix.
printf '%s' '[{"id":"reflex.rail","enabled":false}]' > "$STUB_ANSWERS/rail"
STUB_CORE_DOWN=1 run --json
[ "$code" = 1 ] || fail "--json with herdr-core down should exit 1"
jq -e 'any(.[]; .id == "herdr-core" and .state == "fail" and .fix == "hc server start")' "$d/out" > /dev/null ||
  fail "--json did not carry the herdr-core fix"
jq -e 'any(.[]; .id == "rail" and .state == "warn" and (.fix | contains("omarchy plugin enable reflex.rail")))' "$d/out" > /dev/null ||
  fail "--json did not carry the rail fix"
[ "$(jq -r 'map(select(.ok|not))|length' "$d/out")" = 2 ] || fail "--json counted the wrong missing rows"

# An Ask bar bind you deleted is the warn row web Settings lists.
grep -v 'reflex.rail.ask' "$binds" > "$d/binds.tmp" && mv "$d/binds.tmp" "$binds"
run --json
[ "$code" = 0 ] || fail "a missing Ask bar bind is a warning in --json too"
jq -e 'any(.[]; .id == "ask-bar" and .state == "warn" and (.detail | contains("not bound")))' "$d/out" > /dev/null ||
  fail "--json did not mark the Ask bar missing"
printf 'o.bind("SUPER + R", "Reflex Ask", { ipc = "reflex.rail.ask" })\n' >> "$binds"

# Without jq no row can be built, so the one row that can still be said is
# printed and the exit code still says something needs doing.
realjq=$(command -v jq)
PATH="$d/nojq" sh "$subject" --json > "$d/out" 2>&1 && code=0 || code=$?
[ "$code" = 1 ] || fail "--json without jq should exit 1"
"$realjq" -e 'length == 1 and .[0].id == "jq" and .[0].state == "fail" and (.[0].ok|not)' "$d/out" > /dev/null ||
  fail "--json without jq did not print the one jq row"

# install.sh ships the doctor, runs it at the end, requires jev-fabric,
# installs the pi extension and gives the reflex skill a place
# `reflex skill install` looks in. The $repo and $share below are install.sh's
# own variables, so these patterns are literal on purpose.
# shellcheck disable=SC2016
grep -qF '"$repo/linux/bin/reflex-doctor"' linux/install.sh || fail "install.sh does not install reflex-doctor"
# shellcheck disable=SC2016
grep -qF '"$share/bin/reflex-doctor" || true' linux/install.sh || fail "install.sh does not run reflex-doctor at the end"
grep -qF 'integrations/skills' linux/install.sh || fail "install.sh copies no reflex skill"
# shellcheck disable=SC2016
grep -qF '"$share/bin/reflex" skill install' linux/install.sh || fail "install.sh does not install the reflex skill"
grep -qF 'need jev-fabric' linux/install.sh || fail "install.sh does not require jev-fabric"
grep -qF 'integrations/pi/reflex-shells.ts' linux/install.sh || fail "install.sh does not install the pi extension"
# shellcheck disable=SC2016
if grep -qF '[ ! -e "$share/ask-key" ]' linux/install.sh; then
  fail "install.sh still gates the SUPER+R check on the marker"
fi
# shellcheck disable=SC2016
grep -qF "grep -q 'reflex\.rail\.ask' \"\$binds\"" linux/install.sh || fail "install.sh does not read the bind line"

# Live hyprctl binds -j check (when HYPRLAND_INSTANCE_SIGNATURE is set) and
# structured readiness persisted in setup.json (0600, preserving reflex-roots).
cat > "$d/bin/hyprctl" <<'EOF'
#!/bin/sh
if [ "${1:-}" = binds ] && [ "${2:-}" = -j ]; then
  if [ -f "$STUB_ANSWERS/hyprbinds" ]; then cat "$STUB_ANSWERS/hyprbinds"
  else printf '[{"modmask":64,"key":"R","description":"Reflex Ask","arg":"reflex.rail ask"}]\n'
  fi
fi
EOF
chmod +x "$d/bin/hyprctl"

printf '{"rootsMode":"auto","harness":"pi","customKeep":1}\n' > "$d/data/setup.json"
chmod 600 "$d/data/setup.json"
HYPRLAND_INSTANCE_SIGNATURE=sig1 run
[ "$code" = 0 ] || fail "live hyprctl binds check failed: $code"
[ "$(stat -c %a "$d/data/setup.json")" = 600 ] || fail "setup.json mode should stay 600"
jq -e '.rootsMode == "auto" and .customKeep == 1 and .ready == true and .hotkey.bound == true and .hotkey.live == true and .skill.installed == true and .piExtension.installed == true and .jevFabric.ok == true' "$d/data/setup.json" >/dev/null ||
  fail "setup.json missing structured readiness: $(cat "$d/data/setup.json")"
! grep -q tok123 "$d/data/setup.json" || fail "token leaked into setup.json"
! grep -q "$key" "$d/data/setup.json" || fail "key leaked into setup.json"

# Stale bindings.lua not yet reloaded in Hyprland triggers a warn + hyprctl reload fix.
printf '[]\n' > "$STUB_ANSWERS/hyprbinds"
HYPRLAND_INSTANCE_SIGNATURE=sig1 run
grep -q 'warn: Ask bar .*not loaded in live Hyprland binds' "$d/out" || fail "missing live Hyprland mismatch warn"
grep -q 'fix: hyprctl reload' "$d/out" || fail "missing hyprctl reload fix"
jq -e '.hotkey.bound == true and .hotkey.live == false' "$d/data/setup.json" >/dev/null ||
  fail "setup.json hotkey.live should be false: $(cat "$d/data/setup.json")"

echo "ok: reflex-doctor"
