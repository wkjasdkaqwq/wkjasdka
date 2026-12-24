// Local Express/SQLite tests with fictional data; no remote D1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { createSessionGuards } from './security-session.mjs';
import { registerCommunitySessionRoute } from './community-session-route.mjs';

const require = createRequire(new URL('../../../render/package.json', import.meta.url));
const express = require('express');
const schema = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const hash = value => createHash('sha256').update(value).digest('hex');
const source = 'a'.repeat(64), token = 'b'.repeat(64), future = '2099-01-01T00:00:00.000Z';
async function setup() {
    const sqlite = new DatabaseSync(':memory:'); sqlite.exec('PRAGMA foreign_keys=ON'); sqlite.exec(schema);
    sqlite.prepare("INSERT INTO login_users(username,password_salt,password_hash) VALUES('alice','salt','hash')").run();
    sqlite.prepare('INSERT INTO login_sessions(token_hash,username,expires_at) VALUES(?,?,?)').run(hash(source), 'alice', future);
    sqlite.prepare('INSERT INTO community_sessions(token_hash,username,source_session_hash,expires_at) VALUES(?,?,?,?)')
        .run(hash(token), 'alice', hash(source), future);
    const state = { fail: false };
    const db = { prepare(sql) { return { bind(...values) { return { async all() {
        if (state.fail) throw Error('private data should not leak');
        return { success: true, results: sqlite.prepare(sql).all(...values) };
    } }; } }; } };
    const guards = createSessionGuards({ db, ensureDatabaseInitialized: async () => {}, onError: () => {} });
    const app = express(); registerCommunitySessionRoute(app, { requireCommunitySession: guards.requireCommunitySession });
    const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
    return { sqlite, state, async request(session = token) {
        const headers = session ? { Cookie: `wkjasdka_community_session=${session}` } : {};
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/community/session`, { headers });
        return { status: response.status, headers: response.headers, body: await response.json() };
    }, async close() { await new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())); sqlite.close(); } };
}
const run = fn => async () => { const h = await setup(); try { await fn(h); } finally { await h.close(); } };
function check(r, code) { assert.equal(r.status, code); assert.equal(r.headers.get('cache-control'), 'no-store'); }
function cleared(r) {
    const cookies = r.headers.getSetCookie();
    assert.ok(cookies.some(s => /^wkjasdka_community_session=;/.test(s) && /Path=\//.test(s)
        && /HttpOnly/i.test(s) && /Secure/i.test(s) && /SameSite=Lax/i.test(s) && !/Domain=/i.test(s)));
}

test('valid Community session returns false before link, true afterwards, without tokens', run(async h => {
    let r = await h.request(); check(r, 200);
    assert.deepEqual(r.body, { success: true, username: 'alice', communityRegistered: false, expiresAt: future });
    h.sqlite.prepare("INSERT INTO community_account_links(username,link_method) VALUES('alice','explicit_confirmation')").run();
    r = await h.request(); check(r, 200);
    assert.deepEqual(r.body, { success: true, username: 'alice', communityRegistered: true, expiresAt: future });
    for (const secret of [source, token, hash(source), hash(token)]) assert.ok(!JSON.stringify(r.body).includes(secret));
}));

test('missing and expired session or revoked source reject and clear only host cookie', run(async h => {
    let r = await h.request(null); check(r, 401); cleared(r);
    h.sqlite.prepare('UPDATE community_sessions SET expires_at=? WHERE token_hash=?')
        .run('2000-01-01T00:00:00.000Z', hash(token));
    r = await h.request(); check(r, 401); cleared(r);
    h.sqlite.prepare('UPDATE community_sessions SET expires_at=? WHERE token_hash=?').run(future, hash(token));
    h.sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(source));
    r = await h.request(); check(r, 401); cleared(r);
}));

test('database failure is 503, does not clear cookie or expose details', run(async h => {
    h.state.fail = true;
    const r = await h.request(); check(r, 503);
    assert.equal(r.headers.getSetCookie().length, 0);
    assert.ok(!JSON.stringify(r.body).includes('private data'));
}));
