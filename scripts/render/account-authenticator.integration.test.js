const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { Pool } = require("pg");
const { generateTotpCode, findMatchingTotpStep } = require("./authenticator-totp");

// Opt in with ACCOUNT_AUTHENTICATOR_TEST_PG_PORT (or the email integration-test
// port). This test only connects to localhost and the dedicated test database,
// uses a disposable schema, and runs a child server with an explicit env allowlist.
const pgPort = process.env.ACCOUNT_AUTHENTICATOR_TEST_PG_PORT || process.env.ACCOUNT_EMAIL_TEST_PG_PORT;
const password = "fake-authenticator-integration-password";
const hmacSecret = "offline-authenticator-test-hmac-secret-not-a-credential";
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function unusedPort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return port;
}

function codeOutsideWindow(secret) {
    for (let value = 0; value < 1_000_000; value += 1) {
        const candidate = String(value).padStart(6, "0");
        if (findMatchingTotpStep(secret, candidate, Date.now(), 1) === null) return candidate;
    }
    throw new Error("Could not find a six-digit code outside the current TOTP window");
}

test("account authenticator and MFA login", { skip: !pgPort, timeout: 90000 }, async t => {
    assert.match(pgPort, /^[0-9]{1,5}$/);
    assert.ok(Number(pgPort) > 0 && Number(pgPort) <= 65535);

    const schema = `authenticator_test_${crypto.randomBytes(8).toString("hex")}`;
    const connection = {
        host: "127.0.0.1",
        port: Number(pgPort),
        user: "postgres",
        database: "community_fix_email_test",
        password: "unused-test-value",
        ssl: false,
        sslnegotiation: "postgres"
    };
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
    const childProgram = String.raw`
        globalThis.fetch = async () => { throw new Error("Network is disabled in this test"); };
        require("./server.js");
    `;
    child = spawn(process.execPath, ["-e", childProgram], {
        cwd: __dirname,
        // Do not inherit provider, cloud, or user credentials into the server.
        env: {
            PATH: "/usr/bin:/bin",
            NODE_ENV: "test",
            PORT: String(port),
            DATABASE_URL: dbUrl,
            EMAIL_OTP_HMAC_SECRET: hmacSecret
        },
        stdio: ["ignore", "pipe", "pipe", "ipc"]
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
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: response.status, body: await response.json(), headers: response.headers };
    }

    const username = "authenticator-test-user";
    const salt = `authenticator-test-salt-${crypto.randomBytes(8).toString("hex")}`;
    const passwordHash = crypto.scryptSync(password, salt, 64).toString("hex");
    const sessionToken = crypto.randomBytes(32).toString("hex");
    await db.query(
        "INSERT INTO login_users (username, password_salt, password_hash) VALUES ($1, $2, $3)",
        [username, salt, passwordHash]
    );
    await db.query(
        "INSERT INTO login_sessions (token_hash, username, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')",
        [hash(sessionToken), username]
    );

    async function recent(token = sessionToken) {
        const verified = await api("POST", "/api/account/verify-password", token, { password });
        assert.equal(verified.status, 200, JSON.stringify(verified.body));
        const consumed = await api("POST", "/api/account/consume-password-verification", token,
            { ticket: verified.body.verificationTicket });
        assert.equal(consumed.status, 200, JSON.stringify(consumed.body));
    }

    async function waitForStepAfter(lastUsedStep, deadline) {
        while (Date.now() < deadline) {
            const currentStep = Math.floor(Date.now() / 30_000);
            if (currentStep > Number(lastUsedStep)) {
                return { currentStep, code: generateTotpCode(secret, Date.now()) };
            }
            await sleep(Math.min(100, Math.max(1, deadline - Date.now())));
        }
        throw new Error(`Timed out waiting for a TOTP step newer than ${lastUsedStep}`);
    }

    const budgetDeadline = Date.now() + 70_000;
    const noSession = await api("GET", "/api/account/authenticator", null);
    assert.equal(noSession.status, 401);
    const notRecent = await api("GET", "/api/account/authenticator", sessionToken);
    assert.equal(notRecent.status, 403);
    const overviewNoSession = await api("GET", "/api/account/authenticator/status", null);
    assert.equal(overviewNoSession.status, 401);
    const overviewInitial = await api("GET", "/api/account/authenticator/status", sessionToken);
    assert.equal(overviewInitial.status, 200, JSON.stringify(overviewInitial.body));
    assert.deepEqual(overviewInitial.body, { success: true, enabled: false, enabledAt: null });

    await recent();
    const initialStatus = await api("GET", "/api/account/authenticator", sessionToken);
    assert.equal(initialStatus.status, 200, JSON.stringify(initialStatus.body));
    assert.deepEqual(initialStatus.body, { success: true, enabled: false, enabledAt: null });
    const twoStepInitial = await api("GET", "/api/account/two-step/status", sessionToken);
    assert.equal(twoStepInitial.status, 200, JSON.stringify(twoStepInitial.body));
    assert.equal(twoStepInitial.body.enabled, false);
    assert.deepEqual(twoStepInitial.body.availableMethods, []);

    await recent();
    let setup = await api("POST", "/api/account/authenticator/setup", sessionToken, {});
    assert.equal(setup.status, 200, JSON.stringify(setup.body));
    assert.equal(setup.body.success, true);
    assert.match(setup.body.secret, /^[A-Z2-7]+$/);
    assert.match(setup.body.qrDataUrl, /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/);
    assert.ok(Number.isFinite(Date.parse(setup.body.expiresAt)));
    assert.ok(Date.parse(setup.body.expiresAt) > Date.now());
    const cancelledSecret = setup.body.secret;
    const storedSecret = await db.query(
        "SELECT secret_ciphertext, secret_iv, secret_tag FROM account_totp WHERE username = $1", [username]
    );
    assert.equal(storedSecret.rowCount, 1);
    assert.notEqual(storedSecret.rows[0].secret_ciphertext, cancelledSecret, "the TOTP key must not be stored in plaintext");
    assert.ok(Buffer.from(storedSecret.rows[0].secret_iv, "base64").length === 12);
    assert.ok(Buffer.from(storedSecret.rows[0].secret_tag, "base64").length === 16);

    await recent();
    const reusedSetup = await api("POST", "/api/account/authenticator/setup", sessionToken, {});
    assert.equal(reusedSetup.body.secret, cancelledSecret, "pending setup retries should preserve the existing key");

    await recent();
    const cancelled = await api("POST", "/api/account/authenticator/cancel-setup", sessionToken, {});
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.deepEqual(cancelled.body, { success: true, cancelled: true });
    const cancelledRow = await db.query(
        "SELECT setup_expires_at FROM account_totp WHERE username = $1", [username]
    );
    assert.equal(cancelledRow.rows[0].setup_expires_at, null);
    await recent();
    const cancelledCode = generateTotpCode(cancelledSecret, Date.now());
    const oldKeyEnable = await api("POST", "/api/account/authenticator/enable", sessionToken, { code: cancelledCode });
    assert.equal(oldKeyEnable.status, 409, "a cancelled setup key must not be accepted for enable");

    await recent();
    setup = await api("POST", "/api/account/authenticator/setup", sessionToken, {});
    assert.equal(setup.status, 200, JSON.stringify(setup.body));
    assert.notEqual(setup.body.secret, cancelledSecret, "a new setup must issue a replacement key after cancellation");
    const secret = setup.body.secret;

    await recent();
    const invalidEnable = await api("POST", "/api/account/authenticator/enable", sessionToken,
        { code: codeOutsideWindow(secret) });
    assert.equal(invalidEnable.status, 400);
    let persisted = await db.query("SELECT enabled_at, last_used_step FROM account_totp WHERE username = $1", [username]);
    assert.equal(persisted.rowCount, 1);
    assert.equal(persisted.rows[0].enabled_at, null);

    await recent();
    const enableCode = generateTotpCode(secret, Date.now());
    const enabled = await api("POST", "/api/account/authenticator/enable", sessionToken, { code: enableCode });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
    assert.equal(enabled.body.success, true);
    assert.equal(enabled.body.enabled, true);
    assert.ok(Date.parse(enabled.body.enabledAt) > 0);
    persisted = await db.query("SELECT enabled_at, last_used_step FROM account_totp WHERE username = $1", [username]);
    assert.equal(persisted.rowCount, 1);
    assert.ok(persisted.rows[0].enabled_at);
    const enableStep = Number(persisted.rows[0].last_used_step);
    assert.ok(Number.isSafeInteger(enableStep));
    const switchOffLogin = await api("POST", "/api/login", null, { username, password });
    assert.equal(switchOffLogin.status, 200, JSON.stringify(switchOffLogin.body));
    assert.notEqual(switchOffLogin.body.authenticatorRequired, true, "an inactive account-wide switch must bypass optional factors");
    assert.ok(switchOffLogin.headers.get("set-cookie"), "the disabled global switch permits password-only login");
    const switchOffCookie = switchOffLogin.headers.get("set-cookie").split(";")[0].split("=").slice(1).join("=");
    await db.query("DELETE FROM login_sessions WHERE token_hash=$1", [hash(switchOffCookie)]);
    await db.query("INSERT INTO account_two_step_settings (username, enabled_at) VALUES ($1, NOW())", [username]);

    await recent();
    const status = await api("GET", "/api/account/authenticator", sessionToken);
    assert.equal(status.status, 200);
    assert.deepEqual(Object.keys(status.body).sort(), ["enabled", "enabledAt", "success"]);
    assert.equal(status.body.success, true);
    assert.equal(status.body.enabled, true);
    assert.ok(status.body.enabledAt);
    assert.equal(JSON.stringify(status.body).includes(secret), false, "status API must not disclose the TOTP secret");
    const overviewEnabled = await api("GET", "/api/account/authenticator/status", sessionToken);
    assert.equal(overviewEnabled.status, 200, JSON.stringify(overviewEnabled.body));
    assert.equal(overviewEnabled.body.enabled, true);
    assert.equal(overviewEnabled.body.enabledAt, status.body.enabledAt);

    // Enable consumes its step. Wait only until a later step appears, polling
    // with a bounded shared wait budget rather than sleeping a fixed 30 seconds.
    let nextTotp = await waitForStepAfter(enableStep, budgetDeadline);
    const testCredentialId = crypto.randomBytes(32).toString("base64url");
    await db.query(
        "INSERT INTO account_passkeys (credential_id, username, public_key, transports, device_type, display_name) VALUES ($1, $2, $3, $4, $5, $6)",
        [testCredentialId, username, crypto.randomBytes(32), ["internal"], "multiDevice", "Integration test passkey"]
    );
    let login = await api("POST", "/api/login", null, { username, password });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    assert.equal(login.body.success, true);
    assert.equal(login.body.authenticatorRequired, true);
    assert.match(login.body.challengeToken, /^[a-f0-9]{64}$/i);
    assert.equal(login.body.passkeyOptions.allowCredentials[0].id, testCredentialId);
    assert.equal(login.headers.get("set-cookie"), null, "password-only MFA login must not issue a session cookie");

    const challengeHash = hash(login.body.challengeToken);
    const existingSessionCount = Number((await db.query(
        "SELECT COUNT(*)::int AS n FROM login_sessions WHERE username = $1", [username]
    )).rows[0].n);
    assert.equal(existingSessionCount, 1, "password-only MFA login must not insert a formal session");
    let challenge = await db.query(
        "SELECT token_hash, username, attempts, selected_method, webauthn_challenge FROM login_totp_challenges WHERE token_hash = $1", [challengeHash]
    );
    assert.equal(challenge.rowCount, 1);
    assert.equal(challenge.rows[0].username, username);
    assert.equal(challenge.rows[0].attempts, 0);
    assert.equal(challenge.rows[0].selected_method, "passkey");
    assert.equal(challenge.rows[0].webauthn_challenge, login.body.passkeyOptions.challenge);

    const verifiedLogin = await api("POST", "/api/login/verify-authenticator", null,
        { challengeToken: login.body.challengeToken, code: nextTotp.code });
    assert.equal(verifiedLogin.status, 200, JSON.stringify(verifiedLogin.body));
    assert.equal(verifiedLogin.body.success, true);
    const cookieHeader = verifiedLogin.headers.get("set-cookie");
    assert.ok(cookieHeader, "valid TOTP must issue the session cookie");
    const cookiePair = cookieHeader.split(";")[0];
    const issuedToken = cookiePair.slice(cookiePair.indexOf("=") + 1);
    assert.ok(issuedToken.length > 0);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM login_sessions WHERE token_hash = $1 AND username = $2",
        [hash(issuedToken), username])).rows[0].n, 1);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM login_totp_challenges WHERE token_hash = $1",
        [challengeHash])).rows[0].n, 0, "successful verification must consume the challenge");
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM login_sessions WHERE username = $1", [username])).rows[0].n, 2);
    persisted = await db.query("SELECT enabled_at, last_used_step FROM account_totp WHERE username = $1", [username]);
    assert.ok(persisted.rows[0].enabled_at, "authenticator row remains active after login");
    const loginStep = Number(persisted.rows[0].last_used_step);
    assert.ok(loginStep > enableStep, "successful MFA login must record a newer TOTP step");

    const replay = await api("POST", "/api/login/verify-authenticator", null,
        { challengeToken: login.body.challengeToken, code: nextTotp.code });
    assert.equal(replay.status, 401, "a consumed challenge must not be replayable");
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM login_sessions WHERE username = $1", [username])).rows[0].n, 2);

    const replayStepLogin = await api("POST", "/api/login", null, { username, password });
    assert.equal(replayStepLogin.status, 200);
    const replayStep = await api("POST", "/api/login/verify-authenticator", null,
        { challengeToken: replayStepLogin.body.challengeToken, code: nextTotp.code });
    assert.equal(replayStep.status, 401, "a TOTP time step must not be replayable through a new challenge");
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM login_sessions WHERE username = $1", [username])).rows[0].n, 2);

    // Pre-issued challenges cannot multiply the account-wide attempt budget.
    const badCode = codeOutsideWindow(secret);
    const preissuedChallenges = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
        const prepared = await api("POST", "/api/login", null, { username, password });
        assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
        assert.equal(prepared.body.authenticatorRequired, true);
        preissuedChallenges.push(prepared.body.challengeToken);
    }
    const blockedChallenge = await api("POST", "/api/login", null, { username, password });
    assert.equal(blockedChallenge.status, 200, "several challenges can already be outstanding before guesses begin");
    preissuedChallenges.push(blockedChallenge.body.challengeToken);

    for (let attempt = 0; attempt < preissuedChallenges.length - 1; attempt += 1) {
        const failedCode = await api("POST", "/api/login/verify-authenticator", null,
            { challengeToken: preissuedChallenges[attempt], code: badCode });
        assert.equal(failedCode.status, 401);
        if (attempt === 0) {
            await db.query(
                "UPDATE login_totp_challenges SET created_at = clock_timestamp() - INTERVAL '16 minutes' WHERE token_hash = $1",
                [hash(preissuedChallenges[attempt])]
            );
        }
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM login_sessions WHERE username = $1", [username])).rows[0].n, 2,
            "failed authenticator attempts must never issue a session");
    }
    const exhaustedChallenge = await api("POST", "/api/login/verify-authenticator", null,
        { challengeToken: preissuedChallenges.at(-1), code: badCode });
    assert.equal(exhaustedChallenge.status, 429, "pre-issued challenges must share one account-wide failure budget");
    const rateLimitedLogin = await api("POST", "/api/login", null, { username, password });
    assert.equal(rateLimitedLogin.status, 429, "failed attempts must be limited across distinct challenges");
    assert.equal(rateLimitedLogin.body.authenticatorRequired, undefined);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM login_sessions WHERE username = $1", [username])).rows[0].n, 2);

    // Disabling the authenticator is permitted once the account-wide switch is off.
    await db.query("UPDATE account_two_step_settings SET enabled_at=NULL WHERE username=$1", [username]);
    // Disable also rejects the last-used step, so wait for a strictly newer one.
    nextTotp = await waitForStepAfter(loginStep, budgetDeadline);
    await recent();
    const disabled = await api("POST", "/api/account/authenticator/disable", sessionToken, { code: nextTotp.code });
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body));
    assert.deepEqual(disabled.body, { success: true, enabled: false });
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM account_totp WHERE username = $1 AND enabled_at IS NOT NULL",
        [username])).rows[0].n, 0, "disable must remove the active authenticator row");
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM login_totp_challenges WHERE username = $1",
        [username])).rows[0].n, 0);

    await recent();
    const disabledStatus = await api("GET", "/api/account/authenticator", sessionToken);
    assert.deepEqual(disabledStatus.body, { success: true, enabled: false, enabledAt: null });
    assert.equal(JSON.stringify(disabledStatus.body).includes(secret), false);

    const ordinaryLogin = await api("POST", "/api/login", null, { username, password });
    assert.equal(ordinaryLogin.status, 200, JSON.stringify(ordinaryLogin.body));
    assert.equal(ordinaryLogin.body.success, true);
    assert.notEqual(ordinaryLogin.body.authenticatorRequired, true);
    const ordinaryCookie = ordinaryLogin.headers.get("set-cookie");
    assert.ok(ordinaryCookie, "password login must issue a session after MFA is disabled");
    const ordinaryToken = ordinaryCookie.split(";")[0].split("=").slice(1).join("=");
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM login_sessions WHERE token_hash = $1 AND username = $2",
        [hash(ordinaryToken), username])).rows[0].n, 1);

    const recoveryUsername = "recovery-code-test-user";
    const recoverySalt = `recovery-code-test-salt-${crypto.randomBytes(8).toString("hex")}`;
    const recoveryPasswordHash = crypto.scryptSync(password, recoverySalt, 64).toString("hex");
    const recoverySession = crypto.randomBytes(32).toString("hex");
    await db.query(
        "INSERT INTO login_users (username, password_salt, password_hash) VALUES ($1, $2, $3)",
        [recoveryUsername, recoverySalt, recoveryPasswordHash]
    );
    await db.query(
        "INSERT INTO login_sessions (token_hash, username, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')",
        [hash(recoverySession), recoveryUsername]
    );
    const recoveryOverviewInitial = await api("GET", "/api/account/recovery-codes/status", recoverySession);
    assert.equal(recoveryOverviewInitial.status, 200, JSON.stringify(recoveryOverviewInitial.body));
    assert.deepEqual(recoveryOverviewInitial.body, {
        success: true, enabled: false, enabledAt: null, totalCount: 0, usedCount: 0, availableCount: 0
    });
    const recoveryPageWithoutRecentVerification = await api("GET", "/api/account/recovery-codes", recoverySession);
    assert.equal(recoveryPageWithoutRecentVerification.status, 403);
    const recoveryGenerateWithoutRecentVerification = await api("POST", "/api/account/recovery-codes/generate", recoverySession, {});
    assert.equal(recoveryGenerateWithoutRecentVerification.status, 403);
    await recent(recoverySession);
    const recoveryInitial = await api("GET", "/api/account/recovery-codes", recoverySession);
    assert.equal(recoveryInitial.status, 200, JSON.stringify(recoveryInitial.body));
    assert.equal(recoveryInitial.body.enabled, false);
    await recent(recoverySession);
    const generatedRecovery = await api("POST", "/api/account/recovery-codes/generate", recoverySession, {});
    assert.equal(generatedRecovery.status, 200, JSON.stringify(generatedRecovery.body));
    assert.equal(generatedRecovery.body.enabled, true);
    assert.equal(generatedRecovery.body.totalCount, 10);
    assert.equal(generatedRecovery.body.usedCount, 0);
    assert.equal(generatedRecovery.body.availableCount, 10);
    assert.equal(generatedRecovery.body.codes.length, 10);
    assert.equal(new Set(generatedRecovery.body.codes).size, 10);
    assert.ok(generatedRecovery.body.codes.every(code => /^[A-Z0-9]{4}(?:-[A-Z0-9]{4}){2}$/.test(code)));
    const storedRecoveryCodes = await db.query(
        "SELECT code_hash, code_ciphertext, code_iv, code_tag, used_at FROM account_recovery_codes WHERE username = $1 ORDER BY created_at, id",
        [recoveryUsername]
    );
    assert.equal(storedRecoveryCodes.rowCount, 10);
    assert.ok(storedRecoveryCodes.rows.every(row => /^[a-f0-9]{64}$/.test(row.code_hash) && row.used_at === null));
    assert.ok(storedRecoveryCodes.rows.every(row => !generatedRecovery.body.codes.includes(row.code_hash)));
    assert.ok(storedRecoveryCodes.rows.every(row => row.code_ciphertext && row.code_iv && row.code_tag));
    assert.ok(storedRecoveryCodes.rows.every(row => !generatedRecovery.body.codes.includes(row.code_ciphertext)));
    await db.query("INSERT INTO account_two_step_settings (username, enabled_at) VALUES ($1, NOW())", [recoveryUsername]);

    await recent(recoverySession);
    const recoveryCodesFirstRead = await api("GET", "/api/account/recovery-codes", recoverySession);
    assert.equal(recoveryCodesFirstRead.status, 200, JSON.stringify(recoveryCodesFirstRead.body));
    assert.equal(recoveryCodesFirstRead.body.codes.length, 10);
    assert.deepEqual(new Set(recoveryCodesFirstRead.body.codes), new Set(generatedRecovery.body.codes));
    assert.deepEqual(recoveryCodesFirstRead.body.usedCodes, Array(10).fill(false));
    await recent(recoverySession);
    const recoveryCodesSecondRead = await api("GET", "/api/account/recovery-codes", recoverySession);
    assert.deepEqual(recoveryCodesSecondRead.body.codes, recoveryCodesFirstRead.body.codes,
        "unused recovery codes should be viewable repeatedly in a stable order");
    assert.deepEqual(recoveryCodesSecondRead.body.usedCodes, recoveryCodesFirstRead.body.usedCodes);

    const recoveryLogin = await api("POST", "/api/login", null, { username: recoveryUsername, password });
    assert.equal(recoveryLogin.status, 200, JSON.stringify(recoveryLogin.body));
    assert.equal(recoveryLogin.body.authenticatorRequired, true);
    assert.equal(recoveryLogin.body.authenticatorAvailable, false);
    assert.equal(recoveryLogin.body.recoveryCodeAvailable, true);
    assert.equal(recoveryLogin.headers.get("set-cookie"), null);
    const recoveryVerified = await api("POST", "/api/login/verify-authenticator", null, {
        challengeToken: recoveryLogin.body.challengeToken,
        code: generatedRecovery.body.codes[0]
    });
    assert.equal(recoveryVerified.status, 200, JSON.stringify(recoveryVerified.body));
    assert.ok(recoveryVerified.headers.get("set-cookie"));
    let recoveryStatus = await api("GET", "/api/account/recovery-codes/status", recoverySession);
    assert.equal(recoveryStatus.body.usedCount, 1);
    assert.equal(recoveryStatus.body.availableCount, 9);
    await recent(recoverySession);
    const recoveryCodesAfterUse = await api("GET", "/api/account/recovery-codes", recoverySession);
    assert.equal(recoveryCodesAfterUse.body.codes.length, 10);
    const firstUsedCodeIndex = recoveryCodesAfterUse.body.codes.indexOf(generatedRecovery.body.codes[0]);
    assert.notEqual(firstUsedCodeIndex, -1, "used recovery codes should remain displayed");
    assert.equal(recoveryCodesAfterUse.body.usedCodes[firstUsedCodeIndex], true,
        "used recovery codes should be marked unavailable");

    const recoveryReplayLogin = await api("POST", "/api/login", null, { username: recoveryUsername, password });
    const recoveryReplay = await api("POST", "/api/login/verify-authenticator", null, {
        challengeToken: recoveryReplayLogin.body.challengeToken,
        code: generatedRecovery.body.codes[0]
    });
    assert.equal(recoveryReplay.status, 401, "a consumed recovery code must not be reusable");
    assert.equal(recoveryReplay.headers.get("set-cookie"), null);
    recoveryStatus = await api("GET", "/api/account/recovery-codes/status", recoverySession);
    assert.equal(recoveryStatus.body.usedCount, 1);
    assert.equal(recoveryStatus.body.availableCount, 9);

    const secondRecoveryLogin = await api("POST", "/api/login", null, { username: recoveryUsername, password });
    const secondRecoveryVerified = await api("POST", "/api/login/verify-authenticator", null, {
        challengeToken: secondRecoveryLogin.body.challengeToken,
        code: generatedRecovery.body.codes[1]
    });
    assert.equal(secondRecoveryVerified.status, 200, JSON.stringify(secondRecoveryVerified.body));
    recoveryStatus = await api("GET", "/api/account/recovery-codes/status", recoverySession);
    assert.equal(recoveryStatus.body.usedCount, 2);
    assert.equal(recoveryStatus.body.availableCount, 8);
    await recent(recoverySession);
    const recoveryCodesAfterSecondUse = await api("GET", "/api/account/recovery-codes", recoverySession);
    assert.equal(recoveryCodesAfterSecondUse.body.codes.length, 10);
    assert.equal(recoveryCodesAfterSecondUse.body.usedCodes.filter(Boolean).length, 2);

    await db.query("UPDATE account_two_step_settings SET enabled_at=NULL WHERE username=$1", [recoveryUsername]);
    await recent(recoverySession);
    const recoveryDisabled = await api("POST", "/api/account/recovery-codes/disable", recoverySession, {});
    assert.equal(recoveryDisabled.status, 200, JSON.stringify(recoveryDisabled.body));
    assert.deepEqual(recoveryDisabled.body, { success: true, enabled: false });
    recoveryStatus = await api("GET", "/api/account/recovery-codes/status", recoverySession);
    assert.equal(recoveryStatus.body.enabled, false);

    const disabledRecoveryLogin = await api("POST", "/api/login", null, { username: recoveryUsername, password });
    assert.equal(disabledRecoveryLogin.status, 200);
    assert.notEqual(disabledRecoveryLogin.body.authenticatorRequired, true, "disabled recovery codes must not require a login challenge");
    assert.ok(disabledRecoveryLogin.headers.get("set-cookie"));

    const disableUsername = "authenticator-disable-limit-user";
    const disableSalt = `authenticator-disable-test-salt-${crypto.randomBytes(8).toString("hex")}`;
    const disablePasswordHash = crypto.scryptSync(password, disableSalt, 64).toString("hex");
    const disableSession = crypto.randomBytes(32).toString("hex");
    await db.query(
        "INSERT INTO login_users (username, password_salt, password_hash) VALUES ($1, $2, $3)",
        [disableUsername, disableSalt, disablePasswordHash]
    );
    await db.query(
        "INSERT INTO login_sessions (token_hash, username, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 day')",
        [hash(disableSession), disableUsername]
    );
    await recent(disableSession);
    const disableSetup = await api("POST", "/api/account/authenticator/setup", disableSession, {});
    assert.equal(disableSetup.status, 200, JSON.stringify(disableSetup.body));
    const disableSecret = disableSetup.body.secret;
    await recent(disableSession);
    const disableEnabled = await api("POST", "/api/account/authenticator/enable", disableSession,
        { code: generateTotpCode(disableSecret, Date.now()) });
    assert.equal(disableEnabled.status, 200, JSON.stringify(disableEnabled.body));
    await db.query("INSERT INTO account_two_step_settings (username, enabled_at) VALUES ($1, NOW())", [disableUsername]);

    const expiringLogin = await api("POST", "/api/login", null, { username: disableUsername, password });
    assert.equal(expiringLogin.status, 200);
    assert.equal(expiringLogin.body.authenticatorRequired, true);
    await db.query(
        "UPDATE login_totp_challenges SET expires_at = clock_timestamp() - INTERVAL '1 second' WHERE token_hash = $1",
        [hash(expiringLogin.body.challengeToken)]
    );
    const expiredChallenge = await api("POST", "/api/login/verify-authenticator", null, {
        challengeToken: expiringLogin.body.challengeToken,
        code: generateTotpCode(disableSecret, Date.now())
    });
    assert.equal(expiredChallenge.status, 401);
    assert.equal(expiredChallenge.body.restartLogin, true, "expired challenges must tell the client to restart login");
    assert.equal(expiredChallenge.headers.get("set-cookie"), null);

    const badDisableCode = codeOutsideWindow(disableSecret);
    for (let attempt = 0; attempt < 5; attempt += 1) {
        await recent(disableSession);
        const failedDisable = await api("POST", "/api/account/authenticator/disable", disableSession,
            { code: badDisableCode });
        assert.equal(failedDisable.status, attempt === 4 ? 429 : 400);
        if (attempt === 4) assert.ok(Number(failedDisable.headers.get("retry-after")) > 0);
    }
    await recent(disableSession);
    const lockedValidCode = await api("POST", "/api/account/authenticator/disable", disableSession,
        { code: generateTotpCode(disableSecret, Date.now()) });
    assert.equal(lockedValidCode.status, 429, "failed disable guesses must be throttled across requests");
    assert.equal((await db.query(
        "SELECT COUNT(*)::int AS n FROM account_totp WHERE username = $1 AND enabled_at IS NOT NULL",
        [disableUsername]
    )).rows[0].n, 1, "rate-limited disable attempts must not remove the authenticator");
});
