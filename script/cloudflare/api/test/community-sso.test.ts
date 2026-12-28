// Community SSO (migration item 3): authorize/callback PKCE flow, one-time
// codes, source-session binding, Community session guard, explicit Community
// registration with handle allocation, account profile read and manual
// Community profile retrieval. Runs createApp end-to-end on node:sqlite.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { type AddressInfo } from "node:net";
import { createHash, randomBytes } from "node:crypto";
import { createApp, type AppWithDeps } from "../src/app.ts";
import { createFakeD1, asD1, type FakeD1 } from "./fake-d1.ts";
import type { EmailMessage, Logger, SendEmail } from "../src/types.ts";

function landing(res: { text: string }): string | null {
    const match = res.text.match(/data-landing-url="([^"]*)"/);
    return match ? match[1].replace(/&amp;/g, "&") : null;
}
function assertBlankLanding(text: string): void {
    assert.match(text, /data-landing-url="[^"]+"[^>]*hidden/);
    assert.match(text, /background:#000/);
    assert.doesNotMatch(text, /Signing you in to Community|This Community sign-in link has expired|>Continue</);
}

const SECRET = "community-sso-test-secret-0123456789abcdef";
const START = Date.parse("2026-12-24T07:00:10.000Z");
const ACCOUNT_ORIGIN = "https://specialgo.net";
const COMMUNITY_ORIGIN = "https://liuyanlin.wkjasdka.net";
const CALLBACK = `${COMMUNITY_ORIGIN}/community/sso/callback`;
const CONNECT_CALLBACK = "https://connect.specialgo.net/community/sso/callback";
const PASSWORD = "correct horse battery";

interface Ctx { d1: FakeD1; app: AppWithDeps; sent: EmailMessage[]; clock: { t: number }; base: string }
interface Res { status: number; location: string | null; cookies: string[]; json: Record<string, unknown> | null; text: string }

function setup(): Omit<Ctx, "base"> {
    const d1 = createFakeD1();
    d1.applyMigration("../migrations/0001_account_core.sql");
    d1.applyMigration("../migrations/0002_login_security.sql");
    d1.applyMigration("../migrations/0003_community_sso.sql"); d1.applyMigration("../migrations/0004_community_core.sql");
    d1.applyMigration("../migrations/0005_community_push.sql"); d1.applyMigration("../migrations/0006_account_emails_language_sync.sql"); d1.applyMigration("../migrations/0007_community_sponsor_badges.sql");
    const clock = { t: START };
    const sent: EmailMessage[] = [];
    const sendEmail: SendEmail = async message => { sent.push(message); return { ok: true, id: `email-${sent.length}` }; };
    const logger: Logger = { error(...a: unknown[]) { if (process.env.DBG) console.log("LOGERR", ...a); }, warn(...a: unknown[]) { if (process.env.DBG) console.log("LOGWARN", ...a); }, log() {}, info() {} };
    const app = createApp({
        db: asD1(d1),
        env: { RESEND_API_KEY: "re_test", RESEND_FROM_EMAIL: "SpecialGo <no-reply@specialgo.net>", EMAIL_OTP_HMAC_SECRET: SECRET },
        now: () => clock.t,
        sendEmail,
        logger
    });
    return { d1, app, sent, clock };
}

async function withServer(fn: (ctx: Ctx) => Promise<void>): Promise<void> {
    const ctx = setup();
    const server = ctx.app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try { await fn({ ...ctx, base }); } finally { await new Promise<void>(r => server.close(() => r())); }
}

async function call(ctx: Ctx, method: string, path: string, { cookie = "", origin = ACCOUNT_ORIGIN, body }: { cookie?: string; origin?: string | null; body?: Record<string, unknown> } = {}): Promise<Res> {
    const headers: Record<string, string> = { "X-Forwarded-For": "203.0.113.9" };
    if (cookie) headers.Cookie = cookie;
    if (origin) headers.Origin = origin;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${ctx.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* redirects and HTML pages have no JSON */ }
    const cookies = res.headers.getSetCookie();
    return { status: res.status, location: res.headers.get("location"), cookies, json, text };
}

function cookieValue(res: Res, name: string): string | null {
    for (const c of res.cookies) {
        const m = c.match(new RegExp(`^${name}=([^;]*)`));
        if (m) return m[1];
    }
    return null;
}

interface Account { username: string; accountId: string; cookie: string; uid: number }

async function createAccount(ctx: Ctx, email: string, firstName = "Alice", lastName = "Tester"): Promise<Account> {
    await call(ctx, "POST", "/api/register/send-code", { body: { email } });
    const code = (ctx.sent.at(-1)!.text.match(/code is ([A-Z0-9]{5})/) as RegExpMatchArray)[1];
    ctx.clock.t += 61_000;
    const verify = await call(ctx, "POST", "/api/register/verify-code", { body: { email, code } });
    assert.equal(verify.status, 200);
    const done = await call(ctx, "POST", "/api/register/complete", {
        body: { registrationToken: verify.json!.registrationToken, firstName, lastName, birthDate: "2000-01-02", timezoneOffsetMinutes: 0, gender: "prefer-not-to-say", password: PASSWORD }
    });
    assert.equal(done.status, 201);
    const sessionCookie = cookieValue(done, "specialgo_session")!;
    const row = ctx.d1._raw.prepare("SELECT account_id, username FROM account_profiles WHERE email_key = ?").get(email) as { account_id: string; username: string };
    const uid = Number((ctx.d1._raw.prepare("SELECT uid FROM account_profiles WHERE account_id = ?").get(row.account_id) as { uid: number }).uid);
    return { username: row.username, accountId: row.account_id, cookie: `specialgo_session=${sessionCookie}`, uid };
}

function pkce(): { verifier: string; challenge: string } {
    const verifier = randomBytes(32).toString("base64url");
    return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function authorize(ctx: Ctx, cookie: string, { clientId = "wkjasdka-community", redirectUri = CALLBACK, pk = pkce(), state = randomBytes(32).toString("base64url"), method = "S256" } = {}): Promise<Res & { verifier: string; state: string }> {
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, state, code_challenge: pk.challenge, code_challenge_method: method });
    const res = await call(ctx, "GET", `/api/sso/community/authorize?${q}`, { cookie, origin: null });
    return { ...res, verifier: pk.verifier, state };
}

// Production reaches the Worker through script/cloudflare/domain-router.js, which
// rewrites /community/sso/callback (on the Community or Connect origin) to
// /api/sso/community/callback. The tests simulate that hop explicitly.
function callbackQuery(location: string | null, clientId = "wkjasdka-community"): { code: string; state: string; path: string } {
    assert.ok(location);
    const url = new URL(location);
    assert.equal(url.pathname, "/community/sso/callback");
    const path = clientId === "wkjasdka-community-connect" ? "/api/sso/community/connect-callback" : "/api/sso/community/callback";
    return { code: url.searchParams.get("code")!, state: url.searchParams.get("state")!, path };
}

async function ssoLogin(ctx: Ctx, account: Account): Promise<string> {
    const auth = await authorize(ctx, account.cookie);
    assert.equal(auth.status, 302);
    const { code, state, path } = callbackQuery(auth.location);
    const res = await call(ctx, "GET", `${path}?code=${code}&state=${state}`, {
        cookie: `wkjasdka_community_sso_state=${state}; wkjasdka_community_sso_verifier=${auth.verifier}`,
        origin: null
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(landing(res), `${COMMUNITY_ORIGIN}/community.html`);
    const token = cookieValue(res, "wkjasdka_community_session");
    assert.ok(token);
    return `wkjasdka_community_session=${token}`;
}

test("authorize: validates the PKCE request and requires a valid source session", async () => {
    await withServer(async ctx => {
        const bad = await authorize(ctx, "", { method: "plain" });
        assert.equal(bad.status, 400);
        assert.equal(bad.json?.message, "Invalid Community sign-in request.");
        const foreign = await authorize(ctx, "", { redirectUri: "https://evil.example/cb" });
        assert.equal(foreign.status, 400);
        const noSession = await authorize(ctx, "");
        assert.equal(noSession.status, 302);
        assert.equal(noSession.location, "https://specialgo.net/specialgo.html?next=wkjasdka-community");
        const connect = await authorize(ctx, "", { clientId: "wkjasdka-community-connect", redirectUri: CONNECT_CALLBACK });
        assert.equal(connect.location, "https://specialgo.net/specialgo.html?next=wkjasdka-community-connect");
    });
});

test("SSO: PKCE exchange, one-time code, expiry, verifier and client binding", async () => {
    await withServer(async ctx => {
        const account = await createAccount(ctx, "alice@example.com");
        const auth = await authorize(ctx, account.cookie);
        assert.equal(auth.status, 302);
        const { code, state, path } = callbackQuery(auth.location);

        // Rejected links are no longer dead ends: the visitor gets a page that
        // restarts Community sign-in instead of the old JSON error.
        const noStateCookie = await call(ctx, "GET", `${path}?code=${code}&state=${state}`, { cookie: `wkjasdka_community_sso_verifier=${auth.verifier}`, origin: null });
        assert.equal(noStateCookie.status, 200);
        assert.equal(landing(noStateCookie), `${COMMUNITY_ORIGIN}/community.html`);
        assertBlankLanding(noStateCookie.text);
        assert.equal(noStateCookie.json, null);

        const wrongVerifier = await call(ctx, "GET", `${path}?code=${code}&state=${state}`, {
            cookie: `wkjasdka_community_sso_state=${state}; wkjasdka_community_sso_verifier=${pkce().verifier}`, origin: null
        });
        assertBlankLanding(wrongVerifier.text);

        const ok = await call(ctx, "GET", `${path}?code=${code}&state=${state}`, {
            cookie: `wkjasdka_community_sso_state=${state}; wkjasdka_community_sso_verifier=${auth.verifier}`, origin: null
        });
        assert.equal(ok.status, 200);
        assert.equal(landing(ok), `${COMMUNITY_ORIGIN}/community.html`);
        assertBlankLanding(ok.text);
        assert.ok(ok.text.includes(`location.replace("https://liuyanlin.wkjasdka.net/community.html")`));
        const token = cookieValue(ok, "wkjasdka_community_session");
        assert.ok(token);

        // Replay: an old callback URL opened again in a browser that already
        // holds the Community session just continues (production report).
        const replayWithSession = await call(ctx, "GET", `${path}?code=${code}&state=${state}`, {
            cookie: `wkjasdka_community_sso_state=${state}; wkjasdka_community_sso_verifier=${auth.verifier}; wkjasdka_community_session=${token}`, origin: null
        });
        assert.equal(replayWithSession.status, 200);
        assert.equal(landing(replayWithSession), `${COMMUNITY_ORIGIN}/community.html`);
        assertBlankLanding(replayWithSession.text);

        const replay = await call(ctx, "GET", `${path}?code=${code}&state=${state}`, {
            cookie: `wkjasdka_community_sso_state=${state}; wkjasdka_community_sso_verifier=${auth.verifier}`, origin: null
        });
        assertBlankLanding(replay.text);

        // Wrong client: a community code cannot be exchanged on connect-callback.
        const auth2 = await authorize(ctx, account.cookie);
        const q2 = callbackQuery(auth2.location);
        const wrongClient = await call(ctx, "GET", `/api/sso/community/connect-callback?code=${q2.code}&state=${q2.state}`, {
            cookie: `wkjasdka_community_sso_state=${q2.state}; wkjasdka_community_sso_verifier=${auth2.verifier}`, origin: null
        });
        assert.equal(landing(wrongClient), `https://connect.specialgo.net/next=${encodeURIComponent(`${COMMUNITY_ORIGIN}/community.html`)}`);
        assertBlankLanding(wrongClient.text);

        // Expired code (60 s).
        const auth3 = await authorize(ctx, account.cookie);
        const q3 = callbackQuery(auth3.location);
        ctx.clock.t += 61_000;
        const expired = await call(ctx, "GET", `${q3.path}?code=${q3.code}&state=${q3.state}`, {
            cookie: `wkjasdka_community_sso_state=${q3.state}; wkjasdka_community_sso_verifier=${auth3.verifier}`, origin: null
        });
        assertBlankLanding(expired.text);
    });
});

test("SSO: connect client returns to connect.specialgo.net; source logout ends Community sessions", async () => {
    await withServer(async ctx => {
        const account = await createAccount(ctx, "bob@example.com", "Bob", "Builder");
        const auth = await authorize(ctx, account.cookie, { clientId: "wkjasdka-community-connect", redirectUri: CONNECT_CALLBACK });
        const { code, state, path } = callbackQuery(auth.location, "wkjasdka-community-connect");
        const ok = await call(ctx, "GET", `${path}?code=${code}&state=${state}`, {
            cookie: `wkjasdka_community_sso_state=${state}; wkjasdka_community_sso_verifier=${auth.verifier}`, origin: null
        });
        assert.equal(ok.status, 200);
        assert.equal(landing(ok), `https://connect.specialgo.net/next=${encodeURIComponent(`${COMMUNITY_ORIGIN}/community.html`)}`);

        const community = await ssoLogin(ctx, account);
        const session = await call(ctx, "GET", "/api/community/session", { cookie: community, origin: null });
        assert.equal(session.status, 200);
        assert.equal(session.json?.username, account.username);
        assert.equal(session.json?.communityRegistered, false);
        assert.equal(typeof session.json?.expiresAt, "string");

        const foreignWrite = await call(ctx, "POST", "/api/community/register", { cookie: community, origin: "https://evil.example", body: { confirm: true } });
        assert.equal(foreignWrite.status, 403);

        // A pending code dies with its source session.
        const pending = await authorize(ctx, account.cookie);
        const pendingQ = callbackQuery(pending.location);
        const logout = await call(ctx, "POST", "/api/logout", { cookie: account.cookie });
        assert.equal(logout.status, 200);
        const afterLogout = await call(ctx, "GET", "/api/community/session", { cookie: community, origin: null });
        assert.equal(afterLogout.status, 401);
        const exchange = await call(ctx, "GET", `${pendingQ.path}?code=${pendingQ.code}&state=${pendingQ.state}`, {
            cookie: `wkjasdka_community_sso_state=${pendingQ.state}; wkjasdka_community_sso_verifier=${pending.verifier}`, origin: null
        });
        assertBlankLanding(exchange.text);
    });
});

test("Community register: confirmation, profile import, idempotency, handle collision", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com", "Alice", "Anderson");
        // Registration already stores the default English row; switch it to zh-CN.
        ctx.d1._raw.prepare("UPDATE account_language_preferences SET primary_locale = 'zh-CN' WHERE account_id = ?").run(alice.accountId);
        ctx.d1._raw.prepare("INSERT INTO account_appearance_preferences (account_id) VALUES (?)").run(alice.accountId);

        const profileBefore = await call(ctx, "GET", "/api/account/profile", { cookie: alice.cookie });
        assert.equal(profileBefore.status, 200);
        assert.equal(profileBefore.json?.communityLinked, false);
        assert.equal(profileBefore.json?.avatarUrl, null);
        assert.equal(profileBefore.json?.uid, String(alice.uid));
        assert.match(String(profileBefore.json?.createdDate), /^\d{4}\.\d{2}\.\d{2}$/);
        assert.equal(profileBefore.json?.birthDate, "2000-01-02");

        const noConfirm = await call(ctx, "POST", "/api/community/register", { cookie: "", origin: COMMUNITY_ORIGIN, body: { confirm: true } });
        assert.equal(noConfirm.status, 401);

        const community = await ssoLogin(ctx, alice);
        const badFields = await call(ctx, "POST", "/api/community/register", { cookie: community, origin: COMMUNITY_ORIGIN, body: { confirm: true, selectedProfileFields: ["password"] } });
        assert.equal(badFields.status, 400);
        assert.equal(badFields.json?.message, "The selected Community profile fields are invalid.");
        const notConfirmed = await call(ctx, "POST", "/api/community/register", { cookie: community, origin: COMMUNITY_ORIGIN, body: {} });
        assert.equal(notConfirmed.status, 400);

        const registered = await call(ctx, "POST", "/api/community/register", { cookie: community, origin: COMMUNITY_ORIGIN, body: { confirm: true, selectedProfileFields: ["email", "language"] } });
        assert.equal(registered.status, 200, JSON.stringify(registered.json));
        assert.deepEqual(registered.json?.importedFields, ["name", "avatar", "email", "language"]);
        const profile = ctx.d1._raw.prepare("SELECT community_username, nickname, email, preferred_locale, gender, appearance_preference FROM community_profiles WHERE account_id = ?").get(alice.accountId) as Record<string, unknown>;
        assert.equal(profile.community_username, alice.username);
        assert.equal(profile.nickname, "Alice Anderson");
        assert.equal(profile.email, "alice@example.com");
        assert.equal(profile.preferred_locale, "zh-CN");
        assert.equal(profile.gender, null);
        assert.equal(profile.appearance_preference, null);
        const link = ctx.d1._raw.prepare("SELECT link_method, initial_profile_synced_at, selected_profile_fields FROM community_account_links WHERE account_id = ?").get(alice.accountId) as Record<string, unknown>;
        assert.equal(link.link_method, "explicit_confirmation");
        assert.ok(link.initial_profile_synced_at);
        assert.deepEqual(JSON.parse(String(link.selected_profile_fields)), ["name", "avatar", "email", "language"]);

        const again = await call(ctx, "POST", "/api/community/register", { cookie: community, origin: COMMUNITY_ORIGIN, body: { confirm: true, selectedProfileFields: [] } });
        assert.equal(again.status, 200);
        assert.deepEqual(again.json?.importedFields, []);
        const session = await call(ctx, "GET", "/api/community/session", { cookie: community, origin: null });
        assert.equal(session.json?.communityRegistered, true);

        // Bob's natural handle is squatted by another account's Community profile.
        const bob = await createAccount(ctx, "bob@example.com", "Bob", "Brown");
        ctx.d1._raw.prepare("UPDATE community_profiles SET community_username = ?, uid = 999 WHERE account_id = ?").run(bob.username, alice.accountId);
        const bobCommunity = await ssoLogin(ctx, bob);
        const bobRegistered = await call(ctx, "POST", "/api/community/register", { cookie: bobCommunity, origin: "https://connect.specialgo.net", body: { confirm: true } });
        assert.equal(bobRegistered.status, 200, JSON.stringify(bobRegistered.json));
        const bobProfile = ctx.d1._raw.prepare("SELECT community_username FROM community_profiles WHERE account_id = ?").get(bob.accountId) as { community_username: string };
        assert.equal(bobProfile.community_username, `member-${bob.uid}`);
        const aliceProfile = ctx.d1._raw.prepare("SELECT community_username FROM community_profiles WHERE account_id = ?").get(alice.accountId) as { community_username: string };
        assert.equal(aliceProfile.community_username, bob.username, "another account's handle is never overwritten");
    });
});

test("Community profile sync: requires a link, updates only selected fields", async () => {
    await withServer(async ctx => {
        const carol = await createAccount(ctx, "carol@example.com", "Carol", "Clark");
        const unlinked = await call(ctx, "POST", "/api/account/community-profile/sync", { cookie: carol.cookie, body: { selectedProfileFields: ["email"] } });
        assert.equal(unlinked.status, 409);
        assert.equal(unlinked.json?.communityLinked, false);
        const empty = await call(ctx, "POST", "/api/account/community-profile/sync", { cookie: carol.cookie, body: { selectedProfileFields: [] } });
        assert.equal(empty.status, 400);
        const invalid = await call(ctx, "POST", "/api/account/community-profile/sync", { cookie: carol.cookie, body: { selectedProfileFields: ["nope"] } });
        assert.equal(invalid.status, 400);

        const community = await ssoLogin(ctx, carol);
        const registered = await call(ctx, "POST", "/api/community/register", { cookie: community, origin: COMMUNITY_ORIGIN, body: { confirm: true } });
        assert.equal(registered.status, 200);
        ctx.d1._raw.prepare("UPDATE account_profiles SET nickname = 'Carol C', email = 'carol2@example.com' WHERE account_id = ?").run(carol.accountId);
        ctx.d1._raw.prepare("INSERT INTO account_appearance_preferences (account_id, appearance_preference) VALUES (?, 'dark')").run(carol.accountId);

        const synced = await call(ctx, "POST", "/api/account/community-profile/sync", { cookie: carol.cookie, body: { selectedProfileFields: ["email"] } });
        assert.equal(synced.status, 200, JSON.stringify(synced.json));
        assert.deepEqual(synced.json?.syncedFields, ["email"]);
        const row = ctx.d1._raw.prepare("SELECT nickname, email, appearance_preference FROM community_profiles WHERE account_id = ?").get(carol.accountId) as Record<string, unknown>;
        assert.equal(row.email, "carol2@example.com");
        assert.equal(row.nickname, "Carol Clark", "unselected fields are untouched");
        assert.equal(row.appearance_preference, null);

        const profile = await call(ctx, "GET", "/api/account/profile", { cookie: carol.cookie });
        assert.equal(profile.status, 200);
        assert.equal(profile.json?.communityLinked, true);
        assert.deepEqual(profile.json?.communitySelectedProfileFields, ["name", "avatar"]);
        assert.deepEqual(profile.json?.communityLastManualProfileFields, ["email"]);
        assert.equal(typeof profile.json?.communityProfileSyncedAt, "string");

        const unauth = await call(ctx, "GET", "/api/account/profile", { cookie: "" });
        assert.equal(unauth.status, 401);
    });
});
