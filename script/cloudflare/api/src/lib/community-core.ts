// Pure helpers for the Community core routes (migration item 4), ported from
// script/render/community-posts.js and community-post-interactions.js.
// No I/O here: parsing/normalisation and row → JSON mapping only, so the
// behaviour is unit-testable without a database.
import type { GetAvatarReadUrl } from "./avatar-url.ts";

export const COMMUNITY_POST_MAX_LENGTH = 5000;
export const COMMUNITY_POST_DEFAULT_PAGE_SIZE = 20;
export const COMMUNITY_POST_MAX_PAGE_SIZE = 50;
export const COMMUNITY_POST_RATE_LIMIT = 5;
export const COMMUNITY_POST_RATE_WINDOW_MS = 10 * 60 * 1000;
export const COMMUNITY_COMMENT_MAX_LENGTH = 2000;
export const COMMUNITY_COMMENT_RATE_LIMIT = 20;
export const COMMUNITY_COMMENT_RATE_WINDOW_MS = 60 * 60 * 1000;
export const COMMUNITY_COMMENT_LIST_LIMIT = 100;
export const COMMUNITY_PROFILE_PREFERENCES_PATH = "/api/community/posts/profile-preferences";
export const COMMUNITY_PROFILE_PAGE_PATH = "/api/community/posts/profile/:username";

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const SUPPORTED_PROFILE_LOCALES = new Set(["en", "zh-CN", "ru", "de", "fr", "zh-HK", "zh-TW", "zh-MO"]);
export const APPEARANCE_PREFERENCES = ["dark", "light", "system"] as const;

/** Parse ?limit= (default 20, 1..50). null = invalid. */
export function parsePageSize(value: unknown): number | null {
    if (value === undefined) return COMMUNITY_POST_DEFAULT_PAGE_SIZE;
    if (typeof value !== "string" || !/^\d{1,2}$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= COMMUNITY_POST_MAX_PAGE_SIZE ? parsed : null;
}

/** Parse ?author= (absent → null, invalid → undefined). */
export function parseAuthor(value: unknown): string | null | undefined {
    if (value === undefined) return null;
    if (typeof value !== "string") return undefined;
    const author = value.trim().normalize("NFKC");
    const authorLength = Array.from(author).length;
    if (!authorLength || authorLength > 128 || !/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(author)) return undefined;
    return author;
}

export interface FeedCursor {
    createdAt: string;
    id: string;
}

function base64UrlDecode(value: string): string {
    return Buffer.from(value, "base64url").toString("utf8");
}

function base64UrlEncode(value: string): string {
    return Buffer.from(value, "utf8").toString("base64url");
}

/** Parse ?cursor= (absent → null, invalid → undefined). */
export function parseCursor(value: unknown): FeedCursor | null | undefined {
    if (value === undefined) return null;
    if (typeof value !== "string" || value.length < 1 || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
    try {
        const decoded = JSON.parse(base64UrlDecode(value)) as unknown;
        if (!decoded || typeof decoded !== "object") return undefined;
        const { createdAt, id } = decoded as { createdAt?: unknown; id?: unknown };
        if (typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt)) || typeof id !== "string" || !UUID_PATTERN.test(id)) {
            return undefined;
        }
        return { createdAt: new Date(createdAt).toISOString(), id };
    } catch {
        return undefined;
    }
}

export function encodeCursor(row: { createdAt: Date; id: string }): string {
    return base64UrlEncode(JSON.stringify({ createdAt: new Date(row.createdAt).toISOString(), id: row.id }));
}

/** Post/comment body normalisation: CRLF → LF, trim, 1..maxLength code points. */
export function normalizeCommunityText(value: unknown, maxLength: number): string | null {
    if (typeof value !== "string") return null;
    const content = value.replace(/\r\n?/g, "\n").trim();
    if (!content || Array.from(content).length > maxLength) return null;
    return content;
}

export function normalizePostContent(value: unknown): string | null {
    return normalizeCommunityText(value, COMMUNITY_POST_MAX_LENGTH);
}

export function normalizeCommentContent(value: unknown): string | null {
    return normalizeCommunityText(value, COMMUNITY_COMMENT_MAX_LENGTH);
}

export function parsePostId(value: unknown): string | null {
    return typeof value === "string" && UUID_PATTERN.test(value) ? value : null;
}

/** Non-negative safe integer counter (SQLite COUNT(*) arrives as number). */
export function countValue(value: unknown): number {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

export type FriendRequestStatus = "none" | "outgoing_pending" | "incoming_pending" | "accepted";

export function friendRequestStatus(status: string | null, requesterAccountId: string | null, viewerAccountId: string, authorAccountId: string): FriendRequestStatus {
    if (status === "accepted") return "accepted";
    if (status === "pending" && requesterAccountId === viewerAccountId) return "outgoing_pending";
    if (status === "pending" && requesterAccountId === authorAccountId) return "incoming_pending";
    return "none";
}

export interface PostRow {
    id: string;
    accountId: string;
    username: string;
    content: string;
    createdAt: Date;
    isHidden: boolean;
    uid: number | null;
    communityUsername: string | null;
    nickname: string | null;
    avatarKey: string | null;
    hasSponsorBadge?: number | boolean;
    likeCount: number;
    dislikeCount: number;
    commentCount: number;
    bookmarkCount: number;
    viewCount: number;
    viewerReaction: string | null;
    isSaved: number | boolean;
    friendStatus: string | null;
    friendRequester: string | null;
}

export interface PostStats {
    likeCount: number;
    dislikeCount: number;
    commentCount: number;
    bookmarkCount: number;
    viewCount: number;
    viewerReaction: "like" | "dislike" | null;
    isSaved: boolean;
}

function displayAuthor(nickname: string | null | undefined, fallback: string): string {
    return typeof nickname === "string" && nickname.trim() ? nickname.trim() : fallback;
}

function reactionValue(value: string | null): "like" | "dislike" | null {
    return value === "like" || value === "dislike" ? value : null;
}

export async function avatarUrlFor(row: { avatarKey: string | null; uid: number | null }, getUrl: GetAvatarReadUrl, cache: Map<string, Promise<string | null>>): Promise<string | null> {
    if (!row.avatarKey || row.uid === null || row.uid === undefined) return null;
    const cacheKey = `${row.uid}:${row.avatarKey}`;
    let pending = cache.get(cacheKey);
    if (!pending) {
        pending = Promise.resolve().then(() => getUrl(row.avatarKey!, row.uid!)).catch(() => null);
        cache.set(cacheKey, pending);
    }
    return pending;
}

/** Render mapPost (community-posts.js) — the feed/post JSON shape. */
export function mapPost(row: PostRow, avatarUrl: string | null, viewerAccountId: string): Record<string, unknown> {
    const handle = row.communityUsername || row.username;
    return {
        id: row.id,
        username: row.username,
        handle,
        author: displayAuthor(row.nickname, handle),
        content: row.content,
        createdAt: new Date(row.createdAt).toISOString(),
        isHidden: row.isHidden === true,
        avatarUrl,
        hasSponsorBadge: row.hasSponsorBadge === true || Number(row.hasSponsorBadge) === 1,
        likeCount: countValue(row.likeCount),
        dislikeCount: countValue(row.dislikeCount),
        commentCount: countValue(row.commentCount),
        bookmarkCount: countValue(row.bookmarkCount),
        viewCount: countValue(row.viewCount),
        viewerReaction: reactionValue(row.viewerReaction),
        isSaved: row.isSaved === true || Number(row.isSaved) === 1,
        friendRequestStatus: friendRequestStatus(row.friendStatus, row.friendRequester, viewerAccountId, row.accountId)
    };
}

export function mapStats(row: Partial<PostRow> | undefined): PostStats {
    return {
        likeCount: countValue(row?.likeCount),
        dislikeCount: countValue(row?.dislikeCount),
        commentCount: countValue(row?.commentCount),
        bookmarkCount: countValue(row?.bookmarkCount),
        viewCount: countValue(row?.viewCount),
        viewerReaction: reactionValue(row?.viewerReaction ?? null),
        isSaved: row?.isSaved === true || Number(row?.isSaved) === 1
    };
}

/** Render getFullPost (community-post-interactions.js). */
export async function mapFullPost(row: PostRow, viewerAccountId: string, getUrl: GetAvatarReadUrl): Promise<Record<string, unknown>> {
    const avatarUrl = row.avatarKey && row.uid !== null ? await avatarUrlFor(row, getUrl, new Map()) : null;
    const handle = row.communityUsername || row.username;
    return {
        id: row.id,
        username: row.username,
        handle,
        author: displayAuthor(row.nickname, handle),
        content: row.content,
        createdAt: new Date(row.createdAt).toISOString(),
        isHidden: row.isHidden === true,
        avatarUrl,
        hasSponsorBadge: row.hasSponsorBadge === true || Number(row.hasSponsorBadge) === 1,
        friendRequestStatus: friendRequestStatus(row.friendStatus, row.friendRequester, viewerAccountId, row.accountId),
        ...mapStats(row)
    };
}

export interface CommentRow {
    id: string;
    accountId: string;
    username: string;
    content: string;
    createdAt: Date;
    uid: number | null;
    communityUsername: string | null;
    nickname: string | null;
    avatarKey: string | null;
    hasSponsorBadge?: number | boolean;
}

/** Render mapComment. */
export async function mapComment(row: CommentRow, getUrl: GetAvatarReadUrl): Promise<Record<string, unknown>> {
    const handle = row.communityUsername || row.username;
    const avatarUrl = row.avatarKey && row.uid !== null ? await avatarUrlFor(row, getUrl, new Map()) : null;
    return {
        id: row.id,
        username: row.username,
        handle,
        author: displayAuthor(row.nickname, handle),
        content: row.content,
        createdAt: new Date(row.createdAt).toISOString(),
        avatarUrl,
        hasSponsorBadge: row.hasSponsorBadge === true || Number(row.hasSponsorBadge) === 1
    };
}
