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
const postId = "f47ac10b-58cc-4372-a567-0e02b2c3d479";

function runAuthPage({ href, pendingPostId = null, pendingReturnLocation = null, sessionValid = true, communityRegistered = true, sessionStalls = false, bootstrap = authBootstraps[0][1] }) {
    assert.ok(bootstrap, "Community auth bootstrap should exist");
    let currentUrl = new URL(href);
    let redirectedTo = null;
    const initialValues = [];
    if (pendingPostId) initialValues.push([pendingPostKey, pendingPostId]);
    if (pendingReturnLocation) initialValues.push([pendingReturnLocationKey, pendingReturnLocation]);
    const values = new Map(initialValues);
    const timers = new Map();
    let nextTimerId = 0;
    const fallbackLink = { hidden: true };
    const sessionStorage = {
        getItem(key) { return values.has(key) ? values.get(key) : null; },
        setItem(key, value) { values.set(key, String(value)); },
        removeItem(key) { values.delete(key); }
    };
    const window = {
        sessionStorage,
        setTimeout(callback, delay) { const id = ++nextTimerId; timers.set(id, { callback, delay }); return id; },
        clearTimeout(id) { timers.delete(id); },
        setInterval() { return 1; },
        addEventListener() {},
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
        replace(url) { redirectedTo = url; }
    };
    window.top = window;
    window.self = window;
    const document = {
        baseURI: `${currentUrl.origin}/community`,
        visibilityState: "visible",
        addEventListener() {},
        getElementById(id) { return id === "communityConnectFallback" ? fallbackLink : null; },
        documentElement: { classList: {
            remove(name) { if (name === "community-auth-pending") authGateReleased = true; },
            contains(name) { return name === "community-auth-pending" && !authGateReleased; }
        } }
    };
    let authGateReleased = false;
    const fetch = async () => sessionStalls ? new Promise(() => {}) : sessionValid
        ? { ok: true, async json() { return { success: true, communityRegistered, expiresAt: new Date(Date.now() + 60_000).toISOString() }; } }
        : { ok: false, status: 401 };

    vm.runInNewContext(bootstrap, { window, document, URL, Date, fetch }, { filename: "community-auth-bootstrap.js" });
    return {
        window,
        get href() { return currentUrl.href; },
        get redirectedTo() { return redirectedTo; },
        get authGateReleased() { return authGateReleased; },
        get fallbackLink() { return fallbackLink; },
        fireTimer(delay) {
            const match = [...timers.entries()].find(([, timer]) => timer.delay === delay);
            assert.ok(match, `expected a ${delay}ms timer`);
            timers.delete(match[0]);
            match[1].callback();
        },
        get pendingPostId() { return values.get(pendingPostKey) || null; },
        get pendingReturnLocation() { return values.get(pendingReturnLocationKey) || null; }
    };
}

for (const [pageName, bootstrap] of authBootstraps) {
    test(`${pageName}: a stalled session check exposes the manual Community connection link`, () => {
        const stalledPage = runAuthPage({
            href: "https://example.test/community",
            sessionStalls: true,
            bootstrap
        });
        assert.equal(stalledPage.fallbackLink.hidden, true, "manual entry should stay hidden during the initial wait");
        stalledPage.fireTimer(8000);
        assert.equal(stalledPage.fallbackLink.hidden, false, "manual entry should appear if validation is stalled");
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
