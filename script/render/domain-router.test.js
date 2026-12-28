const test = require("node:test");
const assert = require("node:assert/strict");

let workerPromise;
function loadWorker() {
    workerPromise ||= import("../cloudflare/domain-router.js").then(module => module.default);
    return workerPromise;
}

test("main-site language sync start creates a fixed PKCE authorization redirect and scoped temporary cookies", async () => {
    const worker = await loadWorker();
    const response = await worker.fetch(new Request("https://liuyanlin.wkjasdka.net/language/sync/start"));
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");

    const destination = new URL(response.headers.get("location"));
    assert.equal(destination.origin, "https://specialgo.net");
    assert.equal(destination.pathname, "/api/sso/wkjasdka-language/authorize");
    assert.equal(destination.searchParams.get("client_id"), "wkjasdka-language-sync");
    assert.equal(destination.searchParams.get("redirect_uri"), "https://liuyanlin.wkjasdka.net/");
    assert.equal(destination.searchParams.get("code_challenge_method"), "S256");
    assert.match(destination.searchParams.get("state"), /^[A-Za-z0-9_-]{43}$/);
    assert.match(destination.searchParams.get("code_challenge"), /^[A-Za-z0-9_-]{43}$/);

    const cookies = response.headers.getSetCookie();
    assert.equal(cookies.length, 2);
    for (const cookie of cookies) {
        assert.match(cookie, /Path=\/api\/wkjasdka-language-sync\/exchange/);
        assert.match(cookie, /Max-Age=300/);
        assert.match(cookie, /Secure/);
        assert.match(cookie, /HttpOnly/);
        assert.match(cookie, /SameSite=Lax/);
    }
});

test("language sync start only accepts GET", async () => {
    const worker = await loadWorker();
    const response = await worker.fetch(new Request(
        "https://liuyanlin.wkjasdka.net/language/sync/start",
        { method: "POST" }
    ));
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET");
});

test("legacy Community .html URLs permanently redirect to the extensionless route", async () => {
    const worker = await loadWorker();
    const response = await worker.fetch(new Request(
        "https://liuyanlin.wkjasdka.net/community.html?post=abc123&source=legacy"
    ));
    assert.equal(response.status, 301);
    assert.equal(response.headers.get("location"), "https://liuyanlin.wkjasdka.net/community?post=abc123&source=legacy&tab=feed");
});

test("bare and empty-tab Community URLs redirect away from the legacy layout to the new Feed page", async () => {
    const worker = await loadWorker();
    for (const [url, expected] of [
        ["https://liuyanlin.wkjasdka.net/community", "https://liuyanlin.wkjasdka.net/community?tab=feed"],
        ["https://liuyanlin.wkjasdka.net/community?source=legacy", "https://liuyanlin.wkjasdka.net/community?source=legacy&tab=feed"],
        ["https://liuyanlin.wkjasdka.net/community?tab=", "https://liuyanlin.wkjasdka.net/community?tab=feed"],
        ["https://liuyanlin.wkjasdka.net/community?tab=friends", "https://liuyanlin.wkjasdka.net/community?tab=friend"],
        ["https://liuyanlin.wkjasdka.net/community?tab=groups", "https://liuyanlin.wkjasdka.net/community?tab=group"]
    ]) {
        const response = await worker.fetch(new Request(url));
        assert.equal(response.status, 302, url);
        assert.equal(response.headers.get("location"), expected, url);
        assert.equal(response.headers.get("cache-control"), "no-store", url);
    }
});

test("canonical Community tabs are served without redirecting", async t => {
    const worker = await loadWorker();
    const proxiedRequests = [];
    t.mock.method(globalThis, "fetch", async request => {
        proxiedRequests.push(request);
        return new Response("new Community page", { status: 200 });
    });

    for (const tab of ["feed", "friend", "group", "notification", "search"]) {
        const response = await worker.fetch(new Request(`https://liuyanlin.wkjasdka.net/community?tab=${tab}`));
        assert.equal(response.status, 200, tab);
    }
    assert.deepEqual(proxiedRequests.map(request => new URL(request.url).searchParams.get("tab")), [
        "feed", "friend", "group", "notification", "search"
    ]);
});

test("Community profile routes, including the self-profile alias, internally serve the Community shell", async t => {
    const worker = await loadWorker();
    const proxiedRequests = [];
    t.mock.method(globalThis, "fetch", async request => {
        proxiedRequests.push(request);
        return new Response("community shell", { status: 200 });
    });

    for (const [path, query] of [
        ["/community/profile/@preview", "from=avatar"],
        ["/community/profile/me", "tag=description&from=account"],
    ]) {
        const response = await worker.fetch(new Request(`https://liuyanlin.wkjasdka.net${path}?${query}`));
        assert.equal(response.status, 200, path);
        assert.equal(await response.text(), "community shell", path);
        const proxiedUrl = new URL(proxiedRequests.at(-1).url);
        assert.equal(proxiedUrl.pathname, "/community", path);
        assert.equal(proxiedUrl.search, `?${query}`, path);
    }
});

test("legacy /scripts asset URLs redirect permanently to /script on supported hosts", async () => {
    const worker = await loadWorker();
    const hosts = [
        "liuyanlin.wkjasdka.net",
        "about.wkjasdka.net",
        "account.specialgo.net",
        "connect.specialgo.net",
        "specialgo.net",
    ];

    for (const hostname of hosts) {
        const response = await worker.fetch(new Request(
            `https://${hostname}/scripts/language-sync.js?source=legacy`
        ));
        assert.equal(response.status, 308, hostname);
        assert.equal(
            response.headers.get("location"),
            `https://${hostname}/script/language-sync.js?source=legacy`,
            hostname
        );
    }
});

test("Accessibility refreshes serve the account page and load its shortcut script", async t => {
    const worker = await loadWorker();
    const proxiedRequests = [];
    t.mock.method(globalThis, "fetch", async request => {
        proxiedRequests.push(request);
        return new Response("proxied account resource", { status: 200 });
    });

    const pageResponse = await worker.fetch(new Request("https://account.specialgo.net/accessibility?source=refresh"));
    assert.equal(pageResponse.status, 200);
    assert.equal(new URL(proxiedRequests[0].url).hostname, "liuyanlin.wkjasdka.net");
    assert.equal(new URL(proxiedRequests[0].url).pathname, "/specialgo-accountcentre.html");
    assert.equal(new URL(proxiedRequests[0].url).searchParams.get("source"), "refresh");
    assert.equal(proxiedRequests[0].headers.get("x-specialgo-origin-proxy"), "1");

    const assetResponse = await worker.fetch(new Request("https://account.specialgo.net/script/account-accessibility-shortcuts.js?v=test"));
    assert.equal(assetResponse.status, 200);
    assert.equal(new URL(proxiedRequests[1].url).pathname, "/script/account-accessibility-shortcuts.js");
    assert.equal(new URL(proxiedRequests[1].url).searchParams.get("v"), "test");
    assert.equal(proxiedRequests[1].headers.get("x-specialgo-origin-proxy"), "1");

    const stylesheetResponse = await worker.fetch(new Request("https://account.specialgo.net/script/language-picker.css?v=test"));
    assert.equal(stylesheetResponse.status, 200);
    assert.equal(new URL(proxiedRequests[2].url).hostname, "liuyanlin.wkjasdka.net");
    assert.equal(new URL(proxiedRequests[2].url).pathname, "/script/language-picker.css");
    assert.equal(new URL(proxiedRequests[2].url).searchParams.get("v"), "test");

    const oldStylesheetResponse = await worker.fetch(new Request("https://account.specialgo.net/styles/language-picker.css"));
    assert.equal(oldStylesheetResponse.status, 404);
    assert.equal(proxiedRequests.length, 3);
});

test("Accessibility URLs are canonical and reachable from the SpecialGo host", async () => {
    const worker = await loadWorker();
    const trailingSlash = await worker.fetch(new Request("https://account.specialgo.net/accessibility/?from=mobile"));
    assert.equal(trailingSlash.status, 308);
    assert.equal(trailingSlash.headers.get("location"), "https://account.specialgo.net/accessibility?from=mobile");

    const specialgoHost = await worker.fetch(new Request("https://specialgo.net/accessibility?from=refresh"));
    assert.equal(specialgoHost.status, 301);
    assert.equal(specialgoHost.headers.get("location"), "https://account.specialgo.net/accessibility?from=refresh");
});

test("SpecialGo auth pages can load language scripts and on-demand user-page dictionaries", async t => {
    const worker = await loadWorker();
    const proxiedRequests = [];
    t.mock.method(globalThis, "fetch", async request => {
        proxiedRequests.push(request);
        return new Response("proxied auth resource", { status: 200 });
    });

    const paths = [
        "/script/i18n.js",
        "/script/language-sync.js",
        "/script/auth-page-i18n.js",
        "/resource/language/user-pages/zh-cn.json",
    ];
    for (const path of paths) {
        const response = await worker.fetch(new Request(`https://specialgo.net${path}?v=test`));
        assert.equal(response.status, 200, path);
    }

    assert.deepEqual(
        proxiedRequests.map(request => new URL(request.url).pathname),
        paths
    );
    for (const request of proxiedRequests) {
        assert.equal(new URL(request.url).hostname, "liuyanlin.wkjasdka.net");
        assert.equal(request.headers.get("x-specialgo-origin-proxy"), "1");
    }
});

test("Community authorization pages can load their language scripts and locale dictionaries", async t => {
    const worker = await loadWorker();
    const proxiedRequests = [];
    t.mock.method(globalThis, "fetch", async request => {
        proxiedRequests.push(request);
        return new Response("proxied Community resource", { status: 200 });
    });

    const paths = [
        "/script/i18n.js",
        "/script/language-sync.js",
        "/script/auth-page-i18n.js",
        "/resource/language/user-pages/zh-cn.json",
    ];
    for (const path of paths) {
        const response = await worker.fetch(new Request(`https://connect.specialgo.net${path}?v=test`));
        assert.equal(response.status, 200, path);
    }
    assert.deepEqual(proxiedRequests.map(request => new URL(request.url).pathname), paths);
    for (const request of proxiedRequests) {
        assert.equal(new URL(request.url).hostname, "liuyanlin.wkjasdka.net");
        assert.equal(request.headers.get("x-specialgo-origin-proxy"), "1");
    }
});

test("sponsor origin gets credentialed CORS only for the account avatar preferences read", async () => {
    const worker = await loadWorker();
    const apiRequests = [];
    const env = {
        API_WORKER_ENABLED: "true",
        API_WORKER: {
            fetch: async request => {
                apiRequests.push(request);
                return new Response('{"success":true,"connected":true,"avatarUrl":"https://api.specialgo.net/avatar"}', {
                    status: 200,
                    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
                });
            },
        },
    };

    const response = await worker.fetch(new Request(
        "https://liuyanlin.wkjasdka.net/api/wkjasdka-language-sync/preferences?includeAvatar=1",
        { headers: { Origin: "https://sponsor.wkjasdka.net", Cookie: "wkjasdka_language_sync=redacted" } },
    ), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "https://sponsor.wkjasdka.net");
    assert.equal(response.headers.get("access-control-allow-credentials"), "true");
    assert.match(response.headers.get("vary") || "", /Origin/i);
    assert.equal(apiRequests.length, 1);
    assert.equal(apiRequests[0].headers.get("origin"), "https://sponsor.wkjasdka.net");

    const preflight = await worker.fetch(new Request(
        "https://liuyanlin.wkjasdka.net/api/wkjasdka-language-sync/preferences?includeAvatar=1",
        { method: "OPTIONS", headers: { Origin: "https://sponsor.wkjasdka.net", "Access-Control-Request-Method": "GET" } },
    ), env);
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-methods"), "GET");
    assert.equal(apiRequests.length, 1, "preflight is handled at the edge without reaching the API worker");

    const languagePreferences = await worker.fetch(new Request(
        "https://liuyanlin.wkjasdka.net/api/wkjasdka-language-sync/preferences",
        { headers: { Origin: "https://sponsor.wkjasdka.net" } },
    ), env);
    assert.equal(languagePreferences.headers.get("access-control-allow-origin"), null);

    const otherRoute = await worker.fetch(new Request(
        "https://liuyanlin.wkjasdka.net/api/wkjasdka-language-sync",
        { headers: { Origin: "https://sponsor.wkjasdka.net" } },
    ), env);
    assert.equal(otherRoute.headers.get("access-control-allow-origin"), null);

    const otherOrigin = await worker.fetch(new Request(
        "https://liuyanlin.wkjasdka.net/api/wkjasdka-language-sync/preferences?includeAvatar=1",
        { headers: { Origin: "https://evil.example" } },
    ), env);
    assert.equal(otherOrigin.headers.get("access-control-allow-origin"), null);
});

test("sponsor badge claim is forwarded only through its exact API route with ticket body and origin", async () => {
    const worker = await loadWorker();
    const apiRequests = [];
    const env = {
        API_WORKER_ENABLED: "true",
        API_WORKER: {
            fetch: async request => {
                apiRequests.push(request);
                return new Response('{"success":true,"badge":"sponsor","awarded":true}', {
                    status: 200,
                    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
                });
            },
        },
    };
    const response = await worker.fetch(new Request(
        "https://liuyanlin.wkjasdka.net/api/sponsor-badges/claim",
        {
            method: "POST",
            headers: {
                Origin: "https://sponsor.wkjasdka.net",
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ ticket: "a".repeat(64), state: "b".repeat(43) }),
        },
    ), env);
    assert.equal(response.status, 200);
    assert.equal(await response.json().then(body => body.badge), "sponsor");
    assert.equal(apiRequests.length, 1);
    assert.equal(new URL(apiRequests[0].url).hostname, "wkjasdka.onrender.com");
    assert.equal(new URL(apiRequests[0].url).pathname, "/api/sponsor-badges/claim");
    assert.equal(apiRequests[0].method, "POST");
    assert.equal(apiRequests[0].headers.get("origin"), "https://sponsor.wkjasdka.net");
    assert.equal(apiRequests[0].headers.get("cookie"), null);
    assert.equal(await apiRequests[0].text(), JSON.stringify({ ticket: "a".repeat(64), state: "b".repeat(43) }));
});
