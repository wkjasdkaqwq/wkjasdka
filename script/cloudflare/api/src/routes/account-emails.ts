// Account email address management ported from script/render/server.js
// 2181-3174 (list / preferences / preference code / delete / add / add-code /
// add-verify).
//
// D1 rewrites: Render serialized these flows with advisory locks
// (account-email-user:<username>, account-email-target:<hash>,
// account-email-ip:<hash>, registration-email:<email>) inside transactions.
// Here every write is conditional (INSERT ... SELECT ... WHERE EXISTS /
// UPDATE ... WHERE <expected state>) and each batch ends with guard()
// postconditions, so concurrent requests converge on Render's results.
//
// Mapping: Render account_profiles.email is the primary address and
// account_email_addresses the verified secondary addresses. In D1 both live
// in verified_emails (is_primary 1/0) and account_profiles.email / email_key
// mirror the primary row. Preference rows are keyed by lower-cased email
// (email_key); HMAC inputs use the same lower-cased values Render feeds to
// hmacRegistrationValue().
//
// Raw SQL fragments spell table names out (verified_emails.account_id, ...):
// inside drizzle sql`` templates a column renders unqualified, which would be
// ambiguous in the LEFT JOIN subqueries below. Values are always bound.
import type { Express, Request, Response } from "express";
import { and, asc, eq, gt, isNull, lt, lte, sql, type SQL } from "drizzle-orm";
import {
    generateAlphaNumericCode,
    getClientIp,
    normalizeRegistrationEmail,
    safeHexEqual
} from "../lib/account-security.ts";
import { createResendSender } from "../lib/mail.ts";
import { iso, normalizeAlphaNumericCode } from "../lib/security.ts";
import { usableEmailSql } from "../lib/two-step.ts";
import { changesOf, guard, runBatch, type BatchItem } from "../db/db.ts";
import {
    accountEmailPendingOtps,
    accountEmailPreferencePendingOtps,
    accountEmailPreferences,
    accountEmailSendEvents,
    accountEmailUnverifiedAddresses,
    accountProfiles,
    loginSessions,
    loginUsers,
    verifiedEmails
} from "../db/schema.ts";
import type { AppDeps, EmailMessage } from "../types.ts";

export const ACCOUNT_EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
export const ACCOUNT_EMAIL_GRACE_MS = 30 * 24 * 60 * 60 * 1000;
export const ACCOUNT_EMAIL_CODE_ATTEMPT_LIMIT = 5;
export const ACCOUNT_EMAIL_UNVERIFIED_LIMIT = 50;
const SEND_COOLDOWN_MS = 60_000;
const HOUR_MS = 60 * 60 * 1000;
const EVENT_RETENTION_MS = 2 * 24 * HOUR_MS;

const dateOf = (instant: string): Date => new Date(instant);

type PreferenceState = "inactive" | "pending_enable" | "enabled" | "pending_disable";
type ResolvedState = PreferenceState | "unverified";

interface AddressRow {
    id: string;
    email: string;
    emailKey: string;
    isPrimary: boolean;
    createdAt: Date;
    verified: boolean;
    prefState: PreferenceState | null;
    enableAt: Date | null;
    disableAt: Date | null;
    receive: boolean | null;
}

interface Resolved {
    state: ResolvedState;
    useFor: boolean;
    usable: boolean;
}

/** Render's GET CASE expressions for one address. */
function resolveAddress(row: Pick<AddressRow, "verified" | "prefState" | "enableAt" | "disableAt">, isPrimary: boolean, at: number): Resolved {
    if (!row.verified) return { state: "unverified", useFor: false, usable: false };
    const state: PreferenceState = row.prefState ?? (isPrimary ? "enabled" : "inactive");
    const enableMatured = state === "pending_enable" && row.enableAt !== null && row.enableAt.getTime() <= at;
    const disablePending = state === "pending_disable" && row.disableAt !== null && row.disableAt.getTime() > at;
    const disableMatured = state === "pending_disable" && !disablePending;
    return {
        state: enableMatured ? "enabled" : disableMatured ? "inactive" : state,
        useFor: state === "enabled" || state === "pending_enable",
        usable: state === "enabled" || enableMatured || disablePending
    };
}

function toIso(value: Date | null | undefined): string | null {
    return value ? new Date(value).toISOString() : null;
}

/** Render to_char(created_at, 'YYYY.MM.DD'). */
function addedDate(value: Date): string {
    return new Date(value).toISOString().slice(0, 10).replace(/-/g, ".");
}

function errorName(error: unknown): string | undefined {
    return error && typeof error === "object" && typeof (error as { name?: unknown }).name === "string"
        ? (error as { name: string }).name : undefined;
}

function errorMessage(error: unknown): string | undefined {
    if (!error || typeof error !== "object") return typeof error === "string" ? error : undefined;
    const record = error as { message?: unknown; cause?: unknown };
    if (typeof record.message === "string" && record.message) return record.message;
    if (record.cause) return errorMessage(record.cause);
    return String(error);
}

function isUniqueViolation(error: unknown): boolean {
    const text = `${errorMessage(error) ?? ""} ${String((error as { cause?: unknown })?.cause ?? "")}`;
    return /UNIQUE constraint failed|SQLITE_CONSTRAINT_(UNIQUE|PRIMARYKEY)/i.test(text);
}

/** Render's 10-minute account email code email (server.js 2540 / 3010). */
export function accountEmailCodeEmail(code: string, subject: string, intro: string): Omit<EmailMessage, "to"> {
    return {
        subject,
        text: `Your SpecialGo ${intro} is ${code}. It expires in 10 minutes. Do not share this code with anyone.`,
        html: `<p>Your SpecialGo ${intro} is:</p><p style="font-size:24px;font-weight:700;letter-spacing:4px">${code}</p><p>This code expires in 10 minutes. Do not share this code with anyone.</p>`
    };
}

const ADD_CODE_SUBJECT = "Add an email address to your SpecialGo account";
const PREFERENCE_CODE_SUBJECT = "Confirm your SpecialGo email preference";

// --- Render server.js 2360 / 2470 / 2610 / 2830, 2990 / 2995, 3115 ----------
// SQL fragments; all values are bound parameters.

/** "Remaining verification email": another verified address that is the primary
 * default, enabled, or pending_enable already effective (pending_disable does
 * not count). */
function otherEnabledEmailSql(accountId: string, emailKey: string, nowIso: string): SQL {
    return sql`(SELECT COUNT(*) FROM verified_emails ve
        LEFT JOIN account_email_preferences p ON p.account_id = ve.account_id AND p.email_key = ve.email_key
        WHERE ve.account_id = ${accountId} AND ve.email_key <> ${emailKey}
          AND ((p.email_key IS NULL AND ve.is_primary = 1)
            OR p.verification_state = 'enabled'
            OR (p.verification_state = 'pending_enable' AND p.enable_effective_at <= ${nowIso})))`;
}

/** Deletion guard: any address still usable for account verification. */
function anyUsableEmailSql(accountId: string, nowIso: string): SQL {
    return sql`(SELECT COUNT(*) FROM verified_emails ve
        LEFT JOIN account_email_preferences p ON p.account_id = ve.account_id AND p.email_key = ve.email_key
        WHERE ve.account_id = ${accountId}
          AND ((p.email_key IS NULL AND ve.is_primary = 1)
            OR p.verification_state = 'enabled'
            OR (p.verification_state = 'pending_enable' AND p.enable_effective_at <= ${nowIso})
            OR (p.verification_state = 'pending_disable' AND p.disable_effective_at > ${nowIso})))`;
}

/** Render server.js 2995: the email must not belong to any account. */
function linkedToAnyAccountSql(emailKey: string, exceptAccountId: string | null = null): SQL {
    const own = exceptAccountId === null ? sql`` : sql` AND x.account_id <> ${exceptAccountId}`;
    return sql`(EXISTS (SELECT 1 FROM account_profiles x WHERE x.email_key = ${emailKey}${own})
        OR EXISTS (SELECT 1 FROM verified_emails x WHERE x.email_key = ${emailKey}${own})
        OR EXISTS (SELECT 1 FROM login_users x WHERE x.username_key = ${emailKey}))`;
}

function liveSessionSql(session: { token_hash: string; account_id: string }, nowIso: string): SQL {
    return sql`EXISTS (SELECT 1 FROM login_sessions s WHERE s.token_hash = ${session.token_hash}
        AND s.account_id = ${session.account_id} AND s.expires_at > ${nowIso} AND s.revoked_at IS NULL)`;
}

export function registerAccountEmailRoutes(app: Express, deps: AppDeps): void {
    const { db, ensureSchema, hmac, env, logger = console, now = () => Date.now(), sessionAuth, fetchImpl = globalThis.fetch } = deps;
    const { requireSession, requireRecentSecurityVerification } = sessionAuth;
    const sender = deps.sendEmail || createResendSender(env, fetchImpl);

    function noStore(res: Response): void {
        res.set("Cache-Control", "no-store");
    }

    function emailConfigured(): boolean {
        return Boolean((env?.RESEND_API_KEY || "").trim() && (env?.RESEND_FROM_EMAIL || "").trim());
    }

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

    function sessionChanged(res: Response): Response {
        return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
    }

    const prefJoin = and(
        eq(accountEmailPreferences.accountId, verifiedEmails.accountId),
        eq(accountEmailPreferences.emailKey, verifiedEmails.emailKey)
    );
    const verifiedColumns = {
        emailKey: verifiedEmails.emailKey,
        email: verifiedEmails.deliveryEmail,
        isPrimary: verifiedEmails.isPrimary,
        createdAt: verifiedEmails.createdAt,
        prefState: accountEmailPreferences.verificationState,
        enableAt: accountEmailPreferences.enableEffectiveAt,
        disableAt: accountEmailPreferences.disableEffectiveAt,
        receive: accountEmailPreferences.receiveSecurityNotifications
    };

    async function loadVerifiedRow(accountId: string, emailKey: string) {
        return db.select(verifiedColumns).from(verifiedEmails)
            .leftJoin(accountEmailPreferences, prefJoin)
            .where(and(eq(verifiedEmails.accountId, accountId), eq(verifiedEmails.emailKey, emailKey)))
            .limit(1).get();
    }

    async function loadProfile(accountId: string) {
        return db.select({ email: accountProfiles.email, emailKey: accountProfiles.emailKey })
            .from(accountProfiles).where(eq(accountProfiles.accountId, accountId)).get();
    }

    async function loadAddresses(accountId: string): Promise<AddressRow[]> {
        const [verified, unverified] = await Promise.all([
            db.select(verifiedColumns).from(verifiedEmails)
                .leftJoin(accountEmailPreferences, prefJoin)
                .where(eq(verifiedEmails.accountId, accountId)),
            db.select({
                id: accountEmailUnverifiedAddresses.id,
                email: accountEmailUnverifiedAddresses.email,
                emailKey: accountEmailUnverifiedAddresses.emailKey,
                createdAt: accountEmailUnverifiedAddresses.createdAt
            }).from(accountEmailUnverifiedAddresses).where(eq(accountEmailUnverifiedAddresses.accountId, accountId))
        ]);
        const rows: AddressRow[] = verified.map(row => ({
            id: row.emailKey,
            email: row.email,
            emailKey: row.emailKey,
            isPrimary: Boolean(row.isPrimary),
            createdAt: new Date(row.createdAt),
            verified: true,
            prefState: row.prefState ?? null,
            enableAt: row.enableAt ? new Date(row.enableAt) : null,
            disableAt: row.disableAt ? new Date(row.disableAt) : null,
            receive: row.receive ?? null
        }));
        for (const row of unverified) {
            rows.push({
                id: row.id,
                email: row.email,
                emailKey: row.emailKey,
                isPrimary: false,
                createdAt: new Date(row.createdAt),
                verified: false,
                prefState: null,
                enableAt: null,
                disableAt: null,
                receive: null
            });
        }
        // Render: ORDER BY addresses.created_at, addresses.email_id.
        rows.sort((a, b) => (a.createdAt.getTime() - b.createdAt.getTime()) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        return rows;
    }

    type PrimaryRow = Awaited<ReturnType<typeof loadVerifiedRow>>;

    function primarySummary(profile: { email: string; emailKey: string } | undefined, row: PrimaryRow, at: number) {
        if (!profile) return null;
        const resolved = row
            ? resolveAddress({ verified: true, prefState: row.prefState ?? null, enableAt: row.enableAt ?? null, disableAt: row.disableAt ?? null }, true, at)
            : { state: "enabled" as ResolvedState, useFor: true, usable: true };
        return {
            primaryEmail: profile.email,
            primaryEmailUseForAccountVerification: resolved.state === "enabled" || resolved.state === "pending_enable",
            primaryEmailVerificationState: resolved.state,
            primaryEmailCurrentlyUsableForAccountVerification: resolved.usable,
            primaryEmailVerificationEffectiveAt: toIso(row?.enableAt),
            primaryEmailVerificationDisableAt: toIso(row?.disableAt),
            primaryEmailReceivesSecurityNotifications: row?.prefState == null ? true : row.receive === true
        };
    }

    async function enabledRemaining(accountId: string, email: string, nowIso: string): Promise<number> {
        const row = await db.select({ c: otherEnabledEmailSql(accountId, email, nowIso) })
            .from(loginUsers).where(eq(loginUsers.accountId, accountId)).limit(1).get();
        return Number(row?.c ?? 0);
    }

    // --- shared send-code helpers (Render server.js 2490 / 2970) -------------

    async function sendLimits(accountId: string, targetHash: string, ipHash: string, at: number) {
        const hourAgoIso = iso(at - HOUR_MS);
        const limit = await db.select({
            acct: sql<number>`(SELECT COUNT(*) FROM account_email_send_events WHERE account_id = ${accountId} AND created_at > ${hourAgoIso})`,
            acctLast: sql<Date | string | null>`(SELECT MAX(created_at) FROM account_email_send_events WHERE account_id = ${accountId})`,
            target: sql<number>`(SELECT COUNT(*) FROM account_email_send_events WHERE email_hash = ${targetHash} AND created_at > ${hourAgoIso})`,
            targetLast: sql<Date | string | null>`(SELECT MAX(created_at) FROM account_email_send_events WHERE email_hash = ${targetHash})`,
            ip: sql<number>`(SELECT COUNT(*) FROM account_email_send_events WHERE ip_hash = ${ipHash} AND created_at > ${hourAgoIso})`
        }).from(loginUsers).where(eq(loginUsers.accountId, accountId)).limit(1).get();
        const coolingDown = [limit?.acctLast, limit?.targetLast].some(value => value && at - new Date(value).getTime() < SEND_COOLDOWN_MS);
        const blocked = coolingDown || Number(limit?.acct) >= 5 || Number(limit?.target) >= 5 || Number(limit?.ip) >= 20;
        return {
            blocked,
            postconditions: [
                sql`(SELECT COUNT(*) FROM account_email_send_events WHERE account_id = ${accountId} AND created_at > ${hourAgoIso}) <= 5`,
                sql`(SELECT COUNT(*) FROM account_email_send_events WHERE email_hash = ${targetHash} AND created_at > ${hourAgoIso}) <= 5`,
                sql`(SELECT COUNT(*) FROM account_email_send_events WHERE ip_hash = ${ipHash} AND created_at > ${hourAgoIso}) <= 20`
            ]
        };
    }

    async function accountSendsThisHour(accountId: string, at: number): Promise<number> {
        const result = await db.select({ c: sql<number>`COUNT(*)` }).from(accountEmailSendEvents)
            .where(and(eq(accountEmailSendEvents.accountId, accountId), gt(accountEmailSendEvents.createdAt, dateOf(iso(at - HOUR_MS))))).get();
        return Number(result?.c ?? 0);
    }

    function rateLimited(res: Response): Response {
        return res.status(429).json({ success: false, message: "Please wait before requesting another verification code.", retryAfterSeconds: 60 });
    }

    /** Purge events older than 2 days (Render deletes on every send). */
    function purgeEventsSql(at: number): BatchItem {
        return db.delete(accountEmailSendEvents).where(sql`created_at < ${iso(at - EVENT_RETENTION_MS)}`);
    }

    // --- GET /api/account/emails (Render 2181) ------------------------------
    app.get("/api/account/emails", requireSession, async (req, res) => {
        noStore(res);
        const accountId = req.loginSession!.account_id;
        try {
            await ensureSchema();
            const at = now();
            const [profile, rows] = await Promise.all([loadProfile(accountId), loadAddresses(accountId)]);
            const primary = profile ? await loadVerifiedRow(accountId, profile.emailKey) : undefined;
            return res.json({
                success: true,
                ...primarySummary(profile, primary, at),
                emailAddresses: rows.map(row => {
                    const resolved = resolveAddress(row, row.isPrimary, at);
                    return {
                        id: row.id,
                        email: row.email,
                        addedDate: addedDate(row.createdAt),
                        verified: row.verified,
                        useForAccountVerification: resolved.useFor,
                        verificationState: resolved.state,
                        currentlyUsableForAccountVerification: resolved.usable,
                        verificationEffectiveAt: toIso(row.enableAt),
                        verificationDisableAt: toIso(row.disableAt),
                        receiveSecurityNotifications: row.verified && row.receive === true
                    };
                })
            });
        } catch (error) {
            logger.error?.("Account email addresses request failed:", errorName(error), errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to load your email addresses right now." });
        }
    });

    // --- PUT /api/account/emails/preferences (Render 2282) -------------------
    app.put("/api/account/emails/preferences", requireSession, requireRecentSecurityVerification, async (req, res) => {
        noStore(res);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const email = normalizeRegistrationEmail(body.email);
        const enabled = body.useForAccountVerification;
        const securityNotifications = body.receiveSecurityNotifications;
        if (!email || (typeof enabled !== "boolean" && typeof securityNotifications !== "boolean")
            || (typeof enabled === "boolean" && typeof securityNotifications === "boolean")) {
            return res.status(400).json({ success: false, message: "Choose an email address and one valid preference." });
        }
        const accountId = req.loginSession!.account_id;
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) return sessionChanged(res);
            const profile = await loadProfile(accountId);
            const target = await loadVerifiedRow(accountId, email);
            if (!target) return res.status(404).json({ success: false, message: "Only verified email addresses can be used for account verification." });

            if (typeof securityNotifications === "boolean") {
                const isPrimary = profile?.emailKey === email;
                await db.insert(accountEmailPreferences).values({
                    accountId,
                    emailKey: email,
                    useForAccountVerification: isPrimary,
                    verificationState: isPrimary ? "enabled" : "inactive",
                    enableEffectiveAt: null,
                    disableEffectiveAt: null,
                    receiveSecurityNotifications: securityNotifications,
                    updatedAt: dateOf(nowIso)
                }).onConflictDoUpdate({
                    target: [accountEmailPreferences.accountId, accountEmailPreferences.emailKey],
                    set: { receiveSecurityNotifications: securityNotifications, updatedAt: dateOf(nowIso) }
                }).run();
                return res.json({ success: true, email, receiveSecurityNotifications: securityNotifications });
            }

            if (enabled) {
                return res.status(409).json({ success: false, verificationCodeRequired: true,
                    message: "Verify a code sent to an email currently enabled for account verification." });
            }

            const storedState: PreferenceState = target.prefState ?? "enabled";
            const enableAt = target.enableAt ? new Date(target.enableAt) : null;
            const disableAt = target.disableAt ? new Date(target.disableAt) : null;
            if (storedState === "pending_disable" && disableAt && disableAt.getTime() > at) {
                return res.json({ success: true, email, useForAccountVerification: false,
                    verificationState: "pending_disable", verificationDisableAt: disableAt.toISOString() });
            }
            const enableMatured = storedState === "pending_enable" && enableAt !== null && enableAt.getTime() <= at;
            const stateIsEffective = storedState === "enabled" || enableMatured;
            if (stateIsEffective) {
                if (await enabledRemaining(accountId, email, nowIso) < 1) {
                    return res.status(409).json({ success: false, lastVerificationEmail: true,
                        message: "Keep at least one verified email address enabled for account verification." });
                }
                if (storedState === "enabled" || enableMatured) {
                    return res.status(409).json({ success: false, verificationCodeRequired: true, action: "disable",
                        message: "Verify a code sent to an email currently enabled for account verification before turning this off." });
                }
            }
            const nextState: PreferenceState = stateIsEffective ? "pending_disable" : "inactive";
            const nextDisableAt = nextState === "pending_disable" ? new Date(at + ACCOUNT_EMAIL_GRACE_MS) : null;
            const nextDisableIso = toIso(nextDisableAt);
            try {
                await runBatch(db, [
                    db.insert(accountEmailPreferences).select(sql`SELECT ${accountId}, ${email}, 0, ${nextState}, NULL, ${nextDisableIso},
                            COALESCE((SELECT receive_security_notifications FROM account_email_preferences WHERE account_id = ${accountId} AND email_key = ${email}), 0),
                            ${nowIso}
                        WHERE EXISTS (SELECT 1 FROM verified_emails WHERE account_id = ${accountId} AND email_key = ${email})`)
                        .onConflictDoUpdate({
                            target: [accountEmailPreferences.accountId, accountEmailPreferences.emailKey],
                            set: {
                                useForAccountVerification: false,
                                verificationState: nextState,
                                enableEffectiveAt: null,
                                disableEffectiveAt: nextDisableAt,
                                updatedAt: dateOf(nowIso)
                            }
                        }),
                    guard(db, 1, sql`EXISTS (SELECT 1 FROM account_email_preferences WHERE account_id = ${accountId} AND email_key = ${email} AND verification_state = ${nextState})`)
                ]);
            } catch (error) {
                if (await sessionCurrent(req, nowIso)) throw error;
                return sessionChanged(res);
            }
            return res.json({ success: true, email, useForAccountVerification: false, verificationState: nextState,
                verificationDisableAt: nextDisableIso });
        } catch (error) {
            logger.error?.("Account email preference update failed:", errorName(error), errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to update this email setting right now." });
        }
    });

    // --- POST /api/account/emails/preferences/send-code (Render 2411) --------
    app.post("/api/account/emails/preferences/send-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
        noStore(res);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const email = normalizeRegistrationEmail(body.email);
        const deliveryEmail = normalizeRegistrationEmail(body.deliveryEmail);
        if (!email || !deliveryEmail) return res.status(400).json({ success: false, message: "Choose a verified address and a delivery address." });
        if (!emailConfigured()) return res.status(503).json({ success: false, message: "Email verification is not configured yet." });
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        const username = String(session.username);
        let code: string;
        let codeHash: string | null = null;
        let deliveryHash: string;
        let ipHash: string;
        try {
            code = generateAlphaNumericCode();
            deliveryHash = hmac(`account-email-target:${deliveryEmail}`);
            ipHash = hmac(`account-email-ip:${getClientIp(req)}`);
        } catch (_error) {
            return res.status(503).json({ success: false, message: "Email verification is temporarily unavailable." });
        }
        const expirePending = async () => {
            if (!codeHash) return;
            await db.update(accountEmailPreferencePendingOtps).set({ expiresAt: dateOf(iso(now())) })
                .where(and(eq(accountEmailPreferencePendingOtps.accountId, accountId), eq(accountEmailPreferencePendingOtps.codeHash, codeHash)))
                .run().catch(() => {});
        };
        let responded = false;
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) { responded = true; return sessionChanged(res); }
            const target = await loadVerifiedRow(accountId, email);
            if (!target) { responded = true; return res.status(404).json({ success: false, message: "Only a verified email address can be enabled for account verification." }); }
            const state: PreferenceState = target.prefState ?? "enabled";
            const enableAt = target.enableAt ? new Date(target.enableAt) : null;
            const disableAt = target.disableAt ? new Date(target.disableAt) : null;
            const enableMatured = state === "pending_enable" && enableAt !== null && enableAt.getTime() <= at;
            const disableStillPending = state === "pending_disable" && disableAt !== null && disableAt.getTime() > at;
            if (state === "pending_enable" && !enableMatured) {
                responded = true;
                return res.status(409).json({ success: false, message: "This email address is already waiting to become active." });
            }
            const action = disableStillPending ? "cancel_disable" : (state === "enabled" || enableMatured ? "disable" : "enable");
            if (action === "disable" && await enabledRemaining(accountId, email, nowIso) < 1) {
                responded = true;
                return res.status(409).json({ success: false, lastVerificationEmail: true,
                    message: "Keep at least one verified email address enabled for account verification." });
            }
            const delivery = await db.select({ one: sql<number>`1` }).from(verifiedEmails)
                .leftJoin(accountEmailPreferences, prefJoin)
                .where(and(eq(verifiedEmails.accountId, accountId), eq(verifiedEmails.emailKey, deliveryEmail), usableEmailSql(nowIso)))
                .limit(1).get();
            if (!delivery) {
                responded = true;
                return res.status(409).json({ success: false, message: "Choose an email address currently enabled for account verification as the delivery address." });
            }
            codeHash = hmac(`account-email-preference:${username}:${email}:${deliveryEmail}:${action}:${code}`);
            const limits = await sendLimits(accountId, deliveryHash, ipHash, at);
            if (limits.blocked) { responded = true; return rateLimited(res); }
            const expiresIso = iso(at + ACCOUNT_EMAIL_CODE_TTL_MS);
            try {
                await runBatch(db, [
                    purgeEventsSql(at),
                    db.insert(accountEmailSendEvents).values({ accountId, emailHash: deliveryHash, ipHash, createdAt: dateOf(nowIso) }),
                    db.insert(accountEmailPreferencePendingOtps).select(sql`SELECT ${accountId}, ${email}, ${email}, ${deliveryEmail}, ${deliveryEmail}, ${action}, ${session.token_hash}, ${codeHash}, 0, ${nowIso}, ${expiresIso}
                        WHERE ${liveSessionSql(session, nowIso)}`)
                        .onConflictDoUpdate({
                            target: accountEmailPreferencePendingOtps.accountId,
                            set: {
                                email, emailKey: email, deliveryEmail, deliveryEmailKey: deliveryEmail, action,
                                sessionTokenHash: session.token_hash, codeHash, attempts: 0,
                                createdAt: dateOf(nowIso), expiresAt: dateOf(expiresIso)
                            }
                        }),
                    guard(db, 1, ...limits.postconditions,
                        sql`EXISTS (SELECT 1 FROM account_email_preference_pending_otps WHERE account_id = ${accountId} AND code_hash = ${codeHash})`)
                ]);
            } catch (error) {
                if (await accountSendsThisHour(accountId, at) > 5) { responded = true; return rateLimited(res); }
                if (!await sessionCurrent(req, nowIso)) { responded = true; return sessionChanged(res); }
                throw error;
            }
            const result = await sender({ to: deliveryEmail, ...accountEmailCodeEmail(code, PREFERENCE_CODE_SUBJECT, "email preference verification code") });
            if (!result.ok) {
                responded = true;
                await expirePending();
                logger.error?.("Account email preference code delivery failed:", result.message);
                return res.status(503).json({ success: false, message: "Unable to send the verification email right now." });
            }
            return res.json({ success: true, action, deliveryEmail, expiresInSeconds: ACCOUNT_EMAIL_CODE_TTL_MS / 1000, retryAfterSeconds: 60 });
        } catch (error) {
            await expirePending();
            logger.error?.("Account email preference code request failed:", errorName(error), errorMessage(error));
            if (responded) return res;
            return res.status(503).json({ success: false, message: "Email verification is temporarily unavailable." });
        }
    });

    // --- POST /api/account/emails/preferences/verify-code (Render 2568) ------
    app.post("/api/account/emails/preferences/verify-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
        noStore(res);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const email = normalizeRegistrationEmail(body.email);
        const deliveryEmail = normalizeRegistrationEmail(body.deliveryEmail);
        const code = normalizeAlphaNumericCode(body.code);
        if (!email || !deliveryEmail || !code) {
            return res.status(400).json({ success: false, message: "Enter the 5-character verification code." });
        }
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        const username = String(session.username);
        const invalidCode = () => res.status(400).json({ success: false, message: "The verification code is invalid or expired. Request a new code." });
        const preferenceChanged = () => res.status(409).json({ success: false, message: "This email preference changed. Please try again." });
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) return sessionChanged(res);
            const pending = await db.select().from(accountEmailPreferencePendingOtps)
                .where(and(
                    eq(accountEmailPreferencePendingOtps.accountId, accountId),
                    eq(accountEmailPreferencePendingOtps.email, email),
                    eq(accountEmailPreferencePendingOtps.deliveryEmail, deliveryEmail),
                    eq(accountEmailPreferencePendingOtps.sessionTokenHash, session.token_hash),
                    gt(accountEmailPreferencePendingOtps.expiresAt, dateOf(nowIso)),
                    sql`attempts < ${ACCOUNT_EMAIL_CODE_ATTEMPT_LIMIT}`
                )).limit(1).get();
            if (!pending) return invalidCode();
            const reservation = await db.update(accountEmailPreferencePendingOtps)
                .set({ attempts: sql`attempts + 1` })
                .where(and(
                    eq(accountEmailPreferencePendingOtps.accountId, accountId),
                    eq(accountEmailPreferencePendingOtps.email, email),
                    eq(accountEmailPreferencePendingOtps.deliveryEmail, deliveryEmail),
                    eq(accountEmailPreferencePendingOtps.sessionTokenHash, session.token_hash),
                    eq(accountEmailPreferencePendingOtps.codeHash, pending.codeHash),
                    gt(accountEmailPreferencePendingOtps.expiresAt, dateOf(nowIso)),
                    lt(accountEmailPreferencePendingOtps.attempts, ACCOUNT_EMAIL_CODE_ATTEMPT_LIMIT)
                )).run();
            if (changesOf(reservation) !== 1) return invalidCode();
            // Render server.js 2596 binds the pending action into the digest.
            const expectedHash = hmac(`account-email-preference:${username}:${email}:${deliveryEmail}:${pending.action}:${code}`);
            if (!safeHexEqual(pending.codeHash, expectedHash)) {
                return res.status(400).json({ success: false, message: "The verification code is invalid or expired." });
            }
            const action = pending.action;
            const target = await loadVerifiedRow(accountId, email);
            if (!target) return res.status(404).json({ success: false, message: "This verified email address could not be found." });
            const state: PreferenceState = target.prefState ?? "enabled";
            const enableAt = target.enableAt ? new Date(target.enableAt) : null;
            const disableAt = target.disableAt ? new Date(target.disableAt) : null;
            const enableMatured = state === "pending_enable" && enableAt !== null && enableAt.getTime() <= at;
            const disableStillPending = state === "pending_disable" && disableAt !== null && disableAt.getTime() > at;
            const deletePending = db.delete(accountEmailPreferencePendingOtps)
                .where(and(
                    eq(accountEmailPreferencePendingOtps.accountId, accountId),
                    eq(accountEmailPreferencePendingOtps.codeHash, pending.codeHash),
                    eq(accountEmailPreferencePendingOtps.sessionTokenHash, session.token_hash),
                    lte(accountEmailPreferencePendingOtps.attempts, ACCOUNT_EMAIL_CODE_ATTEMPT_LIMIT)
                ));
            const pendingExists = sql`EXISTS (SELECT 1 FROM account_email_preference_pending_otps WHERE account_id = ${accountId} AND code_hash = ${pending.codeHash})`;
            const preferenceRow = (stateSql: SQL) => sql`EXISTS (SELECT 1 FROM account_email_preferences WHERE account_id = ${accountId} AND email_key = ${email} AND (${stateSql}))`;
            if ((action === "enable" && (state === "enabled" || state === "pending_enable" || disableStillPending))
                || (action === "disable" && state !== "enabled" && !enableMatured)
                || (action === "cancel_disable" && (state !== "pending_disable" || !disableStillPending))) {
                await deletePending.run();
                return preferenceChanged();
            }

            let resultState: PreferenceState;
            let effectiveAt: string | null = null;
            let disableResultAt: string | null = null;
            let items: BatchItem[];
            if (action === "enable") {
                const enableIso = iso(at + ACCOUNT_EMAIL_GRACE_MS);
                resultState = "pending_enable";
                effectiveAt = enableIso;
                items = [
                    db.insert(accountEmailPreferences).select(sql`SELECT ${accountId}, ${email}, 1, 'pending_enable', ${enableIso}, NULL,
                            0, ${nowIso}
                        WHERE ${pendingExists}
                          AND EXISTS (SELECT 1 FROM verified_emails WHERE account_id = ${accountId} AND email_key = ${email})`)
                        .onConflictDoUpdate({
                            target: [accountEmailPreferences.accountId, accountEmailPreferences.emailKey],
                            set: {
                                useForAccountVerification: true,
                                verificationState: "pending_enable",
                                enableEffectiveAt: dateOf(enableIso),
                                disableEffectiveAt: null,
                                updatedAt: dateOf(nowIso)
                            }
                        }),
                    deletePending,
                    guard(db, 1, preferenceRow(sql`verification_state = 'pending_enable' AND enable_effective_at = ${enableIso}`))
                ];
            } else if (action === "cancel_disable") {
                resultState = "enabled";
                items = [
                    db.update(accountEmailPreferences).set({
                        useForAccountVerification: true,
                        verificationState: "enabled",
                        enableEffectiveAt: null,
                        disableEffectiveAt: null,
                        updatedAt: dateOf(nowIso)
                    }).where(and(eq(accountEmailPreferences.accountId, accountId), eq(accountEmailPreferences.emailKey, email), pendingExists)),
                    deletePending,
                    guard(db, 1, preferenceRow(sql`verification_state = 'enabled'`))
                ];
            } else {
                if (await enabledRemaining(accountId, email, nowIso) < 1) {
                    await deletePending.run();
                    return res.status(409).json({ success: false, lastVerificationEmail: true,
                        message: "Keep at least one verified email address enabled for account verification." });
                }
                // Render server.js 2650: isLastAvailableTwoStepFactor() is never
                // true here because the remaining check above implies another
                // usable Email target (targets.emails.length > 1).
                resultState = "pending_disable";
                disableResultAt = iso(at + ACCOUNT_EMAIL_GRACE_MS);
                const remaining = otherEnabledEmailSql(accountId, email, nowIso);
                items = [
                    db.update(accountEmailPreferences).set({
                        useForAccountVerification: false,
                        verificationState: "pending_disable",
                        enableEffectiveAt: null,
                        disableEffectiveAt: dateOf(disableResultAt),
                        updatedAt: dateOf(nowIso)
                    }).where(and(
                        eq(accountEmailPreferences.accountId, accountId),
                        eq(accountEmailPreferences.emailKey, email),
                        pendingExists,
                        sql`${remaining} >= 1`
                    )),
                    deletePending,
                    guard(db, 1,
                        preferenceRow(sql`verification_state = 'pending_disable'`),
                        sql`${remaining} >= 1`)
                ];
            }
            try {
                await runBatch(db, items);
            } catch (error) {
                const stillPending = await db.select({ one: sql<number>`1` }).from(accountEmailPreferencePendingOtps)
                    .where(and(eq(accountEmailPreferencePendingOtps.accountId, accountId), eq(accountEmailPreferencePendingOtps.codeHash, pending.codeHash))).limit(1).get();
                if (!stillPending) return invalidCode();
                throw error;
            }
            return res.json({
                success: true,
                email,
                verificationState: resultState,
                useForAccountVerification: action !== "disable",
                verificationEffectiveAt: effectiveAt,
                verificationDisableAt: disableResultAt,
                currentlyUsableForAccountVerification: action !== "enable"
            });
        } catch (error) {
            logger.error?.("Account email preference verification failed:", errorName(error), errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to update this email preference right now." });
        }
    });

    // --- DELETE /api/account/emails (Render 2690) ---------------------------
    app.delete("/api/account/emails", requireSession, requireRecentSecurityVerification, async (req, res) => {
        noStore(res);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const email = normalizeRegistrationEmail(body.email);
        if (!email) return res.status(400).json({ success: false, message: "Choose a valid email address to delete." });
        const accountId = req.loginSession!.account_id;
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) return sessionChanged(res);
            const profile = await loadProfile(accountId);
            if (!profile) return res.status(404).json({ success: false, message: "This account email address could not be found." });
            const isPrimary = profile.emailKey === email;
            const [verified, unverified] = await Promise.all([
                loadVerifiedRow(accountId, email),
                db.select({ id: accountEmailUnverifiedAddresses.id }).from(accountEmailUnverifiedAddresses)
                    .where(and(eq(accountEmailUnverifiedAddresses.accountId, accountId), eq(accountEmailUnverifiedAddresses.emailKey, email))).limit(1).get()
            ]);
            if (!isPrimary && !verified && !unverified) {
                return res.status(404).json({ success: false, message: "This email address is not on your account." });
            }
            if (isPrimary || verified) {
                const state: PreferenceState = verified?.prefState ?? "enabled";
                const enableAt = verified?.enableAt ? new Date(verified.enableAt) : null;
                const disableAt = verified?.disableAt ? new Date(verified.disableAt) : null;
                const disableStillPending = state === "pending_disable" && disableAt !== null && disableAt.getTime() > at;
                const enableMatured = state === "pending_enable" && enableAt !== null && enableAt.getTime() <= at;
                const isEnabled = state === "enabled" || enableMatured || disableStillPending;
                if (disableStillPending) {
                    return res.status(409).json({
                        success: false,
                        message: "This email cannot be deleted during its 30-day account verification grace period. Verify a code to cancel deactivation, or wait until the period ends.",
                        emailPendingDeactivation: true,
                        verificationDisableAt: disableAt!.toISOString()
                    });
                }
                if (isEnabled) {
                    return res.status(409).json({ success: false, message: "Turn off account verification for this email address before deleting it.", emailEnabledForVerification: true });
                }
            }

            const pendingFor = and(eq(accountEmailPendingOtps.accountId, accountId), eq(accountEmailPendingOtps.emailKey, email));
            const prefPendingFor = and(eq(accountEmailPreferencePendingOtps.accountId, accountId), eq(accountEmailPreferencePendingOtps.emailKey, email));
            if (isPrimary) {
                const replacement = await db.select(verifiedColumns).from(verifiedEmails)
                    .leftJoin(accountEmailPreferences, prefJoin)
                    .where(and(
                        eq(verifiedEmails.accountId, accountId),
                        sql`verified_emails.email_key <> ${email}`,
                        sql`((account_email_preferences.email_key IS NULL AND verified_emails.is_primary = 1)
                            OR account_email_preferences.verification_state = 'enabled'
                            OR (account_email_preferences.verification_state = 'pending_enable' AND account_email_preferences.enable_effective_at <= ${nowIso}))`
                    ))
                    .orderBy(asc(verifiedEmails.createdAt), asc(verifiedEmails.emailKey))
                    .limit(1).get();
                if (!replacement) {
                    return res.status(409).json({ success: false, lastVerificationEmail: true,
                        message: "Keep at least one verified email address enabled for account verification." });
                }
                const newKey = replacement.emailKey;
                try {
                    await runBatch(db, [
                        db.delete(accountEmailPendingOtps).where(pendingFor),
                        db.delete(accountEmailPreferencePendingOtps).where(prefPendingFor),
                        // FK: account_profiles.email_key -> verified_emails, so the
                        // profile must move before the old primary row is removed.
                        db.update(accountProfiles).set({ email: replacement.email, emailKey: newKey })
                            .where(and(
                                eq(accountProfiles.accountId, accountId),
                                eq(accountProfiles.emailKey, email),
                                sql`EXISTS (SELECT 1 FROM verified_emails WHERE account_id = ${accountId} AND email_key = ${newKey} AND is_primary = 0)`
                            )),
                        db.delete(verifiedEmails).where(and(eq(verifiedEmails.accountId, accountId), eq(verifiedEmails.emailKey, email))),
                        db.update(verifiedEmails).set({ isPrimary: true })
                            .where(and(
                                eq(verifiedEmails.accountId, accountId),
                                eq(verifiedEmails.emailKey, newKey),
                                sql`EXISTS (SELECT 1 FROM account_profiles WHERE account_id = ${accountId} AND email_key = ${newKey})`
                            )),
                        guard(db, 1,
                            sql`EXISTS (SELECT 1 FROM account_profiles WHERE account_id = ${accountId} AND email_key = ${newKey})`,
                            sql`NOT EXISTS (SELECT 1 FROM verified_emails WHERE account_id = ${accountId} AND email_key = ${email})`,
                            sql`EXISTS (SELECT 1 FROM verified_emails WHERE account_id = ${accountId} AND email_key = ${newKey} AND is_primary = 1)`,
                            sql`${anyUsableEmailSql(accountId, nowIso)} >= 1`)
                    ]);
                } catch (error) {
                    if (await sessionCurrent(req, nowIso)) throw error;
                    return sessionChanged(res);
                }
            } else {
                const rowDelete: BatchItem = verified
                    ? db.delete(verifiedEmails).where(and(eq(verifiedEmails.accountId, accountId), eq(verifiedEmails.emailKey, email)))
                    : db.delete(accountEmailUnverifiedAddresses).where(and(eq(accountEmailUnverifiedAddresses.accountId, accountId), eq(accountEmailUnverifiedAddresses.emailKey, email)));
                try {
                    await runBatch(db, [
                        db.delete(accountEmailPendingOtps).where(pendingFor),
                        db.delete(accountEmailPreferencePendingOtps).where(prefPendingFor),
                        db.delete(accountEmailPreferences).where(and(eq(accountEmailPreferences.accountId, accountId), eq(accountEmailPreferences.emailKey, email))),
                        rowDelete,
                        guard(db, 1,
                            sql`NOT EXISTS (SELECT 1 FROM verified_emails WHERE account_id = ${accountId} AND email_key = ${email})`,
                            sql`NOT EXISTS (SELECT 1 FROM account_email_unverified_addresses WHERE account_id = ${accountId} AND email_key = ${email})`,
                            sql`${anyUsableEmailSql(accountId, nowIso)} >= 1`)
                    ]);
                } catch (error) {
                    if (await sessionCurrent(req, nowIso)) throw error;
                    return sessionChanged(res);
                }
            }
            const newProfile = await loadProfile(accountId);
            const primary = newProfile ? await loadVerifiedRow(accountId, newProfile.emailKey) : undefined;
            return res.json({ success: true, deletedEmail: email, ...primarySummary(newProfile, primary, at) });
        } catch (error) {
            logger.error?.("Account email deletion failed:", errorName(error), errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to delete this email address right now." });
        }
    });

    // --- POST /api/account/emails (Render 2863) -----------------------------
    app.post("/api/account/emails", requireSession, requireRecentSecurityVerification, async (req, res) => {
        noStore(res);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const email = normalizeRegistrationEmail(body.email);
        if (!email) return res.status(400).json({ success: false, message: "Enter a valid email address." });
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        const alreadyAdded = () => res.status(409).json({ success: false, message: "This email address is already added to your account." });
        const tooMany = () => res.status(409).json({ success: false, message: "You can add at most 50 unverified email addresses." });
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) return sessionChanged(res);
            const existing = await db.select({ one: sql<number>`1` }).from(verifiedEmails)
                .where(and(eq(verifiedEmails.accountId, accountId), eq(verifiedEmails.emailKey, email))).limit(1).get()
                ?? await db.select({ one: sql<number>`1` }).from(accountEmailUnverifiedAddresses)
                    .where(and(eq(accountEmailUnverifiedAddresses.accountId, accountId), eq(accountEmailUnverifiedAddresses.emailKey, email))).limit(1).get();
            if (existing) return alreadyAdded();
            const count = await db.select({ c: sql<number>`COUNT(*)` }).from(accountEmailUnverifiedAddresses)
                .where(eq(accountEmailUnverifiedAddresses.accountId, accountId)).get();
            if (Number(count?.c ?? 0) >= ACCOUNT_EMAIL_UNVERIFIED_LIMIT) return tooMany();
            const id = crypto.randomUUID();
            try {
                await runBatch(db, [
                    db.insert(accountEmailUnverifiedAddresses).select(sql`SELECT ${id}, ${accountId}, ${email}, ${email}, ${nowIso}
                        WHERE ${liveSessionSql(session, nowIso)}
                          AND NOT EXISTS (SELECT 1 FROM verified_emails WHERE account_id = ${accountId} AND email_key = ${email})
                          AND NOT EXISTS (SELECT 1 FROM account_email_unverified_addresses WHERE account_id = ${accountId} AND email_key = ${email})
                          AND (SELECT COUNT(*) FROM account_email_unverified_addresses WHERE account_id = ${accountId}) < ${ACCOUNT_EMAIL_UNVERIFIED_LIMIT}`),
                    guard(db, 1, sql`EXISTS (SELECT 1 FROM account_email_unverified_addresses WHERE id = ${id})`)
                ]);
            } catch (error) {
                if (isUniqueViolation(error)) return alreadyAdded();
                if (!await sessionCurrent(req, nowIso)) return sessionChanged(res);
                const again = await db.select({ one: sql<number>`1` }).from(accountEmailUnverifiedAddresses)
                    .where(and(eq(accountEmailUnverifiedAddresses.accountId, accountId), eq(accountEmailUnverifiedAddresses.emailKey, email))).limit(1).get();
                if (again) return alreadyAdded();
                const after = await db.select({ c: sql<number>`COUNT(*)` }).from(accountEmailUnverifiedAddresses)
                    .where(eq(accountEmailUnverifiedAddresses.accountId, accountId)).get();
                if (Number(after?.c ?? 0) >= ACCOUNT_EMAIL_UNVERIFIED_LIMIT) return tooMany();
                throw error;
            }
            return res.status(201).json({
                success: true,
                emailAddress: { id, email, addedDate: addedDate(new Date(at)), verified: false }
            });
        } catch (error) {
            logger.error?.("Account email add failed:", errorName(error), errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to add this email address right now." });
        }
    });

    // --- POST /api/account/emails/send-code (Render 2933) -------------------
    app.post("/api/account/emails/send-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
        noStore(res);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const email = normalizeRegistrationEmail(body.email);
        if (!email) return res.status(400).json({ success: false, message: "Enter a valid email address." });
        if (!emailConfigured()) return res.status(503).json({ success: false, message: "Email verification is not configured yet." });
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        const username = String(session.username);
        let code: string;
        let codeHash: string | null = null;
        let emailHash: string;
        let ipHash: string;
        try {
            code = generateAlphaNumericCode();
            codeHash = hmac(`account-email-verification:${username}:${email}:${code}`);
            emailHash = hmac(`account-email-target:${email}`);
            ipHash = hmac(`account-email-ip:${getClientIp(req)}`);
        } catch (_error) {
            return res.status(503).json({ success: false, message: "Email verification is temporarily unavailable." });
        }
        const linked = () => res.status(409).json({ success: false, message: "This email address is already linked to an account." });
        const expirePending = async () => {
            if (!codeHash) return;
            await db.update(accountEmailPendingOtps).set({ expiresAt: dateOf(iso(now())) })
                .where(and(eq(accountEmailPendingOtps.accountId, accountId), eq(accountEmailPendingOtps.email, email), eq(accountEmailPendingOtps.codeHash, codeHash)))
                .run().catch(() => {});
        };
        const nowLinked = async () => db.select({ one: sql<number>`1` }).from(loginUsers)
            .where(sql`${linkedToAnyAccountSql(email)}`).limit(1).get();
        let responded = false;
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            if (!await sessionCurrent(req, nowIso)) { responded = true; return sessionChanged(res); }
            if (await nowLinked()) { responded = true; return linked(); }
            const limits = await sendLimits(accountId, emailHash, ipHash, at);
            if (limits.blocked) { responded = true; return rateLimited(res); }
            const expiresIso = iso(at + ACCOUNT_EMAIL_CODE_TTL_MS);
            try {
                await runBatch(db, [
                    purgeEventsSql(at),
                    db.insert(accountEmailSendEvents).values({ accountId, emailHash, ipHash, createdAt: dateOf(nowIso) }),
                    db.insert(accountEmailPendingOtps).select(sql`SELECT ${accountId}, ${email}, ${email}, ${session.token_hash}, ${codeHash}, 0, ${nowIso}, ${expiresIso}
                        WHERE ${liveSessionSql(session, nowIso)} AND NOT ${linkedToAnyAccountSql(email)}`)
                        .onConflictDoUpdate({
                            target: accountEmailPendingOtps.accountId,
                            set: {
                                email, emailKey: email, sessionTokenHash: session.token_hash, codeHash, attempts: 0,
                                createdAt: dateOf(nowIso), expiresAt: dateOf(expiresIso)
                            }
                        }),
                    guard(db, 1, ...limits.postconditions,
                        sql`EXISTS (SELECT 1 FROM account_email_pending_otps WHERE account_id = ${accountId} AND code_hash = ${codeHash})`)
                ]);
            } catch (error) {
                if (isUniqueViolation(error)) { responded = true; return linked(); }
                if (await accountSendsThisHour(accountId, at) > 5) { responded = true; return rateLimited(res); }
                if (!await sessionCurrent(req, nowIso)) { responded = true; return sessionChanged(res); }
                if (await nowLinked()) { responded = true; return linked(); }
                throw error;
            }
            const result = await sender({ to: email, ...accountEmailCodeEmail(code, ADD_CODE_SUBJECT, "email verification code") });
            if (!result.ok) {
                responded = true;
                await expirePending();
                logger.error?.("Account email verification was rejected by the mail provider:", result.message);
                return res.status(503).json({ success: false, message: "Unable to send the verification email right now." });
            }
            return res.json({ success: true, expiresInSeconds: ACCOUNT_EMAIL_CODE_TTL_MS / 1000, retryAfterSeconds: 60 });
        } catch (error) {
            await expirePending();
            if (isUniqueViolation(error)) { responded = true; return linked(); }
            logger.error?.("Account email verification request failed:", errorName(error), errorMessage(error));
            if (responded) return res;
            return res.status(503).json({ success: false, message: "Email verification is temporarily unavailable." });
        }
    });

    // --- POST /api/account/emails/verify-code (Render 3070) -----------------
    app.post("/api/account/emails/verify-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
        noStore(res);
        const body = (req.body ?? {}) as Record<string, unknown>;
        const email = normalizeRegistrationEmail(body.email);
        const code = normalizeAlphaNumericCode(body.code);
        if (!email || !code) {
            return res.status(400).json({ success: false, message: "Enter a valid email address and 5-character verification code." });
        }
        const session = req.loginSession!; // set by requireSession
        const accountId = session.account_id;
        const username = String(session.username);
        const linked = () => res.status(409).json({ success: false, message: "This email address is already linked to an account." });
        const invalidCode = () => res.status(400).json({ success: false, message: "The verification code is invalid or expired. Request a new code." });
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const expectedHash = hmac(`account-email-verification:${username}:${email}:${code}`);
            if (!await sessionCurrent(req, nowIso)) return sessionChanged(res);
            const pending = await db.select().from(accountEmailPendingOtps)
                .where(and(
                    eq(accountEmailPendingOtps.accountId, accountId),
                    eq(accountEmailPendingOtps.email, email),
                    eq(accountEmailPendingOtps.sessionTokenHash, session.token_hash),
                    gt(accountEmailPendingOtps.expiresAt, dateOf(nowIso)),
                    sql`attempts < ${ACCOUNT_EMAIL_CODE_ATTEMPT_LIMIT}`
            )).limit(1).get();
            if (!pending) return invalidCode();
            const reservation = await db.update(accountEmailPendingOtps)
                .set({ attempts: sql`attempts + 1` })
                .where(and(
                    eq(accountEmailPendingOtps.accountId, accountId),
                    eq(accountEmailPendingOtps.email, email),
                    eq(accountEmailPendingOtps.sessionTokenHash, session.token_hash),
                    eq(accountEmailPendingOtps.codeHash, pending.codeHash),
                    gt(accountEmailPendingOtps.expiresAt, dateOf(nowIso)),
                    lt(accountEmailPendingOtps.attempts, ACCOUNT_EMAIL_CODE_ATTEMPT_LIMIT)
                )).run();
            if (changesOf(reservation) !== 1) return invalidCode();
            if (!safeHexEqual(pending.codeHash, expectedHash)) {
                return res.status(400).json({ success: false, message: "The verification code is invalid or expired." });
            }
            const deletePending: BatchItem = db.delete(accountEmailPendingOtps)
                .where(and(eq(accountEmailPendingOtps.accountId, accountId), eq(accountEmailPendingOtps.codeHash, pending.codeHash)));
            if (await db.select({ one: sql<number>`1` }).from(loginUsers).where(sql`${linkedToAnyAccountSql(email)}`).limit(1).get()) {
                await db.delete(accountEmailPendingOtps).where(and(eq(accountEmailPendingOtps.accountId, accountId), eq(accountEmailPendingOtps.codeHash, pending.codeHash))).run();
                return linked();
            }
            const unverified = await db.select({ id: accountEmailUnverifiedAddresses.id, createdAt: accountEmailUnverifiedAddresses.createdAt })
                .from(accountEmailUnverifiedAddresses)
                .where(and(eq(accountEmailUnverifiedAddresses.accountId, accountId), eq(accountEmailUnverifiedAddresses.emailKey, email))).limit(1).get();
            const addedAt = unverified ? new Date(unverified.createdAt).toISOString() : nowIso;
            const pendingExists = sql`EXISTS (SELECT 1 FROM account_email_pending_otps WHERE account_id = ${accountId} AND code_hash = ${pending.codeHash})`;
            try {
                await runBatch(db, [
                    db.insert(verifiedEmails).select(sql`SELECT ${email}, ${email}, ${accountId}, 0, 1, ${nowIso}, ${addedAt}
                        WHERE ${pendingExists} AND NOT ${linkedToAnyAccountSql(email, accountId)}
                          AND NOT EXISTS (SELECT 1 FROM verified_emails WHERE email_key = ${email})`)
                        .onConflictDoNothing({ target: verifiedEmails.emailKey }),
                    db.insert(accountEmailPreferences).select(sql`SELECT ${accountId}, ${email}, 0, 'inactive', NULL, NULL, 0, ${nowIso}
                        WHERE EXISTS (SELECT 1 FROM verified_emails WHERE account_id = ${accountId} AND email_key = ${email})`)
                        .onConflictDoNothing({ target: [accountEmailPreferences.accountId, accountEmailPreferences.emailKey] }),
                    db.delete(accountEmailUnverifiedAddresses)
                        .where(and(eq(accountEmailUnverifiedAddresses.accountId, accountId), eq(accountEmailUnverifiedAddresses.emailKey, email))),
                    deletePending,
                    guard(db, 1,
                        sql`EXISTS (SELECT 1 FROM verified_emails WHERE account_id = ${accountId} AND email_key = ${email})`,
                        sql`NOT EXISTS (SELECT 1 FROM account_email_unverified_addresses WHERE account_id = ${accountId} AND email_key = ${email})`,
                        sql`NOT ${linkedToAnyAccountSql(email, accountId)}`)
                ]);
            } catch (error) {
                if (isUniqueViolation(error)) {
                    await db.delete(accountEmailPendingOtps).where(and(eq(accountEmailPendingOtps.accountId, accountId), eq(accountEmailPendingOtps.codeHash, pending.codeHash))).run();
                    return linked();
                }
                throw error;
            }
            return res.status(201).json({
                success: true,
                emailAddress: {
                    id: email,
                    email,
                    addedDate: addedDate(new Date(addedAt)),
                    verified: true,
                    useForAccountVerification: false,
                    verificationState: "inactive",
                    currentlyUsableForAccountVerification: false,
                    receiveSecurityNotifications: false
                }
            });
        } catch (error) {
            logger.error?.("Account email verification check failed:", errorName(error), errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to verify this email address right now." });
        }
    });
}
