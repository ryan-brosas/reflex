// A crash shows under Stopped whichever words the core uses for it: older
// cores say "signaled"; hc 0.1.23 says "exited" with the signal, and
// "killed" for its own kill (an end on purpose, never a loss).

import {expect, test} from 'bun:test'
import * as Hc from '../src/hc.ts'
import * as Js from '../src/js.ts'
import type {J} from '../src/js.ts'

const json = (s: string): J => {
  const r = Js.read(s)
  if (!r.ok) throw new Error(r.msg)
  return r.v
}

const term = (address: string, extra: Record<string, unknown>, kind = 'pi') => ({
  address,
  name: 'agent-' + address,
  state: 'finished',
  labels: kind ? {'reflex.kind': kind} : {},
  ...extra,
})

const stopped = (terminals: unknown[]) =>
  (JSON.parse(Hc.stoppedOf(Js.done(json(JSON.stringify({terminals}))))) as {ok: boolean; stopped: Array<{pane: string; why: string}>}).stopped

test('an exit by a signal (hc 0.1.23) is a loss, shown as signaled', () => {
  expect(stopped([term('t1', {reason: 'exited', signal: 9, exit_code: null})])).toEqual([
    expect.objectContaining({pane: 't1', why: 'signaled'}),
  ])
  expect(stopped([term('t1', {reason: 'exited', signal: 15})]).map((s) => s.why)).toEqual(['signaled'])
})

test('an exit with no signal, or the core killing it, is an end', () => {
  expect(stopped([term('t1', {reason: 'exited', signal: null, exit_code: 0})])).toEqual([])
  expect(stopped([term('t2', {reason: 'exited', exit_code: 1})])).toEqual([])
  expect(stopped([term('t3', {reason: 'killed', signal: 9})])).toEqual([])
  expect(stopped([term('t4', {reason: 'exited', signal: '9'})])).toEqual([])
})

test('older cores still say signaled; an agent of no known kind is never listed', () => {
  expect(stopped([term('t1', {reason: 'signaled'})]).map((s) => s.why)).toEqual(['signaled'])
  expect(stopped([term('t2', {reason: 'exited', signal: 9}, '')])).toEqual([])
})

test('Hc.lostWhy names the loss for the card', () => {
  expect(Hc.lostWhy(json(JSON.stringify(term('t1', {reason: 'exited', signal: 9}))))).toBe('signaled')
  expect(Hc.lostWhy(json(JSON.stringify(term('t1', {reason: 'exited', signal: null}))))).toBe('')
  expect(Hc.lostWhy(json(JSON.stringify({address: 't1', state: 'live', reason: 'exited', signal: 9, labels: {}})))).toBe('')
})
