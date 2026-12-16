import {expect, test} from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const APP_SRC = fs.readFileSync(path.resolve(import.meta.dir, '../../web/app.js'), 'utf8')
const start = APP_SRC.indexOf('  const isRichMedia = ')
const end = APP_SRC.indexOf('  function fmtMediaTime(')
const block = APP_SRC.slice(start, end)
const ctx = {}
vm.createContext(ctx)
vm.runInContext(`${block}\nthis.api = {postVisuals, postFiles, reelByline}`, ctx)
const {postVisuals, postFiles, reelByline} = ctx.api

const img = {kind: 'image', path: '/m/left.png'}
const clip = {kind: 'video', path: '/m/clip.mp4'}
const song = {kind: 'audio', path: '/m/note.m4a'}
const doc = {kind: 'file', path: '/m/plan.md'}
const paths = (xs) => xs.map((m) => m.path)

test('a picture on a Decision post is a file chip, not a slide', () => {
  const post = {kind: 'decision', media: [img, doc]}
  expect(paths(postVisuals(post))).toEqual([])
  expect(paths(postFiles(post))).toEqual(['/m/left.png', '/m/plan.md'])
})

test('a video on a Decision post stays a slide with its player', () => {
  const post = {kind: 'decision', media: [clip, img]}
  expect(paths(postVisuals(post))).toEqual(['/m/clip.mp4'])
  expect(paths(postFiles(post))).toEqual(['/m/left.png'])
})

test('audio on a Decision post stays a slide with its player', () => {
  const post = {kind: 'decision', media: [song]}
  expect(paths(postVisuals(post))).toEqual(['/m/note.m4a'])
  expect(paths(postFiles(post))).toEqual([])
})

test('pictures on other posts stay slides', () => {
  const post = {kind: 'update', media: [img, clip, doc]}
  expect(paths(postVisuals(post))).toEqual(['/m/left.png', '/m/clip.mp4'])
  expect(paths(postFiles(post))).toEqual(['/m/plan.md'])
})

test('the byline names the harness, not the agent, before the folder', () => {
  expect(reelByline({authorName: 'lane-rail', authorKind: 'claude', project: 'reflex'}, 'lane-rail')).toBe('claude · reflex')
  expect(reelByline({authorName: 'pi', authorKind: 'pi', project: 'reflex'}, 'pi')).toBe('pi · reflex')
})

test('the byline falls back to the agent name without a harness', () => {
  expect(reelByline({authorName: 'lane-rail', project: 'reflex'}, 'lane-rail')).toBe('lane-rail · reflex')
  expect(reelByline({authorName: 'pi · box'}, 'pi · box')).toBe('pi · box')
  expect(reelByline({authorKind: 'codex'}, 'Agent')).toBe('codex')
})
