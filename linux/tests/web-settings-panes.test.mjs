// The Settings pane registry and its pure helpers (web/settings-panes.js).
// Registered in linux/check.sh --linux-only beside the rail's bun tests.
import {expect, test} from 'bun:test'
import fs from 'node:fs'

await import('../../web/settings-panes.js')
const S = globalThis.ReflexSettingsPanes

test('the ten panes keep the Mac order and titles', () => {
  expect(S.PANES.map((p) => p.id)).toEqual([
    'general',
    'rail',
    'terminal',
    'routing',
    'projects',
    'machines',
    'profiles',
    'phone',
    'setup',
    'about',
  ])
  expect(S.PANES.map((p) => p.title)).toEqual([
    'General',
    'Edge & Rail',
    'Terminal',
    'Routing',
    'Projects',
    'Machines',
    'Profiles',
    'Phone',
    'Setup',
    'About',
  ])
  for (const p of S.PANES) {
    expect(p.blurb.length).toBeGreaterThan(0)
    expect(p.keywords.length).toBeGreaterThan(0)
    expect(/^#[0-9a-f]{6}$/i.test(p.tint)).toBe(true)
  }
})

test('search reads the whole trimmed query, lowercased, in title or keywords or blurb', () => {
  const ids = (q) => S.filterPanes(q).map((p) => p.id)
  expect(ids('')).toHaveLength(10)
  expect(ids('   ')).toHaveLength(10)
  expect(ids('RAIL')).toEqual(['rail'])
  expect(ids('  Permission Guard ')).toEqual(['routing'])
  expect(ids('decision model')).toEqual(['routing', 'about'])
  expect(ids('tailscale')).toEqual(['machines', 'phone'])
  expect(ids('caffeinate')).toEqual(['general'])
  expect(ids('no such setting')).toEqual([])
})

test('rail keeps no Peek-pinning or Mac-only keywords', () => {
  expect(S.filterPanes('keep peek open').map((p) => p.id)).toEqual([])
  expect(S.filterPanes('keep the rail open').map((p) => p.id)).toEqual([])
  expect(S.filterPanes('pinned').map((p) => p.id)).toEqual([])
  const app = fs.readFileSync(new URL('../../web/app.js', import.meta.url), 'utf8')
  const rail = app.slice(app.indexOf('function renderRailSection'))
  const linuxBlock = rail.slice(rail.indexOf('if (linux) {'), rail.indexOf('function renderProfilesSection'))
  expect(linuxBlock).not.toContain('omarchy-shell reflex.rail peekPin')
  expect(linuxBlock).not.toContain('Keep Peek open')
})

test('Setup checks parser keeps the doctor order and trusts state over ok', () => {
  expect(S.parseSetupChecks(null)).toBe(null)
  expect(S.parseSetupChecks(undefined)).toBe(null)
  expect(S.parseSetupChecks({exitCode: 1})).toBe(null)
  expect(S.parseSetupChecks('[]')).toBe(null)
  expect(S.parseSetupChecks([])).toEqual([])
  const rows = S.parseSetupChecks([
    {id: 'hc', title: 'hc', state: 'ok', ok: true, detail: 'on PATH: /usr/bin/hc', fix: ''},
    {id: 'rail', title: 'rail', state: 'warn', ok: true, detail: 'off', fix: 'omarchy plugin enable reflex.rail'},
    {id: '', title: 'no id', state: 'ok', ok: true},
    {id: 'no-title', title: '  ', state: 'ok', ok: true},
    {id: 'agents', title: 'agents', state: 'sideways', ok: true, detail: 'x'},
    {id: 'reflexd', title: 'reflexd', state: 'fail', ok: false, detail: 'down', fix: 'systemctl --user start reflexd'},
    {id: 'machines', title: 'machines', state: 'info', ok: false},
  ])
  expect(rows.map((r) => r.id)).toEqual(['hc', 'rail', 'agents', 'reflexd', 'machines'])
  expect(rows.map((r) => r.ok)).toEqual([true, false, false, false, true])
  expect(rows[2].state).toBe('fail')
  expect(rows[0].fix).toBe('')
  expect(rows[3].detail).toBe('down')
  expect(S.setupMissing(rows)).toBe(3)
  expect(S.setupMissing([])).toBe(0)
  expect(S.setupMissing(null)).toBe(0)
})

test('a pane id is never guessed', () => {
  expect(S.paneById('phone').title).toBe('Phone')
  expect(S.paneById('Phone')).toBe(null)
  expect(S.paneById('')).toBe(null)
  expect(S.paneById(null)).toBe(null)
  expect(S.paneById('phone\n')).toBe(null)
})

test('opening a pane records the old one and clears forward', () => {
  let nav = {pane: 'general', back: [], forward: []}
  nav = S.openPane(nav, 'routing')
  expect(nav).toEqual({pane: 'routing', back: ['general'], forward: []})
  nav = S.openPane(nav, 'phone')
  expect(nav).toEqual({pane: 'phone', back: ['general', 'routing'], forward: []})
  // The pane already open is not a new step.
  expect(S.openPane(nav, 'phone')).toEqual(nav)
  // An unknown id changes nothing.
  expect(S.openPane(nav, 'nope')).toEqual(nav)
  // Opening after travelling drops the forward trail, as the Mac's didSet does.
  const back = S.travel(nav, 'back')
  expect(back.pane).toBe('routing')
  expect(S.openPane(back, 'setup')).toEqual({pane: 'setup', back: ['general', 'routing'], forward: []})
})

test('About names the build the Mac way, and trusts nothing it did not check', () => {
  expect(S.aboutVersion({os: 'linux', version: '0.1.203', build: '1234', commit: '52d957a'})).toBe(
    'Version 0.1.203 (1234 · 52d957a)',
  )
  expect(S.aboutVersion({os: 'linux'})).toBe('Version dev (– · dev)')
  expect(S.aboutVersion(null)).toBe('')
  expect(S.aboutVersion(undefined)).toBe('')
  expect(S.aboutVersion({})).toBe('')
  expect(S.aboutVersion({os: 'mac', version: '1.2.3'})).toBe('')
  expect(S.aboutVersion([])).toBe('')
  expect(S.aboutVersion('linux')).toBe('')
  // A field that is not the shape reflex-updates writes reads as unknown, so a
  // hand-edited linux-hub.json cannot put its own words in the pane.
  expect(S.aboutVersion({os: 'linux', version: '0.1.203', build: '12a', commit: '<x>'})).toBe(
    'Version 0.1.203 (– · dev)',
  )
  expect(S.aboutVersion({os: 'linux', version: '<b>x'})).toBe('Version dev (– · dev)')
  expect(S.aboutVersion({os: 'linux', version: 12, build: [], commit: null})).toBe('Version dev (– · dev)')
})

test('back and forward travel one pane at a time without losing the other trail', () => {
  const nav = {pane: 'setup', back: ['general', 'routing'], forward: []}
  const back = S.travel(nav, 'back')
  expect(back).toEqual({pane: 'routing', back: ['general'], forward: ['setup']})
  const fwd = S.travel(back, 'forward')
  expect(fwd).toEqual({pane: 'setup', back: ['general', 'routing'], forward: []})
  // At either end nothing moves.
  expect(S.travel({pane: 'general', back: [], forward: ['routing']}, 'back')).toEqual({
    pane: 'general',
    back: [],
    forward: ['routing'],
  })
  expect(S.travel({pane: 'setup', back: ['general'], forward: []}, 'forward')).toEqual({
    pane: 'setup',
    back: ['general'],
    forward: [],
  })
})

test('the trust pickers are the Mac TrustSection choices, in its order', () => {
  expect(S.APPROVALS.moveApproval).toEqual([
    ['ask', 'Ask every time'],
    ['made', 'Allow for sandboxes Reflex made'],
    ['always', 'Always allow'],
  ])
  expect(S.APPROVALS.fileApproval).toEqual([
    ['ask', 'Ask every time'],
    ['made', 'Allow for sandboxes Reflex made'],
    ['always', 'Always allow'],
  ])
  expect(S.APPROVALS.runApproval).toEqual([
    ['ask', 'Ask every time'],
    ['macs', 'Allow from my machines'],
    ['always', 'Always allow'],
  ])
})

test('a stored approval outside its own key set reads as ask, never as an allow', () => {
  expect(S.approvalValue({}, 'fileApproval')).toBe('ask')
  expect(S.approvalValue({fileApproval: 'made'}, 'fileApproval')).toBe('made')
  expect(S.approvalValue({fileApproval: 'always'}, 'fileApproval')).toBe('always')
  // (The two keys name different sets: "made" is files, "macs" is run.)
  expect(S.approvalValue({runApproval: 'made'}, 'runApproval')).toBe('ask')
  expect(S.approvalValue({fileApproval: 'macs'}, 'fileApproval')).toBe('ask')
  expect(S.approvalValue({runApproval: 'macs'}, 'runApproval')).toBe('macs')
  expect(S.approvalValue({runApproval: 'macs'}, 'fileApproval')).toBe('ask')
  expect(S.approvalValue({fileApproval: null}, 'fileApproval')).toBe('ask')
  expect(S.approvalValue(null, 'fileApproval')).toBe('ask')
  expect(S.approvalValue({fileApproval: 'always'}, 'nope')).toBe('ask')
  expect(S.approvalValue({moveApproval: 'made'}, 'moveApproval')).toBe('made')
  expect(S.approvalValue({moveApproval: 'macs'}, 'moveApproval')).toBe('ask')
})

test('the trust footer is the board sentence without boat or instabox, a warning only when commands run unasked', () => {
  expect(S.approvalFooter('always')).toEqual({
    text: 'Commands from any machine run here without asking. What an agent there read could steer what runs here.',
    warn: true,
  })
  expect(S.approvalFooter('ask')).toEqual({
    text: 'Commands from sandboxes ask, unless you choose Always allow.',
    warn: false,
  })
  expect(S.approvalFooter('macs')).toEqual({
    text: 'Commands from sandboxes ask, unless you choose Always allow.',
    warn: false,
  })
})

test('the reflexd line: connecting, stopped, the count, and the two restart phases', () => {
  // Offline, with or without a state: the page has heard the daemon is not there.
  expect(S.daemonLine({hasState: true, offline: true, agents: 3})).toEqual({line: 'reflexd stopped', tone: 'waiting'})
  expect(S.daemonLine({hasState: false, offline: true})).toEqual({line: 'reflexd stopped', tone: 'waiting'})
  // No state yet and not offline is the page still connecting, not a stopped daemon.
  expect(S.daemonLine({hasState: false, offline: false})).toEqual({line: 'connecting\u2026', tone: 'idle'})
  expect(S.daemonLine({})).toEqual({line: 'connecting\u2026', tone: 'idle'})
  // Running: the same words the Mac's row counts with.
  expect(S.daemonLine({hasState: true, agents: 0})).toEqual({line: '0 agents', tone: 'done'})
  expect(S.daemonLine({hasState: true, agents: 1})).toEqual({line: '1 agent', tone: 'done'})
  expect(S.daemonLine({hasState: true, agents: 12})).toEqual({line: '12 agents', tone: 'done'})
  expect(S.daemonLine({hasState: true, agents: '7'})).toEqual({line: '7 agents', tone: 'done'})
  expect(S.daemonLine({hasState: true, agents: -2})).toEqual({line: '0 agents', tone: 'done'})
  expect(S.daemonLine({hasState: true, agents: 'many'})).toEqual({line: '0 agents', tone: 'done'})
  // The phases the buttons put it in.
  expect(S.daemonLine({hasState: true, agents: 4, phase: 'restarting'})).toEqual({
    line: 'Restarting reflexd\u2026',
    tone: 'idle',
  })
  expect(S.daemonLine({hasState: false, phase: 'failed', error: 'Job for reflexd.service failed'})).toEqual({
    line: "reflexd didn't come back \u00b7 Job for reflexd.service failed",
    tone: 'waiting',
  })
  expect(S.daemonLine({phase: 'failed', error: '  '})).toEqual({line: "reflexd didn't come back", tone: 'waiting'})
  // Anything else is not a phase: the count stands.
  expect(S.daemonLine({hasState: true, agents: 2, phase: 'nonsense'})).toEqual({line: '2 agents', tone: 'done'})
})

// The page's api(): a body POSTs and queues, no body GETs the answer. `status`
// answers each GET; `posts` and `gets` record what was asked.
const ID = '0123456789abcdef'
function fakeApi(status, queue = async () => ({ok: true, id: ID})) {
  const log = {posts: [], gets: []}
  const call = async (path, body) => {
    if (body !== undefined) {
      log.posts.push({path, body})
      return queue(body)
    }
    log.gets.push(path)
    return status(log.gets.length)
  }
  return {call, log}
}
const clockOf = () => {
  const c = {t: 0, sleeps: []}
  c.now = () => c.t
  c.sleep = async (ms) => {
    c.sleeps.push(ms)
    c.t += ms
  }
  return c
}

test('queueAction waits for a done answer and gives up on a clock, not a sleep', async () => {
  const queued = {ok: true, state: 'queued'}
  const done = (ok, text) => ({ok: true, state: 'done', result: {ok, text}})
  const answers = [queued, done(true, 'ok done')]
  const a = fakeApi((n) => answers[n - 1])
  const first = await S.queueAction(a.call, 'restart', [], {timeoutMs: 30000, everyMs: 1000, sleep: async () => {}})
  expect(first).toEqual({ok: true, text: 'ok done'})
  expect(a.log.gets).toEqual([`/api/action?id=${ID}`, `/api/action?id=${ID}`])
  expect(a.log.posts).toEqual([{path: '/api/action', body: {action: 'restart', args: []}}])
  // A done answer that failed keeps what it said.
  const failed = await S.queueAction(fakeApi(() => done(false, 'Job failed: no such unit')).call, 'x', [], {sleep: async () => {}})
  expect(failed).toEqual({ok: false, text: 'Job failed: no such unit'})
  // A restart stops the reflexd that answers: two thrown fetches are not the end.
  const flaky = await S.queueAction(
    fakeApi((n) => {
      if (n <= 2) throw new Error('connection refused')
      return done(true, '')
    }).call,
    'restart',
    [],
    {tolerant: true, sleep: async () => {}},
  )
  expect(flaky.ok).toBe(true)
  // A non-ok answer is "not yet" too.
  const refused = await S.queueAction(
    fakeApi((n) => (n < 3 ? {ok: false, error: 'no such action'} : done(true, 'x'))).call,
    'restart',
    [],
    {tolerant: true, sleep: async () => {}},
  )
  expect(refused).toEqual({ok: true, text: 'x'})
  // 30 s on the fake clock, every tick an answer, and no real waiting.
  const c = clockOf()
  const t = fakeApi(() => queued)
  const out = await S.queueAction(t.call, 'restart', [], {timeoutMs: 30000, everyMs: 1000, now: c.now, sleep: c.sleep})
  expect(out).toEqual({ok: false, text: 'Timed out waiting for reflex-actions.', timedOut: true})
  expect(t.log.gets.length).toBeGreaterThan(29)
  expect(c.t).toBeGreaterThanOrEqual(30000)
})

test('queueAction keeps the result whole and polls at 250 ms for 15 s unless told otherwise', async () => {
  const data = [{id: 'm1'}]
  const r = await S.queueAction(
    fakeApi(() => ({ok: true, state: 'done', result: {ok: true, text: 't', data}})).call,
    'memoryList',
    undefined,
    {sleep: async () => {}},
  )
  expect(r).toEqual({ok: true, text: 't', data})
  // No args means an empty list on the wire.
  const a = fakeApi(() => ({ok: true, state: 'done', result: {ok: true}}))
  await S.queueAction(a.call, 'openData', undefined, {sleep: async () => {}})
  expect(a.log.posts[0].body).toEqual({action: 'openData', args: []})
  // The defaults, on the fake clock: a tick every 250 ms until 15 s are up.
  const c = clockOf()
  const t = fakeApi(() => ({ok: true, state: 'running', result: null}))
  const out = await S.queueAction(t.call, 'memoryList', [], {now: c.now, sleep: c.sleep})
  expect(out).toEqual({ok: false, text: 'Timed out waiting for reflex-actions.', timedOut: true})
  expect(new Set(c.sleeps)).toEqual(new Set([250]))
  expect(c.t).toBe(15000)
  // A done answer with no result object says so instead of passing a hole on.
  const hole = await S.queueAction(fakeApi(() => ({ok: true, state: 'done', result: null})).call, 'x', [], {sleep: async () => {}})
  expect(hole).toEqual({ok: false, text: 'reflex-actions answered nothing.'})
})

test('queueAction says why it was not queued, and lets a thrown fetch through unless tolerant', async () => {
  const never = () => {
    throw new Error('asked for status of a job that was never queued')
  }
  // An id that is not reflexd's 16 hex is not a queued job, and nothing is polled.
  for (const q of [null, {}, {ok: true, id: 'abc'}, {ok: true, id: 7}]) {
    const a = fakeApi(never, async () => q)
    expect(await S.queueAction(a.call, 'x', [])).toEqual({ok: false, text: 'reflexd did not queue that action.'})
    expect(a.log.gets).toEqual([])
  }
  // A refusal keeps reflexd's own words.
  const refused = fakeApi(never, async () => ({ok: false, error: 'action not allowed'}))
  expect(await S.queueAction(refused.call, 'x', [])).toEqual({ok: false, text: 'action not allowed'})
  // The page's 'token' error reaches the caller, from the queue and from the poll.
  const down = fakeApi(never, async () => {
    throw new Error('token')
  })
  await expect(S.queueAction(down.call, 'x', [])).rejects.toThrow('token')
  const lost = fakeApi(() => {
    throw new Error('token')
  })
  await expect(S.queueAction(lost.call, 'x', [], {sleep: async () => {}})).rejects.toThrow('token')
  // A non-ok answer ends the wait with reflexd's reason, where tolerant keeps going.
  const gone = fakeApi(() => ({ok: false, error: 'action not found'}))
  expect(await S.queueAction(gone.call, 'x', [], {sleep: async () => {}})).toEqual({ok: false, text: 'action not found'})
  expect(gone.log.gets.length).toBe(1)
  // A tolerant call whose queue fetch fails is not queued, not thrown.
  const dead = fakeApi(never, async () => {
    throw new Error('connection refused')
  })
  expect(await S.queueAction(dead.call, 'restart', [], {tolerant: true})).toEqual({
    ok: false,
    text: 'reflexd did not queue that action.',
  })
})

test('sortHarnesses keeps agy last and deduplicates', () => {
  expect(S.sortHarnesses(['agy', 'pi', 'claude', 'claude', 'codex'])).toEqual(['claude', 'codex', 'pi', 'agy'])
  expect(S.sortHarnesses(['agy[work]', 'grok', 'custom', 'claude'])).toEqual(['claude', 'grok', 'custom', 'agy[work]'])
})

test('JEV_PROVIDERS lists the 6 canonical providers and parseHooksStatus / parseToolUpdatesData validate payloads', () => {
  expect(S.JEV_PROVIDERS.map((p) => p.id)).toEqual(['typesafe', 'gemini', 'openai', 'subq', 'openrouter', 'vercel'])
  expect(S.parseHooksStatus({claude: true, codex: 'hook', pi: false, bad: true})).toEqual({claude: true, codex: 'hook', pi: false})
  expect(S.parseHooksStatus([])).toBe(null)
  expect(
    S.parseToolUpdatesData([
      {tool: 'herdr-core', installed: '1.0.0', latest: '1.1.0', state: 'behind'},
      {tool: '', state: 'current'},
      {tool: 'jev-fabric', installed: '0.10.0', latest: '0.10.0', state: 'weird'},
    ]),
  ).toEqual([
    {tool: 'herdr-core', installed: '1.0.0', latest: '1.1.0', state: 'behind'},
    {tool: 'jev-fabric', installed: '0.10.0', latest: '0.10.0', state: 'unknown'},
  ])
})

test('LINUX_PANES defines the 10 Board 15a Linux panes with Permission Guard and folded About', () => {
  expect(S.panesForHub(false)).toBe(S.PANES)
  expect(S.panesForHub(true)).toBe(S.LINUX_PANES)
  expect(S.LINUX_PANES.map((p) => p.id)).toEqual([
    'general',
    'rail',
    'terminal',
    'routing',
    'guard',
    'projects',
    'machines',
    'profiles',
    'phone',
    'setup',
  ])
  expect(S.LINUX_PANES.map((p) => p.title)).toEqual([
    'General',
    'Rail',
    'Terminal',
    'Routing',
    'Permission Guard',
    'Projects',
    'Machines',
    'Profiles',
    'Phone',
    'Setup',
  ])
  expect(S.paneById('guard', true)?.tint).toBe('#ff8a4c')
  expect(S.paneById('guard', false)).toBe(null)
  expect(S.paneById('about', true)?.id).toBe('setup')
  expect(S.filterPanes('about', true).map((p) => p.id)).toEqual(['setup'])
  expect(S.filterPanes('veto', true).map((p) => p.id)).toEqual(['guard'])
  const nav = S.openPane({pane: 'general', back: [], forward: []}, 'guard', true)
  expect(nav).toEqual({pane: 'guard', back: ['general'], forward: []})
  expect(S.travel(nav, 'back', true)).toEqual({pane: 'general', back: [], forward: ['guard']})
})

test('daemonRow words the General › Reflex row: Running with a count, Stopped with its own reason', () => {
  expect(S.daemonRow({hasState: true, agents: 12})).toEqual({title: 'Running \u00b7 12 agents', detail: 'Owns what the rail and this app show.', tone: 'done'})
  expect(S.daemonRow({hasState: true, agents: 1}).title).toBe('Running \u00b7 1 agent')
  expect(S.daemonRow({hasState: true, offline: true})).toEqual({title: 'Stopped', detail: 'It starts again by itself in a few seconds.', tone: 'waiting'})
  expect(S.daemonRow({phase: 'failed', error: 'unit failed'}).detail).toBe('unit failed')
  expect(S.daemonRow({phase: 'restarting'}).title).toBe('Restarting\u2026')
})

test('machineStatus maps a row to the board status set', () => {
  expect(S.machineStatus({link: 'connected', state: 'connected'}, 3)).toMatchObject({tone: 'ok', text: '3 agents', retry: false})
  expect(S.machineStatus({link: 'connected'}, 2)).toMatchObject({tone: 'ok', text: 'herdr tunnel · 2 agents'})
  expect(S.machineStatus({link: 'connecting'}, 0)).toMatchObject({tone: 'busy', text: 'Connecting…', busy: true})
  expect(S.machineStatus({link: 'off'}, 0)).toMatchObject({tone: 'idle', text: 'Away · not reachable over ssh', retry: true})
  expect(S.machineStatus({link: 'down', reason: 'connection timed out'}, 0)).toMatchObject({
    tone: 'warn',
    text: "Can't reach it. Is it awake, and on your tailnet?",
  })
  expect(S.machineStatus({link: 'down', reason: 'Permission denied (publickey)'}, 0).text).toBe('Sign-in needed there')
  expect(S.machineStatus({link: 'connected', state: 'error', why: 'hc is too old'}, 0).text).toBe('Its hc needs an update')
  expect(S.machineStatus({link: 'connected', enabled: false}, 0).text).toBe('Off in hc')
})

test('machineAdvice turns what reflex-machine-add said into the board advice lines', () => {
  expect(S.machineAdvice({ok: true, text: 'Tested: signed in'}, 'vps')).toEqual({ok: true, text: 'Signed in, and hc is there. Add it.', cmd: ''})
  expect(S.machineAdvice({ok: false, text: "That machine doesn't know this one's SSH key yet. Run this once: ssh-copy-id vps"}, 'vps')).toMatchObject({
    ok: false,
    cmd: 'ssh-copy-id vps',
    text: "This desktop's key isn't on it yet. Run the line below once with its password, then Test again.",
  })
  expect(S.machineAdvice({ok: false, text: 'Nothing answers SSH on it: sshd is off'}, 'vps').text).toBe(
    'Nothing answers ssh there. Turn on sshd on that machine.',
  )
  expect(S.machineAdvice({ok: false, text: "Can't reach it: is it awake?"}, 'vps').text).toBe(
    "Can't reach it. Is it awake, and on your network or tailnet?",
  )
  expect(S.machineAdvice({ok: false, text: "Signed in, but hc isn't on it. Run this"}, 'vps').text).toBe("Signed in, but hc isn't on it.")
})

test('setupBoardRows keeps the board rows, drops boat and instabox sandboxes, and points a missing key at Routing', () => {
  const rows = S.setupBoardRows(
    [
      {id: 'hc', title: 'hc', state: 'ok', ok: true, detail: 'on PATH'},
      {id: 'your-token', title: 'your token', state: 'ok', ok: true, detail: 'reflexd accepts it'},
      {id: 'decision-key', title: 'decision key', state: 'fail', ok: false, detail: 'none stored'},
      {id: 'sandboxes', title: 'sandboxes', state: 'ok', ok: true, detail: 'boat'},
      {id: 'guard-hooks', title: 'guard hooks', state: 'info', ok: true, detail: 'claude, pi'},
      {id: 'pi-extension', title: 'pi extension', state: 'info', ok: true, detail: 'ok'},
    ],
    {agents: 12, railKnown: true, railOff: true, jevVersion: '0.9.0', installed: ['claude', 'pi', 'codex'], statusDetail: 'x'},
  )
  expect(rows.map((r) => r.id)).toEqual(['hc', 'reflexd', 'decision-key', 'jev-fabric', 'agents', 'rail', 'guard-hooks', 'pi-extension'])
  expect(rows[0]).toMatchObject({title: 'hc running', detail: '12 agents'})
  expect(rows[2]).toMatchObject({detail: 'Not set. Add it in Routing.', action: 'routing', ok: false})
  expect(rows[5]).toMatchObject({detail: 'Not on the bar. Put it back in Rail.', action: 'rail'})
  expect(rows[6].detail).toBe('Installed for claude and pi.')
})

test('rowHits gives up to two row labels, and a row label alone finds its pane', () => {
  const machines = S.paneById('machines', true)
  expect(S.rowHits(machines, 'move')).toEqual(['Move every session', 'Move itself here'])
  expect(S.rowHits(machines, '')).toEqual([])
  expect(S.filterPanes('folder index', true).map((p) => p.id)).toEqual(['projects'])
  expect(S.filterPanes('vpn', true)).toEqual([])
})

test('travelTo follows the browser back and forward one pane at a time, and jumps otherwise', () => {
  let nav = {pane: 'general', back: [], forward: []}
  nav = S.openPane(nav, 'machines', true)
  nav = S.openPane(nav, 'terminal', true)
  const back = S.travelTo(nav, 'machines', true)
  expect(back.pane).toBe('machines')
  expect(back.forward).toEqual(['terminal'])
  const fwd = S.travelTo(back, 'terminal', true)
  expect(fwd).toEqual(nav)
  const jump = S.travelTo(nav, 'rail', true)
  expect(jump.pane).toBe('rail')
  expect(S.travelTo(nav, 'nope', true)).toBe(nav)
})


test('providerTooOld gates a provider by its minimum jev-fabric version, and is silent when either side is unknown', () => {
  const gemini = S.JEV_PROVIDERS.find((p) => p.id === 'gemini')
  expect(gemini.min).toBe('0.10.0')
  expect(S.providerTooOld(gemini, '0.9.9')).toBe(true)
  expect(S.providerTooOld(gemini, '0.10.0')).toBe(false)
  expect(S.providerTooOld(gemini, '1.0.0')).toBe(false)
  expect(S.providerTooOld(gemini, '')).toBe(false)
  expect(S.providerTooOld(S.JEV_PROVIDERS[0], '0.0.1')).toBe(false)
  expect(S.providerTooOld(null, '0.0.1')).toBe(false)
  expect(S.versionAtLeast('0.10.0', '0.9.0')).toBe(true)
  expect(S.versionAtLeast('0.7.0', '0.10.0')).toBe(false)
})
