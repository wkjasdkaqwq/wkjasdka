// Community friend requests (migration item 5), ported from Render's
// community-friend-requests.js:
//   GET  /api/community/friend-requests   friend-requests.js 149  notifications + friends
//   POST /api/community/friend-requests   friend-requests.js 208  send / accept / decline / remove (20 / 1 h)
//
// D1 port notes:
//   * Rows are keyed by account_id (account_a < account_b in BINARY collation,
//     the same order Render's UTF-8 accountPair produced); profiles and
//     usernames are resolved by join so renames stay consistent.
//   * Render serialised each pair with two pg advisory locks. D1 has no
//     interactive transactions, so every branch is one conditional write
//     (WHERE status = ... AND requester = ...) and the read → write sequence
//     re-runs up to three times when the state changed underneath it. The
//     UNIQUE(account_a, account_b) constraint arbitrates simultaneous inserts;
//     the loser re-reads and accepts the winner's pending request, which is the
//     outcome Render's pair lock produced.
//   * The hourly rate limit is folded into the INSERT..SELECT / UPDATE so a
//     concurrent burst cannot overshoot it (0 changed rows + count >= 20 → 429).
import crypto from "node:crypto";
import type { Express, Request, Response } from "express";
import { and, desc, eq, ne, or, sql } from "drizzle-orm";
import { changesOf, type Db } from "../db/db.ts";
import { communityFriendRequests, communityProfiles, loginUsers } from "../db/schema.ts";
import { parseAuthor } from "../lib/community-core.ts";
import { buildFriendPushPayload, cleanPushActorName, triggerFriendPush, type SendFriendPush } from "../lib/community-friend-push.ts";
import { createCommunitySessionGuard, type CommunitySession } from "../lib/community-sso.ts";
import { iso } from "../lib/security.ts";
import { identityName } from "../identity/identity-keys.ts";
import type { AppDeps } from "../types.ts";

export const COMMUNITY_FRIEND_REQUESTS_PATH = "/api/community/friend-requests";
export const FRIEND_REQUEST_RATE_LIMIT = 20;
export const FRIEND_REQUEST_RATE_WINDOW_MS = 60 * 60 * 1000;
const WRITE_ATTEMPTS = 3;

const fr = communityFriendRequests;

function errorMessage(error: unknown): string | undefined {
    let current: unknown = error;
    for (let depth = 0; current && depth < 5; depth++) {
        const message = (current as { message?: unknown }).message;
        if (typeof message === "string" && message) return message;
        return undefined;
    }
    return undefined;
}

function isUniqueViolation(error: unknown): boolean {
    // Drizzle wraps driver errors (DrizzleQueryError) with the SQLite message in cause.
    let current: unknown = error;
    for (let depth = 0; current && depth < 5; depth++) {
        const message = (current as { message?: unknown }).message;
        if (typeof message === "string" && /UNIQUE constraint failed: community_friend_requests\./i.test(message)) return true;
        current = (current as { cause?: unknown }).cause;
    }
    return false;
}

function jsonError(res: Response, status: number, message: string): void {
    res.status(status).json({ success: false, message });
}

function communitySession(req: Request): CommunitySession {
    const session = req.communitySession;
    if (!session) throw new Error("Community session guard did not run");
    return session;
}

/** Render accountPair: UTF-8 byte order (BINARY collation for TEXT columns). */
export function accountPair(first: string, second: string): [string, string] {
    return Buffer.compare(Buffer.from(first, "utf8"), Buffer.from(second, "utf8")) <= 0
        ? [first, second]
        : [second, first];
}

/** Render parseCommunityHandle: NFKC, 1-128 code points, letter/digit first. */
export function parseCommunityHandle(value: unknown): string | null {
    return parseAuthor(value) ?? null;
}

function trimmedOrNull(value: string | null | undefined): string | null {
    return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Render: COALESCE(NULLIF(BTRIM(handle), ''), NULLIF(BTRIM(nickname), ''), username). */
function friendIdentity(row: { username: string; communityUsername: string | null; nickname: string | null }) {
    const handle = trimmedOrNull(row.communityUsername) ?? row.username;
    const displayName = trimmedOrNull(row.nickname) ?? handle;
    return { username: row.username, handle, displayName };
}

interface FriendRequestRow {
    id: string;
    accountA: string;
    accountB: string;
    requesterAccountId: string;
    status: "pending" | "accepted" | "declined";
    createdAt: Date;
    updatedAt: Date;
}

function mapRequest(row: { id: string; status: string; createdAt: Date }, recipientHandle: string) {
    return {
        id: row.id,
        status: row.status,
        recipientHandle,
        createdAt: row.createdAt.toISOString()
    };
}

async function readPair(db: Db, accountA: string, accountB: string): Promise<FriendRequestRow | null> {
    const row = await db
        .select({
            id: fr.id,
            accountA: fr.accountA,
            accountB: fr.accountB,
            requesterAccountId: fr.requesterAccountId,
            status: fr.status,
            createdAt: fr.createdAt,
            updatedAt: fr.updatedAt
        })
        .from(fr)
        .where(and(eq(fr.accountA, accountA), eq(fr.accountB, accountB)))
        .limit(1)
        .get();
    return row ?? null;
}

/** Sender's friend requests in the last hour that still count (Render: pending, accepted). */
async function recentRequestCount(db: Db, requesterAccountId: string, windowStart: string): Promise<number> {
    const row = await db
        .select({ n: sql<number>`COUNT(*)` })
        .from(fr)
        .where(and(
            eq(fr.requesterAccountId, requesterAccountId),
            sql`${fr.createdAt} > ${windowStart}`,
            or(eq(fr.status, "pending"), eq(fr.status, "accepted"))
        ))
        .get();
    return Number(row?.n ?? 0);
}

interface RecipientLookup {
    recipient: { accountId: string; username: string; communityUsername: string; preferredLocale: string | null };
    requester: { username: string; communityUsername: string; nickname: string | null } | null;
}

async function lookupRecipient(db: Db, handle: string, requesterAccountId: string): Promise<RecipientLookup | null> {
    const identity = identityName(handle);
    if (!identity) return null;
    const recipient = await db
        .select({
            accountId: communityProfiles.accountId,
            username: loginUsers.username,
            communityUsername: communityProfiles.communityUsername,
            preferredLocale: communityProfiles.preferredLocale
        })
        .from(communityProfiles)
        .innerJoin(loginUsers, eq(loginUsers.accountId, communityProfiles.accountId))
        .where(or(eq(communityProfiles.communityUsernameKey, identity.key), eq(communityProfiles.communityUsername, identity.display)))
        .limit(1)
        .get();
    if (!recipient) return null;
    const requester = await db
        .select({
            username: loginUsers.username,
            communityUsername: communityProfiles.communityUsername,
            nickname: communityProfiles.nickname
        })
        .from(communityProfiles)
        .innerJoin(loginUsers, eq(loginUsers.accountId, communityProfiles.accountId))
        .where(eq(communityProfiles.accountId, requesterAccountId))
        .limit(1)
        .get();
    return { recipient, requester: requester ?? null };
}

export interface CommunityFriendRouteOptions {
    /** item 7: Web Push delivery (defaults to the real VAPID delivery). Receives the account id. */
    sendPushNotification?: SendFriendPush;
    /** item 7: keeps fire-and-forget delivery alive after the response in Workers. */
    waitUntil?: (promise: Promise<unknown>) => void;
}

export function registerCommunityFriendRoutes(app: Express, deps: AppDeps, options: CommunityFriendRouteOptions = {}): void {
    const { db, ensureSchema, logger, now } = deps;
    const { sendPushNotification, waitUntil } = options;
    const { requireRegisteredCommunitySession } = createCommunitySessionGuard({ db, ensureSchema, logger, now });

    app.get(COMMUNITY_FRIEND_REQUESTS_PATH, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const me = communitySession(req).account_id;
        try {
            await ensureSchema();
            const otherAccountId = sql<string>`(CASE WHEN ${fr.accountA} = ${me} THEN ${fr.accountB} ELSE ${fr.accountA} END)`;
            const notificationAt = sql`(CASE WHEN ${fr.status} = 'pending' THEN ${fr.createdAt} ELSE ${fr.updatedAt} END)`;
            const rows = await db
                .select({
                    id: fr.id,
                    status: fr.status,
                    createdAt: fr.createdAt,
                    updatedAt: fr.updatedAt,
                    username: loginUsers.username,
                    communityUsername: communityProfiles.communityUsername,
                    nickname: communityProfiles.nickname
                })
                .from(fr)
                .innerJoin(loginUsers, eq(loginUsers.accountId, otherAccountId))
                .leftJoin(communityProfiles, eq(communityProfiles.accountId, loginUsers.accountId))
                .where(and(
                    or(eq(fr.accountA, me), eq(fr.accountB, me)),
                    or(
                        eq(fr.status, "accepted"),
                        and(eq(fr.status, "pending"), ne(fr.requesterAccountId, me))
                    )
                ))
                .orderBy(desc(notificationAt), desc(fr.id))
                .limit(50);
            const notifications = rows.map(row => ({
                id: row.id,
                type: row.status === "pending" ? "incoming_request" : "friend_accepted",
                status: row.status,
                ...friendIdentity(row),
                createdAt: (row.status === "pending" ? row.createdAt : row.updatedAt).toISOString()
            }));
            const friendRows = await db
                .select({
                    id: fr.id,
                    username: loginUsers.username,
                    communityUsername: communityProfiles.communityUsername,
                    nickname: communityProfiles.nickname
                })
                .from(fr)
                .innerJoin(loginUsers, eq(loginUsers.accountId, otherAccountId))
                .leftJoin(communityProfiles, eq(communityProfiles.accountId, loginUsers.accountId))
                .where(and(
                    or(eq(fr.accountA, me), eq(fr.accountB, me)),
                    eq(fr.status, "accepted")
                ))
                .orderBy(desc(fr.updatedAt), desc(fr.id));
            const friends = friendRows.map(row => ({ id: row.id, ...friendIdentity(row) }));
            return res.status(200).json({ success: true, notifications, friends });
        } catch (error) {
            logger.error?.("Community friend notifications could not be loaded:", errorMessage(error));
            return jsonError(res, 503, "Friend notifications could not be loaded right now. Please try again.");
        }
    });

    app.post(COMMUNITY_FRIEND_REQUESTS_PATH, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const me = communitySession(req).account_id;
        const recipientHandle = parseCommunityHandle(req.body?.recipientHandle);
        if (!recipientHandle) return jsonError(res, 400, "The recipient handle is invalid.");
        const action = req.body?.action;
        try {
            await ensureSchema();
            const lookup = await lookupRecipient(db, recipientHandle, me);
            if (!lookup) return jsonError(res, 404, "The Community profile was not found.");
            const { recipient, requester } = lookup;
            if (!requester) return jsonError(res, 409, "Your Community profile is not available yet.");
            if (recipient.accountId === me) return jsonError(res, 400, "You cannot send a friend request to yourself.");

            const [accountA, accountB] = accountPair(me, recipient.accountId);
            const pair = and(eq(fr.accountA, accountA), eq(fr.accountB, accountB));

            for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
                const existing = await readPair(db, accountA, accountB);
                const at = now();
                const atIso = iso(at);

                if (action === "remove") {
                    const removableStatus = existing?.status === "accepted"
                        ? "accepted"
                        : existing?.status === "pending" && existing.requesterAccountId === me
                            ? "pending"
                            : null;
                    if (!existing || !removableStatus) return jsonError(res, 409, "There is no friendship or outgoing request to remove.");
                    const removed = await db.delete(fr)
                        .where(and(eq(fr.id, existing.id), eq(fr.status, removableStatus), removableStatus === "accepted"
                            ? undefined
                            : eq(fr.requesterAccountId, me)))
                        .run();
                    if (changesOf(removed) === 1) return res.status(200).json({ success: true, status: "removed", outcome: "removed" });
                    if (!await readPair(db, accountA, accountB)) return res.status(200).json({ success: true, status: "removed", outcome: "removed" });
                    return jsonError(res, 409, "There is no friendship or outgoing request to remove.");
                }

                if (action === "decline") {
                    if (!existing || existing.status !== "pending" || existing.requesterAccountId === me) {
                        return jsonError(res, 409, "There is no incoming friend request to decline.");
                    }
                    const declined = await db.update(fr)
                        .set({ status: "declined", updatedAt: new Date(at) })
                        .where(and(eq(fr.id, existing.id), eq(fr.status, "pending"), ne(fr.requesterAccountId, me)))
                        .run();
                    if (changesOf(declined) === 1) {
                        return res.status(200).json({
                            success: true,
                            status: "declined",
                            outcome: "declined",
                            request: mapRequest({ id: existing.id, status: "declined", createdAt: existing.createdAt }, recipient.communityUsername)
                        });
                    }
                    continue;
                }

                if (existing?.status === "accepted") {
                    return res.status(200).json({
                        success: true, status: "accepted", outcome: "already_friends", request: mapRequest(existing, recipient.communityUsername)
                    });
                }
                if (existing?.status === "pending" && existing.requesterAccountId === me) {
                    return res.status(200).json({
                        success: true, status: "pending", outcome: "already_pending", request: mapRequest(existing, recipient.communityUsername)
                    });
                }
                if (existing?.status === "pending") {
                    // Reverse pending request: adding the requester accepts it.
                    const accepted = await db.update(fr)
                        .set({ status: "accepted", updatedAt: new Date(at) })
                        .where(and(eq(fr.id, existing.id), eq(fr.status, "pending"), eq(fr.requesterAccountId, existing.requesterAccountId)))
                        .run();
                    if (changesOf(accepted) !== 1) continue;
                    triggerFriendPush(
                        sendPushNotification, logger, existing.requesterAccountId,
                        buildFriendPushPayload("accepted", existing.id,
                            cleanPushActorName(friendIdentity({ username: recipient.username, communityUsername: requester.communityUsername, nickname: requester.nickname }).displayName, "Someone"),
                            recipient.preferredLocale),
                        "friend-accepted",
                        waitUntil
                    );
                    return res.status(200).json({
                        success: true, status: "accepted", outcome: "accepted",
                        request: mapRequest({ id: existing.id, status: "accepted", createdAt: existing.createdAt }, recipient.communityUsername)
                    });
                }

                // New request, or a declined pair becomes pending again (created_at resets,
                // as in Render). The rate limit is part of the same statement.
                const id = crypto.randomUUID();
                const windowStart = iso(at - FRIEND_REQUEST_RATE_WINDOW_MS);
                const underLimit = sql`(SELECT COUNT(*) FROM ${fr}
                    WHERE ${fr.requesterAccountId} = ${me}
                      AND ${fr.createdAt} > ${windowStart}
                      AND ${fr.status} IN ('pending', 'accepted')) < ${FRIEND_REQUEST_RATE_LIMIT}`;
                let written;
                try {
                    written = existing
                        ? await db.update(fr)
                            .set({ requesterAccountId: me, status: "pending", createdAt: new Date(at), updatedAt: new Date(at) })
                            .where(and(eq(fr.id, existing.id), eq(fr.status, "declined"), underLimit))
                            .run()
                        : await db.insert(fr).select(sql`SELECT
                            ${id}, ${accountA}, ${accountB}, ${me}, 'pending', ${atIso}, ${atIso}
                            WHERE ${underLimit}`);
                } catch (error) {
                    if (isUniqueViolation(error)) continue;
                    throw error;
                }
                if (changesOf(written) === 0) {
                    if (await recentRequestCount(db, me, windowStart) >= FRIEND_REQUEST_RATE_LIMIT) {
                        res.set("Retry-After", "3600");
                        return jsonError(res, 429, "You have sent too many friend requests recently. Please try again later.");
                    }
                    continue;
                }
                const createdRow = await readPair(db, accountA, accountB);
                const created = createdRow ?? { id, status: "pending" as const, createdAt: new Date(at) };
                triggerFriendPush(
                    sendPushNotification, logger, recipient.accountId,
                    buildFriendPushPayload("request", created.id,
                        cleanPushActorName(friendIdentity(requester).displayName, "Someone"),
                        recipient.preferredLocale),
                    "friend-request",
                    waitUntil
                );
                return res.status(existing ? 200 : 201).json({
                    success: true, status: "pending", outcome: "sent", request: mapRequest(created, recipient.communityUsername)
                });
            }
            return jsonError(res, 409, "The friend request changed while it was being saved. Please try again.");
        } catch (error) {
            logger.error?.("Community friend request could not be saved:", errorMessage(error));
            return action === "remove"
                ? jsonError(res, 503, "The friendship could not be removed right now. Please try again.")
                : jsonError(res, 503, "The friend request could not be sent right now. Please try again.");
        }
    });
}
