// Node >=22.5; requires the existing script/render Express dependency.
// All data is synthetic and stored in an in-memory SQLite database. No network
// connection is made except an ephemeral localhost Express test server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { registerCommunityPostInteractionRoutes, normalizeComment, parsePostId } from './community-post-interactions.mjs';

const require = createRequire(import.meta.url);
const express = require('../../../render/node_modules/express');
const sso = require('../../../render/community-sso.js');
const migration = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const serverSource = readFileSync(new URL('../../../render/server.js', import.meta.url), 'utf8');
const A = '123e4567-e89b-42d3-a456-426614174000';
const HIDDEN = '123e4567-e89b-42d3-a456-426614174001';
const OTHER = '123e4567-e89b-42d3-a456-426614174002';
const token = { alice: 'a'.repeat(64), bob: 'b'.repeat(64), charlie: 'c'.repeat(64), unregistered: 'd'.repeat(64) };
const hash = s => createHash('sha256').update(s, 'utf8').digest('hex');
const paths = [
    ['GET', ''], ['PUT', '/reaction'], ['PUT', '/bookmark'],
    ['POST', '/views'], ['GET', '/comments'], ['POST', '/comments']
];

// Extract the actual, unmodified guard functions. Only their environment is
// substituted for tests; this does NOT implement the future Worker auth port.
function actualGuard(db, ensure) {
    function source(name) {
        const begin = serverSource.indexOf(`async function ${name}(`);
        assert.notEqual(begin, -1);
        const end = serverSource.indexOf('\n}', begin);
        assert.notEqual(end, -1);
        return serverSource.slice(begin, end + 2);
    }
    const pool = { async query(sql, values) {
        assert.match(sql, /FROM community_sessions community/);
        const rows = db.prepare(`SELECT u.username, community.expires_at, community.token_hash,
            EXISTS (SELECT 1 FROM community_account_links links WHERE links.username = u.username) AS community_registered
            FROM community_sessions community
            JOIN login_users u ON u.username = community.username
            JOIN login_sessions source ON source.token_hash = community.source_session_hash
            WHERE community.token_hash = ? AND community.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
            AND source.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') LIMIT 1`).all(...values);
        for (const row of rows) row.community_registered = row.community_registered === 1;
        return { rows, rowCount: rows.length };
    } };
    return runInNewContext(`${source('requireCommunitySession')}\n${source('requireRegisteredCommunitySession')}\nrequireRegisteredCommunitySession`, {
        pool, ensureDatabaseInitialized: ensure, hashSessionToken: hash,
        getRequestCookie: sso.getRequestCookie, COMMUNITY_SESSION_COOKIE: sso.COMMUNITY_SESSION_COOKIE,
        COMMUNITY_ORIGIN: sso.COMMUNITY_ORIGIN, CONNECT_ORIGIN: sso.CONNECT_ORIGIN,
        clearCommunitySessionCookie: res => res.clearCookie(sso.COMMUNITY_SESSION_COOKIE), console
    });
}

function makeD1(db, before = async () => {}) {
    return { prepare(sql) { return { bind(...params) { return { async all() {
        // Make request operations interleave like remote D1 calls.
        await new Promise(resolve => setImmediate(resolve));
        await before(sql, params);
        const rows = db.prepare(sql).all(...params);
        return { success: true, results: rows, meta: { changes: db.prepare('SELECT changes() AS n').get().n } };
    } }; } }; } };
}

async function harness(t, options = {}) {
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(migration);
    for (const name of Object.keys(token)) {
        db.prepare('INSERT INTO login_users (username, password_salt, password_hash) VALUES (?, ?, ?)').run(name, 'test-salt', 'test-hash');
        db.prepare('INSERT INTO login_sessions (token_hash, username, expires_at) VALUES (?, ?, ?)').run(`source-${name}`, name, '2099-01-01T00:00:00.000Z');
        db.prepare('INSERT INTO community_sessions (token_hash, username, source_session_hash, expires_at) VALUES (?, ?, ?, ?)').run(hash(token[name]), name, `source-${name}`, '2099-01-01T00:00:00.000Z');
        if (name !== 'unregistered') db.prepare("INSERT INTO community_account_links (username, link_method) VALUES (?, 'explicit_confirmation')").run(name);
    }
    db.prepare('INSERT INTO community_profiles (username, community_username, uid, nickname, avatar_key) VALUES (?, ?, ?, ?, ?)')
        .run('alice', 'alice-handle', 7, ' Alice A ', 'alice.png');
    db.prepare('INSERT INTO community_profiles (username, community_username, uid, nickname, avatar_key) VALUES (?, ?, ?, ?, ?)')
        .run('bob', 'bob-handle', 8, '   ', 'bob.png');
    db.prepare('INSERT INTO community_posts (id, username, content, is_hidden) VALUES (?, ?, ?, ?)').run(A, 'alice', 'public', 0);
    db.prepare('INSERT INTO community_posts (id, username, content, is_hidden) VALUES (?, ?, ?, ?)').run(HIDDEN, 'alice', 'secret', 1);
    db.prepare('INSERT INTO community_posts (id, username, content, is_hidden) VALUES (?, ?, ?, ?)').run(OTHER, 'bob', 'another', 0);
    const ensure = options.ensure || (async () => {});
    const guard = actualGuard(db, ensure);
    const d1 = options.d1 || makeD1(db, options.before);
    const app = express();
    app.use(express.json());
    registerCommunityPostInteractionRoutes(app, { db: d1, ensureDatabaseInitialized: ensure,
        requireRegisteredCommunitySession: guard, getAvatarReadUrl: options.avatar || (async (key, uid) => `https://avatar.test/${uid}/${key}`) });
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });
    const address = `http://127.0.0.1:${server.address().port}`;
    async function call(method, suffix = '', { user = 'bob', id = A, body, origin = sso.COMMUNITY_ORIGIN, rawCookie } = {}) {
        const headers = {};
        if (rawCookie !== undefined) headers.Cookie = rawCookie;
        else if (user) headers.Cookie = `${sso.COMMUNITY_SESSION_COOKIE}=${token[user]}`;
        if (origin) headers.Origin = origin;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(`${address}/api/community/posts/${id}${suffix}`, { method, headers,
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
        return { status: response.status, headers: response.headers, body: await response.json() };
    }
    return { db, call, app, d1 };
}

test('routes use injected middleware, and validate module dependencies', () => {
    const routes = []; const guard = () => {}; const fake = { prepare() {} };
    const app = Object.fromEntries(['get', 'put', 'post'].map(method => [method, (...args) => routes.push([method, ...args])]));
    registerCommunityPostInteractionRoutes(app, { db: fake, ensureDatabaseInitialized: async () => {}, requireRegisteredCommunitySession: guard });
    assert.equal(routes.length, 6);
    for (const route of routes) assert.equal(route[2], guard);
    assert.throws(() => registerCommunityPostInteractionRoutes(app, { db: fake, ensureDatabaseInitialized: async () => {} }), TypeError);
    assert.equal(parsePostId(A.toUpperCase()), A.toUpperCase());
    assert.equal(parsePostId('123'), null);
    assert.equal(normalizeComment('  hi\r\nworld\r '), 'hi\nworld');
});

test('actual original guard blocks anonymous, unregistered, bad origin and expired sessions on all six endpoints', async t => {
    const { db, call } = await harness(t);
    for (const [method, suffix] of paths) {
        const body = suffix === '/reaction' ? { reaction: 'like' } : suffix === '/bookmark' ? { saved: true } : suffix === '/comments' && method === 'POST' ? { content: 'hello' } : undefined;
        const anon = await call(method, suffix, { user: null, body });
        assert.equal(anon.status, 401, `${method} ${suffix}`);
        assert.equal(anon.headers.get('cache-control'), 'no-store');
        const unregistered = await call(method, suffix, { user: 'unregistered', body });
        assert.equal(unregistered.status, 403);
        assert.equal(unregistered.body.registrationRequired, true);
        if (method !== 'GET') assert.equal((await call(method, suffix, { body, origin: 'https://attacker.test' })).status, 403);
    }
    db.prepare("UPDATE community_sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE token_hash = ?").run(hash(token.bob));
    assert.equal((await call('GET')).status, 401);
    db.prepare("UPDATE community_sessions SET expires_at = '2099-01-01T00:00:00.000Z' WHERE token_hash = ?").run(hash(token.bob));
    db.prepare("UPDATE login_sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE token_hash = ?").run('source-bob');
    assert.equal((await call('GET')).status, 401);
    for (const table of ['community_post_comments', 'community_post_views', 'community_post_reactions', 'community_post_bookmarks']) {
        assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0);
    }
});

test('detail: visibility, UUID case, avatar, friendship statuses and profile fallbacks', async t => {
    const { db, call } = await harness(t);
    let result = await call('GET', '', { id: A.toUpperCase() });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.post, { id: A, username: 'alice', handle: 'alice-handle', author: 'Alice A', content: 'public',
        createdAt: db.prepare('SELECT created_at FROM community_posts WHERE id = ?').get(A).created_at, isHidden: false,
        avatarUrl: 'https://avatar.test/7/alice.png', friendRequestStatus: 'none',
        likeCount: 0, dislikeCount: 0, commentCount: 0, bookmarkCount: 0, viewCount: 0, viewerReaction: null, isSaved: false });
    db.prepare("INSERT INTO community_friend_requests (user_a,user_b,requester_username,status) VALUES ('alice','bob','alice','pending')").run();
    assert.equal((await call('GET')).body.post.friendRequestStatus, 'incoming_pending');
    assert.equal((await call('GET', '', { user: 'alice', id: OTHER })).body.post.friendRequestStatus, 'outgoing_pending');
    db.prepare("UPDATE community_friend_requests SET status = 'accepted'").run();
    assert.equal((await call('GET')).body.post.friendRequestStatus, 'accepted');
    db.prepare("UPDATE community_friend_requests SET status = 'declined'").run();
    assert.equal((await call('GET')).body.post.friendRequestStatus, 'none');
    assert.equal((await call('GET', '', { id: HIDDEN })).status, 404);
    result = await call('GET', '', { user: 'alice', id: HIDDEN });
    assert.equal(result.status, 200); assert.equal(result.body.post.isHidden, true);
    result = await call('GET', '', { user: 'charlie', id: OTHER });
    assert.equal(result.body.post.author, 'bob-handle');
    db.prepare("DELETE FROM community_profiles WHERE username = 'bob'").run();
    result = await call('GET', '', { user: 'charlie', id: OTHER });
    assert.equal(result.body.post.author, 'bob'); assert.equal(result.body.post.avatarUrl, null);
});

test('hidden and missing posts are 404 for every endpoint; owner can access own hidden content', async t => {
    const { db, call } = await harness(t);
    for (const [method, suffix] of paths) {
        const body = suffix === '/reaction' ? { reaction: 'like' } : suffix === '/bookmark' ? { saved: true } : suffix === '/comments' && method === 'POST' ? { content: 'hi' } : undefined;
        assert.equal((await call(method, suffix, { id: HIDDEN, body })).status, 404, `${method} ${suffix}`);
        assert.equal((await call(method, suffix, { id: '123e4567-e89b-42d3-a456-426614174099', body })).status, 404);
        const owned = await call(method, suffix, { id: HIDDEN, user: 'alice', body });
        assert.equal(owned.status, method === 'POST' && suffix === '/comments' ? 201 : 200, `${method} ${suffix}`);
        assert.equal(owned.headers.get('cache-control'), 'no-store');
    }
    for (const table of ['community_post_reactions', 'community_post_bookmarks', 'community_post_views', 'community_post_comments']) {
        assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE username = ?`).get('bob').n, 0);
    }
    assert.equal(db.prepare('SELECT count(*) AS n FROM community_post_views WHERE post_id = ?').get(HIDDEN).n, 0);
});

test('reactions, bookmarks and views deduplicate concurrent repeats and enforce author rules', async t => {
    const { db, call } = await harness(t);
    const parallel = (n, method, suffix, options) => Promise.all(Array.from({ length: n }, () => call(method, suffix, options)));
    let results = await parallel(25, 'PUT', '/reaction', { body: { reaction: 'like', username: 'alice' } });
    assert.ok(results.every(r => r.status === 200));
    assert.equal(db.prepare('SELECT count(*) AS n FROM community_post_reactions WHERE post_id = ? AND username = ?').get(A, 'bob').n, 1);
    let response = await call('PUT', '/reaction', { body: { reaction: 'dislike' } });
    assert.equal(response.body.likeCount, 0); assert.equal(response.body.dislikeCount, 1); assert.equal(response.body.viewerReaction, 'dislike');
    assert.equal((await call('PUT', '/reaction', { user: 'alice', body: { reaction: 'dislike' } })).status, 403);
    assert.equal((await call('PUT', '/reaction', { user: 'alice', body: { reaction: 'like' } })).status, 200);
    response = await call('PUT', '/reaction', { body: { reaction: null } });
    assert.equal(response.body.viewerReaction, null); assert.equal(response.body.likeCount, 1);
    assert.equal((await call('PUT', '/reaction', { body: { reaction: null } })).status, 200);
    results = await parallel(25, 'PUT', '/bookmark', { body: { saved: true } });
    assert.ok(results.every(r => r.status === 200));
    assert.equal(db.prepare('SELECT count(*) AS n FROM community_post_bookmarks WHERE post_id = ? AND username = ?').get(A, 'bob').n, 1);
    assert.equal((await call('PUT', '/bookmark', { user: 'charlie', body: { saved: true } })).body.bookmarkCount, 2);
    response = await call('PUT', '/bookmark', { body: { saved: false } });
    assert.equal(response.body.isSaved, false); assert.equal(response.body.bookmarkCount, 1);
    assert.equal((await call('PUT', '/bookmark', { body: { saved: false } })).status, 200);
    results = await parallel(25, 'POST', '/views', {});
    assert.ok(results.every(r => r.status === 200));
    assert.equal((await call('POST', '/views', { user: 'alice' })).body.viewCount, 1);
    assert.equal((await call('POST', '/views', { user: 'charlie' })).body.viewCount, 2);
    assert.equal(db.prepare('SELECT count(*) AS n FROM community_post_views WHERE post_id = ?').get(A).n, 2);
});

test('input validation, normalized Unicode comments, profile fallback and SQL parameter safety', async t => {
    const { db, call } = await harness(t);
    for (const [method, suffix] of paths) {
        const body = suffix === '/reaction' ? { reaction: 'like' } : suffix === '/bookmark' ? { saved: true } : suffix === '/comments' && method === 'POST' ? { content: 'ok' } : undefined;
        assert.equal((await call(method, suffix, { id: 'invalid', body })).status, 400);
    }
    for (const value of ['heart', true, undefined]) assert.equal((await call('PUT', '/reaction', { body: { reaction: value } })).status, 400);
    for (const value of ['true', 1, null]) assert.equal((await call('PUT', '/bookmark', { body: { saved: value } })).status, 400);
    for (const value of ['', '  \n ', 1, '😀'.repeat(2001)]) assert.equal((await call('POST', '/comments', { body: { content: value } })).status, 400);
    let response = await call('POST', '/comments', { body: { content: "  Hello\r\nworld '); DROP TABLE login_users; --  ", username: 'alice' } });
    assert.equal(response.status, 201);
    assert.equal(response.body.comment.content, "Hello\nworld '); DROP TABLE login_users; --");
    assert.equal(response.body.comment.username, 'bob');
    assert.equal(response.body.comment.handle, 'bob-handle'); assert.equal(response.body.comment.author, 'bob-handle');
    assert.equal(response.body.comment.avatarUrl, 'https://avatar.test/8/bob.png');
    assert.equal(response.body.commentCount, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM login_users').get().n, 4);
    response = await call('POST', '/comments', { user: 'charlie', body: { content: '😀'.repeat(2000) } });
    assert.equal(response.status, 201); assert.equal(response.body.comment.author, 'charlie');
    // Repeated identical comments are independent; original API has no comment idempotency key.
    assert.equal((await call('POST', '/comments', { body: { content: 'same' } })).status, 201);
    assert.equal((await call('POST', '/comments', { body: { content: 'same' } })).status, 201);
    assert.equal(db.prepare("SELECT count(*) AS n FROM community_post_comments WHERE content = 'same'").get().n, 2);
});

test('comment list returns latest 100 in chronological order with accurate count and hasMore', async t => {
    const { db, call } = await harness(t);
    const insert = db.prepare('INSERT INTO community_post_comments (id, post_id, username, content, created_at) VALUES (?, ?, ?, ?, ?)');
    for (let i = 1; i <= 101; i++) insert.run(`123e4567-e89b-42d3-a456-${String(i).padStart(12, '0')}`, A, 'bob', `comment ${i}`, '2020-01-01T00:00:00.000Z');
    const response = await call('GET', '/comments');
    assert.equal(response.status, 200); assert.equal(response.body.comments.length, 100);
    assert.equal(response.body.comments[0].content, 'comment 2');
    assert.equal(response.body.comments[99].content, 'comment 101');
    assert.equal(response.body.commentCount, 101); assert.equal(response.body.hasMore, true);
});

test('comment rate limit spans posts and cannot be bypassed by concurrent requests', async t => {
    const { db, call } = await harness(t);
    const insert = db.prepare("INSERT INTO community_post_comments (post_id, username, content, created_at) VALUES (?, 'bob', 'seed', strftime('%Y-%m-%dT%H:%M:%fZ','now', ?))");
    for (let i = 0; i < 19; i++) insert.run(OTHER, '-10 minutes');
    insert.run(A, '-2 hours');
    const responses = await Promise.all(Array.from({ length: 12 }, () => call('POST', '/comments', { body: { content: 'parallel' } })));
    assert.equal(responses.filter(r => r.status === 201).length, 1);
    assert.equal(responses.filter(r => r.status === 429).length, 11);
    for (const r of responses.filter(r => r.status === 429)) assert.equal(r.headers.get('retry-after'), '3600');
    assert.equal(db.prepare("SELECT count(*) AS n FROM community_post_comments WHERE content = 'parallel'").get().n, 1);
});

test('visibility rechecked at write/read time when post is hidden after initial check', async t => {
    let db; let armed = false; let needle = '';
    const h = await harness(t, { before: async sql => {
        if (armed && sql.includes(needle)) { armed = false; db.prepare('UPDATE community_posts SET is_hidden = 1 WHERE id = ?').run(A); }
    } });
    db = h.db;
    for (const [method, suffix, body, sqlNeedle, table] of [
        ['PUT', '/reaction', { reaction: 'like' }, 'INSERT INTO community_post_reactions', 'community_post_reactions'],
        ['PUT', '/bookmark', { saved: true }, 'INSERT INTO community_post_bookmarks', 'community_post_bookmarks'],
        ['POST', '/views', undefined, 'INSERT INTO community_post_views', 'community_post_views'],
        ['POST', '/comments', { content: 'secret attempt' }, 'INSERT INTO community_post_comments', 'community_post_comments'],
        ['GET', '/comments', undefined, 'SELECT comment.id', 'community_post_comments']
    ]) {
        db.prepare('UPDATE community_posts SET is_hidden = 0 WHERE id = ?').run(A);
        needle = sqlNeedle; armed = true;
        const response = await h.call(method, suffix, { body });
        assert.equal(response.status, 404, suffix);
        assert.deepEqual(response.body, { success: false, message: 'The post was not found.' });
        assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE post_id = ?`).get(A).n, 0);
    }
});

test('database failures and malformed guard context fail closed without exposing internals', async t => {
    const bad = { prepare() { throw new Error('private database diagnostic'); } };
    const { call } = await harness(t, { d1: bad });
    for (const [method, suffix] of paths) {
        const body = suffix === '/reaction' ? { reaction: 'like' } : suffix === '/bookmark' ? { saved: true } : suffix === '/comments' && method === 'POST' ? { content: 'ok' } : undefined;
        const response = await call(method, suffix, { body });
        assert.equal(response.status, 503); assert.doesNotMatch(JSON.stringify(response.body), /diagnostic/);
    }
});


test('true multi-connection parallel writes retain unique interactions and atomic comment cap', { timeout: 30000 }, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'interactions-'));
    const path = join(directory, 'test.sqlite');
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 15000');
    db.exec(migration);
    db.prepare("INSERT INTO login_users (username,password_salt,password_hash) VALUES ('alice','s','h'),('bob','s','h')").run();
    db.prepare("INSERT INTO community_posts (id,username,content) VALUES (?,'alice','test')").run(A);
    const gate = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
    const workers = [];
    t.after(async () => { await Promise.all(workers.map(w => w.terminate())); db.close(); rmSync(directory, { recursive: true, force: true }); });
    const tasks = Array.from({ length: 5 }, () => {
        const worker = new Worker(new URL('./community-post-interactions-concurrency-helper.mjs', import.meta.url), {
            workerData: { path, gate, post: A, requests: 8 }
        });
        workers.push(worker);
        let onReady, onDone, onError;
        const ready = new Promise((resolve, reject) => { onReady = resolve; onError = reject; });
        const done = new Promise((resolve, reject) => {
            onDone = resolve;
            worker.on('error', reject);
            worker.on('exit', code => { if (code !== 0) reject(new Error(`worker exited ${code}`)); });
        });
        worker.on('error', onError);
        worker.on('message', message => message === 'ready' ? onReady() : onDone(message.codes));
        return { ready, done };
    });
    await Promise.all(tasks.map(task => task.ready));
    Atomics.store(new Int32Array(gate), 0, 1);
    Atomics.notify(new Int32Array(gate), 0);
    const allCodes = await Promise.all(tasks.map(task => task.done));
    for (const operation of ['reaction', 'bookmark', 'views']) {
        assert.ok(allCodes.flatMap(c => c[operation]).every(status => status === 200), operation);
    }
    const comments = allCodes.flatMap(c => c.comments);
    assert.equal(comments.filter(status => status === 201).length, 20);
    assert.equal(comments.filter(status => status === 429).length, 20);
    for (const table of ['community_post_reactions', 'community_post_bookmarks', 'community_post_views']) {
        assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE post_id = ? AND username = 'bob'`).get(A).n, 1, table);
    }
    assert.equal(db.prepare("SELECT count(*) AS n FROM community_post_comments WHERE username = 'bob'").get().n, 20);
});


test('an injected guard that fails to set a session cannot reach D1', async () => {
    let accessed = false;
    const routes = new Map();
    const app = {};
    for (const method of ['get', 'put', 'post']) app[method] = (path, guard, handler) => routes.set(`${method} ${path}`, handler);
    registerCommunityPostInteractionRoutes(app, { db: { prepare() { accessed = true; throw new Error('should not run'); } },
        ensureDatabaseInitialized: async () => {}, requireRegisteredCommunitySession: (_req, _res, next) => next() });
    const res = { headers: {}, status(code) { this.code = code; return this; }, set(name, value) { this.headers[name] = value; return this; },
        json(body) { this.body = body; return this; } };
    await routes.get('get /api/community/posts/:postId')({ params: { postId: A } }, res);
    assert.equal(res.code, 503); assert.equal(res.headers['Cache-Control'], 'no-store'); assert.equal(accessed, false);
});

test('an injected guard cannot skip registration or pass a D1 integer as a registered boolean', async () => {
    let accessed = false;
    const routes = new Map(); const app = {};
    for (const method of ['get', 'put', 'post']) app[method] = (path, guard, handler) => routes.set(`${method} ${path}`, handler);
    registerCommunityPostInteractionRoutes(app, { db: { prepare() { accessed = true; throw new Error('should not run'); } },
        ensureDatabaseInitialized: async () => {}, requireRegisteredCommunitySession: (_req, _res, next) => next() });
    for (const registered of [false, 0, 1, undefined, null]) {
        const res = { headers: {}, status(code) { this.code = code; return this; }, set(name, value) { this.headers[name] = value; return this; },
            json(body) { this.body = body; return this; } };
        await routes.get('get /api/community/posts/:postId')({ params: { postId: A }, communitySession: { username: 'bob', community_registered: registered } }, res);
        assert.equal(res.code, 403); assert.equal(res.headers['Cache-Control'], 'no-store');
        assert.equal(res.body.registrationRequired, true); assert.equal(accessed, false);
    }
});

test('avatar URL failures preserve the API response with a null avatar', async t => {
    const { call } = await harness(t, { avatar: async () => { throw new Error('test avatar error'); } });
    const detail = await call('GET');
    assert.equal(detail.status, 200); assert.equal(detail.body.post.avatarUrl, null);
    const comment = await call('POST', '/comments', { body: { content: 'avatar failure' } });
    assert.equal(comment.status, 201); assert.equal(comment.body.comment.avatarUrl, null);
    const list = await call('GET', '/comments');
    assert.equal(list.status, 200); assert.equal(list.body.comments[0].avatarUrl, null);
});

test('64-bit UID is passed to avatar signing as exact decimal text', async t => {
    const { db, call } = await harness(t);
    db.exec("UPDATE community_profiles SET uid = 9007199254740993 WHERE username IN ('alice', 'bob')");
    const detail = await call('GET');
    assert.equal(detail.status, 200);
    assert.equal(detail.body.post.avatarUrl, 'https://avatar.test/9007199254740993/alice.png');
    const comment = await call('POST', '/comments', { body: { content: 'test exact uid' } });
    assert.equal(comment.status, 201);
    assert.equal(comment.body.comment.avatarUrl, 'https://avatar.test/9007199254740993/bob.png');
    const list = await call('GET', '/comments');
    assert.equal(list.status, 200);
    assert.equal(list.body.comments[0].avatarUrl, 'https://avatar.test/9007199254740993/bob.png');
});


test('hiding a post before a reaction or bookmark deletion preserves existing rows', async t => {
    let db; let armed = false; let needle = '';
    const h = await harness(t, { before: async sql => {
        if (armed && sql.includes(needle)) { armed = false; db.prepare('UPDATE community_posts SET is_hidden = 1 WHERE id = ?').run(A); }
    } });
    db = h.db;
    db.prepare("INSERT INTO community_post_reactions (post_id,username,reaction) VALUES (?,'bob','like')").run(A);
    db.prepare("INSERT INTO community_post_bookmarks (post_id,username) VALUES (?,'bob')").run(A);
    for (const [suffix, body, table] of [
        ['/reaction', { reaction: null }, 'community_post_reactions'],
        ['/bookmark', { saved: false }, 'community_post_bookmarks']
    ]) {
        db.prepare('UPDATE community_posts SET is_hidden = 0 WHERE id = ?').run(A);
        needle = `DELETE FROM ${table}`; armed = true;
        const response = await h.call('PUT', suffix, { body });
        assert.equal(response.status, 404);
        assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE post_id = ? AND username = 'bob'`).get(A).n, 1);
    }
});
