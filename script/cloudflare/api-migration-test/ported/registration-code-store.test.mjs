// Local synthetic SQLite tests only; no network, deployment, or real credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';
import { verifyRegistrationCode } from './registration-code-store.mjs';

const migration = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const SECRET = 'local-test-secret-only-never-use-in-production';
const EMAIL = 'person@example.test';
const CODE = 'A1B2C';
const WRONG = 'Z9Z9Z';
const CREATED = '2025-01-01T00:00:00.000Z';
const FUTURE = '2099-01-01T00:00:00.000Z';
const PAST = '2000-01-01T00:00:00.000Z';
const hash = value => createHmac('sha256', SECRET).update(value, 'utf8').digest('hex');
const codeHash = (email = EMAIL, code = CODE) => hash(`registration-email-code:${email}:${code}`);
const args = (code = CODE) => ({ email: EMAIL, code, secret: SECRET });
const no = result => assert.deepEqual(result, { ok: false });

function setup(path = ':memory:') {
    const sqlite = new DatabaseSync(path);
    sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=15000');
    sqlite.exec(migration);
    sqlite.prepare(`INSERT INTO registration_email_challenges (email, code_hash, created_at, expires_at)
                    VALUES (?, ?, ?, ?)`).run(EMAIL, codeHash(), CREATED, FUTURE);
    return sqlite;
}
// This is a TEST adapter, not an injectable feature of the module. Each batch
// uses a real SQLite transaction on one connection; zero-row statements succeed.
function adapter(sqlite, hooks = {}) {
    return {
        prepare(sql) {
            return { bind(...params) {
                hooks.bound?.(sql, params);
                return { sql, params,
                    async first() {
                        const row = sqlite.prepare(sql).get(...params) ?? null;
                        hooks.afterFirst?.();
                        return row;
                    },
                    async all() {
                        hooks.beforeAll?.();
                        const results = sqlite.prepare(sql).all(...params);
                        hooks.afterAll?.();
                        return { success: true, results };
                    }
                };
            } };
        },
        async batch(statements) {
            hooks.beforeBatch?.();
            sqlite.exec('BEGIN IMMEDIATE');
            let results;
            try {
                results = statements.map(({ sql, params }) => ({ success: true, results: sqlite.prepare(sql).all(...params) }));
                sqlite.exec('COMMIT');
            } catch (error) {
                sqlite.exec('ROLLBACK');
                throw error;
            }
            hooks.afterCommit?.();
            return hooks.transformResult ? hooks.transformResult(results) : results;
        }
    };
}
function state(sqlite) {
    return {
        challenges: sqlite.prepare('SELECT * FROM registration_email_challenges ORDER BY email').all(),
        tickets: sqlite.prepare('SELECT * FROM registration_email_tickets ORDER BY token_hash').all()
    };
}
function challenge(sqlite) { return sqlite.prepare('SELECT * FROM registration_email_challenges WHERE email=?').get(EMAIL); }
function ticketCount(sqlite) { return sqlite.prepare('SELECT COUNT(*) AS n FROM registration_email_tickets').get().n; }

async function workerRun() {
    const sqlite = new DatabaseSync(workerData.path);
    sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=15000');
    const db = adapter(sqlite, { afterFirst() {
        parentPort.postMessage({ preflight: true });
        Atomics.wait(new Int32Array(workerData.readGate), 0, 0);
    } });
    parentPort.postMessage({ ready: true });
    Atomics.wait(new Int32Array(workerData.startGate), 0, 0);
    const result = await verifyRegistrationCode(db, args(workerData.code));
    sqlite.close();
    parentPort.postMessage({ result });
}

// Ensure each independent connection has read the SAME initial row before any
// of them may write. No production code is changed or injected to accomplish it.
async function race(codes, t) {
    const directory = mkdtempSync(join(tmpdir(), 'registration-store-'));
    const path = join(directory, 'test.sqlite');
    const sqlite = setup(path);
    sqlite.exec('PRAGMA journal_mode=WAL');
    const startGate = new SharedArrayBuffer(4), readGate = new SharedArrayBuffer(4);
    const workers = [];
    t.after(async () => { await Promise.all(workers.map(w => w.terminate())); sqlite.close(); rmSync(directory, { recursive: true, force: true }); });
    const tasks = codes.map(code => {
        const worker = new Worker(new URL(import.meta.url), { workerData: { role: 'registration-race', path, code, startGate, readGate } });
        workers.push(worker);
        let readyResolve, readResolve, doneResolve, rejectAll;
        const ready = new Promise((resolve, reject) => { readyResolve = resolve; rejectAll = reject; });
        const preflight = new Promise(resolve => { readResolve = resolve; });
        const done = new Promise((resolve, reject) => {
            doneResolve = resolve;
            worker.on('error', error => { rejectAll(error); reject(error); });
            worker.on('exit', exit => { if (exit !== 0) { const e = new Error(`Worker exited ${exit}`); rejectAll(e); reject(e); } });
        });
        worker.on('message', message => {
            if (message.ready) readyResolve();
            if (message.preflight) readResolve();
            if (message.result) doneResolve(message.result);
        });
        return { ready, preflight, done };
    });
    await Promise.all(tasks.map(x => x.ready));
    Atomics.store(new Int32Array(startGate), 0, 1); Atomics.notify(new Int32Array(startGate), 0);
    await Promise.all(tasks.map(x => x.preflight));
    Atomics.store(new Int32Array(readGate), 0, 1); Atomics.notify(new Int32Array(readGate), 0);
    const results = await Promise.all(tasks.map(x => x.done));
    return { sqlite, results };
}

if (!isMainThread && workerData?.role === 'registration-race') {
    await workerRun();
} else if (isMainThread) {
    test('success uses original HMAC domains, consumes once, lasts exactly 30 minutes, and rejects replay', async t => {
        const sqlite = setup(); t.after(() => sqlite.close());
        const before = Date.now();
        const result = await verifyRegistrationCode(adapter(sqlite), args('  a1b2c  '));
        const after = Date.now();
        assert.equal(result.ok, true);
        assert.match(result.registrationToken, /^[a-f0-9]{64}$/);
        assert.equal(result.expiresInSeconds, 1800);
        const row = sqlite.prepare('SELECT * FROM registration_email_tickets').get();
        assert.equal(row.token_hash, hash(`registration-ticket:${result.registrationToken}`));
        assert.equal(row.email, EMAIL); assert.equal(row.consumed_at, null);
        assert.equal(row.expires_at, result.expiresAt);
        assert.equal(Date.parse(row.expires_at) - Date.parse(row.created_at), 1800000);
        assert.ok(Date.parse(row.created_at) >= before - 1000 && Date.parse(row.created_at) <= after + 1000);
        assert.ok(challenge(sqlite).consumed_at);
        no(await verifyRegistrationCode(adapter(sqlite), args()));
        assert.equal(ticketCount(sqlite), 1);
    });

    test('five wrong codes count exactly five; sixth and a correct code at the cap cannot issue', async t => {
        const sqlite = setup(); t.after(() => sqlite.close()); const db = adapter(sqlite);
        for (let i = 1; i <= 7; i++) {
            no(await verifyRegistrationCode(db, args(WRONG)));
            assert.equal(challenge(sqlite).attempts, Math.min(i, 5));
        }
        no(await verifyRegistrationCode(db, args()));
        assert.equal(challenge(sqlite).attempts, 5);
        assert.equal(challenge(sqlite).consumed_at, null); assert.equal(ticketCount(sqlite), 0);
    });

    test('known limitation: inactive challenges expose different DB paths for matching versus wrong codes', async t => {
        const inactive = [
            db => db.prepare('UPDATE registration_email_challenges SET attempts=5').run(),
            db => db.prepare('UPDATE registration_email_challenges SET expires_at=?').run(PAST),
            db => db.prepare('UPDATE registration_email_challenges SET consumed_at=?').run(CREATED)
        ];
        for (const makeInactive of inactive) {
            for (const code of [CODE, WRONG]) {
                const sqlite = setup(); t.after(() => sqlite.close()); makeInactive(sqlite);
                const before = state(sqlite); const calls = [];
                const db = adapter(sqlite, {
                    afterFirst() { calls.push('read'); },
                    beforeAll() { calls.push('update'); },
                    beforeBatch() { calls.push('batch'); }
                });
                no(await verifyRegistrationCode(db, args(code)));
                assert.deepEqual(calls, code === CODE ? ['read', 'batch'] : ['read', 'update']);
                assert.deepEqual(state(sqlite), before);
            }
        }
        // This demonstrates distinguishable operations, not a measured remote
        // timing attack or proof that a ticket can be issued after exhaustion.
    });

    test('missing, expired, exact expiry boundary, consumed, malformed challenge and wrong email fail closed', async t => {
        const sqlite = setup(); t.after(() => sqlite.close());
        const fixed = '2026-12-24T00:00:00.000Z';
        sqlite.function('strftime', { varargs: true }, (format, value, modifier) => {
            if (format !== '%Y-%m-%dT%H:%M:%fZ') return null;
            const date = value === 'now' ? Date.parse(fixed) : Date.parse(value);
            if (!Number.isFinite(date)) return null;
            if (modifier === '+30 minutes') return new Date(date + 1800000).toISOString();
            return new Date(date).toISOString();
        });
        const db = adapter(sqlite);
        for (const expires of [PAST, fixed]) {
            sqlite.prepare('UPDATE registration_email_challenges SET expires_at=?').run(expires);
            for (const code of [CODE, WRONG]) no(await verifyRegistrationCode(db, args(code)));
            assert.equal(challenge(sqlite).attempts, 0); assert.equal(ticketCount(sqlite), 0);
        }
        sqlite.prepare('UPDATE registration_email_challenges SET expires_at=?, consumed_at=?').run(FUTURE, fixed);
        for (const code of [CODE, WRONG]) no(await verifyRegistrationCode(db, args(code)));
        assert.equal(challenge(sqlite).attempts, 0); assert.equal(ticketCount(sqlite), 0);
        sqlite.prepare('UPDATE registration_email_challenges SET consumed_at=NULL, code_hash=?').run('invalid-hash');
        no(await verifyRegistrationCode(db, args())); no(await verifyRegistrationCode(db, args(WRONG)));
        assert.equal(challenge(sqlite).attempts, 0);
        sqlite.prepare('UPDATE registration_email_challenges SET code_hash=?').run(codeHash() + '\n');
        no(await verifyRegistrationCode(db, args(WRONG))); assert.equal(challenge(sqlite).attempts, 0);
        no(await verifyRegistrationCode(db, { ...args(), email: 'nobody@example.test' }));
        sqlite.prepare('DELETE FROM registration_email_challenges').run();
        no(await verifyRegistrationCode(db, args())); assert.equal(ticketCount(sqlite), 0);
    });

    test('malformed input and missing/short secret touch no database, and errors never expose secrets', async () => {
        let touched = false;
        const db = { prepare() { touched = true; throw new Error(`${SECRET} ${CODE}`); } };
        for (const input of [undefined, {}, { ...args(), email: '' }, { ...args(), email: 'x'.repeat(1025) },
            { ...args(), code: 'abc' }, { ...args(), code: 'AB-CD' }, { ...args(), code: 'ABCDEF' },
            { ...args(), code: 123 }, { ...args(), secret: 'short' }, { ...args(), secret: undefined }]) {
            no(await verifyRegistrationCode(db, input));
        }
        assert.equal(touched, false);
        const result = await verifyRegistrationCode(db, args());
        no(result); assert.equal(touched, true);
        assert.ok(!JSON.stringify(result).includes(SECRET)); assert.ok(!JSON.stringify(result).includes(CODE));
    });

    test('only hashes are SQL-bound/stored; same hex digest uppercase is compared safely', async t => {
        const sqlite = setup(); t.after(() => sqlite.close());
        sqlite.prepare('UPDATE registration_email_challenges SET code_hash=?').run(codeHash().toUpperCase());
        const bound = [];
        const db = adapter(sqlite, { bound(_sql, params) { bound.push(...params); } });
        const result = await verifyRegistrationCode(db, args());
        assert.equal(result.ok, true);
        const ticketHash = hash(`registration-ticket:${result.registrationToken}`);
        assert.ok(bound.includes(codeHash().toUpperCase())); assert.ok(bound.includes(ticketHash));
        for (const secret of [SECRET, CODE, result.registrationToken]) {
            assert.ok(!bound.includes(secret));
            assert.ok(!JSON.stringify(state(sqlite)).includes(secret));
        }
    });

    test('stale matching pre-read cannot authorize changed, replaced, revoked, deleted, expired or exhausted challenge', async t => {
        const cases = [
            db => db.prepare('UPDATE registration_email_challenges SET code_hash=?').run(codeHash(EMAIL, WRONG)),
            db => db.prepare('UPDATE registration_email_challenges SET code_hash=?').run(codeHash().toUpperCase()),
            db => db.prepare('UPDATE registration_email_challenges SET created_at=?').run('2025-01-01T00:00:01.000Z'),
            db => db.prepare('UPDATE registration_email_challenges SET expires_at=?').run('2098-01-01T00:00:00.000Z'),
            db => db.prepare('UPDATE registration_email_challenges SET email=?').run('other@example.test'),
            db => db.prepare('UPDATE registration_email_challenges SET consumed_at=?').run(CREATED),
            db => db.prepare('UPDATE registration_email_challenges SET expires_at=?').run(PAST),
            db => db.prepare('UPDATE registration_email_challenges SET attempts=5').run(),
            db => db.prepare('DELETE FROM registration_email_challenges').run()
        ];
        for (const mutate of cases) {
            const sqlite = setup(); t.after(() => sqlite.close()); let changedState;
            const db = adapter(sqlite, { beforeBatch() { mutate(sqlite); changedState = state(sqlite); } });
            no(await verifyRegistrationCode(db, args()));
            assert.deepEqual(state(sqlite), changedState); assert.equal(ticketCount(sqlite), 0);
        }
    });

    test('stale incorrect pre-read never charges replacement or revoked challenges; current attempt count is used', async t => {
        const cases = [
            db => db.prepare('UPDATE registration_email_challenges SET code_hash=?').run(codeHash(EMAIL, WRONG)),
            db => db.prepare('UPDATE registration_email_challenges SET created_at=?').run('2025-01-01T00:00:01.000Z'),
            db => db.prepare('UPDATE registration_email_challenges SET consumed_at=?').run(CREATED),
            db => db.prepare('UPDATE registration_email_challenges SET expires_at=?').run(PAST),
            db => db.prepare('UPDATE registration_email_challenges SET attempts=5').run(),
            db => db.prepare('DELETE FROM registration_email_challenges').run()
        ];
        for (const mutate of cases) {
            const sqlite = setup(); t.after(() => sqlite.close()); let changedState;
            const db = adapter(sqlite, { beforeAll() { mutate(sqlite); changedState = state(sqlite); } });
            no(await verifyRegistrationCode(db, args(WRONG)));
            assert.deepEqual(state(sqlite), changedState);
        }
        const sqlite = setup(); t.after(() => sqlite.close());
        const db = adapter(sqlite, { beforeAll() { sqlite.prepare('UPDATE registration_email_challenges SET attempts=4').run(); } });
        no(await verifyRegistrationCode(db, args(WRONG))); assert.equal(challenge(sqlite).attempts, 5);
    });

    test('known limitation: identical delete/reissue ABA can consume or charge the replacement challenge', async t => {
        for (const code of [CODE, WRONG]) {
            const sqlite = setup(); t.after(() => sqlite.close());
            const replaceIdentically = () => {
                sqlite.prepare('DELETE FROM registration_email_challenges WHERE email=?').run(EMAIL);
                sqlite.prepare(`INSERT INTO registration_email_challenges (email, code_hash, created_at, expires_at)
                                VALUES (?, ?, ?, ?)`).run(EMAIL, codeHash(), CREATED, FUTURE);
            };
            const db = adapter(sqlite, { beforeBatch: replaceIdentically, beforeAll: replaceIdentically });
            const result = await verifyRegistrationCode(db, args(code));
            // The old snapshot cannot distinguish this replacement: successful
            // consumption or charging it is an explicitly demonstrated blocker.
            if (code === CODE) {
                assert.equal(result.ok, true);
                assert.ok(challenge(sqlite).consumed_at);
                assert.equal(ticketCount(sqlite), 1);
            } else {
                no(result);
                assert.equal(challenge(sqlite).attempts, 1);
                assert.equal(ticketCount(sqlite), 0);
            }
        }
    });

    test('injected failure or ignored insert/update and mid-batch mutation force rollback, including zero-row updates', async t => {
        const triggers = [
            `CREATE TRIGGER injected BEFORE INSERT ON registration_email_tickets BEGIN SELECT RAISE(ABORT, 'test'); END`,
            `CREATE TRIGGER injected BEFORE INSERT ON registration_email_tickets BEGIN SELECT RAISE(IGNORE); END`,
            `CREATE TRIGGER injected BEFORE UPDATE ON registration_email_challenges BEGIN SELECT RAISE(ABORT, 'test'); END`,
            `CREATE TRIGGER injected BEFORE UPDATE ON registration_email_challenges BEGIN SELECT RAISE(IGNORE); END`,
            `CREATE TRIGGER injected AFTER INSERT ON registration_email_tickets BEGIN UPDATE registration_email_challenges SET consumed_at='2025-01-01T00:00:00.000Z'; END`,
            `CREATE TRIGGER injected AFTER INSERT ON registration_email_tickets BEGIN UPDATE registration_email_challenges SET code_hash='changed'; END`,
            `CREATE TRIGGER injected AFTER INSERT ON registration_email_tickets BEGIN UPDATE registration_email_challenges SET attempts=5; END`,
            `CREATE TRIGGER injected AFTER INSERT ON registration_email_tickets BEGIN DELETE FROM registration_email_challenges; END`,
            `CREATE TRIGGER injected AFTER UPDATE ON registration_email_challenges BEGIN UPDATE registration_email_challenges SET attempts=5; END`
        ];
        for (const trigger of triggers) {
            const sqlite = setup(); t.after(() => sqlite.close()); const initial = state(sqlite);
            sqlite.exec(trigger);
            no(await verifyRegistrationCode(adapter(sqlite), args()));
            assert.deepEqual(state(sqlite), initial, trigger);
            sqlite.exec('DROP TRIGGER injected');
            assert.equal((await verifyRegistrationCode(adapter(sqlite), args())).ok, true);
        }
        const sqlite = setup(); t.after(() => sqlite.close()); const initial = state(sqlite);
        sqlite.exec("CREATE TRIGGER injected BEFORE UPDATE ON registration_email_challenges BEGIN SELECT RAISE(ABORT, 'test'); END");
        no(await verifyRegistrationCode(adapter(sqlite), args(WRONG))); assert.deepEqual(state(sqlite), initial);
    });

    test('unknown previous UPDATE count triggers a constraint failure and rollback', async t => {
        const sqlite = setup(); t.after(() => sqlite.close()); const initial = state(sqlite);
        sqlite.function('changes', () => null);
        no(await verifyRegistrationCode(adapter(sqlite), args()));
        assert.deepEqual(state(sqlite), initial);
    });

    test('expiry between ticket insert and consume or guard rolls the entire batch back', async t => {
        for (const triggerTable of ['registration_email_tickets', 'registration_email_challenges']) {
            const sqlite = setup(); t.after(() => sqlite.close());
            const start = '2026-12-24T00:00:00.000Z', boundary = '2026-12-24T00:00:01.000Z';
            sqlite.prepare('UPDATE registration_email_challenges SET expires_at=?').run(boundary);
            let now = start;
            sqlite.function('strftime', { varargs: true }, (format, value, modifier) => {
                if (format !== '%Y-%m-%dT%H:%M:%fZ') return null;
                const n = Date.parse(value === 'now' ? now : value);
                if (!Number.isFinite(n)) return null;
                return new Date(n + (modifier === '+30 minutes' ? 1800000 : 0)).toISOString();
            });
            sqlite.function('advance_test_clock', () => { now = boundary; return 1; });
            const action = triggerTable === 'registration_email_tickets' ? 'INSERT' : 'UPDATE';
            sqlite.exec(`CREATE TRIGGER injected AFTER ${action} ON ${triggerTable} BEGIN SELECT advance_test_clock(); END`);
            const initial = state(sqlite);
            no(await verifyRegistrationCode(adapter(sqlite), args()));
            assert.deepEqual(state(sqlite), initial);
        }
    });

    test('commit followed by a transport error or malformed response never returns a token and cannot replay', async t => {
        for (const hooks of [
            { afterCommit() { throw new Error(`${SECRET} ${CODE} transport failure`); } },
            { transformResult(results) { return [results[0]]; } },
            { transformResult(results) { results[1].success = false; return results; } }
        ]) {
            const sqlite = setup(); t.after(() => sqlite.close());
            no(await verifyRegistrationCode(adapter(sqlite, hooks), args()));
            assert.ok(challenge(sqlite).consumed_at); assert.equal(ticketCount(sqlite), 1);
            no(await verifyRegistrationCode(adapter(sqlite), args())); assert.equal(ticketCount(sqlite), 1);
        }
        // A wrong-code UPDATE can also have committed before its response is lost.
        const sqlite = setup(); t.after(() => sqlite.close());
        no(await verifyRegistrationCode(adapter(sqlite, { afterAll() { throw new Error('response lost'); } }), args(WRONG)));
        assert.equal(challenge(sqlite).attempts, 1); assert.equal(ticketCount(sqlite), 0);
    });

    test('simultaneous correct codes on separate connections issue one ticket', { timeout: 30000 }, async t => {
        const { sqlite, results } = await race(Array(12).fill(CODE), t);
        const successes = results.filter(x => x.ok);
        assert.equal(successes.length, 1); assert.equal(ticketCount(sqlite), 1);
        assert.ok(challenge(sqlite).consumed_at); assert.equal(challenge(sqlite).attempts, 0);
        assert.equal(sqlite.prepare('SELECT token_hash FROM registration_email_tickets').get().token_hash,
            hash(`registration-ticket:${successes[0].registrationToken}`));
    });

    test('simultaneous wrong codes increment current counter atomically and stop at five', { timeout: 30000 }, async t => {
        const { sqlite, results } = await race(Array(14).fill(WRONG), t);
        results.forEach(no); assert.equal(challenge(sqlite).attempts, 5);
        assert.equal(challenge(sqlite).consumed_at, null); assert.equal(ticketCount(sqlite), 0);
        no(await verifyRegistrationCode(adapter(sqlite), args()));
    });

    test('a separate connection can replace or revoke after pre-read without authorizing or charging stale verification', { timeout: 30000 }, async t => {
        const cases = [
            { code: CODE, mutate: db => db.prepare('UPDATE registration_email_challenges SET code_hash=?').run(codeHash(EMAIL, WRONG)) },
            { code: CODE, mutate: db => db.prepare('UPDATE registration_email_challenges SET consumed_at=?').run(CREATED) },
            { code: CODE, mutate: db => db.prepare('DELETE FROM registration_email_challenges').run() },
            { code: WRONG, mutate: db => db.prepare('UPDATE registration_email_challenges SET code_hash=?').run(codeHash(EMAIL, WRONG)) }
        ];
        for (const item of cases) {
            const directory = mkdtempSync(join(tmpdir(), 'registration-revoke-'));
            const path = join(directory, 'test.sqlite'); const sqlite = setup(path); sqlite.exec('PRAGMA journal_mode=WAL');
            const startGate = new SharedArrayBuffer(4), readGate = new SharedArrayBuffer(4);
            const worker = new Worker(new URL(import.meta.url), { workerData: { role: 'registration-race', path, code: item.code, startGate, readGate } });
            t.after(async () => { await worker.terminate(); sqlite.close(); rmSync(directory, { recursive: true, force: true }); });
            let readyResolve, readResolve;
            const ready = new Promise(resolve => { readyResolve = resolve; });
            const preflight = new Promise(resolve => { readResolve = resolve; });
            const done = new Promise((resolve, reject) => {
                worker.on('error', reject);
                worker.on('exit', n => { if (n) reject(new Error(`Worker exited ${n}`)); });
                worker.on('message', m => { if (m.ready) readyResolve(); else if (m.preflight) readResolve(); else if (m.result) resolve(m.result); });
            });
            await ready; Atomics.store(new Int32Array(startGate), 0, 1); Atomics.notify(new Int32Array(startGate), 0);
            await preflight; item.mutate(sqlite); const afterMutation = state(sqlite);
            Atomics.store(new Int32Array(readGate), 0, 1); Atomics.notify(new Int32Array(readGate), 0);
            no(await done); assert.deepEqual(state(sqlite), afterMutation); assert.equal(ticketCount(sqlite), 0);
        }
    });

    test('correct and incorrect writes racing at four attempts respect whichever transaction wins', { timeout: 30000 }, async t => {
        // Race helper preflights both against the same original row; run four
        // failed attempts before releasing writes through a separate connection.
        const directory = mkdtempSync(join(tmpdir(), 'registration-mixed-'));
        const path = join(directory, 'test.sqlite'); const sqlite = setup(path);
        sqlite.exec('PRAGMA journal_mode=WAL'); sqlite.prepare('UPDATE registration_email_challenges SET attempts=4').run();
        const startGate = new SharedArrayBuffer(4), readGate = new SharedArrayBuffer(4), workers = [];
        t.after(async () => { await Promise.all(workers.map(w => w.terminate())); sqlite.close(); rmSync(directory, { recursive: true, force: true }); });
        const tasks = [CODE, WRONG].map(code => {
            const w = new Worker(new URL(import.meta.url), { workerData: { role: 'registration-race', path, code, startGate, readGate } }); workers.push(w);
            let ready, read;
            const r = new Promise(resolve => { ready = resolve; }); const p = new Promise(resolve => { read = resolve; });
            const done = new Promise((resolve, reject) => { w.on('error', reject); w.on('exit', n => { if (n) reject(new Error(`Worker exited ${n}`)); }); w.on('message', m => { if (m.ready) ready(); else if (m.preflight) read(); else if (m.result) resolve(m.result); }); });
            return { r, p, done };
        });
        await Promise.all(tasks.map(x => x.r)); Atomics.store(new Int32Array(startGate), 0, 1); Atomics.notify(new Int32Array(startGate), 0);
        await Promise.all(tasks.map(x => x.p)); Atomics.store(new Int32Array(readGate), 0, 1); Atomics.notify(new Int32Array(readGate), 0);
        const [correct, wrong] = await Promise.all(tasks.map(x => x.done)); no(wrong);
        if (correct.ok) { assert.equal(challenge(sqlite).attempts, 4); assert.ok(challenge(sqlite).consumed_at); assert.equal(ticketCount(sqlite), 1); }
        else { no(correct); assert.equal(challenge(sqlite).attempts, 5); assert.equal(challenge(sqlite).consumed_at, null); assert.equal(ticketCount(sqlite), 0); }
    });
}
