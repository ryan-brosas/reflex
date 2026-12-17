import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {applyWorld} from '../fake-core/world.mjs'
import {WORLDS} from '../fake-core/worlds.mjs'

const {DISPOSABLE_PORT, DISPOSABLE_TOKEN, DISPOSABLE_WORK, PLAYWRIGHT_MODULE, PLAYWRIGHT_CHROMIUM} = process.env
const SCALE = 1.5

const die = (message) => { console.error(message); process.exit(1) }

const arg = (name, optional = false) => {
  const at = process.argv.indexOf('--' + name)
  if (at < 0 || !process.argv[at + 1]) return optional ? null : die('usage: web.mjs --board DIR --out DIR [--state ID]')
  return process.argv[at + 1]
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))

const walkDom = () => {
  const out = []
  const walk = (el, parent, op) => {
    const cs = getComputedStyle(el), r = el.getBoundingClientRect()
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' ')
    const eo = op * parseFloat(cs.opacity)
    const vis = cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0
    const o = {i: out.length, p: parent, type: el.tagName.toLowerCase(), cls: String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className).slice(0, 40), x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height, visible: vis, effOpacity: eo,
      color: cs.color, fill: cs.backgroundColor, px: parseFloat(cs.fontSize), weight: +cs.fontWeight, family: cs.fontFamily.slice(0, 40), radius: parseFloat(cs.borderTopLeftRadius) || 0,
      pad: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(parseFloat), borderW: parseFloat(cs.borderTopWidth) || 0, borderColor: cs.borderTopColor}
    if (own) {
      o.text = own
      const tn = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()), rg = document.createRange()
      rg.setStartBefore(tn[0]); rg.setEndAfter(tn[tn.length - 1])
      const b = rg.getBoundingClientRect()
      o.tight = [b.x + scrollX, b.y + scrollY, b.width, b.height]
    }
    out.push(o)
    const me = o.i
    for (const c of el.children) if (!['SCRIPT', 'STYLE'].includes(c.tagName)) walk(c, me, eo)
  }
  walk(document.body, -1, 1)
  return out
}

async function paintedFonts(ctx, page) {
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const {root} = await cdp.send('DOM.getDocument', {depth: 0})
  const {nodeIds} = await cdp.send('DOM.querySelectorAll', {nodeId: root.nodeId, selector: 'body *'})
  const names = new Set()
  let errors = 0
  await Promise.all(nodeIds.map(async (nodeId) => {
    const {fonts} = await cdp.send('CSS.getPlatformFontsForNode', {nodeId}).catch(() => { errors++; return {fonts: []} })
    for (const f of fonts) names.add(f.familyName)
  }))
  return {fonts: [...names].sort().join(', ') || 'none painted', fontErrors: errors}
}

const ACTIONS = {
  click: (page, v) => page.locator(v).first().click({timeout: 4000}),
  text: (page, v) => page.getByText(v, {exact: true}).first().click({timeout: 4000}),
  select: (page, v) => page.locator(v[0]).first().selectOption(v[1], {timeout: 4000}),
  fill: (page, v) => page.locator(v[0]).first().fill(v[1], {timeout: 4000}),
  press: (page, v) => page.keyboard.press(v),
  type: (page, v) => page.keyboard.type(v),
  hover: (page, v) => page.locator(v).first().hover({timeout: 4000}),
  eval: (page, v) => page.evaluate(v),
  wait: () => {},
}

const actionKey = (a) => {
  const key = Object.keys(ACTIONS).find((k) => a[k])
  if (!key) throw new Error('unknown action ' + JSON.stringify(a) + ', known keys are ' + Object.keys(ACTIONS).join(', '))
  return key
}

async function act(page, a) {
  const key = actionKey(a)
  await ACTIONS[key](page, a[key])
  await page.waitForTimeout(a.wait || 400)
}

async function originOf(page, spec, paperNode) {
  if (!spec) return [0, 0]
  if (spec.paper && (spec.text || spec.at)) {
    const anchor = paperNode.elements.find((e) => e.id === spec.paper)
    const loc = spec.text ? page.getByText(spec.text, {exact: true}).first() : page.locator(spec.at).first()
    const live = await loc.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const r = range.getBoundingClientRect()
      return [r.x + scrollX, r.y + scrollY]
    })
    const at = anchor.tight || [anchor.x, anchor.y]
    return [live[0] - at[0], live[1] - at[1]]
  }
  const box = await page.locator(spec.at).first().evaluate((el) => { const r = el.getBoundingClientRect(); return [r.x + scrollX, r.y + scrollY, r.width, r.height] })
  return [box[0], box[1] + (spec.stageBottom ? box[3] - spec.stageBottom : 0)]
}

async function capture(browser, state, border, out, paperNode) {
  mkdirSync(out, {recursive: true})
  const world = state.world ? await applyWorld(WORLDS[state.world], {port: DISPOSABLE_PORT, token: DISPOSABLE_TOKEN, work: DISPOSABLE_WORK, calls: join(out, 'core-calls.jsonl')}) : null
  const base = 'http://127.0.0.1:' + DISPOSABLE_PORT
  const grant = await (await fetch(base + '/api/auth/grant', {method: 'POST', headers: {'X-Reflex-Token': DISPOSABLE_TOKEN, 'Content-Type': 'application/json'}, body: '{}'})).json()
  const viewport = {width: (state.drive.vw || 1420) - 2 * border, height: Math.round(state.drive.vh || 900) - 2 * border}
  const ctx = await browser.newContext({viewport, deviceScaleFactor: SCALE, colorScheme: 'dark', isMobile: !!state.drive.mobile, hasTouch: !!state.drive.mobile})
  const page = await ctx.newPage()
  const log = []
  page.on('pageerror', (e) => log.push('pageerror ' + e.message))
  try {
    await page.goto(base + '/?g=' + encodeURIComponent(grant.grant), {waitUntil: 'domcontentloaded'})
    await page.waitForFunction(() => [...document.querySelectorAll('[data-tab]')].filter((e) => e.offsetParent !== null).length >= 4 && !location.search.includes('g='), null, {timeout: 15000})
    const tab = state.drive.tab || (state.drive.pane === null ? null : 'settings')
    if (tab) {
      await page.locator('[data-tab="' + tab + '"]:visible').first().click()
      await page.waitForTimeout(800)
    }
    if (tab === 'settings') {
      await page.waitForSelector('[data-settings]')
      if (state.drive.pane) {
        await page.locator('[data-set-pane="' + state.drive.pane + '"]:visible').first().click()
        await page.waitForTimeout(1000)
      }
    }
    for (const a of state.drive.actions || []) {
      await act(page, a)
      log.push('ok ' + JSON.stringify(a))
    }
    await page.waitForTimeout(state.drive.settle ?? 1500)
    await page.screenshot({path: join(out, 'capture-full.png')})
    const rows = await page.evaluate(walkDom)
    writeFileSync(join(out, 'dom.json'), JSON.stringify(rows))
    writeFileSync(join(out, 'origin.json'), JSON.stringify({origin: await originOf(page, state.drive.origin, paperNode)}) + '\n')
    writeFileSync(join(out, 'env.json'), JSON.stringify({driver: 'playwright-dom', ...(await paintedFonts(ctx, page)), chromium: browser.version(), viewport: viewport.width + 'x' + viewport.height + '@' + SCALE}, null, 1) + '\n')
    return rows.length
  } finally {
    writeFileSync(join(out, 'actions.log'), log.join('\n') + '\n')
    await ctx.close()
    if (world) await world.stop()
  }
}

const boardDir = arg('board'), outDir = arg('out')
const board = readJson(join(boardDir, 'board.json'))
const only = arg('state', true)
const states = readJson(join(boardDir, 'states.json')).states.filter((s) => s.drive && !s.notRun && (!only || s.id === only))
if (!states.length) die('board ' + board.board + ' has no state to capture')
try {
  for (const s of states) {
    for (const a of s.drive.actions || []) actionKey(a)
    if (s.world && !WORLDS[s.world]) throw new Error('state ' + s.id + ' names world ' + s.world + ', which fake-core/worlds.mjs does not define')
  }
} catch (e) {
  die('board ' + board.board + ': ' + e.message)
}
const pw = await import(pathToFileURL(PLAYWRIGHT_MODULE).href)
const {chromium} = pw.default || pw
const browser = await chromium.launch({headless: true, ...(PLAYWRIGHT_CHROMIUM ? {executablePath: PLAYWRIGHT_CHROMIUM} : {})})
let failed = 0
for (const state of states) {
  try {
    const n = await capture(browser, state, board.frame && state.framed !== false ? board.frame.border : 0, join(outDir, state.id), readJson(join(boardDir, '..', '..', 'paper', board.artboard, state.node + '.json')))
    console.log('captured ' + board.board + '/' + state.id + ': ' + n + ' elements')
  } catch (e) {
    failed++
    console.error('FAILED ' + board.board + '/' + state.id + ': ' + String(e.message).split('\n')[0])
  }
}
await browser.close()
process.exit(failed ? 1 : 0)
