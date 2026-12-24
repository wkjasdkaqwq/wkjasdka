// Community profile import ported from Render script/render/community-profile-sync.js
// (importCommunityProfileFields, initialCommunityUsername, normalize*Fields).
//
// D1 differences (migration item 3):
//   * Render serialised handle allocation with pg_advisory_xact_lock. D1 has no
//     interactive transactions, so the INSERT..SELECT ON CONFLICT below is
//     arbitrated by UNIQUE(community_username). The caller retries with the
//     next candidate when the batch fails on that unique constraint, which
//     covers two accounts racing for the same handle.
//   * TEXT[] membership ('x' = ANY(fields)) becomes CASE WHEN <0|1> built from
//     the validated field list in JS; the field names are never interpolated
//     as raw SQL.
//   * All joins use account_id (immutable), not username.
import { and, eq, sql, type SQL } from "drizzle-orm";
import { identityName } from "../identity/identity-keys.ts";
import type { BatchItem, Db } from "../db/db.ts";
import {
    accountAppearancePreferences,
    accountDisplayFormatPreferences,
    accountLanguagePreferences,
    accountPhoneNumbers,
    accountProfiles,
    communityAccountLinks,
    communityProfiles,
    loginUsers
} from "../db/schema.ts";

export const COMMUNITY_PROFILE_SYNC_FIELDS = Object.freeze([
    "name",
    "avatar",
    "gender",
    "birthDate",
    "phone",
    "email",
    "language",
    "appearance",
    "displayFormat"
] as const);
export type CommunityProfileSyncField = typeof COMMUNITY_PROFILE_SYNC_FIELDS[number];
export const COMMUNITY_PROFILE_BACKFILL_FIELDS: readonly CommunityProfileSyncField[] = Object.freeze(["name", "avatar"]);
export const COMMUNITY_PROFILE_REQUIRED_CONNECTION_FIELDS: readonly CommunityProfileSyncField[] = Object.freeze(["name", "avatar"]);

export const DEFAULT_COMMUNITY_DISPLAY_FORMAT = Object.freeze({
    dateOrder: "YMD",
    monthDisplay: "numeric",
    dateSeparator: "period",
    timeFormat: "12-hour",
    midnightHour: "zero",
    amPmMarker: "shown"
});

const SYNC_FIELD_SET = new Set<string>(COMMUNITY_PROFILE_SYNC_FIELDS);
const HANDLE_ATTEMPT_LIMIT = 20;

/** Render normalizeCommunityProfileSyncFields; null means invalid input. */
export function normalizeCommunityProfileSyncFields(value: unknown): CommunityProfileSyncField[] | null {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > COMMUNITY_PROFILE_SYNC_FIELDS.length) return null;
    const fields = [...new Set(value)];
    if (fields.some(field => typeof field !== "string" || !SYNC_FIELD_SET.has(field))) return null;
    return fields as CommunityProfileSyncField[];
}

/** Render normalizeCommunityConnectionFields; always includes name + avatar. */
export function normalizeCommunityConnectionFields(value: unknown): CommunityProfileSyncField[] | null {
    const fields = normalizeCommunityProfileSyncFields(value);
    if (fields === null) return null;
    return [...new Set([...COMMUNITY_PROFILE_REQUIRED_CONNECTION_FIELDS, ...fields])];
}

/** True when a failed batch was rejected by UNIQUE(community_username). */
export function isCommunityHandleConflict(error: unknown): boolean {
    let current: unknown = error;
    for (let depth = 0; current && depth < 5; depth++) {
        const message = (current as { message?: unknown }).message;
        if (typeof message === "string"
            && /UNIQUE constraint failed: community_profiles\.(community_username_key|community_username)\b/i.test(message)) return true;
        current = (current as { cause?: unknown }).cause;
    }
    return false;
}

export interface ProfileImportPlan {
    candidate: string;
    statements: BatchItem[];
    /** Postcondition for guard(): the Community profile row exists with the account's uid. */
    profileCheck: SQL;
}

/**
 * Plan the Community profile upsert for one account.
 * Returns null when the account has no account_profiles row (Render returned false).
 * Throws HandleAllocationExhausted when every candidate is already taken.
 */
export class HandleAllocationExhausted extends Error {
    constructor() {
        super("Community handle allocation exhausted");
        this.name = "HandleAllocationExhausted";
    }
}

export async function planCommunityProfileImport(
    db: Db,
    accountId: string,
    fields: readonly CommunityProfileSyncField[],
    nowIso: string,
    skip: ReadonlySet<string> = new Set()
): Promise<ProfileImportPlan | null> {
    const selected = new Set(fields);
    const has = (field: CommunityProfileSyncField) => (selected.has(field) ? sql`1` : sql`0`);

    const existing = await db
        .select({ communityUsername: communityProfiles.communityUsername })
        .from(communityProfiles)
        .where(eq(communityProfiles.accountId, accountId))
        .get();
    const profile = await db
        .select({ uid: accountProfiles.uid, username: loginUsers.username })
        .from(accountProfiles)
        .innerJoin(loginUsers, eq(loginUsers.accountId, accountProfiles.accountId))
        .where(eq(accountProfiles.accountId, accountId))
        .get();
    if (!profile) return null;

    let candidate = existing?.communityUsername ?? "";
    // Handle uniqueness is enforced on the folded key (0004), matching the
    // case-insensitive lookups of Render's LOWER(community_username).
    const handleKey = (value: string) => identityName(value)?.key ?? value;
    if (!candidate) {
        const isTaken = async (value: string) => {
            const row = await db
                .select({ one: sql`1` })
                .from(communityProfiles)
                .where(and(
                    sql`(${communityProfiles.communityUsername} = ${value} OR ${communityProfiles.communityUsernameKey} = ${handleKey(value)})`,
                    sql`${communityProfiles.accountId} <> ${accountId}`
                ))
                .limit(1)
                .get();
            return row !== undefined;
        };
        const base = `member-${profile.uid}`;
        const candidates: string[] = [profile.username, base, ...Array.from({ length: HANDLE_ATTEMPT_LIMIT }, (_, i) => `${base}-${i + 2}`)];
        candidate = "";
        for (const option of candidates) {
            if (skip.has(option)) continue;
            if (!await isTaken(option)) { candidate = option; break; }
        }
        if (!candidate) throw new HandleAllocationExhausted();
    }

    const excluded = (name: string) => sql.raw(`excluded."${name}"`);
    const keep = (name: string) => sql.raw(`"community_profiles"."${name}"`);
    const when = (field: CommunityProfileSyncField, name: string) => sql`CASE WHEN ${has(field)} THEN ${excluded(name)} ELSE ${keep(name)} END`;

    const insert = db.insert(communityProfiles).select(sql`SELECT
            profile.account_id,
            ${candidate},
            profile.uid,
            CASE WHEN ${has("name")} = 1 THEN profile.nickname END,
            CASE WHEN ${has("gender")} = 1 THEN profile.gender END,
            CASE WHEN ${has("birthDate")} = 1 THEN profile.birth_date END,
            NULL,
            CASE WHEN ${has("avatar")} = 1 THEN profile.avatar_key END,
            CASE WHEN ${has("phone")} = 1 THEN phone.phone_number END,
            CASE WHEN ${has("email")} = 1 THEN profile.email END,
            CASE WHEN ${has("language")} = 1 THEN language.primary_locale END,
            CASE WHEN ${has("appearance")} = 1 THEN appearance.appearance_preference END,
            CASE WHEN ${has("displayFormat")} = 1 THEN COALESCE(display_format.display_format, ${JSON.stringify(DEFAULT_COMMUNITY_DISPLAY_FORMAT)}) END,
            ${nowIso},
            ${nowIso},
            ${handleKey(candidate)}
        FROM ${accountProfiles} profile
        LEFT JOIN ${accountPhoneNumbers} phone ON phone.account_id = profile.account_id
        LEFT JOIN ${accountLanguagePreferences} language ON language.account_id = profile.account_id
        LEFT JOIN ${accountAppearancePreferences} appearance ON appearance.account_id = profile.account_id
        LEFT JOIN ${accountDisplayFormatPreferences} display_format ON display_format.account_id = profile.account_id
        WHERE profile.account_id = ${accountId}
          AND EXISTS (SELECT 1 FROM ${communityAccountLinks} WHERE ${communityAccountLinks.accountId} = ${accountId})`)
        .onConflictDoUpdate({
            target: communityProfiles.accountId,
            set: {
                communityUsername: sql`COALESCE(${keep("community_username")}, ${excluded("community_username")})`,
                uid: excluded("uid"),
                nickname: when("name", "nickname"),
                gender: when("gender", "gender"),
                birthDate: when("birthDate", "birth_date"),
                avatarKey: when("avatar", "avatar_key"),
                phoneNumber: when("phone", "phone_number"),
                email: when("email", "email"),
                preferredLocale: when("language", "preferred_locale"),
                appearancePreference: when("appearance", "appearance_preference"),
                displayFormat: when("displayFormat", "display_format"),
                updatedAt: new Date(nowIso)
            }
        });

    const profileCheck = sql`EXISTS (SELECT 1 FROM ${communityProfiles} WHERE ${communityProfiles.accountId} = ${accountId} AND ${communityProfiles.uid} = ${profile.uid})`;
    return { candidate, statements: [insert], profileCheck };
}
