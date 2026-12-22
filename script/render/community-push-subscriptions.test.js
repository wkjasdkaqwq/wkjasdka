const test = require("node:test");
const assert = require("node:assert/strict");
const {
    COMMUNITY_PUSH_SUBSCRIPTIONS_PATH,
    COMMUNITY_PUSH_PUBLIC_KEY_PATH,
    COMMUNITY_PUSH_DIAGNOSTICS_PATH,
    COMMUNITY_PUSH_DIAGNOSTICS_END,
    parsePushSubscription,
    registerCommunityPushSubscriptionRoutes
} = require("./community-push-subscriptions");

const USERNAME = "alice";
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/opaque-token";
const SUBSCRIPTION = {
    endpoint: ENDPOINT,
    expirationTime: null,
    keys: { p256dh: "A".repeat(87), auth: "B".repeat(24) }
};
const VAPID_PUBLIC_KEY = "C".repeat(87);
const INSPECTION_DETAILS = {
    android_worker_inspect: [
        "WorkerActiveSameScope", "WorkerActiveOtherScope", "WorkerInactiveSameScope", "WorkerInactiveOtherScope",
        "WorkerMissing", "WorkerUnexpectedScript", "WorkerInspectFailed"
    ],
    android_key_inspect: ["KeyValid", "KeyBadFormat", "KeyImportFailed", "KeyImportUnsupported", "KeyUnavailable"]
};
const ANDROID_CHROME = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36";
const WINDOWS_CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/156.0.0.0";

function createHarness({ publicKey = VAPID_PUBLIC_KEY, pushConfigured = true, queryResult = { rowCount: 1, rows: [] }, queryError = null, now = COMMUNITY_PUSH_DIAGNOSTICS_END - 60000 } = {}) {
    const routes = new Map();
    const statements = [];
    const diagnostics = [];
    let initializationCount = 0;
    const guard = (_req, _res, next) => next();
    const app = {};
    for (const method of ["get", "post", "delete"]) {
        app[method] = (routePath, ...handlers) => routes.set(`${method.toUpperCase()} ${routePath}`, handlers);
    }
    const pool = {
        async query(sql, params) {
            statements.push({ sql, params });
            if (queryError) throw queryError;
            return queryResult;
        }
    };
    registerCommunityPushSubscriptionRoutes(app, {
        pool,
        ensureDatabaseInitialized: async () => { initializationCount += 1; },
        requireRegisteredCommunitySession: guard,
        vapidPublicKey: publicKey,
        pushConfigured,
        diagnosticsNow: () => now,
        diagnosticsLog: message => diagnostics.push(message)
    });

    async function call(method, path, { username = USERNAME, body, userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/156.0.0.0" } = {}) {
        const handlers = routes.get(`${method} ${path}`);
        assert.ok(handlers, `expected route ${method} ${path}`);
        const req = { body, headers: { "user-agent": userAgent }, communitySession: username ? { username } : null };
        const res = {
            statusCode: 200,
            headers: {},
            set(name, value) { this.headers[name] = value; return this; },
            status(value) { this.statusCode = value; return this; },
            json(value) { this.body = value; return this; }
        };
        await handlers.at(-1)(req, res);
        return res;
    }

    return {
        call, routes, guard, statements, diagnostics,
        setNow(value) { now = value; },
        get initializationCount() { return initializationCount; }
    };
}

test("temporary diagnostics accept safe Windows and Android Chrome stages, behind the session guard", async () => {
    const harness = createHarness();
    assert.equal(harness.routes.get(`POST ${COMMUNITY_PUSH_DIAGNOSTICS_PATH}`)[0], harness.guard);
    const body = { stage: "push_manager_subscribe", outcome: "failed", detail: "AbortError" };
    const unauthenticated = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { username: null, body });
    assert.equal(unauthenticated.statusCode, 401);
    const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["Cache-Control"], "no-store");
    assert.deepEqual(harness.diagnostics, ["Community push diagnostic: push_manager_subscribe failed AbortError"]);
    assert.doesNotMatch(harness.diagnostics[0], /alice|fcm|opaque-token|Windows/);
    const androidResponse = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, {
        body, userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36"
    });
    assert.equal(androidResponse.statusCode, 200);
    assert.equal(harness.diagnostics.length, 2);
    assert.doesNotMatch(harness.diagnostics[1], /Android|Pixel|Chrome/);
    assert.equal(harness.statements.length, 0);
});

test("inspection stages accept only their fixed success details and log only those values", async () => {
    for (const userAgent of [ANDROID_CHROME, WINDOWS_CHROME]) {
        const harness = createHarness();
        const expected = [];
        for (const [stage, details] of Object.entries(INSPECTION_DETAILS)) {
            for (const detail of details) {
                const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, {
                    body: { stage, outcome: "succeeded", detail }, userAgent
                });
                assert.equal(response.statusCode, 200, `${stage}: ${detail}`);
                assert.equal(response.headers["Cache-Control"], "no-store");
                assert.deepEqual(response.body, { success: true });
                expected.push(`Community push diagnostic: ${stage} succeeded ${detail}`);
            }
        }
        assert.deepEqual(harness.diagnostics, expected);
        assert.doesNotMatch(harness.diagnostics.join(" "), /alice|fcm|opaque-token|Pixel|Chrome|Windows|Android/);
        assert.equal(harness.statements.length, 0);
        assert.equal(harness.initializationCount, 0);
    }
});

test("inspection stages reject wrong outcomes, other stages' details and unsafe or missing details", async () => {
    const harness = createHarness();
    const invalidBodies = [];
    for (const [stage, details] of Object.entries(INSPECTION_DETAILS)) {
        const otherStage = stage === "android_worker_inspect" ? "android_key_inspect" : "android_worker_inspect";
        for (const detail of details) {
            for (const outcome of ["started", "waiting", "failed", "unknown", ""]) {
                invalidBodies.push({ stage, outcome, detail });
            }
        }
        for (const detail of INSPECTION_DETAILS[otherStage]) {
            invalidBodies.push({ stage, outcome: "succeeded", detail });
        }
        for (const detail of ["", "Waiting", "Error", "AbortError", "HTTP_500", "AbortOther", "arbitrary",
            ENDPOINT, VAPID_PUBLIC_KEY, SUBSCRIPTION.keys.auth, "Error: secret browser failure",
            `${details[0]}\nprivate-token`, `${details[0]}\r\n`, null, 1, {}]) {
            invalidBodies.push({ stage, outcome: "succeeded", detail });
        }
        invalidBodies.push({ stage, outcome: "succeeded" });
        for (const [field, value] of Object.entries({
            endpoint: ENDPOINT, key: VAPID_PUBLIC_KEY, keys: SUBSCRIPTION.keys,
            error: "secret browser failure", message: "private-token", extra: "anything"
        })) {
            invalidBodies.push({ stage, outcome: "succeeded", detail: details[0], [field]: value });
        }
    }
    for (const detail of Object.values(INSPECTION_DETAILS).flat()) {
        invalidBodies.push({ stage: "setup", outcome: "succeeded", detail });
        invalidBodies.push({ stage: "push_manager_subscribe", outcome: "failed", detail });
    }
    for (const body of invalidBodies) {
        const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body, userAgent: ANDROID_CHROME });
        assert.equal(response.statusCode, 400, JSON.stringify(body));
        assert.deepEqual(response.body, { success: false, message: "Invalid diagnostic." });
    }
    assert.deepEqual(harness.diagnostics, []);
    assert.equal(harness.statements.length, 0);
});

test("inspection diagnostics retain the session, browser, platform and deadline restrictions", async () => {
    for (const [stage, details] of Object.entries(INSPECTION_DETAILS)) {
        const body = { stage, outcome: "succeeded", detail: details[0] };
        const harness = createHarness({ now: COMMUNITY_PUSH_DIAGNOSTICS_END - 1 });
        assert.equal(harness.routes.get(`POST ${COMMUNITY_PUSH_DIAGNOSTICS_PATH}`)[0], harness.guard);
        const unauthenticated = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { username: null, body });
        assert.equal(unauthenticated.statusCode, 401);
        for (const userAgent of [
            "Mozilla/5.0 (Macintosh) Chrome/156.0",
            "Mozilla/5.0 (Linux; Android 15) Firefox/131.0",
            "Mozilla/5.0 (Linux; Android 15) Chrome/131.0 SamsungBrowser/28.0",
            "Mozilla/5.0 (Windows NT 10.0) Chrome/156.0 Edg/156.0"
        ]) {
            const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body, userAgent });
            assert.equal(response.statusCode, 200);
        }
        assert.deepEqual(harness.diagnostics, []);
        await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body, userAgent: ANDROID_CHROME });
        assert.deepEqual(harness.diagnostics, [`Community push diagnostic: ${stage} succeeded ${details[0]}`]);
        harness.setNow(COMMUNITY_PUSH_DIAGNOSTICS_END);
        const expired = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body, userAgent: ANDROID_CHROME });
        assert.equal(expired.statusCode, 200);
        assert.equal(harness.diagnostics.length, 1);
        const expiredUnauthenticated = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { username: null, body });
        assert.equal(expiredUnauthenticated.statusCode, 401);
        assert.equal(harness.diagnostics.length, 1);
    }
});

test("inspection stages share the existing per-account rate limit with other diagnostics", async () => {
    const start = COMMUNITY_PUSH_DIAGNOSTICS_END - 120000;
    const harness = createHarness({ now: start });
    const bodies = [
        { stage: "setup", outcome: "started" },
        { stage: "android_worker_inspect", outcome: "succeeded", detail: "WorkerMissing" },
        { stage: "android_key_inspect", outcome: "succeeded", detail: "KeyValid" }
    ];
    for (let index = 0; index < 20; index += 1) {
        const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body: bodies[index % bodies.length] });
        assert.equal(response.statusCode, 200);
    }
    for (const body of bodies) {
        const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body });
        assert.equal(response.statusCode, 200);
    }
    assert.equal(harness.diagnostics.length, 20);
    await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { username: "other", body: bodies[1] });
    assert.equal(harness.diagnostics.length, 21);
    harness.setNow(start + 60000);
    await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body: bodies[2] });
    assert.equal(harness.diagnostics.length, 22);
    assert.equal(harness.diagnostics.at(-1), "Community push diagnostic: android_key_inspect succeeded KeyValid");
});

test("all existing diagnostic stages retain their outcomes and common detail whitelist", async () => {
    const stages = [
        "setup", "permission", "vapid_fetch", "vapid_response", "vapid_key_validation",
        "service_worker_register", "service_worker_ready", "service_worker_get_registration", "push_subscription_lookup",
        "push_subscription_replace", "push_manager_subscribe", "subscription_save", "subscription_check", "subscription_setup",
        "existing_registration_lookup", "existing_subscription_lookup"
    ];
    const details = [
        undefined, "", "Waiting", "Error", "AbortError", "NotAllowedError", "NotSupportedError", "SecurityError",
        "TypeError", "RangeError", "ReferenceError", "URIError", "EvalError", "InvalidStateError", "NetworkError",
        "TimeoutError", "NotFoundError", "NotReadableError", "ConstraintError", "DataCloneError", "EncodingError",
        "InvalidAccessError", "OperationError", "DataError", "UnknownError", "SyntaxError", "QuotaExceededError",
        "HTTP_100", "HTTP_199", "HTTP_200", "HTTP_299", "HTTP_300", "HTTP_399", "HTTP_400", "HTTP_499", "HTTP_500", "HTTP_599"
    ];
    const harness = createHarness();
    const expected = [];
    for (const stage of stages) {
        for (const outcome of ["started", "waiting", "failed", "succeeded"]) {
            for (const [index, detail] of details.entries()) {
                const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, {
                    username: `${stage}-${outcome}-${Math.floor(index / 20)}`,
                    body: { stage, outcome, ...(detail === undefined ? {} : { detail }) }
                });
                assert.equal(response.statusCode, 200, `${stage} ${outcome} ${detail}`);
                expected.push(`Community push diagnostic: ${stage} ${outcome}${detail ? ` ${detail}` : ""}`);
            }
        }
    }
    assert.deepEqual(harness.diagnostics, expected);
});

test("diagnostics accept UI-safe subscription check and setup stages without extra data", async () => {
    const harness = createHarness();
    for (const stage of ["subscription_check", "subscription_setup"]) {
        for (const [outcome, detail] of [["waiting", "Waiting"], ["failed", "Error"]]) {
            const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, {
                body: { stage, outcome, detail }
            });
            assert.equal(response.statusCode, 200);
        }
    }
    assert.deepEqual(harness.diagnostics, [
        "Community push diagnostic: subscription_check waiting Waiting",
        "Community push diagnostic: subscription_check failed Error",
        "Community push diagnostic: subscription_setup waiting Waiting",
        "Community push diagnostic: subscription_setup failed Error"
    ]);
    assert.equal(harness.statements.length, 0);
});

test("diagnostics reject unrecognised fields, stages, outcomes and unsafe details", async () => {
    const harness = createHarness();
    for (const body of [
        { stage: "setup", outcome: "started", endpoint: ENDPOINT },
        { stage: ENDPOINT, outcome: "failed" },
        { stage: "setup", outcome: "username" },
        { stage: "setup", outcome: "failed", detail: ENDPOINT },
        { stage: "setup", outcome: "failed", detail: "SecretError" }
    ]) {
        const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body });
        assert.equal(response.statusCode, 400);
    }
    assert.deepEqual(harness.diagnostics, []);
});

test("diagnostic details accept only known names or HTTP statuses from 100 through 599", async () => {
    const harness = createHarness();
    for (const detail of ["", "Waiting", "Error", "NetworkError", "HTTP_100", "HTTP_599"]) {
        const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, {
            body: { stage: "setup", outcome: "failed", detail }
        });
        assert.equal(response.statusCode, 200);
    }
    const acceptedCount = harness.diagnostics.length;
    for (const detail of ["HTTP_099", "HTTP_600", "HTTP_500\n", "HTTP_500\r\n", "HTTP_500\u2028", "HTTP_500\u2029", "error", null, 500, {}]) {
        const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, {
            body: { stage: "setup", outcome: "failed", detail }
        });
        assert.equal(response.statusCode, 400);
    }
    assert.equal(harness.diagnostics.length, acceptedCount);
});

test("only predefined subscribe failure categories are accepted without raw browser details", async () => {
    const harness = createHarness();
    for (const detail of ["AbortNoActiveWorker", "AbortNoServiceWorker", "AbortPushServiceUnavailable", "AbortRegistrationLimit",
        "AbortPushServiceError", "AbortNetworkFailure", "AbortStorageError", "AbortStorageCorrupt",
        "AbortPublicKeyUnavailable", "AbortRendererShutdown", "AbortNoServerKey", "AbortUnsupportedSender",
        "AbortWorkerContextUnavailable", "AbortOther"]) {
        const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, {
            body: { stage: "push_manager_subscribe", outcome: "failed", detail }
        });
        assert.equal(response.statusCode, 200, detail);
    }
    for (const body of [
        { stage: "setup", outcome: "failed", detail: "AbortNetworkFailure" },
        { stage: "push_manager_subscribe", outcome: "started", detail: "AbortNetworkFailure" },
        { stage: "push_manager_subscribe", outcome: "failed", detail: "AbortNetworkFailure\nprivate-token" },
        { stage: "push_manager_subscribe", outcome: "failed", detail: "Registration failed - push service error" }
    ]) {
        const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body });
        assert.equal(response.statusCode, 400);
    }
    assert.equal(harness.diagnostics.length, 14);
    assert.doesNotMatch(harness.diagnostics.join(" "), /private-token|Registration failed/);
});

test("diagnostics exclude identifiable non-Chrome browsers on supported platforms", async () => {
    const harness = createHarness();
    const body = { stage: "setup", outcome: "started" };
    for (const browser of ["Edg/", "Edge/", "Edg", "OPR/", "Opera/", "Vivaldi/", "YaBrowser/", "QQBrowser/"]) {
        const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, {
            body, userAgent: `Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0 ${browser}131.0`
        });
        assert.equal(response.statusCode, 200);
    }
    assert.deepEqual(harness.diagnostics, []);
    await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, {
        body, userAgent: "Mozilla/5.0 (Windows NT 10.0) NotChrome/131.0.0.0"
    });
    assert.deepEqual(harness.diagnostics, []);
    await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, {
        body, userAgent: "Mozilla/5.0 (Windows NT 10.0) Chromium/131.0.0.0"
    });
    assert.equal(harness.diagnostics.length, 1);
    for (const userAgent of [
        "Mozilla/5.0 (Linux; Android 15) Chrome/131.0.0.0 Edg/131.0.0.0",
        "Mozilla/5.0 (Linux; Android 15) Chrome/131.0.0.0 SamsungBrowser/28.0",
        "Mozilla/5.0 (Linux; Android 15) Firefox/131.0"
    ]) {
        await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body, userAgent });
    }
    assert.equal(harness.diagnostics.length, 1);
});

test("temporary diagnostics exclude other browsers, stop at the deadline, and enforce a per-account limit", async () => {
    const body = { stage: "setup", outcome: "started" };
    const harness = createHarness();
    await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body, userAgent: "Mozilla/5.0 (Macintosh) Chrome/156.0" });
    await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body, userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/156.0 Edg/156.0" });
    assert.deepEqual(harness.diagnostics, []);
    for (let index = 0; index < 25; index += 1) await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body });
    assert.equal(harness.diagnostics.length, 20);
    const expired = createHarness({ now: COMMUNITY_PUSH_DIAGNOSTICS_END });
    await expired.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { body });
    assert.deepEqual(expired.diagnostics, []);
});

test("a full rate-limit table does not evict active accounts or allow their limits to be bypassed", async () => {
    const start = COMMUNITY_PUSH_DIAGNOSTICS_END - 120000;
    const harness = createHarness({ now: start });
    const body = { stage: "setup", outcome: "started" };
    for (let index = 0; index < 20; index += 1) {
        await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { username: "first", body });
    }
    for (let index = 1; index < 1000; index += 1) {
        await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { username: `other-${index}`, body });
    }
    const atCapacity = harness.diagnostics.length;
    for (const username of ["overflow", "first"]) {
        const response = await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { username, body });
        assert.equal(response.statusCode, 200);
    }
    assert.equal(harness.diagnostics.length, atCapacity);

    harness.setNow(start + 60000);
    await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { username: "overflow", body });
    await harness.call("POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { username: "first", body });
    assert.equal(harness.diagnostics.length, atCapacity + 2);
});

test("push subscription parsing accepts approved browser endpoints and valid base64url keys only", () => {
    assert.deepEqual(parsePushSubscription(SUBSCRIPTION), {
        endpoint: ENDPOINT,
        p256dh: SUBSCRIPTION.keys.p256dh,
        auth: SUBSCRIPTION.keys.auth
    });
    assert.equal(parsePushSubscription({ ...SUBSCRIPTION, endpoint: "http://fcm.googleapis.com/send" }), null);
    assert.equal(parsePushSubscription({ ...SUBSCRIPTION, endpoint: "https://push.example.test/send" }), null);
    assert.equal(parsePushSubscription({ ...SUBSCRIPTION, endpoint: "https://fcm.googleapis.com.attacker.test/send" }), null);
    assert.equal(parsePushSubscription({ ...SUBSCRIPTION, keys: { ...SUBSCRIPTION.keys, auth: "not valid!" } }), null);
    assert.equal(parsePushSubscription(null), null);
});

test("the configured VAPID public key is returned only behind the registered Community session guard", async () => {
    const harness = createHarness();
    const handlers = harness.routes.get(`GET ${COMMUNITY_PUSH_PUBLIC_KEY_PATH}`);
    assert.equal(handlers[0], harness.guard);

    const response = await harness.call("GET", COMMUNITY_PUSH_PUBLIC_KEY_PATH);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { success: true, publicKey: VAPID_PUBLIC_KEY });
    assert.equal(response.headers["Cache-Control"], "no-store");
    assert.equal(harness.initializationCount, 0);
});

test("the public-key route reports missing or malformed VAPID configuration without leaking a key", async () => {
    for (const publicKey of [null, "not-a-vapid-key"]) {
        const harness = createHarness({ publicKey });
        const response = await harness.call("GET", COMMUNITY_PUSH_PUBLIC_KEY_PATH);
        assert.equal(response.statusCode, 503);
        assert.equal(response.body.success, false);
        assert.equal(response.body.publicKey, undefined);
    }
});

test("the public key and subscription writes stay disabled unless the complete sender is configured", async () => {
    const harness = createHarness({ pushConfigured: false });
    const publicKey = await harness.call("GET", COMMUNITY_PUSH_PUBLIC_KEY_PATH);
    assert.equal(publicKey.statusCode, 503);
    const save = await harness.call("POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { body: SUBSCRIPTION });
    assert.equal(save.statusCode, 503);
    assert.equal(harness.initializationCount, 0);
    assert.equal(harness.statements.length, 0);
});

test("a valid subscription is saved idempotently for the signed-in Community account", async () => {
    const harness = createHarness();
    const handlers = harness.routes.get(`POST ${COMMUNITY_PUSH_SUBSCRIPTIONS_PATH}`);
    assert.equal(handlers[0], harness.guard);

    const response = await harness.call("POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { body: SUBSCRIPTION });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { success: true });
    assert.equal(response.headers["Cache-Control"], "no-store");
    assert.equal(harness.initializationCount, 1);
    assert.match(harness.statements[0].sql, /INSERT INTO community_push_subscriptions/);
    assert.match(harness.statements[0].sql, /ON CONFLICT \(endpoint\)/);
    assert.deepEqual(harness.statements[0].params, [
        ENDPOINT, USERNAME, SUBSCRIPTION.keys.p256dh, SUBSCRIPTION.keys.auth
    ]);
});

test("subscription writes reject unauthenticated users and invalid payloads before database access", async () => {
    const harness = createHarness();
    const unauthenticated = await harness.call("POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, {
        username: null, body: SUBSCRIPTION
    });
    assert.equal(unauthenticated.statusCode, 401);

    const invalid = await harness.call("POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, {
        body: { ...SUBSCRIPTION, endpoint: "javascript:alert(1)" }
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(harness.statements.length, 0);
    assert.equal(harness.initializationCount, 0);
});

test("subscription deletion is scoped to the signed-in account and endpoint", async () => {
    const harness = createHarness();
    const response = await harness.call("DELETE", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, {
        body: { endpoint: ENDPOINT }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(harness.statements[0].params, [USERNAME, ENDPOINT]);
    assert.match(harness.statements[0].sql, /WHERE username = \$1 AND endpoint = \$2/);

    const invalid = await harness.call("DELETE", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, {
        body: { endpoint: "http://fcm.googleapis.com/send" }
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(harness.statements.length, 1);
});

test("database errors return a generic push-subscription error", async () => {
    const harness = createHarness({ queryError: new Error("database detail") });
    const response = await harness.call("POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { body: SUBSCRIPTION });
    assert.equal(response.statusCode, 503);
    assert.equal(response.body.success, false);
    assert.doesNotMatch(response.body.message, /database detail/);
});

test("subscription write and delete failures never log the raw database error", async () => {
    const harness = createHarness({ queryError: new Error("SENSITIVE_ERROR_MARKER") });
    const originalError = console.error;
    const messages = [];
    console.error = (...args) => messages.push(args);
    try {
        const save = await harness.call("POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { body: SUBSCRIPTION });
        const remove = await harness.call("DELETE", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { body: { endpoint: ENDPOINT } });
        assert.equal(save.statusCode, 503);
        assert.equal(remove.statusCode, 503);
        assert.deepEqual(messages, [
            ["Community push subscription could not be saved."],
            ["Community push subscription could not be removed."]
        ]);
    } finally {
        console.error = originalError;
    }
});
