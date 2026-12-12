#!/bin/sh
# Test linux/bin/reflex-integrations: herdr-core needs no hooks, so a Linux
# install says what each agent reports on its own and names the ones that keep
# quiet; a legacy herdr on PATH gets the Mac's missing-hook row with the exact
# command that fixes it, run only with --yes; pi's extension is copied once and
# an existing one left alone; the reflex skill is installed by asking the reflex
# command. Hermetic: a temp HOME, stub agents and a stub herdr that writes the
# hook it was asked for.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-integrations
shells=$PWD/integrations/pi/reflex-shells.ts

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export HOME="$d/home"
mkdir -p "$HOME" "$d/bin" "$d/tools"
# Only the stubs, plus the tools reflex-integrations itself calls: a real agent
# this machine has must not be found, and pi ships in /usr/bin (/bin is its
# sibling), so the tools get their own directory instead of the system PATH.
for x in awk cat chmod cmp cp dirname env grep ln mkdir mv printf rm sed sh tr; do
  p=$(command -v "$x" 2> /dev/null) || continue
  case $p in /*) ln -s "$p" "$d/tools/$x" ;; esac
done
export PATH="$d/bin:$d/tools"
unset REFLEX_INTEGRATIONS_REFLEX

fail() {
  echo "FAIL: $1" >&2
  echo "--- output" >&2
  printf '%s\n' "${out:-}" >&2
  echo "--- stderr" >&2
  [ -s "$d/err" ] && cat "$d/err" >&2
  exit 1
}
run() {
  if ! out=$(sh "$subject" "$@" 2> "$d/err"); then
    fail "exited nonzero ($*): $(cat "$d/err")"
  fi
}
has() { case $out in *"$1"*) ;; *) fail "$2" ;; esac; }
lacks() { case $out in *"$1"*) fail "$2" ;; *) ;; esac; }

stub() {
  printf '#!/bin/sh\nexit 0\n' > "$d/bin/$1"
  chmod +x "$d/bin/$1"
}

# herdr, standing in for `herdr integration install <agent>`: it records the
# call and writes the hook the next run looks for. It stays off PATH until a
# test puts it there: a Linux install has herdr-core and no herdr.
cat > "$d/herdr" << 'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$HERDR_LOG"
[ "${2:-}" = install ] || exit 1
case ${3:-} in
  claude) f=.claude/hooks/herdr-agent-state.sh ;;
  pi) f=.pi/agent/extensions/herdr-agent-state.ts ;;
  *) f= ;;
esac
[ -n "$f" ] || exit 1
mkdir -p "$HOME/$(dirname "$f")"
: > "$HOME/$f"
EOF
chmod +x "$d/herdr"
export HERDR_LOG="$d/herdr.log"
legacy_herdr() {
  cp "$d/herdr" "$d/tools/herdr"
  chmod +x "$d/tools/herdr"
}
no_herdr() { rm -f "$d/tools/herdr"; }

# The reflex command, standing in for `reflex skill install`'s two lines.
cat > "$d/bin/fake-reflex" << 'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$REFLEX_LOG"
case ${REFLEX_STUB_OUT:-harness} in
  none) : ;;
  fail) echo "the reflex skill isn't next to this script" >&2; exit 1 ;;
  *) echo "installed ~/.pi/agent/skills/reflex/SKILL.md" ;;
esac
EOF
chmod +x "$d/bin/fake-reflex"
export REFLEX_LOG="$d/reflex.log"
export REFLEX_INTEGRATIONS_REFLEX="$d/bin/fake-reflex"

# --- no agent, no herdr: say that, and name nothing to install
run
has "Agents: no agent on PATH yet (claude, codex, pi, opencode, grok)" "no agent on PATH should say so"
lacks "herdr integration install" "no agent on PATH means no hook command"
has "pi extension: no pi here; run this again once pi is installed" "no pi should be left alone"
has "installed ~/.pi/agent/skills/reflex/SKILL.md" "the reflex command's own words are shown"
[ -s "$d/herdr.log" ] && fail "herdr ran without --yes"

# --- claude and pi here, no hook anywhere: herdr-core needs none, so both are
# said to report themselves and no herdr command is offered for a stack that
# does not install herdr.
stub claude
stub pi
mkdir -p "$HOME/.pi"
run
has "Agents: Claude Code and pi report working, waiting and done themselves" "herdr-core agents that report themselves should say so"
lacks "herdr integration install" "herdr-core needs no hook, so no herdr command is offered"
lacks "can't follow" "herdr-core needs no hook, so no agent is named as one herdr cannot follow"
has "pi extension: ~/.pi/agent/extensions/reflex-shells.ts (" "the pi extension was not reported as installed"
cmp -s "$shells" "$HOME/.pi/agent/extensions/reflex-shells.ts" ||
  fail "the copied pi extension is not integrations/pi/reflex-shells.ts"
grep -qx 'skill install' "$d/reflex.log" || fail "the reflex command was not asked for \`skill install\`: $(cat "$d/reflex.log" 2> /dev/null)"
[ -s "$d/herdr.log" ] && fail "herdr ran without --yes"

# --- an agent that reports nothing yet is named as one that shows without a
# status (herdr-core: OSC 7501 only, and codex, opencode and grok say nothing)
stub codex
run
has "Agents: Claude Code and pi report working, waiting and done themselves; codex shows without a status until it reports OSC 7501" "a quiet agent should be named as such"
stub opencode
run
has "codex and opencode show without a status until they report OSC 7501" "quiet agents should be plural"
rm -f "$d/bin/codex" "$d/bin/opencode"

# --- an extension you already have is yours
printf 'mine\n' > "$HOME/.pi/agent/extensions/reflex-shells.ts"
run
has "was already there; left it alone" "an existing pi extension is not reported"
[ "$(cat "$HOME/.pi/agent/extensions/reflex-shells.ts")" = "mine" ] ||
  fail "an existing pi extension was overwritten"

# --- a legacy herdr is the only thing that reads those hooks, so it gets the
# Mac's missing-hook row and the exact command that fixes it
legacy_herdr
run
has "Agents: herdr can't follow Claude Code and pi without it; the fix is:" "the Mac's words for a missing hook"
has "  herdr integration install claude" "claude's command is not offered"
has "  herdr integration install pi" "pi's command is not offered"
lacks "install codex" "an agent that is not here is named"
[ -s "$d/herdr.log" ] && fail "herdr ran without --yes"

# --- an agent that has its hook is not named
mkdir -p "$HOME/.claude/hooks"
: > "$HOME/.claude/hooks/herdr-agent-state.sh"
run
has "Agents: herdr can't follow pi without it" "only the agent without a hook is named"
lacks "install claude" "an agent with its hook was named"
lacks "Claude Code" "an agent with its hook was named"

# --- --yes runs exactly that command, and the next run sees the hook
: > "$d/herdr.log"
if ! out=$(sh "$subject" --yes 2> "$d/err"); then
  fail "--yes exited nonzero: $(cat "$d/err")"
fi
has "  installed" "--yes should say when the hook landed"
grep -qx 'integration install pi' "$d/herdr.log" ||
  fail "herdr integration install pi was not run: $(cat "$d/herdr.log")"
[ -f "$HOME/.pi/agent/extensions/herdr-agent-state.ts" ] ||
  fail "the hook herdr wrote is not where the next run looks"
run
has "Agents: Claude Code and pi report working, waiting and done themselves" "every agent reporting should say so"
lacks "can't follow" "a machine whose agents all have their hook still offers the commands"

# --- --yes without herdr installs nothing and says what herdr-core does
: > "$d/herdr.log"
no_herdr
rm -f "$d/bin/claude" "$d/bin/pi"
stub codex
run --yes
has "Agents: codex shows without a status until it reports OSC 7501" "one quiet agent should be singular"
lacks "herdr integration install" "a stack without herdr never offers its hooks"
lacks "can't follow" "a stack without herdr never claims one cannot follow an agent"
[ -s "$d/herdr.log" ] && fail "--yes without herdr should install nothing"

# --- the skill: no harness at all, and a reflex command that fails
REFLEX_STUB_OUT=none
export REFLEX_STUB_OUT
run
has "reflex skill: no harness here yet (claude, codex, pi, agy)" "no harness should say so"
REFLEX_STUB_OUT=fail
export REFLEX_STUB_OUT
run
# A failed install is a warning install.sh shows and carries on from, so it goes
# to stderr and the helper still exits 0 (run would have failed otherwise).
grep -qF "reflex skill: install failed" "$d/err" ||
  fail "a failed skill install is reported, not fatal: $(cat "$d/err")"
unset REFLEX_STUB_OUT

# --- usage
if sh "$subject" --nope > /dev/null 2>&1; then fail "an unknown flag should exit nonzero"; fi
out=$(sh "$subject" --help)
has "usage: reflex-integrations [--yes]" "--help should print the usage line"

# --- install.sh installs it and runs it, and copies what it needs
# $repo and $share are install.sh's own words here, matched as fixed text.
# shellcheck disable=SC2016 # $repo is install.sh's word, not this script's
grep -qF '"$repo/linux/bin/reflex-integrations"' linux/install.sh ||
  fail "install.sh does not install reflex-integrations"
# shellcheck disable=SC2016 # likewise $share is install.sh's word
grep -qF '"$share/bin/reflex-integrations"' linux/install.sh ||
  fail "install.sh does not run reflex-integrations at the end"
grep -qF 'integrations/skills' linux/install.sh ||
  fail "install.sh copies no reflex skill beside the scripts"
grep -qF 'integrations/pi/reflex-shells.ts' linux/install.sh ||
  fail "install.sh copies no pi extension"
if grep -qF 'reflex-integrations --yes' linux/install.sh; then
  fail "install.sh runs the agents' hook installer for you"
fi

echo "ok: reflex-integrations"
