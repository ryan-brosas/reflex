import {expect, test} from 'bun:test'
import * as Core from '../src/core.ts'
import {mergeCoreAgents, POLL_EVENTS_MS, TRANSIENT_MISSING_MS} from '../src/main.ts'
import {emptyState, type Agent} from '../src/model.ts'

const ASK_SCREEN = 'Run git status?\n❯ 1. Yes\n  2. No'

const mkAgent = (overrides: Partial<Agent> = {}): Agent => ({
  pane: 'box/t1',
  name: 'claude',
  kind: 'claude',
  status: 'blocked',
  cwd: '/data/home/app',
  title: 'Run command',
  seq: 7,
  session: 'sess-1',
  screen: ASK_SCREEN,
  parent: '',
  profile: '',
  ...overrides,
})

test('paused machine preserves blocked agent and inbox ask card before herdr-core marks machine down', () => {
  const blocked = mkAgent()
  let st = Core.step(emptyState(0), {m: 'polled', ok: true, agents: [blocked]}).state
  expect(st.inbox.length).toBe(1)
  expect(st.inbox[0]!.kind).toBe('ask')
  expect(st.inbox[0]!.opts.map((o) => o.key)).toEqual(['1', '2'])

  // Box is suspending: herdr-core stops listing box/t1 while still calling box "connected".
  const transient = new Map<string, number>()
  const closed = new Map<string, number>()
  const paused = new Set<string>(['box'])
  const merged = mergeCoreAgents([], [], paused, [blocked], transient, closed, 1000)

  expect(merged.effectiveDown.has('box')).toBe(true)
  expect(merged.agents).toEqual([blocked])

  // Feeding merged agents into Core.step keeps the ask card and screen intact.
  st = Core.step(st, {m: 'polled', ok: true, agents: merged.agents}).state
  expect(st.inbox.length).toBe(1)
  expect(st.inbox[0]!.pane).toBe('box/t1')
  expect(st.agents[0]!.screen).toBe(ASK_SCREEN)

  // Once herdr-core moves box into `down`, paused set can empty and card still stays.
  const mergedDown = mergeCoreAgents([], ['box'], new Set(), merged.agents, transient, closed, 5000)
  expect(mergedDown.effectiveDown.has('box')).toBe(true)
  expect(mergedDown.agents).toEqual([blocked])
  st = Core.step(st, {m: 'polled', ok: true, agents: mergedDown.agents}).state
  expect(st.inbox.length).toBe(1)

  // After resume and answering, agent moves to working and ask card clears.
  const working = mkAgent({status: 'working', seq: 8, screen: ''})
  const mergedUp = mergeCoreAgents([working], [], new Set(), mergedDown.agents, transient, closed, 10000)
  expect(mergedUp.effectiveDown.has('box')).toBe(false)
  expect(mergedUp.agents).toEqual([working])
  st = Core.step(st, {m: 'polled', ok: true, agents: mergedUp.agents}).state
  expect(st.inbox.length).toBe(0)
})

test('external pause (no /api/machine/pausing) holds blocked agent across transient SSH drop until down', () => {
  const blocked = mkAgent({pane: 'workbench/t3'})
  const transient = new Map<string, number>()
  const closed = new Map<string, number>()

  // Poll 1: suddenly missing while still connected -> held in transient.
  const m1 = mergeCoreAgents([], [], new Set(), [blocked], transient, closed, 1000)
  expect(m1.effectiveDown.has('workbench')).toBe(true)
  expect(m1.agents).toEqual([blocked])

  // Poll 2 (10s later): still held.
  const m2 = mergeCoreAgents([], [], new Set(), m1.agents, transient, closed, 11000)
  expect(m2.effectiveDown.has('workbench')).toBe(true)
  expect(m2.agents).toEqual([blocked])

  // Poll 3 (past TRANSIENT_MISSING_MS without going down): expires cleanly.
  const m3 = mergeCoreAgents([], [], new Set(), m2.agents, transient, closed, 1000 + TRANSIENT_MISSING_MS + 1)
  expect(m3.effectiveDown.has('workbench')).toBe(false)
  expect(m3.agents).toEqual([])
})

// hc 0.1.23's ssh args: ServerAliveInterval 15 s, ServerAliveCountMax 4.
// OpenSSH gives up after (count + 1) x interval of unanswered keeps, not count x
// interval: a relay frozen under a session times out 10 s after the last
// answered keep with 4 x 2 s, and 9 s after with 2 x 3 s (count x would be 6 s).
const HC_KEEPALIVE_MS = (4 + 1) * 15_000
const MARGIN_MS = 5_000

test('a blocked agent on a machine whose link died survives hc ssh keepalive', () => {
  // The figure the hold is sized from: count 4 plus the unanswered one, at 15 s.
  expect(HC_KEEPALIVE_MS).toBe(75_000)
  // hc has to notice the line (75 s), reflexd has to poll it (POLL_EVENTS_MS),
  // and the hold keeps a margin: one that runs out first drops the ask card, and
  // the machine's later `down` has nothing left to keep.
  expect(TRANSIENT_MISSING_MS).toBeGreaterThanOrEqual(HC_KEEPALIVE_MS + POLL_EVENTS_MS + MARGIN_MS)

  const blocked = mkAgent({pane: 'vps/t1'})
  const transient = new Map<string, number>()
  const closed = new Map<string, number>()
  // hc still calls vps connected: it is not in down [], it just lists nothing.
  let kept: Agent[] = [blocked]
  let st = Core.step(emptyState(0), {m: 'polled', ok: true, agents: [blocked]}).state
  expect(st.inbox.length).toBe(1)

  for (const nowMs of [1000, 21000, 41000, 61000, 76000]) {
    const merged = mergeCoreAgents([], [], new Set(), kept, transient, closed, nowMs)
    expect(merged.effectiveDown.has('vps')).toBe(true)
    expect(merged.agents).toEqual([blocked])
    kept = merged.agents
    st = Core.step(st, {m: 'polled', ok: true, agents: merged.agents}).state
    expect(st.inbox.map((i) => i.pane)).toEqual(['vps/t1'])
    expect(st.inbox[0]!.opts.map((o) => o.key)).toEqual(['1', '2'])
  }

  // hc gives up at about 75 s and lists vps down a poll later; the down set then
  // keeps the same agents and ask card, and the hold is never what ended it.
  const down = mergeCoreAgents([], ['vps'], new Set(), kept, transient, closed, 80000)
  expect(down.effectiveDown.has('vps')).toBe(true)
  expect(down.agents).toEqual([blocked])
  st = Core.step(st, {m: 'polled', ok: true, agents: down.agents}).state
  expect(st.inbox.map((i) => i.pane)).toEqual(['vps/t1'])
  expect(st.inbox[0]!.opts.map((o) => o.key)).toEqual(['1', '2'])
})

test('a machine that stays connected with no terminals expires past the hold', () => {
  const blocked = mkAgent({pane: 'vps/t1'})
  const transient = new Map<string, number>()
  const closed = new Map<string, number>()

  const first = mergeCoreAgents([], [], new Set(), [blocked], transient, closed, 1000)
  expect(first.agents).toEqual([blocked])

  const gone = mergeCoreAgents([], [], new Set(), first.agents, transient, closed, 1000 + TRANSIENT_MISSING_MS)
  expect(gone.effectiveDown.has('vps')).toBe(false)
  expect(gone.agents).toEqual([])
})

test('explicitly closed remote pane is NOT held in transient missing', () => {
  const idle = mkAgent({pane: 'box/t2', status: 'idle'})
  const transient = new Map<string, number>()
  const closed = new Map<string, number>([['box/t2', 950]])

  const merged = mergeCoreAgents([], [], new Set(), [idle], transient, closed, 1000)
  expect(merged.effectiveDown.has('box')).toBe(false)
  expect(merged.agents).toEqual([])
})

test('the hold keeps an agent that dropped out, but not one closed on purpose a moment ago', () => {
  const blocked = mkAgent({pane: 'vps/t1'})
  const closedNow = mkAgent({pane: 'vps/t2', status: 'idle'})
  const closedLong = mkAgent({pane: 'vps/t3', status: 'idle'})
  const transient = new Map<string, number>()
  // t2 was closed 10 s ago, t3 40 s ago (past the 30 s window), t1 not at all:
  // the machine lists nothing, so only t1 and t3 are not known to be closed.
  const closed = new Map<string, number>([
    ['vps/t2', 90_000],
    ['vps/t3', 60_000],
  ])

  const held = mergeCoreAgents([], [], new Set(), [blocked, closedNow, closedLong], transient, closed, 100_000)
  expect(held.effectiveDown.has('vps')).toBe(true)
  expect(held.agents).toEqual([blocked, closedLong])

  // A machine that is down for real drops it the same way.
  const down = mergeCoreAgents([], ['vps'], new Set(), [blocked, closedNow], new Map(), closed, 100_000)
  expect(down.agents).toEqual([blocked])
})

test('live agents on a pausing machine are never duplicated before freeze', () => {
  const blocked = mkAgent()
  const transient = new Map<string, number>()
  const closed = new Map<string, number>()

  const merged = mergeCoreAgents([blocked], [], new Set(['box']), [blocked], transient, closed, 1000)
  expect(merged.agents.length).toBe(1)
  expect(merged.effectiveDown.has('box')).toBe(false)
})
