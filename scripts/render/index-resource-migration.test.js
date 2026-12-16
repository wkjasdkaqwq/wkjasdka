const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

let workerPromise;
function loadWorker() {
    workerPromise ||= import("../cloudflare/domain-router.js").then(module => module.default);
    return workerPromise;
}

test("moved site, registration, and template pages use resource-root asset paths", () => {
    const root = path.resolve(__dirname, "../..");
    const pages = [
        "wkjasdka.html",
        "about.html",
        "community.html",
        "specialgo-community-register.html",
        "scripts/render/_protected/community.html",
        "resource/template/liuyanlin-community-empty.html",
    ];
    for (const relativePath of pages) {
        const page = fs.readFileSync(path.join(root, relativePath), "utf8");
        assert.doesNotMatch(page, /(?:^|["'(])\/?index\//, `${relativePath} has a stale index asset reference`);
        assert.match(page, /\/resource\//, `${relativePath} should use the resource directory`);
    }

    const assets = [
        "community dark.png",
        "community2.png",
        "dark_mode.png",
        "echo logo.png",
        "forum dark.png",
        "forum.png",
        "logo3.png",
        "social dark.png",
        "social.png",
        "under logo.png",
        "untitled.png",
    ];
    for (const name of assets) {
        assert.ok(fs.existsSync(path.join(root, "resource", name)), `missing moved asset: ${name}`);
    }
    assert.equal(fs.existsSync(path.join(root, "index")), false, "the old index directory should be removed");
});

test("old index asset URLs redirect to resource URLs on the main and SpecialGo hosts", async () => {
    const worker = await loadWorker();
    for (const hostname of ["liuyanlin.wkjasdka.net", "specialgo.net"]) {
        const response = await worker.fetch(new Request(
            `https://${hostname}/index/echo%20logo.png?version=legacy`
        ));
        assert.equal(response.status, 308, hostname);
        const destination = new URL(response.headers.get("location"));
        assert.equal(destination.hostname, hostname);
        assert.equal(destination.pathname, "/resource/echo%20logo.png");
        assert.equal(destination.searchParams.get("version"), "legacy");
    }
});

test("SpecialGo auth host proxies moved root assets from the main site", async t => {
    const worker = await loadWorker();
    let proxiedRequest;
    t.mock.method(globalThis, "fetch", async request => {
        proxiedRequest = request;
        return new Response("asset", { status: 200 });
    });

    const response = await worker.fetch(new Request("https://specialgo.net/resource/echo%20logo.png?v=test"));
    assert.equal(response.status, 200);
    assert.equal(new URL(proxiedRequest.url).hostname, "liuyanlin.wkjasdka.net");
    assert.equal(new URL(proxiedRequest.url).pathname, "/resource/echo%20logo.png");
    assert.equal(new URL(proxiedRequest.url).searchParams.get("v"), "test");
    assert.equal(proxiedRequest.headers.get("x-specialgo-origin-proxy"), "1");
});
