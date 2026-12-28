// Shared harness for the Community route tests (items 3+): createApp on
// node:sqlite (fake D1), real HTTP through express, registration, Community
// SSO login and Community registration.
import assert from "node:assert/strict";
import { once } from "node:events";
import { type AddressInfo } from "node:net";
import { createHash, randomBytes } from "node:crypto";
import { createApp, type AppWithDeps, type CreateAppOptions } from "../src/app.ts";
import { createFakeD1, asD1, type FakeD1 } from "./fake-d1.ts";
import type { EmailMessage, Logger, SendEmail } from "../src/types.ts";

export const SECRET = "community-sso-test-secret-0123456789abcdef";
export const START = Date.parse("2026-12-24T07:00:10.000Z");
export const ACCOUNT_ORIGIN = "https://specialgo.net";
export const COMMUNITY_ORIGIN = "https://liuyanlin.wkjasdka.net";
export const CONNECT_ORIGIN = "https://connect.specialgo.net";
export const CALLBACK = `${COMMUNITY_ORIGIN}/community/sso/callback`;
export const CONNECT_CALLBACK = `${CONNECT_ORIGIN}/community/sso/callback`;
export const PASSWORD = "correct horse battery";

export interface Ctx { d1: FakeD1; app: AppWithDeps; sent: EmailMessage[]; clock: { t: number }; base: string }
export interface Res { status: number; location: string | null; cookies: string[]; json: Record<string, unknown> | null; headers: Headers; text: string }
export interface Account { username: string; accountId: string; cookie: string; uid: number }

export const quietLogger = (): Logger => ({
    error(...a: unknown[]) { if (process.env.DBG) console.log("LOGERR", ...a); },
    warn(...a: unknown[]) { if (process.env.DBG) console.log("LOGWARN", ...a); },
    log() {}, info() {}
});

export function setup(options: Partial<CreateAppOptions> = {}): Omit<Ctx, "base"> {
    const d1 = createFakeD1();
    d1.applyMigration("../migrations/0001_account_core.sql");
    d1.applyMigration("../migrations/0002_login_security.sql");
    d1.applyMigration("../migrations/0003_community_sso.sql");
    d1.applyMigration("../migrations/0004_community_core.sql");
    d1.applyMigration("../migrations/0005_community_push.sql"); d1.applyMigration("../migrations/0006_account_emails_language_sync.sql");
    d1.applyMigration("../migrations/0007_community_sponsor_badges.sql");
    const clock = { t: START };
    const sent: EmailMessage[] = [];
    const sendEmail: SendEmail = async message => { sent.push(message); return { ok: true, id: `email-${sent.length}` }; };
    const app = createApp({
        db: asD1(d1),
        env: { RESEND_API_KEY: "re_test", RESEND_FROM_EMAIL: "SpecialGo <no-reply@specialgo.net>", EMAIL_OTP_HMAC_SECRET: SECRET },
        now: () => clock.t,
        sendEmail,
        logger: quietLogger(),
        ...options
    });
    return { d1, app, sent, clock };
}

export async function withServer(fn: (ctx: Ctx) => Promise<void>, options: Partial<CreateAppOptions> = {}): Promise<void> {
    const ctx = setup(options);
    const server = ctx.app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try { await fn({ ...ctx, base }); } finally { await new Promise<void>(r => server.close(() => r())); }
}

export async function call(ctx: Ctx, method: string, path: string, { cookie = "", origin = ACCOUNT_ORIGIN, body, ip = "203.0.113.9" }: { cookie?: string; origin?: string | null; body?: Record<string, unknown>; ip?: string } = {}): Promise<Res> {
    const headers: Record<string, string> = { "X-Forwarded-For": ip };
    if (cookie) headers.Cookie = cookie;
    if (origin) headers.Origin = origin;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${ctx.base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* redirects and HTML pages have no JSON */ }
    const cookies = res.headers.getSetCookie();
    return { status: res.status, location: res.headers.get("location"), cookies, json, headers: res.headers, text };
}

/** Community SSO callback now answers with a self-navigating HTML page. */
export function landingUrl(res: Res): string | null {
    const match = res.text.match(/data-landing-url="([^"]*)"/);
    if (!match) return null;
    return match[1].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

export const EXPIRED_LANDING_TEXT = "This Community sign-in link has expired.";

export function cookieValue(res: Res, name: string): string | null {
    for (const c of res.cookies) {
        const m = c.match(new RegExp(`^${name}=([^;]*)`));
        if (m) return m[1];
    }
    return null;
}

export async function createAccount(ctx: Ctx, email: string, firstName = "Alice", lastName = "Tester", birthDate = "2000-01-02", gender = "prefer-not-to-say"): Promise<Account> {
    await call(ctx, "POST", "/api/register/send-code", { body: { email } });
    const code = (ctx.sent.at(-1)!.text.match(/code is ([A-Z0-9]{5})/) as RegExpMatchArray)[1];
    ctx.clock.t += 61_000;
    const verify = await call(ctx, "POST", "/api/register/verify-code", { body: { email, code } });
    assert.equal(verify.status, 200);
    const done = await call(ctx, "POST", "/api/register/complete", {
        body: { registrationToken: verify.json!.registrationToken, firstName, lastName, birthDate, timezoneOffsetMinutes: 0, gender, password: PASSWORD }
    });
    assert.equal(done.status, 201, JSON.stringify(done.json));
    const sessionCookie = cookieValue(done, "specialgo_session")!;
    const row = ctx.d1._raw.prepare("SELECT account_id, username FROM account_profiles WHERE email_key = ?").get(email) as { account_id: string; username: string };
    const uid = Number((ctx.d1._raw.prepare("SELECT uid FROM account_profiles WHERE account_id = ?").get(row.account_id) as { uid: number }).uid);
    return { username: row.username, accountId: row.account_id, cookie: `specialgo_session=${sessionCookie}`, uid };
}

function pkce(): { verifier: string; challenge: string } {
    const verifier = randomBytes(32).toString("base64url");
    return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export interface CallbackQuery { code: string; state: string; path: string }

/** Production hop through domain-router.js: /community/sso/callback → /api/sso/community/callback. */
export function callbackQuery(location: string | null, clientId = "wkjasdka-community"): CallbackQuery {
    assert.ok(location);
    const url = new URL(location);
    assert.equal(url.pathname, "/community/sso/callback");
    const path = clientId === "wkjasdka-community-connect" ? "/api/sso/community/connect-callback" : "/api/sso/community/callback";
    return { code: url.searchParams.get("code")!, state: url.searchParams.get("state")!, path };
}

export async function ssoLogin(ctx: Ctx, account: Account): Promise<string> {
    const pk = pkce();
    const state = randomBytes(32).toString("base64url");
    const q = new URLSearchParams({ client_id: "wkjasdka-community", redirect_uri: CALLBACK, state, code_challenge: pk.challenge, code_challenge_method: "S256" });
    const auth = await call(ctx, "GET", `/api/sso/community/authorize?${q}`, { cookie: account.cookie, origin: null });
    assert.equal(auth.status, 302, JSON.stringify(auth.json));
    const { code } = callbackQuery(auth.location);
    const res = await call(ctx, "GET", `/api/sso/community/callback?code=${code}&state=${state}`, {
        cookie: `wkjasdka_community_sso_state=${state}; wkjasdka_community_sso_verifier=${pk.verifier}`,
        origin: null
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(landingUrl(res), `${COMMUNITY_ORIGIN}/community.html`);
    const token = cookieValue(res, "wkjasdka_community_session");
    assert.ok(token);
    return `wkjasdka_community_session=${token}`;
}

/** Full Community login + registration; returns the Community session cookie. */
export async function registerCommunity(ctx: Ctx, account: Account): Promise<string> {
    const community = await ssoLogin(ctx, account);
    const registered = await call(ctx, "POST", "/api/community/register", { cookie: community, origin: COMMUNITY_ORIGIN, body: { confirm: true } });
    assert.equal(registered.status, 200, JSON.stringify(registered.json));
    return community;
}
