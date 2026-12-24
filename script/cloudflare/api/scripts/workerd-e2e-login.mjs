// End-to-end login / MFA / session flow (migration item 2) against a running
// Worker (wrangler dev local D1, or the remote staging Worker) plus the mock
// email/SMS server.
//   node scripts/workerd-e2e-login.mjs http://127.0.0.1:8787 http://127.0.0.1:8799
import assert from "node:assert/strict";
import { startMockResend } from "./mock-resend.mjs";
import { generateTotpCode } from "../src/lib/security.ts";

const base = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
const mockUrl = process.argv[3];
const mock = mockUrl ? null : await startMockResend(Number(process.argv[4] || 8799));
const mail = mockUrl || `http://127.0.0.1:${process.argv[4] || 8799}`;
const stamp = Date.now();
const email = `e2e-login-${stamp}@example.com`;
const PASSWORD = "workerd e2e password";
const ORIGIN = "https://specialgo.net";

function step(name) { console.log(`ok - ${name}`); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function call(method, path, { body, cookie, origin = ORIGIN, ip = "198.51.100.40", headers = {} } = {}) {
    const h = { "X-Forwarded-For": ip, ...headers };
    if (body !== undefined) h["Content-Type"] = "application/json";
    if (cookie) h.Cookie = cookie;
    if (origin) h.Origin = origin;
    const r = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = null;
    try { json = await r.json(); } catch { /* empty */ }
    const setCookie = r.headers.get("set-cookie") || "";
    const m = setCookie.match(/specialgo_session=([^;]+)/);
    return { status: r.status, json, cookie: m ? `specialgo_session=${m[1]}` : null, retryAfter: r.headers.get("retry-after") };
}

async function messages(kind, to) {
    return (await (await fetch(`${mail}/_messages`)).json()).filter(m => m.kind === kind && m.to?.[0] === to);
}

async function lastCode(kind, to, re, { after = 0, timeoutMs = 15000 } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        const list = (await messages(kind, to)).filter(m => Date.parse(m.receivedAt) > after);
        if (list.length) return list.at(-1).text ? list.at(-1).text.match(re)[1] : list.at(-1).message.match(re)[1];
        await sleep(200);
    }
    throw new Error(`no ${kind} message for ${to}`);
}

async function verifySecurity(cookie) {
    const v = await call("POST", "/api/account/verify-password", { body: { password: PASSWORD }, cookie });
    assert.equal(v.status, 200, JSON.stringify(v.json));
    const c = await call("POST", "/api/account/consume-password-verification", { body: { ticket: v.json.verificationTicket }, cookie });
    assert.equal(c.status, 200, JSON.stringify(c.json));
}

/** Send a security code, waiting out the 60 s server cooldown (real clock in workerd). */
async function sendCodeWithCooldown(path, body, cookie) {
    let r = await call("POST", path, { body, cookie });
    if (r.status === 429) {
        const waitMs = (Number(r.json?.retryAfterSeconds) || 60) * 1000 + 1000;
        console.log(`   (cooldown) waiting ${Math.round(waitMs / 1000)} s`);
        await sleep(waitMs);
        r = await call("POST", path, { body, cookie });
    }
    return r;
}

/** Next 30 s TOTP step (window is ±1), avoiding "already used" for the current step. */
function freshTotp(secret) {
    return generateTotpCode(secret, Date.now() + 30_000);
}

try {
    // --- account (item 1 flow, reused) ---
    const mark_3448 = Date.now();
    const reg = await call("POST", "/api/register/send-code", { body: { email } });
    assert.equal(reg.status, 200, JSON.stringify(reg.json));
    const regCode = await lastCode("email", email, /code is ([A-Z0-9]{5})/, { after: mark_3448 });
    const ver = await call("POST", "/api/register/verify-code", { body: { email, code: regCode } });
    assert.equal(ver.status, 200);
    const done = await call("POST", "/api/register/complete", {
        body: { registrationToken: ver.json.registrationToken, firstName: "Login", lastName: "E2E", birthDate: "2000-02-02", timezoneOffsetMinutes: 0, gender: "female", password: PASSWORD }
    });
    assert.equal(done.status, 201, JSON.stringify(done.json));
    const username = (await call("GET", "/api/session", { cookie: done.cookie, origin: null })).json.username;
    step(`account created (${username})`);

    // --- password login ---
    const bad = await call("POST", "/api/login", { body: { username, password: "wrong password" } });
    assert.equal(bad.status, 401);
    assert.equal(bad.json.message, "某些数据可能不对");
    const byEmail = await call("POST", "/api/login", { body: { username: email.toUpperCase(), password: PASSWORD } });
    assert.equal(byEmail.status, 200, JSON.stringify(byEmail.json));
    assert.ok(byEmail.cookie);
    const second = await call("POST", "/api/login", { body: { username, password: PASSWORD } });
    assert.equal(second.status, 200);
    step("login by username/email, wrong password rejected");
    const foreignOrigin = await call("POST", "/api/logout", { body: {}, cookie: byEmail.cookie, origin: "https://evil.example" });
    assert.equal(foreignOrigin.status, 403);
    step("foreign-origin cookie request refused (403)");

    // --- authenticator + two-step ---
    await verifySecurity(byEmail.cookie);
    const setup = await call("POST", "/api/account/authenticator/setup", { body: {}, cookie: byEmail.cookie });
    assert.equal(setup.status, 200, JSON.stringify(setup.json));
    assert.match(setup.json.qrDataUrl, /^data:image\/svg\+xml;base64,/);
    const secret = setup.json.secret;
    const en = await call("POST", "/api/account/authenticator/enable", { body: { code: generateTotpCode(secret) }, cookie: byEmail.cookie });
    assert.equal(en.status, 200, JSON.stringify(en.json));
    step("authenticator setup + enable");

    const mark_5822 = Date.now();
    const ts = await sendCodeWithCooldown("/api/account/two-step/send-code", { action: "enable", method: "email" }, byEmail.cookie);
    assert.equal(ts.status, 200, JSON.stringify(ts.json));
    const twoStepCode = await lastCode("email", email, /verification code is ([A-Z0-9]{5})/, { after: mark_5822 });
    const confirm = await call("POST", "/api/account/two-step/confirm", { body: { action: "enable", method: "email", code: twoStepCode }, cookie: byEmail.cookie });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.json));
    assert.equal(confirm.json.enabled, true);
    step("two-step enabled via emailed code");

    const step1 = await call("POST", "/api/login", { body: { username, password: PASSWORD } });
    assert.equal(step1.json.authenticatorRequired, true);
    assert.ok(!step1.cookie);
    assert.ok(step1.json.availableMethods.includes("Authenticator"));
    const totp = freshTotp(secret);
    const mfa = await call("POST", "/api/login/verify-authenticator", { body: { challengeToken: step1.json.challengeToken, method: "Authenticator", code: totp } });
    assert.equal(mfa.status, 200, JSON.stringify(mfa.json));
    assert.ok(mfa.cookie);
    step("2FA login with TOTP");

    const step2 = await call("POST", "/api/login", { body: { username, password: PASSWORD } });
    const replay = await call("POST", "/api/login/verify-authenticator", { body: { challengeToken: step2.json.challengeToken, code: totp } });
    assert.equal(replay.status, 401);
    step("TOTP replay rejected");

    // --- emailed MFA ---
    const step3 = await call("POST", "/api/login", { body: { username, password: PASSWORD }, ip: "198.51.100.41" });
    const mark_7526 = Date.now();
    const sm = await call("POST", "/api/login/send-mfa-code", { body: { challengeToken: step3.json.challengeToken, method: "email" }, ip: "198.51.100.41" });
    assert.equal(sm.status, 200, JSON.stringify(sm.json));
    const mailCode = await lastCode("email", email, /sign-in code is ([A-Z0-9]{5})/, { after: mark_7526 });
    const em = await call("POST", "/api/login/verify-authenticator", { body: { challengeToken: step3.json.challengeToken, method: "Email", code: mailCode } });
    assert.equal(em.status, 200, JSON.stringify(em.json));
    step("2FA login with emailed code");

    // --- recovery codes ---
    await verifySecurity(byEmail.cookie);
    const mark_8219 = Date.now();
    const rs = await sendCodeWithCooldown("/api/account/recovery-codes/send-code", { action: "generate", method: "email", email }, byEmail.cookie);
    assert.equal(rs.status, 200, JSON.stringify(rs.json));
    const rc = await lastCode("email", email, /verification code is ([A-Z0-9]{5})/, { after: mark_8219 });
    const gen = await call("POST", "/api/account/recovery-codes/generate", { body: { action: "generate", method: "email", email, code: rc }, cookie: byEmail.cookie });
    assert.equal(gen.status, 200, JSON.stringify(gen.json));
    assert.equal(gen.json.codes.length, 10);
    const step4 = await call("POST", "/api/login", { body: { username, password: PASSWORD }, ip: "198.51.100.42" });
    const rec = await call("POST", "/api/login/verify-authenticator", { body: { challengeToken: step4.json.challengeToken, code: gen.json.codes[0] }, ip: "198.51.100.42" });
    assert.equal(rec.status, 200, JSON.stringify(rec.json));
    const step5 = await call("POST", "/api/login", { body: { username, password: PASSWORD }, ip: "198.51.100.43" });
    const recReuse = await call("POST", "/api/login/verify-authenticator", { body: { challengeToken: step5.json.challengeToken, code: gen.json.codes[0] }, ip: "198.51.100.43" });
    assert.equal(recReuse.status, 401);
    step("recovery code login + one-time use");

    // --- phone (mock Textbelt) ---
    await verifySecurity(byEmail.cookie);
    const phone = `+1415555${String(Date.now() % 10000).padStart(4, "0")}`; // unique per run
    const mark_9692 = Date.now();
    const ps = await call("POST", "/api/account/phone-number/send-code", { body: { phoneNumber: phone }, cookie: byEmail.cookie });
    assert.equal(ps.status, 200, JSON.stringify(ps.json));
    const smsCode = await lastCode("sms", phone, /code: ([A-Z0-9]{5})\./, { after: mark_9692 });
    const pv = await call("POST", "/api/account/phone-number/verify-code", { body: { code: smsCode }, cookie: byEmail.cookie });
    assert.equal(pv.status, 200, JSON.stringify(pv.json));
    const pst = await call("GET", "/api/account/phone-number", { cookie: byEmail.cookie, origin: null });
    assert.equal(pst.json.phoneNumber, pv.json.maskedPhoneNumber);
    const tst = await call("GET", "/api/account/two-step/status", { cookie: byEmail.cookie, origin: null });
    assert.ok(tst.json.availableMethods.includes("Phone"));
    step("phone number verified via mock Textbelt");

    // --- sessions & password change ---
    const list = await call("GET", "/api/account/sessions", { cookie: byEmail.cookie, origin: null });
    assert.equal(list.status, 200);
    assert.ok(list.json.sessions.length >= 3);
    assert.equal(list.json.sessions.filter(s => s.isCurrent).length, 1);
    const h = await call("POST", "/api/session/handoff", { body: {}, cookie: byEmail.cookie });
    assert.equal(h.status, 201);
    const ex = await call("POST", "/api/session/exchange", { body: { handoffCode: h.json.handoffCode }, origin: "https://account.specialgo.net" });
    assert.equal(ex.status, 201, JSON.stringify(ex.json));
    const ex2 = await call("POST", "/api/session/exchange", { body: { handoffCode: h.json.handoffCode }, origin: "https://account.specialgo.net" });
    assert.equal(ex2.status, 401);
    step("session list + handoff exchange (one-time)");

    await verifySecurity(byEmail.cookie);
    const before = (await call("GET", "/api/account/sessions", { cookie: byEmail.cookie, origin: null })).json.sessions.length;
    const ch = await call("POST", "/api/account/password/change", { body: { newPassword: "workerd e2e password 2", logoutOtherDevices: true }, cookie: byEmail.cookie });
    assert.equal(ch.status, 200, JSON.stringify(ch.json));
    assert.equal(ch.json.signedOutCount, before - 1);
    assert.equal((await call("GET", "/api/session", { cookie: second.cookie, origin: null })).status, 401);
    assert.equal((await call("GET", "/api/session", { cookie: byEmail.cookie, origin: null })).status, 200);
    step("password change signs out other devices, keeps current");

    // --- login rate limit ---
    const ip = "198.51.100.99";
    // One wrong attempt was already made above; 4 more reaches the per-account limit (5).
    for (let i = 0; i < 4; i++) {
        const r = await call("POST", "/api/login", { body: { username, password: `nope-${i}` }, ip });
        assert.equal(r.status, 401);
    }
    const limited = await call("POST", "/api/login", { body: { username, password: "workerd e2e password 2" }, ip });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.retryAfter) > 0);
    step("login rate limit (429 + Retry-After)");

    const out = await call("POST", "/api/logout", { body: {}, cookie: byEmail.cookie });
    assert.equal(out.status, 200);
    assert.equal((await call("GET", "/api/session", { cookie: byEmail.cookie, origin: null })).status, 401);
    step("logout");
    console.log(`E2E LOGIN PASSED for ${email}`);
} finally {
    if (mock) await mock.close();
}
