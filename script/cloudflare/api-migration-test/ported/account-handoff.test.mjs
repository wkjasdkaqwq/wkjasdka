// Local-only synthetic fixtures: Node >=22.5 node:sqlite and the existing
// script/render Express dependency. Requests traverse Express and its JSON
// parser through in-memory Node streams, with NO socket listen or network I/O.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import { once } from 'node:events';
import { registerAccountHandoffRoutes, SESSION_HANDOFF_PATH, SESSION_EXCHANGE_PATH,
    SESSION_HANDOFF_TTL_MS } from './account-handoff.mjs';
import { SESSION_COOKIE_NAME, SESSION_TTL_MS } from './security-session.mjs';

const express = createRequire(new URL('../../../render/package.json', import.meta.url))('express');
const schema = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const hash = value => createHash('sha256').update(value, 'utf8').digest('hex');
const ALICE = 'a'.repeat(64), BOB = 'b'.repeat(64), ABSENT = 'f'.repeat(64);
const FUTURE = '2999-12-31T23:59:59.999Z', PAST = '2000-01-01T00:00:00.000Z';
const ORIGIN = 'https://account.specialgo.net';
const cookie = token => `${SESSION_COOKIE_NAME}=${token}`;
const UNAUTH = { success: false, message: 'Unauthenticated' };
const ORIGIN_ERROR = { success: false, message: 'Request origin is not allowed.' };
const INVALID = { success: false, message: 'The sign-in handoff has expired. Please sign in again.' };
const ISSUE_ERROR = { success: false, message: 'Unable to continue to your account right now.' };
const EXCHANGE_ERROR = { success: false, message: 'Unable to verify your sign-in session right now.' };
const GUARD_ERROR = { success: false, message: '登录服务暂时不可用，请稍后重试。' };
const isInsertHandoff = sql => /INSERT INTO login_session_handoffs/.test(sql);

// A fake socket transports HTTP serialization to memory, not even loopback.
class MemorySocket extends Duplex {
    constructor() { super(); this.chunks = []; }
    _read() {}
    _write(chunk, _encoding, callback) { this.chunks.push(Buffer.from(chunk)); callback(); }
}
async function request(app, path, { body, rawBody, headers = {} } = {}) {
    const content = rawBody !== undefined ? rawBody : body === undefined ? '' : JSON.stringify(body);
    const socket = new MemorySocket();
    const req = new IncomingMessage(socket);
    req.method = 'POST'; req.url = path;
    req.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    if (body !== undefined || rawBody !== undefined) {
        req.headers['content-type'] ??= 'application/json';
        req.headers['content-length'] = String(Buffer.byteLength(content));
    } else req.headers['content-length'] = '0';
    req.rawHeaders = Object.entries(req.headers).flat();
    const res = new ServerResponse(req);
    res.assignSocket(socket);
    const finished = once(res, 'finish');
    app.handle(req, res, error => { if (error) res.statusCode = 500; res.end(); });
    if (content) req.push(content);
    // A parsed real HTTP request has complete=true when its body ends. Without
    // it IncomingMessage treats end as an abort and destroys the fake socket.
    req.complete = true;
    req.push(null);
    await finished;
    const bytes = Buffer.concat(socket.chunks).toString('utf8');
    const split = bytes.indexOf('\r\n\r\n');
    assert.ok(split >= 0, 'serialized response header');
    const responseBody = bytes.slice(split + 4);
    const response = { status: res.statusCode, headers: res.getHeaders(),
        body: responseBody ? JSON.parse(responseBody) : null };
    res.detachSocket(socket); socket.destroy();
    return response;
}

function adapter(sqlite, state) {
    return {
        prepare(sql) {
            if (state.failPrepare?.(sql)) throw Error(state.secret);
            return { bind(...values) {
                state.calls.push({ sql, values });
                if (state.failBind?.(sql)) throw Error(state.secret);
                return { sql, values, async all() {
                    if (state.beforeAll) await state.beforeAll(sql, values);
                    if (state.failAll?.(sql)) throw Error(state.secret);
                    const results = sqlite.prepare(sql).all(...values);
                    return state.overrideAll?.(sql, results) ?? { success: true, results, meta: {} };
                } };
            } };
        },
        async batch(statements) {
            if (state.beforeBatch) await state.beforeBatch();
            if (state.failBeforeBatch) throw Error(state.secret);
            sqlite.exec('BEGIN IMMEDIATE');
            try {
                const results = statements.map(({ sql, values }, index) => {
                    if (state.batchFailAt === index) throw Error(state.secret);
                    return { success: true, results: sqlite.prepare(sql).all(...values), meta: {} };
                });
                sqlite.exec('COMMIT');
                if (state.failAfterCommit) throw Error(state.secret);
                return state.overrideBatch ? state.overrideBatch(results) : results;
            } catch (error) {
                if (sqlite.isTransaction) sqlite.exec('ROLLBACK');
                throw error;
            }
        }
    };
}
function harness() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys=ON'); sqlite.exec(schema);
    const addUser = sqlite.prepare('INSERT INTO login_users(username,password_salt,password_hash) VALUES(?,?,?)');
    const addSession = sqlite.prepare('INSERT INTO login_sessions(token_hash,username,expires_at) VALUES(?,?,?)');
    addUser.run('Alice', 'synthetic salt', 'synthetic password hash');
    addUser.run('Bob', 'synthetic salt', 'synthetic password hash');
    addSession.run(hash(ALICE), 'Alice', FUTURE); addSession.run(hash(BOB), 'Bob', FUTURE);
    const state = { calls: [], inits: 0, secret: `private ${ALICE} sensitive-field`, logs: [] };
    const db = adapter(sqlite, state);
    const ensureDatabaseInitialized = async () => { state.inits++; if (state.failInit) throw Error(state.secret); };
    const app = express();
    // A real integration must apply no-store before body-parser errors too.
    app.use((req, res, next) => { if ([SESSION_HANDOFF_PATH, SESSION_EXCHANGE_PATH].includes(req.path)) res.set('Cache-Control', 'no-store'); next(); });
    app.use(express.json({ limit: '64kb' }));
    // Forgery must be discarded by the actual security-session guard.
    app.use((req, _res, next) => {
        if (req.get('X-Forged-Identity')) req.loginSession = { username: 'Bob', token_hash: hash(BOB) };
        next();
    });
    // Test-only response adapter failures; not exposed by the route module.
    app.use((_req, res, next) => {
        if (state.failCookieAfterSet) {
            const original = res.cookie;
            res.cookie = function (...args) { original.apply(this, args); throw Error(state.secret); };
        }
        if (state.failSuccessJson) {
            const original = res.json;
            res.json = function (body) {
                if (body?.success === true) throw Error(state.secret);
                return original.call(this, body);
            };
        }
        next();
    });
    registerAccountHandoffRoutes(app, { db, ensureDatabaseInitialized });
    // Synthetic body-parser error handling: never reflect the submitted body.
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: 'invalid body' }));
    return { app, sqlite, state, db, ensureDatabaseInitialized,
        post: (path, options) => request(app, path, options),
        close: () => sqlite.close() };
}
async function withHarness(fn) {
    const h = harness();
    const original = console.error;
    console.error = (...values) => h.state.logs.push(values.map(String).join(' '));
    try { await fn(h); } finally { console.error = original; h.close(); }
}
function check(result, status, body) {
    assert.equal(result.status, status);
    assert.equal(result.headers['cache-control'], 'no-store');
    if (body !== undefined) assert.deepEqual(result.body, body);
}
function noCookie(result) { assert.equal(result.headers['set-cookie'], undefined); }
function setCookie(result, token) {
    const value = result.headers['set-cookie'];
    const cookies = Array.isArray(value) ? value : [value];
    assert.equal(cookies.length, 1);
    assert.match(cookies[0], new RegExp(`^specialgo_session=${token};`));
    assert.match(cookies[0], /Max-Age=5529600/);
    assert.match(cookies[0], /Domain=\.specialgo\.net/);
    assert.match(cookies[0], /Path=\//);
    assert.match(cookies[0], /Expires=/);
    assert.match(cookies[0], /HttpOnly; Secure; SameSite=Lax/);
}
function clearedCookie(result) {
    const value = result.headers['set-cookie'];
    const cookies = Array.isArray(value) ? value : [value];
    assert.equal(cookies.length, 1);
    assert.match(cookies[0], /^specialgo_session=;/);
    assert.match(cookies[0], /Domain=\.specialgo\.net/);
    assert.match(cookies[0], /Path=\/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax/);
}
const issue = (h, token = ALICE, extra = {}) => h.post(SESSION_HANDOFF_PATH, {
    headers: { Cookie: cookie(token), Origin: ORIGIN, ...extra }
});
const exchange = (h, code, extra = {}) => h.post(SESSION_EXCHANGE_PATH, {
    body: { handoffCode: code }, headers: extra
});
const handoffs = h => h.sqlite.prepare('SELECT * FROM login_session_handoffs').all();
const sessions = h => h.sqlite.prepare('SELECT * FROM login_sessions').all();

await test('successful issue and exchange preserve responses, Cookie, hashed storage and account isolation', () => withHarness(async h => {
    const start = Date.now();
    const first = await issue(h, ALICE, { 'X-Forged-Identity': 'Bob', 'User-Agent': 'synthetic sensitive agent' });
    const finish = Date.now();
    check(first, 201); noCookie(first);
    assert.deepEqual(Object.keys(first.body).sort(), ['expiresAt', 'handoffCode', 'success']);
    assert.equal(first.body.success, true); assert.match(first.body.handoffCode, /^[a-f0-9]{64}$/);
    assert.ok(Date.parse(first.body.expiresAt) >= start + SESSION_HANDOFF_TTL_MS);
    assert.ok(Date.parse(first.body.expiresAt) <= finish + SESSION_HANDOFF_TTL_MS);
    let row = handoffs(h)[0];
    assert.equal(row.handoff_token_hash, hash(first.body.handoffCode));
    assert.equal(row.session_token_hash, hash(ALICE));
    assert.equal(row.expires_at, first.body.expiresAt); assert.equal(row.consumed_at, null);
    const second = await issue(h, BOB); check(second, 201);
    assert.notEqual(first.body.handoffCode, second.body.handoffCode);
    const before = Date.now();
    const x = await exchange(h, `  ${first.body.handoffCode}  `, { 'User-Agent': 'synthetic sensitive agent' });
    const after = Date.now();
    check(x, 201); assert.deepEqual(Object.keys(x.body).sort(), ['expiresAt', 'sessionToken', 'success']);
    assert.equal(x.body.success, true); assert.match(x.body.sessionToken, /^[a-f0-9]{64}$/);
    setCookie(x, x.body.sessionToken);
    assert.ok(Date.parse(x.body.expiresAt) >= before + SESSION_TTL_MS - 1000);
    assert.ok(Date.parse(x.body.expiresAt) <= after + SESSION_TTL_MS + 1000);
    row = h.sqlite.prepare('SELECT * FROM login_sessions WHERE token_hash=?').get(hash(x.body.sessionToken));
    assert.equal(row.username, 'Alice'); assert.equal(row.expires_at, x.body.expiresAt);
    assert.equal(row.user_agent, null); assert.equal(row.device_name, null);
    assert.ok(h.sqlite.prepare('SELECT consumed_at FROM login_session_handoffs WHERE handoff_token_hash=?')
        .get(hash(first.body.handoffCode)).consumed_at);
    const y = await exchange(h, second.body.handoffCode); check(y, 201); setCookie(y, y.body.sessionToken);
    assert.equal(h.sqlite.prepare('SELECT username FROM login_sessions WHERE token_hash=?').get(hash(y.body.sessionToken)).username, 'Bob');
    const records = JSON.stringify([handoffs(h), sessions(h), h.state.calls]);
    for (const secret of [ALICE, BOB, first.body.handoffCode, second.body.handoffCode, x.body.sessionToken, y.body.sessionToken,
        'synthetic sensitive agent']) assert.ok(!records.includes(secret), 'only hashes and non-sensitive values are persisted/bound');
    assert.deepEqual(h.state.logs, []);
    // The new login session is independent once exchange committed.
    h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(ALICE));
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM login_sessions WHERE token_hash=?').get(hash(x.body.sessionToken)).n, 1);
}));

await test('invalid types and shapes match legacy 400 before DB, while trimmed case-sensitive hex works', () => withHarness(async h => {
    for (const body of [undefined, {}, [], { handoffCode: null }, { handoffCode: 7 },
        { handoffCode: 'g'.repeat(64) }, { handoffCode: 'a'.repeat(63) }, { handoffCode: 'a'.repeat(65) },
        { handoffCode: 'a'.repeat(31) + '\n' + 'a'.repeat(33) }]) {
        const r = await h.post(SESSION_EXCHANGE_PATH, { body }); check(r, 400, INVALID); noCookie(r);
    }
    assert.equal(h.state.calls.length, 0); assert.equal(h.state.inits, 0);
    const upper = 'AB'.repeat(32);
    h.sqlite.prepare('INSERT INTO login_session_handoffs(handoff_token_hash,session_token_hash,expires_at) VALUES(?,?,?)')
        .run(hash(upper), hash(ALICE), FUTURE);
    let r = await exchange(h, upper.toLowerCase()); check(r, 503, EXCHANGE_ERROR); noCookie(r);
    r = await exchange(h, ` \t${upper}\n `); check(r, 201); setCookie(r, r.body.sessionToken);
    const malformed = await h.post(SESSION_EXCHANGE_PATH, { rawBody: '{' });
    check(malformed, 400, { error: 'invalid body' }); noCookie(malformed);
    const jsonNull = await h.post(SESSION_EXCHANGE_PATH, { rawBody: 'null' });
    check(jsonNull, 400, { error: 'invalid body' }); noCookie(jsonNull);
}));

await test('guard rejects unauthorized and cookie CSRF origins; Bearer fallback and Cookie precedence match source', () => withHarness(async h => {
    for (const headers of [{}, { Cookie: cookie('invalid') }, { Cookie: cookie(ABSENT), Origin: ORIGIN },
        { Authorization: `Bearer ${ABSENT}` }, { 'X-Forged-Identity': 'Bob' }]) {
        const r = await h.post(SESSION_HANDOFF_PATH, { headers }); check(r, 401, UNAUTH); clearedCookie(r);
    }
    for (const origin of [undefined, 'null', 'https://evil.test', 'https://liuyanlin.wkjasdka.net']) {
        const before = h.state.calls.length;
        const r = await h.post(SESSION_HANDOFF_PATH, { headers: { Cookie: cookie(ALICE),
            ...(origin === undefined ? {} : { Origin: origin }), Authorization: `Bearer ${BOB}` } });
        check(r, 403, ORIGIN_ERROR); noCookie(r); assert.equal(h.state.calls.length, before);
    }
    let r = await issue(h, ALICE, { Origin: 'https://specialgo.net', Authorization: `Bearer ${BOB}` });
    check(r, 201); noCookie(r);
    assert.equal(handoffs(h).at(-1).session_token_hash, hash(ALICE));
    r = await h.post(SESSION_HANDOFF_PATH, { headers: { Authorization: `Bearer ${BOB}`, Origin: 'https://evil.test' } });
    check(r, 201); setCookie(r, BOB);
    assert.equal(handoffs(h).at(-1).session_token_hash, hash(BOB));
    assert.notEqual(h.sqlite.prepare('SELECT expires_at FROM login_sessions WHERE token_hash=?').get(hash(BOB)).expires_at, FUTURE);
}));

await test('exchange intentionally has no Origin guard; well-formed missing, expired, revoked and replayed codes are conservative 503', () => withHarness(async h => {
    let r = await exchange(h, ABSENT); check(r, 503, EXCHANGE_ERROR); noCookie(r);
    const issued = await issue(h); check(issued, 201);
    r = await exchange(h, issued.body.handoffCode, { Origin: 'https://evil.test', Cookie: cookie(BOB) });
    check(r, 201); setCookie(r, r.body.sessionToken);
    assert.equal(h.sqlite.prepare('SELECT username FROM login_sessions WHERE token_hash=?').get(hash(r.body.sessionToken)).username, 'Alice');
    const count = sessions(h).length;
    r = await exchange(h, issued.body.handoffCode); check(r, 503, EXCHANGE_ERROR); noCookie(r);
    assert.equal(sessions(h).length, count);
    const expired = await issue(h); check(expired, 201);
    h.sqlite.prepare('UPDATE login_session_handoffs SET expires_at=? WHERE handoff_token_hash=?').run(PAST, hash(expired.body.handoffCode));
    r = await exchange(h, expired.body.handoffCode); check(r, 503, EXCHANGE_ERROR); noCookie(r);
    assert.equal(h.sqlite.prepare('SELECT consumed_at FROM login_session_handoffs WHERE handoff_token_hash=?')
        .get(hash(expired.body.handoffCode)).consumed_at, null);
    const sourceExpired = await issue(h); check(sourceExpired, 201);
    h.sqlite.prepare('UPDATE login_sessions SET expires_at=? WHERE token_hash=?').run(PAST, hash(ALICE));
    r = await exchange(h, sourceExpired.body.handoffCode); check(r, 503, EXCHANGE_ERROR); noCookie(r);
    assert.equal(h.sqlite.prepare('SELECT consumed_at FROM login_session_handoffs WHERE handoff_token_hash=?')
        .get(hash(sourceExpired.body.handoffCode)).consumed_at, null);
    h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(ALICE));
    r = await exchange(h, sourceExpired.body.handoffCode); check(r, 503, EXCHANGE_ERROR); noCookie(r);
    assert.equal(sessions(h).length, count - 1);
}));

await test('source deletion, expiry, or identity change after guard but before insert rejects issuance atomically', async () => {
    for (const mode of ['delete', 'expire', 'boundary', 'change-identity']) await withHarness(async h => {
        let hookRan = false;
        h.state.beforeAll = sql => {
            if (!isInsertHandoff(sql)) return;
            hookRan = true;
            if (mode === 'delete') h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(ALICE));
            if (mode === 'expire') h.sqlite.prepare('UPDATE login_sessions SET expires_at=? WHERE token_hash=?').run(PAST, hash(ALICE));
            if (mode === 'boundary') h.sqlite.prepare("UPDATE login_sessions SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE token_hash=?").run(hash(ALICE));
            if (mode === 'change-identity') h.sqlite.prepare('UPDATE login_sessions SET username=? WHERE token_hash=?').run('Bob', hash(ALICE));
        };
        const r = await issue(h, ALICE); check(r, 401, UNAUTH); noCookie(r);
        assert.equal(hookRan, true); assert.equal(handoffs(h).length, 0);
        const call = h.state.calls.find(call => isInsertHandoff(call.sql));
        assert.ok(call); assert.match(call.sql, /source\.token_hash = \?2 AND source\.username = \?3/);
        assert.match(call.sql, /source\.expires_at > strftime/);
    });
});

await test('Bearer migration may stage its legacy cookie even if issuance later loses revocation race', () => withHarness(async h => {
    h.state.beforeAll = sql => {
        if (isInsertHandoff(sql)) h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(BOB));
    };
    const r = await h.post(SESSION_HANDOFF_PATH, { headers: { Authorization: `Bearer ${BOB}` } });
    check(r, 401, UNAUTH); setCookie(r, BOB);
    assert.equal(handoffs(h).length, 0);
}));

await test('source revocation immediately before the exchange batch prevents issuance', () => withHarness(async h => {
    const issued = await issue(h); check(issued, 201);
    let hookRan = false;
    h.state.beforeBatch = () => {
        hookRan = true;
        h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(ALICE));
    };
    const r = await exchange(h, issued.body.handoffCode);
    check(r, 503, EXCHANGE_ERROR); noCookie(r);
    assert.equal(hookRan, true); assert.equal(handoffs(h).length, 0);
    assert.equal(sessions(h).length, 1);
    assert.equal(sessions(h)[0].username, 'Bob');
}));

await test('concurrent in-process Express exchanges issue exactly one session', () => withHarness(async h => {
    const issued = await issue(h); check(issued, 201);
    const results = await Promise.all(Array.from({ length: 12 }, () => exchange(h, issued.body.handoffCode)));
    assert.equal(results.filter(r => r.status === 201).length, 1);
    assert.equal(results.filter(r => r.status === 503).length, 11);
    for (const r of results) {
        if (r.status === 201) { check(r, 201); setCookie(r, r.body.sessionToken); }
        else { check(r, 503, EXCHANGE_ERROR); noCookie(r); }
    }
    assert.equal(sessions(h).length, 3);
    assert.ok(handoffs(h)[0].consumed_at);
}));

await test('guard, insert and exchange database failures are generic and never leak exception data', async () => {
    for (const mode of ['init', 'guard-prepare', 'guard-all', 'guard-malformed', 'insert-prepare', 'insert-bind',
        'insert-all', 'insert-constraint', 'insert-malformed']) await withHarness(async h => {
        if (mode === 'init') h.state.failInit = true;
        if (mode === 'guard-prepare') h.state.failPrepare = sql => !isInsertHandoff(sql);
        if (mode === 'guard-all') h.state.failAll = sql => !isInsertHandoff(sql);
        if (mode === 'guard-malformed') h.state.overrideAll = (sql, rows) => !isInsertHandoff(sql) ? { success: false, results: rows } : null;
        if (mode === 'insert-prepare') h.state.failPrepare = isInsertHandoff;
        if (mode === 'insert-bind') h.state.failBind = isInsertHandoff;
        if (mode === 'insert-all') h.state.failAll = isInsertHandoff;
        if (mode === 'insert-constraint') h.sqlite.exec("CREATE TRIGGER fail_handoff BEFORE INSERT ON login_session_handoffs BEGIN SELECT RAISE(ABORT, 'synthetic private failure'); END");
        if (mode === 'insert-malformed') h.state.overrideAll = (sql, rows) => isInsertHandoff(sql) ? { success: true, results: [{}] } : null;
        const r = await issue(h); check(r, 503, mode.startsWith('guard') || mode === 'init' ? GUARD_ERROR : ISSUE_ERROR); noCookie(r);
        if (mode !== 'insert-malformed') assert.equal(handoffs(h).length, 0);
        assert.ok(h.state.logs.length); assert.ok(!JSON.stringify([r.body, h.state.logs]).includes(h.state.secret));
        assert.ok(!JSON.stringify([r.body, h.state.logs]).includes(ALICE));
    });
    for (const mode of ['init', 'prepare', 'batch-before', 'batch-step0', 'batch-step1', 'batch-step2', 'batch-ambiguous',
        'malformed-expiry', 'malformed-username', 'cookie-throws', 'json-throws']) await withHarness(async h => {
        const ticket = await issue(h); check(ticket, 201);
        if (mode === 'init') h.state.failInit = true;
        if (mode === 'prepare') h.state.failPrepare = () => true;
        if (mode === 'batch-before') h.state.failBeforeBatch = true;
        if (mode.startsWith('batch-step')) h.state.batchFailAt = Number(mode.at(-1));
        if (mode === 'batch-ambiguous') h.state.failAfterCommit = true;
        if (mode === 'malformed-expiry') h.state.overrideBatch = results => {
            results[0].results[0].expires_at = h.state.secret; return results;
        };
        if (mode === 'malformed-username') h.state.overrideBatch = results => {
            results[0].results[0].username = null; return results;
        };
        if (mode === 'cookie-throws') h.state.failCookieAfterSet = true;
        if (mode === 'json-throws') h.state.failSuccessJson = true;
        const r = await exchange(h, ticket.body.handoffCode); check(r, 503, EXCHANGE_ERROR); noCookie(r);
        if (['batch-ambiguous', 'malformed-expiry', 'malformed-username', 'cookie-throws', 'json-throws'].includes(mode)) {
            assert.ok(handoffs(h)[0].consumed_at); assert.equal(sessions(h).length, 3);
        } else {
            assert.equal(handoffs(h)[0].consumed_at, null); assert.equal(sessions(h).length, 2);
        }
        assert.ok(h.state.logs.length);
        const exposed = JSON.stringify([r.body, r.headers, h.state.logs]);
        for (const secret of [h.state.secret, ALICE, ticket.body.handoffCode]) assert.ok(!exposed.includes(secret));
    });
});

await test('registration requires actual storage and explicit readiness dependencies', () => {
    assert.throws(() => registerAccountHandoffRoutes(), TypeError);
    assert.throws(() => registerAccountHandoffRoutes(express(), { db: { prepare() {} } }), TypeError);
    assert.throws(() => registerAccountHandoffRoutes(express(), { db: { prepare() {}, batch() {} } }), TypeError);
});
