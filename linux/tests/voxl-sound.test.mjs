// Behavioral tests for the sound block in web/voxl-overlay.js
// (DesktopsPanel-2.3). A stream is opened by window.open, so Chromium counts no
// gesture in it and voxl's AudioContext stays suspended: the remote desktop is
// silent until a click lands inside the page. The Mac's stream window no longer
// skips that click either (DesktopStream.open opens the browser, Tailnet.swift
// :294-307), so the overlay tracks the contexts voxl builds and starts them on
// the first trusted key, click or tap anywhere on the page, and says why the
// sound is off until then. Loaded in a vm with a stub window and
// __reflexVoxlOverlay already set, the way the page loads it, so only the sound
// block runs.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const overlayCode = readFileSync(resolve(repoRoot, 'web/voxl-overlay.js'), 'utf8')
const gestureTypes = ['pointerdown', 'pointerup', 'mousedown', 'keydown', 'touchend']

function makeSandbox(opts = {}) {
  const listeners = []

  class FakeAudioContext {
    constructor() {
      this.state = opts.state || 'suspended'
      this.stateHandlers = []
      this.resumeCount = 0
    }
    addEventListener(type, fn) {
      if (type === 'statechange') this.stateHandlers.push(fn)
    }
    resume() {
      this.resumeCount += 1
      if (opts.rejectResume) return Promise.reject(new Error('no gesture'))
      this.state = 'running'
      for (const fn of this.stateHandlers) fn()
      return Promise.resolve()
    }
  }

  class FakeAudioWorkletNode {
    constructor(ctx, name) {
      this.context = ctx
      this.name = name
    }
  }

  const win = {
    AudioContext: FakeAudioContext,
    AudioWorkletNode: FakeAudioWorkletNode,
    addEventListener(type, fn, options) {
      const capture = typeof options === 'boolean' ? options : Boolean(options && options.capture)
      listeners.push({type, fn, capture, options})
    },
  }
  win.__reflexVoxlOverlay = true
  const sandbox = {window: win, console}
  vm.createContext(sandbox)
  return {sandbox, win, listeners, FakeAudioContext, FakeAudioWorkletNode}
}

function load(harness) {
  vm.runInContext(overlayCode, harness.sandbox, {filename: 'web/voxl-overlay.js'})
  return harness.win.__reflexVoxlSound
}

function gesture(harness, type, trusted = true) {
  const event = {type, isTrusted: trusted}
  for (const l of harness.listeners) if (l.type === type) l.fn(event)
}

// (a) The wrapper still is the engine's AudioContext, and its instances are
// tracked, so a context voxl makes with `new AudioContext()` is seen.
{
  const harness = makeSandbox()
  const sound = load(harness)
  assert.ok(sound, 'voxl-overlay.js exported window.__reflexVoxlSound')
  assert.equal(typeof sound.unlock, 'function', 'unlock is exported')
  assert.equal(typeof sound.suspended, 'function', 'suspended is exported')
  assert.equal(typeof sound.onChange, 'function', 'onChange is exported')
  const audio = new harness.win.AudioContext()
  assert.ok(audio instanceof harness.FakeAudioContext, 'a wrapped AudioContext is still one')
  assert.ok(sound.contexts.has(audio), 'a new context lands in contexts')
}

// (b) A suspended context asks for a gesture, and one trusted key starts it.
{
  const harness = makeSandbox()
  const sound = load(harness)
  const seen = []
  sound.onChange((off) => seen.push(off))
  const audio = new harness.win.AudioContext()
  assert.deepEqual(seen, [true], 'a suspended context tells the hint to show')
  assert.equal(sound.suspended(), true, 'the page reports the sound is off')
  gesture(harness, 'keydown')
  assert.equal(audio.resumeCount, 1, 'a trusted key resumes the context once')
  assert.equal(audio.state, 'running', 'a trusted key starts the sound')
  assert.deepEqual(seen, [true, false], 'the hint is told the sound is on')
  assert.equal(sound.suspended(), false, 'nothing is suspended any more')
}

// (c) Any trusted gesture on the page counts, not just one on the remote screen.
{
  const harness = makeSandbox()
  const sound = load(harness)
  for (const type of ['pointerdown', 'touchend', 'mousedown', 'pointerup']) {
    const audio = new harness.win.AudioContext()
    gesture(harness, type)
    assert.equal(audio.resumeCount, 1, `a trusted ${type} resumes the context`)
    assert.equal(audio.state, 'running', `a trusted ${type} starts the sound`)
  }
  assert.equal(sound.suspended(), false, 'the page is not waiting for a gesture')
}

// (d) An event the page made itself is not a gesture the browser honours, so it
// starts nothing; a synthetic event must not fake the unlock.
{
  const harness = makeSandbox()
  const sound = load(harness)
  const audio = new harness.win.AudioContext()
  gesture(harness, 'keydown', false)
  assert.equal(audio.resumeCount, 0, 'an untrusted event resumes nothing')
  assert.equal(sound.suspended(), true, 'the sound is still off')
}

// (e) voxl may build the context before this deferred script runs, since
// addModule('audio.js') is async; the worklet node names that context.
{
  const harness = makeSandbox()
  const early = new harness.FakeAudioContext()
  const sound = load(harness)
  assert.equal(sound.contexts.has(early), false, 'a context made before the script is unknown')
  new harness.win.AudioWorkletNode(early, 'pcm-player')
  assert.ok(sound.contexts.has(early), 'the worklet node brings its context in')
  assert.equal(sound.contexts.size, 1, 'one context is tracked')
  new harness.win.AudioWorkletNode(early, 'pcm-player')
  assert.equal(sound.contexts.size, 1, 'the same context is tracked once')
}

// (f) A host that allows autoplay starts the context running: the hint never
// shows and the sound is already on.
{
  const harness = makeSandbox({state: 'running'})
  const sound = load(harness)
  const seen = []
  sound.onChange((off) => seen.push(off))
  const audio = new harness.win.AudioContext()
  assert.equal(audio.state, 'running', 'the context plays from the start')
  assert.deepEqual(seen, [], 'a playing context never asks for a gesture')
  assert.equal(sound.suspended(), false, 'the sound is on')
}

// (g) A second injection is a no-op: no second wrap, no second set of listeners.
{
  const harness = makeSandbox()
  const first = load(harness)
  const wrapper = harness.win.AudioContext
  const listenerCount = harness.listeners.length
  const again = load(harness)
  assert.equal(again, first, 'a second load keeps the first export')
  assert.equal(harness.win.AudioContext, wrapper, 'a second load does not wrap AudioContext twice')
  assert.equal(harness.listeners.length, listenerCount, 'a second load adds no listeners')
  const audio = new harness.win.AudioContext()
  assert.equal(first.contexts.size, 1, 'a context is tracked once')
  assert.ok(first.contexts.has(audio), 'a context is still tracked')
}

// (h) Every gesture listener runs in the capture phase, ahead of the overlay's
// own keydown handler (:817), which can call stopImmediatePropagation.
{
  const harness = makeSandbox()
  load(harness)
  assert.equal(harness.listeners.length, gestureTypes.length, 'one listener per gesture type')
  for (const type of gestureTypes) {
    const found = harness.listeners.filter((l) => l.type === type)
    assert.equal(found.length, 1, `one ${type} listener`)
    assert.equal(found[0].capture, true, `${type} is caught in the capture phase`)
    assert.equal(found[0].options.passive, true, `${type} is passive`)
  }
}

// (i) A browser that refuses resume() outside a gesture must not leave an
// unhandled rejection behind.
{
  const harness = makeSandbox({rejectResume: true})
  load(harness)
  const audio = new harness.win.AudioContext()
  const rejected = []
  const onUnhandled = (err) => rejected.push(err)
  process.on('unhandledRejection', onUnhandled)
  gesture(harness, 'pointerdown')
  await new Promise((done) => setTimeout(done, 20))
  process.off('unhandledRejection', onUnhandled)
  assert.equal(audio.resumeCount, 1, 'the suspension was asked to start')
  assert.equal(audio.state, 'suspended', 'the context is still suspended')
  assert.deepEqual(rejected, [], 'a refused resume is swallowed')
}
