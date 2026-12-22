const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../..");
const scriptSource = fs.readFileSync(path.join(root, "script/site-account-avatar.js"), "utf8");
const pageSource = fs.readFileSync(path.join(root, "wkjasdka.html"), "utf8");
const aboutPageSource = fs.readFileSync(path.join(root, "about.html"), "utf8");
const rootCommunityPageSource = fs.readFileSync(path.join(root, "community.html"), "utf8");
const communityPageSource = fs.readFileSync(path.join(root, "script/render/_protected/community.html"), "utf8");

function createHarness(fetchImpl, syncReady = Promise.resolve({ connected: true }), includeFallback = false) {
    const listeners = {};
    const documentListeners = {};
    const channelListeners = {};
    const attributes = new Set(["hidden"]);
    const avatar = {
        src: "",
        hidden: true,
        onload: null,
        onerror: null,
        removeAttribute(name) {
            attributes.delete(name);
            if (name === "src") this.src = "";
        }
    };
    const avatarFallback = { hidden: true };
    const avatarInitial = { textContent: "S" };
    const accountMenuToggle = { hidden: true };
    class BroadcastChannel {
        constructor(name) { this.name = name; }
        addEventListener(type, callback) { channelListeners[type] = callback; }
    }
    const window = {
        location: { href: "https://wkjasdka.net/" },
        fetch: fetchImpl,
        WkjasdkaLanguageSync: { ready: syncReady },
        addEventListener(type, callback) { listeners[type] = callback; },
        BroadcastChannel
    };
    const document = {
        visibilityState: "visible",
        getElementById(id) {
            if (id === "siteAccountAvatar") return avatar;
            if (includeFallback && id === "siteAccountAvatarFallback") return avatarFallback;
            if (includeFallback && id === "siteAccountAvatarInitial") return avatarInitial;
            if (id === "siteAccountMenuToggle") return accountMenuToggle;
            return null;
        },
        addEventListener(type, callback) { documentListeners[type] = callback; }
    };
    vm.runInNewContext(scriptSource, { window, document, URL, Promise });
    return { avatar, avatarFallback, avatarInitial, accountMenuToggle, listeners, documentListeners, channelListeners };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test("Community keeps a configured avatar image and reveals it after the image loads", async () => {
    let request;
    const harness = createHarness((url, options) => {
        request = { url, options };
        return Promise.resolve({
            ok: true,
            async json() { return { success: true, connected: true, avatarUrl: "https://avatars.example.test/user.webp", avatarInitial: "A" }; }
        });
    }, Promise.resolve({ connected: true }), true);
    assert.equal(harness.avatarFallback.hidden, false, "the initial frame is visible immediately instead of leaving an empty slot");
    assert.equal(harness.accountMenuToggle.hidden, false, "the account control remains available while the profile loads");
    await flush();
    assert.equal(request.url, "https://liuyanlin.wkjasdka.net/api/wkjasdka-language-sync/preferences?includeAvatar=1");
    assert.equal(request.options.credentials, "include");
    assert.equal(request.options.cache, "no-store");
    assert.equal(harness.avatar.hidden, true, "the image stays hidden until its source loads");
    assert.equal(harness.avatar.src, "https://avatars.example.test/user.webp");
    assert.equal(harness.avatarFallback.hidden, false, "the initial frame remains visible while the real image is loading");
    assert.equal(harness.avatarInitial.textContent, "A", "the placeholder uses the account initial while the image loads");
    harness.avatar.onload();
    assert.equal(harness.avatar.hidden, false);
    assert.equal(harness.avatarFallback.hidden, true);
    assert.equal(harness.accountMenuToggle.hidden, false, "the account menu trigger appears with a loaded avatar");
});

test("unauthenticated profile responses silently leave the avatar slot empty", async () => {
    let calls = 0;
    const harness = createHarness(async () => {
        calls += 1;
        return { ok: false, status: 401 };
    }, Promise.resolve({ connected: true }), true);
    await flush();
    assert.equal(calls, 1);
    assert.equal(harness.avatar.hidden, true);
    assert.equal(harness.avatar.src, "");
    assert.equal(harness.avatarFallback.hidden, true, "the initial placeholder is cleared when the session is unauthenticated");
    assert.equal(harness.accountMenuToggle.hidden, true, "the menu trigger remains unavailable when signed out");
    assert.equal(harness.listeners.login, undefined);
});

test("temporary profile lookup failures retain the initial avatar and account menu", async () => {
    const networkFailure = createHarness(async () => { throw new Error("temporary network failure"); }, Promise.resolve({ connected: true }), true);
    assert.equal(networkFailure.avatarFallback.hidden, false, "the initial avatar is shown before the network request completes");
    await flush();
    assert.equal(networkFailure.avatarFallback.hidden, false);
    assert.equal(networkFailure.accountMenuToggle.hidden, false);

    const serverFailure = createHarness(async () => ({ ok: false, status: 503 }), Promise.resolve({ connected: true }), true);
    await flush();
    assert.equal(serverFailure.avatarFallback.hidden, false, "a transient server error does not blank the avatar slot");
    assert.equal(serverFailure.accountMenuToggle.hidden, false);
});

test("a signed-in Community profile without an avatar shows the account-name initial in its frame", async () => {
    const harness = createHarness(async () => ({
        ok: true,
        async json() { return { success: true, connected: true, avatarUrl: null, avatarInitial: "A" }; }
    }), Promise.resolve({ connected: true }), true);
    await flush();
    assert.equal(harness.avatar.hidden, true);
    assert.equal(harness.avatar.src, "");
    assert.equal(harness.avatarFallback.hidden, false);
    assert.equal(harness.accountMenuToggle.hidden, false, "the fallback avatar remains able to open the menu");
    assert.equal(harness.avatarInitial.textContent, "A");
});

test("session changes and returning to the page refresh the avatar without adding login prompts", async () => {
    let calls = 0;
    const harness = createHarness(async () => {
        calls += 1;
        return { ok: false, status: 401 };
    });
    await flush();
    harness.channelListeners.message();
    harness.listeners.pageshow();
    await flush();
    assert.equal(calls, 2, "the first pending refresh is superseded by the later lifecycle refresh");
    const navbarMarkup = pageSource.match(/<nav class="navbar"[\s\S]*?<\/nav>/)?.[0] || "";
    assert.match(navbarMarkup, /site-account-avatar/);
    assert.doesNotMatch(navbarMarkup, /(?:sign in|log in|login prompt)/i);
    assert.match(pageSource, /site-account-avatar\.js\?v=/);
});

test("homepage, About, and Community place a silent avatar slot before the menu control", () => {
    const pages = [
        { source: pageSource, name: "homepage", hasFallback: false },
        { source: aboutPageSource, name: "About", hasFallback: false },
        { source: rootCommunityPageSource, name: "Community root", hasFallback: true },
        { source: communityPageSource, name: "Protected Community", hasFallback: true }
    ];
    for (const { source, name, hasFallback } of pages) {
        const navbar = source.match(/<nav\b[^>]*>[\s\S]*?<\/nav>/)?.[0] || "";
        assert.match(navbar, /<img[^>]*class="site-account-avatar"[^>]*id="siteAccountAvatar"[^>]*aria-hidden="true"[^>]*hidden>/, `${name} has a hidden avatar slot`);
        assert.match(navbar, /site-account-avatar[\s\S]*?<button[^>]*class="menu-btn"/, `${name} places avatar before the menu button`);
        assert.match(source, /script\/site-account-avatar\.js\?v=/, `${name} loads the shared avatar client`);
        if (hasFallback) {
            assert.match(navbar, /<div class="site-account-avatar-fallback" id="siteAccountAvatarFallback"[^>]*hidden><span id="siteAccountAvatarInitial"[^>]*>S<\/span><\/div>/, `${name} includes a hidden initial frame`);
            assert.match(source, /\.site-account-avatar-fallback\s*\{/);
            assert.match(source, /site-account-avatar\.js\?v=20261222-avatar-pending-fallback-v1/);
        } else {
            assert.doesNotMatch(navbar, /siteAccountAvatarFallback/, `${name} keeps the original image-only avatar slot`);
        }
    }
    assert.match(communityPageSource, /script\/site-account-avatar\.js\?v=[^" ]+" defer/, "Community runs the avatar client after parsing the navigation");
});

test("avatar lookup waits for the account language authorization handoff to finish", async () => {
    let finishSync;
    let calls = 0;
    const syncReady = new Promise(resolve => { finishSync = resolve; });
    const harness = createHarness(async () => {
        calls += 1;
        return { ok: false, status: 401 };
    }, syncReady, true);
    assert.equal(harness.avatarFallback.hidden, false, "the navbar is not blank while authorization is pending");
    await Promise.resolve();
    assert.equal(calls, 0);
    finishSync({ connected: true });
    await flush();
    assert.equal(calls, 1);
    assert.equal(harness.avatar.hidden, true);
    assert.equal(harness.avatarFallback.hidden, true, "the fallback clears after the endpoint confirms there is no session");
});
