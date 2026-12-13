#!/bin/sh
# Test linux/bin/reflex-themes: it reads every Ghostty-format theme in
# $REFLEX_DATA/themes the way the Mac's TermTheme.parse does, writes the list
# the page reads as /themes.json, writes one theme from the web Settings
# import form in canonical form, and opens the folder. A file with no
# background line, a dotfile, an oversize file and a colour that is not hex are
# all left out or kept at the default, a symlinked file counts, the list is one
# compact line per theme, and a bad --add writes nothing.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-themes

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT

export HOME="$d/home"
export XDG_CONFIG_HOME="$d/config"
export REFLEX_GHOSTTY_THEMES_DIR="$d/sys"
export REFLEX_DATA="$d/data"
export REFLEX_WEB="$d/web"
mkdir -p "$REFLEX_DATA" "$REFLEX_WEB" "$d/bin" "$HOME" "$XDG_CONFIG_HOME/ghostty/themes" "$REFLEX_GHOSTTY_THEMES_DIR"
export PATH="$d/bin:$PATH"
log=$d/xdg.log

cat > "$d/bin/xdg-open" <<'EOF'
#!/bin/sh
printf '%s\n' "$*" >> "$XDG_LOG"
EOF
chmod +x "$d/bin/xdg-open"
export XDG_LOG="$log"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

colors20='#101010 #111111 #222222 #333333 #444444 #555555 #666666 #777777 #AABBCC #999999 #aaaaaa #bbbbbb #cccccc #dddddd #eeeeee #111111 #222222 #333333 #444444 #555555'
colors19='#101010 #111111 #222222 #333333 #444444 #555555 #666666 #777777 #AABBCC #999999 #aaaaaa #bbbbbb #cccccc #dddddd #eeeeee #111111 #222222 #333333 #444444'

# No folder yet: an empty list, not an error.
empty=$("$subject") || fail "listing with no themes folder exited $?"
[ "$(printf '%s' "$empty" | jq -r '.themes | length')" = 0 ] || fail "no folder did not list zero themes"
[ -f "$REFLEX_WEB/themes.json" ] || fail "no themes.json written"
jq empty "$REFLEX_WEB/themes.json" || fail "themes.json is not JSON"

themes=$REFLEX_DATA/themes
mkdir -p "$themes"

cat > "$themes/Ghostty Sample" <<'THEME'
# a commented Ghostty theme
background = #101010
foreground =  #eeeeee
cursor-color = #123456
selection-background = #222222
palette = 0=#000000
palette = 15 = #ffffff
THEME
printf 'foreground = #ffffff\n' > "$themes/No Background"
printf 'background = #101010\n' > "$themes/.hidden"
printf 'background = red;}</style><img src=x>\n' > "$themes/Odd"
{
  printf 'background = #101010\n'
  i=0
  while [ "$i" -lt 1000 ]; do
    printf '# padding padding padding padding padding padding padding padding padding padding\n'
    i=$((i + 1))
  done
} > "$themes/Too Big"

"$subject" > "$d/out.json" || fail "listing exited $?"
jq -e '.themes | length == 2' "$d/out.json" > /dev/null || fail "expected two themes, got $(jq -c '.themes | length' "$d/out.json")"
jq -e '.themes[0] | .name == "Ghostty Sample" and .background == "#101010" and .foreground == "#eeeeee" and .cursor == "#123456" and .selection == "#222222"' \
  "$d/out.json" > /dev/null || fail "Ghostty Sample read wrong: $(jq -c '.themes[0]' "$d/out.json")"
jq -e '.themes[0].palette | length == 16 and .[0] == "#000000" and .[15] == "#ffffff" and .[1] == "#f7768e"' \
  "$d/out.json" > /dev/null || fail "palette read wrong: $(jq -c '.themes[0].palette' "$d/out.json")"
jq -e '.themes[1].name == "Odd" and .themes[1].background == "#1a1b26" and .themes[1].cursor == "#c0caf5"' \
  "$d/out.json" > /dev/null || fail "a non-hex colour did not fall back: $(jq -c '.themes[1]' "$d/out.json")"
jq -e '[.themes[].name] | index("No Background") == null and index(".hidden") == null and index("Too Big") == null' \
  "$d/out.json" > /dev/null || fail "a file that is not a theme was listed"
cmp -s "$d/out.json" "$REFLEX_WEB/themes.json" || fail "printed list and themes.json differ"

# --add writes the canonical Ghostty form and lists it.
"$subject" --add "Rose Pine" "$colors20" > "$d/add.json" || fail "--add exited $?"
jq -e '.themes[] | select(.name == "Rose Pine") | .background == "#101010" and .palette[4] == "#aabbcc" and .palette[15] == "#555555"' \
  "$d/add.json" > /dev/null || fail "--add did not list the new theme: $(jq -c '.themes' "$d/add.json")"
[ -f "$REFLEX_DATA/themes/Rose Pine" ] || fail "--add wrote no theme file"
grep -qxF 'background = #101010' "$themes/Rose Pine" || fail "no background line in the theme file"
grep -qxF 'foreground = #111111' "$themes/Rose Pine" || fail "no foreground line in the theme file"
grep -qxF 'cursor-color = #222222' "$themes/Rose Pine" || fail "no cursor-colour line in the theme file"
grep -qxF 'selection-background = #333333' "$themes/Rose Pine" || fail "no selection line in the theme file"
grep -qxF 'palette = 0=#444444' "$themes/Rose Pine" || fail "palette 0 wrong in the theme file"
grep -qxF 'palette = 4=#aabbcc' "$themes/Rose Pine" || fail "an uppercase colour was not written lowercase"
grep -qxF 'palette = 15=#555555' "$themes/Rose Pine" || fail "palette 15 wrong in the theme file"
[ "$(wc -l < "$themes/Rose Pine" | tr -d '[:space:]')" = 20 ] || fail "the theme file is not 20 lines"

# --add refuses what it cannot write, and writes nothing.
count_themes() { find "$themes" -maxdepth 1 -name 'Rose Pine*' | wc -l | tr -d '[:space:]'; }
before=$(count_themes)
bad_add() {
  rc=0
  "$subject" --add "$1" "$2" > /dev/null 2>&1 || rc=$?
  [ "$rc" = 2 ] || fail "--add with $3 exited $rc, expected 2"
}
bad_add '../x' "$colors20" "a traversal name"
bad_add '.x' "$colors20" "a leading dot"
bad_add 'a/b' "$colors20" "a slash"
bad_add 'a..b' "$colors20" "a double dot"
bad_add 'Rose Pine' "$colors19" "nineteen colours"
bad_add 'Rose Pine' "$colors20
more" "a newline in the colours"
bad_add 'Rose Pine
more' "$colors20" "a newline in the name"
rc=0
"$subject" --add 'Rose Pine' > /dev/null 2>&1 || rc=$?
[ "$rc" = 2 ] || fail "--add with one word exited $rc, expected 2"
[ "$(count_themes)" = "$before" ] || fail "a refused --add still wrote a theme file"

# No temp files anywhere, and themes.json is still the list on disk.
[ -z "$(find "$themes" -maxdepth 1 -name '.*.tmp.*' -print)" ] || fail "temp file left in the themes folder"
[ ! -e "$REFLEX_WEB/themes.json.new" ] || fail "temp file left beside themes.json"
jq empty "$REFLEX_WEB/themes.json" || fail "themes.json is not JSON after --add"
jq -e '.themes | length == 3' "$REFLEX_WEB/themes.json" > /dev/null || fail "themes.json missing the imported theme"

# --open makes the folder and hands it to xdg-open.
rm -rf "$themes"
: > "$log"
"$subject" --open || fail "--open exited $?"
[ -d "$themes" ] || fail "--open did not make the themes folder"
i=0
while [ "$i" -lt 40 ] && [ ! -s "$log" ]; do
  sleep 0.05
  i=$((i + 1))
done
[ -s "$log" ] || fail "--open never called xdg-open"
grep -qxF "$themes" "$log" || fail "xdg-open got $(cat "$log"), expected $themes"

# A symlinked theme file counts, as it does in the Mac's directory listing.
printf 'background = #0a0a0a\n' > "$d/linked"
ln -s "$d/linked" "$themes/Linked"
[ "$("$subject" | jq -r '[.themes[] | select(.name == "Linked" and .background == "#0a0a0a")] | length')" = 1 ] ||
  fail "a symlinked theme file was not listed"

# A full folder is one JSON line, small enough for the queue's 256 KB record.
i=0
while [ "$i" -lt 150 ]; do
  printf 'background = #101010\nforeground = #eeeeee\n' > "$themes/Many $i"
  i=$((i + 1))
done
"$subject" > "$d/many.json" || fail "listing a full folder exited $?"
n=$(jq '.themes | length' "$d/many.json")
[ "$n" = 151 ] || fail "expected 151 themes, got $n"
[ "$(wc -l < "$d/many.json" | tr -d '[:space:]')" = 1 ] || fail "the list is pretty-printed, not one line"
size=$(wc -c < "$d/many.json" | tr -d '[:space:]')
[ $((size / n)) -le 400 ] || fail "a theme costs $((size / n)) bytes, too many for the queue record"

# Also scans ~/.config/ghostty/themes and /usr/share/ghostty/themes with priority
# deduplication: REFLEX_DATA/themes > XDG_CONFIG_HOME/ghostty/themes > system.
mkdir -p "$themes"
printf 'background = #101010\n' > "$themes/Ghostty Sample"
printf 'background = #202020\n' > "$XDG_CONFIG_HOME/ghostty/themes/User Only"
printf 'background = #303030\n' > "$XDG_CONFIG_HOME/ghostty/themes/Ghostty Sample"
printf 'background = #404040\n' > "$REFLEX_GHOSTTY_THEMES_DIR/Sys Only"
printf 'background = #505050\n' > "$REFLEX_GHOSTTY_THEMES_DIR/User Only"
"$subject" > "$d/multi.json" || fail "multi-dir listing exited $?"
jq -e '.themes[] | select(.name == "Ghostty Sample") | .background == "#101010"' "$d/multi.json" > /dev/null ||
  fail "REFLEX_DATA/themes did not beat user ghostty dir"
jq -e '.themes[] | select(.name == "User Only") | .background == "#202020"' "$d/multi.json" > /dev/null ||
  fail "user ghostty dir did not beat system ghostty dir"
jq -e '.themes[] | select(.name == "Sys Only") | .background == "#404040"' "$d/multi.json" > /dev/null ||
  fail "system ghostty dir was not scanned"
[ "$(jq '[.themes[] | select(.name == "User Only")] | length' "$d/multi.json")" = 1 ] ||
  fail "duplicate theme User Only was not deduplicated"

# Omarchy active theme sync: reads colors.toml mode (dark/light) and ghostty.conf as "Omarchy".
om_dir=$d/omarchy-theme
mkdir -p "$om_dir"
cat > "$om_dir/colors.toml" <<'TOML'
mode = "dark"
background = "#000000"
TOML
cat > "$om_dir/ghostty.conf" <<'CONF'
background = #000000
foreground = #efefef
cursor-color = #f3f3f3
selection-background = #1a1a1a
palette = 0=#000000
palette = 7=#efefef
CONF
REFLEX_OMARCHY_THEME_DIR=$om_dir "$subject" > "$d/om-dark.json" || fail "omarchy dark theme failed"
jq -e '.desktopMode == "dark"' "$d/om-dark.json" > /dev/null || fail "desktopMode was not dark: $(jq -c .desktopMode "$d/om-dark.json")"
jq -e '.themes[] | select(.name == "Omarchy") | .background == "#000000" and .foreground == "#efefef" and .cursor == "#f3f3f3"' "$d/om-dark.json" > /dev/null ||
  fail "Omarchy ghostty.conf was not parsed"

cat > "$om_dir/colors.toml" <<'TOML'
mode = "light"
TOML
REFLEX_OMARCHY_THEME_DIR=$om_dir "$subject" > "$d/om-light.json" || fail "omarchy light theme failed"
jq -e '.desktopMode == "light"' "$d/om-light.json" > /dev/null || fail "desktopMode was not light"

rm -f "$om_dir/colors.toml"
: > "$om_dir/light.mode"
REFLEX_OMARCHY_THEME_DIR=$om_dir "$subject" > "$d/om-light-marker.json" || fail "omarchy light.mode failed"
jq -e '.desktopMode == "light"' "$d/om-light-marker.json" > /dev/null || fail "light.mode fallback was not light"

# reflex-theme-hook updates themes.json when invoked as an Omarchy hook.
REFLEX_OMARCHY_THEME_DIR=$om_dir REFLEX_THEMES_BIN="$subject" sh "$PWD/linux/bin/reflex-theme-hook" || fail "reflex-theme-hook failed"
jq -e '.desktopMode == "light"' "$REFLEX_WEB/themes.json" > /dev/null || fail "reflex-theme-hook did not update themes.json"

echo "PASS: reflex-themes lists, adds, refuses and opens."
