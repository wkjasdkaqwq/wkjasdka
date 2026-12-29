import type { Express, Request, Response } from "express";
import { and, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import { changesOf, guard, runBatch } from "../db/db.ts";
import {
    communitySponsorBadges,
    communitySponsorClaimTickets,
    loginSessions,
    loginUsers
} from "../db/schema.ts";
import { hashSessionToken, randomToken, safeHexEqual, SESSION_COOKIE_NAME } from "../lib/account-security.ts";
import { getRequestCookie } from "../lib/community-sso.ts";
import { iso } from "../lib/security.ts";
import type { AppDeps } from "../types.ts";

export const SPONSOR_BADGE_CLAIM_PATH = "/api/sponsor-badges/claim";
export const SPONSOR_BADGE_AUTHORIZE_PATH = "/api/sponsor-badges/authorize";
export const SPONSOR_BADGE_SESSION_CHECK_PATH = "/api/sponsor-badges/session-check";
const SPONSOR_ORIGIN = "https://sponsor.wkjasdka.net";
const SPONSOR_RETURN_URL = `${SPONSOR_ORIGIN}/?sponsor_return_version=20261229-sponsor-owned-state-v1`;
const STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/i;
const CLAIM_TICKET_TTL_MS = 2 * 60 * 1000;

function queryValue(req: Request, name: string): unknown {
    const value = req.query[name];
    return typeof value === "string" ? value : null;
}

function isState(value: unknown): value is string {
    return typeof value === "string" && STATE_PATTERN.test(value);
}

function cleanResponse(res: Response): void {
    res.set({
        "Cache-Control": "no-store",
        Pragma: "no-cache",
        "Referrer-Policy": "no-referrer"
    });
}

function sponsorReturn(params: Record<string, string>): string {
    const url = new URL(SPONSOR_RETURN_URL);
    url.hash = new URLSearchParams(params).toString();
    return url.toString();
}

export function registerSponsorBadgeRoutes(app: Express, deps: AppDeps): void {
    const { db, ensureSchema, logger, now } = deps;

    const loadLiveAccount = async (req: Request, at: number): Promise<{ accountId: string; sessionHash: string } | null> => {
        const sessionToken = getRequestCookie(req, SESSION_COOKIE_NAME);
        if (!sessionToken || !TOKEN_PATTERN.test(sessionToken)) return null;
        const sessionHash = hashSessionToken(sessionToken);
        const row = await db.select({ accountId: loginSessions.accountId })
            .from(loginSessions)
            .innerJoin(loginUsers, eq(loginUsers.accountId, loginSessions.accountId))
            .where(and(
                eq(loginSessions.tokenHash, sessionHash),
                gt(loginSessions.expiresAt, new Date(at)),
                isNull(loginSessions.revokedAt),
                eq(loginUsers.status, "active"),
                eq(loginSessions.sessionEpoch, loginUsers.sessionEpoch),
                eq(loginSessions.securityRevision, loginUsers.securityRevision)
            ))
            .limit(1)
            .get();
        return row ? { accountId: row.accountId, sessionHash } : null;
    };

    app.get(SPONSOR_BADGE_SESSION_CHECK_PATH, async (req: Request, res: Response) => {
        cleanResponse(res);
        const state = queryValue(req, "state");
        if (!isState(state)) return res.status(400).json({ success: false, message: "Invalid sponsor session check." });
        try {
            await ensureSchema();
            const account = await loadLiveAccount(req, now());
            const sponsorBadge = account ? await db.select({ accountId: communitySponsorBadges.accountId })
                .from(communitySponsorBadges)
                .where(eq(communitySponsorBadges.accountId, account.accountId))
                .limit(1)
                .get() : null;
            return res.redirect(302, sponsorReturn({
                sponsor_session: account ? "1" : "0",
                sponsor_badge_owned: sponsorBadge ? "1" : "0",
                state
            }));
        } catch (error) {
            logger.error?.("Sponsor session check failed:", (error as Error).message);
            return res.status(503).json({ success: false, message: "Account status is temporarily unavailable." });
        }
    });

    app.get(SPONSOR_BADGE_AUTHORIZE_PATH, async (req: Request, res: Response) => {
        cleanResponse(res);
        const state = queryValue(req, "state");
        if (!isState(state)) return res.status(400).json({ success: false, message: "Invalid sponsor authorization request." });
        try {
            await ensureSchema();
            const at = now();
            const account = await loadLiveAccount(req, at);
            if (!account) {
                return res.redirect(302, sponsorReturn({ sponsor_badge_auth: "required", state }));
            }

            const nowIso = iso(at);
            await db.delete(communitySponsorClaimTickets)
                .where(or(
                    lte(communitySponsorClaimTickets.expiresAt, new Date(nowIso)),
                    sql`${communitySponsorClaimTickets.consumedAt} IS NOT NULL`
                ))
                .run();
            const ticket = randomToken(32);
            await db.insert(communitySponsorClaimTickets).values({
                ticketHash: hashSessionToken(ticket),
                accountId: account.accountId,
                sourceSessionHash: account.sessionHash,
                stateHash: hashSessionToken(state),
                createdAt: new Date(nowIso),
                expiresAt: new Date(at + CLAIM_TICKET_TTL_MS)
            }).run();
            return res.redirect(302, sponsorReturn({ sponsor_badge_ticket: ticket, state }));
        } catch (error) {
            logger.error?.("Sponsor badge authorization failed:", (error as Error).message);
            return res.status(503).json({ success: false, message: "Sponsor authorization is temporarily unavailable." });
        }
    });

    app.post(SPONSOR_BADGE_CLAIM_PATH, async (req: Request, res: Response) => {
        cleanResponse(res);
        if (req.get("Origin") !== SPONSOR_ORIGIN) {
            return res.status(403).json({ success: false, message: "This sponsor action is not allowed from this origin." });
        }
        const body = (req.body ?? {}) as Record<string, unknown>;
        const ticket = typeof body.ticket === "string" ? body.ticket : "";
        const state = typeof body.state === "string" ? body.state : "";
        if (!TOKEN_PATTERN.test(ticket) || !isState(state)) {
            return res.status(400).json({ success: false, message: "The sponsor authorization has expired. Please try again." });
        }

        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const ticketHash = hashSessionToken(ticket);
            const stateHash = hashSessionToken(state);
            const authorization = await db.select({
                accountId: communitySponsorClaimTickets.accountId,
                sourceSessionHash: communitySponsorClaimTickets.sourceSessionHash,
                stateHash: communitySponsorClaimTickets.stateHash
            }).from(communitySponsorClaimTickets)
                .innerJoin(loginSessions, eq(loginSessions.tokenHash, communitySponsorClaimTickets.sourceSessionHash))
                .innerJoin(loginUsers, eq(loginUsers.accountId, loginSessions.accountId))
                .where(and(
                    eq(communitySponsorClaimTickets.ticketHash, ticketHash),
                    gt(communitySponsorClaimTickets.expiresAt, new Date(at)),
                    isNull(communitySponsorClaimTickets.consumedAt),
                    eq(loginSessions.accountId, communitySponsorClaimTickets.accountId),
                    gt(loginSessions.expiresAt, new Date(at)),
                    isNull(loginSessions.revokedAt),
                    eq(loginUsers.status, "active"),
                    eq(loginSessions.sessionEpoch, loginUsers.sessionEpoch),
                    eq(loginSessions.securityRevision, loginUsers.securityRevision)
                ))
                .limit(1)
                .get();
            if (!authorization || !safeHexEqual(authorization.stateHash, stateHash)) {
                return res.status(401).json({ success: false, message: "The sponsor authorization has expired or was already used. Please try again." });
            }

            let results: D1Result[];
            try {
                results = await runBatch(db, [
                    db.update(communitySponsorClaimTickets)
                        .set({ consumedAt: new Date(nowIso) })
                        .where(and(
                            eq(communitySponsorClaimTickets.ticketHash, ticketHash),
                            eq(communitySponsorClaimTickets.stateHash, stateHash),
                            gt(communitySponsorClaimTickets.expiresAt, new Date(at)),
                            isNull(communitySponsorClaimTickets.consumedAt),
                            sql`EXISTS (SELECT 1 FROM login_sessions s INNER JOIN login_users u ON u.account_id = s.account_id
                                WHERE s.token_hash = ${authorization.sourceSessionHash}
                                  AND s.account_id = ${authorization.accountId}
                                  AND s.expires_at > ${nowIso} AND s.revoked_at IS NULL AND u.status = 'active'
                                  AND u.session_epoch = s.session_epoch AND u.security_revision = s.security_revision)`
                        )),
                    guard(db, 1, sql`EXISTS (SELECT 1 FROM community_sponsor_claim_tickets WHERE ticket_hash = ${ticketHash} AND consumed_at = ${nowIso})`),
                    db.insert(communitySponsorBadges).select(sql`SELECT account_id, ${nowIso}, 'self_reported'
                        FROM community_sponsor_claim_tickets
                        WHERE ticket_hash = ${ticketHash} AND consumed_at = ${nowIso}`)
                        .onConflictDoNothing()
                ]);
            } catch (error) {
                const consumed = await db.select({ consumedAt: communitySponsorClaimTickets.consumedAt })
                    .from(communitySponsorClaimTickets)
                    .where(eq(communitySponsorClaimTickets.ticketHash, ticketHash))
                    .limit(1)
                    .get();
                if (consumed?.consumedAt) {
                    return res.status(401).json({ success: false, message: "The sponsor authorization has expired or was already used. Please try again." });
                }
                throw error;
            }
            const awarded = changesOf(results[2]) === 1;
            const stored = await db.select({ awardedAt: communitySponsorBadges.awardedAt })
                .from(communitySponsorBadges)
                .where(eq(communitySponsorBadges.accountId, authorization.accountId))
                .limit(1)
                .get();
            if (!stored) throw new Error("Sponsor badge insert did not persist");
            return res.status(200).json({
                success: true,
                badge: "sponsor",
                awarded,
                alreadyAwarded: !awarded,
                awardedAt: new Date(stored.awardedAt).toISOString()
            });
        } catch (error) {
            logger.error?.("Sponsor badge could not be issued:", (error as Error).message);
            return res.status(503).json({ success: false, message: "The sponsor badge could not be issued right now. Please try again." });
        }
    });
}
