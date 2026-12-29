import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { call, createAccount, registerCommunity, withServer } from "./community-helpers.ts";
import { COMMUNITY_ORIGIN } from "./community-helpers.ts";

const SPONSOR_ORIGIN = "https://sponsor.wkjasdka.net";
const CLAIM_PATH = "/api/sponsor-badges/claim";
const AUTHORIZE_PATH = "/api/sponsor-badges/authorize";
const SESSION_CHECK_PATH = "/api/sponsor-badges/session-check";
const newState = () => randomBytes(32).toString("base64url");
const parseReturn = (location: string | null): URLSearchParams => {
    assert.ok(location);
    const url = new URL(location);
    assert.equal(url.origin, SPONSOR_ORIGIN);
    assert.equal(url.pathname, "/");
    assert.deepEqual([...url.searchParams.keys()], ["sponsor_return_version"], "only the cache-busting version may be in the request URL");
    assert.equal(url.searchParams.get("sponsor_return_version"), "20261229-sponsor-owned-state-v1");
    return new URLSearchParams(url.hash.slice(1));
};

async function authorize(ctx: Parameters<Parameters<typeof withServer>[0]>[0], cookie: string, state = newState()) {
    const result = await call(ctx, "GET", `${AUTHORIZE_PATH}?state=${encodeURIComponent(state)}`, { cookie, origin: null });
    assert.equal(result.status, 302, JSON.stringify(result.json));
    const params = parseReturn(result.location);
    assert.equal(params.get("state"), state);
    const ticket = params.get("sponsor_badge_ticket");
    assert.match(ticket || "", /^[a-f0-9]{64}$/i);
    return { ticket: ticket!, state, result };
}

async function claim(ctx: Parameters<Parameters<typeof withServer>[0]>[0], ticket: string, state: string, origin: string | null = SPONSOR_ORIGIN) {
    return call(ctx, "POST", CLAIM_PATH, { origin, body: { ticket, state } });
}

test("sponsor badge uses a live account-session authorization round trip and issues a one-time ticket", async () => {
    await withServer(async ctx => {
        const account = await createAccount(ctx, "sponsor@example.com", "Sponsor", "Tester");
        const state = newState();

        const anonymousCheck = await call(ctx, "GET", `${SESSION_CHECK_PATH}?state=${state}`, { origin: null });
        assert.equal(anonymousCheck.status, 302);
        const anonymousCheckParams = parseReturn(anonymousCheck.location);
        assert.equal(anonymousCheckParams.get("sponsor_session"), "0");
        assert.equal(anonymousCheckParams.get("sponsor_badge_owned"), "0");
        assert.equal(anonymousCheckParams.get("state"), state);

        const signedInCheck = await call(ctx, "GET", `${SESSION_CHECK_PATH}?state=${state}`, { cookie: account.cookie, origin: null });
        assert.equal(signedInCheck.status, 302);
        assert.equal(parseReturn(signedInCheck.location).get("sponsor_session"), "1");
        assert.equal(parseReturn(signedInCheck.location).get("sponsor_badge_owned"), "0");

        const badState = await call(ctx, "GET", `${AUTHORIZE_PATH}?state=invalid`, { cookie: account.cookie, origin: null });
        assert.equal(badState.status, 400);
        const duplicateState = await call(ctx, "GET", `${AUTHORIZE_PATH}?state=${state}&state=${state}`, { cookie: account.cookie, origin: null });
        assert.equal(duplicateState.status, 400);

        const anonymousAuth = await call(ctx, "GET", `${AUTHORIZE_PATH}?state=${state}`, { origin: null });
        assert.equal(anonymousAuth.status, 302);
        const anonymousParams = parseReturn(anonymousAuth.location);
        assert.equal(anonymousParams.get("sponsor_badge_auth"), "required");
        assert.equal(anonymousParams.get("sponsor_badge_ticket"), null);

        const authorization = await authorize(ctx, account.cookie, state);
        const storedTicket = ctx.d1._raw.prepare("SELECT ticket_hash, account_id, source_session_hash, state_hash, expires_at FROM community_sponsor_claim_tickets").get() as {
            ticket_hash: string; account_id: string; source_session_hash: string; state_hash: string; expires_at: string;
        };
        assert.equal(storedTicket.account_id, account.accountId);
        assert.equal(storedTicket.ticket_hash, createHash("sha256").update(authorization.ticket).digest("hex"));
        assert.equal(storedTicket.source_session_hash, createHash("sha256").update(account.cookie.split("=")[1]).digest("hex"));
        assert.equal(storedTicket.state_hash, createHash("sha256").update(state).digest("hex"));
        assert.notEqual(storedTicket.ticket_hash, authorization.ticket, "only the digest may be stored");

        const preflight = await fetch(`${ctx.base}${CLAIM_PATH}`, {
            method: "OPTIONS",
            headers: {
                Origin: SPONSOR_ORIGIN,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type"
            }
        });
        assert.equal(preflight.status, 204);
        assert.equal(preflight.headers.get("access-control-allow-origin"), SPONSOR_ORIGIN);
        assert.equal(preflight.headers.get("access-control-allow-credentials"), null);
        assert.match(preflight.headers.get("access-control-allow-methods") || "", /POST/);
        assert.match(preflight.headers.get("access-control-allow-headers") || "", /content-type/i);

        const hostileOrigin = await claim(ctx, authorization.ticket, state, "https://evil.example");
        assert.equal(hostileOrigin.status, 403);
        const missingOrigin = await claim(ctx, authorization.ticket, state, null);
        assert.equal(missingOrigin.status, 403);
        const wrongState = await claim(ctx, authorization.ticket, newState());
        assert.equal(wrongState.status, 401);
        assert.equal(ctx.d1._raw.prepare("SELECT consumed_at FROM community_sponsor_claim_tickets WHERE ticket_hash = ?").get(storedTicket.ticket_hash)!.consumed_at, null);

        // This credential-less request represents the sponsor site: account
        // identity comes only from the short-lived ticket, never from cookies.
        const first = await claim(ctx, authorization.ticket, state);
        assert.equal(first.status, 200, JSON.stringify(first.json));
        assert.equal(first.json!.success, true);
        assert.equal(first.json!.badge, "sponsor");
        assert.equal(first.json!.awarded, true);
        assert.equal(first.json!.alreadyAwarded, false);
        assert.equal(ctx.d1._raw.prepare("SELECT award_source FROM community_sponsor_badges WHERE account_id = ?").get(account.accountId)!.award_source, "self_reported");
        const ownedCheck = await call(ctx, "GET", `${SESSION_CHECK_PATH}?state=${newState()}`, { cookie: account.cookie, origin: null });
        assert.equal(ownedCheck.status, 302);
        assert.equal(parseReturn(ownedCheck.location).get("sponsor_badge_owned"), "1");

        const replay = await claim(ctx, authorization.ticket, state);
        assert.equal(replay.status, 401);
        assert.equal(ctx.d1._raw.prepare("SELECT COUNT(*) AS count FROM community_sponsor_badges WHERE account_id = ?").get(account.accountId)!.count, 1);

        const secondTicket = await authorize(ctx, account.cookie);
        const secondAward = await claim(ctx, secondTicket.ticket, secondTicket.state);
        assert.equal(secondAward.status, 200, JSON.stringify(secondAward.json));
        assert.equal(secondAward.json!.awarded, false);
        assert.equal(secondAward.json!.alreadyAwarded, true);
        assert.equal(ctx.d1._raw.prepare("SELECT COUNT(*) AS count FROM community_sponsor_badges WHERE account_id = ?").get(account.accountId)!.count, 1);

        const communityCookie = await registerCommunity(ctx, account);
        const profile = await call(ctx, "GET", `/api/community/posts/profile/${encodeURIComponent(account.username)}`, { cookie: communityCookie, origin: null });
        assert.equal(profile.status, 200, JSON.stringify(profile.json));
        assert.equal(profile.json!.hasSponsorBadge, true);

        const created = await call(ctx, "POST", "/api/community/posts", {
            cookie: communityCookie,
            origin: COMMUNITY_ORIGIN,
            body: { content: "Sponsor badge feed test" }
        });
        assert.equal(created.status, 201, JSON.stringify(created.json));
        assert.equal((created.json!.post as Record<string, unknown>).hasSponsorBadge, true);

        const comments = await call(ctx, "POST", `/api/community/posts/${(created.json!.post as Record<string, unknown>).id}/comments`, {
            cookie: communityCookie,
            origin: COMMUNITY_ORIGIN,
            body: { content: "Sponsor badge comment test" }
        });
        assert.equal(comments.status, 201, JSON.stringify(comments.json));
        assert.equal((comments.json!.comment as Record<string, unknown>).hasSponsorBadge, true);
    });
});

test("sponsor badge tickets expire and stop working when their source session is revoked", async () => {
    await withServer(async ctx => {
        const account = await createAccount(ctx, "sponsor-expiry@example.com", "Sponsor", "Expiry");
        const expiredTicket = await authorize(ctx, account.cookie);
        ctx.clock.t += 2 * 60 * 1000 + 1;
        const expired = await claim(ctx, expiredTicket.ticket, expiredTicket.state);
        assert.equal(expired.status, 401);

        const liveTicket = await authorize(ctx, account.cookie);
        const token = account.cookie.split("=")[1];
        const tokenHash = createHash("sha256").update(token).digest("hex");
        ctx.d1._raw.prepare("UPDATE login_sessions SET revoked_at = ? WHERE token_hash = ?").run(new Date(ctx.clock.t).toISOString(), tokenHash);
        const revoked = await claim(ctx, liveTicket.ticket, liveTicket.state);
        assert.equal(revoked.status, 401);
        assert.equal(ctx.d1._raw.prepare("SELECT COUNT(*) AS count FROM community_sponsor_badges WHERE account_id = ?").get(account.accountId)!.count, 0);
    });
});

test("concurrent sponsor badge claims consume the same authorization ticket exactly once", async () => {
    await withServer(async ctx => {
        const account = await createAccount(ctx, "sponsor-race@example.com", "Sponsor", "Race");
        const authorization = await authorize(ctx, account.cookie);

        const claims = await Promise.all([
            claim(ctx, authorization.ticket, authorization.state),
            claim(ctx, authorization.ticket, authorization.state)
        ]);
        assert.deepEqual(claims.map(result => result.status).sort((a, b) => a - b), [200, 401]);
        assert.equal(claims.find(result => result.status === 200)!.json!.awarded, true);
        assert.equal(ctx.d1._raw.prepare("SELECT COUNT(*) AS count FROM community_sponsor_badges WHERE account_id = ?").get(account.accountId)!.count, 1);
    });
});
