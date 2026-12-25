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

async function createI18n({
    storedLocale = null,
    sessionLocale = null,
    automaticTextSource = null,
    initialGate = false,
    failAutomaticLocales = [],
    translateNoTextNode = false,
    hostname = "liuyanlin.wkjasdka.net"
} = {}) {
    const translatedElement = {
        nodeType: 1,
        dataset: { i18n: "welcomeLead" },
        textContent: "Welcome to",
        matches(selector) { return String(selector).includes("[data-i18n]"); },
        getAttribute() { return null; },
        setAttribute() {},
        hasAttribute() { return false; }
    };
    const parentElement = {
        tagName: "P",
        isContentEditable: false,
        getAttribute(name) { return name === "translate" && translateNoTextNode ? "no" : null; },
        closest(selector) { return selector === '[translate="no"]' && translateNoTextNode ? this : null; },
        matches() { return false; },
        hasAttribute() { return false; },
        querySelectorAll() { return []; }
    };
    const textNode = automaticTextSource == null ? null : {
        nodeType: 3,
        nodeValue: automaticTextSource,
        parentElement
    };
    const gateAttributes = new Set(initialGate ? ["data-i18n-pending"] : []);
    const documentElement = {
        lang: "en-GB",
        hasAttribute(name) { return gateAttributes.has(name); },
        removeAttribute(name) { gateAttributes.delete(name); },
        gateAttributes
    };
    const document = {
        currentScript: { dataset: {}, src: "https://liuyanlin.wkjasdka.net/script/i18n.js?v=test" },
        baseURI: "https://liuyanlin.wkjasdka.net/",
        readyState: "complete",
        documentElement,
        nodeType: 9,
        querySelector() { return null; },
        querySelectorAll(selector) {
            return String(selector).includes("[data-i18n]") ? [translatedElement] : [];
        },
        createTreeWalker() {
            const nodes = textNode ? [textNode] : [];
            let index = 0;
            return { nextNode() { return nodes[index++] || null; } };
        },
        addEventListener() {}
    };
    const localStorage = createStorage(storedLocale ? { "wkjasdka-language-v2": storedLocale } : {});
    const sessionStorage = createStorage(sessionLocale ? { "wkjasdka-language-v2-session": sessionLocale } : {});
    const listeners = new Map();
    const window = {
        location: {
            href: "https://liuyanlin.wkjasdka.net/",
            hostname
        },
        localStorage,
        sessionStorage,
        setTimeout,
        clearTimeout,
        addEventListener(type, callback) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(callback);
        },
        emit(type, event) { for (const callback of listeners.get(type) || []) callback(event); },
        dispatchEvent() {},
        MutationObserver: class {
            constructor(callback) { this.callback = callback; window.latestObserver = this; }
            observe(target, options) { this.target = target; this.options = options; }
            disconnect() {}
        }
    };
    class CustomEvent {
        constructor(type, options) { this.type = type; this.detail = options?.detail; }
    }
    const requests = [];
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
        fetch: async (url, options) => {
            requests.push({ url: String(url), options });
            const parsed = new URL(url);
            if (parsed.pathname === "/api/account/language-preferences/primary") return { ok: true };
            const filename = path.basename(parsed.pathname);
            const isAutomatic = parsed.pathname.includes("/user-pages/");
            if (isAutomatic && failAutomaticLocales.includes(filename.replace(/\.json$/, ""))) {
                return { ok: false, status: 404 };
            }
            const dictionaryPath = isAutomatic
                ? path.join(dictionaryDirectory, "user-pages", filename)
                : path.join(dictionaryDirectory, filename);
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
    return {
        i18n: window.SiteI18n,
        translatedElement,
        textNode,
        localStorage,
        sessionStorage,
        documentElement,
        window,
        requests
    };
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

test("isolated Community language ignores and does not change shared site storage", async () => {
    const { i18n, localStorage, sessionStorage, window } = await createI18n({ storedLocale: "de", sessionLocale: "fr" });
    assert.equal(await i18n.init({ namespace: "community", defaultLocale: "en", isolatedLocale: true }), "en");
    assert.equal(localStorage.getItem("wkjasdka-language-v2"), "de");
    assert.equal(sessionStorage.getItem("wkjasdka-language-v2-session"), "fr");
    localStorage.setItem("wkjasdka-language-v2", "zh-CN");
    window.emit("storage", { key: "wkjasdka-language-v2" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(i18n.locale, "en");
    await i18n.setLocale("zh-TW", { persist: false });
    assert.equal(i18n.locale, "zh-TW");
    assert.equal(localStorage.getItem("wkjasdka-language-v2"), "zh-CN");
});

test("account-managed i18n persists locally without launching a second untracked account save", async () => {
    const { i18n, localStorage, requests } = await createI18n({ hostname: "account.specialgo.net" });
    await i18n.init({ namespace: "settings", defaultLocale: "en", manageAccountLocale: false });
    await i18n.setLocale("zh-CN");
    assert.equal(localStorage.getItem("wkjasdka-language-v2"), "zh-CN");
    assert.equal(requests.filter(request => request.url.includes("/api/account/language-preferences/primary")).length, 0);
});

test("html lang updates immediately when the active locale changes", async () => {
    const { i18n, documentElement } = await createI18n();
    const changeToChinese = i18n.setLocale("zh-CN");
    assert.equal(documentElement.lang, "zh-CN", "the page language should update before the Chinese dictionary finishes loading");
    await changeToChinese;
    const changeToEnglish = i18n.setLocale("en");
    assert.equal(documentElement.lang, "en-GB", "the internal English locale should expose its matching BCP 47 tag immediately");
    await changeToEnglish;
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

test("automatic user-page translations resolve placeholders and dynamic text before releasing the first-paint gate", async () => {
    const { i18n, textNode, documentElement, window } = await createI18n({
        automaticTextSource: "A verification code has been sent to security@example.com.",
        initialGate: true
    });
    const locale = await i18n.init({ namespace: "settings", defaultLocale: "en", initialLocale: "zh-CN", autoText: true });
    assert.equal(locale, "zh-CN");
    assert.equal(textNode.nodeValue, "验证码已发送至 security@example.com。");
    assert.equal(documentElement.hasAttribute("data-i18n-pending"), false);

    const lateNode = {
        nodeType: 3,
        nodeValue: "Create",
        parentElement: { ...textNode.parentElement }
    };
    window.latestObserver.callback([{ type: "childList", addedNodes: [lateNode] }]);
    assert.equal(lateNode.nodeValue, "创建");
});

test("recovery-code usage summaries translate dynamic counts in every supported language", async () => {
    const locales = [
        { locale: "en", oneUsed: "1 recovery code used, 10 total", multipleUsed: "2 recovery codes used, 10 total", allAvailable: "All 10 recovery codes are available" },
        { locale: "zh-CN", oneUsed: "1 个恢复代码已被使用，共 10 个", multipleUsed: "2 个恢复代码已被使用，共 10 个", allAvailable: "10 个恢复代码全部可用" },
        { locale: "zh-TW", oneUsed: "1 個復原代碼已使用，共 10 個", multipleUsed: "2 個復原代碼已使用，共 10 個", allAvailable: "10 個復原代碼全部可用" },
        { locale: "zh-HK", oneUsed: "1 個復原碼已使用，共 10 個", multipleUsed: "2 個復原碼已使用，共 10 個", allAvailable: "10 個復原碼全部可用" },
        { locale: "zh-MO", oneUsed: "1 個復原碼已使用，共 10 個", multipleUsed: "2 個復原碼已使用，共 10 個", allAvailable: "10 個復原碼全部可用" },
        { locale: "fr", oneUsed: "1 code de récupération utilisé, 10 au total", multipleUsed: "2 codes de récupération utilisés, 10 au total", allAvailable: "Les 10 codes de récupération sont tous disponibles" },
        { locale: "de", oneUsed: "1 Wiederherstellungscode verwendet, insgesamt 10", multipleUsed: "2 Wiederherstellungscodes verwendet, insgesamt 10", allAvailable: "Alle 10 Wiederherstellungscodes sind verfügbar" },
        { locale: "ru", oneUsed: "Использован код восстановления: 1; всего: 10", multipleUsed: "Использовано кодов восстановления: 2; всего: 10", allAvailable: "Все коды восстановления (10) доступны" }
    ];

    for (const { locale, oneUsed, multipleUsed, allAvailable } of locales) {
        const { i18n, textNode, window } = await createI18n({
            automaticTextSource: "1 recovery code used, 10 total"
        });
        await i18n.init({ namespace: "settings", defaultLocale: "en", initialLocale: locale, autoText: true });
        assert.equal(textNode.nodeValue, oneUsed, `${locale} one-used summary`);

        textNode.nodeValue = "2 recovery codes used, 10 total";
        window.latestObserver.callback([{ type: "characterData", target: textNode }]);
        assert.equal(textNode.nodeValue, multipleUsed, `${locale} multiple-used summary`);

        textNode.nodeValue = "All 10 recovery codes are available";
        window.latestObserver.callback([{ type: "characterData", target: textNode }]);
        assert.equal(textNode.nodeValue, allAvailable, `${locale} all-available summary`);
    }
});

test("signed-in dates and two-step enabled states translate in every supported language", async () => {
    const locales = [
        { locale: "en", signedIn: "Signed in 2026-12-13 16:00", enabled: "Enabled", disabled: "Disabled" },
        { locale: "zh-CN", signedIn: "首次登录 2026-12-13 16:00", enabled: "已启用", disabled: "未启用" },
        { locale: "zh-TW", signedIn: "首次登入 2026-12-13 16:00", enabled: "已啟用", disabled: "未啟用" },
        { locale: "zh-HK", signedIn: "首次登入 2026-12-13 16:00", enabled: "已啟用", disabled: "未啟用" },
        { locale: "zh-MO", signedIn: "首次登入 2026-12-13 16:00", enabled: "已啟用", disabled: "未啟用" },
        { locale: "fr", signedIn: "Première connexion : 2026-12-13 16:00", enabled: "Activé", disabled: "Désactivé" },
        { locale: "de", signedIn: "Erste Anmeldung: 2026-12-13 16:00", enabled: "Aktiviert", disabled: "Deaktiviert" },
        { locale: "ru", signedIn: "Первый вход: 2026-12-13 16:00", enabled: "Включено", disabled: "Отключено" }
    ];

    for (const { locale, signedIn, enabled, disabled } of locales) {
        const { i18n, textNode, window } = await createI18n({
            automaticTextSource: "Signed in 2026-12-13 16:00"
        });
        await i18n.init({ namespace: "settings", defaultLocale: "en", initialLocale: locale, autoText: true });
        assert.equal(textNode.nodeValue, signedIn, `${locale} signed-in date`);

        for (const [source, expected] of [["Enabled", enabled], ["Disabled", disabled]]) {
            textNode.nodeValue = source;
            window.latestObserver.callback([{ type: "characterData", target: textNode }]);
            assert.equal(textNode.nodeValue, expected, `${locale} ${source} state`);
        }
    }
});

test("account centre cache-busts updated automatic locale dictionaries", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    const html = fs.readFileSync(path.join(repoRoot, "specialgo-accountcentre.html"), "utf8");
    assert.match(html, /script\/i18n\.js\?v=20261225-recovery-code-total-summary-v1/);
});

test("Display Format is localized and Chinese hides the duplicate full-month option", () => {
    const locales = {
        "en-gb": "Display Format", de: "Anzeigeformat", fr: "Format d’affichage", ru: "Формат отображения",
        "zh-cn": "显示格式", "zh-hk": "顯示格式", "zh-mo": "顯示格式", "zh-tw": "顯示格式"
    };
    const basePath = path.join(dictionaryDirectory, "user-pages");
    for (const [locale, translation] of Object.entries(locales)) {
        const dictionary = JSON.parse(fs.readFileSync(path.join(basePath, `${locale}.json`), "utf8"));
        assert.equal(dictionary.settings.__autoText["Display Format"], translation, `${locale} title`);
    }
    const html = fs.readFileSync(path.join(path.resolve(__dirname, "../.."), "specialgo-accountcentre.html"), "utf8");
    assert.match(html, /<h2 id="regionalFormatsHeading">Display Format<\/h2>/);
    assert.match(html, /html\[lang\^="zh"\] #regionalMonthDisplayOption3 \{ display: none; \}/);
});

test("regional Chinese wording preserves fund direction and uses localized terms", () => {
    const phrases = ["Date separator", "Month display", "Midnight hour", "AM/PM marker", "Shown", "Invisible", "Only AM", "Only PM", "Communication Preferences", "Trends", "Friends information", "Newly published posts", "Followers gained", "Likes, comments, follows, and new followers will be included in your activity statistics.", "Unusual sign-in activity from a new device", "Sign-in information changed", "Personal information changed", "Official News", "Tips sent", "Tips received", "Always notify", "Daily digest", "Weekly digest", "Monthly digest", "Yearly digest", "Once per week", "Once per month", "Once per year", "Replies from the platform or support team"];
    const basePath = path.join(dictionaryDirectory, "user-pages");
    const labels = {
        "zh-cn": { "Official News": "官方消息", "Tips received": "收到TA人打赏", "Tips sent": "向TA人打款", "Always notify": "始终通知", "Daily digest": "每日汇总", "Weekly digest": "每周汇总", "Monthly digest": "每月汇总", "Yearly digest": "每年汇总", "Once per week": "每周 1 次", "Once per month": "每月 1 次", "Once per year": "每年 1 次" },
        "zh-hk": { "Official News": "官方消息", "Tips received": "收到對方打賞", "Tips sent": "向對方打款", "Always notify": "始終通知", "Daily digest": "每日彙總", "Weekly digest": "每週彙總", "Monthly digest": "每月彙總", "Yearly digest": "每年彙總", "Once per week": "每週 1 次", "Once per month": "每月 1 次", "Once per year": "每年 1 次" },
        "zh-mo": { "Official News": "官方消息", "Tips received": "收到對方打賞", "Tips sent": "向對方打款", "Always notify": "始終通知", "Daily digest": "每日彙總", "Weekly digest": "每週彙總", "Monthly digest": "每月彙總", "Yearly digest": "每年彙總", "Once per week": "每週 1 次", "Once per month": "每月 1 次", "Once per year": "每年 1 次" },
        "zh-tw": { "Official News": "官方消息", "Tips received": "收到對方打賞", "Tips sent": "向對方付款", "Always notify": "始終通知", "Daily digest": "每日彙總", "Weekly digest": "每週彙總", "Monthly digest": "每月彙總", "Yearly digest": "每年彙總", "Once per week": "每週一次", "Once per month": "每月一次", "Once per year": "每年一次" }
    };
    for (const locale of ["zh-cn", "zh-hk", "zh-mo", "zh-tw"]) {
        const dictionary = JSON.parse(fs.readFileSync(path.join(basePath, `${locale}.json`), "utf8"));
        for (const phrase of phrases) {
            const translation = dictionary.settings.__autoText[phrase];
            assert.ok(translation && translation !== phrase, `${locale} missing localized phrase: ${phrase}`);
        }
        for (const [phrase, translation] of Object.entries(labels[locale])) {
            assert.equal(dictionary.settings.__autoText[phrase], translation, `${locale} ${phrase} label`);
        }
    }
});

test("the Chinese 12-hour time preview explicitly uses 下午 for PM", () => {
    const basePath = path.join(dictionaryDirectory, "user-pages");
    for (const locale of ["zh-cn", "zh-hk", "zh-mo", "zh-tw"]) {
        const dictionary = JSON.parse(fs.readFileSync(path.join(basePath, `${locale}.json`), "utf8"));
        assert.equal(dictionary.settings.__autoText["1:31 PM"], "下午1:31", `${locale} PM preview`);
    }
});

test("Chinese midnight-hour and bullet-separator labels use the requested wording", () => {
    const expected = {
        "zh-cn": { "11:59 PM - 0:00 AM": "下午 11:59 - 上午 0:00", "11:59 PM - 00:00 AM": "下午 11:59 - 上午 00:00", "• Bullet": "• 圆点" },
        "zh-hk": { "11:59 PM - 0:00 AM": "下午 11:59 - 凌晨 0:00", "11:59 PM - 00:00 AM": "下午 11:59 - 凌晨 00:00", "• Bullet": "• 圓點" },
        "zh-mo": { "11:59 PM - 0:00 AM": "下午 11:59 - 凌晨 0:00", "11:59 PM - 00:00 AM": "下午 11:59 - 凌晨 00:00", "• Bullet": "• 圓點" },
        "zh-tw": { "11:59 PM - 0:00 AM": "下午 11:59 - 凌晨 0:00", "11:59 PM - 00:00 AM": "下午 11:59 - 凌晨 00:00", "• Bullet": "• 圓點" }
    };
    const basePath = path.join(dictionaryDirectory, "user-pages");
    for (const [locale, phrases] of Object.entries(expected)) {
        const dictionary = JSON.parse(fs.readFileSync(path.join(basePath, `${locale}.json`), "utf8"));
        for (const [phrase, translation] of Object.entries(phrases)) {
            assert.equal(dictionary.settings.__autoText[phrase], translation, `${locale}: ${phrase}`);
        }
    }
});

test("translate=no excludes content from automatic user-page translation", async () => {
    const sourceText = "A verification code has been sent to security@example.com.";
    const { i18n, textNode } = await createI18n({
        automaticTextSource: sourceText,
        translateNoTextNode: true
    });
    await i18n.init({ namespace: "settings", defaultLocale: "en", initialLocale: "zh-CN", autoText: true });
    assert.equal(textNode.nodeValue, sourceText);
});

test("a missing selected user-page dictionary falls back to a complete English page and releases the gate", async () => {
    const { i18n, textNode, documentElement } = await createI18n({
        automaticTextSource: "Create a SpecialGo account",
        initialGate: true,
        failAutomaticLocales: ["zh-cn"]
    });
    const locale = await i18n.init({ namespace: "auth", defaultLocale: "en", initialLocale: "zh-CN", autoText: true });
    assert.equal(locale, "en");
    assert.equal(textNode.nodeValue, "Create a SpecialGo account");
    assert.equal(documentElement.lang, "en-GB");
    assert.equal(documentElement.hasAttribute("data-i18n-pending"), false);
});

test("all eight user-page dictionaries have complete matching phrase and placeholder coverage", () => {
    const locales = ["en-gb", "zh-cn", "zh-hk", "zh-tw", "zh-mo", "fr", "de", "ru"];
    const basePath = path.join(dictionaryDirectory, "user-pages");
    const baseline = JSON.parse(fs.readFileSync(path.join(basePath, "en-gb.json"), "utf8"));
    const placeholders = value => String(value).match(/\{value\d+\}/g) || [];
    const deviceMenuPhrases = ["Information", "Rename"];
    const chineseSecurityCountPhrases = [
        "{value1} verified email address",
        "{value1} verified email addresses"
    ];

    for (const locale of locales) {
        const dictionary = JSON.parse(fs.readFileSync(path.join(basePath, `${locale}.json`), "utf8"));
        for (const namespace of ["settings", "auth"]) {
            const expected = baseline[namespace].__autoText;
            const actual = dictionary[namespace].__autoText;
            const expectedPhrases = namespace === "settings" && locale.startsWith("zh-")
                ? [...Object.keys(expected), ...chineseSecurityCountPhrases]
                : Object.keys(expected);
            assert.deepEqual(Object.keys(actual).sort(), expectedPhrases.sort(), `${locale}/${namespace} phrase coverage`);
            if (namespace === "settings") {
                for (const phrase of deviceMenuPhrases) assert.ok(Object.hasOwn(actual, phrase), `${locale} missing ${phrase}`);
            }
            for (const [phrase, translation] of Object.entries(actual)) {
                assert.deepEqual(placeholders(translation).sort(), placeholders(phrase).sort(), `${locale}/${namespace}: ${phrase}`);
            }
        }
    }
});

test("frequency choices are localized in every supported user-page language", () => {
    const expected = {
        "en-gb": ["Once per week", "Once per month", "Once per year"],
        "zh-cn": ["每周 1 次", "每月 1 次", "每年 1 次"],
        "zh-hk": ["每週 1 次", "每月 1 次", "每年 1 次"],
        "zh-mo": ["每週 1 次", "每月 1 次", "每年 1 次"],
        "zh-tw": ["每週一次", "每月一次", "每年一次"],
        de: ["Einmal pro Woche", "Einmal pro Monat", "Einmal pro Jahr"],
        fr: ["Une fois par semaine", "Une fois par mois", "Une fois par an"],
        ru: ["Раз в неделю", "Раз в месяц", "Раз в год"]
    };
    const phrases = ["Once per week", "Once per month", "Once per year"];
    const basePath = path.join(dictionaryDirectory, "user-pages");
    for (const [locale, translations] of Object.entries(expected)) {
        const dictionary = JSON.parse(fs.readFileSync(path.join(basePath, `${locale}.json`), "utf8"));
        phrases.forEach((phrase, index) => {
            assert.equal(dictionary.settings.__autoText[phrase], translations[index], `${locale} ${phrase}`);
        });
    }
});

test("auth, account, homepage, About and Community pages gate their first render on language readiness", () => {
    const authPages = [
        "specialgo.html",
        "specialgo-register.html",
        "specialgo-recovery.html",
        "specialgo-verify.html",
        "specialgo-community-register.html"
    ];
    const repoRoot = path.resolve(__dirname, "../..");
    for (const filename of authPages) {
        const html = fs.readFileSync(path.join(repoRoot, filename), "utf8");
        assert.match(html, /id="i18n-first-paint-gate"/);
        assert.match(html, /data-i18n-pending/);
        assert.match(html, /data-auto-connect="false"/);
        assert.match(html, /auth-page-i18n\.js/);
    }
    const home = fs.readFileSync(path.join(repoRoot, "wkjasdka.html"), "utf8");
    const about = fs.readFileSync(path.join(repoRoot, "about.html"), "utf8");
    const community = fs.readFileSync(path.join(repoRoot, "community.html"), "utf8");
    assert.match(home, /await \(window\.siteI18nReady \|\| Promise\.resolve\(\)\)/);
    assert.match(about, /loadingImagesReady, initialContentReady, window\.siteI18nReady/);
    assert.match(community, /await window\.communityAuthReady/);
    assert.match(community, /await initializeLanguage\(\)/);
});
