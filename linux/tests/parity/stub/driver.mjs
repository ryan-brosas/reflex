import {copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

const arg = (name) => process.argv.indexOf('--' + name) < 0 ? undefined : process.argv[process.argv.indexOf('--' + name) + 1]
const mode = process.env.STUB_MODE || 'ok'
const counter = join(process.env.STUB_DIR, 'calls')
const call = existsSync(counter) ? +readFileSync(counter, 'utf8') : 0
writeFileSync(counter, String(call + 1))

const side = arg('out').includes('/base/') ? 'base' : 'head'
if (mode === 'fail' + side) {
  console.error('FAILED stub: this state cannot be captured')
  process.exit(1)
}
if (mode === 'hang') await new Promise((done) => setTimeout(done, 60000))

const fixture = join(arg('board'), '..', '..', 'fixtures', '15a')
const {decodePng, encodePng, crop} = await import(pathToFileURL(join(arg('board'), '..', '..', 'lib', 'png.mjs')).href)
const board = JSON.parse(readFileSync(join(arg('board'), 'board.json'), 'utf8'))
const rows = JSON.parse(readFileSync(join(fixture, 'dom.json'), 'utf8'))
for (const o of rows) { o.x -= board.frame.border; if (o.tight) o.tight[0] -= board.frame.border }
if (mode === 'worse' && side === 'head') {
  const t = rows.find((o) => o.text === 'On battery, let it sleep')
  t.x += 60
  t.tight[0] += 60
}
const img = decodePng(readFileSync(join(fixture, 'capture-full.png')))
for (const state of JSON.parse(readFileSync(join(arg('board'), 'states.json'), 'utf8')).states.filter((s) => s.drive && !s.notRun && (!arg('state') || s.id === arg('state')))) {
  const out = join(arg('out'), state.id)
  mkdirSync(out, {recursive: true})
  writeFileSync(join(out, 'dom.json'), mode === 'crash' ? 'not json' : JSON.stringify(rows))
  writeFileSync(join(out, 'capture-full.png'), encodePng(crop(img, Math.round(board.frame.border * 1.5), 0, img.w - 3, img.h)))
  copyFileSync(join(fixture, 'env.json'), join(out, 'env.json'))
}
if (mode === 'ghost') {
  mkdirSync(join(arg('out'), 'ghost'), {recursive: true})
  writeFileSync(join(arg('out'), 'ghost', 'note.txt'), 'a state directory the scorer never saw\n')
}
