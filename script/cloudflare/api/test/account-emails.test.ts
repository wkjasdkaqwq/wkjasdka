// Item 9: account email address management (Render server.js 2181-3174).
import test from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { call, createAccount, withServer, type Account, type Ctx } from "./community-helpers.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

async function verifiedAccount(ctx: Ctx, email = "alice@example.com"): Promise<Account> {
    const account = await createAccount(ctx, email);
    ctx.d1._raw.prepare("UPDATE login_sessions SET security_verified_at = ?").run(new Date(ctx.clock.t).toISOString());
    return account;
}

function send(ctx: Ctx, account: Account, path: string, body: Record<string, unknown>) {
    return call(ctx, "POST", path, { cookie: account.cookie, body });
}

function lastCode(ctx: Ctx): string {
    const text = ctx.sent.at(-1)!.text;
    const match = text.match(/code is ([A-Z0-9]{5})/);
    assert.ok(match, text);
    return match![1];
}

/** A syntactically valid code that differs from the real one. */
function wrongCode(code: string): string {
    return code[1] + code[0] + code.slice(2);
}

function addUnverified(ctx: Ctx, account: Account, email: string): void {
    ctx.d1._raw.prepare("INSERT INTO account_email_unverified_addresses (id, account_id, email, email_key, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(randomUUID(), account.accountId, email, email, new Date(ctx.clock.t).toISOString());
}

function count(ctx: Ctx, sql: string, ...params: string[]): number {
    return Number((ctx.d1._raw.prepare(sql).get(...params) as { c: number }).c);
}

async function enableSecondary(ctx: Ctx, account: Account, email: string, delivery: string): Promise<void> {
    ctx.clock.t += 61_000;
    const sent = await send(ctx, account, "/api/account/emails/preferences/send-code", { email, deliveryEmail: delivery });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    assert.equal(sent.json!.action, "enable");
    const verified = await send(ctx, account, "/api/account/emails/preferences/verify-code", { email, deliveryEmail: delivery, code: lastCode(ctx) });
    assert.equal(verified.status, 200, JSON.stringify(verified.json));
    assert.equal(verified.json!.verificationState, "pending_enable");
}

test("account emails: list, add unverified, add-code and verify-code", async () => {
    await withServer(async ctx => {
        const alice = await verifiedAccount(ctx);
        const list = await call(ctx, "GET", "/api/account/emails", { cookie: alice.cookie });
        assert.equal(list.status, 200);
        assert.equal(list.json!.primaryEmail, "alice@example.com");
        assert.equal(list.json!.primaryEmailUseForAccountVerification, true);
        assert.equal(list.json!.primaryEmailVerificationState, "enabled");
        assert.equal(list.json!.primaryEmailCurrentlyUsableForAccountVerification, true);
        assert.equal(list.json!.primaryEmailReceivesSecurityNotifications, true);
        const addresses = list.json!.emailAddresses as Record<string, unknown>[];
        assert.equal(addresses.length, 1);
        assert.equal(addresses[0].id, "alice@example.com");
        assert.equal(addresses[0].verified, true);
        assert.equal(addresses[0].verificationState, "enabled");
        assert.match(String(addresses[0].addedDate), /^\d{4}\.\d{2}\.\d{2}$/);

        const added = await send(ctx, alice, "/api/account/emails", { email: "Bob@Example.com " });
        assert.equal(added.status, 201, JSON.stringify(added.json));
        const address = added.json!.emailAddress as Record<string, unknown>;
        assert.equal(address.email, "bob@example.com");
        assert.equal(address.verified, false);
        assert.match(String(address.id), /^[0-9a-f-]{36}$/);
        assert.equal(count(ctx, "SELECT COUNT(*) AS c FROM account_email_unverified_addresses"), 1);

        assert.equal((await send(ctx, alice, "/api/account/emails", { email: "bob@example.com" })).status, 409);
        assert.equal((await send(ctx, alice, "/api/account/emails", { email: "alice@example.com" })).status, 409);
        assert.equal((await send(ctx, alice, "/api/account/emails", { email: "not-an-email" })).status, 400);
        const carol = await verifiedAccount(ctx, "carol@example.com");
        // Render only checks this account here; the global "already linked"
        // check happens on send-code (and D1's global verified_emails key).
        const linkedAdd = await send(ctx, alice, "/api/account/emails", { email: "carol@example.com" });
        assert.equal(linkedAdd.status, 201, JSON.stringify(linkedAdd.json));
        ctx.d1._raw.prepare("DELETE FROM account_email_unverified_addresses WHERE email_key = 'carol@example.com'").run();

        for (let i = 0; i < 49; i++) addUnverified(ctx, alice, `bulk${i}@example.com`);
        const full = await send(ctx, alice, "/api/account/emails", { email: "extra@example.com" });
        assert.equal(full.status, 409);
        assert.match(String(full.json!.message), /50/);
        for (let i = 0; i < 49; i++) ctx.d1._raw.prepare("DELETE FROM account_email_unverified_addresses WHERE email_key = ?").run(`bulk${i}@example.com`);

        const listed = await call(ctx, "GET", "/api/account/emails", { cookie: alice.cookie });
        const bob = (listed.json!.emailAddresses as Record<string, unknown>[]).find(row => row.email === "bob@example.com")!;
        assert.equal(bob.verificationState, "unverified");
        assert.equal(bob.useForAccountVerification, false);
        assert.equal(bob.receiveSecurityNotifications, false);

        ctx.clock.t += 61_000;
        const code = await send(ctx, alice, "/api/account/emails/send-code", { email: "bob@example.com" });
        assert.equal(code.status, 200, JSON.stringify(code.json));
        assert.deepEqual(code.json, { success: true, expiresInSeconds: 600, retryAfterSeconds: 60 });
        assert.equal(ctx.sent.at(-1)!.to, "bob@example.com");
        assert.equal(ctx.sent.at(-1)!.subject, "Add an email address to your SpecialGo account");
        assert.match(ctx.sent.at(-1)!.text, /Your SpecialGo email verification code is [A-Z0-9]{5}\. It expires in 10 minutes\. Do not share this code with anyone\./);

        const linked = await send(ctx, alice, "/api/account/emails/send-code", { email: "carol@example.com" });
        assert.equal(linked.status, 409);
        assert.equal(linked.json!.message, "This email address is already linked to an account.");

        const wrong = await send(ctx, alice, "/api/account/emails/verify-code", { email: "bob@example.com", code: wrongCode(lastCode(ctx)) });
        assert.equal(wrong.status, 400);
        assert.equal(count(ctx, "SELECT attempts AS c FROM account_email_pending_otps"), 1);
        const verified = await send(ctx, alice, "/api/account/emails/verify-code", { email: "bob@example.com", code: lastCode(ctx).toLowerCase() });
        assert.equal(verified.status, 201, JSON.stringify(verified.json));
        const verifiedAddress = verified.json!.emailAddress as Record<string, unknown>;
        assert.equal(verifiedAddress.id, "bob@example.com");
        assert.equal(verifiedAddress.verified, true);
        assert.equal(verifiedAddress.verificationState, "inactive");
        assert.equal(verifiedAddress.useForAccountVerification, false);
        assert.equal(verifiedAddress.receiveSecurityNotifications, false);
        assert.equal(count(ctx, "SELECT COUNT(*) AS c FROM account_email_unverified_addresses WHERE email_key = 'bob@example.com'"), 0);
        assert.equal(count(ctx, "SELECT COUNT(*) AS c FROM account_email_pending_otps"), 0);
        assert.equal(count(ctx, "SELECT COUNT(*) AS c FROM verified_emails WHERE email_key = 'bob@example.com' AND is_primary = 0 AND claim_generation = 1"), 1);
        assert.equal(count(ctx, "SELECT COUNT(*) AS c FROM account_email_preferences WHERE email_key = 'bob@example.com' AND verification_state = 'inactive' AND use_for_account_verification = 0"), 1);
    });
});

test("account emails: send-code rate limits, attempt limit, delivery failure and session changes", async () => {
    await withServer(async ctx => {
        const alice = await verifiedAccount(ctx);
        ctx.clock.t += 61_000;
        assert.equal((await send(ctx, alice, "/api/account/emails/send-code", { email: "a@example.com" })).status, 200);
        const limited = await send(ctx, alice, "/api/account/emails/send-code", { email: "a@example.com" });
        assert.equal(limited.status, 429);
        assert.equal(limited.json!.retryAfterSeconds, 60);

        for (let i = 0; i < 4; i++) {
            ctx.clock.t += 61_000;
            assert.equal((await send(ctx, alice, "/api/account/emails/send-code", { email: "a@example.com" })).status, 200);
        }
        ctx.clock.t += 61_000;
        assert.equal((await send(ctx, alice, "/api/account/emails/send-code", { email: "a@example.com" })).status, 429);
        assert.equal(count(ctx, "SELECT COUNT(*) AS c FROM account_email_send_events"), 5);

        // Five wrong attempts exhaust the pending code even for the right one.
        for (let i = 0; i < 5; i++) {
            const wrong = await send(ctx, alice, "/api/account/emails/verify-code", { email: "a@example.com", code: wrongCode(lastCode(ctx)) });
            assert.equal(wrong.status, 400);
        }
        const exhausted = await send(ctx, alice, "/api/account/emails/verify-code", { email: "a@example.com", code: lastCode(ctx) });
        assert.equal(exhausted.status, 400);
        assert.match(String(exhausted.json!.message), /invalid or expired/);

        // A revoked session is rejected by requireSession itself.
        ctx.d1._raw.prepare("UPDATE login_sessions SET revoked_at = ?").run(new Date(ctx.clock.t).toISOString());
        const revoked = await send(ctx, alice, "/api/account/emails/send-code", { email: "a@example.com" });
        assert.equal(revoked.status, 401);
        assert.equal(revoked.json!.message, "Unauthenticated");
        ctx.d1._raw.prepare("UPDATE login_sessions SET revoked_at = NULL").run();
    });
});

test("account email verification reserves at most five concurrent OTP attempts and accepts a valid fifth attempt", async () => {
    await withServer(async ctx => {
        const alice = await verifiedAccount(ctx);
        addUnverified(ctx, alice, "otp-race@example.com");
        ctx.clock.t += 61_000;
        assert.equal((await send(ctx, alice, "/api/account/emails/send-code", { email: "otp-race@example.com" })).status, 200);
        const actualCode = lastCode(ctx);
        const badCode = wrongCode(actualCode);

        const concurrent = await Promise.all(Array.from({ length: 16 }, () =>
            send(ctx, alice, "/api/account/emails/verify-code", { email: "otp-race@example.com", code: badCode })
        ));
        assert.ok(concurrent.every(response => response.status === 400));
        assert.equal(count(ctx, "SELECT attempts AS c FROM account_email_pending_otps"), 5);
        const blocked = await send(ctx, alice, "/api/account/emails/verify-code", { email: "otp-race@example.com", code: actualCode });
        assert.equal(blocked.status, 400);
        assert.equal(count(ctx, "SELECT attempts AS c FROM account_email_pending_otps"), 5);

        ctx.clock.t += 61_000;
        assert.equal((await send(ctx, alice, "/api/account/emails/send-code", { email: "otp-race@example.com" })).status, 200);
        const fifthAttemptCode = lastCode(ctx);
        for (let i = 0; i < 4; i++) {
            const wrong = await send(ctx, alice, "/api/account/emails/verify-code", {
                email: "otp-race@example.com", code: wrongCode(fifthAttemptCode)
            });
            assert.equal(wrong.status, 400);
        }
        const validFifth = await send(ctx, alice, "/api/account/emails/verify-code", {
            email: "otp-race@example.com", code: fifthAttemptCode
        });
        assert.equal(validFifth.status, 201, JSON.stringify(validFifth.json));
    });
});

test("account emails: delivery failures expire the pending code and answer 503", async () => {
    let fail = false;
    const delivered: unknown[] = [];
    const box: { ctx?: Ctx } = {};
    await withServer(async ctx => {
        box.ctx = ctx;
        const alice = await verifiedAccount(ctx);
        fail = true;
        const res = await send(ctx, alice, "/api/account/emails/send-code", { email: "b@example.com" });
        assert.equal(res.status, 503);
        assert.equal(res.json!.message, "Unable to send the verification email right now.");
        const pending = ctx.d1._raw.prepare("SELECT expires_at FROM account_email_pending_otps").get() as { expires_at: string };
        assert.ok(new Date(pending.expires_at).getTime() <= ctx.clock.t);
        fail = false;
    }, { sendEmail: async message => { box.ctx!.sent.push(message as Ctx["sent"][number]); delivered.push(message); return fail ? { ok: false, status: 422, message: "rejected" } : { ok: true, id: "x" }; } });
});

test("account emails: preference codes enable, disable with grace period, cancel and last-email guard", async () => {
    await withServer(async ctx => {
        const alice = await verifiedAccount(ctx);
        ctx.clock.t += 61_000;
        await send(ctx, alice, "/api/account/emails", { email: "bob@example.com" });
        await send(ctx, alice, "/api/account/emails/send-code", { email: "bob@example.com" });
        assert.equal((await send(ctx, alice, "/api/account/emails/verify-code", { email: "bob@example.com", code: lastCode(ctx) })).status, 201);

        const enableDirect = await call(ctx, "PUT", "/api/account/emails/preferences", { cookie: alice.cookie, body: { email: "bob@example.com", useForAccountVerification: true } });
        assert.equal(enableDirect.status, 409);
        assert.equal(enableDirect.json!.verificationCodeRequired, true);
        const both = await call(ctx, "PUT", "/api/account/emails/preferences", { cookie: alice.cookie, body: { email: "bob@example.com", useForAccountVerification: true, receiveSecurityNotifications: true } });
        assert.equal(both.status, 400);
        assert.equal(both.json!.message, "Choose an email address and one valid preference.");
        const receive = await call(ctx, "PUT", "/api/account/emails/preferences", { cookie: alice.cookie, body: { email: "bob@example.com", receiveSecurityNotifications: true } });
        assert.equal(receive.status, 200);
        assert.deepEqual(receive.json, { success: true, email: "bob@example.com", receiveSecurityNotifications: true });
        const unknown = await call(ctx, "PUT", "/api/account/emails/preferences", { cookie: alice.cookie, body: { email: "nobody@example.com", receiveSecurityNotifications: true } });
        assert.equal(unknown.status, 404);

        const lastPrimary = await call(ctx, "PUT", "/api/account/emails/preferences", { cookie: alice.cookie, body: { email: "alice@example.com", useForAccountVerification: false } });
        assert.equal(lastPrimary.status, 409);
        assert.equal(lastPrimary.json!.lastVerificationEmail, true);
        const alreadyOff = await call(ctx, "PUT", "/api/account/emails/preferences", { cookie: alice.cookie, body: { email: "bob@example.com", useForAccountVerification: false } });
        assert.equal(alreadyOff.status, 200);
        assert.equal(alreadyOff.json!.verificationState, "inactive");

        const wrongDelivery = await send(ctx, alice, "/api/account/emails/preferences/send-code", { email: "bob@example.com", deliveryEmail: "bob@example.com" });
        assert.equal(wrongDelivery.status, 409);
        assert.equal(wrongDelivery.json!.message, "Choose an email address currently enabled for account verification as the delivery address.");

        await enableSecondary(ctx, alice, "bob@example.com", "alice@example.com");
        assert.equal(ctx.sent.at(-1)!.subject, "Confirm your SpecialGo email preference");
        assert.equal(ctx.sent.at(-1)!.to, "alice@example.com");
        const waiting = await send(ctx, alice, "/api/account/emails/preferences/send-code", { email: "bob@example.com", deliveryEmail: "alice@example.com" });
        assert.equal(waiting.status, 409);
        assert.equal(waiting.json!.message, "This email address is already waiting to become active.");
        const noCode = await send(ctx, alice, "/api/account/emails/preferences/verify-code", { email: "bob@example.com", deliveryEmail: "alice@example.com", code: "AB" });
        assert.equal(noCode.status, 400);

        ctx.clock.t += 30 * DAY_MS;
        ctx.d1._raw.prepare("UPDATE login_sessions SET security_verified_at = ?").run(new Date(ctx.clock.t).toISOString());
        const matured = await call(ctx, "GET", "/api/account/emails", { cookie: alice.cookie });
        const bob = (matured.json!.emailAddresses as Record<string, unknown>[]).find(row => row.email === "bob@example.com")!;
        assert.equal(bob.verificationState, "enabled");
        assert.equal(bob.currentlyUsableForAccountVerification, true);

        const disableDirect = await call(ctx, "PUT", "/api/account/emails/preferences", { cookie: alice.cookie, body: { email: "alice@example.com", useForAccountVerification: false } });
        assert.equal(disableDirect.status, 409);
        assert.equal(disableDirect.json!.action, "disable");
        ctx.clock.t += 61_000;
        const sent = await send(ctx, alice, "/api/account/emails/preferences/send-code", { email: "alice@example.com", deliveryEmail: "bob@example.com" });
        assert.equal(sent.status, 200);
        assert.equal(sent.json!.action, "disable");
        const disabled = await send(ctx, alice, "/api/account/emails/preferences/verify-code", { email: "alice@example.com", deliveryEmail: "bob@example.com", code: lastCode(ctx) });
        assert.equal(disabled.status, 200, JSON.stringify(disabled.json));
        assert.equal(disabled.json!.verificationState, "pending_disable");
        assert.equal(disabled.json!.useForAccountVerification, false);
        assert.equal(disabled.json!.currentlyUsableForAccountVerification, true);
        assert.ok(Date.parse(String(disabled.json!.verificationDisableAt)) > ctx.clock.t + 29 * DAY_MS);

        const primary = await call(ctx, "GET", "/api/account/emails", { cookie: alice.cookie });
        assert.equal(primary.json!.primaryEmailVerificationState, "pending_disable");
        assert.equal(primary.json!.primaryEmailUseForAccountVerification, false);
        const deleteEnabled = await call(ctx, "DELETE", "/api/account/emails", { cookie: alice.cookie, body: { email: "bob@example.com" } });
        assert.equal(deleteEnabled.status, 409);
        assert.equal(deleteEnabled.json!.emailEnabledForVerification, true);
        const graceDelete = await call(ctx, "DELETE", "/api/account/emails", { cookie: alice.cookie, body: { email: "alice@example.com" } });
        assert.equal(graceDelete.status, 409);
        assert.equal(graceDelete.json!.emailPendingDeactivation, true);
        const idempotent = await call(ctx, "PUT", "/api/account/emails/preferences", { cookie: alice.cookie, body: { email: "alice@example.com", useForAccountVerification: false } });
        assert.equal(idempotent.status, 200);
        assert.equal(idempotent.json!.verificationState, "pending_disable");

        ctx.clock.t += 61_000;
        ctx.d1._raw.prepare("UPDATE login_sessions SET security_verified_at = ?").run(new Date(ctx.clock.t).toISOString());
        const cancelSend = await send(ctx, alice, "/api/account/emails/preferences/send-code", { email: "alice@example.com", deliveryEmail: "bob@example.com" });
        assert.equal(cancelSend.json!.action, "cancel_disable");
        const cancelled = await send(ctx, alice, "/api/account/emails/preferences/verify-code", { email: "alice@example.com", deliveryEmail: "bob@example.com", code: lastCode(ctx) });
        assert.equal(cancelled.status, 200);
        assert.equal(cancelled.json!.verificationState, "enabled");

        ctx.clock.t += 61_000;
        await send(ctx, alice, "/api/account/emails/preferences/send-code", { email: "alice@example.com", deliveryEmail: "bob@example.com" });
        assert.equal((await send(ctx, alice, "/api/account/emails/preferences/verify-code", { email: "alice@example.com", deliveryEmail: "bob@example.com", code: lastCode(ctx) })).status, 200);
        ctx.clock.t += 31 * DAY_MS;
        ctx.d1._raw.prepare("UPDATE login_sessions SET security_verified_at = ?").run(new Date(ctx.clock.t).toISOString());
        const inactive = await call(ctx, "GET", "/api/account/emails", { cookie: alice.cookie });
        assert.equal(inactive.json!.primaryEmailVerificationState, "inactive");

        // Only bob is still usable? No: bob is enabled, so alice can be deleted.
        // First prove the last-email guard with bob also inactive.
        ctx.d1._raw.prepare("UPDATE account_email_preferences SET verification_state = 'inactive', enable_effective_at = NULL, disable_effective_at = NULL WHERE email_key = 'bob@example.com'").run();
        const lastGuard = await call(ctx, "DELETE", "/api/account/emails", { cookie: alice.cookie, body: { email: "alice@example.com" } });
        assert.equal(lastGuard.status, 409);
        assert.equal(lastGuard.json!.lastVerificationEmail, true);
        ctx.d1._raw.prepare("UPDATE account_email_preferences SET verification_state = 'enabled', enable_effective_at = NULL, disable_effective_at = NULL WHERE email_key = 'bob@example.com'").run();

        const deleted = await call(ctx, "DELETE", "/api/account/emails", { cookie: alice.cookie, body: { email: "alice@example.com" } });
        assert.equal(deleted.status, 200, JSON.stringify(deleted.json));
        assert.equal(deleted.json!.deletedEmail, "alice@example.com");
        assert.equal(deleted.json!.primaryEmail, "bob@example.com");
        assert.equal(deleted.json!.primaryEmailUseForAccountVerification, true);
        const profile = ctx.d1._raw.prepare("SELECT email, email_key FROM account_profiles WHERE account_id = ?").get(alice.accountId) as { email: string; email_key: string };
        assert.deepEqual({ ...profile }, { email: "bob@example.com", email_key: "bob@example.com" });
        assert.equal(count(ctx, "SELECT COUNT(*) AS c FROM verified_emails WHERE email_key = 'bob@example.com' AND is_primary = 1"), 1);
        assert.equal(count(ctx, "SELECT COUNT(*) AS c FROM verified_emails WHERE email_key = 'alice@example.com'"), 0);
        assert.equal(count(ctx, "SELECT COUNT(*) AS c FROM account_email_preferences WHERE email_key = 'alice@example.com'"), 0);

        const missing = await call(ctx, "DELETE", "/api/account/emails", { cookie: alice.cookie, body: { email: "nobody@example.com" } });
        assert.equal(missing.status, 404);
        assert.equal(missing.json!.message, "This email address is not on your account.");
        const invalid = await call(ctx, "DELETE", "/api/account/emails", { cookie: alice.cookie, body: { email: "" } });
        assert.equal(invalid.status, 400);
    });
});

test("account emails: a verified secondary address can be deleted directly", async () => {
    await withServer(async ctx => {
        const alice = await verifiedAccount(ctx);
        ctx.clock.t += 61_000;
        await send(ctx, alice, "/api/account/emails", { email: "bob@example.com" });
        await send(ctx, alice, "/api/account/emails/send-code", { email: "bob@example.com" });
        await send(ctx, alice, "/api/account/emails/verify-code", { email: "bob@example.com", code: lastCode(ctx) });
        addUnverified(ctx, alice, "temp@example.com");
        const deleted = await call(ctx, "DELETE", "/api/account/emails", { cookie: alice.cookie, body: { email: "bob@example.com" } });
        assert.equal(deleted.status, 200, JSON.stringify(deleted.json));
        assert.equal(deleted.json!.primaryEmail, "alice@example.com");
        assert.equal(count(ctx, "SELECT COUNT(*) AS c FROM verified_emails WHERE email_key = 'bob@example.com'"), 0);
        const temp = await call(ctx, "DELETE", "/api/account/emails", { cookie: alice.cookie, body: { email: "temp@example.com" } });
        assert.equal(temp.status, 200, JSON.stringify(temp.json));
        assert.equal(count(ctx, "SELECT COUNT(*) AS c FROM account_email_unverified_addresses"), 0);
    });
});
