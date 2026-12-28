import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { type AddressInfo } from "node:net";
import { createApp, type AppWithDeps } from "../src/app.ts";
import { createFakeD1, asD1, type FakeD1 } from "./fake-d1.ts";
import { generateTotpCode } from "../src/lib/security.ts";
import type { EmailMessage, Logger, SendEmail } from "../src/types.ts";

const SECRET = "login-security-test-secret-0123456789abcdef";
const START = Date.parse("2026-12-24T07:00:10.000Z");
const ORIGIN = "https://specialgo.net";
const PASSWORD = "correct horse battery";

interface SmsRequest {
    url: Parameters<typeof fetch>[0];
    body: Record<string, string>;
}

interface SetupResult {
    d1: FakeD1;
    app: AppWithDeps;
    sent: EmailMessage[];
    sms: SmsRequest[];
    clock: { t: number };
}

interface Ctx extends SetupResult {
    base: string;
}

interface ApiOptions {
    body?: Record<string, unknown> | string;
    cookie?: string | null;
    origin?: string | null;
    headers?: Record<string, string>;
    ip?: string;
}

interface ApiResponse<T> {
    status: number;
    headers: Headers;
    json: T;
}

interface ApiJson {
    success?: boolean;
    message?: string;
    verificationRequired?: boolean;
    restartLogin?: boolean;
}

interface RegistrationVerifyJson {
    registrationToken: string;
}

interface SessionJson {
    username: string;
}

interface AuthenticatorSetupJson {
    secret: string;
    qrDataUrl: string;
}

interface AuthenticatorStatusJson {
    enabled: boolean;
    enabledAt: string | null;
}

interface LoginChallengeJson {
    authenticatorRequired?: boolean;
    authenticatorAvailable?: boolean;
    availableMethods: string[];
    challengeToken: string;
}

interface TwoStepStatusJson {
    availableMethods: string[];
    verificationMethods: string[];
}

interface EnabledJson {
    enabled: boolean;
}

interface RecoveryCodesJson {
    codes: string[];
}

interface RecoveryStatusJson {
    enabled: boolean;
    availableCount: number;
    usedCount: number;
}

interface VerificationJson {
    verificationTicket: string;
}

interface PasswordChangeJson {
    signedOutCount: number;
}

interface SessionRow {
    id: string;
    isCurrent: boolean;
    createdAt: string;
}

interface SessionsJson {
    sessions: SessionRow[];
}

interface RenameSessionJson {
    deviceName: string;
}

interface HandoffJson {
    handoffCode: string;
}

interface PhoneNumberJson {
    phoneNumber: string;
    maskedPhoneNumber: string;
}

interface Account {
    email: string;
    username: string;
    password: string;
    cookie: string | null;
    accountId: string;
}

interface LoginUserRow {
    username: string;
    account_id: string;
}

function rowOf<T>(row: unknown): T { return row as T; }

function setup(): SetupResult {
    const d1 = createFakeD1();
    d1.applyMigration("../migrations/0001_account_core.sql");
    d1.applyMigration("../migrations/0002_login_security.sql"); d1.applyMigration("../migrations/0003_community_sso.sql"); d1.applyMigration("../migrations/0004_community_core.sql"); d1.applyMigration("../migrations/0005_community_push.sql"); d1.applyMigration("../migrations/0006_account_emails_language_sync.sql"); d1.applyMigration("../migrations/0007_community_sponsor_badges.sql");
    const clock = { t: START };
    const sent: EmailMessage[] = [];
    const sms: SmsRequest[] = [];
    const sendEmail: SendEmail = async message => { sent.push(message); return { ok: true, id: `email-${sent.length}` }; };
    const fetchImpl: typeof fetch = async (url, init) => {
        sms.push({ url, body: Object.fromEntries(new URLSearchParams(String(init!.body))) });
        return new Response(JSON.stringify({ success: true, textId: sms.length }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const logger: Logger = { error(...a: unknown[]) { if (process.env.DBG) console.log("LOGERR", ...a); }, warn(...a: unknown[]) { if (process.env.DBG) console.log("LOGWARN", ...a); }, log() {}, info() {} };
    const app = createApp({
        db: asD1(d1),
        env: {
            RESEND_API_KEY: "re_test", RESEND_FROM_EMAIL: "SpecialGo <no-reply@specialgo.net>",
            EMAIL_OTP_HMAC_SECRET: SECRET, TEXTBELT_API_KEY: "tb_test", TEXTBELT_BASE_URL: "https://sms.mock"
        },
        now: () => clock.t,
        sendEmail,
        fetchImpl,
        logger
    });
    return { d1, app, sent, sms, clock };
}

async function withServer(fn: (ctx: Ctx) => Promise<void>): Promise<void> {
    const ctx = setup();
    const server = ctx.app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try { await fn({ ...ctx, base }); } finally { await new Promise<void>(r => server.close(() => r())); }
}

async function api<T = ApiJson>(base: string, method: string, path: string, { body, cookie, origin = ORIGIN, headers = {}, ip = "203.0.113.9" }: ApiOptions = {}): Promise<ApiResponse<T>> {
    const h: Record<string, string> = { "Content-Type": "application/json", "X-Forwarded-For": ip, ...headers };
    if (cookie) h.Cookie = cookie;
    if (origin) h.Origin = origin;
    const res = await fetch(`${base}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    let json: unknown = null;
    try { json = await res.json(); } catch { /* empty */ }
    return { status: res.status, headers: res.headers, json: json as T };
}

function cookieOf(res: Pick<ApiResponse<unknown>, "headers">): string | null {
    const raw = res.headers.get("set-cookie") || "";
    const m = raw.match(/specialgo_session=([^;]+)/);
    return m ? `specialgo_session=${m[1]}` : null;
}

async function createAccount(ctx: Ctx, { email = "alice@example.com", password = PASSWORD }: { email?: string; password?: string } = {}): Promise<Account> {
    await api(ctx.base, "POST", "/api/register/send-code", { body: { email } });
    const code = (ctx.sent.at(-1)!.text.match(/code is ([A-Z0-9]{5})/) as RegExpMatchArray)[1];
    ctx.clock.t += 61_000;
    const verify = await api<RegistrationVerifyJson>(ctx.base, "POST", "/api/register/verify-code", { body: { email, code } });
    assert.equal(verify.status, 200);
    const done = await api(ctx.base, "POST", "/api/register/complete", {
        body: { registrationToken: verify.json.registrationToken, firstName: "Alice", lastName: "Tester", birthDate: "2000-01-02", timezoneOffsetMinutes: 0, gender: "prefer-not-to-say", password }
    });
    assert.equal(done.status, 201);
    const { username } = rowOf<LoginUserRow>(ctx.d1._raw.prepare("SELECT username FROM login_users").get());
    return { email, username, password, cookie: cookieOf(done), accountId: (rowOf<LoginUserRow>(ctx.d1._raw.prepare("SELECT account_id FROM login_users").get())).account_id };
}

async function login<T = ApiJson>(ctx: Ctx, username: string, password = PASSWORD): Promise<ApiResponse<T>> {
    return api<T>(ctx.base, "POST", "/api/login", { body: { username, password } });
}

async function verifySecurity(ctx: Ctx, cookie: string | null, password = PASSWORD): Promise<void> {
    const v = await api<VerificationJson>(ctx.base, "POST", "/api/account/verify-password", { body: { password }, cookie });
    assert.equal(v.status, 200, JSON.stringify(v.json));
    const c = await api(ctx.base, "POST", "/api/account/consume-password-verification", { body: { ticket: v.json.verificationTicket }, cookie });
    assert.equal(c.status, 200, JSON.stringify(c.json));
    ctx.clock.t += 1000;
}

function lastCode(ctx: Ctx, re: RegExp): string {
    return (ctx.sent.at(-1)!.text.match(re) as RegExpMatchArray)[1];
}

test("login: password, email identifier, cookie session and wrong credentials", async () => {
    await withServer(async ctx => {
        const acc = await createAccount(ctx);
        const wrong = await login(ctx, acc.username, "nope nope nope");
        assert.equal(wrong.status, 401);
        assert.equal(wrong.json.message, "某些数据可能不对");
        const unknown = await login(ctx, "ghost@example.com", PASSWORD);
        assert.equal(unknown.status, 401);
        assert.equal(unknown.json.message, "某些数据可能不对");

        const ok = await login<SessionJson>(ctx, ` ${acc.email.toUpperCase()} `);
        assert.equal(ok.status, 200);
        const cookie = cookieOf(ok);
        assert.match(cookie!, /^specialgo_session=[a-f0-9]{64}$/);
        const sess = await api<SessionJson>(ctx.base, "GET", "/api/session", { cookie, origin: null });
        assert.equal(sess.status, 200);
        assert.equal(sess.json.username, acc.username);
        assert.match(sess.headers.get("cache-control")!, /no-store/);

        // CSRF: cookie-authenticated unsafe request with foreign origin is refused.
        const csrf = await api(ctx.base, "POST", "/api/logout", { cookie, body: {}, origin: "https://evil.example" });
        assert.equal(csrf.status, 403);
        const noCookie = await api(ctx.base, "GET", "/api/session", { origin: null });
        assert.equal(noCookie.status, 401);
    });
});

test("login rate limit: 5 failures per account then 429 even with the right password", async () => {
    await withServer(async ctx => {
        const acc = await createAccount(ctx);
        for (let i = 0; i < 5; i++) {
            const r = await login(ctx, acc.username, `wrong-${i}`);
            assert.equal(r.status, 401);
            ctx.clock.t += 1000;
        }
        const blocked = await login(ctx, acc.username);
        assert.equal(blocked.status, 429);
        assert.ok(Number(blocked.headers.get("retry-after")) > 0);
        ctx.clock.t += 15 * 60 * 1000 + 1000;
        const ok = await login(ctx, acc.username);
        assert.equal(ok.status, 200);
    });
});

test("login rate limit: 20 failures per IP across different accounts", async () => {
    await withServer(async ctx => {
        for (let i = 0; i < 20; i++) {
            const r = await login(ctx, `nobody-${i}`, "wrong");
            assert.equal(r.status, 401);
            ctx.clock.t += 1000;
        }
        const blocked = await login(ctx, "another-name", "wrong");
        assert.equal(blocked.status, 429);
        // Another IP is unaffected.
        const otherIp = await login(ctx, "another-name", "wrong");
        assert.equal(otherIp.status, 429);
        const fresh = await api(ctx.base, "POST", "/api/login", { body: { username: "another-name", password: "wrong" }, ip: "198.51.100.77" });
        assert.equal(fresh.status, 401);
    });
});

async function enableAuthenticator(ctx: Ctx, acc: Account): Promise<{ secret: string; enabledAt: number }> {
    await verifySecurity(ctx, acc.cookie);
    const setupRes = await api<AuthenticatorSetupJson>(ctx.base, "POST", "/api/account/authenticator/setup", { body: {}, cookie: acc.cookie });
    assert.equal(setupRes.status, 200, JSON.stringify(setupRes.json));
    assert.match(setupRes.json.qrDataUrl, /^data:image\/svg\+xml;base64,/);
    // Re-requesting within the TTL returns the same pending secret.
    const again = await api<AuthenticatorSetupJson>(ctx.base, "POST", "/api/account/authenticator/setup", { body: {}, cookie: acc.cookie });
    assert.equal(again.json.secret, setupRes.json.secret);
    const secret = setupRes.json.secret;
    ctx.clock.t += 30_000;
    const code = generateTotpCode(secret, ctx.clock.t);
    const acceptedCodes = new Set([
        generateTotpCode(secret, ctx.clock.t - 30_000), code,
        generateTotpCode(secret, ctx.clock.t + 30_000)
    ]);
    let wrongCode = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    while (acceptedCodes.has(wrongCode)) wrongCode = String((Number(wrongCode) + 1) % 1_000_000).padStart(6, "0");
    for (let i = 0; i < 4; i++) {
        const bad = await api(ctx.base, "POST", "/api/account/authenticator/enable", { body: { code: wrongCode }, cookie: acc.cookie });
        assert.equal(bad.status, 400, JSON.stringify(bad.json));
    }
    const enabled = await api(ctx.base, "POST", "/api/account/authenticator/enable", { body: { code }, cookie: acc.cookie });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.json));
    return { secret, enabledAt: ctx.clock.t };
}

async function enableTwoStep(ctx: Ctx, acc: Account): Promise<void> {
    await verifySecurity(ctx, acc.cookie);
    const send = await api(ctx.base, "POST", "/api/account/two-step/send-code", { body: { action: "enable", method: "email" }, cookie: acc.cookie });
    assert.equal(send.status, 200, JSON.stringify(send.json));
    const code = lastCode(ctx, /verification code is ([A-Z0-9]{5})/);
    const on = await api<EnabledJson>(ctx.base, "POST", "/api/account/two-step/confirm", { body: { action: "enable", method: "email", code }, cookie: acc.cookie });
    assert.equal(on.status, 200, JSON.stringify(on.json));
    assert.equal(on.json.enabled, true);
    ctx.clock.t += 60_000;
}

test("authenticator: setup, enable, 2FA login, replay rejection, window", async () => {
    await withServer(async ctx => {
        const acc = await createAccount(ctx);
        const { secret, enabledAt } = await enableAuthenticator(ctx, acc);
        const status = await api<AuthenticatorStatusJson>(ctx.base, "GET", "/api/account/authenticator/status", { cookie: acc.cookie, origin: null });
        assert.equal(status.status, 200);
        assert.equal(status.json.enabled, true);
        assert.equal(typeof status.json.enabledAt, "string");
        assert.equal(Date.parse(status.json.enabledAt!), enabledAt);
        // Like Render, enabling the authenticator alone does not turn on two-step
        // sign-in; that needs the emailed confirmation. Password-only login until then.
        assert.equal((await login<LoginChallengeJson>(ctx, acc.username)).json.authenticatorRequired, undefined);
        await enableTwoStep(ctx, acc);

        const step = await login<LoginChallengeJson>(ctx, acc.username);
        assert.equal(step.status, 200);
        assert.equal(step.json.authenticatorRequired, true);
        assert.equal(step.json.authenticatorAvailable, true);
        assert.deepEqual([...step.json.availableMethods].sort(), ["Authenticator", "Email"]);
        assert.ok(!cookieOf(step), "no session before the second factor");
        const token = step.json.challengeToken;

        // The enable-step code is already used (last_used_step) -> rejected.
        const replay = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: token, method: "Authenticator", code: generateTotpCode(secret, enabledAt) } });
        assert.equal(replay.status, 401);
        ctx.clock.t += 30_000;
        const good = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: token, method: "Authenticator", code: generateTotpCode(secret, ctx.clock.t) } });
        assert.equal(good.status, 200, JSON.stringify(good.json));
        assert.ok(cookieOf(good));

        // Same code replayed in a fresh challenge is refused.
        const step2 = await login<LoginChallengeJson>(ctx, acc.username);
        const replay2 = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: step2.json.challengeToken, code: generateTotpCode(secret, ctx.clock.t) } });
        assert.equal(replay2.status, 401);
        // Next step (clock drift +30 s) is inside the ±1 window and accepted;
        // the step just used stays rejected (monotonic last_used_step, as Render).
        const back = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: step2.json.challengeToken, code: generateTotpCode(secret, ctx.clock.t - 30_000) } });
        assert.equal(back.status, 401);
        const ahead = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: step2.json.challengeToken, code: generateTotpCode(secret, ctx.clock.t + 30_000) } });
        assert.equal(ahead.status, 200);

        // Challenge expires after 5 minutes.
        const step3 = await login<LoginChallengeJson>(ctx, acc.username);
        ctx.clock.t += 5 * 60 * 1000 + 1000;
        const expired = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: step3.json.challengeToken, code: generateTotpCode(secret, ctx.clock.t) } });
        assert.equal(expired.status, 401);
        assert.equal(expired.json.restartLogin, true);
    });
});

test("authenticator: 5 wrong codes per challenge lock the challenge; 5 management failures lock management", async () => {
    await withServer(async ctx => {
        const acc = await createAccount(ctx);
        const { secret } = await enableAuthenticator(ctx, acc);
        await enableTwoStep(ctx, acc);
        const step = await login<LoginChallengeJson>(ctx, acc.username);
        for (let i = 0; i < 5; i++) {
            ctx.clock.t += 30_000;
            const wrongCode = generateTotpCode(secret, ctx.clock.t) === "000000" ? "111111" : "000000";
            const r = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: step.json.challengeToken, code: wrongCode } });
            assert.equal(r.status, 401);
        }
        const locked = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: step.json.challengeToken, code: generateTotpCode(secret, ctx.clock.t) } });
        assert.equal(locked.status, 401);
        ctx.clock.t += 15 * 60 * 1000 + 1000;
        // After the failure window, a fresh challenge succeeds.
        const fresh = await login<LoginChallengeJson>(ctx, acc.username);
        const ok = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: fresh.json.challengeToken, code: generateTotpCode(secret, ctx.clock.t) } });
        assert.equal(ok.status, 200);

        // Management lock: 5 wrong codes on disable.
        await verifySecurity(ctx, acc.cookie);
        let sawLock = false;
        for (let i = 0; i < 5; i++) {
            const r = await api(ctx.base, "POST", "/api/account/authenticator/disable", { body: { code: "000000" }, cookie: acc.cookie });
            if (r.status === 429) { sawLock = true; break; }
            assert.equal(r.status, 400);
        }
        assert.ok(sawLock);
        const blocked = await api(ctx.base, "POST", "/api/account/authenticator/disable", { body: { code: generateTotpCode(secret, ctx.clock.t) }, cookie: acc.cookie });
        assert.equal(blocked.status, 429);
    });
});

async function sendTwoStepCode(ctx: Ctx, acc: Account, action = "enable"): Promise<string> {
    const r = await api(ctx.base, "POST", "/api/account/two-step/send-code", { body: { action, method: "email" }, cookie: acc.cookie });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return lastCode(ctx, /verification code is ([A-Z0-9]{5})/);
}

test("two-step OTP attempt reservation is atomic and a valid fifth code can enable the option", async () => {
    await withServer(async ctx => {
        const acc = await createAccount(ctx);
        await verifySecurity(ctx, acc.cookie);
        const code = await sendTwoStepCode(ctx, acc);
        const wrongCode = code[0] === "A" ? `B${code.slice(1)}` : `A${code.slice(1)}`;
        const concurrent = await Promise.all(Array.from({ length: 16 }, () =>
            api(ctx.base, "POST", "/api/account/two-step/confirm", {
                body: { action: "enable", method: "email", code: wrongCode }, cookie: acc.cookie
            })
        ));
        assert.ok(concurrent.every(response => response.status === 401 || response.status === 429),
            JSON.stringify(concurrent.map(response => ({ status: response.status, json: response.json }))));
        const attempts = rowOf<{ attempts: number }>(ctx.d1._raw.prepare(
            "SELECT attempts FROM account_recovery_action_otps WHERE account_id = ?"
        ).get(acc.accountId)).attempts;
        assert.equal(attempts, 5);
        const blocked = await api(ctx.base, "POST", "/api/account/two-step/confirm", {
            body: { action: "enable", method: "email", code }, cookie: acc.cookie
        });
        assert.equal(blocked.status, 401);

        ctx.clock.t += 61_000;
        const fifthAttemptCode = await sendTwoStepCode(ctx, acc);
        for (let i = 0; i < 4; i++) {
            const wrong = fifthAttemptCode[0] === "A" ? `B${fifthAttemptCode.slice(1)}` : `A${fifthAttemptCode.slice(1)}`;
            const response = await api(ctx.base, "POST", "/api/account/two-step/confirm", {
                body: { action: "enable", method: "email", code: wrong }, cookie: acc.cookie
            });
            assert.equal(response.status, 401);
        }
        const fifth = await api<EnabledJson>(ctx.base, "POST", "/api/account/two-step/confirm", {
            body: { action: "enable", method: "email", code: fifthAttemptCode }, cookie: acc.cookie
        });
        assert.equal(fifth.status, 200, JSON.stringify(fifth.json));
        assert.equal(fifth.json.enabled, true);
    });
});

test("two-step: email enable, login by emailed code, one-time use, disable guard", async () => {
    await withServer(async ctx => {
        const acc = await createAccount(ctx);
        const status = await api(ctx.base, "GET", "/api/account/two-step/status", { cookie: acc.cookie, origin: null });
        assert.equal(status.status, 403);
        assert.equal(status.json.verificationRequired, true);

        await verifySecurity(ctx, acc.cookie);
        const st = await api<TwoStepStatusJson>(ctx.base, "GET", "/api/account/two-step/status", { cookie: acc.cookie, origin: null });
        assert.equal(st.status, 200);
        assert.deepEqual(st.json.availableMethods, ["Email"]);
        assert.deepEqual(st.json.verificationMethods, ["Email"]);

        let code = await sendTwoStepCode(ctx, acc);
        const wrong = await api(ctx.base, "POST", "/api/account/two-step/confirm", { body: { action: "enable", method: "email", code: "ABC23" }, cookie: acc.cookie });
        assert.equal(wrong.status, 401);
        const on = await api<EnabledJson>(ctx.base, "POST", "/api/account/two-step/confirm", { body: { action: "enable", method: "email", code }, cookie: acc.cookie });
        assert.equal(on.status, 200, JSON.stringify(on.json));
        assert.equal(on.json.enabled, true);
        const summary = await api<EnabledJson>(ctx.base, "GET", "/api/account/two-step/summary", { cookie: acc.cookie, origin: null });
        assert.equal(summary.json.enabled, true);

        const step = await login<LoginChallengeJson>(ctx, acc.username);
        assert.equal(step.json.authenticatorRequired, true);
        assert.deepEqual(step.json.availableMethods, ["Email"]);
        const t = step.json.challengeToken;
        const sent1 = await api(ctx.base, "POST", "/api/login/send-mfa-code", { body: { challengeToken: t, method: "email" }, ip: "198.51.100.1" });
        assert.equal(sent1.status, 200, JSON.stringify(sent1.json));
        const mfaCode = lastCode(ctx, /sign-in code is ([A-Z0-9]{5})/);
        const cooldown = await api(ctx.base, "POST", "/api/login/send-mfa-code", { body: { challengeToken: t, method: "email" }, ip: "198.51.100.1" });
        assert.equal(cooldown.status, 429);
        const badCode = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: t, method: "Email", code: "00000" } });
        assert.equal(badCode.status, 401);
        const good = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: t, method: "Email", code: mfaCode.toLowerCase() } });
        assert.equal(good.status, 200, JSON.stringify(good.json));

        // The same emailed code fails in a new challenge (bound to the challenge).
        const step2 = await login<LoginChallengeJson>(ctx, acc.username);
        const reuse = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: step2.json.challengeToken, method: "Email", code: mfaCode } });
        assert.equal(reuse.status, 401);

        // Disable with a code: allowed because the verified email remains a factor (Render).
        ctx.clock.t += 60_000;
        await verifySecurity(ctx, acc.cookie);
        code = await sendTwoStepCode(ctx, acc, "disable");
        ctx.clock.t += 60_000;
        const off = await api<EnabledJson>(ctx.base, "POST", "/api/account/two-step/confirm", { body: { action: "disable", method: "email", code }, cookie: acc.cookie });
        assert.equal(off.status, 200, JSON.stringify(off.json));
        assert.equal(off.json.enabled, false);
        // An email whose account-verification use is pending_disable stops counting as
        // a factor (USABLE_EMAIL_SQL), so no verification target remains either.
        const emailKey = rowOf<{ email_key: string }>(ctx.d1._raw.prepare("SELECT email_key FROM verified_emails").get()).email_key;
        ctx.d1._raw.prepare("INSERT INTO account_email_preferences (account_id, email_key, verification_state, disable_effective_at) VALUES (?, ?, 'pending_disable', ?) ON CONFLICT (account_id, email_key) DO UPDATE SET verification_state = 'pending_disable', disable_effective_at = excluded.disable_effective_at")
            .run(acc.accountId, emailKey, new Date(ctx.clock.t - 1000).toISOString());
        await verifySecurity(ctx, acc.cookie);
        const st2 = await api<TwoStepStatusJson>(ctx.base, "GET", "/api/account/two-step/status", { cookie: acc.cookie, origin: null });
        assert.equal(st2.status, 200);
        assert.deepEqual(st2.json.availableMethods, []);
        assert.deepEqual(st2.json.verificationMethods, []);
        const noTarget = await api(ctx.base, "POST", "/api/account/two-step/send-code", { body: { action: "enable", method: "email" }, cookie: acc.cookie });
        assert.equal(noTarget.status, 409);
    });
});

async function generateRecoveryCodes(ctx: Ctx, acc: Account): Promise<string[]> {
    await verifySecurity(ctx, acc.cookie);
    const send = await api(ctx.base, "POST", "/api/account/recovery-codes/send-code", { body: { action: "generate", method: "email", email: acc.email }, cookie: acc.cookie });
    assert.equal(send.status, 200, JSON.stringify(send.json));
    const code = lastCode(ctx, /verification code is ([A-Z0-9]{5})/);
    const wrong = await api(ctx.base, "POST", "/api/account/recovery-codes/generate", { body: { action: "generate", method: "email", email: acc.email, code: "ZZZZZ" }, cookie: acc.cookie });
    assert.equal(wrong.status, 400);
    const gen = await api<RecoveryCodesJson>(ctx.base, "POST", "/api/account/recovery-codes/generate", { body: { action: "generate", method: "email", email: acc.email, code }, cookie: acc.cookie });
    assert.equal(gen.status, 200, JSON.stringify(gen.json));
    assert.equal(gen.json.codes.length, 10);
    for (const c of gen.json.codes) assert.match(c, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    // The generate OTP is single use.
    const again = await api(ctx.base, "POST", "/api/account/recovery-codes/generate", { body: { action: "generate", method: "email", email: acc.email, code }, cookie: acc.cookie });
    assert.equal(again.status, 400);
    return gen.json.codes;
}

test("recovery codes: generate 10, each usable once at login, listing and disable", async () => {
    await withServer(async ctx => {
        const acc = await createAccount(ctx);
        const codes = await generateRecoveryCodes(ctx, acc);
        const st = await api<RecoveryStatusJson>(ctx.base, "GET", "/api/account/recovery-codes/status", { cookie: acc.cookie, origin: null });
        assert.equal(st.status, 200);
        assert.equal(st.json.availableCount, 10);
        assert.equal(st.json.usedCount, 0);

        // Two-step is not enabled but recovery codes exist: login stays password-only.
        const plain = await login(ctx, acc.username);
        assert.equal(plain.status, 200);

        await verifySecurity(ctx, acc.cookie);
        const list = await api<RecoveryCodesJson>(ctx.base, "GET", "/api/account/recovery-codes", { cookie: acc.cookie, origin: null });
        assert.equal(list.status, 200);
        assert.equal(list.json.codes.length, 10);
        const usedOne = codes[3];
        ctx.d1._raw.prepare("INSERT INTO account_two_step_settings (account_id, enabled_at, updated_at) VALUES (?, ?, ?)").run(acc.accountId, new Date(ctx.clock.t).toISOString(), new Date(ctx.clock.t).toISOString());
        const step = await login<LoginChallengeJson>(ctx, acc.username);
        assert.deepEqual(step.json.availableMethods.sort(), ["Email", "Recovery code"]);
        const ok = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: step.json.challengeToken, method: "Recovery code", code: usedOne.toLowerCase() } });
        assert.equal(ok.status, 200, JSON.stringify(ok.json));
        const st2 = await api<RecoveryStatusJson>(ctx.base, "GET", "/api/account/recovery-codes/status", { cookie: acc.cookie, origin: null });
        assert.equal(st2.json.availableCount, 9);
        assert.equal(st2.json.usedCount, 1);
        const step2 = await login<LoginChallengeJson>(ctx, acc.username);
        const reuse = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: step2.json.challengeToken, method: "Recovery code", code: usedOne } });
        assert.equal(reuse.status, 401);
        const fresh = await api(ctx.base, "POST", "/api/login/verify-authenticator", { body: { challengeToken: step2.json.challengeToken, code: codes[0] } });
        assert.equal(fresh.status, 200);

        // With two-step off, disabling recovery codes (with its emailed code) is allowed,
        // even though recovery codes are the only factor (Render isLastAvailableTwoStepFactor
        // only protects the last factor while two-step is on).
        ctx.clock.t += 60_000; // recovery-action send cooldown
        await verifySecurity(ctx, acc.cookie);
        const send = await api(ctx.base, "POST", "/api/account/recovery-codes/send-code", { body: { action: "disable", method: "email", email: acc.email }, cookie: acc.cookie });
        assert.equal(send.status, 200, JSON.stringify(send.json));
        ctx.clock.t += 60_000;
        const code = lastCode(ctx, /verification code is ([A-Z0-9]{5})/);
        // Two-step is on (inserted above) and factors are [Email, Recovery code] -> 2,
        // so disabling is allowed; Render refuses only when it is the last factor.
        const off = await api(ctx.base, "POST", "/api/account/recovery-codes/disable", { body: { method: "email", email: acc.email, code }, cookie: acc.cookie });
        assert.equal(off.status, 200, JSON.stringify(off.json));
        const st3 = await api<RecoveryStatusJson>(ctx.base, "GET", "/api/account/recovery-codes/status", { cookie: acc.cookie, origin: null });
        assert.equal(st3.json.enabled, false);
    });
});

test("password verification ticket, attempts limit and password change with device sign-out", async () => {
    await withServer(async ctx => {
        const acc = await createAccount(ctx);
        const second = await login(ctx, acc.username);
        const secondCookie = cookieOf(second);
        // Unverified session cannot change the password.
        const direct = await api(ctx.base, "POST", "/api/account/password/change", { body: { newPassword: "new password 1", logoutOtherDevices: true }, cookie: acc.cookie });
        assert.equal(direct.status, 403);
        assert.equal(direct.json.verificationRequired, true);

        // Wrong password 5 times -> 429.
        for (let i = 0; i < 5; i++) {
            const r = await api(ctx.base, "POST", "/api/account/verify-password", { body: { password: `bad-${i}` }, cookie: acc.cookie });
            assert.equal(r.status, 403);
            ctx.clock.t += 1000;
        }
        const limited = await api(ctx.base, "POST", "/api/account/verify-password", { body: { password: PASSWORD }, cookie: acc.cookie });
        assert.equal(limited.status, 429);
        ctx.clock.t += 15 * 60 * 1000 + 1000;

        const v = await api<VerificationJson>(ctx.base, "POST", "/api/account/verify-password", { body: { password: PASSWORD }, cookie: acc.cookie });
        assert.equal(v.status, 200);
        const ticket = v.json.verificationTicket;
        // Ticket cannot be used by another session.
        const foreign = await api(ctx.base, "POST", "/api/account/consume-password-verification", { body: { ticket }, cookie: secondCookie });
        assert.equal(foreign.status, 403);
        const consume = await api(ctx.base, "POST", "/api/account/consume-password-verification", { body: { ticket }, cookie: acc.cookie });
        assert.equal(consume.status, 200);
        const replay = await api(ctx.base, "POST", "/api/account/consume-password-verification", { body: { ticket }, cookie: acc.cookie });
        assert.equal(replay.status, 403);
        ctx.clock.t += 1000;

        const changed = await api<PasswordChangeJson>(ctx.base, "POST", "/api/account/password/change", { body: { newPassword: "brand new secret", logoutOtherDevices: true }, cookie: acc.cookie });
        assert.equal(changed.status, 200, JSON.stringify(changed.json));
        assert.equal(changed.json.signedOutCount, 1);
        const stillMe = await api(ctx.base, "GET", "/api/session", { cookie: acc.cookie, origin: null });
        assert.equal(stillMe.status, 200);
        const otherGone = await api(ctx.base, "GET", "/api/session", { cookie: secondCookie, origin: null });
        assert.equal(otherGone.status, 401);
        assert.equal((await login(ctx, acc.username, PASSWORD)).status, 401);
        assert.equal((await login(ctx, acc.username, "brand new secret")).status, 200);

        // Ticket TTL: 60 s.
        ctx.clock.t += 1000;
        const v2 = await api<VerificationJson>(ctx.base, "POST", "/api/account/verify-password", { body: { password: "brand new secret" }, cookie: acc.cookie });
        ctx.clock.t += 61_000;
        const late = await api(ctx.base, "POST", "/api/account/consume-password-verification", { body: { ticket: v2.json.verificationTicket }, cookie: acc.cookie });
        assert.equal(late.status, 403);
    });
});

test("password re-verification atomically limits concurrent checks and permits a valid fifth attempt", async () => {
    await withServer(async ctx => {
        const acc = await createAccount(ctx);
        const concurrent = await Promise.all(Array.from({ length: 16 }, (_, index) =>
            api(ctx.base, "POST", "/api/account/verify-password", { body: { password: `wrong-${index}` }, cookie: acc.cookie })
        ));
        assert.equal(concurrent.filter(response => response.status === 403).length, 5);
        assert.equal(concurrent.filter(response => response.status === 429).length, 11);
        const attemptRow = ctx.d1._raw.prepare("SELECT failures FROM account_password_verify_attempts WHERE account_id = ?")
            .get(acc.accountId) as { failures: number };
        assert.equal(attemptRow.failures, 5);

        ctx.clock.t += 15 * 60 * 1000 + 1000;
        for (let i = 0; i < 4; i++) {
            const wrong = await api(ctx.base, "POST", "/api/account/verify-password", {
                body: { password: `wrong-again-${i}` }, cookie: acc.cookie
            });
            assert.equal(wrong.status, 403);
        }
        const correctFifth = await api<VerificationJson>(ctx.base, "POST", "/api/account/verify-password", {
            body: { password: PASSWORD }, cookie: acc.cookie
        });
        assert.equal(correctFifth.status, 200, JSON.stringify(correctFifth.json));
    });
});

test("sessions: list, rename, revoke other device, logout and handoff exchange", async () => {
    await withServer(async ctx => {
        const acc = await createAccount(ctx);
        const b = await login(ctx, acc.username);
        const bCookie = cookieOf(b);
        const list = await api<SessionsJson>(ctx.base, "GET", "/api/account/sessions", { cookie: acc.cookie, origin: null });
        assert.equal(list.status, 200);
        assert.equal(list.json.sessions.length, 2);
        for (const session of list.json.sessions) {
            assert.equal(typeof session.createdAt, "string");
            assert.ok(Number.isFinite(Date.parse(session.createdAt)), `invalid createdAt: ${session.createdAt}`);
        }
        assert.equal(list.json.sessions[0].isCurrent, true);
        const other = list.json.sessions.find(s => !s.isCurrent)!;
        assert.ok(other.id);
        assert.equal(list.json.sessions.filter(s => s.isCurrent).length, 1);

        const rename = await api<RenameSessionJson>(ctx.base, "PATCH", `/api/account/sessions/${other.id}`, { body: { deviceName: "  Laptop  " }, cookie: acc.cookie });
        assert.equal(rename.status, 200);
        assert.equal(rename.json.deviceName, "Laptop");
        const tooLong = await api(ctx.base, "PATCH", `/api/account/sessions/${other.id}`, { body: { deviceName: "x".repeat(49) }, cookie: acc.cookie });
        assert.equal(tooLong.status, 400);
        // Cannot delete own session through the device list.
        const own = await api(ctx.base, "DELETE", `/api/account/sessions/${list.json.sessions[0].id}`, { cookie: acc.cookie });
        assert.equal(own.status, 404);
        const revoke = await api(ctx.base, "DELETE", `/api/account/sessions/${other.id}`, { cookie: acc.cookie });
        assert.equal(revoke.status, 200);
        assert.equal((await api(ctx.base, "GET", "/api/session", { cookie: bCookie, origin: null })).status, 401);

        // Handoff: one-time, 2 minutes.
        const h = await api<HandoffJson>(ctx.base, "POST", "/api/session/handoff", { body: {}, cookie: acc.cookie });
        assert.equal(h.status, 201);
        assert.match(h.json.handoffCode, /^[a-f0-9]{64}$/);
        const ex = await api(ctx.base, "POST", "/api/session/exchange", { body: { handoffCode: h.json.handoffCode }, origin: "https://account.specialgo.net" });
        assert.equal(ex.status, 201, JSON.stringify(ex.json));
        assert.ok(cookieOf(ex));
        const again = await api(ctx.base, "POST", "/api/session/exchange", { body: { handoffCode: h.json.handoffCode } });
        assert.equal(again.status, 401);
        const h2 = await api<HandoffJson>(ctx.base, "POST", "/api/session/handoff", { body: {}, cookie: acc.cookie });
        ctx.clock.t += 2 * 60 * 1000 + 1000;
        const late = await api(ctx.base, "POST", "/api/session/exchange", { body: { handoffCode: h2.json.handoffCode } });
        assert.equal(late.status, 401);

        const out = await api(ctx.base, "POST", "/api/logout", { body: {}, cookie: acc.cookie });
        assert.equal(out.status, 200);
        assert.equal((await api(ctx.base, "GET", "/api/session", { cookie: acc.cookie, origin: null })).status, 401);
    });
});

test("bearer token is accepted and migrated to a cookie", async () => {
    await withServer(async ctx => {
        const acc = await createAccount(ctx);
        const r = await login(ctx, acc.username);
        const token = cookieOf(r)!.split("=")[1];
        ctx.d1._raw.prepare("UPDATE login_sessions SET expires_at = ?").run(new Date(ctx.clock.t + 60_000).toISOString());
        const viaBearer = await api(ctx.base, "GET", "/api/session", { headers: { Authorization: `Bearer ${token}` }, origin: null });
        assert.equal(viaBearer.status, 200);
        assert.match(viaBearer.headers.get("set-cookie") || "", /specialgo_session=/);
        const row = rowOf<{ expires_at: string }>(ctx.d1._raw.prepare("SELECT MAX(expires_at) AS expires_at FROM login_sessions").get());
        assert.ok(new Date(row.expires_at).getTime() > ctx.clock.t + 60 * 24 * 60 * 60 * 1000);
    });
});

test("phone verification code uses TEXTBELT_BASE_URL and adds a verified number", async () => {
    await withServer(async ctx => {
        const acc = await createAccount(ctx);
        const noVerify = await api(ctx.base, "POST", "/api/account/phone-number/send-code", { body: { phoneNumber: "+14155550123" }, cookie: acc.cookie });
        assert.equal(noVerify.status, 403);
        await verifySecurity(ctx, acc.cookie);
        const bad = await api(ctx.base, "POST", "/api/account/phone-number/send-code", { body: { phoneNumber: "12345" }, cookie: acc.cookie });
        assert.equal(bad.status, 400);
        const send = await api(ctx.base, "POST", "/api/account/phone-number/send-code", { body: { phoneNumber: "+14155550123" }, cookie: acc.cookie });
        assert.equal(send.status, 200, JSON.stringify(send.json));
        assert.equal(ctx.sms.length, 1);
        assert.equal(ctx.sms[0].url, "https://sms.mock/text");
        assert.equal(ctx.sms[0].body.phone, "+14155550123");
        assert.equal(ctx.sms[0].body.key, "tb_test");
        const code = (ctx.sms[0].body.message.match(/: ([A-Z0-9]{5})\./) as RegExpMatchArray)[1];
        const cooldown = await api(ctx.base, "POST", "/api/account/phone-number/send-code", { body: { phoneNumber: "+14155550123" }, cookie: acc.cookie });
        assert.equal(cooldown.status, 429);
        const wrong = await api(ctx.base, "POST", "/api/account/phone-number/verify-code", { body: { code: "ABC23" }, cookie: acc.cookie });
        assert.equal(wrong.status, 400);
        const ok = await api<PhoneNumberJson>(ctx.base, "POST", "/api/account/phone-number/verify-code", { body: { code }, cookie: acc.cookie });
        assert.equal(ok.status, 200, JSON.stringify(ok.json));
        assert.match(ok.json.maskedPhoneNumber, /23$/);
        const st = await api<PhoneNumberJson>(ctx.base, "GET", "/api/account/phone-number", { cookie: acc.cookie, origin: null });
        assert.equal(st.status, 200);
        assert.equal(st.json.phoneNumber, ok.json.maskedPhoneNumber);
    });
});
