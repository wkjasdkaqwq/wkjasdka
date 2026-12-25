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
