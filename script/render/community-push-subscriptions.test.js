const test = require("node:test");
const assert = require("node:assert/strict");
const {
    COMMUNITY_PUSH_SUBSCRIPTIONS_PATH,
    COMMUNITY_PUSH_PUBLIC_KEY_PATH,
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

function createHarness({ publicKey = VAPID_PUBLIC_KEY, pushConfigured = true, queryResult = { rowCount: 1, rows: [] }, queryError = null } = {}) {
    const routes = new Map();
    const statements = [];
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
        pushConfigured
    });

    async function call(method, path, { username = USERNAME, body } = {}) {
        const handlers = routes.get(`${method} ${path}`);
        assert.ok(handlers, `expected route ${method} ${path}`);
        const req = { body, communitySession: username ? { username } : null };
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
        call, routes, guard, statements,
        get initializationCount() { return initializationCount; }
    };
}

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
