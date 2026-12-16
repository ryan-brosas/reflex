// action-contract-web.mjs: the web half of linux/tests/action-contract.sh.
// Parses each web/*.js with the acorn that ships inside Node (no install
// step, so the CI linux job has it; run with --expose-internals) and prints,
// per call, what name it posts to /api/action:
//   post<TAB>NAME<TAB>FILE:LINE     a name the call posts
//   bad<TAB>FILE:LINE<TAB>WHY       a call or a use it cannot read
// The rule: when the value that reaches /api/action could differ from what
// this reads at the call, the call is unreadable. It trusts what runs after
// the call: the function given '/api/action' (queueAction's ask, app.js's
// api) and every function it hands the body to must send the body as it is,
// toJSON included. A rename written as an if, a switch or a ternary around
// two calls fails on purpose; only the ternary forms below are read.
// The wrappers are runAction, runHooksAction and queueAction. It reads every
// call of them (also as a method, with ?., or by a string or hole-free
// template key; queueAction's action is its second argument) and every call
// whose argument starts with '/api/action'. That call's other argument must
// be one object literal with one 'action' key and no spread or computed key.
// A name is a string literal, a template without holes, a ternary of names,
// or a const holding one, found by lexical scope (enclosing blocks and
// functions, innermost first). A bare 'action' is the wrapper's own argument
// only directly in that wrapper's body, and only when it is a plain parameter
// (no default, rest or pattern) where callers pass it. A catch parameter is
// never one. Inside a wrapper, any write to its action (=, +=, ++, a
// destructure, a for-in or for-of target, also from a nested function) and
// any 'arguments', 'eval' or 'with' is unreadable.
// Any use of a wrapper's name other than a call or a definition (an alias,
// an argument, a destructure) is unreadable, except the queueAction shorthand
// in the export object of settings-panes.js (const api = {...} at the top of
// the IIFE that is the file's one statement) and a typeof of .queueAction.
// Each place a wrapper's own action reaches a post is a pass site: 'raw' (the
// action as it is) or a rename of L to names X: action === L ? X : action, or
// action !== L ? action : X, with == or != too and L on either side, where L
// is a literal or a const holding one name. A caller's name n posts the union
// over that wrapper's sites: n for a raw site, and for a rename site X when n
// is L, else n. A nested or other ternary keeps its inner sites, so the
// outer literal stays raw. The sites belong to one scanned file: a caller in
// another file posts n as it is.
// Exit 0 done (bad lines are for the caller), 2 the parser or a file is
// unusable.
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
const ALIASING = new Set(['arguments', 'eval'])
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

// The wrapper a function is, by its name, or null.
const wrapperOf = (fn) => (isFunction(fn) && fn.id && Object.hasOwn(WRAPPERS, fn.id.name) ? fn.id.name : null)

// d declares the wrapper's own action: a plain parameter named for it, at the
// place its callers pass the action.
function isWrapperParam(d, name) {
  const w = d.kind === 'param' && wrapperOf(d.fn)
  if (!w || WRAPPERS[w] !== name) return false
  const p = d.fn.params[ACTION_ARG[w] || 0]
  return !!p && p.type === 'Identifier' && p.name === name
}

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

// A key's text when it is a string or a hole-free template, else null.
function keyText(n) {
  if (n.type === 'Literal' && typeof n.value === 'string') return n.value
  if (n.type === 'TemplateLiteral' && !n.expressions.length) return n.quasis[0].value.cooked
  return null
}

// The names an expression can hold, by scope. pass: the wrapper whose own
// action argument it is. sites: how that argument reaches the post, each
// 'raw' (as it is) or {lit, to} (a rename of lit to the names to). useFn:
// the function the use sits in, directly.
function names(e, scope, useFn, depth = 0) {
  if (depth > 8) throw bad('a chain of consts too long to read')
  switch (e.type) {
    case 'Literal':
      if (typeof e.value !== 'string') throw bad('not a string literal')
      return {names: new Set([e.value]), pass: null, sites: []}
    case 'TemplateLiteral':
      if (e.expressions.length) throw bad('a template with a hole')
      return {names: new Set([e.quasis[0].value.cooked]), pass: null, sites: []}
    case 'ConditionalExpression':
      return ternary(e, scope, useFn, depth)
    case 'Identifier':
      return identifier(e, scope, useFn, depth)
  }
  throw bad('a ' + e.type + ' is not a name')
}

function ternary(e, scope, useFn, depth) {
  const a = names(e.consequent, scope, useFn, depth + 1)
  const b = names(e.alternate, scope, useFn, depth + 1)
  const rename = renameSite(e.test, a, b, scope, useFn, depth + 1)
  return {
    names: new Set([...a.names, ...b.names]),
    pass: a.pass || b.pass,
    sites: rename ? [rename] : [...a.sites, ...b.sites],
  }
}

function identifier(e, scope, useFn, depth) {
  const ds = lookup(e.name, scope)
  if (!ds) throw bad("'" + e.name + "' is not declared in an enclosing scope")
  if (ds.length !== 1) throw bad("'" + e.name + "' is declared more than once")
  const d = ds[0]
  if (d.kind === 'const' && d.init) return names(d.init, d.scope, useFn, depth + 1)
  if (!isWrapperParam(d, e.name)) throw bad("'" + e.name + "' is a " + d.kind + ', not a const holding a name')
  const w = wrapperOf(d.fn)
  if (d.fn !== useFn) throw bad("'" + e.name + "' is " + w + "'s own argument, used outside its own body (in a nested function)")
  return {names: new Set(), pass: w, sites: ['raw']}
}

// The wrapper's own action, alone: no other name and no rename.
const bare = (r) => !!r && !!r.pass && !r.names.size && r.sites.length === 1 && r.sites[0] === 'raw'

// A ternary that renames one name and passes every other through as it is:
// action === L ? X : action, or action !== L ? action : X (== and != too, L on
// either side). L is a literal or a const holding one name. Else null.
function renameSite(t, a, b, scope, useFn, depth) {
  if (t.type !== 'BinaryExpression') return null
  const same = t.operator === '===' || t.operator === '=='
  if (!same && t.operator !== '!==' && t.operator !== '!=') return null
  const [to, raw] = same ? [a, b] : [b, a]
  if (to.pass || !bare(raw)) return null
  for (const [x, y] of [[t.left, t.right], [t.right, t.left]]) {
    const p = readOrNull(x, scope, useFn, depth)
    const l = readOrNull(y, scope, useFn, depth)
    if (bare(p) && p.pass === raw.pass && l && !l.pass && l.names.size === 1) return {lit: [...l.names][0], to: [...to.names]}
  }
  return null
}

// names(), or null when the expression is unreadable. Any other error stops
// the scan.
function readOrNull(e, scope, useFn, depth) {
  try {
    return names(e, scope, useFn, depth)
  } catch (err) {
    if (!(err instanceof Unreadable)) throw err
    return null
  }
}

// The scope a node opens for its children, after it declares its own names.
function enter(node, parent, scope, fn) {
  switch (node.type) {
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression': {
      if (node.type === 'FunctionDeclaration' && node.id) scope.declare(node.id.name, {kind: 'function', fn})
      const inner = new Scope(scope, true)
      if (node.type === 'FunctionExpression' && node.id) inner.declare(node.id.name, {kind: 'function', fn: node})
      for (const p of node.params) for (const nm of patternNames(p)) inner.declare(nm, {kind: 'param', fn: node})
      return {scope: inner, fn: node}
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
      if (!isFunction(parent) || node.__key !== 'body') return {scope: new Scope(scope, false), fn}
      break
    case 'ForStatement':
    case 'ForInStatement':
    case 'ForOfStatement':
    case 'SwitchStatement':
    case 'StaticBlock':
      return {scope: new Scope(scope, false), fn}
    case 'CatchClause': {
      const inner = new Scope(scope, false)
      if (node.param) for (const nm of patternNames(node.param)) inner.declare(nm, {kind: 'catch', fn})
      return {scope: inner, fn}
    }
  }
  return {scope, fn}
}

// The names a node writes: assignment and update targets, and a for-in or
// for-of target that declares nothing.
function writtenNames(node) {
  switch (node.type) {
    case 'AssignmentExpression':
      return patternNames(node.left)
    case 'UpdateExpression':
      return patternNames(node.argument)
    case 'ForInStatement':
    case 'ForOfStatement':
      return node.left.type === 'VariableDeclaration' ? [] : patternNames(node.left)
  }
  return []
}

// The wrapper a call calls, by any name form it reads, or null.
function calleeName(c) {
  let k = null
  if (c.type === 'Identifier') k = c.name
  else if (c.type === 'MemberExpression') k = c.computed ? keyText(c.property) : c.property.name
  return CALLS.has(k) ? k : null
}

// The expression a site posts as its action.
function siteAction(s) {
  if (s.kind === 'post') return postAction(s.node.arguments.filter((_, j) => j !== s.index))
  const ix = ACTION_ARG[s.callee] || 0
  const args = s.node.arguments
  if (args.length <= ix || args.slice(0, ix + 1).some((a) => a.type === 'SpreadElement')) throw bad('a call with no readable action argument')
  return args[ix]
}

// The action a post's body sends, or null for a call with no body (a poll).
// The body is one object literal with one 'action' key: a spread, a computed
// key or a second 'action' key could change what is sent.
function postAction(rest) {
  if (!rest.length) return null
  if (rest.length !== 1 || rest[0].type !== 'ObjectExpression') throw bad('posts /api/action with a body other than one object literal')
  const props = rest[0].properties
  if (props.some((p) => p.type !== 'Property' || p.computed)) throw bad('a post whose body has a spread or a computed key')
  const keyed = props.filter((p) => (p.key.type === 'Identifier' ? p.key.name : p.key.value) === 'action')
  if (!keyed.length) throw bad("a post with no 'action' key")
  if (keyed.length > 1) throw bad("a post whose body has more than one 'action' key")
  return keyed[0].value
}

// The name each call posts: its own names, mapped through the pass sites of
// the wrapper it calls.
function postedNames(pending) {
  const passSites = new Map()
  for (const {r} of pending) {
    if (!r.pass) continue
    if (!passSites.has(r.pass)) passSites.set(r.pass, [])
    passSites.get(r.pass).push(...r.sites)
  }
  const out = []
  for (const {s, r} of pending) {
    const ps = s.kind === 'call' ? passSites.get(s.callee) : null
    for (const n of r.names) {
      const to = new Set()
      if (!ps) to.add(n)
      else for (const p of ps) for (const m of p === 'raw' || p.lit !== n ? [n] : p.to) to.add(m)
      for (const m of to) out.push({s, name: m})
    }
  }
  return out
}

function scan(file) {
  const ast = parse(readFileSync(file, 'utf8'))
  const sites = []
  const writes = []
  const consumed = new Set()
  const fails = []
  const at = (n) => file + ':' + n.loc.start.line
  const fail = (n, why) => fails.push(['bad', at(n), why].join('\t'))

  function visit(node, stack, scope, fn) {
    const inner = enter(node, stack[stack.length - 1], scope, fn)
    note(node, stack, scope, fn)
    stack.push(node)
    for (const k of Object.keys(node)) {
      if (k === 'loc' || k === 'type' || k === 'start' || k === 'end' || k === '__key') continue
      const v = node[k]
      for (const c of Array.isArray(v) ? v : [v]) {
        if (!c || typeof c.type !== 'string') continue
        c.__key = k
        visit(c, stack, inner.scope, inner.fn)
      }
    }
    stack.pop()
  }

  // What a node adds to the scan: a site, a write, or a use that fails.
  function note(node, stack, scope, fn) {
    for (const name of writtenNames(node)) writes.push({node, name, scope})
    switch (node.type) {
      case 'CallExpression':
        noteCall(node, scope, fn)
        break
      case 'Literal':
        if (typeof node.value === 'string' && API.test(node.value) && !consumed.has(node)) fail(node, "'/api/action' is used other than as a call's first argument")
        break
      case 'TemplateElement':
        if (API.test(node.value.cooked || '') && !consumed.has(node)) fail(node, "'/api/action' is used other than as a call's first argument")
        break
      case 'WithStatement':
        aliasing(node, stack, "'with'")
        break
      case 'Identifier':
        if (CALLS.has(node.name) && !okUse(node, stack)) fail(node, node.name + ' is used other than as a direct call or its own definition')
        if (ALIASING.has(node.name)) aliasing(node, stack, "'" + node.name + "'")
        break
    }
  }

  // arguments and eval can write a wrapper's action without naming it, and
  // with can read another value under its name.
  function aliasing(node, stack, what) {
    const w = stack.map(wrapperOf).find(Boolean)
    if (w) fail(node, what + ' inside ' + w + ' can change the action it posts')
  }

  function noteCall(node, scope, fn) {
    const callee = calleeName(node.callee)
    if (callee) sites.push({kind: 'call', callee, node, scope, fn})
    const i = node.arguments.findIndex((a) => {
      const s = leftString(a)
      return s && API_START.test(s.text)
    })
    if (i < 0) return
    consumed.add(leftString(node.arguments[i]).node)
    sites.push({kind: 'post', node, scope, fn, index: i})
  }

  // A write to a wrapper's own action, wherever it sits, changes what it
  // posts. Resolved after the walk, so every declaration is in its scope.
  function paramWrites() {
    for (const w of writes) {
      const d = (lookup(w.name, w.scope) || []).find((x) => isWrapperParam(x, w.name))
      if (d) fail(w.node, 'writes ' + wrapperOf(d.fn) + "'s own action argument, so what it posts is not what it was passed")
    }
  }

  // The one object that hands queueAction out: const api = {...} at the top
  // of the IIFE that is settings-panes.js's one statement.
  function isExport(stack) {
    if (basename(file) !== 'settings-panes.js' || stack.length < 9) return false
    const [prog, stmt, call, iife, body, d, v, o] = stack.slice(-9, -1)
    return prog.type === 'Program' && prog.body.filter((x) => x.type !== 'EmptyStatement').length === 1 &&
      stmt.type === 'ExpressionStatement' && stmt.expression === call &&
      call.type === 'CallExpression' && call.callee === iife && !call.arguments.length &&
      /^(FunctionExpression|ArrowFunctionExpression)$/.test(iife.type) && iife.body === body &&
      body.type === 'BlockStatement' && d.type === 'VariableDeclaration' && d.kind === 'const' &&
      d.declarations.length === 1 && d.declarations[0] === v &&
      v.id.type === 'Identifier' && v.id.name === 'api' && v.init === o && o.type === 'ObjectExpression'
  }

  function okUse(node, stack) {
    const p = stack[stack.length - 1]
    const key = node.__key
    switch (p.type) {
      case 'FunctionDeclaration':
      case 'FunctionExpression':
        return key === 'id'
      case 'VariableDeclarator':
        return key === 'id' && !!p.init && /^(FunctionExpression|ArrowFunctionExpression)$/.test(p.init.type)
      case 'CallExpression':
        return key === 'callee'
      case 'Property':
        return okProperty(node, stack)
      case 'MethodDefinition':
      case 'PropertyDefinition':
        return key === 'key' && !p.computed
      case 'MemberExpression':
        return okMember(node, stack)
    }
    return false
  }

  // A key that names a method or a value, or the export's shorthand.
  function okProperty(node, stack) {
    const [g, p] = stack.slice(-2)
    if (g.type === 'ObjectPattern') return false
    if (p.shorthand && EXPOSED.has(node.name) && isExport(stack)) return true
    return node.__key === 'key' && !p.computed && !p.shorthand
  }

  // x.name(...) called at once, or typeof x.queueAction.
  function okMember(node, stack) {
    const [g, p] = stack.slice(-2)
    if (node.__key !== 'property' || p.computed || !g) return false
    if (g.type === 'CallExpression' && g.callee === p) return true
    return EXPOSED.has(node.name) && g.type === 'UnaryExpression' && g.operator === 'typeof'
  }

  visit(ast, [], new Scope(null, true), null)
  paramWrites()

  const pending = []
  for (const s of sites) {
    try {
      const expr = siteAction(s)
      if (expr) pending.push({s, r: names(expr, s.scope, s.fn)})
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e
      fail(s.node, 'unreadable action name: ' + e.message)
    }
  }
  const posted = postedNames(pending).map(({s, name}) => ['post', name, at(s.node)].join('\t'))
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
