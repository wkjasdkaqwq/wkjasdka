// Account security management endpoints ported from script/render/server.js:
//   authenticator 3350-4160, two-step 3472-3560, recovery codes 3562-3900,
//   passkeys 4162-4556, phone number 1930-2179.
//
// D1 rewrites: Render serialized these operations with advisory locks
// (account-authenticator / phone-account / recovery-action) inside FOR UPDATE
// transactions. D1 batches are serialized transactions, so the same guarantee
// is obtained by making every write conditional on the state read before it
// (compare-and-swap on setup_attempts, last_used_step, counter, used_at,
// challenge consumption) and guarding the batch with postconditions.
import crypto from "node:crypto";
import QRCode from "qrcode";
import { generateRegistrationOptions, generateAuthenticationOptions, verifyRegistrationResponse, verifyAuthenticationResponse } from "@simplewebauthn/server";
import type { AuthenticatorTransportFuture, RegistrationResponseJSON, AuthenticationResponseJSON } from "@simplewebauthn/server";
import type { Express, Request } from "express";
import { and, asc, desc, eq, gt, isNotNull, isNull, lt, lte, ne, or, sql, type SQL } from "drizzle-orm";
import {
    getClientIp,
    generateAlphaNumericCode,
    hashSessionToken,
    safeHexEqual
} from "../lib/account-security.ts";
import { createResendSender, securityCodeEmail } from "../lib/mail.ts";
import {
    AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT,
    AUTHENTICATOR_ATTEMPT_LIMIT,
    AUTHENTICATOR_FAILURE_WINDOW_MS,
    AUTHENTICATOR_SETUP_TTL_MS,
    RECOVERY_CODE_COUNT,
    WEBAUTHN_CHALLENGE_TTL_MS,
    buildOtpAuthUri,
    classifyTextbeltRejection,
    createPhoneChallengeId,
    decryptAuthenticatorSecret,
    decryptRecoveryCode,
    encryptAuthenticatorSecret,
    encryptRecoveryCode,
    findMatchingTotpStep,
    generateRecoveryCode,
    generateTotpSecret,
    iso,
    maskPhoneNumber,
    normalizeAlphaNumericCode,
    normalizeAuthenticatorCode,
    normalizeE164Phone,
    normalizeSessionDeviceName,
    normalizeRecoveryCode,
    recoveryCodeHmacValue,
    sendTextbeltSms
} from "../lib/security.ts";
import type { EncryptedSecurityFields } from "../lib/security.ts";
import { normalizeRegistrationEmail } from "../lib/account-security.ts";
import {
    getRecoveryCodeStatus,
    getRecoveryCodeVerificationTargets,
    getTwoStepAvailableMethods,
    otherFactorExists,
    usableEmailSql,
    type Instant,
    type TwoStepMethod
} from "../lib/two-step.ts";
import { WEBAUTHN_AUTHENTICATION_ORIGINS, WEBAUTHN_REGISTRATION_ORIGIN, WEBAUTHN_RP_ID } from "./login.ts";
import { changesOf, guard, runBatch, type BatchItem } from "../db/db.ts";
import {
    accountEmailPreferences,
    accountPasskeys,
    accountPasskeyAuthenticationChallenges,
    accountPasskeyRegistrationChallenges,
    accountPhoneNumbers,
    accountPhonePendingOtps,
    accountPhoneSendEvents,
    accountPhoneSendReservations,
    accountRecoveryActionOtps,
    accountRecoveryActionSendEvents,
    accountRecoveryCodes,
    accountRecoveryCodeSets,
    accountTotp,
    accountTwoStepSettings,
    accountWebauthnUsers,
    loginSessions,
    loginTotpChallenges,
    loginUsers,
    verifiedEmails
} from "../db/schema.ts";
import type { AppDeps } from "../types.ts";

export { otherFactorExists } from "../lib/two-step.ts";

type AuthenticatorRow = typeof accountTotp.$inferSelect;
type AuthenticatorFailureRow = Pick<AuthenticatorRow, "managementFailedAttempts" | "managementFailureWindowStartedAt">;
type RecoveryActionOtp = typeof accountRecoveryActionOtps.$inferSelect;
type StoredAuthenticationPasskey = Pick<typeof accountPasskeys.$inferSelect, "credentialId" | "publicKey" | "counter" | "transports">;
type RecoveryAction = "generate" | "disable" | "two_step_enable" | "two_step_disable";
type VerificationMethod = "email" | "phone";
interface RecoveryActionError {
    status: number;
    message: string;
}
type RecoveryActionValidation =
    | { error: RecoveryActionError }
    | { consume: BatchItem };

const AUTHENTICATOR_TRANSPORTS: readonly AuthenticatorTransportFuture[] = ["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"];

// Timestamp customType reads Date; use the same ISO wire value on write.
const dateOf = (instant: string): Date => new Date(instant);

function encryptedAuthenticatorFields(row: AuthenticatorRow): EncryptedSecurityFields {
    return {
        secret_ciphertext: row.secretCiphertext,
        secret_iv: row.secretIv,
        secret_tag: row.secretTag
    };
}

function encryptedRecoveryFields(row: Pick<typeof accountRecoveryCodes.$inferSelect, "codeCiphertext" | "codeIv" | "codeTag">): EncryptedSecurityFields {
    return {
        code_ciphertext: row.codeCiphertext,
        code_iv: row.codeIv,
        code_tag: row.codeTag
    };
}

function isAuthenticatorTransport(value: unknown): value is AuthenticatorTransportFuture {
    return typeof value === "string" && AUTHENTICATOR_TRANSPORTS.some(transport => transport === value);
}

function isVerificationMethod(value: string): value is VerificationMethod {
    return value === "email" || value === "phone";
}

function isRecoveryAction(value: string): value is "generate" | "disable" {
    return value === "generate" || value === "disable";
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Keep compatibility with the JSON representation accepted by the former
// database adapter; the current schema adapter already supplies string[].
const toTransports = (value: string[] | string | null | undefined): AuthenticatorTransportFuture[] => {
    if (Array.isArray(value)) return value.filter(isAuthenticatorTransport);
    try {
        const parsed: unknown = JSON.parse(value || "[]");
        return Array.isArray(parsed) ? parsed.filter(isAuthenticatorTransport) : [];
    } catch {
        return [];
    }
};

function isRegistrationResponse(value: unknown): value is RegistrationResponseJSON {
    // These are the existing route validation rules, not additional WebAuthn
    // validation: the library validates all remaining response fields.
    if (!isRecord(value) || !isRecord(value.response)) return false;
    return value.type === "public-key" && typeof value.id === "string"
        && typeof value.response.clientDataJSON === "string"
        && typeof value.response.attestationObject === "string";
}

function isAuthenticationResponse(value: unknown): value is AuthenticationResponseJSON {
    if (!isRecord(value) || !isRecord(value.response)) return false;
    return value.type === "public-key" && typeof value.id === "string" && typeof value.rawId === "string"
        && value.id === value.rawId && typeof value.response.clientDataJSON === "string"
        && typeof value.response.authenticatorData === "string" && typeof value.response.signature === "string";
}

// Error objects are the values thrown by the database, crypto and HTTP helpers;
// keep their original diagnostic fields without widening them to `any`.
function errorName(error: unknown): string | undefined {
    return isRecord(error) && typeof error.name === "string" ? error.name : undefined;
}

function errorMessage(error: unknown): string | undefined {
    return isRecord(error) && typeof error.message === "string" ? error.message : undefined;
}

function isAbortError(error: unknown): boolean {
    return errorName(error) === "AbortError";
}

// "At least one available two-step factor exists" as a SQL expression.
function anyFactorExists(accountId: string, now: Instant): SQL {
    return sql`EXISTS (SELECT 1 FROM ${accountTotp} WHERE ${accountTotp.accountId} = ${accountId} AND ${accountTotp.enabledAt} IS NOT NULL)
           OR EXISTS (SELECT 1 FROM ${accountRecoveryCodeSets} JOIN ${accountRecoveryCodes} ON ${accountRecoveryCodes.accountId} = ${accountRecoveryCodeSets.accountId} AND ${accountRecoveryCodes.usedAt} IS NULL WHERE ${accountRecoveryCodeSets.accountId} = ${accountId} AND ${accountRecoveryCodeSets.enabledAt} IS NOT NULL AND ${accountRecoveryCodeSets.disabledAt} IS NULL)
           OR EXISTS (SELECT 1 FROM ${accountPasskeys} WHERE ${accountPasskeys.accountId} = ${accountId})
           OR EXISTS (SELECT 1 FROM ${verifiedEmails} LEFT JOIN ${accountEmailPreferences} ON ${accountEmailPreferences.accountId} = ${verifiedEmails.accountId} AND ${accountEmailPreferences.emailKey} = ${verifiedEmails.emailKey} WHERE ${verifiedEmails.accountId} = ${accountId} AND ${usableEmailSql(now)})
           OR EXISTS (SELECT 1 FROM ${accountPhoneNumbers} WHERE ${accountPhoneNumbers.accountId} = ${accountId} AND ${accountPhoneNumbers.verifiedAt} IS NOT NULL)`;
}

function isAuthenticatorManagementLocked(row: AuthenticatorFailureRow | null | undefined, at: number): boolean {
    const attempts = Number(row?.managementFailedAttempts || 0);
    const windowStartedAt = row?.managementFailureWindowStartedAt ? row.managementFailureWindowStartedAt.getTime() : NaN;
    return attempts >= AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT && Number.isFinite(windowStartedAt) && windowStartedAt > at - AUTHENTICATOR_FAILURE_WINDOW_MS;
}

function managementRetryAfterSeconds(row: AuthenticatorFailureRow | null | undefined, at: number): number {
    const windowStartedAt = row?.managementFailureWindowStartedAt ? row.managementFailureWindowStartedAt.getTime() : NaN;
    const remainingMs = Number.isFinite(windowStartedAt) ? Math.max(1000, windowStartedAt + AUTHENTICATOR_FAILURE_WINDOW_MS - at) : AUTHENTICATOR_FAILURE_WINDOW_MS;
    return Math.ceil(remainingMs / 1000);
}

export function registerAccountMfaRoutes(app: Express, deps: AppDeps): void {
    const { db, ensureSchema, hmac, env, logger = console, now = () => Date.now(), sessionAuth, fetchImpl = globalThis.fetch } = deps;
    const { requireSession, requireRecentSecurityVerification } = sessionAuth;
    const sender = deps.sendEmail || createResendSender(env, fetchImpl);

    function smsConfigured() { return Boolean(env?.TEXTBELT_API_KEY); }
    function emailConfigured() { return Boolean((env?.RESEND_API_KEY || "").trim() && (env?.RESEND_FROM_EMAIL || "").trim()); }

    async function sessionCurrent(req: Request, nowIso: string): Promise<boolean> {
        const session = req.loginSession!; // set by requireSession
        const result = await db.select({ one: sql<number>`1` }).from(loginSessions)
            .where(and(
                eq(loginSessions.tokenHash, session.token_hash),
                eq(loginSessions.accountId, session.account_id),
                gt(loginSessions.expiresAt, dateOf(nowIso)),
                isNull(loginSessions.revokedAt)
            )).limit(1);
        return result.length === 1;
    }

    async function deliver({ method, destination, code, subject, intro, smsIntro }: {
        method: string;
        destination: string;
        code: string;
        subject: string;
        intro: string;
        smsIntro: string;
    }): Promise<string | null> {
        if (method === "email") {
            const sent = await sender({ to: destination, ...securityCodeEmail(code, subject, intro) });
            return sent?.ok ? null : "email";
        }
        const apiKey = env.TEXTBELT_API_KEY;
        if (!apiKey) return "phone-unavailable";
        const sent = await sendTextbeltSms(env, fetchImpl, { phone: destination, message: `SpecialGo ${smsIntro}: ${code}. It expires in 5 minutes. Do not share it.`, apiKey });
        return sent.ok ? null : `phone:${sent.reason}`;
    }

    // --- shared recovery-action OTP (server.js 3746-3794) ---

    async function loadRecoveryActionOtp(accountId: string): Promise<RecoveryActionOtp | undefined> {
        return db.select().from(accountRecoveryActionOtps).where(eq(accountRecoveryActionOtps.accountId, accountId)).get();
    }

    /** Validate and atomically reserve the pending OTP attempt; returns { error } or { consume }. */
    async function validateRecoveryActionOtp(
        challenge: RecoveryActionOtp | undefined,
        req: Request,
        expectedAction: RecoveryAction,
        method: VerificationMethod,
        destinationForMethod: string,
        code: string,
        at: number
    ): Promise<RecoveryActionValidation> {
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        if (!challenge) return { error: { status: 400, message: "Request a new verification code to continue." } };
        if (challenge.consumedAt || challenge.expiresAt.getTime() <= at
            || Number(challenge.attempts) >= 5 || challenge.sessionTokenHash !== session.token_hash
            || challenge.action !== expectedAction || challenge.method !== method
            || (method === "email" && String(challenge.destination).toLowerCase() !== destinationForMethod)) {
            return { error: { status: 400, message: "The verification code is invalid or expired. Request a new code." } };
        }
        const nowIso = iso(at);
        const reservation = await db.update(accountRecoveryActionOtps)
            .set({ attempts: sql`${accountRecoveryActionOtps.attempts} + 1` })
            .where(and(
                eq(accountRecoveryActionOtps.accountId, accountId),
                eq(accountRecoveryActionOtps.codeHash, challenge.codeHash),
                eq(accountRecoveryActionOtps.sessionTokenHash, session.token_hash),
                eq(accountRecoveryActionOtps.action, expectedAction),
                eq(accountRecoveryActionOtps.method, method),
                isNull(accountRecoveryActionOtps.consumedAt),
                gt(accountRecoveryActionOtps.expiresAt, dateOf(nowIso)),
                lt(accountRecoveryActionOtps.attempts, 5)
            )).run();
        if (changesOf(reservation) !== 1) {
            return { error: { status: 400, message: "The verification code is invalid or expired. Request a new code." } };
        }
        const expectedHash = hmac(`recovery-action-otp:${String(session.username).toLowerCase()}:${session.token_hash}:${expectedAction}:${method}:${String(challenge.destination).toLowerCase()}:${code}`);
        if (!safeHexEqual(challenge.codeHash, expectedHash)) {
            const current = await db.select({ attempts: accountRecoveryActionOtps.attempts })
                .from(accountRecoveryActionOtps).where(and(
                    eq(accountRecoveryActionOtps.accountId, accountId),
                    eq(accountRecoveryActionOtps.codeHash, challenge.codeHash)
                )).get();
            const attempts = Number(current?.attempts ?? 5);
            return {
                error: attempts >= 5
                    ? { status: 429, message: "Too many incorrect codes. Request a new verification code." }
                    : { status: 400, message: "The verification code is incorrect. Please try again." }
            };
        }
        return {
            consume: db.update(accountRecoveryActionOtps).set({ consumedAt: dateOf(iso(at)) })
                .where(and(
                    eq(accountRecoveryActionOtps.accountId, accountId),
                    eq(accountRecoveryActionOtps.codeHash, challenge.codeHash),
                    eq(accountRecoveryActionOtps.sessionTokenHash, session.token_hash),
                    eq(accountRecoveryActionOtps.action, expectedAction),
                    eq(accountRecoveryActionOtps.method, method),
                    isNull(accountRecoveryActionOtps.consumedAt),
                    gt(accountRecoveryActionOtps.expiresAt, dateOf(nowIso)),
                    lte(accountRecoveryActionOtps.attempts, 5)
                ))
        };
    }

    // --- authenticator ---

    for (const path of ["/api/account/authenticator", "/api/account/authenticator/status"]) {
        app.get(path, requireSession, ...(path.endsWith("/status") ? [] : [requireRecentSecurityVerification]), async (req, res) => {
            res.set("Cache-Control", "no-store");
            try {
                const session = req.loginSession!; // set by requireSession
                const row = await db.select({ enabledAt: accountTotp.enabledAt }).from(accountTotp)
                    .where(eq(accountTotp.accountId, session.account_id)).get();
                const enabledAt = row?.enabledAt || null;
                return res.status(200).json({ success: true, enabled: Boolean(enabledAt), enabledAt });
            } catch (error) {
                logger.error?.("Authenticator status request failed:", errorName(error));
                return res.status(503).json({ success: false, message: "Unable to load authenticator status right now." });
            }
        });
    }

    app.post("/api/account/authenticator/setup", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
            const row = await db.select().from(accountTotp).where(eq(accountTotp.accountId, accountId)).get();
            if (row?.enabledAt) return res.status(409).json({ success: false, message: "An authenticator is already enabled." });
            if (isAuthenticatorManagementLocked(row, at)) {
                res.set("Retry-After", String(managementRetryAfterSeconds(row, at)));
                return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
            }
            let secret: string;
            let expiresAtIso: string;
            if (row?.setupExpiresAt && row.setupExpiresAt.getTime() > at && Number(row.setupAttempts) < AUTHENTICATOR_ATTEMPT_LIMIT) {
                secret = decryptAuthenticatorSecret(env, encryptedAuthenticatorFields(row));
                expiresAtIso = row.setupExpiresAt.toISOString();
            } else {
                secret = generateTotpSecret();
                const encrypted = encryptAuthenticatorSecret(env, secret);
                expiresAtIso = iso(at + AUTHENTICATOR_SETUP_TTL_MS);
                try {
                    await runBatch(db, [
                        db.insert(accountTotp).values({
                            accountId,
                            secretCiphertext: encrypted.ciphertext,
                            secretIv: encrypted.iv,
                            secretTag: encrypted.tag,
                            enabledAt: null,
                            setupExpiresAt: dateOf(expiresAtIso),
                            setupAttempts: 0,
                            lastUsedStep: null,
                            createdAt: dateOf(nowIso)
                        }).onConflictDoUpdate({
                            target: accountTotp.accountId,
                            set: {
                                secretCiphertext: encrypted.ciphertext,
                                secretIv: encrypted.iv,
                                secretTag: encrypted.tag,
                                enabledAt: null,
                                setupExpiresAt: dateOf(expiresAtIso),
                                setupAttempts: 0,
                                lastUsedStep: null
                            },
                            setWhere: isNull(accountTotp.enabledAt)
                        }),
                        guard(db, 1, sql`EXISTS (SELECT 1 FROM ${accountTotp} WHERE ${accountTotp.accountId} = ${accountId} AND ${accountTotp.enabledAt} IS NULL AND ${accountTotp.setupExpiresAt} = ${expiresAtIso})`)
                    ]);
                } catch {
                    return res.status(409).json({ success: false, message: "An authenticator is already enabled." });
                }
            }
            const otpauthUri = buildOtpAuthUri({ issuer: "SpecialGo", accountName: session.username, secret });
            const svg = await QRCode.toString(otpauthUri, { type: "svg", errorCorrectionLevel: "M", margin: 2, width: 260 });
            const qrDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
            return res.status(200).json({ success: true, secret, qrDataUrl, expiresAt: expiresAtIso });
        } catch (error) {
            logger.error?.("Authenticator setup failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to start authenticator setup right now." });
        }
    });

    app.post("/api/account/authenticator/cancel-setup", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        try {
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
            const row = await db.select().from(accountTotp).where(eq(accountTotp.accountId, accountId)).get();
            if (row?.enabledAt) return res.status(409).json({ success: false, message: "An enabled authenticator cannot be cancelled as setup." });
            if (isAuthenticatorManagementLocked(row, at)) {
                res.set("Retry-After", String(managementRetryAfterSeconds(row, at)));
                return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
            }
            if (!row) return res.status(200).json({ success: true, cancelled: false });
            const encrypted = encryptAuthenticatorSecret(env, generateTotpSecret());
            const cancelled = await db.update(accountTotp).set({
                secretCiphertext: encrypted.ciphertext,
                secretIv: encrypted.iv,
                secretTag: encrypted.tag,
                setupExpiresAt: null,
                setupAttempts: 0,
                lastUsedStep: null
            }).where(and(eq(accountTotp.accountId, accountId), isNull(accountTotp.enabledAt))).run();
            return res.status(200).json({ success: true, cancelled: changesOf(cancelled) === 1 });
        } catch (error) {
            logger.error?.("Authenticator setup cancellation failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to cancel authenticator setup right now." });
        }
    });

    app.post("/api/account/authenticator/enable", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const code = normalizeAuthenticatorCode(body.code);
        if (!code) return res.status(400).json({ success: false, message: "Enter the current 6-digit authenticator code." });
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
            const row = await db.select().from(accountTotp).where(and(
                eq(accountTotp.accountId, accountId),
                isNull(accountTotp.enabledAt),
                gt(accountTotp.setupExpiresAt, dateOf(nowIso))
            )).limit(1).get();
            if (!row) return res.status(409).json({ success: false, message: "Authenticator setup has expired. Start setup again." });
            if (isAuthenticatorManagementLocked(row, at)) {
                res.set("Retry-After", String(managementRetryAfterSeconds(row, at)));
                return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
            }
            if (Number(row.setupAttempts) >= AUTHENTICATOR_ATTEMPT_LIMIT) {
                return res.status(409).json({ success: false, message: "Authenticator setup has expired. Start setup again." });
            }
            const windowStartIso = iso(at - AUTHENTICATOR_FAILURE_WINDOW_MS);
            const reservation = await db.update(accountTotp).set({
                setupAttempts: sql`${accountTotp.setupAttempts} + 1`,
                managementFailedAttempts: sql`CASE WHEN ${accountTotp.managementFailureWindowStartedAt} IS NULL
                    OR ${accountTotp.managementFailureWindowStartedAt} <= ${windowStartIso} THEN 1 ELSE ${accountTotp.managementFailedAttempts} + 1 END`,
                managementFailureWindowStartedAt: sql`CASE WHEN ${accountTotp.managementFailureWindowStartedAt} IS NULL
                    OR ${accountTotp.managementFailureWindowStartedAt} <= ${windowStartIso} THEN ${nowIso} ELSE ${accountTotp.managementFailureWindowStartedAt} END`
            }).where(and(
                eq(accountTotp.accountId, accountId),
                isNull(accountTotp.enabledAt),
                gt(accountTotp.setupExpiresAt, dateOf(nowIso)),
                lt(accountTotp.setupAttempts, AUTHENTICATOR_ATTEMPT_LIMIT),
                eq(accountTotp.secretCiphertext, row.secretCiphertext),
                or(
                    isNull(accountTotp.managementFailureWindowStartedAt),
                    lte(accountTotp.managementFailureWindowStartedAt, dateOf(windowStartIso)),
                    lt(accountTotp.managementFailedAttempts, AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT)
                )
            )).run();
            if (changesOf(reservation) !== 1) {
                const current = await db.select().from(accountTotp).where(eq(accountTotp.accountId, accountId)).get();
                if (isAuthenticatorManagementLocked(current, at)) {
                    res.set("Retry-After", String(managementRetryAfterSeconds(current, at)));
                    return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
                }
                return res.status(409).json({ success: false, message: "Authenticator setup has expired. Start setup again." });
            }
            const matchedStep = findMatchingTotpStep(decryptAuthenticatorSecret(env, encryptedAuthenticatorFields(row)), code, at, 1);
            if (matchedStep === null) {
                const failure = await db.select({
                    managementFailedAttempts: accountTotp.managementFailedAttempts,
                    managementFailureWindowStartedAt: accountTotp.managementFailureWindowStartedAt
                }).from(accountTotp).where(eq(accountTotp.accountId, accountId)).get();
                if (Number(failure?.managementFailedAttempts) >= AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT) {
                    res.set("Retry-After", String(managementRetryAfterSeconds(failure, at)));
                    return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
                }
                return res.status(400).json({ success: false, message: "That code is incorrect or has expired. Try the current code from your authenticator app." });
            }
            try {
                await runBatch(db, [
                    db.update(accountTotp).set({
                        enabledAt: dateOf(nowIso),
                        setupExpiresAt: null,
                        setupAttempts: 0,
                        managementFailedAttempts: 0,
                        managementFailureWindowStartedAt: null,
                        lastUsedStep: matchedStep
                    }).where(and(
                        eq(accountTotp.accountId, accountId),
                        isNull(accountTotp.enabledAt),
                        gt(accountTotp.setupExpiresAt, dateOf(nowIso)),
                        eq(accountTotp.secretCiphertext, row.secretCiphertext)
                    )),
                    guard(db, 1, sql`EXISTS (SELECT 1 FROM ${accountTotp} WHERE ${accountTotp.accountId} = ${accountId} AND ${accountTotp.enabledAt} = ${nowIso})`)
                ]);
            } catch {
                return res.status(409).json({ success: false, message: "Authenticator setup changed. Please try again." });
            }
            return res.status(200).json({ success: true, enabled: true, enabledAt: nowIso });
        } catch (error) {
            logger.error?.("Authenticator enable failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to enable your authenticator right now." });
        }
    });

    app.post("/api/account/authenticator/disable", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const code = normalizeAuthenticatorCode(body.code);
        if (!code) return res.status(400).json({ success: false, message: "Enter the current 6-digit authenticator code." });
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
            const row = await db.select().from(accountTotp).where(and(
                eq(accountTotp.accountId, accountId),
                isNotNull(accountTotp.enabledAt)
            )).limit(1).get();
            if (!row) return res.status(409).json({ success: false, message: "No authenticator is currently enabled." });
            if (isAuthenticatorManagementLocked(row, at)) {
                res.set("Retry-After", String(managementRetryAfterSeconds(row, at)));
                return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
            }
            const windowStartIso = iso(at - AUTHENTICATOR_FAILURE_WINDOW_MS);
            const reservation = await db.update(accountTotp).set({
                managementFailedAttempts: sql`CASE WHEN ${accountTotp.managementFailureWindowStartedAt} IS NULL
                    OR ${accountTotp.managementFailureWindowStartedAt} <= ${windowStartIso} THEN 1 ELSE ${accountTotp.managementFailedAttempts} + 1 END`,
                managementFailureWindowStartedAt: sql`CASE WHEN ${accountTotp.managementFailureWindowStartedAt} IS NULL
                    OR ${accountTotp.managementFailureWindowStartedAt} <= ${windowStartIso} THEN ${nowIso} ELSE ${accountTotp.managementFailureWindowStartedAt} END`
            }).where(and(
                eq(accountTotp.accountId, accountId),
                isNotNull(accountTotp.enabledAt),
                eq(accountTotp.secretCiphertext, row.secretCiphertext),
                or(
                    isNull(accountTotp.managementFailureWindowStartedAt),
                    lte(accountTotp.managementFailureWindowStartedAt, dateOf(windowStartIso)),
                    lt(accountTotp.managementFailedAttempts, AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT)
                )
            )).run();
            if (changesOf(reservation) !== 1) {
                const current = await db.select().from(accountTotp).where(eq(accountTotp.accountId, accountId)).get();
                res.set("Retry-After", String(managementRetryAfterSeconds(current, at)));
                return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
            }
            const matchedStep = findMatchingTotpStep(decryptAuthenticatorSecret(env, encryptedAuthenticatorFields(row)), code, at, 1);
            const last = row.lastUsedStep === null || row.lastUsedStep === undefined ? null : Number(row.lastUsedStep);
            if (matchedStep === null || (last !== null && matchedStep <= last)) {
                const failure = await db.select({
                    managementFailedAttempts: accountTotp.managementFailedAttempts,
                    managementFailureWindowStartedAt: accountTotp.managementFailureWindowStartedAt
                }).from(accountTotp).where(eq(accountTotp.accountId, accountId)).get();
                if (Number(failure?.managementFailedAttempts) >= AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT) {
                    res.set("Retry-After", String(managementRetryAfterSeconds(failure, at)));
                    return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
                }
                return res.status(400).json({ success: false, message: "That code is incorrect, expired, or has already been used." });
            }
            const others = otherFactorExists("Authenticator", accountId, nowIso, null);
            try {
                await runBatch(db, [
                    db.delete(loginTotpChallenges).where(eq(loginTotpChallenges.accountId, accountId)),
                    db.delete(accountTotp).where(and(
                        eq(accountTotp.accountId, accountId),
                        isNotNull(accountTotp.enabledAt),
                        or(
                            sql`NOT EXISTS (SELECT 1 FROM ${accountTwoStepSettings} WHERE ${accountTwoStepSettings.accountId} = ${accountId} AND ${accountTwoStepSettings.enabledAt} IS NOT NULL)`,
                            others
                        )
                    )),
                    guard(db, 1, sql`NOT EXISTS (SELECT 1 FROM ${accountTotp} WHERE ${accountTotp.accountId} = ${accountId})`)
                ]);
            } catch {
                return res.status(409).json({ success: false, message: "Add another available verification method before disabling your authenticator." });
            }
            return res.status(200).json({ success: true, enabled: false });
        } catch (error) {
            logger.error?.("Authenticator disable failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to disable your authenticator right now." });
        }
    });

    // --- two-step ---

    app.get("/api/account/two-step/summary", requireSession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            const session = req.loginSession!; // set by requireSession
            const state = await db.select({ enabledAt: accountTwoStepSettings.enabledAt }).from(accountTwoStepSettings)
                .where(eq(accountTwoStepSettings.accountId, session.account_id)).get();
            return res.json({ success: true, enabled: Boolean(state?.enabledAt) });
        } catch (error) {
            logger.error?.("Two-step summary request failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to load two-step verification status right now." });
        }
    });

    app.get("/api/account/two-step/status", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            const session = req.loginSession!; // set by requireSession
            const [state, factors] = await Promise.all([
                db.select({ enabledAt: accountTwoStepSettings.enabledAt }).from(accountTwoStepSettings)
                    .where(eq(accountTwoStepSettings.accountId, session.account_id)).get(),
                getTwoStepAvailableMethods(db, session.account_id, iso(now()))
            ]);
            const enabledAt = state?.enabledAt || null;
            const verificationMethods = [
                ...(factors.targets.emails.length ? ["Email"] : []),
                ...(factors.targets.phone ? ["Phone"] : [])
            ];
            return res.json({ success: true, enabled: Boolean(enabledAt), enabledAt, availableMethods: factors.methods, verificationMethods });
        } catch (error) {
            logger.error?.("Two-step status request failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to load two-step verification status right now." });
        }
    });

    app.post("/api/account/two-step/send-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        const action = body.action === "enable" ? "two_step_enable" : body.action === "disable" ? "two_step_disable" : "";
        const method = String(body.method || "").toLowerCase();
        if (!action || !isVerificationMethod(method)) return res.status(400).json({ success: false, message: "Choose a valid verification method." });
        if ((method === "email" && !emailConfigured()) || (method === "phone" && !smsConfigured())) {
            return res.status(503).json({ success: false, message: "This verification method is temporarily unavailable." });
        }
        let codeHash: string | null = null;
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) return res.status(409).json({ success: false, message: "Your account or session changed." });
            const targets = await getRecoveryCodeVerificationTargets(db, accountId, nowIso);
            const destination = method === "email" ? targets.emails[0] : targets.phone;
            if (!destination) return res.status(409).json({ success: false, message: "No currently available email or verified phone matches this method." });
            const targetHash = hmac(`recovery-action-target:${method}:${destination.toLowerCase()}`);
            const ipHash = hmac(`recovery-action-ip:${getClientIp(req)}`);
            const code = generateAlphaNumericCode();
            codeHash = hmac(`recovery-action-otp:${String(session.username).toLowerCase()}:${session.token_hash}:${action}:${method}:${destination.toLowerCase()}:${code}`);
            const hourAgoIso = iso(at - 60 * 60 * 1000);
            const limit = await db.select({
                acct: sql<number>`(SELECT COUNT(*) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.accountId} = ${accountId} AND ${accountRecoveryActionSendEvents.createdAt} > ${hourAgoIso})`,
                acctLast: sql<Date | string | null>`(SELECT MAX(${accountRecoveryActionSendEvents.createdAt}) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.accountId} = ${accountId})`,
                target: sql<number>`(SELECT COUNT(*) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.targetHash} = ${targetHash} AND ${accountRecoveryActionSendEvents.createdAt} > ${hourAgoIso})`,
                targetLast: sql<Date | string | null>`(SELECT MAX(${accountRecoveryActionSendEvents.createdAt}) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.targetHash} = ${targetHash})`,
                ip: sql<number>`(SELECT COUNT(*) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.ipHash} = ${ipHash} AND ${accountRecoveryActionSendEvents.createdAt} > ${hourAgoIso})`
            }).from(loginUsers).where(eq(loginUsers.accountId, accountId)).limit(1).get();
            if ([limit?.acctLast, limit?.targetLast].some(t => t && at - new Date(t).getTime() < 60_000)
                || Number(limit?.acct) >= 5 || Number(limit?.target) >= 5 || Number(limit?.ip) >= 20) {
                return res.status(429).json({ success: false, message: "Please wait before requesting another verification code." });
            }
            try {
                await runBatch(db, [
                    db.insert(accountRecoveryActionSendEvents).values({ accountId, targetHash, ipHash, createdAt: dateOf(nowIso) }),
                    db.insert(accountRecoveryActionOtps).select(
                        sql`SELECT ${accountId}, ${session.token_hash}, ${action}, ${method}, ${destination}, ${codeHash}, 0, ${nowIso}, ${iso(at + 5 * 60_000)}, NULL
                              WHERE EXISTS (SELECT 1 FROM ${loginSessions} WHERE ${loginSessions.tokenHash} = ${session.token_hash} AND ${loginSessions.accountId} = ${accountId} AND ${loginSessions.expiresAt} > ${nowIso})`
                    ).onConflictDoUpdate({
                        target: accountRecoveryActionOtps.accountId,
                        set: {
                            sessionTokenHash: session.token_hash,
                            action,
                            method,
                            destination,
                            codeHash,
                            attempts: 0,
                            createdAt: dateOf(nowIso),
                            expiresAt: dateOf(iso(at + 5 * 60_000)),
                            consumedAt: null
                        }
                    }),
                    guard(db, 1,
                        sql`(SELECT COUNT(*) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.accountId} = ${accountId} AND ${accountRecoveryActionSendEvents.createdAt} > ${hourAgoIso}) <= 5`,
                        sql`(SELECT COUNT(*) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.targetHash} = ${targetHash} AND ${accountRecoveryActionSendEvents.createdAt} > ${hourAgoIso}) <= 5`,
                        sql`(SELECT COUNT(*) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.ipHash} = ${ipHash} AND ${accountRecoveryActionSendEvents.createdAt} > ${hourAgoIso}) <= 20`,
                        sql`EXISTS (SELECT 1 FROM ${accountRecoveryActionOtps} WHERE ${accountRecoveryActionOtps.accountId} = ${accountId} AND ${accountRecoveryActionOtps.codeHash} = ${codeHash})`
                    )
                ]);
            } catch (error) {
                const after = await db.select({ c: sql<number>`COUNT(*)` }).from(accountRecoveryActionSendEvents)
                    .where(and(eq(accountRecoveryActionSendEvents.accountId, accountId), gt(accountRecoveryActionSendEvents.createdAt, dateOf(hourAgoIso)))).get();
                if (Number(after?.c) > 5) return res.status(429).json({ success: false, message: "Please wait before requesting another verification code." });
                throw error;
            }
            const failure = await deliver({
                method, destination, code,
                subject: "Your SpecialGo security verification code", intro: "verification code",
                smsIntro: "verification code"
            });
            if (failure) throw new Error(`Delivery failed (${failure})`);
            return res.json({ success: true, method: method === "email" ? "Email" : "Phone", expiresInSeconds: 300 });
        } catch (error) {
            if (codeHash) {
                await db.update(accountRecoveryActionOtps).set({ expiresAt: dateOf(iso(now())) })
                    .where(and(eq(accountRecoveryActionOtps.accountId, session.account_id), eq(accountRecoveryActionOtps.codeHash, codeHash)))
                    .run().catch(() => {});
            }
            logger.error?.("Two-step code delivery failed:", method, errorName(error), errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to send the verification code right now." });
        }
    });

    app.post("/api/account/two-step/confirm", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        const action = body.action === "enable" ? "two_step_enable" : body.action === "disable" ? "two_step_disable" : "";
        const method = String(body.method || "").toLowerCase();
        const code = normalizeAlphaNumericCode(body.code);
        if (!action || !isVerificationMethod(method) || !code) return res.status(400).json({ success: false, message: "Enter the verification code." });
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const challenge = await loadRecoveryActionOtp(accountId);
            if (!challenge || challenge.sessionTokenHash !== session.token_hash) {
                return res.status(400).json({ success: false, message: "The verification code is invalid or expired." });
            }
            const validation = await validateRecoveryActionOtp(
                challenge, req, action, method, String(challenge.destination).toLowerCase(), code, at
            );
            if ("error" in validation) {
                const status = validation.error.status === 400 ? 401 : validation.error.status;
                return res.status(status).json({ success: false, message: validation.error.message });
            }
            const targets = await getRecoveryCodeVerificationTargets(db, accountId, nowIso);
            if (method === "email" && !targets.emails.some(e => e.toLowerCase() === String(challenge.destination).toLowerCase())) {
                return res.status(409).json({ success: false, message: "This email is no longer available for account verification." });
            }
            if (method === "phone" && targets.phone !== challenge.destination) {
                return res.status(409).json({ success: false, message: "This phone is no longer available for account verification." });
            }
            const factors = anyFactorExists(accountId, nowIso);
            const factorsStandalone = anyFactorExists(accountId, nowIso);
            const setting = action === "two_step_enable"
                ? db.insert(accountTwoStepSettings).select(
                    sql`SELECT ${accountId}, ${nowIso}, ${nowIso} WHERE (${factors})`
                ).onConflictDoUpdate({
                    target: accountTwoStepSettings.accountId,
                    set: { enabledAt: dateOf(nowIso), updatedAt: dateOf(nowIso) }
                })
                : db.update(accountTwoStepSettings).set({ enabledAt: null, updatedAt: dateOf(nowIso) })
                    .where(and(eq(accountTwoStepSettings.accountId, accountId), factors));
            const noFactorsMessage = action === "two_step_enable"
                ? "Add at least one available verification method before enabling two-step verification."
                : "Keep at least one available verification method.";
            const consume = validation.consume;
            // Render checks getTwoStepAvailableMethods() before the write; factors cannot
            // be removed concurrently without passing this same check, and D1 serializes
            // batches, so a pre-check plus a changes()-guard on the OTP consume is enough.
            const available = await db.select({ one: sql<number>`1` }).from(loginUsers)
                .where(and(eq(loginUsers.accountId, accountId), factorsStandalone)).limit(1);
            if (!available.length) {
                return res.status(409).json({ success: false, message: noFactorsMessage });
            }
            try {
                await runBatch(db, [
                    setting,
                    consume,
                    guard(db, 1)
                ]);
            } catch {
                return res.status(400).json({ success: false, message: "The verification code is invalid or expired." });
            }
            const state = await db.select({ enabledAt: accountTwoStepSettings.enabledAt }).from(accountTwoStepSettings)
                .where(eq(accountTwoStepSettings.accountId, accountId)).get();
            return res.json({ success: true, enabled: Boolean(state?.enabledAt), enabledAt: state?.enabledAt || null });
        } catch (error) {
            logger.error?.("Two-step setting update failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to update two-step verification right now." });
        }
    });

    // --- recovery codes ---

    app.get("/api/account/recovery-codes/verification-methods", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            const session = req.loginSession!; // set by requireSession
            const targets = await getRecoveryCodeVerificationTargets(db, session.account_id, iso(now()));
            const methods: ({ method: "email"; email: string; label: string } | { method: "phone"; label: string })[] = targets.emails.map(email => ({ method: "email", email, label: `Email · ${email}` }));
            if (targets.phone) methods.push({ method: "phone", label: `Phone · ${maskPhoneNumber(targets.phone)}` });
            return res.status(200).json({ success: true, methods });
        } catch (error) {
            logger.error?.("Recovery action verification methods failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to load verification methods right now." });
        }
    });

    app.post("/api/account/recovery-codes/send-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        const action = typeof body.action === "string" ? body.action : "";
        const method = String(body.method || "").toLowerCase();
        const email = method === "email" ? normalizeRegistrationEmail(body.email) : "";
        if (!isRecoveryAction(action) || !isVerificationMethod(method) || (method === "email" && !email)) {
            return res.status(400).json({ success: false, message: "Choose a valid recovery code action and verification method." });
        }
        if ((method === "phone" && !smsConfigured()) || (method === "email" && !emailConfigured())) {
            return res.status(503).json({ success: false, message: method === "phone" ? "Phone verification is temporarily unavailable." : "Email verification is not configured yet." });
        }
        let codeHash: string | null = null;
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
            const targets = await getRecoveryCodeVerificationTargets(db, accountId, nowIso);
            const destination = method === "email" ? (targets.emails.find(candidate => candidate.toLowerCase() === email) || null) : targets.phone;
            if (!destination) return res.status(409).json({ success: false, message: "This verification method is no longer available for your account." });
            const targetHash = hmac(`recovery-action-target:${method}:${destination.toLowerCase()}`);
            const ipHash = hmac(`recovery-action-ip:${getClientIp(req)}`);
            const code = generateAlphaNumericCode();
            codeHash = hmac(`recovery-action-otp:${String(session.username).toLowerCase()}:${session.token_hash}:${action}:${method}:${destination.toLowerCase()}:${code}`);
            const hourAgoIso = iso(at - 60 * 60 * 1000);
            const limit = await db.select({
                accountHour: sql<number>`(SELECT COUNT(*) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.accountId} = ${accountId} AND ${accountRecoveryActionSendEvents.createdAt} > ${hourAgoIso})`,
                accountLast: sql<Date | string | null>`(SELECT MAX(${accountRecoveryActionSendEvents.createdAt}) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.accountId} = ${accountId})`,
                targetHour: sql<number>`(SELECT COUNT(*) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.targetHash} = ${targetHash} AND ${accountRecoveryActionSendEvents.createdAt} > ${hourAgoIso})`,
                targetLast: sql<Date | string | null>`(SELECT MAX(${accountRecoveryActionSendEvents.createdAt}) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.targetHash} = ${targetHash})`,
                ipHour: sql<number>`(SELECT COUNT(*) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.ipHash} = ${ipHash} AND ${accountRecoveryActionSendEvents.createdAt} > ${hourAgoIso})`
            }).from(loginUsers).where(eq(loginUsers.accountId, accountId)).limit(1).get();
            if ([limit?.accountLast, limit?.targetLast].some(v => v && at - new Date(v).getTime() < 60_000)
                || Number(limit?.accountHour) >= 5 || Number(limit?.targetHour) >= 5 || Number(limit?.ipHour) >= 20) {
                return res.status(429).json({ success: false, message: "Please wait before requesting another verification code.", retryAfterSeconds: 60 });
            }
            try {
                await runBatch(db, [
                    db.delete(accountRecoveryActionSendEvents).where(lt(accountRecoveryActionSendEvents.createdAt, dateOf(iso(at - 2 * 24 * 60 * 60 * 1000)))),
                    db.insert(accountRecoveryActionSendEvents).values({ accountId, targetHash, ipHash, createdAt: dateOf(nowIso) }),
                    db.insert(accountRecoveryActionOtps).select(
                        sql`SELECT ${accountId}, ${session.token_hash}, ${action}, ${method}, ${destination}, ${codeHash}, 0, ${nowIso}, ${iso(at + 5 * 60_000)}, NULL
                              WHERE EXISTS (SELECT 1 FROM ${loginSessions} WHERE ${loginSessions.tokenHash} = ${session.token_hash} AND ${loginSessions.accountId} = ${accountId} AND ${loginSessions.expiresAt} > ${nowIso})`
                    ).onConflictDoUpdate({
                        target: accountRecoveryActionOtps.accountId,
                        set: {
                            sessionTokenHash: session.token_hash,
                            action,
                            method,
                            destination,
                            codeHash,
                            attempts: 0,
                            createdAt: dateOf(nowIso),
                            expiresAt: dateOf(iso(at + 5 * 60_000)),
                            consumedAt: null
                        }
                    }),
                    guard(db, 1,
                        sql`(SELECT COUNT(*) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.accountId} = ${accountId} AND ${accountRecoveryActionSendEvents.createdAt} > ${hourAgoIso}) <= 5`,
                        sql`(SELECT COUNT(*) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.targetHash} = ${targetHash} AND ${accountRecoveryActionSendEvents.createdAt} > ${hourAgoIso}) <= 5`,
                        sql`(SELECT COUNT(*) FROM ${accountRecoveryActionSendEvents} WHERE ${accountRecoveryActionSendEvents.ipHash} = ${ipHash} AND ${accountRecoveryActionSendEvents.createdAt} > ${hourAgoIso}) <= 20`,
                        sql`EXISTS (SELECT 1 FROM ${accountRecoveryActionOtps} WHERE ${accountRecoveryActionOtps.accountId} = ${accountId} AND ${accountRecoveryActionOtps.codeHash} = ${codeHash})`
                    )
                ]);
            } catch (error) {
                const after = await db.select({ c: sql<number>`COUNT(*)` }).from(accountRecoveryActionSendEvents)
                    .where(and(eq(accountRecoveryActionSendEvents.accountId, accountId), gt(accountRecoveryActionSendEvents.createdAt, dateOf(hourAgoIso)))).get();
                if (Number(after?.c) > 5) return res.status(429).json({ success: false, message: "Please wait before requesting another verification code.", retryAfterSeconds: 60 });
                throw error;
            }
            const failure = await deliver({
                method, destination, code,
                subject: "Your SpecialGo recovery code security code", intro: "verification code", smsIntro: "verification code"
            });
            if (failure) throw new Error(`Delivery failed (${failure})`);
            return res.status(200).json({
                success: true, action, method,
                destination: method === "email" ? destination : maskPhoneNumber(destination),
                expiresInSeconds: 300, retryAfterSeconds: 60
            });
        } catch (error) {
            if (codeHash) {
                await db.update(accountRecoveryActionOtps).set({ expiresAt: dateOf(iso(now())) })
                    .where(and(eq(accountRecoveryActionOtps.accountId, session.account_id), eq(accountRecoveryActionOtps.codeHash, codeHash)))
                    .run().catch(() => {});
            }
            logger.error?.("Recovery action verification code delivery failed:", method, errorName(error));
            return res.status(503).json({ success: false, message: method === "phone" ? "Unable to send the verification code right now." : "Unable to send the verification email right now." });
        }
    });

    app.get("/api/account/recovery-codes/status", requireSession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            const session = req.loginSession!; // set by requireSession
            const status = await getRecoveryCodeStatus(db, session.account_id);
            return res.status(200).json({ success: true, ...status });
        } catch (error) {
            logger.error?.("Recovery code overview request failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to load recovery code status right now." });
        }
    });

    app.get("/api/account/recovery-codes", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            const session = req.loginSession!; // set by requireSession
            const accountId = session.account_id;
            const status = await getRecoveryCodeStatus(db, accountId);
            let codes: string[] = [];
            let usedCodes: boolean[] = [];
            if (status.enabled) {
                const result = await db.select({
                    codeCiphertext: accountRecoveryCodes.codeCiphertext,
                    codeIv: accountRecoveryCodes.codeIv,
                    codeTag: accountRecoveryCodes.codeTag,
                    usedAt: accountRecoveryCodes.usedAt
                }).from(accountRecoveryCodes).where(eq(accountRecoveryCodes.accountId, accountId))
                    .orderBy(asc(accountRecoveryCodes.createdAt), asc(accountRecoveryCodes.id));
                codes = result.map(row => decryptRecoveryCode(env, encryptedRecoveryFields(row)));
                usedCodes = result.map(row => row.usedAt !== null && row.usedAt !== undefined);
            }
            return res.status(200).json({ success: true, ...status, codes, usedCodes });
        } catch (error) {
            logger.error?.("Recovery code status request failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to load recovery codes right now." });
        }
    });

    async function recoveryActionGuard(req: Request, expectedAction: "generate" | "disable"): Promise<RecoveryActionValidation> {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const session = req.loginSession!; // set by requireSession
        const method = String(body.method || "").toLowerCase();
        const code = normalizeAlphaNumericCode(body.code);
        const email = method === "email" ? normalizeRegistrationEmail(body.email) : "";
        if (!isVerificationMethod(method) || !code || (method === "email" && !email)) {
            return { error: { status: 400, message: "Enter the 5-character verification code." } };
        }
        const at = now();
        const challenge = await loadRecoveryActionOtp(session.account_id);
        const validation = await validateRecoveryActionOtp(challenge, req, expectedAction, method, email, code, at);
        if ("error" in validation) return { error: validation.error };
        const targets = await getRecoveryCodeVerificationTargets(db, session.account_id, iso(at));
        const stillAvailable = method === "email"
            ? targets.emails.some(c => c.toLowerCase() === String(challenge?.destination).toLowerCase())
            : targets.phone === challenge?.destination;
        if (!stillAvailable) return { error: { status: 409, message: "This verification method is no longer available for your account." } };
        return { consume: validation.consume };
    }

    app.post("/api/account/recovery-codes/generate", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const codes = new Set<string>();
            while (codes.size < RECOVERY_CODE_COUNT) codes.add(generateRecoveryCode());
            if (!await sessionCurrent(req, nowIso)) return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
            const gated = await recoveryActionGuard(req, "generate");
            if ("error" in gated) return res.status(gated.error.status).json({ success: false, message: gated.error.message });
            const inserts = [...codes].map(code => {
                const normalized = normalizeRecoveryCode(code);
                const encrypted = encryptRecoveryCode(env, code);
                return db.insert(accountRecoveryCodes).values({
                    accountId,
                    codeHash: hmac(recoveryCodeHmacValue(session.username, normalized)),
                    codeCiphertext: encrypted.ciphertext,
                    codeIv: encrypted.iv,
                    codeTag: encrypted.tag,
                    createdAt: dateOf(nowIso)
                });
            });
            try {
                await runBatch(db, [
                    db.delete(accountRecoveryCodes).where(eq(accountRecoveryCodes.accountId, accountId)),
                    db.insert(accountRecoveryCodeSets).values({ accountId, enabledAt: dateOf(nowIso), disabledAt: null, updatedAt: dateOf(nowIso) })
                        .onConflictDoUpdate({
                            target: accountRecoveryCodeSets.accountId,
                            set: { enabledAt: dateOf(nowIso), disabledAt: null, updatedAt: dateOf(nowIso) }
                        }),
                    ...inserts,
                    gated.consume,
                    guard(db, 1,
                        sql`(SELECT COUNT(*) FROM ${accountRecoveryCodes} WHERE ${accountRecoveryCodes.accountId} = ${accountId}) = ${RECOVERY_CODE_COUNT}`,
                        sql`EXISTS (SELECT 1 FROM ${accountRecoveryCodeSets} WHERE ${accountRecoveryCodeSets.accountId} = ${accountId} AND ${accountRecoveryCodeSets.enabledAt} = ${nowIso} AND ${accountRecoveryCodeSets.disabledAt} IS NULL)`,
                        sql`EXISTS (SELECT 1 FROM ${accountRecoveryActionOtps} WHERE ${accountRecoveryActionOtps.accountId} = ${accountId} AND ${accountRecoveryActionOtps.consumedAt} IS NOT NULL)`
                    )
                ]);
            } catch (error) {
                logger.warn?.("Recovery code generation batch rejected:", errorMessage(error));
                return res.status(400).json({ success: false, message: "The verification code has expired. Request a new code." });
            }
            return res.status(200).json({
                success: true, enabled: true, enabledAt: nowIso,
                totalCount: RECOVERY_CODE_COUNT, usedCount: 0, availableCount: RECOVERY_CODE_COUNT,
                codes: [...codes]
            });
        } catch (error) {
            logger.error?.("Recovery code generation failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to generate recovery codes right now." });
        }
    });

    app.post("/api/account/recovery-codes/disable", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
            const gated = await recoveryActionGuard(req, "disable");
            if ("error" in gated) return res.status(gated.error.status).json({ success: false, message: gated.error.message });
            const others = otherFactorExists("Recovery code", accountId, nowIso, null);
            try {
                await runBatch(db, [
                    db.update(accountRecoveryCodeSets).set({ disabledAt: dateOf(nowIso), updatedAt: dateOf(nowIso) })
                        .where(and(
                            eq(accountRecoveryCodeSets.accountId, accountId),
                            isNotNull(accountRecoveryCodeSets.enabledAt),
                            isNull(accountRecoveryCodeSets.disabledAt),
                            or(
                                sql`NOT EXISTS (SELECT 1 FROM ${accountTwoStepSettings} WHERE ${accountTwoStepSettings.accountId} = ${accountId} AND ${accountTwoStepSettings.enabledAt} IS NOT NULL)`,
                                others
                            )
                        )),
                    guard(db, 1, sql`EXISTS (SELECT 1 FROM ${accountRecoveryCodeSets} WHERE ${accountRecoveryCodeSets.accountId} = ${accountId} AND ${accountRecoveryCodeSets.enabledAt} IS NOT NULL AND ${accountRecoveryCodeSets.disabledAt} = ${nowIso})`),
                    gated.consume,
                    guard(db, 1, sql`EXISTS (SELECT 1 FROM ${accountRecoveryActionOtps} WHERE ${accountRecoveryActionOtps.accountId} = ${accountId} AND ${accountRecoveryActionOtps.consumedAt} IS NOT NULL)`)
                ]);
            } catch {
                return res.status(409).json({ success: false, message: "Add another available verification method before disabling recovery codes." });
            }
            return res.status(200).json({ success: true, enabled: false });
        } catch (error) {
            logger.error?.("Recovery code disable failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to disable recovery codes right now." });
        }
    });

    // --- passkeys ---

    app.get("/api/account/passkeys", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            const session = req.loginSession!; // set by requireSession
            const result = await db.select({
                credentialId: accountPasskeys.credentialId,
                displayName: accountPasskeys.displayName,
                deviceType: accountPasskeys.deviceType,
                backedUp: accountPasskeys.backedUp,
                createdAt: accountPasskeys.createdAt
            }).from(accountPasskeys).where(eq(accountPasskeys.accountId, session.account_id))
                .orderBy(desc(accountPasskeys.createdAt), asc(accountPasskeys.credentialId));
            return res.status(200).json({
                success: true,
                passkeys: result.map(p => ({
                    credentialId: p.credentialId,
                    displayName: p.displayName,
                    deviceType: p.deviceType,
                    backedUp: Boolean(p.backedUp),
                    createdAt: p.createdAt
                }))
            });
        } catch (error) {
            logger.error?.("Passkey list request failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to load your passkeys right now." });
        }
    });

    app.patch("/api/account/passkeys/:credentialId", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const session = req.loginSession!; // set by requireSession
        const credentialId = String(req.params.credentialId ?? "");
        const displayName = normalizeSessionDeviceName(body.displayName);
        if (!/^[A-Za-z0-9_-]{1,2048}$/.test(credentialId)) return res.status(400).json({ success: false, message: "Invalid passkey identifier." });
        if (!displayName) return res.status(400).json({ success: false, message: "Enter a passkey name of 1 to 48 characters." });
        try {
            const result = await db.update(accountPasskeys).set({ displayName })
                .where(and(eq(accountPasskeys.accountId, session.account_id), eq(accountPasskeys.credentialId, credentialId))).run();
            if (changesOf(result) !== 1) return res.status(404).json({ success: false, message: "Passkey not found." });
            return res.status(200).json({ success: true, passkey: { credentialId, displayName } });
        } catch (error) {
            logger.error?.("Passkey rename request failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to rename this passkey right now." });
        }
    });

    app.delete("/api/account/passkeys/:credentialId", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const session = req.loginSession!; // set by requireSession
        const credentialId = String(req.params.credentialId ?? "");
        if (!/^[A-Za-z0-9_-]{1,2048}$/.test(credentialId)) return res.status(400).json({ success: false, message: "Invalid passkey identifier." });
        try {
            const others = otherFactorExists("Passkey", session.account_id, iso(now()), credentialId);
            try {
                await runBatch(db, [
                    db.delete(accountPasskeys).where(and(
                        eq(accountPasskeys.accountId, session.account_id),
                        eq(accountPasskeys.credentialId, credentialId),
                        or(
                            sql`NOT EXISTS (SELECT 1 FROM ${accountTwoStepSettings} WHERE ${accountTwoStepSettings.accountId} = ${session.account_id} AND ${accountTwoStepSettings.enabledAt} IS NOT NULL)`,
                            others
                        )
                    )),
                    guard(db, 1)
                ]);
            } catch {
                const exists = await db.select({ one: sql<number>`1` }).from(accountPasskeys)
                    .where(and(eq(accountPasskeys.accountId, session.account_id), eq(accountPasskeys.credentialId, credentialId))).limit(1);
                if (!exists.length) return res.status(404).json({ success: false, message: "Passkey not found." });
                return res.status(409).json({ success: false, message: "Add another available verification method before deleting your last passkey." });
            }
            return res.status(200).json({ success: true });
        } catch (error) {
            logger.error?.("Passkey deletion request failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to delete this passkey right now." });
        }
    });

    app.post("/api/account/passkeys/registration-options", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            const session = req.loginSession!; // set by requireSession
            const accountId = session.account_id;
            const username = session.username;
            const nowIso = iso(now());
            await db.insert(accountWebauthnUsers).values({
                accountId,
                userId: crypto.randomBytes(32).toString("base64url"),
                createdAt: dateOf(nowIso)
            }).onConflictDoNothing({ target: accountWebauthnUsers.accountId }).run();
            const user = await db.select({ userId: accountWebauthnUsers.userId }).from(accountWebauthnUsers)
                .where(eq(accountWebauthnUsers.accountId, accountId)).limit(1).get();
            if (!user) throw new Error("Could not load the account's WebAuthn user handle.");
            const existing = await db.select({ credentialId: accountPasskeys.credentialId, transports: accountPasskeys.transports })
                .from(accountPasskeys).where(eq(accountPasskeys.accountId, accountId));
            const options = await generateRegistrationOptions({
                rpName: "SpecialGo",
                rpID: WEBAUTHN_RP_ID,
                userID: Buffer.from(user.userId, "base64url"),
                userName: username,
                userDisplayName: username,
                challenge: crypto.randomBytes(32),
                timeout: 120_000,
                attestationType: "none",
                excludeCredentials: existing.map(p => ({ id: p.credentialId, transports: toTransports(p.transports) })),
                authenticatorSelection: {
                    authenticatorAttachment: "platform",
                    residentKey: "required",
                    requireResidentKey: true,
                    userVerification: "required"
                }
            });
            await runBatch(db, [
                db.delete(accountPasskeyRegistrationChallenges).where(or(
                    sql`${accountPasskeyRegistrationChallenges.expiresAt} <= ${nowIso}`,
                    and(
                        eq(accountPasskeyRegistrationChallenges.accountId, accountId),
                        eq(accountPasskeyRegistrationChallenges.sessionTokenHash, session.token_hash)
                    )
                )),
                db.insert(accountPasskeyRegistrationChallenges).values({
                    challenge: options.challenge,
                    accountId,
                    sessionTokenHash: session.token_hash,
                    createdAt: dateOf(nowIso),
                    expiresAt: dateOf(iso(now() + WEBAUTHN_CHALLENGE_TTL_MS))
                })
            ]);
            return res.status(200).json({ success: true, options });
        } catch (error) {
            logger.error?.("Passkey registration options failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to start passkey creation right now." });
        }
    });

    app.post("/api/account/passkeys/register", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const session = req.loginSession!; // set by requireSession
        if (!isRegistrationResponse(body.credential)) {
            return res.status(400).json({ success: false, message: "The passkey registration response is incomplete." });
        }
        const response = body.credential;
        let challenge: string;
        try {
            const pending = await db.select({ challenge: accountPasskeyRegistrationChallenges.challenge })
                .from(accountPasskeyRegistrationChallenges)
                .where(and(
                    eq(accountPasskeyRegistrationChallenges.accountId, session.account_id),
                    eq(accountPasskeyRegistrationChallenges.sessionTokenHash, session.token_hash),
                    gt(accountPasskeyRegistrationChallenges.expiresAt, dateOf(iso(now())))
                )).orderBy(desc(accountPasskeyRegistrationChallenges.createdAt)).limit(1).get();
            if (!pending) return res.status(400).json({ success: false, message: "Passkey setup expired. Please try again." });
            challenge = pending.challenge;
            // Single use: deleting the challenge before verification keeps Render's
            // behaviour (a replayed response finds no challenge).
            await db.delete(accountPasskeyRegistrationChallenges).where(eq(accountPasskeyRegistrationChallenges.challenge, challenge)).run();
        } catch (error) {
            logger.error?.("Passkey registration challenge lookup failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to verify passkey setup right now." });
        }
        try {
            const verification = await verifyRegistrationResponse({
                response,
                expectedChallenge: challenge,
                expectedOrigin: WEBAUTHN_REGISTRATION_ORIGIN,
                expectedRPID: WEBAUTHN_RP_ID,
                requireUserVerification: true
            });
            if (!verification.verified || !verification.registrationInfo) {
                return res.status(400).json({ success: false, message: "The authenticator could not verify this passkey." });
            }
            const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
            const nowIso = iso(now());
            await db.insert(accountPasskeys).values({
                credentialId: credential.id,
                accountId: session.account_id,
                publicKey: Buffer.from(credential.publicKey),
                counter: credential.counter,
                transports: toTransports(credential.transports || []),
                deviceType: credentialDeviceType,
                backedUp: credentialBackedUp,
                displayName: "Passkey",
                createdAt: dateOf(nowIso)
            }).onConflictDoNothing({ target: accountPasskeys.credentialId }).run();
            const passkey = await db.select({
                credentialId: accountPasskeys.credentialId,
                displayName: accountPasskeys.displayName,
                deviceType: accountPasskeys.deviceType,
                backedUp: accountPasskeys.backedUp,
                createdAt: accountPasskeys.createdAt
            }).from(accountPasskeys).where(eq(accountPasskeys.credentialId, credential.id)).get();
            if (!passkey) return res.status(409).json({ success: false, message: "This passkey is already registered." });
            return res.status(201).json({
                success: true,
                passkey: {
                    credentialId: passkey.credentialId,
                    displayName: passkey.displayName,
                    deviceType: passkey.deviceType,
                    backedUp: Boolean(passkey.backedUp),
                    createdAt: passkey.createdAt
                }
            });
        } catch (error) {
            logger.warn?.("Passkey registration response rejected:", errorMessage(error));
            return res.status(400).json({ success: false, message: "Passkey creation could not be verified. Please try again." });
        }
    });

    app.post("/api/account/passkeys/authentication-options", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            const session = req.loginSession!; // set by requireSession
            const accountId = session.account_id;
            const passkeys = await db.select({ credentialId: accountPasskeys.credentialId, transports: accountPasskeys.transports })
                .from(accountPasskeys).where(eq(accountPasskeys.accountId, accountId)).orderBy(desc(accountPasskeys.createdAt));
            if (passkeys.length === 0) return res.status(200).json({ success: true, noPasskeys: true });
            const options = await generateAuthenticationOptions({
                rpID: WEBAUTHN_RP_ID,
                timeout: 120_000,
                userVerification: "required",
                challenge: crypto.randomBytes(32),
                allowCredentials: passkeys.map(p => ({ id: p.credentialId, transports: toTransports(p.transports) }))
            });
            const at = now();
            const nowIso = iso(at);
            await runBatch(db, [
                db.delete(accountPasskeyAuthenticationChallenges).where(or(
                    sql`${accountPasskeyAuthenticationChallenges.expiresAt} <= ${nowIso}`,
                    and(
                        eq(accountPasskeyAuthenticationChallenges.accountId, accountId),
                        eq(accountPasskeyAuthenticationChallenges.sessionTokenHash, session.token_hash)
                    )
                )),
                db.insert(accountPasskeyAuthenticationChallenges).values({
                    challenge: options.challenge,
                    accountId,
                    sessionTokenHash: session.token_hash,
                    createdAt: dateOf(nowIso),
                    expiresAt: dateOf(iso(at + WEBAUTHN_CHALLENGE_TTL_MS))
                })
            ]);
            return res.status(200).json({ success: true, options });
        } catch (error) {
            logger.error?.("Passkey authentication options failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to start passkey verification right now." });
        }
    });

    app.post("/api/account/passkeys/authenticate", requireSession, requireRecentSecurityVerification, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const body = (req.body ?? {}) as Record<string, unknown>;
        const session = req.loginSession!; // set by requireSession
        if (!isAuthenticationResponse(body.credential)) {
            return res.status(400).json({ success: false, message: "The passkey verification response is incomplete." });
        }
        const response = body.credential;
        let challenge: string;
        let passkey: StoredAuthenticationPasskey;
        try {
            const pending = await db.select({ challenge: accountPasskeyAuthenticationChallenges.challenge })
                .from(accountPasskeyAuthenticationChallenges)
                .where(and(
                    eq(accountPasskeyAuthenticationChallenges.accountId, session.account_id),
                    eq(accountPasskeyAuthenticationChallenges.sessionTokenHash, session.token_hash),
                    gt(accountPasskeyAuthenticationChallenges.expiresAt, dateOf(iso(now())))
                )).orderBy(desc(accountPasskeyAuthenticationChallenges.createdAt)).limit(1).get();
            if (!pending) return res.status(400).json({ success: false, message: "Passkey verification expired. Please try again." });
            challenge = pending.challenge;
            await db.delete(accountPasskeyAuthenticationChallenges).where(eq(accountPasskeyAuthenticationChallenges.challenge, challenge)).run();
            const stored = await db.select({
                credentialId: accountPasskeys.credentialId,
                publicKey: accountPasskeys.publicKey,
                counter: accountPasskeys.counter,
                transports: accountPasskeys.transports
            }).from(accountPasskeys).where(and(
                eq(accountPasskeys.accountId, session.account_id),
                eq(accountPasskeys.credentialId, response.id)
            )).limit(1).get();
            if (!stored) return res.status(400).json({ success: false, message: "This passkey is not registered for this account." });
            passkey = stored;
        } catch (error) {
            logger.error?.("Passkey authentication challenge lookup failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to verify this passkey right now." });
        }
        let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
        try {
            verification = await verifyAuthenticationResponse({
                response,
                expectedChallenge: challenge,
                expectedOrigin: WEBAUTHN_REGISTRATION_ORIGIN,
                expectedRPID: WEBAUTHN_RP_ID,
                credential: {
                    id: passkey.credentialId,
                    publicKey: new Uint8Array(passkey.publicKey),
                    counter: Number(passkey.counter),
                    transports: toTransports(passkey.transports)
                },
                requireUserVerification: true
            });
        } catch (error) {
            logger.warn?.("Passkey authentication response rejected:", errorMessage(error));
            return res.status(400).json({ success: false, message: "Passkey verification failed. Please try again." });
        }
        if (!verification.verified || !verification.authenticationInfo?.userVerified) {
            return res.status(400).json({ success: false, message: "Passkey verification failed. Please try again." });
        }
        try {
            const { newCounter, credentialDeviceType, credentialBackedUp } = verification.authenticationInfo;
            const updated = await db.update(accountPasskeys).set({
                counter: newCounter,
                deviceType: credentialDeviceType,
                backedUp: credentialBackedUp
            }).where(and(
                eq(accountPasskeys.accountId, session.account_id),
                eq(accountPasskeys.credentialId, passkey.credentialId)
            )).run();
            if (changesOf(updated) !== 1) return res.status(400).json({ success: false, message: "This passkey is no longer registered for this account." });
            return res.status(200).json({ success: true, verified: true });
        } catch (error) {
            logger.error?.("Passkey authentication result could not be saved:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Passkey verification succeeded, but its status could not be saved." });
        }
    });

    // --- phone number ---

    app.get("/api/account/phone-number", requireSession, async (req, res) => {
        try {
            const session = req.loginSession!; // set by requireSession
            const at = now();
            const row = await db.select({
                phoneNumber: sql<string | null>`${accountPhoneNumbers.phoneNumber}`.as("phone_number"),
                verifiedAt: sql<Date | null>`${accountPhoneNumbers.verifiedAt}`.as("verified_at"),
                pendingPhoneNumber: sql<string | null>`${accountPhonePendingOtps.phoneNumber}`.as("pending_phone_number"),
                pendingExpiresAt: sql<Date | null>`${accountPhonePendingOtps.expiresAt}`.as("pending_expires_at"),
                pendingCreatedAt: sql<Date | null>`${accountPhonePendingOtps.createdAt}`.as("pending_created_at")
            }).from(loginSessions)
                .leftJoin(accountPhoneNumbers, eq(accountPhoneNumbers.accountId, loginSessions.accountId))
                .leftJoin(accountPhonePendingOtps, and(
                    eq(accountPhonePendingOtps.accountId, loginSessions.accountId),
                    eq(accountPhonePendingOtps.sessionTokenHash, loginSessions.tokenHash),
                    gt(accountPhonePendingOtps.expiresAt, dateOf(iso(at))),
                    lt(accountPhonePendingOtps.attempts, 5)
                ))
                .where(and(
                    eq(loginSessions.tokenHash, session.token_hash),
                    eq(loginSessions.accountId, session.account_id),
                    gt(loginSessions.expiresAt, dateOf(iso(at)))
                )).limit(1).get();
            if (!row) return res.status(401).json({ success: false, message: "Unauthenticated" });
            const resendAt = row.pendingCreatedAt ? new Date(row.pendingCreatedAt.getTime() + 60_000) : null;
            return res.status(200).json({
                success: true,
                phoneNumber: maskPhoneNumber(row.phoneNumber),
                verifiedAt: row.verifiedAt || null,
                pendingPhoneNumber: row.pendingPhoneNumber || null,
                pendingExpiresAt: row.pendingExpiresAt || null,
                resendAvailableAt: resendAt && resendAt > new Date(at) ? resendAt : null
            });
        } catch (error) {
            logger.error?.("Phone number status query failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Phone settings are temporarily unavailable." });
        }
    });

    app.post("/api/account/phone-number/send-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const session = req.loginSession!; // set by requireSession
        const phone = normalizeE164Phone(body.phoneNumber);
        if (!phone) return res.status(400).json({ success: false, message: "Enter a valid international phone number." });
        const apiKey = env?.TEXTBELT_API_KEY;
        if (!apiKey) return res.status(503).json({ success: false, message: "Phone verification is temporarily unavailable." });
        const accountId = session.account_id;
        const username = session.username;
        const code = generateAlphaNumericCode();
        const codeHash = hmac(`phone-verification-code:${username}:${phone}:${code}`);
        const challengeId = createPhoneChallengeId();
        let stage: "rate_limit_database" | "provider_request" | "provider_response" | "pending_database" = "rate_limit_database";
        let reservationCreated = false;
        let providerStatus: number | null = null;
        let providerRejection: string | null = null;
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const phoneHash = hmac(`phone:${phone}`);
            const ipHash = hmac(`ip:${getClientIp(req)}`);
            if (!await sessionCurrent(req, nowIso)) return res.status(409).json({ success: false, message: "Your account changed. Please try again." });
            const already = await db.select({ one: sql<number>`1` }).from(accountPhoneNumbers)
                .where(and(eq(accountPhoneNumbers.phoneNumber, phone), ne(accountPhoneNumbers.accountId, accountId))).limit(1);
            if (already.length) return res.status(409).json({ success: false, message: "This phone number cannot be added to this account." });
            const hourAgoIso = iso(at - 60 * 60 * 1000);
            const limit = await db.select({
                accountHour: sql<number>`(SELECT COUNT(*) FROM ${accountPhoneSendEvents} WHERE ${accountPhoneSendEvents.accountId} = ${accountId} AND ${accountPhoneSendEvents.createdAt} > ${hourAgoIso})`,
                accountLast: sql<Date | string | null>`(SELECT MAX(${accountPhoneSendEvents.createdAt}) FROM ${accountPhoneSendEvents} WHERE ${accountPhoneSendEvents.accountId} = ${accountId})`,
                phoneHour: sql<number>`(SELECT COUNT(*) FROM ${accountPhoneSendEvents} WHERE ${accountPhoneSendEvents.phoneHash} = ${phoneHash} AND ${accountPhoneSendEvents.createdAt} > ${hourAgoIso})`,
                phoneLast: sql<Date | string | null>`(SELECT MAX(${accountPhoneSendEvents.createdAt}) FROM ${accountPhoneSendEvents} WHERE ${accountPhoneSendEvents.phoneHash} = ${phoneHash})`,
                ipHour: sql<number>`(SELECT COUNT(*) FROM ${accountPhoneSendEvents} WHERE ${accountPhoneSendEvents.ipHash} = ${ipHash} AND ${accountPhoneSendEvents.createdAt} > ${hourAgoIso})`
            }).from(loginUsers).where(eq(loginUsers.accountId, accountId)).limit(1).get();
            if ([limit?.accountLast, limit?.phoneLast].some(v => v && at - new Date(v).getTime() < 60_000)
                || Number(limit?.accountHour) >= 5 || Number(limit?.phoneHour) >= 5 || Number(limit?.ipHour) >= 20) {
                return res.status(429).json({ success: false, message: "Please wait before requesting another verification code." });
            }
            try {
                await runBatch(db, [
                    db.insert(accountPhoneSendEvents).values({ accountId, phoneHash, ipHash, createdAt: dateOf(nowIso) }),
                    db.insert(accountPhoneSendReservations).values({
                        accountId,
                        sessionTokenHash: session.token_hash,
                        challengeId,
                        createdAt: dateOf(nowIso)
                    }).onConflictDoUpdate({
                        target: accountPhoneSendReservations.accountId,
                        set: {
                            sessionTokenHash: session.token_hash,
                            challengeId,
                            createdAt: dateOf(nowIso)
                        }
                    }),
                    guard(db, 1,
                        sql`(SELECT COUNT(*) FROM ${accountPhoneSendEvents} WHERE ${accountPhoneSendEvents.accountId} = ${accountId} AND ${accountPhoneSendEvents.createdAt} > ${hourAgoIso}) <= 5`,
                        sql`(SELECT COUNT(*) FROM ${accountPhoneSendEvents} WHERE ${accountPhoneSendEvents.phoneHash} = ${phoneHash} AND ${accountPhoneSendEvents.createdAt} > ${hourAgoIso}) <= 5`,
                        sql`(SELECT COUNT(*) FROM ${accountPhoneSendEvents} WHERE ${accountPhoneSendEvents.ipHash} = ${ipHash} AND ${accountPhoneSendEvents.createdAt} > ${hourAgoIso}) <= 20`,
                        sql`EXISTS (SELECT 1 FROM ${accountPhoneSendReservations} WHERE ${accountPhoneSendReservations.challengeId} = ${challengeId})`
                    )
                ]);
            } catch (error) {
                const after = await db.select({ c: sql<number>`COUNT(*)` }).from(accountPhoneSendEvents)
                    .where(and(eq(accountPhoneSendEvents.accountId, accountId), gt(accountPhoneSendEvents.createdAt, dateOf(hourAgoIso)))).get();
                if (Number(after?.c) > 5) return res.status(429).json({ success: false, message: "Please wait before requesting another verification code." });
                throw error;
            }
            reservationCreated = true;
            stage = "provider_request";
            const message = `SpecialGo verification code: ${code}. It expires in 5 minutes. Do not share it.`;
            // Same Textbelt call as Render; honours TEXTBELT_BASE_URL so the mock
            // server can be used in remote e2e tests.
            const sms = await sendTextbeltSms(env, fetchImpl, { phone, message, apiKey });
            if (Number.isInteger(sms.status) && sms.status > 0) {
                providerStatus = sms.status;
                stage = "provider_response";
            }
            if (!sms.ok) {
                providerRejection = sms.reason;
                throw new Error("Text provider rejected request");
            }
            stage = "pending_database";
            const at2 = now();
            const expiresAtIso = iso(at2 + 5 * 60_000);
            try {
                await runBatch(db, [
                    db.delete(accountPhoneSendReservations).where(and(
                        eq(accountPhoneSendReservations.accountId, accountId),
                        eq(accountPhoneSendReservations.sessionTokenHash, session.token_hash),
                        eq(accountPhoneSendReservations.challengeId, challengeId)
                    )),
                    db.insert(accountPhonePendingOtps).values({
                        accountId,
                        phoneNumber: phone,
                        sessionTokenHash: session.token_hash,
                        userid: challengeId,
                        codeHash,
                        expiresAt: dateOf(expiresAtIso),
                        attempts: 0,
                        createdAt: dateOf(iso(at2))
                    }).onConflictDoUpdate({
                        target: accountPhonePendingOtps.accountId,
                        set: {
                            phoneNumber: phone,
                            sessionTokenHash: session.token_hash,
                            userid: challengeId,
                            codeHash,
                            expiresAt: dateOf(expiresAtIso),
                            attempts: 0,
                            createdAt: dateOf(iso(at2))
                        }
                    }),
                    guard(db, 1,
                        sql`NOT EXISTS (SELECT 1 FROM ${accountPhoneSendReservations} WHERE ${accountPhoneSendReservations.challengeId} = ${challengeId})`,
                        sql`EXISTS (SELECT 1 FROM ${accountPhonePendingOtps} WHERE ${accountPhonePendingOtps.accountId} = ${accountId} AND ${accountPhonePendingOtps.userid} = ${challengeId})`
                    )
                ]);
            } catch (error) {
                // Reservation replaced by a newer request or session changed (Render: 409).
                return res.status(409).json({ success: false, message: "This verification request was cancelled or your account changed. Request a new code." });
            }
            reservationCreated = false;
            return res.status(200).json({ success: true, maskedPhoneNumber: maskPhoneNumber(phone), expiresAt: expiresAtIso, expiresInSeconds: 300, retryAfterSeconds: 60, resendAfterSeconds: 60 });
        } catch (error) {
            if (reservationCreated) {
                await db.delete(accountPhoneSendReservations).where(eq(accountPhoneSendReservations.challengeId, challengeId)).run().catch(() => {});
            }
            const reason = stage === "provider_response"
                ? (providerRejection || (isAbortError(error) ? "timeout" : "invalid_response"))
                : stage === "provider_request" ? (isAbortError(error) ? "timeout" : "network_or_request") : "database_or_internal";
            const diagnostic: { stage: typeof stage; reason: string; providerStatus?: number } = { stage, reason };
            if (providerStatus !== null && Number.isInteger(providerStatus) && providerStatus >= 100 && providerStatus <= 599) diagnostic.providerStatus = providerStatus;
            logger.error?.("Phone verification send failed:", JSON.stringify(diagnostic));
            return res.status(503).json({ success: false, message: "Unable to send a verification code right now." });
        }
    });

    app.post("/api/account/phone-number/verify-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const session = req.loginSession!; // set by requireSession
        const code = normalizeAlphaNumericCode(body.code);
        if (!code) return res.status(400).json({ success: false, message: "Enter the 5-character letter-and-number verification code." });
        const accountId = session.account_id;
        const username = session.username;
        try {
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) return res.status(409).json({ success: false, message: "Your account changed. Please try again." });
            const record = await db.select({
                phoneNumber: accountPhonePendingOtps.phoneNumber,
                codeHash: accountPhonePendingOtps.codeHash,
                attempts: accountPhonePendingOtps.attempts
            }).from(accountPhonePendingOtps).where(and(
                eq(accountPhonePendingOtps.accountId, accountId),
                eq(accountPhonePendingOtps.sessionTokenHash, session.token_hash),
                gt(accountPhonePendingOtps.expiresAt, dateOf(nowIso)),
                lt(accountPhonePendingOtps.attempts, 5)
            )).get();
            if (!record) return res.status(400).json({ success: false, message: "The verification code has expired. Request a new code." });
            const reservation = await db.update(accountPhonePendingOtps)
                .set({ attempts: sql`${accountPhonePendingOtps.attempts} + 1` })
                .where(and(
                    eq(accountPhonePendingOtps.accountId, accountId),
                    eq(accountPhonePendingOtps.sessionTokenHash, session.token_hash),
                    eq(accountPhonePendingOtps.codeHash, record.codeHash),
                    gt(accountPhonePendingOtps.expiresAt, dateOf(nowIso)),
                    lt(accountPhonePendingOtps.attempts, 5)
                )).run();
            if (changesOf(reservation) !== 1) return res.status(400).json({ success: false, message: "The verification code has expired. Request a new code." });
            const valid = safeHexEqual(record.codeHash, hmac(`phone-verification-code:${username}:${record.phoneNumber}:${code}`));
            if (!valid) {
                return res.status(400).json({ success: false, message: "The verification code is invalid or expired." });
            }
            const taken = await db.select({ one: sql<number>`1` }).from(accountPhoneNumbers)
                .where(and(eq(accountPhoneNumbers.phoneNumber, record.phoneNumber), ne(accountPhoneNumbers.accountId, accountId))).limit(1);
            if (taken.length) return res.status(409).json({ success: false, message: "This phone number is already linked to another account." });
            try {
                await runBatch(db, [
                    db.insert(accountPhoneNumbers).values({ accountId, phoneNumber: record.phoneNumber, verifiedAt: dateOf(nowIso) })
                        .onConflictDoUpdate({
                            target: accountPhoneNumbers.accountId,
                            set: {
                                phoneNumber: record.phoneNumber,
                                verifiedAt: dateOf(nowIso)
                            }
                        }),
                    // guard() checks changes() of the immediately preceding statement,
                    // so it sits right after the INSERT (the DELETEs below may touch 0 rows).
                    guard(db, 1, sql`EXISTS (SELECT 1 FROM ${accountPhoneNumbers} WHERE ${accountPhoneNumbers.accountId} = ${accountId} AND ${accountPhoneNumbers.phoneNumber} = ${record.phoneNumber})`),
                    db.delete(accountPhonePendingOtps).where(and(
                        eq(accountPhonePendingOtps.accountId, accountId),
                        eq(accountPhonePendingOtps.sessionTokenHash, session.token_hash),
                        eq(accountPhonePendingOtps.codeHash, record.codeHash),
                        lte(accountPhonePendingOtps.attempts, 5)
                    )),
                    guard(db, 1),
                    db.delete(accountPhoneSendReservations).where(eq(accountPhoneSendReservations.accountId, accountId))
                ]);
            } catch (error) {
                logger.warn?.("Phone verification batch rejected:", errorMessage(error));
                return res.status(400).json({ success: false, message: "The verification code is invalid or expired." });
            }
            return res.status(200).json({ success: true, maskedPhoneNumber: maskPhoneNumber(record.phoneNumber), verifiedAt: nowIso });
        } catch (error) {
            logger.error?.("Phone verification failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to verify this code right now." });
        }
    });

    app.delete("/api/account/phone-number/pending", requireSession, requireRecentSecurityVerification, async (req, res) => {
        try {
            const session = req.loginSession!; // set by requireSession
            const accountId = session.account_id;
            const nowIso = iso(now());
            if (!await sessionCurrent(req, nowIso)) return res.status(409).json({ success: false, message: "Your account changed. Please try again." });
            await runBatch(db, [
                db.delete(accountPhonePendingOtps).where(and(
                    eq(accountPhonePendingOtps.accountId, accountId),
                    eq(accountPhonePendingOtps.sessionTokenHash, session.token_hash)
                )),
                db.delete(accountPhoneSendReservations).where(and(
                    eq(accountPhoneSendReservations.accountId, accountId),
                    eq(accountPhoneSendReservations.sessionTokenHash, session.token_hash)
                ))
            ]);
            return res.status(200).json({ success: true });
        } catch (error) {
            logger.error?.("Phone verification cancel failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to cancel phone verification right now." });
        }
    });

    app.delete("/api/account/phone-number", requireSession, requireRecentSecurityVerification, async (req, res) => {
        try {
            const session = req.loginSession!; // set by requireSession
            const accountId = session.account_id;
            const nowIso = iso(now());
            if (!await sessionCurrent(req, nowIso)) return res.status(409).json({ success: false, message: "Your account changed. Please try again." });
            const others = otherFactorExists("Phone", accountId, nowIso, null);
            try {
                await runBatch(db, [
                    db.delete(accountPhoneNumbers).where(and(
                        eq(accountPhoneNumbers.accountId, accountId),
                        or(
                            sql`NOT EXISTS (SELECT 1 FROM ${accountTwoStepSettings} WHERE ${accountTwoStepSettings.accountId} = ${accountId} AND ${accountTwoStepSettings.enabledAt} IS NOT NULL)`,
                            others
                        )
                    )),
                    guard(db, 1, sql`NOT EXISTS (SELECT 1 FROM ${accountPhoneNumbers} WHERE ${accountPhoneNumbers.accountId} = ${accountId})`),
                    db.delete(accountPhonePendingOtps).where(eq(accountPhonePendingOtps.accountId, accountId)),
                    db.delete(accountPhoneSendReservations).where(eq(accountPhoneSendReservations.accountId, accountId))
                ]);
            } catch {
                return res.status(409).json({ success: false, message: "Add another available verification method before removing this phone number." });
            }
            return res.status(200).json({ success: true });
        } catch (error) {
            logger.error?.("Phone number removal failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to remove the phone number right now." });
        }
    });
}
