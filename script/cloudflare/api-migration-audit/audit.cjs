#!/usr/bin/env node
'use strict';

// Static analysis only: production source files are read as text, never required or executed.
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('./vendor/acorn.cjs');

const REPO = path.resolve(__dirname, '../../..');
const SOURCES = [
  'script/render/server.js',
  'script/render/language-sync.js',
  'script/render/community-posts.js',
  'script/render/community-post-interactions.js',
  'script/render/community-friend-requests.js',
  'script/render/community-push-subscriptions.js',
];
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

class Scope {
  constructor(parent, functionScope = false) {
    this.parent = parent;
    this.functionScope = functionScope || !parent;
    this.bindings = new Map();
  }
  declare(name, value) {
    // Duplicate or ambiguous bindings are deliberately not resolved.
    this.bindings.set(name, this.bindings.has(name) ? null : value);
  }
  lookup(name) {
    for (let s = this; s; s = s.parent) if (s.bindings.has(name)) return s.bindings.get(name);
    return null;
  }
  varScope() {
    let s = this;
    while (!s.functionScope) s = s.parent;
    return s;
  }
}

function patternNames(pattern, out = []) {
  if (!pattern) return out;
  switch (pattern.type) {
    case 'Identifier': out.push(pattern.name); break;
    case 'RestElement': patternNames(pattern.argument, out); break;
    case 'AssignmentPattern': patternNames(pattern.left, out); break;
    case 'ArrayPattern': for (const element of pattern.elements) patternNames(element, out); break;
    case 'ObjectPattern':
      for (const prop of pattern.properties) patternNames(prop.type === 'RestElement' ? prop.argument : prop.value, out);
      break;
  }
  return out;
}

function children(node) {
  const result = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue;
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item.type === 'string') result.push(item);
    } else if (value && typeof value.type === 'string') result.push(value);
  }
  return result;
}

function makeScopes(ast) {
  const scopes = new WeakMap();
  const root = new Scope(null, true);
  function visit(node, incoming) {
    if (node.type === 'FunctionDeclaration' && node.id) incoming.declare(node.id.name, null);
    if (node.type === 'ClassDeclaration' && node.id) incoming.declare(node.id.name, null);
    let scope = incoming;
    if (/^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node.type)) {
      scope = new Scope(incoming, true);
      if (node.type === 'FunctionExpression' && node.id) scope.declare(node.id.name, null);
      for (const param of node.params) for (const name of patternNames(param)) scope.declare(name, null);
    } else if (node.type === 'ClassExpression' || node.type === 'StaticBlock') {
      scope = new Scope(incoming, node.type === 'StaticBlock');
      if (node.type === 'ClassExpression' && node.id) scope.declare(node.id.name, null);
    } else if (node.type === 'BlockStatement' || node.type === 'CatchClause' ||
               node.type === 'SwitchStatement' || node.type === 'ForStatement' ||
               node.type === 'ForInStatement' || node.type === 'ForOfStatement') {
      scope = new Scope(incoming);
      if (node.type === 'CatchClause') for (const name of patternNames(node.param)) scope.declare(name, null);
    }
    scopes.set(node, scope);
    if (node.type === 'VariableDeclaration') {
      const target = node.kind === 'var' ? scope.varScope() : scope;
      for (const decl of node.declarations) {
        for (const name of patternNames(decl.id)) {
          target.declare(name, node.kind === 'const' && decl.id.type === 'Identifier' && decl.init
            ? { init: decl.init, scope, end: decl.end } : null);
        }
      }
    } else if (node.type === 'ImportDeclaration') {
      for (const spec of node.specifiers) scope.declare(spec.local.name, null);
    }
    for (const child of children(node)) visit(child, scope);
  }
  visit(ast, root);
  return scopes;
}

// Only evaluate immutable, locally declared string expressions; never execute JavaScript.
function stringValue(node, scope, before = node?.start, active = new Set()) {
  if (!node) return { ok: false, reason: 'missing expression' };
  if (node.type === 'Literal' && typeof node.value === 'string') return { ok: true, value: node.value };
  if (node.type === 'Identifier') {
    const binding = scope.lookup(node.name);
    if (!binding) return { ok: false, reason: `identifier ${node.name} is not a statically resolvable const` };
    if (binding.end > before) return { ok: false, reason: `const ${node.name} is declared after this expression` };
    if (active.has(binding)) return { ok: false, reason: 'cyclic constant' };
    const next = new Set(active); next.add(binding);
    return stringValue(binding.init, binding.scope, binding.init.start, next);
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = stringValue(node.left, scope, before, active);
    const right = stringValue(node.right, scope, before, active);
    return left.ok && right.ok ? { ok: true, value: left.value + right.value }
      : { ok: false, reason: left.ok ? right.reason : left.reason };
  }
  if (node.type === 'TemplateLiteral') {
    let result = node.quasis[0].value.cooked;
    if (result === null) return { ok: false, reason: 'invalid template escape' };
    for (let i = 0; i < node.expressions.length; i++) {
      const part = stringValue(node.expressions[i], scope, before, active);
      const tail = node.quasis[i + 1].value.cooked;
      if (!part.ok) return part;
      if (tail === null) return { ok: false, reason: 'invalid template escape' };
      result += part.value + tail;
    }
    return { ok: true, value: result };
  }
  return { ok: false, reason: `unsupported ${node.type} expression` };
}

function directApp(node) { return node && node.type === 'Identifier' && node.name === 'app'; }
function methodName(member, scope) {
  if (!member.computed && member.property.type === 'Identifier') return { ok: true, value: member.property.name };
  return stringValue(member.property, scope);
}
function chainedApp(node, scope) {
  if (!node || node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return false;
  const member = node.callee;
  const method = methodName(member, scope);
  return method.ok && METHODS.has(method.value.toUpperCase()) &&
    (directApp(member.object) || chainedApp(member.object, scope));
}

function scanSource(source, filename) {
  let ast;
  try {
    ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true, allowHashBang: true });
  } catch (error) {
    throw new Error(`Cannot parse ${filename}: ${error.message}`);
  }
  const scopes = makeScopes(ast);
  const routes = [], unresolved = [];
  function expressionText(node) {
    if (!node) return '<missing>';
    const text = source.slice(node.start, node.end).replace(/\s+/g, ' ');
    return text.length > 240 ? text.slice(0, 237) + '...' : text;
  }
  function mark(call, method, expr, reason) {
    unresolved.push({ method, path: null, source: filename, line: call.loc.start.line,
      expression: expressionText(expr), reason });
  }
  function addPaths(call, method, expr, scope) {
    if (!expr) return mark(call, method, expr, 'route path argument is missing');
    if (expr.type === 'ArrayExpression') {
      if (!expr.elements.length) mark(call, method, expr, 'empty path array has no statically identifiable route');
      for (const element of expr.elements) {
        if (!element) mark(call, method, expr, 'hole in path array');
        else addPaths(call, method, element, scope);
      }
      return;
    }
    const result = stringValue(expr, scope);
    if (!result.ok) return mark(call, method, expr, result.reason);
    if (!result.value.startsWith('/')) return mark(call, method, expr, 'path does not start with /; may be a setting or nonstandard route');
    routes.push({ method, path: result.value, source: filename, line: call.loc.start.line });
  }
  function visit(node, parent = null) {
    if (node.type === 'VariableDeclarator' && directApp(node.init)) {
      mark(node, null, node.id, 'app alias or destructuring may register routes indirectly; review manually');
    }
    if (node.type === 'AssignmentExpression' && directApp(node.right) && node.left.type === 'Identifier') {
      mark(node, null, node.left, 'app alias may register routes indirectly; review manually');
    }
    if (node.type === 'MemberExpression' && directApp(node.object) &&
        !(parent && parent.type === 'CallExpression' && parent.callee === node)) {
      const prop = methodName(node, scopes.get(node));
      if (!prop.ok || (prop.ok && (METHODS.has(prop.value.toUpperCase()) || ['route', 'all'].includes(prop.value)))) {
        mark(node, prop.ok && METHODS.has(prop.value.toUpperCase()) ? prop.value.toUpperCase() : null,
          node, 'indirect app method reference may register routes; review manually');
      }
    }
    if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
      const member = node.callee, scope = scopes.get(node);
      const isDirect = directApp(member.object), isChain = chainedApp(member.object, scope);
      const method = methodName(member, scope);
      if (isDirect || isChain) {
        if (!method.ok && member.computed) {
          mark(node, null, member.property, `computed app method cannot be resolved: ${method.reason}`);
        } else if (method.ok && METHODS.has(method.value.toUpperCase()) && method.value === method.value.toLowerCase()) {
          const upper = method.value.toUpperCase();
          if (node.arguments.length < 2) mark(node, upper, node.arguments[0], 'fewer than two arguments; may be an Express setting getter or unsupported registration');
          else addPaths(node, upper, node.arguments[0], scope);
        } else if (isDirect && method.ok && method.value === 'route') {
          mark(node, null, node.arguments[0], 'app.route() chain is outside direct app.METHOD scanning; review manually');
        } else if (isDirect && method.ok && method.value === 'all') {
          mark(node, null, node.arguments[0], 'app.all() is outside direct app.METHOD scanning; review manually');
        }
      }
    }
    for (const child of children(node)) visit(child, node);
  }
  visit(ast);
  routes.sort((a, b) => a.line - b.line);
  unresolved.sort((a, b) => a.line - b.line);
  return { routes, unresolved };
}

function scanProduction() {
  const routes = [], unresolved = [];
  for (const file of SOURCES) {
    const result = scanSource(fs.readFileSync(path.join(REPO, file), 'utf8'), file);
    routes.push(...result.routes); unresolved.push(...result.unresolved);
  }
  return { routes, unresolved };
}
function key(route) { return `${route.method} ${route.path}`; }
function validateManifest(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.version !== 1 || !Array.isArray(data.routes)) {
    throw new Error('Manifest must be an object with version: 1 and a routes array');
  }
  if (Object.keys(data).some(field => !['version', 'routes'].includes(field))) {
    throw new Error('Unexpected manifest field; only version and routes are allowed');
  }
  const seen = new Set();
  return data.routes.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        Object.keys(entry).some(field => !['method', 'path'].includes(field)) ||
        typeof entry.method !== 'string' || !METHODS.has(entry.method) ||
        typeof entry.path !== 'string' || !entry.path.startsWith('/')) {
      throw new Error(`Invalid manifest route at index ${index}: expected only method (uppercase GET/POST/PUT/PATCH/DELETE) and an absolute path string`);
    }
    const route = { method: entry.method, path: entry.path };
    if (seen.has(key(route))) throw new Error(`Duplicate manifest route at index ${index}: ${key(route)}`);
    seen.add(key(route));
    return route;
  });
}
function compare(inventory, manifestData) {
  const manifest = validateManifest(manifestData);
  const productionKeys = new Set(inventory.routes.map(key));
  const manifestKeys = new Set(manifest.map(key));
  const missing = inventory.routes.filter(route => !manifestKeys.has(key(route)));
  const extra = manifest.filter(route => !productionKeys.has(key(route)));
  return {
    version: 1,
    summary: { productionRegistrations: inventory.routes.length, productionUnique: productionKeys.size,
      manifestRoutes: manifest.length, missingRegistrations: missing.length, extraRoutes: extra.length,
      unresolved: inventory.unresolved.length },
    missing, extra, unresolved: inventory.unresolved,
    passed: missing.length === 0 && extra.length === 0 && inventory.unresolved.length === 0,
  };
}
function inventoryReport(inventory) {
  return { version: 1, sources: SOURCES, summary: { registrations: inventory.routes.length,
    uniqueRoutes: new Set(inventory.routes.map(key)).size, unresolved: inventory.unresolved.length }, ...inventory };
}
function usage() {
  return 'Usage:\n  node audit.cjs inventory\n  node audit.cjs compare --manifest <worker-routes.json>\n\nOutputs JSON. Audit exits 1 on missing, extra, or unresolved routes; errors exit 2.\n';
}
function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) { process.stdout.write(usage()); return 0; }
  if (args.length === 1 && args[0] === 'inventory') {
    const inventory = scanProduction();
    console.log(JSON.stringify(inventoryReport(inventory), null, 2));
    return inventory.unresolved.length ? 1 : 0;
  }
  if (args.length === 3 && args[0] === 'compare' && args[1] === '--manifest') {
    const inventory = scanProduction();
    const manifest = JSON.parse(fs.readFileSync(path.resolve(args[2]), 'utf8'));
    const report = compare(inventory, manifest);
    console.log(JSON.stringify(report, null, 2));
    return report.passed ? 0 : 1;
  }
  process.stderr.write(usage());
  return 2;
}
if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (error) { console.error(`audit error: ${error.message}`); process.exitCode = 2; }
}
module.exports = { SOURCES, scanSource, scanProduction, inventoryReport, validateManifest, compare, main };
