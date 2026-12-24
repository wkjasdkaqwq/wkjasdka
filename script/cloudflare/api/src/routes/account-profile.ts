// Account profile and manual Community profile retrieval (migration items 3-4),
// ported from script/render/server.js:
//   GET  /api/account/profile               (5012-5070)
//   PUT  /api/account/profile               (5251-5384)  item 4
//   POST /api/account/community-profile/sync (5072-5138)
//
// Item 6: avatarUrl is a signed read URL (avatar-storage.ts); a signing failure
// makes GET /api/account/profile answer 503 like Render. When a manual sync
// imports the "avatar" field, the Community avatar key that gets replaced is
// deleted afterwards if neither profile references it any more.
//
// D1 port notes:
//   * Render ran the retrieval in a READ COMMITTED transaction that locked the
//     link row and rechecked the session. Here the import and the link update
//     run in one batch whose guard() also requires the session to be current,
//     so a concurrent revoke or rename fails the batch (409), not a partial write.
//   * Rename (PUT): Render moved ~25 username-keyed tables to the new name in one
//     transaction. D1 keys everything by account_id, so a rename is two writes —
//     login_users (username, username_key) and account_profiles, whose username
//     follows through ON UPDATE CASCADE.
//   * The replaced Community avatar is cleaned up after the batch commits
//     (Render deleteAvatarObjectIfUnreferenced, server.js 5125).
import type { Express, Request, Response } from "express";
import { and, eq, sql } from "drizzle-orm";
import { guard, runBatch, type BatchItem } from "../db/db.ts";
import { accountProfiles, communityAccountLinks, communityProfiles, loginUsers } from "../db/schema.ts";
import { normalizeRegistrationBirthDate, normalizeRegistrationName, usernameIdentityKey } from "../lib/account-security.ts";
import { validSourceSessionSql } from "../lib/community-sso.ts";
import {
    isCommunityHandleConflict,
    normalizeCommunityProfileSyncFields,
    planCommunityProfileImport
} from "../lib/community-profile-sync.ts";
import { iso } from "../lib/security.ts";
import { signAvatarUrl } from "../lib/avatar-url.ts";
import type { AvatarStorage, AvatarUrlSigner } from "../lib/avatar-storage.ts";
import { deleteAvatarObjectIfUnreferenced, requestBaseUrl } from "./account-avatar.ts";
import type { AppDeps } from "../types.ts";

export interface AccountProfileRouteOptions {
    signer: AvatarUrlSigner;
    baseUrl?: string;
    storage?: AvatarStorage;
}

function errorMessage(error: unknown): string | undefined {
    let current: unknown = error;
    for (let depth = 0; current && depth < 5; depth++) {
        const message = (current as { message?: unknown }).message;
        if (typeof message === "string" && message) return message;
        current = (current as { cause?: unknown }).cause;
    }
    return undefined;
}

/** Render normalizeAccountUsername (server.js 297): NFKC, 1-128 code points, letter/digit first. */
export function normalizeAccountUsername(value: unknown): string {
    if (typeof value !== "string") return "";
    const username = value.trim().normalize("NFKC");
    const length = Array.from(username).length;
    if (length < 1 || length > 128 || !/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(username)) return "";
    return username;
}

/** Render normalizeAccountNickname (server.js 305): 1-161 code points, no control characters. */
function normalizeAccountNickname(value: unknown): string {
    if (typeof value !== "string") return "";
    const nickname = value.trim().replace(/\s+/gu, " ");
    const length = Array.from(nickname).length;
    if (!length || length > 161 || /[\x00-\x1f\x7f]/u.test(nickname)) return "";
    return nickname;
}

function uniqueUsernameConflict(error: unknown): boolean {
    let current: unknown = error;
    for (let depth = 0; current && depth < 5; depth++) {
        const message = (current as { message?: unknown }).message;
        if (typeof message === "string" && /UNIQUE constraint failed: login_users\.(username|username_key)/i.test(message)) return true;
        current = (current as { cause?: unknown }).cause;
    }
    return false;
}

function invalidUsernameConstraint(error: unknown): boolean {
    let current: unknown = error;
    for (let depth = 0; current && depth < 5; depth++) {
        const message = (current as { message?: unknown }).message;
        if (typeof message === "string" && /CHECK constraint failed: (username|username_key)/i.test(message)) return true;
        current = (current as { cause?: unknown }).cause;
    }
    return false;
}

export function registerAccountProfileRoutes(app: Express, deps: AppDeps, options: AccountProfileRouteOptions): void {
    const { db, ensureSchema, logger, now, sessionAuth } = deps;

    app.get("/api/account/profile", sessionAuth.requireSession, async (req: Request, res: Response) => {
        const session = req.loginSession!;
        try {
            const row = await db
                .select({
                    uid: accountProfiles.uid,
                    username: accountProfiles.username,
                    email: accountProfiles.email,
                    nickname: accountProfiles.nickname,
                    firstName: accountProfiles.firstName,
                    lastName: accountProfiles.lastName,
                    gender: accountProfiles.gender,
                    createdDate: sql<string>`strftime('%Y.%m.%d', ${accountProfiles.createdAt})`,
                    birthDate: accountProfiles.birthDate,
                    avatarKey: accountProfiles.avatarKey,
                    communityLinked: sql<number>`(${communityAccountLinks.accountId} IS NOT NULL)`,
                    selectedProfileFields: communityAccountLinks.selectedProfileFields,
                    lastManualProfileFields: communityAccountLinks.lastManualProfileFields,
                    profileSyncedAt: sql<string | null>`COALESCE(${communityAccountLinks.manualProfileSyncedAt}, ${communityAccountLinks.initialProfileSyncedAt})`
                })
                .from(accountProfiles)
                .leftJoin(communityAccountLinks, eq(communityAccountLinks.accountId, accountProfiles.accountId))
                .where(eq(accountProfiles.accountId, session.account_id))
                .limit(1)
                .get();
            if (!row) {
                return res.status(404).json({ success: false, message: "Account profile not found." });
            }
            const syncedAt = row.profileSyncedAt;
            return res.status(200).json({
                success: true,
                uid: String(row.uid),
                username: row.username,
                email: row.email,
                createdDate: row.createdDate,
                nickname: row.nickname,
                firstName: row.firstName,
                lastName: row.lastName,
                gender: row.gender,
                birthDate: row.birthDate,
                communityLinked: Number(row.communityLinked) === 1,
                communitySelectedProfileFields: Array.isArray(row.selectedProfileFields) ? row.selectedProfileFields : [],
                communityLastManualProfileFields: Array.isArray(row.lastManualProfileFields) ? row.lastManualProfileFields : [],
                communityProfileSyncedAt: syncedAt ? new Date(syncedAt).toISOString() : null,
                avatarUrl: row.avatarKey
                    ? await signAvatarUrl(options.signer, requestBaseUrl(req, options.baseUrl), row.avatarKey, row.uid, now())
                    : null
            });
        } catch (error) {
            logger.error?.("Account profile read failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to load your account profile right now." });
        }
    });

    app.post("/api/account/community-profile/sync", sessionAuth.requireSession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = req.loginSession!;
        const body = (req.body ?? {}) as Record<string, unknown>;
        const selectedProfileFields = normalizeCommunityProfileSyncFields(body.selectedProfileFields);
        if (selectedProfileFields === null || selectedProfileFields.length === 0) {
            return res.status(400).json({ success: false, message: "Select at least one Community profile field to retrieve." });
        }

        const skip = new Set<string>();
        try {
            await ensureSchema();
            const linked = await db
                .select({ accountId: communityAccountLinks.accountId })
                .from(communityAccountLinks)
                .where(eq(communityAccountLinks.accountId, session.account_id))
                .limit(1)
                .get();
            if (!linked) {
                return res.status(409).json({ success: false, communityLinked: false, message: "Connect your SpecialGo account to Community first." });
            }
            // Render read the Community avatar key being replaced before the import.
            const previousCommunityAvatar = selectedProfileFields.includes("avatar")
                ? await db
                    .select({ uid: communityProfiles.uid, avatarKey: communityProfiles.avatarKey })
                    .from(communityProfiles)
                    .where(eq(communityProfiles.accountId, session.account_id))
                    .limit(1)
                    .get()
                : undefined;

            for (let attempt = 0; attempt < 20; attempt++) {
                const at = now();
                const nowIso = iso(at);
                const plan = await planCommunityProfileImport(db, session.account_id, selectedProfileFields, nowIso, skip);
                if (!plan) throw new Error("The SpecialGo account profile was not found during Community profile retrieval.");
                // guard(1) covers the UPDATE above (changes() = rows matched), so the
                // link must exist; the postconditions recheck profile and session.
                const items: BatchItem[] = [
                    ...plan.statements,
                    db.update(communityAccountLinks)
                        .set({ manualProfileSyncedAt: new Date(nowIso), lastManualProfileFields: selectedProfileFields })
                        .where(eq(communityAccountLinks.accountId, session.account_id)),
                    guard(db, 1,
                        plan.profileCheck,
                        validSourceSessionSql(session.token_hash, at))
                ];
                try {
                    await runBatch(db, items);
                    if (previousCommunityAvatar?.avatarKey) {
                        try {
                            await deleteAvatarObjectIfUnreferenced(options.storage, db, previousCommunityAvatar.avatarKey, previousCommunityAvatar.uid);
                        } catch (cleanupError) {
                            logger.warn?.("Replaced Community avatar cleanup failed:", (cleanupError as Error).name);
                        }
                    }
                    return res.status(200).json({ success: true, syncedFields: selectedProfileFields });
                } catch (error) {
                    if (isCommunityHandleConflict(error)) { skip.add(plan.candidate); continue; }
                    logger.warn?.("Manual Community profile retrieval batch rejected:", errorMessage(error));
                    return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
                }
            }
            logger.error?.("Manual Community profile retrieval failed: handle allocation exhausted");
            return res.status(503).json({ success: false, message: "Community profile information could not be retrieved right now." });
        } catch (error) {
            logger.error?.("Manual Community profile retrieval failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Community profile information could not be retrieved right now." });
        }
    });

    app.put("/api/account/profile", sessionAuth.requireSession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = req.loginSession!;
        const body = (req.body ?? {}) as Record<string, unknown>;
        const hasUsernameUpdate = body.username !== undefined;
        const hasNicknameUpdate = body.nickname !== undefined;
        const hasFirstNameUpdate = body.firstName !== undefined;
        const hasLastNameUpdate = body.lastName !== undefined;
        const hasNameUpdate = hasFirstNameUpdate || hasLastNameUpdate;
        const hasGenderUpdate = body.gender !== undefined;
        const hasBirthDateUpdate = body.birthDate !== undefined;
        const username = hasUsernameUpdate ? normalizeAccountUsername(body.username) : null;
        const nickname = hasNicknameUpdate ? normalizeAccountNickname(body.nickname) : null;
        const firstName = hasNameUpdate ? normalizeRegistrationName(body.firstName) : null;
        const lastName = hasNameUpdate ? normalizeRegistrationName(body.lastName) : null;
        const gender = hasGenderUpdate ? body.gender : null;
        const birthDate = hasBirthDateUpdate ? normalizeRegistrationBirthDate(body.birthDate, body.timezoneOffsetMinutes) : null;
        if ((!hasUsernameUpdate && !hasNicknameUpdate && !hasNameUpdate && !hasGenderUpdate && !hasBirthDateUpdate)
            || (hasUsernameUpdate && !username)
            || (hasNicknameUpdate && !nickname)
            || (hasNameUpdate && (!firstName || !lastName))
            || (hasGenderUpdate && !(gender === "male" || gender === "female" || gender === "prefer-not-to-say"))
            || (hasBirthDateUpdate && !birthDate)) {
            return res.status(400).json({ success: false, message: "Enter valid account profile details." });
        }

        try {
            await ensureSchema();
            const at = now();
            const items: BatchItem[] = [];
            // Render compared usernames with LOWER(); the identity key is the
            // stronger (NFKC + full fold) comparison used for uniqueness.
            const requestedKey = username ? usernameIdentityKey(username) : null;
            const renames = Boolean(username) && requestedKey !== session.username_key;
            if (renames) {
                items.push(db.update(loginUsers)
                    .set({ username: username!, usernameKey: requestedKey! })
                    .where(and(eq(loginUsers.accountId, session.account_id), eq(loginUsers.username, session.username))));
            }
            items.push(db.update(accountProfiles)
                .set({
                    nickname: nickname ?? sql`${accountProfiles.nickname}`,
                    firstName: firstName ?? sql`${accountProfiles.firstName}`,
                    lastName: lastName ?? sql`${accountProfiles.lastName}`,
                    gender: (gender as "male" | "female" | "prefer-not-to-say" | null) ?? sql`${accountProfiles.gender}`,
                    birthDate: birthDate ?? sql`${accountProfiles.birthDate}`
                })
                .where(eq(accountProfiles.accountId, session.account_id)));
            items.push(guard(db, 1,
                sql`EXISTS (SELECT 1 FROM ${accountProfiles} WHERE ${accountProfiles.accountId} = ${session.account_id})`,
                validSourceSessionSql(session.token_hash, at)));
            try {
                await runBatch(db, items);
            } catch (error) {
                if (uniqueUsernameConflict(error)) {
                    return res.status(409).json({ success: false, message: "That username is already in use." });
                }
                if (invalidUsernameConstraint(error)) {
                    // 0001 restricts stored usernames to ASCII; Unicode username
                    // rules are migration item 8.
                    return res.status(400).json({ success: false, message: "Enter valid account profile details." });
                }
                logger.warn?.("Account profile update batch rejected:", errorMessage(error));
                return res.status(409).json({ success: false, message: "Your account changed. Please try again." });
            }
            const updated = await db
                .select({
                    uid: accountProfiles.uid,
                    username: accountProfiles.username,
                    nickname: accountProfiles.nickname,
                    firstName: accountProfiles.firstName,
                    lastName: accountProfiles.lastName,
                    gender: accountProfiles.gender,
                    birthDate: accountProfiles.birthDate
                })
                .from(accountProfiles)
                .where(eq(accountProfiles.accountId, session.account_id))
                .limit(1)
                .get();
            if (!updated) return res.status(404).json({ success: false, message: "Account profile not found." });
            return res.status(200).json({
                success: true,
                uid: String(updated.uid),
                username: updated.username,
                nickname: updated.nickname,
                firstName: updated.firstName,
                lastName: updated.lastName,
                gender: updated.gender,
                birthDate: updated.birthDate
            });
        } catch (error) {
            logger.error?.("Account profile update failed:", errorMessage(error));
            return res.status(503).json({ success: false, message: "Unable to save your account profile right now." });
        }
    });
}
