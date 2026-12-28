const test = require("node:test");
const assert = require("node:assert/strict");

let workerPromise;
function loadWorker() {
    workerPromise ||= import("../cloudflare/domain-router.js").then(module => module.default);
    return workerPromise;
}

const query = "?a=1&a=two%2F3&space=a+b&empty=";
const payload = new Uint8Array([0, 1, 127, 128, 255, 65, 10]);
const routes = [
    { host: "liuyanlin.wkjasdka.net", path: "/community/sso/callback", target: "/api/sso/community/callback", method: "GET", manual: true, noStore: true },
    { host: "liuyanlin.wkjasdka.net", path: "/community-api/posts/%E4%B8%AD", target: "/api/community/posts/%E4%B8%AD", method: "POST", body: true },
    { host: "liuyanlin.wkjasdka.net", path: "/api/wkjasdka-language-sync/preferences", target: "/api/wkjasdka-language-sync/preferences", method: "PATCH", body: true },
    { host: "liuyanlin.wkjasdka.net", path: "/api/wkjasdka-language-sync/exchange", target: "/api/wkjasdka-language-sync/exchange", method: "POST", body: true },
    { host: "liuyanlin.wkjasdka.net", path: "/api/wkjasdka-language-sync", target: "/api/wkjasdka-language-sync", method: "OPTIONS" },
    { host: "connect.specialgo.net", path: "/community/sso/callback", target: "/api/sso/community/connect-callback", method: "GET", manual: true, noStore: true },
    { host: "connect.specialgo.net", path: "/community-api/session", target: "/api/community/session", method: "PUT", body: true },
    { host: "specialgo.net", path: "/api/sso/community/authorize", target: "/api/sso/community/authorize", method: "GET", manual: true },
    { host: "specialgo.net", path: "/api/sso/wkjasdka-language/authorize", target: "/api/sso/wkjasdka-language/authorize", method: "GET" },
    { host: "specialgo.net", path: "/api", target: "/api", method: "OPTIONS" },
    { host: "specialgo.net", path: "/api/", target: "/api/", method: "HEAD" },
    { host: "specialgo.net", path: "/api/accounts/register", target: "/api/accounts/register", method: "POST", body: true },
];

function incomingRequest(route) {
    const init = {
        method: route.method,
        redirect: "error",
        headers: {
            Host: `${route.host}:8443`,
            Origin: "https://liuyanlin.wkjasdka.net",
            Cookie: "session=abc; state=xyz",
            Authorization: "Bearer test-token",
            "Cache-Control": "private",
            "Content-Type": "application/octet-stream",
            "X-Request-Test": "retained",
        },
    };
    if (route.body) init.body = payload;
    return new Request(`https://${route.host}:8443${route.path}${query}`, init);
}

function upstreamResponse() {
    const headers = new Headers({
        Location: "https://specialgo.net/register?next=%2Fcommunity",
        "Access-Control-Allow-Origin": "https://liuyanlin.wkjasdka.net",
        "Access-Control-Allow-Credentials": "true",
        Vary: "Origin",
    });
    headers.append("Set-Cookie", "one=1; Path=/; Secure; HttpOnly; SameSite=Lax");
    headers.append("Set-Cookie", "two=2; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Path=/; Secure");
    return new Response(null, { status: 302, headers });
}

async function assertForwardedRequest(request, route) {
    assert.ok(request instanceof Request);
    assert.equal(request.url, `https://wkjasdka.onrender.com${route.target}${query}`);
    assert.equal(request.method, route.method);
    assert.equal(request.redirect, route.manual ? "manual" : "error");
    assert.equal(request.headers.get("host"), `${route.host}:8443`);
    assert.equal(request.headers.get("origin"), "https://liuyanlin.wkjasdka.net");
    assert.equal(request.headers.get("cookie"), "session=abc; state=xyz");
    assert.equal(request.headers.get("authorization"), "Bearer test-token");
    assert.equal(request.headers.get("cache-control"), route.noStore ? "no-store" : "private");
    assert.equal(request.headers.get("content-type"), "application/octet-stream");
    assert.equal(request.headers.get("x-request-test"), "retained");
    assert.deepEqual(Buffer.from(await request.clone().arrayBuffer()), route.body ? Buffer.from(payload) : Buffer.alloc(0));
}

function assertUpstreamResponse(response, expected) {
    assert.strictEqual(response, expected);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "https://specialgo.net/register?next=%2Fcommunity");
    assert.equal(response.headers.get("access-control-allow-origin"), "https://liuyanlin.wkjasdka.net");
    assert.equal(response.headers.get("access-control-allow-credentials"), "true");
    assert.equal(response.headers.get("vary"), "Origin");
    assert.deepEqual(response.headers.getSetCookie(), [
        "one=1; Path=/; Secure; HttpOnly; SameSite=Lax",
        "two=2; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Path=/; Secure",
    ]);
}

test("all existing Render API/SSO routes keep their exact upstream request and response in both modes", async t => {
    const worker = await loadWorker();
    const networkRequests = [];
    let responseToReturn;
    t.mock.method(globalThis, "fetch", async request => {
        networkRequests.push(request);
        return responseToReturn;
    });
    const binding = {
        requests: [],
        async fetch(request) {
            assert.strictEqual(this, binding);
            this.requests.push(request);
            return responseToReturn;
        },
    };

    for (const mode of ["render", "worker"]) {
        for (const route of routes) {
            const previousNetwork = networkRequests.length;
            const previousBinding = binding.requests.length;
            responseToReturn = upstreamResponse();
            const env = mode === "worker"
                ? { API_WORKER_ENABLED: "true", API_WORKER: binding }
                : { API_WORKER_ENABLED: "false", API_WORKER: binding };
            const response = await worker.fetch(incomingRequest(route), env);
            const label = `${mode}: ${route.host}${route.path}`;
            assert.equal(networkRequests.length - previousNetwork, mode === "render" ? 1 : 0, label);
            assert.equal(binding.requests.length - previousBinding, mode === "worker" ? 1 : 0, label);
            const forwarded = mode === "worker" ? binding.requests.at(-1) : networkRequests.at(-1);
            await assertForwardedRequest(forwarded, route);
            assertUpstreamResponse(response, responseToReturn);
        }
    }
});

test("the binding is ignored unless API_WORKER_ENABLED is exactly the string true", async t => {
    const worker = await loadWorker();
    const networkRequests = [];
    let bindingCalls = 0;
    t.mock.method(globalThis, "fetch", async request => {
        networkRequests.push(request);
        return new Response("render");
    });
    const binding = { fetch() { bindingCalls++; throw new Error("binding must not be used"); } };
    const environments = [
        undefined,
        {},
        { API_WORKER: binding },
        ...[undefined, null, "", "false", "TRUE", "True", "true ", "1", true, 1].map(value => ({
            API_WORKER_ENABLED: value,
            API_WORKER: binding,
        })),
    ];
    for (const env of environments) {
        for (const route of routes) {
            const response = await worker.fetch(incomingRequest(route), env);
            assert.equal(await response.text(), "render");
            await assertForwardedRequest(networkRequests.at(-1), route);
        }
    }
    assert.equal(networkRequests.length, environments.length * routes.length);
    assert.equal(bindingCalls, 0);
});

test("CORS preflight request and upstream response are passed through without creating a new origin policy", async t => {
    const worker = await loadWorker();
    let lastRequest;
    let lastResponse;
    const origins = [
        "https://liuyanlin.wkjasdka.net",
        "https://connect.specialgo.net",
        "https://account.specialgo.net",
        "https://specialgo.net",
        "https://untrusted.example",
    ];
    const dispatch = async request => {
        lastRequest = request;
        const origin = request.headers.get("origin");
        const headers = new Headers({ Vary: "Origin", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "authorization,content-type" });
        if (origin !== "https://untrusted.example") {
            headers.set("Access-Control-Allow-Origin", origin);
            headers.set("Access-Control-Allow-Credentials", "true");
        }
        lastResponse = new Response(null, { status: 204, headers });
        return lastResponse;
    };
    t.mock.method(globalThis, "fetch", dispatch);
    for (const enabled of [false, true]) {
        for (const origin of origins) {
            const request = new Request("https://specialgo.net/api/session?source=preflight", {
                method: "OPTIONS",
                headers: {
                    Origin: origin,
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "authorization,content-type",
                },
            });
            const env = { API_WORKER_ENABLED: enabled ? "true" : "false", API_WORKER: { fetch: dispatch } };
            const response = await worker.fetch(request, env);
            assert.equal(lastRequest.url, "https://wkjasdka.onrender.com/api/session?source=preflight");
            assert.equal(lastRequest.method, "OPTIONS");
            assert.equal(lastRequest.headers.get("origin"), origin);
            assert.equal(lastRequest.headers.get("access-control-request-method"), "POST");
            assert.equal(lastRequest.headers.get("access-control-request-headers"), "authorization,content-type");
            assert.strictEqual(response, lastResponse);
            assert.equal(response.status, 204);
            assert.equal(response.headers.get("access-control-allow-origin"), origin === "https://untrusted.example" ? null : origin);
            assert.equal(response.headers.get("access-control-allow-credentials"), origin === "https://untrusted.example" ? null : "true");
            assert.equal(response.headers.get("access-control-allow-methods"), "GET, POST, OPTIONS");
            assert.equal(response.headers.get("access-control-allow-headers"), "authorization,content-type");
            assert.equal(response.headers.get("vary"), "Origin");
        }
    }
});

test("enabled but missing or invalid binding fails closed for every Render API/SSO route", async t => {
    const worker = await loadWorker();
    let networkCalls = 0;
    t.mock.method(globalThis, "fetch", async () => {
        networkCalls++;
        throw new Error("must not fall back to Render");
    });
    for (const binding of [undefined, null, {}, { fetch: null }, { fetch: "not a function" }]) {
        for (const route of routes) {
            const response = await worker.fetch(incomingRequest(route), {
                API_WORKER_ENABLED: "true",
                API_WORKER: binding,
            });
            assert.equal(response.status, 503, `${route.host}${route.path}`);
            assert.equal(response.headers.get("cache-control"), "no-store");
            assert.equal(await response.text(), "API Worker unavailable");
        }
    }
    assert.equal(networkCalls, 0);
});

test("a failing binding never falls back to Render", async t => {
    const worker = await loadWorker();
    let networkCalls = 0;
    t.mock.method(globalThis, "fetch", async () => { networkCalls++; });
    const failure = new Error("service binding failure");
    for (const route of routes) {
        await assert.rejects(worker.fetch(incomingRequest(route), {
            API_WORKER_ENABLED: "true",
            API_WORKER: { async fetch() { throw failure; } },
        }), error => error === failure);
    }
    assert.equal(networkCalls, 0);
});

test("enabled migration does not affect static pages, assets, other origins, or their redirects", async t => {
    const worker = await loadWorker();
    const networkRequests = [];
    let bindingCalls = 0;
    t.mock.method(globalThis, "fetch", async request => {
        networkRequests.push(request);
        return new Response("static or other origin");
    });
    const environments = [
        { API_WORKER_ENABLED: "true" },
        { API_WORKER_ENABLED: "true", API_WORKER: { fetch() { bindingCalls++; throw new Error("not an API route"); } } },
    ];
    const directRoutes = [
        ["https://liuyanlin.wkjasdka.net/?v=1", "https://liuyanlin.wkjasdka.net/wkjasdka.html?v=1", null],
        ["https://liuyanlin.wkjasdka.net/community-api?x=1", "https://liuyanlin.wkjasdka.net/community-api?x=1", null],
        ["https://liuyanlin.wkjasdka.net/api/other?x=1", "https://liuyanlin.wkjasdka.net/api/other?x=1", null],
        ["https://liuyanlin.wkjasdka.net/community/profile/@name?x=1", "https://liuyanlin.wkjasdka.net/community?x=1", null],
        ["https://liuyanlin.wkjasdka.net/community/profile/me?x=1", "https://liuyanlin.wkjasdka.net/community?x=1", null],
        ["https://about.wkjasdka.net/?x=1", "https://liuyanlin.wkjasdka.net/about.html?x=1", null],
        ["https://account.specialgo.net/security?x=1", "https://liuyanlin.wkjasdka.net/specialgo-accountcentre.html?x=1", "1"],
        ["https://connect.specialgo.net/resource/language/en.json?x=1", "https://liuyanlin.wkjasdka.net/resource/language/en.json?x=1", "1"],
        ["https://specialgo.net/register?x=1", "https://liuyanlin.wkjasdka.net/specialgo-register.html?x=1", "1"],
        ["https://external.example/api/other?x=1", "https://external.example/api/other?x=1", null],
    ];
    const redirects = [
        ["http://wkjasdka.net/path?x=1", 301, "https://liuyanlin.wkjasdka.net/path?x=1"],
        ["http://specialgo.net/api/test?x=1", 301, "https://specialgo.net/api/test?x=1"],
        ["https://specialgo.net/scripts/test.js?x=1", 308, "https://specialgo.net/script/test.js?x=1"],
        ["https://connect.specialgo.net/api/test", 302, "https://account.specialgo.net/"],
    ];
    for (const env of environments) {
        for (const [url, expected, proxyHeader] of directRoutes) {
            const response = await worker.fetch(new Request(url), env);
            assert.equal(await response.text(), "static or other origin", url);
            assert.equal(networkRequests.at(-1).url, expected);
            assert.equal(networkRequests.at(-1).headers.get("x-specialgo-origin-proxy"), proxyHeader);
        }
        for (const [url, status, location] of redirects) {
            const previousNetwork = networkRequests.length;
            const response = await worker.fetch(new Request(url), env);
            assert.equal(response.status, status, url);
            assert.equal(response.headers.get("location"), location);
            assert.equal(networkRequests.length, previousNetwork);
        }
        const response = await worker.fetch(new Request("https://account.specialgo.net/api/test"), env);
        assert.equal(response.status, 404);
    }
    assert.equal(networkRequests.length, directRoutes.length * environments.length);
    assert.equal(bindingCalls, 0);
});

test("public SSO start redirects and both scoped cookies remain on the original domains", async t => {
    const worker = await loadWorker();
    let networkCalls = 0;
    t.mock.method(globalThis, "fetch", async () => { networkCalls++; });
    const env = { API_WORKER_ENABLED: "true" }; // No binding: these are local redirects.
    const cases = [
        ["https://liuyanlin.wkjasdka.net/community/sso/start", "/api/sso/community/authorize", "wkjasdka-community", "https://liuyanlin.wkjasdka.net/community/sso/callback", "/community/sso/callback"],
        ["https://connect.specialgo.net/community/sso/start", "/api/sso/community/authorize", "wkjasdka-community-connect", "https://connect.specialgo.net/community/sso/callback", "/community/sso/callback"],
        ["https://liuyanlin.wkjasdka.net/language/sync/start", "/api/sso/wkjasdka-language/authorize", "wkjasdka-language-sync", "https://liuyanlin.wkjasdka.net/", "/api/wkjasdka-language-sync/exchange"],
    ];
    for (const [url, path, clientId, redirectUri, cookiePath] of cases) {
        const response = await worker.fetch(new Request(url), env);
        assert.equal(response.status, 302);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal(response.headers.get("referrer-policy"), "no-referrer");
        const destination = new URL(response.headers.get("location"));
        assert.equal(destination.origin, "https://specialgo.net");
        assert.equal(destination.pathname, path);
        assert.equal(destination.searchParams.get("client_id"), clientId);
        assert.equal(destination.searchParams.get("redirect_uri"), redirectUri);
        assert.equal(destination.searchParams.get("code_challenge_method"), "S256");
        assert.match(destination.searchParams.get("state"), /^[A-Za-z0-9_-]{43}$/);
        assert.match(destination.searchParams.get("code_challenge"), /^[A-Za-z0-9_-]{43}$/);
        const cookies = response.headers.getSetCookie();
        assert.equal(cookies.length, 2);
        for (const cookie of cookies) {
            assert.ok(cookie.includes(`Path=${cookiePath};`));
            assert.match(cookie, /; Secure; HttpOnly; SameSite=Lax$/);
        }
    }
    assert.equal(networkCalls, 0);
});

test("language sync start forwards a validated post-login return target", async () => {
    const worker = (await import("../../script/cloudflare/domain-router.js")).default;
    const env = { API_WORKER_ENABLED: "false" };

    const withReturn = await worker.fetch(new Request("https://liuyanlin.wkjasdka.net/language/sync/start?return=%2Fcommunity.html"), env);
    assert.equal(withReturn.status, 302);
    assert.equal(new URL(withReturn.headers.get("location")).searchParams.get("return"), "/community.html");

    for (const bad of ["%2F%2Fevil.example%2F", "https%3A%2F%2Fevil.example%2F", "%2Faccountcentre"]) {
        const response = await worker.fetch(new Request(`https://liuyanlin.wkjasdka.net/language/sync/start?return=${bad}`), env);
        assert.equal(new URL(response.headers.get("location")).searchParams.has("return"), false, bad);
    }

    const access = "a".repeat(64);
    const already = await worker.fetch(new Request("https://liuyanlin.wkjasdka.net/language/sync/start?return=%2Fcommunity.html", {
        headers: { Cookie: `wkjasdka_language_sync=${access}` }
    }), env);
    assert.equal(already.status, 302);
    assert.equal(already.headers.get("location"), "https://liuyanlin.wkjasdka.net/community.html");
    assert.equal(already.headers.getSetCookie().length, 0);

    const about = await worker.fetch(new Request("https://liuyanlin.wkjasdka.net/language/sync/start?check=1&return=%2Fabout.html"), env);
    assert.equal(about.status, 302);
    assert.equal(new URL(about.headers.get("location")).searchParams.get("return"), "/about.html");

    // The early sign-in check short-circuits for "/" too when already connected.
    const checked = await worker.fetch(new Request("https://liuyanlin.wkjasdka.net/language/sync/start?check=1&return=%2F", {
        headers: { Cookie: `wkjasdka_language_sync=${access}` }
    }), env);
    assert.equal(checked.status, 302);
    assert.equal(checked.headers.get("location"), "https://liuyanlin.wkjasdka.net/");

    const checkedOut = await worker.fetch(new Request("https://liuyanlin.wkjasdka.net/language/sync/start?check=1&return=%2F"), env);
    assert.equal(new URL(checkedOut.headers.get("location")).hostname, "specialgo.net");

    // The liuyanlin-side primary language write is forwarded to the API worker.
    const forwarded = [];
    const boundEnv = {
        API_WORKER_ENABLED: "true",
        API_WORKER: { async fetch(request) { forwarded.push(new URL(request.url)); return new Response(null, { status: 204 }); } }
    };
    const put = await worker.fetch(new Request("https://liuyanlin.wkjasdka.net/api/wkjasdka-language-sync/primary", {
        method: "PUT",
        headers: { Cookie: `wkjasdka_language_sync=${access}`, "Content-Type": "application/json", Origin: "https://liuyanlin.wkjasdka.net" },
        body: JSON.stringify({ locale: "zh-CN" })
    }), boundEnv);
    assert.equal(put.status, 204);
    assert.equal(forwarded[0].pathname, "/api/wkjasdka-language-sync/primary");
});

test("SSO method guards remain local and precede the missing-binding check", async t => {
    const worker = await loadWorker();
    let networkCalls = 0;
    t.mock.method(globalThis, "fetch", async () => { networkCalls++; });
    for (const url of [
        "https://liuyanlin.wkjasdka.net/community/sso/start",
        "https://liuyanlin.wkjasdka.net/language/sync/start",
        "https://liuyanlin.wkjasdka.net/community/sso/callback",
        "https://connect.specialgo.net/community/sso/start",
        "https://connect.specialgo.net/community/sso/callback",
        "https://specialgo.net/api/sso/community/authorize",
    ]) {
        const response = await worker.fetch(new Request(url, { method: "POST" }), { API_WORKER_ENABLED: "true" });
        assert.equal(response.status, 405, url);
        assert.equal(response.headers.get("allow"), "GET");
    }
    assert.equal(networkCalls, 0);
});
