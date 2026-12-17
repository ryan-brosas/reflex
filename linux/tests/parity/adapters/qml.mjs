import {createHash} from 'node:crypto'
import {SCALE} from '../lib/schema.mjs'
import {color} from './dom.mjs'

export const RULES = {
  askbar: {
    iconTypes: ['Image', 'Shape', 'Canvas', 'AnimatedImage', 'Bead'],
    boxTypes: /^(BorderSurface|Rectangle|Rect|PanelSeparator|Frame)/,
    topLeftIcons: ['Shape'],
    dotBoxMax: 14,
    cardMinWidth: 100,
    cardWidthSlack: 4,
  },
}

RULES.peek = RULES.askbar
RULES.inbox = RULES.askbar
RULES.bar = {...RULES.askbar, cardType: 'BarWidget'}

export const rulesFor = (surface) => {
  const rules = RULES[surface]
  if (!rules) throw new Error('the qml adapter has no rules for surface ' + surface)
  return rules
}

export function findCard(items, size, rules) {
  if (rules.cardType) return items.find((o) => o.vis && o.type === rules.cardType) || null
  return items.find((o) => o.vis && o.w >= rules.cardMinWidth && Math.abs(o.w - size[0]) <= rules.cardWidthSlack) || null
}

export function normalizeQml(rows, {board, state, env, surface, size, shot = 'capture-full.png'}) {
  const rules = rulesFor(surface)
  const items = rows.map((o) => {
    const text = typeof o.text === 'string' && o.text.trim() !== ''
    const c = color(o.color)
    let kind = 'other'
    if (text) kind = 'text'
    else if (rules.iconTypes.includes(o.type)) kind = 'icon'
    else if ((rules.boxTypes.test(o.type) && c && c.a > 0.01) || (o.borderW > 0 && color(o.borderColor))) kind = 'box'
    const item = {
      i: o.i, p: o.p, kind, type: o.type, text: text ? o.text : null, x: o.x, y: o.y, w: o.w, h: o.h,
      textColor: text ? c : null, fill: kind === 'box' ? c : null, radius: o.radius || 0, borderW: o.borderW || 0, borderColor: color(o.borderColor),
      vis: !!(o.visible && o.effOpacity > 0.02 && o.w > 0 && o.h > 0),
    }
    if (Array.isArray(o.painted) && o.painted.every(Number.isFinite)) item.painted = o.painted
    if (o.px !== undefined) item.px = o.px
    if (o.weight !== undefined) item.weight = o.weight
    if (kind === 'icon' && rules.topLeftIcons.includes(o.type)) item.anchor = 'topleft'
    return item
  })
  const card = findCard(items, size, rules)
  if (!card) throw new Error('no live item as wide as the Paper node (' + size[0] + ' px)')
  const fp = createHash('sha256').update(JSON.stringify(env)).digest('hex').slice(0, 12)
  return {schema: 1, board, state, scale: SCALE, origin: [card.x, card.y], shot, env: {...env, fp}, rules: {dotBoxMax: rules.dotBoxMax}, items}
}
