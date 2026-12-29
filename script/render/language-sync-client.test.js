const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../language-sync.js"), "utf8");
const homepage = fs.readFileSync(path.resolve(__dirname, "../../wkjasdka.html"), "utf8");
const aboutPage = fs.readFileSync(path.resolve(__dirname, "../../about.html"), "utf8");
const communityPage = fs.readFileSync(path.resolve(__dirname, "_protected/community.html"), "utf8");
const publicCommunityPage = fs.readFileSync(path.resolve(__dirname, "../../community.html"), "utf8");
const resourceButtonPage = fs.readFileSync(path.resolve(__dirname, "../../resource/template/button.html"), "utf8");
const resourceLoadingPage = fs.readFileSync(path.resolve(__dirname, "../../resource/template/loading animation.html"), "utf8");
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

function createStorage() {
    const values = new Map();
    return {
        getItem(key) { return values.has(key) ? values.get(key) : null; },
        setItem(key, value) { values.set(key, String(value)); },
        values
    };
}

function createClient({
    url = "https://liuyanlin.wkjasdka.net/",
    preferences = { success: true, connected: false, signedIn: true, primaryLocale: null, appearancePreference: null },
    exchangeStatus = 201,
    preferenceStatus = 200,
    autoConnect = true,
    manualOnly = false
} = {}) {
  let currentUrl = new URL(url);
  const assigned = [];
  const calls = [];
  const intervals = [];
  const dispatchedEvents = [];
  const windowListeners = new Map();
  const documentListeners = new Map();
  const localStorage = createStorage();
  const sessionStorage = createStorage();
  const location = {
        get href() { return currentUrl.href; },
        get origin() { return currentUrl.origin; },
        get hostname() { return currentUrl.hostname; },
        get pathname() { return currentUrl.pathname; },
        get search() { return currentUrl.search; },
    get hash() { return currentUrl.hash; },
    assigned,
    reloadCount: 0,
    replaced: [],
    assign(target) { assigned.push(target); },
    replace(target) { this.replaced.push(target); },
    reload() { this.reloadCount += 1; }
  };
  const window = {
    location,
    localStorage,
    sessionStorage,
    CustomEvent: class CustomEvent { constructor(type, options = {}) { this.type = type; this.detail = options.detail; } },
    SiteI18n: { locale: "en" },
    setInterval(callback, delay) { intervals.push({ callback, delay }); return intervals.length; },
    addEventListener(type, handler) {
      const listeners = windowListeners.get(type) || [];
      listeners.push(handler);
      windowListeners.set(type, listeners);
    },
    dispatchEvent(event) {
      dispatchedEvents.push(event);
      for (const handler of windowListeners.get(event.type) || []) handler(event);
    },
    history: {
            state: null,
            replaceState(_state, _title, target) {
                currentUrl = new URL(target, currentUrl);
            }
    }
  };
  const document = {
    currentScript: { dataset: { autoConnect: autoConnect ? "true" : "false", manualOnly: manualOnly ? "true" : "false" } },
    hidden: false,
    documentElement: { lang: "en-GB" },
    addEventListener(type, handler) { documentListeners.set(type, handler); },
    getElementById() { return null; }
    };
    const fetch = async (urlValue, options = {}) => {
        calls.push({ url: String(urlValue), options });
        if (String(urlValue).endsWith("/preferences")) return response(preferenceStatus, preferences);
        if (String(urlValue).endsWith("/exchange")) return response(exchangeStatus, { success: exchangeStatus < 400 });
        if (String(urlValue).endsWith("/primary") && options.method === "PUT") {
            const { locale } = JSON.parse(options.body);
            preferences.primaryLocale = locale;
            return response(200, { success: true, primaryLocale: locale, additionalLocales: [] });
        }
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
  return { window, calls, intervals, localStorage, sessionStorage, documentListeners, dispatchedEvents, ready: window.WkjasdkaLanguageSync.ready };
}

test("automatically starts one top-level sync without requiring any visible UI", async () => {
    const client = createClient();
    const result = await client.ready;
    assert.equal(result.connected, false);
    assert.equal(result.primaryLocale, null);
    assert.equal(result.appearancePreference, null);
    assert.deepEqual(client.window.location.assigned, ["/language/sync/start"]);
    assert.equal(client.calls.length, 1);
    assert.ok(client.calls[0].url.endsWith("/preferences"));
    assert.equal(client.calls[0].options.credentials, "include");
    assert.equal(client.calls[0].url, "https://liuyanlin.wkjasdka.net/api/wkjasdka-language-sync/preferences");
});

test("automatic language connection never navigates non-main subdomains to a missing endpoint", async () => {
    for (const url of ["https://sponsor.wkjasdka.net/", "https://about.wkjasdka.net/", "https://future.wkjasdka.net/new-page", "https://nested.future.wkjasdka.net/"]) {
        const client = createClient({ url, autoConnect: true });
        await client.ready;
        assert.deepEqual(client.window.location.assigned, [], url);
        assert.equal(client.window.location.href, url);
    }
});

test("signed-out visitors never start the language sync", async () => {
    const client = createClient({ preferences: { success: true, connected: false, signedIn: false, primaryLocale: null, appearancePreference: null } });
    const result = await client.ready;
    assert.equal(result.connected, false);
    assert.equal(result.signedIn, false);
    assert.deepEqual(client.window.location.assigned, []);
    assert.equal(client.window.location.href, "https://liuyanlin.wkjasdka.net/");
    assert.equal(client.calls.length, 1);
});

test("a preferences response without signedIn does not start the sync", async () => {
    const client = createClient({ preferences: { success: true, connected: false, primaryLocale: null, appearancePreference: null } });
    await client.ready;
    assert.deepEqual(client.window.location.assigned, []);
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

test("connected pages poll the account language and refresh after a remote primary-language change", async () => {
    const preferences = { success: true, connected: true, signedIn: true, primaryLocale: "en", appearancePreference: "dark" };
    const client = createClient({ preferences, autoConnect: false });
    const result = await client.ready;
    assert.equal(result.connected, true);
    assert.equal(result.appearancePreference, "dark");
    assert.equal(client.localStorage.getItem("wkjasdka-dark-mode"), null, "the site no longer caches account appearance in localStorage");
    assert.deepEqual(client.dispatchedEvents.filter(event => event.type === "wkjasdka:theme-preference-change").map(event => event.detail.preference), ["dark"]);
    assert.equal(client.intervals.length, 1, "connected sites immediately monitor both account preferences");

    client.window.dispatchEvent({ type: "site:languagechange", detail: { locale: "en" } });
    assert.equal(client.intervals.length, 1);
    assert.equal(client.intervals[0].delay, 15_000);
    assert.ok(client.documentListeners.has("visibilitychange"));

    await client.intervals[0].callback();
    assert.equal(client.window.location.reloadCount, 0, "unchanged primary locale must not reload");
    preferences.primaryLocale = "fr";
    preferences.appearancePreference = "light";
    await client.intervals[0].callback();

    assert.equal(client.localStorage.getItem("wkjasdka-dark-mode"), null);
    assert.deepEqual(client.dispatchedEvents.filter(event => event.type === "wkjasdka:theme-preference-change").map(event => event.detail.preference), ["dark", "light"]);
    assert.equal(client.window.location.reloadCount, 1);
    assert.equal(client.localStorage.getItem("wkjasdka-language-v2"), "fr");
    assert.equal(client.sessionStorage.getItem("wkjasdka-language-v2-session"), "fr");
});

test("Community manual-only pages do not fetch account preferences or poll for changes", async () => {
    const client = createClient({
        preferences: { success: true, connected: true, primaryLocale: "en", appearancePreference: "dark" },
        autoConnect: false,
        manualOnly: true
    });
    const result = await client.ready;
    assert.equal(result.connected, false);
    assert.equal(result.primaryLocale, null);
    assert.equal(result.appearancePreference, null);
    assert.equal(client.calls.length, 0, "Community must not read current SpecialGo preferences during page load");
    assert.equal(client.intervals.length, 0, "Community must not schedule background preference polling");

    client.window.dispatchEvent({ type: "site:languagechange", detail: { locale: "en" } });
    assert.equal(client.intervals.length, 0, "language events must not start a remote preference monitor");
    assert.equal(client.window.location.reloadCount, 0);
});

test("About subdomain reads account language from the main-site API with credentials", async () => {
    const client = createClient({
        url: "https://about.wkjasdka.net/",
        preferences: { success: true, connected: true, primaryLocale: "fr", appearancePreference: "system" },
        autoConnect: false
    });
    const result = await client.ready;
    assert.equal(result.connected, true);
    assert.equal(result.primaryLocale, "fr");
    assert.equal(result.appearancePreference, "system");
    assert.equal(client.calls[0].url, "https://liuyanlin.wkjasdka.net/api/wkjasdka-language-sync/preferences");
    assert.equal(client.calls[0].options.credentials, "include");
    assert.deepEqual(client.window.location.assigned, []);
});

test("first connect without an account language keeps and records the site's language", async () => {
    const client = createClient({
        preferences: { success: true, connected: true, signedIn: true, primaryLocale: null, appearancePreference: "system" },
        autoConnect: false
    });
    client.localStorage.setItem("wkjasdka-language-v2", "zh-CN");
    const result = await client.ready;
    assert.equal(result.primaryLocale, "zh-CN");
    assert.equal(client.window.location.reloadCount, 0, "the visitor's language must not be replaced by a default");
    const put = client.calls.find(call => call.url.endsWith("/primary"));
    assert.ok(put, "the chosen language is stored on the account");
    assert.equal(put.options.method, "PUT");
    assert.equal(put.options.credentials, "include");
    assert.deepEqual(JSON.parse(put.options.body), { locale: "zh-CN" });

    // A stored language outside the account set is never sent.
    const unknown = createClient({
        preferences: { success: true, connected: true, signedIn: true, primaryLocale: null, appearancePreference: "system" },
        autoConnect: false
    });
    unknown.localStorage.setItem("wkjasdka-language-v2", "ja");
    await unknown.ready;
    assert.equal(unknown.calls.some(call => call.url.endsWith("/primary")), false);
});

test("a language picked while connected is saved as the account language", async () => {
    const client = createClient({
        preferences: { success: true, connected: true, signedIn: true, primaryLocale: "en", appearancePreference: "system" },
        autoConnect: false
    });
    await client.ready;
    client.window.dispatchEvent({ type: "site:languagechange", detail: { locale: "zh-CN", userInitiated: true } });
    await new Promise(resolve => setTimeout(resolve, 0));
    const put = client.calls.find(call => call.url.endsWith("/primary"));
    assert.ok(put, "explicit choice is stored on the account");
    assert.deepEqual(JSON.parse(put.options.body), { locale: "zh-CN" });

    // Programmatic application of the account language never writes back.
    const passive = createClient({
        preferences: { success: true, connected: true, signedIn: true, primaryLocale: "en", appearancePreference: "system" },
        autoConnect: false
    });
    await passive.ready;
    passive.window.dispatchEvent({ type: "site:languagechange", detail: { locale: "fr", userInitiated: false } });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(passive.calls.some(call => call.url.endsWith("/primary")), false);
});

test("signed-out visitors never write an account language", async () => {
    const client = createClient({ preferences: { success: true, connected: false, signedIn: true, primaryLocale: null, appearancePreference: null } });
    await client.ready;
    client.window.dispatchEvent({ type: "site:languagechange", detail: { locale: "zh-CN", userInitiated: true } });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(client.calls.some(call => call.url.endsWith("/primary")), false);
});

test("the home page loads language-sync in the head to clear callback URL data early", () => {
    const head = homepage.slice(0, homepage.indexOf("</head>"));
    const body = homepage.slice(homepage.indexOf("<body"));
    assert.match(head, /<script src="\.\/script\/language-sync\.js\?v=/);
    assert.doesNotMatch(body, /<script src="\.\/script\/language-sync\.js\?v=/);
});

test("the home page cache-busts the head-loaded sync script so updated cleanup logic is fetched", () => {
    const head = homepage.slice(0, homepage.indexOf("</head>"));
    assert.match(head, /language-sync\.js\?v=20261228-origin-sync-v2" data-auto-connect="false"/);
    assert.doesNotMatch(head, /__wkjasdkaLanguageSyncSkippedReturn/);
});

const signInCheckSource = fs.readFileSync(path.join(__dirname, "../language-signin-check.js"), "utf8");

function runSignInCheck({ origin = "https://liuyanlin.wkjasdka.net", pathname = "/", search = "", hash = "", referrer = "", userAgent = "Mozilla/5.0 (iPhone) CriOS/159",
    cookieEnabled = true, stored = null, webdriver = false } = {}) {
    const values = new Map();
    if (stored !== null) values.set("wkjasdka-language-signin-check-v1", String(stored));
    const replaced = [];
    const location = { origin, pathname, search, hash, replace(url) { replaced.push(url); } };
    const window = {
        location,
        localStorage: {
            getItem(key) { return values.has(key) ? values.get(key) : null; },
            setItem(key, value) { values.set(key, String(value)); }
        }
    };
    const document = { referrer };
    const navigator = { userAgent, cookieEnabled, webdriver };
    vm.runInNewContext(signInCheckSource, { window, document, location, navigator, URLSearchParams, encodeURIComponent, Number, Date, Set });
    return { replaced, values };
}

test("sign-in check redirects once through the first-party language SSO before the page paints", () => {
    const first = runSignInCheck({ pathname: "/", search: "?utm=1" });
    assert.deepEqual(first.replaced, ["/language/sync/start?check=1&return=%2F%3Futm%3D1"]);
    assert.ok(Number(first.values.get("wkjasdka-language-signin-check-v1")) > 0);
    const community = runSignInCheck({ pathname: "/community", search: "?tab=friend" });
    assert.deepEqual(community.replaced, ["/language/sync/start?check=1&return=%2Fcommunity%3Ftab%3Dfriend"]);
    const about = runSignInCheck({ pathname: "/about.html" });
    assert.deepEqual(about.replaced, ["/language/sync/start?check=1&return=%2Fabout.html"]);
});

test("non-main subdomains never start the main-origin sign-in check or write its throttle", () => {
    for (const origin of ["https://sponsor.wkjasdka.net", "https://about.wkjasdka.net", "https://example.wkjasdka.net", "http://liuyanlin.wkjasdka.net"]) {
        for (const pathname of ["/", "/index.html", "/about.html"]) {
            const result = runSignInCheck({ origin, pathname, search: "?ref=test", referrer: "https://account.specialgo.net/" });
            assert.deepEqual(result.replaced, [], `${origin}${pathname} must remain on its own page`);
            assert.equal(result.values.has("wkjasdka-language-signin-check-v1"), false, `${origin} must not write a check timestamp`);
        }
    }
});

test("sign-in check is throttled, skipped for its own redirects, bots, and non-sync pages", () => {
    assert.deepEqual(runSignInCheck({ stored: Date.now() - 60_000 }).replaced, []);
    assert.deepEqual(runSignInCheck({ stored: Date.now() - 11 * 60_000 }).replaced.length, 1);
    assert.deepEqual(runSignInCheck({ hash: "#wkjasdka_language_code=abc&state=def" }).replaced, []);
    assert.deepEqual(runSignInCheck({ hash: "#wkjasdka_language_sync=skipped" }).replaced, []);
    assert.deepEqual(runSignInCheck({ search: "?wkjasdka_language_sync=skipped" }).replaced, []);
    assert.deepEqual(runSignInCheck({ pathname: "/other.html" }).replaced, []);
    assert.deepEqual(runSignInCheck({ userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1)" }).replaced, []);
    assert.deepEqual(runSignInCheck({ webdriver: true }).replaced, []);
    assert.deepEqual(runSignInCheck({ cookieEnabled: false }).replaced, []);
});

test("a visit coming from specialgo.net skips the throttle so a fresh sign-in syncs right away", () => {
    const result = runSignInCheck({ stored: Date.now() - 30_000, referrer: "https://account.specialgo.net/" });
    assert.deepEqual(result.replaced, ["/language/sync/start?check=1&return=%2F"]);
    assert.deepEqual(runSignInCheck({ stored: Date.now() - 30_000, referrer: "https://evil-specialgo.net/" }).replaced, []);
});

test("homepage, About, and Community run the sign-in check before language-sync", () => {
    for (const page of [homepage, aboutPage, publicCommunityPage]) {
        const checkIndex = page.indexOf("script/language-signin-check.js?v=");
        const syncIndex = page.indexOf("script/language-sync.js?v=");
        assert.ok(checkIndex > -1 && syncIndex > checkIndex, "check script precedes language-sync");
        assert.ok(checkIndex < page.indexOf("</head>"), "check script is in the head");
    }
});

test("about and Community pages use the shared watcher without starting a sign-in redirect", async () => {
    const aboutClient = createClient({ autoConnect: false });
    await aboutClient.ready;
    assert.deepEqual(aboutClient.window.location.assigned, []);

    assert.match(homepage, /script\/language-sync\.js\?v=[^" ]+/);
    assert.match(aboutPage, /script\/language-sync\.js\?v=[^" ]+" data-auto-connect="false"/);
    assert.match(communityPage, /script\/language-sync\.js\?v=[^" ]+" data-auto-connect="false" data-manual-only="true"/);
    assert.match(publicCommunityPage, /script\/language-sync\.js\?v=[^" ]+" data-auto-connect="false" data-manual-only="true"/);
    assert.match(resourceButtonPage, /script\/language-sync\.js\?v=[^" ]+" data-auto-connect="false"/);
    assert.match(resourceLoadingPage, /script\/language-sync\.js\?v=[^" ]+" data-auto-connect="false"/);
    assert.match(aboutPage, /window\.WkjasdkaLanguageSync \? window\.WkjasdkaLanguageSync\.ready/);
    assert.match(communityPage, /await window\.WkjasdkaLanguageSync\.ready/);
    assert.match(aboutPage, /initialLocale: sync\.primaryLocale, persistInitialLocale: true/);
    assert.match(communityPage, /const initialLocale = communityLocale \|\| \(sync && sync\.connected \? sync\.primaryLocale : null\)/);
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

test("state-only callbacks owned by another page are preserved", async () => {
    const state = "s".repeat(43);
    const ticket = "a".repeat(64);
    const fragments = [
        `sponsor_badge_ticket=${ticket}&state=${state}`,
        `sponsor_session=1&state=${state}`,
        `sponsor_badge_auth=required&state=${state}`
    ];
    for (const fragment of fragments) {
        const client = createClient({
            url: `https://sponsor.wkjasdka.net/?sponsor_return_version=20261229-sponsor-state-fragment-v1#${fragment}`,
            autoConnect: false
        });
        await client.ready;
        assert.equal(client.window.location.hash, `#${fragment}`);
        assert.equal(client.calls.some(call => call.url.endsWith("/exchange")), false);
        assert.deepEqual(client.window.location.assigned, []);
    }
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
    assert.match(homepage, /script\/language-sync\.js\?v=/);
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


test("Wkjasdka pages use account theme events and no legacy theme localStorage compatibility", () => {
    for (const page of [homepage, aboutPage, communityPage, publicCommunityPage, resourceButtonPage, resourceLoadingPage]) {
        assert.doesNotMatch(page, /wkjasdka-dark-mode/);
        assert.doesNotMatch(page, /event\.key === themeKey/);
        assert.match(page, /wkjasdka:theme-preference-change/);
    }
    assert.doesNotMatch(source, /wkjasdka-dark-mode|THEME_STORAGE_KEY/);
    assert.doesNotMatch(source, /localStorage\.setItem\(THEME_STORAGE_KEY/);
});

test("post-login sync: exchange with a return target continues to /community.html", async () => {
    const code = "a".repeat(64);
    const state = "s".repeat(43);
    const client = createClient({
        url: `https://liuyanlin.wkjasdka.net/#wkjasdka_language_code=${code}&state=${state}&wkjasdka_language_return=%2Fcommunity.html`,
        manualOnly: true
    });
    await client.ready;
    assert.equal(client.calls.filter(call => call.url.endsWith("/exchange")).length, 1);
    assert.deepEqual(client.window.location.replaced, ["/community.html"]);
    assert.equal(client.window.location.hash, "");
});

test("post-login sync: signed-out skipped marker continues to the return target without any request", async () => {
    const client = createClient({
        url: "https://liuyanlin.wkjasdka.net/#wkjasdka_language_sync=skipped&wkjasdka_language_return=%2Fcommunity.html",
        autoConnect: false,
        manualOnly: true
    });
    const result = await client.ready;
    assert.equal(result.connected, false);
    assert.deepEqual(client.window.location.replaced, ["/community.html"]);
    assert.equal(client.calls.length, 0);
    assert.equal(client.window.location.hash, "");
});

test("post-login sync: foreign, control-character or same-page return targets are ignored", async () => {
    for (const bad of ["%2F%2Fevil.example%2Fcommunity.html", "https%3A%2F%2Fevil.example%2F", "%2Fcommunity%2500.html"]) {
        const client = createClient({
            url: `https://liuyanlin.wkjasdka.net/#wkjasdka_language_sync=skipped&wkjasdka_language_return=${bad}`,
            autoConnect: false,
            manualOnly: true
        });
        await client.ready;
        assert.deepEqual(client.window.location.replaced, [], bad);
    }
    const samePage = createClient({
        url: "https://liuyanlin.wkjasdka.net/#wkjasdka_language_code=" + "a".repeat(64) + "&state=" + "s".repeat(43) + "&wkjasdka_language_return=%2F",
        manualOnly: true
    });
    await samePage.ready;
    assert.deepEqual(samePage.window.location.replaced, []);
});
