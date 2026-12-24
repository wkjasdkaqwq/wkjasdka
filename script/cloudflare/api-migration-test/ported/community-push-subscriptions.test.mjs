// Local tests ONLY. Requires Node >= 22.5 (node:sqlite) and script/render's
// installed Express. A SQLite-backed D1-shaped adapter is NOT real D1/Workers.
// Only loopback HTTP is used; no external network or real Web Push.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createSessionGuards, COMMUNITY_ORIGIN, CONNECT_ORIGIN, COMMUNITY_SESSION_COOKIE } from './security-session.mjs';
import {
    COMMUNITY_PUSH_SUBSCRIPTIONS_PATH as PATH,
    COMMUNITY_PUSH_PUBLIC_KEY_PATH as KEY_PATH,
    COMMUNITY_PUSH_DIAGNOSTICS_PATH as DIAG_PATH,
    COMMUNITY_PUSH_DIAGNOSTICS_END as END,
    COMMUNITY_PUSH_ENDPOINT_HOSTS as HOSTS,
    isHttpsPushEndpoint, parsePushSubscription, registerCommunityPushSubscriptionRoutes
} from './community-push-subscriptions.mjs';

const require = createRequire(new URL('../../../render/package.json', import.meta.url));
const express = require('express');
const source = require('./community-push-subscriptions.js');
const schema = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const hash = value => createHash('sha256').update(value).digest('hex');
const T = { aliceAccount: 'a'.repeat(64), alice: 'b'.repeat(64), bobAccount: 'c'.repeat(64),
    bob: 'd'.repeat(64), charlieAccount: 'e'.repeat(64), charlie: 'f'.repeat(64), missing: '1'.repeat(64) };
const KEY = 'V'.repeat(87);
const E = 'https://fcm.googleapis.com/fcm/send/synthetic-token';
const E2 = 'https://updates.push.services.mozilla.com/wpush/synthetic';
const A = 'A'.repeat(87), B = 'B'.repeat(24), C = 'C'.repeat(87), D = 'D'.repeat(24);
const subscription = (endpoint = E, p256dh = A, auth = B) => ({ endpoint, expirationTime: null, keys: { p256dh, auth } });
const OK = { success: true };
const AUTH = { success: false, message: 'Unauthenticated' };
const ORIGIN_ERROR = { success: false, message: 'Request origin is not allowed.' };
const UNREGISTERED = { success: false, registrationRequired: true, username: 'charlie', message: 'Complete your Community registration to continue.' };
const CONFIG_ERROR = { success: false, message: 'Browser push is not configured.' };
const INVALID = { success: false, message: 'The push subscription is invalid.' };
const BAD_ENDPOINT = { success: false, message: 'The push endpoint is invalid.' };
const WRITE_ERROR = { success: false, message: 'The push subscription could not be saved right now.' };
const DELETE_ERROR = { success: false, message: 'The push subscription could not be removed right now.' };
const FUTURE = '2999-12-31T23:59:59.999Z';

function d1Adapter(sqlite, state) {
    return { prepare(sql) {
        const write = /^\s*(?:INSERT INTO|DELETE FROM) community_push_subscriptions/i.test(sql);
        if (write && state.failure === 'prepare') throw Error(`sensitive prepare ${E} ${A}`);
        return { bind(...values) {
            state.calls.push({ sql, values });
            if (write && state.failure === 'bind') throw Error(`sensitive bind ${E} ${A}`);
            const statement = {
                execute() {
                    if (write && state.failure === 'run') throw Error(`sensitive run ${E} ${A} ${KEY}`);
                    if (write && state.failure === 'false') return { success: false };
                    if (write && state.failure === 'missing') return undefined;
                    if (/^\s*SELECT/i.test(sql)) return { success: true, results: sqlite.prepare(sql).all(...values) };
                    const result = sqlite.prepare(sql).run(...values);
                    return { success: true, results: [], meta: { changes: Number(result.changes) } };
                },
                async all() {
                    if (!write && state.failure === 'auth') throw Error(`sensitive auth ${T.alice}`);
                    return statement.execute();
                },
                async run() {
                    state.beforeStatement?.();
                    const result = statement.execute();
                    if (write && state.failure === 'afterCommit') throw Error(`sensitive transport ${E} ${A}`);
                    if (write && state.failure === 'malformedRun') return { success: true, meta: { changes: '1' } };
                    return result;
                }
            };
            return statement;
        } };
    }, async batch(statements) {
        if (state.failure === 'batch') throw Error(`sensitive batch ${E}`);
        state.beforeBatch?.();
        let inTransaction = false;
        try {
            sqlite.exec('BEGIN IMMEDIATE'); inTransaction = true;
            const results = [];
            for (let i = 0; i < statements.length; i++) {
                // Real SQL failure after the preceding mutation, not a JS-only mock.
                if (i === 1 && state.failure === 'batchRead') sqlite.prepare('SELECT * FROM synthetic_missing_table').all();
                const result = statements[i].execute();
                if (!result || result.success !== true) throw Error(`sensitive batch statement ${E}`);
                results.push(result);
                state.afterBatchStatement?.(i, result);
            }
            sqlite.exec('COMMIT'); inTransaction = false;
            if (state.failure === 'afterCommit') throw Error(`sensitive transport ${E} ${A}`);
            if (state.failure === 'malformedBatch') return [{ success: true }, { success: true, results: [] }];
            if (state.mutateBatchResult) return state.mutateBatchResult(results);
            return results;
        } catch (error) {
            if (inTransaction) sqlite.exec('ROLLBACK');
            throw error;
        }
    } };
}
function seed(sqlite) {
    sqlite.exec(schema);
    for (const name of ['alice', 'bob', 'charlie']) {
        sqlite.prepare('INSERT INTO login_users(username,password_salt,password_hash) VALUES(?,?,?)').run(name, 'synthetic-salt', 'synthetic-hash');
        sqlite.prepare('INSERT INTO login_sessions(token_hash,username,expires_at) VALUES(?,?,?)').run(hash(T[`${name}Account`]), name, FUTURE);
        sqlite.prepare('INSERT INTO community_sessions(token_hash,username,source_session_hash,expires_at) VALUES(?,?,?,?)')
            .run(hash(T[name]), name, hash(T[`${name}Account`]), FUTURE);
    }
    for (const name of ['alice', 'bob']) sqlite.prepare('INSERT INTO community_account_links(username,link_method) VALUES(?,?)').run(name, 'explicit_confirmation');
}
async function harness({ dbPath = ':memory:', doSeed = true, pushConfigured = true, vapidPublicKey = KEY, wrapGuard, extras = {} } = {}) {
    const sqlite = new DatabaseSync(dbPath);
    sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000;');
    if (doSeed) seed(sqlite);
    const state = { calls: [], writesInitialized: 0, failure: null };
    const db = d1Adapter(sqlite, state);
    const guards = createSessionGuards({ db, ensureDatabaseInitialized: async () => {}, onError: () => {} });
    let guard = guards.requireRegisteredCommunitySession;
    if (wrapGuard) guard = wrapGuard(guard);
    const app = express();
    app.use(express.json({ strict: false }));
    app.use((req, _res, next) => {
        // The real guard must overwrite this malicious earlier middleware value.
        if (req.get('X-Forged-Identity')) req.communitySession = { username: req.get('X-Forged-Identity'), community_registered: true };
        next();
    });
    registerCommunityPushSubscriptionRoutes(app, {
        db, ensureDatabaseInitialized: async () => {
            state.writesInitialized++;
            if (state.failure === 'init') throw Error(`sensitive init ${E} ${A}`);
        }, requireRegisteredCommunitySession: guard, vapidPublicKey, pushConfigured, ...extras
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    return { sqlite, state, db, base, async request(path, options = {}) { return request(base, path, options); },
        async close() { await new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())); sqlite.close(); } };
}
async function request(base, path, { method = 'GET', token = T.alice, origin = COMMUNITY_ORIGIN, body, forged, userAgent } = {}) {
    const headers = {};
    if (token !== null) headers.Cookie = `${COMMUNITY_SESSION_COOKIE}=${token}`;
    if (origin !== null) headers.Origin = origin;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (forged) headers['X-Forged-Identity'] = forged;
    if (userAgent) headers['User-Agent'] = userAgent;
    const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
}
const withHarness = (fn, options) => async () => { const h = await harness(options); try { await fn(h); } finally { await h.close(); } };
function check(r, status, body) {
    assert.equal(r.status, status);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(r.body, body);
}
function row(sqlite, endpoint = E) { return sqlite.prepare('SELECT * FROM community_push_subscriptions WHERE endpoint=?').get(endpoint); }
function writeCount(state) { return state.calls.filter(c => /(?:INSERT INTO|DELETE FROM) community_push_subscriptions/i.test(c.sql)).length; }

// Independent revoker: a zero-timeout attempt proves the batch holds the SQLite
// write lock; the second attempt waits until that real transaction commits.
if (!isMainThread && workerData.role === 'revoker') {
    const db = new DatabaseSync(workerData.dbPath);
    const sync = new Int32Array(workerData.sync);
    try {
        db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=0;');
        parentPort.postMessage('ready');
        while (Atomics.load(sync, 0) === 0) Atomics.wait(sync, 0, 0);
        try {
            db.prepare('DELETE FROM community_account_links WHERE username=?').run('alice');
            Atomics.store(sync, 1, 2); // Unexpectedly succeeded while batch active.
        } catch (error) {
            Atomics.store(sync, 1, /locked|busy/i.test(error.message) ? 1 : 3);
        }
        Atomics.notify(sync, 1);
        if (Atomics.load(sync, 1) === 1) {
            db.exec('PRAGMA busy_timeout=10000');
            db.prepare('DELETE FROM community_account_links WHERE username=?').run('alice');
        }
        Atomics.store(sync, 2, 1); Atomics.notify(sync, 2);
        parentPort.postMessage('done');
    } catch (error) { parentPort.postMessage({ error: error.message }); }
    finally { db.close(); parentPort.close(); }
// A separate Express instance and SQLite connection per worker ensures the
// stress test crosses independently scheduled connections, not a mock queue.
} else if (!isMainThread) {
    const h = await harness({ dbPath: workerData.dbPath, doSeed: false });
    parentPort.postMessage({ base: h.base });
    parentPort.once('message', async message => {
        if (message === 'close') { await h.close(); parentPort.close(); }
    });
} else {

test('route paths, deadline, allowlist and validators match Render, including URL/regex edge behavior', () => {
    assert.equal(PATH, source.COMMUNITY_PUSH_SUBSCRIPTIONS_PATH);
    assert.equal(KEY_PATH, source.COMMUNITY_PUSH_PUBLIC_KEY_PATH);
    assert.equal(DIAG_PATH, source.COMMUNITY_PUSH_DIAGNOSTICS_PATH);
    assert.equal(END, source.COMMUNITY_PUSH_DIAGNOSTICS_END);
    assert.deepEqual(HOSTS, source.COMMUNITY_PUSH_ENDPOINT_HOSTS);
    const prefix = 'https://fcm.googleapis.com/';
    const good = [E, E2, 'https://web.push.apple.com/x', 'https://notify.windows.com/x',
        'https://a.b.fcm.googleapis.com/x', 'https://FCM.GOOGLEAPIS.COM./x',
        'https://fcm.googleapis.com:443/x', 'https://fcm.googleapis.com/x?q=%40foo#fragment',
        prefix + 'x'.repeat(4096 - prefix.length), ' https://fcm.googleapis.com/x ', 'https://@fcm.googleapis.com/x'];
    const bad = [null, undefined, 1, {}, '', 'http://fcm.googleapis.com/x', 'ftp://fcm.googleapis.com/x',
        'https://fcm.googleapis.com.evil.test/x', 'https://evilfcm.googleapis.com/x',
        'https://fcm.googleapis.com@evil.test/x', 'https://user@fcm.googleapis.com/x',
        'https://user:pass@fcm.googleapis.com/x', 'https://:pass@fcm.googleapis.com/x',
        'https://fcm.googleapis.com:444/x', 'https://fcm.googleapis.com:0/x',
        'https://fcm.googleapis.com:65536/x', 'https://fcm.googleapis.com../x',
        'https://fcm.googleapis.com%2eevil.test/x', 'https://127.0.0.1/x', 'javascript:alert(1)',
        prefix + 'x'.repeat(4097 - prefix.length)];
    for (const v of good) { assert.equal(isHttpsPushEndpoint(v), true, String(v)); assert.equal(isHttpsPushEndpoint(v), source.isHttpsPushEndpoint(v)); }
    for (const v of bad) { assert.equal(isHttpsPushEndpoint(v), false, String(v)); assert.equal(isHttpsPushEndpoint(v), source.isHttpsPushEndpoint(v)); }
    const vals = [null, undefined, [], {}, 'string', 123, subscription(), { ...subscription(), username: 'bob', extra: 'ignored' },
        { endpoint: E, keys: null }, { endpoint: E, keys: [] }, { endpoint: E, keys: { p256dh: A } },
        ...[15, 16, 256, 257].map(n => subscription(E, 'x'.repeat(n), 'y'.repeat(n))),
        ...['!', 'a=b', '汉'.repeat(16), 'a'.repeat(16) + '\n', 'a'.repeat(16) + '\r\n', 'a'.repeat(16) + '\u2028'].map(v => subscription(E, v, B)),
        ...bad.map(v => subscription(v))];
    for (const value of vals) assert.deepEqual(parsePushSubscription(value), source.parsePushSubscription(value));
    // With no multiline flag, the source rejects terminal line separators.
    assert.equal(parsePushSubscription(subscription(E, 'x'.repeat(16) + '\n', B)), null);
});

test('HTTP validates trusted and hostile endpoints and key/payload boundaries before writing', withHarness(async h => {
    const trusted = [E, E2, 'https://web.push.apple.com/x', 'https://a.notify.windows.com:443/x', 'https://FCM.GOOGLEAPIS.COM./x'];
    for (const endpoint of trusted) check(await h.request(PATH, { method: 'POST', body: subscription(endpoint, 'a'.repeat(16), 'z'.repeat(256)) }), 200, OK);
    const invalidEndpoints = ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.test/x', 'https://user:pw@fcm.googleapis.com/x',
        'https://fcm.googleapis.com:444/x', 'https://evil.test/x', 'https://fcm.googleapis.com/' + 'x'.repeat(4096), null, 7];
    const bodies = [null, [], 'str', 3, {}, { endpoint: E }, { endpoint: E, keys: null },
        subscription(E, 'a'.repeat(15), B), subscription(E, 'a'.repeat(257), B), subscription(E, A, 'bad!'),
        ...invalidEndpoints.map(endpoint => subscription(endpoint))];
    const before = writeCount(h.state), initBefore = h.state.writesInitialized;
    for (const body of bodies) check(await h.request(PATH, { method: 'POST', body }), 400, INVALID);
    for (const endpoint of invalidEndpoints) check(await h.request(PATH, { method: 'DELETE', body: { endpoint } }), 400, BAD_ENDPOINT);
    for (const body of [null, [], {}, 'x', 5]) check(await h.request(PATH, { method: 'DELETE', body }), 400, BAD_ENDPOINT);
    assert.equal(writeCount(h.state), before); assert.equal(h.state.writesInitialized, initBefore);
}));

test('public key and save require trusted configuration; delete remains available with disabled config', async () => {
    for (const configured of [false, null, 'true', 1]) {
        const h = await harness({ pushConfigured: configured });
        try {
            check(await h.request(KEY_PATH), 503, CONFIG_ERROR);
            check(await h.request(PATH, { method: 'POST', body: subscription() }), 503, CONFIG_ERROR);
            check(await h.request(PATH, { method: 'POST', body: {} }), 503, CONFIG_ERROR);
            check(await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }), 200, OK);
            assert.equal(writeCount(h.state), 1);
        } finally { await h.close(); }
    }
    for (const key of [null, '', 'x'.repeat(79), 'x'.repeat(101), 'x'.repeat(79) + '!']) {
        const h = await harness({ vapidPublicKey: key });
        try {
            check(await h.request(KEY_PATH), 503, CONFIG_ERROR);
            // Exact source behavior: caller's true assertion alone enables save.
            check(await h.request(PATH, { method: 'POST', body: subscription() }), 200, OK);
        } finally { await h.close(); }
    }
    for (const key of ['x'.repeat(80), 'x'.repeat(100), KEY]) {
        const h = await harness({ vapidPublicKey: key });
        try { check(await h.request(KEY_PATH), 200, { success: true, publicKey: key }); } finally { await h.close(); }
    }
    const routes = {};
    const app = Object.fromEntries(['get', 'post', 'delete'].map(m => [m, (path, ...fns) => { routes[`${m} ${path}`] = fns; }]));
    registerCommunityPushSubscriptionRoutes(app, { db: { prepare() {}, batch() {} }, ensureDatabaseInitialized: async () => {}, requireRegisteredCommunitySession: () => {} });
    const res = { set() { return this; }, status(code) { this.code = code; return this; }, json(data) { this.body = data; return this; } };
    await routes[`post ${PATH}`][1]({ communitySession: { username: 'alice', community_registered: true }, body: subscription() }, res);
    assert.equal(res.code, 503); assert.deepEqual(res.body, CONFIG_ERROR);
});

test('save derives identity from session, updates keys and time, and preserves raw endpoint and created time', withHarness(async h => {
    const first = await h.request(PATH, { method: 'POST', body: { ...subscription(), username: 'bob' }, forged: 'bob' });
    check(first, 200, OK);
    let r = row(h.sqlite);
    assert.equal(r.username, 'alice'); assert.equal(r.p256dh, A); assert.equal(r.auth, B);
    const createdAt = r.created_at;
    h.sqlite.prepare("UPDATE community_push_subscriptions SET updated_at='2000-01-01T00:00:00.000Z' WHERE endpoint=?").run(E);
    check(await h.request(PATH, { method: 'POST', body: subscription(E, C, D) }), 200, OK);
    r = row(h.sqlite); assert.equal(r.username, 'alice'); assert.equal(r.p256dh, C); assert.equal(r.auth, D);
    assert.equal(r.created_at, createdAt); assert.notEqual(r.updated_at, '2000-01-01T00:00:00.000Z');
    check(await h.request(PATH, { method: 'POST', body: subscription(E, C, D) }), 200, OK);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM community_push_subscriptions').get().n, 1);
    const raw = 'https://FCM.GOOGLEAPIS.COM:443/fcm/send/synthetic-token';
    check(await h.request(PATH, { method: 'POST', body: subscription(raw) }), 200, OK);
    assert.ok(row(h.sqlite, raw)); assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM community_push_subscriptions').get().n, 2);
}));

test('cross-account delete is a no-op; same endpoint rebinds to current identity and delete is idempotent', withHarness(async h => {
    check(await h.request(PATH, { method: 'POST', body: subscription() }), 200, OK);
    check(await h.request(PATH, { method: 'DELETE', token: T.bob, body: { endpoint: E, username: 'alice' } }), 200, OK);
    assert.equal(row(h.sqlite).username, 'alice');
    check(await h.request(PATH, { method: 'POST', token: T.bob, body: { ...subscription(E, C, D), username: 'alice' }, forged: 'alice' }), 200, OK);
    let r = row(h.sqlite); assert.equal(r.username, 'bob'); assert.equal(r.p256dh, C); assert.equal(r.auth, D);
    check(await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }), 200, OK);
    assert.equal(row(h.sqlite).username, 'bob');
    check(await h.request(PATH, { method: 'DELETE', token: T.bob, body: { endpoint: E } }), 200, OK);
    assert.equal(row(h.sqlite), undefined);
    check(await h.request(PATH, { method: 'DELETE', token: T.bob, body: { endpoint: E } }), 200, OK);
}));

test('real Community cookie, registered status, source and origin guard every route', withHarness(async h => {
    const cases = [
        { path: KEY_PATH, method: 'GET' }, { path: PATH, method: 'POST', body: subscription() },
        { path: PATH, method: 'DELETE', body: { endpoint: E } }, { path: DIAG_PATH, method: 'POST', body: {} }
    ];
    for (const c of cases) {
        for (const token of [null, 'bad', T.missing]) {
            check(await h.request(c.path, { ...c, token, forged: 'alice' }), 401, AUTH);
        }
        check(await h.request(c.path, { ...c, token: T.charlie, forged: 'alice' }), 403, UNREGISTERED);
        if (c.method !== 'GET') for (const origin of [null, 'null', 'https://evil.test', CONNECT_ORIGIN]) {
            check(await h.request(c.path, { ...c, origin }), 403, ORIGIN_ERROR);
        }
    }
    // Safe GET retains the source's lack of Origin restriction.
    check(await h.request(KEY_PATH, { origin: 'https://evil.test' }), 200, { success: true, publicKey: KEY });
    assert.equal(writeCount(h.state), 0);
    h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(T.aliceAccount));
    for (const c of cases) check(await h.request(c.path, { ...c }), 401, AUTH);
}));

test('expired Community and source sessions and revoked registration block writes', withHarness(async h => {
    const save = () => h.request(PATH, { method: 'POST', body: subscription() });
    h.sqlite.prepare('UPDATE community_sessions SET expires_at=? WHERE token_hash=?').run('2000-01-01T00:00:00.000Z', hash(T.alice));
    check(await save(), 401, AUTH);
    h.sqlite.prepare('UPDATE community_sessions SET expires_at=? WHERE token_hash=?').run(FUTURE, hash(T.alice));
    h.sqlite.prepare('UPDATE login_sessions SET expires_at=? WHERE token_hash=?').run('2000-01-01T00:00:00.000Z', hash(T.aliceAccount));
    check(await save(), 401, AUTH);
    h.sqlite.prepare('UPDATE login_sessions SET expires_at=? WHERE token_hash=?').run(FUTURE, hash(T.aliceAccount));
    h.sqlite.prepare('DELETE FROM community_account_links WHERE username=?').run('alice');
    check(await save(), 403, { ...UNREGISTERED, username: 'alice' });
    assert.equal(writeCount(h.state), 0);
}));

test('additional defense rejects missing or non-boolean registration even if trusted middleware is accidentally altered', async () => {
    for (const mutation of [null, {}, { username: '' }, { username: 'alice' }, { username: 'alice', community_registered: 1 },
        { username: 'alice', community_registered: false }, { username: 'alice', community_registered: 'true' }]) {
        const h = await harness({ wrapGuard: guard => (req, res, next) => guard(req, res, () => { req.communitySession = mutation; return next(); }) });
        try {
            const expected = mutation?.username ? { success: false, registrationRequired: true, username: 'alice', message: 'Complete your Community registration to continue.' } : AUTH;
            const status = mutation?.username ? 403 : 401;
            for (const c of [{ path: KEY_PATH }, { path: PATH, method: 'POST', body: subscription() },
                { path: PATH, method: 'DELETE', body: { endpoint: E } }, { path: DIAG_PATH, method: 'POST', body: {} }]) {
                check(await h.request(c.path, c), status, expected);
            }
            assert.equal(writeCount(h.state), 0);
        } finally { await h.close(); }
    }
});

test('expired diagnostics retain guarded silent 200 behavior, never read/log diagnostic content', withHarness(async h => {
    const origInfo = console.info, origError = console.error;
    const logs = [];
    console.info = (...a) => logs.push(a); console.error = (...a) => logs.push(a);
    try {
        for (const body of [null, [], {}, { stage: 'setup', outcome: 'started' },
            { stage: 'SENSITIVE_STAGE', endpoint: E, keys: { p256dh: A, auth: B }, detail: KEY }]) {
            check(await h.request(DIAG_PATH, { method: 'POST', body, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/156.0' }), 200, OK);
        }
        assert.equal(writeCount(h.state), 0);
        assert.equal(h.state.writesInitialized, 0);
        assert.deepEqual(logs, []);
    } finally { console.info = origInfo; console.error = origError; }
}, { extras: { diagnosticsNow: () => END - 1000000, diagnosticsLog: () => { throw Error('must never run'); } } }));

test('initializer and D1 prepare/bind/run/bad result failures return generic errors without leaking', withHarness(async h => {
    const orig = console.error; const logs = [];
    console.error = (...args) => logs.push(args);
    try {
        for (const failure of ['init', 'prepare', 'bind', 'run', 'false', 'missing']) {
            h.state.failure = failure;
            let r = await h.request(PATH, { method: 'POST', body: subscription() }); check(r, 503, WRITE_ERROR);
            r = await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }); check(r, 503, DELETE_ERROR);
            assert.doesNotMatch(JSON.stringify(r.body), /sensitive|synthetic-token|AAAA|VVVV/i);
        }
        assert.deepEqual(logs, Array.from({ length: 6 }, () => [
            ['Community push subscription could not be saved.'], ['Community push subscription could not be removed.']
        ]).flat());
        assert.doesNotMatch(JSON.stringify(logs), /sensitive|synthetic-token|AAAA|VVVV|bbbb/i);
        h.state.failure = 'auth';
        check(await h.request(KEY_PATH), 503, { success: false, message: 'Community authentication is temporarily unavailable.' });
        assert.equal(row(h.sqlite), undefined);
    } finally { console.error = orig; }
}));

test('a throwing generic error logger cannot change the failure response', withHarness(async h => {
    const original = console.error;
    console.error = () => { throw Error('logger failure'); };
    try {
        h.state.failure = 'run';
        check(await h.request(PATH, { method: 'POST', body: subscription() }), 503, WRITE_ERROR);
        check(await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }), 503, DELETE_ERROR);
    } finally { console.error = original; }
}));

test('a transport error after commit gives 503 while retry remains state-idempotent', withHarness(async h => {
    const original = console.error; const logs = [];
    console.error = (...a) => logs.push(a);
    try {
        h.state.failure = 'afterCommit';
        check(await h.request(PATH, { method: 'POST', body: subscription() }), 503, WRITE_ERROR);
        assert.equal(row(h.sqlite).username, 'alice');
        h.state.failure = null;
        check(await h.request(PATH, { method: 'POST', body: subscription() }), 200, OK);
        assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM community_push_subscriptions').get().n, 1);
        h.state.failure = 'afterCommit';
        check(await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }), 503, DELETE_ERROR);
        assert.equal(row(h.sqlite), undefined);
        h.state.failure = null;
        check(await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }), 200, OK);
        assert.deepEqual(logs, [['Community push subscription could not be saved.'], ['Community push subscription could not be removed.']]);
    } finally { console.error = original; }
}));

test('the SQLite D1-shaped batch continues after zero rows and rolls back on a later SQL error', withHarness(async h => {
    h.sqlite.exec('CREATE TABLE synthetic_batch_probe (id INTEGER PRIMARY KEY) STRICT');
    const zeroThenWrite = await h.db.batch([
        h.db.prepare('SELECT 1 AS value WHERE 0').bind(),
        h.db.prepare('INSERT INTO synthetic_batch_probe (id) VALUES (?)').bind(1)
    ]);
    assert.equal(zeroThenWrite[0].results.length, 0);
    assert.equal(zeroThenWrite[1].meta.changes, 1);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM synthetic_batch_probe').get().n, 1);
    await assert.rejects(h.db.batch([
        h.db.prepare('INSERT INTO synthetic_batch_probe (id) VALUES (?)').bind(2),
        h.db.prepare('SELECT * FROM synthetic_missing_table').bind()
    ]));
    assert.deepEqual(h.sqlite.prepare('SELECT id FROM synthetic_batch_probe').all().map(r => r.id), [1]);
}));

test('a real SQL error after the gated DELETE rolls it back, but bad results after commit cannot undo it', withHarness(async h => {
    const orig = console.error; const logs = [];
    console.error = (...args) => logs.push(args);
    try {
        check(await h.request(PATH, { method: 'POST', body: subscription() }), 200, OK);
        const before = row(h.sqlite);
        h.state.failure = 'batchRead';
        check(await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }), 503, DELETE_ERROR);
        assert.deepEqual(row(h.sqlite), before); // The preceding DELETE was rolled back.
        h.state.failure = 'batch';
        check(await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }), 503, DELETE_ERROR);
        assert.deepEqual(row(h.sqlite), before);

        h.state.failure = 'malformedBatch';
        check(await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }), 503, DELETE_ERROR);
        assert.equal(row(h.sqlite), undefined); // Committed before the malformed reply.
        h.state.failure = 'malformedRun';
        check(await h.request(PATH, { method: 'POST', body: subscription() }), 503, WRITE_ERROR);
        assert.equal(row(h.sqlite).username, 'alice'); // Likewise, result is unknown to the caller.
        assert.doesNotMatch(JSON.stringify(logs), /sensitive|synthetic-token|AAAA|VVVV|bbbb/i);
        assert.deepEqual(logs, [
            ['Community push subscription could not be removed.'], ['Community push subscription could not be removed.'],
            ['Community push subscription could not be removed.'], ['Community push subscription could not be saved.']
        ]);
    } finally { console.error = orig; }
}));

test('malformed or ambiguous batch responses fail closed without treating result inspection as rollback', withHarness(async h => {
    const orig = console.error; console.error = () => {};
    try {
        const replies = [
            () => undefined, () => [], () => [{ success: true }, { success: true, results: [{ authorized: 1 }] }],
            r => [r[0], { success: false, results: [{ authorized: 1 }] }],
            r => [r[0], { success: true, results: [] }],
            r => [r[0], { success: true, results: [{ authorized: '1' }] }],
            r => [r[0], { success: true, results: [{ authorized: 0 }] }],
            r => [r[0], { success: true, results: [{ authorized: 1 }, { authorized: 1 }] }]
        ];
        for (const mutate of replies) {
            h.state.mutateBatchResult = null;
            check(await h.request(PATH, { method: 'POST', body: subscription() }), 200, OK);
            h.state.mutateBatchResult = mutate;
            check(await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }), 503, DELETE_ERROR);
            assert.equal(row(h.sqlite), undefined); // The reply can be wrong after commit.
        }
    } finally { console.error = orig; }
}));

test('expiry between DELETE and its status SELECT returns 503 even though the valid deletion committed', withHarness(async h => {
    const orig = console.error; console.error = () => {};
    try {
        check(await h.request(PATH, { method: 'POST', body: subscription() }), 200, OK);
        const expiry = new Date(Date.now() + 2500).toISOString();
        h.sqlite.prepare('UPDATE community_sessions SET expires_at=? WHERE token_hash=?').run(expiry, hash(T.alice));
        let mutationChanges;
        h.state.afterBatchStatement = (i, result) => {
            if (i === 0) {
                mutationChanges = result.meta.changes;
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2800);
            }
        };
        check(await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }), 503, DELETE_ERROR);
        assert.equal(mutationChanges, 1);
        assert.equal(row(h.sqlite), undefined); // SELECT/result inspection does not undo the commit.
    } finally { console.error = orig; }
}));

test('revocation or identity changes after the real guard prevent both insertion/update and deletion', async () => {
    const changes = {
        registration: (db) => db.prepare('DELETE FROM community_account_links WHERE username=?').run('alice'),
        communitySession: (db) => db.prepare('DELETE FROM community_sessions WHERE token_hash=?').run(hash(T.alice)),
        sourceSession: (db) => db.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(T.aliceAccount)),
        account: (db) => db.prepare('DELETE FROM login_users WHERE username=?').run('alice'),
        communityExpired: (db) => db.prepare('UPDATE community_sessions SET expires_at=? WHERE token_hash=?').run('2000-01-01T00:00:00.000Z', hash(T.alice)),
        sourceExpired: (db) => db.prepare('UPDATE login_sessions SET expires_at=? WHERE token_hash=?').run('2000-01-01T00:00:00.000Z', hash(T.aliceAccount)),
        sourceUserMismatch: (db) => db.prepare('UPDATE login_sessions SET username=? WHERE token_hash=?').run('bob', hash(T.aliceAccount)),
        communityUserChanged: (db) => db.prepare('UPDATE community_sessions SET username=?, source_session_hash=? WHERE token_hash=?')
            .run('bob', hash(T.bobAccount), hash(T.alice)),
        orphanedSource: (db) => {
            // Model inconsistent legacy data even though production requires FKs.
            db.exec('PRAGMA foreign_keys=OFF');
            try { db.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(T.aliceAccount)); }
            finally { db.exec('PRAGMA foreign_keys=ON'); }
        },
        missingHash: (_db, req) => { delete req.communitySession.token_hash; },
        malformedHash: (_db, req) => { req.communitySession.token_hash = 'not-a-hash'; },
        unknownHash: (_db, req) => { req.communitySession.token_hash = hash(T.missing); },
        wrongHash: (_db, req) => { req.communitySession.token_hash = hash(T.bob); },
        wrongUsername: (_db, req) => { req.communitySession.username = 'bob'; }
    };
    const original = console.error; const logs = [];
    console.error = (...a) => logs.push(a);
    try {
        for (const [name, change] of Object.entries(changes)) {
            for (const method of ['POST', 'DELETE']) for (const endpoint of [E, E2]) {
                let sqlite;
                const h = await harness({ wrapGuard: guard => (req, res, next) => guard(req, res, () => {
                    change(sqlite, req); return next();
                }) });
                sqlite = h.sqlite;
                try {
                    // For POST, protect a different account's existing row against
                    // unauthorized rebinding. For DELETE, protect the row matching
                    // the possibly tampered username. E2 is intentionally absent.
                    const owner = method === 'POST' || name === 'wrongUsername' ? 'bob' : 'alice';
                    sqlite.prepare('INSERT INTO community_push_subscriptions(endpoint,username,p256dh,auth) VALUES(?,?,?,?)')
                        .run(E, owner, A, B);
                    const before = row(sqlite);
                    const body = method === 'POST' ? subscription(endpoint, C, D) : { endpoint };
                    const r = await h.request(PATH, { method, body });
                    check(r, 503, method === 'POST' ? WRITE_ERROR : DELETE_ERROR);
                    // The account-revocation operation itself cascades Alice's
                    // subscription; do not mistake that for a route mutation.
                    if (name === 'account' && owner === 'alice') assert.equal(row(sqlite), undefined);
                    else assert.deepEqual(row(sqlite), before, `${name} ${method} ${endpoint}`);
                    assert.equal(row(sqlite, E2), undefined);
                } finally { await h.close(); }
            }
        }
        assert.equal(logs.length, Object.keys(changes).length * 4);
        assert.doesNotMatch(JSON.stringify(logs), /sensitive|synthetic-token|AAAA|bbbb/i);
    } finally { console.error = original; }
});

test('factory rejects absent real-dependency slots', () => {
    assert.throws(() => registerCommunityPushSubscriptionRoutes(), TypeError);
    const app = { get() {}, post() {}, delete() {} };
    const base = { db: { prepare() {}, batch() {} }, ensureDatabaseInitialized: async () => {}, requireRegisteredCommunitySession: () => {} };
    for (const value of [{ ...base, db: null }, { ...base, db: {} }, { ...base, db: { prepare() {} } },
        { ...base, ensureDatabaseInitialized: null }, { ...base, requireRegisteredCommunitySession: null }]) {
        assert.throws(() => registerCommunityPushSubscriptionRoutes(app, value), TypeError);
    }
    assert.throws(() => registerCommunityPushSubscriptionRoutes({}, base), TypeError);
});

test('a second SQLite connection revoking after the guard but before either mutation prevents writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'community-push-race-'));
    const dbPath = join(dir, 'fixture.sqlite');
    const h = await harness({ dbPath });
    const other = new DatabaseSync(dbPath);
    const orig = console.error; console.error = () => {};
    try {
        other.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000;');
        h.sqlite.prepare('INSERT INTO community_push_subscriptions(endpoint,username,p256dh,auth) VALUES(?,?,?,?)').run(E, 'alice', A, B);
        const before = row(h.sqlite);
        const revoke = () => other.prepare('DELETE FROM community_account_links WHERE username=?').run('alice');
        h.state.beforeStatement = revoke;
        check(await h.request(PATH, { method: 'POST', body: subscription(E, C, D) }), 503, WRITE_ERROR);
        assert.deepEqual(row(h.sqlite), before);
        h.state.beforeStatement = null;
        other.prepare('INSERT INTO community_account_links(username,link_method) VALUES(?,?)').run('alice', 'explicit_confirmation');
        h.state.beforeBatch = revoke;
        const results = [];
        h.state.afterBatchStatement = (_i, result) => results.push(result);
        check(await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }), 503, DELETE_ERROR);
        assert.deepEqual(row(h.sqlite), before);
        assert.equal(results.length, 2); // A zero-change DELETE did not abort the batch.
        assert.equal(results[0].meta.changes, 0);
        assert.equal(results[1].results[0].authorized, 0);
    } finally {
        console.error = orig; other.close(); await h.close(); rmSync(dir, { recursive: true, force: true });
    }
});

test('a concurrent revoker cannot interleave within the real SQLite DELETE batch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'community-push-lock-'));
    const dbPath = join(dir, 'fixture.sqlite');
    const h = await harness({ dbPath });
    const sync = new Int32Array(new SharedArrayBuffer(12));
    let worker;
    try {
        check(await h.request(PATH, { method: 'POST', body: subscription() }), 200, OK);
        worker = new Worker(new URL(import.meta.url), { workerData: { role: 'revoker', dbPath, sync: sync.buffer } });
        assert.equal((await once(worker, 'message'))[0], 'ready');
        const done = once(worker, 'message');
        let lockObserved;
        h.state.afterBatchStatement = i => {
            if (i === 0) {
                Atomics.store(sync, 0, 1); Atomics.notify(sync, 0);
                Atomics.wait(sync, 1, 0, 5000);
                lockObserved = Atomics.load(sync, 1);
                assert.equal(Atomics.load(sync, 2), 0);
            }
        };
        // The DELETE linearizes before the other connection's revocation.
        check(await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }), 200, OK);
        assert.equal(lockObserved, 1, 'the other connection must receive SQLITE_BUSY while the transaction is open');
        assert.equal((await done)[0], 'done');
        assert.equal(Atomics.load(sync, 2), 1);
        assert.equal(row(h.sqlite), undefined);
        assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM community_account_links WHERE username=?').get('alice').n, 0);
        check(await h.request(PATH, { method: 'DELETE', body: { endpoint: E } }), 403, { ...UNREGISTERED, username: 'alice' });
    } finally {
        if (worker) await worker.terminate();
        await h.close(); rmSync(dir, { recursive: true, force: true });
    }
});

test('concurrent independent SQLite connections perform whole upserts and preserve scoped delete after rebind', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'community-push-sqlite-'));
    const dbPath = join(dir, 'fixture.sqlite');
    const sqlite = new DatabaseSync(dbPath);
    sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;'); seed(sqlite);
    const workers = [];
    try {
        for (let i = 0; i < 2; i++) workers.push(new Worker(new URL(import.meta.url), { workerData: { dbPath } }));
        const urls = await Promise.all(workers.map(async w => (await once(w, 'message'))[0].base));
        const jobs = [];
        for (let i = 0; i < 40; i++) {
            jobs.push(request(urls[0], PATH, { method: 'POST', token: T.alice, body: subscription(E, A, B) }));
            jobs.push(request(urls[1], PATH, { method: 'POST', token: T.bob, body: subscription(E, C, D) }));
        }
        for (const r of await Promise.all(jobs)) check(r, 200, OK);
        let r = row(sqlite);
        assert.ok((r.username === 'alice' && r.p256dh === A && r.auth === B)
            || (r.username === 'bob' && r.p256dh === C && r.auth === D));
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM community_push_subscriptions WHERE endpoint=?').get(E).n, 1);
        for (let i = 0; i < 10; i++) {
            check(await request(urls[0], PATH, { method: 'POST', token: T.alice, body: subscription() }), 200, OK);
            const outcomes = await Promise.all([
                request(urls[0], PATH, { method: 'DELETE', token: T.alice, body: { endpoint: E } }),
                request(urls[1], PATH, { method: 'POST', token: T.bob, body: subscription(E, C, D) })
            ]);
            outcomes.forEach(v => check(v, 200, OK));
            r = row(sqlite); assert.equal(r.username, 'bob'); assert.equal(r.p256dh, C); assert.equal(r.auth, D);
        }
    } finally {
        await Promise.all(workers.map(async w => { const exited = once(w, 'exit'); w.postMessage('close'); await exited; }));
        sqlite.close(); rmSync(dir, { recursive: true, force: true });
    }
});

}
