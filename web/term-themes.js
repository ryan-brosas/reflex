// Reflex terminal themes — the Mac's light/dark pairing, its Ghostty-format
// reader and the import rules behind web Settings › Terminal.
//
// Ported from app/Sources/Reflex/Themes.swift: the same sibling table, the
// same rename rules, the same twelve starter pairs, the same TermTheme.parse
// and the same "one theme before slots fills the slot it suits" migration. The
// package list here is the web's own (``Tokyo Night``, not ``TokyoNight``), so
// ALIASES maps between the two spellings and every Mac name resolves through
// resolve() before it reaches a slot.
//
// Pure: no document, no storage, no fetch. linux/tests/web-term-themes.test.mjs
// covers it under bun (linux/check.sh).
;(() => {
  // The Mac's starterPairs (Themes.swift:187), verbatim: Mac theme names.
  const STARTER_PAIRS = [
    {name: 'Tokyo Night', dark: 'TokyoNight', light: 'TokyoNight Day'},
    {name: 'Catppuccin', dark: 'Catppuccin Mocha', light: 'Catppuccin Latte'},
    {name: 'Rosé Pine', dark: 'Rose Pine', light: 'Rose Pine Dawn'},
    {name: 'Kanagawa', dark: 'Kanagawa Wave', light: 'Kanagawa Lotus'},
    {name: 'GitHub', dark: 'GitHub Dark Default', light: 'GitHub Light Default'},
    {name: 'Gruvbox', dark: 'Gruvbox Dark', light: 'Gruvbox Light'},
    {name: 'Everforest', dark: 'Everforest Dark Hard', light: 'Everforest Light Med'},
    {name: 'Nord', dark: 'Nord', light: 'Nord Light'},
    {name: 'Ayu', dark: 'Ayu', light: 'Ayu Light'},
    {name: 'Flexoki', dark: 'Flexoki Dark', light: 'Flexoki Light'},
    {name: 'Night Owl', dark: 'Night Owl', light: 'Light Owl'},
    {name: 'Raycast', dark: 'Raycast Dark', light: 'Raycast Light'},
  ]

  // The Mac's `siblings` table (Themes.swift:203) in this order. A reverse
  // lookup takes the first key that names the theme; Swift's dictionary order
  // is undefined, so this order is ours alone.
  const SIBLINGS = {
    TokyoNight: 'TokyoNight Day',
    'TokyoNight Storm': 'TokyoNight Day',
    'TokyoNight Moon': 'TokyoNight Day',
    'TokyoNight Night': 'TokyoNight Day',
    'Catppuccin Mocha': 'Catppuccin Latte',
    'Catppuccin Frappe': 'Catppuccin Latte',
    'Catppuccin Macchiato': 'Catppuccin Latte',
    'Rose Pine': 'Rose Pine Dawn',
    'Rose Pine Moon': 'Rose Pine Dawn',
    'Kanagawa Wave': 'Kanagawa Lotus',
    'Kanagawa Dragon': 'Kanagawa Lotus',
    Nightfox: 'Dayfox',
    Duskfox: 'Dawnfox',
    Carbonfox: 'Dayfox',
    Terafox: 'Dayfox',
    Nordfox: 'Dawnfox',
    Ayu: 'Ayu Light',
    'Ayu Mirage': 'Ayu Light',
    Nord: 'Nord Light',
    Onenord: 'Onenord Light',
    'Night Owl': 'Light Owl',
    'Everforest Dark Hard': 'Everforest Light Med',
    'GitHub Dark': 'GitHub Light Default',
    'GitHub Dark Default': 'GitHub Light Default',
    'GitHub Dark Dimmed': 'GitHub Light Default',
    'GitHub Dark Colorblind': 'GitHub Light Colorblind',
    'GitHub Dark High Contrast': 'GitHub Light High Contrast',
    'Monokai Pro': 'Monokai Pro Light',
    'Monokai Pro Machine': 'Monokai Pro Light',
    'Monokai Pro Octagon': 'Monokai Pro Light',
    'Monokai Pro Ristretto': 'Monokai Pro Light Sun',
    'Monokai Pro Spectrum': 'Monokai Pro Light',
    'Apple System Colors': 'Apple System Colors Light',
    'Atom One Dark': 'Atom One Light',
    Atom: 'Atom One Light',
    'Gruvbox Material': 'Gruvbox Material Light',
    'Iceberg Dark': 'Iceberg Light',
    'One Half Dark': 'One Half Light',
    'One Double Dark': 'One Double Light',
    'Xcode Dark': 'Xcode Light',
    'Xcode Dark hc': 'Xcode Light hc',
    'iTerm2 Solarized Dark': 'iTerm2 Solarized Light',
    'iTerm2 Dark Background': 'iTerm2 Light Background',
  }

  // The rename rules the Mac tries when the table has no answer.
  const SWAPS = [
    ['Dark', 'Light'],
    ['dark', 'light'],
    ['Night', 'Day'],
    ['night', 'day'],
    ['Mocha', 'Latte'],
    ['Black', 'White'],
  ]

  // Mac spelling -> the web's built-in name.
  const ALIASES = {
    TokyoNight: 'Tokyo Night',
    'TokyoNight Day': 'Tokyo Night Day',
    'TokyoNight Storm': 'Tokyo Night Storm',
  }
  const REVERSE_ALIASES = {}
  for (const [mac, web] of Object.entries(ALIASES)) REVERSE_ALIASES[web] = mac

  const DEFAULT_BG = '#1a1b26'
  const DEFAULT_FG = '#c0caf5'
  const DEFAULT_SELECTION = '#33467c'
  const TOKYO_PALETTE = [
    '#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6',
    '#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5',
  ]

  // #rgb or #rrggbb, with or without the hash, lowercased to six digits. Any
  // other text is not a colour: the caller keeps the default it already has.
  function hex(value) {
    const s = String(value ?? '').trim().replace(/^#/, '')
    if (/^[0-9A-Fa-f]{6}$/.test(s)) return '#' + s.toLowerCase()
    if (/^[0-9A-Fa-f]{3}$/.test(s)) return ('#' + s.replace(/./g, '$&$&')).toLowerCase()
    return ''
  }

  // A theme may be called 'toString' or 'constructor', which every plain
  // object answers. Only the table's own keys count.
  function own(table, key) {
    return Object.hasOwn(table, key) ? table[key] : ''
  }

  function macName(name) {
    return own(REVERSE_ALIASES, name) || name
  }

  function resolve(name, names) {
    const have = new Set(names || [])
    if (have.has(name)) return name
    const alias = own(ALIASES, name)
    if (alias && have.has(alias)) return alias
    const back = own(REVERSE_ALIASES, name)
    if (back && have.has(back)) return back
    return null
  }

  // Themes.sibling(of:among:) on the Mac's spelling, answered in the web's:
  // the table forwards, then backwards for the first key that names it (which
  // keeps looking when that key is not listed), then the rename rules.
  function sibling(name, names) {
    const list = names || []
    const mac = macName(String(name ?? ''))
    const have = new Set(list.map(macName))
    const known = own(SIBLINGS, mac)
    if (known && have.has(known)) return resolve(known, list)
    for (const [from, to] of Object.entries(SIBLINGS)) {
      if (to !== mac) continue
      if (have.has(from)) return resolve(from, list)
      break
    }
    for (const [a, b] of SWAPS) {
      for (const [from, to] of [
        [a, b],
        [b, a],
      ]) {
        if (!mac.includes(from)) continue
        const candidate = mac.split(from).join(to)
        if (candidate !== mac && have.has(candidate)) return resolve(candidate, list)
      }
    }
    return null
  }

  // Themes.select: this slot takes the theme, and with linking on the other
  // slot takes its sibling when one is listed.
  function select(slots, name, slot, names, linked) {
    const next = {dark: slots.dark, light: slots.light}
    if (slot !== 'dark' && slot !== 'light') return next
    next[slot] = name
    if (linked) {
      const other = sibling(name, names)
      if (other !== null) next[slot === 'dark' ? 'light' : 'dark'] = other
    }
    return next
  }

  // Themes.choose: a starter pair sets both slots and ignores linking.
  function choose(pair) {
    return {dark: pair.dark, light: pair.light}
  }

  function pairsAvailable(names) {
    const list = names || []
    const out = []
    for (const p of STARTER_PAIRS) {
      const dark = resolve(p.dark, list)
      const light = resolve(p.light, list)
      if (dark && light) out.push({name: p.name, dark, light})
    }
    return out
  }

  // TermTheme.parse: the Mac's reader, with colours validated so a hostile
  // file cannot reach an innerHTML style attribute.
  function parseGhostty(name, text) {
    const theme = {
      name: String(name ?? ''),
      background: DEFAULT_BG,
      foreground: DEFAULT_FG,
      cursor: '',
      selection: DEFAULT_SELECTION,
      palette: TOKYO_PALETTE.slice(),
    }
    let seen = false
    for (const raw of String(text ?? '').split('\n')) {
      const line = raw.trim()
      if (line === '' || line.startsWith('#')) continue
      const eq = line.indexOf('=')
      if (eq < 0) continue
      const key = line.slice(0, eq).trim()
      const value = line.slice(eq + 1).trim()
      if (key === 'background') {
        seen = true
        theme.background = hex(value) || DEFAULT_BG
      } else if (key === 'foreground') {
        theme.foreground = hex(value) || DEFAULT_FG
      } else if (key === 'cursor-color') {
        theme.cursor = hex(value)
      } else if (key === 'selection-background') {
        theme.selection = hex(value) || DEFAULT_SELECTION
      } else if (key === 'palette') {
        const at = value.indexOf('=')
        if (at < 0) continue
        const index = value.slice(0, at).trim()
        if (!/^[0-9]{1,2}$/.test(index)) continue
        const i = Number(index)
        if (i > 15) continue
        theme.palette[i] = hex(value.slice(at + 1)) || TOKYO_PALETTE[i]
      }
    }
    if (!theme.cursor) theme.cursor = theme.foreground
    return seen ? theme : null
  }

  // NSColor.luminance on sRGB components, below 0.5 is a dark background.
  function isDarkBg(background) {
    const h = hex(background) || '#000000'
    const n = parseInt(h.slice(1), 16)
    const r = ((n >> 16) & 255) / 255
    const g = ((n >> 8) & 255) / 255
    const b = (n & 255) / 255
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.5
  }

  // The name a theme file lands under: its file name, no extension, nothing a
  // path or the action queue could read as more than one word. A dot run is a
  // separator rather than an extension boundary, so 'Foo...theme' keeps its
  // name instead of shrinking to 'Foo.'.
  function importName(fileName) {
    const raw = String(fileName ?? '')
    const dot = raw.lastIndexOf('.')
    const base = dot > 0 && raw[dot - 1] !== '.' ? raw.slice(0, dot) : raw
    let name = base
      .replace(/[^A-Za-z0-9 ._+()-]/g, '-')
      .replace(/\.{2,}/g, '.')
      .replace(/^[^A-Za-z0-9]+/, '')
    name = name.slice(0, 64)
    return name || 'Theme'
  }

  function importArgs(fileName, theme) {
    if (!theme) return null
    return [importName(fileName), toTuple(theme).slice(0, 2).concat([theme.cursor || theme.foreground, theme.selection]).concat(theme.palette).join(' ')]
  }

  // The tuple web/term.js reads: [background, foreground, "p0 … p15"].
  function toTuple(theme) {
    const palette = Array.isArray(theme?.palette) ? theme.palette : []
    return [String(theme?.background ?? ''), String(theme?.foreground ?? ''), palette.join(' ')]
  }

  // One theme before slots: it fills the slot its background suits, and a
  // stored slot always wins. reflex.term is read here and never written.
  function migrate(stored, tuples) {
    const s = stored || {}
    const legacy = s.legacy && s.legacy !== 'Auto' && tuples && tuples[s.legacy] ? s.legacy : ''
    const suits = legacy && !isDarkBg(tuples[legacy][0]) ? 'light' : 'dark'
    return {
      dark: s.dark || (suits === 'dark' ? legacy : '') || 'Tokyo Night',
      light: s.light || (suits === 'light' ? legacy : '') || 'Tokyo Night Day',
    }
  }

  globalThis.ReflexTermThemes = {
    STARTER_PAIRS,
    SIBLINGS,
    ALIASES,
    resolve,
    sibling,
    select,
    choose,
    pairsAvailable,
    parseGhostty,
    isDarkBg,
    importArgs,
    importName,
    toTuple,
    migrate,
  }
})()
