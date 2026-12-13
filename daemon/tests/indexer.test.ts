import {expect, test} from 'bun:test'
import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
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

// What the daemon says on stderr while `body` runs.
async function logged(body: () => Promise<void>): Promise<string> {
  const seen: string[] = []
  const write = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((s: string | Uint8Array) => {
    seen.push(String(s))
    return true
  }) as typeof process.stderr.write
  try {
    await body()
  } finally {
    process.stderr.write = write
  }
  return seen.join('')
}

const saved = (dir: string) => readFileSync(join(dir, 'folders.tsv'), 'utf8')

// A scan that dies, is killed at its 180 s limit (the same failed answer) or
// finds nothing must not wipe the list the next start depends on.
for (const [name, body] of [
  ['exits 3 after printing some folders', `printf '%s\\n' '${row('/work/partial')}'\nexit 3\n`],
  ['exits 1 with nothing', 'exit 1\n'],
  ['exits 0 with nothing', 'exit 0\n'],
  ['exits 0 with only blank lines', "printf '\\n\\n'\n"],
] as const) {
  test(`a scan that ${name} keeps the saved folders.tsv and the index, and says so`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rx-index-'))
    const d = makeDaemon(dir, join(dir, 'scan.sh'))
    try {
      const list = [row('/work/alpha'), row('/work/beta')].join('\n') + '\n'
      writeFileSync(join(dir, 'folders.tsv'), list)
      writeFileSync(join(dir, 'scan.sh'), `#!/bin/sh\n${body}`)
      chmodSync(join(dir, 'scan.sh'), 0o755)
      await d.merge(list)
      expect(await until(() => paths(d).length === 2, 1500)).toBe(true)

      const log = await logged(() => d.reindex())

      expect(log).toContain('keeping the saved project list')
      expect(saved(dir)).toBe(list)
      expect(paths(d)).toEqual(['/work/alpha', '/work/beta'])
    } finally {
      d.close()
      rmSync(dir, {recursive: true, force: true})
    }
  }, 20000)
}

// Expected value changed on purpose (it was: the second empty answer in a row
// replaces the list). /api/reindex, reflex-index and the rail call reindex()
// seconds apart, so "in a row" said nothing about time, and a drive that mounts
// late wiped the list. Narrowing the roots is reflex-roots' job: it deletes
// folders.tsv, and with none saved an empty scan is written (next test).
test('empty or failed scans never replace a non-empty saved list, however many in a row', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-index-'))
  const d = makeDaemon(dir, join(dir, 'scan.sh'))
  const scan = (body: string) => {
    writeFileSync(join(dir, 'scan.sh'), `#!/bin/sh\n${body}`)
    chmodSync(join(dir, 'scan.sh'), 0o755)
  }
  try {
    const list = [row('/work/alpha'), row('/work/beta')].join('\n') + '\n'
    writeFileSync(join(dir, 'folders.tsv'), list)
    await d.merge(list)
    expect(await until(() => paths(d).length === 2, 1500)).toBe(true)

    for (const body of ['exit 0\n', 'exit 0\n', 'exit 1\n', "printf '\\n'\n", 'exit 0\n', 'exit 0\n']) {
      scan(body)
      expect(await logged(() => d.reindex())).toContain('keeping the saved project list')
      expect(saved(dir)).toBe(list)
      expect(paths(d)).toEqual(['/work/alpha', '/work/beta'])
    }

    // A scan that finds a folder still replaces it, and the new list is kept the same way.
    scan(`printf '%s\\n' '${row('/work/gamma')}'\n`)
    await d.reindex()
    expect(saved(dir)).toBe(row('/work/gamma') + '\n')
    scan('exit 0\n')
    for (let i = 0; i < 3; i++) expect(await logged(() => d.reindex())).toContain('keeping the saved project list')
    expect(saved(dir)).toBe(row('/work/gamma') + '\n')
    expect(paths(d)).toEqual(['/work/gamma'])

    // reflex-roots deleted folders.tsv (the roots changed): the empty answer is taken.
    rmSync(join(dir, 'folders.tsv'))
    const log = await logged(() => d.reindex())
    expect(log).not.toContain('keeping the saved project list')
    expect(saved(dir)).toBe('')
    expect(await until(() => paths(d).length === 0, 1500)).toBe(true)
  } finally {
    d.close()
    rmSync(dir, {recursive: true, force: true})
  }
}, 20000)

// merge() waits up to 2 s on hc's machine.list. The first connection to the
// core socket hangs, later ones are closed at once, so a reindex started
// during that wait finishes first.
test('the saved list does not overwrite a scan that finished while it was waiting on hc', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-index-'))
  const d = makeDaemon(dir, join(dir, 'scan.sh'))
  let conns = 0
  const hub = Bun.listen({
    unix: join(dir, 'c.sock'),
    socket: {
      open(s) {
        conns++
        if (conns > 1) s.end()
      },
      data() {},
    },
  })
  try {
    writeFileSync(join(dir, 'folders.tsv'), [row('/work/alpha'), row('/work/beta')].join('\n') + '\n')
    // Only the first scan finds gamma; the indexer's own scan after the wait fails
    // and keeps the list, so a stale post of alpha would stay.
    writeFileSync(join(dir, 'scan.sh'), `#!/bin/sh\n[ -e '${dir}/ran' ] && exit 1\n: > '${dir}/ran'\nprintf '%s\\n' '${row('/work/gamma')}'\n`)
    chmodSync(join(dir, 'scan.sh'), 0o755)

    void d.indexer()
    expect(await until(() => conns === 1, 1500)).toBe(true)
    await d.reindex()
    expect(await until(() => paths(d).join() === '/work/gamma', 1500)).toBe(true)

    // Past the 2 s hc timeout the saved list's merge is done; it must not have posted.
    await new Promise((r) => setTimeout(r, 2600))
    expect(paths(d)).toEqual(['/work/gamma'])
  } finally {
    hub.stop(true)
    d.close()
    rmSync(dir, {recursive: true, force: true})
  }
}, 20000)

test('a scan that cannot start at all keeps the saved list too', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-index-'))
  const d = makeDaemon(dir, join(dir, 'no-such-scan'))
  try {
    const list = row('/work/alpha') + '\n'
    writeFileSync(join(dir, 'folders.tsv'), list)
    await d.merge(list)
    expect(await until(() => paths(d).length === 1, 1500)).toBe(true)
    const log = await logged(() => d.reindex())
    expect(log).toContain('keeping the saved project list')
    expect(saved(dir)).toBe(list)
    expect(paths(d)).toEqual(['/work/alpha'])
  } finally {
    d.close()
    rmSync(dir, {recursive: true, force: true})
  }
}, 20000)

test('a scan that succeeds still replaces the saved list, and with none saved an empty scan is taken as before', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rx-index-'))
  const d = makeDaemon(dir, join(dir, 'scan.sh'))
  try {
    writeFileSync(join(dir, 'folders.tsv'), row('/work/alpha') + '\n')
    writeFileSync(join(dir, 'scan.sh'), `#!/bin/sh\nprintf '%s\\n' '${row('/work/gamma')}'\n`)
    chmodSync(join(dir, 'scan.sh'), 0o755)
    await d.reindex()
    expect(saved(dir)).toBe(row('/work/gamma') + '\n')
    expect(await until(() => paths(d).join() === '/work/gamma', 1500)).toBe(true)

    // No saved list: nothing to keep, so an empty scan writes the empty list.
    rmSync(join(dir, 'folders.tsv'))
    writeFileSync(join(dir, 'scan.sh'), '#!/bin/sh\nexit 0\n')
    await d.reindex()
    expect(saved(dir)).toBe('')
    expect(await until(() => paths(d).length === 0, 1500)).toBe(true)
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
