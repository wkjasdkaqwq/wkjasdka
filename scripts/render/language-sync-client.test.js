const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../language-sync.js"), "utf8");
const homepage = fs.readFileSync(path.resolve(__dirname, "../../wkjasdka.html"), "utf8");
const dictionaryDirectory = path.resolve(__dirname, "../../resource/language");
const REMOVED_UI_KEYS = [
    "accountLanguageSyncButton",
    "accountLanguageSyncHelp",
    "accountLanguageSyncConnected",
    "accountLanguageDisconnectButton",
    "accountLanguageSyncDisconnected",
    "accountLanguageSyncFailed"
];

function response(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        async json() { return body; }
    };
}

function createClient({
    url = "https://liuyanlin.wkjasdka.net/",
    preferences = { success: true, connected: false, primaryLocale: null },
    exchangeStatus = 201,
    preferenceStatus = 200
} = {}) {
    let currentUrl = new URL(url);
    const assigned = [];
    const calls = [];
    const location = {
        get href() { return currentUrl.href; },
        get pathname() { return currentUrl.pathname; },
        get search() { return currentUrl.search; },
        get hash() { return currentUrl.hash; },
        assigned,
        assign(target) { assigned.push(target); }
    };
    const window = {
        location,
        history: {
            state: null,
            replaceState(_state, _title, target) {
                currentUrl = new URL(target, currentUrl);
            }
        }
    };
    const document = {
        getElementById() { return null; }
    };
    const fetch = async (urlValue, options = {}) => {
        calls.push({ url: String(urlValue), options });
        if (String(urlValue).endsWith("/preferences")) return response(preferenceStatus, preferences);
        if (String(urlValue).endsWith("/exchange")) return response(exchangeStatus, { success: exchangeStatus < 400 });
        throw new Error(`Unexpected request: ${urlValue}`);
    };
    const context = {
        window,
        document,
        fetch,
        URL,
        URLSearchParams,
        AbortSignal: { timeout() { return {}; } }
    };
    vm.runInNewContext(source, context, { filename: "language-sync.js" });
    return { window, calls, ready: window.WkjasdkaLanguageSync.ready };
}

test("automatically starts one top-level sync without requiring any visible UI", async () => {
    const client = createClient();
    const result = await client.ready;
    assert.equal(result.connected, false);
    assert.equal(result.primaryLocale, null);
    assert.deepEqual(client.window.location.assigned, ["/language/sync/start"]);
    assert.equal(client.calls.length, 1);
    assert.ok(client.calls[0].url.endsWith("/preferences"));
});

test("a signed-out return marker is removed and prevents another authorization redirect", async () => {
    const client = createClient({
        url: "https://liuyanlin.wkjasdka.net/?wkjasdka_language_sync=skipped"
    });
    const result = await client.ready;
    assert.equal(result.connected, false);
    assert.equal(result.primaryLocale, null);
    assert.deepEqual(client.window.location.assigned, []);
    assert.equal(client.window.location.href, "https://liuyanlin.wkjasdka.net/");
});

test("automatic sync remains available on a later independent page visit", async () => {
    const client = createClient();
    await client.ready;
    assert.deepEqual(client.window.location.assigned, ["/language/sync/start"]);
});

test("exchanges the PKCE callback and returns the connected account primary locale", async () => {
    const code = "a".repeat(64);
    const state = "b".repeat(43);
    const client = createClient({
        url: `https://liuyanlin.wkjasdka.net/#wkjasdka_language_code=${code}&state=${state}`,
        preferences: { success: true, connected: true, primaryLocale: "zh-CN" }
    });
    const result = await client.ready;
    assert.equal(result.connected, true);
    assert.equal(result.primaryLocale, "zh-CN");
    assert.equal(client.window.location.hash, "");
    assert.deepEqual(client.window.location.assigned, []);
    const exchange = client.calls.find(call => call.url.endsWith("/exchange"));
    assert.ok(exchange);
    assert.equal(JSON.parse(exchange.options.body).state, state);
    assert.equal(client.calls.filter(call => call.url.endsWith("/preferences")).length, 1);
});

test("a failed callback does not trigger a second redirect", async () => {
    const code = "c".repeat(64);
    const state = "d".repeat(43);
    const client = createClient({
        url: `https://liuyanlin.wkjasdka.net/#wkjasdka_language_code=${code}&state=${state}`,
        exchangeStatus: 401
    });
    await client.ready;
    assert.deepEqual(client.window.location.assigned, []);
    assert.equal(client.window.location.hash, "");
});

test("a preferences network failure falls back silently without redirecting to login", async () => {
    const client = createClient({
        preferenceStatus: 503,
        preferences: { success: false }
    });
    const result = await client.ready;
    assert.equal(result.connected, false);
    assert.equal(result.primaryLocale, null);
    assert.deepEqual(client.window.location.assigned, []);
});

test("homepage contains no account-language button, status, hint, or related UI styling", () => {
    for (const removedText of [
        "accountLanguageSyncButton",
        "accountLanguageSyncHelp",
        "accountLanguageSyncStatus",
        "Retry account language sync",
        "This site briefly checks your SpecialGo sign-in status",
        "language-sync-button",
        "language-sync-help",
        "language-sync-status"
    ]) {
        assert.equal(homepage.includes(removedText), false, `homepage still contains ${removedText}`);
    }
    assert.match(homepage, /scripts\/language-sync\.js\?v=/);
});

test("all eight home dictionaries omit the removed account-language UI copy", () => {
    const files = fs.readdirSync(dictionaryDirectory).filter(name => name.endsWith(".json"));
    assert.equal(files.length, 8);
    for (const file of files) {
        const dictionary = JSON.parse(fs.readFileSync(path.join(dictionaryDirectory, file), "utf8"));
        for (const key of REMOVED_UI_KEYS) {
            assert.equal(Object.hasOwn(dictionary.home, key), false, `${file} still contains home.${key}`);
        }
    }
});
