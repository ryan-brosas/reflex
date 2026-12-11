#!/bin/sh
# The systemd units: reflexd.service's ExecStartPre starts herdr-core
# without reflexd's token, so no agent terminal the core starts gets it.
# Runs the unit's own command line with a fake hc that records whether it
# saw REFLEX_TOKEN.
set -eu
cd "$(dirname "$0")/../.."
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
fail() {
  echo "FAIL: $1" >&2
  exit 1
}

mkdir "$d/bin"
cat > "$d/bin/hc" << EOF
#!/bin/sh
printf 'hc %s\n' "\$*" >> "$d/log"
env | grep -q '^REFLEX_TOKEN=' && echo "hc saw token" >> "$d/log"
exit 0
EOF
chmod +x "$d/bin/hc"

pre=$(sed -n 's/^ExecStartPre=-\{0,1\}//p' linux/systemd/reflexd.service)
[ -n "$pre" ] || fail "reflexd.service has no ExecStartPre"
case $pre in
  "/bin/sh -c '"*"'") body=${pre#/bin/sh -c \'} body=${body%\'} ;;
  *) fail "ExecStartPre is not /bin/sh -c '...': $pre" ;;
esac

# As systemd runs it: the env file's token in the environment.
REFLEX_TOKEN=tok123 PATH="$d/bin:$PATH" /bin/sh -c "$body"
grep -q '^hc server start$' "$d/log" || fail "ExecStartPre did not run hc server start"
! grep -q 'hc saw token' "$d/log" || fail "hc server start got REFLEX_TOKEN: the core would hand it to every agent"

echo "ok: units"
