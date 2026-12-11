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
