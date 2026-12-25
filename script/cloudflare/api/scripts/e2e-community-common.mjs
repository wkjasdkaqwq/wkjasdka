// Shared helpers for the workerd/staging e2e scripts (items 3–5): HTTP client
// with the domain-router hop, mock-mailbox polling, and a full account +
// Community registration flow.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { startMockResend } from "./mock-resend.mjs";

export const PASSWORD = "workerd e2e community password";
export const ORIGIN = "https://specialgo.net";
export const COMMUNITY_ORIGIN = "https://liuyanlin.wkjasdka.net";
export const CALLBACK = `${COMMUNITY_ORIGIN}/community/sso/callback`;

export function step(name) { console.log(`ok - ${name}`); }
export const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Simulates script/cloudflare/domain-router.js: /community/sso/callback → /api/sso/community/callback. */
function upstream(path) {
    const q = path.indexOf("?");
    const p = q === -1 ? path : path.slice(0, q);
    return p === "/community/sso/callback" ? "/api/sso/community/callback" + (q === -1 ? "" : path.slice(q)) : path;
}

function cookieValue(cookies, name) {
    for (const c of cookies) {
        const m = c.match(new RegExp(`(?:^|[;, ])${name}=([^;]*)`));
        if (m) return m[1];
    }
    return null;
}

/** argv: [workerUrl, mockUrl?, mockPort?]. Without mockUrl a local mock is started. */
export async function openEnv(argv) {
    const base = (argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
    const mockUrl = argv[3];
    const mock = mockUrl ? null : await startMockResend(Number(argv[4] || 8799));
    const mail = mockUrl || `http://127.0.0.1:${argv[4] || 8799}`;

    async function call(method, path, { body, cookie, origin = ORIGIN, ip = "198.51.100.70" } = {}) {
        const h = { "X-Forwarded-For": ip };
        if (body !== undefined) h["Content-Type"] = "application/json";
        if (cookie) h.Cookie = cookie;
        if (origin) h.Origin = origin;
        const r = await fetch(base + upstream(path), { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
        const text = await r.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* redirects and HTML pages have no JSON */ }
        const all = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get("set-cookie") || ""];
        const cookies = all.filter(Boolean);
        const session = cookieValue(cookies, "specialgo_session");
        const community = cookieValue(cookies, "wkjasdka_community_session");
        const languageSync = cookieValue(cookies, "wkjasdka_language_sync");
        return {
            status: r.status,
            text,
            location: r.headers.get("location"),
            retryAfter: r.headers.get("retry-after"),
            cacheControl: r.headers.get("cache-control"),
            json,
            cookie: session ? `specialgo_session=${session}` : null,
            communityCookie: community ? `wkjasdka_community_session=${community}` : null,
            languageSyncCookie: languageSync ? `wkjasdka_language_sync=${languageSync}` : null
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

    /** Registration (item 1) + SSO handoff (item 3) + Community registration. */
    async function communityLogin({ email, firstName, lastName, ip, selectedProfileFields = [] }) {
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
        const community = exchanged.communityCookie;
        assert.ok(community);
        const registered = await call("POST", "/api/community/register", { cookie: community, origin: COMMUNITY_ORIGIN, body: { confirm: true, selectedProfileFields }, ip });
        assert.equal(registered.status, 200, JSON.stringify(registered.json));
        return { email, account, community, username, ip };
    }

    return {
        call,
        mail,
        communityLogin,
        async close() { if (mock) await mock.close(); }
    };
}
