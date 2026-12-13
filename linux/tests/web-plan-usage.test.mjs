// web/plan-usage.js: the plan bars on Settings › Profiles' accounts, ported
// from the Mac's LoginUsage (app/Sources/Reflex/ProfilesPane.swift:38-133).
// Registered in linux/check.sh --linux-only beside the rail's bun tests.
import {expect, test} from 'bun:test'

await import('../../web/plan-usage.js')
const U = globalThis.ReflexPlanUsage
const now = 1_700_000_000_000
const win = (label, percent, resetsAt = null) => ({label, percent, resetsAt})
const usage = (...windows) => ({profile: 'claude[work]', plan: 'Max 20x', windows, at: now})

test('rows pair the week and the 5 hours, and read a group from either side', () => {
  const all = U.rows(usage(win('Week', 31), win('5 hours', 47)))
  expect(all.map((r) => r.name)).toEqual(['All models'])
  expect(all[0].paired).toBe(true)
  expect(all[0].week.label).toBe('Week')
  expect(all[0].short.label).toBe('5 hours')

  const gem = U.rows(usage(win('Gemini · 5h', 12), win('Gemini · Week', 30), win('Claude & GPT · Week', 4)))
  expect(gem.map((r) => r.name)).toEqual(['Gemini', 'Claude & GPT'])
  expect(gem[0].paired).toBe(true)
  expect(gem[1].paired).toBe(false)
  expect(gem[1].week.percent).toBe(4)

  const fable = U.rows(usage(win('Week · Fable', 8)))
  expect(fable.map((r) => r.name)).toEqual(['Fable'])
  expect(fable[0].week.percent).toBe(8)

  const odd = U.rows(usage(win('Something else', 5)))
  expect(odd.map((r) => r.name)).toEqual(['Something else'])
  expect(odd[0].other.percent).toBe(5)
})

test('resets is nil with nothing used, together when the times agree, else per limit', () => {
  expect(U.resets(usage(win('Week', 0, now + 86_400_000)), now)).toBe(null)

  const together = now + (6 * 3600 + 28 * 60) * 1000
  expect(
    U.resets(usage(win('Week', 10, together), win('5 hours', 0, together + 30_000)), now),
  ).toBe('resets in 6h 28m')

  const apart = U.resets(
    usage(win('Week', 10, now + 2 * 86_400_000), win('5 hours', 20, now + (2 * 3600 + 37 * 60) * 1000)),
    now,
  )
  expect(apart.startsWith('resets: 5h in 2h 37m · week ')).toBe(true)

  const clash = U.resets(
    usage(
      win('Gemini · 5h', 10, now + 1 * 3600 * 1000),
      win('Claude · 5h', 20, now + 2 * 3600 * 1000),
    ),
    now,
  )
  expect(clash).toContain('Gemini 5h in ')
  expect(clash).toContain('Claude 5h in ')
})

test('until and ago follow the Mac thresholds', () => {
  expect(U.until(now + 60_000, now)).toBe('now')
  expect(U.until(now + 12 * 60_000, now)).toBe('in 12m')
  expect(U.until(now + (6 * 3600 + 28 * 60) * 1000, now)).toBe('in 6h 28m')
  expect(U.until(now + 11 * 3600 * 1000, now)).toBe('in 11h')
  expect(U.ago(now - 3 * 60_000, now)).toBe('3m ago')
  expect(U.ago(now - 5_000, now)).toBe('1m ago')
  expect(U.ago(now - 2 * 3600_000, now)).toBe('2h ago')
  expect(U.ago(now - 26 * 3600_000, now)).toBe('1d ago')
})

test('tint turns red at 90 and amber at 75, otherwise the harness tint', () => {
  expect(U.tint(90, '#123456')).toBe('#ff5f57')
  expect(U.tint(100, '#123456')).toBe('#ff5f57')
  expect(U.tint(75, '#123456')).toBe('#ffb224')
  expect(U.tint(89, '#123456')).toBe('#ffb224')
  expect(U.tint(74, '#123456')).toBe('#123456')
})

test('parse drops non-arrays, unnamed specs and bad percents, and clamps', () => {
  expect(U.parse({}).size).toBe(0)
  expect(U.parse('nope').size).toBe(0)
  expect(U.parse(null).size).toBe(0)
  const m = U.parse([
    {profile: 'claude', windows: [win('Week', 1)], at: 1},
    {profile: 42, windows: [win('Week', 1)], at: 1},
    {
      profile: 'claude[work]',
      plan: 'Max 20x',
      windows: [
        win('Week', 31),
        win('5 hours', 150),
        win('Week · Opus', -5),
        win('', 10),
        win('X', '7'),
      ],
      at: 123,
    },
    {profile: 'claude[work]', windows: [win('Week', 99)], at: 9},
  ])
  expect([...m.keys()]).toEqual(['claude[work]'])
  const u = m.get('claude[work]')
  expect(u.plan).toBe('Max 20x')
  expect(u.at).toBe(123)
  expect(u.windows.map((w) => w.percent)).toEqual([31, 100, 0])
})

test('barsHtml is empty without windows, and marks a stale answer', () => {
  const esc = (s) =>
    String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  expect(U.barsHtml(usage(), 'claude', '#d97857', now, esc)).toBe('')
  const stale = {profile: 'claude[tom]', at: now - 180_000, error: 'not signed in', windows: [win('Week', 31)]}
  const h = U.barsHtml(stale, 'claude', '#d97857', now, esc)
  expect(h).toContain('class="prof-usage stale"')
  expect(h).toContain('As of 3m ago: not signed in')
  expect(h).toContain('width:31%')
})

test('barsHtml never passes a label through raw, and writes widths in %', () => {
  const esc = (s) =>
    String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const h = U.barsHtml(usage(win('Week', 31, now + 1000), win('5 hours', 47), win('<img src=x>', 53)), 'claude', '#d97857', now, esc)
  expect(h).not.toContain('<img')
  expect(h).toContain('&lt;img')
  expect(h).toContain('width:31%')
  expect(h).toContain('width:47%')
  expect(h).toContain('width:53%')
  expect(h).toContain('class="prof-usage-week"')
  expect(h).toContain('class="prof-usage-short"')
  expect(h).toContain('38%')

  // A limit with no known span is a solid bar, as the Mac's Stack (week ?? other).
  const other = U.barsHtml(usage(win('<img src=x>', 47)), 'claude', '#d97857', now, esc)
  expect(other).toContain('width:47%')
  expect(other).not.toContain('38%')
  expect(other).not.toContain('color-mix')
})

test('an agy row with only its 5 hours says why the week is missing', () => {
  const [row] = U.rows(usage(win('Gemini · 5h', 20, now + 3600_000)))
  const t = U.rowTitle(row, 'agy', now)
  expect(t).toContain("Its weekly limit isn't readable outside agy; agy's own Models & Quota shows it.")
  expect(t).toContain('20% used')
  expect(U.rowTitle(row, 'claude', now)).not.toContain("Its weekly limit isn't readable")
})

test('a limit with no reset time says so', () => {
  const [row] = U.rows(usage(win('Week', 0)))
  const t = U.rowTitle(row, 'claude', now)
  expect(t).toContain('0% used')
  expect(t).toContain('no reset time reported')
})
