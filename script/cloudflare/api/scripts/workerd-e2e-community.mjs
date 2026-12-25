// End-to-end Community core (migration item 4) against a running Worker
// (wrangler dev local D1, or the remote staging Worker) plus the mock email
// server. Two real accounts register through the item 1 + item 3 flows, then
// exercise posts, feed paging, reactions, bookmarks, views, comments, hide/
// delete, rename and profile pages.
//   npx tsx scripts/workerd-e2e-community.mjs http://127.0.0.1:8787 http://127.0.0.1:8799
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { startMockResend } from "./mock-resend.mjs";

const base = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
const mockUrl = process.argv[3];
const mock = mockUrl ? null : await startMockResend(Number(process.argv[4] || 8799));
const mail = mockUrl || `http://127.0.0.1:${process.argv[4] || 8799}`;
const stamp = Date.now();
const PASSWORD = "workerd e2e community password";
const ORIGIN = "https://specialgo.net";
const COMMUNITY_ORIGIN = "https://liuyanlin.wkjasdka.net";
const CALLBACK = `${COMMUNITY_ORIGIN}/community/sso/callback`;

function step(name) { console.log(`ok - ${name}`); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

function upstream(path) {
    const q = path.indexOf("?");
    const p = q === -1 ? path : path.slice(0, q);
    return p === "/community/sso/callback" ? "/api/sso/community/callback" + (q === -1 ? "" : path.slice(q)) : path;
}

async function raw(method, path, { body, cookie, origin = ORIGIN, ip = "198.51.100.62" } = {}) {
    const h = { "X-Forwarded-For": ip };
    if (body !== undefined) h["Content-Type"] = "application/json";
    if (cookie) h.Cookie = cookie;
    if (origin) h.Origin = origin;
    return fetch(base + upstream(path), { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
}

function cookiesOf(r) {
    const all = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get("set-cookie") || ""];
    return all.filter(Boolean);
}

function cookieValue(cookies, name) {
    for (const c of cookies) {
        const m = c.match(new RegExp(`(?:^|[;, ])${name}=([^;]*)`));
        if (m) return m[1];
    }
    return null;
}

async function call(method, path, opts = {}) {
    const r = await raw(method, path, opts);
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* redirects and HTML pages have no JSON */ }
    const cookies = cookiesOf(r);
    const session = cookieValue(cookies, "specialgo_session");
    const community = cookieValue(cookies, "wkjasdka_community_session");
    return {
        status: r.status,
        text,
        location: r.headers.get("location"),
        retryAfter: r.headers.get("retry-after"),
        json,
        cookie: session ? `specialgo_session=${session}` : null,
        communityCookie: community ? `wkjasdka_community_session=${community}` : null
    };
}

async function lastCode(to, { after = 0, timeoutMs = 15000 } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        const list = (await (await fetch(`${mail}/_messages`)).json())
            .filter(m => m.kind === "email" && m.to?.[0] === to && Date.parse(m.receivedAt) > after);
        if (list.length) return (list.at(-1).text || list.at(-1).message).match(/code is ([A-Z0-9]{5})/)[1];
        await sleep(200);
    }
    throw new Error(`no registration email for ${to}`);
}

async function communityLogin(email, firstName, lastName, ip) {
    const mark = Date.now();
    assert.equal((await call("POST", "/api/register/send-code", { body: { email }, ip })).status, 200);
    const code = await lastCode(email, { after: mark });
    const ver = await call("POST", "/api/register/verify-code", { body: { email, code }, ip });
    assert.equal(ver.status, 200, JSON.stringify(ver.json));
    const done = await call("POST", "/api/register/complete", {
        body: { registrationToken: ver.json.registrationToken, firstName, lastName, birthDate: "2001-03-04", timezoneOffsetMinutes: 0, gender: "prefer-not-to-say", password: PASSWORD },
        ip
    });
    assert.equal(done.status, 201, JSON.stringify(done.json));
    const account = done.cookie;
    const username = (await call("GET", "/api/session", { cookie: account, origin: null, ip })).json.username;

    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(32).toString("base64url");
    const q = new URLSearchParams({ client_id: "wkjasdka-community", redirect_uri: CALLBACK, state, code_challenge: challenge, code_challenge_method: "S256" });
    const auth = await call("GET", `/api/sso/community/authorize?${q}`, { cookie: account, origin: null, ip });
    assert.equal(auth.status, 302, JSON.stringify(auth.json));
    const url = new URL(auth.location);
    const exchanged = await call("GET", `/api/sso/community/callback?code=${url.searchParams.get("code")}&state=${state}`, {
        cookie: `wkjasdka_community_sso_state=${state}; wkjasdka_community_sso_verifier=${verifier}`, origin: null, ip
    });
    assert.equal(exchanged.status, 200, exchanged.text);
    assert.match(exchanged.text, /liuyanlin\.wkjasdka\.net\/community\.html/);
    const unregistered = await call("GET", "/api/community/posts", { cookie: exchanged.communityCookie, origin: null, ip });
    assert.equal(unregistered.status, 403);
    assert.equal(unregistered.json.registrationRequired, true);
    const registered = await call("POST", "/api/community/register", { cookie: exchanged.communityCookie, origin: COMMUNITY_ORIGIN, body: { confirm: true, selectedProfileFields: [] }, ip });
    assert.equal(registered.status, 200, JSON.stringify(registered.json));
    return { email, account, community: exchanged.communityCookie, username, ip };
}

try {
    const alice = await communityLogin(`e2e-core-a-${stamp}@example.com`, "Core", "Alice", "198.51.100.63");
    const bob = await communityLogin(`e2e-core-b-${stamp}@example.com`, "Core", "Bob", "198.51.100.64");
    step(`two accounts registered in Community (${alice.username}, ${bob.username})`);

    const A = alice.community;
    const B = bob.community;
    const ao = o => ({ ...o, ip: alice.ip });
    const bo = o => ({ ...o, ip: bob.ip });

    // --- validation + origin guard ---
    assert.equal((await call("GET", "/api/community/posts?limit=0", { cookie: A, origin: null, ip: alice.ip })).status, 400);
    assert.equal((await call("GET", "/api/community/posts?cursor=bad", { cookie: A, origin: null, ip: alice.ip })).status, 400);
    assert.equal((await call("POST", "/api/community/posts", { cookie: A, origin: COMMUNITY_ORIGIN, body: { content: "   " }, ip: alice.ip })).status, 400);
    assert.equal((await call("POST", "/api/community/posts", { cookie: A, origin: ORIGIN, body: { content: "x" }, ip: alice.ip })).status, 403);
    step("feed/post validation and Origin guard");

    // --- posts + feed ---
    const p1 = await call("POST", "/api/community/posts", ao({ cookie: A, origin: COMMUNITY_ORIGIN, body: { content: "  hello from workerd\r\nline two  " } }));
    assert.equal(p1.status, 201, JSON.stringify(p1.json));
    const post1 = p1.json.post;
    assert.equal(post1.content, "hello from workerd\nline two");
    assert.equal(post1.username, alice.username);
    assert.equal(post1.author, "Core Alice");
    await sleep(20);
    const p2 = await call("POST", "/api/community/posts", bo({ cookie: B, origin: COMMUNITY_ORIGIN, body: { content: "bob here" } }));
    assert.equal(p2.status, 201);
    const post2 = p2.json.post;

    // The staging/local D1 may hold posts from other runs; only assert on ours.
    const own = posts => posts.filter(p => p.username === alice.username || p.username === bob.username);
    const feed = await call("GET", "/api/community/posts?limit=50", { cookie: B, origin: null, ip: bob.ip });
    assert.equal(feed.status, 200, JSON.stringify(feed.json));
    assert.deepEqual(own(feed.json.posts).map(p => p.content), ["bob here", "hello from workerd\nline two"]);
    assert.deepEqual(feed.json.viewer, { username: bob.username, handle: bob.username, avatarUrl: null });
    let cursor = null;
    const seen = [];
    for (let page = 0; page < 60; page++) {
        const r = await call("GET", `/api/community/posts?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { cookie: B, origin: null, ip: bob.ip });
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal(r.json.posts.length, 1);
        seen.push(...r.json.posts.map(p => p.id));
        cursor = r.json.nextCursor;
        if (!cursor) break;
    }
    assert.deepEqual(seen, feed.json.posts.map(p => p.id), "cursor paging walks the same feed one post at a time");
    assert.ok(seen.indexOf(post2.id) < seen.indexOf(post1.id), "newest first");
    const byAlice = await call("GET", `/api/community/posts?author=${alice.username}`, { cookie: B, origin: null, ip: bob.ip });
    assert.deepEqual(byAlice.json.posts.map(p => p.id), [post1.id]);
    step("post create + feed order + cursor paging + author filter");

    // --- interactions ---
    const P = `/api/community/posts/${post1.id}`;
    assert.equal((await call("PUT", `${P}/reaction`, ao({ cookie: A, origin: COMMUNITY_ORIGIN, body: { reaction: "dislike" } }))).status, 403);
    const like = await call("PUT", `${P}/reaction`, bo({ cookie: B, origin: COMMUNITY_ORIGIN, body: { reaction: "like" } }));
    assert.equal(like.json.likeCount, 1);
    const dislike = await call("PUT", `${P}/reaction`, bo({ cookie: B, origin: COMMUNITY_ORIGIN, body: { reaction: "dislike" } }));
    assert.equal(dislike.json.likeCount, 0);
    assert.equal(dislike.json.dislikeCount, 1);
    assert.equal((await call("PUT", `${P}/reaction`, bo({ cookie: B, origin: COMMUNITY_ORIGIN, body: { reaction: null } }))).json.viewerReaction, null);
    assert.equal((await call("PUT", `${P}/bookmark`, bo({ cookie: B, origin: COMMUNITY_ORIGIN, body: { saved: true } }))).json.bookmarkCount, 1);
    assert.equal((await call("PUT", `${P}/bookmark`, bo({ cookie: B, origin: COMMUNITY_ORIGIN, body: { saved: true } }))).json.bookmarkCount, 1);
    assert.equal((await call("POST", `${P}/views`, ao({ cookie: A, origin: COMMUNITY_ORIGIN, body: {} }))).json.viewCount, 0);
    assert.equal((await call("POST", `${P}/views`, bo({ cookie: B, origin: COMMUNITY_ORIGIN, body: {} }))).json.viewCount, 1);
    const c1 = await call("POST", `${P}/comments`, bo({ cookie: B, origin: COMMUNITY_ORIGIN, body: { content: "nice post" } }));
    assert.equal(c1.status, 201, JSON.stringify(c1.json));
    const c2 = await call("POST", `${P}/comments`, ao({ cookie: A, origin: COMMUNITY_ORIGIN, body: { content: "thanks!" } }));
    assert.equal(c2.json.commentCount, 2);
    const comments = await call("GET", `${P}/comments`, { cookie: B, origin: null, ip: bob.ip });
    assert.deepEqual(comments.json.comments.map(c => c.content), ["nice post", "thanks!"]);
    assert.equal(comments.json.hasMore, false);
    const detail = await call("GET", P, { cookie: B, origin: null, ip: bob.ip });
    assert.equal(detail.json.post.commentCount, 2);
    assert.equal(detail.json.post.bookmarkCount, 1);
    assert.equal(detail.json.post.isSaved, true);
    assert.equal(detail.json.post.viewCount, 1);
    assert.equal(detail.json.post.friendRequestStatus, "none");
    step("reactions (own dislike refused), idempotent bookmark, views, comments");

    // --- hide / visibility / delete ---
    assert.equal((await call("PATCH", P, bo({ cookie: B, origin: COMMUNITY_ORIGIN, body: { isHidden: true } }))).status, 404);
    assert.equal((await call("PATCH", P, ao({ cookie: A, origin: COMMUNITY_ORIGIN, body: { isHidden: true } }))).json.isHidden, true);
    assert.equal((await call("GET", "/api/community/posts", { cookie: B, origin: null, ip: bob.ip })).json.posts.some(p => p.id === post1.id), false);
    assert.equal((await call("GET", P, { cookie: B, origin: null, ip: bob.ip })).status, 404);
    assert.equal((await call("PATCH", P, ao({ cookie: A, origin: COMMUNITY_ORIGIN, body: { isHidden: false } }))).json.isHidden, false);
    assert.equal((await call("DELETE", P, bo({ cookie: B, origin: COMMUNITY_ORIGIN }))).status, 404);
    step("hidden posts are author-only; strangers cannot patch/delete");

    // --- post rate limit (5 / 10 min) ---
    for (let i = 0; i < 4; i++) {
        assert.equal((await call("POST", "/api/community/posts", ao({ cookie: A, origin: COMMUNITY_ORIGIN, body: { content: `rate ${i}` } }))).status, 201);
    }
    const limited = await call("POST", "/api/community/posts", ao({ cookie: A, origin: COMMUNITY_ORIGIN, body: { content: "over" } }));
    assert.equal(limited.status, 429);
    assert.equal(limited.retryAfter, "600");
    assert.equal((await call("POST", "/api/community/posts", bo({ cookie: B, origin: COMMUNITY_ORIGIN, body: { content: "bob not limited" } }))).status, 201);
    step("post rate limit is per account with Retry-After");

    // --- profile pages + preferences ---
    const prefs = await call("GET", "/api/community/posts/profile-preferences", { cookie: A, origin: null, ip: alice.ip });
    assert.equal(prefs.status, 200, JSON.stringify(prefs.json));
    assert.equal(prefs.json.profileHandle, alice.username);
    assert.equal(prefs.json.preferredLocale, null);
    assert.equal(typeof prefs.json.profileVersion, "string");
    const page = await call("GET", `/api/community/posts/profile/${alice.username.toUpperCase()}`, { cookie: A, origin: null, ip: alice.ip });
    assert.equal(page.status, 200, JSON.stringify(page.json));
    assert.equal(page.json.isOwnProfile, true);
    assert.equal(page.json.nickname, "Core Alice");
    assert.equal(page.json.avatarPresent, false);
    const otherPage = await call("GET", `/api/community/posts/profile/${alice.username}`, { cookie: B, origin: null, ip: bob.ip });
    assert.equal(otherPage.json.isOwnProfile, false);
    assert.equal((await call("GET", "/api/community/posts/profile/ghost-user", { cookie: A, origin: null, ip: alice.ip })).status, 404);
    step("profile preferences + case-insensitive profile page");

    // --- account profile update + rename ---
    assert.equal((await call("PUT", "/api/account/profile", ao({ cookie: alice.account, body: {} }))).status, 400);
    const taken = await call("PUT", "/api/account/profile", ao({ cookie: alice.account, body: { username: bob.username } }));
    assert.equal(taken.status, 409);
    assert.equal(taken.json.message, "That username is already in use.");
    const updated = await call("PUT", "/api/account/profile", ao({ cookie: alice.account, body: { nickname: "Core Ally", gender: "female" } }));
    assert.equal(updated.status, 200, JSON.stringify(updated.json));
    assert.equal(updated.json.nickname, "Core Ally");
    const newName = `core-alice-${randomBytes(3).toString("hex")}`;
    const renamed = await call("PUT", "/api/account/profile", ao({ cookie: alice.account, body: { username: newName } }));
    assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
    assert.equal((await call("GET", "/api/session", { cookie: alice.account, origin: null, ip: alice.ip })).json.username, newName);
    const after = await call("GET", P, { cookie: A, origin: null, ip: alice.ip });
    assert.equal(after.status, 200, "existing Community session keeps working after rename");
    assert.equal(after.json.post.username, newName, "feed shows the new account username");
    step("PUT /api/account/profile: validation, 409, rename followed by sessions and posts");

    // --- delete cascades ---
    const del = await call("DELETE", P, ao({ cookie: A, origin: COMMUNITY_ORIGIN }));
    assert.equal(del.status, 200, JSON.stringify(del.json));
    assert.equal((await call("GET", `${P}/comments`, { cookie: B, origin: null, ip: bob.ip })).status, 404);
    assert.equal((await call("GET", "/api/community/posts", { cookie: B, origin: null, ip: bob.ip })).json.posts.some(p => p.id === post2.id), true);
    step("delete removes the post for everyone");
    console.log(`E2E COMMUNITY PASSED for ${alice.email} / ${bob.email}`);
} finally {
    if (mock) await mock.close();
}
