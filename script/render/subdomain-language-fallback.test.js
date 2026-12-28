const test = require("node:test");
const assert = require("node:assert/strict");

let workerPromise;
function loadWorker() {
    workerPromise ||= import("../cloudflare/subdomain-language-fallback.js").then(module => module.default);
    return workerPromise;
}

async function invoke(url, options = {}) {
    const worker = await loadWorker();
    return worker.fetch(new Request(url, options));
}

test("cached pages on sponsor and about return to their own host without another check", async () => {
    for (const host of ["sponsor.wkjasdka.net", "about.wkjasdka.net"]) {
        const response = await invoke(`https://${host}/language/sync/start?check=1&return=%2F`);
        assert.equal(response.status, 302);
        assert.equal(response.headers.get("location"), `https://${host}/?wkjasdka_language_sync=skipped`);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    }
});

test("allowed original page and ordinary query parameters are retained", async () => {
    const original = "/about.html?utm=example";
    const response = await invoke(`https://about.wkjasdka.net/language/sync/start?return=${encodeURIComponent(original)}`);
    const location = new URL(response.headers.get("location"));
    assert.equal(location.origin, "https://about.wkjasdka.net");
    assert.equal(location.pathname, "/about.html");
    assert.equal(location.searchParams.get("utm"), "example");
    assert.equal(location.searchParams.get("wkjasdka_language_sync"), "skipped");
});

test("return target cannot redirect to an external host, an unapproved path, or a fragment", async () => {
    for (const value of ["//evil.example/", "https://evil.example/", "/\\evil.example/", "/other", "/#fragment"]) {
        const response = await invoke(`https://sponsor.wkjasdka.net/language/sync/start?return=${encodeURIComponent(value)}`);
        assert.equal(response.headers.get("location"), "https://sponsor.wkjasdka.net/?wkjasdka_language_sync=skipped", value);
    }
});

test("worker rejects unrelated hosts, paths and non-read methods", async () => {
    assert.equal((await invoke("https://liuyanlin.wkjasdka.net/language/sync/start")).status, 404);
    assert.equal((await invoke("https://sponsor.wkjasdka.net/language/sync/start-other")).status, 404);
    const response = await invoke("https://about.wkjasdka.net/language/sync/start", { method: "POST" });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET, HEAD");
});
