const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../..");
const home = fs.readFileSync(path.join(root, "community.html"), "utf8");
const template = fs.readFileSync(path.join(root, "community-template.html"), "utf8");
const inlineScripts = [...home.matchAll(/<script>([\s\S]*?)<\/script>/gi)].map(match => match[1]);
const pageScript = inlineScripts.at(-1);

test("Community homepage retains language sync and the existing sign-in and registration flow", () => {
    assert.match(home, /scripts\/language-sync\.js\?v=[^" ]+" data-auto-connect="false"/);
    assert.match(home, /await Promise\.resolve\(window\.WkjasdkaLanguageSync/);
    assert.match(home, /fetch\(sessionUrl/);
    assert.match(home, /communityRegistered !== true/);
    assert.match(home, /community\/sso\/start/);
    assert.match(home, /community-api\/register/);
    assert.match(home, /connect\.specialgo\.net/);
    assert.match(template, /community-api\/community-page/);
    assert.match(template, /community-api\/register/);
});

test("the registered homepage reads, refreshes, paginates, and publishes real posts", () => {
    assert.match(home, /const postsUrl = '\/community-api\/community\/posts'/);
    assert.match(home, /method: 'GET', credentials: 'include', cache: 'no-store'/);
    assert.match(home, /method: 'POST', credentials: 'include', cache: 'no-store'/);
    assert.match(home, /community-api\/community\/posts/);
    assert.match(home, /id="refreshButton"/);
    assert.match(home, /id="olderButton"/);
    assert.match(home, /id="postForm"/);
    assert.match(home, /id="postContent"[^>]*maxlength="10000"/);
    assert.match(home, /Array\.from\(postContent\.value\)\.length > 5000/);
    assert.match(home, /id="emptyState"/);
    assert.match(home, /id="communityFeed"[^>]*hidden/);
});

test("post author and content values are rendered as text, never HTML", () => {
    assert.match(home, /author\.textContent = String\(post\.author/);
    assert.match(home, /content\.textContent = String\(post\.content/);
    assert.doesNotMatch(home, /\.innerHTML\s*=/);
});

test("homepage inline JavaScript parses successfully", () => {
    assert.ok(pageScript, "an inline page script must exist");
    assert.doesNotThrow(() => new vm.Script(pageScript, { filename: "community.html" }));
});
