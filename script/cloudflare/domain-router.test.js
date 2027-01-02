const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const routerPath = path.join(__dirname, "domain-router.js");
const routerSource = fs.readFileSync(routerPath, "utf8");

function loadRouter(fetchHandler) {
    const context = vm.createContext({
        URL,
        Request,
        Response,
        Headers,
        fetch: fetchHandler
    });
    const executableSource = routerSource.replace("export default {", "globalThis.__domainRouter = {");
    assert.notEqual(executableSource, routerSource, "the domain router should export its Worker entrypoint");
    vm.runInContext(executableSource, context, { filename: routerPath });
    return context.__domainRouter;
}

for (const tab of ["event", "collection", "activity"]) {
    test(`domain router preserves the ${tab} Community tab instead of redirecting to feed`, async () => {
        let upstreamUrl = "";
        const router = loadRouter(async request => {
            upstreamUrl = request.url;
            return new Response("GitHub Pages", { status: 200 });
        });
        const url = `https://liuyanlin.wkjasdka.net/community?tab=${tab}`;
        const response = await router.fetch(new Request(url), {});

        assert.equal(response.status, 200);
        assert.equal(upstreamUrl, url);
    });
}

test("domain router continues to canonicalize unsupported Community tabs to feed", async () => {
    const router = loadRouter(async () => new Response("GitHub Pages", { status: 200 }));
    const response = await router.fetch(new Request("https://liuyanlin.wkjasdka.net/community?tab=unknown"), {});

    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "https://liuyanlin.wkjasdka.net/community?tab=feed");
});
