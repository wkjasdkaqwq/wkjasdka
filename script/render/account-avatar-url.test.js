const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const page = fs.readFileSync(path.resolve(__dirname, "../../specialgo-accountcentre.html"), "utf8");

function loadAvatarUrlIdentity() {
    const start = page.indexOf("const AVATAR_SERVICE_HOSTS");
    const end = page.indexOf("function showAvatarImage(url)");
    assert.ok(start > -1 && end > start, "avatar URL helpers exist in the account centre page");
    const source = `${page.slice(start, end)}\nresult = avatarUrlIdentity;`;
    const sandbox = { result: null, URL };
    vm.runInNewContext(source, sandbox);
    return sandbox.result;
}

test("account centre shows the Worker's signed avatar links and legacy R2 presigned links", () => {
    const identity = loadAvatarUrlIdentity();
    const signed = "https://specialgo.net/api/community/avatars/0/088918c5-7ee5-4a65-bb4a-b86c7c1b2256.webp?exp=1790000000&sig=abc";
    assert.equal(identity(signed), "/api/community/avatars/0/088918c5-7ee5-4a65-bb4a-b86c7c1b2256.webp");
    assert.equal(identity(signed.replace("specialgo.net", "api.specialgo.net")), "/api/community/avatars/0/088918c5-7ee5-4a65-bb4a-b86c7c1b2256.webp");
    assert.equal(identity("https://acct.r2.cloudflarestorage.com/bucket/avatars/0/088918c5-7ee5-4a65-bb4a-b86c7c1b2256.webp?X-Amz-Signature=1"),
        "/bucket/avatars/0/088918c5-7ee5-4a65-bb4a-b86c7c1b2256.webp");
});

test("account centre rejects unsigned or foreign avatar URLs", () => {
    const identity = loadAvatarUrlIdentity();
    assert.equal(identity(null), null);
    assert.equal(identity(""), null);
    assert.equal(identity("http://specialgo.net/api/community/avatars/0/088918c5-7ee5-4a65-bb4a-b86c7c1b2256.webp?exp=1&sig=2"), null);
    assert.equal(identity("https://evil.example/api/community/avatars/0/088918c5-7ee5-4a65-bb4a-b86c7c1b2256.webp?exp=1&sig=2"), null);
    assert.equal(identity("https://specialgo.net.evil.example/api/community/avatars/0/088918c5-7ee5-4a65-bb4a-b86c7c1b2256.webp?exp=1&sig=2"), null);
    assert.equal(identity("https://specialgo.net/api/community/avatars/0/088918c5-7ee5-4a65-bb4a-b86c7c1b2256.webp"), null, "exp/sig required");
    assert.equal(identity("https://specialgo.net/api/account/avatar"), null);
});
