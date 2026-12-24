// Community SSO primitives ported from Render:
//   script/render/community-sso.js (constants, PKCE, cookies),
//   server.js setCommunitySessionCookie/clearCommunityCookies (548-572),
//   requireCommunitySession / requireRegisteredCommunitySession (585-640).
//
// Difference forced by Workers + D1 (migration item 3): a Community session is
// valid only while its SOURCE login session is valid under the item 2 rules
// (not expired, not revoked, account active, current session_epoch and
// security_revision). Render only compared source.expires_at, so "sign out
// other devices" and other security changes now also end Community sessions.
import crypto from "node:crypto";
import type { Request, Response, RequestHandler } from "express";
import { and, eq, gt, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { Db } from "../db/db.ts";
import { communityAccountLinks, communitySessions, loginSessions, loginUsers } from "../db/schema.ts";
import type { EnsureSchema } from "../db/schema-gate.ts";
import type { Logger } from "../types.ts";
import { hashSessionToken } from "./account-security.ts";

export const COMMUNITY_ORIGIN = "https://liuyanlin.wkjasdka.net";
export const COMMUNITY_URL = `${COMMUNITY_ORIGIN}/community.html`;
export const COMMUNITY_SSO_CALLBACK_URL = `${COMMUNITY_ORIGIN}/community/sso/callback`;
export const COMMUNITY_SSO_CLIENT_ID = "wkjasdka-community";
export const CONNECT_ORIGIN = "https://connect.specialgo.net";
export const CONNECT_URL = `${CONNECT_ORIGIN}/next=${encodeURIComponent(COMMUNITY_URL)}`;
export const COMMUNITY_CONNECT_SSO_CALLBACK_URL = `${CONNECT_ORIGIN}/community/sso/callback`;
export const COMMUNITY_CONNECT_SSO_CLIENT_ID = "wkjasdka-community-connect";
export const COMMUNITY_SSO_STATE_COOKIE = "wkjasdka_community_sso_state";
export const COMMUNITY_SSO_VERIFIER_COOKIE = "wkjasdka_community_sso_verifier";
export const COMMUNITY_SESSION_COOKIE = "wkjasdka_community_session";
export const COMMUNITY_SSO_CODE_TTL_MS = 60 * 1000;
export const COMMUNITY_SESSION_TTL_MS = 64 * 24 * 60 * 60 * 1000;
export const COMMUNITY_SSO_CALLBACK_PATH = "/community/sso/callback";
export const LOGIN_PAGE_URL = "https://specialgo.net/specialgo.html";

export type CommunityClientId = typeof COMMUNITY_SSO_CLIENT_ID | typeof COMMUNITY_CONNECT_SSO_CLIENT_ID;
export const STATE_OR_VERIFIER_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const AUTHORIZATION_CODE_PATTERN = /^[a-f0-9]{64}$/i;

export function s256Challenge(verifier: string): string {
    return crypto.createHash("sha256").update(verifier, "utf8").digest("base64url");
}

export function safeStringEqual(left: unknown, right: unknown): boolean {
    if (typeof left !== "string" || typeof right !== "string") return false;
    const leftBuffer = Buffer.from(left, "utf8");
    const rightBuffer = Buffer.from(right, "utf8");
    return leftBuffer.length > 0
        && leftBuffer.length === rightBuffer.length
        && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

export function getRequestCookie(req: Request, name: string): string {
    const header = req.get("Cookie") || "";
    for (const part of header.split(";")) {
        const separator = part.indexOf("=");
        if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
        return part.slice(separator + 1).trim();
    }
    return "";
}

export function setCommunitySessionCookie(res: Response, token: string, expiresAt: string | Date, now: number = Date.now()): void {
    const maxAge = Math.max(0, new Date(expiresAt).getTime() - now);
    res.cookie(COMMUNITY_SESSION_COOKIE, token, {
        path: "/",
        maxAge,
        httpOnly: true,
        secure: true,
        sameSite: "lax"
    });
}

export function clearCommunityCookies(res: Response): void {
    const commonOptions = { path: COMMUNITY_SSO_CALLBACK_PATH, httpOnly: true, secure: true, sameSite: "lax" as const };
    res.clearCookie(COMMUNITY_SSO_STATE_COOKIE, commonOptions);
    res.clearCookie(COMMUNITY_SSO_VERIFIER_COOKIE, commonOptions);
}

export function clearCommunitySessionCookie(res: Response): void {
    res.clearCookie(COMMUNITY_SESSION_COOKIE, {
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "lax"
    });
}

/**
 * SQL condition: login_sessions "s" (aliased) joined login_users "u" on
 * account_id is a valid source session for a token hash, at instant `now`.
 * Used both by requireCommunitySession and inside SSO write batches so a
 * session revoked between the read and the write cannot be used.
 */
// `nowMs` 只接受毫秒时间戳并以 ISO 字符串绑定：D1 不接受 Date 对象作为绑定参数。
export function validSourceSessionSql(sessionTokenHash: string | SQLWrapper, nowMs: number): SQL {
    const nowIso = new Date(nowMs).toISOString();
    return sql`EXISTS (SELECT 1 FROM ${loginSessions}
        JOIN ${loginUsers} ON ${loginUsers.accountId} = ${loginSessions.accountId}
        WHERE ${loginSessions.tokenHash} = ${sessionTokenHash} AND ${loginSessions.expiresAt} > ${nowIso}
        AND ${loginSessions.revokedAt} IS NULL AND ${loginUsers.status} = 'active'
        AND ${loginSessions.sessionEpoch} = ${loginUsers.sessionEpoch}
        AND ${loginSessions.securityRevision} = ${loginUsers.securityRevision})`;
}

export interface CommunitySession {
    account_id: string;
    username: string;
    username_key: string;
    token_hash: string;
    expires_at: Date;
    source_session_hash: string;
    community_registered: boolean;
}

declare global {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Express {
        interface Request {
            communitySession?: CommunitySession;
        }
    }
}

export interface CommunitySessionGuardOptions {
    db: Db;
    ensureSchema: EnsureSchema;
    logger?: Logger;
    now?: () => number;
}

export interface CommunitySessionGuard {
    requireCommunitySession: RequestHandler;
    requireRegisteredCommunitySession: RequestHandler;
}

export function createCommunitySessionGuard({ db, ensureSchema, logger = console, now = () => Date.now() }: CommunitySessionGuardOptions): CommunitySessionGuard {
    const requireCommunitySession: RequestHandler = async (req, res, next) => {
        res.set("Cache-Control", "no-store");
        const token = getRequestCookie(req, COMMUNITY_SESSION_COOKIE);
        const unsafeMethod = !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase());
        const requestOrigin = req.get("Origin");
        const allowedOrigin = requestOrigin === COMMUNITY_ORIGIN
            || (req.path === "/api/community/register" && requestOrigin === CONNECT_ORIGIN);
        if (unsafeMethod && !allowedOrigin) {
            res.status(403).json({ success: false, message: "Request origin is not allowed." });
            return;
        }
        if (!AUTHORIZATION_CODE_PATTERN.test(token)) {
            clearCommunitySessionCookie(res);
            res.status(401).json({ success: false, message: "Unauthenticated" });
            return;
        }
        try {
            await ensureSchema();
            const at = new Date(now());
            const row = await db
                .select({
                    accountId: communitySessions.accountId,
                    username: loginUsers.username,
                    usernameKey: loginUsers.usernameKey,
                    tokenHash: communitySessions.tokenHash,
                    expiresAt: communitySessions.expiresAt,
                    sourceSessionHash: communitySessions.sourceSessionHash,
                    communityRegistered: sql<number>`EXISTS (SELECT 1 FROM ${communityAccountLinks} WHERE ${communityAccountLinks.accountId} = ${communitySessions.accountId})`
                })
                .from(communitySessions)
                .innerJoin(loginUsers, eq(loginUsers.accountId, communitySessions.accountId))
                .where(and(
                    eq(communitySessions.tokenHash, hashSessionToken(token)),
                    gt(communitySessions.expiresAt, at),
                    validSourceSessionSql(communitySessions.sourceSessionHash, new Date(at).getTime())
                ))
                .limit(1)
                .get();
            if (!row) {
                clearCommunitySessionCookie(res);
                res.status(401).json({ success: false, message: "Unauthenticated" });
                return;
            }
            req.communitySession = {
                account_id: row.accountId,
                username: row.username,
                username_key: row.usernameKey,
                token_hash: row.tokenHash,
                expires_at: row.expiresAt,
                source_session_hash: row.sourceSessionHash,
                community_registered: Number(row.communityRegistered) === 1
            };
            next();
        } catch (error) {
            logger.error?.("Community session validation failed:", (error as Error).message);
            res.status(503).json({ success: false, message: "Community authentication is temporarily unavailable." });
        }
    };

    const requireRegisteredCommunitySession: RequestHandler = (req, res, next) => {
        requireCommunitySession(req, res, () => {
            if (!req.communitySession?.community_registered) {
                res.status(403).json({
                    success: false,
                    registrationRequired: true,
                    username: req.communitySession?.username,
                    message: "Complete your Community registration to continue."
                });
                return;
            }
            next();
        });
    };

    return { requireCommunitySession, requireRegisteredCommunitySession };
}
