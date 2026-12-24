// Two-step verification helpers ported from server.js 3380-3470. Render read
// these inside FOR UPDATE transactions; the Worker uses the same SELECTs for
// read paths and the SQL fragments below for atomic "last factor" checks
// inside conditional writes (see otherFactorExists()).
//
// All fragments are drizzle `sql` expressions built from schema columns, so
// column names are type-checked. They are meant to be used inside the same
// statement (WHERE / CASE / guard postconditions), never on their own.
import { and, eq, isNull } from "drizzle-orm";
import { sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/db.ts";
import {
    accountEmailPreferences,
    accountPasskeys,
    accountPhoneNumbers,
    accountRecoveryCodeSets,
    accountRecoveryCodes,
    accountTotp,
    accountTwoStepSettings,
    verifiedEmails
} from "../db/schema.ts";
import { normalizeE164Phone } from "./security.ts";

/** ISO instant or Date; stored/bound as fixed-width UTC TEXT. */
export type Instant = string | Date;

// Usable verification email: Render's rule (primary without preference row,
// or preference enabled / pending_enable already effective / pending_disable
// not yet effective).
export function usableEmailSql(now: Instant): SQL {
    return sql`(${accountEmailPreferences.emailKey} IS NULL
        OR ${accountEmailPreferences.verificationState} = 'enabled'
        OR (${accountEmailPreferences.verificationState} = 'pending_enable' AND ${accountEmailPreferences.enableEffectiveAt} <= ${now})
        OR (${accountEmailPreferences.verificationState} = 'pending_disable' AND ${accountEmailPreferences.disableEffectiveAt} > ${now}))`;
}

export type TwoStepMethod = "Authenticator" | "Recovery code" | "Passkey" | "Email" | "Phone";

/**
 * SQL boolean expression: another available two-step factor exists for the
 * account besides the one being removed. `credentialId` is required for
 * 'Passkey' (the passkey being deleted is excluded).
 */
export function otherFactorExists(method: TwoStepMethod, accountId: string, now: Instant, credentialId: string | null = null): SQL {
    const parts: Record<TwoStepMethod, () => SQL> = {
        "Authenticator": () => sql`EXISTS (SELECT 1 FROM ${accountTotp} WHERE ${accountTotp.accountId} = ${accountId} AND ${accountTotp.enabledAt} IS NOT NULL)`,
        "Recovery code": () => sql`EXISTS (SELECT 1 FROM ${accountRecoveryCodeSets}
            WHERE ${accountRecoveryCodeSets.accountId} = ${accountId} AND ${accountRecoveryCodeSets.enabledAt} IS NOT NULL AND ${accountRecoveryCodeSets.disabledAt} IS NULL
            AND EXISTS (SELECT 1 FROM ${accountRecoveryCodes} WHERE ${accountRecoveryCodes.accountId} = ${accountId} AND ${accountRecoveryCodes.usedAt} IS NULL))`,
        // `credential_id <> NULL` is never true in SQLite, so the exclusion is
        // only rendered when a credential is actually being removed.
        "Passkey": () => sql`EXISTS (SELECT 1 FROM ${accountPasskeys} WHERE ${accountPasskeys.accountId} = ${accountId}${credentialId === null ? sql`` : sql` AND ${accountPasskeys.credentialId} <> ${credentialId}`})`,
        "Email": () => sql`EXISTS (SELECT 1 FROM ${verifiedEmails}
            LEFT JOIN ${accountEmailPreferences} ON ${accountEmailPreferences.accountId} = ${verifiedEmails.accountId} AND ${accountEmailPreferences.emailKey} = ${verifiedEmails.emailKey}
            WHERE ${verifiedEmails.accountId} = ${accountId} AND ${usableEmailSql(now)})`,
        "Phone": () => sql`EXISTS (SELECT 1 FROM ${accountPhoneNumbers} WHERE ${accountPhoneNumbers.accountId} = ${accountId} AND ${accountPhoneNumbers.verifiedAt} IS NOT NULL)`
    };
    const chosen = (Object.keys(parts) as TwoStepMethod[]).filter(m => m !== method).map(m => parts[m]());
    return sql.join(chosen.map(part => sql`(${part})`), sql` OR `);
}

export async function getRecoveryCodeVerificationTargets(db: Db, accountId: string, now: Instant): Promise<{ emails: string[]; phone: string | null }> {
    const [emails, phone] = await Promise.all([
        db.select({ deliveryEmail: verifiedEmails.deliveryEmail })
            .from(verifiedEmails)
            .leftJoin(accountEmailPreferences, and(
                eq(accountEmailPreferences.accountId, verifiedEmails.accountId),
                eq(accountEmailPreferences.emailKey, verifiedEmails.emailKey)
            ))
            .where(and(eq(verifiedEmails.accountId, accountId), usableEmailSql(now)))
            .orderBy(verifiedEmails.deliveryEmail),
        db.select({ phoneNumber: accountPhoneNumbers.phoneNumber })
            .from(accountPhoneNumbers)
            .where(and(eq(accountPhoneNumbers.accountId, accountId), sql`${accountPhoneNumbers.verifiedAt} IS NOT NULL`))
            .limit(1)
    ]);
    return {
        emails: emails.map(row => row.deliveryEmail),
        phone: normalizeE164Phone(phone[0]?.phoneNumber) || null
    };
}

export async function getRecoveryCodeStatus(db: Db, accountId: string) {
    const [set, counts] = await Promise.all([
        db.select({ enabledAt: accountRecoveryCodeSets.enabledAt, disabledAt: accountRecoveryCodeSets.disabledAt })
            .from(accountRecoveryCodeSets)
            .where(eq(accountRecoveryCodeSets.accountId, accountId))
            .get(),
        db.select({
            totalCount: sql<number>`COUNT(*)`,
            usedCount: sql<number>`COALESCE(SUM(CASE WHEN ${accountRecoveryCodes.usedAt} IS NOT NULL THEN 1 ELSE 0 END), 0)`,
            availableCount: sql<number>`COALESCE(SUM(CASE WHEN ${accountRecoveryCodes.usedAt} IS NULL THEN 1 ELSE 0 END), 0)`
        })
            .from(accountRecoveryCodes)
            .where(eq(accountRecoveryCodes.accountId, accountId))
            .get()
    ]);
    const enabled = Boolean(set?.enabledAt && !set.disabledAt);
    return {
        enabled,
        enabledAt: enabled ? set!.enabledAt : null,
        totalCount: Number(counts?.totalCount || 0),
        usedCount: Number(counts?.usedCount || 0),
        availableCount: Number(counts?.availableCount || 0)
    };
}

export async function getTwoStepAvailableMethods(db: Db, accountId: string, now: Instant) {
    const [totp, recovery, passkeys, targets] = await Promise.all([
        db.select({ one: sql`1` }).from(accountTotp)
            .where(and(eq(accountTotp.accountId, accountId), sql`${accountTotp.enabledAt} IS NOT NULL`)).limit(1),
        db.select({ one: sql`1` }).from(accountRecoveryCodeSets)
            .where(and(
                eq(accountRecoveryCodeSets.accountId, accountId),
                sql`${accountRecoveryCodeSets.enabledAt} IS NOT NULL`,
                isNull(accountRecoveryCodeSets.disabledAt),
                sql`EXISTS (SELECT 1 FROM ${accountRecoveryCodes} WHERE ${accountRecoveryCodes.accountId} = ${accountId} AND ${accountRecoveryCodes.usedAt} IS NULL)`
            )).limit(1),
        db.select({ one: sql`1` }).from(accountPasskeys).where(eq(accountPasskeys.accountId, accountId)).limit(1),
        getRecoveryCodeVerificationTargets(db, accountId, now)
    ]);
    const methods: TwoStepMethod[] = [];
    if (totp.length) methods.push("Authenticator");
    if (recovery.length) methods.push("Recovery code");
    if (targets.emails.length) methods.push("Email");
    if (targets.phone) methods.push("Phone");
    if (passkeys.length) methods.push("Passkey");
    return { methods, targets };
}

export async function isTwoStepEnabled(db: Db, accountId: string): Promise<boolean> {
    const state = await db.select({ enabledAt: accountTwoStepSettings.enabledAt })
        .from(accountTwoStepSettings)
        .where(eq(accountTwoStepSettings.accountId, accountId))
        .get();
    return Boolean(state?.enabledAt);
}
