// Unit tests for web/keyboard.js (Code Keyboard) and web/voxl-audio.js (AudioWorklet jitter buffer).
import {expect, test} from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const ROOT = path.resolve(import.meta.dir, '../..')
const KEYBOARD_SRC = fs.readFileSync(path.join(ROOT, 'web/keyboard.js'), 'utf8')
const AUDIO_SRC = fs.readFileSync(path.join(ROOT, 'web/voxl-audio.js'), 'utf8')

function loadKeyboard() {
  const win = {addEventListener() {}, removeEventListener() {}}
  const document = {
    createElement: () => ({
      className: '',
      dataset: {},
      style: {},
      innerHTML: '',
      textContent: '',
      hidden: false,
      appendChild() {},
      remove() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
    }),
    body: {appendChild() {}},
  }
  const ctx = {
    window: win,
    document,
    navigator: {},
    localStorage: {getItem: () => null, setItem() {}},
    performance: {now: () => 0},
    setTimeout,
    clearTimeout,
    Math,
    console,
  }
  ctx.globalThis = ctx
  vm.createContext(ctx)
  vm.runInContext(KEYBOARD_SRC, ctx, {filename: 'keyboard.js'})
  return win.ReflexKeyboard
}

function loadAudioWorklet(mode = 'adaptive', sampleRate = 48000) {
  let ProcessorCls = null
  let registeredName = ''
  class FakeAudioWorkletProcessor {
    constructor() {
      const listeners = new Map()
      this.port = {
        addEventListener(t, fn) {
          if (!listeners.has(t)) listeners.set(t, [])
          listeners.get(t).push(fn)
        },
        start() {},
        emit(data) {
          for (const fn of listeners.get('message') || []) fn({data})
        },
      }
    }
  }
  const ctx = {
    AudioWorkletProcessor: FakeAudioWorkletProcessor,
    sampleRate,
    __REFLEX_AUDIO_CFG: {mode},
    registerProcessor(name, cls) {
      registeredName = name
      ProcessorCls = cls
    },
    Float32Array,
    Math,
    console,
  }
  ctx.globalThis = ctx
  vm.createContext(ctx)
  vm.runInContext(AUDIO_SRC, ctx, {filename: 'voxl-audio.js'})
  return {registeredName, ProcessorCls}
}

test('web/keyboard.js LAYOUT, buildCharOutput, and buildSpecialOutput handle modifiers & readline chords', () => {
  const K = loadKeyboard()
  expect(K.LAYOUT.rows).toHaveLength(5)
  expect(K.LAYOUT.rows[0].cells[0].center.output).toBe('1')
  expect(K.LAYOUT.rows[4].cells.some((c) => c.action === 'control')).toBe(true)

  expect(K.buildCharOutput('a', {})).toBe('a')
  expect(K.buildCharOutput('a', {shift: 'oneShot'})).toBe('A')
  expect(K.buildCharOutput('z', {control: 'oneShot'})).toBe('\x1a')
  expect(K.buildCharOutput('c', {control: 'oneShot'})).toBe('\x03')
  expect(K.buildCharOutput('x', {alternate: 'oneShot'})).toBe('\x1bx')
  expect(K.buildCharOutput('a', {command: 'oneShot'})).toBe('\x1ba')

  expect(K.buildCharOutput('\t', {})).toBe('\t')
  expect(K.buildCharOutput('\t', {shift: 'oneShot'})).toBe('\x1b[Z')
  expect(K.buildCharOutput(' ', {control: 'oneShot'})).toBe('\x00')
  expect(K.buildCharOutput('\x1b[D', {})).toBe('\x1b[D')
  expect(K.buildCharOutput('\x1b[D', {alternate: 'oneShot'})).toBe('\x1bb')
  expect(K.buildCharOutput('\x1b[D', {command: 'oneShot'})).toBe('\x01')
  expect(K.buildCharOutput('\x1b[C', {command: 'oneShot'})).toBe('\x05')
  expect(K.buildCharOutput('\x1b[D', {function: 'oneShot'})).toBe('\x1b[H')
  expect(K.buildCharOutput('\x1b[B', {function: 'oneShot'})).toBe('\x1b[6~')

  expect(K.buildSpecialOutput('backspace', {})).toBe('\x7f')
  expect(K.buildSpecialOutput('backspace', {function: 'oneShot'})).toBe('\x1b[3~')
  expect(K.buildSpecialOutput('backspace', {command: 'oneShot'})).toBe('\x15')
  expect(K.buildSpecialOutput('backspace', {alternate: 'oneShot'})).toBe('\x1b\x7f')
  expect(K.buildSpecialOutput('enter', {})).toBe('\r')
  expect(K.buildSpecialOutput('enter', {shift: 'oneShot'})).toBe('\x1b\r')
  expect(K.buildSpecialOutput('enter', {shift: 'oneShot'}, {kittyKeyboardFlags: 1})).toBe('\x1b[13;2u')
})

test('web/keyboard.js computeSlideTarget and rectSignedDistance resolve 8-way slides and threshold', () => {
  const K = loadKeyboard()
  const alternates = {
    southWest: '~',
    northWest: '!',
    north: '@',
    northEast: '#',
    east: '$',
    southEast: '%',
    south: '^',
    west: '&',
  }
  // Inside threshold returns null
  expect(K.computeSlideTarget(5, 5, 18, alternates)).toBe(null)
  // East slide
  expect(K.computeSlideTarget(30, 0, 18, alternates)).toEqual({direction: 'east', glyph: '$'})
  // North slide
  expect(K.computeSlideTarget(0, -30, 18, alternates)).toEqual({direction: 'north', glyph: '@'})
  // South-West slide
  expect(K.computeSlideTarget(-24, 24, 18, alternates)).toEqual({direction: 'southWest', glyph: '~'})

  // Signed distance: inside negative, outside positive
  const rect = {left: 10, top: 10, right: 50, bottom: 50, width: 40, height: 40}
  expect(K.rectSignedDistance(30, 30, rect)).toBe(-20)
  expect(Math.abs(K.rectSignedDistance(10, 30, rect))).toBe(0)
  expect(K.rectSignedDistance(60, 30, rect)).toBe(10)
})

test('web/keyboard.js createTapZoneModel predicts subcommands, flags, slash cmds, and resolves hits', () => {
  const K = loadKeyboard()
  const model = K.createTapZoneModel()
  for (const ch of 'git ') model.recordOutput(ch, {})
  const bonuses = model.predict(12)
  // 's' (status) and 'c' (commit) receive positive expansion bonuses after "git "
  expect(bonuses.get('s')).toBeGreaterThan(2)
  expect(bonuses.get('c')).toBeGreaterThan(2)

  model.reset()
  for (const ch of '/') model.recordOutput(ch, {})
  const slashBonuses = model.predict(12)
  expect(slashBonuses.size).toBeGreaterThan(0)

  // resolveKeyHit maps coordinates into layout key rects
  const keyRects = [
    {
      keyId: 'k1',
      cell: {type: 'char', center: {label: 'a', output: 'a'}},
      rect: {left: 0, top: 0, right: 40, bottom: 40, width: 40, height: 40},
      cx: 20,
      cy: 20,
    },
    {
      keyId: 'k2',
      cell: {type: 'char', center: {label: 's', output: 's'}},
      rect: {left: 44, top: 0, right: 84, bottom: 40, width: 40, height: 40},
      cx: 64,
      cy: 20,
    },
  ]
  const hitA = K.resolveKeyHit(20, 20, keyRects, {useDynamic: true, bonuses: {}, offset: {x: 0, y: 0}})
  expect(hitA?.keyId).toBe('k1')
  // In the 4px gap between a (0..40) and s (44..84), high bonus on s expands s to win x=42
  const hitExpandedS = K.resolveKeyHit(42, 20, keyRects, {useDynamic: true, bonuses: {s: 12}, offset: {x: 0, y: 0}})
  expect(hitExpandedS?.keyId).toBe('k2')
})

test('web/voxl-audio.js registers pcm-player, primes cleanly, plays 1:1, and adapts on jitter underrun', () => {
  const {registeredName, ProcessorCls} = loadAudioWorklet('adaptive', 48000)
  expect(registeredName).toBe('pcm-player')
  const proc = new ProcessorCls()
  expect(proc.mode).toBe('adaptive')
  expect(proc.priming).toBe(true)

  // Attach audio data MessagePort
  const dataListeners = []
  proc.port.emit({
    port: {
      addEventListener: (_t, fn) => dataListeners.push(fn),
      start() {},
    },
  })
  const pushPcm = (len, amp = 0.5) => {
    const l = new Float32Array(len)
    const r = new Float32Array(len)
    for (let i = 0; i < len; i++) {
      l[i] = amp
      r[i] = -amp
    }
    for (const fn of dataListeners) fn({data: {l, r}})
  }

  // While below target, process() outputs silence and remains priming
  pushPcm(512, 0.5)
  const outL = new Float32Array(128)
  const outR = new Float32Array(128)
  proc.process([], [[outL, outR]])
  expect(proc.priming).toBe(true)
  expect(outL[0]).toBe(0)

  // Fill past adaptive initTarget (80 ms @ 48 kHz = 3840 samples)
  pushPcm(4096, 0.5)
  proc.process([], [[outL, outR]])
  expect(proc.priming).toBe(false)
  // Cosine fade-in ramps from 0 at sample 0 up toward 0.5
  expect(outL[0]).toBe(0)
  expect(outL[127]).toBeGreaterThan(0.1)
  expect(outR[127]).toBeLessThan(-0.1)

  // Drain buffer to induce active-audio underrun
  while (proc.avail > 0) proc.process([], [[new Float32Array(128), new Float32Array(128)]])
  proc.process([], [[outL, outR]])
  expect(proc.priming).toBe(true)
  expect(proc.wasActiveBeforeDry).toBe(true)

  // Resuming quickly counts as jitter underrun and expands target
  const targetBefore = proc.target
  pushPcm(1024, 0.4)
  expect(proc.underruns).toBe(1)
  expect(proc.target).toBeGreaterThan(targetBefore)

  // Runtime mode switch to 'low' sets adaptStep=0 and resets target
  proc.port.emit({mode: 'low'})
  expect(proc.mode).toBe('low')
  expect(proc.adaptStep).toBe(0)

  // Extreme burst triggers crossfade trim (skips++) without throwing
  pushPcm(20000, 0.2)
  expect(proc.skips).toBeGreaterThan(0)
})
