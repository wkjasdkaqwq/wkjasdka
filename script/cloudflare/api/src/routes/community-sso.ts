// Community SSO and Community account routes (migration item 3), ported from
// script/render/server.js:
//   GET  /api/sso/community/authorize         (1673-1732)  PKCE authorize, 302
//   GET  /api/sso/community/callback          (1819)       code exchange
//   GET  /api/sso/community/connect-callback  (1823)       connect.specialgo.net
//   GET  /api/community/session               (5996)
//   POST /api/community/register              (6005)       explicit confirmation
//
// D1 port notes:
//   * Render consumed codes and created Community sessions inside one
//     SELECT ... FOR UPDATE transaction. Here the pre-read only checks validity
//     for the 401/400 mapping; the single-use guarantee is the consume UPDATE
//     plus guard() in one batch (the same pattern validated for handoff
//     exchange in item 2).
//   * Community sessions carry account_id, so a rename never orphans them.
//   * Handle allocation is retried on UNIQUE(community_username) conflicts
//     (see lib/community-profile-sync.ts).
import crypto from "node:crypto";
import type { Express, Request, Response } from "express";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { changesOf, guard, runBatch, type BatchItem } from "../db/db.ts";
import { communityAccountLinks, communitySessions, communitySsoCodes, loginSessions, loginUsers } from "../db/schema.ts";
import { SESSION_COOKIE_NAME, hashSessionToken } from "../lib/account-security.ts";
import { LANGUAGE_SYNC_ACCESS_COOKIE } from "./language-sync.ts";
import {
    AUTHORIZATION_CODE_PATTERN,
    COMMUNITY_SESSION_COOKIE,
    COMMUNITY_CONNECT_SSO_CALLBACK_URL,
    COMMUNITY_CONNECT_SSO_CLIENT_ID,
    COMMUNITY_ORIGIN,
    COMMUNITY_SSO_CALLBACK_URL,
    COMMUNITY_SSO_CLIENT_ID,
    COMMUNITY_SSO_CODE_TTL_MS,
    COMMUNITY_URL,
    CONNECT_URL,
    LOGIN_PAGE_URL,
    COMMUNITY_SSO_STATE_COOKIE,
    COMMUNITY_SSO_VERIFIER_COOKIE,
    STATE_OR_VERIFIER_PATTERN,
    clearCommunityCookies,
    createCommunitySessionGuard,
    getRequestCookie,
    s256Challenge,
    safeStringEqual,
    setCommunitySessionCookie,
    validSourceSessionSql,
    type CommunityClientId
} from "../lib/community-sso.ts";
import {
    HandleAllocationExhausted,
    isCommunityHandleConflict,
    normalizeCommunityConnectionFields,
    planCommunityProfileImport
} from "../lib/community-profile-sync.ts";
import { clearSessionCookie, getSessionCookieToken, iso } from "../lib/security.ts";
import type { AppDeps } from "../types.ts";

function errorMessage(error: unknown): string | undefined {
    let current: unknown = error;
    for (let depth = 0; current && depth < 5; depth++) {
        const message = (current as { message?: unknown }).message;
        if (typeof message === "string" && message) return message;
        current = (current as { cause?: unknown }).cause;
    }
    return undefined;
}

function queryString(value: unknown): string {
    return typeof value === "string" ? value : "";
}

const LANGUAGE_SYNC_START_URL = `${COMMUNITY_ORIGIN}/language/sync/start`;
const MAIN_COMMUNITY_HOSTS = new Set(["liuyanlin.wkjasdka.net", "wkjasdka.net"]);

function escapeHtml(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Post-SSO landing target. A browser that already holds the liuyanlin language
// access cookie goes straight to Community. Otherwise (first Community sign-in,
// account language never synced here, or Safari/Chrome iOS blocking the
// third-party "signed in" hint) the browser is sent through the liuyanlin
// language-sync SSO, which is a chain of first-party hops and therefore works
// without third-party cookies; it ends on ?return=/community.html.
function ssoLandingUrl(req: Request, returnUrl: string): string {
    if (returnUrl !== COMMUNITY_URL) return returnUrl;
    const host = (req.get("host") || "").toLowerCase().replace(/:\d+$/, "");
    if (!MAIN_COMMUNITY_HOSTS.has(host)) return returnUrl;
    const accessToken = getRequestCookie(req, LANGUAGE_SYNC_ACCESS_COOKIE);
    if (AUTHORIZATION_CODE_PATTERN.test(accessToken)) return returnUrl;
    return `${LANGUAGE_SYNC_START_URL}?return=${encodeURIComponent("/community.html")}`;
}

// Browsers must end up on `target` even when they mishandle a 303 from an
// in-app webview (production: an iPhone in-app browser stayed on the callback
// URL after a successful 303 and the user's reload then hit the replay guard).
// The page navigates itself (JS first, meta refresh and a link as fallbacks).
function sendLandingPage(res: Response, target: string, expired: boolean): Response {
    const attr = escapeHtml(target);
    const jsTarget = JSON.stringify(target).replace(/</g, "\\u003c");
    const message = expired
        ? "This Community sign-in link has expired. Starting a new sign-in&hellip;"
        : "Signing you in to Community&hellip;";
    res.status(200);
    res.set("Cache-Control", "no-store");
    res.set("Pragma", "no-cache");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Robots-Tag", "noindex, nofollow");
    res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'");
    res.type("html").send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="robots" content="noindex, nofollow">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Community</title>
<meta http-equiv="refresh" content="0;url=${attr}">
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font-family:system-ui,-apple-system,sans-serif;color:#222;background:#fff}main{text-align:center;padding:24px}a{color:#1a5fb4}</style>
</head><body><main><p>${message}</p><p><a href="${attr}" data-landing-url="${attr}">Continue</a></p></main>
<script>location.replace(${jsTarget});</script></body></html>`);
    return res;
}

function loginRedirect(res: Response, clientId: string): void {
    const loginUrl = new URL(LOGIN_PAGE_URL);
    loginUrl.searchParams.set("next", clientId === COMMUNITY_CONNECT_SSO_CLIENT_ID ? "wkjasdka-community-connect" : "wkjasdka-community");
    clearSessionCookie(res, SESSION_COOKIE_NAME);
    res.redirect(302, loginUrl.toString());
}

export function registerCommunitySsoRoutes(app: Express, deps: AppDeps): void {
    const { db, ensureSchema, logger, now } = deps;
    const { requireCommunitySession } = createCommunitySessionGuard({ db, ensureSchema, logger, now });

    app.get("/api/sso/community/authorize", async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        res.set("Referrer-Policy", "no-referrer");
        const clientId = queryString(req.query.client_id);
        const redirectUri = queryString(req.query.redirect_uri);
        const state = queryString(req.query.state);
        const codeChallenge = queryString(req.query.code_challenge);
        const codeChallengeMethod = queryString(req.query.code_challenge_method);
        const expectedCallbackUrl = clientId === COMMUNITY_SSO_CLIENT_ID ? COMMUNITY_SSO_CALLBACK_URL
            : (clientId === COMMUNITY_CONNECT_SSO_CLIENT_ID ? COMMUNITY_CONNECT_SSO_CALLBACK_URL : null);
        if (!expectedCallbackUrl || redirectUri !== expectedCallbackUrl
            || !STATE_OR_VERIFIER_PATTERN.test(state)
            || !STATE_OR_VERIFIER_PATTERN.test(codeChallenge)
            || codeChallengeMethod !== "S256") {
            return res.status(400).json({ success: false, message: "Invalid Community sign-in request." });
        }

        const sourceToken = getSessionCookieToken(req, SESSION_COOKIE_NAME);
        if (!sourceToken) return loginRedirect(res, clientId);

        try {
            await ensureSchema();
            const at = now();
            const sourceTokenHash = hashSessionToken(sourceToken);
            const source = await db
                .select({ tokenHash: loginSessions.tokenHash })
                .from(loginSessions)
                .innerJoin(loginUsers, eq(loginUsers.accountId, loginSessions.accountId))
                .where(and(
                    eq(loginSessions.tokenHash, sourceTokenHash),
                    gt(loginSessions.expiresAt, new Date(at)),
                    isNull(loginSessions.revokedAt),
                    eq(loginUsers.status, "active"),
                    eq(loginSessions.sessionEpoch, loginUsers.sessionEpoch),
                    eq(loginSessions.securityRevision, loginUsers.securityRevision)
                ))
                .limit(1)
                .get();
            if (!source) return loginRedirect(res, clientId);

            const authorizationCode = crypto.randomBytes(32).toString("hex");
            const codeHash = hashSessionToken(authorizationCode);
            const expiresAtIso = iso(at + COMMUNITY_SSO_CODE_TTL_MS);
            await runBatch(db, [
                db.delete(communitySsoCodes).where(sql`${communitySsoCodes.expiresAt} <= ${new Date(at).toISOString()} OR ${communitySsoCodes.consumedAt} IS NOT NULL`),
                db.insert(communitySsoCodes).values({
                    codeHash,
                    stateHash: hashSessionToken(state),
                    codeChallenge,
                    clientId: clientId as CommunityClientId,
                    redirectUri,
                    sourceSessionHash: source.tokenHash,
                    expiresAt: new Date(expiresAtIso)
                }),
                guard(db, 1,
                    sql`EXISTS (SELECT 1 FROM ${communitySsoCodes} WHERE ${communitySsoCodes.codeHash} = ${codeHash} AND ${communitySsoCodes.sourceSessionHash} = ${source.tokenHash})`,
                    validSourceSessionSql(source.tokenHash, at))
            ]);
            const callback = new URL(redirectUri);
            callback.searchParams.set("code", authorizationCode);
            callback.searchParams.set("state", state);
            return res.redirect(302, callback.toString());
        } catch (error) {
            logger.error?.("Community SSO authorization failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Community sign-in is temporarily unavailable." });
        }
    });

    // A replayed or stale callback link is not an error for the visitor: if
    // this browser already holds a live Community session, continue there;
    // otherwise Community starts a fresh (usually silent) sign-in.
    async function hasLiveCommunitySession(req: Request, at: number): Promise<boolean> {
        const token = getRequestCookie(req, COMMUNITY_SESSION_COOKIE);
        if (!AUTHORIZATION_CODE_PATTERN.test(token)) return false;
        const row = await db.select({ tokenHash: communitySessions.tokenHash })
            .from(communitySessions).innerJoin(loginUsers, eq(loginUsers.accountId, communitySessions.accountId))
            .where(and(
                eq(communitySessions.tokenHash, hashSessionToken(token)),
                gt(communitySessions.expiresAt, new Date(at)),
                validSourceSessionSql(communitySessions.sourceSessionHash, at)
            ))
            .limit(1)
            .get();
        return Boolean(row);
    }

    async function completeCommunitySsoCallback(req: Request, res: Response, clientId: CommunityClientId, callbackUrl: string, returnUrl: string) {
        res.set("Cache-Control", "no-store");
        res.set("Pragma", "no-cache");
        res.set("Referrer-Policy", "no-referrer");
        const reject = async (status = 401) => {
            clearCommunityCookies(res);
            let live = false;
            try {
                await ensureSchema();
                live = await hasLiveCommunitySession(req, now());
            } catch (error) {
                logger.warn?.("Community SSO replay check failed:", errorMessage(error));
            }
            return sendLandingPage(res, ssoLandingUrl(req, returnUrl), !live);
        };
        const code = queryString(req.query.code);
        const state = queryString(req.query.state);
        const stateCookie = getRequestCookie(req, COMMUNITY_SSO_STATE_COOKIE);
        const verifier = getRequestCookie(req, COMMUNITY_SSO_VERIFIER_COOKIE);
        if (!AUTHORIZATION_CODE_PATTERN.test(code) || !STATE_OR_VERIFIER_PATTERN.test(state)
            || !STATE_OR_VERIFIER_PATTERN.test(verifier) || !safeStringEqual(state, stateCookie)) {
            return reject(400);
        }

        try {
            await ensureSchema();
            const at = now();
            const codeHash = hashSessionToken(code);
            const authorization = await db
                .select({
                    codeChallenge: communitySsoCodes.codeChallenge,
                    sourceSessionHash: communitySsoCodes.sourceSessionHash,
                    sourceExpiresAt: loginSessions.expiresAt
                })
                .from(communitySsoCodes)
                .innerJoin(loginSessions, eq(loginSessions.tokenHash, communitySsoCodes.sourceSessionHash))
                .where(and(
                    eq(communitySsoCodes.codeHash, codeHash),
                    eq(communitySsoCodes.stateHash, hashSessionToken(state)),
                    eq(communitySsoCodes.clientId, clientId),
                    eq(communitySsoCodes.redirectUri, callbackUrl),
                    gt(communitySsoCodes.expiresAt, new Date(at)),
                    isNull(communitySsoCodes.consumedAt),
                    validSourceSessionSql(communitySsoCodes.sourceSessionHash, at)
                ))
                .limit(1)
                .get();
            if (!authorization || !safeStringEqual(authorization.codeChallenge, s256Challenge(verifier))) {
                return reject();
            }

            const communityToken = crypto.randomBytes(32).toString("hex");
            const communityTokenHash = hashSessionToken(communityToken);
            const communityExpiresAt = authorization.sourceExpiresAt;
            try {
                await runBatch(db, [
                    db.update(communitySsoCodes).set({ consumedAt: new Date(at) }).where(and(
                        eq(communitySsoCodes.codeHash, codeHash),
                        eq(communitySsoCodes.stateHash, hashSessionToken(state)),
                        eq(communitySsoCodes.clientId, clientId),
                        eq(communitySsoCodes.redirectUri, callbackUrl),
                        gt(communitySsoCodes.expiresAt, new Date(at)),
                        isNull(communitySsoCodes.consumedAt)
                    )),
                    db.insert(communitySessions).select(sql`SELECT ${communityTokenHash}, s.account_id, s.token_hash, ${iso(at)}, s.expires_at
                        FROM ${communitySsoCodes} c JOIN ${loginSessions} s ON s.token_hash = c.source_session_hash
                        WHERE c.code_hash = ${codeHash}`),
                    guard(db, 1,
                        sql`EXISTS (SELECT 1 FROM ${communitySessions} WHERE ${communitySessions.tokenHash} = ${communityTokenHash} AND ${communitySessions.sourceSessionHash} = ${authorization.sourceSessionHash})`,
                        validSourceSessionSql(authorization.sourceSessionHash, at))
                ]);
            } catch (error) {
                // Lost a race with a concurrent exchange (code already consumed) or
                // the source session changed: same 401 as a replayed link.
                logger.warn?.("Community SSO code exchange batch rejected:", errorMessage(error));
                return reject();
            }

            setCommunitySessionCookie(res, communityToken, communityExpiresAt, at);
            clearCommunityCookies(res);
            return sendLandingPage(res, ssoLandingUrl(req, returnUrl), false);
        } catch (error) {
            logger.error?.("Community SSO code exchange failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Community sign-in is temporarily unavailable." });
        }
    }

    app.get("/api/sso/community/callback", (req: Request, res: Response) =>
        completeCommunitySsoCallback(req, res, COMMUNITY_SSO_CLIENT_ID, COMMUNITY_SSO_CALLBACK_URL, COMMUNITY_URL)
    );

    app.get("/api/sso/community/connect-callback", (req: Request, res: Response) =>
        completeCommunitySsoCallback(req, res, COMMUNITY_CONNECT_SSO_CLIENT_ID, COMMUNITY_CONNECT_SSO_CALLBACK_URL, CONNECT_URL)
    );

    app.get("/api/community/session", requireCommunitySession, (req: Request, res: Response) => {
        const session = req.communitySession!;
        return res.status(200).json({
            success: true,
            username: session.username,
            communityRegistered: session.community_registered === true,
            expiresAt: new Date(session.expires_at).toISOString()
        });
    });

    app.post("/api/community/register", requireCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = req.communitySession!;
        const body = (req.body ?? {}) as Record<string, unknown>;
        if (body.confirm !== true) {
            return res.status(400).json({ success: false, message: "Confirm the SpecialGo account to register for Community." });
        }
        const selectedProfileFields = normalizeCommunityConnectionFields(body.selectedProfileFields);
        if (selectedProfileFields === null) {
            return res.status(400).json({ success: false, message: "The selected Community profile fields are invalid." });
        }

        const skip = new Set<string>();
        try {
            await ensureSchema();
            for (let attempt = 0; attempt < 20; attempt++) {
                const at = now();
                const nowIso = iso(at);
                const plan = await planCommunityProfileImport(db, session.account_id, selectedProfileFields, nowIso, skip);
                if (!plan) throw new Error("The SpecialGo account profile was not found during Community connection.");
                const sessionValid = validSourceSessionSql(session.source_session_hash, at);
                const items: BatchItem[] = [
                    db.insert(communityAccountLinks).values({ accountId: session.account_id, linkMethod: "explicit_confirmation" }).onConflictDoNothing({ target: communityAccountLinks.accountId }),
                    db.update(communityAccountLinks)
                        .set({ selectedProfileFields })
                        .where(and(eq(communityAccountLinks.accountId, session.account_id), isNull(communityAccountLinks.initialProfileSyncedAt))),
                    ...plan.statements,
                    // Keeps the first sync time on repeat registration, but always
                    // touches the linked row: guard() reads SQLite changes(), which is
                    // 0 for a repeat call if the update were filtered by IS NULL.
                    db.update(communityAccountLinks)
                        .set({ initialProfileSyncedAt: sql`COALESCE(${communityAccountLinks.initialProfileSyncedAt}, ${nowIso})` })
                        .where(eq(communityAccountLinks.accountId, session.account_id)),
                    guard(db, 1,
                        sql`EXISTS (SELECT 1 FROM ${communityAccountLinks} WHERE ${communityAccountLinks.accountId} = ${session.account_id} AND ${communityAccountLinks.initialProfileSyncedAt} IS NOT NULL)`,
                        plan.profileCheck,
                        sql`EXISTS (SELECT 1 FROM ${communitySessions} WHERE ${communitySessions.tokenHash} = ${session.token_hash})`,
                        sessionValid)
                ];
                try {
                    const results = await runBatch(db, items);
                    const newlyLinked = changesOf(results[0]) === 1;
                    return res.status(200).json({
                        success: true,
                        username: session.username,
                        communityRegistered: true,
                        importedFields: newlyLinked ? selectedProfileFields : []
                    });
                } catch (error) {
                    if (isCommunityHandleConflict(error)) { skip.add(plan.candidate); continue; }
                    throw error;
                }
            }
            throw new HandleAllocationExhausted();
        } catch (error) {
            logger.error?.("Community registration failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Community registration is temporarily unavailable. Please try again." });
        }
    });

}
