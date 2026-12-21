const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "..", "service-worker.js"), "utf8");

function createHarness({ existingWindows = [], userAgent = "", platform = "", maxTouchPoints = 0, workerSearch = "" } = {}) {
    const listeners = new Map();
    const shownNotifications = [];
    const openedWindows = [];
    const self = {
        location: { origin: "https://community.example.test", href: `https://community.example.test/service-worker.js${workerSearch}` },
        navigator: { userAgent, platform, maxTouchPoints },
        registration: {
            async showNotification(title, options) {
                shownNotifications.push({ title, options });
            }
        },
        async skipWaiting() { self.skipWaitingCalled = true; },
        clients: {
            async claim() { self.claimCalled = true; },
            async matchAll() { return existingWindows; },
            async openWindow(url) { openedWindows.push(url); return { url }; }
        },
        addEventListener(type, handler) { listeners.set(type, handler); }
    };
    vm.runInNewContext(source, { self, URL });
    return { self, listeners, shownNotifications, openedWindows };
}

function dispatchWithWaitUntil(handler, event) {
    let pending;
    handler({ ...event, waitUntil(value) { pending = value; } });
    return pending;
}

test("updated service worker activates immediately and claims existing pages", async () => {
    const harness = createHarness();
    await dispatchWithWaitUntil(harness.listeners.get("install"), {});
    await dispatchWithWaitUntil(harness.listeners.get("activate"), {});
    assert.equal(harness.self.skipWaitingCalled, true);
    assert.equal(harness.self.claimCalled, true);
});

test("push event displays a bounded notification and defaults to the Community notification page", async () => {
    const harness = createHarness();
    await dispatchWithWaitUntil(harness.listeners.get("push"), {
        data: { json: () => ({ title: "New friend request", body: "Alice sent you a request." }) }
    });
    assert.equal(harness.shownNotifications.length, 1);
    assert.equal(harness.shownNotifications[0].title, "New friend request");
    assert.equal(harness.shownNotifications[0].options.body, "Alice sent you a request.");
    assert.equal(
        harness.shownNotifications[0].options.data.url,
        "https://community.example.test/community?tab=notification"
    );
});

test("iPhone shows the nonempty localized event title instead of the duplicated app name", async () => {
    const harness = createHarness({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 CriOS/159.0.8154.57"
    });
    await dispatchWithWaitUntil(harness.listeners.get("push"), {
        data: { json: () => ({ title: "Liuyanlin Community", iosTitle: "好友请求", body: "Alice 向你发送了好友请求。" }) }
    });
    assert.equal(harness.shownNotifications[0].title, "好友请求");
    assert.equal(harness.shownNotifications[0].options.body, "Alice 向你发送了好友请求。");
});

test("desktop-mode iPad uses the platform hint even when WorkerNavigator lacks touch information", async () => {
    const harness = createHarness({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15",
        platform: "MacIntel",
        workerSearch: "?v=20261221-community-ios-event-title-v1&platform=ios"
    });
    await dispatchWithWaitUntil(harness.listeners.get("push"), {
        data: { json: () => ({ title: "Liuyanlin Community", iosTitle: "好友請求已接受", body: "Alice 接受了好友請求。" }) }
    });
    assert.equal(harness.shownNotifications[0].title, "好友請求已接受");
    assert.equal(harness.shownNotifications[0].options.body, "Alice 接受了好友請求。");
});

test("Windows and desktop Mac retain the original brand title even when iosTitle is provided", async () => {
    for (const userAgent of [
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15"
    ]) {
        const harness = createHarness({ userAgent, platform: "MacIntel" });
        await dispatchWithWaitUntil(harness.listeners.get("push"), {
            data: { json: () => ({ title: "Liuyanlin Community", iosTitle: "Friend request", body: "Alice sent a request." }) }
        });
        assert.equal(harness.shownNotifications[0].title, "Liuyanlin Community");
        assert.equal(harness.shownNotifications[0].options.body, "Alice sent a request.");
    }
});

test("iOS uses the message text for old payloads with no event title without duplicating the body", async () => {
    const harness = createHarness({ userAgent: "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15" });
    for (const iosTitle of [undefined, "", "Liuyanlin Community"]) {
        await dispatchWithWaitUntil(harness.listeners.get("push"), {
            data: { json: () => ({ title: "Liuyanlin Community", iosTitle, body: "Alice sent you a request." }) }
        });
        const notification = harness.shownNotifications.at(-1);
        assert.equal(notification.title, "Alice sent you a request.");
        assert.equal(notification.options.body, "");
    }
});

test("push event rejects external targets and falls back when payload is not JSON", async () => {
    const harness = createHarness();
    await dispatchWithWaitUntil(harness.listeners.get("push"), {
        data: { json: () => ({ url: "https://attacker.example/" }) }
    });
    assert.equal(
        harness.shownNotifications[0].options.data.url,
        "https://community.example.test/community?tab=notification"
    );

    await dispatchWithWaitUntil(harness.listeners.get("push"), {
        data: { json() { throw new Error("invalid JSON"); }, text: () => "Plain-text notification" }
    });
    assert.equal(harness.shownNotifications[1].options.body, "Plain-text notification");

    await dispatchWithWaitUntil(harness.listeners.get("push"), {
        data: { json: () => null }
    });
    assert.equal(harness.shownNotifications[2].options.body, "You have a new Community notification.");
});

test("notification click opens the default in-site page when no Community window is open", async () => {
    const harness = createHarness();
    let closed = false;
    await dispatchWithWaitUntil(harness.listeners.get("notificationclick"), {
        notification: { data: {}, close() { closed = true; } }
    });
    assert.equal(closed, true);
    assert.deepEqual(harness.openedWindows, ["https://community.example.test/community?tab=notification"]);
});

test("notification click navigates and focuses an existing same-origin window", async () => {
    const actions = [];
    const existingWindow = {
        url: "https://community.example.test/community?tab=feed",
        async navigate(url) { actions.push(["navigate", url]); },
        async focus() { actions.push(["focus"]); }
    };
    const harness = createHarness({ existingWindows: [existingWindow] });
    await dispatchWithWaitUntil(harness.listeners.get("notificationclick"), {
        notification: {
            data: { url: "https://community.example.test/community?tab=notification" },
            close() {}
        }
    });
    assert.deepEqual(actions, [
        ["navigate", "https://community.example.test/community?tab=notification"],
        ["focus"]
    ]);
    assert.deepEqual(harness.openedWindows, []);
});
