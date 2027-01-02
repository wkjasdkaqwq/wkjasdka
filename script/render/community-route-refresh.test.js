const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const page = fs.readFileSync(path.join(__dirname, "..", "..", "community.html"), "utf8");
const protectedPage = fs.readFileSync(path.join(__dirname, "_protected", "community.html"), "utf8");
function getAuthBootstrap(source) {
    return [...source.matchAll(/<script>([\s\S]*?)<\/script>/gi)]
        .map(match => match[1])
        .find(script => script.includes("const apiUrl = '/community-api/session';"));
}
const authBootstraps = [
    ["root Community page", getAuthBootstrap(page)],
    ["protected Community page", getAuthBootstrap(protectedPage)]
];
const pendingPostKey = "community-pending-detail-post";
const pendingReturnLocationKey = "community-pending-return-location";
const notificationReturnLocationKey = "community-notification-return-location-v1";
const postId = "f47ac10b-58cc-4372-a567-0e02b2c3d479";

function runAuthPage({ href, referrer = "", pendingPostId = null, pendingReturnLocation = null, sessionValid = true, communityRegistered = true, sessionStalls = false, sessionResponses = [], sessionExpiresInMs = 60_000, bootstrap = authBootstraps[0][1] }) {
    assert.ok(bootstrap, "Community auth bootstrap should exist");
    let currentUrl = new URL(href);
    let redirectedTo = null;
    let redirectCount = 0;
    let now = Date.now();
    const initialValues = [];
    if (pendingPostId) initialValues.push([pendingPostKey, pendingPostId]);
    if (pendingReturnLocation) initialValues.push([pendingReturnLocationKey, pendingReturnLocation]);
    const values = new Map(initialValues);
    const timers = new Map();
    const windowListeners = new Map();
    const documentListeners = new Map();
    let nextTimerId = 0;
    let intervalCallback = null;
    let fetchCount = 0;
    const classes = new Set(["community-auth-pending"]);
    const ClockDate = class extends Date {
        constructor(value) { super(arguments.length ? value : now); }
        static now() { return now; }
    };
    const sessionStorage = {
        getItem(key) { return values.has(key) ? values.get(key) : null; },
        setItem(key, value) { values.set(key, String(value)); },
        removeItem(key) { values.delete(key); }
    };
    const window = {
        sessionStorage,
        setTimeout(callback, delay) { const id = ++nextTimerId; timers.set(id, { callback, delay }); return id; },
        clearTimeout(id) { timers.delete(id); },
        setInterval(callback) { intervalCallback = callback; return 1; },
        addEventListener(name, callback) {
            if (!windowListeners.has(name)) windowListeners.set(name, []);
            windowListeners.get(name).push(callback);
        },
        history: {
            state: null,
            replaceState(state, _title, url) {
                this.state = state;
                currentUrl = new URL(url, currentUrl.href);
            }
        }
    };
    window.location = {
        get href() { return currentUrl.href; },
        get origin() { return currentUrl.origin; },
        get pathname() { return currentUrl.pathname; },
        replace(url) { redirectedTo = url; redirectCount += 1; }
    };
    window.top = window;
    window.self = window;
    const document = {
        baseURI: `${currentUrl.origin}/community`,
        referrer,
        visibilityState: "visible",
        addEventListener(name, callback) {
            if (!documentListeners.has(name)) documentListeners.set(name, []);
            documentListeners.get(name).push(callback);
        },
        getElementById() { return null; },
        documentElement: { classList: {
            add(name) { classes.add(name); },
            remove(name) { classes.delete(name); },
            contains(name) { return classes.has(name); }
        } }
    };
    const fetch = async () => {
        fetchCount += 1;
        if (sessionStalls) return new Promise(() => {});
        const outcome = sessionResponses.length ? sessionResponses.shift() : { status: sessionValid ? 200 : 401 };
        if (outcome instanceof Error) throw outcome;
        const status = outcome.status ?? 200;
        return {
            ok: status >= 200 && status < 300,
            status,
            async json() {
                return outcome.body || {
                    success: true,
                    communityRegistered,
                    expiresAt: new ClockDate(now + (outcome.expiresInMs ?? sessionExpiresInMs)).toISOString()
                };
            }
        };
    };

    vm.runInNewContext(bootstrap, { window, document, URL, Date: ClockDate, fetch }, { filename: "community-auth-bootstrap.js" });
    return {
        window,
        get href() { return currentUrl.href; },
        get redirectedTo() { return redirectedTo; },
        get redirectCount() { return redirectCount; },
        get authGateReleased() { return !classes.has("community-auth-pending"); },
        get fetchCount() { return fetchCount; },
        get notificationReturnLocation() { return values.get(notificationReturnLocationKey) || null; },
        get timerDelays() { return [...timers.values()].map(timer => timer.delay); },
        fireWindowEvent(name, event = {}) { for (const callback of windowListeners.get(name) || []) callback(event); },
        fireDocumentEvent(name, event = {}) { for (const callback of documentListeners.get(name) || []) callback(event); },
        fireInterval() { intervalCallback?.(); },
        fireTimer(delay) {
            const match = [...timers.entries()].find(([, timer]) => timer.delay === delay);
            assert.ok(match, `expected a ${delay}ms timer`);
            timers.delete(match[0]);
            now += delay;
            match[1].callback();
        },
        get pendingPostId() { return values.get(pendingPostKey) || null; },
        get pendingReturnLocation() { return values.get(pendingReturnLocationKey) || null; }
    };
}

test("a notification deep link remembers its same-origin source before redirecting to sign-in", async () => {
    const sourceUrl = "https://example.test/community?tab=group";
    const pageState = runAuthPage({
        href: "https://example.test/community?tab=notification",
        referrer: sourceUrl,
        sessionValid: false,
        bootstrap: authBootstraps[0][1]
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pageState.redirectedTo, "https://example.test/community/sso/start");
    assert.equal(JSON.parse(pageState.notificationReturnLocation).url, "/community?tab=group",
        "the return page should survive the SSO round trip until notification refresh consumes it");
});

for (const [pageName, bootstrap] of authBootstraps) {
    test(`${pageName}: a stalled session check never exposes a registration link on the loader`, () => {
        const stalledPage = runAuthPage({
            href: "https://example.test/community",
            sessionStalls: true,
            bootstrap
        });
        assert.equal(stalledPage.timerDelays.includes(8000), false, "loader must not schedule a delayed registration link");
        assert.equal(stalledPage.authGateReleased, false, "the stalled page must remain locked behind the loader");
    });

    test(`${pageName}: an unregistered SpecialGo session redirects before the Community loader unlocks`, async () => {
        const unregisteredPage = runAuthPage({
            href: "https://example.test/community?tab=feed",
            communityRegistered: false,
            bootstrap
        });
        await new Promise(resolve => setImmediate(resolve));

        assert.equal(unregisteredPage.redirectedTo,
            "https://connect.specialgo.net/next=https%3A%2F%2Fexample.test%2Fcommunity.html");
        assert.equal(unregisteredPage.authGateReleased, false, "the main page must stay locked at the authentication progress boundary");
    });
}

test("public and protected Community loaders contain no Register for Community fallback button", () => {
    for (const source of [page, protectedPage]) {
        assert.doesNotMatch(source, /communityConnectFallback|loading-connect-fallback/);
        assert.doesNotMatch(source, /manualConnectionFallbackTimer/);
    }
});

for (const [pageName, bootstrap] of authBootstraps) {
    test(`${pageName}: temporary session failures retry with backoff without leaving loaded Community`, async () => {
        const recoveringPage = runAuthPage({
            href: "https://example.test/community?tab=feed",
            sessionResponses: [
                { status: 200 },
                { status: 503 },
                new Error("network unavailable"),
                { status: 200 }
            ],
            bootstrap
        });
        await recoveringPage.window.communityAuthReady;

        recoveringPage.fireWindowEvent("focus");
        recoveringPage.fireDocumentEvent("visibilitychange");
        recoveringPage.fireInterval();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(recoveringPage.fetchCount, 2, "simultaneous resume signals share one session request");
        assert.equal(recoveringPage.redirectedTo, null, "a temporary 503 must not start SSO");
        assert.equal(recoveringPage.authGateReleased, true, "a background retry must not hide loaded content");

        recoveringPage.fireTimer(1000);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(recoveringPage.fetchCount, 3);
        assert.equal(recoveringPage.redirectedTo, null, "a network error must also be retried in place");

        recoveringPage.fireTimer(2000);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(recoveringPage.fetchCount, 4);
        assert.equal(recoveringPage.redirectedTo, null);
        assert.equal(recoveringPage.authGateReleased, true);
    });

    test(`${pageName}: a 64-day session expiry is checked in safe timer chunks`, async () => {
        const dayMs = 24 * 60 * 60 * 1000;
        const longSessionPage = runAuthPage({
            href: "https://example.test/community?tab=feed",
            sessionExpiresInMs: 64 * dayMs,
            sessionResponses: [{ status: 200 }, { status: 401 }],
            bootstrap
        });
        await longSessionPage.window.communityAuthReady;
        assert.ok(longSessionPage.timerDelays.includes(dayMs), "expiry timer must be capped below the browser timeout limit");

        longSessionPage.fireTimer(dayMs);
        assert.equal(longSessionPage.fetchCount, 1, "an early timer chunk must not reauthenticate before expiresAt");
        assert.equal(longSessionPage.redirectedTo, null);
        for (let elapsedDays = 1; elapsedDays < 64; elapsedDays += 1) longSessionPage.fireTimer(dayMs);
        await new Promise(resolve => setImmediate(resolve));

        assert.equal(longSessionPage.fetchCount, 2, "session validation should run at the actual expiration time");
        assert.equal(longSessionPage.redirectedTo, "https://example.test/community/sso/start");
        assert.equal(longSessionPage.redirectCount, 1);
    });

    test(`${pageName}: BFCache and resume events keep loaded content visible and redirect once on 401`, async () => {
        const resumedPage = runAuthPage({
            href: "https://example.test/community?tab=feed",
            sessionResponses: [{ status: 200 }, { status: 401 }],
            bootstrap
        });
        await resumedPage.window.communityAuthReady;

        resumedPage.fireWindowEvent("pageshow", { persisted: true });
        resumedPage.fireWindowEvent("focus");
        resumedPage.fireDocumentEvent("visibilitychange");
        resumedPage.fireInterval();
        await new Promise(resolve => setImmediate(resolve));

        assert.equal(resumedPage.fetchCount, 2, "resume events should coalesce into one check");
        assert.equal(resumedPage.authGateReleased, true, "BFCache validation must not re-hide an already loaded page");
        assert.equal(resumedPage.redirectedTo, "https://example.test/community/sso/start");
        assert.equal(resumedPage.redirectCount, 1, "one invalid-session response should produce only one SSO navigation");

        resumedPage.fireWindowEvent("focus");
        resumedPage.fireInterval();
        assert.equal(resumedPage.fetchCount, 2, "no new auth requests should start after navigation begins");
        assert.equal(resumedPage.redirectCount, 1);
    });
}

test("a Community refresh after SSO restores the pending post detail and retains other URL state", async () => {
    const returningPage = runAuthPage({
        href: "https://example.test/community?campaign=share#comments",
        pendingPostId: postId
    });
    const restoredUrl = new URL(returningPage.href);
    assert.equal(restoredUrl.pathname, "/community");
    assert.equal(restoredUrl.searchParams.get("post"), postId);
    assert.equal(restoredUrl.searchParams.get("campaign"), "share");
    assert.equal(restoredUrl.hash, "#comments");
    assert.equal(returningPage.pendingPostId, null, "the continuation should be consumed once");
    await returningPage.window.communityAuthReady;
});

test("a failed Community session remembers the open post before SSO and restores it on return", async () => {
    const expiredPage = runAuthPage({
        href: `https://example.test/community?campaign=share&post=${postId}#comments`,
        sessionValid: false
    });
    await assert.rejects(expiredPage.window.communityAuthReady);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(expiredPage.pendingPostId, postId);
    assert.equal(expiredPage.redirectedTo, "https://example.test/community/sso/start");

    const returningPage = runAuthPage({ href: "https://example.test/community", pendingPostId: expiredPage.pendingPostId });
    assert.equal(new URL(returningPage.href).searchParams.get("post"), postId);
    await returningPage.window.communityAuthReady;
});

test("an explicit post in the return URL takes precedence over a pending SSO continuation", async () => {
    const returningPage = runAuthPage({
        href: `https://example.test/community?post=${postId}`,
        pendingPostId: "7c9e6679-7425-40de-944b-e07fc1f90ae7"
    });
    assert.equal(new URL(returningPage.href).searchParams.get("post"), postId);
    assert.equal(returningPage.pendingPostId, null);
    await returningPage.window.communityAuthReady;
});

for (const [pageName, bootstrap] of authBootstraps) {
    for (const [description, originalUrl] of [
        ["a profile route", "/community/profile/@alice?tag=description&from=avatar#birthday"],
        ["the Friend tab", "/community?tab=friend&filter=recent#member-list"],
        ["the Group tab", "/community?tab=group&sort=active#groups"]
    ]) {
        test(`${pageName}: an expired session restores ${description} with its complete URL once`, async () => {
            const expiredPage = runAuthPage({
                href: `https://example.test${originalUrl}`,
                sessionValid: false,
                bootstrap
            });
            await assert.rejects(expiredPage.window.communityAuthReady);
            await new Promise(resolve => setImmediate(resolve));

            assert.equal(expiredPage.redirectedTo, "https://example.test/community/sso/start");
            const saved = JSON.parse(expiredPage.pendingReturnLocation);
            assert.equal(saved.url, originalUrl);
            assert.ok(Number.isFinite(saved.savedAt));

            const returningPage = runAuthPage({
                href: "https://example.test/community?tab=feed",
                pendingReturnLocation: JSON.stringify(saved),
                bootstrap
            });
            assert.equal(returningPage.href, `https://example.test${originalUrl}`);
            assert.equal(returningPage.pendingReturnLocation, null, "the URL continuation should be consumed once");
            await returningPage.window.communityAuthReady;
        });
    }
}

for (const [pageName, bootstrap] of authBootstraps) {
    for (const tab of ["event", "collection", "activity"]) {
        test(`${pageName}: refreshing the ${tab} sidebar route is not overridden by a stale SSO continuation`, async () => {
            const returningPage = runAuthPage({
                href: `https://example.test/community?tab=${tab}`,
                pendingReturnLocation: JSON.stringify({
                    url: "/community?tab=feed",
                    savedAt: Date.now()
                }),
                bootstrap
            });

            assert.equal(returningPage.href, `https://example.test/community?tab=${tab}`);
            assert.equal(returningPage.pendingReturnLocation, null, "the stale continuation should be consumed without replacing the selected route");
            await returningPage.window.communityAuthReady;
        });
    }
}

test("pending Community continuations reject cross-origin and SSO destinations", async () => {
    const externalContinuation = JSON.stringify({ url: "https://attacker.test/community/profile/@attacker", savedAt: Date.now() });
    const ssoContinuation = JSON.stringify({ url: "/community/sso/start?next=https://attacker.test", savedAt: Date.now() });
    for (const pendingReturnLocation of [externalContinuation, ssoContinuation]) {
        const returningPage = runAuthPage({
            href: "https://example.test/community?tab=feed",
            pendingReturnLocation
        });
        assert.equal(returningPage.href, "https://example.test/community?tab=feed");
        assert.equal(returningPage.pendingReturnLocation, null);
        await returningPage.window.communityAuthReady;
    }
});

test("protected-page soft-refresh 401 saves the current Community URL before SSO", () => {
    assert.match(protectedPage, /response\.status === 401[\s\S]*?rememberCommunityReturnLocationForSso\?\.\(\)[\s\S]*?location\.replace\(ssoStartUrl\.href\)/);
});
