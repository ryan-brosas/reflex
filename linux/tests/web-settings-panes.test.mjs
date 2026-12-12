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
