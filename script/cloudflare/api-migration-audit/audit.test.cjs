'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { SOURCES, scanSource, scanProduction, compare, validateManifest } = require('./audit.cjs');

const scan = source => scanSource(source, 'fixture.js');
const pairs = result => result.routes.map(({ method, path: routePath }) => `${method} ${routePath}`);
const handler = 'handler';

test('scans methods and source locations, including multiline and computed methods', () => {
  const result = scan(`// app.get('/ignored', x)\napp\n .get(\n '/one', ${handler});\napp['post']('/two', ${handler});\napp[\`put\`]('/three', ${handler});\napp.patch('/four', ${handler});\napp.delete('/five', ${handler});\nconst x = "app.get('/ignored', handler)";`);
  assert.deepEqual(pairs(result), ['GET /one', 'POST /two', 'PUT /three', 'PATCH /four', 'DELETE /five']);
  assert.deepEqual(result.routes.map(x => x.line), [2, 5, 6, 7, 8]);
  assert.deepEqual(result.routes.map(x => x.source), Array(5).fill('fixture.js'));
  assert.deepEqual(result.unresolved, []);
});

test('resolves constants, templates, concatenation, escapes, arrays and method chains', () => {
  const result = scan('const BASE = "/items"; const PREFIX = `${BASE}/sub`; const method = "p"+"ost";\n' +
    'app.get([BASE, `${PREFIX}/:id`, ["/a\\u0062", "/z"]], handler).post("/chained", handler);\n' +
    'app[method](BASE + "/new", handler);');
  assert.deepEqual(new Set(pairs(result)), new Set(['GET /items', 'GET /items/sub/:id', 'GET /ab', 'GET /z', 'POST /chained', 'POST /items/new']));
  assert.equal(result.unresolved.length, 0);
});

test('preserves repeated route registrations and source lines', () => {
  const result = scan("app.get('/same', a);\napp.get('/same', b);");
  assert.deepEqual(pairs(result), ['GET /same', 'GET /same']);
  assert.deepEqual(result.routes.map(r => r.line), [1, 2]);
});

test('keeps resolvable array elements while explicitly marking dynamic elements and holes', () => {
  const result = scan("app.get(['/known', dynamicPath, , ...otherPaths], handler);");
  assert.deepEqual(pairs(result), ['GET /known']);
  assert.equal(result.unresolved.length, 3);
  assert.ok(result.unresolved.every(r => r.method === 'GET' && r.source === 'fixture.js' && r.line === 1 && r.path === null));
  assert.match(result.unresolved[0].reason, /identifier/);
  assert.match(result.unresolved[1].reason, /hole/);
  assert.match(result.unresolved[2].reason, /SpreadElement/);
});

test('reports regex, conditional, calls, unknown methods, empty paths and settings getters as unresolved', () => {
  const result = scan("app.get(/^\\/foo/, handler);\napp.post(flag ? '/a' : '/b', handler);\napp.put(makePath(), handler);\napp[method]('/x', handler);\napp.get([], handler);\napp.get('env');");
  assert.equal(result.routes.length, 0);
  assert.equal(result.unresolved.length, 6);
  assert.deepEqual(result.unresolved.map(r => r.line), [1, 2, 3, 4, 5, 6]);
  assert.equal(result.unresolved[3].method, null);
  assert.match(result.unresolved[5].reason, /setting/);
});

test('does not misresolve shadowed, mutable or forward constants', () => {
  const result = scan(`
    const PATH = '/outer';
    app.get(PATH, handler);
    function parameter(PATH) { app.get(PATH, handler); }
    function block() { let PATH = '/inner'; app.post(PATH, handler); }
    function before() { app.put(LATER, handler); const LATER = '/late'; }
    { const PATH = '/inner'; app.delete(PATH, handler); }
    const COND = runtime(); app.patch(COND, handler);
  `);
  assert.deepEqual(pairs(result), ['GET /outer', 'DELETE /inner']);
  assert.equal(result.unresolved.length, 4);
  assert.match(result.unresolved[2].reason, /declared after/);
});

test('respects named class expressions and class static block scopes', () => {
  const result = scan(`
    const NAME = '/outer';
    const Thing = class NAME { method() { app.get(NAME, handler); } };
    class Other { static { const LOCAL = '/inner'; app.post(LOCAL, handler); } }
    app.put(NAME, handler);
    app.patch(LOCAL, handler);
  `);
  assert.deepEqual(pairs(result), ['POST /inner', 'PUT /outer']);
  assert.equal(result.unresolved.length, 2);
});

test('unknown alias, method references, app.route and app.all are not silently omitted', () => {
  const result = scan(`
    const alias = app;
    const { get } = app;
    alias.post('/indirect', handler);
    app.get.call(app, '/call', handler);
    const register = app['post'];
    app.route('/chain').get(handler);
    app.all('/everything', handler);
  `);
  assert.equal(result.routes.length, 0);
  assert.equal(result.unresolved.length, 6);
  assert.deepEqual(result.unresolved.map(x => x.line), [2, 3, 5, 6, 7, 8]);
});

test('a syntax error never yields an apparently complete inventory', () => {
  assert.throws(() => scan('app.get('), /Cannot parse fixture.js/);
});

test('requires strict explicit manifests and rejects duplicates', () => {
  for (const value of [null, {}, { version: 2, routes: [] }, { version: 1, routes: {} },
    { version: 1, routes: [{ method: 'get', path: '/x' }] },
    { version: 1, routes: [{ method: 'GET', path: 'x' }] },
    { version: 1, routes: [{ method: 'ALL', path: '/x' }] },
    { version: 1, routes: [{ method: 'GET', path: '/x', status: 'todo' }] },
    { version: 1, routes: [], todo: ['/later'] },
    { version: 1, routes: [{ method: 'GET', path: '/x' }, { method: 'GET', path: '/x' }] }]) {
    assert.throws(() => validateManifest(value));
  }
});

test('compares method AND exact path, reports every missing registration and extra route', () => {
  const inventory = scan("app.get('/x/:id', handler); app.get('/x/:id', other); app.post('/x/:id', handler);");
  const report = compare(inventory, { version: 1, routes: [
    { method: 'GET', path: '/x/:id' }, { method: 'POST', path: '/x/:other' },
  ] });
  assert.equal(report.passed, false);
  assert.deepEqual(report.missing.map(x => `${x.method} ${x.path}`), ['POST /x/:id']);
  assert.deepEqual(report.extra, [{ method: 'POST', path: '/x/:other' }]);
  assert.equal(report.summary.productionRegistrations, 3);
  assert.equal(report.summary.productionUnique, 2);
});

test('unknown routes fail closed even when every known route is covered', () => {
  const inventory = scan("app.get('/known', handler); app.post(runtimePath, handler);");
  const report = compare(inventory, { version: 1, routes: [{ method: 'GET', path: '/known' }] });
  assert.equal(report.passed, false);
  assert.equal(report.unresolved.length, 1);
  assert.deepEqual(report.missing, []);
});

test('extra routes alone fail the comparison', () => {
  const report = compare(scan("app.get('/known', handler);"), { version: 1, routes: [
    { method: 'GET', path: '/known' }, { method: 'GET', path: '/extra' },
  ] });
  assert.equal(report.passed, false);
  assert.equal(report.extra.length, 1);
});

test('real inventory reads each target file and resolves its expected route expressions', () => {
  const inventory = scanProduction();
  for (const source of SOURCES) assert.ok(inventory.routes.some(r => r.source === source), source);
  assert.equal(inventory.unresolved.length, 0, JSON.stringify(inventory.unresolved));
  assert.ok(pairs(inventory).includes('GET /api/community/posts/profile/:username'));
  assert.ok(pairs(inventory).includes('POST /api/community/push-subscriptions/diagnostics'));
  for (const route of inventory.routes) {
    const text = fs.readFileSync(path.resolve(__dirname, '../../..', route.source), 'utf8');
    const sourceLine = text.split(/\r?\n/)[route.line - 1];
    assert.match(sourceLine, /app\s*\./, `${route.source}:${route.line}`);
  }
});

test('CLI inventory and compare produce JSON and fail closed for missing and invalid manifests', () => {
  const cli = path.join(__dirname, 'audit.cjs');
  const tmp = fs.mkdtempSync(path.join(__dirname, '.test-'));
  try {
    // This synthetic manifest proves comparison mechanics only, not Worker implementation.
    const inventory = spawnSync(process.execPath, [cli, 'inventory'], { encoding: 'utf8', cwd: tmp });
    assert.equal(inventory.status, 0, inventory.stderr);
    const routes = JSON.parse(inventory.stdout).routes.map(({ method, path: p }) => ({ method, path: p }));
    const file = path.join(tmp, 'manifest.json');
    const run = () => spawnSync(process.execPath, [cli, 'compare', '--manifest', file], { encoding: 'utf8', cwd: tmp });
    fs.writeFileSync(file, JSON.stringify({ version: 1, routes }));
    const pass = run();
    assert.equal(pass.status, 0, pass.stderr);
    assert.equal(JSON.parse(pass.stdout).passed, true);
    fs.writeFileSync(file, JSON.stringify({ version: 1, routes: routes.slice(1).concat([{ method: 'GET', path: '/synthetic-extra' }]) }));
    const fail = run();
    assert.equal(fail.status, 1, fail.stderr);
    assert.equal(JSON.parse(fail.stdout).missing.length, 1);
    assert.equal(JSON.parse(fail.stdout).extra.length, 1);
    fs.writeFileSync(file, '{broken json');
    const error = run();
    assert.equal(error.status, 2);
    assert.match(error.stderr, /audit error/);
    assert.equal(spawnSync(process.execPath, [cli, 'compare'], { encoding: 'utf8' }).status, 2);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
