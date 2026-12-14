const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../..");
const scriptSource = fs.readFileSync(path.join(root, "scripts/site-account-avatar.js"), "utf8");
const pageSource = fs.readFileSync(path.join(root, "wkjasdka.html"), "utf8");
const aboutPageSource = fs.readFileSync(path.join(root, "about.html"), "utf8");
const communityPageSource = fs.readFileSync(path.join(root, "scripts/render/_protected/community.html"), "utf8");

function createHarness(fetchImpl, syncReady = Promise.resolve({ connected: true })) {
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
        getElementById(id) { return id === "siteAccountAvatar" ? avatar : null; },
        addEventListener(type, callback) { documentListeners[type] = callback; }
    };
    vm.runInNewContext(scriptSource, { window, document, URL, Promise });
    return { avatar, listeners, documentListeners, channelListeners };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test("the authenticated homepage loads and reveals the account avatar after the image loads", async () => {
    let request;
    const harness = createHarness((url, options) => {
        request = { url, options };
        return Promise.resolve({
            ok: true,
            async json() { return { success: true, connected: true, avatarUrl: "https://avatars.example.test/user.webp" }; }
        });
    });
    await flush();
    assert.equal(request.url, "https://liuyanlin.wkjasdka.net/api/wkjasdka-language-sync/preferences?includeAvatar=1");
    assert.equal(request.options.credentials, "include");
    assert.equal(request.options.cache, "no-store");
    assert.equal(harness.avatar.hidden, true, "the image stays hidden until its source loads");
    assert.equal(harness.avatar.src, "https://avatars.example.test/user.webp");
    harness.avatar.onload();
    assert.equal(harness.avatar.hidden, false);
});

test("unauthenticated profile responses silently leave the avatar slot empty", async () => {
    let calls = 0;
    const harness = createHarness(async () => {
        calls += 1;
        return { ok: false, status: 401 };
    });
    await flush();
    assert.equal(calls, 1);
    assert.equal(harness.avatar.hidden, true);
    assert.equal(harness.avatar.src, "");
    assert.equal(harness.listeners.login, undefined);
});

test("a signed-in profile without an avatar does not show a placeholder", async () => {
    const harness = createHarness(async () => ({
        ok: true,
        async json() { return { success: true, connected: true, avatarUrl: null }; }
    }));
    await flush();
    assert.equal(harness.avatar.hidden, true);
    assert.equal(harness.avatar.src, "");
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
        { source: pageSource, name: "homepage" },
        { source: aboutPageSource, name: "About" },
        { source: communityPageSource, name: "Community" }
    ];
    for (const { source, name } of pages) {
        const navbar = source.match(/<nav\b[^>]*>[\s\S]*?<\/nav>/)?.[0] || "";
        assert.match(navbar, /<img[^>]*class="site-account-avatar"[^>]*id="siteAccountAvatar"[^>]*aria-hidden="true"[^>]*hidden>/, `${name} has a hidden avatar slot`);
        assert.match(navbar, /site-account-avatar[\s\S]*?<button[^>]*class="menu-btn"/, `${name} places avatar before the menu button`);
        assert.match(source, /scripts\/site-account-avatar\.js\?v=/, `${name} loads the shared avatar client`);
    }
    assert.match(communityPageSource, /scripts\/site-account-avatar\.js\?v=[^" ]+" defer/, "Community runs the avatar client after parsing the navigation");
});

test("avatar lookup waits for the account language authorization handoff to finish", async () => {
    let finishSync;
    let calls = 0;
    const syncReady = new Promise(resolve => { finishSync = resolve; });
    const harness = createHarness(async () => {
        calls += 1;
        return { ok: false, status: 401 };
    }, syncReady);
    await Promise.resolve();
    assert.equal(calls, 0);
    finishSync({ connected: true });
    await flush();
    assert.equal(calls, 1);
    assert.equal(harness.avatar.hidden, true);
});
