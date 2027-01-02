// Item 9: wkjasdka language sync SSO (Render language-sync.js 1-380).
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
    COMMUNITY_ORIGIN,
    call,
    cookieValue,
    createAccount,
    withServer
} from "./community-helpers.ts";
import { PRESERVED_USER_AGENT_HEADER, getSessionUserAgent } from "../src/lib/account-security.ts";
import { normalizeLanguageSyncReturn } from "../src/routes/language-sync.ts";

const CALLBACK = "https://liuyanlin.wkjasdka.net/";
const SKIPPED = `${CALLBACK}?wkjasdka_language_sync=skipped`;

function pkce(): { verifier: string; challenge: string } {
    const verifier = randomBytes(32).toString("base64url");
    return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

function authorizePath(state: string, challenge: string): string {
    const q = new URLSearchParams({
        client_id: "wkjasdka-language-sync",
        redirect_uri: CALLBACK,
        state,
        code_challenge: challenge,
        code_challenge_method: "S256"
    });
    return `/api/sso/wkjasdka-language/authorize?${q}`;
}

function fragment(location: string): { code: string; state: string } {
    const url = new URL(location);
    const params = new URLSearchParams(url.hash.slice(1));
    return { code: params.get("wkjasdka_language_code")!, state: params.get("state")! };
}

test("language sync: authorize validates the request and issues a PKCE code", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com");
        const pk = pkce();
        const state = randomBytes(32).toString("base64url");

        const wrongClient = await call(ctx, "GET", `/api/sso/wkjasdka-language/authorize?client_id=other&redirect_uri=${encodeURIComponent(CALLBACK)}&state=${state}&code_challenge=${pk.challenge}&code_challenge_method=S256`, { origin: null });
        assert.equal(wrongClient.status, 400);
        assert.equal(wrongClient.json!.message, "Invalid language authorization request.");
        assert.equal((await call(ctx, "GET", authorizePath("short", pk.challenge), { origin: null })).status, 400);

        const signedOut = await call(ctx, "GET", authorizePath(state, pk.challenge), { origin: null });
        assert.equal(signedOut.status, 302);
        assert.equal(signedOut.location, SKIPPED);

        const auth = await call(ctx, "GET", authorizePath(state, pk.challenge), { cookie: alice.cookie, origin: null });
        assert.equal(auth.status, 302);
        assert.equal(auth.location!.startsWith(`${CALLBACK}#`), true);
        const { code, state: echoed } = fragment(auth.location!);
        assert.match(code, /^[a-f0-9]{64}$/);
        assert.equal(echoed, state);

        // The stored row keeps only digests of the code, state and source session.
        const row = ctx.d1._raw.prepare("SELECT code_hash, state_hash, code_challenge, source_session_hash FROM account_language_sync_codes").get() as Record<string, string>;
        assert.equal(row.code_hash, createHash("sha256").update(code).digest("hex"));
        assert.equal(row.state_hash, createHash("sha256").update(state).digest("hex"));
        assert.equal(row.code_challenge, pk.challenge);
        assert.notEqual(row.source_session_hash, alice.cookie);
    });
});

test("language sync: authorize carries a validated post-sync return target", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com");
        const pk = pkce();
        const state = randomBytes(32).toString("base64url");
        const withReturn = (value: string, cookie = "") =>
            call(ctx, "GET", `${authorizePath(state, pk.challenge)}&return=${encodeURIComponent(value)}`, { cookie, origin: null });

        const signedOut = await withReturn("/community.html");
        assert.equal(signedOut.status, 302);
        assert.equal(signedOut.location, `${CALLBACK}#wkjasdka_language_sync=skipped&wkjasdka_language_return=%2Fcommunity.html`);

        const auth = await withReturn("/community.html?tab=feed", alice.cookie);
        assert.equal(auth.status, 302);
        const params = new URLSearchParams(new URL(auth.location!).hash.slice(1));
        assert.match(params.get("wkjasdka_language_code")!, /^[a-f0-9]{64}$/);
        assert.equal(params.get("wkjasdka_language_return"), "/community.html?tab=feed");

        const root = await withReturn("/", alice.cookie);
        assert.equal(new URLSearchParams(new URL(root.location!).hash.slice(1)).has("wkjasdka_language_return"), false);

        const about = await withReturn("/about.html", alice.cookie);
        assert.equal(new URLSearchParams(new URL(about.location!).hash.slice(1)).get("wkjasdka_language_return"), "/about.html");
        assert.equal(normalizeLanguageSyncReturn("/about.html"), "/about.html");

        for (const tab of ["event", "collection", "activity"]) {
            assert.equal(normalizeLanguageSyncReturn(`/community.html?tab=${tab}`), `/community.html?tab=${tab}`);
        }

        for (const bad of ["https://evil.example/", "//evil.example/community.html", "/accountcentre", "/community.html#x", "/community.html?tab=x", "/community.html?a=1", "/community.html\u0000"]) {
            const res = await withReturn(bad, alice.cookie);
            assert.equal(res.status, 302, bad);
            assert.equal(new URLSearchParams(new URL(res.location!).hash.slice(1)).has("wkjasdka_language_return"), false, bad);
        }
        assert.equal(normalizeLanguageSyncReturn(["/community.html"]), "/");
        assert.equal(normalizeLanguageSyncReturn(undefined), "/");
    });
});

test("sessions: getSessionUserAgent prefers the full User-Agent preserved by the Worker entry", () => {
    const full = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/159.0.8154.57 Mobile/15E148 Safari/604.1";
    const headers: Record<string, string> = {
        "User-Agent": full.slice(0, full.indexOf(", like")),
        [PRESERVED_USER_AGENT_HEADER]: encodeURIComponent(full)
    };
    const req = { get: (name: string) => headers[Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase()) ?? ""] ?? "" };
    assert.equal(getSessionUserAgent(req as never), full);
    headers[PRESERVED_USER_AGENT_HEADER] = "%E0%A4%A";
    assert.equal(getSessionUserAgent(req as never), full.slice(0, full.indexOf(", like")));
    assert.equal(getSessionUserAgent({ get: () => "" } as never), null);
    assert.equal(getSessionUserAgent({ get: () => "x".repeat(600) } as never)!.length, 512);
});

test("language sync: exchange is origin-checked, PKCE-bound, single-use and session-bound", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com");
        const start = async () => {
            const pk = pkce();
            const state = randomBytes(32).toString("base64url");
            const auth = await call(ctx, "GET", authorizePath(state, pk.challenge), { cookie: alice.cookie, origin: null });
            assert.equal(auth.status, 302);
            const { code } = fragment(auth.location!);
            const cookie = `wkjasdka_language_sync_state=${state}; wkjasdka_language_sync_verifier=${pk.verifier}`;
            return { code, state, pk, cookie };
        };
        const exchange = (run: Awaited<ReturnType<typeof start>>, origin: string | null = COMMUNITY_ORIGIN) =>
            call(ctx, "POST", "/api/wkjasdka-language-sync/exchange", { cookie: run.cookie, origin, body: { code: run.code, state: run.state } });

        const first = await start();
        const forbidden = await exchange(first, "https://evil.example");
        assert.equal(forbidden.status, 403);
        assert.equal(forbidden.json!.message, "Request origin is not allowed.");

        const noCookies = await call(ctx, "POST", "/api/wkjasdka-language-sync/exchange", { origin: COMMUNITY_ORIGIN, body: { code: first.code, state: first.state } });
        assert.equal(noCookies.status, 400);
        const mismatchedState = await exchange({ ...first, state: randomBytes(32).toString("base64url") });
        assert.equal(mismatchedState.status, 400);

        const wrongVerifier = await exchange({ ...first, cookie: `wkjasdka_language_sync_state=${first.state}; wkjasdka_language_sync_verifier=${pkce().verifier}` });
        assert.equal(wrongVerifier.status, 401);
        assert.equal(wrongVerifier.json!.message, "The language authorization has expired. Please try again.");

        // A failed PKCE attempt does not burn the code.
        const ok = await exchange(first);
        assert.equal(ok.status, 201, JSON.stringify(ok.json));
        assert.deepEqual(ok.json!.success, true);
        const token = cookieValue(ok, "wkjasdka_language_sync")!;
        assert.match(token, /^[a-f0-9]{64}$/);
        const setCookie = ok.cookies.find(c => c.startsWith("wkjasdka_language_sync="))!;
        assert.match(setCookie, /HttpOnly/);
        assert.match(setCookie, /Secure/);
        assert.match(setCookie, /Path=\//);
        const cleared = ok.cookies.filter(c => c.startsWith("wkjasdka_language_sync_state=")).join("\n");
        assert.match(cleared, /Expires=Thu, 01 Jan 1970/);
        assert.equal(ok.headers.get("cache-control"), "no-store");
        assert.equal(ok.headers.get("referrer-policy"), "no-referrer");

        // Render language-sync.js 185: a sequential replay re-runs the SELECT
        // after FOR UPDATE, sees consumed_at, and answers "expired". The
        // "already been used" branch only fires for a lost D1 write race.
        const replay = await exchange(first);
        assert.equal(replay.status, 401);
        assert.equal(replay.json!.message, "The language authorization has expired. Please try again.");
        assert.equal(ctx.d1._raw.prepare("SELECT COUNT(*) AS c FROM account_language_sync_sessions").get()!.c, 1);

        // Preferences via the access token.
        const cookie = `wkjasdka_language_sync=${token}`;
        const prefs = await call(ctx, "GET", "/api/wkjasdka-language-sync/preferences", { cookie, origin: null });
        assert.deepEqual(prefs.json, { success: true, connected: true, signedIn: true, primaryLocale: "en", appearancePreference: "system" });
        const withAvatar = await call(ctx, "GET", "/api/wkjasdka-language-sync/preferences?includeAvatar=1", { cookie, origin: null });
        assert.equal(withAvatar.json!.connected, true);
        assert.equal(withAvatar.json!.avatarInitial, "A");
        assert.equal(withAvatar.json!.avatarUrl, null);
        assert.equal(withAvatar.json!.hasSponsorBadge, false);
        ctx.d1._raw.prepare("INSERT INTO community_sponsor_badges (account_id, awarded_at, award_source) VALUES (?, ?, 'self_reported')")
            .run(alice.accountId, new Date(ctx.clock.t).toISOString());
        const withSponsorBadge = await call(ctx, "GET", "/api/wkjasdka-language-sync/preferences?includeAvatar=1", { cookie, origin: null });
        assert.equal(withSponsorBadge.json!.hasSponsorBadge, true);

        // A language picked on liuyanlin becomes the account language.
        const primaryPath = "/api/wkjasdka-language-sync/primary";
        assert.equal((await call(ctx, "PUT", primaryPath, { cookie, origin: "https://evil.example", body: { locale: "zh-CN" } })).status, 403);
        assert.equal((await call(ctx, "PUT", primaryPath, { origin: COMMUNITY_ORIGIN, body: { locale: "zh-CN" } })).status, 401);
        assert.equal((await call(ctx, "PUT", primaryPath, { cookie, origin: COMMUNITY_ORIGIN, body: { locale: "xx" } })).status, 400);
        const saved = await call(ctx, "PUT", primaryPath, { cookie, origin: COMMUNITY_ORIGIN, body: { locale: "zh-CN" } });
        assert.equal(saved.status, 200, JSON.stringify(saved.json));
        assert.deepEqual(saved.json, { success: true, primaryLocale: "zh-CN", additionalLocales: ["en"] });
        const changed = await call(ctx, "PUT", primaryPath, { cookie, origin: "https://wkjasdka.net", body: { locale: "fr" } });
        assert.deepEqual(changed.json, { success: true, primaryLocale: "fr", additionalLocales: ["zh-CN", "en"] });
        assert.deepEqual((await call(ctx, "GET", "/api/wkjasdka-language-sync/preferences", { cookie, origin: null })).json!.primaryLocale, "fr");
        assert.equal((await call(ctx, "PUT", primaryPath, { cookie: `wkjasdka_language_sync=${"b".repeat(64)}`, origin: COMMUNITY_ORIGIN, body: { locale: "de" } })).status, 401);

        // Disconnect revokes the access token.
        assert.equal((await call(ctx, "DELETE", "/api/wkjasdka-language-sync", { cookie, origin: "https://evil.example" })).status, 403);
        const off = await call(ctx, "DELETE", "/api/wkjasdka-language-sync", { cookie, origin: COMMUNITY_ORIGIN });
        assert.deepEqual(off.json, { success: true, connected: false });
        const after = await call(ctx, "GET", "/api/wkjasdka-language-sync/preferences", { cookie, origin: null });
        assert.equal(after.json!.connected, false);
        assert.equal(after.json!.primaryLocale, null);

        // The source login session must still be live at exchange time.
        const second = await start();
        ctx.d1._raw.prepare("UPDATE login_sessions SET revoked_at = ?").run(new Date(ctx.clock.t).toISOString());
        const revoked = await exchange(second);
        assert.equal(revoked.status, 401);
        assert.equal(revoked.json!.message, "The language authorization has expired. Please try again.");
        assert.equal(ctx.d1._raw.prepare("SELECT COUNT(*) AS c FROM account_language_sync_sessions").get()!.c, 1);
    });
});

test("language sync: codes expire and unauthenticated preference reads stay anonymous", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com");
        const pk = pkce();
        const state = randomBytes(32).toString("base64url");
        const auth = await call(ctx, "GET", authorizePath(state, pk.challenge), { cookie: alice.cookie, origin: null });
        const { code } = fragment(auth.location!);
        ctx.clock.t += 2 * 60 * 1000 + 1;
        const late = await call(ctx, "POST", "/api/wkjasdka-language-sync/exchange", {
            cookie: `wkjasdka_language_sync_state=${state}; wkjasdka_language_sync_verifier=${pk.verifier}`,
            origin: COMMUNITY_ORIGIN,
            body: { code, state }
        });
        assert.equal(late.status, 401);

        const anon = await call(ctx, "GET", "/api/wkjasdka-language-sync/preferences", { origin: null });
        assert.deepEqual(anon.json, { success: true, connected: false, signedIn: false, primaryLocale: null });
        const anonAvatar = await call(ctx, "GET", "/api/wkjasdka-language-sync/preferences?includeAvatar=1", { origin: null });
        assert.deepEqual(anonAvatar.json, { success: true, connected: false, signedIn: false, primaryLocale: null, avatarUrl: null });
        // The cross-site hint cookie only tells the frontend to start the sync.
        const hinted = await call(ctx, "GET", "/api/wkjasdka-language-sync/preferences", { cookie: "specialgo_signed_in=1", origin: null });
        assert.equal(hinted.json!.signedIn, true);
        assert.equal(hinted.json!.connected, false);
        assert.equal(hinted.json!.primaryLocale, null, "a hint never reveals account data");
        const junk = await call(ctx, "GET", "/api/wkjasdka-language-sync/preferences", { cookie: `wkjasdka_language_sync=${"a".repeat(64)}`, origin: null });
        assert.equal(junk.json!.connected, false);
    });
});

test("CORS: sponsor origin can read only the credentialed avatar preferences endpoint", async () => {
    await withServer(async ctx => {
        const sponsor = "https://sponsor.wkjasdka.net";
        const preferences = await call(ctx, "GET", "/api/wkjasdka-language-sync/preferences?includeAvatar=1", { origin: sponsor });
        assert.equal(preferences.status, 200);
        assert.equal(preferences.headers.get("access-control-allow-origin"), sponsor);
        assert.equal(preferences.headers.get("access-control-allow-credentials"), "true");
        assert.match(preferences.headers.get("vary") || "", /Origin/i);

        const languagePreferences = await call(ctx, "GET", "/api/wkjasdka-language-sync/preferences", { origin: sponsor });
        assert.equal(languagePreferences.headers.get("access-control-allow-origin"), null);

        const otherApi = await call(ctx, "GET", "/api/health", { origin: sponsor });
        assert.equal(otherApi.headers.get("access-control-allow-origin"), null);

        const community = await call(ctx, "GET", "/api/wkjasdka-language-sync/preferences?includeAvatar=1", { origin: COMMUNITY_ORIGIN });
        assert.equal(community.headers.get("access-control-allow-origin"), COMMUNITY_ORIGIN);
    });
});
