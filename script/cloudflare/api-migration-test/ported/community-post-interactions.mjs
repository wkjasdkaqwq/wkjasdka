// Migration experiment only. This module is not mounted in the Worker entry point.
// The original handlers and the caller-supplied registered-session middleware are
// reused; only their fixed, known PostgreSQL statements are translated for D1.
// Unknown/changed SQL fails closed rather than attempting generic SQL rewriting.
import original from '../../../render/community-post-interactions.js';

export const { COMMUNITY_POSTS_PATH, COMMENT_MAX_LENGTH, COMMENT_RATE_LIMIT,
    COMMENT_LIST_LIMIT, normalizeComment, parsePostId } = original;

const compact = sql => sql.replace(/\s+/g, ' ').trim();
const VISIBLE = `(is_hidden = 0 OR username = ?2)`;
const RECENT = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hour')`;
const expected = new Map();
function statement(name, pg, sqlite, { id = true, bind = v => v, bools = [], gated = false } = {}) {
    expected.set(compact(pg), { name, sqlite, id, bind, bools, gated });
}

statement('visible', `SELECT id, username, is_hidden FROM community_posts
 WHERE id = $1 AND (is_hidden = FALSE OR username = $2) LIMIT 1`,
 `SELECT id, username, is_hidden FROM community_posts WHERE id = ?1 AND ${VISIBLE} LIMIT 1`,
 { bools: ['is_hidden'] });

const counts = `
 (SELECT COUNT(*) FROM community_post_reactions WHERE post_id = ?1 AND reaction = 'like') AS like_count,
 (SELECT COUNT(*) FROM community_post_reactions WHERE post_id = ?1 AND reaction = 'dislike') AS dislike_count,
 (SELECT COUNT(*) FROM community_post_comments WHERE post_id = ?1) AS comment_count,
 (SELECT COUNT(*) FROM community_post_bookmarks WHERE post_id = ?1) AS bookmark_count,
 (SELECT COUNT(*) FROM community_post_views WHERE post_id = ?1) AS view_count,
 (SELECT reaction FROM community_post_reactions WHERE post_id = ?1 AND username = ?2 LIMIT 1) AS viewer_reaction,
 EXISTS (SELECT 1 FROM community_post_bookmarks WHERE post_id = ?1 AND username = ?2) AS is_saved`;
statement('stats', `SELECT
 (SELECT COUNT(*) FROM community_post_reactions WHERE post_id = $1 AND reaction = 'like') AS like_count,
 (SELECT COUNT(*) FROM community_post_reactions WHERE post_id = $1 AND reaction = 'dislike') AS dislike_count,
 (SELECT COUNT(*) FROM community_post_comments WHERE post_id = $1) AS comment_count,
 (SELECT COUNT(*) FROM community_post_bookmarks WHERE post_id = $1) AS bookmark_count,
 (SELECT COUNT(*) FROM community_post_views WHERE post_id = $1) AS view_count,
 (SELECT reaction FROM community_post_reactions WHERE post_id = $1 AND username = $2 LIMIT 1) AS viewer_reaction,
 EXISTS (SELECT 1 FROM community_post_bookmarks WHERE post_id = $1 AND username = $2) AS is_saved`,
 `SELECT ${counts} FROM community_posts WHERE id = ?1 AND ${VISIBLE} LIMIT 1`,
 { bools: ['is_saved'], gated: true });

statement('detail', `SELECT post.id, post.username, post.content, post.created_at, post.is_hidden,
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
 WHERE post.id = $1 AND (post.is_hidden = FALSE OR post.username = $2) LIMIT 1`,
 `SELECT post.id, post.username, post.content, post.created_at, post.is_hidden,
 profile.community_username, CAST(profile.uid AS TEXT) AS uid, profile.nickname, profile.avatar_key,
 ${counts},
 CASE WHEN friendship.status = 'accepted' THEN 'accepted'
 WHEN friendship.status = 'pending' AND friendship.requester_username = ?2 THEN 'outgoing_pending'
 WHEN friendship.status = 'pending' AND friendship.requester_username = post.username THEN 'incoming_pending'
 ELSE 'none' END AS friend_request_status
 FROM community_posts post
 LEFT JOIN community_profiles profile ON profile.username = post.username
 LEFT JOIN community_friend_requests friendship
 ON friendship.user_a = min(?2 COLLATE BINARY, post.username COLLATE BINARY)
 AND friendship.user_b = max(?2 COLLATE BINARY, post.username COLLATE BINARY)
 WHERE post.id = ?1 AND (post.is_hidden = 0 OR post.username = ?2) LIMIT 1`,
 { bools: ['is_hidden', 'is_saved'] });

statement('reaction-delete', `DELETE FROM community_post_reactions WHERE post_id = $1 AND username = $2`,
 `DELETE FROM community_post_reactions WHERE post_id = ?1 AND username = ?2
 AND EXISTS (SELECT 1 FROM community_posts WHERE id = ?1 AND ${VISIBLE})`);
statement('reaction-upsert', `INSERT INTO community_post_reactions (post_id, username, reaction)
 VALUES ($1, $2, $3)
 ON CONFLICT (post_id, username) DO UPDATE SET reaction = EXCLUDED.reaction, updated_at = NOW()`,
 `INSERT INTO community_post_reactions (post_id, username, reaction)
 SELECT ?1, ?2, ?3 FROM community_posts WHERE id = ?1 AND ${VISIBLE}
 AND (?3 <> 'dislike' OR username <> ?2)
 ON CONFLICT (post_id, username) DO UPDATE SET reaction = excluded.reaction,
 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') RETURNING post_id`);
statement('bookmark-insert', `INSERT INTO community_post_bookmarks (post_id, username)
 VALUES ($1, $2) ON CONFLICT (post_id, username) DO NOTHING`,
 `INSERT INTO community_post_bookmarks (post_id, username)
 SELECT ?1, ?2 FROM community_posts WHERE id = ?1 AND ${VISIBLE}
 ON CONFLICT (post_id, username) DO NOTHING`);
statement('bookmark-delete', `DELETE FROM community_post_bookmarks WHERE post_id = $1 AND username = $2`,
 `DELETE FROM community_post_bookmarks WHERE post_id = ?1 AND username = ?2
 AND EXISTS (SELECT 1 FROM community_posts WHERE id = ?1 AND ${VISIBLE})`);
statement('view-insert', `INSERT INTO community_post_views (post_id, username)
 VALUES ($1, $2) ON CONFLICT (post_id, username) DO NOTHING`,
 `INSERT INTO community_post_views (post_id, username)
 SELECT ?1, ?2 FROM community_posts WHERE id = ?1 AND ${VISIBLE} AND username <> ?2
 ON CONFLICT (post_id, username) DO NOTHING`);
statement('comment-list', `SELECT comment.id, comment.username, comment.content, comment.created_at,
 profile.community_username,
 profile.uid, profile.nickname, to_jsonb(profile)->>'avatar_key' AS avatar_key
 FROM community_post_comments comment
 LEFT JOIN community_profiles profile ON profile.username = comment.username
 WHERE comment.post_id = $1
 ORDER BY comment.created_at DESC, comment.id DESC LIMIT 100`,
 `SELECT comment.id, comment.username, comment.content, comment.created_at,
 profile.community_username, CAST(profile.uid AS TEXT) AS uid, profile.nickname, profile.avatar_key
 FROM community_post_comments comment
 LEFT JOIN community_profiles profile ON profile.username = comment.username
 WHERE comment.post_id = ?1 AND EXISTS
 (SELECT 1 FROM community_posts WHERE id = ?1 AND ${VISIBLE})
 ORDER BY comment.created_at DESC, comment.id DESC LIMIT 100`,
 { bind: (v, user) => [v[0], user] });
statement('comment-rate', `SELECT COUNT(*)::int AS comment_count
 FROM community_post_comments WHERE username = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
 `SELECT COUNT(*) AS comment_count FROM community_post_comments WHERE username = ?1 AND created_at > ${RECENT}`,
 { id: false });
statement('comment-insert', `INSERT INTO community_post_comments (post_id, username, content)
 VALUES ($1, $2, $3) RETURNING id, post_id, username, content, created_at`,
 `INSERT INTO community_post_comments (post_id, username, content)
 SELECT ?1, ?2, ?3 FROM community_posts WHERE id = ?1 AND ${VISIBLE}
 AND (SELECT COUNT(*) FROM community_post_comments WHERE username = ?2 AND created_at > ${RECENT}) < 20
 RETURNING id, post_id, username, content, created_at`);
statement('profile', `SELECT profile.uid, profile.community_username, profile.nickname, to_jsonb(profile)->>'avatar_key' AS avatar_key
 FROM community_profiles profile WHERE profile.username = $1 LIMIT 1`,
 `SELECT CAST(profile.uid AS TEXT) AS uid, profile.community_username, profile.nickname, profile.avatar_key
 FROM community_profiles profile WHERE profile.username = ?1 LIMIT 1`, { id: false });

async function all(db, sql, params) {
    const result = await db.prepare(sql).bind(...params).all();
    if (!result || result.success !== true || !Array.isArray(result.results)) {
        throw new Error('D1 query failed or returned an unexpected result');
    }
    return result.results;
}

function createPool(db, username) {
    let failure = null;
    const reject = kind => { failure = kind; throw new Error(`Interaction ${kind}`); };
    return {
        get failure() { return failure; },
        async query(sql, values) {
            const def = expected.get(compact(sql));
            if (!def || !Array.isArray(values)) throw new Error('Unsupported original interaction SQL');
            const v = [...values];
            if (def.id) {
                if (!original.parsePostId(v[0])) throw new Error('Unexpected post id');
                v[0] = v[0].toLowerCase(); // PostgreSQL uuid comparison is case-insensitive.
            }
            // The adapter is per request; never accept an identity different from the guard's.
            if (['visible', 'stats', 'detail', 'reaction-delete', 'reaction-upsert',
                'bookmark-insert', 'bookmark-delete', 'view-insert', 'comment-insert'].includes(def.name)
                && v[1] !== username) throw new Error('Unexpected interaction identity');
            if (['comment-rate', 'profile'].includes(def.name) && v[0] !== username) {
                throw new Error('Unexpected interaction identity');
            }
            const rows = await all(db, def.sqlite, def.bind(v, username));
            if (def.gated && rows.length === 0) reject('hidden');
            if ((def.name === 'comment-insert' || def.name === 'reaction-upsert') && rows.length === 0) {
                // A visibility/rate/author change between the original handler's
                // check and its write must not permit a forbidden write.
                const state = await all(db, `SELECT username,
                    (SELECT COUNT(*) FROM community_post_comments WHERE username = ?2 AND created_at > ${RECENT}) AS recent
                    FROM community_posts WHERE id = ?1 AND ${VISIBLE} LIMIT 1`, [v[0], username]);
                if (!state.length) reject('hidden');
                if (def.name === 'comment-insert' && state[0].recent >= COMMENT_RATE_LIMIT) reject('rate');
                if (def.name === 'reaction-upsert' && v[2] === 'dislike' && state[0].username === username) reject('own-dislike');
                // If the state changed again, the outcome is uncertain; never claim success.
                throw new Error('Interaction write was not performed');
            }
            for (const row of rows) {
                for (const field of def.bools) {
                    if (row[field] !== 0 && row[field] !== 1) throw new Error('Unexpected D1 boolean');
                    row[field] = row[field] === 1;
                }
            }
            return { rows, rowCount: rows.length };
        }
    };
}

const specs = [
    ['get', `${COMMUNITY_POSTS_PATH}/:postId`],
    ['put', `${COMMUNITY_POSTS_PATH}/:postId/reaction`],
    ['put', `${COMMUNITY_POSTS_PATH}/:postId/bookmark`],
    ['post', `${COMMUNITY_POSTS_PATH}/:postId/views`],
    ['get', `${COMMUNITY_POSTS_PATH}/:postId/comments`],
    ['post', `${COMMUNITY_POSTS_PATH}/:postId/comments`]
];

function captureRoutes(pool, ensureDatabaseInitialized, guard, getAvatarReadUrl) {
    const routes = new Map();
    const capture = {};
    for (const method of ['get', 'put', 'post']) capture[method] = (path, ...handlers) => {
        const key = `${method} ${path}`;
        if (routes.has(key) || handlers.length !== 2 || handlers[0] !== guard || typeof handlers[1] !== 'function') {
            throw new Error('Unexpected original interaction route');
        }
        routes.set(key, handlers[1]);
    };
    original.registerCommunityPostInteractionRoutes(capture, {
        pool, ensureDatabaseInitialized, requireRegisteredCommunitySession: guard, getAvatarReadUrl
    });
    if (routes.size !== specs.length || specs.some(([method, path]) => !routes.has(`${method} ${path}`))) {
        throw new Error('Original interaction route inventory changed');
    }
    return routes;
}

// The guard must be the trusted registered Community session middleware; this
// module does not implement authentication, origin checks or session lookup.
// ensureDatabaseInitialized must only verify readiness; do not run the Render
// PostgreSQL initializer against D1. Migrations are applied separately.
export function registerCommunityPostInteractionRoutes(app, {
    db, ensureDatabaseInitialized, requireRegisteredCommunitySession, getAvatarReadUrl
} = {}) {
    if (COMMENT_MAX_LENGTH !== 2000 || COMMENT_RATE_LIMIT !== 20 || COMMENT_LIST_LIMIT !== 100) {
        throw new Error('Original interaction limits changed; review D1 SQL and schema before mounting');
    }
    if (!app || !db || typeof db.prepare !== 'function' ||
        typeof ensureDatabaseInitialized !== 'function' ||
        typeof requireRegisteredCommunitySession !== 'function' ||
        specs.some(([method]) => typeof app[method] !== 'function')) {
        throw new TypeError('Interaction routes require an Express-compatible app, D1, initializer, and registered session guard.');
    }
    captureRoutes({ query() { throw new Error('Not a request'); } }, ensureDatabaseInitialized,
        requireRegisteredCommunitySession, getAvatarReadUrl);
    for (const [method, path] of specs) {
        app[method](path, requireRegisteredCommunitySession, async (req, res) => {
            const username = req.communitySession?.username;
            if (typeof username !== 'string' || !username) {
                return res.status(503).set('Cache-Control', 'no-store').json({ success: false, message: 'Community authentication is temporarily unavailable.' });
            }
            if (req.communitySession.community_registered !== true) {
                return res.status(403).set('Cache-Control', 'no-store').json({ success: false, registrationRequired: true,
                    username, message: 'Complete your Community registration to continue.' });
            }
            const pool = createPool(db, username);
            const handler = captureRoutes(pool, ensureDatabaseInitialized, requireRegisteredCommunitySession, getAvatarReadUrl).get(`${method} ${path}`);
            let override = null;
            // Original handlers catch DB errors. Translate only our known race
            // denials to their existing API responses, otherwise retain 503.
            const response = {
                set(name, value) { res.set(name, value); return this; },
                status(code) {
                    if (code === 503 && pool.failure) {
                        override = pool.failure;
                        code = override === 'hidden' ? 404 : override === 'rate' ? 429 : 403;
                        if (override === 'rate') res.set('Retry-After', '3600');
                    }
                    res.status(code); return this;
                },
                json(value) {
                    if (override) value = { success: false, message: override === 'hidden' ? 'The post was not found.' :
                        override === 'rate' ? 'You have posted several comments recently. Please try again later.' : 'You cannot dislike your own post.' };
                    return res.json(value);
                }
            };
            return handler(req, response);
        });
    }
}
