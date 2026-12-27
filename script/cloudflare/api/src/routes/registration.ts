// Registration endpoints ported from script/render/server.js 5643-5993:
//   POST /api/register/send-code   (OTP issue + Resend email)
//   POST /api/register/verify-code (OTP check -> registration ticket)
//   POST /api/register/complete    (ticket -> account, profile, session, handoff)
//
// Render used BEGIN/FOR UPDATE/advisory locks. D1 has no interactive
// transactions, so each read-then-write step is one atomic db.batch():
//   * send-code: cleanup + send event + challenge upsert, then guard() with
//     hour-quota postconditions (concurrent batches are serialized on D1, so a
//     racing second send sees the first event and fails the guard).
//   * verify-code: conditional ticket insert + conditional challenge consume,
//     guarded by "ticket exists"; secret-derived stable tickets let retries
//     recover after a lost response.
//   * complete: all inserts are conditional on the preceding ones, the ticket
//     is consumed last, and guard() requires ticket consumption (changes() = 1)
//     plus the account/profile/session postconditions. A ticket can therefore
//     create exactly one account, even under concurrent submission. Session and
//     handoff credentials are secret-derived from the one-use ticket so retries
//     after a lost response can restore the original committed session.
import crypto from "node:crypto";
import type { Express, Request, Response } from "express";
import { and, eq, gt, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import {
    ACCOUNT_GENDERS,
    SESSION_HANDOFF_TTL_MS,
    SESSION_TTL_MS,
    createPasswordHash,
    generateAlphaNumericCode,
    generateRegistrationUsername,
    getClientIp,
    getSessionUserAgent,
    hashSessionToken,
    normalizeRegistrationBirthDate,
    normalizeRegistrationEmail,
    normalizeRegistrationName,
    setSessionCookie,
    usernameIdentityKey
} from "../lib/account-security.ts";
import { registrationCodeEmail } from "../lib/mail.ts";
import { guard, runBatch } from "../db/db.ts";
import {
    accountEmailPreferences,
    accountLanguagePreferences,
    accountProfiles,
    loginSessionHandoffs,
    loginSessions,
    loginUsers,
    registrationEmailChallenges,
    registrationEmailSendEvents,
    registrationEmailTickets,
    verifiedEmails
} from "../db/schema.ts";
import { SchemaContractError } from "../db/schema-gate.ts";
import type { AppDeps } from "../types.ts";

export const REGISTRATION_CODE_TTL_MS = 10 * 60 * 1000;
export const REGISTRATION_TICKET_TTL_MS = 30 * 60 * 1000;
export const REGISTRATION_CODE_ATTEMPT_LIMIT = 5;
export const REGISTRATION_SEND_PER_EMAIL_PER_HOUR = 5;
export const REGISTRATION_SEND_PER_IP_PER_HOUR = 20;
export const REGISTRATION_SEND_COOLDOWN_MS = 60_000;
const COMPLETE_MAX_ATTEMPTS = 10;

const iso = (at: number | Date): string => new Date(at).toISOString();

function errorMessage(error: unknown): string | undefined {
    if (error instanceof Error) return error.message;
    if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") return error.message;
    return undefined;
}

function isAccountGender(value: string): value is "male" | "female" | "prefer-not-to-say" {
    return ACCOUNT_GENDERS.some(accountGender => accountGender === value);
}

interface SendCounts {
    emailCount: number;
    latestAt: string | null;
    ipCount: number;
}

export function registerRegistrationRoutes(app: Express, deps: AppDeps): void {
    const { db, ensureSchema, hmac, sendEmail, env, logger = console, now = () => Date.now() } = deps;

    function emailConfigured(): boolean {
        return Boolean((env?.RESEND_API_KEY || "").trim() && (env?.RESEND_FROM_EMAIL || "").trim());
    }

    // Resend delivery is an external side effect outside D1. A failure may only
    // revoke the exact challenge this request wrote (same code_hash), never a
    // newer code from a concurrent resend.
    async function revokeChallenge(emailKey: string, codeHash: string): Promise<void> {
        try {
            const at = new Date(now());
            await db.update(registrationEmailChallenges).set({
                consumedAt: at,
                expiresAt: at
            }).where(and(
                eq(registrationEmailChallenges.emailKey, emailKey),
                eq(registrationEmailChallenges.codeHash, codeHash),
                isNull(registrationEmailChallenges.consumedAt)
            )).run();
        } catch (error) {
            logger.error?.("Registration challenge revocation failed:", errorMessage(error));
        }
    }

    async function sendCounts(emailKey: string, ipHash: string, sinceIso: string): Promise<SendCounts> {
        const result = await db.select({
            emailCount: sql<number>`(SELECT COUNT(*) FROM ${registrationEmailSendEvents} WHERE ${registrationEmailSendEvents.emailKey} = ${emailKey} AND ${registrationEmailSendEvents.createdAt} >= ${sinceIso})`,
            emailTotal: sql<number>`(SELECT COUNT(*) FROM ${registrationEmailSendEvents} WHERE ${registrationEmailSendEvents.emailKey} = ${emailKey})`,
            latestAt: sql<string | null>`(SELECT MAX(${registrationEmailSendEvents.createdAt}) FROM ${registrationEmailSendEvents} WHERE ${registrationEmailSendEvents.emailKey} = ${emailKey})`,
            ipCount: sql<number>`(SELECT COUNT(*) FROM ${registrationEmailSendEvents} WHERE ${registrationEmailSendEvents.ipHash} = ${ipHash} AND ${registrationEmailSendEvents.createdAt} >= ${sinceIso})`
        }).from(sql`(SELECT 1)`);
        const row = result[0];
        return {
            emailCount: Number(row.emailCount),
            latestAt: row.latestAt,
            ipCount: Number(row.ipCount)
        };
    }

    function overQuota(counts: SendCounts, at: number): boolean {
        const coolingDown = counts.latestAt && at - new Date(counts.latestAt).getTime() < REGISTRATION_SEND_COOLDOWN_MS;
        return Boolean(coolingDown) || counts.emailCount >= REGISTRATION_SEND_PER_EMAIL_PER_HOUR || counts.ipCount >= REGISTRATION_SEND_PER_IP_PER_HOUR;
    }

    async function emailAlreadyRegistered(emailKey: string): Promise<boolean> {
        const result = await db.select({ one: sql<number>`1` }).from(verifiedEmails)
            .where(eq(verifiedEmails.emailKey, emailKey))
            .unionAll(db.select({ one: sql<number>`1` }).from(loginUsers)
                .where(eq(loginUsers.usernameKey, emailKey)))
            .limit(1);
        return result.length > 0;
    }

    app.post("/api/register/send-code", async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const email = normalizeRegistrationEmail(body.email);
        if (!email) {
            return res.status(400).json({ success: false, message: "Please enter a valid email address." });
        }
        if (!emailConfigured()) {
            return res.status(503).json({ success: false, message: "Email verification is not configured yet." });
        }

        let codeHash: string | null = null;
        let deliveryStarted = false;
        try {
            await ensureSchema();
            const startedAt = now();
            const at = new Date(startedAt);
            const nowIso = iso(at);
            const hourAgoIso = iso(startedAt - 60 * 60 * 1000);
            const ipHash = hmac(`registration-ip:${getClientIp(req)}`);
            const code = generateAlphaNumericCode();
            codeHash = hmac(`registration-email-code:${email}:${code}`);

            if (await emailAlreadyRegistered(email)) {
                return res.status(409).json({
                    success: false,
                    message: "An account already exists for this email. Please sign in or use Account recovery."
                });
            }
            if (overQuota(await sendCounts(email, ipHash, hourAgoIso), startedAt)) {
                return res.status(429).json({ success: false, message: "Too many requests. Please try again later." });
            }

            const expiresAtIso = iso(startedAt + REGISTRATION_CODE_TTL_MS);
            try {
                await runBatch(db, [
                    db.delete(registrationEmailSendEvents).where(lt(registrationEmailSendEvents.createdAt, new Date(startedAt - 2 * 24 * 60 * 60 * 1000))),
                    db.delete(registrationEmailTickets).where(or(lte(registrationEmailTickets.expiresAt, at), isNotNull(registrationEmailTickets.consumedAt))),
                    db.delete(registrationEmailChallenges).where(or(lte(registrationEmailChallenges.expiresAt, at), isNotNull(registrationEmailChallenges.consumedAt))),
                    db.delete(registrationEmailTickets).where(and(eq(registrationEmailTickets.emailKey, email), isNull(registrationEmailTickets.consumedAt))),
                    db.insert(registrationEmailSendEvents).values({ emailKey: email, ipHash, createdAt: at }),
                    db.insert(registrationEmailChallenges).values({
                        emailKey: email,
                        deliveryEmail: email,
                        codeHash,
                        generation: 1,
                        attempts: 0,
                        createdAt: at,
                        expiresAt: new Date(startedAt + REGISTRATION_CODE_TTL_MS),
                        consumedAt: null
                    }).onConflictDoUpdate({
                        target: registrationEmailChallenges.emailKey,
                        set: {
                            deliveryEmail: sql`excluded.delivery_email`,
                            codeHash: sql`excluded.code_hash`,
                            generation: sql`${registrationEmailChallenges.generation} + 1`,
                            attempts: 0,
                            createdAt: sql`excluded.created_at`,
                            expiresAt: sql`excluded.expires_at`,
                            consumedAt: null
                        }
                    }),
                    guard(db, 1,
                        sql`(SELECT COUNT(*) FROM ${registrationEmailSendEvents} WHERE ${registrationEmailSendEvents.emailKey} = ${email} AND ${registrationEmailSendEvents.createdAt} >= ${hourAgoIso}) <= ${REGISTRATION_SEND_PER_EMAIL_PER_HOUR}`,
                        sql`(SELECT COUNT(*) FROM ${registrationEmailSendEvents} WHERE ${registrationEmailSendEvents.ipHash} = ${ipHash} AND ${registrationEmailSendEvents.createdAt} >= ${hourAgoIso}) <= ${REGISTRATION_SEND_PER_IP_PER_HOUR}`,
                        sql`(SELECT COUNT(*) FROM ${registrationEmailChallenges} WHERE ${registrationEmailChallenges.emailKey} = ${email} AND ${registrationEmailChallenges.codeHash} = ${codeHash}) = 1`,
                        sql`(SELECT COUNT(*) FROM ${registrationEmailSendEvents} WHERE ${registrationEmailSendEvents.emailKey} = ${email} AND ${registrationEmailSendEvents.createdAt} > ${iso(startedAt - REGISTRATION_SEND_COOLDOWN_MS)}) = 1`)
                ]);
            } catch (error) {
                // The quota guard is the expected failure; tell 429 apart from 503.
                if (overQuota(await sendCounts(email, ipHash, hourAgoIso), startedAt)) {
                    return res.status(429).json({ success: false, message: "Too many requests. Please try again later." });
                }
                throw error;
            }

            deliveryStarted = true;
            const sent = await sendEmail({ to: email, ...registrationCodeEmail(code) });
            if (!sent?.ok) {
                const definitiveRejection = sent.status >= 400 && sent.status < 500;
                if (definitiveRejection) await revokeChallenge(email, codeHash);
                logger.error?.("Registration verification email delivery did not succeed:", sent?.message || "Unknown error");
                return res.status(503).json({ success: false, deliveryUnknown: !definitiveRejection, message: definitiveRejection ? "Unable to send the verification email right now. Please try later." : "Delivery could not be confirmed. If the code arrives, you can still use it." });
            }
            return res.status(200).json({ success: true, message: "If the address can receive mail, a verification code has been sent." });
        } catch (error) {
            if (codeHash && !deliveryStarted) await revokeChallenge(email, codeHash);
            const known = error instanceof SchemaContractError;
            logger.error?.("Registration verification email request failed:", errorMessage(error));
            return res.status(503).json({
                success: false,
                message: known ? "The database schema is not ready." : "Email verification is temporarily unavailable. Please try again later."
            });
        }
    });

    app.post("/api/register/verify-code", async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const email = normalizeRegistrationEmail(body.email);
        const code = typeof body.code === "string" ? body.code.trim().toUpperCase() : "";
        if (!email || !/^[A-Z0-9]{5}$/.test(code)) {
            return res.status(400).json({ success: false, message: "The email or verification code is invalid." });
        }
        const invalid = () => res.status(400).json({ success: false, message: "The email or verification code is invalid or expired." });
        try {
            await ensureSchema();
            const atMs = now();
            const at = new Date(atMs);
            const nowIso = iso(at);
            const codeHash = hmac(`registration-email-code:${email}:${code}`);
            const challenge = await db.select({ generation: registrationEmailChallenges.generation }).from(registrationEmailChallenges).where(and(
                eq(registrationEmailChallenges.emailKey, email), eq(registrationEmailChallenges.codeHash, codeHash),
                gt(registrationEmailChallenges.expiresAt, at), isNull(registrationEmailChallenges.consumedAt),
                lt(registrationEmailChallenges.attempts, REGISTRATION_CODE_ATTEMPT_LIMIT)
            )).limit(1).get();
            if (!challenge) {
                // A retry after successful consumption finds its existing ticket below.
                const retryChallenge = await db.select({ generation: registrationEmailChallenges.generation }).from(registrationEmailChallenges).where(and(
                    eq(registrationEmailChallenges.emailKey, email), eq(registrationEmailChallenges.codeHash, codeHash), gt(registrationEmailChallenges.expiresAt, at)
                )).limit(1).get();
                if (!retryChallenge) {
                    try {
                        await runBatch(db, [
                            db.update(registrationEmailChallenges).set({ attempts: sql`${registrationEmailChallenges.attempts} + 1` }).where(and(
                                eq(registrationEmailChallenges.emailKey, email), isNull(registrationEmailChallenges.consumedAt),
                                gt(registrationEmailChallenges.expiresAt, at), lt(registrationEmailChallenges.attempts, REGISTRATION_CODE_ATTEMPT_LIMIT),
                                sql`${registrationEmailChallenges.codeHash} <> ${codeHash}`
                            )),
                            guard(db, 1)
                        ]);
                    } catch { /* invalid, expired, consumed, or locked */ }
                    return invalid();
                }
            }
            const generation = challenge?.generation ?? (await db.select({ generation: registrationEmailChallenges.generation }).from(registrationEmailChallenges).where(and(
                eq(registrationEmailChallenges.emailKey, email), eq(registrationEmailChallenges.codeHash, codeHash)
            )).limit(1).get())?.generation;
            if (!generation) return invalid();
            const registrationToken = hmac(`registration-ticket-token:${email}:${generation}:${codeHash}`);
            const tokenHash = hmac(`registration-ticket:${registrationToken}`);
            const priorTicket = await db.select({ one: sql<number>`1` }).from(registrationEmailTickets).where(and(eq(registrationEmailTickets.tokenHash, tokenHash), gt(registrationEmailTickets.expiresAt, at))).limit(1);
            if (priorTicket.length) {
                const prior = await db.select({ expiresAt: registrationEmailTickets.expiresAt }).from(registrationEmailTickets).where(eq(registrationEmailTickets.tokenHash, tokenHash)).limit(1).get();
                return res.status(200).json({ success: true, message: "Email verified.", registrationToken, expiresInSeconds: Math.max(0, Math.floor((prior!.expiresAt.getTime() - atMs) / 1000)) });
            }
            const ticketExpiresIso = iso(atMs + REGISTRATION_TICKET_TTL_MS);

            try {
                await runBatch(db, [
                    db.insert(registrationEmailTickets).select(sql`SELECT ${tokenHash}, ${registrationEmailChallenges.emailKey}, ${registrationEmailChallenges.deliveryEmail}, ${registrationEmailChallenges.generation}, ${nowIso}, ${ticketExpiresIso}, NULL FROM ${registrationEmailChallenges} WHERE ${registrationEmailChallenges.emailKey} = ${email} AND ${registrationEmailChallenges.codeHash} = ${codeHash} AND ${registrationEmailChallenges.expiresAt} > ${nowIso} AND ${registrationEmailChallenges.consumedAt} IS NULL AND ${registrationEmailChallenges.attempts} < ${REGISTRATION_CODE_ATTEMPT_LIMIT}`),
                    db.update(registrationEmailChallenges).set({ consumedAt: at }).where(and(
                        eq(registrationEmailChallenges.emailKey, email),
                        eq(registrationEmailChallenges.codeHash, codeHash),
                        isNull(registrationEmailChallenges.consumedAt),
                        gt(registrationEmailChallenges.expiresAt, at)
                    )),
                    guard(db, 1, sql`EXISTS (SELECT 1 FROM ${registrationEmailTickets} WHERE ${registrationEmailTickets.tokenHash} = ${tokenHash})`)
                ]);
            } catch {
                // Correct-format but wrong/expired/consumed code: count the
                // attempt only against the still-active challenge. A concurrent
                // successful verification consumes it first, so this updates 0
                // rows and rolls back (same outcome as Render's FOR UPDATE).
                try {
                    await runBatch(db, [
                        db.update(registrationEmailChallenges).set({ attempts: sql`${registrationEmailChallenges.attempts} + 1` }).where(and(
                            eq(registrationEmailChallenges.emailKey, email),
                            isNull(registrationEmailChallenges.consumedAt),
                            gt(registrationEmailChallenges.expiresAt, at),
                            lt(registrationEmailChallenges.attempts, REGISTRATION_CODE_ATTEMPT_LIMIT),
                            sql`${registrationEmailChallenges.codeHash} <> ${codeHash}`
                        )),
                        guard(db, 1)
                    ]);
                } catch { /* challenge gone or locked: generic failure below */ }
                return invalid();
            }
            return res.status(200).json({
                success: true,
                message: "Email verified.",
                registrationToken,
                expiresInSeconds: REGISTRATION_TICKET_TTL_MS / 1000
            });
        } catch (error) {
            logger.error?.("Registration verification check failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Email verification is temporarily unavailable. Please try again later." });
        }
    });

    async function allocateUid(): Promise<number> {
        const used = await db.select({ uid: accountProfiles.uid }).from(accountProfiles);
        const taken = new Set(used.map(r => Number(r.uid)));
        let uid = 0;
        while (taken.has(uid)) uid += 1;
        return uid;
    }

    async function diagnoseCompletionFailure(tokenHash: string, emailKey: string, usernameKey: string, uid: number, nowIso: string): Promise<"expired" | "duplicate" | "username" | "uid" | "error"> {
        const ticket = await db.select({ one: sql<number>`1` }).from(registrationEmailTickets).where(and(
            eq(registrationEmailTickets.tokenHash, tokenHash),
            isNull(registrationEmailTickets.consumedAt),
            gt(registrationEmailTickets.expiresAt, new Date(nowIso))
        )).limit(1);
        if (!ticket.length) return "expired";
        const email = await db.select({ one: sql<number>`1` }).from(verifiedEmails).where(eq(verifiedEmails.emailKey, emailKey)).limit(1);
        if (email.length) return "duplicate";
        const name = await db.select({ one: sql<number>`1` }).from(loginUsers).where(eq(loginUsers.usernameKey, usernameKey)).limit(1);
        if (name.length) return "username";
        const uidRow = await db.select({ one: sql<number>`1` }).from(accountProfiles).where(eq(accountProfiles.uid, uid)).limit(1);
        if (uidRow.length) return "uid";
        return "error";
    }

    app.post("/api/register/complete", async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const registrationToken = typeof body.registrationToken === "string" ? body.registrationToken.trim() : "";
        const firstName = normalizeRegistrationName(body.firstName);
        const lastName = normalizeRegistrationName(body.lastName);
        const birthDate = normalizeRegistrationBirthDate(body.birthDate, body.timezoneOffsetMinutes);
        const gender = typeof body.gender === "string" ? body.gender : "";
        const password = typeof body.password === "string" ? body.password : "";

        const expired = () => res.status(400).json({ success: false, message: "Email verification has expired. Please verify your email again." });
        const duplicate = () => res.status(409).json({
            success: false,
            message: "An account already exists for this email. Please sign in or use Account recovery."
        });

        if (!/^[a-f0-9]{64}$/i.test(registrationToken)) return expired();
        if (!firstName || !lastName || !birthDate || !isAccountGender(gender)) {
            return res.status(400).json({ success: false, message: "Please check your name, date of birth, and gender." });
        }
        if (!password.trim() || password.length < 8 || password.length > 1024) {
            return res.status(400).json({ success: false, message: "Password must be between 8 and 1024 characters." });
        }

        let usernameKey: string | null = null;
        let uid: number | null = null;
        try {
            await ensureSchema();
            const tokenHash = hmac(`registration-ticket:${registrationToken}`);
            const startedAt = now();
            const at = new Date(startedAt);
            const nowIso = iso(at);
            const ticket = await db.select({
                emailKey: registrationEmailTickets.emailKey,
                deliveryEmail: registrationEmailTickets.deliveryEmail
            }).from(registrationEmailTickets).where(and(
                eq(registrationEmailTickets.tokenHash, tokenHash),
                gt(registrationEmailTickets.expiresAt, at),
                isNull(registrationEmailTickets.consumedAt)
            )).limit(1).get();
            if (!ticket) {
                const consumed = await db.select({ emailKey: registrationEmailTickets.emailKey }).from(registrationEmailTickets).where(and(eq(registrationEmailTickets.tokenHash, tokenHash), gt(registrationEmailTickets.expiresAt, at))).limit(1).get();
                if (!consumed) return expired();
                const profile = await db.select({ accountId: accountProfiles.accountId }).from(accountProfiles).where(eq(accountProfiles.emailKey, consumed.emailKey)).limit(1).get();
                if (!profile) return expired();
                const sessionToken = hmac(`registration-session:${tokenHash}`);
                const sessionTokenHash = hashSessionToken(sessionToken);
                const session = await db.select({ one: sql<number>`1` }).from(loginSessions).where(and(eq(loginSessions.tokenHash, sessionTokenHash), eq(loginSessions.accountId, profile.accountId), isNull(loginSessions.revokedAt), gt(loginSessions.expiresAt, at))).limit(1);
                if (!session.length) return expired();
                setSessionCookie(res, sessionToken);
                return res.status(201).json({ success: true, message: "Account created successfully.", handoffCode: hmac(`registration-handoff:${tokenHash}`), expiresAt: iso(startedAt + SESSION_TTL_MS) });
            }
            const emailKey = ticket.emailKey;
            const deliveryEmail = ticket.deliveryEmail;
            if (await emailAlreadyRegistered(emailKey)) {
                await db.update(registrationEmailTickets).set({ consumedAt: at }).where(and(
                    eq(registrationEmailTickets.tokenHash, tokenHash),
                    isNull(registrationEmailTickets.consumedAt)
                )).run();
                return duplicate();
            }

            const { salt, hash } = await createPasswordHash(password);
            const nickname = `${firstName} ${lastName}`;

            for (let attempt = 0; attempt < COMPLETE_MAX_ATTEMPTS; attempt += 1) {
                const username = generateRegistrationUsername(firstName, lastName);
                usernameKey = usernameIdentityKey(username);
                if (!usernameKey) throw new Error("Generated username failed identity validation.");
                uid = await allocateUid();
                const accountId = crypto.randomUUID();
                const sessionToken = hmac(`registration-session:${tokenHash}`);
                const sessionTokenHash = hashSessionToken(sessionToken);
                const expiresAtIso = iso(startedAt + SESSION_TTL_MS);
                const handoffCode = hmac(`registration-handoff:${tokenHash}`);
                const handoffExpiresIso = iso(startedAt + SESSION_HANDOFF_TTL_MS);
                const userAgent = getSessionUserAgent(req);

                try {
                    await runBatch(db, [
                        db.insert(loginUsers).values({
                            username,
                            usernameKey,
                            accountId,
                            passwordSalt: salt,
                            passwordHash: hash,
                            createdAt: at
                        }).onConflictDoNothing({ target: loginUsers.usernameKey }),
                        // Drizzle 0.45 includes every schema column for insert-select;
                        // select omitted defaults explicitly to retain the conditional inserts.
                        db.insert(verifiedEmails).select(sql`SELECT ${emailKey}, ${deliveryEmail}, ${accountId}, 1, 1, ${nowIso}, ${nowIso} WHERE EXISTS (SELECT 1 FROM ${loginUsers} WHERE ${loginUsers.accountId} = ${accountId})`).onConflictDoNothing({ target: verifiedEmails.emailKey }),
                        db.insert(accountProfiles).select(sql`SELECT ${uid}, ${accountId}, ${username}, ${deliveryEmail}, ${emailKey}, ${firstName}, ${lastName}, ${nickname}, ${birthDate}, ${gender}, NULL, NULL, ${nowIso} WHERE EXISTS (SELECT 1 FROM ${loginUsers} WHERE ${loginUsers.accountId} = ${accountId}) AND EXISTS (SELECT 1 FROM ${verifiedEmails} WHERE ${verifiedEmails.emailKey} = ${emailKey} AND ${verifiedEmails.accountId} = ${accountId})`),
                        db.insert(accountEmailPreferences).select(sql`SELECT ${accountId}, ${emailKey}, 1, 'enabled', NULL, NULL, 1, ${nowIso} WHERE EXISTS (SELECT 1 FROM ${accountProfiles} WHERE ${accountProfiles.accountId} = ${accountId})`),
                        // Every new account starts with English as its chosen
                        // primary language, so the preference panel never shows an
                        // "automatically detected" language that is not stored.
                        db.insert(accountLanguagePreferences).select(sql`SELECT ${accountId}, 'en', '[]', ${nowIso} WHERE EXISTS (SELECT 1 FROM ${accountProfiles} WHERE ${accountProfiles.accountId} = ${accountId})`),
                        db.insert(loginSessions).select(sql`SELECT ${sessionTokenHash}, (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || substr('89ab',1+(random() & 3),1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))), ${loginUsers.accountId}, ${loginUsers.securityRevision}, ${loginUsers.sessionEpoch}, ${nowIso}, ${userAgent}, NULL, ${expiresAtIso}, NULL, NULL FROM ${loginUsers} WHERE ${loginUsers.accountId} = ${accountId}`),
                        db.insert(loginSessionHandoffs).select(sql`SELECT ${hashSessionToken(handoffCode)}, ${sessionTokenHash}, ${nowIso}, ${handoffExpiresIso}, NULL WHERE EXISTS (SELECT 1 FROM ${loginSessions} WHERE ${loginSessions.tokenHash} = ${sessionTokenHash})`),
                        db.update(registrationEmailTickets).set({ consumedAt: at }).where(and(
                            eq(registrationEmailTickets.tokenHash, tokenHash),
                            isNull(registrationEmailTickets.consumedAt),
                            gt(registrationEmailTickets.expiresAt, at)
                        )),
                        guard(db, 1,
                            sql`EXISTS (SELECT 1 FROM ${verifiedEmails} WHERE ${verifiedEmails.emailKey} = ${emailKey} AND ${verifiedEmails.accountId} = ${accountId})`,
                            sql`EXISTS (SELECT 1 FROM ${accountProfiles} WHERE ${accountProfiles.accountId} = ${accountId} AND ${accountProfiles.uid} = ${uid})`,
                            sql`EXISTS (SELECT 1 FROM ${loginSessions} WHERE ${loginSessions.tokenHash} = ${sessionTokenHash} AND ${loginSessions.accountId} = ${accountId})`)
                    ]);
                } catch (error) {
                    const reason = await diagnoseCompletionFailure(tokenHash, emailKey, usernameKey, uid, nowIso);
                    if (reason === "expired") return expired();
                    if (reason === "duplicate") return duplicate();
                    if (reason === "username" || reason === "uid") continue; // collision: pick a new one
                    logger.error?.("Registration completion batch failed:", errorMessage(error));
                    throw error;
                }

                setSessionCookie(res, sessionToken);
                return res.status(201).json({
                    success: true,
                    message: "Account created successfully.",
                    handoffCode,
                    expiresAt: expiresAtIso
                });
            }
            throw new Error("Could not allocate a unique username and uid after retries.");
        } catch (error) {
            logger.error?.("Registration completion failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "We could not create your account right now. Please try again later." });
        }
    });
}
