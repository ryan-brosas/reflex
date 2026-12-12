// Linux Secret Service items through `secret-tool`. Secrets go in on stdin and
// come out on stdout, never in argv.
import {spawnSync} from 'node:child_process'
import {fail} from './util'

export type Item = {service: string; username: string; label?: string}

function checkAttr(name: string, value: string) {
  if (!value || value.startsWith('-') || /[\x00-\x1f\x7f]/.test(value)) {
    fail(`a Secret Service ${name} can't be empty, start with '-', or hold control characters`)
  }
}

export function available(): boolean {
  return Boolean(process.env.DBUS_SESSION_BUS_ADDRESS && Bun.which('secret-tool', {PATH: process.env.PATH ?? ''}))
}

export function read(it: Item): string | null {
  checkAttr('service', it.service)
  checkAttr('username', it.username)
  const r = spawnSync('secret-tool', ['lookup', 'service', it.service, 'username', it.username], {
    env: process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20_000,
  })
  if (r.error) fail(`reading the Secret Service item "${it.service}" failed: ${r.error.message}`)
  if (r.status === 1 && !(r.stderr ?? '').trim()) return null
  if (r.status !== 0) {
    const detail = (r.stderr ?? '').trim()
    fail(`reading the Secret Service item "${it.service}" failed (secret-tool exit ${r.status ?? r.signal})${detail ? `: ${detail}` : ''}`)
  }
  return r.stdout
}

export function present(it: Item): boolean {
  checkAttr('service', it.service)
  checkAttr('username', it.username)
  const r = spawnSync('secret-tool', ['lookup', 'service', it.service, 'username', it.username], {
    env: process.env,
    stdio: 'ignore',
    timeout: 20_000,
  })
  return !r.error && r.status === 0
}

export function write(it: Item, value: string) {
  checkAttr('service', it.service)
  checkAttr('username', it.username)
  const label = it.label ?? `${it.service} (${it.username})`
  if (!label || /[\x00-\x1f\x7f]/.test(label)) {
    fail("a Secret Service label can't be empty or hold control characters")
  }
  const r = spawnSync('secret-tool', ['store', `--label=${label}`, 'service', it.service, 'username', it.username], {
    env: process.env,
    input: value,
    encoding: 'utf8',
    stdio: ['pipe', 'ignore', 'pipe'],
    timeout: 20_000,
  })
  if (r.error) fail(`writing the Secret Service item "${it.service}" failed: ${r.error.message}`)
  if (r.status !== 0) {
    const detail = (r.stderr ?? '').trim()
    fail(`writing the Secret Service item "${it.service}" failed (secret-tool exit ${r.status ?? r.signal})${detail ? `: ${detail}` : ''}`)
  }
  if (read(it) !== value) fail(`writing the Secret Service item "${it.service}" didn't take (is the keyring unlocked?)`)
}
