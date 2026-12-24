// Session validation ported from server.js requireSession (489-546) and
// requireRecentSecurityVerification (574-583).
//
// Differences forced by Workers + D1 (documented for migration item 2):
//   * Render's recent security verifications lived in an in-memory Map keyed
//     by session token hash. The Worker stores security_verified_at on the
//     session row instead, so any isolate sees the same state.
//   * A session is only valid while it carries the account's current
//     session_epoch and security_revision. "Sign out other devices" and other
//     security changes bump session_epoch, which closes the race between a
//     concurrent login and a revocation (Render deleted rows only).
import type { RequestHandler } from "express";
import { and, eq, gt, isNull } from "drizzle-orm";
import { changesOf, type Db } from "../db/db.ts";
import { loginSessions, loginUsers } from "../db/schema.ts";
import type { EnsureSchema } from "../db/schema-gate.ts";
import type { Logger, LoginSession, NewSessionInsert, SessionAuth } from "../types.ts";
import {
    SESSION_TTL_MS,
    hashSessionToken,
    randomToken,
    setSessionCookie,
    getSessionUserAgent
} from "./account-security.ts";
import {
    RECENT_SECURITY_VERIFICATION_TTL_MS,
    clearSessionCookie,
    getSessionCookieToken,
    iso
} from "./security.ts";

const SESSION_ORIGINS = new Set(["https://specialgo.net", "https://account.specialgo.net"]);

export interface SessionAuthOptions {
    db: Db;
    ensureSchema: EnsureSchema;
    logger?: Logger;
    now?: () => number;
    sessionCookieName?: string;
}

export function createSessionAuth({
    db,
    ensureSchema,
    logger = console,
    now = () => Date.now(),
    sessionCookieName = "specialgo_session"
}: SessionAuthOptions): SessionAuth {
    const requireSession: RequestHandler = async (req, res, next) => {
        res.set("Cache-Control", "no-store");
        const cookieToken = getSessionCookieToken(req, sessionCookieName);
        const unsafeMethod = !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase());
        const requestOrigin = req.get("Origin");
        if (cookieToken && unsafeMethod && !SESSION_ORIGINS.has(requestOrigin ?? "")) {
            res.status(403).json({ success: false, message: "Request origin is not allowed." });
            return;
        }
        const bearerMatch = (req.get("Authorization") || "").match(/^Bearer ([a-f0-9]{64})$/i);
        const candidates = [
            { token: cookieToken, source: "cookie" as const },
            { token: bearerMatch?.[1] || "", source: "bearer" as const }
        ].filter(candidate => candidate.token);

        if (!candidates.length) {
            clearSessionCookie(res, sessionCookieName);
            res.status(401).json({ success: false, message: "Unauthenticated" });
            return;
        }
        try {
            await ensureSchema();
            const at = now();
            for (const candidate of candidates) {
                const tokenHash = hashSessionToken(candidate.token);
                const row = await db
                    .select({
                        username: loginUsers.username,
                        accountId: loginUsers.accountId,
                        usernameKey: loginUsers.usernameKey,
                        sessionId: loginSessions.sessionId,
                        expiresAt: loginSessions.expiresAt,
                        tokenHash: loginSessions.tokenHash,
                        securityVerifiedAt: loginSessions.securityVerifiedAt
                    })
                    .from(loginSessions)
                    .innerJoin(loginUsers, eq(loginUsers.accountId, loginSessions.accountId))
                    .where(and(
                        eq(loginSessions.tokenHash, tokenHash),
                        gt(loginSessions.expiresAt, new Date(at)),
                        isNull(loginSessions.revokedAt),
                        eq(loginUsers.status, "active"),
                        eq(loginSessions.sessionEpoch, loginUsers.sessionEpoch),
                        eq(loginSessions.securityRevision, loginUsers.securityRevision)
                    ))
                    .limit(1)
                    .get();
                if (!row) continue;
                const session: LoginSession = {
                    username: row.username,
                    account_id: row.accountId,
                    username_key: row.usernameKey,
                    session_id: row.sessionId,
                    expires_at: row.expiresAt,
                    token_hash: row.tokenHash,
                    security_verified_at: row.securityVerifiedAt
                };
                req.loginSession = session;
                if (candidate.source === "bearer") {
                    const migratedExpiry = new Date(at + SESSION_TTL_MS);
                    const migrated = await db
                        .update(loginSessions)
                        .set({ expiresAt: migratedExpiry })
                        .where(and(
                            eq(loginSessions.tokenHash, tokenHash),
                            gt(loginSessions.expiresAt, new Date(at)),
                            isNull(loginSessions.revokedAt)
                        ))
                        .run();
                    if (changesOf(migrated) !== 1) continue;
                    session.expires_at = migratedExpiry;
                    setSessionCookie(res, candidate.token);
                }
                next();
                return;
            }
            clearSessionCookie(res, sessionCookieName);
            res.status(401).json({ success: false, message: "Unauthenticated" });
        } catch (error) {
            logger.error?.("Session validation failed:", (error as Error).message);
            res.status(503).json({ success: false, message: "登录服务暂时不可用，请稍后重试。" });
        }
    };

    function hasRecentSecurityVerification(session: LoginSession | undefined | null, at: number = now()): boolean {
        if (!session?.security_verified_at) return false;
        const verifiedAt = new Date(session.security_verified_at).getTime();
        return Number.isFinite(verifiedAt) && verifiedAt + RECENT_SECURITY_VERIFICATION_TTL_MS > at;
    }

    const requireRecentSecurityVerification: RequestHandler = (req, res, next) => {
        if (!hasRecentSecurityVerification(req.loginSession)) {
            res.status(403).json({
                success: false,
                verificationRequired: true,
                message: "Verify your password again before managing passkeys."
            });
            return;
        }
        next();
    };

    /** INSERT for a new session; call inside the caller's batch after the user row is known. */
    function newSessionInsert(account: { account_id: string; security_revision: number | string; session_epoch: number | string }, req: Parameters<RequestHandler>[0], at: number): NewSessionInsert {
        const token = randomToken(32);
        const expiresAtIso = iso(at + SESSION_TTL_MS);
        return {
            token,
            expiresAtIso,
            statement: db.insert(loginSessions).values({
                tokenHash: hashSessionToken(token),
                accountId: account.account_id,
                securityRevision: Number(account.security_revision),
                sessionEpoch: Number(account.session_epoch),
                createdAt: new Date(at),
                expiresAt: new Date(expiresAtIso),
                userAgent: getSessionUserAgent(req)
            })
        };
    }

    return { requireSession, requireRecentSecurityVerification, hasRecentSecurityVerification, newSessionInsert };
}
