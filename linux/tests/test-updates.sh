#!/bin/sh
# Test linux/bin/reflex-updates with fake CLIs, curl and notifications: the
# version each tool is asked for, the newest release taken only when it is a
# plain x.y.z, the numeric comparison (1.10.0 is newer than 1.9.0), one
# notification per newly seen version, silence when a vendor does not answer,
# the rows other surfaces read, and a tool's own one-line reason for a failed
# update, stopped at the deadline.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-updates

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export D="$d" LOG="$d/log"
mkdir -p "$d/bin" "$d/data"
: > "$LOG"
export PATH="$d/bin:$PATH" REFLEX_DATA="$d/data"

# Each fake logs the argv it was given, so the test can see how it was asked.
cat > "$d/bin/herdr-core" <<'EOF'
#!/bin/sh
echo "herdr-core $*" >> "$LOG"
echo "herdr-core ${STUB_CORE:-0.1.23} (build abc123)"
EOF
cat > "$d/bin/herdr" <<'EOF'
#!/bin/sh
echo "herdr $*" >> "$LOG"
if [ "${1:-}" = update ]; then
  if [ -n "${STUB_HERDR_UPDATE_FAIL:-}" ]; then
    printf '%s\n' "$STUB_HERDR_UPDATE_FAIL" >&2
    exit 4
  fi
  echo "herdr ${STUB_HERDR:-1.10.0}"
  exit 0
fi
echo "herdr ${STUB_HERDR:-1.10.0}"
EOF
# jev-fabric only answers the Mac's `-- --version` pair.
cat > "$d/bin/jev-fabric" <<'EOF'
#!/bin/sh
echo "jev-fabric $*" >> "$LOG"
[ "${1:-} ${2:-}" = "-- --version" ] || exit 2
echo "jev-fabric ${STUB_JEV:-0.10.3}"
EOF
cat > "$d/bin/curl" <<'EOF'
#!/bin/sh
echo "curl $*" >> "$LOG"
if [ -n "${STUB_OFFLINE:-}" ]; then exit 6; fi
for a in "$@"; do
  case $a in
    *releases.herdr.dev/core/latest.json) cat "${CORE_JSON:-$D/core.json}"; exit 0 ;;
    *herdr.dev/latest.json) cat "$D/herdr.json"; exit 0 ;;
    *jev-fabric/releases/latest) printf '%s\n' "${JEV_TAG:-https://github.com/fabric-runtime/jev-fabric/releases/tag/v0.11.0}"; exit 0 ;;
  esac
done
exit 22
EOF
cat > "$d/bin/hc" <<'EOF'
#!/bin/sh
echo "hc $*" >> "$LOG"
# Whatever is on this command's stdin would be an agent's answer, not an update.
seen=$(cat)
if [ -n "$seen" ]; then echo "hc saw stdin: $seen" >> "$LOG"; fi
if [ -n "${STUB_UPDATE_HANG:-}" ]; then exec sleep 30; fi
if [ -n "${STUB_UPDATE_FAIL:-}" ]; then
  printf '\033[31m✗ %s\033[0m\n' "$STUB_UPDATE_FAIL" >&2
  exit 3
fi
echo "herdr-core 0.1.24 (build def456)"
EOF
cat > "$d/bin/omarchy-notification-send" <<'EOF'
#!/bin/sh
echo "notify $*" >> "$LOG"
EOF
cat > "$d/bin/systemctl" <<'EOF'
#!/bin/sh
echo "systemctl $*" >> "$LOG"
exit 0
EOF
chmod +x "$d"/bin/*

printf '{"version":"0.1.24"}\n' > "$d/core.json"
printf '{"version":"1.9.0"}\n' > "$d/herdr.json"

fail() { echo "FAIL: $1"; echo "--- log"; cat "$LOG"; echo "--- rows"; cat "$d/data/updates.tsv" 2>/dev/null || :; exit 1; }
count() { grep -c "$1" "$LOG" || true; }
rows() { cat "$d/data/updates.tsv" 2>/dev/null || :; }

# A row per installed tool; behind only where the number is older.
wanted=$(printf 'herdr-core\t0.1.23\t0.1.24\tbehind\nherdr\t1.10.0\t1.9.0\tcurrent\njev-fabric\t0.10.3\t0.11.0\tbehind')
sh "$subject" || fail "first run exited $?"
[ "$(rows)" = "$wanted" ] || fail "first run wrote:
$(rows)"
grep -qx 'herdr-core --version' "$LOG" || fail "herdr-core not asked for its version with --version"
grep -qx 'herdr --version' "$LOG" || fail "herdr not asked for its version with --version"
grep -qx 'jev-fabric -- --version' "$LOG" || fail "jev-fabric not asked the Mac's -- --version pair"
grep -q 'herdr-core 0.1.24' "$LOG" || fail "no herdr-core notification"

# One notification per newly seen version, and only for a tool that is behind:
# herdr's 1.10.0 beats 1.9.0 as a number even though it loses as text.
[ "$(count '^notify')" = 2 ] || fail "expected 2 notifications, got $(count '^notify')"
grep -q '^notify .*herdr-core 0.1.24 is out .*This is 0.1.23\. .*--action Update xdg-terminal-exec .*--update herdr-core' "$LOG" ||
  fail "herdr-core notification text/action: $(grep '^notify' "$LOG")"
grep -q '^notify .*jev-fabric 0.11.0 is out .*This is 0.10.3\.' "$LOG" || fail "jev-fabric notification text"
grep '^notify' "$LOG" | grep -q 'herdr 1.9.0' && fail "notified about a tool that is not behind"

# Nothing new to say the second time: no repeat of the same version.
sh "$subject" || fail "second run exited $?"
[ "$(count '^notify')" = 2 ] || fail "notified again on an unchanged run"
[ "$(rows)" = "$wanted" ] || fail "second run changed the rows:
$(rows)"

# A vendor that does not answer is silent: exit 0, the last number we heard
# kept, nothing offered.
: > "$LOG"
STUB_OFFLINE=1 sh "$subject" || fail "offline run exited nonzero"
[ "$(count '^notify')" = 0 ] || fail "notified while offline"
[ "$(rows)" = "$wanted" ] || fail "offline run changed the rows:
$(rows)"

# A prerelease tag or a tag that is not a version leaves the row alone instead
# of offering a bogus update (CLIUpdates.parseReleaseJSON whole-matches x.y.z).
printf '{"version":"0.2.0-rc.1"}\n' > "$d/core.json"
printf 'error: rate limited\n' > "$d/herdr.json"
: > "$LOG"
JEV_TAG=https://github.com/fabric-runtime/jev-fabric/releases/tag/nightly sh "$subject" ||
  fail "prerelease run exited nonzero"
[ "$(rows)" = "$wanted" ] || fail "a prerelease tag changed the rows:
$(rows)"
[ "$(count '^notify')" = 0 ] || fail "notified about a prerelease tag"
grep -qE '0\.2\.0-rc\.1|nightly|rate limited' "$d/data/updates.tsv" && fail "a prerelease tag reached the rows"

# --versions reads what is installed and asks nobody: the setup screen's rows.
printf '{"version":"0.1.24"}\n' > "$d/core.json"
: > "$LOG"
listed=$(sh "$subject" --versions) || fail "--versions exited $?"
[ "$(printf '%s\n' "$listed" | wc -l)" = 3 ] || fail "--versions printed:
$listed"
[ "$(count '^curl')" = 0 ] || fail "--versions went to the network"

# A tool's own updater: stdin closed, its reason kept to one line, ANSI and the
# ✗ mark off (CLIUpdates.extractFailureMessage).
printf 'a promise\n' > "$d/answer"
STUB_UPDATE_FAIL='no network from the vendor' sh "$subject" --update herdr-core < "$d/answer" > /dev/null 2> "$d/err" &&
  fail "a failed update exited 0"
grep -qx 'reflex-updates: herdr-core did not update: no network from the vendor' "$d/err" ||
  fail "failed update said: $(cat "$d/err")"
[ "$(count 'hc saw stdin')" = 0 ] || fail "the updater got something on stdin"
grep -q '^notify .*herdr-core did not update .*no network from the vendor' "$LOG" || fail "failed update not notified"

STUB_HERDR_UPDATE_FAIL='{"error":{"message":"installer said no"}}' sh "$subject" --update herdr > /dev/null 2> "$d/err" &&
  fail "a failed update exited 0 with a JSON error"
grep -qx 'reflex-updates: herdr did not update: installer said no' "$d/err" ||
  fail "a JSON error was not unwrapped: $(cat "$d/err")"

sh "$subject" --update herdr-core > "$d/out" 2> "$d/err" || fail "a good update exited $? $(cat "$d/err")"
grep -qx 'herdr-core is 0.1.23' "$d/out" || fail "a good update said: $(cat "$d/out")"

# The rows name the tool jev-fabric, and that is the name the rail badge and
# the web Copy Command pass, so --update with a row's name updates jev through
# its own installer. The notification's action names it jev; both work.
: > "$LOG"
sh "$subject" --update jev-fabric > "$d/out" 2> "$d/err" || fail "--update jev-fabric exited $? $(cat "$d/err")"
grep -qx 'jev-fabric is 0.10.3' "$d/out" || fail "--update jev-fabric said: $(cat "$d/out")"
grep -q '^curl .*fabric-runtime/jev-fabric/main/install\.sh' "$LOG" ||
  fail "--update jev-fabric did not run its installer: $(cat "$LOG")"
: > "$LOG"
sh "$subject" --update jev > "$d/out" 2> "$d/err" || fail "--update jev exited $? $(cat "$d/err")"
grep -qx 'jev-fabric is 0.10.3' "$d/out" || fail "--update jev said: $(cat "$d/out")"

# --update all runs each tool whose last row says behind, in the rows' order,
# and leaves the current ones alone: the badge's one click when two are out.
printf '%s\n' "$wanted" > "$d/data/updates.tsv"
: > "$LOG"
sh "$subject" --update all > "$d/out" 2> "$d/err" || fail "--update all exited $? $(cat "$d/err")"
[ "$(count '^hc update$')" = 1 ] || fail "--update all did not run hc update once: $(cat "$LOG")"
grep -q '^herdr update' "$LOG" && fail "--update all updated herdr, which is current"
grep -qx 'herdr-core is 0.1.23' "$d/out" || fail "--update all said: $(cat "$d/out")"
grep -qx 'jev-fabric is 0.10.3' "$d/out" || fail "--update all skipped jev-fabric: $(cat "$d/out")"

# Nothing behind: it says so and starts no updater at all.
printf 'herdr-core\t0.1.24\t0.1.24\tcurrent\n' > "$d/data/updates.tsv"
: > "$LOG"
sh "$subject" --update all > "$d/out" 2>&1 || fail "--update all with nothing behind exited $?"
grep -qx 'reflex-updates: nothing is behind' "$d/out" || fail "nothing behind said: $(cat "$d/out")"
[ "$(count '^hc')" = 0 ] || fail "updated something with nothing behind"

# No rows written yet: it refuses to guess instead of updating nothing.
if REFLEX_DATA="$d/none" sh "$subject" --update all > "$d/out" 2>&1; then fail "--update all with no rows exited 0"; fi
grep -q 'nothing checked yet' "$d/out" || fail "no rows said: $(cat "$d/out")"
printf '%s\n' "$wanted" > "$d/data/updates.tsv"

# A hung installer is stopped at the deadline, not waited on for ever.
start=$(date +%s)
STUB_UPDATE_HANG=1 REFLEX_UPDATE_TIMEOUT=1 sh "$subject" --update herdr-core > /dev/null 2> "$d/err" &&
  fail "a hung update exited 0"
[ $(( $(date +%s) - start )) -lt 20 ] || fail "the hung update was not stopped"
grep -qx 'reflex-updates: herdr-core did not update: it stopped with status 124.' "$d/err" ||
  fail "a hung update said: $(cat "$d/err")"

if sh "$subject" --update nonsense 2> /dev/null; then fail "an unknown tool exited 0"; fi
if sh "$subject" --update 2> "$d/err"; then fail "a missing tool exited 0"; fi
grep -qx 'reflex-updates: update what? herdr-core, herdr, jev-fabric, jev, instabox, boat, reflex or all' "$d/err" ||
  fail "an unknown tool said: $(cat "$d/err")"

# --reason and --failure on their own: what install.sh prints for a failure.
printf 'line one\n\n\033[31m! no such folder\033[0m\n   \n' > "$d/err"
[ "$(sh "$subject" --reason "$d/err")" = "no such folder" ] || fail "--reason gave: $(sh "$subject" --reason "$d/err")"
[ "$(sh "$subject" --failure 3 "$d/err")" = "no such folder" ] || fail "--failure gave: $(sh "$subject" --failure 3 "$d/err")"
: > "$d/err"
[ "$(sh "$subject" --failure 3 "$d/err")" = "it stopped with status 3." ] || fail "an empty log gave: $(sh "$subject" --failure 3 "$d/err")"
awk 'BEGIN { for (i = 0; i < 300; i++) printf "x" }' > "$d/long"
[ "$(sh "$subject" --reason "$d/long" | wc -c)" = 161 ] || fail "a long line was not cut to 160 characters"

# A tool that is not installed has no row, and is not a failure. PATH holds
# only the stubs and the system's own bins, so a jev-fabric installed for real
# (in ~/.local/bin, say) cannot stand in for the one left out here.
printf '{"version":"1.9.0"}\n' > "$d/herdr.json"
mkdir -p "$d/nojev"
for x in herdr-core herdr hc curl omarchy-notification-send; do
  ln -s "$d/bin/$x" "$d/nojev/$x"
done
REFLEX_DATA="$d/data2" PATH="$d/nojev:/usr/bin:/bin" sh "$subject" ||
  fail "a run without jev-fabric exited nonzero"
[ "$(cut -f1 "$d/data2/updates.tsv" | tr '\n' ' ')" = "herdr-core herdr " ] || fail "rows without jev-fabric:
$(cat "$d/data2/updates.tsv")"

# --stamp: the build install.sh writes into linux-hub.json, which About shows
# (scripts/build-app.sh:81-85). The number of commits and the short commit come
# from the checkout itself; a field of the wrong shape becomes "", so a
# hand-made VERSION cannot put its own text in About.
if command -v git > /dev/null 2>&1; then
  mkdir -p "$d/repo"
  printf '9.8.7\n' > "$d/repo/VERSION"
  git -C "$d/repo" init --quiet
  git -C "$d/repo" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -q --allow-empty -m one
  git -C "$d/repo" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -q --allow-empty -m two
  stamped=$(sh "$subject" --stamp "$d/repo") || fail "--stamp exited $?"
  printf '%s\n' "$stamped" | jq -e . > /dev/null || fail "--stamp is not JSON: $stamped"
  [ "$(printf '%s\n' "$stamped" | wc -l)" = 1 ] || fail "--stamp printed more than one line: $stamped"
  [ "$(printf '%s\n' "$stamped" | jq -r .os)" = linux ] || fail "--stamp os: $stamped"
  [ "$(printf '%s\n' "$stamped" | jq -r .version)" = 9.8.7 ] || fail "--stamp version: $stamped"
  [ "$(printf '%s\n' "$stamped" | jq -r .build)" = 2 ] || fail "--stamp build: $stamped"
  head=$(git -C "$d/repo" rev-parse --short HEAD)
  [ "$(printf '%s\n' "$stamped" | jq -r .commit)" = "$head" ] || fail "--stamp commit: $stamped (want $head)"
else
  echo "skip: --stamp against a real checkout needs git"
fi

# A folder that is not a checkout and has no VERSION still answers, with every
# field empty: install.sh's fallback is for a run that cannot answer at all.
plain=$(sh "$subject" --stamp "$d/nowhere") || fail "--stamp on a plain folder exited $?"
printf '%s\n' "$plain" | jq -e '.os == "linux" and .version == "" and .build == "" and .commit == ""' > /dev/null ||
  fail "--stamp on a plain folder: $plain"

# A VERSION that is not a version is dropped rather than printed, and the
# whitespace around a real one is trimmed off.
mkdir -p "$d/badver" "$d/trimver"
printf '<b>x\n' > "$d/badver/VERSION"
printf '  9.8.7  \n' > "$d/trimver/VERSION"
bad=$(sh "$subject" --stamp "$d/badver") || fail "--stamp on a bad VERSION exited $?"
[ "$(printf '%s\n' "$bad" | jq -r .version)" = "" ] || fail "a bad VERSION reached the hub file: $bad"
trimmed=$(sh "$subject" --stamp "$d/trimver") || fail "--stamp on a padded VERSION exited $?"
[ "$(printf '%s\n' "$trimmed" | jq -r .version)" = 9.8.7 ] || fail "a padded VERSION was not trimmed: $trimmed"

# reflexd restart after updating herdr-core / jev-fabric / reflex, and NOT after herdr.
: > "$LOG"
sh "$subject" --update herdr-core > /dev/null || fail "herdr-core update failed"
grep -qx 'systemctl --user restart reflexd' "$LOG" || fail "herdr-core update did not restart reflexd"
: > "$LOG"
sh "$subject" --update jev-fabric > /dev/null || fail "jev-fabric update failed"
grep -qx 'systemctl --user restart reflexd' "$LOG" || fail "jev-fabric update did not restart reflexd"
: > "$LOG"
sh "$subject" --update herdr > /dev/null || fail "herdr update failed"
! grep -q 'systemctl --user restart reflexd' "$LOG" || fail "herdr update unexpectedly restarted reflexd"

# reflex self-update + behind detection when REFLEX_REPO is configured.
mkdir -p "$d/selfrepo/linux"
printf '0.9.0\n' > "$d/selfrepo/VERSION"
cat > "$d/selfrepo/linux/install.sh" <<EOF
#!/bin/sh
echo "ran reflex install.sh" >> "$LOG"
printf '0.9.1\n' > "$d/selfrepo/VERSION"
EOF
chmod +x "$d/selfrepo/linux/install.sh"
printf '0.9.1\n' > "$d/reflex.ver"
cat > "$d/bin/curl" <<'EOF'
#!/bin/sh
echo "curl $*" >> "$LOG"
if [ -n "${STUB_OFFLINE:-}" ]; then exit 6; fi
for a in "$@"; do
  case $a in
    *releases.herdr.dev/core/latest.json) cat "${CORE_JSON:-$D/core.json}"; exit 0 ;;
    *herdr.dev/latest.json) cat "$D/herdr.json"; exit 0 ;;
    *jev-fabric/releases/latest) printf '%s\n' "${JEV_TAG:-https://github.com/fabric-runtime/jev-fabric/releases/tag/v0.11.0}"; exit 0 ;;
    *reflex*VERSION) cat "$D/reflex.ver"; exit 0 ;;
  esac
done
exit 22
EOF
chmod +x "$d/bin/curl"
: > "$LOG"
REFLEX_REPO="$d/selfrepo" REFLEX_RELEASE_URL="https://example.invalid/reflex/VERSION" sh "$subject" ||
  fail "reflex behind check failed"
grep -qx 'reflex	0.9.0	0.9.1	behind' "$d/data/updates.tsv" ||
  fail "reflex behind row missing: $(cat "$d/data/updates.tsv")"
: > "$LOG"
REFLEX_REPO="$d/selfrepo" sh "$subject" --update reflex > "$d/out" || fail "--update reflex failed"
grep -qx 'ran reflex install.sh' "$LOG" || fail "--update reflex did not run install.sh"
grep -qx 'systemctl --user restart reflexd' "$LOG" || fail "--update reflex did not restart reflexd"
grep -qx 'reflex is 0.9.1' "$d/out" || fail "--update reflex output: $(cat "$d/out")"

# instabox and boat emit rows only when installed (reusing reflex-tools logic).
mkdir -p "$d/sandbox/bin" "$d/sandbox/data"
for x in herdr-core herdr hc jev-fabric omarchy-notification-send systemctl; do
  [ -e "$d/bin/$x" ] && ln -s "$d/bin/$x" "$d/sandbox/bin/$x"
done
cat > "$d/sandbox/bin/instabox" <<'EOF'
#!/bin/sh
echo "instabox $*" >> "$LOG"
if [ "${1:-}" = update ]; then echo "instabox updated" >&2; exit 0; fi
if [ "${1:-}" = version ]; then echo "instabox 0.4.0"; exit 0; fi
exit 0
EOF
cat > "$d/sandbox/bin/boat" <<'EOF'
#!/bin/sh
echo "boat $*" >> "$LOG"
if [ "${1:-}" = self-update ]; then echo "boat updated" >&2; exit 0; fi
echo "boat 1.2.0"
EOF
cat > "$d/sandbox/bin/curl" <<'EOF'
#!/bin/sh
echo "curl $*" >> "$LOG"
for a in "$@"; do
  case $a in
    *releases.herdr.dev/core/latest.json) printf '{"version":"0.1.24"}\n'; exit 0 ;;
    *herdr.dev/latest.json) printf '{"version":"1.9.0"}\n'; exit 0 ;;
    *jev-fabric/releases/latest) printf 'https://github.com/fabric-runtime/jev-fabric/releases/tag/v0.11.0\n'; exit 0 ;;
    *instabox/latest) printf '{"version":"0.5.0"}\n'; exit 0 ;;
    *api/boat/cli/version*) printf '{"version":"1.2.0"}\n'; exit 0 ;;
  esac
done
exit 22
EOF
chmod +x "$d/sandbox/bin/instabox" "$d/sandbox/bin/boat" "$d/sandbox/bin/curl"
: > "$LOG"
REFLEX_DATA="$d/sandbox/data" PATH="$d/sandbox/bin:/usr/bin:/bin" \
  INSTABOX_NPM_REGISTRY="https://npm.invalid" BOAT_API_URL="https://boat.invalid" \
  sh "$subject" || fail "instabox/boat check failed"
grep -qx 'instabox	0.4.0	0.5.0	behind' "$d/sandbox/data/updates.tsv" ||
  fail "missing instabox row: $(cat "$d/sandbox/data/updates.tsv")"
grep -qx 'boat	1.2.0	1.2.0	current' "$d/sandbox/data/updates.tsv" ||
  fail "missing boat row: $(cat "$d/sandbox/data/updates.tsv")"
grep -qx 'instabox version' "$LOG" || fail "instabox not asked with version subcommand"
grep -qx 'boat --no-update --version' "$LOG" || fail "boat not asked with --no-update --version"
: > "$LOG"
REFLEX_DATA="$d/sandbox/data" PATH="$d/sandbox/bin:/usr/bin:/bin" sh "$subject" --update instabox > "$d/out" ||
  fail "--update instabox failed"
grep -qx 'instabox update' "$LOG" || fail "--update instabox did not run instabox update"
REFLEX_DATA="$d/sandbox/data" PATH="$d/sandbox/bin:/usr/bin:/bin" sh "$subject" --update boat > "$d/out" ||
  fail "--update boat failed"
grep -qx 'boat self-update' "$LOG" || fail "--update boat did not run boat self-update"

echo "ok: reflex-updates"
