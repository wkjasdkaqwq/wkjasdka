const COMMUNITY_POSTS_PATH = "/api/community/posts";
const { createHash } = require("node:crypto");
const COMMUNITY_POST_MAX_LENGTH = 5000;
const COMMUNITY_POST_DEFAULT_PAGE_SIZE = 20;
const COMMUNITY_POST_MAX_PAGE_SIZE = 50;
const COMMUNITY_POST_RATE_LIMIT = 5;
const COMMUNITY_POST_RATE_WINDOW_SQL = "INTERVAL '10 minutes'";
const COMMUNITY_PROFILE_PREFERENCES_PATH = "/api/community/posts/profile-preferences";
const SUPPORTED_PROFILE_LOCALES = new Set(["en", "zh-CN", "ru", "de", "fr", "zh-HK", "zh-TW", "zh-MO"]);
const { normalize: normalizeDisplayFormat } = require("../community-display-format");
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function jsonError(res, status, message) {
    return res.status(status).json({ success: false, message });
}

function parsePageSize(value) {
    if (value === undefined) return COMMUNITY_POST_DEFAULT_PAGE_SIZE;
    if (typeof value !== "string" || !/^\d{1,2}$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= COMMUNITY_POST_MAX_PAGE_SIZE
        ? parsed
        : null;
}

function parseAuthor(value) {
    if (value === undefined) return null;
    if (typeof value !== "string") return undefined;
    const author = value.trim().normalize("NFKC");
    const authorLength = Array.from(author).length;
    if (!authorLength || authorLength > 128 || !/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(author)) {
        return undefined;
    }
    return author;
}

function parseCursor(value) {
    if (value === undefined) return null;
    if (typeof value !== "string" || value.length < 1 || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) {
        return undefined;
    }
    try {
        const decoded = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
        if (!decoded || typeof decoded !== "object" || typeof decoded.createdAt !== "string"
            || !Number.isFinite(Date.parse(decoded.createdAt)) || typeof decoded.id !== "string"
            || !UUID_PATTERN.test(decoded.id)) return undefined;
        return { createdAt: new Date(decoded.createdAt).toISOString(), id: decoded.id };
    } catch (_) {
        return undefined;
    }
}

function encodeCursor(row) {
    return Buffer.from(JSON.stringify({
        createdAt: new Date(row.created_at).toISOString(),
        id: row.id
    }), "utf8").toString("base64url");
}

function normalizeContent(value) {
    if (typeof value !== "string") return null;
    const content = value.replace(/\r\n?/g, "\n").trim();
    if (!content || Array.from(content).length > COMMUNITY_POST_MAX_LENGTH) return null;
    return content;
}

async function avatarUrlFor(row, getAvatarReadUrl, cache) {
    if (!row?.avatar_key || row.uid === null || row.uid === undefined || typeof getAvatarReadUrl !== "function") return null;
    const cacheKey = `${row.uid}:${row.avatar_key}`;
    if (!cache.has(cacheKey)) {
        cache.set(cacheKey, Promise.resolve()
            .then(() => getAvatarReadUrl(row.avatar_key, row.uid))
            .catch(error => {
                console.warn("Community avatar URL could not be generated:", error.message);
                return null;
            }));
    }
    return cache.get(cacheKey);
}

function mapPost(row, avatarUrl) {
    return {
        id: row.id,
        username: row.username,
        handle: row.community_username || row.handle || row.username,
        author: typeof row.nickname === "string" && row.nickname.trim() ? row.nickname.trim() : (row.community_username || row.handle || row.username),
        content: row.content,
        createdAt: new Date(row.created_at).toISOString(),
        isHidden: row.is_hidden === true,
        avatarUrl,
        likeCount: Number(row.like_count) || 0,
        dislikeCount: Number(row.dislike_count) || 0,
        commentCount: Number(row.comment_count) || 0,
        bookmarkCount: Number(row.bookmark_count) || 0,
        viewCount: Number(row.view_count) || 0,
        viewerReaction: row.viewer_reaction === "like" || row.viewer_reaction === "dislike" ? row.viewer_reaction : null,
        isSaved: row.is_saved === true,
        friendRequestStatus: ["outgoing_pending", "incoming_pending", "accepted"].includes(row.friend_request_status)
            ? row.friend_request_status : "none"
    };
}

function registerCommunityPostRoutes(app, {
    pool,
    ensureDatabaseInitialized,
    requireRegisteredCommunitySession,
    getAvatarReadUrl
}) {
    if (!app || !pool || typeof ensureDatabaseInitialized !== "function"
        || typeof requireRegisteredCommunitySession !== "function") {
        throw new TypeError("Community post routes require the application, database, initializer, and session guard.");
    }

    app.get(COMMUNITY_PROFILE_PREFERENCES_PATH, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            await ensureDatabaseInitialized();
            const result = await pool.query(
                `SELECT username, community_username, nickname, gender, description,
                        to_char(birth_date, 'YYYY-MM-DD') AS birth_date, avatar_key,
                        preferred_locale, appearance_preference, display_format
                 FROM community_profiles
                 WHERE username = $1
                 LIMIT 1`,
                [req.communitySession.username]
            );
            const profile = result.rows[0];
            const locale = profile?.preferred_locale;
            // Hash only the Community-owned snapshot, not the account tables or
            // signed avatar URLs. This remains stable across retries and is not
            // dependent on timestamp precision or transaction start order.
            const profileVersion = profile ? createHash("sha256").update(JSON.stringify([
                profile.username, profile.community_username, profile.nickname,
                profile.gender, profile.birth_date, profile.avatar_key, profile.description
            ])).digest("hex") : null;
            return res.status(200).json({
                success: true,
                preferredLocale: SUPPORTED_PROFILE_LOCALES.has(locale) ? locale : null,
                appearancePreference: ["dark", "light", "system"].includes(profile?.appearance_preference)
                    ? profile.appearance_preference : null,
                displayFormat: normalizeDisplayFormat(profile?.display_format),
                profileHandle: profile?.community_username || null,
                profileVersion
            });
        } catch (error) {
            console.error("Community profile preferences could not be loaded:", error.message);
            return jsonError(res, 503, "Your Community preferences could not be loaded right now.");
        }
    });

    app.get(`${COMMUNITY_POSTS_PATH}/profile/:username`, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const username = typeof req.params?.username === "string" ? req.params.username.trim() : "";
        const usernameLength = Array.from(username).length;
        if (!usernameLength || usernameLength > 128 || !/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(username)) {
            return jsonError(res, 400, "The profile name is invalid.");
        }
        try {
            await ensureDatabaseInitialized();
            const result = await pool.query(
                `SELECT profile.uid, profile.username, profile.community_username, profile.nickname, profile.description,
                        profile.gender, to_char(profile.birth_date, 'YYYY-MM-DD') AS birth_date,
                        profile.avatar_key
                 FROM community_profiles profile
                 WHERE LOWER(profile.community_username) = LOWER($1)
                 LIMIT 1`,
                [username]
            );
            if (!result.rows.length) return jsonError(res, 404, "The profile was not found.");
            const avatarUrl = await avatarUrlFor(result.rows[0], getAvatarReadUrl, new Map());
            return res.status(200).json({
                success: true,
                username: result.rows[0].username,
                handle: result.rows[0].community_username,
                nickname: result.rows[0].nickname,
                gender: result.rows[0].gender,
                birthDate: result.rows[0].birth_date,
                isOwnProfile: typeof req.communitySession?.username === "string"
                    && req.communitySession.username.toLocaleLowerCase() === result.rows[0].username.toLocaleLowerCase(),
                description: typeof result.rows[0].description === "string" ? result.rows[0].description : "",
                avatarPresent: Boolean(result.rows[0].avatar_key),
                avatarUrl
            });
        } catch (error) {
            console.error("Community profile avatar could not be loaded:", error.message);
            return jsonError(res, 503, "The profile avatar could not be loaded right now.");
        }
    });

    app.get(COMMUNITY_POSTS_PATH, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const limit = parsePageSize(req.query?.limit);
        if (limit === null) return jsonError(res, 400, `Choose a page size between 1 and ${COMMUNITY_POST_MAX_PAGE_SIZE}.`);
        const author = parseAuthor(req.query?.author);
        if (author === undefined) return jsonError(res, 400, "The author name is invalid.");
        const cursor = parseCursor(req.query?.cursor);
        if (cursor === undefined) return jsonError(res, 400, "The feed cursor is invalid.");

        try {
            await ensureDatabaseInitialized();
            const authorFilter = author === null ? "" : ` AND post.username = (
                       SELECT profile.username
                       FROM community_profiles profile
                       WHERE LOWER(profile.community_username) = LOWER($5)
                       LIMIT 1
                   )`;
            const result = await pool.query(
                `SELECT post.id, post.username, post.content, post.created_at, post.is_hidden,
                        profile.uid, profile.community_username, profile.nickname,
                        profile.avatar_key,
                        (SELECT COUNT(*) FROM community_post_reactions WHERE post_id = post.id AND reaction = 'like') AS like_count,
                        (SELECT COUNT(*) FROM community_post_reactions WHERE post_id = post.id AND reaction = 'dislike') AS dislike_count,
                        (SELECT COUNT(*) FROM community_post_comments WHERE post_id = post.id) AS comment_count,
                        (SELECT COUNT(*) FROM community_post_bookmarks WHERE post_id = post.id) AS bookmark_count,
                        (SELECT COUNT(*) FROM community_post_views WHERE post_id = post.id) AS view_count,
                        (SELECT reaction FROM community_post_reactions WHERE post_id = post.id AND username = $4 LIMIT 1) AS viewer_reaction,
                        EXISTS (SELECT 1 FROM community_post_bookmarks WHERE post_id = post.id AND username = $4) AS is_saved,
                        CASE
                            WHEN friendship.status = 'accepted' THEN 'accepted'
                            WHEN friendship.status = 'pending' AND friendship.requester_username = $4 THEN 'outgoing_pending'
                            WHEN friendship.status = 'pending' AND friendship.requester_username = post.username THEN 'incoming_pending'
                            ELSE 'none'
                        END AS friend_request_status
                 FROM community_posts post
                 LEFT JOIN community_profiles profile ON profile.username = post.username
                 LEFT JOIN community_friend_requests friendship
                   ON friendship.user_a = LEAST($4::text COLLATE "C", post.username COLLATE "C")
                  AND friendship.user_b = GREATEST($4::text COLLATE "C", post.username COLLATE "C")
                 WHERE ($1::timestamptz IS NULL OR (post.created_at, post.id) < ($1::timestamptz, $2::uuid))
                   AND (post.is_hidden = FALSE OR post.username = $4)
                   ${authorFilter}
                 ORDER BY post.created_at DESC, post.id DESC
                 LIMIT $3`,
                author === null
                    ? [cursor?.createdAt || null, cursor?.id || null, limit + 1, req.communitySession.username]
                    : [cursor?.createdAt || null, cursor?.id || null, limit + 1, req.communitySession.username, author]
            );
            const hasMore = result.rows.length > limit;
            const rows = result.rows.slice(0, limit);
            const avatarCache = new Map();
            const posts = await Promise.all(rows.map(async row => mapPost(row, await avatarUrlFor(row, getAvatarReadUrl, avatarCache))));
            const viewerProfile = await pool.query(
                `SELECT profile.uid, profile.community_username, profile.avatar_key
                 FROM community_profiles profile
                 WHERE profile.username = $1
                 LIMIT 1`,
                [req.communitySession.username]
            );
            const viewerAvatarUrl = await avatarUrlFor(viewerProfile.rows[0], getAvatarReadUrl, avatarCache);
            return res.status(200).json({
                success: true,
                viewer: {
                    username: req.communitySession.username,
                    handle: viewerProfile.rows[0]?.community_username || req.communitySession.username,
                    avatarUrl: viewerAvatarUrl
                },
                posts,
                nextCursor: hasMore ? encodeCursor(rows[rows.length - 1]) : null
            });
        } catch (error) {
            console.error("Community feed could not be loaded:", error.message);
            return jsonError(res, 503, "The Community feed is temporarily unavailable. Please try again.");
        }
    });

    app.delete(`${COMMUNITY_POSTS_PATH}/:postId`, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const postId = req.params?.postId;
        if (typeof postId !== "string" || !UUID_PATTERN.test(postId)) {
            return jsonError(res, 400, "The post id is invalid.");
        }

        try {
            await ensureDatabaseInitialized();
            const result = await pool.query(
                `DELETE FROM community_posts
                 WHERE id = $1 AND username = $2
                 RETURNING id`,
                [postId, req.communitySession.username]
            );
            if (!result.rowCount) return jsonError(res, 404, "The post was not found.");
            return res.status(200).json({ success: true, id: result.rows[0].id });
        } catch (error) {
            console.error("Community post could not be deleted:", error.message);
            return jsonError(res, 503, "The post could not be deleted right now. Please try again.");
        }
    });

    app.patch(`${COMMUNITY_POSTS_PATH}/:postId`, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const postId = req.params?.postId;
        if (typeof postId !== "string" || !UUID_PATTERN.test(postId)) {
            return jsonError(res, 400, "The post id is invalid.");
        }
        if (typeof req.body?.isHidden !== "boolean") {
            return jsonError(res, 400, "The hidden state must be a boolean.");
        }

        try {
            await ensureDatabaseInitialized();
            const result = await pool.query(
                `UPDATE community_posts
                 SET is_hidden = $3
                 WHERE id = $1 AND username = $2
                 RETURNING id, is_hidden`,
                [postId, req.communitySession.username, req.body.isHidden]
            );
            if (!result.rowCount) return jsonError(res, 404, "The post was not found.");
            return res.status(200).json({ success: true, id: result.rows[0].id, isHidden: result.rows[0].is_hidden === true });
        } catch (error) {
            console.error("Community post visibility could not be changed:", error.message);
            return jsonError(res, 503, "The post visibility could not be changed right now. Please try again.");
        }
    });

    app.post(COMMUNITY_POSTS_PATH, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const content = normalizeContent(req.body?.content);
        if (content === null) {
            return jsonError(res, 400, `Write a post with 1 to ${COMMUNITY_POST_MAX_LENGTH} characters.`);
        }

        try {
            await ensureDatabaseInitialized();
            const recentPosts = await pool.query(
                `SELECT COUNT(*)::int AS post_count
                 FROM community_posts
                 WHERE username = $1 AND created_at > NOW() - ${COMMUNITY_POST_RATE_WINDOW_SQL}`,
                [req.communitySession.username]
            );
            if (recentPosts.rows[0]?.post_count >= COMMUNITY_POST_RATE_LIMIT) {
                return res.status(429).set("Retry-After", "600").json({
                    success: false,
                    message: "You have posted several updates recently. Please try again later."
                });
            }

            const result = await pool.query(
                `INSERT INTO community_posts (username, content)
                 VALUES ($1, $2)
                 RETURNING id, username, content, created_at`,
                [req.communitySession.username, content]
            );
            const profileResult = await pool.query(
                `SELECT profile.uid, profile.community_username, profile.nickname, profile.avatar_key
                 FROM community_profiles profile
                 WHERE profile.username = $1
                 LIMIT 1`,
                [req.communitySession.username]
            );
            const profile = profileResult.rows[0] || {};
            const row = { ...result.rows[0], uid: profile.uid, community_username: profile.community_username, nickname: profile.nickname, avatar_key: profile.avatar_key };
            const avatarUrl = await avatarUrlFor(row, getAvatarReadUrl, new Map());
            return res.status(201).json({ success: true, post: mapPost(row, avatarUrl) });
        } catch (error) {
            console.error("Community post could not be published:", error.message);
            return jsonError(res, 503, "Your post could not be published right now. Please try again.");
        }
    });
}

module.exports = {
    COMMUNITY_POST_DEFAULT_PAGE_SIZE,
    COMMUNITY_POST_MAX_LENGTH,
    COMMUNITY_POST_MAX_PAGE_SIZE,
    COMMUNITY_POST_RATE_LIMIT,
    COMMUNITY_POSTS_PATH,
    encodeCursor,
    normalizeContent,
    parseAuthor,
    parseCursor,
    parsePageSize,
    registerCommunityPostRoutes
};
