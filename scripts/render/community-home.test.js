const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../..");
const home = fs.readFileSync(path.join(root, "community.html"), "utf8");
const template = fs.readFileSync(path.join(root, "community-template.html"), "utf8");
const protectedCommunity = fs.readFileSync(path.join(root, "scripts/render/_protected/community.html"), "utf8");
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
    assert.match(home, /const postsUrl = '\/community-api\/posts'/);
    assert.match(home, /method: 'GET', credentials: 'include', cache: 'no-store'/);
    assert.match(home, /method: 'POST', credentials: 'include', cache: 'no-store'/);
    assert.match(home, /community-api\/posts/);
    assert.match(home, /id="refreshButton"/);
    assert.match(home, /id="olderButton"/);
    assert.match(home, /id="postForm"/);
    assert.match(home, /id="postContent"[^>]*maxlength="10000"/);
    assert.match(home, /Array\.from\(postContent\.value\)\.length > 5000/);
    assert.match(home, /id="emptyState"/);
    assert.match(home, /id="communityFeed"[^>]*hidden/);
});

test("the homepage reuses the Community loader and navbar while keeping them hidden until posts load", () => {
    assert.match(home, /id="loadingScreen"/);
    assert.match(home, /id="loadingLogo"[^>]*community2\.png/);
    assert.match(home, /loading-backdrop/);
    assert.match(home, /--community-loader-hole-radius/);
    assert.match(home, /id="navbar"[^>]*hidden inert/);
    assert.match(home, /href="\/community" id="communityLogoLink"/);
    assert.match(home, /id="menuBtn"/);
    assert.match(home, /id="menuPanel"/);
    assert.match(home, /setAccountAvatar\(result\.viewer\.avatarUrl\)/);
    assert.match(home, /communityNavbar\.hidden = false/);
    assert.match(home, /communityNavbar\.inert = false/);
    assert.match(home, /menuPanel\.classList\.toggle\('open', open\)/);
});

test("Community entry and return links use the extensionless /community route", () => {
    assert.match(home, /window\.location\.pathname === '\/community\.html'/);
    assert.match(home, /replaceState\(window\.history\.state, '', `\/community/);
    assert.match(home, /const returnUrl = `\$\{window\.location\.origin\}\/community`/);
    assert.match(template, /next=%2Fcommunity/);
    assert.match(template, /const returnUrl = `\$\{window\.location\.origin\}\/community`/);
    assert.match(protectedCommunity, /next=%2Fcommunity/);
    assert.match(protectedCommunity, /<a href="\/community" id="communityLogoLink"/);
    for (const page of [home, template, protectedCommunity]) {
        assert.doesNotMatch(page, /href=["'](?:\.\/)?community\.html["']/);
        assert.doesNotMatch(page, /next=community\.html/);
    }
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
