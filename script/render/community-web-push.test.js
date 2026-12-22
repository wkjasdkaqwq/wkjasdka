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

function createClock() {
    let now = 0;
    let nextId = 1;
    const timers = new Map();
    return {
        setTimeout(callback, delay) {
            const id = nextId++;
            timers.set(id, { callback, at: now + delay });
            return id;
        },
        clearTimeout(id) { timers.delete(id); },
        tick(ms) {
            const target = now + ms;
            while (true) {
                const due = [...timers.entries()]
                    .filter(([, timer]) => timer.at <= target)
                    .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
                if (!due) break;
                timers.delete(due[0]);
                now = due[1].at;
                due[1].callback();
            }
            now = target;
        },
        pending() { return timers.size; }
    };
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

async function until(predicate, description) {
    for (let i = 0; i < 100 && !predicate(); i++) await Promise.resolve();
    assert.ok(predicate(), description || "expected async stage was not reached");
}

function gateMethod(object, name, gate) {
    const original = object[name];
    object[name] = function (...args) {
        const result = original.apply(this, args);
        return gate.promise.then(() => result);
    };
}

function createHarness({ permission = "default", existingSubscription = null, saveStatus = 200, publicKey = VAPID_PUBLIC_KEY, registerError = null, subscribeError = null, userAgent = "", platform = "", maxTouchPoints = 0 } = {}) {
    const calls = [];
    const clock = createClock();
    const windowListeners = new Map();
    const documentListeners = new Map();
    let currentPermission = permission;
    let currentSubscription = null;
    const subscription = existingSubscription || {
        endpoint: SUBSCRIPTION_JSON.endpoint,
        options: { applicationServerKey: new Uint8Array(65).fill(0) },
        toJSON() { return SUBSCRIPTION_JSON; },
        async unsubscribe() { calls.push({ type: "unsubscribe" }); return true; }
    };
    const pushManager = {
        async getSubscription() { calls.push({ type: "getSubscription" }); return currentSubscription; },
        async subscribe(options) {
            calls.push({ type: "subscribe", options });
            const error = Array.isArray(subscribeError) ? subscribeError.shift() : subscribeError;
            if (error) throw error;
            subscription.options.applicationServerKey = options.applicationServerKey;
            currentSubscription = subscription;
            return subscription;
        }
    };
    if (existingSubscription) currentSubscription = subscription;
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
        location: { origin: "https://community.example.test" },
        addEventListener(name, callback) { windowListeners.set(name, callback); },
        document: {
            visibilityState: "visible",
            addEventListener(name, callback) { documentListeners.set(name, callback); }
        },
        setTimeout: clock.setTimeout,
        clearTimeout: clock.clearTimeout,
        navigator: {
            userAgent, platform, maxTouchPoints,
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
    vm.runInNewContext(source, { window, Uint8Array, URL });
    return { window, calls, registration, subscription, clock, windowListeners, documentListeners };
}

test("subscribe requests permission from the explicit call, registers the worker, subscribes, and saves the endpoint", async () => {
    const harness = createHarness();
    const subscription = await harness.window.CommunityWebPush.subscribe();
    assert.equal(subscription.endpoint, SUBSCRIPTION_JSON.endpoint);
    assert.deepEqual(harness.calls.map(call => call.type), [
        "requestPermission", "fetch", "register", "getSubscription", "subscribe", "fetch"
    ]);
    const registerCall = harness.calls.find(call => call.type === "register");
    assert.equal(registerCall.url, "/service-worker.js?v=20261221-community-ios-event-title-v1");
    assert.equal(registerCall.options.scope, "/");
    assert.equal(registerCall.options.updateViaCache, "none");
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

test("iPhone and desktop-mode iPad register a worker explicitly marked as iOS", async () => {
    for (const device of [
        { userAgent: "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15" },
        { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15", platform: "MacIntel", maxTouchPoints: 5 }
    ]) {
        const harness = createHarness({ permission: "granted", ...device });
        await harness.window.CommunityWebPush.subscribe();
        assert.equal(harness.calls.find(call => call.type === "register").url,
            "/service-worker.js?v=20261221-community-ios-event-title-v1&platform=ios");
    }
});

test("iOS page load updates an existing Community worker without prompting or resubscribing", async () => {
    const existingSubscription = { endpoint: SUBSCRIPTION_JSON.endpoint, toJSON() { return SUBSCRIPTION_JSON; } };
    const harness = createHarness({ permission: "granted", existingSubscription, userAgent: "Mozilla/5.0 (iPhone)" });
    harness.registration.scope = "https://community.example.test/";
    harness.registration.active = { scriptURL: "https://community.example.test/service-worker.js?v=old" };
    harness.windowListeners.get("pageshow")();
    await until(() => harness.calls.some(call => call.type === "register"));
    assert.deepEqual(harness.calls.map(call => call.type), ["getRegistration", "register"]);
    assert.equal(harness.calls[1].url, "/service-worker.js?v=20261221-community-ios-event-title-v1&platform=ios");
    assert.equal(harness.calls[1].options.updateViaCache, "none");
    assert.equal(harness.calls.some(call => ["requestPermission", "subscribe", "unsubscribe", "fetch"].includes(call.type)), false);
});

test("background iOS update leaves unrelated and already-updated workers alone", async () => {
    for (const scriptURL of [
        "https://community.example.test/other-worker.js",
        "https://community.example.test/service-worker.js?v=20261221-community-ios-event-title-v1&platform=ios"
    ]) {
        const existingSubscription = { endpoint: SUBSCRIPTION_JSON.endpoint, toJSON() { return SUBSCRIPTION_JSON; } };
        const harness = createHarness({ permission: "granted", existingSubscription, userAgent: "Mozilla/5.0 (iPhone)" });
        harness.registration.scope = "https://community.example.test/";
        harness.registration.active = { scriptURL };
        harness.windowListeners.get("pageshow")();
        await until(() => harness.calls.some(call => call.type === "getRegistration"));
        for (let i = 0; i < 5; i++) await Promise.resolve();
        assert.equal(harness.calls.some(call => call.type === "register"), false);
    }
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
    assert.deepEqual(harness.calls.map(call => call.type), ["getRegistration", "register", "getSubscription", "fetch"]);
    assert.equal(harness.calls.at(-1).options.method, "POST");
    const registerCall = harness.calls.find(call => call.type === "register");
    assert.equal(registerCall.url, "/service-worker.js?v=20261221-community-ios-event-title-v1");
    assert.equal(registerCall.options.updateViaCache, "none");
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

test("subscribe emits only predefined started stages and requests permission in the call stack", async () => {
    const harness = createHarness();
    const events = [];
    const pending = harness.window.CommunityWebPush.subscribe({
        onStage(event) { events.push({ ...event }); }
    });
    assert.deepEqual(events, [{ stage: "permission", state: "started" }]);
    assert.equal(harness.calls[0].type, "requestPermission");
    await pending;
    assert.deepEqual(events, [
        "permission", "vapid_fetch", "vapid_response", "vapid_key_validation",
        "service_worker_register", "service_worker_ready", "push_subscription_lookup",
        "push_manager_subscribe", "subscription_save"
    ].map(stage => ({ stage, state: "started" })));
    assert.equal(harness.clock.pending(), 0);
    harness.clock.tick(60000);
    assert.equal(events.some(event => event.state === "waiting"), false);
});

test("permission emits a non-error waiting event at 15 seconds and a late grant still saves", async () => {
    const harness = createHarness();
    const gate = deferred();
    const events = [];
    let settled = false;
    // Model Chrome showing granted while the original permission promise is still pending.
    gateMethod(harness.window.Notification, "requestPermission", gate);
    const pending = harness.window.CommunityWebPush.subscribe({ onStage: event => events.push({ ...event }) });
    pending.then(() => { settled = true; }, () => { settled = true; });
    assert.equal(harness.calls[0].type, "requestPermission");
    assert.equal(harness.window.Notification.permission, "granted");
    assert.deepEqual(events, [{ stage: "permission", state: "started" }]);
    harness.clock.tick(14999);
    assert.equal(events.length, 1);
    harness.clock.tick(1);
    assert.deepEqual(events.at(-1), { stage: "permission", state: "waiting" });
    assert.equal(settled, false);
    assert.equal(harness.calls.some(call => call.type === "fetch"), false);
    harness.clock.tick(60000);
    assert.equal(events.filter(event => event.stage === "permission" && event.state === "waiting").length, 1);
    gate.resolve();
    assert.equal(await pending, harness.subscription);
    assert.equal(harness.calls.at(-1).options.method, "POST");
    assert.equal(harness.calls.filter(call => call.type === "requestPermission").length, 1);
    assert.equal(harness.clock.pending(), 0);
    const eventCount = events.length;
    harness.clock.tick(60000);
    assert.equal(events.length, eventCount);
});

for (const result of ["denied", "default"]) {
    test(`waiting for user permission is not failure; a late ${result} result is handled normally`, async () => {
        const harness = createHarness();
        const gate = deferred();
        const events = [];
        let requests = 0;
        harness.window.Notification.requestPermission = () => { requests++; return gate.promise; };
        const pending = harness.window.CommunityWebPush.subscribe({ onStage: event => events.push({ ...event }) });
        const rejected = assert.rejects(pending, error => {
            assert.equal(error.diagnosticCode, "permission:Error");
            assert.equal(error.feedbackKey, result === "denied"
                ? "communityNotificationPermissionBlocked" : "communityNotificationLoadError");
            return true;
        });
        assert.equal(requests, 1, "permission must be requested synchronously in the click call stack");
        assert.equal(harness.window.Notification.permission, "default");
        harness.clock.tick(15000);
        assert.deepEqual(events, [
            { stage: "permission", state: "started" },
            { stage: "permission", state: "waiting" }
        ]);
        assert.equal(harness.calls.some(call => call.type === "fetch"), false);
        gate.resolve(result);
        await rejected;
        assert.equal(harness.clock.pending(), 0);
        assert.equal(harness.calls.some(call => call.type === "fetch"), false);
    });
}

test("a pending permission rejection is sanitized after waiting without starting setup", async () => {
    const harness = createHarness();
    const gate = deferred();
    const events = [];
    harness.window.Notification.requestPermission = () => gate.promise;
    const pending = harness.window.CommunityWebPush.subscribe({ onStage: event => events.push({ ...event }) });
    const rejected = assert.rejects(pending, error => {
        assert.equal(error.diagnosticCode, "permission:NotAllowedError");
        assert.equal(error.message.includes("private-token"), false);
        assert.equal(error.cause, undefined);
        return true;
    });
    harness.clock.tick(15000);
    assert.deepEqual(events.at(-1), { stage: "permission", state: "waiting" });
    gate.reject(Object.freeze(Object.assign(new Error("private-token"), { name: "NotAllowedError" })));
    await rejected;
    assert.equal(harness.calls.some(call => call.type === "fetch"), false);
    assert.equal(harness.clock.pending(), 0);
});

const delayedCases = [
    {
        stage: "vapid_fetch",
        setup(harness, gate) {
            const original = harness.window.fetch;
            harness.window.fetch = function (url, options) {
                const result = original.call(this, url, options);
                return url.endsWith("/public-key") ? gate.promise.then(() => result) : result;
            };
        }
    },
    {
        stage: "vapid_response",
        setup(harness, gate) {
            const original = harness.window.fetch;
            harness.window.fetch = async function (url, options) {
                const response = await original.call(this, url, options);
                if (url.endsWith("/public-key")) gateMethod(response, "json", gate);
                return response;
            };
        }
    },
    {
        stage: "service_worker_register",
        setup(harness, gate) { gateMethod(harness.window.navigator.serviceWorker, "register", gate); }
    },
    {
        stage: "service_worker_ready",
        setup(harness, gate) { harness.window.navigator.serviceWorker.ready = gate.promise.then(() => harness.registration); }
    },
    {
        stage: "push_subscription_lookup",
        setup(harness, gate) { gateMethod(harness.registration.pushManager, "getSubscription", gate); }
    },
    {
        stage: "push_subscription_replace",
        stale: true,
        setup(harness, gate) { gateMethod(harness.subscription, "unsubscribe", gate); }
    },
    {
        stage: "push_manager_subscribe",
        setup(harness, gate) { gateMethod(harness.registration.pushManager, "subscribe", gate); }
    },
    {
        stage: "subscription_save",
        setup(harness, gate) {
            const original = harness.window.fetch;
            harness.window.fetch = function (url, options) {
                const result = original.call(this, url, options);
                return url.endsWith("/public-key") ? result : gate.promise.then(() => result);
            };
        }
    }
];

for (const delayedCase of delayedCases) {
    test(`${delayedCase.stage} emits waiting at 15 seconds without cancelling a late success`, async () => {
        const stale = delayedCase.stale ? {
            endpoint: SUBSCRIPTION_JSON.endpoint,
            options: { applicationServerKey: new Uint8Array([1]) },
            toJSON() { return SUBSCRIPTION_JSON; },
            async unsubscribe() { return true; }
        } : null;
        const harness = createHarness({ permission: "granted", existingSubscription: stale });
        const gate = deferred();
        delayedCase.setup(harness, gate);
        const events = [];
        let settled = false;
        const pending = harness.window.CommunityWebPush.subscribe({ onStage: event => events.push({ ...event }) });
        pending.then(() => { settled = true; }, () => { settled = true; });
        await until(() => events.some(event => event.stage === delayedCase.stage && event.state === "started"));
        assert.equal(harness.clock.pending(), 1);
        harness.clock.tick(14999);
        assert.equal(events.some(event => event.state === "waiting"), false);
        harness.clock.tick(1);
        assert.deepEqual(events.at(-1), { stage: delayedCase.stage, state: "waiting" });
        assert.equal(settled, false);
        if (delayedCase.stage !== "subscription_save") {
            assert.equal(harness.calls.some(call => call.type === "fetch" && call.options.method === "POST"), false);
        }
        harness.clock.tick(60000);
        assert.equal(events.filter(event => event.stage === delayedCase.stage && event.state === "waiting").length, 1);
        gate.resolve();
        assert.equal(await pending, harness.subscription);
        assert.equal(harness.calls.filter(call => call.type === "fetch" && call.options.method === "POST").length, 1);
        assert.equal(harness.clock.pending(), 0);
        const eventCount = events.length;
        harness.clock.tick(60000);
        assert.equal(events.length, eventCount);
    });
}

test("a permanently pending ready stage is reported once and remains pending", async () => {
    const harness = createHarness({ permission: "granted" });
    harness.window.navigator.serviceWorker.ready = new Promise(() => {});
    const events = [];
    let settled = false;
    const pending = harness.window.CommunityWebPush.subscribe({ onStage: event => events.push({ ...event }) });
    pending.then(() => { settled = true; }, () => { settled = true; });
    await until(() => events.some(event => event.stage === "service_worker_ready" && event.state === "started"));
    harness.clock.tick(15000);
    harness.clock.tick(60000);
    assert.equal(events.filter(event => event.state === "waiting").length, 1);
    assert.deepEqual(events.at(-1), { stage: "service_worker_ready", state: "waiting" });
    assert.equal(settled, false);
    assert.equal(harness.calls.some(call => call.type === "getSubscription"), false);
    assert.equal(harness.clock.pending(), 0);
});

test("observer throws and rejected observer promises cannot affect subscription or leak data", async () => {
    const harness = createHarness();
    const gate = deferred();
    harness.window.navigator.serviceWorker.ready = gate.promise.then(() => harness.registration);
    const events = [];
    const pending = harness.window.CommunityWebPush.subscribe({
        onStage(event) {
            events.push({ ...event });
            if (event.state === "waiting") return Promise.reject(new Error("observer rejection"));
            throw new Error("observer exception");
        }
    });
    await until(() => events.some(event => event.stage === "service_worker_ready"));
    harness.clock.tick(15000);
    gate.resolve();
    assert.equal(await pending, harness.subscription);
    assert.equal(harness.clock.pending(), 0);
    assert.ok(events.some(event => event.state === "waiting"));
    for (const event of events) {
        assert.deepEqual(Object.keys(event).sort(), ["stage", "state"]);
        assert.equal(JSON.stringify(event).includes("token"), false);
    }
});

test("non-functions and a throwing observer accessor are ignored", async () => {
    const first = createHarness();
    await first.window.CommunityWebPush.subscribe({ onStage: "not a function" });
    const second = createHarness();
    const options = { get onStage() { throw new Error("observer accessor"); } };
    await second.window.CommunityWebPush.subscribe(options);
    assert.equal(first.clock.pending(), 0);
    assert.equal(second.clock.pending(), 0);
});

test("stage errors sanitize primitive, frozen, unsafe-name and hostile rejections", async () => {
    const frozen = Object.freeze(Object.assign(new Error("private-token"), {
        name: "NotAllowedError", feedbackKey: "communityNotificationLoadError"
    }));
    const hostile = new Proxy({}, { get() { throw new Error("private-token"); } });
    const unsafe = { name: "PrivateTokenError", message: "private-token", feedbackKey: "private-token" };
    const cases = [
        { reason: frozen, code: "service_worker_register:NotAllowedError", feedback: "communityNotificationLoadError" },
        { reason: null, code: "service_worker_register" },
        { reason: undefined, code: "service_worker_register" },
        { reason: "private-token", code: "service_worker_register" },
        { reason: 42, code: "service_worker_register" },
        { reason: hostile, code: "service_worker_register" },
        { reason: unsafe, code: "service_worker_register" }
    ];
    for (const entry of cases) {
        const harness = createHarness({ permission: "granted" });
        const events = [];
        harness.window.navigator.serviceWorker.register = () => Promise.reject(entry.reason);
        await assert.rejects(harness.window.CommunityWebPush.subscribe({ onStage: event => events.push({ ...event }) }), error => {
            assert.equal(error.diagnosticCode, entry.code);
            assert.equal(error.feedbackKey, entry.feedback);
            assert.equal(String(error.message).includes("private-token"), false);
            assert.equal(String(error.name).includes("PrivateToken"), false);
            assert.equal(error.cause, undefined);
            return true;
        });
        assert.equal(JSON.stringify(events).includes("private-token"), false);
        assert.equal(harness.clock.pending(), 0);
        const eventCount = events.length;
        harness.clock.tick(15000);
        assert.equal(events.length, eventCount);
    }
});

test("key validation and subscription replacement failures retain their stage and safe feedback", async () => {
    const invalid = createHarness({ publicKey: "invalid" });
    await assert.rejects(invalid.window.CommunityWebPush.subscribe(), error => {
        assert.equal(error.feedbackKey, "communityNotificationLoadError");
        assert.equal(error.diagnosticCode, "vapid_key_validation:Error");
        return true;
    });
    const stale = {
        options: { applicationServerKey: new Uint8Array([1]) },
        toJSON() { return SUBSCRIPTION_JSON; },
        unsubscribe() { throw Object.freeze(Object.assign(new Error("secret"), { name: "InvalidStateError" })); }
    };
    const replacement = createHarness({ permission: "granted", existingSubscription: stale });
    await assert.rejects(replacement.window.CommunityWebPush.subscribe(), error => {
        assert.equal(error.diagnosticCode, "push_subscription_replace:InvalidStateError");
        return true;
    });
    assert.equal(replacement.calls.some(call => call.type === "fetch" && call.options.method === "POST"), false);
});

test("an AbortError during subscribe is retried once and then saved on success", async () => {
    const abort = new Error("temporary push service failure");
    abort.name = "AbortError";
    const harness = createHarness({ permission: "granted", subscribeError: [abort] });
    const events = [];
    const pending = harness.window.CommunityWebPush.subscribe({ onStage: event => events.push({ ...event }) });
    await until(() => harness.calls.filter(call => call.type === "subscribe").length === 1);
    for (let tick = 0; tick < 4 && harness.calls.filter(call => call.type === "subscribe").length < 2; tick += 1) {
        await Promise.resolve();
        harness.clock.tick(500);
    }
    await until(() => harness.calls.filter(call => call.type === "subscribe").length === 2);
    const result = await pending;
    assert.equal(result, harness.subscription);
    assert.equal(harness.calls.filter(call => call.type === "subscribe").length, 2);
    assert.equal(harness.calls.filter(call => call.type === "getSubscription").length, 2);
    assert.equal(harness.calls.filter(call => call.type === "fetch" && call.options.method === "POST").length, 1);
    assert.equal(events.filter(event => event.stage === "push_manager_subscribe" && event.state === "started").length, 2);
    assert.equal(harness.clock.pending(), 0);
});

test("a matching subscription created before AbortError is reused without another subscribe call", async () => {
    const harness = createHarness({ permission: "granted" });
    let lookupCount = 0;
    let subscribeCount = 0;
    harness.registration.pushManager.getSubscription = async () => {
        harness.calls.push({ type: "getSubscription" });
        lookupCount += 1;
        return lookupCount === 1 ? null : harness.subscription;
    };
    harness.registration.pushManager.subscribe = async options => {
        harness.calls.push({ type: "subscribe", options });
        subscribeCount += 1;
        harness.subscription.options.applicationServerKey = options.applicationServerKey;
        const abort = new Error("response interrupted after subscription creation");
        abort.name = "AbortError";
        throw abort;
    };
    const pending = harness.window.CommunityWebPush.subscribe();
    await until(() => harness.calls.some(call => call.type === "subscribe"));
    await until(() => harness.clock.pending() > 0);
    harness.clock.tick(500);
    const result = await pending;
    assert.equal(result, harness.subscription);
    assert.equal(subscribeCount, 1);
    assert.equal(harness.calls.filter(call => call.type === "fetch" && call.options.method === "POST").length, 1);
    assert.equal(harness.clock.pending(), 0);
});

test("repeated AbortErrors stop after bounded retries and retain subscribe diagnostics", async () => {
    const makeAbort = () => {
        const error = new Error("temporary push service failure");
        error.name = "AbortError";
        return error;
    };
    const harness = createHarness({ permission: "granted", subscribeError: [makeAbort(), makeAbort(), makeAbort()] });
    const pending = harness.window.CommunityWebPush.subscribe();
    await until(() => harness.calls.filter(call => call.type === "subscribe").length === 1);
    await until(() => harness.clock.pending() > 0);
    harness.clock.tick(500);
    await until(() => harness.calls.filter(call => call.type === "subscribe").length === 2);
    await until(() => harness.clock.pending() > 0);
    harness.clock.tick(1500);
    await until(() => harness.calls.filter(call => call.type === "subscribe").length === 3);
    await assert.rejects(pending, error => {
        assert.equal(error.name, "AbortError");
        assert.equal(error.diagnosticCode, "push_manager_subscribe:AbortError");
        return true;
    });
    assert.equal(harness.calls.filter(call => call.type === "subscribe").length, 3);
    assert.equal(harness.clock.pending(), 0);
});

test("subscribe classifies fixed Chromium AbortError messages without exposing the original message", async () => {
    const cases = [
        ["Subscription failed - no active Service Worker", "AbortNoActiveWorker"],
        ["Registration failed - no Service Worker", "AbortNoServiceWorker"],
        ["Registration failed - push service not available", "AbortPushServiceUnavailable"],
        ["Registration failed - registration limit has been reached", "AbortRegistrationLimit"],
        ["Registration failed - push service error", "AbortPushServiceError"],
        ["Registration failed - could not connect to push server", "AbortNetworkFailure"],
        ["Registration failed - storage error", "AbortStorageError"],
        ["Registration failed - storage corrupt", "AbortStorageCorrupt"],
        ["Registration failed - could not retrieve the public key", "AbortPublicKeyUnavailable"],
        ["Registration failed - renderer shutdown", "AbortRendererShutdown"],
        ["Registration failed - missing applicationServerKey, and gcm_sender_id not found in manifest", "AbortNoServerKey"],
        ["Registration failed - missing applicationServerKey, and manifest empty or missing", "AbortNoServerKey"],
        ["Registration failed - GCM Sender IDs are no longer supported, please upgrade to VAPID authentication instead", "AbortUnsupportedSender"],
        ["The service worker context is not available.", "AbortWorkerContextUnavailable"],
        ["Registration failed - permission denied", "AbortOther"],
        ["private-token-endpoint", "AbortOther"],
        ["Registration failed - push service error private-token-endpoint", "AbortOther"],
        ["Failed to execute 'subscribe' on 'PushManager': Registration failed - push service error", "AbortPushServiceError"]
    ];
    for (const [message, category] of cases) {
        const abort = Object.freeze(Object.assign(new Error(message), { name: "AbortError" }));
        const harness = createHarness({ permission: "granted", subscribeError: abort });
        harness.window.setTimeout = callback => { queueMicrotask(callback); return 1; };
        await assert.rejects(harness.window.CommunityWebPush.subscribe(), error => {
            assert.equal(error.diagnosticCode, "push_manager_subscribe:AbortError");
            assert.equal(error.pushAbortCategory, category);
            assert.equal(error.message.includes(message), false);
            assert.equal(error.cause, undefined);
            return true;
        });
        assert.equal(harness.calls.filter(call => call.type === "subscribe").length, 3);
    }
});

test("sync emits its own stages, waits non-destructively, and retains boolean results", async () => {
    const existingSubscription = { endpoint: SUBSCRIPTION_JSON.endpoint, toJSON() { return SUBSCRIPTION_JSON; } };
    const harness = createHarness({ permission: "granted", existingSubscription });
    const gate = deferred();
    gateMethod(harness.window.navigator.serviceWorker, "getRegistration", gate);
    const events = [];
    const pending = harness.window.CommunityWebPush.syncExistingSubscription({ onStage: event => events.push({ ...event }) });
    assert.deepEqual(events, [{ stage: "service_worker_get_registration", state: "started" }]);
    harness.clock.tick(15000);
    assert.deepEqual(events.at(-1), { stage: "service_worker_get_registration", state: "waiting" });
    assert.equal(harness.calls.some(call => call.type === "fetch"), false);
    gate.resolve();
    assert.equal(await pending, true);
    assert.deepEqual(events.slice(2), [
        { stage: "service_worker_register", state: "started" },
        { stage: "push_subscription_lookup", state: "started" },
        { stage: "subscription_save", state: "started" }
    ]);
    assert.equal(harness.clock.pending(), 0);
    assert.equal(await createHarness({ permission: "denied" }).window.CommunityWebPush.syncExistingSubscription(), false);
    assert.equal(await createHarness({ permission: "granted" }).window.CommunityWebPush.syncExistingSubscription(), false);
});

test("sync reports a safe stage on registration, lookup, and save failures", async () => {
    for (const stage of ["service_worker_get_registration", "push_subscription_lookup", "subscription_save"]) {
        const existingSubscription = { endpoint: SUBSCRIPTION_JSON.endpoint, toJSON() { return SUBSCRIPTION_JSON; } };
        const harness = createHarness({ permission: "granted", existingSubscription });
        const reason = Object.freeze(Object.assign(new Error("private-token"), { name: "NetworkError" }));
        if (stage === "service_worker_get_registration") harness.window.navigator.serviceWorker.getRegistration = () => Promise.reject(reason);
        if (stage === "push_subscription_lookup") harness.registration.pushManager.getSubscription = () => Promise.reject(reason);
        if (stage === "subscription_save") harness.window.fetch = () => Promise.reject(reason);
        const events = [];
        await assert.rejects(harness.window.CommunityWebPush.syncExistingSubscription({ onStage: event => events.push({ ...event }) }), error => {
            assert.equal(error.diagnosticCode, `${stage}:NetworkError`);
            assert.equal(error.message.includes("private-token"), false);
            return true;
        });
        assert.deepEqual(events.at(-1), { stage, state: "started" });
        assert.equal(harness.clock.pending(), 0);
    }
});

test("sync sanitizes failures in capability and registration property access", async () => {
    for (const property of ["permission", "pushManager"]) {
        const existingSubscription = { endpoint: SUBSCRIPTION_JSON.endpoint, toJSON() { return SUBSCRIPTION_JSON; } };
        const harness = createHarness({ permission: "granted", existingSubscription });
        const events = [];
        const reason = Object.freeze(Object.assign(new Error("private-token"), { name: "NetworkError" }));
        const object = property === "permission" ? harness.window.Notification : harness.registration;
        Object.defineProperty(object, property, { get() { throw reason; } });
        await assert.rejects(harness.window.CommunityWebPush.syncExistingSubscription({ onStage: event => events.push({ ...event }) }), error => {
            const stage = property === "permission" ? "subscription_check" : "service_worker_register";
            assert.equal(error.diagnosticCode, `${stage}:NetworkError`);
            assert.equal(error.message.includes("private-token"), false);
            assert.equal(error.cause, undefined);
            return true;
        });
        assert.equal(JSON.stringify(events).includes("private-token"), false);
        assert.equal(harness.calls.some(call => call.type === "fetch"), false);
        assert.equal(harness.clock.pending(), 0);
    }
});

test("a pending subscribe does not block or share callbacks with an independent sync", async () => {
    const existingSubscription = { endpoint: SUBSCRIPTION_JSON.endpoint, toJSON() { return SUBSCRIPTION_JSON; } };
    const harness = createHarness({ permission: "granted", existingSubscription });
    const gate = deferred();
    harness.window.navigator.serviceWorker.ready = gate.promise.then(() => harness.registration);
    const subscribeEvents = [];
    const syncEvents = [];
    const pending = harness.window.CommunityWebPush.subscribe({ onStage: event => subscribeEvents.push({ ...event }) });
    await until(() => subscribeEvents.some(event => event.stage === "service_worker_ready"));
    assert.equal(await harness.window.CommunityWebPush.syncExistingSubscription({ onStage: event => syncEvents.push({ ...event }) }), true);
    assert.deepEqual(syncEvents.map(event => event.stage), ["service_worker_get_registration", "service_worker_register", "push_subscription_lookup", "subscription_save"]);
    assert.equal(harness.calls.filter(call => call.type === "fetch" && call.options.method === "POST").length, 1);
    harness.clock.tick(15000);
    assert.deepEqual(subscribeEvents.at(-1), { stage: "service_worker_ready", state: "waiting" });
    assert.equal(syncEvents.some(event => event.state === "waiting"), false);
    gate.resolve();
    assert.equal(await pending, existingSubscription);
    assert.equal(harness.calls.filter(call => call.type === "fetch" && call.options.method === "POST").length, 2);
    assert.equal(harness.clock.pending(), 0);
});

for (const delayedStage of ["push_subscription_lookup", "subscription_save"]) {
    test(`sync ${delayedStage} reports waiting and completes after late success`, async () => {
        const existingSubscription = { endpoint: SUBSCRIPTION_JSON.endpoint, toJSON() { return SUBSCRIPTION_JSON; } };
        const harness = createHarness({ permission: "granted", existingSubscription });
        const gate = deferred();
        if (delayedStage === "push_subscription_lookup") gateMethod(harness.registration.pushManager, "getSubscription", gate);
        else gateMethod(harness.window, "fetch", gate);
        const events = [];
        const pending = harness.window.CommunityWebPush.syncExistingSubscription({ onStage: event => events.push({ ...event }) });
        await until(() => events.some(event => event.stage === delayedStage && event.state === "started"));
        harness.clock.tick(15000);
        assert.deepEqual(events.at(-1), { stage: delayedStage, state: "waiting" });
        gate.resolve();
        assert.equal(await pending, true);
        assert.equal(harness.calls.filter(call => call.type === "fetch" && call.options.method === "POST").length, 1);
        assert.equal(harness.clock.pending(), 0);
    });
}

test("a late stage rejection stays a failure and leaves no repeating waiting timer", async () => {
    const harness = createHarness({ permission: "granted" });
    const gate = deferred();
    const events = [];
    harness.window.navigator.serviceWorker.ready = gate.promise;
    const pending = harness.window.CommunityWebPush.subscribe({ onStage: event => events.push({ ...event }) });
    // Attach a rejection handler before rejecting the gate.
    const rejected = assert.rejects(pending, error => {
        assert.equal(error.diagnosticCode, "service_worker_ready:NetworkError");
        assert.equal(error.message.includes("private-token"), false);
        return true;
    });
    await until(() => events.some(event => event.stage === "service_worker_ready"));
    harness.clock.tick(15000);
    gate.reject(Object.freeze(Object.assign(new Error("private-token"), { name: "NetworkError" })));
    await rejected;
    assert.deepEqual(events.at(-1), { stage: "service_worker_ready", state: "waiting" });
    assert.equal(harness.clock.pending(), 0);
    const eventCount = events.length;
    harness.clock.tick(60000);
    assert.equal(events.length, eventCount);
    assert.equal(harness.calls.some(call => call.type === "fetch" && call.options.method === "POST"), false);
});

function realPublicKey() {
    const { generateKeyPairSync } = require('node:crypto');
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = publicKey.export({ format: 'jwk' });
    return Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url');
}

test('Android setup inspection reads the root worker and a real public key without mutating subscriptions', async () => {
    const harness = createHarness({ permission: 'granted', publicKey: realPublicKey() });
    harness.window.location.href = 'https://community.example.test/community?tab=notification';
    harness.window.crypto = require('node:crypto').webcrypto;
    harness.registration.scope = 'https://community.example.test/';
    harness.registration.active = { scriptURL: 'https://community.example.test/service-worker.js?v=1', state: 'activated' };
    harness.window.navigator.serviceWorker.getRegistration = async scope => {
        harness.calls.push({ type: 'getRegistration', scope });
        return harness.registration;
    };
    const results = [];
    await harness.window.CommunityWebPush.inspectSetup({ onResult: event => results.push({ ...event }) });
    assert.deepEqual(results.sort((a, b) => a.stage.localeCompare(b.stage)), [
        { stage: 'android_key_inspect', outcome: 'succeeded', detail: 'KeyValid' },
        { stage: 'android_worker_inspect', outcome: 'succeeded', detail: 'WorkerActiveSameScope' }
    ]);
    assert.deepEqual(harness.calls.map(call => call.type).sort(), ['fetch', 'getRegistration', 'getRegistration']);
    assert.equal(harness.calls.find(call => call.type === 'fetch').options.method, 'GET');
    assert.doesNotMatch(JSON.stringify(results), /endpoint|token|p256dh|auth|publicKey|service-worker\.js/i);
});

test('Android worker inspection reports only fixed categories for registration and scope states', async () => {
    for (const [kind, expected] of [
        ['active-same', 'WorkerActiveSameScope'], ['active-other', 'WorkerActiveOtherScope'],
        ['inactive-same', 'WorkerInactiveSameScope'], ['inactive-other', 'WorkerInactiveOtherScope'],
        ['missing', 'WorkerMissing'], ['other-script', 'WorkerUnexpectedScript'], ['error', 'WorkerInspectFailed']
    ]) {
        const harness = createHarness({ permission: 'granted' });
        harness.window.location.href = 'https://community.example.test/community';
        const root = { scope: 'https://community.example.test/' };
        if (kind.startsWith('active') || kind === 'other-script') {
            root.active = { scriptURL: kind === 'other-script'
                ? 'https://community.example.test/private-token.js' : 'https://community.example.test/service-worker.js' };
        }
        harness.window.navigator.serviceWorker.getRegistration = async scope => {
            if (kind === 'error') throw new Error('private-token-endpoint');
            if (kind === 'missing') return null;
            return scope === '/' || kind.endsWith('same') ? root : { scope: 'https://community.example.test/community/' };
        };
        const results = [];
        await harness.window.CommunityWebPush.inspectSetup({ onResult: event => results.push({ ...event }) });
        assert.equal(results.find(event => event.stage === 'android_worker_inspect').detail, expected, kind);
        assert.doesNotMatch(JSON.stringify(results), /private-token|endpoint/);
    }
});

test('Android key inspection distinguishes malformed, unavailable and unimportable keys without reporting raw content', async () => {
    const cases = [
        { publicKey: 'private-token', expected: 'KeyBadFormat' },
        { publicKey: 'A'.repeat(87), expected: 'KeyBadFormat' },
        { publicKey: null, expected: 'KeyUnavailable' },
        { publicKey: Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url'), crypto: require('node:crypto').webcrypto, expected: 'KeyImportFailed' },
        { publicKey: realPublicKey(), expected: 'KeyImportUnsupported' }
    ];
    for (const entry of cases) {
        const harness = createHarness({ permission: 'granted', publicKey: entry.publicKey });
        harness.window.crypto = entry.crypto;
        const results = [];
        await harness.window.CommunityWebPush.inspectSetup({ onResult: event => results.push({ ...event }) });
        assert.equal(results.find(event => event.stage === 'android_key_inspect').detail, entry.expected);
        assert.doesNotMatch(JSON.stringify(results), /private-token|publicKey|endpoint/);
        assert.equal(harness.calls.some(call => ['register', 'subscribe', 'unsubscribe'].includes(call.type)), false);
    }
});

test('a stalled key request does not prevent reporting the worker inspection', async () => {
    const harness = createHarness({ permission: 'granted' });
    const gate = deferred();
    harness.window.fetch = () => gate.promise;
    const results = [];
    const pending = harness.window.CommunityWebPush.inspectSetup({ onResult: event => results.push({ ...event }) });
    await until(() => results.some(event => event.stage === 'android_worker_inspect'));
    assert.equal(results.find(event => event.stage === 'android_worker_inspect').detail, 'WorkerMissing');
    gate.resolve({ ok: false, status: 503 });
    await pending;
    assert.equal(results.find(event => event.stage === 'android_key_inspect').detail, 'KeyUnavailable');
});
