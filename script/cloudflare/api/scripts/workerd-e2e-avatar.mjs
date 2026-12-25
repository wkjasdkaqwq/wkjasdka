// End-to-end account avatars (migration item 6) against a running Worker
// (wrangler dev with the local R2 simulation, or the remote staging Worker
// with the staging bucket) plus the mock email server: multipart errors,
// JPEG/PNG/WebP/EXIF uploads, signed reads, tampering, replacement cleanup
// and the Community sync cleanup path.
//   npx tsx scripts/workerd-e2e-avatar.mjs http://127.0.0.1:8787 http://127.0.0.1:8799
// PUBLIC_BASE_URL must point at the same Worker for signed URLs to be
// reachable (wrangler.toml sets the staging URL; local runs override it).
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { CALLBACK, COMMUNITY_ORIGIN, ORIGIN, PASSWORD, openEnv, sleep, step } from "./e2e-community-common.mjs";
import { avatarFixture } from "../test/avatar-fixtures.ts";

const env = await openEnv(process.argv);
const base = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
const stamp = Date.now();
const IP = "198.51.100.90";

function multipart(fields) {
    const form = new FormData();
    for (const [name, value, filename, type] of fields) {
        if (filename) form.append(name, new Blob([value], { type }), filename);
        else form.append(name, String(value));
    }
    return form;
}

async function upload(cookie, fields) {
    const headers = { Origin: ORIGIN, "X-Forwarded-For": IP };
    if (cookie) headers.Cookie = cookie;
    const r = await fetch(`${base}/api/account/avatar`, { method: "POST", headers, body: multipart(fields) });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* none */ }
    return { status: r.status, json, text };
}

const image = (fixture, mime, name = "me.bin", field = "avatar") => [field, avatarFixture(fixture), name, mime];

async function fetchAvatar(url) {
    const r = await fetch(url);
    return {
        status: r.status,
        type: r.headers.get("content-type"),
        cache: r.headers.get("cache-control"),
        nosniff: r.headers.get("x-content-type-options"),
        bytes: new Uint8Array(await r.arrayBuffer())
    };
}

async function waitFor(url, status, timeoutMs = 15000) {
    const started = Date.now();
    for (;;) {
        const res = await fetchAvatar(url).catch(() => ({ status: 0 }));
        if (res.status === status || Date.now() - started > timeoutMs) return res;
        await sleep(500);
    }
}

async function lastCode(to, after) {
    const started = Date.now();
    while (Date.now() - started < 15000) {
        const list = (await (await fetch(`${env.mail}/_messages`)).json())
            .filter(m => m.kind === "email" && m.to?.[0] === to && Date.parse(m.receivedAt) > after);
        if (list.length) return (list.at(-1).text || list.at(-1).message).match(/code is ([A-Z0-9]{5})/)[1];
        await sleep(200);
    }
    throw new Error(`no registration email for ${to}`);
}

/** Account registration without Community (for the unreferenced-replacement case). */
async function accountOnly(email) {
    const mark = Date.now();
    assert.equal((await env.call("POST", "/api/register/send-code", { body: { email }, ip: IP })).status, 200);
    const code = await lastCode(email, mark);
    const ver = await env.call("POST", "/api/register/verify-code", { body: { email, code }, ip: IP });
    assert.equal(ver.status, 200, JSON.stringify(ver.json));
    const done = await env.call("POST", "/api/register/complete", {
        body: { registrationToken: ver.json.registrationToken, firstName: "Avatar", lastName: "Only", birthDate: "2001-03-04", timezoneOffsetMinutes: 0, gender: "prefer-not-to-say", password: PASSWORD },
        ip: IP
    });
    assert.equal(done.status, 201, JSON.stringify(done.json));
    const username = (await env.call("GET", "/api/session", { cookie: done.cookie, origin: null, ip: IP })).json.username;
    return { account: done.cookie, username };
}

try {
    const user = await accountOnly(`e2e-avatar-a-${stamp}@example.com`);
    step(`account registered (${user.username})`);

    // --- multipart / validation errors (Render messages) ---
    const json = await env.call("POST", "/api/account/avatar", { cookie: user.account, ip: IP, body: { hello: 1 } });
    assert.equal(json.status, 415);
    assert.equal(json.json.message, "Upload the avatar as multipart form data.");
    const empty = await fetch(`${base}/api/account/avatar`, { method: "POST", headers: { Cookie: user.account, Origin: ORIGIN, "Content-Type": "multipart/form-data; boundary=xyz", "X-Forwarded-For": IP }, body: "--xyz--\r\n" });
    assert.equal(empty.status, 400);
    assert.equal((await empty.json()).message, "Choose one avatar image to upload.");
    assert.equal((await upload(null, [image("jpeg320", "image/jpeg")])).status, 401);
    assert.equal((await upload(user.account, [image("gif", "image/gif")])).json.message, "Use a JPEG, PNG, or WebP image.");
    assert.equal((await upload(user.account, [image("jpeg320", "image/png")])).json.message, "The image content type does not match the uploaded file.");
    assert.equal((await upload(user.account, [image("animated_webp", "image/webp")])).json.message, "Animated images are not supported for avatars.");
    assert.equal((await upload(user.account, [image("png_huge", "image/png")])).json.message, "The uploaded image dimensions exceed the limit.");
    assert.equal((await upload(user.account, [image("truncated_jpeg", "image/jpeg")])).json.message, "The uploaded file is not a valid image.");
    const tooBig = await upload(user.account, [["avatar", new Uint8Array(5 * 1024 * 1024 + 10), "big.jpg", "image/jpeg"]]);
    assert.equal(tooBig.status, 413);
    assert.equal(tooBig.json.message, "The avatar must be 5 MB or smaller.");
    step("multipart and image validation errors match Render");

    // --- successful uploads (WASM codecs) + signed read ---
    const first = await upload(user.account, [image("jpeg320", "image/jpeg", "me.jpg")]);
    assert.equal(first.status, 200, first.text);
    const firstUrl = first.json.avatarUrl;
    assert.match(firstUrl, /^https?:\/\/[^/]+\/api\/community\/avatars\/\d+\/[0-9a-f-]{36}\.webp\?exp=\d+&sig=[A-Za-z0-9_-]+$/);
    const read = await waitFor(firstUrl, 200);
    assert.equal(read.status, 200);
    assert.equal(read.type, "image/webp");
    assert.equal(read.cache, "private, max-age=300");
    assert.equal(read.nosniff, "nosniff");
    assert.equal(new TextDecoder().decode(read.bytes.subarray(8, 12)), "WEBP");
    step(`JPEG uploaded, re-encoded to WebP (${read.bytes.length} bytes) and served from R2 via signed URL`);

    const profile = await env.call("GET", "/api/account/profile", { cookie: user.account, origin: null, ip: IP });
    assert.equal(profile.status, 200, JSON.stringify(profile.json));
    assert.equal(new URL(profile.json.avatarUrl).pathname, new URL(firstUrl).pathname);
    assert.equal((await fetchAvatar(profile.json.avatarUrl)).status, 200);

    const tampered = new URL(firstUrl);
    const sig = tampered.searchParams.get("sig");
    tampered.searchParams.set("sig", (sig[0] === "A" ? "B" : "A") + sig.slice(1));
    assert.equal((await fetchAvatar(tampered.toString())).status, 403);
    const otherUid = new URL(firstUrl);
    const uid = Number(otherUid.pathname.split("/")[4]);
    otherUid.pathname = otherUid.pathname.replace(`/avatars/${uid}/`, `/avatars/${uid + 1}/`);
    assert.equal((await fetchAvatar(otherUid.toString())).status, 403);
    const noSig = new URL(firstUrl);
    noSig.searchParams.delete("sig");
    assert.equal((await fetchAvatar(noSig.toString())).status, 403);
    step("profile avatarUrl, tampered signature and wrong uid rejected");

    for (const [fixture, mime] of [["png300x150", "image/png"], ["webp1000x500", "image/webp"], ["jpeg_orient6", "image/jpeg"]]) {
        const res = await upload(user.account, [image(fixture, mime, `${fixture}.bin`)]);
        assert.equal(res.status, 200, `${fixture}: ${JSON.stringify(res.json)}`);
        assert.equal((await waitFor(res.json.avatarUrl, 200)).status, 200, fixture);
    }
    // Unlinked account: every replaced object is removed (signed URL now 404).
    assert.equal((await fetchAvatar(firstUrl)).status, 404);
    step("PNG / WebP / EXIF-rotated JPEG uploads; replaced unlinked avatars removed from R2");

    // --- Community references keep the object until a manual sync ---
    const linked = await accountOnly(`e2e-avatar-b-${stamp}@example.com`);
    const original = await upload(linked.account, [image("jpeg320", "image/jpeg", "linked.jpg")]);
    assert.equal(original.status, 200, JSON.stringify(original.json));
    const originalUrl = original.json.avatarUrl;
    // SSO + Community registration copies the current avatar key.
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(32).toString("base64url");
    const q = new URLSearchParams({ client_id: "wkjasdka-community", redirect_uri: CALLBACK, state, code_challenge: challenge, code_challenge_method: "S256" });
    const auth = await env.call("GET", `/api/sso/community/authorize?${q}`, { cookie: linked.account, origin: null, ip: "198.51.100.91" });
    assert.equal(auth.status, 302, JSON.stringify(auth.json));
    const exchanged = await env.call("GET", `/api/sso/community/callback?code=${new URL(auth.location).searchParams.get("code")}&state=${state}`, {
        cookie: `wkjasdka_community_sso_state=${state}; wkjasdka_community_sso_verifier=${verifier}`, origin: null, ip: "198.51.100.91"
    });
    assert.equal(exchanged.status, 200, exchanged.text);
    assert.match(exchanged.text, /liuyanlin\.wkjasdka\.net\/community\.html/);
    const community = exchanged.communityCookie;
    const registered = await env.call("POST", "/api/community/register", { cookie: community, origin: COMMUNITY_ORIGIN, body: { confirm: true }, ip: "198.51.100.91" });
    assert.equal(registered.status, 200, JSON.stringify(registered.json));
    const replacement = await upload(linked.account, [image("png300x150", "image/png")]);
    assert.equal(replacement.status, 200, JSON.stringify(replacement.json));
    assert.equal((await waitFor(originalUrl, 200)).status, 200, "Community still references the previous avatar");
    const sync = await env.call("POST", "/api/account/community-profile/sync", { cookie: linked.account, origin: ORIGIN, ip: IP, body: { selectedProfileFields: ["avatar"] } });
    assert.equal(sync.status, 200, JSON.stringify(sync.json));
    assert.equal((await waitFor(originalUrl, 404)).status, 404, "replaced Community avatar removed after sync");
    const feed = await env.call("GET", "/api/community/posts", { cookie: community, origin: null, ip: "198.51.100.91" });
    assert.equal(feed.status, 200, JSON.stringify(feed.json));
    assert.equal(new URL(feed.json.viewer.avatarUrl).pathname, new URL(replacement.json.avatarUrl).pathname);
    assert.equal((await fetchAvatar(feed.json.viewer.avatarUrl)).status, 200);
    step("Community-referenced avatar kept until sync, then removed; feed viewer.avatarUrl served");

    console.log("PASS workerd-e2e-avatar");
} finally {
    await env.close();
}
