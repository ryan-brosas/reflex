// The terminal theme pairing, sibling rules, starter pairs, Ghostty reader and
// import arguments (web/term-themes.js). Registered in linux/check.sh
// --linux-only beside the settings pane tests.
import {expect, test} from 'bun:test'

await import('../../web/term-themes.js')
const T = globalThis.ReflexTermThemes

const BUILTIN = [
  'Tokyo Night',
  'Tokyo Night Storm',
  'Tokyo Night Day',
  'Catppuccin Mocha',
  'Catppuccin Latte',
  'Dracula',
  'Gruvbox Dark',
  'GitHub Light',
]

test('a theme finds its light or dark sibling, and nothing else', () => {
  expect(T.sibling('Tokyo Night', BUILTIN)).toBe('Tokyo Night Day')
  expect(T.sibling('Tokyo Night Day', BUILTIN)).toBe('Tokyo Night')
  expect(T.sibling('Tokyo Night Storm', BUILTIN)).toBe('Tokyo Night Day')
  expect(T.sibling('Catppuccin Mocha', BUILTIN)).toBe('Catppuccin Latte')
  expect(T.sibling('Catppuccin Latte', BUILTIN)).toBe('Catppuccin Mocha')
  // The swap rules answer only for a name that is listed.
  expect(T.sibling('Gruvbox Dark', BUILTIN)).toBe(null)
  expect(T.sibling('Gruvbox Dark', [...BUILTIN, 'Gruvbox Light'])).toBe('Gruvbox Light')
  expect(T.sibling('Foo Black', [...BUILTIN, 'Foo White'])).toBe('Foo White')
  // A reverse key the list does not have keeps looking, so the rename rules
  // still answer (Themes.swift:220).
  expect(T.sibling('GitHub Light Default', ['GitHub Dark Default', 'GitHub Light Default'])).toBe('GitHub Dark Default')
  // A known sibling missing from the list is no sibling.
  expect(T.sibling('Catppuccin Mocha', ['Catppuccin Mocha', 'Dracula'])).toBe(null)
  expect(T.sibling('', BUILTIN)).toBe(null)
})

test('a theme named after an object member is just a name', () => {
  const names = [...BUILTIN, 'toString', 'constructor', '__proto__']
  expect(T.sibling('toString', names)).toBe(null)
  expect(T.sibling('constructor', names)).toBe(null)
  expect(T.sibling('__proto__', names)).toBe(null)
  expect(T.resolve('toString', names)).toBe('toString')
  expect(T.pairsAvailable(names)).toHaveLength(2)
})

test('the theme list resolves the Mac spelling to the web one', () => {
  expect(T.resolve('TokyoNight', BUILTIN)).toBe('Tokyo Night')
  expect(T.resolve('Tokyo Night', BUILTIN)).toBe('Tokyo Night')
  expect(T.resolve('TokyoNight', ['Tokyo Night'])).toBe('Tokyo Night')
  expect(T.resolve('Rose Pine', BUILTIN)).toBe(null)
  expect(T.resolve('Rose Pine', [...BUILTIN, 'Rose Pine'])).toBe('Rose Pine')
})

test('select sets the slot, and the sibling only while linking is on', () => {
  const slots = {dark: 'Tokyo Night', light: 'Tokyo Night Day'}
  expect(T.select(slots, 'Catppuccin Mocha', 'dark', BUILTIN, true)).toEqual({
    dark: 'Catppuccin Mocha',
    light: 'Catppuccin Latte',
  })
  expect(T.select(slots, 'Catppuccin Latte', 'light', BUILTIN, true)).toEqual({
    dark: 'Catppuccin Mocha',
    light: 'Catppuccin Latte',
  })
  expect(T.select(slots, 'Catppuccin Mocha', 'dark', BUILTIN, false)).toEqual({
    dark: 'Catppuccin Mocha',
    light: 'Tokyo Night Day',
  })
  // No sibling: the other slot keeps what it had.
  expect(T.select(slots, 'Dracula', 'dark', BUILTIN, true)).toEqual({dark: 'Dracula', light: 'Tokyo Night Day'})
  expect(T.select(slots, 'GitHub Light', 'light', BUILTIN, true)).toEqual({
    dark: 'Tokyo Night',
    light: 'GitHub Light',
  })
})

test('a starter pair sets both slots at once', () => {
  expect(T.choose({name: 'Catppuccin', dark: 'Catppuccin Mocha', light: 'Catppuccin Latte'})).toEqual({
    dark: 'Catppuccin Mocha',
    light: 'Catppuccin Latte',
  })
})

test('only the pairs whose both halves are listed are offered', () => {
  const pairs = T.pairsAvailable(BUILTIN)
  expect(pairs.map((p) => p.name)).toEqual(['Tokyo Night', 'Catppuccin'])
  expect(pairs[0]).toEqual({name: 'Tokyo Night', dark: 'Tokyo Night', light: 'Tokyo Night Day'})
  expect(pairs[1]).toEqual({name: 'Catppuccin', dark: 'Catppuccin Mocha', light: 'Catppuccin Latte'})
  const withRose = T.pairsAvailable([...BUILTIN, 'Rose Pine', 'Rose Pine Dawn'])
  expect(withRose.map((p) => p.name)).toEqual(['Tokyo Night', 'Catppuccin', 'Rosé Pine'])
  expect(withRose[2]).toEqual({name: 'Rosé Pine', dark: 'Rose Pine', light: 'Rose Pine Dawn'})
  expect(T.pairsAvailable([])).toEqual([])
})

test('parseGhostty reads a Ghostty theme and keeps the defaults for junk', () => {
  const text = [
    '# a comment',
    '',
    'background = #101010',
    'foreground = #eeeeee',
    'palette = 0=#111111',
    'palette = 8 = #abc',
    'palette = 16=#ff0000',
    'palette = x=#ff0000',
    'selection-background = #222222',
  ].join('\n')
  const t = T.parseGhostty('Mine', text)
  expect(t.background).toBe('#101010')
  expect(t.foreground).toBe('#eeeeee')
  expect(t.cursor).toBe('#eeeeee')
  expect(t.selection).toBe('#222222')
  expect(t.palette).toHaveLength(16)
  expect(t.palette[0]).toBe('#111111')
  expect(t.palette[8]).toBe('#aabbcc')
  expect(t.palette[16]).toBeUndefined()
  expect(t.palette[9]).toBe('#f7768e')
})

test('parseGhostty needs a background line and never takes markup as a colour', () => {
  expect(T.parseGhostty('None', 'foreground = #ffffff\n')).toBe(null)
  expect(T.parseGhostty('Junk', '\u0000\u0001 not a theme')).toBe(null)
  expect(T.parseGhostty('Empty', '')).toBe(null)
  const bad = T.parseGhostty('Bad', 'background = red;}</style><img src=x>')
  expect(bad.background).toBe('#1a1b26')
  expect(T.parseGhostty('Short', 'background = #abc').background).toBe('#aabbcc')
  expect(T.parseGhostty('Upper', 'background = #AABBCC').background).toBe('#aabbcc')
  expect(T.parseGhostty('Crlf', 'background = #101010\r\nforeground = #eeeeee\r\n').foreground).toBe('#eeeeee')
})

test('isDarkBg is the Mac luminance rule', () => {
  expect(T.isDarkBg('#1a1b26')).toBe(true)
  expect(T.isDarkBg('#e1e2e7')).toBe(false)
  expect(T.isDarkBg('#282a36')).toBe(true)
  expect(T.isDarkBg('#ffffff')).toBe(false)
})

test('importArgs names the theme safely and sends twenty colours', () => {
  const t = T.parseGhostty('x', 'background = #101010\nforeground = #eeeeee')
  const [name, colors] = T.importArgs('My Theme.conf', t)
  expect(name).toBe('My Theme')
  const tokens = colors.split(' ')
  expect(tokens).toHaveLength(20)
  expect(tokens[0]).toBe('#101010')
  expect(tokens[1]).toBe('#eeeeee')
  expect(tokens[2]).toBe('#eeeeee')
  expect(colors).toMatch(/^#[0-9A-Fa-f]{6}( #[0-9A-Fa-f]{6}){19}$/)

  const [safe] = T.importArgs('a/b?.x', t)
  expect(safe).toBe('a-b-')
  expect(safe).toMatch(/^[A-Za-z0-9][A-Za-z0-9 ._+()-]{0,63}$/)
  expect(T.importName('.hidden')).toBe('hidden')
  expect(T.importName('..')).toBe('Theme')
  expect(T.importName('foo..bar.conf')).toBe('foo.bar')
  expect(T.importName('a ... b.conf')).toBe('a . b')
  expect(T.importName('Foo...theme')).toBe('Foo.theme')
  expect(T.importName(`${'n'.repeat(80)}.conf`)).toHaveLength(64)
  expect(T.importArgs('x.conf', null)).toBe(null)
})

test('migrate fills the slot the one old theme suits', () => {
  const tuples = {
    Dracula: ['#282a36', '#f8f8f2', ''],
    'GitHub Light': ['#ffffff', '#1f2328', ''],
    Auto: ['#1a1b26', '#c0caf5', ''],
  }
  expect(T.migrate({}, tuples)).toEqual({dark: 'Tokyo Night', light: 'Tokyo Night Day'})
  expect(T.migrate({legacy: 'Auto'}, tuples)).toEqual({dark: 'Tokyo Night', light: 'Tokyo Night Day'})
  expect(T.migrate({legacy: 'nope'}, tuples)).toEqual({dark: 'Tokyo Night', light: 'Tokyo Night Day'})
  expect(T.migrate({legacy: 'Dracula'}, tuples)).toEqual({dark: 'Dracula', light: 'Tokyo Night Day'})
  expect(T.migrate({legacy: 'GitHub Light'}, tuples)).toEqual({dark: 'Tokyo Night', light: 'GitHub Light'})
  expect(T.migrate({legacy: 'Dracula', dark: 'Catppuccin Mocha'}, tuples)).toEqual({
    dark: 'Catppuccin Mocha',
    light: 'Tokyo Night Day',
  })
  expect(T.migrate({legacy: 'GitHub Light', light: 'Catppuccin Latte'}, tuples)).toEqual({
    dark: 'Tokyo Night',
    light: 'Catppuccin Latte',
  })
})

test('toTuple is the shape web/term.js reads', () => {
  const t = T.parseGhostty('x', 'background = #101010\nforeground = #eeeeee\npalette = 1=#111111')
  const [bg, fg, palette] = T.toTuple(t)
  expect(bg).toBe('#101010')
  expect(fg).toBe('#eeeeee')
  expect(palette.split(' ')).toHaveLength(16)
  expect(T.toTuple({})).toEqual(['', '', ''])
})
