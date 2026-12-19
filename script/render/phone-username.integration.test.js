const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { Pool } = require("pg");

// Explicit opt-in only. Before running, create an empty, dedicated database
// named community_fix_phone_test on a local disposable PostgreSQL instance,
// with passwordless local access for a postgres role able to create/drop schemas, then run:
// ACCOUNT_PHONE_TEST_PG_PORT=<port> node --test phone-username.integration.test.js
// Each run uses a random schema and drops it afterward. Never point this at a
// production instance. The child receives an environment allowlist with only
// fake secrets, a fake SMS provider, and socket-level non-database egress denial.
const pgPort = process.env.ACCOUNT_PHONE_TEST_PG_PORT;
const database = "community_fix_phone_test";
const otpSecret = "phone-integration-only-not-a-real-secret-12345";
const fakeSmsKey = "offline-test-sms-key";
const password = "fictional-test-password";
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
const hmac = value => crypto.createHmac("sha256", otpSecret).update(value).digest("hex");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const fixedTime = "2020-01-02T03:04:05.123456Z";
const code = "A2B3C";

async function unusedPort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return port;
}

test("phone numbers survive account username changes with isolated PostgreSQL", { skip: !pgPort, timeout: 120000 }, async t => {
    assert.match(pgPort, /^[0-9]{1,5}$/);
    assert.ok(Number(pgPort) > 0 && Number(pgPort) <= 65535);
    const schema = `phone_test_${crypto.randomBytes(8).toString("hex")}`;
    const applicationName = `phone_integration_${schema}`;
    const connection = {
        host: "127.0.0.1", port: Number(pgPort), user: "postgres", database,
        password: "unused-test-password", ssl: false
    };
    const admin = new Pool({ ...connection, options: "-c search_path=public" });
    let db;
    let suiteLock;
    let child;
    let createdSchema = false;
    let output = "";
    t.after(async () => {
        if (child && child.exitCode === null && child.signalCode === null) {
            child.kill("SIGTERM");
            await Promise.race([new Promise(resolve => child.once("exit", resolve)), sleep(3000)]);
            if (child.exitCode === null && child.signalCode === null) {
                child.kill("SIGKILL");
                await new Promise(resolve => child.once("exit", resolve));
            }
        }
        if (db) await db.end();
        if (createdSchema) await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        if (suiteLock) {
            await suiteLock.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", ["phone-username-integration-test-suite"]);
            suiteLock.release();
        }
        await admin.end();
    });
    // PostgreSQL advisory locks are database-wide, not schema-scoped. Avoid
    // interference if two disposable-schema copies of this suite run at once.
    suiteLock = await admin.connect();
    await suiteLock.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", ["phone-username-integration-test-suite"]);
    await admin.query(`CREATE SCHEMA ${schema}`);
    createdSchema = true;
    const searchPath = `-c search_path=${schema}`;
    db = new Pool({ ...connection, options: searchPath });
    const port = await unusedPort();
    const base = `http://127.0.0.1:${port}`;
    const dbUrl = `postgresql://postgres@127.0.0.1:${pgPort}/${database}?options=${encodeURIComponent(searchPath)}&application_name=${applicationName}`;

    // No provider request ever reaches the network. Even an unexpected outbound
    // TCP connection is rejected; the only permitted child connection is to the
    // explicitly selected loopback PostgreSQL port. The test process talks to
    // the child using loopback HTTP. No environment or provider secrets are inherited.
    const bootstrap = String.raw`
        const net = require("node:net");
        const originalConnect = net.Socket.prototype.connect;
        net.Socket.prototype.connect = function (...args) {
            const options = args[0];
            const host = typeof options === "object" && options ? options.host : args[1];
            const port = typeof options === "object" && options ? options.port : options;
            if (host !== "127.0.0.1" || Number(port) !== Number(process.env.TEST_PG_PORT)) {
                throw new Error("Outbound sockets disabled in phone integration test");
            }
            return originalConnect.apply(this, args);
        };
        const pendingProviders = new Map();
        process.on("message", message => {
            if (message.kind === "release-sms") {
                const resolve = pendingProviders.get(message.phone);
                if (resolve) { pendingProviders.delete(message.phone); resolve(); }
            }
        });
        globalThis.fetch = async (target, options = {}) => {
            if (String(target) !== "https://textbelt.com/text") {
                throw new Error("All other external requests disabled in phone integration test");
            }
            const body = new URLSearchParams(options.body);
            const phone = body.get("phone");
            const match = /verification code: ([A-HJ-NP-Z2-9]{5})\./.exec(body.get("message") || "");
            if (!match || body.get("key") !== "offline-test-sms-key") throw new Error("Unexpected fake SMS request");
            if (["+12025550185", "+12025550186", "+12025550187", "+12025550190", "+12025550191", "+12025550192", "+12025550197", "+12025550199"].includes(phone)) {
                const paused = new Promise(resolve => pendingProviders.set(phone, resolve));
                process.send({ kind: "fake-sms", phone, code: match[1], paused: true });
                await paused;
            } else {
                process.send({ kind: "fake-sms", phone, code: match[1], paused: false });
            }
            if (phone === "+12025550193") {
                return new Response(JSON.stringify({ success: false, error: "offline test rejection" }), {
                    status: 200, headers: { "Content-Type": "application/json" }
                });
            }
            if (["+12025550185", "+12025550194"].includes(phone)) throw new Error("offline test provider failure");
            return new Response(JSON.stringify({ success: true, textId: "offline-fake" }), {
                status: 200, headers: { "Content-Type": "application/json" }
            });
        };
        require("./server.js");
    `;
    const sent = [];
    child = spawn(process.execPath, ["-e", bootstrap], {
        cwd: __dirname,
        env: {
            PATH: "/usr/bin:/bin", NODE_ENV: "test", PORT: String(port), DATABASE_URL: dbUrl,
            TEST_PG_PORT: String(pgPort), EMAIL_OTP_HMAC_SECRET: otpSecret, TEXTBELT_API_KEY: fakeSmsKey
        },
        stdio: ["ignore", "pipe", "pipe", "ipc"]
    });
    child.on("message", message => { if (message.kind === "fake-sms") sent.push(message); });
    child.stdout.on("data", chunk => { output += chunk.toString(); });
    child.stderr.on("data", chunk => { output += chunk.toString(); });
    let ready = false;
    for (let i = 0; i < 150; i += 1) {
        if (child.exitCode !== null) break;
        try { if ((await fetch(`${base}/health`)).ok) { ready = true; break; } } catch (_) { /* starting */ }
        await sleep(100);
    }
    assert.ok(ready, `Test server failed to start: ${output}`);

    async function api(method, path, token, body) {
        const headers = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        if (body !== undefined) headers["Content-Type"] = "application/json";
        const response = await fetch(`${base}${path}`, {
            method, headers, body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() };
    }
    async function communityApi(path, communityToken) {
        const response = await fetch(`${base}${path}`, {
            headers: { Cookie: `wkjasdka_community_session=${communityToken}` }, cache: "no-store"
        });
        return { status: response.status, body: await response.json() };
    }
    let nextUid = 1000;
    async function createUser(username) {
        const uid = ++nextUid;
        const salt = `test-salt-${uid}`;
        const passwordHash = crypto.scryptSync(password, salt, 64).toString("hex");
        const token = crypto.randomBytes(32).toString("hex");
        const email = `user-${uid}@primary.example.test`;
        await db.query("INSERT INTO login_users (username, password_salt, password_hash) VALUES ($1, $2, $3)", [username, salt, passwordHash]);
        await db.query(
            `INSERT INTO account_profiles (uid, username, email, first_name, last_name, nickname, birth_date, gender)
             VALUES ($1, $2, $3, 'Test', 'User', 'Test User', '2000-01-01', 'prefer-not-to-say')`,
            [uid, username, email]
        );
        await db.query("INSERT INTO login_sessions (token_hash, username, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [hash(token), username]);
        return { username, token, uid, email };
    }
    async function addSession(username) {
        const token = crypto.randomBytes(32).toString("hex");
        await db.query("INSERT INTO login_sessions (token_hash, username, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [hash(token), username]);
        return token;
    }
    async function recent(token) {
        const verified = await api("POST", "/api/account/verify-password", token, { password });
        assert.equal(verified.status, 200);
        const consumed = await api("POST", "/api/account/consume-password-verification", token, { ticket: verified.body.verificationTicket });
        assert.equal(consumed.status, 200);
    }
    async function addPhone(username, phone) {
        await db.query("INSERT INTO account_phone_numbers (username, phone_number, verified_at) VALUES ($1, $2, $3)", [username, phone, fixedTime]);
    }
    async function addPending(username, token, phone) {
        await db.query(
            `INSERT INTO account_phone_pending_otps (username, phone_number, session_token_hash, userid, code_hash, expires_at)
             VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '10 minutes')`,
            [username, phone, hash(token), crypto.randomBytes(24).toString("hex"), hmac(`phone-verification-code:${username}:${phone}:${code}`)]
        );
    }
    async function phoneRows(phone) {
        return (await db.query("SELECT username, phone_number, verified_at::text AS verified_at FROM account_phone_numbers WHERE phone_number = $1", [phone])).rows;
    }
    async function waitForLockWaiters(expected) {
        for (let i = 0; i < 200; i += 1) {
            const waiting = await db.query(
                `SELECT COUNT(*)::int AS n FROM pg_locks locks
                 JOIN pg_stat_activity activity ON activity.pid = locks.pid
                 WHERE locks.locktype = 'advisory' AND NOT locks.granted AND activity.application_name = $1`,
                [applicationName]
            );
            if (waiting.rows[0].n >= expected) return;
            await sleep(20);
        }
        throw new Error(`Timed out waiting for ${expected} phone/account advisory-lock waiter(s)`);
    }
    async function waitForBlockedBy(blockerPid) {
        for (let i = 0; i < 250; i += 1) {
            const waiting = await db.query(
                `SELECT pid FROM pg_stat_activity
                 WHERE application_name = $1 AND $2 = ANY(pg_blocking_pids(pid))`,
                [applicationName, blockerPid]
            );
            if (waiting.rowCount > 0) return;
            await sleep(20);
        }
        throw new Error("Timed out waiting for the stale profile request to block on its target lock");
    }
    async function withTimeout(promise, label, timeoutMs = 5000) {
        let timer;
        try {
            return await Promise.race([
                promise,
                new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), timeoutMs); })
            ]);
        } finally { clearTimeout(timer); }
    }
    function trackRequest(promise) {
        const state = { settled: false };
        state.promise = promise.then(result => {
            state.settled = true;
            state.result = result;
            return result;
        }, error => {
            state.settled = true;
            state.error = error;
            throw error;
        });
        // A request may fail while the test is observing PostgreSQL, before it
        // is awaited below. Attach a handler without swallowing its rejection.
        state.promise.catch(() => {});
        return state;
    }
    async function waitForBlockedQuery(blockers, queryPrefix, label, request) {
        for (let i = 0; i < 250; i += 1) {
            assert.equal(request.settled, false,
                `${label} finished before the expected database wait: ${JSON.stringify(request.result || String(request.error))}`);
            const waiting = await db.query(
                `SELECT pid, query FROM pg_stat_activity activity
                 WHERE application_name = $1 AND wait_event_type = 'Lock'
                   AND EXISTS (SELECT 1 FROM unnest(pg_blocking_pids(activity.pid)) blocker
                               WHERE blocker = ANY($2::int[]))`,
                [applicationName, blockers]
            );
            const match = waiting.rows.find(row => row.query.trimStart().startsWith(queryPrefix));
            if (match) {
                assert.equal(request.settled, false, `${label} completed while its lock wait was observed`);
                return match.pid;
            }
            await sleep(20);
        }
        throw new Error(`Timed out waiting for ${label} to block on ${queryPrefix}`);
    }
    async function waitForSms(phone) {
        for (let i = 0; i < 250; i += 1) {
            const message = sent.find(item => item.phone === phone);
            if (message) return message;
            await sleep(20);
        }
        throw new Error(`Timed out waiting for the offline SMS provider for ${phone}`);
    }
    async function assertNoPhoneChallenge(username) {
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_phone_pending_otps WHERE username = $1", [username])).rows[0].n, 0);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_phone_send_reservations WHERE username = $1", [username])).rows[0].n, 0);
    }
    async function queuedPair(username, first, second) {
        const holder = await db.connect();
        let firstRequest;
        let secondRequest;
        let committed = false;
        try {
            await holder.query("BEGIN");
            await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`phone-account:${username}`]);
            firstRequest = first();
            await waitForLockWaiters(1);
            secondRequest = second();
            await waitForLockWaiters(2);
            await holder.query("COMMIT");
            committed = true;
        } finally {
            await holder.query("ROLLBACK").catch(() => {});
            holder.release();
            // On a test failure still let outstanding requests settle before cleanup.
            if (!committed) await Promise.allSettled([firstRequest, secondRequest].filter(Boolean));
        }
        return Promise.all([firstRequest, secondRequest]);
    }

    await t.test("rename retains the exact verified number, timestamp, emails, sessions and send history; old OTP is invalidated", async () => {
        const user = await createUser("phone_original");
        const secondToken = await addSession(user.username);
        await db.query(
            "UPDATE login_users SET created_at = $2, password_changed_at = $3 WHERE username = $1",
            [user.username, "2018-04-03T02:01:00.123456Z", fixedTime]
        );
        const verifiedPhone = "+12025550111";
        const pendingPhone = "+12025550112";
        await recent(user.token);
        await addPhone(user.username, verifiedPhone);
        await addPending(user.username, user.token, pendingPhone);
        await db.query("INSERT INTO community_account_links (username, linked_at, link_method) VALUES ($1, $2, 'explicit_confirmation')", [user.username, fixedTime]);
        const communityHandle = "phone-community-handle";
        await db.query(
            "INSERT INTO community_profiles (username, community_username, uid, nickname) VALUES ($1, $2, $3, 'Community nickname')",
            [user.username, communityHandle, user.uid]
        );
        const communityPostId = (await db.query(
            "INSERT INTO community_posts (username, content) VALUES ($1, 'Community post survives rename') RETURNING id",
            [user.username]
        )).rows[0].id;
        await db.query("INSERT INTO community_post_reactions (post_id, username, reaction) VALUES ($1, $2, 'like')", [communityPostId, user.username]);
        await db.query("INSERT INTO community_post_bookmarks (post_id, username) VALUES ($1, $2)", [communityPostId, user.username]);
        await db.query("INSERT INTO community_post_views (post_id, username) VALUES ($1, $2)", [communityPostId, user.username]);
        await db.query("INSERT INTO community_post_comments (post_id, username, content) VALUES ($1, $2, 'Comment survives rename')", [communityPostId, user.username]);
        const communitySourceSession = await db.query("SELECT token_hash FROM login_sessions WHERE token_hash = $1 AND username = $2", [hash(user.token), user.username]);
        const communityToken = crypto.randomBytes(32).toString("hex");
        const communityTokenHash = hash(communityToken);
        await db.query(
            "INSERT INTO community_sessions (token_hash, username, source_session_hash, expires_at) VALUES ($1, $2, $3, NOW() + INTERVAL '1 day')",
            [communityTokenHash, user.username, communitySourceSession.rows[0].token_hash]
        );
        const communitySessionBefore = await db.query("SELECT token_hash, source_session_hash, expires_at::text AS expires_at FROM community_sessions WHERE token_hash = $1", [communityTokenHash]);
        const passwordMetadataBefore = (await db.query("SELECT password_salt, password_hash FROM login_users WHERE username = $1", [user.username])).rows[0];
        const email = (await db.query("INSERT INTO account_email_addresses (username, email, created_at) VALUES ($1, $2, $3) RETURNING email_id, created_at::text", [user.username, "verified@example.test", fixedTime])).rows[0];
        const unverified = (await db.query("INSERT INTO account_email_unverified_addresses (username, email, created_at) VALUES ($1, $2, $3) RETURNING id, created_at::text", [user.username, "unverified@example.test", fixedTime])).rows[0];
        const event = (await db.query("INSERT INTO account_phone_send_events (username, phone_hash, ip_hash, created_at) VALUES ($1, $2, $3, $4) RETURNING id, phone_hash, ip_hash, created_at::text", [user.username, "fictional-phone-hash", "fictional-ip-hash", fixedTime])).rows[0];
        const before = await phoneRows(verifiedPhone);
        const statusBefore = await api("GET", "/api/account/phone-number", user.token);
        assert.equal(statusBefore.status, 200);
        assert.equal(statusBefore.body.phoneNumber, "+12•••••••11");
        assert.equal(statusBefore.body.pendingPhoneNumber, pendingPhone);
        assert.equal(before.length, 1);

        const renamed = await api("PUT", "/api/account/profile", user.token, { username: "phone_renamed" });
        assert.equal(renamed.status, 200);
        assert.equal(renamed.body.uid, String(user.uid));
        assert.equal(renamed.body.username, "phone_renamed");
        const passwordMetadata = await db.query("SELECT password_salt, password_hash, password_changed_at::text AS password_changed_at, created_at::text AS created_at FROM login_users WHERE username = $1", [renamed.body.username]);
        const originalMetadata = await db.query("SELECT password_salt, password_hash FROM login_users WHERE username = $1", [user.username]);
        assert.equal(originalMetadata.rowCount, 0);
        assert.equal(passwordMetadata.rowCount, 1);
        assert.deepEqual(
            { password_salt: passwordMetadata.rows[0].password_salt, password_hash: passwordMetadata.rows[0].password_hash },
            passwordMetadataBefore
        );
        assert.equal(passwordMetadata.rows[0].password_changed_at, "2020-01-02 03:04:05.123456+00");
        assert.equal(passwordMetadata.rows[0].created_at, "2018-04-03 02:01:00.123456+00");
        assert.equal((await api("GET", "/api/account/password/status", user.token)).body.lastChanged, "2020-01-02T03:04:05.123Z");
        assert.deepEqual(
            (await db.query("SELECT token_hash, source_session_hash, expires_at::text AS expires_at, username FROM community_sessions WHERE token_hash = $1", [communityTokenHash])).rows,
            [{ ...communitySessionBefore.rows[0], username: renamed.body.username }]
        );
        assert.deepEqual(
            (await db.query("SELECT username, community_username, nickname FROM community_profiles WHERE username = $1", [renamed.body.username])).rows,
            [{ username: renamed.body.username, community_username: communityHandle, nickname: "Community nickname" }],
            "the internal Community identity follows the account rename while its public handle remains stable"
        );
        for (const table of ["community_posts", "community_post_reactions", "community_post_bookmarks", "community_post_views", "community_post_comments"]) {
            assert.equal((await db.query(`SELECT username FROM ${table} WHERE ${table === "community_posts" ? "id" : "post_id"} = $1`, [communityPostId])).rows[0]?.username, renamed.body.username,
                `${table} ownership follows the internal identity key`);
        }
        const publicProfile = await communityApi(`/api/community/posts/profile/${encodeURIComponent(communityHandle)}`, communityToken);
        assert.equal(publicProfile.status, 200);
        assert.equal(publicProfile.body.username, renamed.body.username);
        assert.equal(publicProfile.body.handle, communityHandle);
        assert.equal(publicProfile.body.nickname, "Community nickname");
        const authorFeed = await communityApi(`/api/community/posts?author=${encodeURIComponent(communityHandle)}`, communityToken);
        assert.equal(authorFeed.status, 200);
        assert.equal(authorFeed.body.posts[0].username, renamed.body.username);
        assert.equal(authorFeed.body.posts[0].handle, communityHandle);
        const communityStatus = await communityApi("/api/community/session", communityToken);
        assert.equal(communityStatus.status, 200);
        assert.equal(communityStatus.body.success, true);
        assert.equal(communityStatus.body.username, renamed.body.username);
        assert.equal(communityStatus.body.communityRegistered, true);
        assert.deepEqual(
            (await db.query("SELECT username, linked_at::text AS linked_at, link_method FROM community_account_links WHERE username = $1", [renamed.body.username])).rows,
            [{ username: renamed.body.username, linked_at: "2020-01-02 03:04:05.123456+00", link_method: "explicit_confirmation" }]
        );
        const after = await phoneRows(verifiedPhone);
        assert.deepEqual(after, [{ ...before[0], username: "phone_renamed" }]);
        const statusAfter = await api("GET", "/api/account/phone-number", user.token);
        assert.equal(statusAfter.status, 200);
        assert.equal(statusAfter.body.phoneNumber, statusBefore.body.phoneNumber);
        assert.equal(statusAfter.body.verifiedAt, statusBefore.body.verifiedAt);
        assert.equal(statusAfter.body.pendingPhoneNumber, null);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_phone_pending_otps WHERE username = ANY($1::text[])", [[user.username, "phone_renamed"]])).rows[0].n, 0);
        const events = await db.query("SELECT username, id, phone_hash, ip_hash, created_at::text FROM account_phone_send_events WHERE id = $1", [event.id]);
        assert.deepEqual(events.rows, [{ username: "phone_renamed", ...event }]);
        const profile = await api("GET", "/api/account/profile", user.token);
        assert.equal(profile.status, 200);
        assert.equal(profile.body.uid, String(user.uid));
        assert.equal(profile.body.email, user.email);
        const emails = await api("GET", "/api/account/emails", user.token);
        assert.equal(emails.status, 200);
        assert.equal(emails.body.emailAddresses.find(item => item.email === "verified@example.test").id, email.email_id);
        assert.equal(emails.body.emailAddresses.find(item => item.email === "verified@example.test").verified, true);
        assert.equal(emails.body.emailAddresses.find(item => item.email === "unverified@example.test").id, unverified.id);
        assert.equal(emails.body.emailAddresses.find(item => item.email === "unverified@example.test").verified, false);
        assert.equal((await api("GET", "/api/session", secondToken)).body.username, "phone_renamed");
        assert.equal((await api("GET", "/api/session", user.token)).body.username, "phone_renamed");
        assert.equal((await api("POST", "/api/login", null, { username: "phone_renamed", password })).status, 200);
        assert.equal((await api("POST", "/api/login", null, { username: user.email, password })).status, 200);
        assert.equal((await api("POST", "/api/account/phone-number/verify-code", user.token, { code })).status, 400);
        const recycled = await createUser(user.username);
        await recent(recycled.token);
        assert.equal((await api("POST", "/api/account/phone-number/verify-code", recycled.token, { code })).status, 400);
        assert.equal((await api("GET", "/api/account/phone-number", recycled.token)).body.phoneNumber, null);
        assert.deepEqual(await phoneRows(verifiedPhone), after);
        assert.equal((await phoneRows(pendingPhone)).length, 0);
    });

    await t.test("rename with no verified phone succeeds without creating one", async () => {
        const user = await createUser("phone_empty");
        await db.query("UPDATE login_users SET password_changed_at = NULL WHERE username = $1", [user.username]);
        assert.equal((await api("PUT", "/api/account/profile", user.token, { username: "phone_empty_new" })).status, 200);
        const status = await api("GET", "/api/account/phone-number", user.token);
        assert.equal(status.status, 200);
        assert.equal(status.body.phoneNumber, null);
        assert.equal(status.body.verifiedAt, null);
        assert.equal((await db.query("SELECT password_changed_at FROM login_users WHERE username = $1", ["phone_empty_new"])).rows[0].password_changed_at, null);
        assert.equal((await api("GET", "/api/account/password/status", user.token)).body.lastChanged, null);
        assert.equal((await api("POST", "/api/login", null, { username: "phone_empty_new", password })).status, 200);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_phone_numbers WHERE username = ANY($1::text[])", [[user.username, "phone_empty_new"]])).rows[0].n, 0);
    });

    await t.test("conflicting usernames cannot disturb either account's verified phone or sessions", async () => {
        const first = await createUser("rename_conflict_source");
        const second = await createUser("rename_conflict_taken");
        await addPhone(first.username, "+12025550124");
        await addPhone(second.username, "+12025550125");
        const firstBefore = await phoneRows("+12025550124");
        const secondBefore = await phoneRows("+12025550125");
        assert.equal((await api("PUT", "/api/account/profile", first.token, { username: second.username })).status, 409);
        assert.deepEqual(await phoneRows("+12025550124"), firstBefore);
        assert.deepEqual(await phoneRows("+12025550125"), secondBefore);
        assert.equal((await api("GET", "/api/session", first.token)).body.username, first.username);
        assert.equal((await api("GET", "/api/session", second.token)).body.username, second.username);
    });

    await t.test("phone verification conflict cannot replace another user's phone", async () => {
        const owner = await createUser("phone_conflict_owner");
        const attacker = await createUser("phone_conflict_other");
        const targetPhone = "+12025550126";
        await addPhone(owner.username, targetPhone);
        await addPhone(attacker.username, "+12025550127");
        await addPending(attacker.username, attacker.token, targetPhone);
        await recent(attacker.token);
        const ownerBefore = await phoneRows(targetPhone);
        const otherBefore = await phoneRows("+12025550127");
        assert.equal((await api("POST", "/api/account/phone-number/verify-code", attacker.token, { code })).status, 409);
        assert.deepEqual(await phoneRows(targetPhone), ownerBefore);
        assert.deepEqual(await phoneRows("+12025550127"), otherBefore);
    });

    await t.test("non-username and case-only profile changes retain number, timestamp and pending OTP", async () => {
        const user = await createUser("MixedCaseUser");
        const phone = "+12025550113";
        await addPhone(user.username, phone);
        await addPending(user.username, user.token, "+12025550114");
        const before = await phoneRows(phone);
        assert.equal((await api("PUT", "/api/account/profile", user.token, { nickname: "Different nickname" })).status, 200);
        const sameName = await api("PUT", "/api/account/profile", user.token, { username: "mixedcaseuser" });
        assert.equal(sameName.status, 200);
        assert.equal(sameName.body.username, user.username);
        assert.deepEqual(await phoneRows(phone), before);
        assert.equal((await api("GET", "/api/account/phone-number", user.token)).body.pendingPhoneNumber, "+12025550114");
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_phone_pending_otps WHERE username = $1", [user.username])).rows[0].n, 1);
    });

    await t.test("a database error late in rename rolls the entire migration back", async () => {
        const user = await createUser("phone_rollback");
        const phone = "+12025550115";
        await addPhone(user.username, phone);
        await addPending(user.username, user.token, "+12025550116");
        await db.query("INSERT INTO account_phone_send_events (username, phone_hash, ip_hash) VALUES ($1, 'rollback-phone', 'rollback-ip')", [user.username]);
        await db.query("INSERT INTO account_email_addresses (username, email) VALUES ($1, 'rollback@example.test')", [user.username]);
        const before = await phoneRows(phone);
        await db.query(`CREATE FUNCTION reject_phone_test_user_delete() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN IF OLD.username = 'phone_rollback' THEN RAISE EXCEPTION 'simulated late rename failure'; END IF; RETURN OLD; END $$`);
        await db.query("CREATE TRIGGER reject_phone_test_user_delete BEFORE DELETE ON login_users FOR EACH ROW EXECUTE FUNCTION reject_phone_test_user_delete()");
        try {
            assert.equal((await api("PUT", "/api/account/profile", user.token, { username: "phone_rollback_new" })).status, 503);
        } finally {
            await db.query("DROP TRIGGER reject_phone_test_user_delete ON login_users");
        }
        assert.deepEqual(await phoneRows(phone), before);
        assert.equal((await api("GET", "/api/session", user.token)).body.username, user.username);
        assert.equal((await api("GET", "/api/account/profile", user.token)).body.username, user.username);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM login_users WHERE username = 'phone_rollback_new'")).rows[0].n, 0);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_phone_pending_otps WHERE username = $1", [user.username])).rows[0].n, 1);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_phone_send_events WHERE username = $1 AND phone_hash = 'rollback-phone'", [user.username])).rows[0].n, 1);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_addresses WHERE username = $1 AND email = 'rollback@example.test'", [user.username])).rows[0].n, 1);
    });

    await t.test("queued phone verification before mixed-case rename is retained on the renamed account", async () => {
        const user = await createUser("MixedVerifyFirst");
        const oldPhone = "+12025550117";
        const newPhone = "+12025550118";
        await recent(user.token);
        await addPhone(user.username, oldPhone);
        await addPending(user.username, user.token, newPhone);
        const [verified, renamed] = await queuedPair(user.username,
            () => api("POST", "/api/account/phone-number/verify-code", user.token, { code }),
            () => api("PUT", "/api/account/profile", user.token, { username: "MixedVerifyNew" }));
        assert.equal(verified.status, 200);
        assert.equal(renamed.status, 200);
        assert.equal((await phoneRows(oldPhone)).length, 0);
        const rows = await phoneRows(newPhone);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].username, "MixedVerifyNew");
        const status = await api("GET", "/api/account/phone-number", user.token);
        assert.equal(status.body.phoneNumber, verified.body.maskedPhoneNumber);
        assert.equal(status.body.verifiedAt, verified.body.verifiedAt);
    });

    await t.test("queued mixed-case rename before verification rejects the stale OTP", async () => {
        const user = await createUser("MixedRenameFirst");
        const phone = "+12025550119";
        const pendingPhone = "+12025550120";
        await recent(user.token);
        await addPhone(user.username, phone);
        await addPending(user.username, user.token, pendingPhone);
        const before = await phoneRows(phone);
        const [renamed, verified] = await queuedPair(user.username,
            () => api("PUT", "/api/account/profile", user.token, { username: "MixedRenameNew" }),
            () => api("POST", "/api/account/phone-number/verify-code", user.token, { code }));
        assert.equal(renamed.status, 200);
        assert.ok([400, 409].includes(verified.status), `stale verification must fail: ${JSON.stringify(verified)}`);
        assert.deepEqual(await phoneRows(phone), [{ ...before[0], username: "MixedRenameNew" }]);
        assert.equal((await phoneRows(pendingPhone)).length, 0);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_phone_pending_otps WHERE username = ANY($1::text[])", [[user.username, "MixedRenameNew"]])).rows[0].n, 0);
    });

    await t.test("queued phone deletion before rename stays deleted", async () => {
        const user = await createUser("delete_first");
        const phone = "+12025550121";
        await recent(user.token);
        await addPhone(user.username, phone);
        const [deleted, renamed] = await queuedPair(user.username,
            () => api("DELETE", "/api/account/phone-number", user.token),
            () => api("PUT", "/api/account/profile", user.token, { username: "delete_first_new" }));
        assert.equal(deleted.status, 200);
        assert.equal(renamed.status, 200);
        assert.equal((await phoneRows(phone)).length, 0);
        assert.equal((await api("GET", "/api/account/phone-number", user.token)).body.phoneNumber, null);
    });

    await t.test("queued rename before stale delete cannot silently lose the deletion", async () => {
        const user = await createUser("rename_before_delete");
        const phone = "+12025550122";
        await recent(user.token);
        await addPhone(user.username, phone);
        const [renamed, staleDelete] = await queuedPair(user.username,
            () => api("PUT", "/api/account/profile", user.token, { username: "rename_before_delete_new" }),
            () => api("DELETE", "/api/account/phone-number", user.token));
        assert.equal(renamed.status, 200);
        // A success is valid only if it actually deleted the current account's
        // phone; otherwise it must return a retryable failure, not silently lie.
        const remaining = await phoneRows(phone);
        if (staleDelete.status === 200) {
            assert.equal(remaining.length, 0);
        } else {
            assert.ok([400, 404, 409].includes(staleDelete.status), `unexpected stale delete: ${JSON.stringify(staleDelete)}`);
            assert.equal(remaining.length, 1);
            assert.equal(remaining[0].username, "rename_before_delete_new");
            assert.equal((await api("DELETE", "/api/account/phone-number", user.token)).status, 200);
            assert.equal((await phoneRows(phone)).length, 0);
        }
    });

    await t.test("logout waits for an authorized phone deletion already blocked on its phone row", async () => {
        const user = await createUser("delete_logout_race");
        const phone = "+12025550201";
        await recent(user.token);
        await addPhone(user.username, phone);
        const before = await phoneRows(phone);

        // Record the database operation order, rather than HTTP response arrival
        // order: responses may be scheduled in either order after the commits.
        await db.query("CREATE TABLE phone_logout_order (id BIGSERIAL PRIMARY KEY, event TEXT NOT NULL)");
        await db.query(`CREATE FUNCTION record_phone_logout_order() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF OLD.username = 'delete_logout_race' THEN
                    INSERT INTO phone_logout_order (event) VALUES (TG_TABLE_NAME);
                END IF;
                RETURN OLD;
            END $$`);
        await db.query("CREATE TRIGGER phone_logout_phone AFTER DELETE ON account_phone_numbers FOR EACH ROW EXECUTE FUNCTION record_phone_logout_order()");
        await db.query("CREATE TRIGGER phone_logout_session AFTER DELETE ON login_sessions FOR EACH ROW EXECUTE FUNCTION record_phone_logout_order()");
        const holder = await db.connect();
        let deletion;
        let logout;
        try {
            await holder.query("BEGIN");
            const locked = await holder.query("SELECT 1 FROM account_phone_numbers WHERE username = $1 FOR UPDATE", [user.username]);
            assert.equal(locked.rowCount, 1);
            const holderPid = (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
            deletion = trackRequest(api("DELETE", "/api/account/phone-number", user.token));
            const deletionPid = await waitForBlockedQuery([holderPid], "DELETE FROM account_phone_numbers", "phone deletion", deletion);

            logout = trackRequest(api("POST", "/api/logout", user.token));
            // A real waiter on the deletion transaction demonstrates the session
            // row is locked; elapsed time or an unresolved fetch alone does not.
            await waitForBlockedQuery([deletionPid], "DELETE FROM login_sessions", "logout", logout);
            assert.deepEqual(await phoneRows(phone), before);
            assert.equal((await db.query("SELECT 1 FROM login_sessions WHERE token_hash = $1", [hash(user.token)])).rowCount, 1);
            assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM phone_logout_order")).rows[0].n, 0);

            await holder.query("COMMIT");
            const [deleted, loggedOut] = await withTimeout(Promise.all([deletion.promise, logout.promise]), "phone deletion and logout");
            assert.equal(deleted.status, 200);
            assert.equal(loggedOut.status, 200);
            assert.deepEqual((await db.query("SELECT event FROM phone_logout_order ORDER BY id")).rows,
                [{ event: "account_phone_numbers" }, { event: "login_sessions" }]);
            assert.deepEqual(await phoneRows(phone), []);
            assert.equal((await db.query("SELECT 1 FROM login_sessions WHERE token_hash = $1", [hash(user.token)])).rowCount, 0);
        } finally {
            await holder.query("ROLLBACK").catch(() => {});
            holder.release();
            await withTimeout(Promise.allSettled([deletion?.promise, logout?.promise].filter(Boolean)), "settle phone/logout requests", 10000);
            await db.query("DROP TRIGGER IF EXISTS phone_logout_phone ON account_phone_numbers");
            await db.query("DROP TRIGGER IF EXISTS phone_logout_session ON login_sessions");
            await db.query("DROP FUNCTION IF EXISTS record_phone_logout_order()");
            await db.query("DROP TABLE IF EXISTS phone_logout_order");
        }
    });

    await t.test("completed logout rejects both a queued stale phone write and later phone writes", async () => {
        const user = await createUser("logout_before_phone");
        const otherToken = await addSession(user.username);
        const phone = "+12025550202";
        const pendingPhone = "+12025550203";
        await recent(user.token);
        await addPhone(user.username, phone);
        await addPending(user.username, otherToken, pendingPhone);
        const before = await phoneRows(phone);
        const pendingBefore = (await db.query("SELECT * FROM account_phone_pending_otps WHERE username = $1", [user.username])).rows;
        const smsCount = sent.length;
        const holder = await db.connect();
        let deletion;
        try {
            await holder.query("BEGIN");
            await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`phone-account:${user.username}`]);
            const holderPid = (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
            deletion = trackRequest(api("DELETE", "/api/account/phone-number", user.token));
            await waitForBlockedQuery([holderPid], "SELECT pg_advisory_xact_lock", "stale phone deletion", deletion);
            assert.equal((await withTimeout(api("POST", "/api/logout", user.token), "logout before phone lock")).status, 200);
            assert.equal((await db.query("SELECT 1 FROM login_sessions WHERE token_hash = $1", [hash(user.token)])).rowCount, 0);
            await holder.query("COMMIT");
            assert.equal((await withTimeout(deletion.promise, "stale phone deletion")).status, 409);

            for (const [method, path, body] of [
                ["DELETE", "/api/account/phone-number"],
                ["DELETE", "/api/account/phone-number/pending"],
                ["POST", "/api/account/phone-number/verify-code", { code }],
                ["POST", "/api/account/phone-number/send-code", { phoneNumber: "+12025550204" }]
            ]) {
                assert.equal((await api(method, path, user.token, body)).status, 401, `${method} ${path} must reject the logged-out token`);
            }
            assert.deepEqual(await phoneRows(phone), before);
            assert.deepEqual((await db.query("SELECT * FROM account_phone_pending_otps WHERE username = $1", [user.username])).rows, pendingBefore);
            assert.equal(sent.length, smsCount, "a logged-out session must not reach the fake SMS provider");
            assert.equal((await api("GET", "/api/session", otherToken)).status, 200);
        } finally {
            await holder.query("ROLLBACK").catch(() => {});
            holder.release();
            await withTimeout(Promise.allSettled([deletion?.promise].filter(Boolean)), "settle stale phone request", 10000);
        }
    });

    await t.test("password change revoking another device and concurrent profile update do not deadlock", async () => {
        const user = await createUser("password_profile_race");
        const otherToken = await addSession(user.username);
        const phone = "+12025550205";
        const newPassword = "fictional-new-test-password";
        await recent(user.token);
        await addPhone(user.username, phone);
        const before = await phoneRows(phone);
        const holder = await db.connect();
        let change;
        let profile;
        try {
            // The password update queues first on the user row. The other
            // device's profile transaction queues second. With session-first
            // ordering it would already hold the session needed by revocation,
            // forming a cycle once the password update gets the user row.
            await holder.query("BEGIN");
            assert.equal((await holder.query("SELECT 1 FROM login_users WHERE username = $1 FOR UPDATE", [user.username])).rowCount, 1);
            const holderPid = (await holder.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
            change = trackRequest(api("POST", "/api/account/password/change", user.token, { newPassword, logoutOtherDevices: true }));
            const changePid = await waitForBlockedQuery([holderPid], "UPDATE login_users", "password change", change);
            profile = trackRequest(api("PUT", "/api/account/profile", otherToken, { nickname: "Must not be applied" }));
            await waitForBlockedQuery([holderPid, changePid], "SELECT users.password_salt", "profile update", profile);
            await holder.query("COMMIT");

            const [changed, staleProfile] = await withTimeout(Promise.all([change.promise, profile.promise]), "password change and profile update", 8000);
            assert.equal(changed.status, 200);
            assert.equal(changed.body.signedOutCount, 1);
            assert.equal(staleProfile.status, 409);
            assert.deepEqual(await phoneRows(phone), before);
            assert.equal((await api("GET", "/api/session", user.token)).status, 200);
            assert.equal((await api("GET", "/api/session", otherToken)).status, 401);
            assert.equal((await db.query("SELECT nickname FROM account_profiles WHERE username = $1", [user.username])).rows[0].nickname, "Test User");
            const stored = (await db.query("SELECT password_salt, password_hash FROM login_users WHERE username = $1", [user.username])).rows[0];
            assert.equal(stored.password_hash, crypto.scryptSync(newPassword, stored.password_salt, 64).toString("hex"));
        } finally {
            await holder.query("ROLLBACK").catch(() => {});
            holder.release();
            await withTimeout(Promise.allSettled([change?.promise, profile?.promise].filter(Boolean)), "settle password/profile requests", 10000);
        }
    });

    await t.test("the SMS provider is a local fake and its code verifies normally", async () => {
        const user = await createUser("offline_sms");
        const phone = "+12025550123";
        const oldPhone = "+12025550160";
        await addPhone(user.username, oldPhone);
        const before = await phoneRows(oldPhone);
        await recent(user.token);
        const response = await api("POST", "/api/account/phone-number/send-code", user.token, { phoneNumber: phone });
        assert.equal(response.status, 200);
        const message = await waitForSms(phone);
        assert.deepEqual(await phoneRows(oldPhone), before, "sending a code must not remove the verified phone");
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_phone_send_reservations WHERE username = $1", [user.username])).rows[0].n, 0);
        assert.equal((await api("POST", "/api/account/phone-number/verify-code", user.token, { code: message.code })).status, 200);
        assert.equal((await phoneRows(phone))[0].username, user.username);
        assert.equal((await phoneRows(oldPhone)).length, 0, "successful verification deliberately replaces the old number");
        await assertNoPhoneChallenge(user.username);
    });

    await t.test("in-flight fake SMS cannot leave a stale challenge on a recycled username", async () => {
        const user = await createUser("sms_inflight");
        const phone = "+12025550199";
        await recent(user.token);
        const request = api("POST", "/api/account/phone-number/send-code", user.token, { phoneNumber: phone });
        try {
            for (let i = 0; i < 200 && !sent.find(item => item.phone === phone && item.paused); i += 1) await sleep(10);
            const message = sent.find(item => item.phone === phone && item.paused);
            assert.ok(message, "the fake provider should pause while rename executes");
            const renameRequest = api("PUT", "/api/account/profile", user.token, { username: "sms_inflight_new" });
            const first = await Promise.race([renameRequest, sleep(500).then(() => null)]);
            let response;
            if (first === null) {
                // A server may deliberately hold the phone lock during delivery:
                // let it finish, then require rename to invalidate that OTP.
                child.send({ kind: "release-sms", phone });
                response = await request;
                assert.equal((await renameRequest).status, 200);
            } else {
                assert.equal(first.status, 200);
            }
            const recycled = await createUser(user.username);
            await recent(recycled.token);
            if (first !== null) {
                child.send({ kind: "release-sms", phone });
                response = await request;
                assert.notEqual(response.status, 200, "a challenge for a pre-rename identity must not be reported as active");
            }
            const history = await db.query(
                "SELECT username, phone_hash FROM account_phone_send_events WHERE username = ANY($1::text[])",
                [[user.username, "sms_inflight_new"]]
            );
            assert.deepEqual(history.rows, [{ username: "sms_inflight_new", phone_hash: hmac(`phone:${phone}`) }]);
            // A different target isolates the account cooldown from target cooldown.
            const countBeforeRetry = sent.length;
            const retry = await api("POST", "/api/account/phone-number/send-code", user.token, { phoneNumber: "+12025550198" });
            assert.equal(retry.status, 429);
            assert.equal(sent.length, countBeforeRetry);
            assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_phone_pending_otps WHERE username = ANY($1::text[])", [[user.username, "sms_inflight_new"]])).rows[0].n, 0);
            assert.equal((await api("POST", "/api/account/phone-number/verify-code", user.token, { code: message.code })).status, 400);
            assert.equal((await api("POST", "/api/account/phone-number/verify-code", recycled.token, { code: message.code })).status, 400);
            assert.equal((await phoneRows(phone)).length, 0);
        } finally {
            if (child.connected) child.send({ kind: "release-sms", phone });
            await Promise.allSettled([request]);
        }
    });

    for (const scenario of [
        { username: "cancel_inflight", path: "/api/account/phone-number/pending", phone: "+12025550190", oldPhone: "+12025550161", retainsOldPhone: true },
        { username: "remove_inflight", path: "/api/account/phone-number", phone: "+12025550191", oldPhone: "+12025550162", retainsOldPhone: false }
    ]) {
        await t.test(`${scenario.path} cancels a send while the offline provider is paused`, async () => {
            const user = await createUser(scenario.username);
            await addPhone(user.username, scenario.oldPhone);
            await recent(user.token);
            const before = await phoneRows(scenario.oldPhone);
            const request = api("POST", "/api/account/phone-number/send-code", user.token, { phoneNumber: scenario.phone });
            try {
                const message = await waitForSms(scenario.phone);
                assert.equal(message.paused, true);
                const deleted = await withTimeout(api("DELETE", scenario.path, user.token), "delete while SMS provider is paused");
                assert.equal(deleted.status, 200);
                await assertNoPhoneChallenge(user.username);
                assert.deepEqual(await phoneRows(scenario.oldPhone), scenario.retainsOldPhone ? before : []);
                child.send({ kind: "release-sms", phone: scenario.phone });
                const response = await withTimeout(request, "resume cancelled SMS");
                assert.notEqual(response.status, 200, "a cancelled send must not report an active code");
                await assertNoPhoneChallenge(user.username);
                assert.equal((await api("POST", "/api/account/phone-number/verify-code", user.token, { code: message.code })).status, 400);
                assert.equal((await phoneRows(scenario.phone)).length, 0);
                assert.deepEqual(await phoneRows(scenario.oldPhone), scenario.retainsOldPhone ? before : []);
                assert.equal((await api("GET", "/api/account/phone-number", user.token)).body.pendingPhoneNumber, null);
            } finally {
                if (child.connected) child.send({ kind: "release-sms", phone: scenario.phone });
                await Promise.allSettled([request]);
            }
        });
    }

    await t.test("old to new to old username cannot resurrect an in-flight SMS challenge", async () => {
        const user = await createUser("sms_aba_old");
        const oldPhone = "+12025550163";
        const phone = "+12025550192";
        await addPhone(user.username, oldPhone);
        await recent(user.token);
        const before = await phoneRows(oldPhone);
        const request = api("POST", "/api/account/phone-number/send-code", user.token, { phoneNumber: phone });
        try {
            const message = await waitForSms(phone);
            assert.equal(message.paused, true);
            assert.equal((await withTimeout(api("PUT", "/api/account/profile", user.token, { username: "sms_aba_new" }), "first ABA rename")).status, 200);
            assert.equal((await withTimeout(api("PUT", "/api/account/profile", user.token, { username: user.username }), "second ABA rename")).status, 200);
            assert.equal((await api("GET", "/api/session", user.token)).body.username, user.username);
            assert.deepEqual(await phoneRows(oldPhone), before);
            child.send({ kind: "release-sms", phone });
            const response = await withTimeout(request, "resume ABA SMS");
            assert.notEqual(response.status, 200, "matching username and session after ABA must not revive the old send");
            await assertNoPhoneChallenge(user.username);
            await assertNoPhoneChallenge("sms_aba_new");
            assert.equal((await api("POST", "/api/account/phone-number/verify-code", user.token, { code: message.code })).status, 400);
            assert.equal((await phoneRows(phone)).length, 0);
            assert.deepEqual(await phoneRows(oldPhone), before);
        } finally {
            if (child.connected) child.send({ kind: "release-sms", phone });
            await Promise.allSettled([request]);
        }
    });

    await t.test("verifying an existing OTP cancels a different in-flight send", async () => {
        const user = await createUser("verify_during_send");
        const originalPhone = "+12025550164";
        const alreadyPendingPhone = "+12025550165";
        const inflightPhone = "+12025550197";
        await addPhone(user.username, originalPhone);
        await addPending(user.username, user.token, alreadyPendingPhone);
        await recent(user.token);
        const request = api("POST", "/api/account/phone-number/send-code", user.token, { phoneNumber: inflightPhone });
        try {
            const message = await waitForSms(inflightPhone);
            assert.equal(message.paused, true);
            const verified = await withTimeout(api("POST", "/api/account/phone-number/verify-code", user.token, { code }), "verify existing code while another send is paused");
            assert.equal(verified.status, 200);
            assert.equal((await phoneRows(originalPhone)).length, 0);
            const verifiedRows = await phoneRows(alreadyPendingPhone);
            assert.equal(verifiedRows.length, 1);
            assert.equal(verifiedRows[0].username, user.username);
            await assertNoPhoneChallenge(user.username);
            child.send({ kind: "release-sms", phone: inflightPhone });
            assert.notEqual((await withTimeout(request, "resume superseded SMS")).status, 200);
            await assertNoPhoneChallenge(user.username);
            assert.equal((await api("POST", "/api/account/phone-number/verify-code", user.token, { code: message.code })).status, 400);
            assert.equal((await phoneRows(inflightPhone)).length, 0);
            assert.deepEqual(await phoneRows(alreadyPendingPhone), verifiedRows);
        } finally {
            if (child.connected) child.send({ kind: "release-sms", phone: inflightPhone });
            await Promise.allSettled([request]);
        }
    });

    await t.test("another session cannot cancel this session's pending or in-flight SMS", async () => {
        const user = await createUser("other_session_cancel");
        const otherToken = await addSession(user.username);
        const originalPhone = "+12025550171";
        const pendingPhone = "+12025550172";
        const phone = "+12025550187";
        await addPhone(user.username, originalPhone);
        await addPending(user.username, user.token, pendingPhone);
        await recent(user.token);
        await recent(otherToken);
        const before = await phoneRows(originalPhone);
        const request = api("POST", "/api/account/phone-number/send-code", user.token, { phoneNumber: phone });
        try {
            const message = await waitForSms(phone);
            assert.equal(message.paused, true);
            assert.equal((await withTimeout(api("DELETE", "/api/account/phone-number/pending", otherToken), "other session cancellation")).status, 200);
            const pending = (await db.query("SELECT phone_number, session_token_hash FROM account_phone_pending_otps WHERE username = $1", [user.username])).rows;
            assert.deepEqual(pending, [{ phone_number: pendingPhone, session_token_hash: hash(user.token) }]);
            assert.deepEqual(await phoneRows(originalPhone), before);
            child.send({ kind: "release-sms", phone });
            assert.equal((await withTimeout(request, "resume send after other session cancellation")).status, 200);
            assert.deepEqual(await phoneRows(originalPhone), before);
            assert.equal((await api("POST", "/api/account/phone-number/verify-code", user.token, { code: message.code })).status, 200);
            assert.equal((await phoneRows(phone))[0].username, user.username);
            await assertNoPhoneChallenge(user.username);
        } finally {
            if (child.connected) child.send({ kind: "release-sms", phone });
            await Promise.allSettled([request]);
        }
    });

    await t.test("a failed old SMS cannot clean up a newer in-flight reservation", async () => {
        const user = await createUser("old_send_fails");
        const oldPhone = "+12025550173";
        const failedPhone = "+12025550185";
        const newPhone = "+12025550186";
        await addPhone(user.username, oldPhone);
        await recent(user.token);
        const before = await phoneRows(oldPhone);
        const oldRequest = api("POST", "/api/account/phone-number/send-code", user.token, { phoneNumber: failedPhone });
        let newRequest;
        try {
            assert.equal((await waitForSms(failedPhone)).paused, true);
            const firstReservation = (await db.query("SELECT challenge_id FROM account_phone_send_reservations WHERE username = $1", [user.username])).rows;
            assert.equal(firstReservation.length, 1);
            // Advance only the cooldown clock, retaining the first send event;
            // the provider itself remains paused and no real waiting is needed.
            await db.query("UPDATE account_phone_send_events SET created_at = NOW() - INTERVAL '61 seconds' WHERE username = $1", [user.username]);
            newRequest = api("POST", "/api/account/phone-number/send-code", user.token, { phoneNumber: newPhone });
            const newMessage = await waitForSms(newPhone);
            assert.equal(newMessage.paused, true);
            const secondReservation = (await db.query("SELECT challenge_id FROM account_phone_send_reservations WHERE username = $1", [user.username])).rows;
            assert.equal(secondReservation.length, 1);
            assert.notEqual(secondReservation[0].challenge_id, firstReservation[0].challenge_id);
            child.send({ kind: "release-sms", phone: failedPhone });
            assert.equal((await withTimeout(oldRequest, "resume failing old send")).status, 503);
            assert.deepEqual((await db.query("SELECT challenge_id FROM account_phone_send_reservations WHERE username = $1", [user.username])).rows, secondReservation);
            assert.deepEqual(await phoneRows(oldPhone), before);
            child.send({ kind: "release-sms", phone: newPhone });
            assert.equal((await withTimeout(newRequest, "resume newer send")).status, 200);
            assert.deepEqual(await phoneRows(oldPhone), before);
            assert.equal((await api("POST", "/api/account/phone-number/verify-code", user.token, { code: newMessage.code })).status, 200);
            assert.equal((await phoneRows(newPhone))[0].username, user.username);
            await assertNoPhoneChallenge(user.username);
        } finally {
            if (child.connected) {
                child.send({ kind: "release-sms", phone: failedPhone });
                child.send({ kind: "release-sms", phone: newPhone });
            }
            await Promise.allSettled([oldRequest, newRequest].filter(Boolean));
        }
    });

    await t.test("a stale authenticated profile PUT cannot migrate the recycled username's account or phone", async () => {
        const user = await createUser("profile_reuse_a");
        const staleToken = await addSession(user.username);
        const originalPhone = "+12025550166";
        const recycledPhone = "+12025550167";
        const newName = "profile_reuse_b";
        const staleTarget = "profile_reuse_z";
        await addPhone(user.username, originalPhone);
        const originalBefore = await phoneRows(originalPhone);

        // Hold the first shared lock so both requests must finish requireSession
        // with the OLD username before either profile transaction can proceed.
        // The first request is enqueued first; after it commits, the stale one
        // reaches the independently-held target lock before account reuse.
        const sharedGate = await db.connect();
        const targetGate = await db.connect();
        let renameRequest;
        let staleRequest;
        try {
            await sharedGate.query("BEGIN");
            await sharedGate.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`account-email-user:${user.username}`]);
            await targetGate.query("BEGIN");
            await targetGate.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`account-username:${staleTarget}`]);
            const blockerPid = (await targetGate.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
            renameRequest = api("PUT", "/api/account/profile", user.token, { username: newName });
            await waitForLockWaiters(1);
            staleRequest = api("PUT", "/api/account/profile", staleToken, { username: staleTarget, nickname: "Wrong account modified" });
            await waitForLockWaiters(2);
            await sharedGate.query("COMMIT");
            const renamed = await withTimeout(renameRequest, "first profile rename");
            assert.equal(renamed.status, 200);
            await waitForBlockedBy(blockerPid);

            const recycled = await createUser(user.username);
            await addPhone(recycled.username, recycledPhone);
            const profileBefore = (await db.query("SELECT * FROM account_profiles WHERE username = $1", [recycled.username])).rows;
            const loginBefore = (await db.query("SELECT * FROM login_users WHERE username = $1", [recycled.username])).rows;
            const sessionBefore = (await db.query("SELECT token_hash, username FROM login_sessions WHERE token_hash = $1", [hash(recycled.token)])).rows;
            const recycledBefore = await phoneRows(recycledPhone);

            await targetGate.query("COMMIT");
            const stale = await withTimeout(staleRequest, "stale authenticated profile PUT");
            assert.equal(stale.status, 409, "the stale authenticated identity must be rejected after the locks");
            assert.deepEqual((await db.query("SELECT * FROM account_profiles WHERE username = $1", [recycled.username])).rows, profileBefore);
            assert.deepEqual((await db.query("SELECT * FROM login_users WHERE username = $1", [recycled.username])).rows, loginBefore);
            assert.deepEqual((await db.query("SELECT token_hash, username FROM login_sessions WHERE token_hash = $1", [hash(recycled.token)])).rows, sessionBefore);
            assert.deepEqual(await phoneRows(recycledPhone), recycledBefore);
            assert.deepEqual(await phoneRows(originalPhone), [{ ...originalBefore[0], username: newName }]);
            assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM login_users WHERE username = $1", [staleTarget])).rows[0].n, 0);
            assert.equal((await api("GET", "/api/session", staleToken)).body.username, newName);
        } finally {
            await sharedGate.query("ROLLBACK").catch(() => {});
            await targetGate.query("ROLLBACK").catch(() => {});
            sharedGate.release();
            targetGate.release();
            await Promise.allSettled([renameRequest, staleRequest].filter(Boolean));
        }
    });

    for (const scenario of [
        { username: "sms_provider_reject", phone: "+12025550193", oldPhone: "+12025550168" },
        { username: "sms_provider_throw", phone: "+12025550194", oldPhone: "+12025550169" },
        { username: "sms_database_error", phone: "+12025550196", oldPhone: "+12025550170", databaseFailure: true }
    ]) {
        await t.test(`${scenario.username} cleans its reservation without losing the verified phone`, async () => {
            const user = await createUser(scenario.username);
            await addPhone(user.username, scenario.oldPhone);
            await recent(user.token);
            const before = await phoneRows(scenario.oldPhone);
            if (scenario.databaseFailure) {
                await db.query(`CREATE FUNCTION reject_phone_test_challenge() RETURNS trigger LANGUAGE plpgsql AS $$
                    BEGIN IF NEW.username = 'sms_database_error' THEN RAISE EXCEPTION 'simulated pending insert failure'; END IF; RETURN NEW; END $$`);
                await db.query("CREATE TRIGGER reject_phone_test_challenge BEFORE INSERT ON account_phone_pending_otps FOR EACH ROW EXECUTE FUNCTION reject_phone_test_challenge()");
            }
            try {
                const response = await api("POST", "/api/account/phone-number/send-code", user.token, { phoneNumber: scenario.phone });
                assert.equal(response.status, 503);
                const message = await waitForSms(scenario.phone);
                await assertNoPhoneChallenge(user.username);
                assert.deepEqual(await phoneRows(scenario.oldPhone), before);
                assert.equal((await api("POST", "/api/account/phone-number/verify-code", user.token, { code: message.code })).status, 400);
                assert.equal((await phoneRows(scenario.phone)).length, 0);
                assert.deepEqual(await phoneRows(scenario.oldPhone), before);
            } finally {
                if (scenario.databaseFailure) await db.query("DROP TRIGGER IF EXISTS reject_phone_test_challenge ON account_phone_pending_otps");
            }
        });
    }
});
