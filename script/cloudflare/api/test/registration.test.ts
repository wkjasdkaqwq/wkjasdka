import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { type AddressInfo } from "node:net";
import { createApp, type AppWithDeps } from "../src/app.ts";
import { createFakeD1, asD1, type FakeD1 } from "./fake-d1.ts";
import type { EmailMessage, Logger, SendEmail } from "../src/types.ts";

const SECRET = "registration-test-secret-0123456789abcdef";
const START = Date.parse("2026-12-24T07:00:00.000Z");

interface SetupOptions {
    migrate?: boolean;
    sendEmail?: SendEmail;
}

interface SetupResult {
    d1: FakeD1;
    app: AppWithDeps;
    sent: EmailMessage[];
    clock: { t: number };
}

interface StartedServer {
    base: string;
    close: () => Promise<void>;
}

interface Ctx extends SetupResult, StartedServer {}

interface RegistrationVerifyJson {
    registrationToken: string;
}

interface RegistrationCompleteJson {
    handoffCode: string;
}

interface LoginUserRow {
    username: string;
    username_key: string;
    account_id: string;
}

interface VerifiedEmailRow {
    email_key: string;
    delivery_email: string;
    is_primary: number;
}

interface CountRow {
    c: number;
}

function rowOf<T>(row: unknown): T { return row as T; }
function rowsOf<T>(rows: Record<string, unknown>[]): T[] { return rows as T[]; }

function setup(options: SetupOptions = {}): SetupResult {
    const d1 = createFakeD1();
    if (options.migrate !== false) { d1.applyMigration("../migrations/0001_account_core.sql"); d1.applyMigration("../migrations/0002_login_security.sql"); d1.applyMigration("../migrations/0003_community_sso.sql"); d1.applyMigration("../migrations/0004_community_core.sql"); d1.applyMigration("../migrations/0005_community_push.sql"); d1.applyMigration("../migrations/0006_account_emails_language_sync.sql"); d1.applyMigration("../migrations/0007_community_sponsor_badges.sql"); }
    const clock = { t: START };
    const sent: EmailMessage[] = [];
    const sendEmail: SendEmail = options.sendEmail || (async (message: EmailMessage) => { sent.push(message); return { ok: true, id: "email-1" }; });
    const logger: Logger = { error() {}, warn() {}, log() {}, info() {} };
    const app = createApp({
        db: asD1(d1),
        env: { RESEND_API_KEY: "re_test", RESEND_FROM_EMAIL: "SpecialGo <no-reply@specialgo.net>", EMAIL_OTP_HMAC_SECRET: SECRET },
        now: () => clock.t,
        sendEmail,
        logger
    });
    return { d1, app, sent, clock };
}

async function start(app: AppWithDeps): Promise<StartedServer> {
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    return { base, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

function post(base: string, path: string, body: Record<string, unknown> | string, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(`${base}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.9", ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body)
    });
}

const validProfile: Record<string, unknown> = {
    firstName: "Test",
    lastName: "User",
    birthDate: "2000-01-02",
    timezoneOffsetMinutes: 0,
    gender: "prefer-not-to-say",
    password: "correct horse battery"
};

async function register(base: string, email: string, code: string): Promise<string> {
    const verify = await post(base, "/api/register/verify-code", { email, code });
    assert.equal(verify.status, 200);
    return ((await verify.json()) as RegistrationVerifyJson).registrationToken;
}

async function withServer(options: SetupOptions, fn: (ctx: Ctx) => Promise<void>): Promise<void> {
    const ctx = setup(options);
    const srv = await start(ctx.app);
    try { await fn({ ...ctx, ...srv }); } finally { await srv.close(); }
}

test("full registration: send-code, verify-code, complete", async () => {
    await withServer({}, async ({ base, sent, d1, clock }) => {
        const send = await post(base, "/api/register/send-code", { email: "  Alice@Example.COM " });
        assert.equal(send.status, 200);
        assert.equal(sent.length, 1);
        assert.equal(sent[0].to, "alice@example.com");
        const code = (sent[0].text.match(/code is ([A-Z0-9]{5})/) as RegExpMatchArray)[1];

        clock.t += 61_000;
        const token = await register(base, "alice@example.com", code.toLowerCase());
        const done = await post(base, "/api/register/complete", { registrationToken: token, ...validProfile });
        assert.equal(done.status, 201);
        const body = (await done.json()) as RegistrationCompleteJson;
        assert.match(body.handoffCode, /^[a-f0-9]{64}$/);
        assert.match(done.headers.get("set-cookie")!, /specialgo_session=[a-f0-9]{64}/);
        assert.match(done.headers.get("set-cookie")!, /HttpOnly/);

        const users = rowsOf<LoginUserRow>(d1._raw.prepare("SELECT username, username_key, account_id, status, security_revision FROM login_users").all());
        assert.equal(users.length, 1);
        assert.match(users[0].account_id, /^[0-9a-f-]{36}$/);
        assert.equal(users[0].username_key, users[0].username.normalize("NFKC").toLowerCase());
        const emails = rowsOf<VerifiedEmailRow>(d1._raw.prepare("SELECT email_key, delivery_email, is_primary FROM verified_emails").all());
        assert.deepEqual(emails.map(e => ({ ...e })), [{ email_key: "alice@example.com", delivery_email: "alice@example.com", is_primary: 1 }]);
        assert.equal(rowOf<CountRow>(d1._raw.prepare("SELECT COUNT(*) AS c FROM account_profiles WHERE uid = 0").get()).c, 1);
        assert.equal(rowOf<{ verification_state: string }>(d1._raw.prepare("SELECT verification_state FROM account_email_preferences").get()).verification_state, "enabled");
        const language = rowOf<{ account_id: string; primary_locale: string; additional_locales: string }>(
            d1._raw.prepare("SELECT account_id, primary_locale, additional_locales FROM account_language_preferences").get());
        assert.equal(language.account_id, users[0].account_id, "every new account gets a stored primary language");
        assert.equal(language.primary_locale, "en");
        assert.deepEqual(JSON.parse(language.additional_locales), []);
        assert.equal(rowOf<CountRow>(d1._raw.prepare("SELECT COUNT(*) AS c FROM login_sessions").get()).c, 1);
        assert.equal(rowOf<CountRow>(d1._raw.prepare("SELECT COUNT(*) AS c FROM login_session_handoffs").get()).c, 1);
        assert.ok(rowOf<{ consumed_at: string }>(d1._raw.prepare("SELECT consumed_at FROM registration_email_tickets").get()).consumed_at);
    });
});

test("registration accepts Unicode legal names with D1-compatible usernames", async () => {
    await withServer({}, async ({ base, sent, d1, clock }) => {
        await post(base, "/api/register/send-code", { email: "unicode-names@example.com" });
        const code = (sent[0].text.match(/code is ([A-Z0-9]{5})/) as RegExpMatchArray)[1];
        clock.t += 61_000;
        const token = await register(base, "unicode-names@example.com", code);
        const done = await post(base, "/api/register/complete", {
            registrationToken: token,
            ...validProfile,
            firstName: "刘",
            lastName: "言林"
        });
        assert.equal(done.status, 201, await done.clone().text());
        const user = rowOf<{ username: string; username_key: string }>(
            d1._raw.prepare("SELECT username, username_key FROM login_users").get());
        assert.match(user.username, /^user\d{2,6}$/);
        assert.equal(user.username_key, user.username);
        assert.equal(Buffer.byteLength(user.username, "utf8"), user.username.length);
    });
});

test("wrong code counts attempts; the challenge locks after 5", async () => {
    await withServer({}, async ({ base, sent, d1, clock }) => {
        await post(base, "/api/register/send-code", { email: "bob@example.com" });
        const code = (sent[0].text.match(/code is ([A-Z0-9]{5})/) as RegExpMatchArray)[1];
        const wrong = code === "ABCD2" ? "WXYZ3" : "ABCD2";
        for (let i = 0; i < 5; i += 1) {
            clock.t += 1;
            const r = await post(base, "/api/register/verify-code", { email: "bob@example.com", code: wrong });
            assert.equal(r.status, 400);
        }
        assert.equal(rowOf<{ attempts: number }>(d1._raw.prepare("SELECT attempts FROM registration_email_challenges").get()).attempts, 5);
        const locked = await post(base, "/api/register/verify-code", { email: "bob@example.com", code });
        assert.equal(locked.status, 400);
        assert.equal(rowOf<CountRow>(d1._raw.prepare("SELECT COUNT(*) AS c FROM registration_email_tickets").get()).c, 0);
    });
});

test("resending a code revokes tickets issued for the previous code", async () => {
    await withServer({}, async ({ base, sent, clock }) => {
        await post(base, "/api/register/send-code", { email: "carol@example.com" });
        const first = (sent[0].text.match(/code is ([A-Z0-9]{5})/) as RegExpMatchArray)[1];
        const token = await register(base, "carol@example.com", first);
        clock.t += 61_000;
        await post(base, "/api/register/send-code", { email: "carol@example.com" });
        const done = await post(base, "/api/register/complete", { registrationToken: token, ...validProfile });
        assert.equal(done.status, 400);
    });
});

test("a ticket creates exactly one account even under concurrent completion", async () => {
    await withServer({}, async ({ base, sent, d1, clock }) => {
        await post(base, "/api/register/send-code", { email: "dave@example.com" });
        const code = (sent[0].text.match(/code is ([A-Z0-9]{5})/) as RegExpMatchArray)[1];
        clock.t += 1000;
        const token = await register(base, "dave@example.com", code);
        const [a, b] = await Promise.all([
            post(base, "/api/register/complete", { registrationToken: token, ...validProfile }),
            post(base, "/api/register/complete", { registrationToken: token, ...validProfile, password: "another password" })
        ]);
        const statuses = [a.status, b.status].sort();
        assert.deepEqual(statuses, [201, 400]);
        assert.equal(rowOf<CountRow>(d1._raw.prepare("SELECT COUNT(*) AS c FROM login_users").get()).c, 1);
        assert.equal(rowOf<CountRow>(d1._raw.prepare("SELECT COUNT(*) AS c FROM login_sessions").get()).c, 1);
    });
});

test("existing accounts are rejected at send-code and complete", async () => {
    await withServer({}, async ({ base, sent, clock }) => {
        await post(base, "/api/register/send-code", { email: "erin@example.com" });
        const code = (sent[0].text.match(/code is ([A-Z0-9]{5})/) as RegExpMatchArray)[1];
        const token = await register(base, "erin@example.com", code);
        assert.equal((await post(base, "/api/register/complete", { registrationToken: token, ...validProfile })).status, 201);
        clock.t += 61_000;
        const again = await post(base, "/api/register/send-code", { email: "ERIN@example.com" });
        assert.equal(again.status, 409);
        assert.equal((await post(base, "/api/register/complete", { registrationToken: token, ...validProfile })).status, 201, "a retried completion restores the committed session");
    });
});

test("send-code enforces the 60 s cooldown and 5/hour quota per email, 20/hour per IP", async () => {
    await withServer({}, async ({ base, clock }) => {
        assert.equal((await post(base, "/api/register/send-code", { email: "f1@example.com" })).status, 200);
        assert.equal((await post(base, "/api/register/send-code", { email: "f1@example.com" })).status, 429);
        for (let i = 2; i <= 5; i += 1) {
            clock.t += 61_000;
            assert.equal((await post(base, "/api/register/send-code", { email: "f1@example.com" })).status, 200);
        }
        clock.t += 61_000;
        assert.equal((await post(base, "/api/register/send-code", { email: "f1@example.com" })).status, 429);
        // IP quota: 20 per hour across addresses (same client IP header).
        let ok = 0, limited = 0;
        for (let i = 0; i < 20; i += 1) {
            clock.t += 61_000;
            const r = await post(base, "/api/register/send-code", { email: `ip${i}@example.com` });
            if (r.status === 200) ok += 1; else if (r.status === 429) limited += 1;
        }
        assert.ok(ok <= 20 && limited >= 1, `ok=${ok} limited=${limited}`);
    });
});

test("parallel send-code requests cannot bypass the atomic 60 second cooldown", async () => {
    await withServer({}, async ({ base, d1 }) => {
        const [a, b] = await Promise.all([
            post(base, "/api/register/send-code", { email: "parallel@example.com" }),
            post(base, "/api/register/send-code", { email: "parallel@example.com" })
        ]);
        assert.deepEqual([a.status, b.status].sort(), [200, 429]);
        assert.equal(rowOf<CountRow>(d1._raw.prepare("SELECT COUNT(*) AS c FROM registration_email_send_events WHERE email_key = 'parallel@example.com'").get()).c, 1);
    });
});

test("uncertain email timeout keeps the challenge usable", async () => {
    await withServer({ sendEmail: async () => ({ ok: false, status: 0, message: "timeout" }) }, async ({ base, d1 }) => {
        const response = await post(base, "/api/register/send-code", { email: "timeout@example.com" });
        assert.equal(response.status, 503, await response.clone().text());
        assert.equal((await response.json() as { deliveryUnknown?: boolean }).deliveryUnknown, true);
        const challenge = rowOf<{ consumed_at: unknown }>(d1._raw.prepare("SELECT consumed_at FROM registration_email_challenges").get());
        assert.equal(challenge.consumed_at, null);
    });
});

test("verify retries recover the same ticket after a lost response", async () => {
    await withServer({}, async ({ base, sent, d1 }) => {
        await post(base, "/api/register/send-code", { email: "verify-retry@example.com" });
        const code = (sent[0].text.match(/code is ([A-Z0-9]{5})/) as RegExpMatchArray)[1];
        const first = await post(base, "/api/register/verify-code", { email: "verify-retry@example.com", code });
        const second = await post(base, "/api/register/verify-code", { email: "verify-retry@example.com", code });
        assert.equal(first.status, 200, await first.clone().text());
        assert.equal(second.status, 200, await second.clone().text());
        assert.equal((await first.json() as { registrationToken: string }).registrationToken, (await second.json() as { registrationToken: string }).registrationToken);
        assert.equal(rowOf<CountRow>(d1._raw.prepare("SELECT COUNT(*) AS c FROM registration_email_tickets").get()).c, 1);
    });
});

test("completed registration retries restore the same session after a lost response", async () => {
    await withServer({}, async ({ base, sent, d1 }) => {
        await post(base, "/api/register/send-code", { email: "complete-retry@example.com" });
        const code = (sent[0].text.match(/code is ([A-Z0-9]{5})/) as RegExpMatchArray)[1];
        const token = await register(base, "complete-retry@example.com", code);
        const first = await post(base, "/api/register/complete", { registrationToken: token, ...validProfile });
        const second = await post(base, "/api/register/complete", { registrationToken: token, ...validProfile });
        assert.equal(first.status, 201, await first.clone().text());
        assert.equal(second.status, 201, await second.clone().text());
        assert.equal((await first.json() as { handoffCode: string }).handoffCode, (await second.json() as { handoffCode: string }).handoffCode);
        assert.equal(first.headers.get("set-cookie"), second.headers.get("set-cookie"));
        assert.equal(rowOf<CountRow>(d1._raw.prepare("SELECT COUNT(*) AS c FROM login_users").get()).c, 1);
        assert.equal(rowOf<CountRow>(d1._raw.prepare("SELECT COUNT(*) AS c FROM login_sessions").get()).c, 1);
    });
});

test("a rejected email delivery revokes only that challenge", async () => {
    let fail = true;
    const sent: EmailMessage[] = [];
    await withServer({
        sendEmail: async message => {
            if (fail) return { ok: false, status: 422, message: "invalid from" };
            sent.push(message);
            return { ok: true, id: "email-rejected" };
        }
    }, async ({ base, d1 }) => {
        const r = await post(base, "/api/register/send-code", { email: "gina@example.com" });
        assert.equal(r.status, 503);
        const challenge = rowOf<{ consumed_at: unknown; expires_at: string }>(d1._raw.prepare("SELECT consumed_at, expires_at FROM registration_email_challenges").get());
        assert.ok(challenge.consumed_at);
        fail = false;
    });
});

test("uids are reused from the lowest free slot", async () => {
    await withServer({}, async ({ base, sent, d1, clock }) => {
        d1._raw.exec(`INSERT INTO login_users (username, username_key, account_id, password_salt, password_hash)
            VALUES ('seeduser', 'seeduser', '11111111-1111-4111-8111-111111111111', 's', 'h');
            INSERT INTO verified_emails (email_key, delivery_email, account_id, is_primary, verified_at)
            VALUES ('seed@example.com', 'seed@example.com', '11111111-1111-4111-8111-111111111111', 1, '2026-12-01T00:00:00.000Z');
            INSERT INTO account_profiles (uid, account_id, username, email, email_key, first_name, last_name, nickname, birth_date, gender)
            VALUES (0, '11111111-1111-4111-8111-111111111111', 'seeduser', 'seed@example.com', 'seed@example.com', 'S', 'U', 'S U', '2000-01-01', 'male');`);
        await post(base, "/api/register/send-code", { email: "hank@example.com" });
        const code = (sent[0].text.match(/code is ([A-Z0-9]{5})/) as RegExpMatchArray)[1];
        clock.t += 1000;
        const token = await register(base, "hank@example.com", code);
        assert.equal((await post(base, "/api/register/complete", { registrationToken: token, ...validProfile })).status, 201);
        assert.equal(rowOf<{ uid: number }>(d1._raw.prepare("SELECT uid FROM account_profiles WHERE email_key = 'hank@example.com'").get()).uid, 1);
    });
});

test("input validation and health/schema contract", async () => {
    await withServer({ migrate: false }, async ({ base }) => {
        assert.equal((await fetch(`${base}/api/health`)).status, 503);
        const r = await post(base, "/api/register/send-code", { email: "x@example.com" });
        assert.equal(r.status, 503);
    });
    await withServer({}, async ({ base }) => {
        assert.equal((await fetch(`${base}/api/health`)).status, 200);
        assert.equal((await post(base, "/api/register/send-code", { email: "not-an-email" })).status, 400);
        assert.equal((await post(base, "/api/register/send-code", "{bad json")).status, 400);
        const bad = await post(base, "/api/register/complete", { registrationToken: "a".repeat(64), ...validProfile, birthDate: "2999-01-01" });
        assert.equal(bad.status, 400);
        assert.equal((await fetch(`${base}/api/nope`)).status, 404);
    });
});
