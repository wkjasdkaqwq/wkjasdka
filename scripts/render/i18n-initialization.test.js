const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../i18n.js"), "utf8");
const dictionaryDirectory = path.resolve(__dirname, "../../resource/language");

function createStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        getItem(key) { return values.has(key) ? values.get(key) : null; },
        setItem(key, value) { values.set(key, String(value)); },
        removeItem(key) { values.delete(key); },
        values
    };
}

async function createI18n({ storedLocale = null, sessionLocale = null } = {}) {
    const translatedElement = {
        nodeType: 1,
        dataset: { i18n: "welcomeLead" },
        textContent: "Welcome to",
        matches() { return true; },
        getAttribute() { return null; },
        setAttribute() {}
    };
    const document = {
        currentScript: { dataset: {}, src: "https://liuyanlin.wkjasdka.net/scripts/i18n.js?v=test" },
        baseURI: "https://liuyanlin.wkjasdka.net/",
        readyState: "complete",
        documentElement: {},
        nodeType: 9,
        querySelector() { return null; },
        querySelectorAll() { return [translatedElement]; },
        addEventListener() {}
    };
    const localStorage = createStorage(storedLocale ? { "wkjasdka-language-v2": storedLocale } : {});
    const sessionStorage = createStorage(sessionLocale ? { "wkjasdka-language-v2-session": sessionLocale } : {});
    const window = {
        location: {
            href: "https://liuyanlin.wkjasdka.net/",
            hostname: "liuyanlin.wkjasdka.net"
        },
        localStorage,
        sessionStorage,
        setTimeout,
        clearTimeout,
        addEventListener() {},
        dispatchEvent() {}
    };
    class CustomEvent {
        constructor(type, options) { this.type = type; this.detail = options?.detail; }
    }
    const context = {
        window,
        document,
        localStorage,
        sessionStorage,
        URL,
        URLSearchParams,
        AbortController,
        TextDecoder,
        CustomEvent,
        console,
        fetch: async url => {
            const parsed = new URL(url);
            const filename = path.basename(parsed.pathname);
            const dictionaryPath = path.join(dictionaryDirectory, filename);
            if (!fs.existsSync(dictionaryPath)) return { ok: false, status: 404 };
            const dictionary = JSON.parse(fs.readFileSync(dictionaryPath, "utf8"));
            return {
                ok: true,
                status: 200,
                headers: { get() { return null; } },
                async json() { return dictionary; }
            };
        }
    };
    vm.runInNewContext(source, context, { filename: "i18n.js" });
    return { i18n: window.SiteI18n, translatedElement, localStorage, sessionStorage };
}

test("an authorized account primary locale overrides stale browser language and becomes the new local value", async () => {
    const { i18n, translatedElement, localStorage, sessionStorage } = await createI18n({
        storedLocale: "en",
        sessionLocale: "fr"
    });
    const locale = await i18n.init({
        namespace: "home",
        defaultLocale: "en",
        initialLocale: "zh-CN",
        persistInitialLocale: true
    });
    assert.equal(locale, "zh-CN");
    assert.equal(i18n.locale, "zh-CN");
    assert.equal(translatedElement.textContent, "欢迎来到");
    assert.equal(localStorage.getItem("wkjasdka-language-v2"), "zh-CN");
    assert.equal(sessionStorage.getItem("wkjasdka-language-v2-session"), "zh-CN");
});

test("without an authorized account locale, existing local preference precedence is unchanged", async () => {
    const { i18n, translatedElement, localStorage } = await createI18n({
        storedLocale: "de",
        sessionLocale: "fr"
    });
    const locale = await i18n.init({ namespace: "home", defaultLocale: "en" });
    assert.equal(locale, "de");
    assert.equal(translatedElement.textContent, "Willkommen auf");
    assert.equal(localStorage.getItem("wkjasdka-language-v2"), "de");
});

test("the homepage can explicitly fall back to English when no SpecialGo account is connected", async () => {
    const { i18n, translatedElement, localStorage } = await createI18n({
        storedLocale: "zh-CN",
        sessionLocale: "fr"
    });
    const locale = await i18n.init({
        namespace: "home",
        defaultLocale: "en",
        initialLocale: "en",
        persistInitialLocale: false
    });
    assert.equal(locale, "en");
    assert.equal(translatedElement.textContent, "Welcome to");
    assert.equal(localStorage.getItem("wkjasdka-language-v2"), "zh-CN");
});
