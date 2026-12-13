import {expect, test} from 'bun:test'
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {type Cfg, Daemon} from '../src/main.ts'

const row = (path: string) => [path, path.split('/').pop(), '3', 'main', '1', 'a project', ''].join('\t')

async function until(ok: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (ok()) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return ok()
}

function makeDaemon(dir: string, scan: string): Daemon {
  const cfg: Cfg = {
    sock: join(dir, 'h.sock'),
    core: join(dir, 'c.sock'),
    shell: '/bin/sh',
    backend: 'core',
    link: join(dir, 'l.sock'),
    bind: '127.0.0.1',
    port: 0,
    token: 'tok',
    jev: join(dir, 'jev'),
    harness: 'claude',
    threshold: 6000,
    home: dir,
    data: dir,
    web: dir,
    scan,
    undo: 0,
    shown: false,
  }
  return new Daemon(cfg)
}

const paths = (d: Daemon) => (d.context()?.folders ?? []).map((f) => f.path).sort()

test('the index serves the saved folders.tsv while the first scan is still running, then the scan replaces it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-index-'))
  const d = makeDaemon(dir, join(dir, 'scan.sh'))
  try {
    writeFileSync(join(dir, 'folders.tsv'), [row('/work/alpha'), row('/work/beta')].join('\n') + '\n')
    // A cold disk: the scan takes seconds before it prints anything.
    writeFileSync(join(dir, 'scan.sh'), `#!/bin/sh\nsleep 2\nprintf '%s\\n' '${row('/work/gamma')}'\n`)
    chmodSync(join(dir, 'scan.sh'), 0o755)
    expect(paths(d)).toEqual([])

    void d.indexer()

    // Well inside the scan's first two seconds the saved list is already there.
    expect(await until(() => paths(d).length === 2, 1500)).toBe(true)
    expect(paths(d)).toEqual(['/work/alpha', '/work/beta'])

    // Then the rescan lands, as before.
    expect(await until(() => paths(d).join() === '/work/gamma', 8000)).toBe(true)
  } finally {
    d.close()
    rmSync(dir, {recursive: true, force: true})
  }
}, 20000)

test('with no saved folders.tsv the index starts empty and the scan fills it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-index-'))
  const d = makeDaemon(dir, join(dir, 'scan.sh'))
  try {
    writeFileSync(join(dir, 'scan.sh'), `#!/bin/sh\nprintf '%s\\n' '${row('/work/gamma')}'\n`)
    chmodSync(join(dir, 'scan.sh'), 0o755)
    void d.indexer()
    expect(await until(() => paths(d).join() === '/work/gamma', 5000)).toBe(true)
  } finally {
    d.close()
    rmSync(dir, {recursive: true, force: true})
  }
}, 20000)
