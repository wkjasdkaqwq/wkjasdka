// Session and password endpoints ported from script/render/server.js:
//   GET  /api/session                          (1665)
//   POST /api/session/handoff                  (1828)
//   POST /api/session/exchange                 (1849)
//   POST /api/logout                           (1906)
//   GET  /api/account/sessions                 (3176)
//   GET  /api/account/password/status          (3203)
//   POST /api/account/password/change          (3217)
//   POST /api/account/verify-password          (3267)
//   POST /api/account/consume-password-verification (3324)
//   GET  /api/account/passkeys/count           (3334)
//   PATCH/DELETE /api/account/sessions/:sessionId (4558, 4588)
import crypto from "node:crypto";
import { promisify } from "node:util";
import type { Express } from "express";
import { and, desc, eq, gt, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import {
    PASSWORD_KEY_LENGTH,
    SESSION_HANDOFF_TTL_MS,
    getSessionUserAgent,
    hashSessionToken,
    randomToken,
    setSessionCookie
} from "../lib/account-security.ts";
import {
    PASSWORD_VERIFICATION_TICKET_TTL_MS,
    PASSWORD_VERIFY_MAX_FAILURES,
    PASSWORD_VERIFY_WINDOW_MS,
    clearSessionCookie,
    isSessionId,
    iso,
    normalizeSessionDeviceName
} from "../lib/security.ts";
import { changesOf, guard, runBatch, type BatchItem } from "../db/db.ts";
import {
    accountPasswordVerificationTickets,
    accountPasswordVerifyAttempts,
    accountPasskeys,
    loginSessionHandoffs,
    loginSessions,
    loginUsers
} from "../db/schema.ts";
import type { AppDeps } from "../types.ts";

// Select the Buffer-returning callback overload explicitly; the untyped overload's
// promisified result is unknown in Node's declarations.
const scryptWithCallback: (password: string, salt: string, keylen: number, callback: (error: Error | null, derivedKey: Buffer) => void) => void = crypto.scrypt;
const scryptAsync = promisify(scryptWithCallback);

function errorMessage(error: unknown): unknown {
    return typeof error === "object" && error !== null && "message" in error ? error.message : undefined;
}

export function registerAccountSessionRoutes(app: Express, deps: AppDeps & { sessionCookieName: string }): void {
    const { db, ensureSchema, env, logger = console, now = () => Date.now(), sessionAuth, sessionCookieName } = deps;
    const { requireSession, requireRecentSecurityVerification } = sessionAuth;

    app.get("/api/session", requireSession, (req, res) => {
        const session = req.loginSession!; // set by requireSession
        res.status(200).json({
            success: true,
            username: session.username,
            expiresAt: session.expires_at
        });
    });

    app.post("/api/session/handoff", requireSession, async (req, res) => {
        const session = req.loginSession!; // set by requireSession
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const handoffCode = randomToken(32);
            const expiresAtIso = iso(at + SESSION_HANDOFF_TTL_MS);
            await runBatch(db, [
                db.delete(loginSessionHandoffs).where(or(lte(loginSessionHandoffs.expiresAt, new Date(nowIso)), sql`${loginSessionHandoffs.consumedAt} IS NOT NULL`)),
                db.insert(loginSessionHandoffs).select(sql`SELECT ${hashSessionToken(handoffCode)}, ${loginSessions.tokenHash}, ${nowIso}, ${expiresAtIso}, NULL FROM ${loginSessions}
                          WHERE ${loginSessions.tokenHash} = ${session.token_hash} AND ${loginSessions.expiresAt} > ${nowIso} AND ${loginSessions.revokedAt} IS NULL`),
                guard(db, 1, sql`EXISTS (SELECT 1 FROM ${loginSessionHandoffs} WHERE ${loginSessionHandoffs.handoffTokenHash} = ${hashSessionToken(handoffCode)})`)
            ]);
            return res.status(201).json({ success: true, handoffCode, expiresAt: expiresAtIso });
        } catch (error) {
            logger.error?.("Session handoff creation failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to continue to your account right now." });
        }
    });

    app.post("/api/session/exchange", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const handoffCode = typeof body.handoffCode === "string" ? body.handoffCode.trim() : "";
        const expired = () => res.status(401).json({ success: false, message: "The sign-in handoff has expired. Please sign in again." });
        if (!/^[a-f0-9]{64}$/i.test(handoffCode)) {
            return res.status(400).json({ success: false, message: "The sign-in handoff has expired. Please sign in again." });
        }
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const handoffHash = hashSessionToken(handoffCode);
            const handoff = await db.select({
                username: loginUsers.username,
                account_id: loginUsers.accountId,
                security_revision: loginUsers.securityRevision,
                session_epoch: loginUsers.sessionEpoch,
                status: loginUsers.status
            }).from(loginSessionHandoffs)
                .innerJoin(loginSessions, eq(loginSessions.tokenHash, loginSessionHandoffs.sessionTokenHash))
                .innerJoin(loginUsers, eq(loginUsers.accountId, loginSessions.accountId))
                .where(and(
                    eq(loginSessionHandoffs.handoffTokenHash, handoffHash),
                    gt(loginSessionHandoffs.expiresAt, new Date(nowIso)),
                    isNull(loginSessionHandoffs.consumedAt),
                    gt(loginSessions.expiresAt, new Date(nowIso)),
                    isNull(loginSessions.revokedAt)
                )).limit(1).get();
            if (!handoff || handoff.status !== "active") return expired();
            const session = sessionAuth.newSessionInsert(handoff, req, at);
            try {
                await runBatch(db, [
                    // Single use: the handoff row is deleted; the guard right after it
                    // checks that *this* request is the one that removed it (changes() = 1).
                    db.delete(loginSessionHandoffs).where(and(
                        eq(loginSessionHandoffs.handoffTokenHash, handoffHash),
                        isNull(loginSessionHandoffs.consumedAt),
                        gt(loginSessionHandoffs.expiresAt, new Date(nowIso))
                    )),
                    guard(db, 1),
                    session.statement,
                    guard(db, 1, sql`EXISTS (SELECT 1 FROM ${loginSessions} WHERE ${loginSessions.tokenHash} = ${hashSessionToken(session.token)})`)
                ]);
            } catch (error) {
                logger.warn?.("Session handoff exchange rejected:", errorMessage(error));
                return expired();
            }
            setSessionCookie(res, session.token);
            return res.status(201).json({ success: true, sessionToken: session.token, expiresAt: session.expiresAtIso });
        } catch (error) {
            logger.error?.("Session handoff exchange failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to verify your sign-in session right now." });
        }
    });

    app.post("/api/logout", requireSession, async (req, res) => {
        const session = req.loginSession!; // set by requireSession
        try {
            await db.delete(loginSessions).where(eq(loginSessions.tokenHash, session.token_hash)).run();
        } catch (error) {
            logger.error?.("Logout failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to sign out right now." });
        }
        clearSessionCookie(res, sessionCookieName);
        return res.status(200).json({ success: true });
    });

    app.get("/api/account/sessions", requireSession, async (req, res) => {
        const session = req.loginSession!; // set by requireSession
        try {
            const isCurrentSql = sql<number>`(${loginSessions.tokenHash} = ${session.token_hash})`;
            const result = await db.select({
                session_id: loginSessions.sessionId,
                device_name: loginSessions.deviceName,
                created_at: loginSessions.createdAt,
                expires_at: loginSessions.expiresAt,
                user_agent: loginSessions.userAgent,
                is_current: isCurrentSql
            }).from(loginSessions).where(and(
                eq(loginSessions.accountId, session.account_id),
                gt(loginSessions.expiresAt, new Date(iso(now()))),
                isNull(loginSessions.revokedAt)
            )).orderBy(desc(isCurrentSql), desc(loginSessions.createdAt)).limit(50);
            const currentAgent = getSessionUserAgent(req);
            return res.status(200).json({
                success: true,
                sessions: result.map(session => {
                    const isCurrent = Number(session.is_current) === 1;
                    return {
                        id: session.session_id,
                        deviceName: session.device_name,
                        createdAt: session.created_at,
                        expiresAt: session.expires_at,
                        userAgent: session.user_agent || (isCurrent ? currentAgent : null),
                        isCurrent
                    };
                })
            });
        } catch (error) {
            logger.error?.("Signed-in devices request failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to load signed-in devices right now." });
        }
    });

    app.patch("/api/account/sessions/:sessionId", requireSession, async (req, res) => {
        const session = req.loginSession!; // set by requireSession
        const sessionId = String(req.params.sessionId ?? "");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const deviceName = normalizeSessionDeviceName(body.deviceName);
        if (!isSessionId(sessionId)) return res.status(400).json({ success: false, message: "Invalid device session." });
        if (!deviceName) return res.status(400).json({ success: false, message: "Enter a device name of up to 48 characters." });
        try {
            const result = await db.update(loginSessions).set({ deviceName }).where(and(
                eq(loginSessions.sessionId, sessionId),
                eq(loginSessions.accountId, session.account_id),
                gt(loginSessions.expiresAt, new Date(iso(now()))),
                isNull(loginSessions.revokedAt)
            )).run();
            if (changesOf(result) !== 1) return res.status(404).json({ success: false, message: "That signed-in device could not be found." });
            return res.status(200).json({ success: true, deviceName });
        } catch (error) {
            logger.error?.("Signed-in device rename failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to rename this device right now." });
        }
    });

    app.delete("/api/account/sessions/:sessionId", requireSession, async (req, res) => {
        const session = req.loginSession!; // set by requireSession
        const sessionId = String(req.params.sessionId ?? "");
        if (!isSessionId(sessionId)) return res.status(400).json({ success: false, message: "Invalid device session." });
        try {
            const result = await db.delete(loginSessions).where(and(
                eq(loginSessions.sessionId, sessionId),
                eq(loginSessions.accountId, session.account_id),
                ne(loginSessions.tokenHash, session.token_hash),
                gt(loginSessions.expiresAt, new Date(iso(now())))
            )).run();
            if (changesOf(result) !== 1) return res.status(404).json({ success: false, message: "That signed-in device could not be found." });
            return res.status(200).json({ success: true });
        } catch (error) {
            logger.error?.("Signed-in device sign-out failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to sign out this device right now." });
        }
    });

    app.get("/api/account/password/status", requireSession, async (req, res) => {
        const session = req.loginSession!; // set by requireSession
        try {
            const result = await db.select({ password_changed_at: loginUsers.passwordChangedAt }).from(loginUsers)
                .where(eq(loginUsers.accountId, session.account_id)).limit(1).get();
            if (!result) return res.status(404).json({ success: false });
            return res.status(200).json({ success: true, lastChanged: result.password_changed_at });
        } catch (error) {
            logger.error?.("Password status request failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to load password status right now." });
        }
    });

    app.post("/api/account/password/change", requireSession, requireRecentSecurityVerification, async (req, res) => {
        const session = req.loginSession!; // set by requireSession
        const body = (req.body ?? {}) as Record<string, unknown>;
        const newPassword = body.newPassword;
        const logoutOtherDevices = body.logoutOtherDevices;
        if (typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 1024) {
            return res.status(400).json({ success: false, message: "Use a password with at least 8 characters." });
        }
        if (typeof logoutOtherDevices !== "boolean") {
            return res.status(400).json({ success: false, message: "Choose whether to sign out of other devices." });
        }
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const salt = crypto.randomBytes(32).toString("hex");
            const passwordHash = (await scryptAsync(newPassword, salt, PASSWORD_KEY_LENGTH)).toString("hex");
            const accountId = session.account_id;
            const current = await db.select({ password_hash: loginUsers.passwordHash }).from(loginUsers)
                .where(eq(loginUsers.accountId, accountId)).limit(1).get();
            if (!current) return res.status(404).json({ success: false, message: "Account not found." });
            const other = await db.select({ count: sql<number>`COUNT(*)` }).from(loginSessions).where(and(
                eq(loginSessions.accountId, accountId),
                ne(loginSessions.tokenHash, session.token_hash)
            )).get();
            const statements: BatchItem[] = [
                db.update(loginUsers).set({
                    passwordSalt: salt,
                    passwordHash: passwordHash,
                    passwordChangedAt: new Date(nowIso),
                    sessionEpoch: sql`${loginUsers.sessionEpoch} + ${logoutOtherDevices ? 1 : 0}`
                }).where(and(
                    eq(loginUsers.accountId, accountId),
                    eq(loginUsers.passwordHash, current.password_hash)
                )),
                ...(logoutOtherDevices
                    ? [db.delete(loginSessions).where(and(eq(loginSessions.accountId, accountId), ne(loginSessions.tokenHash, session.token_hash)))]
                    : [])
            ];
            // Keep the current session valid under the (possibly bumped) epoch.
            statements.push(db.update(loginSessions).set({
                sessionEpoch: sql`(SELECT ${loginUsers.sessionEpoch} FROM ${loginUsers} WHERE ${loginUsers.accountId} = ${accountId})`
            }).where(and(eq(loginSessions.tokenHash, session.token_hash), eq(loginSessions.accountId, accountId))));
            statements.push(guard(db, 1, sql`EXISTS (SELECT 1 FROM ${loginUsers} WHERE ${loginUsers.accountId} = ${accountId} AND ${loginUsers.passwordHash} = ${passwordHash})`));
            try {
                await runBatch(db, statements);
            } catch (error) {
                logger.warn?.("Password change batch rejected:", errorMessage(error));
                return res.status(409).json({ success: false, message: "Your password changed in another session. Please try again." });
            }
            return res.status(200).json({
                success: true,
                lastChanged: nowIso,
                signedOutCount: logoutOtherDevices ? Number(other?.count ?? 0) : 0
            });
        } catch (error) {
            logger.error?.("Password change failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to change your password right now." });
        }
    });

    app.post("/api/account/verify-password", requireSession, async (req, res) => {
        const session = req.loginSession!; // set by requireSession
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const password = body.password;
        if (typeof password !== "string" || password.length === 0 || password.length > 1024) {
            return res.status(400).json({ success: false, message: "Enter a valid password." });
        }
        const accountId = session.account_id;
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const windowStartIso = iso(at - PASSWORD_VERIFY_WINDOW_MS);
            const reservation = await db.insert(accountPasswordVerifyAttempts).values({
                accountId,
                failures: 1,
                windowStartedAt: new Date(nowIso)
            }).onConflictDoUpdate({
                target: accountPasswordVerifyAttempts.accountId,
                set: {
                    failures: sql`CASE WHEN ${accountPasswordVerifyAttempts.windowStartedAt} <= ${windowStartIso}
                        THEN 1 ELSE ${accountPasswordVerifyAttempts.failures} + 1 END`,
                    windowStartedAt: sql`CASE WHEN ${accountPasswordVerifyAttempts.windowStartedAt} <= ${windowStartIso}
                        THEN ${nowIso} ELSE ${accountPasswordVerifyAttempts.windowStartedAt} END`
                },
                setWhere: or(
                    lte(accountPasswordVerifyAttempts.windowStartedAt, new Date(windowStartIso)),
                    lt(accountPasswordVerifyAttempts.failures, PASSWORD_VERIFY_MAX_FAILURES)
                )
            }).run();
            if (changesOf(reservation) !== 1) {
                const current = await db.select({ window_started_at: accountPasswordVerifyAttempts.windowStartedAt })
                    .from(accountPasswordVerifyAttempts).where(eq(accountPasswordVerifyAttempts.accountId, accountId)).get();
                const startedAt = current?.window_started_at ? new Date(current.window_started_at).getTime() : at;
                res.set("Retry-After", String(Math.max(1, Math.ceil((startedAt + PASSWORD_VERIFY_WINDOW_MS - at) / 1000))));
                return res.status(429).json({ success: false, message: "Too many attempts. Try again later." });
            }
            const user = await db.select({
                password_salt: loginUsers.passwordSalt,
                password_hash: loginUsers.passwordHash
            }).from(loginUsers).where(eq(loginUsers.accountId, accountId)).limit(1).get();
            if (!user) return res.status(403).json({ success: false, message: "Password verification failed." });
            const candidate = await scryptAsync(password, String(user.password_salt), PASSWORD_KEY_LENGTH);
            const expectedHex = String(user.password_hash);
            const matches = /^[a-f0-9]{128}$/i.test(expectedHex) && crypto.timingSafeEqual(candidate, Buffer.from(expectedHex, "hex"));
            if (!matches) {
                return res.status(403).json({ success: false, message: "Password verification failed." });
            }
            const verificationTicket = randomToken(32);
            const ticketHash = hashSessionToken(verificationTicket);
            await runBatch(db, [
                db.delete(accountPasswordVerifyAttempts).where(eq(accountPasswordVerifyAttempts.accountId, accountId)),
                db.delete(accountPasswordVerificationTickets).where(or(
                    eq(accountPasswordVerificationTickets.sessionTokenHash, session.token_hash),
                    lte(accountPasswordVerificationTickets.expiresAt, new Date(nowIso))
                )),
                db.insert(accountPasswordVerificationTickets).values({
                    tokenHash: ticketHash,
                    accountId: accountId,
                    sessionTokenHash: session.token_hash,
                    createdAt: new Date(nowIso),
                    expiresAt: new Date(iso(at + PASSWORD_VERIFICATION_TICKET_TTL_MS))
                }),
                guard(db, 1, sql`EXISTS (SELECT 1 FROM ${accountPasswordVerificationTickets} WHERE ${accountPasswordVerificationTickets.tokenHash} = ${ticketHash})`)
            ]);
            return res.status(200).json({ success: true, verificationTicket });
        } catch (error) {
            logger.error?.("Account password verification failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to verify your password right now." });
        }
    });

    app.post("/api/account/consume-password-verification", requireSession, async (req, res) => {
        const session = req.loginSession!; // set by requireSession
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const ticket = body.ticket;
        const rejected = () => res.status(403).json({ success: false, message: "Password verification has expired. Please try again." });
        if (typeof ticket !== "string" || !/^[a-f0-9]{64}$/i.test(ticket)) return rejected();
        try {
            const at = now();
            const nowIso = iso(at);
            const ticketHash = hashSessionToken(ticket);
            try {
                await runBatch(db, [
                    db.update(accountPasswordVerificationTickets).set({ consumedAt: new Date(nowIso) }).where(and(
                        eq(accountPasswordVerificationTickets.tokenHash, ticketHash),
                        eq(accountPasswordVerificationTickets.sessionTokenHash, session.token_hash),
                        eq(accountPasswordVerificationTickets.accountId, session.account_id),
                        isNull(accountPasswordVerificationTickets.consumedAt),
                        gt(accountPasswordVerificationTickets.expiresAt, new Date(nowIso))
                    )),
                    // changes() in guard() refers to the statement just before it, so the
                    // guard sits directly after the ticket UPDATE: a replay (or a
                    // concurrent request) matches 0 rows and the whole batch aborts (403).
                    guard(db, 1),
                    db.update(loginSessions).set({ securityVerifiedAt: new Date(nowIso) }).where(and(
                        eq(loginSessions.tokenHash, session.token_hash),
                        eq(loginSessions.accountId, session.account_id)
                    ))
                ]);
            } catch {
                return rejected();
            }
            session.security_verified_at = new Date(nowIso);
            return res.status(200).json({ success: true });
        } catch (error) {
            logger.error?.("Password verification ticket consumption failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to verify your password right now." });
        }
    });

    app.get("/api/account/passkeys/count", requireSession, async (req, res) => {
        const session = req.loginSession!; // set by requireSession
        res.set("Cache-Control", "no-store");
        try {
            const result = await db.select({ count: sql<number>`COUNT(*)` }).from(accountPasskeys)
                .where(eq(accountPasskeys.accountId, session.account_id)).get();
            return res.status(200).json({ success: true, count: Number(result?.count ?? 0) });
        } catch (error) {
            logger.error?.("Passkey count request failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to load passkey count right now." });
        }
    });
}
