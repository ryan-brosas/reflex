import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {crop, decodePng, encodePng, rmse} from './png.mjs'
import {iconBox} from './score.mjs'
import {SCALE, SPEC_DATE, SPEC_HASH, TOOL_FILES, readJson, sha256} from './schema.mjs'

const SEARCH_RADIUS = 24

const firstFile = (candidates) => candidates.find((f) => existsSync(f)) || null

export function findPlaywright() {
  if (process.env.PLAYWRIGHT_MODULE && existsSync(process.env.PLAYWRIGHT_MODULE)) return process.env.PLAYWRIGHT_MODULE
  const home = homedir()
  const npx = existsSync(join(home, '.npm/_npx')) ? readdirSync(join(home, '.npm/_npx')).map((d) => join(home, '.npm/_npx', d, 'node_modules/playwright-core/index.js')) : []
  return firstFile([
    ...['playwright-core', 'playwright'].map((n) => join(home, '.bun/install/global/node_modules', n, 'index.js')),
    '/usr/lib/node_modules/playwright-core/index.js', ...npx,
  ])
}

export function findChromium() {
  if (process.env.PLAYWRIGHT_CHROMIUM && existsSync(process.env.PLAYWRIGHT_CHROMIUM)) return process.env.PLAYWRIGHT_CHROMIUM
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'ms-playwright')
  if (!existsSync(cache)) return null
  const builds = readdirSync(cache).filter((d) => d.startsWith('chromium-')).sort((a, b) => a.localeCompare(b, undefined, {numeric: true})).reverse()
  return firstFile(builds.flatMap((d) => ['chrome-linux64/chrome', 'chrome-linux/chrome'].map((p) => join(cache, d, p))))
}

const kebab = (k) => k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()).replace(/^(moz|webkit)-/, '-$1-')

function htmlOf(jsx) {
  jsx = jsx.replace(/style=\{\{([\s\S]*?)\}\}/g, (_, body) => {
    const o = new Function('return ({' + body + '})')()
    return 'style="' + Object.entries(o).map(([k, v]) => kebab(k) + ':' + v).join(';').replace(/"/g, "'") + '"'
  })
  jsx = jsx.replace(/<(div|span)([^<>]*?)\/>/g, '<$1$2></$1>')
  jsx = jsx.replace(/\b(strokeWidth|strokeLinecap|strokeLinejoin|viewBox|fillRule|clipRule|strokeDasharray|strokeOpacity|fillOpacity)=/g, (m) => kebab(m.slice(0, -1)).replace('view-box', 'viewBox') + '=')
  jsx = jsx.replace(/>([^<>]+)</g, (_, t) => '>' + t.split('\n').map((l) => l.trim()).filter(Boolean).join(' ') + '<')
  return '<!doctype html><meta charset=utf-8><style>html,body{margin:0;background:#fff}*{box-sizing:border-box}</style><body>' + jsx
}

const layoutRows = (root) => {
  const R = document.getElementById(root), r0 = R.getBoundingClientRect()
  const q = []
  const walk = (el, parent) => {
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el)
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').trim()
    const tn = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim())
    let tr = null
    if (tn.length) { const rg = document.createRange(); rg.setStartBefore(tn[0]); rg.setEndAfter(tn[tn.length - 1]); const b = rg.getBoundingClientRect(); tr = [b.x - r0.x, b.y - r0.y, b.width, b.height] }
    q.push({id: el.id || null, parent, tr, tag: el.tagName.toLowerCase(), text: own, x: r.x - r0.x, y: r.y - r0.y, w: r.width, h: r.height,
      color: cs.color, bg: cs.backgroundColor, fontSize: parseFloat(cs.fontSize), fontWeight: +cs.fontWeight,
      radius: parseFloat(cs.borderTopLeftRadius) || 0, border: parseFloat(cs.borderTopWidth) || 0, borderColor: cs.borderTopColor, opacity: +cs.opacity,
      hidden: cs.display === 'none' || cs.visibility === 'hidden'})
    for (const c of el.children) walk(c, el.id || parent)
  }
  walk(R, null)
  return {abs: [r0.x, r0.y, r0.width, r0.height], rows: q}
}

const rgb = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map(Number); return {r: p[0], g: p[1], b: p[2], a: p[3] ?? 1} }
const hex = (c) => !c || c.a === 0 ? null : '#' + [c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, '0')).join('')
const r2 = (v) => +v.toFixed(2)

function elementsOf(rows, tree) {
  return rows.filter((e) => e.id && !e.hidden).map((e) => {
    const kind = e.tag === 'svg' ? 'icon' : e.text ? 'text' : 'box'
    const bg = rgb(e.bg), fg = rgb(e.color)
    return {
      id: e.id, parent: e.parent, name: (tree[e.id] || {}).name || null, kind, text: e.text || null,
      x: r2(e.x), y: r2(e.y), w: r2(e.w), h: r2(e.h), tight: e.tr && e.text ? e.tr.map(r2) : null,
      fill: hex(bg), fillA: bg ? bg.a : 0, textColor: kind === 'text' ? hex(fg) : null, textA: kind === 'text' ? (fg ? fg.a : 1) : null,
      fontSize: kind === 'text' ? e.fontSize : null, fontWeight: kind === 'text' ? e.fontWeight : null,
      radius: e.radius, border: e.border, borderColor: e.border ? hex(rgb(e.borderColor)) : null, opacity: e.opacity, sprite: null,
    }
  })
}

function cropOrigin(spec, mine, [ax, ay, aw, ah]) {
  const tryAt = (x, y) => (x < 0 || y < 0 || x + aw > spec.w || y + ah > spec.h) ? 9 : rmse(crop(spec, x, y, aw, ah), mine)
  let bx = ax, by = ay, best = tryAt(bx, by)
  for (const axis of ['y', 'x', 'y']) {
    for (let d = -SEARCH_RADIUS; d <= SEARCH_RADIUS; d++) {
      if (!d) continue
      const x = axis === 'x' ? bx + d : bx, y = axis === 'y' ? by + d : by
      const r = tryAt(x, y)
      if (r < best) { best = r; bx = x; by = y }
    }
  }
  return {bx, by, best}
}

function spriteOf(elements, paperNode, px) {
  const icons = elements.filter((e) => e.kind === 'icon')
  if (!icons.length) return null
  const boxes = icons.map((e) => iconBox(e, px))
  const w = Math.max(...boxes.map((b) => b[2])), h = boxes.reduce((a, b) => a + b[3], 0)
  const sheet = {w, h, data: Buffer.alloc(w * h * 3)}
  let y = 0
  icons.forEach((e, i) => {
    const [bx, by, bw, bh] = boxes[i]
    const piece = crop(paperNode, bx, by, bw, bh)
    for (let row = 0; row < bh; row++) piece.data.copy(sheet.data, ((y + row) * w) * 3, row * bw * 3, (row + 1) * bw * 3)
    e.sprite = [0, y, bw, bh]
    y += bh
  })
  return encodePng(sheet)
}

export async function freezeNodes({specDir, root, nodes, pw, chromium, log = console.log}) {
  const specManifest = readJson(join(specDir, 'manifest.json'))
  if (specManifest.contentHash !== SPEC_HASH) throw new Error('spec contentHash ' + specManifest.contentHash + ', expected ' + SPEC_HASH)
  const sums = new Map(readFileSync(join(specDir, 'SHA256SUMS'), 'utf8').split('\n').filter(Boolean).map((l) => { const [s, ...f] = l.trim().split(/\s+/); return [f.join(' '), s] }))
  const lib = await import(pathToFileURL(pw).href)
  const browser = await (lib.default || lib).chromium.launch({headless: true, executablePath: chromium})
  const manifest = {schema: 1, spec: {date: SPEC_DATE, contentHash: SPEC_HASH}, tool: {}, nodes: {}}
  try {
    for (const {artboard, node} of nodes) {
      const dir = join(specDir, artboard)
      const source = {}
      for (const [key, file] of [['jsx', 'jsx.txt'], ['tree', 'tree.json'], ['render15', 'render@1.5.png']]) {
        source[key] = sha256(readFileSync(join(dir, file)))
        if (sums.get(artboard + '/' + file) !== source[key]) throw new Error(artboard + '/' + file + ' does not match the spec SHA256SUMS')
      }
      const tree = readJson(join(dir, 'tree.json')).nodes
      const ctx = await browser.newContext({viewport: {width: tree[artboard].width, height: 800}, deviceScaleFactor: SCALE})
      const page = await ctx.newPage()
      await page.setContent(htmlOf(readFileSync(join(dir, 'jsx.txt'), 'utf8')), {waitUntil: 'load'})
      await page.waitForTimeout(300)
      const laid = await page.evaluate(layoutRows, node)
      const full = decodePng(await page.screenshot({fullPage: true}))
      await ctx.close()
      const frozen = decodePng(readFileSync(join(dir, 'render@1.5.png')))
      const px = [Math.round(laid.abs[2] * SCALE), Math.round(laid.abs[3] * SCALE)]
      const mine = crop(full, Math.round(laid.abs[0] * SCALE), Math.round(laid.abs[1] * SCALE), px[0], px[1])
      const {bx, by, best} = cropOrigin(frozen, mine, [Math.round(laid.abs[0] * SCALE), Math.round(laid.abs[1] * SCALE), px[0], px[1]])
      const elements = elementsOf(laid.rows, tree)
      const icons = spriteOf(elements, crop(frozen, bx, by, px[0], px[1]), px)
      const outDir = join(root, 'paper', artboard)
      mkdirSync(outDir, {recursive: true})
      const files = {}
      const record = (rel, data) => { writeFileSync(join(root, 'paper', rel), data); files[rel] = sha256(data) }
      if (icons) record(artboard + '/' + node + '.icons.png', icons)
      record(artboard + '/' + node + '.json', JSON.stringify({
        schema: 1, artboard, node, name: (tree[node] || {}).name || null, size: [r2(laid.abs[2]), r2(laid.abs[3])], px, crop: [bx, by], relayoutRmse: +best.toFixed(4),
        icons: icons ? node + '.icons.png' : null, elements, source: {spec: SPEC_DATE, contentHash: SPEC_HASH, sha256: source},
      }) + '\n')
      manifest.nodes[artboard + '/' + node] = {spec: source, files}
      log('froze ' + artboard + '/' + node + ': ' + elements.length + ' elements, crop ' + bx + ',' + by + ', relayout rmse ' + best.toFixed(4))
    }
  } finally { await browser.close() }
  for (const rel of TOOL_FILES) manifest.tool[rel] = sha256(readFileSync(join(root, rel)))
  writeFileSync(join(root, 'paper/MANIFEST.json'), JSON.stringify(manifest, null, 1) + '\n')
  return manifest
}
