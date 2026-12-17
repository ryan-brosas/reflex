import {expect, test} from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

const APP_SRC = fs.readFileSync(path.resolve(import.meta.dir, '../../web/app.js'), 'utf8')
const start = APP_SRC.indexOf('  const isRichMedia = ')
const end = APP_SRC.indexOf('  function fmtMediaTime(')
expect(start).toBeGreaterThanOrEqual(0)
expect(end).toBeGreaterThan(start)
const block = APP_SRC.slice(start, end)
const ctx = {}
vm.createContext(ctx)
vm.runInContext(`${block}\nthis.api = {postVisuals, postFiles, reelByline, reelSubmeta}`, ctx)
const {postVisuals, postFiles, reelByline, reelSubmeta} = ctx.api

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

test('the submeta reads project, folder inside it, then the machine', () => {
  const post = {project: 'reflex', cwd: '/home/me/code/reflex/linux/plugin'}
  expect(reelSubmeta(post, '', 'This desktop')).toEqual(['reflex', 'linux/plugin', 'This desktop'])
  expect(reelSubmeta(post, 'vps', 'This desktop')).toEqual(['reflex', 'linux/plugin', 'vps'])
})

test('the submeta drops the folder at the top of the project and when the project is unknown', () => {
  expect(reelSubmeta({project: 'reflex', cwd: '/home/me/code/reflex'}, '', 'This Mac')).toEqual(['reflex', 'This Mac'])
  expect(reelSubmeta({project: 'api', cwd: '/home/me/api/packages/api'}, '', 'This Mac')).toEqual(['api', 'packages/api', 'This Mac'])
  expect(reelSubmeta({project: '', cwd: '/home/me/x'}, '', 'This Mac')).toEqual(['This Mac'])
  expect(reelSubmeta({project: 'reflex', cwd: '/srv/other'}, '', 'This Mac')).toEqual(['reflex', 'This Mac'])
})
