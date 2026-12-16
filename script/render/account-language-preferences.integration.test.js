const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { Pool } = require("pg");

// Opt in with ACCOUNT_LANGUAGE_TEST_PG_PORT. Tests run against a dedicated
// local database and random schema; the spawned server receives no production credentials.
const pgPort = process.env.ACCOUNT_LANGUAGE_TEST_PG_PORT;
const password = "fake-password-for-language-test";
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function unusedPort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return port;
}

test("account language preferences with isolated PostgreSQL", { skip: !pgPort, timeout: 90000 }, async t => {
    assert.match(pgPort, /^[0-9]{1,5}$/);
    assert.ok(Number(pgPort) > 0 && Number(pgPort) <= 65535);
    const schema = `language_test_${crypto.randomBytes(8).toString("hex")}`;
    const connection = { host: "127.0.0.1", port: Number(pgPort), user: "postgres", database: "community_fix_language_test", password: "unused-test-value", ssl: false, sslnegotiation: "postgres" };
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
    const dbUrl = `postgresql://postgres:unused-test-value@127.0.0.1:${pgPort}/community_fix_language_test?options=${encodeURIComponent(options)}`;
    child = spawn(process.execPath, ["-e", 'require("./server.js")'], {
        cwd: __dirname,
        env: {
            PATH: "/usr/bin:/bin",
            NODE_ENV: "test",
            PORT: String(port),
            DATABASE_URL: dbUrl,
            EMAIL_OTP_HMAC_SECRET: "language-preferences-test-secret-not-real"
        },
        stdio: ["ignore", "pipe", "pipe"]
    });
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
        const response = await fetch(`${url}${path}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(12000)
        });
        try {
            return { status: response.status, body: await response.json() };
        } catch (error) {
            throw new Error(`${method} ${path} response could not be read: ${error.message}`, { cause: error });
        }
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
            "INSERT INTO login_sessions (token_hash, username, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')",
            [hash(token), username]
        );
        return token;
    }

    const alice = await createUser("alice", 201);
    const bob = await createUser("bob", 202);

    await t.test("requires authentication and validates supported locales", async () => {
        assert.equal((await api("GET", "/api/account/language-preferences", null)).status, 401);
        assert.equal((await api("POST", "/api/account/language-preferences/languages", alice, { locale: "es", primaryLocale: "en" })).status, 400);
        assert.equal((await api("PUT", "/api/account/language-preferences/primary", alice, { locale: "es" })).status, 400);
    });

    await t.test("appearance preference is authenticated, validated, persisted, and isolated", async () => {
        assert.equal((await api("GET", "/api/account/appearance-preference", null)).status, 401);
        const initial = await api("GET", "/api/account/appearance-preference", alice);
        assert.equal(initial.status, 200);
        assert.equal(initial.body.appearancePreference, "system");

        for (const preference of ["dark", "light", "system"]) {
            const saved = await api("PUT", "/api/account/appearance-preference", alice, { appearancePreference: preference });
            assert.equal(saved.status, 200);
            assert.equal(saved.body.appearancePreference, preference);
            const refreshed = await api("GET", "/api/account/appearance-preference", alice);
            assert.equal(refreshed.body.appearancePreference, preference);
            assert.equal(refreshed.body.preferenceSaved, true);
        }
        assert.equal((await api("PUT", "/api/account/appearance-preference", alice, { appearancePreference: "auto" })).status, 400);
        assert.equal((await api("PUT", "/api/account/appearance-preference", bob, { appearancePreference: "dark" })).status, 200);
        assert.equal((await api("GET", "/api/account/appearance-preference", alice)).body.appearancePreference, "system");
        assert.equal((await api("GET", "/api/account/appearance-preference", bob)).body.appearancePreference, "dark");
    });

    await t.test("additions persist in order without changing the primary language", async () => {
        const empty = await api("GET", "/api/account/language-preferences", alice);
        assert.equal(empty.status, 200);
        assert.equal(empty.body.primaryLocale, null);
        assert.deepEqual(empty.body.additionalLocales, []);

        const initialized = await api("POST", "/api/account/language-preferences/initialize", alice, { primaryLocale: "fr" });
        assert.equal(initialized.status, 200);
        assert.equal(initialized.body.primaryLocale, "fr");
        const repeatedInitialize = await api("POST", "/api/account/language-preferences/initialize", alice, { primaryLocale: "de" });
        assert.equal(repeatedInitialize.body.primaryLocale, "fr", "initialization must not replace an existing primary language");

        const primaryDuplicate = await api("POST", "/api/account/language-preferences/languages", alice, { locale: "fr", primaryLocale: "en" });
        assert.equal(primaryDuplicate.body.added, false);
        for (const locale of ["de", "zh-CN"]) {
            const added = await api("POST", "/api/account/language-preferences/languages", alice, { locale, primaryLocale: "en" });
            assert.equal(added.status, 200);
            assert.equal(added.body.primaryLocale, "fr");
        }
        const duplicate = await api("POST", "/api/account/language-preferences/languages", alice, { locale: "de", primaryLocale: "en" });
        assert.equal(duplicate.body.added, false);
        assert.equal(duplicate.body.primaryLocale, "fr");
        assert.deepEqual(duplicate.body.additionalLocales, ["zh-CN", "de"]);

        const persisted = await api("GET", "/api/account/language-preferences", alice);
        assert.equal(persisted.body.primaryLocale, "fr");
        assert.deepEqual(persisted.body.additionalLocales, ["zh-CN", "de"]);
        const stored = await db.query("SELECT primary_locale, additional_locales FROM account_language_preferences WHERE username = 'alice'");
        assert.equal(stored.rows[0].primary_locale, "fr");
        assert.deepEqual(stored.rows[0].additional_locales, ["zh-CN", "de"]);
    });

    await t.test("preferences are isolated by account and primary changes preserve ordered additions", async t => {
        const bobInitialized = await api("POST", "/api/account/language-preferences/initialize", bob, { primaryLocale: "ru" });
        assert.equal(bobInitialized.body.primaryLocale, "ru");
        await api("POST", "/api/account/language-preferences/languages", bob, { locale: "fr", primaryLocale: "ru" });
        const bobState = await api("GET", "/api/account/language-preferences", bob);
        assert.equal(bobState.body.primaryLocale, "ru");
        assert.deepEqual(bobState.body.additionalLocales, ["fr"]);

        const aliceBefore = await api("GET", "/api/account/language-preferences", alice);
        assert.equal(aliceBefore.body.primaryLocale, "fr");
        assert.deepEqual(aliceBefore.body.additionalLocales, ["zh-CN", "de"]);
        const changed = await api("PUT", "/api/account/language-preferences/primary", alice, { locale: "zh-TW" });
        assert.equal(changed.body.primaryLocale, "zh-TW");
        assert.deepEqual(changed.body.additionalLocales, ["fr", "zh-CN", "de"]);
        const refreshed = await api("GET", "/api/account/language-preferences", alice);
        assert.equal(refreshed.body.primaryLocale, "zh-TW");
        assert.deepEqual(refreshed.body.additionalLocales, ["fr", "zh-CN", "de"]);

        const renamed = await api("PUT", "/api/account/profile", alice, { username: "alice-renamed" });
        assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
        assert.equal(renamed.body.username, "alice-renamed");
        const afterRename = await api("GET", "/api/account/language-preferences", alice);
        assert.equal(afterRename.body.primaryLocale, "zh-TW");
        const appearanceAfterRename = await api("GET", "/api/account/appearance-preference", alice);
        assert.equal(appearanceAfterRename.body.appearancePreference, "system");
        assert.deepEqual(afterRename.body.additionalLocales, ["fr", "zh-CN", "de"]);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_language_preferences WHERE username = 'alice'")).rows[0].n, 0);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_language_preferences WHERE username = 'alice-renamed'")).rows[0].n, 1);
        await t.test("duplicates move to the end, order persists, and deletion preserves a primary", async () => {
            assert.equal((await api("DELETE", "/api/account/language-preferences/languages", null, { locale: "fr" })).status, 401);
            assert.equal((await api("PUT", "/api/account/language-preferences/order", null, { locales: ["de"] })).status, 401);

            const repeatedAdditional = await api("POST", "/api/account/language-preferences/languages", alice, { locale: "de", primaryLocale: "en" });
            assert.equal(repeatedAdditional.status, 200);
            assert.equal(repeatedAdditional.body.added, false);
            assert.equal(repeatedAdditional.body.primaryLocale, "zh-TW");
            assert.deepEqual(repeatedAdditional.body.additionalLocales, ["fr", "zh-CN", "de"]);

            const repeatedPrimary = await api("POST", "/api/account/language-preferences/languages", alice, { locale: "zh-TW", primaryLocale: "en" });
            assert.equal(repeatedPrimary.body.added, false);
            assert.deepEqual([repeatedPrimary.body.primaryLocale, ...repeatedPrimary.body.additionalLocales], ["fr", "zh-CN", "de", "zh-TW"]);

            const reordered = await api("PUT", "/api/account/language-preferences/order", alice, { locales: ["de", "fr", "zh-TW", "zh-CN"] });
            assert.equal(reordered.status, 200);
            assert.equal(reordered.body.primaryLocale, "de");
            assert.deepEqual(reordered.body.additionalLocales, ["fr", "zh-TW", "zh-CN"]);
            assert.equal((await api("PUT", "/api/account/language-preferences/order", alice, { locales: ["de", "de"] })).status, 400);
            assert.equal((await api("PUT", "/api/account/language-preferences/order", alice, { locales: ["de", "fr"] })).status, 409);

            const primaryRemoved = await api("DELETE", "/api/account/language-preferences/languages", alice, { locale: "de" });
            assert.equal(primaryRemoved.status, 200);
            assert.equal(primaryRemoved.body.removed, true);
            assert.equal(primaryRemoved.body.primaryLocale, "fr");
            assert.deepEqual(primaryRemoved.body.additionalLocales, ["zh-TW", "zh-CN"]);

            const additionalRemoved = await api("DELETE", "/api/account/language-preferences/languages", alice, { locale: "zh-TW" });
            assert.deepEqual([additionalRemoved.body.primaryLocale, ...additionalRemoved.body.additionalLocales], ["fr", "zh-CN"]);
            const nextPrimary = await api("DELETE", "/api/account/language-preferences/languages", alice, { locale: "fr" });
            assert.equal(nextPrimary.body.primaryLocale, "zh-CN");
            assert.deepEqual(nextPrimary.body.additionalLocales, []);

            const lastLanguageDelete = await api("DELETE", "/api/account/language-preferences/languages", alice, { locale: "zh-CN" });
            assert.equal(lastLanguageDelete.status, 409);
            assert.equal(lastLanguageDelete.body.success, false);
            const refreshed = await api("GET", "/api/account/language-preferences", alice);
            assert.equal(refreshed.body.primaryLocale, "zh-CN");
            assert.deepEqual(refreshed.body.additionalLocales, []);
            const aliceRow = await db.query("SELECT primary_locale, additional_locales FROM account_language_preferences WHERE username = 'alice-renamed'");
            assert.equal(aliceRow.rows[0].primary_locale, "zh-CN");
            assert.deepEqual(aliceRow.rows[0].additional_locales, []);

            const bobState = await api("GET", "/api/account/language-preferences", bob);
            assert.equal(bobState.body.primaryLocale, "ru");
            assert.deepEqual(bobState.body.additionalLocales, ["fr"]);
        });
    });
});
