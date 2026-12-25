// End-to-end SpecialGo Community SSO / account flow (migration item 3) against
// a running Worker (wrangler dev local D1, or the remote staging Worker) plus
// the mock email server.
//   npx tsx scripts/workerd-e2e-sso.mjs http://127.0.0.1:8787 http://127.0.0.1:8799
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { startMockResend } from "./mock-resend.mjs";

const base = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
const mockUrl = process.argv[3];
const mock = mockUrl ? null : await startMockResend(Number(process.argv[4] || 8799));
const mail = mockUrl || `http://127.0.0.1:${process.argv[4] || 8799}`;
const stamp = Date.now();
const email = `e2e-sso-${stamp}@example.com`;
const PASSWORD = "workerd e2e sso password";
const ORIGIN = "https://specialgo.net";
const COMMUNITY_ORIGIN = "https://liuyanlin.wkjasdka.net";
const CALLBACK = `${COMMUNITY_ORIGIN}/community/sso/callback`;

function step(name) { console.log(`ok - ${name}`); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Simulates script/cloudflare/domain-router.js: /community/sso/callback → /api/sso/community/callback. */
function upstream(path) {
    const q = path.indexOf("?");
    const p = q === -1 ? path : path.slice(0, q);
    return p === "/community/sso/callback" ? "/api/sso/community/callback" + (q === -1 ? "" : path.slice(q)) : path;
}

async function raw(method, path, { body, cookie, origin = ORIGIN, ip = "198.51.100.61" } = {}) {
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
        json,
        cookie: session ? `specialgo_session=${session}` : null,
        communityCookie: community ? `wkjasdka_community_session=${community}` : null,
        cookies
    };
}

async function messages(kind, to) {
    return (await (await fetch(`${mail}/_messages`)).json()).filter(m => m.kind === kind && m.to?.[0] === to);
}

async function lastCode(kind, to, re, { after = 0, timeoutMs = 15000 } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        const list = (await messages(kind, to)).filter(m => Date.parse(m.receivedAt) > after);
        if (list.length) return (list.at(-1).text || list.at(-1).message).match(re)[1];
        await sleep(200);
    }
    throw new Error(`no ${kind} message for ${to}`);
}

function pkce() {
    const verifier = randomBytes(32).toString("base64url");
    return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function authorize(sessionCookie, { clientId = "wkjasdka-community", redirectUri = CALLBACK } = {}) {
    const pk = pkce();
    const state = randomBytes(32).toString("base64url");
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state, code_challenge: pk.challenge, code_challenge_method: "S256" });
    const r = await call("GET", `/api/sso/community/authorize?${q}`, { cookie: sessionCookie, origin: null });
    return { ...r, ...pk, state };
}

function parseCallback(location) {
    const url = new URL(location);
    assert.equal(url.pathname, "/community/sso/callback");
    return { code: url.searchParams.get("code"), state: url.searchParams.get("state"), path: url.pathname };
}

try {
    // --- account (item 1 flow) ---
    const mark0 = Date.now();
    const reg = await call("POST", "/api/register/send-code", { body: { email } });
    assert.equal(reg.status, 200, JSON.stringify(reg.json));
    const regCode = await lastCode("email", email, /code is ([A-Z0-9]{5})/, { after: mark0 });
    const ver = await call("POST", "/api/register/verify-code", { body: { email, code: regCode } });
    assert.equal(ver.status, 200, JSON.stringify(ver.json));
    const done = await call("POST", "/api/register/complete", {
        body: { registrationToken: ver.json.registrationToken, firstName: "Sso", lastName: "E2E", birthDate: "2001-03-04", timezoneOffsetMinutes: 0, gender: "male", password: PASSWORD }
    });
    assert.equal(done.status, 201, JSON.stringify(done.json));
    const account = done.cookie;
    const username = (await call("GET", "/api/session", { cookie: account, origin: null })).json.username;
    step(`account created (${username})`);

    // --- authorize validation ---
    const anonymous = await authorize("");
    assert.equal(anonymous.status, 302);
    assert.ok(anonymous.location.startsWith("https://specialgo.net/specialgo.html?next=wkjasdka-community"), anonymous.location);
    const badClient = await authorize(account, { clientId: "someone-else" });
    assert.equal(badClient.status, 400);
    const badRedirect = await authorize(account, { redirectUri: "https://evil.example/cb" });
    assert.equal(badRedirect.status, 400);
    step("authorize redirects anonymous users to sign-in and rejects bad client/redirect");

    // --- callback: state + PKCE bound, one-time code ---
    const auth = await authorize(account);
    assert.equal(auth.status, 302, JSON.stringify(auth.json));
    assert.ok(auth.location.startsWith(CALLBACK + "?"), auth.location);
    const { code, state, path } = parseCallback(auth.location);
    const ssoCookie = `wkjasdka_community_sso_state=${state}; wkjasdka_community_sso_verifier=${auth.verifier}`;

    const noState = await call("GET", `${path}?code=${code}&state=${state}`, { cookie: `wkjasdka_community_sso_verifier=${auth.verifier}`, origin: null });
    assert.equal(noState.status, 200);
    assert.match(noState.text, /has expired/);
    const wrongVerifier = await call("GET", `${path}?code=${code}&state=${state}`, { cookie: `wkjasdka_community_sso_state=${state}; wkjasdka_community_sso_verifier=${pkce().verifier}`, origin: null });
    assert.match(wrongVerifier.text, /has expired/);
    const wrongClient = await call("GET", `/api/sso/community/connect-callback?code=${code}&state=${state}`, { cookie: ssoCookie, origin: null });
    assert.match(wrongClient.text, /has expired/);
    const exchanged = await call("GET", `${path}?code=${code}&state=${state}`, { cookie: ssoCookie, origin: null });
    assert.equal(exchanged.status, 200, exchanged.text);
    assert.match(exchanged.text, /liuyanlin\.wkjasdka\.net\/community\.html/);
    assert.equal(exchanged.location, null);
    const community = exchanged.communityCookie;
    assert.ok(community);
    const replay = await call("GET", `${path}?code=${code}&state=${state}`, { cookie: ssoCookie, origin: null });
    assert.match(replay.text, /has expired/);
    const replayWithSession = await call("GET", `${path}?code=${code}&state=${state}`, { cookie: `${ssoCookie}; ${community}`, origin: null });
    assert.doesNotMatch(replayWithSession.text, /has expired/);
    assert.match(replayWithSession.text, /liuyanlin\.wkjasdka\.net\/community\.html/);
    step("callback validates state cookie + S256 verifier + client; code is one-time");

    // --- connect client ---
    const connect = await authorize(account, { clientId: "wkjasdka-community-connect", redirectUri: "https://connect.specialgo.net/community/sso/callback" });
    const cq = parseCallback(connect.location);
    const connectDone = await call("GET", `/api/sso/community/connect-callback?code=${cq.code}&state=${cq.state}`, {
        cookie: `wkjasdka_community_sso_state=${cq.state}; wkjasdka_community_sso_verifier=${connect.verifier}`, origin: null
    });
    assert.equal(connectDone.status, 200, connectDone.text);
    assert.match(connectDone.text, /connect\.specialgo\.net/);
    assert.equal(connectDone.location, null);
    assert.ok(connectDone.text.includes(`https://connect.specialgo.net/next=${encodeURIComponent(`${COMMUNITY_ORIGIN}/community.html`)}`.replace(/&/g, "&amp;")));
    step("connect client returns to connect.specialgo.net/next=…");

    // --- community session + register ---
    const sess = await call("GET", "/api/community/session", { cookie: community, origin: null });
    assert.equal(sess.status, 200, JSON.stringify(sess.json));
    assert.equal(sess.json.username, username);
    assert.equal(sess.json.communityRegistered, false);
    const foreignRegister = await call("POST", "/api/community/register", { cookie: community, origin: "https://evil.example", body: { confirm: true } });
    assert.equal(foreignRegister.status, 403);
    const noConfirm = await call("POST", "/api/community/register", { cookie: community, origin: COMMUNITY_ORIGIN, body: {} });
    assert.equal(noConfirm.status, 400);
    const badFields = await call("POST", "/api/community/register", { cookie: community, origin: COMMUNITY_ORIGIN, body: { confirm: true, selectedProfileFields: ["password"] } });
    assert.equal(badFields.status, 400);
    step("community session endpoint; register refuses foreign origins and bad input");

    const registered = await call("POST", "/api/community/register", { cookie: community, origin: COMMUNITY_ORIGIN, body: { confirm: true, selectedProfileFields: ["email", "gender"] } });
    assert.equal(registered.status, 200, JSON.stringify(registered.json));
    assert.deepEqual(registered.json.importedFields, ["name", "avatar", "email", "gender"]);
    const again = await call("POST", "/api/community/register", { cookie: community, origin: COMMUNITY_ORIGIN, body: { confirm: true, selectedProfileFields: [] } });
    assert.equal(again.status, 200, JSON.stringify(again.json));
    assert.deepEqual(again.json.importedFields, []);
    const sess2 = await call("GET", "/api/community/session", { cookie: community, origin: null });
    assert.equal(sess2.json.communityRegistered, true);
    step("community register imports selected fields once; repeat is idempotent");

    // --- account profile + sync ---
    const profile = await call("GET", "/api/account/profile", { cookie: account });
    assert.equal(profile.status, 200, JSON.stringify(profile.json));
    assert.equal(profile.json.communityLinked, true);
    assert.equal(profile.json.birthDate, "2001-03-04");
    const unlinkedSync = await call("POST", "/api/account/community-profile/sync", { cookie: account, body: { selectedProfileFields: [] } });
    assert.equal(unlinkedSync.status, 400);
    const sync = await call("POST", "/api/account/community-profile/sync", { cookie: account, body: { selectedProfileFields: ["email"] } });
    assert.equal(sync.status, 200, JSON.stringify(sync.json));
    assert.deepEqual(sync.json.syncedFields, ["email"]);
    step("account profile reports the Community link; profile sync updates selected fields");

    // --- source logout ends Community session ---
    const pending = await authorize(account);
    const pq = parseCallback(pending.location);
    const out = await call("POST", "/api/logout", { body: {}, cookie: account });
    assert.equal(out.status, 200, JSON.stringify(out.json));
    assert.equal((await call("GET", "/api/community/session", { cookie: community, origin: null })).status, 401);
    const pendingExchange = await call("GET", `${pq.path}?code=${pq.code}&state=${pq.state}`, {
        cookie: `wkjasdka_community_sso_state=${pq.state}; wkjasdka_community_sso_verifier=${pending.verifier}`, origin: null
    });
    assert.match(pendingExchange.text, /has expired/);
    assert.equal(pendingExchange.communityCookie, null);
    step("source logout ends Community sessions and pending codes");
    console.log(`E2E SSO PASSED for ${email}`);
} finally {
    if (mock) await mock.close();
}
