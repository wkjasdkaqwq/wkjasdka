const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "community-web-push.js"), "utf8");
const VAPID_PUBLIC_KEY = "A".repeat(87);
const SUBSCRIPTION_JSON = {
    endpoint: "https://push.example.test/send/token",
    expirationTime: null,
    keys: { p256dh: "B".repeat(87), auth: "C".repeat(24) }
};

function createHarness({ permission = "default", existingSubscription = null, saveStatus = 200, publicKey = VAPID_PUBLIC_KEY, registerError = null, subscribeError = null } = {}) {
    const calls = [];
    let currentPermission = permission;
    const subscription = existingSubscription || {
        endpoint: SUBSCRIPTION_JSON.endpoint,
        options: { applicationServerKey: new Uint8Array(65).fill(0) },
        toJSON() { return SUBSCRIPTION_JSON; },
        async unsubscribe() { calls.push({ type: "unsubscribe" }); return true; }
    };
    const pushManager = {
        async getSubscription() { calls.push({ type: "getSubscription" }); return existingSubscription ? subscription : null; },
        async subscribe(options) {
            calls.push({ type: "subscribe", options });
            if (subscribeError) throw subscribeError;
            subscription.options.applicationServerKey = options.applicationServerKey;
            return subscription;
        }
    };
    const registration = { pushManager };
    const notification = {
        get permission() { return currentPermission; },
        async requestPermission() {
            calls.push({ type: "requestPermission" });
            currentPermission = "granted";
            return currentPermission;
        }
    };
    const window = {
        isSecureContext: true,
        Notification: notification,
        PushManager: function PushManager() {},
        navigator: {
            serviceWorker: {
                ready: Promise.resolve(registration),
                async register(url, options) {
                    calls.push({ type: "register", url, options });
                    if (registerError) throw registerError;
                    return registration;
                },
                async getRegistration(scope) { calls.push({ type: "getRegistration", scope }); return existingSubscription ? registration : null; }
            }
        },
        atob(value) { return Buffer.from(value, "base64").toString("binary"); },
        async fetch(url, options = {}) {
            calls.push({ type: "fetch", url, options });
            if (url.endsWith("/public-key")) {
                return { ok: publicKey !== null, status: publicKey === null ? 503 : 200, async json() { return { publicKey }; } };
            }
            return { ok: saveStatus >= 200 && saveStatus < 300, status: saveStatus, async json() { return { success: saveStatus < 400 }; } };
        }
    };
    vm.runInNewContext(source, { window, Uint8Array });
    return { window, calls, registration, subscription };
}

test("subscribe requests permission from the explicit call, registers the worker, subscribes, and saves the endpoint", async () => {
    const harness = createHarness();
    const subscription = await harness.window.CommunityWebPush.subscribe();
    assert.equal(subscription.endpoint, SUBSCRIPTION_JSON.endpoint);
    assert.deepEqual(harness.calls.map(call => call.type), [
        "requestPermission", "fetch", "register", "getSubscription", "subscribe", "fetch"
    ]);
    const registerCall = harness.calls.find(call => call.type === "register");
    assert.equal(registerCall.url, "/service-worker.js");
    assert.equal(registerCall.options.scope, "/");
    const subscribeCall = harness.calls.find(call => call.type === "subscribe");
    assert.equal(subscribeCall.options.userVisibleOnly, true);
    assert.equal(subscribeCall.options.applicationServerKey.length, 65);
    const saveCall = harness.calls.at(-1);
    assert.equal(saveCall.url, "/community-api/push-subscriptions");
    assert.equal(saveCall.options.method, "POST");
    assert.deepEqual(JSON.parse(saveCall.options.body), SUBSCRIPTION_JSON);
});

test("an already-granted permission is reused without prompting again", async () => {
    const harness = createHarness({ permission: "granted" });
    await harness.window.CommunityWebPush.subscribe();
    assert.equal(harness.calls.some(call => call.type === "requestPermission"), false);
    assert.equal(harness.calls.some(call => call.type === "subscribe"), true);
});

test("denied permission stops before contacting the push API", async () => {
    const harness = createHarness({ permission: "denied" });
    await assert.rejects(harness.window.CommunityWebPush.subscribe(), error => {
        assert.equal(error.feedbackKey, "communityNotificationPermissionBlocked");
        return true;
    });
    assert.equal(harness.calls.some(call => call.type === "fetch"), false);
    assert.equal(harness.calls.some(call => call.type === "subscribe"), false);
});

test("an existing subscription is saved again for the current account without resubscribing", async () => {
    const existingSubscription = {
        endpoint: SUBSCRIPTION_JSON.endpoint,
        toJSON() { return SUBSCRIPTION_JSON; }
    };
    const harness = createHarness({ permission: "granted", existingSubscription });
    assert.equal(await harness.window.CommunityWebPush.syncExistingSubscription(), true);
    assert.deepEqual(harness.calls.map(call => call.type), ["getRegistration", "getSubscription", "fetch"]);
    assert.equal(harness.calls.at(-1).options.method, "POST");
});

test("a missing VAPID public key leaves permission granted but reports setup failure", async () => {
    const harness = createHarness({ publicKey: null });
    await assert.rejects(harness.window.CommunityWebPush.subscribe(), error => {
        assert.equal(error.feedbackKey, "communityNotificationLoadError");
        assert.equal(error.diagnosticCode, "vapid_fetch:HTTP_503");
        return true;
    });
    assert.equal(harness.calls.some(call => call.type === "register"), false);
});

test("a service-worker registration failure identifies that setup stage", async () => {
    const harness = createHarness({ permission: "granted", registerError: Object.assign(new Error("blocked"), { name: "SecurityError" }) });
    await assert.rejects(harness.window.CommunityWebPush.subscribe(), error => {
        assert.equal(error.diagnosticCode, "service_worker_register:SecurityError");
        return true;
    });
});

test("a PushManager subscribe failure identifies that setup stage", async () => {
    const harness = createHarness({ permission: "granted", subscribeError: Object.assign(new Error("denied"), { name: "NotAllowedError" }) });
    await assert.rejects(harness.window.CommunityWebPush.subscribe(), error => {
        assert.equal(error.diagnosticCode, "push_manager_subscribe:NotAllowedError");
        return true;
    });
});

test("a failed subscription save is not reported as successful", async () => {
    const harness = createHarness({ saveStatus: 503 });
    await assert.rejects(harness.window.CommunityWebPush.subscribe(), error => {
        assert.equal(error.feedbackKey, "communityNotificationLoadError");
        assert.equal(error.diagnosticCode, "subscription_save:HTTP_503");
        return true;
    });
});
