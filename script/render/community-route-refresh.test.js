const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const page = fs.readFileSync(path.join(__dirname, "..", "..", "community.html"), "utf8");
const authBootstrap = [...page.matchAll(/<script>([\s\S]*?)<\/script>/gi)]
    .map(match => match[1])
    .find(script => script.includes("const apiUrl = '/community-api/session';"));
const pendingPostKey = "community-pending-detail-post";
const postId = "f47ac10b-58cc-4372-a567-0e02b2c3d479";

function runAuthPage({ href, pendingPostId = null, sessionValid = true }) {
    assert.ok(authBootstrap, "Community auth bootstrap should exist");
    let currentUrl = new URL(href);
    let redirectedTo = null;
    const values = new Map(pendingPostId ? [[pendingPostKey, pendingPostId]] : []);
    const sessionStorage = {
        getItem(key) { return values.has(key) ? values.get(key) : null; },
        setItem(key, value) { values.set(key, String(value)); },
        removeItem(key) { values.delete(key); }
    };
    const window = {
        sessionStorage,
        setTimeout() { return 1; },
        clearTimeout() {},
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
        get pathname() { return currentUrl.pathname; },
        replace(url) { redirectedTo = url; }
    };
    window.top = window;
    window.self = window;
    const document = {
        baseURI: `${currentUrl.origin}/community`,
        visibilityState: "visible",
        addEventListener() {},
        documentElement: { classList: { remove() {} } }
    };
    const fetch = async () => sessionValid
        ? { ok: true, async json() { return { success: true, expiresAt: new Date(Date.now() + 60_000).toISOString() }; } }
        : { ok: false, status: 401 };

    vm.runInNewContext(authBootstrap, { window, document, URL, Date, fetch }, { filename: "community-auth-bootstrap.js" });
    return {
        window,
        get href() { return currentUrl.href; },
        get redirectedTo() { return redirectedTo; },
        get pendingPostId() { return values.get(pendingPostKey) || null; }
    };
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
