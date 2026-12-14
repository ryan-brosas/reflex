#!/bin/sh
# Test linux/bin/reflex-open-in: it lists the places this machine can open an
# agent's folder in (the terminal, Files, the editor Omarchy opens, nvim, each
# GUI editor installed, one Shell), opens the one it is asked for, remembers the
# last one picked in $REFLEX_DATA/open-in.json, falls back to the terminal
# when that place cannot run on the machine the click is for, opens a shell
# on another machine through hc and attaches to it here, opens an editor over
# ssh only when hc reaches that machine with plain ssh, and lets no hostile
# pane, machine, place or folder reach a command.
#
# A folder with a space in it is the proof that every value is one argv word:
# nothing here goes through a shell, so it arrives whole.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-open-in

[ -f "$subject" ] || {
  echo "FAIL: $subject is missing"
  exit 1
}

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/data" "$d/home"
export HOME="$d/home"
export LOG="$d/log" REFLEX_DATA="$d/data" REFLEX_ATTACH="$d/bin/reflex-attach"
export MACHINES="$d/machines.json"
: > "$LOG"
export PATH="$d/bin:$PATH"
# The editor this machine opens a folder with; the GUI editors it has.
export EDITOR=myedit
unset VISUAL || true

cat > "$d/bin/log-argv" <<'EOF'
#!/bin/sh
name=$1
shift
{
  printf '%s' "$name"
  for a in "$@"; do printf ' [%s]' "$a"; done
  printf '\n'
} >> "$LOG"
EOF
chmod +x "$d/bin/log-argv"
for c in myedit nvim omarchy-launch-editor code cursor zed windsurf subl; do
  # shellcheck disable=SC2016 # $@ expands in the fake, not here
  printf '#!/bin/sh\nexec %s/log-argv %s "$@"\n' "$d/bin" "$c" > "$d/bin/$c"
  chmod +x "$d/bin/$c"
done
# shellcheck disable=SC2016 # $@ expands in the fake, not here
printf '#!/bin/sh\nexec %s/log-argv xdg-open "$@"\n' "$d/bin" > "$d/bin/xdg-open"
# xdg-terminal-exec as the real one behaves: it knows --app-id, --title,
# --dir and --hold, and *discards* anything else ("discarding unknown option").
# A fake that logged argv and exited 0 let a wrong flag pass as if the window
# took the folder, so this one refuses what the real one would drop instead of
# logging it: the test then fails where the window would open in the wrong
# folder.
cat > "$d/bin/xdg-terminal-exec" <<'EOF'
#!/bin/sh
for a in "$@"; do
  case $a in
    --) break ;;
    --app-id=* | --title=* | --dir=* | --hold) ;;
    -*)
      printf 'xdg-terminal-exec REJECTED [%s]\n' "$a" >> "$LOG"
      printf 'xdg-terminal-exec: unknown option %s\n' "$a" >&2
      exit 2
      ;;
  esac
done
{
  printf 'xdg-terminal-exec'
  for a in "$@"; do printf ' [%s]' "$a"; done
  printf '\n'
} >> "$LOG"
EOF
# reflex-attach logs its argv the same way, so a pane with a space in it
# would show up as two words instead of one.
# shellcheck disable=SC2016 # $@ expands in the fake, not here
printf '#!/bin/sh\nexec %s/log-argv attach "$@"\n' "$d/bin" > "$d/bin/reflex-attach"
chmod +x "$d/bin/xdg-open" "$d/bin/xdg-terminal-exec" "$d/bin/reflex-attach"

# hc: what it says about the panes' folders, one shell started on vps, and
# the machine list (vps is reached by a command with a space in it, box by a
# plain ssh host; `host` is MachineStatus's field, daemon/src/hc.ts).
cat > "$d/bin/hc" <<'EOF'
#!/bin/sh
{
  printf 'hc'
  for a in "$@"; do printf ' [%s]' "$a"; done
  printf '\n'
} >> "$LOG"
case "$1 $2" in
  "machine ls") cat "$MACHINES" ;;
  "get t7") printf '{"address":"t7","state":"live","cwd":"/home/me/My Projects"}\n' ;;
  "get t8") printf '{"address":"t8","state":"live","cwd":"/tmp/a;b"}\n' ;;
  "get t9") printf '{"address":"t9","state":"live"}\n' ;;
  "get vps/t7") printf '{"address":"t7","state":"live","foreground":{"cwd":"/home/vps/api"}}\n' ;;
  "run --bg") printf '{"address":"t9x"}\n' ;;
  *)
    printf '{"error":{"kind":"not_found","message":"no terminal"}}\n'
    exit 3
    ;;
esac
EOF
chmod +x "$d/bin/hc"
printf '%s\n' '{"machines":[{"name":"vps","state":"connected","host":"boat ssh vps"},{"name":"box","state":"connected","host":"box.example"}]}' > "$MACHINES"

fail() {
  echo "FAIL: $1"
  echo "--- log"
  cat "$LOG"
  exit 1
}
reset() { : > "$LOG"; }
seen() { grep -qF -- "$1" "$LOG"; }
# setsid -f returns before the window is asked for: give it a moment.
waitfor() {
  i=0
  while [ "$i" -lt 60 ]; do
    if seen "$1"; then return 0; fi
    sleep 0.05
    i=$((i + 1))
  done
  return 1
}
pref() { cat "$REFLEX_DATA/open-in.json" 2> /dev/null; }

# install.sh copies it beside reflex-attach, where Service.qml looks for it.
grep -q 'reflex-open-in' linux/install.sh || fail "install.sh does not install reflex-open-in"
! grep -q 'eval' "$subject" || fail "reflex-open-in evals"
! grep -q 'REFLEX_TOKEN' "$subject" || fail "reflex-open-in reads REFLEX_TOKEN"

# --list: the terminal first, then Files, the editor, nvim, the GUI editors,
# and one Shell. No per-emulator rows.
reset
out=$("$subject" --list) || fail "--list exited $?"
printf '%s' "$out" | jq -e '.preferred == "attach" and .default == "attach" and .machine == "" and .ssh == false' > /dev/null ||
  fail "--list defaults: $out"
for id in attach files editor nvim code cursor zed windsurf subl shell; do
  printf '%s' "$out" | jq -e --arg id "$id" 'any(.targets[]; .id == $id)' > /dev/null ||
    fail "--list lacks $id: $out"
done
printf '%s' "$out" | jq -e '(.targets[] | select(.id == "editor") | .name) == "Editor · myedit" and (.targets[] | select(.id == "shell") | .name) == "Shell"' > /dev/null ||
  fail "--list editor and shell names: $out"
printf '%s' "$out" | jq -e '(any(.targets[]; .id == "foot" or .id == "alacritty" or .id == "xdg-terminal-exec")) | not' > /dev/null ||
  fail "--list should not list one row per terminal emulator: $out"
printf '%s' "$out" | jq -e '[.targets[].id] | .[0] == "attach" and .[1] == "files"' > /dev/null ||
  fail "--list order: $out"
# No listing line escaped its file: every place says what kind it is.
printf '%s' "$out" | jq -e '[.targets[] | .kind] | all(. == "herdr" or . == "files" or . == "terminal" or . == "editor")' > /dev/null ||
  fail "--list kinds: $out"

# Files: the folder hc knows, with a space in it and all, as one argv, and
# the choice is kept for the next click.
reset
"$subject" --target files t7 || fail "files exited $?"
waitfor 'xdg-open [/home/me/My Projects]' || fail "files argv: $(cat "$LOG")"
[ "$(pref)" = '{"preferred":"files"}' ] || fail "preference not written: $(pref)"

# A plain bead click (Service.openPreferred, --preferred) opens that place,
# and asking for it does not write the terminal back over it.
reset
"$subject" --preferred t7 || fail "--preferred exited $?"
waitfor 'xdg-open [/home/me/My Projects]' || fail "--preferred did not open Files"
if seen 'hc [run'; then fail "--preferred did not use the place picked last"; fi
[ "$(pref)" = '{"preferred":"files"}' ] || fail "--preferred rewrote the place kept: $(pref)"

# The editor Omarchy opens takes the folder, and is kept for the next click.
reset
"$subject" --target editor t7 || fail "editor exited $?"
waitfor 'omarchy-launch-editor [/home/me/My Projects]' || fail "editor argv: $(cat "$LOG")"
[ "$(pref)" = '{"preferred":"editor"}' ] || fail "editor not remembered: $(pref)"

reset
"$subject" --target nvim t7 || fail "nvim exited $?"
waitfor 'xdg-terminal-exec [--app-id=reflex.editor]' || fail "nvim argv: $(cat "$LOG")"
seen '[nvim] [/home/me/My Projects]' || fail "nvim did not take the folder: $(cat "$LOG")"

# A GUI editor takes the folder itself.
reset
"$subject" --target zed t7 || fail "zed exited $?"
waitfor 'zed [/home/me/My Projects]' || fail "zed argv: $(cat "$LOG")"

# Shell flag (--shell): a terminal in the folder, a login shell in it.
reset
"$subject" --shell t7 || fail "--shell exited $?"
waitfor 'xdg-terminal-exec [--app-id=reflex.shell]' || fail "shell argv: $(cat "$LOG")"
seen '[--dir=/home/me/My Projects]' || fail "shell's working directory: $(cat "$LOG")"
if seen 'REJECTED'; then fail "an option the real xdg-terminal-exec discards: $(cat "$LOG")"; fi

# Another machine: a throw-away login shell there through hc, falling back to
# xdg-terminal-exec when no terminal target is chosen or preferred.
printf '{"preferred":"attach"}\n' > "$REFLEX_DATA/open-in.json"
reset
"$subject" --shell vps/t7 || fail "remote shell exited $?"
waitfor 'hc [run] [--bg] [--no-parent] [--rm] [--on] [vps] [--cwd] [/home/vps/api] [--json]' ||
  fail "hc run argv: $(cat "$LOG")"
waitfor 'xdg-terminal-exec [--app-id=reflex.t9x]' || fail "the new shell's terminal: $(cat "$LOG")"
seen '[hc] [attach] [t9x]' || fail "the terminal did not attach to the new shell"

# Another machine's folder in Files: not this machine's file manager. The
# click falls back to the agent's terminal, the way the Mac falls back to
# herdr (OpenIn.swift:193), says why, and remembers nothing it could not run.
reset
"$subject" --target files t7 || fail "files exited $?"
reset
"$subject" --target files vps/t7 2> "$d/err" || fail "a remote Files click died instead of falling back"
seen 'attach [vps/t7]' || fail "a remote Files click did not open the terminal: $(cat "$LOG")"
if seen 'xdg-open' || seen 'hc [run'; then fail "Files opened another machine's folder, or a shell"; fi
grep -q 'this machine' "$d/err" || fail "no word about the file manager being this machine's: $(cat "$d/err")"
[ "$(pref)" = '{"preferred":"files"}' ] || fail "the place that could not run was remembered: $(pref)"
# Its listing says where a click there goes: the terminal, not this Files.
"$subject" --list --machine vps | jq -e '.preferred == "attach"' > /dev/null ||
  fail "another machine's listing does not say a click falls back there"

# A bead's plain click (--preferred) on that machine falls back the same way,
# and keeps the choice made here for this machine's beads.
reset
"$subject" --preferred vps/t7 2> /dev/null || fail "--preferred on another machine died instead of falling back"
seen 'attach [vps/t7]' || fail "--preferred did not fall back to the terminal: $(cat "$LOG")"
if seen 'xdg-open'; then fail "--preferred opened this machine's file manager for another machine"; fi
[ "$(pref)" = '{"preferred":"files"}' ] || fail "--preferred's fallback changed the place kept: $(pref)"

# An editor over ssh, when hc reaches that machine with plain ssh.
printf 'vps\thost.example\n' > "$REFLEX_DATA/open-in.tsv"
reset
"$subject" --list --machine vps | jq -e '.ssh == true and any(.targets[]; .id == "shell" and .name == "Shell (through hc)")' > /dev/null ||
  fail "a plain ssh machine lacks Shell (through hc), or no ssh"
"$subject" --list --machine vps | jq -e 'any(.targets[]; .id == "code" and .name == "VS Code · over ssh")' > /dev/null ||
  fail "a remote ssh editor is not listed as 'VS Code · over ssh'"
"$subject" --list | jq -e 'any(.targets[]; .id == "code" and .name == "VS Code")' > /dev/null ||
  fail "the local editor lost its plain name"
"$subject" --target code vps/t7 || fail "ssh editor exited $?"
waitfor 'code [--folder-uri] [vscode-remote://ssh-remote+host.example/home/vps/api]' ||
  fail "ssh editor argv: $(cat "$LOG")"
rm -f "$REFLEX_DATA/open-in.tsv"
"$subject" --list --machine box | jq -e '.ssh == true' > /dev/null ||
  fail "hc machine ls's host was not the ssh host"

# Reached by a command, not by plain ssh (OpenIn.swift:95): no editors in
# the listing, and an editor asked for anyway falls back rather than dying.
reset
out=$("$subject" --list --machine vps) || fail "remote --list exited $?"
printf '%s' "$out" | jq -e '.ssh == false and (any(.targets[]; .id == "files" or .id == "editor" or .id == "nvim" or .id == "code") | not) and any(.targets[]; .id == "shell")' > /dev/null ||
  fail "remote --list for a command target: $out"
kept=$(pref)
"$subject" --target code vps/t7 2> "$d/err" || fail "an editor on a command target died instead of falling back"
seen 'attach [vps/t7]' || fail "an editor on a command target did not fall back to the terminal: $(cat "$LOG")"
if seen 'code [--folder-uri]'; then fail "an editor opened over a non-ssh machine"; fi
grep -q 'plain ssh' "$d/err" || fail "no word about plain ssh: $(cat "$d/err")"
[ "$(pref)" = "$kept" ] || fail "an editor that cannot run there was remembered: $(pref)"

# A place asked for with --no-remember runs, and leaves the choice alone.
"$subject" --target zed t7 || fail "zed exited $?"
reset
"$subject" --no-remember --target attach t7 || fail "--no-remember exited $?"
seen 'attach [t7]' || fail "--no-remember did not run attach: $(cat "$LOG")"
[ "$(pref)" = '{"preferred":"zed"}' ] || fail "--no-remember rewrote the place kept: $(pref)"

# A hostile pane, machine, place or folder: refused before anything runs.
reset
kept=$(pref)
ok=0
for bad in 't7; rm -rf ~' 't 7' "$(printf 't7\nx')" '../t7' '-x' 'vps/' 'a/b/c'; do
  if "$subject" --target files "$bad" 2> /dev/null; then ok=$((ok + 1)); fi
done
[ "$ok" = 0 ] || fail "a bad pane reached a command"
if "$subject" --target files t7 --cwd relative/path 2> /dev/null; then fail "a relative folder was accepted"; fi
if "$subject" --target files t7 --cwd '/tmp/a;b' 2> /dev/null; then fail "a folder with a ; was accepted"; fi
if "$subject" --target files t7 --cwd "$(printf '/tmp/a\nb')" 2> /dev/null; then fail "a folder with a newline was accepted"; fi
if "$subject" --target files t7 --cwd "$(printf '/tmp/a\tb')" 2> /dev/null; then fail "a folder with a tab was accepted"; fi
if "$subject" --target files t7 --cwd '/tmp/a"; rm -rf b' 2> /dev/null; then fail "a folder with a quote and ; was accepted"; fi
if "$subject" --target shell --machine 'v ps' --cwd /tmp 2> /dev/null; then fail "a machine with a space was accepted"; fi
if "$subject" --target shell --machine 'v;ps' --cwd /tmp 2> /dev/null; then fail "a machine with a ; was accepted"; fi
if "$subject" --target 'fi les' t7 2> /dev/null; then fail "a place with a space was accepted"; fi
if seen 'xdg-open' || seen 'hc ['; then fail "a refused call still ran a command"; fi
[ "$(pref)" = "$kept" ] || fail "a refused call changed the place kept: $(pref)"

# The terminal itself: reflex-attach, beside this script, with the pane.
reset
"$subject" --target attach t7 || fail "attach exited $?"
seen 'attach [t7]' || fail "attach argv: $(cat "$LOG")"
[ "$(pref)" = '{"preferred":"attach"}' ] || fail "attach was not remembered: $(pref)"

# The terminal reads no folder: a pane whose cwd hc names with a ";" in it
# (no valid path, and nothing reflex-attach needs) still opens, and so does a
# pane hc knows no cwd for.
reset
"$subject" --target attach t8 || fail "attach on a pane with a ; cwd exited $?"
seen 'attach [t8]' || fail "a pane whose cwd has a ; in it did not open: $(cat "$LOG")"
if seen 'hc [get' || seen 'xdg-open' || seen 'hc [run'; then fail "a terminal click opened a place, or read a folder"; fi
reset
"$subject" --target attach t9 || fail "attach on a pane with no cwd exited $?"
seen 'attach [t9]' || fail "a pane hc knows no cwd for did not open: $(cat "$LOG")"
if seen 'xdg-open'; then fail "a terminal click opened the file manager"; fi

# A remembered Files click on such a pane keeps its terminal instead of dying
# on the folder, as the Mac falls back to herdr (OpenIn.swift:193), and does
# not rewrite the place kept.
printf '{"preferred":"files"}\n' > "$REFLEX_DATA/open-in.json"
reset
"$subject" --preferred t9 2> "$d/err" || fail "a Files click on a pane with no cwd died instead of falling back"
seen 'attach [t9]' || fail "a Files click with no folder did not fall back to the terminal: $(cat "$LOG")"
if seen 'xdg-open'; then fail "a Files click with no folder opened the file manager"; fi
grep -q 'no folder known' "$d/err" || fail "no word about the folder being unknown: $(cat "$d/err")"
[ "$(pref)" = '{"preferred":"files"}' ] || fail "a fallback rewrote the place kept: $(pref)"
printf '{"preferred":"attach"}\n' > "$REFLEX_DATA/open-in.json"

# --help says how to use it, and runs nothing.
reset
"$subject" --help > /dev/null 2>&1 || true
if seen 'hc [' || seen 'xdg-open'; then fail "--help ran something"; fi

# Terminal emulators stay runnable by name (an older open-in.json may hold
# one) but are not listed: a kept emulator reads back as Shell.
for t in foot alacritty kitty ghostty wezterm; do
  # shellcheck disable=SC2016 # $@ expands in the fake, not here
  printf '#!/bin/sh\nexec %s/log-argv %s "$@"\n' "$d/bin" "$t" > "$d/bin/$t"
  chmod +x "$d/bin/$t"
done
reset
list_terms=$("$subject" --list) || fail "--list with terminals exited $?"
printf '%s' "$list_terms" | jq -e '[.targets[].id] | index("foot") == null and index("shell") != null' > /dev/null ||
  fail "--list with terminals installed: $list_terms"
"$subject" --target foot t7 || fail "--target foot exited $?"
waitfor 'foot [--working-directory=/home/me/My Projects]' || fail "foot argv: $(cat "$LOG")"
[ "$(pref)" = '{"preferred":"shell"}' ] || fail "an emulator was kept by name: $(pref)"
reset
"$subject" --target foot vps/t7 || fail "remote --target foot exited $?"
waitfor 'foot [--app-id=reflex.t9x] [--title=api] [hc] [attach] [t9x]' || fail "remote foot argv: $(cat "$LOG")"
printf '{"preferred":"alacritty"}\n' > "$REFLEX_DATA/open-in.json"
"$subject" --list | jq -e '.preferred == "shell"' > /dev/null || fail "a kept emulator did not read back as shell"
reset
"$subject" --shell --machine vps || fail "remote --shell exited $?"
waitfor 'xdg-terminal-exec [--app-id=reflex.t9x]' || fail "remote shell terminal: $(cat "$LOG")"

# A machine without xdg-terminal-exec: only what can run is listed, and a
# kept emulator (or the first installed one) opens the shell. Each case gets a
# PATH of its own holding the stubs it names and the real tools the script
# needs, so no emulator of the host leaks in.
mkpath() { # mkpath DIR STUB... : stubs from $d/bin, plus the real tools
  mkdir -p "$1"
  dir=$1
  shift
  for s in "$@"; do ln -s "$d/bin/$s" "$dir/$s"; done
  for tool in sh jq awk cut grep head tail setsid mkdir mv cat sleep sed tr basename dirname rm sort uniq wc env; do
    p=$(command -v "$tool" 2> /dev/null || true)
    case $p in /*) [ -e "$dir/$tool" ] || ln -s "$p" "$dir/$tool" ;; esac
  done
}
base_stubs="myedit nvim omarchy-launch-editor code cursor zed windsurf subl xdg-open hc reflex-attach log-argv"
# shellcheck disable=SC2086 # one word per stub
mkpath "$d/p-none" $base_stubs
# shellcheck disable=SC2086
mkpath "$d/p-kitty" $base_stubs kitty
# shellcheck disable=SC2086
mkpath "$d/p-foot-kitty" $base_stubs foot kitty
# shellcheck disable=SC2086
mkpath "$d/p-xte" $base_stubs xdg-terminal-exec
# shellcheck disable=SC2086
mkpath "$d/p-noedit-kitty" myedit nvim xdg-open hc reflex-attach log-argv kitty

ids() { jq -r '[.targets[].id] | join(" ")'; }
shape='.targets | all(has("id") and has("name") and has("kind"))'

out=$(PATH="$d/p-none" "$subject" --list) || fail "--list with no terminal exited $?"
printf '%s' "$out" | jq -e "$shape" > /dev/null || fail "--list shape with no terminal: $out"
got=$(printf '%s' "$out" | ids)
[ "$got" = "attach files editor code cursor zed windsurf subl" ] || fail "--list with no terminal lists: $got"

out=$(PATH="$d/p-kitty" "$subject" --list) || fail "--list with kitty only exited $?"
got=$(printf '%s' "$out" | ids)
[ "$got" = "attach files editor code cursor zed windsurf subl shell" ] || fail "--list with kitty only lists: $got"

out=$(PATH="$d/p-noedit-kitty" "$subject" --list) || fail "--list without omarchy-launch-editor exited $?"
got=$(printf '%s' "$out" | ids)
[ "$got" = "attach files shell" ] || fail "--list with a terminal but no launcher lists: $got"

out=$(PATH="$d/p-xte" "$subject" --list) || fail "--list with xdg-terminal-exec exited $?"
got=$(printf '%s' "$out" | ids)
[ "$got" = "attach files editor nvim code cursor zed windsurf subl shell" ] || fail "--list with xdg-terminal-exec lists: $got"

# The saved emulator opens the shell when xdg-terminal-exec is missing.
printf '{"preferred":"kitty"}\n' > "$REFLEX_DATA/open-in.json"
reset
PATH="$d/p-foot-kitty" "$subject" --preferred t7 || fail "kept kitty, no xdg-terminal-exec, exited $?"
waitfor 'kitty [--directory] [/home/me/My Projects]' || fail "kept kitty did not open: $(cat "$LOG")"
if seen 'foot ['; then fail "foot opened over the kept kitty: $(cat "$LOG")"; fi
# A kept emulator that is gone: the first installed one.
printf '{"preferred":"alacritty"}\n' > "$REFLEX_DATA/open-in.json"
reset
PATH="$d/p-foot-kitty" "$subject" --preferred t7 || fail "gone alacritty, no xdg-terminal-exec, exited $?"
waitfor 'foot [--working-directory=/home/me/My Projects]' || fail "first installed emulator did not open: $(cat "$LOG")"
# The shell flag takes the same road, and nothing installed says so.
reset
PATH="$d/p-kitty" "$subject" --shell t7 || fail "--shell with kitty only exited $?"
waitfor 'kitty [--directory] [/home/me/My Projects]' || fail "--shell fallback: $(cat "$LOG")"
reset
if PATH="$d/p-none" "$subject" --shell t7 2> "$d/err"; then fail "--shell with no terminal exited 0"; fi
grep -q 'no terminal installed' "$d/err" || fail "no-terminal message: $(cat "$d/err")"
# With xdg-terminal-exec it stays the launcher, whatever emulator was kept.
printf '{"preferred":"kitty"}\n' > "$REFLEX_DATA/open-in.json"
reset
PATH="$d/p-xte:$d/p-kitty" "$subject" --preferred t7 || fail "kept kitty with xdg-terminal-exec exited $?"
waitfor 'xdg-terminal-exec [--app-id=reflex.shell]' || fail "launcher not used: $(cat "$LOG")"

echo "ok: open in"
