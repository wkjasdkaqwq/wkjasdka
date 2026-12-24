// LOCAL-ONLY synthetic data; no network except an ephemeral 127.0.0.1 listener.
// Run from repository root: node --no-warnings --test script/cloudflare/api-migration-test/ported/password-login-experiment.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { runInNewContext } from 'node:vm';
import { registerPasswordLoginExperiment } from './password-login-experiment.mjs';
import { SESSION_TTL_MS, setSessionCookie, hashSessionToken } from './security-session.mjs';

const require = createRequire(new URL('../../../render/package.json', import.meta.url));
const express = require('express');
const schema = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const source = readFileSync(new URL('../../../render/server.js', import.meta.url), 'utf8');
const PASSWORD = 'correct horse battery staple';
const SALT = '00112233445566778899aabbccddeeff';
const HASH = '5699cfee2c5c280e66678242092f368ce88ff05305af2c75a9e629d473deb2165b3797e0e31ec3cda30414573befb697f928384c38b187e8c176107e5be20f01';
const OTHER_HASH = crypto.scryptSync('bob password', SALT, 64).toString('hex');
const TIME = '2001-02-03T04:05:06.000Z';
const ERROR = { success: false, message: '登录服务暂时不可用，请稍后重试。' };
const DENIED = { success: false, message: '某些数据可能不对' };
const future = '2099-01-01T00:00:00.000Z';
const cryptoHash = value => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

function user(db, name, hash = HASH) {
    db.prepare('INSERT INTO login_users(username,password_salt,password_hash,created_at) VALUES(?,?,?,?)')
        .run(name, SALT, hash, TIME);
}
function profile(db, name, email, uid) {
    db.prepare(`INSERT INTO account_profiles(uid,username,email,first_name,last_name,nickname,birth_date,gender)
        VALUES(?,?,?,'Test','User','Test','2000-01-01','prefer-not-to-say')`).run(uid, name, email);
}
function enabled(db, name) {
    db.prepare('INSERT INTO account_two_step_settings(username,enabled_at,updated_at) VALUES(?,?,?)').run(name, TIME, TIME);
}
function count(db) { return db.prepare('SELECT count(*) AS n FROM login_sessions').get().n; }
function cookieValue(response) {
    const cookies = response.headers.getSetCookie();
    if (cookies.length !== 1) return '';
    const match = /^specialgo_session=([a-f0-9]{64});/.exec(cookies[0]);
    return match ? match[1] : '';
}
function noCookie(response) { assert.ok(response.headers.getSetCookie().length === 0, 'no cookie on failure'); }
function check(response, status, body) {
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    if (body) assert.ok(JSON.stringify(response.body) === JSON.stringify(body), 'expected response body');
    if (status !== 200) noCookie(response);
}
function success(response) {
    check(response, 200);
    assert.deepEqual(Object.keys(response.body).sort(), ['expiresAt', 'message', 'success']);
    assert.equal(response.body.success, true);
    assert.ok(response.body.message === 'Login success', 'expected success message');
    assert.ok(Number.isFinite(Date.parse(response.body.expiresAt)));
    assert.ok(Math.abs(Date.parse(response.body.expiresAt) - (Date.now() + SESSION_TTL_MS)) < 10_000);
    const value = cookieValue(response);
    assert.ok(value !== '', 'a secure session cookie was issued');
    const cookie = response.headers.getSetCookie()[0];
    for (const part of ['Domain=.specialgo.net', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', `Max-Age=${SESSION_TTL_MS / 1000}`]) {
        assert.ok(cookie.includes(part), 'expected cookie attribute');
    }
    assert.ok(!JSON.stringify(response.body).includes(value), 'response body excludes token');
    return value;
}

// Evaluate only the exact original login callback. The query adapter below maps
// its PostgreSQL calls to the synthetic SQLite fixture; the source is not imported
// or started. This checks HTTP branches on ASCII data, not PostgreSQL collation,
// transaction locking, real deployment or the full MFA flow.
function mountOriginal(app, db) {
    const begin = source.indexOf('app.post("/api/login", async (req, res) => {');
    const end = source.indexOf('\napp.post("/api/login/send-mfa-code"', begin);
    assert.ok(begin >= 0 && end > begin);
    const query = async (_sql, args) => {
        const rows = db.prepare(`SELECT u.username,u.password_salt,u.password_hash
            FROM login_users u LEFT JOIN account_profiles p ON p.username=u.username
            WHERE lower(u.username)=lower(?) OR lower(p.email)=lower(?)
            ORDER BY (lower(u.username)=lower(?)) DESC LIMIT 1`).all(args[0], args[0], args[0]);
        return { rowCount: rows.length, rows };
    };
    const client = { async query(sql, args = []) {
        if (sql.startsWith('SELECT 1 FROM account_totp') || sql.includes('FROM account_recovery_code_sets')) return { rowCount: 0, rows: [] };
        if (sql.startsWith('SELECT enabled_at FROM account_two_step_settings')) {
            const rows = db.prepare('SELECT enabled_at FROM account_two_step_settings WHERE username=?').all(args[0]);
            return { rowCount: rows.length, rows };
        }
        if (sql.startsWith('SELECT credential_id, transports FROM account_passkeys')) return { rowCount: 0, rows: [] };
        if (sql.startsWith('DELETE FROM login_sessions WHERE expires_at')) {
            db.prepare("DELETE FROM login_sessions WHERE expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
        } else if (sql.startsWith('INSERT INTO login_sessions')) {
            db.prepare('INSERT INTO login_sessions(token_hash,username,expires_at,user_agent) VALUES(?,?,?,?)').run(...args);
        } else if (!['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) throw new Error('Unexpected reference query');
        return { rowCount: 0, rows: [] };
    }, release() {} };
    // Wrap the cross-realm async handler in a native Promise-returning handler so
    // Express does not emit its Promise-like deprecation warning.
    const referenceApp = { post(path, handler) { app.post(path, async (req, res) => handler(req, res)); } };
    runInNewContext(source.slice(begin, end), {
        app: referenceApp, crypto, Buffer, scryptAsync: promisify(crypto.scrypt), PASSWORD_KEY_LENGTH: 64,
        SESSION_TTL_MS, setSessionCookie, hashSessionToken: cryptoHash,
        getSessionUserAgent: req => (req.get('User-Agent') || '').slice(0, 512) || null,
        ensureDatabaseInitialized: async () => {}, acquireRegistrationLocks: async () => {},
        getRecoveryCodeVerificationTargets: async () => ({ emails: [], phone: null }),
        pool: { query, connect: async () => client }, console: { error() {} }
    });
}

async function setup({ original = false, withProfile = true } = {}) {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys=ON');
    sqlite.exec(schema);
    user(sqlite, 'Alice');
    user(sqlite, 'Bob', OTHER_HASH);
    if (withProfile) { profile(sqlite, 'Alice', 'alice@example.test', 1); profile(sqlite, 'Bob', 'bob@example.test', 2); }
    const state = { afterRead: null, beforeInsert: null, lookupFault: null, writeFault: null, initFault: false, cookieFault: false, reads: 0, writes: 0 };
    const db = { prepare(sql) { return { bind(...values) { return { async all() {
        const writing = sql.trimStart().startsWith('INSERT INTO login_sessions');
        if (!writing) {
            state.reads++;
            if (state.lookupFault === 'throw') throw new Error('sensitive-raw-db-error');
            if (state.lookupFault === 'invalid') return { success: false, results: [] };
            if (state.lookupFault === 'malformed') return { success: true, results: [{}] };
            const rows = sqlite.prepare(sql).all(...values);
            if (state.afterRead) await state.afterRead();
            return { success: true, results: rows };
        }
        state.writes++;
        if (state.beforeInsert) await state.beforeInsert();
        if (state.writeFault === 'throw') throw new Error('sensitive-raw-db-error');
        if (state.writeFault === 'invalid-before') return { success: false, results: [] };
        const rows = sqlite.prepare(sql).all(...values);
        if (state.writeFault === 'invalid-after') return { success: false, results: [] };
        if (state.writeFault === 'bad-row-after') return { success: true, results: [{}] };
        return { success: true, results: rows };
    } }; } }; } };
    const app = express();
    // Cover parser errors before route: the registrar itself cannot set headers for
    // malformed JSON rejected by an earlier body parser.
    app.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
    app.use(express.json({ limit: '64kb' }));
    app.use((err, _req, res, _next) => res.status(err.status || 400).json({ success: false, message: 'Invalid request body.' }));
    app.use((_req, res, next) => {
        if (state.cookieFault) res.cookie = () => { res.append('Set-Cookie', 'staged=redacted'); throw new Error('sensitive-cookie-error'); };
        next();
    });
    if (original) mountOriginal(app, sqlite);
    else registerPasswordLoginExperiment(app, { db, ensureDatabaseInitialized: async () => { if (state.initFault) throw new Error('sensitive-init-error'); } });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    return { sqlite, state, db, async request(body, options = {}) {
        const response = await fetch(base + '/api/login', { method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
            body: options.raw !== undefined ? options.raw : JSON.stringify(body) });
        return { status: response.status, headers: response.headers, body: await response.json() };
    }, async close() { await new Promise((resolve, reject) => server.close(e => e ? reject(e) : resolve())); sqlite.close(); } };
}
const run = (fn, opts) => async () => { const h = await setup(opts); try { await fn(h); } finally { await h.close(); } };

// No token (including a synthetic one) is ever included in a test's output.
test('ASCII username and primary-email logins use real scrypt, hash-only persistence, and exact cookie contract', run(async h => {
    const a = await h.request({ username: '  aLiCe  ', password: PASSWORD }, { headers: { 'User-Agent': 'synthetic-test-agent' } });
    const tokenA = success(a);
    const recordA = h.sqlite.prepare('SELECT * FROM login_sessions WHERE token_hash=?').get(cryptoHash(tokenA));
    assert.ok(recordA && recordA.username === 'Alice' && recordA.user_agent === 'synthetic-test-agent');
    assert.ok(recordA.expires_at === a.body.expiresAt, 'expiry matches stored row');
    assert.ok(!Object.values(recordA).includes(tokenA), 'raw token not persisted');
    const b = await h.request({ username: 'ALICE@EXAMPLE.TEST', password: PASSWORD });
    const tokenB = success(b);
    assert.ok(tokenA !== tokenB, 'independent random session tokens');
    assert.ok(h.sqlite.prepare('SELECT username FROM login_sessions WHERE token_hash=?').get(cryptoHash(tokenB))?.username === 'Alice');
    assert.ok((await hashSessionToken(tokenA)) === cryptoHash(tokenA));
    assert.equal(count(h.sqlite), 2);
}));

test('invalid, unsupported, missing, wrong password and SQL injection all return uniform 401 without writing', run(async h => {
    const cases = [
        {}, { username: 'unknown', password: PASSWORD }, { username: 'Alice', password: 'wrong' },
        { username: 'Alice', password: '' }, { username: 7, password: PASSWORD },
        { username: 'x'.repeat(129), password: PASSWORD }, { username: 'Alice', password: 'x'.repeat(1025) },
        { username: '爱丽丝', password: PASSWORD }, { username: '\tAlice', password: PASSWORD },
        { username: 'Alice\u0000', password: PASSWORD }, { username: "' OR 1=1 --", password: PASSWORD }
    ];
    for (const input of cases) check(await h.request(input), 401, DENIED);
    assert.equal(count(h.sqlite), 0);
    check(await h.request({}, { raw: '{' }), 400, { success: false, message: 'Invalid request body.' });
}));

test('username wins over another account primary email; secondary addresses never authenticate', run(async h => {
    user(h.sqlite, 'alice@example.test', OTHER_HASH);
    check(await h.request({ username: 'ALICE@example.test', password: PASSWORD }), 401, DENIED);
    const response = await h.request({ username: 'ALICE@example.test', password: 'bob password' });
    const token = success(response);
    assert.ok(h.sqlite.prepare('SELECT username FROM login_sessions WHERE token_hash=?').get(cryptoHash(token))?.username === 'alice@example.test');
    h.sqlite.prepare('INSERT INTO account_email_addresses(username,email) VALUES(?,?)').run('Alice', 'secondary@example.test');
    check(await h.request({ username: 'secondary@example.test', password: PASSWORD }), 401, DENIED);
}));

test('MFA enabled at lookup is fail-closed 503; wrong password remains 401', run(async h => {
    enabled(h.sqlite, 'Alice');
    check(await h.request({ username: 'Alice', password: 'wrong' }), 401, DENIED);
    check(await h.request({ username: 'Alice', password: PASSWORD }), 503, ERROR);
    assert.equal(h.state.writes, 0); assert.equal(count(h.sqlite), 0);
}));

test('absent profile and disabled MFA permit username login; user-agent is truncated and bound safely', run(async h => {
    h.sqlite.prepare('INSERT INTO account_two_step_settings(username,updated_at) VALUES(?,?)').run('Alice', TIME);
    const agent = `synthetic-';--${'a'.repeat(600)}`;
    const response = await h.request({ username: 'Alice', password: PASSWORD }, { headers: { 'User-Agent': agent } });
    const token = success(response);
    const row = h.sqlite.prepare('SELECT user_agent FROM login_sessions WHERE token_hash=?').get(cryptoHash(token));
    assert.ok(row.user_agent === agent.slice(0, 512), 'user agent is safely persisted and truncated');
}, { withProfile: false }));

test('original callback and candidate agree for ASCII success / 401, while MFA differs explicitly', async () => {
    const legacy = await setup({ original: true });
    const candidate = await setup();
    try {
        for (const input of [
            { username: '  ALICE  ', password: PASSWORD },
            { username: 'alice@example.test', password: PASSWORD },
            { username: 'nobody', password: PASSWORD }, { username: 'Alice', password: 'wrong' }, {}
        ]) {
            const old = await legacy.request(input); const now = await candidate.request(input);
            assert.equal(now.status, old.status);
            assert.equal(now.headers.get('cache-control'), old.headers.get('cache-control'));
            if (old.status === 200) {
                success(old); success(now);
                assert.ok(now.body.message === old.body.message, 'success messages agree');
                assert.equal(now.body.success, old.body.success);
            } else { check(old, 401, DENIED); check(now, 401, DENIED); }
        }
        enabled(legacy.sqlite, 'Alice'); enabled(candidate.sqlite, 'Alice');
        check(await legacy.request({ username: 'Alice', password: PASSWORD }), 409,
            { success: false, message: 'Two-step verification is enabled but no verification method is currently available. Contact support.' });
        check(await candidate.request({ username: 'Alice', password: PASSWORD }), 503, ERROR);
    } finally { await legacy.close(); await candidate.close(); }
});

const races = [
    ['password salt changed', h => h.sqlite.prepare('UPDATE login_users SET password_salt=? WHERE username=?').run('f'.repeat(32), 'Alice')],
    ['password hash changed', h => h.sqlite.prepare('UPDATE login_users SET password_hash=? WHERE username=?').run(OTHER_HASH, 'Alice')],
    ['password hash spelling changed only by case', h => h.sqlite.prepare('UPDATE login_users SET password_hash=? WHERE username=?').run(HASH.toUpperCase(), 'Alice')],
    ['password version changed even with equal values', h => h.sqlite.prepare('UPDATE login_users SET password_changed_at=? WHERE username=?').run(future, 'Alice')],
    ['account deleted', h => h.sqlite.prepare('DELETE FROM login_users WHERE username=?').run('Alice')],
    ['account recreated under same name and credentials', h => { h.sqlite.prepare('DELETE FROM login_users WHERE username=?').run('Alice'); h.sqlite.prepare('INSERT INTO login_users(username,password_salt,password_hash,created_at) VALUES(?,?,?,?)').run('Alice', SALT, HASH, future); }],
    ['primary email changed', h => h.sqlite.prepare('UPDATE account_profiles SET email=? WHERE username=?').run('new@example.test', 'Alice')],
    ['primary email changed only by case', h => h.sqlite.prepare('UPDATE account_profiles SET email=? WHERE username=?').run('ALICE@example.test', 'Alice')],
    ['profile removed', h => h.sqlite.prepare('DELETE FROM account_profiles WHERE username=?').run('Alice')],
    ['primary email transferred', h => { h.sqlite.prepare('UPDATE account_profiles SET email=? WHERE username=?').run('new@example.test', 'Alice'); h.sqlite.prepare('UPDATE account_profiles SET email=? WHERE username=?').run('alice@example.test', 'Bob'); }],
    ['username gains priority over the email', h => user(h.sqlite, 'alice@example.test', OTHER_HASH)],
    ['two-step enabled by insert', h => enabled(h.sqlite, 'Alice')],
    ['disabled two-step setting inserted', h => h.sqlite.prepare('INSERT INTO account_two_step_settings(username,updated_at) VALUES(?,?)').run('Alice', TIME)]
];
for (const phase of ['afterRead', 'beforeInsert']) {
    for (const [label, mutate] of races) {
        test(`${phase}: ${label} cannot issue a session`, run(async h => {
            let invoked = false;
            h.state[phase] = async () => { if (!invoked) { invoked = true; mutate(h); } };
            check(await h.request({ username: 'alice@example.test', password: PASSWORD }), 503, ERROR);
            assert.ok(invoked); assert.equal(count(h.sqlite), 0);
        }));
    }
}

test('username rename between KDF and write is rejected (without a profile FK)', run(async h => {
    h.state.beforeInsert = async () => h.sqlite.prepare('UPDATE login_users SET username=? WHERE username=?').run('Alicia', 'Alice');
    check(await h.request({ username: 'Alice', password: PASSWORD }), 503, ERROR);
    assert.equal(count(h.sqlite), 0);
}, { withProfile: false }));

test('adding a profile between lookup and write also invalidates the observed account state', run(async h => {
    h.state.beforeInsert = async () => profile(h.sqlite, 'Alice', 'added@example.test', 3);
    check(await h.request({ username: 'Alice', password: PASSWORD }), 503, ERROR);
    assert.equal(count(h.sqlite), 0);
}, { withProfile: false }));

test('existing disabled two-step is enabled between verification and write', run(async h => {
    h.sqlite.prepare('INSERT INTO account_two_step_settings(username,updated_at) VALUES(?,?)').run('Alice', TIME);
    h.state.beforeInsert = async () => h.sqlite.prepare('UPDATE account_two_step_settings SET enabled_at=?,updated_at=? WHERE username=?').run(future, future, 'Alice');
    check(await h.request({ username: 'Alice', password: PASSWORD }), 503, ERROR);
    assert.equal(count(h.sqlite), 0);
}));

test('primary-email mutation is rejected even when the input was a username', run(async h => {
    h.state.beforeInsert = async () => h.sqlite.prepare('UPDATE account_profiles SET email=? WHERE username=?').run('different@example.test', 'Alice');
    check(await h.request({ username: 'Alice', password: PASSWORD }), 503, ERROR);
    assert.equal(count(h.sqlite), 0);
}));

test('genuine overlapping KDFs: concurrent successful sessions are unique and stored only as hashes', run(async h => {
    const responses = await Promise.all(Array.from({ length: 8 }, () => h.request({ username: 'Alice', password: PASSWORD })));
    const values = responses.map(success);
    assert.equal(new Set(values).size, 8);
    assert.equal(count(h.sqlite), 8);
    for (const value of values) assert.ok(h.sqlite.prepare('SELECT 1 FROM login_sessions WHERE token_hash=?').get(cryptoHash(value)));
}));

test('overlapping verified requests paused before atomic write all reject a concurrent MFA enable', run(async h => {
    let arrived = 0, unblock, allArrived;
    const gate = new Promise(resolve => { unblock = resolve; });
    const waiting = new Promise(resolve => { allArrived = resolve; });
    h.state.beforeInsert = async () => { if (++arrived === 6) allArrived(); await gate; };
    const pending = Promise.all(Array.from({ length: 6 }, () => h.request({ username: 'Alice', password: PASSWORD })));
    let timer;
    try {
        await Promise.race([waiting, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Login barrier timed out')), 15000); })]);
        enabled(h.sqlite, 'Alice');
    } finally { clearTimeout(timer); unblock(); }
    for (const response of await pending) check(response, 503, ERROR);
    assert.equal(count(h.sqlite), 0);
}));

test('faults and malformed D1 data never leak raw errors or issue cookies; ambiguous commit is not claimed rolled back', run(async h => {
    const originalError = console.error;
    const logged = [];
    console.error = (...args) => logged.push(args);
    try {
        h.state.initFault = true; check(await h.request({ username: 'Alice', password: PASSWORD }), 503, ERROR); h.state.initFault = false;
        for (const fault of ['throw', 'invalid', 'malformed']) {
            h.state.lookupFault = fault; check(await h.request({ username: 'Alice', password: PASSWORD }), 503, ERROR);
        }
        h.state.lookupFault = null;
        h.sqlite.prepare('UPDATE login_users SET password_hash=? WHERE username=?').run('malformed', 'Alice');
        check(await h.request({ username: 'Alice', password: PASSWORD }), 503, ERROR);
        h.sqlite.prepare('UPDATE login_users SET password_hash=?,password_salt=? WHERE username=?').run(HASH, 'bad salt', 'Alice');
        check(await h.request({ username: 'Alice', password: PASSWORD }), 503, ERROR);
        h.sqlite.prepare('UPDATE login_users SET password_salt=? WHERE username=?').run(SALT, 'Alice');
        for (const fault of ['throw', 'invalid-before']) {
            h.state.writeFault = fault; check(await h.request({ username: 'Alice', password: PASSWORD }), 503, ERROR); assert.equal(count(h.sqlite), 0);
        }
        for (const fault of ['invalid-after', 'bad-row-after']) {
            h.state.writeFault = fault; check(await h.request({ username: 'Alice', password: PASSWORD }), 503, ERROR);
        }
        assert.equal(count(h.sqlite), 2, 'ambiguous post-commit responses can leave unreachable hashed sessions');
        h.state.writeFault = null; h.state.cookieFault = true;
        check(await h.request({ username: 'Alice', password: PASSWORD }), 503, ERROR);
        assert.equal(count(h.sqlite), 3, 'cookie adapter failure can follow commit');
        assert.ok(logged.length === 0, 'no errors or sensitive values logged');
    } finally { console.error = originalError; }
}));

test('known limitation: sent cookie headers cannot be retracted after a response fault', run(async h => {
    let handler, issuedToken, destroyed = false, attemptedClear = false;
    registerPasswordLoginExperiment({ post(_path, callback) { handler = callback; } },
        { db: h.db, ensureDatabaseInitialized: async () => {} });
    const res = {
        headersSent: false,
        set() { return this; },
        cookie(_name, token) { issuedToken = token; this.headersSent = true; throw new Error('synthetic failure after headers sent'); },
        removeHeader() { attemptedClear = true; },
        status() { throw new Error('cannot write status after headers'); },
        destroy() { destroyed = true; }
    };
    await handler({ body: { username: 'Alice', password: PASSWORD }, get() { return 'synthetic-agent'; } }, res);
    assert.ok(destroyed && !attemptedClear && issuedToken, 'sent response cannot be recalled');
    assert.ok(h.sqlite.prepare('SELECT 1 FROM login_sessions WHERE token_hash=?').get(cryptoHash(issuedToken)));
    assert.equal(count(h.sqlite), 1);
    // A fake response simulates already-sent headers; actual delivery and browser
    // acceptance depend on transport and cannot be determined by this test.
}));

test('known limitation: an enabled factor with missing account MFA setting is treated as disabled', run(async h => {
    h.sqlite.prepare(`INSERT INTO account_totp (username, secret_ciphertext, secret_iv, secret_tag, enabled_at)
        VALUES (?, 'synthetic', 'synthetic', 'synthetic', ?)`).run('Alice', TIME);
    // A missing setting is not the same as a reviewed, explicitly disabled one.
    // This is an initialization/consistency blocker, not MFA parity.
    success(await h.request({ username: 'Alice', password: PASSWORD }));
    assert.equal(count(h.sqlite), 1);
}));

test('known limitation: identical delete/recreate ABA can reuse rowid and issue a session for a new account', run(async h => {
    h.sqlite.prepare('DELETE FROM login_users WHERE username=?').run('Bob');
    const oldId = h.sqlite.prepare('SELECT rowid AS id FROM login_users WHERE username=?').get('Alice').id;
    h.state.beforeInsert = async () => {
        h.sqlite.prepare('DELETE FROM login_users WHERE username=?').run('Alice');
        user(h.sqlite, 'Alice');
        assert.equal(h.sqlite.prepare('SELECT rowid AS id FROM login_users WHERE username=?').get('Alice').id, oldId);
    };
    // The stored row looks identical to the pre-read despite a different account
    // incarnation. This is a deliberately demonstrated blocker, not approval.
    success(await h.request({ username: 'Alice', password: PASSWORD }));
    assert.equal(count(h.sqlite), 1);
}, { withProfile: false }));

test('known limitation: reverted state (ABA) is indistinguishable without a monotonic database revision', run(async h => {
    h.state.beforeInsert = async () => {
        h.sqlite.prepare('UPDATE login_users SET password_hash=? WHERE username=?').run(OTHER_HASH, 'Alice');
        h.sqlite.prepare('UPDATE login_users SET password_hash=? WHERE username=?').run(HASH, 'Alice');
    };
    // This deliberately demonstrates the blocker; it is NOT a security approval.
    const result = await h.request({ username: 'Alice', password: PASSWORD });
    success(result);
    assert.equal(count(h.sqlite), 1);
}));

test('known limitation: two-step enable followed by deletion before the write is an undetectable ABA', run(async h => {
    h.state.beforeInsert = async () => {
        enabled(h.sqlite, 'Alice');
        h.sqlite.prepare('DELETE FROM account_two_step_settings WHERE username=?').run('Alice');
    };
    // At the INSERT snapshot the setting is absent again; historical enablement
    // cannot be inferred from 0001. This is a blocker, not a claim of safety.
    success(await h.request({ username: 'Alice', password: PASSWORD }));
    assert.equal(count(h.sqlite), 1);
}));
