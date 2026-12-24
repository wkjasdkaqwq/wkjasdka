// Local-only real Express handlers and in-memory SQLite. Synthetic in-process
// IncomingMessage/ServerResponse streams: no listening socket or network I/O.
// Run: node --no-warnings --test script/cloudflare/api-migration-test/ported/community-sso-http.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex } from 'node:stream';
import { registerCommunitySsoHttpRoutes } from './community-sso-http.mjs';

const require = createRequire(new URL('../../../render/package.json', import.meta.url));
const express = require('express');
const legacy = require('./community-sso.js');
const schema = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const hash = value => createHash('sha256').update(value).digest('hex');
const challenge = value => createHash('sha256').update(value).digest('base64url');
const TOKEN = 'c'.repeat(64), STATE = 'S'.repeat(43), VERIFIER = 'V'.repeat(43);
const FUTURE = '2099-01-01T00:00:00.000Z', PAST = '2000-01-01T00:00:00.000Z';
const STATE_NAME = 'wkjasdka_community_sso_state', VERIFIER_NAME = 'wkjasdka_community_sso_verifier';
const CLIENTS = [
    { id: legacy.COMMUNITY_SSO_CLIENT_ID, callback: legacy.COMMUNITY_SSO_CALLBACK_URL,
        internal: '/api/sso/community/callback', result: legacy.COMMUNITY_URL },
    { id: legacy.COMMUNITY_CONNECT_SSO_CLIENT_ID, callback: legacy.COMMUNITY_CONNECT_SSO_CALLBACK_URL,
        internal: '/api/sso/community/connect-callback', result: legacy.CONNECT_URL }
];
const sensitive = `secret-${TOKEN}-${STATE}-${VERIFIER}`;

// Deliberately models D1's atomic ordered batch and throws injected failures
// both before and after commit. This is not proof of actual D1 semantics.
function adapter(sqlite, s) {
    return {
        prepare(sql) {
            if (s.failure === 'prepare') throw Error(sensitive);
            return { bind(...params) {
                if (s.failure === 'bind') throw Error(sensitive);
                const kind = /INSERT INTO community_sso_codes/i.test(sql) ? 'issue'
                    : /SELECT source\.token_hash/i.test(sql) ? 'source'
                        : /SELECT code_challenge FROM community_sso_codes/i.test(sql) ? 'preflight' : 'batch';
                s.calls.push({ sql, params, kind });
                return { sql, params, kind,
                    async all() {
                        if (s.failure === kind) throw Error(sensitive);
                        if (kind === 'issue' && s.beforeIssue) { const fn = s.beforeIssue; s.beforeIssue = null; fn(); }
                        if (kind === 'source' && s.badSource) return { success: true, results: [s.badSource] };
                        const results = sqlite.prepare(sql).all(...params);
                        if (kind === 'issue' && s.failure === 'issueAfter') throw Error(sensitive);
                        if (kind === 'issue' && s.failure === 'issueMalformed') return { success: true, results: [{ code_hash: 'wrong' }] };
                        if (kind === 'issue' && s.failure === 'issueUnsuccessful') return { success: false, results };
                        if (kind === 'source' && s.failure === 'sourceMalformed') return { success: true, results: {} };
                        return { success: true, results };
                    },
                    async first() {
                        if (s.failure === 'preflight') throw Error(sensitive);
                        return sqlite.prepare(sql).get(...params) ?? null;
                    }
                };
            } };
        },
        async batch(statements) {
            s.batches++;
            if (s.failure === 'batchBefore') throw Error(sensitive);
            if (s.beforeBatch) { const fn = s.beforeBatch; s.beforeBatch = null; fn(); }
            sqlite.exec('BEGIN IMMEDIATE');
            try {
                const results = statements.map((stmt, i) => {
                    if (s.failure === 'batchDuring' && i === 1) throw Error(sensitive);
                    return { success: true, results: sqlite.prepare(stmt.sql).all(...stmt.params) };
                });
                sqlite.exec('COMMIT');
                if (s.failure === 'batchAfter') throw Error(sensitive);
                if (s.failure === 'batchMalformed') return [{ success: true }];
                return results;
            } catch (e) {
                if (sqlite.isTransaction) sqlite.exec('ROLLBACK');
                throw e;
            }
        }
    };
}
class MemorySocket extends Duplex {
    constructor() { super(); this.chunks = []; this.encrypted = false; }
    _read() {}
    _write(chunk, _encoding, callback) { this.chunks.push(Buffer.from(chunk)); callback(); }
}
function request(app, path, { cookie, authorization, method = 'GET' } = {}) {
    return new Promise((resolve, reject) => {
        const socket = new MemorySocket();
        socket.on('error', reject);
        const req = new IncomingMessage(socket);
        req.method = method; req.url = path; req.httpVersion = '1.1'; req.httpVersionMajor = 1; req.httpVersionMinor = 1;
        req.headers = { host: 'local.invalid' };
        if (cookie !== undefined) req.headers.cookie = cookie;
        if (authorization !== undefined) req.headers.authorization = authorization;
        req.push(null);
        const res = new ServerResponse(req);
        res.assignSocket(socket);
        res.on('error', reject);
        res.on('finish', () => {
            const wire = Buffer.concat(socket.chunks).toString('utf8');
            const body = wire.slice(wire.indexOf('\r\n\r\n') + 4);
            const headers = res.getHeaders();
            const setCookie = headers['set-cookie'];
            const cookies = setCookie === undefined ? [] : Array.isArray(setCookie) ? setCookie : [setCookie];
            resolve({ status: res.statusCode, headers, body, cookies });
        });
        app(req, res);
    });
}
function setup() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys=ON'); sqlite.exec(schema);
    sqlite.prepare('INSERT INTO login_users(username,password_salt,password_hash) VALUES(?,?,?)').run('Alice', 'salt', 'hash');
    sqlite.prepare('INSERT INTO login_users(username,password_salt,password_hash) VALUES(?,?,?)').run('Bob', 'salt', 'hash');
    sqlite.prepare('INSERT INTO login_sessions(token_hash,username,expires_at) VALUES(?,?,?)').run(hash(TOKEN), 'Alice', FUTURE);
    const state = { calls: [], batches: 0, inits: 0 };
    const db = adapter(sqlite, state);
    const app = express();
    // Force an alternate parser: the route must independently reject pollution.
    app.set('query parser', 'extended');
    app.use((_req, res, next) => {
        if (state.failSessionCookie) {
            const original = res.cookie;
            res.cookie = function (...args) {
                original.apply(this, args);
                if (args[0] === 'wkjasdka_community_session') throw Error(sensitive);
                return this;
            };
        }
        if (state.failRedirect) {
            const original = res.redirect;
            res.redirect = function (...args) {
                if (args[0] === 303) throw Error(sensitive);
                return original.apply(this, args);
            };
        }
        next();
    });
    registerCommunitySsoHttpRoutes(app, { db, ensureDatabaseInitialized: async () => {
        state.inits++; if (state.failure === 'init') throw Error(sensitive);
    } });
    return { sqlite, state, request: (path, options) => request(app, path, options), close: () => sqlite.close() };
}
const withHarness = fn => async () => { const h = setup(); try { await fn(h); } finally { h.close(); } };
const accountCookie = token => `specialgo_session=${token}`;
const ssoCookies = (state = STATE, verifier = VERIFIER) => `${STATE_NAME}=${state}; ${VERIFIER_NAME}=${verifier}`;
function authorizeUrl(client = CLIENTS[0], options = {}) {
    const q = new URLSearchParams({ client_id: client.id, redirect_uri: client.callback, state: STATE,
        code_challenge: challenge(VERIFIER), code_challenge_method: 'S256', ...options });
    return `/api/sso/community/authorize?${q}`;
}
function callbackUrl(client, code, state = STATE) {
    return `${client.internal}?${new URLSearchParams({ code, state })}`;
}
function standardHeaders(r, callback = false) {
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
    if (callback) assert.equal(r.headers.pragma, 'no-cache');
}
function checkCookie(cookie, name, { path, domain, clear = false }) {
    assert.match(cookie, new RegExp(`^${name}=`));
    assert.ok(cookie.includes(`Path=${path}`));
    assert.match(cookie, /; HttpOnly(?:;|$)/); assert.match(cookie, /; Secure(?:;|$)/);
    assert.match(cookie, /; SameSite=Lax(?:;|$)/);
    if (domain) assert.ok(cookie.includes(`Domain=${domain}`));
    else assert.doesNotMatch(cookie, /; Domain=/i);
    if (clear) { assert.match(cookie, new RegExp(`^${name}=;`)); assert.match(cookie, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/); }
}
function counts(h) {
    return {
        codes: h.sqlite.prepare('SELECT count(*) AS n FROM community_sso_codes').get().n,
        sessions: h.sqlite.prepare('SELECT count(*) AS n FROM community_sessions').get().n,
        consumed: h.sqlite.prepare('SELECT count(*) AS n FROM community_sso_codes WHERE consumed_at IS NOT NULL').get().n
    };
}
async function issue(h, client = CLIENTS[0]) {
    const r = await h.request(authorizeUrl(client), { cookie: accountCookie(TOKEN) });
    assert.equal(r.status, 302); standardHeaders(r);
    const destination = new URL(r.headers.location);
    assert.equal(`${destination.origin}${destination.pathname}`, client.callback);
    assert.equal(destination.searchParams.get('state'), STATE);
    const code = destination.searchParams.get('code');
    assert.match(code, /^[a-f0-9]{64}$/); assert.equal([...destination.searchParams.keys()].length, 2);
    return { r, code };
}

test('both clients issue securely, redeem through their mapped internal callback, and preserve all cookie attributes', withHarness(async h => {
    const outputs = [];
    for (const client of CLIENTS) {
        const { code } = await issue(h, client); outputs.push(code);
        const codeRow = h.sqlite.prepare('SELECT * FROM community_sso_codes WHERE code_hash=?').get(hash(code));
        assert.ok(codeRow); assert.equal(codeRow.state_hash, hash(STATE)); assert.equal(codeRow.code_challenge, challenge(VERIFIER));
        assert.equal(codeRow.client_id, client.id); assert.equal(codeRow.redirect_uri, client.callback);
        assert.equal(codeRow.source_session_hash, hash(TOKEN));
        assert.equal(Date.parse(codeRow.expires_at) - Date.parse(codeRow.created_at), 60000);
        const callback = await h.request(callbackUrl(client, code), { cookie: ssoCookies() });
        assert.equal(callback.status, 303); standardHeaders(callback, true);
        assert.equal(callback.headers.location, client.result); assert.equal(callback.cookies.length, 3);
        checkCookie(callback.cookies[0], 'wkjasdka_community_session', { path: '/' });
        checkCookie(callback.cookies[1], STATE_NAME, { path: '/community/sso/callback', clear: true });
        checkCookie(callback.cookies[2], VERIFIER_NAME, { path: '/community/sso/callback', clear: true });
        assert.match(callback.cookies[0], /; Max-Age=\d+/); assert.match(callback.cookies[0], /; Expires=/);
        const session = callback.cookies[0].split(';')[0].split('=')[1];
        assert.match(session, /^[a-f0-9]{64}$/);
        const sessionRow = h.sqlite.prepare('SELECT * FROM community_sessions WHERE token_hash=?').get(hash(session));
        assert.equal(sessionRow.username, 'Alice'); assert.equal(sessionRow.source_session_hash, hash(TOKEN));
        assert.equal(sessionRow.expires_at, FUTURE);
        const serialized = JSON.stringify([codeRow, sessionRow, h.state.calls]);
        for (const secret of [code, STATE, VERIFIER, TOKEN, session]) assert.equal(serialized.includes(secret), false);
    }
    assert.notEqual(outputs[0], outputs[1]);
    assert.deepEqual(counts(h), { codes: 2, sessions: 2, consumed: 2 });
    assert.equal(h.state.calls.filter(c => c.kind === 'issue').length, 2);
    assert.ok(h.state.calls.filter(c => c.kind === 'issue').every(c => /INSERT INTO[\s\S]*SELECT[\s\S]*source\.username = \?7[\s\S]*source\.expires_at >/.test(c.sql)));
}));

test('actual domain router start and callback paths interoperate in-process for both clients', withHarness(async h => {
    const router = (await import('../../domain-router.js')).default;
    const seen = [];
    // The service-binding stub translates only to the in-process Express app.
    // Neither this test nor the router uses real fetch/network.
    const env = { API_WORKER_ENABLED: 'true', API_WORKER: { async fetch(req) {
        const url = new URL(req.url); seen.push(url.pathname);
        const reply = await h.request(url.pathname + url.search, { cookie: req.headers.get('cookie') || undefined });
        const headers = new Headers();
        for (const [name, value] of Object.entries(reply.headers)) {
            if (name === 'set-cookie') for (const cookie of reply.cookies) headers.append(name, cookie);
            else if (value !== undefined) headers.set(name, String(value));
        }
        return new Response(reply.body, { status: reply.status, headers });
    } } };
    for (const client of CLIENTS) {
        const origin = new URL(client.callback).origin;
        const start = await router.fetch(new Request(`${origin}/community/sso/start`), env);
        assert.equal(start.status, 302); assert.equal(start.headers.get('cache-control'), 'no-store');
        assert.equal(start.headers.get('referrer-policy'), 'no-referrer');
        const initial = start.headers.getSetCookie(); assert.equal(initial.length, 2);
        checkCookie(initial[0], STATE_NAME, { path: '/community/sso/callback' });
        checkCookie(initial[1], VERIFIER_NAME, { path: '/community/sso/callback' });
        for (const item of initial) assert.match(item, /; Max-Age=300(?:;|$)/);
        const cookieHeader = initial.map(c => c.split(';')[0]).join('; ');
        const cookies = Object.fromEntries(initial.map(c => c.split(';')[0].split('=')));
        assert.match(cookies[STATE_NAME], /^[A-Za-z0-9_-]{43}$/);
        assert.match(cookies[VERIFIER_NAME], /^[A-Za-z0-9_-]{43}$/);
        assert.notEqual(cookies[STATE_NAME], cookies[VERIFIER_NAME]);
        const authorize = new URL(start.headers.get('location'));
        assert.equal(authorize.origin, 'https://specialgo.net');
        assert.equal(authorize.pathname, '/api/sso/community/authorize');
        assert.equal(authorize.searchParams.get('client_id'), client.id);
        assert.equal(authorize.searchParams.get('redirect_uri'), client.callback);
        assert.equal(authorize.searchParams.get('state'), cookies[STATE_NAME]);
        assert.equal(authorize.searchParams.get('code_challenge'), challenge(cookies[VERIFIER_NAME]));
        assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
        const issued = await router.fetch(new Request(authorize, { headers: { Cookie: accountCookie(TOKEN) } }), env);
        assert.equal(issued.status, 302);
        const callback = new URL(issued.headers.get('location'));
        assert.equal(`${callback.origin}${callback.pathname}`, client.callback);
        const completed = await router.fetch(new Request(callback, { headers: { Cookie: cookieHeader } }), env);
        assert.equal(completed.status, 303); assert.equal(completed.headers.get('location'), client.result);
        const setCookies = completed.headers.getSetCookie(); assert.equal(setCookies.length, 3);
        checkCookie(setCookies[0], 'wkjasdka_community_session', { path: '/' });
        checkCookie(setCookies[1], STATE_NAME, { path: '/community/sso/callback', clear: true });
        checkCookie(setCookies[2], VERIFIER_NAME, { path: '/community/sso/callback', clear: true });
    }
    assert.deepEqual(seen, [
        '/api/sso/community/authorize', CLIENTS[0].internal,
        '/api/sso/community/authorize', CLIENTS[1].internal
    ]);
}));

test('strict client, redirect, S256 and raw query pollution rejection precedes database work', withHarness(async h => {
    const invalid = [
        authorizeUrl(CLIENTS[0], { redirect_uri: CLIENTS[1].callback }),
        authorizeUrl(CLIENTS[1], { redirect_uri: CLIENTS[0].callback }),
        authorizeUrl(CLIENTS[0], { client_id: '__proto__' }),
        authorizeUrl(CLIENTS[0], { redirect_uri: CLIENTS[0].callback + '?x=1' }),
        authorizeUrl(CLIENTS[0], { redirect_uri: 'https://liuyanlin.wkjasdka.net.evil.test/community/sso/callback' }),
        authorizeUrl(CLIENTS[0], { redirect_uri: 'https://liuyanlin.wkjasdka.net/community/sso/callback/' }),
        authorizeUrl(CLIENTS[0], { code_challenge_method: 'plain' }),
        authorizeUrl(CLIENTS[0], { state: STATE + '\n' }),
        authorizeUrl(CLIENTS[0], { code_challenge: 'x' }),
        authorizeUrl() + '&client_id=wkjasdka-community',
        authorizeUrl() + '&%73tate=' + STATE,
        authorizeUrl() + '&state%5B%5D=' + STATE,
        authorizeUrl() + '&unexpected=1',
        '/api/sso/community/authorize?client_id=wkjasdka-community'
    ];
    for (const path of invalid) {
        const r = await h.request(path, { cookie: accountCookie(TOKEN) });
        assert.equal(r.status, 400, path); standardHeaders(r); assert.equal(r.cookies.length, 0);
    }
    assert.equal(h.state.inits, 0); assert.equal(h.state.calls.length, 0);
    assert.deepEqual(counts(h), { codes: 0, sessions: 0, consumed: 0 });
}));

test('no login, malformed/duplicate and expired or absent account sessions redirect as legacy without issuing', withHarness(async h => {
    for (const client of CLIENTS) {
        for (const cookie of [undefined, accountCookie('bad'), accountCookie('a'.repeat(64)),
            `${accountCookie(TOKEN)}; ${accountCookie(TOKEN)}`]) {
            const r = await h.request(authorizeUrl(client), { cookie, authorization: `Bearer ${TOKEN}` });
            assert.equal(r.status, 302); standardHeaders(r);
            assert.equal(r.headers.location, `https://specialgo.net/specialgo.html?next=${client.id}`);
            assert.equal(r.cookies.length, 1);
            checkCookie(r.cookies[0], 'specialgo_session', { path: '/', domain: '.specialgo.net', clear: true });
        }
        h.sqlite.prepare('UPDATE login_sessions SET expires_at=? WHERE token_hash=?').run(PAST, hash(TOKEN));
        const r = await h.request(authorizeUrl(client), { cookie: accountCookie(TOKEN) });
        assert.equal(r.status, 302); assert.equal(r.headers.location, `https://specialgo.net/specialgo.html?next=${client.id}`);
        h.sqlite.prepare('UPDATE login_sessions SET expires_at=? WHERE token_hash=?').run(FUTURE, hash(TOKEN));
    }
    assert.deepEqual(counts(h), { codes: 0, sessions: 0, consumed: 0 });
}));

test('source deletion, expiry, or identity reassignment after preflight prevents issuance', withHarness(async h => {
    for (const mutate of [
        () => h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(TOKEN)),
        () => h.sqlite.prepare('UPDATE login_sessions SET expires_at=? WHERE token_hash=?').run(PAST, hash(TOKEN)),
        () => h.sqlite.prepare('UPDATE login_sessions SET username=? WHERE token_hash=?').run('Bob', hash(TOKEN))
    ]) {
        h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(TOKEN));
        h.sqlite.prepare('INSERT INTO login_sessions(token_hash,username,expires_at) VALUES(?,?,?)').run(hash(TOKEN), 'Alice', FUTURE);
        h.state.beforeIssue = mutate;
        const r = await h.request(authorizeUrl(), { cookie: accountCookie(TOKEN) });
        assert.equal(r.status, 503); standardHeaders(r); assert.equal(r.headers.location, undefined);
        assert.deepEqual(counts(h), { codes: 0, sessions: 0, consumed: 0 });
    }
}));

test('invalid, duplicate and polluted callback inputs clear exactly the two host-only cookies with no write', withHarness(async h => {
    const { code } = await issue(h);
    const valid = callbackUrl(CLIENTS[0], code);
    const cases = [
        [valid, undefined], [valid, ssoCookies('X'.repeat(43))], [valid, ssoCookies(STATE, 'x')],
        [valid, `${ssoCookies()}; ${STATE_NAME}=${STATE}`], [valid, `${ssoCookies()}; ${VERIFIER_NAME}=${VERIFIER}`],
        [valid + '&state=' + STATE, ssoCookies()], [valid + '&code%5B%5D=' + code, ssoCookies()],
        [valid + '&anything=1', ssoCookies()], [callbackUrl(CLIENTS[0], code + '\n'), ssoCookies()],
        [CLIENTS[0].internal + '?state=' + STATE, ssoCookies()]
    ];
    const inits = h.state.inits;
    for (const [path, cookie] of cases) {
        const r = await h.request(path, { cookie }); assert.equal(r.status, 400);
        standardHeaders(r, true); assert.equal(r.cookies.length, 2);
        checkCookie(r.cookies[0], STATE_NAME, { path: '/community/sso/callback', clear: true });
        checkCookie(r.cookies[1], VERIFIER_NAME, { path: '/community/sso/callback', clear: true });
    }
    assert.equal(h.state.inits, inits); assert.equal(h.state.batches, 0);
    assert.deepEqual(counts(h), { codes: 1, sessions: 0, consumed: 0 });
}));

test('missing code and incorrect PKCE are 401; bound mismatches, expired and replay fail closed', withHarness(async h => {
    const { code } = await issue(h);
    for (const [path, cookie] of [
        [callbackUrl(CLIENTS[0], 'd'.repeat(64)), ssoCookies()],
        [callbackUrl(CLIENTS[0], code), ssoCookies(STATE, 'W'.repeat(43))]
    ]) {
        const r = await h.request(path, { cookie }); assert.equal(r.status, 401); assert.equal(r.cookies.length, 2); standardHeaders(r, true);
        assert.deepEqual(counts(h), { codes: 1, sessions: 0, consumed: 0 });
    }
    for (const [path, cookie] of [
        [callbackUrl(CLIENTS[0], code, 'T'.repeat(43)), ssoCookies('T'.repeat(43))],
        [callbackUrl(CLIENTS[1], code), ssoCookies()]
    ]) {
        const r = await h.request(path, { cookie }); assert.equal(r.status, 503); assert.equal(r.cookies.length, 0);
        assert.deepEqual(counts(h), { codes: 1, sessions: 0, consumed: 0 });
    }
    h.sqlite.prepare('UPDATE community_sso_codes SET expires_at=?').run(PAST);
    let r = await h.request(callbackUrl(CLIENTS[0], code), { cookie: ssoCookies() });
    assert.equal(r.status, 503); assert.deepEqual(counts(h), { codes: 1, sessions: 0, consumed: 0 });
    h.sqlite.prepare('UPDATE community_sso_codes SET expires_at=?').run(FUTURE);
    h.sqlite.prepare('UPDATE login_sessions SET expires_at=?').run(PAST);
    r = await h.request(callbackUrl(CLIENTS[0], code), { cookie: ssoCookies() });
    assert.equal(r.status, 503); assert.deepEqual(counts(h), { codes: 1, sessions: 0, consumed: 0 });
    h.sqlite.prepare('UPDATE login_sessions SET expires_at=?').run(FUTURE);
    r = await h.request(callbackUrl(CLIENTS[0], code), { cookie: ssoCookies() }); assert.equal(r.status, 303);
    r = await h.request(callbackUrl(CLIENTS[0], code), { cookie: ssoCookies() }); assert.equal(r.status, 503);
    assert.equal(r.cookies.length, 0); assert.deepEqual(counts(h), { codes: 1, sessions: 1, consumed: 1 });
}));

test('runtime clock ahead of DB can fail closed after a committed exchange', withHarness(async h => {
    const { code } = await issue(h);
    const now = Date.now;
    try {
        // SQLite uses its independent real clock; move only the runtime clock.
        Date.now = () => Date.parse('2100-01-01T00:00:00.000Z');
        const r = await h.request(callbackUrl(CLIENTS[0], code), { cookie: ssoCookies() });
        assert.equal(r.status, 503); standardHeaders(r, true);
        assert.equal(r.cookies.length, 0); assert.equal(r.headers.location, undefined);
        assert.deepEqual(counts(h), { codes: 1, sessions: 1, consumed: 1 });
    } finally { Date.now = now; }
}));

test('revocation and PKCE changes between exchange preflight and batch do not create sessions', withHarness(async h => {
    let { code } = await issue(h);
    h.state.beforeBatch = () => h.sqlite.prepare('UPDATE community_sso_codes SET code_challenge=?').run(challenge('W'.repeat(43)));
    let r = await h.request(callbackUrl(CLIENTS[0], code), { cookie: ssoCookies() });
    assert.equal(r.status, 503); assert.deepEqual(counts(h), { codes: 1, sessions: 0, consumed: 0 });
    ({ code } = await issue(h));
    h.state.beforeBatch = () => h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(TOKEN));
    r = await h.request(callbackUrl(CLIENTS[0], code), { cookie: ssoCookies() });
    assert.equal(r.status, 503); assert.equal(r.cookies.length, 0);
    assert.deepEqual(counts(h), { codes: 0, sessions: 0, consumed: 0 });
}));

test('authorization failures are silent 503, including unknown commit; old codes are not cleaned', withHarness(async h => {
    // Seed expired/consumed rows: this experiment intentionally does not delete them.
    h.sqlite.prepare(`INSERT INTO community_sso_codes(code_hash,state_hash,code_challenge,client_id,redirect_uri,source_session_hash,expires_at,consumed_at)
        VALUES(?,?,?,?,?,?,?,?)`).run('seed', hash(STATE), challenge(VERIFIER), CLIENTS[0].id, CLIENTS[0].callback, hash(TOKEN), PAST, PAST);
    const logged = []; const previous = console.error; console.error = (...args) => logged.push(args);
    try {
        for (const failure of ['init', 'prepare', 'bind', 'source', 'sourceMalformed', 'issue']) {
            h.state.failure = failure;
            const r = await h.request(authorizeUrl(), { cookie: accountCookie(TOKEN) });
            assert.equal(r.status, 503, failure); standardHeaders(r);
            assert.equal(r.headers.location, undefined); assert.equal(r.cookies.length, 0);
            assert.equal(r.body.includes(sensitive), false); assert.deepEqual(counts(h), { codes: 1, sessions: 0, consumed: 1 });
        }
        h.state.failure = null; h.state.badSource = { token_hash: hash(TOKEN), username: 'Alice', expires_at: 'bad' };
        assert.equal((await h.request(authorizeUrl(), { cookie: accountCookie(TOKEN) })).status, 503);
        h.state.badSource = null;
        for (const failure of ['issueAfter', 'issueMalformed', 'issueUnsuccessful']) {
            const before = counts(h).codes; h.state.failure = failure;
            const r = await h.request(authorizeUrl(), { cookie: accountCookie(TOKEN) });
            assert.equal(r.status, 503); assert.equal(r.headers.location, undefined); assert.equal(r.cookies.length, 0);
            assert.equal(counts(h).codes, before + 1, '503 can follow a committed but undisclosed code');
        }
        assert.equal(logged.length, 0);
    } finally { console.error = previous; }
}));

test('batch/preflight/init failures stay silent; rollback and unknown commit have explicit side effects', withHarness(async h => {
    const logged = []; const previous = console.error; console.error = (...args) => logged.push(args);
    try {
        for (const failure of ['init', 'prepare', 'bind', 'preflight', 'batchBefore', 'batchDuring', 'batchAfter', 'batchMalformed']) {
            h.state.failure = null; const { code } = await issue(h);
            const before = counts(h); h.state.failure = failure;
            const r = await h.request(callbackUrl(CLIENTS[0], code), { cookie: ssoCookies() });
            assert.equal(r.status, 503, failure); standardHeaders(r, true);
            assert.equal(r.cookies.length, 0); assert.equal(r.headers.location, undefined);
            assert.equal(r.body.includes(sensitive), false);
            const after = counts(h);
            if (failure === 'batchAfter' || failure === 'batchMalformed') {
                assert.equal(after.sessions, before.sessions + 1); assert.equal(after.consumed, before.consumed + 1);
            } else assert.deepEqual(after, before, `must roll back/no writes: ${failure}`);
        }
        assert.equal(logged.length, 0);
    } finally { console.error = previous; }
}));

test('callback response failures remove any staged session cookie and report an ambiguous commit', withHarness(async h => {
    for (const fault of ['failSessionCookie', 'failRedirect']) {
        const { code } = await issue(h);
        const before = counts(h);
        h.state[fault] = true;
        const r = await h.request(callbackUrl(CLIENTS[0], code), { cookie: ssoCookies() });
        h.state[fault] = false;
        assert.equal(r.status, 503); standardHeaders(r, true);
        assert.equal(r.cookies.length, 0); assert.equal(r.headers.location, undefined);
        const after = counts(h);
        assert.equal(after.sessions, before.sessions + 1);
        assert.equal(after.consumed, before.consumed + 1);
        assert.equal(r.body.includes(sensitive), false);
    }
}));
