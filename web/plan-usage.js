// Reflex plan usage — the bars on web Settings › Profiles' accounts.
//
// Ported from the Mac's LoginUsage and UsageBars (app/Sources/Reflex/ProfilesPane.swift:38-133,
// :676-795). `reflex profiles usage` writes reflex-keys' `usage --json` to
// profile-usage.json; web/app.js parses it here and draws each card's plan.
//
// Pure: no document, no fetch, no storage. Covered by
// linux/tests/web-plan-usage.test.mjs under bun (linux/check.sh).
;(() => {
  const RED = '#ff5f57'
  const AMBER = '#ffb224'
  const AGY_WEEK = "Its weekly limit isn't readable outside agy; agy's own Models & Quota shows it."
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

  function spanOf(s) {
    if (s === 'Week') return 'week'
    if (s === '5h' || s === '5 hours') return 'short'
    return null
  }

  function rows(usage) {
    const out = []
    const windows = usage && Array.isArray(usage.windows) ? usage.windows : []
    const add = (name, w, week) => {
      const at = out.findIndex(
        (r) => r.name === name && r.other === null && (week ? r.week === null : r.short === null),
      )
      if (at < 0) out.push(week ? {name, week: w, short: null, other: null} : {name, week: null, short: w, other: null})
      else out[at][week ? 'week' : 'short'] = w
    }
    for (const w of windows) {
      if (!w || typeof w.label !== 'string') continue
      const parts = w.label.split(' · ')
      const one = parts.length === 1 ? spanOf(parts[0]) : null
      const tail = parts.length === 2 ? spanOf(parts[1]) : null
      const head = parts.length === 2 ? spanOf(parts[0]) : null
      if (one) add('All models', w, one === 'week')
      else if (tail) add(parts[0], w, tail === 'week')
      else if (head) add(parts[1], w, head === 'week')
      else out.push({name: w.label, week: null, short: null, other: w})
    }
    return out.map((r) => {
      const all = [r.week, r.short, r.other].filter(Boolean)
      return {...r, windows: all, paired: Boolean(r.week && r.short)}
    })
  }

  function until(ms, now = Date.now()) {
    const s = Number(ms) / 1000 - Number(now) / 1000
    if (!Number.isFinite(s) || s <= 60) return 'now'
    if (s < 3600) return `in ${Math.trunc(s / 60)}m`
    if (s < 36000) return `in ${Math.trunc(s / 3600)}h ${Math.trunc((s % 3600) / 60)}m`
    if (s < 86400) return `in ${Math.trunc(s / 3600)}h`
    const d = new Date(ms)
    const near = s < 86400 * 6
    try {
      return d.toLocaleString(
        undefined,
        near ? {weekday: 'short', hour: 'numeric', minute: '2-digit'} : {month: 'short', day: 'numeric'},
      )
    } catch {
      return d.toISOString().slice(0, near ? 16 : 10)
    }
  }

  function ago(ms, now = Date.now()) {
    const s = (Number(now) - Number(ms)) / 1000
    if (!Number.isFinite(s)) return '1m ago'
    if (s < 3600) return `${Math.max(1, Math.trunc(s / 60))}m ago`
    if (s < 86400) return `${Math.trunc(s / 3600)}h ago`
    return `${Math.trunc(s / 86400)}d ago`
  }

  function resets(usage, now = Date.now()) {
    const windows = usage && Array.isArray(usage.windows) ? usage.windows : []
    const used = windows.filter((w) => w && w.percent > 0 && num(w.resetsAt) !== null)
    if (!used.length) return null
    const times = windows.map((w) => num(w && w.resetsAt)).filter((t) => t !== null)
    if (times.length === windows.length && times.length && times.every((t) => Math.abs(t - times[0]) < 60_000)) {
      return 'resets ' + until(times[0], now)
    }
    const spans = []
    for (const r of rows(usage)) {
      for (const [w, span] of [
        [r.short, '5h'],
        [r.week, 'week'],
        [r.other, r.name],
      ]) {
        if (!w || !(w.percent > 0)) continue
        const at = num(w.resetsAt)
        if (at !== null) spans.push({span, group: r.name, at})
      }
    }
    const parts = []
    for (const x of spans) {
      const same = spans.filter((y) => y.span === x.span)
      const clash = same.some((y) => Math.abs(y.at - x.at) >= 60_000)
      const text = (clash ? `${x.group} ${x.span}` : x.span) + ' ' + until(x.at, now)
      if (!parts.includes(text)) parts.push(text)
    }
    return 'resets: ' + parts.join(' · ')
  }

  function tint(percent, harnessTint) {
    const p = Number(percent)
    if (!Number.isFinite(p)) return harnessTint || ''
    if (p >= 90) return RED
    if (p >= 75) return AMBER
    return harnessTint || ''
  }

  function dayAt(ms) {
    const d = new Date(ms)
    try {
      return d.toLocaleString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    } catch {
      return d.toISOString()
    }
  }

  function rowTitle(row, harness, now = Date.now()) {
    if (!row) return ''
    const lines = [row.name]
    for (const [w, name] of [
      [row.week, 'Week'],
      [row.short, '5 hours'],
      [row.other, row.name],
    ]) {
      if (!w) continue
      lines.push(`${name} · ${w.percent}% used`)
      if (num(w.resetsAt) === null) lines.push('no reset time reported')
      else if (w.percent > 0) lines.push(`resets ${until(w.resetsAt, now)} · ${dayAt(w.resetsAt)}`)
      else lines.push('nothing used yet')
    }
    if (harness === 'agy' && !row.week && row.short) lines.push(AGY_WEEK)
    return lines.join('\n')
  }

  function parse(json) {
    let v = json
    if (typeof v === 'string') {
      try {
        v = JSON.parse(v)
      } catch {
        return new Map()
      }
    }
    const out = new Map()
    if (!Array.isArray(v)) return out
    for (const x of v) {
      if (!x || typeof x !== 'object' || Array.isArray(x)) continue
      const profile = x.profile
      if (typeof profile !== 'string' || !/^[a-z-]+\[[^\]]+\]$/.test(profile)) continue
      if (out.has(profile)) continue
      const windows = []
      if (Array.isArray(x.windows)) {
        for (const w of x.windows) {
          if (!w || typeof w !== 'object') continue
          const label = typeof w.label === 'string' ? w.label : ''
          const percent = num(w.percent)
          if (!label || percent === null) continue
          windows.push({
            label,
            percent: Math.max(0, Math.min(100, Math.round(percent))),
            resetsAt: num(w.resetsAt),
          })
        }
      }
      const at = num(x.at)
      const plan = typeof x.plan === 'string' && x.plan ? x.plan : null
      const error = typeof x.error === 'string' && x.error ? x.error : null
      out.set(profile, {profile, plan, windows, at: at === null ? 0 : at, error})
    }
    return out
  }

  function bar(w, cls, color, extra) {
    const p = Math.max(0, Math.min(100, Number(w.percent) || 0))
    const min = p > 0 ? 'min-width:4px;' : ''
    return `<span class="${cls}" style="width:${p}%;${min}background:${color};${extra || ''}"></span>`
  }

  function barsHtml(usage, harness, harnessTint, now = Date.now(), esc = String) {
    const windows = usage && Array.isArray(usage.windows) ? usage.windows : []
    if (!windows.length) return ''
    const rs = rows(usage)
    const paired = rs.some((r) => r.paired)
    const stale = Boolean(usage.error)
    const asOf = stale ? `As of ${ago(usage.at, now)}: ${usage.error}` : ''
    let h = '<div class="prof-usage' + (stale ? ' stale' : '') + '"'
    if (asOf) h += ` title="${esc(asOf)}"`
    h += '>'
    for (const r of rs) {
      const p = Math.max(...r.windows.map((w) => Number(w.percent) || 0))
      const colour = tint(p, harnessTint)
      // The Mac's Stack gets week=(week ?? other) and short=short: a limit that
      // is neither the week nor the 5 hours fills the track solid on its own.
      const fill = r.week || r.other
      const line = r.short
      const pale = line ? `color-mix(in srgb, ${colour} 38%, transparent)` : colour
      let bars = ''
      if (fill) bars += bar(fill, 'prof-usage-week', pale)
      if (line) bars += bar(line, fill || paired ? 'prof-usage-short' : 'prof-usage-week', colour)
      const note = asOf ? rowTitle(r, harness, now) + '\n' + asOf : rowTitle(r, harness, now)
      h +=
        '<div class="prof-usage-row" title="' +
        esc(note) +
        '"><span class="prof-usage-name">' +
        esc(r.name) +
        '</span><span class="prof-usage-track">' +
        bars +
        '</span></div>'
    }
    const again = resets(usage, now)
    if (again) h += '<div class="prof-usage-resets">' + esc(again) + '</div>'
    return h + '</div>'
  }

  globalThis.ReflexPlanUsage = {parse, rows, resets, until, ago, tint, rowTitle, barsHtml}
})()
