const test = require("node:test");
const assert = require("node:assert/strict");
const webPushLibrary = require("web-push");
const {
    COMMUNITY_PUSH_SUBSCRIPTION_LIMIT,
    COMMUNITY_PUSH_TTL_SECONDS,
    createCommunityPushDelivery,
    isValidVapidSubject,
    normalizePushPayload,
    vapidKeyPairMatches
} = require("./community-push-delivery");

const VAPID_KEYS = webPushLibrary.generateVAPIDKeys();
const OTHER_VAPID_KEYS = webPushLibrary.generateVAPIDKeys();
const PUBLIC_KEY = VAPID_KEYS.publicKey;
const PRIVATE_KEY = VAPID_KEYS.privateKey;
const SUBJECT = "https://liuyanlin.wkjasdka.net/";

function createHarness({ subscriptions = [], statuses = {}, queryError = null, config = {} } = {}) {
    const queries = [];
    const sends = [];
    const vapidConfigurations = [];
    const warnings = [];
    const pool = {
        async query(sql, params = []) {
            queries.push({ sql, params });
            if (queryError) throw queryError;
            if (sql.includes("SELECT endpoint, p256dh, auth")) return { rows: subscriptions };
            if (sql.includes("DELETE FROM community_push_subscriptions")) return { rowCount: 1, rows: [] };
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    };
    const webPush = {
        setVapidDetails(...args) { vapidConfigurations.push(args); },
        async sendNotification(subscription, payload, options) {
            sends.push({ subscription, payload, options });
            const statusCode = statuses[subscription.endpoint];
            if (statusCode) throw Object.assign(new Error("push provider response"), { statusCode });
            return { statusCode: 201 };
        }
    };
    const delivery = createCommunityPushDelivery({
        pool,
        webPush,
        publicKey: config.publicKey === undefined ? PUBLIC_KEY : config.publicKey,
        privateKey: config.privateKey === undefined ? PRIVATE_KEY : config.privateKey,
        subject: config.subject === undefined ? SUBJECT : config.subject,
        logger: { warn(...args) { warnings.push(args); } }
    });
    return { delivery, queries, sends, vapidConfigurations, warnings };
}

test("VAPID subject accepts only externally valid HTTPS or mailto URIs", () => {
    assert.equal(vapidKeyPairMatches(PUBLIC_KEY, PRIVATE_KEY), true);
    assert.equal(vapidKeyPairMatches(PUBLIC_KEY, OTHER_VAPID_KEYS.privateKey), false);
    assert.equal(isValidVapidSubject(SUBJECT), true);
    assert.equal(isValidVapidSubject("mailto:push@example.test"), true);
    assert.equal(isValidVapidSubject("http://localhost"), false);
    assert.equal(isValidVapidSubject("mailto:push"), false);
    assert.equal(isValidVapidSubject("not-a-uri"), false);
    assert.equal(COMMUNITY_PUSH_SUBSCRIPTION_LIMIT, 50);
});

test("notification payloads are bounded and restricted to the Community notification URL", () => {
    assert.equal(normalizePushPayload({}).title, "Liuyanlin Community");
    assert.deepEqual(normalizePushPayload({
        title: "  Request  ",
        body: "A\u0000 message",
        tag: "friend-request-1",
        url: "https://attacker.example/"
    }), {
        title: "Request",
        body: "A message",
        tag: "friend-request-1",
        url: "/community?tab=notification"
    });
    assert.equal(normalizePushPayload({ body: "x".repeat(600) }).body.length, 500);
});

test("optional iOS titles are sanitized, bounded, and omitted when invalid or empty", () => {
    const oldPayload = {
        title: "Liuyanlin Community",
        body: "You have a new Community notification.",
        tag: "community-notification",
        url: "/community?tab=notification"
    };
    for (const payload of [undefined, null, {}, { iosTitle: undefined }, { iosTitle: null },
        { iosTitle: 42 }, { iosTitle: false }, { iosTitle: {} }, { iosTitle: [] },
        { iosTitle: " \t\u0000\u007f\n " }]) {
        assert.deepEqual(normalizePushPayload(payload), oldPayload);
    }
    assert.deepEqual(normalizePushPayload({ iosTitle: "  Friend\u0000 \t request\u007f " }), {
        ...oldPayload, iosTitle: "Friend request"
    });
    assert.equal(normalizePushPayload({ iosTitle: "x".repeat(119) }).iosTitle.length, 119);
    assert.equal(normalizePushPayload({ iosTitle: "x".repeat(120) }).iosTitle.length, 120);
    assert.equal(normalizePushPayload({ iosTitle: "x".repeat(121) }).iosTitle, "x".repeat(120));
    assert.equal(normalizePushPayload({ iosTitle: "x".repeat(119) + "😀" }).iosTitle, "x".repeat(119));
    assert.equal(normalizePushPayload({ iosTitle: "x".repeat(118) + "😀" }).iosTitle, "x".repeat(118) + "😀");
});

test("configured delivery sends encrypted notifications only to the target user's saved subscriptions", async () => {
    const subscriptions = [
        { endpoint: "https://fcm.googleapis.com/send/one", p256dh: "p256dh-1", auth: "auth-1" },
        { endpoint: "https://web.push.apple.com/send/two", p256dh: "p256dh-2", auth: "auth-2" }
    ];
    const harness = createHarness({ subscriptions });
    assert.equal(harness.delivery.isConfigured, true);
    assert.deepEqual(harness.vapidConfigurations, [[SUBJECT, PUBLIC_KEY, PRIVATE_KEY]]);

    const result = await harness.delivery.sendToUser("bob", {
        title: "Liuyanlin Community",
        body: "Alice sent you a friend request.",
        iosTitle: "  Friend\nrequest  ",
        tag: "friend-request-1",
        url: "/community?tab=notification"
    });
    assert.deepEqual(result, { sent: 2, failed: 0, expired: 0, disabled: false });
    assert.deepEqual(harness.queries[0].params, ["bob"]);
    assert.match(harness.queries[0].sql, /WHERE username = \$1/);
    assert.match(harness.queries[0].sql, /LIMIT 50/);
    assert.equal(harness.sends.length, 2);
    assert.deepEqual(harness.sends.map(send => send.subscription.endpoint), subscriptions.map(item => item.endpoint));
    for (const send of harness.sends) {
        assert.deepEqual(JSON.parse(send.payload), {
            title: "Liuyanlin Community",
            body: "Alice sent you a friend request.",
            iosTitle: "Friend request",
            tag: "friend-request-1",
            url: "/community?tab=notification"
        });
    }
    assert.deepEqual(harness.sends[0].options, {
        TTL: COMMUNITY_PUSH_TTL_SECONDS,
        urgency: "high",
        timeout: 5000
    });
});

test("delivery without an iOS title preserves the legacy payload shape", async () => {
    const harness = createHarness({ subscriptions: [
        { endpoint: "https://fcm.googleapis.com/send/legacy", p256dh: "p1", auth: "a1" }
    ] });
    assert.deepEqual(await harness.delivery.sendToUser("bob", { body: "New activity" }), {
        sent: 1, failed: 0, expired: 0, disabled: false
    });
    assert.deepEqual(JSON.parse(harness.sends[0].payload), {
        title: "Liuyanlin Community",
        body: "New activity",
        tag: "community-notification",
        url: "/community?tab=notification"
    });
});

test("404 and 410 endpoints are deleted without stopping delivery to other devices", async () => {
    const subscriptions = [
        { endpoint: "https://fcm.googleapis.com/send/expired", p256dh: "p1", auth: "a1" },
        { endpoint: "https://fcm.googleapis.com/send/gone", p256dh: "p2", auth: "a2" },
        { endpoint: "https://fcm.googleapis.com/send/live", p256dh: "p3", auth: "a3" }
    ];
    const harness = createHarness({
        subscriptions,
        statuses: {
            "https://fcm.googleapis.com/send/expired": 404,
            "https://fcm.googleapis.com/send/gone": 410
        }
    });
    const result = await harness.delivery.sendToUser("bob", { body: "New activity" });
    assert.deepEqual(result, { sent: 1, failed: 2, expired: 2, disabled: false });
    const deletions = harness.queries.filter(item => item.sql.includes("DELETE FROM community_push_subscriptions"));
    assert.deepEqual(deletions.map(item => item.params), [
        ["bob", "https://fcm.googleapis.com/send/expired"],
        ["bob", "https://fcm.googleapis.com/send/gone"]
    ]);
});

test("untrusted endpoints already in the database are never contacted and are removed", async () => {
    const harness = createHarness({ subscriptions: [
        { endpoint: "https://127.0.0.1/internal", p256dh: "p1", auth: "a1" },
        { endpoint: "https://fcm.googleapis.com/send/live", p256dh: "p2", auth: "a2" }
    ] });
    const result = await harness.delivery.sendToUser("bob", { body: "New activity" });
    assert.deepEqual(result, { sent: 1, failed: 1, expired: 0, disabled: false });
    assert.equal(harness.sends.length, 1);
    assert.equal(harness.sends[0].subscription.endpoint, "https://fcm.googleapis.com/send/live");
    assert.deepEqual(harness.queries[1].params, ["bob", "https://127.0.0.1/internal"]);
});

test("incomplete or invalid VAPID settings disable delivery without querying subscriptions", async () => {
    for (const config of [
        { privateKey: null },
        { publicKey: "invalid" },
        { privateKey: OTHER_VAPID_KEYS.privateKey },
        { subject: "http://localhost" }
    ]) {
        const harness = createHarness({ config });
        assert.equal(harness.delivery.isConfigured, false);
        assert.deepEqual(await harness.delivery.sendToUser("bob", { body: "test" }), {
            sent: 0, failed: 0, disabled: true
        });
        assert.equal(harness.queries.length, 0);
    }
});

test("subscription lookup failures reject so the caller can safely log the delivery error", async () => {
    const harness = createHarness({ queryError: new Error("database detail") });
    await assert.rejects(harness.delivery.sendToUser("bob", { body: "test" }), /database detail/);
});
