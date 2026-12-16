// action-contract-web.mjs: the web half of linux/tests/action-contract.sh.
// Parses each web/*.js with the acorn that ships inside Node (no install step,
// so the CI linux job has it; run with --expose-internals) and prints, per
// call, what name it posts to /api/action:
//   post<TAB>NAME<TAB>FILE:LINE     a name the call posts
//   bad<TAB>FILE:LINE<TAB>WHY       a call or a use it cannot read
// The wrappers are runAction, runHooksAction and queueAction. It reads every
// call of them (also as a method, with ?., or by a string or hole-free
// template key; queueAction's action is its second argument) and every call
// whose argument starts with '/api/action' and whose object argument holds an
// 'action' key. A name is a string literal, a template without holes, a
// ternary of names, or a const holding one, found by lexical scope (enclosing
// blocks and functions, innermost first). A bare 'action' is the wrapper's own
// argument only directly in that wrapper's body. Any use of a wrapper's name
// other than a call or a definition (an alias, an argument, a destructure) is
// unreadable, except the queueAction shorthand in settings-panes.js's export
// object (const api = {...}) and a typeof check of .queueAction.
// Each place a wrapper's own action reaches a post is a pass site: 'raw' (the
// action as it is) or a rename of literal L to names X (action === L ? X :
// action). A caller's name n posts the union over that wrapper's sites: n for
// a raw site, and for a rename site X when n is L, else n. A nested or other
// ternary keeps its inner sites, so the outer literal stays raw. The sites
// belong to one scanned file: a caller in another file posts n as it is.
// Exit 0 done (bad lines are for the caller), 2 the parser or a file is unusable.
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {basename} from 'node:path'

let acorn
try {
  acorn = createRequire(import.meta.url)('internal/deps/acorn/acorn/dist/acorn')
} catch {
  console.error(
    'action-contract-web: no JavaScript parser: node ' + process.version + ' has no bundled acorn, or was started without --expose-internals'
  )
  process.exit(2)
}

const CALLS = new Set(['runAction', 'runHooksAction', 'queueAction'])
const ACTION_ARG = {queueAction: 1}
const EXPOSED = new Set(['queueAction'])
const WRAPPERS = {runAction: 'action', runHooksAction: 'action', queueAction: 'action'}
const API = /\/api\/action/
const API_START = /^\/api\/action(?:$|[?#])/

class Unreadable extends Error {}
const bad = (m) => new Unreadable(m)

class Scope {
  constructor(parent, isFn) {
    this.parent = parent
    this.isFn = isFn
    this.vars = new Map()
  }
  declare(name, d) {
    if (!this.vars.has(name)) this.vars.set(name, [])
    this.vars.get(name).push({...d, scope: this})
  }
  fnScope() {
    let s = this
    while (!s.isFn) s = s.parent
    return s
  }
}

function lookup(name, scope) {
  for (let s = scope; s; s = s.parent) if (s.vars.has(name)) return s.vars.get(name)
  return null
}

function patternNames(p, out = []) {
  if (!p) return out
  switch (p.type) {
    case 'Identifier': out.push(p.name); break
    case 'ObjectPattern': for (const q of p.properties) patternNames(q.type === 'Property' ? q.value : q.argument, out); break
    case 'ArrayPattern': for (const q of p.elements) patternNames(q, out); break
    case 'AssignmentPattern': patternNames(p.left, out); break
    case 'RestElement': patternNames(p.argument, out); break
  }
  return out
}

const isFunction = (n) => n && /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(n.type)

function parse(src) {
  const o = {ecmaVersion: 'latest', locations: true, allowReturnOutsideFunction: true, allowHashBang: true}
  try {
    return acorn.parse(src, {...o, sourceType: 'script'})
  } catch {
    return acorn.parse(src, {...o, sourceType: 'module'})
  }
}

// The leftmost string of a '+' chain, or a template's first chunk.
function leftString(n) {
  while (n && n.type === 'BinaryExpression' && n.operator === '+') n = n.left
  if (!n) return null
  if (n.type === 'Literal' && typeof n.value === 'string') return {node: n, text: n.value}
  if (n.type === 'TemplateLiteral') return {node: n.quasis[0], text: n.quasis[0].value.cooked || ''}
  return null
}

// The names an expression can hold, by scope. pass: the wrapper whose own
// action argument it is. sites: how that argument reaches the post, each
// 'raw' (as it is) or {lit, to} (action === lit ? to : action). useFn: the
// function the use sits in, directly.
function names(e, scope, useFn, depth = 0) {
  if (depth > 8) throw bad('a chain of consts too long to read')
  const out = {names: new Set(), pass: null, sites: []}
  switch (e.type) {
    case 'Literal':
      if (typeof e.value !== 'string') throw bad('not a string literal')
      out.names.add(e.value)
      return out
    case 'TemplateLiteral':
      if (e.expressions.length) throw bad('a template with a hole')
      out.names.add(e.quasis[0].value.cooked)
      return out
    case 'ConditionalExpression': {
      const a = names(e.consequent, scope, useFn, depth + 1)
      const b = names(e.alternate, scope, useFn, depth + 1)
      for (const x of [...a.names, ...b.names]) out.names.add(x)
      out.pass = a.pass || b.pass
      out.sites = [...a.sites, ...b.sites]
      const t = e.test
      const bare = (r) => r.sites.length === 1 && r.sites[0] === 'raw'
      if (b.pass && !a.pass && !b.names.size && bare(b) && t.type === 'BinaryExpression' && (t.operator === '===' || t.operator === '==')) {
        const id = t.left.type === 'Identifier' ? t.left : t.right
        const lit = id === t.left ? t.right : t.left
        if (lit.type === 'Literal' && typeof lit.value === 'string' && id.type === 'Identifier') {
          let p = null
          try {
            p = names(id, scope, useFn, depth + 1)
          } catch (err) {
            if (!(err instanceof Unreadable)) throw err
          }
          if (p && p.pass === b.pass && bare(p)) out.sites = [{lit: lit.value, to: [...a.names]}]
        }
      }
      return out
    }
    case 'Identifier': {
      const ds = lookup(e.name, scope)
      if (!ds) throw bad("'" + e.name + "' is not declared in an enclosing scope")
      if (ds.length !== 1) throw bad("'" + e.name + "' is declared more than once")
      const d = ds[0]
      if (d.kind === 'const' && d.init) return names(d.init, d.scope, useFn, depth + 1)
      if (d.kind === 'param' && d.fn.id && WRAPPERS[d.fn.id.name] === e.name) {
        if (d.fn !== useFn) throw bad("'" + e.name + "' is " + d.fn.id.name + "'s own argument, used outside its own body (in a nested function)")
        out.pass = d.fn.id.name
        out.sites = ['raw']
        return out
      }
      throw bad("'" + e.name + "' is a " + d.kind + ', not a const holding a name')
    }
  }
  throw bad('a ' + e.type + ' is not a name')
}

function scan(file) {
  const ast = parse(readFileSync(file, 'utf8'))
  const sites = []
  const consumed = new Set()
  const fails = []
  const at = (n) => file + ':' + n.loc.start.line
  const fail = (n, why) => fails.push(['bad', at(n), why].join('\t'))

  function visit(node, stack, scope, fn) {
    const parent = stack[stack.length - 1]
    const key = node.__key
    let inner = scope
    let innerFn = fn
    switch (node.type) {
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression': {
        if (node.type === 'FunctionDeclaration' && node.id) scope.declare(node.id.name, {kind: 'function', fn})
        inner = new Scope(scope, true)
        innerFn = node
        if (node.type === 'FunctionExpression' && node.id) inner.declare(node.id.name, {kind: 'function', fn: node})
        for (const p of node.params) for (const nm of patternNames(p)) inner.declare(nm, {kind: 'param', fn: node})
        break
      }
      case 'ClassDeclaration':
        if (node.id) scope.declare(node.id.name, {kind: 'class', fn})
        break
      case 'VariableDeclaration':
        for (const d of node.declarations) {
          const target = node.kind === 'var' ? scope.fnScope() : scope
          if (d.id.type === 'Identifier') target.declare(d.id.name, {kind: node.kind, init: d.init, fn})
          else for (const nm of patternNames(d.id)) target.declare(nm, {kind: 'pattern', fn})
        }
        break
      case 'BlockStatement':
        if (!isFunction(parent) || key !== 'body') inner = new Scope(scope, false)
        break
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
      case 'SwitchStatement':
      case 'StaticBlock':
        inner = new Scope(scope, false)
        break
      case 'CatchClause':
        inner = new Scope(scope, false)
        if (node.param) for (const nm of patternNames(node.param)) inner.declare(nm, {kind: 'param', fn})
        break
      case 'CallExpression': {
        const c = node.callee
        let callee = null
        if (c.type === 'Identifier' && CALLS.has(c.name)) callee = c.name
        else if (c.type === 'MemberExpression' && !c.computed && CALLS.has(c.property.name)) callee = c.property.name
        else if (c.type === 'MemberExpression' && c.computed && c.property.type === 'Literal' && CALLS.has(c.property.value)) callee = c.property.value
        else if (c.type === 'MemberExpression' && c.computed && c.property.type === 'TemplateLiteral' && !c.property.expressions.length && CALLS.has(c.property.quasis[0].value.cooked)) callee = c.property.quasis[0].value.cooked
        if (callee) sites.push({kind: 'call', callee, node, scope, fn})
        const i = node.arguments.findIndex((a) => {
          const s = leftString(a)
          return s && API_START.test(s.text)
        })
        if (i >= 0) {
          consumed.add(leftString(node.arguments[i]).node)
          sites.push({kind: 'post', node, scope, fn, index: i})
        }
        break
      }
      case 'Literal':
        if (typeof node.value === 'string' && API.test(node.value) && !consumed.has(node)) fail(node, "'/api/action' is used other than as a call's first argument")
        break
      case 'TemplateElement':
        if (API.test(node.value.cooked || '') && !consumed.has(node)) fail(node, "'/api/action' is used other than as a call's first argument")
        break
      case 'Identifier':
        if (CALLS.has(node.name) && !okUse(node, stack)) fail(node, node.name + ' is used other than as a direct call or its own definition')
        break
    }
    stack.push(node)
    for (const k of Object.keys(node)) {
      if (k === 'loc' || k === 'type' || k === 'start' || k === 'end' || k === '__key') continue
      const v = node[k]
      if (Array.isArray(v)) {
        for (const c of v) if (c && typeof c.type === 'string') { c.__key = k; visit(c, stack, inner, innerFn) }
      } else if (v && typeof v.type === 'string') {
        v.__key = k
        visit(v, stack, inner, innerFn)
      }
    }
    stack.pop()
  }

  // The one object that hands queueAction out: settings-panes.js's const api.
  function isExport(stack) {
    const [d, v, o] = stack.slice(-4, -1)
    return basename(file) === 'settings-panes.js' && d && o && o.type === 'ObjectExpression' &&
      v.type === 'VariableDeclarator' && v.init === o && v.id.type === 'Identifier' && v.id.name === 'api' &&
      d.type === 'VariableDeclaration' && d.kind === 'const'
  }

  function okUse(node, stack) {
    const p = stack[stack.length - 1]
    const key = node.__key
    switch (p.type) {
      case 'FunctionDeclaration':
      case 'FunctionExpression':
        return key === 'id'
      case 'VariableDeclarator':
        return key === 'id' && p.init && /^(FunctionExpression|ArrowFunctionExpression)$/.test(p.init.type)
      case 'CallExpression':
        return key === 'callee'
      case 'Property': {
        const g = stack[stack.length - 2]
        if (g && g.type === 'ObjectPattern') return false
        if (p.shorthand && EXPOSED.has(node.name) && isExport(stack)) return true
        return key === 'key' && !p.computed && !p.shorthand
      }
      case 'MethodDefinition':
      case 'PropertyDefinition':
        return key === 'key' && !p.computed
      case 'MemberExpression': {
        const g = stack[stack.length - 2]
        if (key !== 'property' || p.computed || !g) return false
        if (g.type === 'CallExpression' && g.callee === p) return true
        return EXPOSED.has(node.name) && g.type === 'UnaryExpression' && g.operator === 'typeof'
      }
    }
    return false
  }

  const root = new Scope(null, true)
  visit(ast, [], root, null)

  const posted = []
  const pending = []
  for (const s of sites) {
    try {
      let expr
      if (s.kind === 'call') {
        const ix = ACTION_ARG[s.callee] || 0
        if (s.node.arguments.length <= ix || s.node.arguments.slice(0, ix + 1).some((a) => a.type === 'SpreadElement')) throw bad('a call with no readable action argument')
        expr = s.node.arguments[ix]
      } else {
        const rest = s.node.arguments.filter((_, j) => j !== s.index)
        if (!rest.length) continue
        const obj = rest.find((a) => a.type === 'ObjectExpression')
        if (!obj) throw bad("posts /api/action with no object literal holding 'action'")
        if (obj.properties.some((p) => p.type !== 'Property' || p.computed)) throw bad('a post whose body has a spread or a computed key')
        const prop = obj.properties.find((p) => (p.key.type === 'Identifier' ? p.key.name : p.key.value) === 'action')
        if (!prop) throw bad("a post with no 'action' key")
        expr = prop.value
      }
      const r = names(expr, s.scope, s.fn)
      pending.push({s, r})
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e
      fail(s.node, 'unreadable action name: ' + e.message)
    }
  }
  const passSites = new Map()
  for (const {r} of pending) {
    if (!r.pass) continue
    if (!passSites.has(r.pass)) passSites.set(r.pass, [])
    passSites.get(r.pass).push(...r.sites)
  }
  for (const {s, r} of pending) {
    const ps = s.kind === 'call' ? passSites.get(s.callee) : null
    for (const n of r.names) {
      const to = new Set()
      if (!ps) to.add(n)
      else for (const p of ps) for (const m of p === 'raw' || p.lit !== n ? [n] : p.to) to.add(m)
      for (const m of to) posted.push(['post', m, at(s.node)].join('\t'))
    }
  }
  return [...posted, ...fails]
}

const files = process.argv.slice(2)
if (!files.length) {
  console.error('action-contract-web: no files given')
  process.exit(2)
}
for (const f of files) {
  try {
    for (const line of scan(f)) console.log(line)
  } catch (e) {
    console.error('action-contract-web: cannot read ' + f + ': ' + e.message)
    process.exit(2)
  }
}
