// Local SQLite only; D1-shaped adapter and actual multi-connection workers.
// No production services, network, secrets, Worker routes or external data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';
import { exchangeCommunityCode, exchangeLoginHandoff } from './sso-exchange-store.mjs';

const migration = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const CODE = 'a'.repeat(64), HANDOFF = 'b'.repeat(64), SOURCE = 'c'.repeat(64);
const STATE = 'S'.repeat(43), VERIFIER = 'V'.repeat(43);
const CLIENT = 'wkjasdka-community';
const CALLBACK = 'https://liuyanlin.wkjasdka.net/community/sso/callback';
const OTHER_CLIENT = 'wkjasdka-community-connect';
const OTHER_CALLBACK = 'https://connect.specialgo.net/community/sso/callback';
const FUTURE = '2099-01-01T00:00:00.000Z', PAST = '2000-01-01T00:00:00.000Z';
const hash = value => createHash('sha256').update(value).digest('hex');
const challenge = value => createHash('sha256').update(value).digest('base64url');
const args = () => ({ code: CODE, state: STATE, stateCookie: STATE, verifier: VERIFIER, clientId: CLIENT, redirectUri: CALLBACK });

function adapter(sqlite, beforeBatch = () => {}) {
    return {
        prepare(sql) { return { bind(...params) { return { sql, params,
            async first() { return sqlite.prepare(sql).get(...params) ?? null; }
        }; } }; },
        async batch(statements) {
            beforeBatch();
            sqlite.exec('BEGIN IMMEDIATE');
            try {
                const results = statements.map(({ sql, params }) => ({ success: true, results: sqlite.prepare(sql).all(...params) }));
                sqlite.exec('COMMIT');
                return results;
            } catch (error) {
                sqlite.exec('ROLLBACK');
                throw error;
            }
        }
    };
}
function setup(path = ':memory:') {
    const sqlite = new DatabaseSync(path);
    sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=15000');
    sqlite.exec(migration);
    sqlite.prepare("INSERT INTO login_users (username,password_salt,password_hash) VALUES ('alice','test-salt','test-hash')").run();
    sqlite.prepare('INSERT INTO login_sessions(token_hash,username,expires_at) VALUES(?,?,?)').run(hash(SOURCE), 'alice', FUTURE);
    sqlite.prepare(`INSERT INTO community_sso_codes(code_hash,state_hash,code_challenge,client_id,redirect_uri,source_session_hash,expires_at)
        VALUES(?,?,?,?,?,?,?)`).run(hash(CODE), hash(STATE), challenge(VERIFIER), CLIENT, CALLBACK, hash(SOURCE), FUTURE);
    sqlite.prepare('INSERT INTO login_session_handoffs(handoff_token_hash,session_token_hash,expires_at) VALUES(?,?,?)')
        .run(hash(HANDOFF), hash(SOURCE), FUTURE);
    return sqlite;
}
function checkUnconsumed(sqlite) {
    assert.equal(sqlite.prepare('SELECT consumed_at FROM community_sso_codes WHERE code_hash=?').get(hash(CODE))?.consumed_at, null);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM community_sessions').get().n, 0);
}
function checkHandoffUnconsumed(sqlite) {
    assert.equal(sqlite.prepare('SELECT consumed_at FROM login_session_handoffs WHERE handoff_token_hash=?').get(hash(HANDOFF))?.consumed_at, null);
    assert.equal(sqlite.prepare('SELECT count(*) AS n FROM login_sessions').get().n, 1);
}

async function workerRun() {
    const sqlite = new DatabaseSync(workerData.path);
    sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=15000');
    const db = adapter(sqlite);
    parentPort.postMessage({ ready: true });
    Atomics.wait(new Int32Array(workerData.gate), 0, 0);
    if (workerData.revoke) {
        sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(SOURCE));
        sqlite.close();
        parentPort.postMessage({ result: { revoked: true } });
        return;
    }
    const result = {};
    const communityArgs = workerData.badVerifier ? { ...args(), verifier: 'W'.repeat(43) } : args();
    try { result.community = (await exchangeCommunityCode(db, communityArgs)).ok; } catch { result.community = false; }
    try { result.handoff = (await exchangeLoginHandoff(db, { handoffCode: HANDOFF })).ok; } catch { result.handoff = false; }
    sqlite.close();
    parentPort.postMessage({ result });
}

if (!isMainThread && workerData?.role === 'sso-concurrency') {
    await workerRun();
} else if (isMainThread) {
    test('valid exchange binds the source, hashes all credentials, expires with source, and rejects replay', async t => {
        const sqlite = setup(); t.after(() => sqlite.close());
        const db = adapter(sqlite);
        const result = await exchangeCommunityCode(db, args());
        assert.equal(result.ok, true); assert.equal(result.username, 'alice'); assert.equal(result.expiresAt, FUTURE);
        assert.match(result.token, /^[a-f0-9]{64}$/);
        assert.equal(result.sourceSessionHash, hash(SOURCE));
        const row = sqlite.prepare('SELECT * FROM community_sessions').get();
        assert.equal(row.token_hash, hash(result.token)); assert.equal(row.source_session_hash, hash(SOURCE));
        assert.ok(sqlite.prepare('SELECT consumed_at FROM community_sso_codes').get().consumed_at);
        await assert.rejects(exchangeCommunityCode(db, args()));
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM community_sessions').get().n, 1);
        const record = JSON.stringify([
            sqlite.prepare('SELECT * FROM community_sso_codes').get(), row,
            sqlite.prepare('SELECT * FROM login_sessions').get()
        ]);
        for (const secret of [CODE, STATE, VERIFIER, SOURCE, result.token]) assert.ok(!record.includes(secret));
        sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(SOURCE));
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM community_sessions').get().n, 0);
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM community_sso_codes').get().n, 0);
    });

    test('connect client is bound to its exact redirect and no plaintext credential is bound into SQL', async t => {
        const sqlite = setup(); t.after(() => sqlite.close());
        sqlite.prepare('UPDATE community_sso_codes SET client_id=?, redirect_uri=?').run(OTHER_CLIENT, OTHER_CALLBACK);
        const underlying = adapter(sqlite); const bound = [];
        const db = {
            prepare(sql) { const prepared = underlying.prepare(sql); return { bind(...params) {
                bound.push(...params); return prepared.bind(...params);
            } }; },
            batch(statements) { return underlying.batch(statements); }
        };
        const community = await exchangeCommunityCode(db, { ...args(), clientId: OTHER_CLIENT, redirectUri: OTHER_CALLBACK });
        const handoff = await exchangeLoginHandoff(db, { handoffCode: HANDOFF, userAgent: HANDOFF });
        for (const raw of [CODE, HANDOFF, SOURCE, STATE, VERIFIER, community.token, handoff.token]) {
            assert.equal(bound.includes(raw), false);
        }
        assert.ok(bound.includes(hash(CODE))); assert.ok(bound.includes(hash(HANDOFF)));
        assert.ok(bound.includes(hash(community.token))); assert.ok(bound.includes(hash(handoff.token)));
        assert.ok(bound.includes(challenge(VERIFIER)));
    });

    test('handoff creates a 64-day independent login session and rejects replay', async t => {
        const sqlite = setup(); t.after(() => sqlite.close());
        const db = adapter(sqlite); const before = Date.now();
        const result = await exchangeLoginHandoff(db, { handoffCode: ` ${HANDOFF} `, userAgent: HANDOFF });
        const after = Date.now();
        assert.equal(result.ok, true); assert.equal(result.username, 'alice');
        assert.ok(Date.parse(result.expiresAt) >= before + 64 * 86400000 - 1000);
        assert.ok(Date.parse(result.expiresAt) <= after + 64 * 86400000 + 1000);
        const row = sqlite.prepare('SELECT * FROM login_sessions WHERE token_hash=?').get(hash(result.token));
        assert.equal(row.username, 'alice'); assert.equal(row.user_agent, null);
        assert.ok(sqlite.prepare('SELECT consumed_at FROM login_session_handoffs').get().consumed_at);
        await assert.rejects(exchangeLoginHandoff(db, { handoffCode: HANDOFF }));
        const record = JSON.stringify([sqlite.prepare('SELECT * FROM login_session_handoffs').get(), row]);
        for (const secret of [HANDOFF, SOURCE, result.token]) assert.ok(!record.includes(secret));
        sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(SOURCE));
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM login_session_handoffs').get().n, 0);
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM login_sessions WHERE token_hash=?').get(hash(result.token)).n, 1);
    });

    test('bad state cookie, malformed values and unauthorized client/redirect never touch D1', async () => {
        const db = { prepare() { throw new Error('must not touch D1'); } };
        const bad = [
            { code: '0'.repeat(63) }, { code: CODE + '\n' }, { state: STATE + '\n' },
            { stateCookie: 'x'.repeat(43) }, { stateCookie: STATE + '\n' }, { verifier: 'x' },
            { clientId: OTHER_CLIENT }, { redirectUri: OTHER_CALLBACK },
            { clientId: '__proto__', redirectUri: 'https://attacker.test' }
        ];
        for (const values of bad) assert.deepEqual(await exchangeCommunityCode(db, { ...args(), ...values }), { ok: false, reason: 'invalid_input' });
        for (const value of ['', 'f'.repeat(63), 'f'.repeat(64) + 'x', 123]) {
            assert.deepEqual(await exchangeLoginHandoff(db, { handoffCode: value }), { ok: false, reason: 'invalid_input' });
        }
    });

    test('well-formed wrong code/state/verifier or the other allowlisted client do not consume or issue', async t => {
        const sqlite = setup(); t.after(() => sqlite.close()); const db = adapter(sqlite);
        for (const values of [{ code: 'd'.repeat(64) }, { verifier: 'W'.repeat(43) }]) {
            assert.equal((await exchangeCommunityCode(db, { ...args(), ...values })).ok, false); checkUnconsumed(sqlite);
        }
        for (const values of [{ state: 'X'.repeat(43), stateCookie: 'X'.repeat(43) },
            { clientId: OTHER_CLIENT, redirectUri: OTHER_CALLBACK }]) {
            await assert.rejects(exchangeCommunityCode(db, { ...args(), ...values })); checkUnconsumed(sqlite);
        }
        await assert.rejects(exchangeLoginHandoff(db, { handoffCode: 'd'.repeat(64) }));
        checkHandoffUnconsumed(sqlite);
    });

    test('expired code or source, including exact expiry boundary, never consumes or issues', async t => {
        const sqlite = setup(); t.after(() => sqlite.close());
        // Override only SQLite's clock; the format retains the actual schema's millisecond UTC representation.
        const fixed = '2026-12-24T00:00:00.000Z';
        sqlite.function('strftime', { varargs: true }, (format, value, modifier) => {
            assert.equal(format, '%Y-%m-%dT%H:%M:%fZ');
            if (value !== 'now') {
                const time = Date.parse(value);
                return Number.isFinite(time) && new Date(time).toISOString() === value ? value : null;
            }
            return modifier === '+64 days' ? new Date(Date.parse(fixed) + 64 * 86400000).toISOString() : fixed;
        });
        const db = adapter(sqlite);
        for (const expires of [PAST, fixed]) {
            sqlite.prepare('UPDATE community_sso_codes SET expires_at=?').run(expires);
            await assert.rejects(exchangeCommunityCode(db, args())); checkUnconsumed(sqlite);
            sqlite.prepare('UPDATE login_session_handoffs SET expires_at=?').run(expires);
            await assert.rejects(exchangeLoginHandoff(db, { handoffCode: HANDOFF })); checkHandoffUnconsumed(sqlite);
        }
        sqlite.prepare('UPDATE community_sso_codes SET expires_at=?').run(FUTURE);
        sqlite.prepare('UPDATE login_session_handoffs SET expires_at=?').run(FUTURE);
        for (const expires of [PAST, fixed]) {
            sqlite.prepare('UPDATE login_sessions SET expires_at=?').run(expires);
            await assert.rejects(exchangeCommunityCode(db, args())); checkUnconsumed(sqlite);
            await assert.rejects(exchangeLoginHandoff(db, { handoffCode: HANDOFF })); checkHandoffUnconsumed(sqlite);
        }
    });

    test('revocation immediately before batch prevents both kinds of exchange', async t => {
        const sqlite = setup(); t.after(() => sqlite.close()); let deleted = false;
        const db = adapter(sqlite, () => { if (!deleted) { sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(SOURCE)); deleted = true; } });
        await assert.rejects(exchangeCommunityCode(db, args()));
        await assert.rejects(exchangeLoginHandoff(db, { handoffCode: HANDOFF }));
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM community_sessions').get().n, 0);
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM login_sessions').get().n, 0);
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM community_sso_codes').get().n, 0);
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM login_session_handoffs').get().n, 0);
    });

    test('PKCE preflight cannot bypass the write-time challenge check', async t => {
        const sqlite = setup(); t.after(() => sqlite.close());
        const db = adapter(sqlite, () => {
            sqlite.prepare('UPDATE community_sso_codes SET code_challenge=? WHERE code_hash=?')
                .run(challenge('W'.repeat(43)), hash(CODE));
        });
        await assert.rejects(exchangeCommunityCode(db, args()));
        checkUnconsumed(sqlite);
    });

    test('expiry between insertion and the transaction guard rolls back both session and consumption', async t => {
        const sqlite = setup(); t.after(() => sqlite.close()); const db = adapter(sqlite);
        const start = '2026-12-24T00:00:00.000Z', boundary = '2026-12-24T00:00:01.000Z';
        let now = start;
        sqlite.function('strftime', { varargs: true }, (format, value, modifier) => {
            assert.equal(format, '%Y-%m-%dT%H:%M:%fZ');
            if (value !== 'now') {
                const time = Date.parse(value);
                return Number.isFinite(time) && new Date(time).toISOString() === value ? value : null;
            }
            return modifier === '+64 days' ? new Date(Date.parse(now) + 64 * 86400000).toISOString() : now;
        });
        sqlite.function('advance_test_clock', () => { now = boundary; return 1; });
        for (const [table, doExchange, check] of [
            ['community_sso_codes', () => exchangeCommunityCode(db, args()), checkUnconsumed],
            ['login_session_handoffs', () => exchangeLoginHandoff(db, { handoffCode: HANDOFF }), checkHandoffUnconsumed]
        ]) {
            for (const expireSource of [false, true]) {
                now = start;
                sqlite.prepare(`UPDATE ${table} SET expires_at=?`).run(expireSource ? FUTURE : boundary);
                sqlite.prepare('UPDATE login_sessions SET expires_at=? WHERE token_hash=?').run(expireSource ? boundary : FUTURE, hash(SOURCE));
                sqlite.exec(`CREATE TRIGGER advance_clock AFTER UPDATE ON ${table} BEGIN SELECT advance_test_clock(); END`);
                await assert.rejects(doExchange()); check(sqlite);
                sqlite.exec('DROP TRIGGER advance_clock');
            }
        }
    });

    test('update failures and zero-row ignored updates trigger rollback of an already inserted session', async t => {
        const sqlite = setup(); t.after(() => sqlite.close()); const db = adapter(sqlite);
        for (const [table, fn, check] of [
            ['community_sso_codes', () => exchangeCommunityCode(db, args()), checkUnconsumed],
            ['login_session_handoffs', () => exchangeLoginHandoff(db, { handoffCode: HANDOFF }), checkHandoffUnconsumed]
        ]) {
            for (const action of ["RAISE(ABORT, 'injected write failure')", 'RAISE(IGNORE)']) {
                sqlite.exec(`CREATE TRIGGER injected BEFORE UPDATE ON ${table} BEGIN SELECT ${action}; END`);
                await assert.rejects(fn()); check(sqlite);
                sqlite.exec('DROP TRIGGER injected');
            }
        }
        assert.equal((await exchangeCommunityCode(db, args())).ok, true);
        assert.equal((await exchangeLoginHandoff(db, { handoffCode: HANDOFF })).ok, true);
    });

    test('actual concurrent separate SQLite connections produce exactly one community and one handoff session', { timeout: 30000 }, async t => {
        const directory = mkdtempSync(join(tmpdir(), 'sso-exchange-'));
        const path = join(directory, 'test.sqlite'); const sqlite = setup(path);
        sqlite.exec('PRAGMA journal_mode=WAL');
        const gate = new SharedArrayBuffer(4); const workers = [];
        t.after(async () => { await Promise.all(workers.map(w => w.terminate())); sqlite.close(); rmSync(directory, { recursive: true, force: true }); });
        const tasks = Array.from({ length: 12 }, (_, index) => {
            const worker = new Worker(new URL(import.meta.url), { workerData: { role: 'sso-concurrency', path, gate, badVerifier: index % 2 === 1 } });
            workers.push(worker);
            let readyResolve; const ready = new Promise(resolve => { readyResolve = resolve; });
            const done = new Promise((resolve, reject) => {
                worker.on('error', reject);
                worker.on('exit', code => { if (code !== 0) reject(new Error(`worker exited ${code}`)); });
                worker.on('message', value => value.ready ? readyResolve() : resolve(value.result));
            });
            return { ready, done };
        });
        await Promise.all(tasks.map(v => v.ready));
        Atomics.store(new Int32Array(gate), 0, 1); Atomics.notify(new Int32Array(gate), 0);
        const results = await Promise.all(tasks.map(v => v.done));
        assert.equal(results.filter(r => r.community).length, 1);
        assert.ok(results.filter((_, i) => i % 2 === 1).every(r => !r.community));
        assert.equal(results.filter(r => r.handoff).length, 1);
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM community_sessions').get().n, 1);
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM login_sessions').get().n, 2);
        assert.ok(sqlite.prepare('SELECT consumed_at FROM community_sso_codes').get().consumed_at);
        assert.ok(sqlite.prepare('SELECT consumed_at FROM login_session_handoffs').get().consumed_at);
    });

    test('source revocation racing real separate connections leaves no community session or ticket', { timeout: 30000 }, async t => {
        const directory = mkdtempSync(join(tmpdir(), 'sso-revoke-'));
        const path = join(directory, 'test.sqlite'); const sqlite = setup(path);
        sqlite.exec('PRAGMA journal_mode=WAL');
        const gate = new SharedArrayBuffer(4); const workers = [];
        t.after(async () => { await Promise.all(workers.map(w => w.terminate())); sqlite.close(); rmSync(directory, { recursive: true, force: true }); });
        const tasks = Array.from({ length: 11 }, (_, index) => {
            const worker = new Worker(new URL(import.meta.url), { workerData: { role: 'sso-concurrency', path, gate, revoke: index === 10 } });
            workers.push(worker);
            let readyResolve; const ready = new Promise(resolve => { readyResolve = resolve; });
            const done = new Promise((resolve, reject) => {
                worker.on('error', reject);
                worker.on('exit', code => { if (code !== 0) reject(new Error(`worker exited ${code}`)); });
                worker.on('message', value => value.ready ? readyResolve() : resolve(value.result));
            });
            return { ready, done };
        });
        await Promise.all(tasks.map(v => v.ready));
        Atomics.store(new Int32Array(gate), 0, 1); Atomics.notify(new Int32Array(gate), 0);
        const results = await Promise.all(tasks.map(v => v.done));
        assert.equal(results[10].revoked, true);
        assert.ok(results.slice(0, 10).filter(r => r.community).length <= 1);
        const handoffSuccesses = results.slice(0, 10).filter(r => r.handoff).length;
        assert.ok(handoffSuccesses <= 1);
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM community_sessions').get().n, 0);
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM community_sso_codes').get().n, 0);
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM login_session_handoffs').get().n, 0);
        // A handoff which committed before source deletion creates an independent
        // login session, as on Render. A post-revocation exchange creates none.
        assert.equal(sqlite.prepare('SELECT count(*) AS n FROM login_sessions').get().n, handoffSuccesses);
    });
}
