import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { consumeSecurityRateLimit } from "./security-rate-limit.mjs";

// Node 22.5+ node:sqlite is experimental. This is a D1-shaped adapter around
// actual local SQLite, not a Cloudflare D1 runtime or deployed Worker test.
const migration = readFileSync(new URL("./migrations/0002_security_rate_limit.sql", import.meta.url), "utf8");
const ACCOUNT_KEY = "a".repeat(64);
const IP_KEY = "b".repeat(64);
const BASE = 1_700_000_000_123;

function adapter(sqlite) {
    return {
        prepare(sql) {
            return {
                bind(...params) {
                    return { async first() { return sqlite.prepare(sql).get(...params) ?? null; } };
                }
            };
        }
    };
}

// Override SQLite's built-in clock only in the local test connection, not in
// the module's interface. All calls within a statement see the same value.
function installTestClock(sqlite, clock) {
    sqlite.function("strftime", { varargs: true }, (format, modifier) => {
        assert.equal(modifier, "now");
        if (format === "%s") return String(Math.floor(clock.now / 1000));
        if (format === "%f") return `00.${String(clock.now % 1000).padStart(3, "0")}`;
        throw new Error("unexpected strftime format");
    });
}

function memoryDatabase() {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(migration);
    const clock = { now: BASE };
    installTestClock(sqlite, clock);
    return { sqlite, clock, db: adapter(sqlite) };
}

function options(keyHash = ACCOUNT_KEY, maxAttempts = 2, windowMs = 2000) {
    return { keyHash, maxAttempts, windowMs };
}

async function parallelWorker() {
    const sqlite = new DatabaseSync(workerData.path);
    sqlite.exec("PRAGMA busy_timeout = 15000");
    installTestClock(sqlite, { now: workerData.now });
    const db = adapter(sqlite);
    parentPort.postMessage({ type: "ready" });
    const gate = new Int32Array(workerData.gate);
    Atomics.wait(gate, 0, 0);
    const responses = [];
    for (let i = 0; i < workerData.requests; i++) {
        responses.push(await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, workerData.limit, workerData.windowMs)));
    }
    sqlite.close();
    parentPort.postMessage({ type: "result", responses });
}

if (!isMainThread && workerData?.role === "rate-limit-concurrency-test") {
    await parallelWorker();
} else if (isMainThread) {
    test("uses the actual SQLite UTC clock when no test clock is installed", async t => {
        const sqlite = new DatabaseSync(":memory:");
        sqlite.exec(migration);
        t.after(() => sqlite.close());
        const before = Date.now();
        const result = await consumeSecurityRateLimit(adapter(sqlite), options(ACCOUNT_KEY, 1, 2000));
        const after = Date.now();
        assert.equal(result.allowed, true);
        assert.ok(result.resetAtMs - 2000 >= before - 1000);
        assert.ok(result.resetAtMs - 2000 <= after + 1000);
    });

    test("records successful attempts, denies excess, and separates account and IP keys", async t => {
        const { sqlite, db } = memoryDatabase();
        t.after(() => sqlite.close());
        assert.deepEqual(await consumeSecurityRateLimit(db, options()), {
            allowed: true, reason: "ok", remaining: 1, resetAtMs: BASE + 2000, retryAfterSeconds: 0
        });
        assert.deepEqual(await consumeSecurityRateLimit(db, options()), {
            allowed: true, reason: "ok", remaining: 0, resetAtMs: BASE + 2000, retryAfterSeconds: 0
        });
        assert.deepEqual(await consumeSecurityRateLimit(db, options()), {
            allowed: false, reason: "limit_exceeded", remaining: 0, resetAtMs: BASE + 2000, retryAfterSeconds: 2
        });
        assert.equal((await consumeSecurityRateLimit(db, options(IP_KEY))).allowed, true);
        assert.deepEqual(
            sqlite.prepare("SELECT key_hash, attempts FROM migration_test_security_rate_limits ORDER BY key_hash").all().map(r => [r.key_hash, r.attempts]),
            [[ACCOUNT_KEY, 3], [IP_KEY, 1]]
        );
    });

    test("uses an exclusive millisecond boundary, rounds Retry-After up, and resets on expiration", async t => {
        const { sqlite, db, clock } = memoryDatabase();
        t.after(() => sqlite.close());
        assert.equal((await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 1, 2001))).allowed, true);
        clock.now = BASE + 1000;
        assert.equal((await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 1, 2001))).retryAfterSeconds, 2);
        clock.now = BASE + 2000;
        const before = await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 1, 2001));
        assert.equal(before.allowed, false);
        assert.equal(before.retryAfterSeconds, 1);
        clock.now = BASE + 2001;
        const atBoundary = await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 1, 2001));
        assert.equal(atBoundary.allowed, true);
        assert.equal(atBoundary.resetAtMs, BASE + 4002);
        assert.equal(sqlite.prepare("SELECT attempts FROM migration_test_security_rate_limits").get().attempts, 1);
        clock.now += 9000;
        assert.equal((await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 1, 2001))).allowed, true);
    });

    test("backwards database clock never resets an existing window", async t => {
        const { sqlite, db, clock } = memoryDatabase();
        t.after(() => sqlite.close());
        await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 1, 2000));
        clock.now = BASE - 5000;
        const denied = await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 1, 2000));
        assert.equal(denied.allowed, false);
        assert.equal(denied.resetAtMs, BASE + 2000);
        assert.equal(denied.retryAfterSeconds, 7);
        const row = sqlite.prepare("SELECT window_start_ms, attempts FROM migration_test_security_rate_limits").get();
        assert.equal(row.window_start_ms, BASE);
        assert.equal(row.attempts, 2);
        clock.now = BASE + 2000;
        assert.equal((await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 1, 2000))).allowed, true);
    });

    test("preserves the original window length and counts denied requests when policy changes", async t => {
        const { sqlite, db, clock } = memoryDatabase();
        t.after(() => sqlite.close());
        assert.equal((await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 1, 1000))).allowed, true);
        assert.equal((await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 1, 50000))).allowed, false);
        assert.equal((await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 2, 50000))).allowed, false);
        clock.now = BASE + 1000;
        const reset = await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 2, 50000));
        assert.equal(reset.allowed, true);
        assert.equal(reset.resetAtMs, BASE + 51000);
    });

    test("counter saturation cannot turn excess requests into allowed requests", async t => {
        const { sqlite, db } = memoryDatabase();
        t.after(() => sqlite.close());
        await consumeSecurityRateLimit(db, options());
        sqlite.prepare("UPDATE migration_test_security_rate_limits SET attempts = ? WHERE key_hash = ?")
            .run(Number.MAX_SAFE_INTEGER, ACCOUNT_KEY);
        const result = await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, Number.MAX_SAFE_INTEGER - 1));
        assert.equal(result.allowed, false);
        assert.equal(result.reason, "limit_exceeded");
        assert.equal(sqlite.prepare("SELECT attempts FROM migration_test_security_rate_limits").get().attempts, Number.MAX_SAFE_INTEGER);
    });

    test("rejects malformed keys and policies before touching storage", async () => {
        const db = { prepare() { throw new Error("should not touch database"); } };
        const invalid = [
            null, undefined, [], {},
            options("user@example.test"), options("1.2.3.4"), options("A".repeat(64)),
            options("a".repeat(63)), options("a".repeat(65)), options("a".repeat(63) + "\n"),
            options("a".repeat(63) + "g"), options("' OR 1=1 --"), options(123),
            options(ACCOUNT_KEY, 0), options(ACCOUNT_KEY, -1), options(ACCOUNT_KEY, 1.1),
            options(ACCOUNT_KEY, "1"), options(ACCOUNT_KEY, Infinity), options(ACCOUNT_KEY, NaN),
            options(ACCOUNT_KEY, Number.MAX_SAFE_INTEGER), options(ACCOUNT_KEY, 1, 0),
            options(ACCOUNT_KEY, 1, -1), options(ACCOUNT_KEY, 1, 1.5),
            options(ACCOUNT_KEY, 1, "1000"), options(ACCOUNT_KEY, 1, Number.MAX_SAFE_INTEGER + 1)
        ];
        for (const bad of invalid) {
            assert.deepEqual(await consumeSecurityRateLimit(db, bad), {
                allowed: false, reason: "invalid_input", remaining: 0, resetAtMs: null, retryAfterSeconds: 1
            });
        }
    });

    test("database exceptions, missing/malformed responses and numeric overflow fail closed", async () => {
        const cases = [
            null,
            { prepare() { throw new Error("secret database detail"); } },
            { prepare() { return { bind() { throw new Error("binding failed"); } }; } },
            { prepare() { return { bind() { return { first: async () => { throw new Error("query failed"); } }; } }; } },
            ...[null, {}, { attempts: 0, window_start_ms: 1, window_end_ms: 10, observed_now_ms: 2 },
                { attempts: 1, window_start_ms: 1, window_end_ms: 10, observed_now_ms: 10 },
                { attempts: 1, window_start_ms: 1, window_end_ms: 1, observed_now_ms: 0 },
                { attempts: 1, window_start_ms: 1, window_end_ms: Number.MAX_SAFE_INTEGER + 1, observed_now_ms: 2 },
                { attempts: "1", window_start_ms: 1, window_end_ms: 10, observed_now_ms: 2 }
            ].map(row => ({ prepare() { return { bind() { return { first: async () => row }; } }; } }))
        ];
        for (const db of cases) {
            const result = await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 1, 1250));
            assert.deepEqual(result, { allowed: false, reason: "storage_error", remaining: 0, resetAtMs: null, retryAfterSeconds: 2 });
            assert.doesNotMatch(JSON.stringify(result), /secret|query failed|binding failed/);
        }
        const { sqlite, db } = memoryDatabase();
        try {
            const overflow = await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 1, Number.MAX_SAFE_INTEGER));
            assert.equal(overflow.allowed, false);
            assert.equal(overflow.reason, "storage_error");
            assert.equal(overflow.retryAfterSeconds, 60);
            assert.equal(sqlite.prepare("SELECT count(*) AS n FROM migration_test_security_rate_limits").get().n, 0);
        } finally { sqlite.close(); }
    });

    test("binds all caller-supplied SQL values in exactly one statement", async () => {
        let seenSql;
        let bound;
        let prepareCalls = 0;
        const db = { prepare(sql) {
            prepareCalls++;
            seenSql = sql;
            return { bind(...args) {
                bound = args;
                return { first: async () => ({ attempts: 1, window_start_ms: BASE, window_end_ms: BASE + 1234567, observed_now_ms: BASE }) };
            } };
        } };
        assert.equal((await consumeSecurityRateLimit(db, options(ACCOUNT_KEY, 3, 1234567))).allowed, true);
        assert.equal(prepareCalls, 1);
        assert.deepEqual(bound, [ACCOUNT_KEY, 1234567]);
        assert.match(seenSql, /\?1/);
        assert.match(seenSql, /\?2/);
        assert.doesNotMatch(seenSql, /aaaaaaaaaaaaaaaa|1234567|\bBEGIN\b|\bCOMMIT\b/i);
        assert.match(seenSql, /ON CONFLICT[\s\S]*RETURNING/i);
    });

    test("migration enforces hash, timestamp and counter constraints independently", t => {
        const { sqlite } = memoryDatabase();
        t.after(() => sqlite.close());
        const insert = sqlite.prepare("INSERT INTO migration_test_security_rate_limits VALUES (?, ?, ?, ?)");
        for (const vals of [
            ["raw-ip", BASE, BASE + 1, 1], ["g".repeat(64), BASE, BASE + 1, 1],
            [ACCOUNT_KEY + "\u0000raw-ip", BASE, BASE + 1, 1],
            ["A".repeat(64), BASE, BASE + 1, 1], [ACCOUNT_KEY, -1, 1, 1],
            [ACCOUNT_KEY, BASE, BASE, 1], [ACCOUNT_KEY, BASE, BASE + 1, 0],
            [ACCOUNT_KEY, BASE, BASE + 1, 1.5], [ACCOUNT_KEY, BASE, Number.MAX_SAFE_INTEGER + 1, 1]
        ]) assert.throws(() => insert.run(...vals));
        insert.run(ACCOUNT_KEY, BASE, BASE + 1, 1);
        assert.throws(() => insert.run(ACCOUNT_KEY, BASE, BASE + 1, 1));
    });

    test("real simultaneous connections do not over-admit at a limit or its reset boundary", { timeout: 60000 }, async () => {
        const directory = mkdtempSync(join(tmpdir(), "security-rate-limit-"));
        const path = join(directory, "test.sqlite");
        const sqlite = new DatabaseSync(path);
        sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 15000;");
        sqlite.exec(migration);
        const activeWorkers = [];
        const workerCount = 8;
        const requests = 25;
        const limit = 37;
        const windowMs = 60000;

        async function round(now) {
            const gate = new SharedArrayBuffer(4);
            const ready = [];
            const finished = [];
            for (let i = 0; i < workerCount; i++) {
                const worker = new Worker(new URL(import.meta.url), {
                    workerData: { role: "rate-limit-concurrency-test", path, gate, now, requests, limit, windowMs },
                    execArgv: ["--no-warnings"]
                });
                activeWorkers.push(worker);
                let resolveReady;
                let rejectReady;
                ready.push(new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; }));
                finished.push(new Promise((resolve, reject) => {
                    let receivedResult = false;
                    worker.on("message", message => {
                        if (message.type === "ready") resolveReady();
                        if (message.type === "result") { receivedResult = true; resolve(message.responses); }
                    });
                    worker.on("error", error => { rejectReady(error); reject(error); });
                    worker.on("exit", code => {
                        if (code !== 0 || !receivedResult) {
                            const error = new Error(`concurrency worker exited without a result (code ${code})`);
                            rejectReady(error);
                            reject(error);
                        }
                    });
                }));
            }
            await Promise.all(ready);
            Atomics.store(new Int32Array(gate), 0, 1);
            Atomics.notify(new Int32Array(gate), 0, workerCount);
            const results = (await Promise.all(finished)).flat();
            assert.equal(results.length, workerCount * requests);
            assert.equal(results.filter(r => r.allowed).length, limit);
            assert.equal(results.filter(r => r.reason === "limit_exceeded").length, workerCount * requests - limit);
            assert.ok(results.filter(r => !r.allowed).every(r => r.retryAfterSeconds === 60));
            const row = sqlite.prepare("SELECT attempts, window_start_ms, window_end_ms FROM migration_test_security_rate_limits WHERE key_hash = ?").get(ACCOUNT_KEY);
            assert.equal(row.attempts, workerCount * requests);
            assert.equal(row.window_start_ms, now);
            assert.equal(row.window_end_ms, now + windowMs);
        }

        try {
            await round(BASE);
            await round(BASE + windowMs);
        } finally {
            await Promise.all(activeWorkers.map(worker => worker.terminate()));
            sqlite.close();
            rmSync(directory, { recursive: true, force: true });
        }
    });
}
