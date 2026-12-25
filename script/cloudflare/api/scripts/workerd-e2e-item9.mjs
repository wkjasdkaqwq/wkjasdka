// End-to-end launch checks (migration item 9) against a running Worker
// (wrangler dev, or the remote staging Worker) plus the mock email server:
// system routes, password re-verification, account email management,
// appearance/Display Format/language preferences, language sync SSO and the
// protected Community page. Finishes with the static API inventory gate.
//   npx tsx scripts/workerd-e2e-item9.mjs http://127.0.0.1:8787 http://127.0.0.1:8799
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { COMMUNITY_ORIGIN, ORIGIN, PASSWORD, openEnv, sleep, step } from "./e2e-community-common.mjs";

const env = await openEnv(process.argv);
const stamp = Date.now();
const LANGUAGE_CALLBACK = "https://liuyanlin.wkjasdka.net/";

async function lastCode(to, after, { timeoutMs = 20000 } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        const list = (await (await fetch(`${env.mail}/_messages`)).json())
            .filter(m => m.kind === "email" && m.to?.[0] === to && Date.parse(m.receivedAt) > after);
        if (list.length) return (list.at(-1).text || list.at(-1).message).match(/code is ([A-Z0-9]{5})/)[1];
        await sleep(200);
    }
    throw new Error(`no email for ${to}`);
}

try {
    // --- system routes ---------------------------------------------------
    const root = await env.call("GET", "/", { origin: null });
    assert.deepEqual([root.status, root.json], [200, { name: "wkjasdka API", status: "running" }]);
    const health = await env.call("GET", "/health", { origin: null });
    assert.deepEqual([health.status, health.json], [200, { status: "ok", database: "connected" }]);
    const db = await env.call("GET", "/db-check", { origin: null });
    assert.equal(db.status, 200);
    assert.match(String(db.json.database_time), /^\d{4}-\d{2}-\d{2}T/);
    step("root, /health and /db-check answer from the real D1");

    // --- account + Community login --------------------------------------
    const alice = await env.communityLogin({ email: `e2e-item9-${stamp}@example.com`, firstName: "Email", lastName: "Tester", ip: "198.51.100.91" });
    const account = { cookie: alice.account, origin: ORIGIN, ip: alice.ip };
    const call = (method, path, opts = {}) => env.call(method, path, { ...account, ...opts });

    const page = await env.call("GET", "/api/community-page", { cookie: alice.community, origin: COMMUNITY_ORIGIN, ip: alice.ip });
    assert.equal(page.status, 200);
    assert.equal((await env.call("GET", "/api/community/community-page", { cookie: alice.community, origin: COMMUNITY_ORIGIN, ip: alice.ip })).status, 200);
    assert.equal((await env.call("GET", "/api/community-page", { origin: null, ip: alice.ip })).status, 401);
    step("protected Community page served to the registered session only");

    // --- password re-verification ---------------------------------------
    const verified = await call("POST", "/api/account/verify-password", { body: { password: PASSWORD } });
    assert.equal(verified.status, 200, JSON.stringify(verified.json));
    assert.equal((await call("POST", "/api/account/consume-password-verification", { body: { ticket: verified.json.verificationTicket } })).status, 200);
    step("recent security verification via password ticket");

    // --- account email management ---------------------------------------
    const list0 = await call("GET", "/api/account/emails");
    assert.equal(list0.status, 200, JSON.stringify(list0.json));
    assert.equal(list0.json.emailAddresses.length, 1);
    assert.equal(list0.json.primaryEmail, alice.email);

    const secondary = `e2e-item9-b-${stamp}@example.com`;
    assert.equal((await call("POST", "/api/account/emails", { body: { email: secondary } })).status, 201);
    let mark = Date.now();
    const send1 = await call("POST", "/api/account/emails/send-code", { body: { email: secondary } });
    assert.equal(send1.status, 200, JSON.stringify(send1.json));
    const code1 = await lastCode(secondary, mark);
    assert.equal((await call("POST", "/api/account/emails/verify-code", { body: { email: secondary, code: code1 } })).status, 201);
    const verifiedList = await call("GET", "/api/account/emails");
    const row = verifiedList.json.emailAddresses.find(r => r.email === secondary);
    assert.equal(row.verified, true);
    assert.equal(row.useForAccountVerification, false);
    step("secondary email added, verified and listed");

    await sleep(61_000); // send-code cooldown
    mark = Date.now();
    const send2 = await call("POST", "/api/account/emails/preferences/send-code", { body: { email: secondary, deliveryEmail: alice.email } });
    assert.equal(send2.status, 200, JSON.stringify(send2.json));
    assert.equal(send2.json.action, "enable");
    const code2 = await lastCode(alice.email, mark);
    const enabled = await call("POST", "/api/account/emails/preferences/verify-code", { body: { email: secondary, deliveryEmail: alice.email, code: code2 } });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.json));
    assert.equal(enabled.json.verificationState, "pending_enable");
    const lastGuard = await call("PUT", "/api/account/emails/preferences", { body: { email: alice.email, useForAccountVerification: false } });
    assert.equal(lastGuard.status, 409);
    assert.equal(lastGuard.json.lastVerificationEmail, true);
    step("preference code enables the secondary email; last-email guard holds");

    // --- appearance / Display Format / language preferences -------------
    assert.equal((await call("PUT", "/api/account/appearance-preference", { body: { appearancePreference: "dark" } })).status, 200);
    assert.deepEqual((await call("GET", "/api/account/appearance-preference")).json, { success: true, appearancePreference: "dark", preferenceSaved: true });
    const format = { dateOrder: "DMY", monthDisplay: "short", dateSeparator: "slash", timeFormat: "24-hour", midnightHour: "zero-padded", amPmMarker: "invisible" };
    assert.equal((await call("PUT", "/api/account/display-format-preference", { body: { displayFormat: format } })).status, 200);
    assert.deepEqual((await call("GET", "/api/account/display-format-preference")).json.displayFormat, format);
    const lp = "/api/account/language-preferences";
    assert.deepEqual((await call("POST", `${lp}/initialize`, { body: { primaryLocale: "zh-CN" } })).json, { success: true, primaryLocale: "zh-CN", additionalLocales: [] });
    assert.deepEqual((await call("POST", `${lp}/languages`, { body: { locale: "en" } })).json.additionalLocales, ["en"]);
    assert.deepEqual((await call("PUT", `${lp}/primary`, { body: { locale: "en" } })).json, { success: true, primaryLocale: "en", additionalLocales: ["zh-CN"] });
    step("appearance, Display Format and language preferences round-trip");

    // --- language sync SSO ----------------------------------------------
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(32).toString("base64url");
    const q = new URLSearchParams({ client_id: "wkjasdka-language-sync", redirect_uri: LANGUAGE_CALLBACK, state, code_challenge: challenge, code_challenge_method: "S256" });
    assert.ok((await env.call("GET", `/api/sso/wkjasdka-language/authorize?${q}`, { origin: null, ip: alice.ip })).location.endsWith("wkjasdka_language_sync=skipped"));
    const auth = await env.call("GET", `/api/sso/wkjasdka-language/authorize?${q}`, { cookie: alice.account, origin: null, ip: alice.ip });
    assert.equal(auth.status, 302);
    const frag = new URLSearchParams(new URL(auth.location).hash.slice(1));
    const lcode = frag.get("wkjasdka_language_code");
    const oauthCookies = `wkjasdka_language_sync_state=${state}; wkjasdka_language_sync_verifier=${verifier}`;
    const exchange = () => env.call("POST", "/api/wkjasdka-language-sync/exchange", { cookie: oauthCookies, origin: COMMUNITY_ORIGIN, body: { code: lcode, state }, ip: alice.ip });
    const exchanged = await exchange();
    assert.equal(exchanged.status, 201, JSON.stringify(exchanged.json));
    assert.ok(exchanged.languageSyncCookie);
    assert.equal((await exchange()).status, 401, "codes are single-use");
    const sync = { cookie: exchanged.languageSyncCookie, origin: null, ip: alice.ip };
    const prefs = await env.call("GET", "/api/wkjasdka-language-sync/preferences", sync);
    assert.deepEqual(prefs.json,
        { success: true, connected: true, signedIn: true, primaryLocale: "en", appearancePreference: "dark" });
    assert.equal((await env.call("DELETE", "/api/wkjasdka-language-sync", { ...sync, origin: COMMUNITY_ORIGIN })).json.connected, false);
    assert.equal((await env.call("GET", "/api/wkjasdka-language-sync/preferences", sync)).json.connected, false);
    step("language sync authorize + single-use exchange");
} finally {
    await env.close();
}

try {
    execFileSync(process.execPath, ["scripts/api-inventory.mjs"], { stdio: ["ignore", "ignore", "inherit"] });
    step("API inventory: every Render route has a Worker route");
} catch {
    throw new Error("API inventory reports missing Worker routes");
}
