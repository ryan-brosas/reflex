#!/usr/bin/env node
import {mkdirSync, rmSync, appendFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {join} from 'node:path'

const USAGE = 'usage: fake-hyprland.mjs --runtime DIR [--name OUTPUT] [--mode WxH] [--scale N] [--log FILE]'
export const SIGNATURE = 'parity0000000000000000000000000000000000000000_0_0'

export function monitors({name = 'HEADLESS-1', mode = '3840x2160', scale = 1.5} = {}) {
  const [width, height] = mode.split('x').map(Number)
  return [{
    id: 0, name, description: 'parity headless output', make: 'parity', model: 'headless', serial: '', width, height, refreshRate: 60, x: 0, y: 0,
    activeWorkspace: {id: 1, name: '1'}, specialWorkspace: {id: 0, name: ''}, reserved: [0, 0, 0, 0], scale, transform: 0, focused: true, dpmsStatus: true,
    vrr: false, activelyTearing: false, disabled: false, currentFormat: 'XRGB8888', mirrorOf: 'none', availableModes: [],
  }]
}

const workspace = (name) => ({id: 1, name: '1', monitor: name, monitorID: 0, windows: 0, hasfullscreen: false, lastwindow: '0x0', lastwindowtitle: '', ispersistent: false})

export function answer(request, opts = {}) {
  const name = opts.name || 'HEADLESS-1'
  const cmd = request.replace(/^\[\[[^\]]*\]\]/, '').replace(/^-?j\//, '').split(/[ ;]/)[0]
  switch (cmd) {
    case 'monitors': return JSON.stringify(monitors(opts))
    case 'workspaces': return JSON.stringify([workspace(name)])
    case 'activeworkspace': return JSON.stringify(workspace(name))
    case 'clients': case 'layers': case 'devices': case 'binds': return cmd === 'layers' ? '{}' : '[]'
    case 'activewindow': return '{}'
    case 'version': return JSON.stringify({branch: 'parity', commit: '', version: '0.0.0', tag: 'v0.0.0', flags: []})
    default: return 'ok'
  }
}

export function start({runtime, log, ...opts}) {
  const dir = join(runtime, 'hypr', SIGNATURE)
  mkdirSync(dir, {recursive: true, mode: 0o700})
  const events = new Set()
  const requests = createServer((sock) => {
    let text = ''
    sock.on('data', (c) => {
      text += c
      const body = answer(text, opts)
      if (log) appendFileSync(log, JSON.stringify({request: text}) + '\n')
      sock.end(body)
    })
    sock.on('error', () => {})
  })
  const feed = createServer((sock) => {
    events.add(sock)
    sock.on('close', () => events.delete(sock))
    sock.on('error', () => events.delete(sock))
    sock.write('focusedmon>>' + (opts.name || 'HEADLESS-1') + ',1\n')
  })
  const listen = (server, file) => new Promise((ok, fail) => { server.once('error', fail); server.listen(file, ok) })
  return Promise.all([listen(requests, join(dir, '.socket.sock')), listen(feed, join(dir, '.socket2.sock'))]).then(() => ({
    signature: SIGNATURE,
    stop: () => { for (const s of events) s.destroy(); requests.close(); feed.close(); rmSync(dir, {recursive: true, force: true}) },
  }))
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const flags = {}
  for (let i = 2; i < process.argv.length; i += 2) flags[process.argv[i].replace(/^--/, '')] = process.argv[i + 1]
  if (!flags.runtime) { console.error(USAGE); process.exit(2) }
  const h = await start({runtime: flags.runtime, name: flags.name, mode: flags.mode, scale: flags.scale ? +flags.scale : undefined, log: flags.log})
  console.log('fake-hyprland ' + h.signature)
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { h.stop(); process.exit(0) })
}
