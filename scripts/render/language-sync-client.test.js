const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../language-sync.js"), "utf8");
const dictionaryDirectory = path.resolve(__dirname, "../../resource/language");
const AUTO_ATTEMPT_KEY = "wkjasdka-language-sync-auto-attempt-v1";
const AUTO_DISABLED_KEY = "wkjasdka-language-sync-auto-disabled-v1";

function createStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        getItem(key) { return values.has(key) ? values.get(key) : null; },
        setItem(key, value) { values.set(key, String(value)); },
        removeItem(key) { values.delete(key); },
        values
    };
}

function createElement() {
    const listeners = new Map();
    return {
        dataset: {},
        textContent: "",
        hidden: false,
        disabled: false,
        addEventListener(type, callback) { listeners.set(type, callback); },
        async dispatch(type, event = {}) {
            const listener = listeners.get(type);
            if (listener) return listener({ preventDefault() {}, ...event });
        }
    };
}

function response(status, body) {
    return {
        ok: status >= 200 && status < 300,
        status,
        async json() { return body; }
    };
}

function createClient({
    hash = "",
    localValues = {},
    preferences = { success: true, connected: false, primaryLocale: null },
    exchange = { success: true },
    preferenceStatus = 200,
    exchangeStatus = 201,
    deleteResult = { success: true, connected: false }
} = {}) {
    const elements = {
        accountLanguageSyncButton: createElement(),
        accountLanguageSyncLabel: createElement(),
        accountLanguageSyncHelp: createElement(),
        accountLanguageSyncStatus: createElement()
    };
    const localStorage = createStorage(localValues);
    const calls = [];
    const location = {
        hash,
        pathname: "/",
        search: "",
        assigned: [],
        assign(url) { this.assigned.push(url); }
    };
    const window = {
        location,
        localStorage,
        history: {
            state: null,
            replaceState(_state, _title, url) {
                const parsed = new URL(url, "https://liuyanlin.wkjasdka.net");
                location.pathname = parsed.pathname;
                location.search = parsed.search;
                location.hash = parsed.hash;
            }
        },
        SiteI18n: {
            apply() {},
            async setLocale(locale) { this.locale = locale; }
        }
    };
    const document = { getElementById(id) { return elements[id] || null; } };
    const fetch = async (url, options = {}) => {
        calls.push({ url: String(url), options });
        if (String(url).endsWith("/preferences")) return response(preferenceStatus, preferences);
        if (String(url).endsWith("/exchange")) return response(exchangeStatus, exchange);
        if (options.method === "DELETE") return response(200, deleteResult);
        throw new Error(`Unexpected request: ${url}`);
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
    return { window, elements, calls, localStorage, ready: window.WkjasdkaLanguageSync.ready };
}

test("automatically starts one top-level sync when the account is not connected", async () => {
    const client = createClient();
    const result = await client.ready;
    assert.equal(result.connected, false);
    assert.equal(result.primaryLocale, null);
    assert.deepEqual(client.window.location.assigned, ["/language/sync/start"]);
    assert.equal(client.localStorage.getItem(AUTO_ATTEMPT_KEY), "1");
    assert.equal(client.elements.accountLanguageSyncButton.disabled, false);
});

test("does not auto-redirect again after a previous attempt or explicit disconnect", async () => {
    const attempted = createClient({ localValues: { [AUTO_ATTEMPT_KEY]: "1" } });
    await attempted.ready;
    assert.deepEqual(attempted.window.location.assigned, []);

    const optedOut = createClient({ localValues: { [AUTO_DISABLED_KEY]: "1" } });
    await optedOut.ready;
    assert.deepEqual(optedOut.window.location.assigned, []);
});

test("offers a manual retry after the automatic attempt is guarded", async () => {
    const client = createClient({ localValues: { [AUTO_ATTEMPT_KEY]: "1", [AUTO_DISABLED_KEY]: "1" } });
    await client.ready;
    await client.elements.accountLanguageSyncButton.dispatch("click");
    assert.deepEqual(client.window.location.assigned, ["/language/sync/start"]);
    assert.equal(client.localStorage.getItem(AUTO_ATTEMPT_KEY), "1");
    assert.equal(client.localStorage.getItem(AUTO_DISABLED_KEY), null);
});

test("exchanges a callback and loads the account primary locale without starting another redirect", async () => {
    const code = "a".repeat(64);
    const state = "b".repeat(43);
    const client = createClient({
        hash: `#wkjasdka_language_code=${code}&state=${state}`,
        localValues: { [AUTO_ATTEMPT_KEY]: "1" },
        preferences: { success: true, connected: true, primaryLocale: "zh-CN" }
    });
    const result = await client.ready;
    assert.equal(result.connected, true);
    assert.equal(result.primaryLocale, "zh-CN");
    assert.deepEqual(client.window.location.assigned, []);
    assert.equal(client.window.location.hash, "");
    assert.equal(client.localStorage.getItem(AUTO_ATTEMPT_KEY), null);
    assert.equal(client.calls.filter(call => call.url.endsWith("/exchange")).length, 1);
    assert.equal(JSON.parse(client.calls[0].options.body).state, state);
});

test("a failed callback is shown and never causes an automatic redirect loop", async () => {
    const code = "c".repeat(64);
    const state = "d".repeat(43);
    const client = createClient({
        hash: `#wkjasdka_language_code=${code}&state=${state}`,
        localValues: { [AUTO_ATTEMPT_KEY]: "1" },
        exchangeStatus: 401,
        exchange: { success: false }
    });
    await client.ready;
    assert.deepEqual(client.window.location.assigned, []);
    assert.equal(client.elements.accountLanguageSyncStatus.hidden, false);
    assert.equal(client.elements.accountLanguageSyncStatus.dataset.i18n, "accountLanguageSyncFailed");
    assert.equal(client.localStorage.getItem(AUTO_ATTEMPT_KEY), "1");
});

test("a preferences network failure falls back without redirecting into a login loop", async () => {
    const client = createClient({ preferenceStatus: 503, preferences: { success: false } });
    await client.ready;
    assert.deepEqual(client.window.location.assigned, []);
    assert.equal(client.elements.accountLanguageSyncStatus.dataset.i18n, "accountLanguageSyncFailed");
});

test("disconnect persists an opt-out so a later page load does not reconnect automatically", async () => {
    const client = createClient({
        preferences: { success: true, connected: true, primaryLocale: "zh-CN" }
    });
    await client.ready;
    await client.elements.accountLanguageSyncButton.dispatch("click");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(client.localStorage.getItem(AUTO_DISABLED_KEY), "1");
    assert.equal(client.window.SiteI18n.locale, "en");

    const nextPage = createClient({
        localValues: Object.fromEntries(client.localStorage.values),
        preferences: { success: true, connected: false, primaryLocale: null }
    });
    await nextPage.ready;
    assert.deepEqual(nextPage.window.location.assigned, []);
});

test("all eight home dictionaries retain the complete account-language UI key set", () => {
    const requiredKeys = [
        "accountLanguageSyncButton",
        "accountLanguageSyncHelp",
        "accountLanguageSyncConnected",
        "accountLanguageDisconnectButton",
        "accountLanguageSyncDisconnected",
        "accountLanguageSyncFailed"
    ];
    const files = fs.readdirSync(dictionaryDirectory).filter(name => name.endsWith(".json"));
    assert.equal(files.length, 8);
    for (const file of files) {
        const dictionary = JSON.parse(fs.readFileSync(path.join(dictionaryDirectory, file), "utf8"));
        for (const key of requiredKeys) assert.ok(dictionary.home[key], `${file} is missing home.${key}`);
    }
});
