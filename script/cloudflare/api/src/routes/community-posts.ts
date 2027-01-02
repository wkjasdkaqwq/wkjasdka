// Community core routes (migration item 4), ported from Render:
//   GET    /api/community/posts/profile-preferences   community-posts.js 114
//   GET    /api/community/posts/profile/:username     community-posts.js 151
//   GET    /api/community/posts                       community-posts.js 190  feed
//   POST   /api/community/posts                       community-posts.js 316  (5 / 10 min)
//   DELETE /api/community/posts/:postId               community-posts.js 266
//   PATCH  /api/community/posts/:postId               community-posts.js 289  isHidden
//   GET    /api/community/posts/:postId               community-post-interactions.js 146
//   PUT    /api/community/posts/:postId/reaction      community-post-interactions.js 161
//   PUT    /api/community/posts/:postId/bookmark      community-post-interactions.js 194
//   POST   /api/community/posts/:postId/views         community-post-interactions.js 221
//   GET    /api/community/posts/:postId/comments      community-post-interactions.js 245
//   POST   /api/community/posts/:postId/comments      community-post-interactions.js 272 (20 / 1 h)
//
// D1 port notes:
//   * Rows are keyed by account_id; usernames are resolved through a join, so a
//     rename is reflected immediately (Render stored usernames on every row).
//   * Counters come from COUNT(*) subqueries and the viewer flags from EXISTS,
//     matching Render's read queries one-for-one.
//   * Rate limits are enforced inside the INSERT..SELECT (WHERE count < limit):
//     D1 serialises writes to one database, so two concurrent submissions
//     cannot both slip past the limit. 0 affected rows → 429, like Render.
//   * Visibility check then write (no interactive transaction): a post deleted
//     between the two steps surfaces as a foreign-key failure and 503, which is
//     the same outcome Render produced when its DELETE waited on a lock.
//   * Route order matters: the literal paths (profile-preferences, profile/:u)
//     are registered before /:postId.
import crypto from "node:crypto";
import { createHash } from "node:crypto";
import type { Express, Request, Response } from "express";
import { and, desc, eq, or, sql, type SQL } from "drizzle-orm";
import { changesOf, type Db } from "../db/db.ts";
import {
    communityFriendRequests,
    communityPostBookmarks,
    communityPostComments,
    communityPostReactions,
    communityPostViews,
    communityPosts,
    communityProfiles,
    communitySponsorBadges,
    loginUsers
} from "../db/schema.ts";
import { getAvatarReadUrl as defaultAvatarUrl, type GetAvatarReadUrl } from "../lib/avatar-url.ts";
import {
    APPEARANCE_PREFERENCES,
    COMMUNITY_COMMENT_LIST_LIMIT,
    COMMUNITY_COMMENT_RATE_LIMIT,
    COMMUNITY_COMMENT_RATE_WINDOW_MS,
    COMMUNITY_POST_MAX_PAGE_SIZE,
    COMMUNITY_POST_RATE_LIMIT,
    COMMUNITY_POST_RATE_WINDOW_MS,
    COMMUNITY_PROFILE_PAGE_PATH,
    COMMUNITY_PROFILE_PREFERENCES_PATH,
    SUPPORTED_PROFILE_LOCALES,
    avatarUrlFor,
    encodeCursor,
    mapComment,
    mapFullPost,
    mapPost,
    mapStats,
    normalizeCommentContent,
    normalizePostContent,
    parseAuthor,
    parseCursor,
    parsePageSize,
    parsePostId
} from "../lib/community-core.ts";
import { normalizeDisplayFormat } from "../lib/community-display-format.ts";
import { createCommunitySessionGuard, type CommunitySession } from "../lib/community-sso.ts";
import { iso } from "../lib/security.ts";
import { identityName } from "../identity/identity-keys.ts";
import type { AppDeps } from "../types.ts";

const COMMUNITY_POSTS_PATH = "/api/community/posts";

function errorMessage(error: unknown): string | undefined {
    let current: unknown = error;
    for (let depth = 0; current && depth < 5; depth++) {
        const message = (current as { message?: unknown }).message;
        if (typeof message === "string" && message) return message;
        return undefined;
    }
    return undefined;
}

function jsonError(res: Response, status: number, message: string): void {
    res.status(status).json({ success: false, message });
}

/** Viewer flags and counters shared by the feed, the post detail and the stats read. */
function viewerStats(viewerAccountId: string, postId: SQL) {
    const reactions = communityPostReactions;
    const count = (condition: SQL) => sql<number>`(SELECT COUNT(*) FROM ${reactions} WHERE ${reactions.postId} = ${postId} AND ${condition})`;
    return {
        likeCount: count(sql`${reactions.reaction} = 'like'`),
        dislikeCount: count(sql`${reactions.reaction} = 'dislike'`),
        commentCount: sql<number>`(SELECT COUNT(*) FROM ${communityPostComments} WHERE ${communityPostComments.postId} = ${postId})`,
        bookmarkCount: sql<number>`(SELECT COUNT(*) FROM ${communityPostBookmarks} WHERE ${communityPostBookmarks.postId} = ${postId})`,
        viewCount: sql<number>`(SELECT COUNT(*) FROM ${communityPostViews} WHERE ${communityPostViews.postId} = ${postId})`,
        viewerReaction: sql<string | null>`(SELECT ${reactions.reaction} FROM ${reactions} WHERE ${reactions.postId} = ${postId} AND ${reactions.accountId} = ${viewerAccountId} LIMIT 1)`,
        isSaved: sql<number>`EXISTS (SELECT 1 FROM ${communityPostBookmarks} WHERE ${communityPostBookmarks.postId} = ${postId} AND ${communityPostBookmarks.accountId} = ${viewerAccountId})`
    };
}

/**
 * Friendship of the viewer with a post author. Render matched
 * (LEAST(viewer, author), GREATEST(viewer, author)) on usernames with COLLATE
 * "C"; account_a < account_b in BINARY collation is the same ordering.
 */
function friendship(viewerAccountId: string, authorAccountId: SQL) {
    const pair = sql`${communityFriendRequests.accountA} = min(${viewerAccountId}, ${authorAccountId}) AND ${communityFriendRequests.accountB} = max(${viewerAccountId}, ${authorAccountId})`;
    return {
        friendStatus: sql<string | null>`(SELECT ${communityFriendRequests.status} FROM ${communityFriendRequests} WHERE ${pair} LIMIT 1)`,
        friendRequester: sql<string | null>`(SELECT ${communityFriendRequests.requesterAccountId} FROM ${communityFriendRequests} WHERE ${pair} LIMIT 1)`
    };
}

function postColumns(viewerAccountId: string) {
    return {
        id: communityPosts.id,
        accountId: communityPosts.accountId,
        username: loginUsers.username,
        content: communityPosts.content,
        createdAt: communityPosts.createdAt,
        isHidden: communityPosts.isHidden,
        uid: communityProfiles.uid,
        communityUsername: communityProfiles.communityUsername,
        nickname: communityProfiles.nickname,
        avatarKey: communityProfiles.avatarKey,
        hasSponsorBadge: sql<number>`EXISTS (SELECT 1 FROM ${communitySponsorBadges} WHERE ${communitySponsorBadges.accountId} = ${communityPosts.accountId})`,
        ...viewerStats(viewerAccountId, sql`${communityPosts.id}`),
        ...friendship(viewerAccountId, sql`${communityPosts.accountId}`)
    };
}

/** Visible post (not hidden, or authored by the viewer). */
async function findVisiblePost(db: Db, postId: string, viewerAccountId: string): Promise<{ id: string; accountId: string; isHidden: boolean } | null> {
    const row = await db
        .select({ id: communityPosts.id, accountId: communityPosts.accountId, isHidden: communityPosts.isHidden })
        .from(communityPosts)
        .where(and(
            eq(communityPosts.id, postId),
            or(eq(communityPosts.isHidden, false), eq(communityPosts.accountId, viewerAccountId))
        ))
        .limit(1)
        .get();
    return row ?? null;
}

async function readStats(db: Db, postId: string, viewerAccountId: string) {
    const row = await db
        .select(viewerStats(viewerAccountId, sql`${postId}`))
        .from(communityPosts)
        .where(eq(communityPosts.id, postId))
        .limit(1)
        .get();
    return mapStats(row);
}

/** Resolve a handle (any case/fold) to the Community account; null = no such handle. */
async function resolveHandle(db: Db, handle: string): Promise<{ accountId: string; username: string; communityUsername: string; uid: number } | null> {
    const identity = identityName(handle);
    if (!identity) return null;
    const row = await db
        .select({
            accountId: communityProfiles.accountId,
            username: loginUsers.username,
            communityUsername: communityProfiles.communityUsername,
            uid: communityProfiles.uid
        })
        .from(communityProfiles)
        .innerJoin(loginUsers, eq(loginUsers.accountId, communityProfiles.accountId))
        .where(or(eq(communityProfiles.communityUsernameKey, identity.key), eq(communityProfiles.communityUsername, identity.display)))
        .limit(1)
        .get();
    return row ?? null;
}

function communitySession(req: Request): CommunitySession {
    const session = req.communitySession;
    if (!session) throw new Error("Community session guard did not run");
    return session;
}

export interface CommunityPostRouteOptions {
    getAvatarReadUrl?: GetAvatarReadUrl;
}

export function registerCommunityPostRoutes(app: Express, deps: AppDeps, options: CommunityPostRouteOptions = {}): void {
    const { db, ensureSchema, logger, now } = deps;
    const getAvatarReadUrl = options.getAvatarReadUrl ?? defaultAvatarUrl;
    const { requireRegisteredCommunitySession } = createCommunitySessionGuard({ db, ensureSchema, logger, now });

    app.get(COMMUNITY_PROFILE_PREFERENCES_PATH, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = communitySession(req);
        try {
            await ensureSchema();
            const profile = await db
                .select({
                    username: loginUsers.username,
                    communityUsername: communityProfiles.communityUsername,
                    nickname: communityProfiles.nickname,
                    gender: communityProfiles.gender,
                    birthDate: communityProfiles.birthDate,
                    avatarKey: communityProfiles.avatarKey,
                    description: communityProfiles.description,
                    preferredLocale: communityProfiles.preferredLocale,
                    appearancePreference: communityProfiles.appearancePreference,
                    displayFormat: communityProfiles.displayFormat
                })
                .from(communityProfiles)
                .innerJoin(loginUsers, eq(loginUsers.accountId, communityProfiles.accountId))
                .where(eq(communityProfiles.accountId, session.account_id))
                .limit(1)
                .get();
            // Hash only the Community-owned snapshot (not signed avatar URLs).
            const profileVersion = profile ? createHash("sha256").update(JSON.stringify([
                profile.username, profile.communityUsername, profile.nickname,
                profile.gender, profile.birthDate, profile.avatarKey, profile.description
            ])).digest("hex") : null;
            const locale = profile?.preferredLocale ?? null;
            return res.status(200).json({
                success: true,
                preferredLocale: locale !== null && SUPPORTED_PROFILE_LOCALES.has(locale) ? locale : null,
                appearancePreference: APPEARANCE_PREFERENCES.includes(profile?.appearancePreference as typeof APPEARANCE_PREFERENCES[number])
                    ? profile!.appearancePreference : null,
                displayFormat: normalizeDisplayFormat(profile?.displayFormat),
                profileHandle: profile?.communityUsername || null,
                profileVersion
            });
        } catch (error) {
            logger.error?.("Community profile preferences could not be loaded:", errorMessage(error));
            return jsonError(res, 503, "Your Community preferences could not be loaded right now.");
        }
    });

    app.get(COMMUNITY_PROFILE_PAGE_PATH, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = communitySession(req);
        const username = typeof req.params?.username === "string" ? req.params.username.trim() : "";
        const usernameLength = Array.from(username).length;
        if (!usernameLength || usernameLength > 128 || !/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(username)) {
            return jsonError(res, 400, "The profile name is invalid.");
        }
        try {
            await ensureSchema();
            const resolved = await resolveHandle(db, username);
            if (!resolved) return jsonError(res, 404, "The profile was not found.");
            const profile = await db
                .select({
                    uid: communityProfiles.uid,
                    nickname: communityProfiles.nickname,
                    description: communityProfiles.description,
                    gender: communityProfiles.gender,
                    birthDate: communityProfiles.birthDate,
                    avatarKey: communityProfiles.avatarKey
                })
                .from(communityProfiles)
                .where(eq(communityProfiles.accountId, resolved.accountId))
                .limit(1)
                .get();
            if (!profile) return jsonError(res, 404, "The profile was not found.");
            const sponsorBadge = await db.select({ accountId: communitySponsorBadges.accountId })
                .from(communitySponsorBadges)
                .where(eq(communitySponsorBadges.accountId, resolved.accountId))
                .limit(1)
                .get();
            const avatarUrl = await avatarUrlFor(profile, getAvatarReadUrl, new Map());
            return res.status(200).json({
                success: true,
                username: resolved.username,
                handle: resolved.communityUsername,
                nickname: profile.nickname,
                gender: profile.gender,
                birthDate: profile.birthDate,
                // Render compared LOWER() of both usernames; here the account_id
                // is the identity, so this also survives a handle/host rename.
                isOwnProfile: resolved.accountId === session.account_id,
                description: typeof profile.description === "string" ? profile.description : "",
                avatarPresent: Boolean(profile.avatarKey),
                avatarUrl,
                hasSponsorBadge: Boolean(sponsorBadge)
            });
        } catch (error) {
            logger.error?.("Community profile avatar could not be loaded:", errorMessage(error));
            return jsonError(res, 503, "The profile avatar could not be loaded right now.");
        }
    });

    app.get(COMMUNITY_POSTS_PATH, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = communitySession(req);
        const limit = parsePageSize(req.query?.limit);
        if (limit === null) return jsonError(res, 400, `Choose a page size between 1 and ${COMMUNITY_POST_MAX_PAGE_SIZE}.`);
        const author = parseAuthor(req.query?.author);
        if (author === undefined) return jsonError(res, 400, "The author name is invalid.");
        const savedOnly = req.query?.saved === "true";
        if (req.query?.saved !== undefined && !savedOnly) return jsonError(res, 400, "The saved filter is invalid.");
        const cursor = parseCursor(req.query?.cursor);
        if (cursor === undefined) return jsonError(res, 400, "The feed cursor is invalid.");

        try {
            await ensureSchema();
            const conditions: SQL[] = [or(eq(communityPosts.isHidden, false), eq(communityPosts.accountId, session.account_id))!];
            if (savedOnly) {
                conditions.push(sql`EXISTS (SELECT 1 FROM ${communityPostBookmarks} WHERE ${communityPostBookmarks.postId} = ${communityPosts.id} AND ${communityPostBookmarks.accountId} = ${session.account_id})`);
            }
            if (author !== null) {
                // Render: post.username = (SELECT ... WHERE LOWER(community_username) = LOWER($author)).
                // Unknown author → the subquery is NULL → empty feed.
                const resolved = await resolveHandle(db, author);
                if (!resolved) {
                    return res.status(200).json({ success: true, viewer: { username: session.username, handle: session.username, avatarUrl: null }, posts: [], nextCursor: null });
                }
                conditions.push(eq(communityPosts.accountId, resolved.accountId));
            }
            if (cursor) {
                conditions.push(sql`(${communityPosts.createdAt} < ${cursor.createdAt} OR (${communityPosts.createdAt} = ${cursor.createdAt} AND ${communityPosts.id} < ${cursor.id}))`);
            }
            const rows = await db
                .select(postColumns(session.account_id))
                .from(communityPosts)
                .innerJoin(loginUsers, eq(loginUsers.accountId, communityPosts.accountId))
                .leftJoin(communityProfiles, eq(communityProfiles.accountId, communityPosts.accountId))
                .where(and(...conditions))
                .orderBy(desc(communityPosts.createdAt), desc(communityPosts.id))
                .limit(limit + 1);
            const hasMore = rows.length > limit;
            const page = rows.slice(0, limit);
            const avatarCache = new Map<string, Promise<string | null>>();
            const posts = await Promise.all(page.map(async row => mapPost(row, await avatarUrlFor(row, getAvatarReadUrl, avatarCache), session.account_id)));
            const viewerProfile = await db
                .select({ uid: communityProfiles.uid, communityUsername: communityProfiles.communityUsername, avatarKey: communityProfiles.avatarKey })
                .from(communityProfiles)
                .where(eq(communityProfiles.accountId, session.account_id))
                .limit(1)
                .get();
            const viewerAvatarUrl = await avatarUrlFor({ avatarKey: viewerProfile?.avatarKey ?? null, uid: viewerProfile?.uid ?? null }, getAvatarReadUrl, avatarCache);
            return res.status(200).json({
                success: true,
                viewer: {
                    username: session.username,
                    handle: viewerProfile?.communityUsername || session.username,
                    avatarUrl: viewerAvatarUrl
                },
                posts,
                nextCursor: hasMore ? encodeCursor(page[page.length - 1]!) : null
            });
        } catch (error) {
            logger.error?.("Community feed could not be loaded:", errorMessage(error));
            return jsonError(res, 503, "The Community feed is temporarily unavailable. Please try again.");
        }
    });

    app.post(COMMUNITY_POSTS_PATH, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = communitySession(req);
        const content = normalizePostContent(req.body?.content);
        if (content === null) return jsonError(res, 400, "Write a post with 1 to 5000 characters.");
        try {
            await ensureSchema();
            const at = now();
            const id = crypto.randomUUID();
            const windowStart = iso(at - COMMUNITY_POST_RATE_WINDOW_MS);
            const result = await db.insert(communityPosts).select(sql`SELECT
                    ${id}, ${session.account_id}, ${content}, ${iso(at)}, 0
                WHERE (SELECT COUNT(*) FROM ${communityPosts}
                       WHERE ${communityPosts.accountId} = ${session.account_id}
                         AND ${communityPosts.createdAt} > ${windowStart}) < ${COMMUNITY_POST_RATE_LIMIT}`);
            if (changesOf(result) === 0) {
                res.set("Retry-After", "600");
                return jsonError(res, 429, "You have posted several updates recently. Please try again later.");
            }
            const row = await db
                .select(postColumns(session.account_id))
                .from(communityPosts)
                .innerJoin(loginUsers, eq(loginUsers.accountId, communityPosts.accountId))
                .leftJoin(communityProfiles, eq(communityProfiles.accountId, communityPosts.accountId))
                .where(eq(communityPosts.id, id))
                .limit(1)
                .get();
            if (!row) return jsonError(res, 503, "Your post could not be published right now. Please try again.");
            const avatarUrl = await avatarUrlFor(row, getAvatarReadUrl, new Map());
            return res.status(201).json({ success: true, post: mapPost(row, avatarUrl, session.account_id) });
        } catch (error) {
            logger.error?.("Community post could not be published:", errorMessage(error));
            return jsonError(res, 503, "Your post could not be published right now. Please try again.");
        }
    });

    app.get(`${COMMUNITY_POSTS_PATH}/:postId`, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = communitySession(req);
        const postId = parsePostId(req.params?.postId);
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        try {
            await ensureSchema();
            const row = await db
                .select(postColumns(session.account_id))
                .from(communityPosts)
                .innerJoin(loginUsers, eq(loginUsers.accountId, communityPosts.accountId))
                .leftJoin(communityProfiles, eq(communityProfiles.accountId, communityPosts.accountId))
                .where(and(
                    eq(communityPosts.id, postId),
                    or(eq(communityPosts.isHidden, false), eq(communityPosts.accountId, session.account_id))
                ))
                .limit(1)
                .get();
            if (!row) return jsonError(res, 404, "The post was not found.");
            return res.status(200).json({ success: true, post: await mapFullPost(row, session.account_id, getAvatarReadUrl) });
        } catch (error) {
            logger.error?.("Community post could not be loaded:", errorMessage(error));
            return jsonError(res, 503, "The post could not be loaded right now. Please try again.");
        }
    });

    app.patch(`${COMMUNITY_POSTS_PATH}/:postId`, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = communitySession(req);
        const postId = parsePostId(req.params?.postId);
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        if (typeof req.body?.isHidden !== "boolean") return jsonError(res, 400, "The hidden state must be a boolean.");
        const isHidden = req.body.isHidden;
        try {
            await ensureSchema();
            const result = await db
                .update(communityPosts)
                .set({ isHidden })
                .where(and(eq(communityPosts.id, postId), eq(communityPosts.accountId, session.account_id)));
            if (changesOf(result) === 0) return jsonError(res, 404, "The post was not found.");
            return res.status(200).json({ success: true, id: postId, isHidden });
        } catch (error) {
            logger.error?.("Community post visibility could not be changed:", errorMessage(error));
            return jsonError(res, 503, "The post visibility could not be changed right now. Please try again.");
        }
    });

    app.delete(`${COMMUNITY_POSTS_PATH}/:postId`, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = communitySession(req);
        const postId = parsePostId(req.params?.postId);
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        try {
            await ensureSchema();
            // Comments, reactions, bookmarks and views go with the post (CASCADE).
            const result = await db
                .delete(communityPosts)
                .where(and(eq(communityPosts.id, postId), eq(communityPosts.accountId, session.account_id)));
            if (changesOf(result) === 0) return jsonError(res, 404, "The post was not found.");
            return res.status(200).json({ success: true, id: postId });
        } catch (error) {
            logger.error?.("Community post could not be deleted:", errorMessage(error));
            return jsonError(res, 503, "The post could not be deleted right now. Please try again.");
        }
    });

    app.put(`${COMMUNITY_POSTS_PATH}/:postId/reaction`, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = communitySession(req);
        const postId = parsePostId(req.params?.postId);
        const reaction = req.body?.reaction;
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        if (reaction !== null && reaction !== "like" && reaction !== "dislike") {
            return jsonError(res, 400, "Choose a valid reaction or clear the current reaction.");
        }
        try {
            await ensureSchema();
            const post = await findVisiblePost(db, postId, session.account_id);
            if (!post) return jsonError(res, 404, "The post was not found.");
            if (reaction === "dislike" && post.accountId === session.account_id) {
                return jsonError(res, 403, "You cannot dislike your own post.");
            }
            const at = new Date(now());
            if (reaction === null) {
                await db.delete(communityPostReactions).where(and(
                    eq(communityPostReactions.postId, postId),
                    eq(communityPostReactions.accountId, session.account_id)
                ));
            } else {
                await db.insert(communityPostReactions)
                    .values({ postId, accountId: session.account_id, reaction, createdAt: at, updatedAt: at })
                    .onConflictDoUpdate({
                        target: [communityPostReactions.postId, communityPostReactions.accountId],
                        set: { reaction, updatedAt: at }
                    });
            }
            return res.status(200).json({ success: true, ...await readStats(db, postId, session.account_id) });
        } catch (error) {
            logger.error?.("Community post reaction could not be saved:", errorMessage(error));
            return jsonError(res, 503, "The reaction could not be saved right now. Please try again.");
        }
    });

    app.put(`${COMMUNITY_POSTS_PATH}/:postId/bookmark`, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = communitySession(req);
        const postId = parsePostId(req.params?.postId);
        const saved = req.body?.saved;
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        if (typeof saved !== "boolean") return jsonError(res, 400, "The saved state must be a boolean.");
        try {
            await ensureSchema();
            if (!await findVisiblePost(db, postId, session.account_id)) return jsonError(res, 404, "The post was not found.");
            if (saved) {
                await db.insert(communityPostBookmarks)
                    .values({ postId, accountId: session.account_id })
                    .onConflictDoNothing();
            } else {
                await db.delete(communityPostBookmarks).where(and(
                    eq(communityPostBookmarks.postId, postId),
                    eq(communityPostBookmarks.accountId, session.account_id)
                ));
            }
            return res.status(200).json({ success: true, ...await readStats(db, postId, session.account_id) });
        } catch (error) {
            logger.error?.("Community post bookmark could not be saved:", errorMessage(error));
            return jsonError(res, 503, "The saved state could not be changed right now. Please try again.");
        }
    });

    app.post(`${COMMUNITY_POSTS_PATH}/:postId/views`, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = communitySession(req);
        const postId = parsePostId(req.params?.postId);
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        try {
            await ensureSchema();
            const post = await findVisiblePost(db, postId, session.account_id);
            if (!post) return jsonError(res, 404, "The post was not found.");
            if (post.accountId !== session.account_id) {
                await db.insert(communityPostViews)
                    .values({ postId, accountId: session.account_id })
                    .onConflictDoNothing();
            }
            const stats = await readStats(db, postId, session.account_id);
            return res.status(200).json({ success: true, viewCount: stats.viewCount });
        } catch (error) {
            logger.error?.("Community post view could not be recorded:", errorMessage(error));
            return jsonError(res, 503, "The view could not be recorded right now. Please try again.");
        }
    });

    app.get(`${COMMUNITY_POSTS_PATH}/:postId/comments`, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = communitySession(req);
        const postId = parsePostId(req.params?.postId);
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        try {
            await ensureSchema();
            if (!await findVisiblePost(db, postId, session.account_id)) return jsonError(res, 404, "The post was not found.");
            const rows = await db
                .select({
                    id: communityPostComments.id,
                    accountId: communityPostComments.accountId,
                    username: loginUsers.username,
                    content: communityPostComments.content,
                    createdAt: communityPostComments.createdAt,
                    uid: communityProfiles.uid,
                    communityUsername: communityProfiles.communityUsername,
                    nickname: communityProfiles.nickname,
                    avatarKey: communityProfiles.avatarKey,
                    hasSponsorBadge: sql<number>`EXISTS (SELECT 1 FROM ${communitySponsorBadges} WHERE ${communitySponsorBadges.accountId} = ${communityPostComments.accountId})`
                })
                .from(communityPostComments)
                .innerJoin(loginUsers, eq(loginUsers.accountId, communityPostComments.accountId))
                .leftJoin(communityProfiles, eq(communityProfiles.accountId, communityPostComments.accountId))
                .where(eq(communityPostComments.postId, postId))
                .orderBy(desc(communityPostComments.createdAt), desc(communityPostComments.id))
                .limit(COMMUNITY_COMMENT_LIST_LIMIT);
            const comments = await Promise.all(rows.reverse().map(row => mapComment(row, getAvatarReadUrl)));
            const stats = await readStats(db, postId, session.account_id);
            return res.status(200).json({
                success: true,
                comments,
                commentCount: stats.commentCount,
                hasMore: stats.commentCount > comments.length
            });
        } catch (error) {
            logger.error?.("Community post comments could not be loaded:", errorMessage(error));
            return jsonError(res, 503, "Comments could not be loaded right now. Please try again.");
        }
    });

    app.post(`${COMMUNITY_POSTS_PATH}/:postId/comments`, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = communitySession(req);
        const postId = parsePostId(req.params?.postId);
        const content = normalizeCommentContent(req.body?.content);
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        if (content === null) return jsonError(res, 400, "Write a comment with 1 to 2000 characters.");
        try {
            await ensureSchema();
            if (!await findVisiblePost(db, postId, session.account_id)) return jsonError(res, 404, "The post was not found.");
            const at = now();
            const id = crypto.randomUUID();
            const windowStart = iso(at - COMMUNITY_COMMENT_RATE_WINDOW_MS);
            // Same pattern as the post rate limit: the count check and the insert
            // are one statement, so concurrent comments cannot overshoot.
            const result = await db.insert(communityPostComments).select(sql`SELECT
                    ${id}, ${postId}, ${session.account_id}, ${content}, ${iso(at)}
                WHERE (SELECT COUNT(*) FROM ${communityPostComments}
                       WHERE ${communityPostComments.accountId} = ${session.account_id}
                         AND ${communityPostComments.createdAt} > ${windowStart}) < ${COMMUNITY_COMMENT_RATE_LIMIT}`);
            if (changesOf(result) === 0) {
                res.set("Retry-After", "3600");
                return jsonError(res, 429, "You have posted several comments recently. Please try again later.");
            }
            const row = await db
                .select({
                    id: communityPostComments.id,
                    accountId: communityPostComments.accountId,
                    username: loginUsers.username,
                    content: communityPostComments.content,
                    createdAt: communityPostComments.createdAt,
                    uid: communityProfiles.uid,
                    communityUsername: communityProfiles.communityUsername,
                    nickname: communityProfiles.nickname,
                    avatarKey: communityProfiles.avatarKey,
                    hasSponsorBadge: sql<number>`EXISTS (SELECT 1 FROM ${communitySponsorBadges} WHERE ${communitySponsorBadges.accountId} = ${communityPostComments.accountId})`
                })
                .from(communityPostComments)
                .innerJoin(loginUsers, eq(loginUsers.accountId, communityPostComments.accountId))
                .leftJoin(communityProfiles, eq(communityProfiles.accountId, communityPostComments.accountId))
                .where(eq(communityPostComments.id, id))
                .limit(1)
                .get();
            if (!row) return jsonError(res, 503, "The comment could not be published right now. Please try again.");
            const comment = await mapComment(row, getAvatarReadUrl);
            const stats = await readStats(db, postId, session.account_id);
            return res.status(201).json({ success: true, comment, commentCount: stats.commentCount });
        } catch (error) {
            logger.error?.("Community post comment could not be published:", errorMessage(error));
            return jsonError(res, 503, "The comment could not be published right now. Please try again.");
        }
    });
}

/**
 * Post/comment author lookups reused by the account profile ("posts by this
 * account" is just the feed with ?author=handle, so nothing extra here), and
 * exported for item 5+ code that needs a handle → account_id resolution.
 */
export async function findCommunityAccountByHandle(db: Db, handle: string): Promise<{ accountId: string; username: string; communityUsername: string; uid: number } | null> {
    return resolveHandle(db, handle);
}
