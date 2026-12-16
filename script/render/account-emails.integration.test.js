const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { Pool } = require("pg");

// Opt in with ACCOUNT_EMAIL_TEST_PG_PORT. The test only connects to localhost,
// to a dedicated database named community_fix_email_test, and creates a random
// disposable schema. The child server receives no real provider credentials and
// its fetch is replaced with a network-denying fake email provider.
const pgPort = process.env.ACCOUNT_EMAIL_TEST_PG_PORT;
const fakeOtpSecret = "integration-test-secret-not-a-real-secret";
const password = "fake-password-for-test";
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
const hmac = value => crypto.createHmac("sha256", fakeOtpSecret).update(value).digest("hex");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function unusedPort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return port;
}

test("account email API with isolated PostgreSQL", { skip: !pgPort, timeout: 90000 }, async t => {
    assert.match(pgPort, /^[0-9]{1,5}$/);
    assert.ok(Number(pgPort) > 0 && Number(pgPort) <= 65535);
    const schema = `email_test_${crypto.randomBytes(8).toString("hex")}`;
    const connection = { host: "127.0.0.1", port: Number(pgPort), user: "postgres", database: "community_fix_email_test", password: "unused-test-value", ssl: false, sslnegotiation: "postgres" };
    const admin = new Pool({ ...connection, options: "-c search_path=public" });
    let db;
    let child;
    let output = "";
    t.after(async () => {
        if (child && child.exitCode === null && child.signalCode === null) {
            child.kill("SIGTERM");
            await Promise.race([new Promise(resolve => child.once("exit", resolve)), sleep(3000)]);
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        }
        if (db) await db.end();
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await admin.end();
    });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const options = `-c search_path=${schema}`;
    db = new Pool({ ...connection, options });
    const port = await unusedPort();
    const url = `http://127.0.0.1:${port}`;
    const dbUrl = `postgresql://postgres:unused-test-value@127.0.0.1:${pgPort}/community_fix_email_test?options=${encodeURIComponent(options)}`;
    const fakeProvider = String.raw`
        globalThis.fetch = async (target, options = {}) => {
            if (String(target) !== "https://api.resend.com/emails") throw new Error("Network is disabled in this test");
            const body = JSON.parse(options.body);
            const match = /code is ([A-HJ-NP-Z2-9]{5})\./.exec(body.text || "");
            if (!match) throw new Error("Unexpected test email format");
            process.send({ kind: "fake-email", to: body.to, code: match[1] });
            return new Response(JSON.stringify({ id: "offline-test" }), { status: 200, headers: { "Content-Type": "application/json" } });
        };
        require("./server.js");
    `;
    const fakeEmails = [];
    child = spawn(process.execPath, ["-e", fakeProvider], {
        cwd: __dirname,
        // Explicit allowlist: no inherited database, email, SMS, or other credentials.
        env: { PATH: "/usr/bin:/bin", NODE_ENV: "test", PORT: String(port), DATABASE_URL: dbUrl,
            EMAIL_OTP_HMAC_SECRET: fakeOtpSecret, RESEND_API_KEY: "fake-offline-value", RESEND_FROM_EMAIL: "noreply@example.test" },
        stdio: ["ignore", "pipe", "pipe", "ipc"]
    });
    child.on("message", message => { if (message.kind === "fake-email") fakeEmails.push(message); });
    child.stdout.on("data", chunk => { output += chunk.toString(); });
    child.stderr.on("data", chunk => { output += chunk.toString(); });
    let ready = false;
    for (let i = 0; i < 100; i += 1) {
        if (child.exitCode !== null) break;
        try {
            if ((await fetch(`${url}/health`)).ok) { ready = true; break; }
        } catch (_) { /* server is still starting */ }
        await sleep(100);
    }
    assert.ok(ready, `Test server failed to start: ${output}`);

    async function api(method, path, token, body) {
        const headers = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        if (body !== undefined) headers["Content-Type"] = "application/json";
        const response = await fetch(`${url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
    }
    async function waitForFakeEmail(fromIndex) {
        for (let i = 0; i < 80 && fakeEmails.length <= fromIndex; i += 1) await sleep(10);
        assert.ok(fakeEmails.length > fromIndex, "expected an offline fake email");
        return fakeEmails[fromIndex];
    }
    async function requestPreferenceCode(username, token, email, deliveryEmail) {
        const index = fakeEmails.length;
        await db.query("DELETE FROM account_email_send_events");
        const sent = await api("POST", "/api/account/emails/preferences/send-code", token, { email, deliveryEmail });
        assert.equal(sent.status, 200, JSON.stringify(sent.body));
        const message = await waitForFakeEmail(index);
        assert.deepEqual(message.to, [deliveryEmail]);
        return message.code;
    }
    async function createUser(username, uid) {
        const salt = `test-salt-${username}`;
        const passwordHash = crypto.scryptSync(password, salt, 64).toString("hex");
        const token = crypto.randomBytes(32).toString("hex");
        await db.query("INSERT INTO login_users (username, password_salt, password_hash) VALUES ($1, $2, $3)", [username, salt, passwordHash]);
        await db.query(
            `INSERT INTO account_profiles (uid, username, email, first_name, last_name, nickname, birth_date, gender)
             VALUES ($1, $2, $3, 'Test', 'User', 'Test User', '2000-01-01', 'prefer-not-to-say')`,
            [uid, username, `${username}@primary.test`]
        );
        await db.query(
            `INSERT INTO account_email_preferences
                (username, email, use_for_account_verification, verification_state, receive_security_notifications)
             VALUES ($1, $2, TRUE, 'enabled', TRUE)`,
            [username, `${username}@primary.test`]
        );
        await db.query("INSERT INTO login_sessions (token_hash, username, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')", [hash(token), username]);
        return token;
    }
    async function recent(token) {
        const verified = await api("POST", "/api/account/verify-password", token, { password });
        assert.equal(verified.status, 200);
        const consumed = await api("POST", "/api/account/consume-password-verification", token, { ticket: verified.body.verificationTicket });
        assert.equal(consumed.status, 200);
    }
    async function pending(username, token, email, code = "A2B3C") {
        await db.query(
            `INSERT INTO account_email_pending_otps (username, email, session_token_hash, code_hash, expires_at)
             VALUES ($1, $2, $3, $4, NOW() + INTERVAL '10 minutes')
             ON CONFLICT (username) DO UPDATE SET email = EXCLUDED.email, session_token_hash = EXCLUDED.session_token_hash,
                 code_hash = EXCLUDED.code_hash, attempts = 0, expires_at = EXCLUDED.expires_at`,
            [username, email, hash(token), hmac(`account-email-verification:${username}:${email}:${code}`)]
        );
    }
    const alice = await createUser("alice", 101);
    const bob = await createUser("bob", 102);
    const limitsUser = await createUser("limitsuser", 103);
    const unverifiedSession = await createUser("notrecent", 104);
    const renameToken = await createUser("renameuser", 105);
    const raceToken = await createUser("raceuser", 106);
    const renameRaceToken = await createUser("renameconcurrent", 107);
    const renameFirstToken = await createUser("renamefirst", 108);
    const sendToken = await createUser("senduser", 109);
    const sendRenameToken = await createUser("sendrename", 110);
    const emailDeleteToken = await createUser("emaildelete", 111);
    const preferenceRaceToken = await createUser("emailpreferencerace", 112);
    const emailStateToken = await createUser("emailstateflow", 113);
    const sessionExpiryToken = await createUser("emailverifyexpiry", 114);
    await Promise.all([recent(alice), recent(bob), recent(limitsUser), recent(renameToken), recent(raceToken), recent(renameRaceToken), recent(renameFirstToken), recent(sendToken), recent(sendRenameToken), recent(emailDeleteToken), recent(preferenceRaceToken), recent(emailStateToken), recent(sessionExpiryToken)]);

    const waitForLockWaiters = async expected => {
        for (let i = 0; i < 100; i += 1) {
            const waiting = await db.query("SELECT COUNT(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted");
            if (waiting.rows[0].n >= expected) return;
            await sleep(20);
        }
        throw new Error(`Timed out waiting for ${expected} account email lock waiters`);
    };

    await t.test("requires a session and recent security verification, validates input without sending mail", async () => {
        assert.equal((await api("POST", "/api/account/emails", null, { email: "one@test.example" })).status, 401);
        const notRecent = await api("POST", "/api/account/emails", unverifiedSession, { email: "one@test.example" });
        assert.equal(notRecent.status, 403);
        assert.equal(notRecent.body.verificationRequired, true);
        for (const email of [null, 123, "bad", "a@b", "a b@example.test", `${"a".repeat(250)}@x.test`]) {
            assert.equal((await api("POST", "/api/account/emails", alice, { email })).status, 400);
        }
        const added = await api("POST", "/api/account/emails", alice, { email: "  MIXED@Example.Test  " });
        assert.equal(added.status, 201);
        assert.deepEqual(Object.keys(added.body.emailAddress).sort(), ["addedDate", "email", "id", "verified"]);
        assert.match(added.body.emailAddress.id, /^[a-f0-9-]{36}$/);
        assert.equal(added.body.emailAddress.email, "mixed@example.test");
        assert.equal(added.body.emailAddress.verified, false);
        assert.match(added.body.emailAddress.addedDate, /^\d{4}\.\d{2}\.\d{2}$/);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_pending_otps")).rows[0].n, 0);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_send_events")).rows[0].n, 0);
        assert.equal(fakeEmails.length, 0);
    });

    await t.test("rechecks session expiry after waiting for the email verification lock", async () => {
        const username = "emailverifyexpiry";
        const email = "expired-while-waiting@example.test";
        assert.equal((await api("POST", "/api/account/emails", sessionExpiryToken, { email })).status, 201);
        await pending(username, sessionExpiryToken, email);

        const holder = await db.connect();
        let verifyRequest;
        try {
            await holder.query("BEGIN");
            await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`account-email-user:${username}`]);
            verifyRequest = api("POST", "/api/account/emails/verify-code", sessionExpiryToken, { email, code: "A2B3C" });
            await waitForLockWaiters(1);
            await holder.query("UPDATE login_sessions SET expires_at = NOW() - INTERVAL '1 second' WHERE token_hash = $1", [hash(sessionExpiryToken)]);
            await holder.query("COMMIT");
        } finally {
            await holder.query("ROLLBACK").catch(() => {});
            holder.release();
        }

        const rejected = await verifyRequest;
        assert.equal(rejected.status, 409);
        assert.equal(rejected.body.message, "Your account or session changed. Please try again.");
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_unverified_addresses WHERE username = $1 AND email = $2", [username, email])).rows[0].n, 1);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_addresses WHERE username = $1 AND email = $2", [username, email])).rows[0].n, 0);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_pending_otps WHERE username = $1", [username])).rows[0].n, 1);
    });

    await t.test("only blocks this user's duplicates and includes old verified addresses in GET", async () => {
        await db.query("INSERT INTO account_email_addresses (username, email, created_at) VALUES ('alice', 'old-verified@example.test', '2020-01-02T03:04:05Z')");
        await db.query("INSERT INTO account_email_addresses (username, email) VALUES ('bob', 'bob-verified@example.test')");
        for (const email of ["ALICE@PRIMARY.TEST", "OLD-VERIFIED@EXAMPLE.TEST", "MIXED@EXAMPLE.TEST"]) {
            assert.equal((await api("POST", "/api/account/emails", alice, { email })).status, 409);
        }
        for (const email of ["bob@primary.test", "bob-verified@example.test"]) {
            assert.equal((await api("POST", "/api/account/emails", alice, { email })).status, 201);
        }
        assert.equal((await api("POST", "/api/account/emails", bob, { email: "mixed@example.test" })).status, 201);
        await assert.rejects(
            db.query("INSERT INTO account_email_unverified_addresses (username, email) VALUES ('alice', 'MiXeD@EXAMPLE.TEST')"),
            error => error.code === "23505"
        );
        const listed = await api("GET", "/api/account/emails", alice);
        assert.equal(listed.status, 200);
        const old = listed.body.emailAddresses.find(item => item.email === "old-verified@example.test");
        assert.equal(old.verified, true);
        assert.equal(old.addedDate, "2020.01.02");
        assert.equal(listed.body.emailAddresses.find(item => item.email === "mixed@example.test").verified, false);
        assert.equal(listed.body.emailAddresses.some(item => item.email === "alice@primary.test"), false);
        assert.equal(listed.body.emailAddresses.some(item => item.email === "bob-verified@example.test" && item.verified), false);
    });

    await t.test("serializes concurrent duplicate adds and enforces the 50-address limit", async () => {
        const duplicate = await Promise.all(Array.from({ length: 8 }, () => api("POST", "/api/account/emails", limitsUser, { email: "race@example.test" })));
        assert.deepEqual(duplicate.map(result => result.status).sort(), [201, 409, 409, 409, 409, 409, 409, 409]);
        await db.query(`INSERT INTO account_email_unverified_addresses (username, email)
                        SELECT 'limitsuser', 'limit-' || n || '@example.test' FROM generate_series(1, 48) AS n`);
        const overLimit = await Promise.all(Array.from({ length: 4 }, (_, i) => api("POST", "/api/account/emails", limitsUser, { email: `last-${i}@example.test` })));
        assert.deepEqual(overLimit.map(result => result.status).sort(), [201, 409, 409, 409]);
        assert.match(overLimit.find(result => result.status === 409).body.message, /50/);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_unverified_addresses WHERE username = 'limitsuser'")).rows[0].n, 50);
    });

    await t.test("login and registration do not trust or reserve an unverified address", async () => {
        const email = "registered-later@example.test";
        assert.equal((await api("POST", "/api/account/emails", alice, { email })).status, 201);
        assert.equal((await api("POST", "/api/login", null, { username: email, password })).status, 401);
        const token = crypto.randomBytes(32).toString("hex");
        await db.query("INSERT INTO registration_email_tickets (token_hash, email, expires_at) VALUES ($1, $2, NOW() + INTERVAL '10 minutes')", [hmac(`registration-ticket:${token}`), email]);
        const registration = await api("POST", "/api/register/complete", null, {
            registrationToken: token, firstName: "New", lastName: "User", birthDate: "2000-01-01",
            timezoneOffsetMinutes: 0, gender: "prefer-not-to-say", password: "new-user-password"
        });
        assert.equal(registration.status, 201);
        assert.equal((await api("POST", "/api/login", null, { username: email, password: "new-user-password" })).status, 200);
        assert.equal((await api("POST", "/api/login", null, { username: email, password })).status, 401);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_unverified_addresses WHERE username = 'alice' AND email = $1", [email])).rows[0].n, 1);
    });

    await t.test("existing send-code and verify-code flow verifies a saved address with an offline provider", async () => {
        const email = "send-code@example.test";
        assert.equal((await api("POST", "/api/account/emails", alice, { email })).status, 201);
        const added = await api("POST", "/api/account/emails", sendToken, { email });
        assert.equal(added.status, 201);
        assert.equal(fakeEmails.length, 0);
        const sent = await api("POST", "/api/account/emails/send-code", sendToken, { email });
        assert.equal(sent.status, 200);
        for (let i = 0; i < 50 && fakeEmails.length === 0; i += 1) await sleep(10);
        assert.equal(fakeEmails.length, 1);
        assert.deepEqual(fakeEmails[0].to, [email]);
        const verified = await api("POST", "/api/account/emails/verify-code", sendToken, { email, code: fakeEmails[0].code });
        assert.equal(verified.status, 201);
        assert.equal(verified.body.emailAddress.verified, true);
        assert.equal(verified.body.emailAddress.id, added.body.emailAddress.id);
        assert.equal(verified.body.emailAddress.addedDate, added.body.emailAddress.addedDate);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_unverified_addresses WHERE username = 'alice' AND email = $1", [email])).rows[0].n, 1);
    });

    await t.test("OTP verification atomically promotes only the owner's row and preserves id and exact added time", async () => {
        const email = "mixed@example.test";
        await db.query("UPDATE account_email_unverified_addresses SET created_at = '2019-05-06 12:34:56.123456+00' WHERE username = 'alice' AND email = $1", [email]);
        const before = (await db.query("SELECT id, created_at::text AS added FROM account_email_unverified_addresses WHERE username = 'alice' AND email = $1", [email])).rows[0];
        await pending("alice", alice, email);
        assert.equal((await api("POST", "/api/account/emails/verify-code", alice, { email, code: "A2B3D" })).status, 400);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_unverified_addresses WHERE username = 'alice' AND email = $1", [email])).rows[0].n, 1);
        const verified = await api("POST", "/api/account/emails/verify-code", alice, { email: "MIXED@EXAMPLE.TEST", code: "A2B3C" });
        assert.equal(verified.status, 201);
        assert.equal(verified.body.emailAddress.id, before.id);
        assert.equal(verified.body.emailAddress.addedDate, "2019.05.06");
        assert.equal(verified.body.emailAddress.verified, true);
        assert.equal(verified.body.emailAddress.useForAccountVerification, false);
        assert.equal(verified.body.emailAddress.verificationState, 'inactive');
        const defaultPreferences = (await db.query("SELECT use_for_account_verification, verification_state, receive_security_notifications FROM account_email_preferences WHERE username = 'alice' AND email = $1", [email])).rows[0];
        assert.equal(defaultPreferences.use_for_account_verification, false);
        assert.equal(defaultPreferences.verification_state, 'inactive');
        assert.equal(defaultPreferences.receive_security_notifications, false);
        const after = (await db.query("SELECT email_id, created_at::text AS added FROM account_email_addresses WHERE username = 'alice' AND email = $1", [email])).rows[0];
        assert.equal(after.email_id, before.id);
        assert.equal(after.added, before.added);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_unverified_addresses WHERE username = 'alice' AND email = $1", [email])).rows[0].n, 0);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_unverified_addresses WHERE username = 'bob' AND email = $1", [email])).rows[0].n, 1);
        await pending("bob", bob, email);
        assert.equal((await api("POST", "/api/account/emails/verify-code", bob, { email, code: "A2B3C" })).status, 409);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_unverified_addresses WHERE username = 'bob' AND email = $1", [email])).rows[0].n, 1);
    });

    await t.test("failed promotion rolls back the delete and preserves the pending code", async () => {
        const email = "rollback@example.test";
        assert.equal((await api("POST", "/api/account/emails", alice, { email })).status, 201);
        await pending("alice", alice, email);
        await db.query(`CREATE FUNCTION reject_test_email() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN IF NEW.email = 'rollback@example.test' THEN RAISE EXCEPTION 'simulated insert failure'; END IF; RETURN NEW; END $$`);
        await db.query("CREATE TRIGGER reject_test_email BEFORE INSERT ON account_email_addresses FOR EACH ROW EXECUTE FUNCTION reject_test_email()");
        assert.equal((await api("POST", "/api/account/emails/verify-code", alice, { email, code: "A2B3C" })).status, 503);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_unverified_addresses WHERE username = 'alice' AND email = $1", [email])).rows[0].n, 1);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_pending_otps WHERE username = 'alice' AND email = $1", [email])).rows[0].n, 1);
        await db.query("DROP TRIGGER reject_test_email ON account_email_addresses");
        assert.equal((await api("POST", "/api/account/emails/verify-code", alice, { email, code: "A2B3C" })).status, 201);
    });

    await t.test("old direct OTP flow still verifies without an unverified row", async () => {
        const email = "direct-verify@example.test";
        await pending("bob", bob, email);
        const verified = await api("POST", "/api/account/emails/verify-code", bob, { email, code: "A2B3C" });
        assert.equal(verified.status, 201);
        assert.equal(verified.body.emailAddress.verified, true);
    });

    await t.test("30-day deactivation grace protects deletion and the last permanently enabled email", async () => {
        const username = "emaildelete";
        const primary = "emaildelete@primary.test";
        const first = "first-verified@example.test";
        const second = "second-verified@example.test";
        const unverified = "remove-pending@example.test";
        const initial = await api("GET", "/api/account/emails", emailDeleteToken);
        assert.equal(initial.status, 200);
        assert.equal(initial.body.primaryEmailUseForAccountVerification, true);

        const blockedLastOff = await api("PUT", "/api/account/emails/preferences", emailDeleteToken, { email: primary, useForAccountVerification: false });
        assert.equal(blockedLastOff.status, 409);
        assert.equal(blockedLastOff.body.lastVerificationEmail, true);

        await db.query("INSERT INTO account_email_addresses (username, email) VALUES ($1, $2), ($1, $3)", [username, first, second]);
        await db.query(`INSERT INTO account_email_preferences
                        (username, email, use_for_account_verification, verification_state)
                        VALUES ($1, $2, TRUE, 'enabled'), ($1, $3, TRUE, 'enabled')`, [username, first, second]);
        const withAlternates = await api("GET", "/api/account/emails", emailDeleteToken);
        assert.equal(withAlternates.body.emailAddresses.find(row => row.email === first).useForAccountVerification, true);
        const primaryOffDirect = await api("PUT", "/api/account/emails/preferences", emailDeleteToken, { email: primary, useForAccountVerification: false });
        assert.equal(primaryOffDirect.status, 409);
        assert.equal(primaryOffDirect.body.verificationCodeRequired, true);
        const primaryOffCode = await requestPreferenceCode(username, emailDeleteToken, primary, first);
        const primaryOff = await api("POST", "/api/account/emails/preferences/verify-code", emailDeleteToken,
            { email: primary, deliveryEmail: first, code: primaryOffCode });
        assert.equal(primaryOff.status, 200);
        assert.equal(primaryOff.body.verificationState, 'pending_disable');
        const firstOffDirect = await api("PUT", "/api/account/emails/preferences", emailDeleteToken, { email: first, useForAccountVerification: false });
        assert.equal(firstOffDirect.status, 409);
        assert.equal(firstOffDirect.body.verificationCodeRequired, true);
        const firstOffCode = await requestPreferenceCode(username, emailDeleteToken, first, second);
        const firstOff = await api("POST", "/api/account/emails/preferences/verify-code", emailDeleteToken,
            { email: first, deliveryEmail: second, code: firstOffCode });
        assert.equal(firstOff.status, 200);
        assert.equal(firstOff.body.verificationState, 'pending_disable');
        const persisted = await api("GET", "/api/account/emails", emailDeleteToken);
        assert.equal(persisted.body.primaryEmailUseForAccountVerification, false);
        assert.equal(persisted.body.emailAddresses.find(row => row.email === first).useForAccountVerification, false);
        assert.equal(persisted.body.primaryEmailVerificationState, 'pending_disable');
        assert.equal(persisted.body.primaryEmailCurrentlyUsableForAccountVerification, true);
        const graceDelete = await api("DELETE", "/api/account/emails", emailDeleteToken, { email: first });
        assert.equal(graceDelete.status, 409);
        assert.equal(graceDelete.body.emailPendingDeactivation, true);

        const lastOff = await api("PUT", "/api/account/emails/preferences", emailDeleteToken, { email: second, useForAccountVerification: false });
        assert.equal(lastOff.status, 409);
        assert.equal(lastOff.body.lastVerificationEmail, true);
        const enabledDelete = await api("DELETE", "/api/account/emails", emailDeleteToken, { email: second });
        assert.equal(enabledDelete.status, 409);
        assert.equal(enabledDelete.body.emailEnabledForVerification, true);

        await db.query("UPDATE account_email_preferences SET disable_effective_at = NOW() - INTERVAL '1 second' WHERE username = $1 AND email = $2", [username, first]);
        const firstExpired = await api("GET", "/api/account/emails", emailDeleteToken);
        assert.equal(firstExpired.body.emailAddresses.find(row => row.email === first).verificationState, 'inactive');
        assert.equal((await api("DELETE", "/api/account/emails", emailDeleteToken, { email: first })).status, 200);
        const scheduledForDeactivation = "scheduled-off@example.test";
        await db.query(
            "INSERT INTO account_email_addresses (username, email, created_at) VALUES ($1, $2, '2019-01-01T00:00:00Z')",
            [username, scheduledForDeactivation]
        );
        await db.query(
            `INSERT INTO account_email_preferences
                (username, email, use_for_account_verification, verification_state, disable_effective_at)
             VALUES ($1, $2, FALSE, 'pending_disable', NOW() + INTERVAL '30 days')`,
            [username, scheduledForDeactivation]
        );
        await db.query("UPDATE account_email_preferences SET disable_effective_at = NOW() - INTERVAL '1 second' WHERE username = $1 AND email = $2", [username, primary]);
        const primaryDelete = await api("DELETE", "/api/account/emails", emailDeleteToken, { email: primary });
        assert.equal(primaryDelete.status, 200);
        assert.equal(primaryDelete.body.primaryEmail, second);
        const profile = await db.query("SELECT email FROM account_profiles WHERE username = $1", [username]);
        assert.equal(profile.rows[0].email, second);
        const promotedList = await api("GET", "/api/account/emails", emailDeleteToken);
        assert.equal(promotedList.body.primaryEmailUseForAccountVerification, true);
        assert.equal(promotedList.body.emailAddresses.some(row => row.email === second), false);
        const stillScheduled = promotedList.body.emailAddresses.find(row => row.email === scheduledForDeactivation);
        assert.equal(stillScheduled.verificationState, 'pending_disable');
        assert.equal(stillScheduled.currentlyUsableForAccountVerification, true);

        assert.equal((await api("POST", "/api/account/emails", emailDeleteToken, { email: unverified })).status, 201);
        assert.equal((await api("DELETE", "/api/account/emails", emailDeleteToken, { email: unverified })).status, 200);
        assert.equal((await api("GET", "/api/account/emails", emailDeleteToken)).body.emailAddresses.some(row => row.email === unverified), false);
        assert.equal((await api("DELETE", "/api/account/emails", emailDeleteToken, { email: "someone-elses@example.test" })).status, 404);
    });

    await t.test("new email preferences start off; enable waits 30 days, can be deleted/re-added, and disable can be cancelled by OTP", async () => {
        const username = 'emailstateflow';
        const token = emailStateToken;
        const email = 'stateflow@example.test';
        const primary = `${username}@primary.test`;
        const added = await api('POST', '/api/account/emails', token, { email });
        assert.equal(added.status, 201);

        const addCodeIndex = fakeEmails.length;
        assert.equal((await api('POST', '/api/account/emails/send-code', token, { email })).status, 200);
        const addCode = await waitForFakeEmail(addCodeIndex);
        assert.deepEqual(addCode.to, [email]);
        const verified = await api('POST', '/api/account/emails/verify-code', token, { email, code: addCode.code });
        assert.equal(verified.status, 201);
        assert.equal(verified.body.emailAddress.useForAccountVerification, false);

        const currentList = await api('GET', '/api/account/emails', token);
        assert.equal(currentList.body.emailAddresses.find(row => row.email === email).receiveSecurityNotifications, false);
        assert.equal(currentList.body.primaryEmailReceivesSecurityNotifications, true);
        assert.equal((await api('PUT', '/api/account/emails/preferences', token, { email, receiveSecurityNotifications: true })).status, 200);
        assert.equal((await api('GET', '/api/account/emails', token)).body.emailAddresses.find(row => row.email === email).receiveSecurityNotifications, true);
        assert.equal((await api('PUT', '/api/account/emails/preferences', token, { email, receiveSecurityNotifications: false })).status, 200);
        const directEnable = await api('PUT', '/api/account/emails/preferences', token, { email, useForAccountVerification: true });
        assert.equal(directEnable.status, 409);
        assert.equal(directEnable.body.verificationCodeRequired, true);
        assert.equal((await api('POST', '/api/account/emails/preferences/send-code', token, { email, deliveryEmail: email })).status, 409);

        const sendPreferenceCode = (target = email, delivery = primary) => requestPreferenceCode(username, token, target, delivery);
        const firstActivationCode = await sendPreferenceCode();
        const activated = await api('POST', '/api/account/emails/preferences/verify-code', token,
            { email, deliveryEmail: primary, code: firstActivationCode });
        assert.equal(activated.status, 200);
        assert.equal(activated.body.verificationState, 'pending_enable');
        const firstEffectiveDate = new Date(activated.body.verificationEffectiveAt);
        const pendingList = await api('GET', '/api/account/emails', token);
        const waiting = pendingList.body.emailAddresses.find(row => row.email === email);
        assert.equal(waiting.verificationState, 'pending_enable');
        assert.equal(waiting.currentlyUsableForAccountVerification, false);
        assert.ok(new Date(waiting.verificationEffectiveAt).getTime() > Date.now() + 29 * 24 * 60 * 60 * 1000);
        assert.ok(new Date(waiting.verificationEffectiveAt).getTime() < Date.now() + 31 * 24 * 60 * 60 * 1000);

        assert.equal((await api('DELETE', '/api/account/emails', token, { email })).status, 200);
        const readded = await api('POST', '/api/account/emails', token, { email });
        assert.equal(readded.status, 201);
        assert.notEqual(readded.body.emailAddress.id, added.body.emailAddress.id);
        const verifyReaddedIndex = fakeEmails.length;
        await db.query("UPDATE account_email_send_events SET created_at = NOW() - INTERVAL '61 seconds' WHERE username = $1", [username]);
        assert.equal((await api('POST', '/api/account/emails/send-code', token, { email })).status, 200);
        const readdedCode = await waitForFakeEmail(verifyReaddedIndex);
        assert.equal((await api('POST', '/api/account/emails/verify-code', token, { email, code: readdedCode.code })).status, 201);
        assert.equal((await api('GET', '/api/account/emails', token)).body.emailAddresses.find(row => row.email === email).verificationState, 'inactive');

        const secondActivationCode = await sendPreferenceCode();
        const secondActivation = await api('POST', '/api/account/emails/preferences/verify-code', token,
            { email, deliveryEmail: primary, code: secondActivationCode });
        assert.equal(secondActivation.body.verificationState, 'pending_enable');
        assert.ok(new Date(secondActivation.body.verificationEffectiveAt) > firstEffectiveDate);
        await db.query("UPDATE account_email_preferences SET enable_effective_at = NOW() - INTERVAL '1 second' WHERE username = $1 AND email = $2", [username, email]);
        const effective = await api('GET', '/api/account/emails', token);
        assert.equal(effective.body.emailAddresses.find(row => row.email === email).verificationState, 'enabled');
        assert.equal(effective.body.emailAddresses.find(row => row.email === email).currentlyUsableForAccountVerification, true);
        assert.equal((await api('DELETE', '/api/account/emails', token, { email })).status, 409);

        const directDisable = await api('PUT', '/api/account/emails/preferences', token, { email, useForAccountVerification: false });
        assert.equal(directDisable.status, 409);
        assert.equal(directDisable.body.verificationCodeRequired, true);
        assert.equal((await api('GET', '/api/account/emails', token)).body.emailAddresses.find(row => row.email === email).verificationState, 'enabled');
        const disableCode = await sendPreferenceCode();
        const disabled = await api('POST', '/api/account/emails/preferences/verify-code', token,
            { email, deliveryEmail: primary, code: disableCode });
        assert.equal(disabled.status, 200);
        assert.equal(disabled.body.verificationState, 'pending_disable');
        assert.equal(disabled.body.useForAccountVerification, false);
        assert.equal(disabled.body.currentlyUsableForAccountVerification, true);
        assert.ok(new Date(disabled.body.verificationDisableAt).getTime() > Date.now() + 29 * 24 * 60 * 60 * 1000);
        assert.ok(new Date(disabled.body.verificationDisableAt).getTime() < Date.now() + 31 * 24 * 60 * 60 * 1000);
        const duringGrace = await api('GET', '/api/account/emails', token);
        assert.equal(duringGrace.body.emailAddresses.find(row => row.email === email).currentlyUsableForAccountVerification, true);
        const forbiddenDelete = await api('DELETE', '/api/account/emails', token, { email });
        assert.equal(forbiddenDelete.status, 409);
        assert.equal(forbiddenDelete.body.emailPendingDeactivation, true);
        const cannotDisableFinalLongTermAddress = await api('PUT', '/api/account/emails/preferences', token,
            { email: primary, useForAccountVerification: false });
        assert.equal(cannotDisableFinalLongTermAddress.status, 409);
        assert.equal(cannotDisableFinalLongTermAddress.body.lastVerificationEmail, true);

        const restoreCode = await sendPreferenceCode();
        const restored = await api('POST', '/api/account/emails/preferences/verify-code', token,
            { email, deliveryEmail: primary, code: restoreCode });
        assert.equal(restored.status, 200);
        assert.equal(restored.body.verificationState, 'enabled');
        assert.equal((await api('GET', '/api/account/emails', token)).body.emailAddresses.find(row => row.email === email).currentlyUsableForAccountVerification, true);
        const secondDirectDisable = await api('PUT', '/api/account/emails/preferences', token, { email, useForAccountVerification: false });
        assert.equal(secondDirectDisable.status, 409);
        assert.equal(secondDirectDisable.body.verificationCodeRequired, true);
        const disableAgainCode = await sendPreferenceCode();
        const disabledAgain = await api('POST', '/api/account/emails/preferences/verify-code', token,
            { email, deliveryEmail: primary, code: disableAgainCode });
        assert.equal(disabledAgain.status, 200);
        assert.equal(disabledAgain.body.verificationState, 'pending_disable');
        await db.query("UPDATE account_email_preferences SET disable_effective_at = NOW() - INTERVAL '1 second' WHERE username = $1 AND email = $2", [username, email]);
        const expired = await api('GET', '/api/account/emails', token);
        assert.equal(expired.body.emailAddresses.find(row => row.email === email).verificationState, 'inactive');
        assert.equal(expired.body.emailAddresses.find(row => row.email === email).currentlyUsableForAccountVerification, false);
        assert.equal((await api('DELETE', '/api/account/emails', token, { email })).status, 200);
    });

    await t.test("concurrent direct disable requests require OTP and cannot disable the final verified address", async () => {
        const username = "emailpreferencerace";
        const primary = "emailpreferencerace@primary.test";
        const extra = "race-preference@example.test";
        await db.query("INSERT INTO account_email_addresses (username, email) VALUES ($1, $2)", [username, extra]);
        await db.query("INSERT INTO account_email_preferences (username, email, use_for_account_verification, verification_state) VALUES ($1, $2, TRUE, 'enabled')", [username, extra]);
        const outcomes = await Promise.all([
            api("PUT", "/api/account/emails/preferences", preferenceRaceToken, { email: primary, useForAccountVerification: false }),
            api("PUT", "/api/account/emails/preferences", preferenceRaceToken, { email: extra, useForAccountVerification: false })
        ]);
        assert.deepEqual(outcomes.map(result => result.status).sort(), [409, 409]);
        assert.ok(outcomes.every(result => result.body.verificationCodeRequired === true));
        const code = await requestPreferenceCode(username, preferenceRaceToken, primary, extra);
        const disabled = await api("POST", "/api/account/emails/preferences/verify-code", preferenceRaceToken,
            { email: primary, deliveryEmail: extra, code });
        assert.equal(disabled.status, 200);
        assert.equal(disabled.body.verificationState, 'pending_disable');
        const blockedLastDisable = await api("PUT", "/api/account/emails/preferences", preferenceRaceToken,
            { email: extra, useForAccountVerification: false });
        assert.equal(blockedLastDisable.status, 409);
        assert.equal(blockedLastDisable.body.lastVerificationEmail, true);
        const list = await api("GET", "/api/account/emails", preferenceRaceToken);
        const enabled = [list.body.primaryEmailUseForAccountVerification, ...list.body.emailAddresses.map(row => row.useForAccountVerification)].filter(Boolean);
        assert.equal(enabled.length, 1);
    });

    await t.test("concurrent add and OTP verification cannot leave two copies", async () => {
        const email = "verify-race@example.test";
        await pending("raceuser", raceToken, email);
        const [added, verified] = await Promise.all([
            api("POST", "/api/account/emails", raceToken, { email }),
            api("POST", "/api/account/emails/verify-code", raceToken, { email, code: "A2B3C" })
        ]);
        assert.equal(verified.status, 201);
        assert.ok([201, 409].includes(added.status));
        if (added.status === 201) assert.equal(verified.body.emailAddress.id, added.body.emailAddress.id);
        const listed = await api("GET", "/api/account/emails", raceToken);
        const matches = listed.body.emailAddresses.filter(item => item.email === email);
        assert.equal(matches.length, 1);
        assert.equal(matches[0].verified, true);
    });

    await t.test("username change waits for concurrent email add and retains its committed row", async () => {
        const holder = await db.connect();
        let addRequest;
        let renameRequest;
        try {
            await holder.query("BEGIN");
            await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["account-email-user:renameconcurrent"]);
            addRequest = api("POST", "/api/account/emails", renameRaceToken, { email: "rename-race@example.test" });
            await waitForLockWaiters(1);
            renameRequest = api("PUT", "/api/account/profile", renameRaceToken, { username: "renamedconcurrent" });
            await waitForLockWaiters(2);
            await holder.query("COMMIT");
        } finally {
            await holder.query("ROLLBACK").catch(() => {});
            holder.release();
        }
        const [added, renamed] = await Promise.all([addRequest, renameRequest]);
        assert.equal(added.status, 201);
        assert.equal(renamed.status, 200);
        const listed = await api("GET", "/api/account/emails", renameRaceToken);
        assert.equal(listed.status, 200);
        assert.equal(listed.body.emailAddresses.find(item => item.email === "rename-race@example.test").id, added.body.emailAddress.id);
        const rows = await db.query("SELECT username FROM account_email_unverified_addresses WHERE id = $1", [added.body.emailAddress.id]);
        assert.equal(rows.rows[0].username, "renamedconcurrent");
    });

    await t.test("add with a stale username after a concurrent rename is safely retryable", async () => {
        const holder = await db.connect();
        let addRequest;
        let renameRequest;
        try {
            await holder.query("BEGIN");
            await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["account-email-user:renamefirst"]);
            renameRequest = api("PUT", "/api/account/profile", renameFirstToken, { username: "renamedfirst" });
            await waitForLockWaiters(1);
            addRequest = api("POST", "/api/account/emails", renameFirstToken, { email: "retry-after-rename@example.test" });
            await waitForLockWaiters(2);
            await holder.query("COMMIT");
        } finally {
            await holder.query("ROLLBACK").catch(() => {});
            holder.release();
        }
        const [renamed, staleAdd] = await Promise.all([renameRequest, addRequest]);
        assert.equal(renamed.status, 200);
        assert.equal(staleAdd.status, 409);
        const retry = await api("POST", "/api/account/emails", renameFirstToken, { email: "retry-after-rename@example.test" });
        assert.equal(retry.status, 201);
        assert.equal((await db.query("SELECT username FROM account_email_unverified_addresses WHERE id = $1", [retry.body.emailAddress.id])).rows[0].username, "renamedfirst");
    });

    await t.test("send-code with a stale username after a concurrent rename is safely retryable", async () => {
        const holder = await db.connect();
        let sendRequest;
        let renameRequest;
        const email = "send-rename-race@example.test";
        const emailsBeforeRace = fakeEmails.length;
        try {
            await holder.query("BEGIN");
            await holder.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["account-email-user:sendrename"]);
            renameRequest = api("PUT", "/api/account/profile", sendRenameToken, { username: "sendrenamed" });
            await waitForLockWaiters(1);
            sendRequest = api("POST", "/api/account/emails/send-code", sendRenameToken, { email });
            await waitForLockWaiters(2);
            await holder.query("COMMIT");
        } finally {
            await holder.query("ROLLBACK").catch(() => {});
            holder.release();
        }
        const [sent, renamed] = await Promise.all([sendRequest, renameRequest]);
        assert.equal(renamed.status, 200);
        assert.equal(sent.status, 409);
        assert.equal(sent.body.message, "Your account or session changed. Please try again.");
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_pending_otps WHERE username IN ('sendrename', 'sendrenamed')")).rows[0].n, 0);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_send_events WHERE username IN ('sendrename', 'sendrenamed')")).rows[0].n, 0);
        assert.equal(fakeEmails.length, emailsBeforeRace);
    });

    await t.test("username change preserves both email lists and invalidates username-bound OTP", async () => {
        const result = await api("POST", "/api/account/emails", renameToken, { email: "rename-unverified@example.test" });
        assert.equal(result.status, 201);
        await db.query("INSERT INTO account_email_addresses (username, email) VALUES ('renameuser', 'rename-verified@example.test')");
        await db.query("INSERT INTO account_email_preferences (username, email, use_for_account_verification) VALUES ('renameuser', 'rename-verified@example.test', FALSE)");
        await db.query("INSERT INTO account_email_send_events (username, email_hash, ip_hash) VALUES ('renameuser', 'fake-email-hash', 'fake-ip-hash')");
        await pending("renameuser", renameToken, "rename-unverified@example.test");
        await db.query(
            `INSERT INTO account_email_preference_pending_otps
               (username, email, delivery_email, action, session_token_hash, code_hash, expires_at)
             VALUES ('renameuser', 'rename-verified@example.test', 'rename-verified@example.test', 'enable', $1, $2, NOW() + INTERVAL '10 minutes')`,
            [hash(renameToken), hmac('account-email-preference:renameuser:rename-verified@example.test:rename-verified@example.test:enable:A2B3C')]
        );
        const renamed = await api("PUT", "/api/account/profile", renameToken, { username: "renameduser" });
        assert.equal(renamed.status, 200);
        const listed = await api("GET", "/api/account/emails", renameToken);
        assert.equal(listed.status, 200);
        assert.equal(listed.body.emailAddresses.find(item => item.email === "rename-unverified@example.test").id, result.body.emailAddress.id);
        assert.equal(listed.body.emailAddresses.find(item => item.email === "rename-verified@example.test").verified, true);
        assert.equal(listed.body.emailAddresses.find(item => item.email === "rename-verified@example.test").useForAccountVerification, false);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_pending_otps WHERE username IN ('renameuser', 'renameduser')")).rows[0].n, 0);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_preference_pending_otps WHERE username IN ('renameuser', 'renameduser')")).rows[0].n, 0);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_email_send_events WHERE username = 'renameduser'")).rows[0].n, 1);
        assert.equal((await api("POST", "/api/account/emails/verify-code", renameToken, { email: "rename-unverified@example.test", code: "A2B3C" })).status, 400);
    });
});
