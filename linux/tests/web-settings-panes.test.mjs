// The Settings pane registry and its pure helpers (web/settings-panes.js).
// Registered in linux/check.sh --linux-only beside the rail's bun tests.
import {expect, test} from 'bun:test'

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

test('setup rows are read from the doctor and ok is never trusted', () => {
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
  // A row that claims ok with a failing state still counts as missing.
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
})

test('the trust footer is the Mac sentence, a warning only when commands run unasked', () => {
  expect(S.approvalFooter('always')).toEqual({
    text: 'Commands from boat and instabox sandboxes run here without asking.',
    warn: true,
  })
  expect(S.approvalFooter('ask')).toEqual({
    text: 'Commands from boat and instabox sandboxes ask, unless you choose Always allow.',
    warn: false,
  })
  expect(S.approvalFooter('macs')).toEqual({
    text: 'Commands from boat and instabox sandboxes ask, unless you choose Always allow.',
    warn: false,
  })
})
