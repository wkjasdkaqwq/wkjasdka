// Local Express/SQLite tests with synthetic sessions only; no remote D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { createSessionGuards } from './security-session.mjs';
import { registerAccountSessionRoutes } from './account-session-routes.mjs';

const require = createRequire(new URL('../../../render/package.json', import.meta.url));
const express = require('express');
const schema = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const tokenA = 'a'.repeat(64), tokenB = 'b'.repeat(64), tokenC = 'c'.repeat(64);
const hash = value => createHash('sha256').update(value).digest('hex');
const future = '2099-01-01T00:00:00.000Z';
const allowed = 'https://account.specialgo.net';
const cookie = token => `specialgo_session=${token}`;

async function setup() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys=ON');
    sqlite.exec(schema);
    for (const name of ['alice', 'bob']) sqlite.prepare('INSERT INTO login_users(username,password_salt,password_hash) VALUES(?,?,?)').run(name, 'salt', 'hash');
    for (const [token, name] of [[tokenA, 'alice'], [tokenB, 'bob']]) {
        sqlite.prepare('INSERT INTO login_sessions(token_hash,username,expires_at) VALUES(?,?,?)').run(hash(token), name, future);
    }
    sqlite.prepare('INSERT INTO community_sessions(token_hash,username,source_session_hash,expires_at) VALUES(?,?,?,?)')
        .run(hash(tokenC), 'alice', hash(tokenA), future);
    sqlite.prepare('INSERT INTO login_session_handoffs(handoff_token_hash,session_token_hash,expires_at) VALUES(?,?,?)')
        .run('handoff', hash(tokenA), future);
    const state = { errors: [], beforeDelete: null, failDelete: false, corruptDelete: false };
    const db = { prepare(sql) { return { bind(...values) { return { async all() {
        if (sql.startsWith('DELETE FROM login_sessions')) {
            if (state.beforeDelete) { const f = state.beforeDelete; state.beforeDelete = null; f(); }
            if (state.failDelete) throw new Error('private-token-or-database-error');
            if (state.corruptDelete) return { success: false, results: [] };
        }
        return { success: true, results: sqlite.prepare(sql).all(...values) };
    } }; } }; } };
    const guards = createSessionGuards({ db, ensureDatabaseInitialized: async () => {}, onError: () => {} });
    const app = express();
    registerAccountSessionRoutes(app, { db, requireSession: guards.requireSession, onError: label => state.errors.push(label) });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    return { sqlite, state, async request(path, { method = 'GET', account, origin, bearer } = {}) {
        const headers = {};
        if (account) headers.Cookie = cookie(account);
        if (origin) headers.Origin = origin;
        if (bearer) headers.Authorization = `Bearer ${bearer}`;
        const response = await fetch(base + path, { method, headers });
        return { status: response.status, headers: response.headers, body: await response.json() };
    }, async close() { await new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())); sqlite.close(); } };
}
const run = fn => async () => { const h = await setup(); try { await fn(h); } finally { await h.close(); } };
function check(res, status, body) {
    assert.equal(res.status, status); assert.equal(res.headers.get('cache-control'), 'no-store');
    if (body !== undefined) assert.deepEqual(res.body, body);
}
function cleared(res) {
    assert.ok(res.headers.getSetCookie().some(s => /^specialgo_session=;/.test(s)
        && /Domain=\.specialgo\.net/i.test(s) && /Path=\//i.test(s)
        && /HttpOnly/i.test(s) && /Secure/i.test(s) && /SameSite=Lax/i.test(s)));
}

test('GET session returns only guarded username and expiry, not token', run(async h => {
    const r = await h.request('/api/session', { account: tokenA });
    check(r, 200, { success: true, username: 'alice', expiresAt: future });
    assert.ok(!JSON.stringify(r.body).includes(tokenA));
    const missing = await h.request('/api/session');
    check(missing, 401, { success: false, message: 'Unauthenticated' }); cleared(missing);
}));

test('logout rejects untrusted Origin and unauthenticated requests without database mutation', run(async h => {
    for (const origin of [undefined, 'https://evil.example']) {
        const r = await h.request('/api/logout', { method: 'POST', account: tokenA, origin });
        check(r, 403, { success: false, message: 'Request origin is not allowed.' });
    }
    const r = await h.request('/api/logout', { method: 'POST', origin: allowed });
    check(r, 401, { success: false, message: 'Unauthenticated' }); cleared(r);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM login_sessions').get().n, 2);
}));

test('logout deletes only authenticated session, cascades child records and clears secure cookie', run(async h => {
    const r = await h.request('/api/logout', { method: 'POST', account: tokenA, origin: allowed });
    check(r, 200, { success: true }); cleared(r);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM login_sessions WHERE token_hash=?').get(hash(tokenA)).n, 0);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM login_sessions WHERE token_hash=?').get(hash(tokenB)).n, 1);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM community_sessions').get().n, 0);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM login_session_handoffs').get().n, 0);
    check(await h.request('/api/session', { account: tokenA }), 401);
    check(await h.request('/api/session', { account: tokenB }), 200);
    const replay = await h.request('/api/logout', { method: 'POST', account: tokenA, origin: allowed });
    check(replay, 401); cleared(replay);
}));

test('logout checks source token, identity and expiry at the write after a guard-to-write race', run(async h => {
    h.state.beforeDelete = () => {
        h.sqlite.prepare('UPDATE login_sessions SET expires_at=? WHERE token_hash=?').run('2000-01-01T00:00:00.000Z', hash(tokenA));
    };
    const r = await h.request('/api/logout', { method: 'POST', account: tokenA, origin: allowed });
    check(r, 401, { success: false, message: 'Unauthenticated' }); cleared(r);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM login_sessions WHERE token_hash=?').get(hash(tokenA)).n, 1);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM login_sessions WHERE token_hash=?').get(hash(tokenB)).n, 1);
}));

test('logout does not delete a replacement identity under the same session hash', run(async h => {
    h.state.beforeDelete = () => {
        h.sqlite.prepare('UPDATE login_sessions SET username=? WHERE token_hash=?').run('bob', hash(tokenA));
    };
    const r = await h.request('/api/logout', { method: 'POST', account: tokenA, origin: allowed });
    check(r, 401, { success: false, message: 'Unauthenticated' }); cleared(r);
    assert.equal(h.sqlite.prepare('SELECT username FROM login_sessions WHERE token_hash=?').get(hash(tokenA)).username, 'bob');
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM login_sessions WHERE token_hash=?').get(hash(tokenB)).n, 1);
}));

test('logout sees revocation after the guard without deleting a different session', run(async h => {
    h.state.beforeDelete = () => h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(tokenA));
    const r = await h.request('/api/logout', { method: 'POST', account: tokenA, origin: allowed });
    check(r, 401, { success: false, message: 'Unauthenticated' }); cleared(r);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM login_sessions WHERE token_hash=?').get(hash(tokenB)).n, 1);
}));

test('logout database faults fail closed without leaking exception details', run(async h => {
    for (const fault of ['failDelete', 'corruptDelete']) {
        h.state[fault] = true;
        const r = await h.request('/api/logout', { method: 'POST', account: tokenA, origin: allowed });
        check(r, 503, { success: false, message: 'Sign out is temporarily unavailable.' });
        assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM login_sessions').get().n, 2);
        assert.ok(!JSON.stringify(r.body).includes('private-token'));
        h.state[fault] = false;
    }
    assert.deepEqual(h.state.errors, ['Account logout failed', 'Account logout failed']);
}));

test('bearer logout appends a clear-cookie after guard renewal and does not delete another session', run(async h => {
    const r = await h.request('/api/logout', { method: 'POST', bearer: tokenA });
    check(r, 200, { success: true });
    const cookies = r.headers.getSetCookie();
    assert.equal(cookies.length, 2);
    assert.match(cookies[0], /^specialgo_session=a{64};/);
    assert.match(cookies[1], /^specialgo_session=;/); cleared(r);
    assert.equal(h.sqlite.prepare('SELECT count(*) AS n FROM login_sessions WHERE token_hash=?').get(hash(tokenB)).n, 1);
}));
