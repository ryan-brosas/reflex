#!/bin/sh
# Test linux/bin/reflex-tools with fake hc, herdr, jev-fabric, boat, curl,
# timeout and systemctl: each vendor command runs under `timeout 180` with
# stdin closed and is named when it stops; the version is read again and the
# published release asked, so a tool that is already current says "is the
# latest" and only one still behind says "It ran, but ... is still X" - naming
# the copy in use and echoing what the updater itself said, never guessing PATH
# order; hc update runs in the session reflexd pins; a failure is one line (ANSI
# and ✗ off, JSON unwrapped, 160 characters) or "it stopped with status N.";
# instabox and boat are skipped where their CLI is absent, and reflexd restarts
# only when jev-fabric changed.
set -eu
cd "$(dirname "$0")/../.."
repo=$PWD
subject=$repo/linux/bin/reflex-tools

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
# Nothing outside this folder decides where the unit or the data lives.
unset XDG_CONFIG_HOME XDG_DATA_HOME REFLEX_DATA HC_SESSION BOAT_API_URL BOAT_NO_UPDATE INSTABOX_NPM_REGISTRY
mkdir -p "$d/bin" "$d/home/.local/bin" "$d/home/.config/systemd/user"
# The unit reflexd runs as: it pins the herdr-core session, and it has to be
# there for a restart to be one (reflexd.service:25).
printf '[Service]\nEnvironment=HC_SESSION=default\n' > "$d/home/.config/systemd/user/reflexd.service"
export LOG="$d/log" HC_VERSION="$d/hc.version" JEV_VERSION="$d/jev.version"
export BOAT_VERSION="$d/boat.version" HERDR_VERSION="$d/herdr.version"
export PATH="$d/bin:$PATH" HOME="$d/home"
: > "$LOG"
echo 0.9.1 > "$HC_VERSION"
echo 1.0.0 > "$JEV_VERSION"
echo 1.0.0 > "$BOAT_VERSION"
echo 1.0.0 > "$HERDR_VERSION"

cat > "$d/bin/timeout" << 'EOF'
#!/bin/sh
echo "timeout $*" >> "$LOG"
[ -z "${TIMEOUT_HIT:-}" ] || exit 124
shift
exec "$@"
EOF
cat > "$d/bin/hc" << 'EOF'
#!/bin/sh
case ${1:-} in
  --version) echo "herdr-core $(cat "$HC_VERSION")" ;;
  update)
    echo "hc update" >> "$LOG"
    echo "hc session ${HC_SESSION:-none}" >> "$LOG"
    [ -z "${HC_AFTER:-}" ] || echo "$HC_AFTER" > "$HC_VERSION"
    [ -z "${HC_ERR:-}" ] || {
      printf '%b' "$HC_ERR" >&2
      exit "${HC_CODE:-1}"
    }
    echo '{"ok":true}'
    [ -z "${HC_SAY:-}" ] || printf '%s\n' "$HC_SAY" ;;
  *) exit 0 ;;
esac
EOF
cat > "$d/bin/herdr" << 'EOF'
#!/bin/sh
case ${1:-} in
  --version) echo "herdr $(cat "$HERDR_VERSION")" ;;
  *) echo "herdr $*" >> "$LOG" ;;
esac
EOF
cat > "$d/bin/jev-fabric" << 'EOF'
#!/bin/sh
case ${1:-} in
  --version) echo "jev-fabric $(cat "$JEV_VERSION")" ;;
  *) exit 0 ;;
esac
EOF
cat > "$d/bin/boat" << 'EOF'
#!/bin/sh
case ${1:-} in
  --no-update)
    [ "${2:-}" = --version ] && [ "${BOAT_NO_UPDATE:-}" = 1 ] || exit 2
    echo "boat $(cat "$BOAT_VERSION")" ;;
  self-update)
    [ -z "${BOAT_NO_UPDATE:-}" ] || {
      echo '{"error":"BOAT_NO_UPDATE must be unset during self-update"}'
      exit 2
    }
    [ -z "${BOAT_AFTER:-}" ] || echo "$BOAT_AFTER" > "$BOAT_VERSION"
    printf '%b' "${BOAT_OUT:-}"
    exit "${BOAT_CODE:-0}" ;;
  *) exit 2 ;;
esac
EOF
cat > "$d/bin/systemctl" << 'EOF'
#!/bin/sh
echo "systemctl $*" >> "$LOG"
EOF
# The jev-fabric installer comes down a pipe: download it as a script that
# writes the new version, the way the real one replaces the binary. The
# release feeds answer only when the test sets their version, so a test can
# say which release is the published one (Onboarding.swift:559).
cat > "$d/bin/curl" << 'EOF'
#!/bin/sh
echo "curl $*" >> "$LOG"
case $* in
  *releases.herdr.dev/core/latest.json*)
    [ -z "${CORE_LATEST:-}" ] || {
      printf '{"version":"%s"}\n' "$CORE_LATEST"
      exit 0
    }
    echo "curl: (7) Failed to connect to releases.herdr.dev" >&2
    exit 7 ;;
  *herdr.dev/latest.json*)
    [ -z "${HERDR_LATEST:-}" ] || {
      printf '{"version":"%s"}\n' "$HERDR_LATEST"
      exit 0
    }
    echo "curl: (7) Failed to connect to herdr.dev" >&2
    exit 7 ;;
  *fabric-runtime/jev-fabric/releases/latest*)
    [ -z "${JEV_LATEST:-}" ] || {
      printf 'https://github.com/fabric-runtime/jev-fabric/releases/tag/v%s\n' "$JEV_LATEST"
      exit 0
    }
    echo "curl: (6) Could not resolve host: github.com" >&2
    exit 6 ;;
  */instabox/latest*)
    [ -z "${INSTABOX_LATEST:-}" ] || {
      printf '{"dependencies":{"other":"9.9.9"},"version":"%s"}\n' "$INSTABOX_LATEST"
      exit 0
    }
    echo "curl: (7) Failed to connect to npm registry" >&2
    exit 7 ;;
  */api/boat/cli/version\?platform=linux-*)
    [ -z "${BOAT_LATEST:-}" ] || {
      printf '{"version":"%s"}\n' "$BOAT_LATEST"
      exit 0
    }
    echo "curl: (7) Failed to connect to boat.dev" >&2
    exit 7 ;;
  *jev-fabric*)
    printf '#!/bin/sh\necho "%s" > "%s"\n' "${JEV_AFTER:-}" "$JEV_VERSION" ;;
  *) echo "curl: (7) Failed to connect" >&2; exit 7 ;;
esac
EOF
# install.sh checks for bun before hc (real jq is on /usr/bin and used by reflex-tools).
printf '#!/bin/sh\nexit 0\n' > "$d/bin/bun"
chmod +x "$d"/bin/*

out=$d/out
err=$d/err
fail() {
  echo "FAIL: $1" >&2
  echo "--- stdout" >&2
  cat "$out" >&2
  echo "--- stderr" >&2
  cat "$err" >&2
  echo "--- log" >&2
  cat "$LOG" >&2
  exit 1
}
# run [VAR=VALUE...] ARG...: the command with env prefixes, its output kept.
run() {
  : > "$LOG"
  code=0
  env "$@" > "$out" 2> "$err" || code=$?
}

# status says what is installed, where the one in use lives, and the command
# that installs what is not.
run "$subject" status
[ "$code" = 0 ] || fail "status should exit 0: $code"
grep -q "herdr-core 0.9.1 ($d/bin/hc)" "$out" || fail "status lost herdr-core"
grep -q "instabox not installed: curl -fsSL https://instabox.sh/install.sh | sh" "$out" ||
  fail "status lost the instabox install line"

# --help after a command prints usage and runs no updater.
run "$subject" update --help
[ "$code" = 0 ] || fail "update --help should exit 0: $code"
grep -q "reflex-tools update" "$out" || fail "update --help printed no usage"
[ ! -s "$LOG" ] || fail "update --help ran something"

run "$subject" command core
[ "$(cat "$out")" = "curl -fsSL https://releases.herdr.dev/core/install.sh | sh" ] ||
  fail "command core printed the wrong installer"

# An update runs the tool's own updater under timeout 180 with stdin closed,
# then reads the version again (CLIUpdates.runCommand, Onboarding.swift:738).
run HC_AFTER=0.9.2 "$subject" update core
[ "$code" = 0 ] || fail "an hc update that moved should exit 0: $code"
grep -qx "timeout 180 env HC_SESSION=default $d/bin/hc update" "$LOG" ||
  fail "hc update not under timeout 180: $(cat "$LOG")"
grep -q "herdr-core: 0.9.1 -> 0.9.2" "$out" || fail "no before/after version for herdr-core"

# It ran, but the version did not move and the published release is ahead: a
# failure that names the copy in use and echoes what the updater itself said
# (Onboarding.swift:740 guards "still" with `before != self.coreLatest`).
run CORE_LATEST=0.9.3 "$subject" update core
[ "$code" != 0 ] || fail "an update that left a core behind should not exit 0"
grep -q "It ran, but herdr-core is still 0.9.2." "$err" || fail "no 'It ran, but herdr-core' line"
grep -q "the herdr-core in use is $d/bin/hc." "$err" || fail "the copy in use was not named"

# With no release to compare against, the updater's own last line is echoed
# instead of a guess about PATH order: this is hc's package-manager hint.
run HC_SAY='update herdr-core the way it was installed (package manager, or sudo)' \
  "$subject" update core
[ "$code" != 0 ] || fail "an unchanged core with no release to compare should fail"
grep -qx "  it said: update herdr-core the way it was installed (package manager, or sudo)" "$err" ||
  fail "the updater's own last line was not echoed"
! grep -q "comes earlier on PATH" "$err" || fail "PATH order was guessed at"

# An up-to-date core is the healthy case, not a failure: its own updater says
# so ("herdr-core 0.9.2 is up to date (latest release: 0.9.2)").
run HC_SAY='herdr-core 0.9.2 is up to date (latest release: 0.9.2)' "$subject" update core
[ "$code" = 0 ] || fail "an up-to-date core should exit 0: $code"
grep -q "is up to date" "$out" || fail "an up-to-date core was not reported as one"

# The published release agrees: that is the latest, so the run passed.
run CORE_LATEST=0.9.2 "$subject" update core
[ "$code" = 0 ] || fail "a core at the published release should exit 0: $code"
grep -qx "herdr-core 0.9.2 is the latest." "$out" || fail "no 'is the latest' line for a current core"

# `reflex update`, what install.sh tells you to run, on a healthy machine: no
# error line and a zero status (install.sh:73 only speaks when one failed).
code=0
env CORE_LATEST=0.9.2 "$repo/linux/bin/reflex" update core > "$out" 2> "$err" || code=$?
[ "$code" = 0 ] || fail "reflex update on a current core should exit 0: $code"
[ ! -s "$err" ] || fail "reflex update on a current core wrote an error line"

# The copy under ~/.local/bin is the one in use too: nothing is guessed about
# PATH order either way.
cp "$d/bin/hc" "$d/home/.local/bin/hc"
run PATH="$d/home/.local/bin:$d/bin:/usr/bin:/bin" CORE_LATEST=0.9.3 "$subject" update core
[ "$code" != 0 ] || fail "an unchanged version behind the release should still fail"
! grep -q "comes earlier on PATH" "$err" || fail "warned although ~/.local/bin is the one in use"
rm -f "$d/home/.local/bin/hc"

# A hung installer is stopped at the deadline and named instead of blocking.
run TIMEOUT_HIT=1 "$subject" update core
[ "$code" = 124 ] || fail "a timed-out update should exit 124: $code"
grep -q "reflex-tools: hc update did not finish in 180s, so it was stopped." "$err" ||
  fail "the timed-out command was not named"
! grep -qx "hc update" "$LOG" || fail "a timed-out command still ran"

# One line for a failure: ANSI off, the ✗ mark trimmed, the JSON error
# unwrapped (CLIUpdates.extractFailureMessage).
run HC_ERR='\033[31m✗ {"error":{"message":"could not reach releases.herdr.dev"}}\033[0m\n' \
  HC_CODE=3 "$subject" update core
[ "$code" = 3 ] || fail "a failed update should exit with its status: $code"
[ "$(wc -l < "$err")" = 1 ] || fail "a failure should be one line"
grep -qx "reflex-tools: hc update failed: could not reach releases.herdr.dev" "$err" ||
  fail "the failure line was not unwrapped and trimmed"
! grep -q "$(printf '\033')" "$err" || fail "ANSI colour was left in the failure line"

# Nothing on either stream: the status is the reason.
run HC_ERR='\n\n' HC_CODE=5 "$subject" update core
[ "$code" = 5 ] || fail "a silent failure should exit with its status: $code"
grep -qx "reflex-tools: hc update failed: it stopped with status 5." "$err" ||
  fail "no 'it stopped with status N.' fallback"

# 160 characters and no more.
long=$(printf '%0400d' 0 | tr '0' 'x')
run HC_ERR="$long\n" HC_CODE=4 "$subject" update core
line=$(cat "$err")
reason=${line#reflex-tools: hc update failed: }
[ "${#reason}" = 160 ] || fail "the failure line was not cut to 160 characters: ${#reason}"

# boat self-update writes its error on stdout as JSON: stdout counts when
# stderr had nothing, and the payload is unwrapped.
run BOAT_OUT='✗ {"error":"boat.dev is down"}\n' BOAT_CODE=1 "$subject" update boat
[ "$code" = 1 ] || fail "a failed boat self-update should exit with its status: $code"
grep -qx "reflex-tools: boat self-update failed: boat.dev is down" "$err" ||
  fail "the boat JSON error was not unwrapped"

# jev-fabric changed: reflexd restarts, because it keeps the version it
# started with (Onboarding.swift:1118).
run JEV_AFTER=2.0.0 "$subject" update jev
[ "$code" = 0 ] || fail "a jev update that moved should exit 0: $code"
grep -q "jev-fabric: 1.0.0 -> 2.0.0" "$out" || fail "no before/after version for jev-fabric"
grep -qx "systemctl --user restart reflexd" "$LOG" || fail "reflexd was not restarted after a jev change"
grep -q "Restarted reflexd so it picks up the new jev-fabric." "$out" ||
  fail "the restart line did not say what the restart is for"

# A jev installer that ran but changed nothing says so, and restarts nothing.
run JEV_AFTER=2.0.0 "$subject" update jev
[ "$code" != 0 ] || fail "a no-op jev installer should not pass"
grep -q "It ran, but jev-fabric is still 2.0.0." "$err" || fail "no 'It ran, but jev-fabric' line"
! grep -q "systemctl" "$LOG" || fail "reflexd restarted although jev-fabric did not change"

# jev-fabric at the release its page redirects to is current, not a miss
# (Onboarding.swift:643 guards with `before != self.jevLatest`).
run JEV_LATEST=2.0.0 JEV_AFTER=2.0.0 "$subject" update jev
[ "$code" = 0 ] || fail "a jev-fabric at its release should exit 0: $code"
grep -qx "jev-fabric 2.0.0 is the latest." "$out" || fail "no 'is the latest' line for jev-fabric"
! grep -q "systemctl" "$LOG" || fail "reflexd restarted although jev-fabric did not change"

# An installer that leaves no version behind is not a success either.
run "$subject" update jev
[ "$code" != 0 ] || fail "a jev-fabric that reports no version should not pass"
grep -q "It ran, but jev-fabric does not report a version now" "$err" ||
  fail "a broken jev-fabric was reported as an update"
! grep -q "systemctl" "$LOG" || fail "reflexd restarted for a versionless jev-fabric"

# herdr-core changing does not touch reflexd.
run HC_AFTER=0.9.3 "$subject" update core
[ "$code" = 0 ] || fail "an hc update that moved should exit 0: $code"
! grep -q "systemctl" "$LOG" || fail "reflexd restarted for a herdr-core update"

# instabox and boat are skipped where their CLI is absent, not installed behind
# your back (Onboarding.swift:1684: absent rows have one Install button).
mv "$d/bin/boat" "$d/boat.saved"
run CORE_LATEST=0.9.3 JEV_LATEST=2.0.0 JEV_AFTER=2.0.0 HERDR_LATEST=1.0.0 "$subject" update
mv "$d/boat.saved" "$d/bin/boat"
[ "$code" = 0 ] || fail "update with current core/jev/herdr and absent instabox/boat should exit 0: $code"
! grep -q "instabox" "$out" "$err" || fail "named instabox although its CLI is not installed"
! grep -q "boat" "$out" "$err" || fail "named boat although its CLI is not installed"

# herdr, boat, and instabox use their live release JSON endpoints and
# tool-specific version/update flags (Onboarding.swift:559-692).
run HERDR_LATEST=1.0.0 "$subject" update herdr
[ "$code" = 0 ] || fail "a current herdr should exit 0: $code"
grep -qx "herdr 1.0.0 is the latest." "$out" || fail "herdr did not use latest.json"

run BOAT_NO_UPDATE=1 BOAT_LATEST=1.0.0 "$subject" update boat
[ "$code" = 0 ] || fail "a current boat should exit 0 even when BOAT_NO_UPDATE=1 in caller env: $code"
grep -qx "boat 1.0.0 is the latest." "$out" || fail "boat did not use its release endpoint"
grep -q "https://boat.dev/api/boat/cli/version?platform=linux-x64&channel=prod" "$LOG" ||
  fail "boat did not query default linux-x64 prod endpoint: $(cat "$LOG")"

mkdir -p "$d/home/.config/ascii/boat"
printf '{"api_url":"https://cfg.boat.test/","channel":"beta"}\n' > "$d/home/.config/ascii/boat/config.json"
run BOAT_API_URL="https://env.boat.test///" BOAT_LATEST=1.0.0 "$subject" update boat
[ "$code" = 0 ] || fail "boat with config.json and BOAT_API_URL should exit 0: $code"
grep -q "https://env.boat.test/api/boat/cli/version?platform=linux-x64&channel=beta" "$LOG" ||
  fail "boat did not honor BOAT_API_URL and config.json channel: $(cat "$LOG")"
rm -rf "$d/home/.config/ascii"

mkdir -p "$d/optbin"
echo 3.1.0 > "$d/instabox.version"
cat > "$d/optbin/instabox" << 'EOF'
#!/bin/sh
case ${1:-} in
  version)
    [ "${INSTABOX_NO_UPDATE_CHECK:-}" = 1 ] && [ "${INSTABOX_NO_TELEMETRY:-}" = 1 ] || exit 2
    echo "instabox $(cat "$INSTABOX_VERSION")" ;;
  update) echo "instabox update" >> "$LOG" ;;
  *) exit 2 ;;
esac
EOF
chmod +x "$d/optbin/instabox"
run PATH="$d/optbin:$PATH" INSTABOX_VERSION="$d/instabox.version" \
  INSTABOX_NPM_REGISTRY="https://npm.example.test///" INSTABOX_LATEST=3.1.0 \
  "$subject" update instabox
[ "$code" = 0 ] || fail "a current instabox should exit 0: $code"
grep -qx "instabox 3.1.0 is the latest." "$out" || fail "instabox did not read .version from npm JSON"
grep -q "https://npm.example.test/instabox/latest" "$LOG" ||
  fail "instabox did not honor INSTABOX_NPM_REGISTRY: $(cat "$LOG")"

# When an older copy earlier on PATH shadows a newer ~/.local/bin copy,
# verify() warns explicitly about PATH order (Onboarding-3.5 / Onboarding-2.2).
cat > "$d/home/.local/bin/jev-fabric" << 'EOF'
#!/bin/sh
[ "${1:-}" = --version ] || exit 2
echo "jev-fabric 2.5.0"
EOF
chmod +x "$d/home/.local/bin/jev-fabric"
run JEV_LATEST=2.5.0 JEV_AFTER=2.0.0 "$subject" update jev
[ "$code" != 0 ] || fail "shadowed jev-fabric behind latest should fail"
grep -q "$d/bin/jev-fabric (2.0.0) comes earlier on PATH than $d/home/.local/bin/jev-fabric (2.5.0)" "$err" ||
  fail "missing explicit PATH-order warning for shadowed newer copy"
rm -f "$d/home/.local/bin/jev-fabric"

# Its own installer runs for a tool that is not there, and a failure is the
# tool's own line (Onboarding.swift:1683).
run "$subject" ensure instabox
[ "$code" != 0 ] || fail "a failed installer should not exit 0"
grep -q "reflex-tools: instabox failed: curl: (7) Failed to connect" "$err" ||
  fail "the installer's failure was not one line: $(cat "$err")"

# say-failure is what install.sh prints for a curl that never answered, and
# strips repeated mixed marks, trailing marks-only lines, and \r.
printf 'curl: (7) Failed to connect to 127.0.0.1\n' | "$subject" say-failure 7 > "$out" 2>&1 || true
grep -qx "curl: (7) Failed to connect to 127.0.0.1" "$out" || fail "say-failure lost the reason"
printf '\n\n' | "$subject" say-failure 7 > "$out" 2>&1 || true
grep -qx "it stopped with status 7." "$out" || fail "say-failure lost the status fallback"
printf '  > ✗ ! real error ! ✗ >\r\n>>> ✗ !\r\n' | "$subject" say-failure 1 > "$out" 2>&1 || true
grep -qx "real error" "$out" || fail "say-failure did not trim repeated marks or skip marks-only line: $(cat "$out")"
printf '{"ok":true,"nested":{"message":"ignored"}}\n' | "$subject" say-failure 1 > "$out" 2>&1 || true
grep -qx '{"ok":true,"nested":{"message":"ignored"}}' "$out" ||
  fail "say-failure ran sed fallback when jq returned empty: $(cat "$out")"
# Without jq on PATH, the sed fallback checks "error" before "message".
mkdir -p "$d/nojq"
for cmd in mktemp rm sed grep tail cut printf tr; do
  p=$(command -v "$cmd")
  ln -sf "$p" "$d/nojq/$cmd"
done
printf '{"error":"top err","message":"secondary"}\n' |
  env PATH="$d/nojq" "$subject" say-failure 1 > "$out" 2>&1 || true
grep -qx "top err" "$out" || fail "say-failure no-jq fallback did not prefer error over message: $(cat "$out")"
printf '{"message":"only msg"}\n' |
  env PATH="$d/nojq" "$subject" say-failure 1 > "$out" 2>&1 || true
grep -qx "only msg" "$out" || fail "say-failure no-jq fallback did not unwrap message: $(cat "$out")"

# `reflex update` is the same thing from the reflex command, and it does not
# fall through to the shared script (Onboarding.swift:738).
code=0
env HC_AFTER=0.9.4 "$repo/linux/bin/reflex" update core > "$out" 2> "$err" || code=$?
[ "$code" = 0 ] || fail "reflex update should exit 0: $code"
grep -q "herdr-core: 0.9.3 -> 0.9.4" "$out" || fail "reflex update did not run the tool's updater"

# hc update moves the core of the session reflexd pins (reflexd.env overrides
# reflexd.service), not a shell's default one (Onboarding.swift:753).
printf '[Service]\nEnvironment=HC_SESSION=work\n' > "$d/home/.config/systemd/user/reflexd.service"
run HC_AFTER=0.9.5 "$subject" update core
[ "$code" = 0 ] || fail "an update in the pinned session should exit 0: $code"
grep -qx "hc session work" "$LOG" || fail "hc update did not run in the pinned session: $(cat "$LOG")"
mkdir -p "$d/home/.local/share/reflex"
printf 'HC_SESSION=fromenv\n' > "$d/home/.local/share/reflex/reflexd.env"
run HC_AFTER=0.9.6 "$subject" update core
[ "$code" = 0 ] || fail "an update with HC_SESSION in reflexd.env should exit 0: $code"
grep -qx "hc session fromenv" "$LOG" ||
  fail "hc update did not prefer HC_SESSION from reflexd.env: $(cat "$LOG")"
rm -f "$d/home/.local/share/reflex/reflexd.env" "$d/home/.config/systemd/user/reflexd.service"
run HC_AFTER=0.9.7 "$subject" update core
[ "$code" = 0 ] || fail "an update with no unit should exit 0: $code"
grep -qx "hc session default" "$LOG" ||
  fail "hc update without a unit did not fall back to default: $(cat "$LOG")"

# A first install has no reflexd to restart: say so, do not fail.
run JEV_AFTER=2.1.0 "$subject" update jev
[ "$code" = 0 ] || fail "a jev change without reflexd should exit 0: $code"
grep -q "reflexd is not installed yet" "$out" ||
  fail "a first-install jev change did not say reflexd is not there"
! grep -q "systemctl" "$LOG" || fail "restarted reflexd although its unit is not installed"

# install.sh, before giving up on hc, names the command that installs it and
# the flag that runs it, and never suggests omarchy-update.
mkdir -p "$d/home2" "$d/plain"
# The same fakes without hc, herdr, jev-fabric or boat: a PATH where nothing
# herdr-core-ish is installed, so install.sh has to offer the installer.
for t in bun curl timeout systemctl; do
  cp "$d/bin/$t" "$d/plain/$t"
done
code=0
env -u XDG_DATA_HOME -u XDG_CONFIG_HOME HOME="$d/home2" PATH="$d/plain:/usr/bin:/bin" \
  "$repo/linux/install.sh" < /dev/null > "$out" 2> "$err" || code=$?
[ "$code" = 1 ] || fail "install.sh without hc should exit 1: $code"
grep -q "install: needs hc (herdr-core)" "$err" || fail "install.sh did not name herdr-core"
grep -q "install it with: curl -fsSL https://releases.herdr.dev/core/install.sh | sh" "$err" ||
  fail "install.sh did not print the installer to copy"
grep -q "linux/install.sh --tools" "$err" || fail "install.sh did not offer --tools"
! grep -qi "omarchy-update" "$out" "$err" || fail "install.sh suggested omarchy-update"

# Wired up: install.sh installs reflex-tools, shows curl errors on health failure,
# and prints failures through say-failure.
grep -q 'reflex-tools' "$repo/linux/install.sh" || fail "install.sh does not install reflex-tools"
grep -q 'curl -fsS ' "$repo/linux/install.sh" || fail "install.sh health probe suppresses curl stderr (needs -fsS)"
grep -q 'say-failure' "$repo/linux/install.sh" || fail "install.sh does not use the failure formatter"
grep -q 'reflex-tools' "$repo/linux/bin/reflex" || fail "reflex has no update subcommand"

echo "reflex-tools: ok"
