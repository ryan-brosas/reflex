// action-contract-web.mjs: the web half of linux/tests/action-contract.sh.
// Parses each web/*.js with the acorn that ships inside Node (no install step,
// so the CI linux job has it; run with --expose-internals) and prints, per
// call, what name it posts to /api/action:
//   post<TAB>NAME<TAB>FILE:LINE     a name the call posts
//   bad<TAB>FILE:LINE<TAB>WHY       a call, or a use of runAction, it cannot read
// Reads calls of runAction / runHooksAction (also as a method, or with ?.) and
// posts to '/api/action' whose second argument holds an action key. A name is
// a string literal, a template without holes, a ternary of names, or a const
// holding one, found by lexical scope (enclosing blocks and functions,
// innermost first). A bare 'action' is the wrapper's own argument only when the
// call is directly in the body of runHooksAction or queueAction. Any other use
// of the name runAction (an alias, a argument, a property read) is unreadable.
// A wrapper that rewrites a name (action === 'hooksReinstall' ? 'hooksInstall'
// : action) is read from its own code, so the caller's name maps to what is
// really posted, and that is what is compared to the allowlist.
// Exit 0 done (bad lines are for the caller), 2 the parser or a file is unusable.
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'

let acorn
try {
  acorn = createRequire(import.meta.url)('internal/deps/acorn/acorn/dist/acorn')
} catch {
  console.error(
    'action-contract-web: no JavaScript parser: node ' + process.version + ' has no bundled acorn, or was started without --expose-internals'
  )
  process.exit(2)
}

const CALLS = new Set(['runAction', 'runHooksAction'])
const WRAPPERS = {runHooksAction: 'action', queueAction: 'action'}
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

const rewrites = new Map()

// The names an expression can hold, by scope. pass: the wrapper whose own
// action argument it is. useFn: the function the use sits in, directly.
function names(e, scope, useFn, depth = 0) {
  if (depth > 8) throw bad('a chain of consts too long to read')
  const out = {names: new Set(), pass: null}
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
      const t = e.test
      if (b.pass && !a.pass && !b.names.size && t.type === 'BinaryExpression' && (t.operator === '===' || t.operator === '==')) {
        const id = t.left.type === 'Identifier' ? t.left : t.right
        const lit = id === t.left ? t.right : t.left
        if (lit.type === 'Literal' && typeof lit.value === 'string' && id.type === 'Identifier') {
          let p = null
          try {
            p = names(id, scope, useFn, depth + 1).pass
          } catch {}
          if (p === b.pass) {
            if (!rewrites.has(p)) rewrites.set(p, new Map())
            rewrites.get(p).set(lit.value, [...a.names])
          }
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
      case 'Property':
        return key === 'key' && !p.computed && !p.shorthand
      case 'MethodDefinition':
      case 'PropertyDefinition':
        return key === 'key' && !p.computed
      case 'MemberExpression': {
        const g = stack[stack.length - 2]
        return key === 'property' && !p.computed && g && g.type === 'CallExpression' && g.callee === p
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
        if (!s.node.arguments.length || s.node.arguments[0].type === 'SpreadElement') throw bad('a call with no readable first argument')
        expr = s.node.arguments[0]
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
  for (const {s, r} of pending) {
    const map = s.kind === 'call' ? rewrites.get(s.callee) : null
    for (const n of r.names) {
      for (const m of map && map.has(n) ? map.get(n) : [n]) posted.push(['post', m, at(s.node)].join('\t'))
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
