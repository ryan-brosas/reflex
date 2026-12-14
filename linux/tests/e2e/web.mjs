// Playwright browser driver for linux/tests/e2e/web.sh (--disposable and --live).
import {execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'

const {
  MODE = 'disposable',
  GRANT = '',
  PANE = '',
  WORD = '',
  PORT = '47823',
  OUT = '/tmp/reflex-e2e',
  PLAYWRIGHT_MODULE = '',
  PLAYWRIGHT_CHROMIUM = '',
  EXPECTED_MACHINE = '',
} = process.env

const require = createRequire(import.meta.url)

async function loadPlaywright() {
  if (PLAYWRIGHT_MODULE) {
    const mod = await import(pathToFileURL(PLAYWRIGHT_MODULE).href)
    return mod.default || mod
  }
  for (const name of ['playwright-core', 'playwright']) {
    try {
      const resolved = require.resolve(name)
      const mod = await import(pathToFileURL(resolved).href)
      return mod.default || mod
    } catch {}
  }
  throw new Error('playwright / playwright-core module not found')
}

let passed = 0
let failed = 0
const ok = (m) => {
  passed++
  console.log('ok   ' + m)
}
const bad = (m) => {
  failed++
  console.log('FAIL ' + m)
}

const hc = (...a) => {
  try {
    return execFileSync('hc', a, {encoding: 'utf8', timeout: 8000})
  } catch {
    return ''
  }
}
const typeWord = (w) => hc('keys', PANE, ...w.split(''), 'enter')
const said = (k) => hc('read', PANE).includes('answered ' + k)

const pw = await loadPlaywright()
const {chromium} = pw

let executablePath = PLAYWRIGHT_CHROMIUM || undefined
if (!executablePath && typeof chromium.executablePath === 'function') {
  const bundled = chromium.executablePath()
  if (bundled && existsSync(bundled)) executablePath = bundled
}

const errors = []
const launchOpts = {headless: true}
if (executablePath) launchOpts.executablePath = executablePath

const browser = await chromium.launch(launchOpts)
try {
  const ctx = await browser.newContext({viewport: {width: 1440, height: 900}})
  const page = await ctx.newPage()
  page.setDefaultTimeout(15000)

  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 160))
  })
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e).slice(0, 200)))

  const baseUrl = `http://127.0.0.1:${PORT}`
  await page.goto(`${baseUrl}/?g=${encodeURIComponent(GRANT)}`, {waitUntil: 'domcontentloaded'})

  // Condition wait: visible tabs mounted and ?g= grant stripped from URL.
  await page.waitForFunction(() => {
    const visible = [...document.querySelectorAll('[data-tab]')].filter((el) => el.offsetParent !== null)
    return visible.length >= 4 && !location.search.includes('g=')
  }, null, {timeout: 15000})
  const tabs = await page.$$eval('[data-tab]', (els) => [...new Set(els.map((e) => e.getAttribute('data-tab')))])
  ok(`signed in with grant (URL clean); tabs ${tabs.join(', ')}`)

  const switchTab = async (name) => {
    const btn = page.locator(`[data-tab="${name}"]:visible`).first()
    await btn.waitFor({state: 'visible', timeout: 10000})
    await btn.click()
    await page.waitForFunction(
      (n) => [...document.querySelectorAll(`[data-tab="${n}"]`)].some((el) => el.getAttribute('aria-selected') === 'true'),
      name,
      {timeout: 10000},
    )
  }

  if (MODE === 'disposable') {
    await switchTab('agents')
    await page.waitForSelector('#shell', {timeout: 10000})
    await page.screenshot({path: `${OUT}/web-agents.png`})
    ok('Agents pane rendered')

    await switchTab('feed')
    await page.waitForFunction(() => document.body.innerText.trim().length > 0, null, {timeout: 10000})
    await page.screenshot({path: `${OUT}/web-feed.png`})
    ok('For You feed pane rendered')

    await switchTab('desktops')
    await page.waitForFunction(() => document.body.innerText.trim().length > 0, null, {timeout: 10000})
    await page.screenshot({path: `${OUT}/web-desktops.png`})
    ok('Desktops pane rendered')

    await switchTab('settings')
    await page.waitForSelector('[data-settings]', {timeout: 10000})
    await page.screenshot({path: `${OUT}/web-settings.png`})

    // Exercise /api/data/machines.json rendering in Settings -> Machines
    await page.click('[data-set-pane="machines"]')
    await page.waitForSelector('[data-settings][data-pane="machines"]', {timeout: 10000})
    if (EXPECTED_MACHINE) {
      // Board 15h (SB-08): a connected machine whose hc state is "connected"
      // shows its agent count (machineStatus in web/settings-panes.js); one
      // with no hc state shows "herdr tunnel · N agents". The seeded demo-box
      // carries state "connected", and the word "connected" is not drawn.
      await page.waitForFunction(
        (m) =>
          [...document.querySelectorAll('.machine-card')].some(
            (c) =>
              c.innerText.includes(m) &&
              [...c.querySelectorAll('.machine-status.ok')].some((s) => /^(No agents|1 agent|\d+ agents)$/.test(s.innerText.trim())),
          ),
        EXPECTED_MACHINE,
        {timeout: 10000},
      )
      ok(`Settings > Machines rendered seeded ${EXPECTED_MACHINE} via /api/data/machines.json`)
    }
    await page.screenshot({path: `${OUT}/web-settings-machines.png`})

    // Exercise /api/settings write & readback via Settings -> General (Start hc
    // again when it stops). Board 15g took the New project phrase off Projects.
    await page.click('[data-set-pane="general"]')
    await page.waitForSelector('[data-setting-toggle="startCore"]:not([disabled])', {timeout: 10000})
    const writeDone = page.waitForResponse(
      (res) => res.url().includes('/api/settings') && res.request().method() === 'POST' && res.status() === 200,
      {timeout: 10000},
    )
    await page.click('[data-setting-toggle="startCore"]')
    const writeRes = await writeDone
    const writeJson = await writeRes.json()
    if (writeJson?.ok && writeJson?.settings?.startCore === false) {
      ok('Settings > General saved startCore=false via POST /api/settings')
    } else {
      bad(`POST /api/settings returned unexpected payload: ${JSON.stringify(writeJson)}`)
    }

    // Reload page and confirm GET /api/settings hydrates the saved value into the switch
    await page.reload({waitUntil: 'domcontentloaded'})
    await switchTab('settings')
    await page.click('[data-set-pane="general"]')
    await page.waitForFunction(
      () => document.querySelector('[data-setting-toggle="startCore"]')?.getAttribute('aria-checked') === 'false',
      null,
      {timeout: 10000},
    )
    ok('Settings > General read back persisted startCore=false after reload')
  } else {
    // Live mode with fake agent + guard-owned pane
    await switchTab('agents')
    await page.waitForFunction((w) => document.body.innerText.includes(w), WORD, {timeout: 15000})
    ok(`Agents lists fake agent (${PANE}, folder ${WORD})`)

    typeWord('blocked')
    const opt1 = `button.opt[data-pane="${PANE}"][data-key="1"]`
    await page.waitForSelector(opt1, {timeout: 15000})
    ok('Agents shows question choices')
    await page.screenshot({path: `${OUT}/web-agents-question.png`})

    const t0 = Date.now()
    await page.click(opt1)
    const startWait = Date.now()
    while (Date.now() - startWait < 10000 && !said('1')) {
      await page.waitForTimeout(100)
    }
    if (said('1')) ok(`clicking 1 on Agents reached agent in ${Date.now() - t0} ms`)
    else bad('clicking 1 on Agents did not reach agent')

    // For You: trigger next question as live card, answer with 2 key
    typeWord('blocked')
    await switchTab('feed')
    const live = `.reel[data-reel-id^="live_"][data-pane="${PANE}"]`
    await page.waitForSelector(live, {timeout: 15000})
    ok('For You shows question as live card')
    await page.$eval(live, (el) => el.scrollIntoView({block: 'center'}))
    await page.screenshot({path: `${OUT}/web-feed-live.png`})

    const before = hc('read', PANE).split('answered 2').length
    const t1 = Date.now()
    await page.keyboard.press('2')
    const wait2Start = Date.now()
    while (Date.now() - wait2Start < 8000 && hc('read', PANE).split('answered 2').length <= before) {
      await page.waitForTimeout(100)
    }
    if (hc('read', PANE).split('answered 2').length > before) {
      ok(`2 key on live card reached agent in ${Date.now() - t1} ms`)
    } else {
      bad('2 key on live card did not reach agent')
    }

    await switchTab('desktops')
    await page.waitForFunction(() => document.body.innerText.trim().length > 0, null, {timeout: 10000})
    await page.screenshot({path: `${OUT}/web-desktops.png`})
    ok('Desktops rendered')

    await switchTab('settings')
    await page.click('[data-set-pane="machines"]')
    await page.waitForSelector('[data-settings][data-pane="machines"]', {timeout: 10000})
    await page.screenshot({path: `${OUT}/web-settings-machines.png`})
    if (EXPECTED_MACHINE) {
      const text = await page.innerText('body')
      if (text.includes(EXPECTED_MACHINE) && /connected/i.test(text)) {
        ok(`Settings > Machines shows ${EXPECTED_MACHINE} connected`)
      } else {
        bad(`Settings > Machines does not show ${EXPECTED_MACHINE} connected`)
      }
    } else {
      ok('Settings > Machines rendered (no connected remote machine configured)')
    }
  }

  if (errors.length) bad(`page errors: ${errors.slice(0, 4).join(' | ')}`)
  else ok('no page or console errors')
} finally {
  await browser.close()
}

console.log(`web: ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
