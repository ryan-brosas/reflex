#!/bin/sh
# Test linux/bin/reflex-roots: REFLEX_ROOTS and REFLEX_HARNESS updates in
# reflexd.env (atomic rewrite, mode 0600), settings.json harness alignment,
# reflexd restart and health check, setup.json generation (no secrets), PATH
# filtering for harnesses, and status reporting sentence.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-roots

command -v jq >/dev/null 2>&1 || {
  echo "skip: no jq"
  exit 0
}

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

mkdir -p "$d/bin" "$d/sys" "$d/data" "$d/home" "$d/dir1" "$d/dir2"
export HOME="$d/home"
export REFLEX_DATA="$d/data"
export REFLEX_ROOTS_TRIES=2
export LOG="$d/log"
export USER="ada"
: >"$LOG"

# Hermetic PATH: only real base tools + fake claude/pi/codex/systemctl/curl
# (never pick up host amp/opencode/agy/grok/pi-fabric from /usr/bin or ~/.local/bin).
for t in sh sed awk grep jq tr cut tail mktemp chmod mv rm mkdir cat date stat id getent sleep; do
  p=$(command -v "$t" 2>/dev/null || true)
  case $p in
    /*) ln -s "$p" "$d/sys/$t" ;;
  esac
done

for h in claude pi codex; do
  printf '#!/bin/sh\nexit 0\n' >"$d/bin/$h"
done

cat >"$d/bin/systemctl" <<'EOF'
#!/bin/sh
echo "systemctl $*" >>"$LOG"
if [ "${STUB_SYSCTL_FAIL:-}" = 1 ]; then
  exit 1
fi
if [ "$*" = "--user restart reflexd" ]; then
  exit 0
fi
exit 1
EOF

cat >"$d/bin/curl" <<'EOF'
#!/bin/sh
echo "curl $*" >>"$LOG"
if [ "${STUB_DOWN:-}" = 1 ]; then
  exit 7
fi
case " $* " in
  *" http://127.0.0.1:47999/api/health "*) exit 0 ;;
esac
exit 1
EOF

chmod +x "$d"/bin/*
export PATH="$d/bin:$d/sys"

fail() {
  echo "FAIL: $1" >&2
  [ $# -gt 1 ] && cat "$2" >&2
  exit 1
}

token="rx-secret-token-never-print"
cred='["secret-tool","lookup","service","dev.reflex.jev"]'
envfile="$d/data/reflexd.env"
(
  umask 077
  cat >"$envfile" <<EOF
# keep this comment
REFLEX_TOKEN=$token
REFLEX_PORT=47999
REFLEX_ROOTS=auto
REFLEX_HARNESS=pi
DECISION_PROVIDER=gemini
DECISION_CREDENTIAL_COMMAND='$cred'
EOF
)

# 1. Default harness is claude when unset; --json/--refresh write setup.json (0600) with no secrets.
sed '/^REFLEX_HARNESS=/d' "$envfile" >"$d/env.noharness"
mv "$d/env.noharness" "$envfile"
chmod 600 "$envfile"
"$subject" >"$d/default_show" 2>&1 || fail "show without REFLEX_HARNESS failed"
grep -qF "Default harness: claude" "$d/default_show" || fail "default harness should be claude: $(cat "$d/default_show")"

printf 'REFLEX_HARNESS=pi\n' >>"$envfile"
out=$("$subject" --json) || fail "--json failed"
setup="$d/data/setup.json"
[ -f "$setup" ] || fail "setup.json not written"
[ "$(stat -c %a "$setup")" = 600 ] || fail "setup.json mode should be 600"
[ "$(jq -r '.rootsMode' "$setup")" = "auto" ] || fail "expected rootsMode auto"
[ "$(jq -r '.home' "$setup")" = "$HOME" ] || fail "setup.json home should be HOME"
jq -e '(.host | type) == "string"' "$setup" >/dev/null || fail "setup.json host should be a string"
[ "$(jq -r '.harness' "$setup")" = "pi" ] || fail "expected harness pi"
[ "$(jq -r '.provider' "$setup")" = "gemini" ] || fail "expected provider gemini"
[ "$(jq -r '.providerName' "$setup")" = "Gemini Decision" ] || fail "expected providerName Gemini Decision"
[ "$(jq -c '.installed' "$setup")" = '["claude","codex","pi"]' ] || fail "unexpected installed list: $(cat "$setup")"
printf '%s' "$out" | grep -qF "$token" && fail "secret token leaked to --json stdout"
grep -qF "$token" "$setup" && fail "secret token leaked to setup.json"
grep -qF "secret-tool" "$setup" && fail "credential command leaked to setup.json"

# 2. show output lists summary and PATH-filtered status sentence without secrets.
"$subject" >"$d/show" 2>&1 || fail "show failed"
grep -qF "Default harness: pi" "$d/show" || fail "show missing default harness" "$d/show"
grep -qF "codex doesn't yet" "$d/show" || fail "show missing PATH-filtered status sentence" "$d/show"
if grep -qE 'amp|opencode|agy|grok' "$d/show"; then
  fail "show status sentence mentioned uninstalled harness" "$d/show"
fi
grep -qF "$token" "$d/show" && fail "secret token leaked to show output"
grep -qF "secret-tool" "$d/show" && fail "credential command leaked to show output"

# 3. add: auto -> dir1 -> dir1:dir2 (deduped), atomic rewrite (0600), preserves token & comments, restarts reflexd.
ino=$(stat -c %i "$envfile")
: >"$LOG"
"$subject" add "$d/dir1" >"$d/out" || fail "add dir1 failed"
[ "$ino" != "$(stat -c %i "$envfile")" ] || fail "add rewrote reflexd.env in place"
[ "$(stat -c %a "$envfile")" = 600 ] || fail "reflexd.env lost mode 600"
grep -qFx "# keep this comment" "$envfile" || fail "add dropped comment"
grep -qFx "REFLEX_TOKEN=$token" "$envfile" || fail "add dropped REFLEX_TOKEN"
grep -qFx "REFLEX_ROOTS=$d/dir1" "$envfile" || fail "add did not set REFLEX_ROOTS=$d/dir1"
grep -qFx "systemctl --user restart reflexd" "$LOG" || fail "add did not restart reflexd"
grep -qF "http://127.0.0.1:47999/api/health" "$LOG" || fail "add did not poll /api/health"

"$subject" add "$d/dir2/" >"$d/out" || fail "add dir2/ failed"
grep -qFx "REFLEX_ROOTS=$d/dir1:$d/dir2" "$envfile" || fail "add dir2 failed: $(cat "$envfile")"
"$subject" add "$d/dir1" >"$d/out" || fail "duplicate add failed"
grep -qFx "REFLEX_ROOTS=$d/dir1:$d/dir2" "$envfile" || fail "duplicate add duplicated root"
[ "$(jq -c '.roots' "$setup")" = "[\"$d/dir1\",\"$d/dir2\"]" ] || fail "setup.json roots mismatch"
[ "$(jq -r '.rootsMode' "$setup")" = "explicit" ] || fail "setup.json rootsMode should be explicit"

# Invalid adds must fail without touching env or restarting.
nl='
'
mkdir -p "$d/bs\\dir" "$d/nl${nl}dir"
before=$(cat "$envfile")
: >"$LOG"
if "$subject" add "$d/missing" 2>/dev/null; then fail "accepted nonexistent folder"; fi
if "$subject" add "$d/dir1:bad" 2>/dev/null; then fail "accepted colon in path"; fi
if "$subject" add "rel/path" 2>/dev/null; then fail "accepted relative path"; fi
if "$subject" add "$d/dir1'bad" 2>/dev/null; then fail "accepted quote in path"; fi
if "$subject" add "$d/nl${nl}dir" 2>/dev/null; then fail "accepted newline in path"; fi
if "$subject" add "$d/dir1${nl}REFLEX_BIND=0.0.0.0" 2>/dev/null; then fail "accepted newline injection in add"; fi
if "$subject" add "$d/bs\\dir" 2>/dev/null; then fail "accepted backslash dir in add"; fi
if "$subject" add "$d/dir1\\" 2>/dev/null; then fail "accepted trailing backslash in add"; fi
[ "$(cat "$envfile")" = "$before" ] || fail "rejected add modified reflexd.env"
[ ! -s "$LOG" ] || fail "rejected add restarted reflexd"

# 4. remove: removes dir1, rejects missing, removing last returns to auto.
: >"$LOG"
"$subject" remove "$d/dir1" >"$d/out" || fail "remove dir1 failed"
grep -qFx "REFLEX_ROOTS=$d/dir2" "$envfile" || fail "remove dir1 left wrong value"
grep -qFx "systemctl --user restart reflexd" "$LOG" || fail "remove did not restart reflexd"

before=$(cat "$envfile")
: >"$LOG"
if "$subject" remove "$d/not-there" 2>/dev/null; then fail "removed absent root"; fi
[ "$(cat "$envfile")" = "$before" ] || fail "rejected remove modified reflexd.env"
[ ! -s "$LOG" ] || fail "rejected remove restarted reflexd"

"$subject" remove "$d/dir2" >"$d/out" || fail "remove last root failed"
grep -qFx "REFLEX_ROOTS=auto" "$envfile" || fail "removing last root should return to auto"
if "$subject" remove "$d/dir2" 2>/dev/null; then fail "removed while auto"; fi

# 5. set and auto (including --no-restart).
: >"$LOG"
"$subject" set --no-restart "$d/dir1:$d/dir2" >"$d/out" || fail "set --no-restart failed"
grep -qFx "REFLEX_ROOTS=$d/dir1:$d/dir2" "$envfile" || fail "set failed"
[ ! -s "$LOG" ] || fail "set --no-restart restarted reflexd"

"$subject" auto --no-restart >"$d/out" || fail "auto --no-restart failed"
grep -qFx "REFLEX_ROOTS=auto" "$envfile" || fail "auto failed"
if "$subject" set "$d/dir1:" 2>/dev/null; then fail "set accepted trailing colon"; fi
before=$(cat "$envfile")
: >"$LOG"
if "$subject" set --no-restart "$d/dir1${nl}REFLEX_BIND=0.0.0.0" 2>/dev/null; then fail "set accepted newline injection"; fi
if "$subject" set --no-restart "$d/dir1${nl}" 2>/dev/null; then fail "set accepted trailing newline"; fi
if "$subject" set --no-restart "$d/dir1\\" 2>/dev/null; then fail "set accepted trailing backslash"; fi
if "$subject" set --no-restart "$d/dir1\\sub" 2>/dev/null; then fail "set accepted backslash in path"; fi
[ "$(cat "$envfile")" = "$before" ] || fail "rejected set modified reflexd.env"
! grep -qF "REFLEX_BIND" "$envfile" || fail "rejected set injected REFLEX_BIND"
[ ! -s "$LOG" ] || fail "rejected set restarted reflexd"

# 5b. Unnormalized REFLEX_ROOTS in reflexd.env (trailing slash, ~/, duplicates) normalizes in setup.json, add, and remove.
mkdir -p "$d/home/sub"
"$subject" auto --no-restart >/dev/null
_tmp_env=$(cat "$envfile")
printf '%s\n' "$_tmp_env" | sed "s|^REFLEX_ROOTS=.*|REFLEX_ROOTS=$d/dir1/:~/sub/:$d/dir1|" >"$envfile"
chmod 600 "$envfile"
"$subject" --json >"$d/norm.json" || fail "--json failed with unnormalized REFLEX_ROOTS"
[ "$(jq -c '.roots' "$d/norm.json")" = "[\"$d/dir1\",\"$d/home/sub\"]" ] || fail "setup.json did not normalize REFLEX_ROOTS: $(cat "$d/norm.json")"
"$subject" add --no-restart "$d/dir1" >"$d/out" || fail "add existing unnormalized root failed"
grep -qFx "REFLEX_ROOTS=$d/dir1:$d/home/sub" "$envfile" || fail "add did not normalize/dedup REFLEX_ROOTS: $(cat "$envfile")"
printf '%s\n' "$_tmp_env" | sed "s|^REFLEX_ROOTS=.*|REFLEX_ROOTS=$d/dir1/:~/sub/|" >"$envfile"
chmod 600 "$envfile"
"$subject" remove --no-restart "$d/dir1" >"$d/out" || fail "remove dir1 from unnormalized REFLEX_ROOTS failed"
grep -qFx "REFLEX_ROOTS=$d/home/sub" "$envfile" || fail "remove dir1 left wrong value: $(cat "$envfile")"
printf '%s\n' "$_tmp_env" | sed "s|^REFLEX_ROOTS=.*|REFLEX_ROOTS=$d/dir1/:~/sub/|" >"$envfile"
chmod 600 "$envfile"
"$subject" remove --no-restart "$d/dir1/" >"$d/out" || fail "remove dir1/ from unnormalized REFLEX_ROOTS failed"
# Pass literal ~/sub/ to verify reflex-roots expands ~ itself.
# shellcheck disable=SC2088
"$subject" remove --no-restart '~/sub/' >"$d/out" || fail "remove ~/sub/ from unnormalized REFLEX_ROOTS failed"
grep -qFx "REFLEX_ROOTS=auto" "$envfile" || fail "removing last normalized root did not return to auto"

# 5c. Changing the roots (other than adding one) drops folders.tsv, the list reflexd keeps when a scan finds nothing; adding or setting the same value keeps it.
folders="$d/data/folders.tsv"
keep_list() { printf '/x\tx\t1\tmain\t1\tp\t\n' >"$folders"; }
"$subject" set --no-restart "$d/dir1:$d/dir2" >/dev/null || fail "set for 5c failed"
keep_list
"$subject" add --no-restart "$d/dir1" >/dev/null || fail "add existing for 5c failed"
"$subject" add --no-restart "$d/home/sub" >/dev/null || fail "add for 5c failed"
[ -s "$folders" ] || fail "add dropped folders.tsv"
"$subject" set --no-restart "$d/dir1:$d/dir2:$d/home/sub" >/dev/null || fail "set same for 5c failed"
[ -s "$folders" ] || fail "set to the same roots dropped folders.tsv"
"$subject" remove --no-restart "$d/home/sub" >/dev/null || fail "remove for 5c failed"
[ ! -e "$folders" ] || fail "remove kept folders.tsv"
keep_list
"$subject" set --no-restart "$d/dir1" >/dev/null || fail "narrowing set for 5c failed"
[ ! -e "$folders" ] || fail "set to other roots kept folders.tsv"
keep_list
"$subject" auto --no-restart >/dev/null || fail "auto for 5c failed"
[ ! -e "$folders" ] || fail "auto from explicit roots kept folders.tsv"
keep_list
"$subject" auto --no-restart >/dev/null || fail "second auto for 5c failed"
[ -s "$folders" ] || fail "auto while auto dropped folders.tsv"
rm -f "$folders"

# 6. harness: updates REFLEX_HARNESS, clears stale settings.json.harness while keeping other fields, rejects uninstalled/invalid.
settings="$d/data/settings.json"
(
  umask 077
  printf '{"harness":"pi","defaultMachine":"vps","choices":["claude","pi"]}\n' >"$settings"
)
: >"$LOG"
"$subject" harness claude >"$d/out" || fail "harness claude failed"
grep -qFx "REFLEX_HARNESS=claude" "$envfile" || fail "harness did not update REFLEX_HARNESS"
[ "$(stat -c %a "$envfile")" = 600 ] || fail "reflexd.env lost mode 600 after harness"
[ "$(stat -c %a "$settings")" = 600 ] || fail "settings.json lost mode 600"
[ "$(jq -r '.harness // ""' "$settings")" = "" ] || fail "settings.json still has stale harness"
[ "$(jq -r '.defaultMachine' "$settings")" = "vps" ] || fail "settings.json lost defaultMachine"
[ "$(jq -r '.harness' "$setup")" = "claude" ] || fail "setup.json harness not updated"
grep -qFx "systemctl --user restart reflexd" "$LOG" || fail "harness did not restart reflexd"

before=$(cat "$envfile")
before_set=$(cat "$settings")
: >"$LOG"
if "$subject" harness codex 2>/dev/null; then fail "accepted codex when settings.json.choices excludes it"; fi
if "$subject" harness 'claude[work]' 2>/dev/null; then fail "accepted claude[work] when settings.json.choices excludes it"; fi
[ "$(cat "$envfile")" = "$before" ] || fail "excluded harness modified reflexd.env"
[ "$(cat "$settings")" = "$before_set" ] || fail "excluded harness modified settings.json"
[ ! -s "$LOG" ] || fail "excluded harness restarted reflexd"

printf '{"defaultMachine":"vps"}\n' >"$settings"
chmod 600 "$settings"
"$subject" harness --no-restart 'claude[work]' >"$d/out" || fail "harness claude[work] failed"
grep -qFx "REFLEX_HARNESS=claude[work]" "$envfile" || fail "harness claude[work] not written"

before=$(cat "$envfile")
before_set=$(cat "$settings")
: >"$LOG"
if "$subject" harness amp 2>/dev/null; then fail "accepted uninstalled harness amp"; fi
if "$subject" harness bogus 2>/dev/null; then fail "accepted unknown harness bogus"; fi
if "$subject" harness 'claude[]' 2>/dev/null; then fail "accepted empty profile claude[]"; fi
if "$subject" harness 'claude[bad name]' 2>/dev/null; then fail "accepted space in profile"; fi
[ "$(cat "$envfile")" = "$before" ] || fail "rejected harness modified reflexd.env"
[ "$(cat "$settings")" = "$before_set" ] || fail "rejected harness modified settings.json"
[ ! -s "$LOG" ] || fail "rejected harness restarted reflexd"

# 6b. Local profiles under ~/.reflex/profiles exclude bare non-BARE_ALLOWED kinds (and bare pi once pi has a profile).
mkdir -p "$d/home/.reflex/profiles/claude/work" "$d/home/.reflex/profiles/claude/personal"
rm -f "$settings"
"$subject" harness --no-restart 'claude[work]' >"$d/out" || fail "harness claude[work] with local profiles failed"
grep -qFx "REFLEX_HARNESS=claude[work]" "$envfile" || fail "claude[work] not written"
"$subject" harness --no-restart pi >"$d/out" || fail "harness bare pi (BARE_ALLOWED) failed"
grep -qFx "REFLEX_HARNESS=pi" "$envfile" || fail "bare pi not written"
before=$(cat "$envfile")
: >"$LOG"
if "$subject" harness codex 2>/dev/null; then fail "accepted bare codex while local profiles exist"; fi
if "$subject" harness claude 2>/dev/null; then fail "accepted bare claude while claude profiles exist"; fi
if "$subject" harness 'claude[missing]' 2>/dev/null; then fail "accepted unknown profile claude[missing]"; fi
[ "$(cat "$envfile")" = "$before" ] || fail "profile-excluded harness modified reflexd.env"
[ ! -s "$LOG" ] || fail "profile-excluded harness restarted reflexd"

mkdir -p "$d/home/.reflex/profiles/pi/dev"
if "$subject" harness pi 2>/dev/null; then fail "accepted bare pi once pi profile exists"; fi
"$subject" harness --no-restart 'pi[dev]' >"$d/out" || fail "harness pi[dev] failed"
grep -qFx "REFLEX_HARNESS=pi[dev]" "$envfile" || fail "pi[dev] not written"

printf '{"choices":["claude[work]","codex"]}\n' >"$settings"
chmod 600 "$settings"
"$subject" harness --no-restart codex >"$d/out" || fail "settings.json.choices override should allow codex"
grep -qFx "REFLEX_HARNESS=codex" "$envfile" || fail "codex not written with explicit choices"

rm -rf "$d/home/.reflex" "$settings"

# 7. Failure propagation when reflexd does not come back or systemctl fails.
if STUB_DOWN=1 "$subject" harness --no-restart claude >/dev/null 2>&1; then :; else fail "--no-restart should not fail when reflexd down"; fi
if STUB_DOWN=1 "$subject" harness claude >/dev/null 2>&1; then fail "should fail when reflexd health check fails"; fi
if STUB_SYSCTL_FAIL=1 "$subject" auto >/dev/null 2>&1; then fail "should fail when systemctl fails"; fi

echo "ok: reflex-roots"
