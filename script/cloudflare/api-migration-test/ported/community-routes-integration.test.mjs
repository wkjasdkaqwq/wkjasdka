// Local integration experiment: the deployed Worker does not import these modules.
// Data and session tokens are synthetic. This uses SQLite, not real D1/workerd.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { createSessionGuards, hashSessionToken, COMMUNITY_SESSION_COOKIE, COMMUNITY_ORIGIN } from './security-session.mjs';
import { registerCommunityPostRoutes } from './community-posts.mjs';
import { registerCommunityPostInteractionRoutes } from './community-post-interactions.mjs';

const require = createRequire(import.meta.url);
const express = require('../../../render/node_modules/express');
const schema = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const tokens = { alice: 'a'.repeat(64), bob: 'b'.repeat(64), pending: 'c'.repeat(64) };
const future = '2099-01-01T00:00:00.000Z';

function localD1(db) {
    return { prepare(sql) { return { bind(...params) { return {
        async first() { return db.prepare(sql).get(...params) ?? null; },
        async all() { return { success: true, results: db.prepare(sql).all(...params) }; }
    }; } }; } };
}

async function start(t) {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(schema);
    for (const [user, token] of Object.entries(tokens)) {
        db.prepare('INSERT INTO login_users (username, password_salt, password_hash) VALUES (?, ?, ?)').run(user, 'test-salt', 'test-hash');
        db.prepare('INSERT INTO login_sessions (token_hash, username, expires_at) VALUES (?, ?, ?)').run(`source-${user}`, user, future);
        db.prepare('INSERT INTO community_sessions (token_hash, username, source_session_hash, expires_at) VALUES (?, ?, ?, ?)')
            .run(await hashSessionToken(token), user, `source-${user}`, future);
        if (user !== 'pending') {
            db.prepare("INSERT INTO community_account_links (username, link_method) VALUES (?, 'explicit_confirmation')").run(user);
            db.prepare('INSERT INTO community_profiles (username, community_username, uid, nickname) VALUES (?, ?, ?, ?)')
                .run(user, `${user}-handle`, user === 'alice' ? 1 : 2, user);
        }
    }
    const binding = localD1(db);
    const ensureDatabaseInitialized = async () => {};
    const guards = createSessionGuards({ db: binding, ensureDatabaseInitialized, onError() {} });
    const app = express();
    app.use(express.json({ limit: '64kb' }));
    const deps = { db: binding, ensureDatabaseInitialized, requireRegisteredCommunitySession: guards.requireRegisteredCommunitySession };
    registerCommunityPostRoutes(app, deps);
    registerCommunityPostInteractionRoutes(app, deps);
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
    const base = `http://127.0.0.1:${server.address().port}`;
    async function call(method, path, { user, origin = COMMUNITY_ORIGIN, body } = {}) {
        const headers = {};
        if (user) headers.Cookie = `${COMMUNITY_SESSION_COOKIE}=${tokens[user]}`;
        if (origin !== null) headers.Origin = origin;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return { status: response.status, headers: response.headers, body: await response.json() };
    }
    return { db, call };
}

test('D1-shaped local session guard integrates with experimental posts and interactions', async t => {
    const { db, call } = await start(t);
    const posts = '/api/community/posts';
    assert.equal((await call('GET', posts)).status, 401);
    const unregistered = await call('GET', posts, { user: 'pending' });
    assert.equal(unregistered.status, 403);
    assert.equal(unregistered.body.registrationRequired, true);
    assert.equal((await call('POST', posts, { user: 'alice', origin: 'https://untrusted.example', body: { content: 'blocked' } })).status, 403);
    assert.equal((await call('POST', posts, { user: 'alice', origin: null, body: { content: 'blocked' } })).status, 403);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM community_posts').get().n, 0);

    const created = await call('POST', posts, { user: 'alice', body: { content: 'synthetic integration test' } });
    assert.equal(created.status, 201);
    assert.equal(created.body.post.username, 'alice');
    assert.equal(created.headers.get('cache-control'), 'no-store');
    const id = created.body.post.id;
    const feed = await call('GET', posts, { user: 'bob' });
    assert.equal(feed.status, 200);
    assert.equal(feed.body.posts.length, 1);
    assert.equal(feed.body.posts[0].id, id);
    const reacted = await call('PUT', `${posts}/${id}/reaction`, { user: 'bob', body: { reaction: 'like' } });
    assert.equal(reacted.status, 200);
    assert.equal(reacted.body.likeCount, 1);
    const commented = await call('POST', `${posts}/${id}/comments`, { user: 'bob', body: { content: 'hello' } });
    assert.equal(commented.status, 201);
    assert.equal(commented.body.comment.username, 'bob');
    assert.equal((await call('PATCH', `${posts}/${id}`, { user: 'alice', body: { isHidden: true } })).status, 200);
    assert.equal((await call('GET', `${posts}/${id}`, { user: 'bob' })).status, 404);
    assert.equal((await call('GET', `${posts}/${id}`, { user: 'alice' })).status, 200);

    // Revocation must be observed by the next query; no per-isolate session cache.
    db.prepare('DELETE FROM login_sessions WHERE token_hash = ?').run('source-bob');
    assert.equal((await call('GET', posts, { user: 'bob' })).status, 401);
    assert.equal((await call('POST', `${posts}/${id}/comments`, { user: 'bob', body: { content: 'after revocation' } })).status, 401);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM community_post_comments').get().n, 1);
});
