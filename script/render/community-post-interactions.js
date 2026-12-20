const COMMUNITY_POSTS_PATH = "/api/community/posts";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COMMENT_MAX_LENGTH = 2000;
const COMMENT_RATE_LIMIT = 20;
const COMMENT_RATE_WINDOW_SQL = "INTERVAL '1 hour'";
const COMMENT_LIST_LIMIT = 100;

function jsonError(res, status, message) {
    return res.status(status).json({ success: false, message });
}

function parsePostId(value) {
    return typeof value === "string" && UUID_PATTERN.test(value) ? value : null;
}

function normalizeComment(value) {
    if (typeof value !== "string") return null;
    const content = value.replace(/\r\n?/g, "\n").trim();
    if (!content || Array.from(content).length > COMMENT_MAX_LENGTH) return null;
    return content;
}

function countValue(value) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function mapStats(row) {
    return {
        likeCount: countValue(row.like_count),
        dislikeCount: countValue(row.dislike_count),
        commentCount: countValue(row.comment_count),
        bookmarkCount: countValue(row.bookmark_count),
        viewCount: countValue(row.view_count),
        viewerReaction: row.viewer_reaction === "like" || row.viewer_reaction === "dislike" ? row.viewer_reaction : null,
        isSaved: row.is_saved === true
    };
}

async function ensurePostVisible(pool, postId, username) {
    const result = await pool.query(
        `SELECT id, username, is_hidden
         FROM community_posts
         WHERE id = $1 AND (is_hidden = FALSE OR username = $2)
         LIMIT 1`,
        [postId, username]
    );
    return result.rows[0] || null;
}

async function getPostStats(pool, postId, username) {
    const result = await pool.query(
        `SELECT
            (SELECT COUNT(*) FROM community_post_reactions WHERE post_id = $1 AND reaction = 'like') AS like_count,
            (SELECT COUNT(*) FROM community_post_reactions WHERE post_id = $1 AND reaction = 'dislike') AS dislike_count,
            (SELECT COUNT(*) FROM community_post_comments WHERE post_id = $1) AS comment_count,
            (SELECT COUNT(*) FROM community_post_bookmarks WHERE post_id = $1) AS bookmark_count,
            (SELECT COUNT(*) FROM community_post_views WHERE post_id = $1) AS view_count,
            (SELECT reaction FROM community_post_reactions WHERE post_id = $1 AND username = $2 LIMIT 1) AS viewer_reaction,
            EXISTS (SELECT 1 FROM community_post_bookmarks WHERE post_id = $1 AND username = $2) AS is_saved`,
        [postId, username]
    );
    return mapStats(result.rows[0] || {});
}

async function mapAvatar(row, getAvatarReadUrl) {
    if (!row?.avatar_key || row.uid === null || row.uid === undefined || typeof getAvatarReadUrl !== "function") return null;
    try {
        return await getAvatarReadUrl(row.avatar_key, row.uid);
    } catch (error) {
        console.warn("Community interaction avatar URL could not be generated:", error.message);
        return null;
    }
}

async function mapComment(row, getAvatarReadUrl) {
    const handle = row.community_username || row.username;
    const author = typeof row.nickname === "string" && row.nickname.trim() ? row.nickname.trim() : handle;
    return {
        id: row.id,
        username: row.username,
        handle,
        author,
        content: row.content,
        createdAt: new Date(row.created_at).toISOString(),
        avatarUrl: await mapAvatar(row, getAvatarReadUrl)
    };
}

async function getFullPost(pool, postId, username, getAvatarReadUrl) {
    const result = await pool.query(
        `SELECT post.id, post.username, post.content, post.created_at, post.is_hidden,
                profile.community_username,
                profile.uid, profile.nickname, to_jsonb(profile)->>'avatar_key' AS avatar_key,
                (SELECT COUNT(*) FROM community_post_reactions WHERE post_id = post.id AND reaction = 'like') AS like_count,
                (SELECT COUNT(*) FROM community_post_reactions WHERE post_id = post.id AND reaction = 'dislike') AS dislike_count,
                (SELECT COUNT(*) FROM community_post_comments WHERE post_id = post.id) AS comment_count,
                (SELECT COUNT(*) FROM community_post_bookmarks WHERE post_id = post.id) AS bookmark_count,
                (SELECT COUNT(*) FROM community_post_views WHERE post_id = post.id) AS view_count,
                (SELECT reaction FROM community_post_reactions WHERE post_id = post.id AND username = $2 LIMIT 1) AS viewer_reaction,
                EXISTS (SELECT 1 FROM community_post_bookmarks WHERE post_id = post.id AND username = $2) AS is_saved,
                CASE
                    WHEN friendship.status = 'accepted' THEN 'accepted'
                    WHEN friendship.status = 'pending' AND friendship.requester_username = $2 THEN 'outgoing_pending'
                    WHEN friendship.status = 'pending' AND friendship.requester_username = post.username THEN 'incoming_pending'
                    ELSE 'none'
                END AS friend_request_status
         FROM community_posts post
         LEFT JOIN community_profiles profile ON profile.username = post.username
         LEFT JOIN community_friend_requests friendship
           ON friendship.user_a = LEAST($2::text COLLATE "C", post.username COLLATE "C")
          AND friendship.user_b = GREATEST($2::text COLLATE "C", post.username COLLATE "C")
         WHERE post.id = $1 AND (post.is_hidden = FALSE OR post.username = $2)
         LIMIT 1`,
        [postId, username]
    );
    const row = result.rows[0];
    if (!row) return null;
    const avatarUrl = await mapAvatar(row, getAvatarReadUrl);
    return {
        id: row.id,
        username: row.username,
        handle: row.community_username || row.username,
        author: typeof row.nickname === "string" && row.nickname.trim() ? row.nickname.trim() : (row.community_username || row.username),
        content: row.content,
        createdAt: new Date(row.created_at).toISOString(),
        isHidden: row.is_hidden === true,
        avatarUrl,
        friendRequestStatus: ["outgoing_pending", "incoming_pending", "accepted"].includes(row.friend_request_status)
            ? row.friend_request_status : "none",
        ...mapStats(row)
    };
}

function registerCommunityPostInteractionRoutes(app, {
    pool,
    ensureDatabaseInitialized,
    requireRegisteredCommunitySession,
    getAvatarReadUrl
}) {
    if (!app || !pool || typeof ensureDatabaseInitialized !== "function"
        || typeof requireRegisteredCommunitySession !== "function") {
        throw new TypeError("Community interaction routes require the application, database, initializer, and session guard.");
    }

    app.get(`${COMMUNITY_POSTS_PATH}/:postId`, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const postId = parsePostId(req.params?.postId);
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        try {
            await ensureDatabaseInitialized();
            const post = await getFullPost(pool, postId, req.communitySession.username, getAvatarReadUrl);
            if (!post) return jsonError(res, 404, "The post was not found.");
            return res.status(200).json({ success: true, post });
        } catch (error) {
            console.error("Community post could not be loaded:", error.message);
            return jsonError(res, 503, "The post could not be loaded right now. Please try again.");
        }
    });

    app.put(`${COMMUNITY_POSTS_PATH}/:postId/reaction`, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const postId = parsePostId(req.params?.postId);
        const reaction = req.body?.reaction;
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        if (reaction !== null && reaction !== "like" && reaction !== "dislike") {
            return jsonError(res, 400, "Choose a valid reaction or clear the current reaction.");
        }
        try {
            await ensureDatabaseInitialized();
            const post = await ensurePostVisible(pool, postId, req.communitySession.username);
            if (!post) return jsonError(res, 404, "The post was not found.");
            if (reaction === "dislike" && post.username === req.communitySession.username) {
                return jsonError(res, 403, "You cannot dislike your own post.");
            }
            if (reaction === null) {
                await pool.query("DELETE FROM community_post_reactions WHERE post_id = $1 AND username = $2", [postId, req.communitySession.username]);
            } else {
                await pool.query(
                    `INSERT INTO community_post_reactions (post_id, username, reaction)
                     VALUES ($1, $2, $3)
                     ON CONFLICT (post_id, username) DO UPDATE SET reaction = EXCLUDED.reaction, updated_at = NOW()`,
                    [postId, req.communitySession.username, reaction]
                );
            }
            const stats = await getPostStats(pool, postId, req.communitySession.username);
            return res.status(200).json({ success: true, ...stats });
        } catch (error) {
            console.error("Community post reaction could not be saved:", error.message);
            return jsonError(res, 503, "The reaction could not be saved right now. Please try again.");
        }
    });

    app.put(`${COMMUNITY_POSTS_PATH}/:postId/bookmark`, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const postId = parsePostId(req.params?.postId);
        const saved = req.body?.saved;
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        if (typeof saved !== "boolean") return jsonError(res, 400, "The saved state must be a boolean.");
        try {
            await ensureDatabaseInitialized();
            if (!await ensurePostVisible(pool, postId, req.communitySession.username)) return jsonError(res, 404, "The post was not found.");
            if (saved) {
                await pool.query(
                    `INSERT INTO community_post_bookmarks (post_id, username)
                     VALUES ($1, $2)
                     ON CONFLICT (post_id, username) DO NOTHING`,
                    [postId, req.communitySession.username]
                );
            } else {
                await pool.query("DELETE FROM community_post_bookmarks WHERE post_id = $1 AND username = $2", [postId, req.communitySession.username]);
            }
            const stats = await getPostStats(pool, postId, req.communitySession.username);
            return res.status(200).json({ success: true, ...stats });
        } catch (error) {
            console.error("Community post bookmark could not be saved:", error.message);
            return jsonError(res, 503, "The saved state could not be changed right now. Please try again.");
        }
    });

    app.post(`${COMMUNITY_POSTS_PATH}/:postId/views`, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const postId = parsePostId(req.params?.postId);
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        try {
            await ensureDatabaseInitialized();
            const post = await ensurePostVisible(pool, postId, req.communitySession.username);
            if (!post) return jsonError(res, 404, "The post was not found.");
            if (post.username !== req.communitySession.username) {
                await pool.query(
                    `INSERT INTO community_post_views (post_id, username)
                     VALUES ($1, $2)
                     ON CONFLICT (post_id, username) DO NOTHING`,
                    [postId, req.communitySession.username]
                );
            }
            const stats = await getPostStats(pool, postId, req.communitySession.username);
            return res.status(200).json({ success: true, viewCount: stats.viewCount });
        } catch (error) {
            console.error("Community post view could not be recorded:", error.message);
            return jsonError(res, 503, "The view could not be recorded right now. Please try again.");
        }
    });

    app.get(`${COMMUNITY_POSTS_PATH}/:postId/comments`, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const postId = parsePostId(req.params?.postId);
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        try {
            await ensureDatabaseInitialized();
            if (!await ensurePostVisible(pool, postId, req.communitySession.username)) return jsonError(res, 404, "The post was not found.");
            const result = await pool.query(
                `SELECT comment.id, comment.username, comment.content, comment.created_at,
                        profile.community_username,
                        profile.uid, profile.nickname, to_jsonb(profile)->>'avatar_key' AS avatar_key
                 FROM community_post_comments comment
                 LEFT JOIN community_profiles profile ON profile.username = comment.username
                 WHERE comment.post_id = $1
                 ORDER BY comment.created_at DESC, comment.id DESC
                 LIMIT ${COMMENT_LIST_LIMIT}`,
                [postId]
            );
            const comments = await Promise.all(result.rows.reverse().map(row => mapComment(row, getAvatarReadUrl)));
            const stats = await getPostStats(pool, postId, req.communitySession.username);
            return res.status(200).json({ success: true, comments, commentCount: stats.commentCount, hasMore: stats.commentCount > comments.length });
        } catch (error) {
            console.error("Community post comments could not be loaded:", error.message);
            return jsonError(res, 503, "Comments could not be loaded right now. Please try again.");
        }
    });

    app.post(`${COMMUNITY_POSTS_PATH}/:postId/comments`, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const postId = parsePostId(req.params?.postId);
        const content = normalizeComment(req.body?.content);
        if (!postId) return jsonError(res, 400, "The post id is invalid.");
        if (content === null) return jsonError(res, 400, `Write a comment with 1 to ${COMMENT_MAX_LENGTH} characters.`);
        try {
            await ensureDatabaseInitialized();
            if (!await ensurePostVisible(pool, postId, req.communitySession.username)) return jsonError(res, 404, "The post was not found.");
            const recentComments = await pool.query(
                `SELECT COUNT(*)::int AS comment_count
                 FROM community_post_comments
                 WHERE username = $1 AND created_at > NOW() - ${COMMENT_RATE_WINDOW_SQL}`,
                [req.communitySession.username]
            );
            if (countValue(recentComments.rows[0]?.comment_count) >= COMMENT_RATE_LIMIT) {
                return res.status(429).set("Retry-After", "3600").json({ success: false, message: "You have posted several comments recently. Please try again later." });
            }
            const inserted = await pool.query(
                `INSERT INTO community_post_comments (post_id, username, content)
                 VALUES ($1, $2, $3)
                 RETURNING id, post_id, username, content, created_at`,
                [postId, req.communitySession.username, content]
            );
            const row = inserted.rows[0];
            const profile = await pool.query(
                `SELECT profile.uid, profile.community_username, profile.nickname, to_jsonb(profile)->>'avatar_key' AS avatar_key
                 FROM community_profiles profile WHERE profile.username = $1 LIMIT 1`,
                [req.communitySession.username]
            );
            const comment = await mapComment({ ...row, ...(profile.rows[0] || {}) }, getAvatarReadUrl);
            const stats = await getPostStats(pool, postId, req.communitySession.username);
            return res.status(201).json({ success: true, comment, commentCount: stats.commentCount });
        } catch (error) {
            console.error("Community post comment could not be published:", error.message);
            return jsonError(res, 503, "The comment could not be published right now. Please try again.");
        }
    });
}

module.exports = {
    COMMENT_MAX_LENGTH,
    COMMENT_RATE_LIMIT,
    COMMENT_LIST_LIMIT,
    COMMUNITY_POSTS_PATH,
    getPostStats,
    normalizeComment,
    parsePostId,
    registerCommunityPostInteractionRoutes
};
