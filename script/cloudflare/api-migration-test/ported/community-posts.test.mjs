// Node >= 22.5 and script/render/node_modules required. No network services or
// production resources are touched; the HTTP server listens on loopback only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import {
    COMMUNITY_POSTS_PATH as PATH, encodeCursor, normalizeContent, parseAuthor,
    parseCursor, parsePageSize, registerCommunityPostRoutes
} from './community-posts.mjs';

const require = createRequire(new URL('../../../render/package.json', import.meta.url));
const express = require('express');
const sourceFormat = require('../community-display-format.js');
const schema = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const id = n => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const iso = '2026-12-21T10:20:30.123Z';
const validFormat = { dateOrder: 'DMY', monthDisplay: 'long', dateSeparator: 'slash', timeFormat: '24-hour', midnightHour: 'zero-padded', amPmMarker: 'shown' };

function createD1(sqlite, calls, state) {
    return {
        prepare(sql) {
            return {
                bind(...values) {
                    for (const value of values) assert.ok(value === null || ['string', 'number'].includes(typeof value), 'D1-compatible bindings');
                    calls.push({ sql, values });
                    const execute = () => {
                        if (state.fail?.(sql, values)) throw new Error('injected private database failure');
                        return sqlite.prepare(sql);
                    };
                    return {
                        async first() { return execute().get(...values) ?? null; },
                        async all() {
                            if (state.unsuccessfulAll) return { success: false, results: [] };
                            return { success: true, results: execute().all(...values), meta: {} };
                        }
                    };
                }
            };
        }
    };
}

// This is a test double, not the Render guard. Production integration must port
// and inject a guard with the original cookie/session/origin/registration checks.
function testGuard(req, res, next) {
    res.set('Cache-Control', 'no-store');
    const token = req.get('Authorization');
    if (!token) return res.status(401).json({ success: false, message: 'Unauthenticated' });
    if (token === 'Bearer unregistered') return res.status(403).json({ success: false, registrationRequired: true, username: 'guest', message: 'Complete your Community registration to continue.' });
    const username = { 'Bearer alice': 'alice', 'Bearer bob': 'bob', 'Bearer charlie': 'charlie', 'Bearer dave': 'dave' }[token];
    if (!username) return res.status(401).json({ success: false, message: 'Unauthenticated' });
    req.communitySession = { username, community_registered: true };
    return next();
}

async function harness(options = {}) {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    sqlite.exec(schema);
    const calls = [];
    const state = {};
    const db = createD1(sqlite, calls, state);
    for (const [i, username] of ['alice', 'bob', 'charlie', 'dave'].entries()) {
        sqlite.prepare('INSERT INTO login_users (username, password_salt, password_hash) VALUES (?, ?, ?)').run(username, 'salt', 'hash');
        sqlite.prepare('INSERT INTO community_profiles (username, community_username, uid, nickname) VALUES (?, ?, ?, ?)').run(username, `${username}-handle`, i + 1, username.toUpperCase());
    }
    const app = express();
    app.use(express.json());
    registerCommunityPostRoutes(app, {
        db, requireRegisteredCommunitySession: options.guard || testGuard,
        getAvatarReadUrl: options.getAvatarReadUrl,
        ensureDatabaseInitialized: options.ensureDatabaseInitialized || (async () => {}),
        // This local fixture explicitly models a source with ASCII-compatible
        // lower/equality. This is not proof of the actual Render collation.
        identityComparisonVerified: options.identityComparisonVerified ?? true,
        ...(options.normalizeDisplayFormat ? { normalizeDisplayFormat: options.normalizeDisplayFormat } : {})
    });
    app.use((_req, res) => res.status(404).json({ error: 'unregistered route' }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    return {
        sqlite, calls, state,
        async request(path = PATH, { method = 'GET', token = 'alice', body } = {}) {
            const headers = {};
            if (token !== null) headers.Authorization = `Bearer ${token}`;
            if (body !== undefined) headers['Content-Type'] = 'application/json';
            const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
            return { status: response.status, headers: response.headers, body: await response.json() };
        },
        async close() { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); sqlite.close(); }
    };
}
function addPost(db, { id: postId, username, hidden = 0, createdAt = iso, content = 'post' }) {
    db.prepare('INSERT INTO community_posts (id, username, content, created_at, is_hidden) VALUES (?, ?, ?, ?, ?)').run(postId, username, content, createdAt, hidden);
}
function row(db, sql, ...values) { return db.prepare(sql).get(...values); }

const withHarness = fn => async () => {
    const h = await harness();
    try { await fn(h); } finally { await h.close(); }
};

test('helpers retain validation, Unicode normalization and opaque cursor format', () => {
    assert.equal(parsePageSize(undefined), 20);
    assert.equal(parsePageSize('01'), 1);
    for (const x of ['0', '51', '100', '-1', ['1']]) assert.equal(parsePageSize(x), null);
    assert.equal(parseAuthor(' Ａｌｉｃｅ '), 'Alice');
    for (const x of ['', '../alice', 'x'.repeat(129), ['alice']]) assert.equal(parseAuthor(x), undefined);
    assert.equal(normalizeContent('  hi\r\n世界\r  '), 'hi\n世界');
    assert.equal(normalizeContent('😀'.repeat(5000)), '😀'.repeat(5000));
    assert.equal(normalizeContent('😀'.repeat(5001)), null);
    const cursor = encodeCursor({ id: id(1), created_at: iso });
    assert.deepEqual(parseCursor(cursor), { id: id(1), createdAt: iso });
    for (const x of ['@@', 'nonsense', 'a'.repeat(513), ['x']]) assert.equal(parseCursor(x), undefined);
    // Compare the port with the original Node encoder and permissive decoder.
    const original = require('./community-posts.js');
    assert.equal(cursor, original.encodeCursor({ id: id(1), created_at: iso }));
    for (const x of [cursor, `${cursor}A`, `${cursor}AA`, 'eyJ4IjoxfQ', 'x']) assert.deepEqual(parseCursor(x), original.parseCursor(x));
});

test('all six routes require registered sessions and reject a broken guard', async () => {
    const h = await harness();
    try {
        const routes = [
            [PATH + '/profile-preferences', 'GET'], [PATH + '/profile/alice-handle', 'GET'],
            [PATH, 'GET'], [PATH, 'POST'], [PATH + '/' + id(1), 'PATCH'], [PATH + '/' + id(1), 'DELETE']
        ];
        for (const [path, method] of routes) {
            for (const token of [null, 'unregistered']) {
                const r = await h.request(path, { method, token, body: method === 'PATCH' ? { isHidden: true } : method === 'POST' ? { content: 'x' } : undefined });
                assert.equal(r.status, token === null ? 401 : 403, `${method} ${path}`);
                assert.equal(r.headers.get('cache-control'), 'no-store');
            }
        }
        assert.equal(h.calls.length, 0);
        assert.equal(row(h.sqlite, 'SELECT count(*) AS n FROM community_posts').n, 0);
    } finally { await h.close(); }
    const broken = await harness({ guard: (_req, _res, next) => next() });
    try { assert.equal((await broken.request()).status, 503); assert.equal(broken.calls.length, 0); } finally { await broken.close(); }
    for (const registration of [false, 1, undefined]) {
        const unsafe = await harness({ guard: (req, _res, next) => {
            req.communitySession = { username: 'alice', community_registered: registration }; next();
        } });
        try { assert.equal((await unsafe.request()).status, 403); assert.equal(unsafe.calls.length, 0); } finally { await unsafe.close(); }
    }
});

test('unverified source identity collation leaves profile lookup unregistered and author filtering unavailable', async () => {
    const h = await harness({ identityComparisonVerified: false });
    try {
        assert.equal((await h.request(PATH + '/profile/alice-handle')).status, 404);
        assert.equal((await h.request(PATH + '?author=alice-handle')).status, 503);
        assert.equal(h.calls.length, 0);
        assert.equal((await h.request(PATH)).status, 200, 'unfiltered feed remains available');
        assert.equal((await h.request(PATH + '/profile-preferences')).status, 200);
    } finally { await h.close(); }
});

test('preferences parse D1 JSON, preserve profile hash and only read viewer Community profile', withHarness(async h => {
    h.sqlite.prepare(`UPDATE community_profiles SET nickname=?, gender=?, birth_date=?, description=?, avatar_key=?,
        preferred_locale=?, appearance_preference=?, display_format=? WHERE username='alice'`)
        .run('Alice A', 'female', '1995-06-17', 'hello', 'private/key', 'zh-TW', 'dark', JSON.stringify(validFormat));
    const response = await h.request(PATH + '/profile-preferences');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(response.body, {
        success: true, preferredLocale: 'zh-TW', appearancePreference: 'dark', displayFormat: sourceFormat.normalize(validFormat),
        profileHandle: 'alice-handle', profileVersion: createHash('sha256').update(JSON.stringify(['alice', 'alice-handle', 'Alice A', 'female', '1995-06-17', 'private/key', 'hello'])).digest('hex')
    });
    assert.doesNotMatch(JSON.stringify(response.body), /private\/key/);
    h.sqlite.prepare("UPDATE community_profiles SET appearance_preference='light', display_format='[1]' WHERE username='alice'").run();
    const changed = await h.request(PATH + '/profile-preferences');
    assert.equal(changed.body.profileVersion, response.body.profileVersion);
    assert.equal(changed.body.displayFormat, null);
    h.sqlite.prepare("UPDATE community_profiles SET description='new' WHERE username='alice'").run();
    assert.notEqual((await h.request(PATH + '/profile-preferences')).body.profileVersion, response.body.profileVersion);
    h.sqlite.prepare("DELETE FROM community_profiles WHERE username='alice'").run();
    assert.deepEqual((await h.request(PATH + '/profile-preferences')).body, { success: true, preferredLocale: null, appearancePreference: null, displayFormat: null, profileHandle: null, profileVersion: null });
    assert.ok(h.calls.every(call => !/account_profiles|account_language_preferences/i.test(call.sql)));
}));

test('profile lookup handles case, ownership, dates, avatar errors and unsupported Unicode safely', async () => {
    const seen = [];
    const h = await harness({ getAvatarReadUrl: async (key, uid) => { seen.push([key, uid]); return `https://avatar.test/${uid}`; } });
    try {
        h.sqlite.prepare("UPDATE community_profiles SET uid=?, nickname=?, gender=?, birth_date=?, description=?, avatar_key=? WHERE username='alice'")
            .run(9007199254740993n, 'Alice A', 'female', '1995-06-17', '保持好奇', 'avatars/9007199254740993/key');
        const own = await h.request(PATH + '/profile/ALICE-HANDLE');
        assert.equal(own.status, 200);
        assert.deepEqual(own.body, { success: true, username: 'alice', handle: 'alice-handle', nickname: 'Alice A', gender: 'female', birthDate: '1995-06-17', isOwnProfile: true, description: '保持好奇', avatarPresent: true, avatarUrl: 'https://avatar.test/9007199254740993' });
        assert.deepEqual(seen, [['avatars/9007199254740993/key', '9007199254740993']]);
        assert.equal((await h.request(PATH + '/profile/alice-handle', { token: 'bob' })).body.isOwnProfile, false);
        assert.equal((await h.request(PATH + '/profile/notfound')).status, 404);
        assert.equal((await h.request(PATH + '/profile/%2E%2E%2Falice')).status, 400);
        assert.equal((await h.request(PATH + '/profile/' + encodeURIComponent('K'))).status, 503);
    } finally { await h.close(); }
    const failingAvatar = await harness({ getAvatarReadUrl: async () => { throw new Error('unavailable'); } });
    try {
        failingAvatar.sqlite.prepare("UPDATE community_profiles SET avatar_key='private' WHERE username='alice'").run();
        const r = await failingAvatar.request(PATH + '/profile/alice-handle');
        assert.equal(r.status, 200); assert.equal(r.body.avatarPresent, true); assert.equal(r.body.avatarUrl, null);
    } finally { await failingAvatar.close(); }
});

test('feed isolates hidden posts, aggregates interactions, resolves friendship and paginates ties', async () => {
    const signed = [];
    const h = await harness({ getAvatarReadUrl: async (key, uid) => { signed.push([key, uid]); return `https://avatar.test/${uid}`; } });
    try {
        h.sqlite.prepare("UPDATE community_profiles SET avatar_key='alice-key', nickname='  Alice A  ' WHERE username='alice'").run();
        for (const post of [
            { id: id(4), username: 'bob', hidden: 1, content: 'bob secret' },
            { id: id(3), username: 'alice', hidden: 1, content: 'alice secret' },
            { id: id(2), username: 'alice', content: 'alice public' },
            { id: id(1), username: 'bob', content: 'bob public' },
            { id: id(0), username: 'charlie', createdAt: '2026-12-20T10:20:30.123Z' }
        ]) addPost(h.sqlite, post);
        h.sqlite.prepare("INSERT INTO community_friend_requests(user_a,user_b,requester_username,status) VALUES('alice','bob','bob','pending')").run();
        h.sqlite.prepare("INSERT INTO community_post_reactions(post_id,username,reaction) VALUES(?,'alice','like'),(?,'charlie','dislike')").run(id(1), id(1));
        h.sqlite.prepare("INSERT INTO community_post_bookmarks(post_id,username) VALUES(?,'alice')").run(id(1));
        h.sqlite.prepare("INSERT INTO community_post_views(post_id,username) VALUES(?,'alice')").run(id(1));
        h.sqlite.prepare("INSERT INTO community_post_comments(post_id,username,content) VALUES(?,'alice','comment')").run(id(1));
        const r = await h.request(PATH + '?limit=50');
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('cache-control'), 'no-store');
        assert.deepEqual(r.body.posts.map(p => p.id), [id(3), id(2), id(1), id(0)]);
        assert.equal(r.body.posts[0].isHidden, true);
        assert.equal(r.body.posts[0].author, 'Alice A');
        assert.equal(r.body.viewer.avatarUrl, 'https://avatar.test/1');
        assert.deepEqual(signed, [['alice-key', '1']], 'avatar signed once for viewer and repeated author');
        const b = r.body.posts[2];
        assert.deepEqual({ like: b.likeCount, dislike: b.dislikeCount, comments: b.commentCount, bookmarks: b.bookmarkCount, views: b.viewCount, reaction: b.viewerReaction, saved: b.isSaved, friend: b.friendRequestStatus },
            { like: 1, dislike: 1, comments: 1, bookmarks: 1, views: 1, reaction: 'like', saved: true, friend: 'incoming_pending' });
        assert.equal(r.body.nextCursor, null);
        const bob = await h.request(PATH, { token: 'bob' });
        assert.deepEqual(bob.body.posts.map(p => p.id), [id(4), id(2), id(1), id(0)]);
        assert.equal(bob.body.posts.find(p => p.id === id(2)).friendRequestStatus, 'outgoing_pending');
        const filtered = await h.request(PATH + '?author=%EF%BC%A2%EF%BD%8F%EF%BD%82-HANDLE');
        assert.deepEqual(filtered.body.posts.map(p => p.id), [id(1)]);
        assert.equal((await h.request(PATH + '?author=' + encodeURIComponent('界'))).status, 503);
        assert.equal((await h.request(PATH + '?author=notfound')).body.posts.length, 0);
        const paged = [];
        let path = PATH + '?limit=1';
        while (path) {
            const page = await h.request(path);
            assert.equal(page.status, 200);
            paged.push(...page.body.posts.map(p => p.id));
            path = page.body.nextCursor ? PATH + '?limit=1&cursor=' + page.body.nextCursor : null;
        }
        assert.deepEqual(paged, [id(3), id(2), id(1), id(0)]);
        const uppercaseCursor = encodeCursor({ id: id(2).toUpperCase(), created_at: iso });
        const following = await h.request(PATH + '?cursor=' + uppercaseCursor);
        assert.deepEqual(following.body.posts.map(p => p.id), [id(1), id(0)]);
        h.sqlite.prepare("UPDATE community_friend_requests SET status='accepted'").run();
        assert.equal((await h.request(PATH)).body.posts.find(p => p.id === id(1)).friendRequestStatus, 'accepted');
        h.sqlite.prepare("UPDATE community_friend_requests SET status='declined'").run();
        assert.equal((await h.request(PATH)).body.posts.find(p => p.id === id(1)).friendRequestStatus, 'none');
    } finally { await h.close(); }
});

test('feed and path validation reject invalid inputs before any SQL', withHarness(async h => {
    for (const query of ['?limit=0', '?limit=51', '?limit=1&limit=2', '?author=..%2Falice', '?cursor=invalid!', '?cursor=a'.padEnd(530, 'a')]) {
        assert.equal((await h.request(PATH + query)).status, 400, query);
    }
    const outside = encodeCursor({ id: id(1), created_at: '+010000-01-01T00:00:00.000Z' });
    assert.equal((await h.request(PATH + '?cursor=' + outside)).status, 503);
    assert.equal((await h.request(PATH + '/bad', { method: 'PATCH', body: { isHidden: true } })).status, 400);
    assert.equal((await h.request(PATH + '/' + id(1), { method: 'PATCH', body: { isHidden: 1 } })).status, 400);
    assert.equal((await h.request(PATH + '/bad', { method: 'DELETE' })).status, 400);
    assert.equal((await h.request(PATH, { method: 'POST', body: { content: ' '.repeat(20) } })).status, 400);
    assert.equal((await h.request(PATH, { method: 'POST', body: { content: 'x'.repeat(5001) } })).status, 400);
    assert.equal(h.calls.length, 0);
}));

test('visibility and delete are owner-only, UUID-normalized and cascade interactions', withHarness(async h => {
    addPost(h.sqlite, { id: id(1), username: 'alice' });
    h.sqlite.prepare("INSERT INTO community_post_reactions(post_id,username,reaction) VALUES(?,'bob','like')").run(id(1));
    h.sqlite.prepare("INSERT INTO community_post_comments(post_id,username,content) VALUES(?,'bob','comment')").run(id(1));
    const url = PATH + '/' + id(1).toUpperCase();
    assert.equal((await h.request(url, { method: 'PATCH', token: 'bob', body: { isHidden: true } })).status, 404);
    assert.equal((await h.request(url, { method: 'DELETE', token: 'bob' })).status, 404);
    assert.deepEqual((await h.request(url, { method: 'PATCH', body: { isHidden: true } })).body, { success: true, id: id(1), isHidden: true });
    assert.deepEqual((await h.request(url, { method: 'PATCH', body: { isHidden: false } })).body, { success: true, id: id(1), isHidden: false });
    assert.deepEqual((await h.request(url, { method: 'DELETE' })).body, { success: true, id: id(1) });
    assert.equal((await h.request(url, { method: 'DELETE' })).status, 404);
    assert.equal(row(h.sqlite, 'SELECT count(*) AS n FROM community_post_reactions').n, 0);
    assert.equal(row(h.sqlite, 'SELECT count(*) AS n FROM community_post_comments').n, 0);
}));

test('publishing is normalized, bound, rate-limited per owner and atomic under concurrent requests', withHarness(async h => {
    // More than ten minutes old must not contribute; another user is isolated.
    h.sqlite.prepare("INSERT INTO community_posts(username,content,created_at) VALUES('alice','old',strftime('%Y-%m-%dT%H:%M:%fZ','now','-11 minutes'))").run();
    const text = "  hi\r\n'); DROP TABLE login_users; --  ";
    const first = await h.request(PATH, { method: 'POST', body: { content: text, username: 'bob' } });
    assert.equal(first.status, 201);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.equal(first.body.post.username, 'alice');
    assert.equal(first.body.post.content, "hi\n'); DROP TABLE login_users; --");
    assert.equal(first.body.post.isHidden, false);
    assert.equal(first.body.post.isSaved, false);
    assert.equal(first.body.post.friendRequestStatus, 'none');
    assert.match(first.body.post.createdAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    const responses = await Promise.all(Array.from({ length: 10 }, (_, i) => h.request(PATH, { method: 'POST', body: { content: `parallel ${i}` } })));
    assert.equal(responses.filter(r => r.status === 201).length, 4);
    assert.equal(responses.filter(r => r.status === 429).length, 6);
    assert.equal(responses.find(r => r.status === 429).headers.get('retry-after'), '600');
    assert.equal((await h.request(PATH, { method: 'POST', token: 'bob', body: { content: 'bob' } })).status, 201);
    assert.equal(row(h.sqlite, 'SELECT count(*) AS n FROM login_users').n, 4);
    const write = h.calls.find(x => /INSERT INTO community_posts/.test(x.sql));
    assert.ok(write.values.includes("hi\n'); DROP TABLE login_users; --"));
    assert.ok(!write.sql.includes('DROP TABLE'));
    assert.equal((await h.request(PATH + '/' + first.body.post.id, { method: 'DELETE' })).status, 200);
    assert.equal((await h.request(PATH, { method: 'POST', body: { content: 'again' } })).status, 201);
}));

test('rate window counts recent posts but excludes posts just outside ten minutes', withHarness(async h => {
    const insert = h.sqlite.prepare(`INSERT INTO community_posts (username, content, created_at)
        VALUES ('alice', 'window fixture', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?))`);
    for (let n = 0; n < 4; n++) insert.run('-599 seconds');
    insert.run('-601 seconds');
    assert.equal((await h.request(PATH, { method: 'POST', body: { content: 'fifth' } })).status, 201);
    assert.equal((await h.request(PATH, { method: 'POST', body: { content: 'sixth' } })).status, 429);
}));

test('a profile lookup failure after a committed post returns 503 without falsely claiming rollback', withHarness(async h => {
    h.state.fail = sql => /FROM community_profiles profile/.test(sql);
    const r = await h.request(PATH, { method: 'POST', body: { content: 'committed before failure' } });
    assert.equal(r.status, 503);
    assert.equal(row(h.sqlite, "SELECT count(*) AS n FROM community_posts WHERE content='committed before failure'").n, 1);
}));

test('database/init failure and unsuccessful D1 result fail closed with original endpoint-specific 503 shapes', async () => {
    const h = await harness();
    try {
        h.state.fail = () => true;
        const requests = [
            [PATH + '/profile-preferences', 'GET', undefined, 'Your Community preferences could not be loaded right now.'],
            [PATH + '/profile/alice-handle', 'GET', undefined, 'The profile avatar could not be loaded right now.'],
            [PATH, 'GET', undefined, 'The Community feed is temporarily unavailable. Please try again.'],
            [PATH, 'POST', { content: 'x' }, 'Your post could not be published right now. Please try again.'],
            [PATH + '/' + id(1), 'PATCH', { isHidden: true }, 'The post visibility could not be changed right now. Please try again.'],
            [PATH + '/' + id(1), 'DELETE', undefined, 'The post could not be deleted right now. Please try again.']
        ];
        for (const [path, method, body, message] of requests) {
            const r = await h.request(path, { method, body });
            assert.equal(r.status, 503); assert.deepEqual(r.body, { success: false, message });
            assert.equal(r.headers.get('cache-control'), 'no-store');
        }
        h.state.fail = null; h.state.unsuccessfulAll = true;
        assert.equal((await h.request()).status, 503);
    } finally { await h.close(); }
    const badInit = await harness({ ensureDatabaseInitialized: async () => { throw new Error('init failed'); } });
    try { assert.equal((await badInit.request(PATH + '/profile-preferences')).status, 503); assert.equal(badInit.calls.length, 0); } finally { await badInit.close(); }
});

test('dependency contract refuses registration without a D1 binding or guard', () => {
    const app = { get() {}, post() {}, patch() {}, delete() {} };
    assert.throws(() => registerCommunityPostRoutes(app, { db: {}, requireRegisteredCommunitySession: testGuard }), TypeError);
    assert.throws(() => registerCommunityPostRoutes(app, { db: { prepare() {} } }), TypeError);
    const paths = [];
    const record = { get: path => paths.push(`GET ${path}`), post: path => paths.push(`POST ${path}`),
        patch: path => paths.push(`PATCH ${path}`), delete: path => paths.push(`DELETE ${path}`) };
    registerCommunityPostRoutes(record, { db: { prepare() {} }, requireRegisteredCommunitySession: testGuard });
    assert.equal(paths.length, 5);
    assert.ok(!paths.includes(`GET ${PATH}/profile/:username`));
});
