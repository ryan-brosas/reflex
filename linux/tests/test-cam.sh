#!/bin/sh
# Test linux/bin/reflex-cam: missing v4l2loopback Arch/Omarchy setup guidance,
# --check, --dry-run, default port 47823, token via header/file (never URL or
# argv), live /ws/cam?role=sink binary/JSON protocol piping into ffmpeg,
# systemd unit verification, and install.sh wiring.
set -eu
cd "$(dirname "$0")/../.."
subject=$PWD/linux/bin/reflex-cam

d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/bin" "$d/data" "$d/sys/class/video4linux/video10"
export REFLEX_DATA="$d/data"
export REFLEX_CAM_SYSFS="$d/sys/class/video4linux"
export REFLEX_CAM_MODULE="$d/no-mod"
export PATH="$d/bin:$PATH"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

printf 'REFLEX_TOKEN=cam-secret-tok\n' > "$d/data/reflexd.env"

cat > "$d/bin/ffmpeg" <<EOF
#!/bin/sh
printf 'ffmpeg %s\n' "\$*" >> "$d/ffmpeg.args"
cat > "$d/ffmpeg.stdin"
EOF
chmod +x "$d/bin/ffmpeg"

# Fake video device node
: > "$d/video10"
printf 'Reflex Camera\n' > "$d/sys/class/video4linux/video10/name"

# 1. Missing v4l2loopback fails cleanly with Arch/Omarchy setup guidance.
if REFLEX_CAM_SYSFS="$d/empty-sys" sh "$subject" --check > "$d/out" 2> "$d/err"; then
  fail "missing v4l2loopback should fail"
fi
grep -q 'v4l2loopback' "$d/err" || fail "missing v4l2loopback guidance: $(cat "$d/err")"
grep -q 'pacman -S v4l2loopback-dkms' "$d/err" || fail "missing Arch pacman guidance: $(cat "$d/err")"
grep -q 'modprobe v4l2loopback' "$d/err" || fail "missing modprobe guidance: $(cat "$d/err")"

# 2. --check succeeds with explicit --device and default port 47823.
out=$(sh "$subject" --device "$d/video10" --check) || fail "--check failed"
printf '%s\n' "$out" | grep -q "device=$d/video10" || fail "--check wrong device: $out"
printf '%s\n' "$out" | grep -q 'port=47823' || fail "--check did not default to port 47823: $out"
printf '%s\n' "$out" | grep -q 'auth=header' || fail "--check missing auth=header: $out"
! printf '%s\n' "$out" | grep -q 'cam-secret-tok' || fail "--check leaked token"

# 3. --dry-run prints planned pipeline without leaking token.
dry=$(sh "$subject" --device "$d/video10" --dry-run) || fail "--dry-run failed"
printf '%s\n' "$dry" | grep -q 'ws://127.0.0.1:47823/ws/cam?role=sink' || fail "--dry-run wrong ws url: $dry"
printf '%s\n' "$dry" | grep -q "$d/video10" || fail "--dry-run missing device: $dry"
! printf '%s\n' "$dry" | grep -q 'cam-secret-tok' || fail "--dry-run leaked token"
! grep -q '7577' "$subject" || fail "reflex-cam hardcodes port 7577"

# 4. Live /ws/cam?role=sink protocol test against an ephemeral Bun WS server.
if command -v bun > /dev/null 2>&1; then
  bun - "$subject" "$d/video10" "$d" <<'BUNEOF'
import {spawn} from 'node:child_process'
import {readFileSync, existsSync} from 'node:fs'
import {join} from 'node:path'

const [subject, devPath, workDir] = process.argv.slice(2)
let gotAuth = ''
let gotUrl = ''
let gotStatus = null
let gotPong = false

const srv = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req, server) {
    gotUrl = req.url
    gotAuth = req.headers.get('authorization') || ''
    if (gotAuth !== 'Bearer cam-secret-tok') {
      return new Response('Unauthorized', {status: 401})
    }
    if (server.upgrade(req)) return undefined
    return new Response('Upgrade failed', {status: 400})
  },
  websocket: {
    open(ws) {
      ws.sendText(JSON.stringify({type: 'ping'}))
      ws.sendText(JSON.stringify({type: 'start', codec: 'h264', width: 640, height: 480, fps: 30}))
      const frame = new Uint8Array([1, 0, 0, 0, 10, 0x00, 0x00, 0x00, 0x01, 0x67, 0x42])
      ws.sendBinary(frame)
      setTimeout(() => {
        ws.sendText(JSON.stringify({type: 'stop'}))
      }, 150)
    },
    message(_ws, msg) {
      if (typeof msg === 'string') {
        const j = JSON.parse(msg)
        if (j.type === 'status') gotStatus = j
        if (j.type === 'pong') gotPong = true
      }
    },
  },
})

const child = spawn('sh', [subject, '--device', devPath], {
  env: {...process.env, REFLEX_PORT: String(srv.port)},
  stdio: ['ignore', 'pipe', 'pipe'],
})

let stderr = ''
child.stderr.on('data', (c) => {
  stderr += c.toString()
})

const deadline = Date.now() + 5000
while (Date.now() < deadline) {
  if (gotStatus?.ready === true && gotPong && existsSync(join(workDir, 'ffmpeg.stdin'))) {
    const data = readFileSync(join(workDir, 'ffmpeg.stdin'))
    if (data.length >= 6) break
  }
  await Bun.sleep(50)
}

child.kill('SIGTERM')
await new Promise((r) => child.once('exit', r))
srv.stop(true)

if (!gotUrl.endsWith('/ws/cam?role=sink')) {
  throw new Error(`unexpected ws url: ${gotUrl}`)
}
if (gotUrl.includes('cam-secret-tok')) {
  throw new Error('token leaked in ws url')
}
if (gotAuth !== 'Bearer cam-secret-tok') {
  throw new Error(`missing Bearer auth header: ${gotAuth}`)
}
if (!gotStatus || gotStatus.type !== 'status' || gotStatus.ready !== true) {
  throw new Error(`missing sink ready status: ${JSON.stringify(gotStatus)}`)
}
if (!gotPong) {
  throw new Error('sink did not reply pong to ping')
}
const args = readFileSync(join(workDir, 'ffmpeg.args'), 'utf8')
if (!args.includes('-f h264') || !args.includes(`-f v4l2 ${devPath}`)) {
  throw new Error(`unexpected ffmpeg args: ${args}`)
}
if (!args.includes('scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=#141418')) {
  throw new Error(`missing 1280x720 #141418 letterbox filter: ${args}`)
}
const payload = readFileSync(join(workDir, 'ffmpeg.stdin'))
const expected = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x42])
if (!payload.equals(expected)) {
  throw new Error(`ffmpeg stdin payload mismatch: ${payload.toString('hex')} vs ${expected.toString('hex')} (stderr=${stderr})`)
}
BUNEOF

  # 4b. Standby frame emission after idle threshold (1.5s default; 200ms in test).
  rm -f "$d/ffmpeg.args" "$d/ffmpeg.stdin"
  bun - "$subject" "$d/video10" "$d" <<'STANDBYEOF'
import {spawn} from 'node:child_process'
import {readFileSync, existsSync} from 'node:fs'
import {join} from 'node:path'

const [subject, devPath, workDir] = process.argv.slice(2)
const srv = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(req, server) {
    if (server.upgrade(req)) return undefined
    return new Response('Upgrade failed', {status: 400})
  },
  websocket: {
    open() {},
    message() {},
  },
})

const child = spawn('sh', [subject, '--device', devPath], {
  env: {...process.env, REFLEX_PORT: String(srv.port), REFLEX_CAM_STANDBY_MS: '200'},
  stdio: ['ignore', 'pipe', 'pipe'],
})

const deadline = Date.now() + 5000
while (Date.now() < deadline) {
  if (existsSync(join(workDir, 'ffmpeg.stdin'))) {
    const data = readFileSync(join(workDir, 'ffmpeg.stdin'))
    if (data.length >= 16) break
  }
  await Bun.sleep(40)
}

child.kill('SIGTERM')
await new Promise((r) => child.once('exit', r))
srv.stop(true)

const args = readFileSync(join(workDir, 'ffmpeg.args'), 'utf8')
if (!args.includes('-vcodec ppm')) {
  throw new Error(`standby did not emit ppm frame: ${args}`)
}
const standbyBuf = readFileSync(join(workDir, 'ffmpeg.stdin'))
if (!standbyBuf.subarray(0, 16).toString('ascii').startsWith('P6\n1280 720\n255\n')) {
  throw new Error(`unexpected standby ppm header: ${standbyBuf.subarray(0, 20).toString('ascii')}`)
}
STANDBYEOF
fi

# 5. Systemd unit & install.sh checks.
grep -q 'reflex-cam' linux/install.sh || fail "install.sh missing reflex-cam"
grep -q 'reflex-cam.service' linux/install.sh || fail "install.sh missing reflex-cam.service"
! grep -q 'REFLEX_TOKEN' linux/systemd/reflex-cam.service || fail "reflex-cam.service must not contain REFLEX_TOKEN"

if command -v systemd-analyze > /dev/null 2>&1; then
  u=$d/unit
  mkdir -p "$u/run" "$u/.local/share/reflex/bin"
  printf '#!/bin/sh\n' > "$u/.local/share/reflex/bin/reflex-cam"
  chmod +x "$u/.local/share/reflex/bin/reflex-cam"
  env -u DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR="$u/run" HOME="$u" \
    systemd-analyze --user verify linux/systemd/reflex-cam.service > /dev/null ||
    fail "systemd-analyze rejected reflex-cam.service"
fi

echo "ok: cam"
