// Login endpoints ported from script/render/server.js:
//   POST /api/login                     (5386-5530)
//   POST /api/login/send-mfa-code       (5532-5566)
//   POST /api/login/passkey-options     (5568-5582)
//   POST /api/login/verify-authenticator(5584-5641)
//
// D1 rewrites: every Render BEGIN/FOR UPDATE block becomes one atomic
// db.batch() whose writes are conditional on the state that was read, with a
// guard() asserting the postconditions. Because D1 serializes batches, two
// concurrent verifications of the same code/step: the first commits, the
// second's conditional write matches 0 rows and its guard aborts the batch
// (-> 401), mirroring Render's FOR UPDATE behaviour.
//
// New in the Worker (security requirement "login rate limiting"): failed
// /api/login attempts are counted per account subject and per IP (5 / 20 per
// 15 minutes) and answered with 429 + Retry-After. Unknown accounts run the
// same scrypt work as existing ones.
import crypto from "node:crypto";
import { promisify } from "node:util";
import type { Express, Request } from "express";
import {
    generateAuthenticationOptions,
    verifyAuthenticationResponse,
    type AuthenticationResponseJSON,
    type AuthenticatorTransportFuture
} from "@simplewebauthn/server";
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import {
    PASSWORD_KEY_LENGTH,
    SESSION_COOKIE_NAME,
    getClientIp,
    getSessionUserAgent,
    generateAlphaNumericCode,
    hashSessionToken,
    randomToken,
    safeHexEqual,
    setSessionCookie,
    usernameIdentityKey
} from "../lib/account-security.ts";
import { normalizeRegistrationEmail } from "../lib/account-security.ts";
import { createResendSender, loginMfaCodeEmail } from "../lib/mail.ts";
import { identityName } from "../identity/identity-keys.ts";
import {
    AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT,
    AUTHENTICATOR_ATTEMPT_LIMIT,
    AUTHENTICATOR_FAILURE_WINDOW_MS,
    LOGIN_CODE_TTL_MS,
    LOGIN_FAILURE_MAX_PER_ACCOUNT,
    LOGIN_FAILURE_MAX_PER_IP,
    LOGIN_FAILURE_WINDOW_MS,
    LOGIN_SEND_COOLDOWN_MS,
    LOGIN_SEND_PER_HOUR,
    LOGIN_SEND_PER_IP_PER_HOUR,
    LOGIN_TOTP_CHALLENGE_TTL_MS,
    decryptAuthenticatorSecret,
    findMatchingTotpStep,
    iso,
    normalizeAuthenticatorCode,
    normalizeRecoveryCode,
    recoveryCodeHmacValue,
    sendTextbeltSms
} from "../lib/security.ts";
import { getRecoveryCodeVerificationTargets, getTwoStepAvailableMethods } from "../lib/two-step.ts";
import { changesOf, guard, runBatch, type BatchItem, type Db } from "../db/db.ts";
import {
    accountPasskeys,
    accountRecoveryCodes,
    accountRecoveryCodeSets,
    accountTotp,
    accountTwoStepSettings,
    loginFailureEvents,
    loginMfaSendEvents,
    loginSessions,
    loginTotpChallenges,
    loginUsers,
    verifiedEmails
} from "../db/schema.ts";
import type { AppDeps, SendEmail } from "../types.ts";

export const WEBAUTHN_RP_ID = "specialgo.net";
export const WEBAUTHN_REGISTRATION_ORIGIN = "https://account.specialgo.net";
export const WEBAUTHN_AUTHENTICATION_ORIGINS = ["https://specialgo.net", "https://account.specialgo.net"];

const scryptAsync = promisify(crypto.scrypt);
const BAD_CREDENTIALS = { success: false, message: "某些数据可能不对" };
const DUMMY_SALT = "6f1c9d3a8b7e52c4a0f3d9e1b8c7a6d5";

async function passwordMatches(password: string, salt: unknown, expectedHex: unknown): Promise<boolean> {
    const candidate = await scryptAsync(password, String(salt), PASSWORD_KEY_LENGTH);
    if (!(candidate instanceof Uint8Array)) throw new Error("Password hashing failed");
    if (typeof expectedHex !== "string" || !/^[a-f0-9]{128}$/i.test(expectedHex)) return false;
    return candidate.length === 64 && crypto.timingSafeEqual(candidate, Buffer.from(expectedHex, "hex"));
}

function toTransports(value: unknown): AuthenticatorTransportFuture[] {
    if (Array.isArray(value)) {
        // JSON columns are typed as WebAuthn transports; retain the legacy array fallback.
        return value as AuthenticatorTransportFuture[];
    }
    try {
        const parsed: unknown = JSON.parse(typeof value === "string" ? value : "[]");
        return Array.isArray(parsed) ? parsed as AuthenticatorTransportFuture[] : [];
    } catch {
        return [];
    }
}

function requestBody(req: Request): Record<string, unknown> {
    return (req.body ?? {}) as Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function authenticationAssertion(value: unknown): AuthenticationResponseJSON | null {
    if (!isRecord(value) || value.type !== "public-key" || typeof value.id !== "string" || value.id !== value.rawId
        || !isRecord(value.response) || typeof value.response.clientDataJSON !== "string"
        || typeof value.response.authenticatorData !== "string" || typeof value.response.signature !== "string") {
        return null;
    }
    // The route validates the fields consumed by the server, not WebAuthn's optional metadata.
    return value as unknown as AuthenticationResponseJSON;
}

function errorName(error: unknown): string | undefined {
    return isRecord(error) && typeof error.name === "string" ? error.name : undefined;
}

function errorMessage(error: unknown): string | undefined {
    return isRecord(error) && typeof error.message === "string" ? error.message : undefined;
}

function requireRow<T>(row: T | undefined): T {
    if (row === undefined) throw new Error("Expected an aggregate query result");
    return row;
}

// Convert ISO values at the typed timestamp-column boundary; Drizzle serializes Date as ISO.
function timestamp(value: string): Date {
    return new Date(value);
}

function isLoginMfaMethod(value: string): value is "email" | "phone" {
    return value === "email" || value === "phone";
}

export function registerLoginRoutes(app: Express, deps: AppDeps): void {
    const { db, ensureSchema, hmac, env, logger = console, now = () => Date.now(), sessionAuth, fetchImpl = globalThis.fetch } = deps;
    const sender: SendEmail = deps.sendEmail || createResendSender(env, fetchImpl);

    async function countFailures(subjectHash: string, sinceIso: string) {
        const result = await db.select({
            count: sql<number>`COUNT(*)`,
            first_at: sql<string | null>`MIN(${loginFailureEvents.createdAt})`
        })
            .from(loginFailureEvents)
            .where(and(eq(loginFailureEvents.subjectHash, subjectHash), gt(loginFailureEvents.createdAt, timestamp(sinceIso))))
            .get();
        return { count: Number(result?.count || 0), firstAt: result?.first_at || null };
    }

    function rateLimited(count: number, firstAt: string | null, at: number, limit: number): number | null {
        if (count < limit) return null;
        const retryAfterMs = firstAt ? Math.max(1000, new Date(firstAt).getTime() + LOGIN_FAILURE_WINDOW_MS - at) : LOGIN_FAILURE_WINDOW_MS;
        return Math.ceil(retryAfterMs / 1000);
    }

    async function recordFailure(subjects: string[], at: number): Promise<void> {
        await runBatch(db, [
            db.delete(loginFailureEvents).where(lte(loginFailureEvents.createdAt, timestamp(iso(at - LOGIN_FAILURE_WINDOW_MS)))),
            ...subjects.map(subject => db.insert(loginFailureEvents).values({ subjectHash: subject, createdAt: timestamp(iso(at)) }))
        ]).catch(error => logger.error?.("Login failure recording failed:", errorMessage(error)));
    }

    async function accountRecentMfaFailures(accountId: string, sinceIso: string): Promise<number> {
        const result = await db.select({
            attempts: sql<number>`COALESCE(SUM(${loginTotpChallenges.attempts}), 0)`
        })
            .from(loginTotpChallenges)
            .where(and(eq(loginTotpChallenges.accountId, accountId), gt(loginTotpChallenges.lastAttemptAt, timestamp(sinceIso))))
            .get();
        return Number(result?.attempts || 0);
    }

    app.post("/api/login", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const body = requestBody(req);
        const username = typeof body.username === "string" ? body.username.trim() : "";
        const password = typeof body.password === "string" ? body.password : "";
        if (!username || !password || username.length > 128 || password.length > 1024) {
            return res.status(401).json(BAD_CREDENTIALS);
        }
        try {
            await ensureSchema();
            const at = now();
            const sinceIso = iso(at - LOGIN_FAILURE_WINDOW_MS);
            const identity = identityName(username);
            const usernameKey = identity?.key || "";
            const emailKey = normalizeRegistrationEmail(username);
            const accountSubject = hmac(`login-account:${usernameKey || `raw:${emailKey || username.toLowerCase()}`}`);
            const ipSubject = hmac(`login-ip:${getClientIp(req)}`);

            const [accountFailures, ipFailures] = await Promise.all([countFailures(accountSubject, sinceIso), countFailures(ipSubject, sinceIso)]);
            const retryAfter = rateLimited(accountFailures.count, accountFailures.firstAt, at, LOGIN_FAILURE_MAX_PER_ACCOUNT)
                ?? rateLimited(ipFailures.count, ipFailures.firstAt, at, LOGIN_FAILURE_MAX_PER_IP);
            if (retryAfter) {
                res.set("Retry-After", String(retryAfter));
                return res.status(429).json({ success: false, message: "Too many sign-in attempts. Please wait before trying again." });
            }

            const account = await db.select({
                username: loginUsers.username,
                account_id: loginUsers.accountId,
                username_key: loginUsers.usernameKey,
                password_salt: loginUsers.passwordSalt,
                password_hash: loginUsers.passwordHash,
                status: loginUsers.status,
                security_revision: loginUsers.securityRevision,
                session_epoch: loginUsers.sessionEpoch
            })
                .from(loginUsers)
                .where(or(
                    eq(loginUsers.usernameKey, usernameKey),
                    inArray(loginUsers.accountId, db.select({ accountId: verifiedEmails.accountId })
                        .from(verifiedEmails)
                        .where(eq(verifiedEmails.emailKey, emailKey)))
                ))
                .orderBy(sql`(${loginUsers.usernameKey} = ${usernameKey}) DESC`)
                .limit(1)
                .get();
            if (!account || account.status !== "active") {
                await passwordMatches(password, DUMMY_SALT, "0".repeat(128));
                await recordFailure([accountSubject, ipSubject], at);
                return res.status(401).json(BAD_CREDENTIALS);
            }
            if (!await passwordMatches(password, account.password_salt, account.password_hash)) {
                await recordFailure([accountSubject, ipSubject], at);
                return res.status(401).json(BAD_CREDENTIALS);
            }

            const nowIso = iso(at);
            const twoStep = await db.select({ enabledAt: accountTwoStepSettings.enabledAt })
                .from(accountTwoStepSettings)
                .where(eq(accountTwoStepSettings.accountId, account.account_id))
                .get();
            if (twoStep?.enabledAt) {
                const [factors, passkeys] = await Promise.all([
                    getTwoStepAvailableMethods(db, account.account_id, nowIso),
                    db.select({ credentialId: accountPasskeys.credentialId, transports: accountPasskeys.transports })
                        .from(accountPasskeys)
                        .where(eq(accountPasskeys.accountId, account.account_id))
                        .orderBy(desc(accountPasskeys.createdAt))
                ]);
                if (!factors.methods.length) {
                    return res.status(409).json({ success: false, message: "Two-step verification is enabled but no verification method is currently available. Contact support." });
                }
                if (await accountRecentMfaFailures(account.account_id, iso(at - AUTHENTICATOR_FAILURE_WINDOW_MS)) >= AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT) {
                    res.set("Retry-After", String(Math.ceil(AUTHENTICATOR_FAILURE_WINDOW_MS / 1000)));
                    return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
                }
                const challengeToken = randomToken(32);
                const challengeHash = hashSessionToken(challengeToken);
                const challengeExpiresIso = iso(at + LOGIN_TOTP_CHALLENGE_TTL_MS);
                await runBatch(db, [
                    db.delete(loginTotpChallenges).where(or(
                        and(isNull(loginTotpChallenges.lastAttemptAt), lte(loginTotpChallenges.expiresAt, timestamp(nowIso))),
                        lte(loginTotpChallenges.lastAttemptAt, timestamp(iso(at - AUTHENTICATOR_FAILURE_WINDOW_MS)))
                    )),
                    db.insert(loginTotpChallenges).values({
                        tokenHash: challengeHash,
                        accountId: account.account_id,
                        createdAt: timestamp(nowIso),
                        expiresAt: timestamp(challengeExpiresIso)
                    })
                ]);
                let passkeyOptions = null;
                if (passkeys.length) {
                    passkeyOptions = await generateAuthenticationOptions({
                        rpID: WEBAUTHN_RP_ID,
                        timeout: 120_000,
                        userVerification: "required",
                        allowCredentials: passkeys.map(p => ({ id: p.credentialId, transports: toTransports(p.transports) }))
                    });
                    await db.update(loginTotpChallenges)
                        .set({ selectedMethod: "passkey", webauthnChallenge: passkeyOptions.challenge })
                        .where(and(eq(loginTotpChallenges.tokenHash, challengeHash), gt(loginTotpChallenges.expiresAt, timestamp(nowIso))))
                        .run();
                }
                return res.status(200).json({
                    success: true,
                    authenticatorRequired: true,
                    authenticatorAvailable: factors.methods.includes("Authenticator"),
                    recoveryCodeAvailable: factors.methods.includes("Recovery code"),
                    availableMethods: factors.methods,
                    challengeToken,
                    passkeyOptions,
                    expiresInSeconds: LOGIN_TOTP_CHALLENGE_TTL_MS / 1000
                });
            }

            const session = sessionAuth.newSessionInsert(account, req, at);
            await runBatch(db, [
                db.delete(loginSessions).where(lte(loginSessions.expiresAt, timestamp(nowIso))),
                session.statement,
                guard(db, 1, sql`EXISTS (SELECT 1 FROM ${loginSessions} WHERE ${loginSessions.tokenHash} = ${hashSessionToken(session.token)})`)
            ]);
            setSessionCookie(res, session.token);
            return res.status(200).json({ success: true, message: "Login success", expiresAt: session.expiresAtIso });
        } catch (error) {
            logger.error?.("Login request failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "登录服务暂时不可用，请稍后重试。" });
        }
    });

    app.post("/api/login/send-mfa-code", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const body = requestBody(req);
        const token = typeof body.challengeToken === "string" && /^[a-f0-9]{64}$/i.test(body.challengeToken) ? body.challengeToken : "";
        const method = String(body.method || "").toLowerCase();
        if (!token || !isLoginMfaMethod(method)) {
            return res.status(400).json({ success: false, message: "Choose a valid challenge and verification method." });
        }
        let codeHash: string | null = null;
        const restart = () => res.status(401).json({ success: false, restartLogin: true, message: "Sign in again to continue." });
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const challengeHash = hashSessionToken(token);
            const challenge = await db.select({ accountId: loginTotpChallenges.accountId, username: loginUsers.username })
                .from(loginTotpChallenges)
                .innerJoin(loginUsers, eq(loginUsers.accountId, loginTotpChallenges.accountId))
                .where(and(
                    eq(loginTotpChallenges.tokenHash, challengeHash),
                    gt(loginTotpChallenges.expiresAt, timestamp(nowIso)),
                    lt(loginTotpChallenges.attempts, AUTHENTICATOR_ATTEMPT_LIMIT)
                ))
                .limit(1)
                .get();
            if (!challenge) return restart();
            const accountId = challenge.accountId;
            const twoStepActive = await db.select({ one: sql<number>`1` })
                .from(accountTwoStepSettings)
                .where(and(eq(accountTwoStepSettings.accountId, accountId), isNotNull(accountTwoStepSettings.enabledAt)))
                .limit(1);
            if (!twoStepActive.length) {
                return res.status(401).json({ success: false, restartLogin: true, message: "This login challenge is no longer active." });
            }
            const targets = await getRecoveryCodeVerificationTargets(db, accountId, nowIso);
            const destination = method === "email" ? targets.emails[0] : targets.phone;
            if (!destination) {
                return res.status(409).json({ success: false, message: "This verification method is no longer available." });
            }
            const destHash = hmac(`login-mfa-target:${method}:${destination.toLowerCase()}`);
            const ipHash = hmac(`login-mfa-ip:${getClientIp(req)}`);
            const limits = await db.all<{
                account_count: number;
                account_last: string | null;
                destination_count: number;
                destination_last: string | null;
                ip_count: number;
            }>(sql`SELECT
                (SELECT COUNT(*) FROM ${loginMfaSendEvents} WHERE ${loginMfaSendEvents.accountId} = ${accountId} AND ${loginMfaSendEvents.createdAt} > ${iso(at - 60 * 60 * 1000)}) AS account_count,
                (SELECT MAX(${loginMfaSendEvents.createdAt}) FROM ${loginMfaSendEvents} WHERE ${loginMfaSendEvents.accountId} = ${accountId}) AS account_last,
                (SELECT COUNT(*) FROM ${loginMfaSendEvents} WHERE ${loginMfaSendEvents.destinationHash} = ${destHash} AND ${loginMfaSendEvents.createdAt} > ${iso(at - 60 * 60 * 1000)}) AS destination_count,
                (SELECT MAX(${loginMfaSendEvents.createdAt}) FROM ${loginMfaSendEvents} WHERE ${loginMfaSendEvents.destinationHash} = ${destHash}) AS destination_last,
                (SELECT COUNT(*) FROM ${loginMfaSendEvents} WHERE ${loginMfaSendEvents.ipHash} = ${ipHash} AND ${loginMfaSendEvents.createdAt} > ${iso(at - 60 * 60 * 1000)}) AS ip_count
            `);
            const row = requireRow(limits[0]);
            if ([row.account_last, row.destination_last].some(t => t && at - new Date(t).getTime() < LOGIN_SEND_COOLDOWN_MS)
                || Number(row.account_count) >= LOGIN_SEND_PER_HOUR || Number(row.destination_count) >= LOGIN_SEND_PER_HOUR
                || Number(row.ip_count) >= LOGIN_SEND_PER_IP_PER_HOUR) {
                return res.status(429).json({ success: false, message: "Please wait before requesting another verification code." });
            }
            const code = generateAlphaNumericCode();
            codeHash = hmac(`login-mfa-code:${String(challenge.username).toLowerCase()}:${challengeHash}:${method}:${destination.toLowerCase()}:${code}`);
            const hourAgoIso = iso(at - 60 * 60 * 1000);
            try {
                await runBatch(db, [
                    db.delete(loginMfaSendEvents).where(lt(loginMfaSendEvents.createdAt, timestamp(iso(at - 2 * 24 * 60 * 60 * 1000)))),
                    db.insert(loginMfaSendEvents).values({ accountId, destinationHash: destHash, ipHash, createdAt: timestamp(nowIso) }),
                    db.update(loginTotpChallenges)
                        .set({
                            selectedMethod: method,
                            selectedDestinationHash: destHash,
                            codeHash,
                            codeExpiresAt: timestamp(iso(at + LOGIN_CODE_TTL_MS))
                        })
                        .where(and(
                            eq(loginTotpChallenges.tokenHash, challengeHash),
                            gt(loginTotpChallenges.expiresAt, timestamp(nowIso)),
                            lt(loginTotpChallenges.attempts, AUTHENTICATOR_ATTEMPT_LIMIT)
                        )),
                    guard(db, 1,
                        sql`(SELECT COUNT(*) FROM ${loginMfaSendEvents} WHERE ${loginMfaSendEvents.accountId} = ${accountId} AND ${loginMfaSendEvents.createdAt} > ${hourAgoIso}) <= ${LOGIN_SEND_PER_HOUR}`,
                        sql`(SELECT COUNT(*) FROM ${loginMfaSendEvents} WHERE ${loginMfaSendEvents.destinationHash} = ${destHash} AND ${loginMfaSendEvents.createdAt} > ${hourAgoIso}) <= ${LOGIN_SEND_PER_HOUR}`,
                        sql`(SELECT COUNT(*) FROM ${loginMfaSendEvents} WHERE ${loginMfaSendEvents.ipHash} = ${ipHash} AND ${loginMfaSendEvents.createdAt} > ${hourAgoIso}) <= ${LOGIN_SEND_PER_IP_PER_HOUR}`,
                        sql`EXISTS (SELECT 1 FROM ${loginTotpChallenges} WHERE ${loginTotpChallenges.tokenHash} = ${challengeHash} AND ${loginTotpChallenges.codeHash} = ${codeHash})`
                    )
                ]);
            } catch (error) {
                const after = await db.all<{ a: number; d: number; i: number }>(sql`SELECT
                    (SELECT COUNT(*) FROM ${loginMfaSendEvents} WHERE ${loginMfaSendEvents.accountId} = ${accountId} AND ${loginMfaSendEvents.createdAt} > ${hourAgoIso}) AS a,
                    (SELECT COUNT(*) FROM ${loginMfaSendEvents} WHERE ${loginMfaSendEvents.destinationHash} = ${destHash} AND ${loginMfaSendEvents.createdAt} > ${hourAgoIso}) AS d,
                    (SELECT COUNT(*) FROM ${loginMfaSendEvents} WHERE ${loginMfaSendEvents.ipHash} = ${ipHash} AND ${loginMfaSendEvents.createdAt} > ${hourAgoIso}) AS i
                `);
                const counts = after[0];
                if (!counts) throw error;
                if (Number(counts.a) > LOGIN_SEND_PER_HOUR || Number(counts.d) > LOGIN_SEND_PER_HOUR || Number(counts.i) > LOGIN_SEND_PER_IP_PER_HOUR) {
                    return res.status(429).json({ success: false, message: "Please wait before requesting another verification code." });
                }
                throw error;
            }

            if (method === "email") {
                const sent = await sender({ to: destination, ...loginMfaCodeEmail(code) });
                if (!sent?.ok) throw new Error("Email delivery failed");
            } else {
                const key = env?.TEXTBELT_API_KEY;
                if (!key) throw new Error("Phone unavailable");
                const sent = await sendTextbeltSms(env, fetchImpl, { phone: destination, message: `SpecialGo sign-in code: ${code}. Expires in 5 minutes.`, apiKey: key });
                if (!sent.ok) throw new Error("SMS delivery failed");
            }
            return res.json({ success: true, expiresInSeconds: 300 });
        } catch (error) {
            if (codeHash) {
                await db.update(loginTotpChallenges)
                    .set({ codeExpiresAt: timestamp(iso(now())) })
                    .where(and(eq(loginTotpChallenges.tokenHash, hashSessionToken(token)), eq(loginTotpChallenges.codeHash, codeHash)))
                    .run().catch(() => {});
            }
            logger.error?.("Login MFA code delivery failed:", method, errorName(error), errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to send the verification code right now." });
        }
    });

    app.post("/api/login/passkey-options", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const body = requestBody(req);
        const token = typeof body.challengeToken === "string" && /^[a-f0-9]{64}$/i.test(body.challengeToken) ? body.challengeToken : "";
        if (!token) return res.status(400).json({ success: false, message: "Invalid login challenge." });
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const challengeHash = hashSessionToken(token);
            const pending = await db.select({ accountId: loginTotpChallenges.accountId })
                .from(loginTotpChallenges)
                .innerJoin(accountTwoStepSettings, and(
                    eq(accountTwoStepSettings.accountId, loginTotpChallenges.accountId),
                    isNotNull(accountTwoStepSettings.enabledAt)
                ))
                .where(and(
                    eq(loginTotpChallenges.tokenHash, challengeHash),
                    gt(loginTotpChallenges.expiresAt, timestamp(nowIso)),
                    lt(loginTotpChallenges.attempts, AUTHENTICATOR_ATTEMPT_LIMIT)
                ))
                .get();
            if (!pending) return res.status(401).json({ success: false, restartLogin: true, message: "Sign in again to continue." });
            const passkeys = await db.select({ credentialId: accountPasskeys.credentialId, transports: accountPasskeys.transports })
                .from(accountPasskeys)
                .where(eq(accountPasskeys.accountId, pending.accountId));
            if (!passkeys.length) return res.status(409).json({ success: false, message: "No passkey is available for this account." });
            const options = await generateAuthenticationOptions({
                rpID: WEBAUTHN_RP_ID,
                timeout: 120_000,
                userVerification: "required",
                allowCredentials: passkeys.map(row => ({ id: row.credentialId, transports: toTransports(row.transports) }))
            });
            const updated = await db.update(loginTotpChallenges)
                .set({ selectedMethod: "passkey", webauthnChallenge: options.challenge })
                .where(and(eq(loginTotpChallenges.tokenHash, challengeHash), gt(loginTotpChallenges.expiresAt, timestamp(nowIso))))
                .run();
            if (!changesOf(updated)) return res.status(401).json({ success: false, restartLogin: true, message: "Sign in again to continue." });
            return res.json({ success: true, options });
        } catch (error) {
            logger.error?.("Login passkey options failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to start passkey verification right now." });
        }
    });

    app.post("/api/login/verify-authenticator", async (req, res) => {
        res.set("Cache-Control", "no-store");
        const body = requestBody(req);
        const token = typeof body.challengeToken === "string" && /^[a-f0-9]{64}$/i.test(body.challengeToken) ? body.challengeToken : "";
        let method = typeof body.method === "string" ? body.method : "";
        const code = typeof body.code === "string" ? body.code.trim() : "";
        const assertion = authenticationAssertion(body.assertion);
        if (!token) return res.status(400).json({ success: false, message: "Enter a valid verification challenge." });
        if (!method) method = normalizeAuthenticatorCode(code) ? "Authenticator" : "Recovery code";
        if (!["Authenticator", "Recovery code", "Email", "Phone", "Passkey"].includes(method)) {
            return res.status(400).json({ success: false, message: "Choose an available verification method." });
        }
        if (method === "Passkey" && (!assertion || assertion.type !== "public-key" || typeof assertion.id !== "string" || assertion.id !== assertion.rawId
            || typeof assertion.response?.clientDataJSON !== "string" || typeof assertion.response?.authenticatorData !== "string"
            || typeof assertion.response?.signature !== "string")) {
            return res.status(400).json({ success: false, message: "The passkey response is incomplete." });
        }
        if (method !== "Passkey" && !code) return res.status(400).json({ success: false, message: "Enter the verification code." });
        const challengeHash = hashSessionToken(token);
        const restart = () => res.status(401).json({ success: false, restartLogin: true, message: "The login verification challenge expired. Sign in again." });
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const row = await db.select({
                account_id: loginTotpChallenges.accountId,
                username: loginUsers.username,
                attempts: loginTotpChallenges.attempts,
                selected_method: loginTotpChallenges.selectedMethod,
                selected_destination_hash: loginTotpChallenges.selectedDestinationHash,
                code_hash: loginTotpChallenges.codeHash,
                code_expires_at: loginTotpChallenges.codeExpiresAt,
                webauthn_challenge: loginTotpChallenges.webauthnChallenge,
                username_key: loginUsers.usernameKey,
                security_revision: loginUsers.securityRevision,
                session_epoch: loginUsers.sessionEpoch,
                status: loginUsers.status,
                secret_ciphertext: accountTotp.secretCiphertext,
                secret_iv: accountTotp.secretIv,
                secret_tag: accountTotp.secretTag,
                authenticator_enabled_at: sql`${accountTotp.enabledAt}`.mapWith(accountTotp.enabledAt).as("authenticator_enabled_at"),
                last_used_step: accountTotp.lastUsedStep,
                recovery_enabled_at: sql`${accountRecoveryCodeSets.enabledAt}`.mapWith(accountRecoveryCodeSets.enabledAt).as("recovery_enabled_at"),
                recovery_disabled_at: accountRecoveryCodeSets.disabledAt
            })
                .from(loginTotpChallenges)
                .innerJoin(loginUsers, eq(loginUsers.accountId, loginTotpChallenges.accountId))
                .innerJoin(accountTwoStepSettings, and(
                    eq(accountTwoStepSettings.accountId, loginTotpChallenges.accountId),
                    isNotNull(accountTwoStepSettings.enabledAt)
                ))
                .leftJoin(accountTotp, eq(accountTotp.accountId, loginTotpChallenges.accountId))
                .leftJoin(accountRecoveryCodeSets, eq(accountRecoveryCodeSets.accountId, loginTotpChallenges.accountId))
                .where(and(
                    eq(loginTotpChallenges.tokenHash, challengeHash),
                    gt(loginTotpChallenges.expiresAt, timestamp(nowIso)),
                    lt(loginTotpChallenges.attempts, AUTHENTICATOR_ATTEMPT_LIMIT)
                ))
                .limit(1)
                .get();
            if (!row || row.status !== "active") return restart();
            const accountId = row.account_id;
            if (await accountRecentMfaFailures(accountId, iso(at - AUTHENTICATOR_FAILURE_WINDOW_MS)) >= AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT) {
                res.set("Retry-After", String(Math.ceil(AUTHENTICATOR_FAILURE_WINDOW_MS / 1000)));
                return res.status(429).json({ success: false, message: "Too many incorrect verification attempts. Please wait." });
            }

            // Method-specific conditional "consume" statements; exactly one applies.
            const writes: BatchItem[] = [];
            let verifyMethod: string | null = null; // which consume statement must change 1 row
            if (method === "Authenticator" && row.authenticator_enabled_at && /^\d{6}$/.test(code)) {
                const step = findMatchingTotpStep(decryptAuthenticatorSecret(env, row), code, at, 1);
                const last = row.last_used_step === null || row.last_used_step === undefined ? null : Number(row.last_used_step);
                if (step !== null && (last === null || step > last)) {
                    writes.push(db.update(accountTotp)
                        .set({ lastUsedStep: step })
                        .where(and(
                            eq(accountTotp.accountId, accountId),
                            isNotNull(accountTotp.enabledAt),
                            or(isNull(accountTotp.lastUsedStep), lt(accountTotp.lastUsedStep, step))
                        )));
                    verifyMethod = "Authenticator";
                }
            } else if (method === "Recovery code" && row.recovery_enabled_at && !row.recovery_disabled_at) {
                const normalized = normalizeRecoveryCode(code);
                if (normalized) {
                    const hash = hmac(recoveryCodeHmacValue(row.username, normalized));
                    const found = await db.select({ id: accountRecoveryCodes.id })
                        .from(accountRecoveryCodes)
                        .where(and(
                            eq(accountRecoveryCodes.accountId, accountId),
                            eq(accountRecoveryCodes.codeHash, hash),
                            isNull(accountRecoveryCodes.usedAt)
                        ))
                        .limit(1)
                        .get();
                    if (found) {
                        writes.push(db.update(accountRecoveryCodes)
                            .set({ usedAt: timestamp(nowIso) })
                            .where(and(
                                eq(accountRecoveryCodes.id, Number(found.id)),
                                eq(accountRecoveryCodes.accountId, accountId),
                                isNull(accountRecoveryCodes.usedAt)
                            )));
                        verifyMethod = "Recovery code";
                    }
                }
            } else if ((method === "Email" || method === "Phone") && row.selected_method === method.toLowerCase() && row.code_hash && row.code_expires_at
                && new Date(row.code_expires_at).getTime() > at) {
                const targets = await getRecoveryCodeVerificationTargets(db, accountId, nowIso);
                const kind = method.toLowerCase();
                const candidates: [string, string][] = method === "Email" ? targets.emails.map((email): [string, string] => [kind, email]) : (targets.phone ? [[kind, targets.phone]] : []);
                for (const [k, destination] of candidates) {
                    const destinationHash = hmac(`login-mfa-target:${k}:${destination.toLowerCase()}`);
                    if (!safeHexEqual(destinationHash, row.selected_destination_hash)) continue;
                    const expected = hmac(`login-mfa-code:${String(row.username).toLowerCase()}:${challengeHash}:${k}:${destination.toLowerCase()}:${code.toUpperCase()}`);
                    if (safeHexEqual(expected, row.code_hash)) {
                        verifyMethod = method;
                        break;
                    }
                }
            } else if (method === "Passkey" && row.selected_method === "passkey" && row.webauthn_challenge) {
                if (!assertion) throw new Error("The passkey response is incomplete.");
                const stored = await db.select({
                    credential_id: accountPasskeys.credentialId,
                    public_key: accountPasskeys.publicKey,
                    counter: accountPasskeys.counter,
                    transports: accountPasskeys.transports
                })
                    .from(accountPasskeys)
                    .where(and(eq(accountPasskeys.accountId, accountId), eq(accountPasskeys.credentialId, assertion.id)))
                    .limit(1)
                    .get();
                if (stored) {
                    try {
                        const auth = await verifyAuthenticationResponse({
                            response: assertion,
                            expectedChallenge: row.webauthn_challenge,
                            expectedOrigin: WEBAUTHN_AUTHENTICATION_ORIGINS,
                            expectedRPID: WEBAUTHN_RP_ID,
                            credential: {
                                id: stored.credential_id,
                                publicKey: new Uint8Array(stored.public_key),
                                counter: Number(stored.counter),
                                transports: toTransports(stored.transports)
                            },
                            requireUserVerification: true
                        });
                        if (auth.verified && auth.authenticationInfo?.userVerified) {
                            writes.push(db.update(accountPasskeys)
                                .set({ counter: auth.authenticationInfo.newCounter })
                                .where(and(
                                    eq(accountPasskeys.accountId, accountId),
                                    eq(accountPasskeys.credentialId, stored.credential_id),
                                    eq(accountPasskeys.counter, Number(stored.counter))
                                )));
                            verifyMethod = "Passkey";
                        }
                    } catch (error) {
                        logger.warn?.("Login passkey response rejected:", errorMessage(error));
                    }
                }
            }

            if (!verifyMethod) {
                await db.update(loginTotpChallenges)
                    .set({ attempts: sql`${loginTotpChallenges.attempts} + 1`, lastAttemptAt: timestamp(nowIso) })
                    .where(eq(loginTotpChallenges.tokenHash, challengeHash))
                    .run();
                return res.status(401).json({ success: false, message: "The verification code or passkey is invalid, expired, or already used." });
            }

            const session = sessionAuth.newSessionInsert(row, req, at);
            try {
                await runBatch(db, [
                    ...writes,
                    db.delete(loginTotpChallenges).where(eq(loginTotpChallenges.tokenHash, challengeHash)),
                    db.delete(loginSessions).where(lte(loginSessions.expiresAt, timestamp(nowIso))),
                    session.statement,
                    guard(db, 1,
                        sql`NOT EXISTS (SELECT 1 FROM ${loginTotpChallenges} WHERE ${loginTotpChallenges.tokenHash} = ${challengeHash})`,
                        sql`EXISTS (SELECT 1 FROM ${loginSessions} WHERE ${loginSessions.tokenHash} = ${hashSessionToken(session.token)})`
                    )
                ]);
            } catch (error) {
                // Consume statement matched 0 rows (code/step/counter already used) or the
                // challenge vanished: same 401 as a wrong code, attempt already counted.
                logger.warn?.("Login MFA verification batch rejected:", errorMessage(error));
                return res.status(401).json({ success: false, message: "The verification code or passkey is invalid, expired, or already used." });
            }
            setSessionCookie(res, session.token);
            return res.json({ success: true, message: "Login success", expiresAt: session.expiresAtIso });
        } catch (error) {
            logger.error?.("Login MFA verification failed:", errorName(error), errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to verify your sign-in method right now." });
        }
    });
}

export { usernameIdentityKey, getSessionUserAgent, SESSION_COOKIE_NAME };
