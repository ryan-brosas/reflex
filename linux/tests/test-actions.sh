#!/bin/sh
# Hermetic tests for linux/bin/reflex-actions, systemd units, and install.sh wiring.
set -eu

repo=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
runner="$repo/linux/bin/reflex-actions"

tmp=$(mktemp -d "${TMPDIR:-/tmp}/test-actions.XXXXXX")
trap 'rm -rf -- "$tmp"' EXIT HUP INT TERM

export HOME="$tmp/home"
export XDG_CONFIG_HOME="$tmp/home/.config"
export XDG_DATA_HOME="$tmp/home/.local/share"
export REFLEX_DATA="$tmp/data"
export REFLEX_WEB="$tmp/data/web"
mkdir -p "$HOME/.local/share" "$REFLEX_DATA/actions/queue" "$REFLEX_DATA/actions/running" "$REFLEX_DATA/actions/done" "$REFLEX_WEB"
mkdir -p "$tmp/bin"

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

assert_mode_0600() {
  mode=$(stat -c '%a' "$1")
  [ "$mode" = 600 ] || fail "$1: expected mode 600, got $mode"
}

cat > "$REFLEX_DATA/reflexd.env" <<'ENV'
REFLEX_PORT=18888
REFLEX_TOKEN=tok-secret-123
ENV
chmod 600 "$REFLEX_DATA/reflexd.env"

cat > "$tmp/bin/common_guard.sh" <<'SH'
[ -z "${REFLEX_TOKEN:-}" ] || { echo "LEAKED REFLEX_TOKEN" >&2; exit 98; }
[ -z "${HC_TERMINAL_ID:-}" ] || { echo "LEAKED HC_TERMINAL_ID" >&2; exit 98; }
SH

make_stub() {
  name=$1
  cat > "$tmp/bin/$name" <<EOF
#!/bin/sh
set -eu
. "$tmp/bin/common_guard.sh"
printf '%s %s\n' "$name" "\$*" >> "\$TEST_CALLS"
EOF
  cat >> "$tmp/bin/$name"
  chmod +x "$tmp/bin/$name"
}

make_stub systemctl <<'STUB'
if [ "${TEST_KILL_PPID:-0}" = "1" ]; then
  kill -TERM "$PPID"
  exit 1
fi
case "$*" in
  "--user restart reflexd") echo "restarted reflexd" ;;
  "--user is-active --quiet reflexd") exit 0 ;;
  "--user is-active --quiet omarchy-shell") exit 4 ;;
  *) echo "unexpected systemctl: $*" >&2; exit 2 ;;
esac
STUB

make_stub reflex-daemon <<'STUB'
[ "$*" = "restart" ] || { echo "bad reflex-daemon: $*" >&2; exit 2; }
if [ "${TEST_KILL_PPID:-0}" = "1" ]; then
  kill -TERM "$PPID"
  exit 1
fi
systemctl --user restart reflexd
STUB

make_stub journalctl <<'STUB'
[ "$*" = "--user -u reflexd -n 200 --no-pager -o short" ] || { echo "bad journalctl: $*" >&2; exit 2; }
printf 'Apr 01 line1\nApr 01 line2\n'
STUB

make_stub omarchy <<'STUB'
[ -n "${OMARCHY_PATH:-}" ] || { echo "OMARCHY_PATH missing" >&2; exit 2; }
case "$*" in
  "plugin list --json") printf '[{"id":"reflex.rail","enabled":true,"active":false}]\n' ;;
  "plugin enable reflex.rail --section right --index 0") echo "enabled reflex.rail" ;;
  *) echo "unexpected omarchy: $*" >&2; exit 2 ;;
esac
STUB

make_stub omarchy-shell <<'STUB'
case "$*" in
  "shell ping") echo "ok" ;;
  "status") echo "Usage: omarchy-shell <target> <method> [args...]" >&2; exit 1 ;;
  *) exit 2 ;;
esac
STUB

make_stub reflex-rail-sync <<'STUB'
echo "synced rail"
STUB

make_stub reflex-updates <<'STUB'
case "${1:-}" in
  "") printf 'herdr\t1.0\t1.1\tbehind\n' > "$REFLEX_DATA/updates.tsv"; echo "checked" ;;
  "--update")
    case "${2:-}" in
      herdr-core|herdr|jev-fabric|jev|instabox|boat|reflex|all) echo "updated ${2}" ;;
      *) echo "bad update tool: ${2:-}" >&2; exit 2 ;;
    esac
    ;;
  *) echo "bad reflex-updates args: $*" >&2; exit 2 ;;
esac
STUB

make_stub reflex-machines-ui <<'STUB'
case "${1:-}" in
  --retry|--remove) [ $# -eq 2 ] || exit 2; echo "machines $1 $2" ;;
  *) exit 2 ;;
esac
STUB

make_stub reflex-machine-add <<'STUB'
if [ -n "${TEST_EXPECT_SSH_AUTH_SOCK:-}" ] && [ "${SSH_AUTH_SOCK:-}" != "$TEST_EXPECT_SSH_AUTH_SOCK" ]; then
  echo "SSH_AUTH_SOCK mismatch: got '${SSH_AUTH_SOCK:-}', want '$TEST_EXPECT_SSH_AUTH_SOCK'" >&2
  exit 2
fi
case "${1:-}" in
  --test) [ $# -eq 2 ] || exit 2; echo "tested $2" ;;
  --add) [ $# -eq 2 ] || exit 2; echo "added $2" ;;
  *) echo "bad machine-add: $*" >&2; exit 2 ;;
esac
STUB

make_stub reflex-move <<'STUB'
[ $# -eq 4 ] && [ "$1" = "--machine" ] && [ "$3" = "--to" ] || { echo "bad move: $*" >&2; exit 2; }
echo "moved $2 to $4"
STUB

make_stub reflex-gate-hooks <<'STUB'
case "${1:-}" in
  status) [ "${2:-}" = "--json" ] || exit 2; printf '{"claude":"installed"}\n' ;;
  install|uninstall)
    act=$1
    shift
    for h in "$@"; do
      case "$h" in
        agy|claude|codex|pi|opencode) ;;
        *) echo "bad harness: $h" >&2; exit 2 ;;
      esac
    done
    if [ "$act" = "install" ] && { [ $# -eq 0 ] || [ $# -eq 2 ]; }; then
      printf 'agy: not on PATH, left alone\n'
      printf '{"agy":false,"claude":true,"pi":false}\n'
      jq -cn --arg act "$act" --args '{agy:false,claude:true,pi:true,harnesses:$ARGS.positional}' -- "$@"
    else
      jq -cn --arg act "$act" --args '{changed:$act,harnesses:$ARGS.positional}' -- "$@"
    fi
    ;;
  *) echo "bad hooks: $*" >&2; exit 2 ;;
esac
STUB

make_stub reflex-pair <<'STUB'
[ "${1:-}" = "--no-wait" ] && [ $# -eq 1 ] || { echo "bad reflex-pair: $*" >&2; exit 2; }
printf '\nTake Reflex with you\nhttp://192.168.1.50:8080/?p=paircode999\n\n'
STUB

make_stub reflex-remote <<'STUB'
case "${1:-}" in
  sign-out) echo "signed out" ;;
  *) echo "bad reflex-remote: $*" >&2; exit 2 ;;
esac
STUB

make_stub reflex-profiles <<'STUB'
case "${1:-}" in
  usage)
    printf '{"profiles":{"work":{"used":42}}}\n' > "$REFLEX_DATA/profile-usage.json"
    ;;
  *) echo "bad reflex-profiles: $*" >&2; exit 2 ;;
esac
STUB

make_stub qrencode <<'STUB'
[ "${1:-}" = "-t" ] && [ "${2:-}" = "SVG" ] && [ $# -eq 2 ] || { echo "bad qrencode args: $*" >&2; exit 2; }
url=$(cat)
case "$url" in
  https://*|http://*) printf '<svg>%s</svg>\n' "$url" ;;
  *) exit 2 ;;
esac
STUB

make_stub reflex-tailscale <<'STUB'
case "${1:-}" in
  --on|--off) [ $# -eq 1 ] || exit 2; echo "tailscale $1" ;;
  *) exit 2 ;;
esac
STUB

make_stub reflex <<'STUB'
case "${1:-}:${2:-}" in
  profiles:)
    [ $# -eq 1 ] || exit 2
    printf '{"profiles":["claude[work]"]}\n' > "$REFLEX_WEB/profiles.json"
    echo "refreshed profiles"
    ;;
  profiles:default)
    if [ "${3:-}" = "--on" ]; then
      [ $# -eq 5 ] || exit 2
      echo "default $5 on $4"
    else
      [ $# -eq 3 ] || exit 2
      echo "default $3"
    fi
    ;;
  profile:rm) [ $# -eq 4 ] && [ "${4:-}" = "--yes" ] || { echo "missing --yes" >&2; exit 2; }; echo "removed $3" ;;
  profile:login) [ $# -ge 3 ] || exit 2; echo "login $*" ;;
  *) echo "bad reflex: $*" >&2; exit 2 ;;
esac
STUB

make_stub xdg-terminal-exec <<'STUB'
if [ "${1:-}" = "--app-id=reflex.profile.login" ] && [ "${2:-}" = "--title=Reflex Login" ] && [ "${3:-}" = "--" ]; then
  shift 3
  printf '%s\n' "$@" > "$TEST_DETACHED"
elif [ "${1:-}" = "--app-id=reflex.route.key" ] && [ "${2:-}" = "--title=Reflex Routing Key" ] && [ "${3:-}" = "--" ]; then
  shift 3
  printf '%s\n' "$@" > "$TEST_DETACHED"
else
  exit 2
fi
STUB

make_stub reflex-route <<'STUB'
case "${1:-}:${2:-}" in
  key:--remove)
    [ $# -eq 3 ] || exit 2
    echo "removed key $3"
    ;;
  providers:--json)
    printf '{"providers":[{"id":"typesafe","active":true,"keySaved":true}],"credentialCommand":false,"jevVersion":"0.11.2"}\n'
    ;;
  *) echo "bad reflex-route: $*" >&2; exit 2 ;;
esac
STUB

make_stub reflex-pick-folder <<'STUB'
[ $# -ge 2 ] || exit 2
if [ "${PICK_CANCEL:-0}" = "1" ]; then
  exit 1
fi
printf '/tmp/chosen-folder\n'
STUB

make_stub hyprctl <<'STUB'
case "$*" in
  reload) echo "reloaded hyprland" ;;
  *) exit 2 ;;
esac
STUB

make_stub reflex-open-in <<'STUB'
if [ "${1:-}" = "--list" ] && [ $# -eq 1 ]; then
  printf '{"preferred":"attach","machine":"","ssh":false,"targets":[{"id":"attach","name":"Open terminal","kind":"herdr"},{"id":"files","name":"Files","kind":"files"}]}\n'
  exit 0
fi
[ $# -eq 5 ] && [ "${1:-}" = "--no-remember" ] && [ "${2:-}" = "--target" ] && \
  [ "${3:-}" = "files" ] && [ "${4:-}" = "--cwd" ] || exit 2
STUB

make_stub reflex-doctor <<'STUB'
[ "${1:-}" = "--json" ] && [ $# -eq 1 ] || { echo "bad reflex-doctor: $*" >&2; exit 2; }
printf '[{"id":"hc","title":"herdr-core","state":"ok","detail":"ready","fix":""}]\n'
STUB

make_stub fc-list <<'STUB'
[ "${1:-}" = ":spacing=mono" ] && [ "${2:-}" = "family" ] || exit 2
printf 'JetBrainsMono Nerd Font, JetBrainsMono NF\nDejaVu Sans Mono\nDejaVu Sans Mono\n'
STUB

make_stub reflex-themes <<'STUB'
case "${1:-}" in
  "")
    printf '{"themes":[{"name":"Rose Pine","background":"#191724","foreground":"#e0def4","cursor":"#e0def4","selection":"#403d52","palette":[]}]}\n'
    ;;
  --add)
    [ $# -eq 3 ] || { echo "bad reflex-themes --add: $*" >&2; exit 2; }
    printf '{"themes":[{"name":"%s","background":"#101010","foreground":"#eeeeee","cursor":"#eeeeee","selection":"#222222","palette":[]}]}\n' "$2"
    ;;
  --open)
    [ $# -eq 1 ] || exit 2
    echo "Opened /tmp/themes"
    ;;
  *) echo "bad reflex-themes: $*" >&2; exit 2 ;;
esac
STUB

make_stub curl <<'STUB'
case "$*" in
  *"tok-secret-123"*) echo "SECRET LEAKED IN CURL ARGV" >&2; exit 99 ;;
esac
hdr=$(cat)
printf '%s\n' "$hdr" | grep -qxE '(X-Reflex-Token: tok-secret-123|Authorization: Bearer tok-secret-123)' || { echo "bad curl stdin hdr: $hdr" >&2; exit 2; }
printf '%s\n' "$*" | grep -qE '127\.0\.0\.1:(18888|47823)/api/reindex' || { echo "bad curl url: $*" >&2; exit 2; }
printf '{"ok":true}\n'
STUB

export TEST_CALLS="$tmp/calls.log"
export TEST_DETACHED="$tmp/detached.argv"
: > "$TEST_CALLS"

colors20='#101010 #111111 #222222 #333333 #444444 #555555 #666666 #777777 #888888 #999999 #aaaaaa #bbbbbb #cccccc #dddddd #eeeeee #111111 #222222 #333333 #444444 #555555'
colors19='#101010 #111111 #222222 #333333 #444444 #555555 #666666 #777777 #888888 #999999 #aaaaaa #bbbbbb #cccccc #dddddd #eeeeee #111111 #222222 #333333 #444444'

enqueue() {
  printf '%s\n' "$2" > "$REFLEX_DATA/actions/queue/$1.json"
  chmod 600 "$REFLEX_DATA/actions/queue/$1.json"
}

run_runner() {
  sys=${1:-/usr/bin:/bin}
  PATH="$tmp/bin:$sys" REFLEX_TOKEN="should-be-stripped" HC_TERMINAL_ID="999" OMARCHY_PATH="/usr/share/omarchy" "$runner"
}

assert_ok() {
  df="$REFLEX_DATA/actions/done/$1.json"
  [ -f "$df" ] || fail "missing done/$1.json"
  [ ! -e "$REFLEX_DATA/actions/running/$1.json" ] || fail "left running/$1.json"
  assert_mode_0600 "$df"
  jq -e "${2:-.ok == true}" "$df" >/dev/null || fail "$1 failed jq assertion: ${2:-.ok == true} ($(cat "$df"))"
}

assert_fail() {
  df="$REFLEX_DATA/actions/done/$1.json"
  [ -f "$df" ] || fail "missing done/$1.json for expected failure"
  [ ! -e "$REFLEX_DATA/actions/running/$1.json" ] || fail "left running/$1.json"
  assert_mode_0600 "$df"
  jq -e '.ok == false' "$df" >/dev/null || fail "$1 unexpectedly succeeded: $(cat "$df")"
}

cat > "$REFLEX_DATA/memory.json" <<'MEM'
{"sends":[{"at":1000,"text":"hi","target":"proj"},{"at":2000,"text":"run tests","target":"api"}],"corrections":[{"at":3000,"text":"fix","jev":"no","chose":"yes"}]}
MEM
chmod 600 "$REFLEX_DATA/memory.json"
cat > "$REFLEX_DATA/folders.txt" <<'FOLDERS'
/srv/app
/srv/app2
/srv/a\nb
FOLDERS
chmod 600 "$REFLEX_DATA/folders.txt"

enqueue 0000000000000002 '{"id":"0000000000000002","action":"log","args":[],"at":200,"local":true}'
enqueue 0000000000000001 '{"id":"0000000000000001","action":"restart","args":[],"at":100,"local":true}'
printf '{"action":"restart"}\n' > "$REFLEX_DATA/actions/queue/nothex.json"
ln -s "$REFLEX_DATA/actions/queue/0000000000000001.json" "$REFLEX_DATA/actions/queue/00000000000000ff.json"
ln -s "$REFLEX_DATA/actions/queue/does-not-exist.json" "$REFLEX_DATA/actions/queue/00000000000000fe.json"
mkdir -p "$REFLEX_DATA/actions/queue/00000000000000fd.json"
run_runner
assert_ok 0000000000000001 '.text | contains("restarted reflexd")'
assert_ok 0000000000000002 '.text | contains("Apr 01 line1")'
for qname in nothex.json 00000000000000ff.json 00000000000000fe.json 00000000000000fd.json; do
  [ ! -e "$REFLEX_DATA/actions/queue/$qname" ] && [ ! -L "$REFLEX_DATA/actions/queue/$qname" ] || fail "skipped queue entry $qname was not quarantined out of queue/"
  find "$REFLEX_DATA/actions/rejected" -maxdepth 1 -name "${qname}.*" | grep -q . || fail "missing quarantined entry for $qname in rejected/"
done
[ ! -e "$REFLEX_DATA/actions/done/00000000000000ff.json" ] || fail "symlink queue file must not produce done entry"
[ ! -e "$REFLEX_DATA/actions/done/00000000000000fe.json" ] || fail "dangling symlink must not produce done entry"
[ ! -e "$REFLEX_DATA/actions/done/00000000000000fd.json" ] || fail "directory must not produce done entry"
first_call=$(head -n 1 "$TEST_CALLS")
[ "$first_call" = "reflex-daemon restart" ] || fail "expected at=100 restart through reflex-daemon first, got: $first_call"
rm -rf "$REFLEX_DATA/actions/rejected"/*

enqueue 0000000000000003 '{"id":"0000000000000003","action":"foldersList","args":[],"at":10,"local":true}'
enqueue 0000000000000004 '{"id":"0000000000000004","action":"update","args":["instabox"],"at":11,"local":true}'
enqueue 0000000000000005 '{"id":"0000000000000005","action":"update","args":["boat"],"at":12,"local":true}'
enqueue 0000000000000006 '{"id":"0000000000000006","action":"updatesCheck","args":[],"at":13,"local":true}'
enqueue 0000000000000007 '{"id":"0000000000000007","action":"update","args":["jev-fabric"],"at":14,"local":true}'
enqueue 0000000000000008 '{"id":"0000000000000008","action":"machineRetry","args":["vps1"],"at":15,"local":true}'
enqueue 0000000000000009 '{"id":"0000000000000009","action":"machineRemove","args":["vps1"],"at":16,"local":true}'
enqueue 000000000000000a '{"id":"000000000000000a","action":"machineTest","args":["root@example.com"],"at":17,"local":true}'
enqueue 000000000000000b '{"id":"000000000000000b","action":"machineAdd","args":["dev@10.0.0.5"],"at":18,"local":true}'
enqueue 000000000000000c '{"id":"000000000000000c","action":"move","args":[".","vps1"],"at":19,"local":true}'
enqueue 000000000000000d '{"id":"000000000000000d","action":"hooksStatus","args":[],"at":20,"local":true}'
enqueue 000000000000000e '{"id":"000000000000000e","action":"hooksInstall","args":[],"at":21,"local":true}'
enqueue 000000000000000f '{"id":"000000000000000f","action":"hooksInstall","args":["claude","pi"],"at":22,"local":true}'
enqueue 0000000000000010 '{"id":"0000000000000010","action":"hooksRemove","args":["codex"],"at":23,"local":true}'
enqueue 0000000000000011 '{"id":"0000000000000011","action":"pair","args":[],"at":24,"local":true}'
enqueue 0000000000000012 '{"id":"0000000000000012","action":"rotateToken","args":[],"at":25,"local":true}'
enqueue 0000000000000013 '{"id":"0000000000000013","action":"tailscaleOn","args":[],"at":26,"local":true}'
enqueue 0000000000000014 '{"id":"0000000000000014","action":"tailscaleOff","args":[],"at":27,"local":true}'
enqueue 0000000000000015 '{"id":"0000000000000015","action":"profileDefault","args":["claude[work]"],"at":28,"local":true}'
enqueue 0000000000000016 '{"id":"0000000000000016","action":"profileDefault","args":["claude[]","vps1"],"at":29,"local":true}'
enqueue 0000000000000017 '{"id":"0000000000000017","action":"profileRemove","args":["claude[work]"],"at":30,"local":true}'
enqueue 0000000000000018 '{"id":"0000000000000018","action":"profileLogin","args":["pi[work]","anthropic"],"at":31,"local":true}'
enqueue 0000000000000019 '{"id":"0000000000000019","action":"profilesRefresh","args":[],"at":32,"local":true}'
enqueue 000000000000001a '{"id":"000000000000001a","action":"memoryList","args":[],"at":33,"local":true}'
enqueue 000000000000001b '{"id":"000000000000001b","action":"memoryRemove","args":["send:0"],"at":34,"local":true}'
enqueue 000000000000001c '{"id":"000000000000001c","action":"openInList","args":[],"at":35,"local":true}'
enqueue 000000000000001d '{"id":"000000000000001d","action":"fontsList","args":[],"at":36,"local":true}'
enqueue 000000000000001e '{"id":"000000000000001e","action":"folderRemove","args":["/srv/app"],"at":37,"local":true}'
enqueue 0000000000000024 '{"id":"0000000000000024","action":"themesList","args":[],"at":38,"local":true}'
enqueue 0000000000000025 "{\"id\":\"0000000000000025\",\"action\":\"themeImport\",\"args\":[\"Rose Pine\",\"$colors20\"],\"at\":39,\"local\":true}"
enqueue 0000000000000026 '{"id":"0000000000000026","action":"themesFolder","args":[],"at":40,"local":true}'
enqueue 0000000000000027 '{"id":"0000000000000027","action":"doctor","args":[],"at":41,"local":true}'
enqueue 0000000000000028 '{"id":"0000000000000028","action":"railStatus","args":[],"at":42,"local":true}'
enqueue 0000000000000029 '{"id":"0000000000000029","action":"railEnable","args":[],"at":43,"local":true}'
run_runner

assert_ok 0000000000000003 '.data == ["/srv/app","/srv/app2","/srv/a\\nb"]'
assert_ok 0000000000000004 '.text | contains("updated instabox")'
assert_ok 0000000000000005 '.text | contains("updated boat")'
assert_ok 0000000000000006 '.data[0].tool == "herdr" and .data[0].state == "behind"'
assert_ok 0000000000000007 '.text | contains("updated jev-fabric")'
assert_ok 0000000000000008 '.text | contains("machines --retry vps1")'
assert_ok 0000000000000009 '.text | contains("machines --remove vps1")'
assert_ok 000000000000000a '.text | contains("tested root@example.com")'
assert_ok 000000000000000b '.text | contains("added dev@10.0.0.5")'
assert_ok 000000000000000c '.text | contains("moved . to vps1")'
assert_ok 000000000000000d '.data.claude == "installed"'
assert_ok 000000000000000e '.data.pi == true and .data.harnesses == [] and (.text | contains("not on PATH"))'
assert_ok 000000000000000f '.data.pi == true and .data.harnesses == ["claude","pi"] and (.text | contains("not on PATH"))'
assert_ok 0000000000000010 '.data.changed == "uninstall" and .data.harnesses == ["codex"]'
grep -qxF 'reflex-gate-hooks install' "$TEST_CALLS" || fail "missing bare hooks install call"
grep -qxF 'reflex-gate-hooks install claude pi' "$TEST_CALLS" || fail "missing exact harnesses in hooks install call"
grep -qxF 'reflex-gate-hooks uninstall codex' "$TEST_CALLS" || fail "missing exact harness in hooks uninstall call"
assert_ok 0000000000000011 '.data.url == "http://192.168.1.50:8080/?p=paircode999" and (.data.svg | contains("<svg>http://192.168.1.50:8080/?p=paircode999</svg>"))'
assert_ok 0000000000000012 '.text | contains("signed out")'
assert_ok 0000000000000013 '.text | contains("tailscale --on")'
assert_ok 0000000000000014 '.text | contains("tailscale --off")'
assert_ok 0000000000000015 '.text | contains("default claude[work]")'
assert_ok 0000000000000016 '.text | contains("default claude[] on vps1")'
assert_ok 0000000000000017 '.text | contains("removed claude[work]")'
assert_ok 0000000000000018 '.text | contains("pi[work]")'
assert_ok 0000000000000019 '.data.profiles[0] == "claude[work]"'
[ -s "$REFLEX_DATA/profile-usage.json" ] || fail "profilesRefresh did not create profile-usage.json"
grep -qxF 'reflex-profiles usage' "$TEST_CALLS" || fail "profilesRefresh did not invoke reflex-profiles usage"
assert_ok 000000000000001a '.data.sends[0].id == "send:0" and .data.sends[1].id == "send:1" and .data.corrections[0].id == "corr:0"'
assert_ok 000000000000001b '(.data.sends | length) == 1 and .data.sends[0].text == "run tests"'
assert_ok 000000000000001c '.data.preferred == "attach" and .data.targets[1].id == "files"'
assert_ok 000000000000001d '.data == ["DejaVu Sans Mono","JetBrainsMono NF","JetBrainsMono Nerd Font"]'
assert_ok 000000000000001e '.text | contains("Removed folder /srv/app")'
assert_ok 0000000000000024 '.text == "Loaded 1 themes." and .data.themes[0].name == "Rose Pine"'
assert_ok 0000000000000025 '.text == "Imported Rose Pine." and .data.themes[0].background == "#101010"'
assert_ok 0000000000000026 '.text | contains("Opened /tmp/themes")'
assert_ok 0000000000000027 '.text == "Checked this desktop." and .data[0].id == "hc" and .data[0].state == "ok"'
assert_ok 0000000000000028 '.data.shellActive == true and .data.installed == true and .data.enabled == true and ((.data | has("active")) | not) and .text == "Rail enabled and running."'
assert_ok 0000000000000029 '(.text | contains("enabled reflex.rail")) and (.text | contains("synced rail")) and .data.synced == true'
grep -q '^reflex-themes --add Rose Pine ' "$TEST_CALLS" || fail "themeImport never ran reflex-themes --add"
grep -qxF 'reflex-themes --open' "$TEST_CALLS" || fail "themesFolder never ran reflex-themes --open"

assert_mode_0600 "$REFLEX_DATA/memory.json"
jq -e '(.sends | length) == 1 and ((.sends[0] | has("id")) | not)' "$REFLEX_DATA/memory.json" >/dev/null || fail "memoryRemove persisted wrong shape"
grep -qxF '/srv/app2' "$REFLEX_DATA/folders.txt" || fail "folderRemove accidentally removed /srv/app2"
! grep -qxF '/srv/app' "$REFLEX_DATA/folders.txt" || fail "folderRemove did not remove /srv/app"

enqueue 00000000000000f0 "{\"id\":\"00000000000000f0\",\"action\":\"folderCheck\",\"args\":[\"$REFLEX_DATA/\"],\"at\":70,\"local\":true}"
enqueue 00000000000000f1 '{"id":"00000000000000f1","action":"folderCheck","args":["~"],"at":71,"local":true}'
enqueue 00000000000000f2 '{"id":"00000000000000f2","action":"folderCheck","args":["/mnt/old-nowhere"],"at":72,"local":true}'
enqueue bad00000000000f3 '{"id":"bad00000000000f3","action":"folderCheck","args":["~/../etc"],"at":73,"local":true}'
enqueue bad00000000000f4 '{"id":"bad00000000000f4","action":"folderCheck","args":["rel/dir"],"at":74,"local":true}'
run_runner
assert_ok 00000000000000f0 ".data.exists == true and .data.path == \"$REFLEX_DATA\""
assert_ok 00000000000000f1 '.data.exists == true and (.data.path | startswith("/"))'
assert_fail 00000000000000f2
jq -e '.text == "/mnt/old-nowhere isn'"'"'t a folder on this desktop." and .data.exists == false' "$REFLEX_DATA/actions/done/00000000000000f2.json" >/dev/null || fail "folderCheck miss text"
assert_fail bad00000000000f3
assert_fail bad00000000000f4
rm -rf "$REFLEX_DATA/actions/rejected"/*

# About's Show in Files: one reflex-open-in call that opens the data folder in
# Files, refused off the desktop and refused with an argument.
enqueue 0000000000000040 '{"id":"0000000000000040","action":"openData","args":[],"at":60,"local":true}'
enqueue 0000000000000041 '{"id":"0000000000000041","action":"openData","args":[],"at":61,"local":false}'
enqueue 0000000000000042 '{"id":"0000000000000042","action":"openData","args":["x"],"at":62,"local":true}'
run_runner
assert_ok 0000000000000040 ".text == \"Opened $REFLEX_DATA in Files.\""
grep -qxF "reflex-open-in --no-remember --target files --cwd $REFLEX_DATA" "$TEST_CALLS" ||
  fail "openData ran: $(cat "$TEST_CALLS")"
assert_fail 0000000000000041
jq -e '.text == "Change this on the desktop itself."' "$REFLEX_DATA/actions/done/0000000000000041.json" >/dev/null ||
  fail "openData off the desktop said: $(cat "$REFLEX_DATA/actions/done/0000000000000041.json")"
assert_fail 0000000000000042

i=0
while [ "$i" -lt 40 ] && [ ! -s "$TEST_DETACHED" ]; do
  sleep 0.05
  i=$((i + 1))
done
[ -s "$TEST_DETACHED" ] || fail "detached profileLogin never wrote argv"
grep -qxF 'pi[work]' "$TEST_DETACHED" || fail "missing profile spec in detached argv"
grep -qxF 'anthropic' "$TEST_DETACHED" || fail "missing provider in detached argv"

# Test default REFLEX_PORT=47823 when REFLEX_PORT is unset in reflexd.env, missing qrencode,
# backslash folderRemove, and 180s throttle on profilesRefresh profile-usage.json
printf 'REFLEX_TOKEN=tok-secret-123\n' > "$REFLEX_DATA/reflexd.env"
enqueue 000000000000001f '{"id":"000000000000001f","action":"memoryForget","args":[],"at":38,"local":true}'
rm -f "$tmp/bin/qrencode"
mkdir -p "$tmp/sysbin"
for util in awk basename cat chmod cp date dirname find grep head id jq mkdir mktemp mv rm sed setsid sort stat touch tr wc; do
  [ -x "/usr/bin/$util" ] && ln -sfn "/usr/bin/$util" "$tmp/sysbin/$util"
done
enqueue 0000000000000020 '{"id":"0000000000000020","action":"pair","args":[],"at":39,"local":true}'
enqueue 0000000000000021 '{"id":"0000000000000021","action":"folderRemove","args":["/srv/a\\nb"],"at":40,"local":true}'
enqueue 0000000000000022 '{"id":"0000000000000022","action":"profilesRefresh","args":[],"at":41,"local":true}'
: > "$TEST_CALLS"
run_runner "$tmp/sysbin"
assert_ok 000000000000001f '(.data.sends | length) == 0 and (.data.corrections | length) == 0'
assert_mode_0600 "$REFLEX_DATA/memory.json"
assert_ok 0000000000000020 '.data.url == "http://192.168.1.50:8080/?p=paircode999" and .data.svg == null'
assert_ok 0000000000000021 '.text | contains("Removed folder /srv/a\\nb")'
! grep -qxF '/srv/a\nb' "$REFLEX_DATA/folders.txt" || fail "folderRemove did not remove backslash path"
grep -qxF '/srv/app2' "$REFLEX_DATA/folders.txt" || fail "folderRemove removed /srv/app2"
assert_ok 0000000000000022 '.data.profiles[0] == "claude[work]"'
! grep -qxF 'reflex-profiles usage' "$TEST_CALLS" || fail "profilesRefresh re-ran profile usage within 180s"
grep -q '127\.0\.0\.1:47823/api/reindex' "$TEST_CALLS" || fail "expected default port 47823 in reindex curl call"

mkdir -p "$tmp/nosync/bin"
cp "$runner" "$tmp/nosync/bin/reflex-actions"
chmod +x "$tmp/nosync/bin/reflex-actions"
mv "$tmp/bin/reflex-rail-sync" "$tmp/reflex-rail-sync.bak"
enqueue 000000000000002a '{"id":"000000000000002a","action":"railEnable","args":[],"at":42,"local":true}'
PATH="$tmp/bin:$tmp/sysbin" REFLEX_TOKEN="should-be-stripped" HC_TERMINAL_ID="999" OMARCHY_PATH="/usr/share/omarchy" "$tmp/nosync/bin/reflex-actions"
mv "$tmp/reflex-rail-sync.bak" "$tmp/bin/reflex-rail-sync"
assert_ok 000000000000002a '.data.synced == false and (.text | contains("Skipped reflex-rail-sync"))'

# 2d. Memory removal by id and timestamp: a × on a Routing memory row sends
# `send|corr:<i>:<at>`, which deletes the entry the page listed even after the
# rail has appended and trimmed sends (the Mac's lastIndex(of:)). The `at` values
# are real: 13-digit millisecond clocks, which a mawk-style awk cannot print with
# %d (its cap is 2^31), so an `awk` that caps like it stands first on PATH here.
cat > "$tmp/bin/awk" <<'SHIM'
#!/bin/sh
for a in "$@"; do
  case $a in
    *'%d'*) big=1 ;;
  esac
done
if [ "${big:-0}" = 1 ]; then
  for a in "$@"; do
    case $a in
      n=[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]*) echo 2147483647; exit 0 ;;
    esac
  done
fi
exec /usr/bin/awk "$@"
SHIM
chmod +x "$tmp/bin/awk"
cat > "$REFLEX_DATA/memory.json" <<'MEM'
{"sends":[{"at":1765584000000,"text":"hi","target":"proj"},{"at":1765584001000,"text":"run tests","target":"api"}],"corrections":[{"at":1765584002000,"text":"fix","jev":"no","chose":"yes"},{"at":1765584003000,"text":"ship","jev":"ask","chose":"approve"}]}
MEM
chmod 600 "$REFLEX_DATA/memory.json"
enqueue 0000000000000030 '{"id":"0000000000000030","action":"memoryRemove","args":["corr:1:1765584003000"],"at":50,"local":true}'
run_runner
assert_ok 0000000000000030 '(.data.corrections | length) == 1 and (.data.corrections[0].text == "fix") and (.text | contains("Removed memory entry corr:1:1765584003000"))'

enqueue 0000000000000031 '{"id":"0000000000000031","action":"memoryRemove","args":["send:0:1765584001000"],"at":51,"local":true}'
run_runner
assert_ok 0000000000000031 '(.data.sends | length) == 1 and (.data.sends[0].text == "hi")'
assert_mode_0600 "$REFLEX_DATA/memory.json"
jq -e '[(.sends // []), (.corrections // [])] | map(map(has("id")) | any) | any | not' "$REFLEX_DATA/memory.json" >/dev/null \
  || fail "memory.json kept an id field"

cp "$REFLEX_DATA/memory.json" "$tmp/mem.keep.json"
enqueue 0000000000000032 '{"id":"0000000000000032","action":"memoryRemove","args":["send:0:1765584009999"],"at":52,"local":true}'
run_runner
assert_fail 0000000000000032
jq -e '.text | contains("Memory entry not found")' "$REFLEX_DATA/actions/done/0000000000000032.json" >/dev/null \
  || fail "wrong text for a timestamp that matches no entry: $(cat "$REFLEX_DATA/actions/done/0000000000000032.json")"
cmp -s "$tmp/mem.keep.json" "$REFLEX_DATA/memory.json" || fail "a failed memoryRemove rewrote memory.json"

# 3. Refusal tests: zero stub calls allowed!
: > "$TEST_CALLS"
enqueue bad0000000000001 '{"id":"bad0000000000001","action":"exec","args":["id"],"at":1,"local":true}'
enqueue bad0000000000002 'not valid json {'
enqueue bad0000000000003 '{"id":"0000000000000000","action":"restart","args":[],"at":1,"local":true}'
enqueue bad0000000000004 '{"id":"bad0000000000004","action":"rotateToken","args":[],"at":1,"local":false}'
enqueue bad0000000000005 '{"id":"bad0000000000005","action":"tailscaleOn","args":[],"at":1}'
enqueue bad0000000000006 '{"id":"bad0000000000006","action":"tailscaleOff","args":[],"at":1,"local":false}'
enqueue bad0000000000007 '{"id":"bad0000000000007","action":"update","args":["bogus"],"at":1,"local":true}'
enqueue bad0000000000008 '{"id":"bad0000000000008","action":"folderRemove","args":["relative/path"],"at":1,"local":true}'
enqueue bad0000000000009 '{"id":"bad0000000000009","action":"folderRemove","args":["/srv/../etc"],"at":1,"local":true}'
enqueue bad000000000000a '{"id":"bad000000000000a","action":"machineAdd","args":[";id"],"at":1,"local":true}'
enqueue bad000000000000b '{"id":"bad000000000000b","action":"machineAdd","args":["a..b"],"at":1,"local":true}'
enqueue bad000000000000c '{"id":"bad000000000000c","action":"move","args":["-bad","vps1"],"at":1,"local":true}'
enqueue bad000000000000d '{"id":"bad000000000000d","action":"profileRemove","args":["claude[]"],"at":1,"local":true}'
enqueue bad000000000000e '{"id":"bad000000000000e","action":"profileRemove","args":["claude[a..b]"],"at":1,"local":true}'
enqueue bad000000000000f '{"id":"bad000000000000f","action":"memoryRemove","args":["--help"],"at":1,"local":true}'
enqueue bad0000000000010 '{"id":"bad0000000000010","action":"hooksInstall","args":["claude","pi","codex","agy"],"at":1,"local":true}'
enqueue bad0000000000011 '{"id":"bad0000000000011","action":"hooksInstall","args":["bogus"],"at":1,"local":true}'
enqueue bad0000000000012 '{"id":"bad0000000000012","action":"profileDefault","args":["claude[work]","-bad"],"at":1,"local":true}'
enqueue bad0000000000013 '{"id":"bad0000000000013","action":"update","args":["--help"],"at":1,"local":true}'
enqueue bad0000000000014 '{"id":"bad0000000000014","action":"routeKeyRemove","args":["anthropic"],"at":1,"local":true}'
enqueue bad000000000001e '{"id":"bad000000000001e","action":"routeKeyRemove","args":["typesafe"],"at":1,"local":false}'
enqueue bad000000000001f '{"id":"bad000000000001f","action":"routeKeyOpen","args":["grok"],"at":1,"local":true}'
enqueue bad0000000000020 '{"id":"bad0000000000020","action":"routeKeyOpen","args":["gemini"],"at":1,"local":false}'
enqueue bad0000000000021 '{"id":"bad0000000000021","action":"pickFolder","args":["/tmp"],"at":1,"local":true}'
enqueue bad0000000000022 '{"id":"bad0000000000022","action":"pickFolder","args":[],"at":1,"local":false}'
enqueue bad0000000000023 '{"id":"bad0000000000023","action":"hotkeyInstall","args":["SUPER+R"],"at":1,"local":true}'
enqueue bad0000000000024 '{"id":"bad0000000000024","action":"hotkeyInstall","args":[],"at":1,"local":false}'
enqueue bad0000000000015 '{"id":"bad0000000000015","action":"pair","args":[],"at":1,"local":false}'
enqueue bad0000000000016 '{"id":"bad0000000000016","action":"memoryRemove","args":["send:0:abc"],"at":1,"local":true}'
enqueue bad0000000000017 '{"id":"bad0000000000017","action":"memoryRemove","args":["send:0:"],"at":1,"local":true}'
enqueue bad0000000000018 '{"id":"bad0000000000018","action":"memoryRemove","args":["send:0:12345678901234567"],"at":1,"local":true}'
enqueue bad0000000000019 '{"id":"bad0000000000019","action":"themesFolder","args":[],"at":1,"local":false}'
enqueue bad000000000001a '{"id":"bad000000000001a","action":"themeImport","args":["Rose Pine"],"at":1,"local":true}'
enqueue bad000000000001b "{\"id\":\"bad000000000001b\",\"action\":\"themeImport\",\"args\":[\"../x\",\"$colors20\"],\"at\":1,\"local\":true}"
enqueue bad000000000001c "{\"id\":\"bad000000000001c\",\"action\":\"themeImport\",\"args\":[\"Rose Pine\",\"$colors19\"],\"at\":1,\"local\":true}"
enqueue bad000000000001d '{"id":"bad000000000001d","action":"profileUsage","args":[],"at":1,"local":true}'
run_runner
[ ! -s "$TEST_CALLS" ] || fail "refused requests still called stubs: $(cat "$TEST_CALLS")"
for bid in 1 2 3 4 5 6 7 8 9 a b c d e f 10 11 12 13 14 15 16 17 18 19 1a 1b 1c 1d; do
  case "$bid" in
    ?) assert_fail "bad000000000000$bid" ;;
    ??) assert_fail "bad00000000000$bid" ;;
  esac
done
for bid in 16 17 18 1e 1f 20 21 22 23 24; do assert_fail "bad00000000000$bid"; done
jq -e '.text == "Change this on the desktop itself."' \
  "$REFLEX_DATA/actions/done/bad000000000001e.json" >/dev/null || fail "non-local routeKeyRemove was not refused"
jq -e '.text == "Change this on the desktop itself."' \
  "$REFLEX_DATA/actions/done/bad0000000000020.json" >/dev/null || fail "non-local routeKeyOpen was not refused"
jq -e '.text == "Change this on the desktop itself."' \
  "$REFLEX_DATA/actions/done/bad0000000000022.json" >/dev/null || fail "non-local pickFolder was not refused"
jq -e '.text == "Change this on the desktop itself."' \
  "$REFLEX_DATA/actions/done/bad0000000000024.json" >/dev/null || fail "non-local hotkeyInstall was not refused"
jq -e '.text == "Change this on the desktop itself." and ((.text | contains("running/")) | not)' \
  "$REFLEX_DATA/actions/done/bad0000000000004.json" >/dev/null || fail "bad error message on rotateToken refusal: $(cat "$REFLEX_DATA/actions/done/bad0000000000004.json")"
jq -e '.text == "Change this on the desktop itself."' \
  "$REFLEX_DATA/actions/done/bad0000000000015.json" >/dev/null || fail "bad error message on non-local pair refusal: $(cat "$REFLEX_DATA/actions/done/bad0000000000015.json")"
jq -e '.text == "Change this on the desktop itself."' \
  "$REFLEX_DATA/actions/done/bad0000000000019.json" >/dev/null || fail "bad error message on non-local themesFolder refusal: $(cat "$REFLEX_DATA/actions/done/bad0000000000019.json")"

# 4. Pruning: keep at most 50 recent files, and delete > 1 hour old independently
rm -f "$REFLEX_DATA/actions/done"/*.json
n=1
while [ "$n" -le 55 ]; do
  hex=$(printf '0000000000001%03x' "$n")
  printf '{"ok":true,"text":"n=%d"}\n' "$n" > "$REFLEX_DATA/actions/done/$hex.json"
  touch -d "$((56 - n)) seconds ago" "$REFLEX_DATA/actions/done/$hex.json"
  n=$((n + 1))
done
run_runner
kept=$(find "$REFLEX_DATA/actions/done" -maxdepth 1 -type f -name '*.json' | wc -l | tr -d '[:space:]')
[ "$kept" -eq 50 ] || fail "expected exactly 50 done files after count pruning, got $kept"
[ ! -e "$REFLEX_DATA/actions/done/0000000000001001.json" ] || fail "oldest file 1001 not count-pruned"
[ ! -e "$REFLEX_DATA/actions/done/0000000000001005.json" ] || fail "oldest file 1005 not count-pruned"
[ -e "$REFLEX_DATA/actions/done/0000000000001006.json" ] || fail "file 1006 should be kept"

rm -f "$REFLEX_DATA/actions/done"/*.json
n=1
while [ "$n" -le 5 ]; do
  hex=$(printf '0000000000002%03x' "$n")
  printf '{"ok":true,"text":"age=%d"}\n' "$n" > "$REFLEX_DATA/actions/done/$hex.json"
  n=$((n + 1))
done
touch -d '2 hours ago' "$REFLEX_DATA/actions/done/0000000000002001.json"
touch -d '2 hours ago' "$REFLEX_DATA/actions/done/0000000000002002.json"
printf '{}' > "$REFLEX_DATA/actions/rejected/old.json.1"
printf '{}' > "$REFLEX_DATA/actions/rejected/fresh.json.2"
touch -d '2 hours ago' "$REFLEX_DATA/actions/rejected/old.json.1"
run_runner
[ ! -e "$REFLEX_DATA/actions/done/0000000000002001.json" ] || fail "aged done file 2001 not pruned"
[ ! -e "$REFLEX_DATA/actions/done/0000000000002002.json" ] || fail "aged done file 2002 not pruned"
kept=$(find "$REFLEX_DATA/actions/done" -maxdepth 1 -type f -name '*.json' | wc -l | tr -d '[:space:]')
[ "$kept" -eq 3 ] || fail "expected 3 fresh done files after age pruning, got $kept"
[ ! -e "$REFLEX_DATA/actions/rejected/old.json.1" ] || fail "aged rejected entry not pruned"
[ -e "$REFLEX_DATA/actions/rejected/fresh.json.2" ] || fail "fresh rejected entry should be kept"
rm -f "$REFLEX_DATA/actions/rejected/fresh.json.2"

# 4b. Stale running/ recovery (interrupted runner)
printf '{"id":"dead000000000001","action":"restart","args":[],"at":1,"local":true}\n' > "$REFLEX_DATA/actions/running/dead000000000001.json"
touch -d '15 minutes ago' "$REFLEX_DATA/actions/running/dead000000000001.json"
printf '{"id":"beef000000000002","action":"restart","args":[],"at":2,"local":true}\n' > "$REFLEX_DATA/actions/running/beef000000000002.json"
run_runner
assert_fail dead000000000001
jq -e '.text == "Interrupted."' "$REFLEX_DATA/actions/done/dead000000000001.json" >/dev/null || fail "stale running file did not report Interrupted."
[ -f "$REFLEX_DATA/actions/running/beef000000000002.json" ] || fail "fresh running file was wrongly reaped"
[ ! -e "$REFLEX_DATA/actions/done/beef000000000002.json" ] || fail "fresh running file must not have done entry"
rm -f "$REFLEX_DATA/actions/running/beef000000000002.json"

# 4c. SIGTERM trap must exit immediately, record Interrupted., and clean TMP_DIR
mkdir -p "$tmp/sigtmp"
: > "$TEST_CALLS"
enqueue feed000000000001 '{"id":"feed000000000001","action":"restart","args":[],"at":1,"local":true}'
enqueue feed000000000002 '{"id":"feed000000000002","action":"log","args":[],"at":2,"local":true}'
term_rc=0
TMPDIR="$tmp/sigtmp" TEST_KILL_PPID=1 run_runner || term_rc=$?
[ "$term_rc" -eq 143 ] || fail "expected SIGTERM exit 143, got $term_rc"
assert_fail feed000000000001
jq -e '.text == "Interrupted."' "$REFLEX_DATA/actions/done/feed000000000001.json" >/dev/null || fail "SIGTERM did not mark active running action Interrupted."
[ -f "$REFLEX_DATA/actions/queue/feed000000000002.json" ] || fail "SIGTERM did not stop before second queued action"
[ ! -e "$REFLEX_DATA/actions/done/feed000000000002.json" ] || fail "second action should not have completed after SIGTERM"
! grep -q 'journalctl' "$TEST_CALLS" || fail "journalctl ran after SIGTERM"
[ -z "$(ls -A "$tmp/sigtmp")" ] || fail "SIGTERM left temp dir behind"
rm -f "$REFLEX_DATA/actions/queue/feed000000000002.json"

# 4d. SSH_AUTH_SOCK discovery when systemd user environment lacks it
if command -v python3 >/dev/null 2>&1; then
  mkdir -p "$tmp/sshrun"
  chmod 700 "$tmp/sshrun"
  python3 - "$tmp/sshrun/ssh-agent.socket" <<'PY' &
import socket, sys, time
s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
s.bind(sys.argv[1])
s.listen(1)
time.sleep(5)
PY
  py_pid=$!
  i=0
  while [ "$i" -lt 40 ] && [ ! -S "$tmp/sshrun/ssh-agent.socket" ]; do
    sleep 0.05
    i=$((i + 1))
  done
  [ -S "$tmp/sshrun/ssh-agent.socket" ] || fail "test ssh-agent socket did not appear"
  enqueue face000000000001 '{"id":"face000000000001","action":"machineTest","args":["root@example.com"],"at":1,"local":true}'
  SSH_AUTH_SOCK="" XDG_RUNTIME_DIR="$tmp/sshrun" TEST_EXPECT_SSH_AUTH_SOCK="$tmp/sshrun/ssh-agent.socket" run_runner
  kill "$py_pid" >/dev/null 2>&1 || true
  wait "$py_pid" 2>/dev/null || true
  assert_ok face000000000001 '.text | contains("tested root@example.com")'
fi

# 5. Unit & install wiring checks
grep -q 'reflex-actions' "$repo/linux/install.sh" || fail "install.sh missing reflex-actions"
grep -q 'reflex-rail-sync' "$repo/linux/install.sh" || fail "install.sh missing reflex-rail-sync"
grep -q 'plugin\.new/reflex\.rail' "$repo/linux/install.sh" || fail "install.sh missing plugin copy"
grep -q 'reflex-actions.path' "$repo/linux/install.sh" || fail "install.sh missing reflex-actions.path"
grep -q 'reflex-actions.service' "$repo/linux/install.sh" || fail "install.sh missing reflex-actions.service"
! grep -q 'actions.*web' "$repo/linux/install.sh" || fail "install.sh must not link actions into web"
awk '
  /^\[Unit\]/ { sec = "unit"; next }
  /^\[/ { sec = "other"; next }
  sec == "unit" && /^StartLimitIntervalSec=0$/ { ok_unit = 1 }
  sec == "other" && /^TimeoutStartSec=600$/ { ok_svc = 1 }
  END { exit !(ok_unit && ok_svc) }
' "$repo/linux/systemd/reflex-actions.service" || fail "reflex-actions.service missing StartLimitIntervalSec=0 under [Unit] or TimeoutStartSec=600"
grep -q 'watchChanges: true' "$repo/linux/plugin/reflex.rail/Service.qml" || fail "Service.qml missing watchChanges"
awk '
  /id: memoryFile/ { in_mem = 1; next }
  in_mem && /\}/ { exit !ok }
  in_mem && /watchChanges: true/ { w = 1 }
  in_mem && /onFileChanged: reload\(\)/ { f = 1 }
  in_mem { ok = (w && f) }
' "$repo/linux/plugin/reflex.rail/Service.qml" || fail "Service.qml memoryFile must watchChanges and reload"
if command -v systemd-analyze >/dev/null 2>&1; then
  u=$tmp/unit
  mkdir -p "$u/run" "$u/.local/share/reflex/bin"
  printf '#!/bin/sh\n' > "$u/.local/share/reflex/bin/reflex-actions"
  chmod +x "$u/.local/share/reflex/bin/reflex-actions"
  env -u DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR="$u/run" HOME="$u" \
    systemd-analyze --user verify \
    "$repo/linux/systemd/reflex-actions.path" \
    "$repo/linux/systemd/reflex-actions.service" >/dev/null 2>&1 || fail "systemd-analyze verify failed"
fi

echo "PASS: all 40 actions, refusals, pruning, and unit wiring verified."

# 6. New desktop-only actions & reflex update
: > "$TEST_CALLS"
rm -f "$TEST_DETACHED"
printf 'DECISION_PROVIDER=typesafe\n' >> "$REFLEX_DATA/reflexd.env"
enqueue 0000000000000030 '{"id":"0000000000000030","action":"update","args":["reflex"],"at":30,"local":true}'
enqueue 0000000000000031 '{"id":"0000000000000031","action":"routeKeyRemove","args":["typesafe"],"at":31,"local":true}'
enqueue 0000000000000032 '{"id":"0000000000000032","action":"routeKeyOpen","args":["gemini"],"at":32,"local":true}'
enqueue 0000000000000033 '{"id":"0000000000000033","action":"pickFolder","args":[],"at":33,"local":true}'
enqueue 0000000000000034 '{"id":"0000000000000034","action":"hotkeyInstall","args":[],"at":34,"local":true}'
run_runner
assert_ok 0000000000000030 '.text | contains("updated reflex")'
assert_ok 0000000000000031 '.data.provider == "typesafe" and .data.removed == true and .data.restarted == true'
assert_ok 0000000000000032 '.data.provider == "gemini" and .data.opened == true'
sleep 0.2
[ -f "$TEST_DETACHED" ] || fail "routeKeyOpen did not launch terminal"
if ! grep -qx 'key' "$TEST_DETACHED" || ! grep -qx 'gemini' "$TEST_DETACHED"; then
  fail "routeKeyOpen wrong args: $(cat "$TEST_DETACHED")"
fi
assert_ok 0000000000000033 '.text == "/tmp/chosen-folder" and .data.path == "/tmp/chosen-folder" and .data.cancelled == false'
assert_ok 0000000000000034 '.data.installed == true and .data.chord == "SUPER+R" and .data.reloaded == true'
grep -q 'reflex\.rail\.ask' "$HOME/.config/hypr/bindings.lua" || fail "hotkeyInstall did not write bindings.lua"

# Cancelled pickFolder returns empty path cleanly with ok=true
PICK_CANCEL=1 enqueue 0000000000000035 '{"id":"0000000000000035","action":"pickFolder","args":[],"at":35,"local":true}'
PICK_CANCEL=1 run_runner
assert_ok 0000000000000035 '.text == "" and .data.path == "" and .data.cancelled == true'

enqueue 0000000000000036 '{"id":"0000000000000036","action":"routeProviders","args":[],"at":36,"local":false}'
run_runner
assert_ok 0000000000000036 '.data.providers[0].keySaved == true and .data.jevVersion == "0.11.2"'
enqueue 0000000000000037 '{"id":"0000000000000037","action":"railEnable","args":[],"at":37,"local":false}'
run_runner
assert_fail 0000000000000037

# 7. The /api/action contract: rail and web posts, the allowlist, the runner.
contract="$repo/linux/tests/action-contract.sh"
sh "$contract" "$repo" || fail "action contract broken in the repo"

# Each gap must fail the contract on its own: copy the three sides, drop or add
# one entry, and expect the failure named for it.
contract_copy() {
  rm -rf "$tmp/cc"
  mkdir -p "$tmp/cc/daemon/src" "$tmp/cc/linux/bin" "$tmp/cc/linux/plugin" "$tmp/cc/web"
  cp "$repo/daemon/src/action-queue.ts" "$tmp/cc/daemon/src/"
  cp "$repo/linux/bin/reflex-actions" "$tmp/cc/linux/bin/"
  cp -R "$repo/linux/plugin/reflex.rail" "$tmp/cc/linux/plugin/"
  cp "$repo/web/"*.js "$tmp/cc/web/"
}

contract_expect() {
  want=$1
  out=$(sh "$contract" "$tmp/cc" 2>&1) && fail "contract passed with $want broken"
  case $out in
    *"FAIL ($want)"*) ;;
    *) fail "contract did not name ($want): $out" ;;
  esac
}

contract_copy
sh "$contract" "$tmp/cc" > /dev/null || fail "contract failed on an unchanged copy"

contract_copy
sed -i '/^  tailscaleOn: /d' "$tmp/cc/daemon/src/action-queue.ts"
contract_expect a
contract_expect c

contract_copy
sed -i '/^    fontsList)$/d' "$tmp/cc/linux/bin/reflex-actions"
contract_expect b

contract_copy
sed -i 's/^    \*)$/    ghostAction)\n      ;;\n    *)/' "$tmp/cc/linux/bin/reflex-actions"
contract_expect c

contract_copy
sed -i "s/runAction('folderCheck'/runAction('folderCheckX'/" "$tmp/cc/web/app.js"
contract_expect a

# The rail posts nothing to /api/action: a mention in code fails, one in a
# comment (a whole line or the end of a line) does not.
contract_copy
printf '  Component.onCompleted: root.post("/api/action", { action: "ghostRail", args: [] })\n' >> "$tmp/cc/linux/plugin/reflex.rail/Service.qml"
contract_expect rail

contract_copy
printf '  readonly property string u: "http://127.0.0.1:1/api/action"\n' >> "$tmp/cc/linux/plugin/reflex.rail/Service.qml"
contract_expect rail

contract_copy
printf '  // POST /api/action later\n  property int z: 1 // see /api/action\n' >> "$tmp/cc/linux/plugin/reflex.rail/Service.qml"
sh "$contract" "$tmp/cc" > /dev/null || fail "a /api/action mention in a rail comment failed the contract"

# The web scan reads the code, so each of these must fail on its own. The name
# text is what the failure has to print.
contract_expect_text() {
  want=$1
  out=$(sh "$contract" "$tmp/cc" 2>&1) && fail "contract passed with $want"
  case $out in
    *"$want"*) ;;
    *) fail "contract did not name '$want': $out" ;;
  esac
}

# Replace text in a copy and fail the test when it was not there.
contract_sub() {
  cp "$tmp/cc/$1" "$tmp/cc/sub.orig"
  sed -i "$2" "$tmp/cc/$1"
  ! cmp -s "$tmp/cc/sub.orig" "$tmp/cc/$1" || fail "mutant did not change $1: $2"
  rm -f "$tmp/cc/sub.orig"
}

# A ghost call on the line after a regex that holds backticks and no template.
rx=$(grep -nF '/^(```|~~~)(.*)$/' "$repo/web/app.js" | head -n 1 | cut -d: -f1)
[ -n "$rx" ] || fail "web/app.js has no fenced-code regex to seed a ghost after"
contract_copy
sed -i "${rx}a\\        void runAction('ghostAt7409')" "$tmp/cc/web/app.js"
contract_expect_text "posts 'ghostAt7409'"

contract_copy
cat >> "$tmp/cc/web/app.js" << 'EOF'
function ghostBacktick(s) {
  s = s.replace(/`/g, '')
  return runAction('ghostBt', [s])
}
EOF
contract_expect_text "posts 'ghostBt'"

# Call forms: an alias fails as unreadable, the others are read.
contract_copy
printf "const go = runAction\nvoid go('ghostAlias')\n" >> "$tmp/cc/web/app.js"
contract_expect_text "runAction is used other than as a direct call"

contract_copy
printf "void runAction ('ghostSpace')\n" >> "$tmp/cc/web/app.js"
contract_expect_text "posts 'ghostSpace'"

contract_copy
printf "void runAction?.('ghostOpt')\n" >> "$tmp/cc/web/app.js"
contract_expect_text "posts 'ghostOpt'"

contract_copy
printf "void api.runAction('ghostMember')\nvoid runAction.call(null, 'ghostCall')\n" >> "$tmp/cc/web/app.js"
contract_expect_text "posts 'ghostMember'"
contract_expect_text "runAction is used other than as a direct call"

# Honest forms: a comment after the const, a const of an outer function used in
# a handler, a multi-line ternary, method definitions, an apostrophe in a
# comment inside the arguments. Each must pass with a real name and fail with a
# ghost one, so each is read and not skipped.
honest_block() {
  cat << EOF
async function honestComment() {
  const id = '$1' // pick one
  await runAction(id)
}
function honestNested(btn, f) {
  const id = f ? '$2' : 'fontsList'
  btn.addEventListener('click', async () => {
    await runAction(id)
  })
}
function honestMulti(f) {
  const id =
    f
      ? '$3'
      : 'fontsList'
  return runAction(id)
}
const honestApi = {
  runAction(action, args) { return [action, args] },
}
class HonestQ {
  async runAction(action) { return action }
}
function honestMethod() { return runAction('$4') }
function honestApostrophe() {
  return runAction(
    // don't wait
    '$5',
    [],
  )
}
EOF
}

contract_copy
sh "$contract" "$tmp/cc" > "$tmp/base.out" || fail "contract failed on an unchanged copy"
honest_block doctor pair fontsList folderRemove railStatus >> "$tmp/cc/web/app.js"
sh "$contract" "$tmp/cc" > "$tmp/honest.out" 2>&1 || fail "honest forms failed the contract: $(cat "$tmp/honest.out")"
cmp -s "$tmp/base.out" "$tmp/honest.out" || fail "honest forms changed the counts: $(cat "$tmp/honest.out")"

contract_copy
honest_block ghostH1 ghostH2 ghostH3 ghostH4 ghostH5 >> "$tmp/cc/web/app.js"
for g in ghostH1 ghostH2 ghostH3 ghostH4 ghostH5; do
  contract_expect_text "posts '$g'"
done

# A bare 'action' passes through only in the wrapper's own body.
contract_copy
printf 'function passElsewhere() { return runAction(action) }\n' >> "$tmp/cc/web/app.js"
contract_expect_text "'action' is not declared"

contract_copy
contract_sub web/app.js "s/^\\( *\\)if (action === 'hooksReinstall') await runAction('hooksRemove', \\[\\])\$/&\\n\\1void (() => runAction(action))()/"
contract_expect_text "used outside its own body"

# hooksReinstall is not an action: runHooksAction turns it into hooksRemove and
# hooksInstall, which are compared. Posted as itself it fails, and so does a
# wrapper that no longer rewrites it, and an allowlist without hooksInstall.
contract_copy
printf "void runAction('hooksReinstall')\n" >> "$tmp/cc/web/app.js"
contract_expect_text "posts 'hooksReinstall'"

contract_copy
contract_sub web/app.js "s/runAction(action === 'hooksReinstall' ? 'hooksInstall' : action, args)/runAction(action, args)/"
contract_expect_text "posts 'hooksReinstall'"

contract_copy
sed -i '/^  hooksInstall: /d' "$tmp/cc/daemon/src/action-queue.ts"
contract_expect_text "posts 'hooksInstall'"

# A wrapper that renames its action and also passes it through keeps the raw
# name, so the pass-through is compared too. The repo itself passes.
contract_copy
contract_sub web/app.js "s/^\\( *\\)const res = await runAction(action === 'hooksReinstall' ? 'hooksInstall' : action, args)\$/&\\n\\1if (args.force) await runAction(action, args)/"
contract_expect_text "posts 'hooksReinstall'"

contract_copy
contract_sub web/app.js "s/^\\( *\\)const res = await runAction(action === 'hooksReinstall' ? 'hooksInstall' : action, args)\$/\\1const next = action === 'hooksReinstall' ? 'hooksInstall' : action\\n\\1const res = await runAction(next, args)/"
sh "$contract" "$tmp/cc" > /dev/null || fail "a rename held in a const failed the contract"

# A second rename on another literal passes every other name through, so the
# raw 'hooksReinstall' still reaches a post and is compared.
contract_copy
contract_sub web/app.js "s/^\\( *\\)const res = await runAction(action === 'hooksReinstall' ? 'hooksInstall' : action, args)\$/&\\n\\1if (args.length > 9) void runAction(action === 'zzNever' ? 'hooksRemove' : action, [])/"
contract_expect_text "posts 'hooksReinstall'"

# queueAction posts too: its action is the second argument.
contract_copy
printf 'void queueAction(null, "ghostQueued")\n' >> "$tmp/cc/web/settings-panes.js"
contract_expect_text "posts 'ghostQueued'"

contract_copy
printf 'void queueAction(null, "fontsList")\nvoid queueAction(null)\n' >> "$tmp/cc/web/settings-panes.js"
contract_expect_text "a call with no readable action argument"

# A hole-free template key is read like a string key.
contract_copy
cat >> "$tmp/cc/web/app.js" << 'EOF'
void rx[`queueAction`](api, "ghostTpl")
EOF
contract_expect_text "posts 'ghostTpl'"

# The queueAction shorthand is allowed only in settings-panes.js's export.
contract_copy
printf 'const p = {queueAction}\nvoid p["queue" + "Action"](null, "ghostExposed")\n' >> "$tmp/cc/web/settings-panes.js"
contract_expect_text "queueAction is used other than as a direct call"

# The rewrites of one file do not carry to the next: a caller of a wrapper in
# another file posts the name it passes.
contract_copy
printf "void runHooksAction('hooksReinstall')\n" > "$tmp/cc/web/zz-caller.js"
contract_expect_text "posts 'hooksReinstall'"

# The rewrite probe hides only an unreadable name: any other error stops the
# scan (exit 2), where a swallowed one would let the scan exit 0.
contract_copy
cp "$repo/linux/tests/action-contract-web.mjs" "$tmp/cc/probe.mjs"
node --expose-internals "$tmp/cc/probe.mjs" "$tmp/cc/web/app.js" > /dev/null 2>&1 || fail "the unchanged scanner failed on web/app.js"
contract_sub probe.mjs "s/return names(e, scope, useFn, depth)\$/return null.x(e)/"
rc=0
node --expose-internals "$tmp/cc/probe.mjs" "$tmp/cc/web/app.js" > /dev/null 2>&1 || rc=$?
[ "$rc" -eq 2 ] || fail "the rewrite probe swallowed a non-Unreadable error (exit $rc)"

# A destructuring rename is an alias, as is the shorthand.
contract_copy
printf 'const {runAction: r2} = api\nvoid r2("ghostDestructure")\n' >> "$tmp/cc/web/app.js"
contract_expect_text "runAction is used other than as a direct call"

contract_copy
printf 'const {runAction} = api\nvoid runAction("ghostShort")\n' >> "$tmp/cc/web/app.js"
contract_expect_text "runAction is used other than as a direct call"

# Each row must fail with its text, or pass if it says 'honest'. Most failing
# rows passed the scanner at 83ce2bc (false greens there). The guard rows of 4
# (a ghost or wrong mirror, a test side that is not bare, a const L of two
# names) already failed there; they keep the wider rename reader from turning
# into a false green. The 'honest' rows failed at 83ce2bc and must now pass
# with the counts unchanged. Columns: FILE, a sed script that must change it,
# the text or 'honest'.
contract_copy
sh "$contract" "$tmp/cc" > "$tmp/base.out" || fail "contract failed on an unchanged copy"
tab=$(printf '\t')
rows=0
while IFS=$tab read -r file expr want <&3; do
  case $file in '#'* | '') continue ;; esac
  rows=$((rows + 1))
  contract_copy
  contract_sub "$file" "$expr"
  if [ "$want" = honest ]; then
    sh "$contract" "$tmp/cc" > "$tmp/honest.out" 2>&1 || fail "honest rewrite failed the contract ($expr): $(cat "$tmp/honest.out")"
    cmp -s "$tmp/base.out" "$tmp/honest.out" || fail "honest rewrite changed the counts ($expr): $(cat "$tmp/honest.out")"
  else
    contract_expect_text "$want"
  fi
done 3<< 'MUTANTS'
# 1. A write to a wrapper's action, also from a nested function.
web/app.js	s#^\( *\)if (action === 'hooksReinstall') await runAction('hooksRemove', \[\])$#\1if (args.length > 9) action = 'ghostReassign'\n&#	writes runHooksAction's own action argument
web/app.js	s#^\( *\)if (action === 'hooksReinstall') await runAction('hooksRemove', \[\])$#\1if (args.length > 9) action += 'Ghost'\n&#	writes runHooksAction's own action argument
web/app.js	s#^\( *\)if (action === 'hooksReinstall') await runAction('hooksRemove', \[\])$#\1if (args.length > 9) [action] = ['ghostArr']\n&#	writes runHooksAction's own action argument
web/settings-panes.js	s#^\( *\)const q = await ask('/api/action', {action, #\1if (o.ghost) action = 'ghostQ'\n&#	writes queueAction's own action argument
web/app.js	s#^\( *\)if (action === 'hooksReinstall') await runAction('hooksRemove', \[\])$#\1if (args.length > 9) action++\n&#	writes runHooksAction's own action argument
web/app.js	s#^\( *\)if (action === 'hooksReinstall') await runAction('hooksRemove', \[\])$#\1for (action of ['ghostFor']) break\n&#	writes runHooksAction's own action argument
web/app.js	s#^\( *\)if (action === 'hooksReinstall') await runAction('hooksRemove', \[\])$#\1for (action in {ghostIn: 1}) break\n&#	writes runHooksAction's own action argument
web/app.js	s#^\( *\)if (action === 'hooksReinstall') await runAction('hooksRemove', \[\])$#\1({a: action} = {a: 'ghostObj'})\n&#	writes runHooksAction's own action argument
web/app.js	s#^\( *\)return rx.queueAction(api, action, args, options)$#\1const later = () => { action = 'ghostLater' }\n\1later()\n&#	writes runAction's own action argument
# 1. arguments, eval and with reach the action without naming it.
web/app.js	s#^\( *\)return rx.queueAction(api, action, args, options)$#\1arguments[0] = 'ghostArgs'\n&#	'arguments' inside runAction
web/app.js	s#^\( *\)if (action === 'hooksReinstall') await runAction('hooksRemove', \[\])$#\1if (args.length > 9) eval(String(args[9]))\n&#	'eval' inside runHooksAction
web/app.js	s#^\( *\)return rx.queueAction(api, action, args, options)$#\1with (options || {}) return rx.queueAction(api, action, args, options)#	'with' inside runAction
# 1. The action is a plain parameter where callers pass it.
web/settings-panes.js	s#async function queueAction(call, action, args, opts)#async function queueAction(action, call, args, opts)#	'action' is a param, not a const holding a name
web/app.js	s#function runAction(action, args = \[\], options)#function runAction(...action)#	'action' is a param, not a const holding a name
# 2. A catch parameter is never the wrapper's action.
web/app.js	s#^\( *\)if (action === 'hooksReinstall') await runAction('hooksRemove', \[\])$#\1try { if (args.length > 9) throw 'ghostCatch' } catch (action) { void runAction(action, []) }\n&#	'action' is a catch, not a const
web/app.js	s#^\( *\)return rx.queueAction(api, action, args, options)$#\1try { if (options.g) throw 'ghostCatch' } catch (action) { return rx.queueAction(api, action, args, options) }\n&#	'action' is a catch, not a const
# 3. A post body sends one readable action.
web/app.js	s#^\( *\)if (action === 'hooksReinstall') await runAction('hooksRemove', \[\])$#\1if (args.length > 9) void api('/api/action', {action: 'hooksInstall', action: 'ghostDup'})\n&#	more than one 'action' key
web/settings-panes.js	s#{action, args: Array#{action, action: 'ghostDupQ', args: Array#	more than one 'action' key
web/app.js	s#^\( *\)if (action === 'hooksReinstall') await runAction('hooksRemove', \[\])$#\1if (args.length > 9) void api('/api/action', args, {action: 'hooksInstall'})\n&#	a body other than one object literal
# 4. Renames that mean the same are read, and nothing else is.
web/app.js	s#action === 'hooksReinstall' ? 'hooksInstall' : action#action !== 'hooksReinstall' ? action : 'hooksInstall'#	honest
web/app.js	s#action === 'hooksReinstall' ? 'hooksInstall' : action#'hooksReinstall' != action ? action : 'hooksInstall'#	honest
web/app.js	s#^\( *\)const res = await runAction(action === 'hooksReinstall' ? 'hooksInstall' : action, args)$#\1const R = 'hooksReinstall'\n\1const res = await runAction(action === R ? 'hooksInstall' : action, args)#	honest
web/app.js	s#action === 'hooksReinstall' ? 'hooksInstall' : action#action !== 'hooksReinstall' ? action : 'ghostRev'#	posts 'ghostRev'
web/app.js	s#action === 'hooksReinstall' ? 'hooksInstall' : action#action !== 'hooksReinstall' ? 'hooksInstall' : action#	posts 'hooksReinstall'
web/app.js	s#action === 'hooksReinstall' ? 'hooksInstall' : action#(args.g ? action : 'zz') === 'hooksReinstall' ? 'hooksInstall' : action#	posts 'hooksReinstall'
web/app.js	s#^\( *\)const res = await runAction(action === 'hooksReinstall' ? 'hooksInstall' : action, args)$#\1const R = args.g ? 'hooksReinstall' : 'zz'\n\1const res = await runAction(action === R ? 'hooksInstall' : action, args)#	posts 'hooksReinstall'
# 6. Only the IIFE's own top-level const api hands queueAction out.
web/settings-panes.js	$a ;(() => { const api = {queueAction}; void api['queue' + 'Action'](null, 'ghostApi2') })()	queueAction is used other than as a direct call
web/settings-panes.js	s#^\( *\)globalThis.ReflexSettingsPanes = api$#\1const leak = () => { const api = {queueAction}; return api }\n&#	queueAction is used other than as a direct call
MUTANTS
[ "$rows" -eq 28 ] || fail "read $rows mutant rows, not 28"

echo "PASS: rail and web posts, reflexd's allowlist and reflex-actions agree, and each gap fails."
