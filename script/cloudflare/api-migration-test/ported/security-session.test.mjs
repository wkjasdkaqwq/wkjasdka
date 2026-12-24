// Local isolated tests only: Node >= 22.5 (node:sqlite) and script/render's
// Express dependency required. Nothing is deployed, and no real D1 is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import {
    createSessionGuards, getRequestCookie, hashSessionToken,
    SESSION_COOKIE_NAME, COMMUNITY_SESSION_COOKIE, SESSION_TTL_MS,
    COMMUNITY_ORIGIN, CONNECT_ORIGIN, setSessionCookie, clearSessionCookie,
    setCommunitySessionCookie, clearCommunitySessionCookie
} from './security-session.mjs';

const require = createRequire(new URL('../../../render/package.json', import.meta.url));
const express = require('express');
const sourceSso = require('./community-sso.js');
const schema = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const hash = value => createHash('sha256').update(value, 'utf8').digest('hex');
const TOKENS = { aliceAccount: 'a'.repeat(64), aliceCommunity: 'b'.repeat(64),
    bobAccount: 'c'.repeat(64), bobCommunity: 'd'.repeat(64),
    uppercase: 'AB'.repeat(32), missing: '7'.repeat(64) };
const FUTURE = '2999-12-31T23:59:59.999Z';
const ACCOUNT_COOKIE = token => `${SESSION_COOKIE_NAME}=${token}`;
const COMMUNITY_COOKIE = token => `${COMMUNITY_SESSION_COOKIE}=${token}`;
const UNAUTH = { success: false, message: 'Unauthenticated' };
const ORIGIN_ERROR = { success: false, message: 'Request origin is not allowed.' };
const COMMUNITY_ERROR = { success: false, message: 'Community authentication is temporarily unavailable.' };
const ACCOUNT_ERROR = { success: false, message: '登录服务暂时不可用，请稍后重试。' };

function d1Adapter(sqlite, state) {
    return {
        prepare(sql) {
            if (state.prepareFailure) throw Error('private prepare error');
            return {
                bind(...values) {
                    assert.ok(values.every(v => v === null || typeof v === 'string' || typeof v === 'number'));
                    state.calls.push({ sql, values });
                    if (state.bindFailure) throw Error('private bind error');
                    return { async all() {
                        if (state.fail?.(sql, values)) throw Error('private query error');
                        if (state.override) return state.override(sql, values);
                        let results = sqlite.prepare(sql).all(...values);
                        if (state.mapRows) results = results.map(state.mapRows);
                        return { success: true, results, meta: {} };
                    } };
                }
            };
        }
    };
}
async function harness() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys=ON');
    sqlite.exec(schema);
    for (const username of ['Alice', 'Bob']) {
        sqlite.prepare('INSERT INTO login_users(username,password_salt,password_hash) VALUES(?,?,?)').run(username, 'salt', 'hash');
    }
    const addAccount = (token, username, expiry = FUTURE) => sqlite.prepare(
        'INSERT INTO login_sessions(token_hash,username,expires_at) VALUES(?,?,?)').run(hash(token), username, expiry);
    const addCommunity = (token, username, source, expiry = FUTURE) => sqlite.prepare(
        'INSERT INTO community_sessions(token_hash,username,source_session_hash,expires_at) VALUES(?,?,?,?)')
        .run(hash(token), username, hash(source), expiry);
    addAccount(TOKENS.aliceAccount, 'Alice');
    addAccount(TOKENS.bobAccount, 'Bob');
    addAccount(TOKENS.uppercase, 'Alice');
    addCommunity(TOKENS.aliceCommunity, 'Alice', TOKENS.aliceAccount);
    addCommunity(TOKENS.bobCommunity, 'Bob', TOKENS.bobAccount);
    addCommunity(TOKENS.uppercase, 'Alice', TOKENS.aliceAccount);
    sqlite.prepare("INSERT INTO community_account_links(username,link_method) VALUES('Alice','explicit_confirmation')").run();
    const state = { calls: [], initializations: 0, errors: [] };
    const db = d1Adapter(sqlite, state);
    const options = { db, ensureDatabaseInitialized: async () => {
        state.initializations++;
        if (state.initFailure) throw Error('private init error');
    }, onError: (label, error) => { state.errors.push([label, error.message]); if (state.logFailure) throw Error('log'); } };
    const guards = createSessionGuards(options);
    const otherInstance = createSessionGuards(options);
    const app = express();
    app.use(express.json());
    // Deliberately forge a session object before the guard. Guard must disregard it.
    app.use((req, _res, next) => {
        if (req.get('X-Forged-Identity')) {
            req.communitySession = { username: req.get('X-Forged-Identity'), community_registered: true, token_hash: 'forged' };
            req.loginSession = { username: req.get('X-Forged-Identity'), token_hash: 'forged' };
        }
        next();
    });
    const communityHandler = (req, res) => res.status(200).json(req.communitySession);
    const accountHandler = (req, res) => res.status(200).json(req.loginSession);
    app.all('/test/community', guards.requireCommunitySession, communityHandler);
    app.all('/test/registered', guards.requireRegisteredCommunitySession, communityHandler);
    app.all('/other/registered', otherInstance.requireRegisteredCommunitySession, communityHandler);
    app.all('/api/community/register', guards.requireCommunitySession, communityHandler);
    app.all('/test/account', guards.requireSession, accountHandler);
    app.get('/test/set-community-cookie', (_req, res) => {
        setCommunitySessionCookie(res, TOKENS.aliceCommunity, new Date(Date.now() + 60000).toISOString());
        res.json({ ok: true });
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    return {
        sqlite, db, state, addAccount, addCommunity,
        async request(path, { method = 'GET', cookie, authorization, origin, forged, body } = {}) {
            const headers = {};
            if (cookie !== undefined) headers.Cookie = cookie;
            if (authorization !== undefined) headers.Authorization = authorization;
            if (origin !== undefined) headers.Origin = origin;
            if (forged !== undefined) headers['X-Forged-Identity'] = forged;
            if (body !== undefined) headers['Content-Type'] = 'application/json';
            const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
            const text = await response.text();
            return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
        },
        async close() { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); sqlite.close(); }
    };
}
const useHarness = fn => async () => { const h = await harness(); try { await fn(h); } finally { await h.close(); } };
function check(res, status, body) {
    assert.equal(res.status, status);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    if (body !== undefined) assert.deepEqual(res.body, body);
}
function checkCleared(res, name, domain) {
    const cookie = res.headers.get('set-cookie');
    assert.ok(cookie, 'clear cookie is present');
    assert.match(cookie, new RegExp(`^${name}=;`));
    assert.match(cookie, /Path=\//);
    assert.match(cookie, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
    assert.match(cookie, /HttpOnly/); assert.match(cookie, /Secure/); assert.match(cookie, /SameSite=Lax/);
    if (domain) assert.match(cookie, /Domain=\.specialgo\.net/);
    else assert.doesNotMatch(cookie, /Domain=/i);
}

test('cookie parsing matches source, including duplicates, empty, encoded, quoted and equals boundaries', () => {
    assert.equal(COMMUNITY_SESSION_COOKIE, sourceSso.COMMUNITY_SESSION_COOKIE);
    for (const header of [
        '', '  ', 'a=1; wkjasdka_community_session= abcd  ; c=2',
        'wkjasdka_community_session=; wkjasdka_community_session=second',
        'wkjasdka_community_session=first;wkjasdka_community_session=second',
        'wkjasdka_community_session = a=b=c; x=y',
        'WKJASDKA_COMMUNITY_SESSION=x; wkjasdka_community_session="quoted"',
        'bad; wkjasdka_community_session=%61%62; =value',
        'wkjasdka_community_sessionx=wrong; wkjasdka_community_session=right'
    ]) {
        const req = { get: () => header, headers: { cookie: 'ignored=x' } };
        assert.equal(getRequestCookie(req, COMMUNITY_SESSION_COOKIE), sourceSso.getRequestCookie(req, COMMUNITY_SESSION_COOKIE));
        assert.equal(getRequestCookie({ headers: { cookie: header } }, COMMUNITY_SESSION_COOKIE), sourceSso.getRequestCookie({ headers: { cookie: header } }, COMMUNITY_SESSION_COOKIE));
    }
    assert.equal(getRequestCookie({ get: () => '', headers: { cookie: COMMUNITY_COOKIE('x') } }, COMMUNITY_SESSION_COOKIE), '');
    assert.equal(getRequestCookie({ headers: { cookie: COMMUNITY_COOKIE('first') + '; ' + COMMUNITY_COOKIE('second') } }, COMMUNITY_SESSION_COOKIE), 'first');
});

test('cookie setter and clearer exactly preserve host/domain, paths, flags and expiry semantics', () => {
    const calls = [];
    const res = { cookie: (...args) => calls.push(['set', ...args]), clearCookie: (...args) => calls.push(['clear', ...args]) };
    setSessionCookie(res, 'token'); clearSessionCookie(res);
    setCommunitySessionCookie(res, 'ctoken', '1970-01-01T00:00:00.000Z'); clearCommunitySessionCookie(res);
    assert.deepEqual(calls[0], ['set', SESSION_COOKIE_NAME, 'token', { domain: '.specialgo.net', path: '/', maxAge: SESSION_TTL_MS, httpOnly: true, secure: true, sameSite: 'lax' }]);
    assert.deepEqual(calls[1], ['clear', SESSION_COOKIE_NAME, { domain: '.specialgo.net', path: '/', httpOnly: true, secure: true, sameSite: 'lax' }]);
    assert.deepEqual(calls[2], ['set', COMMUNITY_SESSION_COOKIE, 'ctoken', { path: '/', maxAge: 0, httpOnly: true, secure: true, sameSite: 'lax' }]);
    assert.deepEqual(calls[3], ['clear', COMMUNITY_SESSION_COOKIE, { path: '/', httpOnly: true, secure: true, sameSite: 'lax' }]);
    const expiry = new Date(Date.now() + 30000).toISOString();
    setCommunitySessionCookie(res, 'ctoken', expiry);
    assert.ok(calls[4][3].maxAge > 29000 && calls[4][3].maxAge <= 30000);
});

test('Express serializes Community cookie host-only with matching security attributes', useHarness(async h => {
    const r = await h.request('/test/set-community-cookie');
    assert.equal(r.status, 200);
    const cookie = r.headers.get('set-cookie');
    assert.match(cookie, /^wkjasdka_community_session=b{64};/);
    assert.doesNotMatch(cookie, /Domain=/i);
    assert.match(cookie, /Max-Age=(59|60)/);
    assert.match(cookie, /Path=\/; Expires=.*; HttpOnly; Secure; SameSite=Lax/);
}));

test('SHA-256 hashes the raw token text and preserves case', async () => {
    for (const token of [TOKENS.aliceCommunity, TOKENS.uppercase, TOKENS.uppercase.toLowerCase()]) {
        assert.equal(await hashSessionToken(token), hash(token));
    }
    assert.notEqual(await hashSessionToken(TOKENS.uppercase), await hashSessionToken(TOKENS.uppercase.toLowerCase()));
});

test('anonymous, invalid and unknown Community tokens clear host-only cookie and never trust an identity', useHarness(async h => {
    for (const cookie of [undefined, COMMUNITY_COOKIE('bad'), COMMUNITY_COOKIE('a'.repeat(63)), COMMUNITY_COOKIE('a'.repeat(65)),
        COMMUNITY_COOKIE('g'.repeat(64)), COMMUNITY_COOKIE('"' + TOKENS.aliceCommunity + '"'),
        COMMUNITY_COOKIE('%62' + 'b'.repeat(63)), COMMUNITY_COOKIE(TOKENS.missing)]) {
        const response = await h.request('/test/registered', { cookie, forged: 'Alice', authorization: `Bearer ${TOKENS.aliceCommunity}` });
        check(response, 401, UNAUTH); checkCleared(response, COMMUNITY_SESSION_COOKIE, false);
    }
    assert.equal(h.state.calls.length, 1, 'only a syntactically valid missing token reaches D1');
    assert.equal(h.state.initializations, 1);
}));

test('duplicate cookies use first value; raw hex case matters; no bearer alternative for Community', useHarness(async h => {
    let r = await h.request('/test/community', { cookie: COMMUNITY_COOKIE('bad') + '; ' + COMMUNITY_COOKIE(TOKENS.aliceCommunity) });
    check(r, 401, UNAUTH);
    r = await h.request('/test/community', { cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity) + '; ' + COMMUNITY_COOKIE('bad') });
    check(r, 200); assert.equal(r.body.username, 'Alice');
    r = await h.request('/test/community', { cookie: COMMUNITY_COOKIE(TOKENS.uppercase) });
    check(r, 200); assert.equal(r.body.token_hash, hash(TOKENS.uppercase));
    r = await h.request('/test/community', { cookie: COMMUNITY_COOKIE(TOKENS.uppercase.toLowerCase()) });
    check(r, 401, UNAUTH);
    r = await h.request('/test/community', { authorization: `Bearer ${TOKENS.aliceCommunity}` });
    check(r, 401, UNAUTH);
}));

test('Community identity and strict boolean registration come only from D1; separate guards differ', useHarness(async h => {
    let r = await h.request('/test/registered', { cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity), forged: 'Bob' });
    check(r, 200, { username: 'Alice', expires_at: FUTURE, token_hash: hash(TOKENS.aliceCommunity), community_registered: true });
    assert.equal(typeof r.body.community_registered, 'boolean');
    assert.equal(r.headers.get('set-cookie'), null);
    r = await h.request('/test/community', { cookie: COMMUNITY_COOKIE(TOKENS.bobCommunity), forged: 'Alice' });
    check(r, 200, { username: 'Bob', expires_at: FUTURE, token_hash: hash(TOKENS.bobCommunity), community_registered: false });
    r = await h.request('/test/registered', { cookie: COMMUNITY_COOKIE(TOKENS.bobCommunity), forged: 'Alice' });
    check(r, 403, { success: false, registrationRequired: true, username: 'Bob', message: 'Complete your Community registration to continue.' });
    assert.equal(r.headers.get('set-cookie'), null);
    for (const registered of [true, false]) {
        h.state.mapRows = row => ({ ...row, community_registered: registered });
        r = await h.request('/test/registered', { cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity) });
        if (registered) check(r, 200); else check(r, 403, { success: false, registrationRequired: true, username: 'Alice', message: 'Complete your Community registration to continue.' });
    }
    for (const registered of ['1', '0', 2, null, undefined]) {
        h.state.mapRows = row => ({ ...row, community_registered: registered });
        r = await h.request('/test/registered', { cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity), forged: 'Alice' });
        check(r, 503, COMMUNITY_ERROR);
        assert.equal(r.headers.get('set-cookie'), null);
    }
}));

test('username returned by trusted database passes through verbatim without Unicode or syntax filtering', useHarness(async h => {
    // 0001 currently rejects Unicode usernames. This adapter-only override
    // tests guard behavior, NOT real Unicode support in that schema or D1.
    const databaseUsername = ' 张e\u0301🙂 ';
    h.state.mapRows = row => ({ ...row, username: databaseUsername });
    const r = await h.request('/test/registered?username=Bob', {
        method: 'POST', origin: COMMUNITY_ORIGIN, cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity),
        forged: 'Bob', body: { username: 'Bob', community_registered: true }
    });
    check(r, 200);
    assert.equal(r.body.username, databaseUsername);
    assert.equal(r.body.community_registered, true);
    assert.deepEqual(h.state.calls[0].values, [hash(TOKENS.aliceCommunity)]);
    assert.ok(!h.state.calls[0].values.includes(TOKENS.aliceCommunity));
}));

test('origin rules and precedence match Community source, including exact register path', useHarness(async h => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
        const r = await h.request('/test/community', { method, cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity), origin: 'https://evil.test' });
        check(r, 200);
    }
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        for (const origin of [undefined, 'null', 'https://evil.test', CONNECT_ORIGIN]) {
            const before = h.state.calls.length;
            const r = await h.request('/test/community', { method, origin, cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity) });
            check(r, 403, ORIGIN_ERROR); assert.equal(r.headers.get('set-cookie'), null); assert.equal(h.state.calls.length, before);
        }
        const r = await h.request('/test/community', { method, origin: COMMUNITY_ORIGIN, cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity) });
        check(r, 200);
    }
    let r = await h.request('/test/community', { method: 'POST', origin: 'https://evil.test' });
    check(r, 403, ORIGIN_ERROR); assert.equal(r.headers.get('set-cookie'), null);
    r = await h.request('/api/community/register?x=1', { method: 'POST', origin: CONNECT_ORIGIN, cookie: COMMUNITY_COOKIE(TOKENS.bobCommunity) });
    check(r, 200); assert.equal(r.body.username, 'Bob');
    r = await h.request('/api/community/register/', { method: 'POST', origin: CONNECT_ORIGIN, cookie: COMMUNITY_COOKIE(TOKENS.bobCommunity) });
    check(r, 403, ORIGIN_ERROR);
    r = await h.request('/api/community/register', { method: 'POST', origin: COMMUNITY_ORIGIN, cookie: COMMUNITY_COOKIE(TOKENS.bobCommunity) });
    check(r, 200);
}));

test('both Community and source expiry are strict, and deleting a source revokes Community', useHarness(async h => {
    const communityHash = hash(TOKENS.aliceCommunity);
    h.sqlite.prepare("UPDATE community_sessions SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE token_hash=?").run(communityHash);
    let r = await h.request('/test/registered', { cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity) });
    check(r, 401, UNAUTH); checkCleared(r, COMMUNITY_SESSION_COOKIE, false);
    h.sqlite.prepare('UPDATE community_sessions SET expires_at=? WHERE token_hash=?').run(FUTURE, communityHash);
    h.sqlite.prepare("UPDATE login_sessions SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE token_hash=?").run(hash(TOKENS.aliceAccount));
    r = await h.request('/test/community', { cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity) });
    check(r, 401, UNAUTH);
    h.sqlite.prepare('UPDATE login_sessions SET expires_at=? WHERE token_hash=?').run(FUTURE, hash(TOKENS.aliceAccount));
    r = await h.request('/test/community', { cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity) }); check(r, 200);
    h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(TOKENS.aliceAccount));
    assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM community_sessions WHERE token_hash=?').get(communityHash).n, 0);
    r = await h.request('/test/community', { cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity) });
    check(r, 401, UNAUTH); checkCleared(r, COMMUNITY_SESSION_COOKIE, false);
}));

test('orphaned source is rejected even if a hypothetical bad migration leaves a Community row', useHarness(async h => {
    // D1 normally enforces FK cascades; temporarily disable only in this local
    // SQLite fixture to prove the JOIN independently rejects dangling rows.
    h.sqlite.exec('PRAGMA foreign_keys=OFF');
    h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(TOKENS.aliceAccount));
    h.sqlite.exec('PRAGMA foreign_keys=ON');
    assert.equal(h.sqlite.prepare('SELECT COUNT(*) AS n FROM community_sessions WHERE token_hash=?').get(hash(TOKENS.aliceCommunity)).n, 1);
    const r = await h.request('/test/community', { cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity) });
    check(r, 401, UNAUTH); checkCleared(r, COMMUNITY_SESSION_COOKIE, false);
}));

test('Community rejects a mismatched source username as explicit hardening over Render', useHarness(async h => {
    h.sqlite.prepare('UPDATE community_sessions SET source_session_hash=? WHERE token_hash=?')
        .run(hash(TOKENS.bobAccount), hash(TOKENS.aliceCommunity));
    const r = await h.request('/test/community', { cookie: COMMUNITY_COOKIE(TOKENS.aliceCommunity), forged: 'Alice' });
    check(r, 401, UNAUTH); checkCleared(r, COMMUNITY_SESSION_COOKIE, false);
}));

test('separate guard instances observe shared revocation and registration changes, never a process cache', useHarness(async h => {
    const cookie = COMMUNITY_COOKIE(TOKENS.aliceCommunity);
    check(await h.request('/test/registered', { cookie }), 200);
    check(await h.request('/other/registered', { cookie }), 200);
    h.sqlite.prepare("DELETE FROM community_account_links WHERE username='Alice'").run();
    let r = await h.request('/other/registered', { cookie });
    check(r, 403, { success: false, registrationRequired: true, username: 'Alice', message: 'Complete your Community registration to continue.' });
    h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(TOKENS.aliceAccount));
    r = await h.request('/test/community', { cookie }); check(r, 401, UNAUTH);
    r = await h.request('/other/registered', { cookie }); check(r, 401, UNAUTH);
}));

test('database, initializer, adapter and type failures are 503 and do not clear cookies or accept forged identity', useHarness(async h => {
    const cookie = COMMUNITY_COOKIE(TOKENS.aliceCommunity);
    const modes = [
        () => { h.state.initFailure = true; }, () => { h.state.prepareFailure = true; },
        () => { h.state.bindFailure = true; }, () => { h.state.fail = () => true; },
        () => { h.state.override = () => ({ success: false, results: [] }); },
        () => { h.state.override = () => ({ success: true, results: null }); },
        () => { h.state.override = () => ({ success: true, results: [null] }); },
        () => { h.state.override = () => ({ success: true, results: [{}, {}] }); },
        () => { h.state.mapRows = row => ({ ...row, username: 123 }); },
        () => { h.state.mapRows = row => ({ ...row, expires_at: 'not a valid instant' }); },
        () => { h.state.mapRows = row => ({ ...row, expires_at: '2026-02-30T00:00:00.000Z' }); },
        () => { h.state.mapRows = row => ({ ...row, token_hash: hash(TOKENS.bobCommunity) }); }
    ];
    for (const configure of modes) {
        Object.assign(h.state, { initFailure: false, prepareFailure: false, bindFailure: false, fail: null, override: null, mapRows: null, logFailure: true });
        configure();
        const r = await h.request('/test/registered', { cookie, forged: 'Alice' });
        check(r, 503, COMMUNITY_ERROR); assert.equal(r.headers.get('set-cookie'), null);
        assert.doesNotMatch(JSON.stringify(r.body), /private|Alice|token/i);
    }
    assert.equal(h.state.errors.length, modes.length);
}));

test('account cookie guard checks origin only for syntactically valid cookies; maintains cookie vs Bearer precedence', useHarness(async h => {
    let r = await h.request('/test/account', { forged: 'Alice' });
    check(r, 401, UNAUTH); checkCleared(r, SESSION_COOKIE_NAME, true);
    r = await h.request('/test/account', { cookie: ACCOUNT_COOKIE(TOKENS.aliceAccount), forged: 'Bob' });
    check(r, 200, { username: 'Alice', expires_at: FUTURE, token_hash: hash(TOKENS.aliceAccount) });
    assert.equal(r.headers.get('set-cookie'), null);
    r = await h.request('/test/account', { method: 'POST', cookie: ACCOUNT_COOKIE(TOKENS.aliceAccount), origin: 'https://evil.test', authorization: `Bearer ${TOKENS.bobAccount}` });
    check(r, 403, ORIGIN_ERROR); assert.equal(r.headers.get('set-cookie'), null);
    for (const origin of ['https://specialgo.net', 'https://account.specialgo.net']) {
        r = await h.request('/test/account', { method: 'POST', cookie: ACCOUNT_COOKIE(TOKENS.aliceAccount), origin, authorization: `Bearer ${TOKENS.bobAccount}` });
        check(r, 200); assert.equal(r.body.username, 'Alice'); assert.equal(r.headers.get('set-cookie'), null);
    }
    r = await h.request('/test/account', { method: 'POST', cookie: ACCOUNT_COOKIE('invalid'), origin: 'https://evil.test', authorization: `Bearer ${TOKENS.bobAccount}`, forged: 'Alice' });
    check(r, 200); assert.equal(r.body.username, 'Bob');
    assert.match(r.headers.get('set-cookie'), /^specialgo_session=c{64};/);
    assert.match(r.headers.get('set-cookie'), /Domain=\.specialgo\.net/);
    assert.match(r.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
    r = await h.request('/test/account', { cookie: ACCOUNT_COOKIE(TOKENS.missing), authorization: `Bearer ${TOKENS.bobAccount}` });
    check(r, 200); assert.equal(r.body.username, 'Bob');
}));

test('account Bearer authentication validates exact shape, raw case and renews only on successful update', useHarness(async h => {
    for (const authorization of ['Bearer invalid', `Bearer  ${TOKENS.aliceAccount}`, `Bearer ${TOKENS.aliceAccount} junk`, `Basic ${TOKENS.aliceAccount}`, `Bearer ${TOKENS.missing}`]) {
        const r = await h.request('/test/account', { authorization, forged: 'Alice' });
        check(r, 401, UNAUTH); checkCleared(r, SESSION_COOKIE_NAME, true);
    }
    const before = Date.now();
    let r = await h.request('/test/account', { authorization: `bEaReR ${TOKENS.uppercase}` });
    check(r, 200); assert.equal(r.body.username, 'Alice');
    assert.equal(r.body.token_hash, hash(TOKENS.uppercase));
    const expires = Date.parse(r.body.expires_at);
    assert.ok(expires >= before + SESSION_TTL_MS && expires <= Date.now() + SESSION_TTL_MS);
    assert.equal(h.sqlite.prepare('SELECT expires_at FROM login_sessions WHERE token_hash=?').get(hash(TOKENS.uppercase)).expires_at, r.body.expires_at);
    assert.match(r.headers.get('set-cookie'), /Max-Age=5529600/);
    r = await h.request('/test/account', { authorization: `Bearer ${TOKENS.uppercase.toLowerCase()}` });
    check(r, 401, UNAUTH);
    h.state.override = sql => /UPDATE login_sessions/.test(sql)
        ? { success: true, results: [] }
        : { success: true, results: [{ username: 'Alice', expires_at: FUTURE, token_hash: hash(TOKENS.aliceAccount) }] };
    r = await h.request('/test/account', { authorization: `Bearer ${TOKENS.aliceAccount}`, forged: 'Bob' });
    check(r, 401, UNAUTH); checkCleared(r, SESSION_COOKIE_NAME, true);
}));

test('expired, revoked and DB-failing account sessions deny access with exact responses', useHarness(async h => {
    const cookie = ACCOUNT_COOKIE(TOKENS.aliceAccount);
    h.sqlite.prepare("UPDATE login_sessions SET expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE token_hash=?").run(hash(TOKENS.aliceAccount));
    let r = await h.request('/test/account', { cookie }); check(r, 401, UNAUTH); checkCleared(r, SESSION_COOKIE_NAME, true);
    h.sqlite.prepare('UPDATE login_sessions SET expires_at=? WHERE token_hash=?').run(FUTURE, hash(TOKENS.aliceAccount));
    h.state.fail = () => true;
    r = await h.request('/test/account', { cookie, forged: 'Bob' }); check(r, 503, ACCOUNT_ERROR); assert.equal(r.headers.get('set-cookie'), null);
    h.state.fail = sql => /UPDATE login_sessions/.test(sql);
    r = await h.request('/test/account', { authorization: `Bearer ${TOKENS.aliceAccount}`, forged: 'Bob' });
    check(r, 503, ACCOUNT_ERROR); assert.equal(r.headers.get('set-cookie'), null);
    h.state.fail = null;
    h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(TOKENS.aliceAccount));
    r = await h.request('/test/account', { cookie }); check(r, 401, UNAUTH);
}));

test('factory requires explicit database/readiness dependencies and logger contract', () => {
    assert.throws(() => createSessionGuards(), TypeError);
    assert.throws(() => createSessionGuards({ db: { prepare() {} } }), TypeError);
    assert.throws(() => createSessionGuards({ db: {}, ensureDatabaseInitialized: async () => {} }), TypeError);
    assert.throws(() => createSessionGuards({ db: { prepare() {} }, ensureDatabaseInitialized: async () => {}, onError: null }), TypeError);
    const guards = createSessionGuards({ db: { prepare() {} }, ensureDatabaseInitialized: async () => {} });
    for (const key of ['requireSession', 'requireCommunitySession', 'requireRegisteredCommunitySession']) assert.equal(typeof guards[key], 'function');
});
