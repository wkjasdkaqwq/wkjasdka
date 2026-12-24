// Pre-release port only: not mounted by the Worker. The caller must provide a
// D1 binding and a D1-compatible registered-session guard (including origin,
// expiry and registration checks). Schema contract: 0001_initial.sql.
export const COMMUNITY_POSTS_PATH = '/api/community/posts';
export const COMMUNITY_POST_DEFAULT_PAGE_SIZE = 20;
export const COMMUNITY_POST_MAX_PAGE_SIZE = 50;
export const COMMUNITY_POST_MAX_LENGTH = 5000;
export const COMMUNITY_POST_RATE_LIMIT = 5;
const PROFILE_PREFERENCES_PATH = `${COMMUNITY_POSTS_PATH}/profile-preferences`;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PROFILE_NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u;
const ASCII = /^[\x00-\x7f]*$/;
const SUPPORTED_PROFILE_LOCALES = new Set(['en', 'zh-CN', 'ru', 'de', 'fr', 'zh-HK', 'zh-TW', 'zh-MO']);

const jsonError = (res, status, message) => res.status(status).json({ success: false, message });

export function parsePageSize(value) {
    if (value === undefined) return COMMUNITY_POST_DEFAULT_PAGE_SIZE;
    if (typeof value !== 'string' || !/^\d{1,2}$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= COMMUNITY_POST_MAX_PAGE_SIZE ? parsed : null;
}

export function parseAuthor(value) {
    if (value === undefined) return null;
    if (typeof value !== 'string') return undefined;
    const author = value.trim().normalize('NFKC');
    return Array.from(author).length > 0 && Array.from(author).length <= 128 && PROFILE_NAME_PATTERN.test(author)
        ? author : undefined;
}

// Equivalent to Buffer's base64url decoding of these ASCII cursor strings,
// including ignoring a final incomplete base64 sextet. No Node compatibility
// flag or Node global is needed in the Workers runtime.
function decodeBase64Url(value) {
    let base64 = value.replace(/-/g, '+').replace(/_/g, '/');
    if (base64.length % 4 === 1) base64 = base64.slice(0, -1);
    base64 += '='.repeat((4 - base64.length % 4) % 4);
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    return new TextDecoder().decode(bytes);
}

export function parseCursor(value) {
    if (value === undefined) return null;
    if (typeof value !== 'string' || value.length < 1 || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
    try {
        const decoded = JSON.parse(decodeBase64Url(value));
        if (!decoded || typeof decoded !== 'object' || typeof decoded.createdAt !== 'string'
            || !Number.isFinite(Date.parse(decoded.createdAt)) || typeof decoded.id !== 'string'
            || !UUID_PATTERN.test(decoded.id)) return undefined;
        return { createdAt: new Date(decoded.createdAt).toISOString(), id: decoded.id };
    } catch (_) { return undefined; }
}

export function encodeCursor(row) {
    const bytes = new TextEncoder().encode(JSON.stringify({ createdAt: new Date(row.created_at).toISOString(), id: row.id }));
    return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function normalizeContent(value) {
    if (typeof value !== 'string') return null;
    const content = value.replace(/\r\n?/g, '\n').trim();
    return content && Array.from(content).length <= COMMUNITY_POST_MAX_LENGTH ? content : null;
}

// Mirrors community-display-format.normalize. The caller can inject that
// existing function instead; parsing D1's JSON TEXT must happen first.
const FORMAT_FIELDS = {
    dateOrder: ['DMY', 'MDY', 'YMD'],
    monthDisplay: ['numeric', '2-digit', 'short', 'long'],
    dateSeparator: ['bullet', 'hyphen', 'period', 'slash'],
    timeFormat: ['12-hour', '24-hour'],
    midnightHour: ['zero', 'zero-padded'],
    amPmMarker: ['shown', 'invisible', 'only-am', 'only-pm']
};
function defaultNormalizeDisplayFormat(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const normalized = {};
    for (const [field, allowed] of Object.entries(FORMAT_FIELDS)) {
        if (!allowed.includes(value[field])) return null;
        normalized[field] = value[field];
    }
    return normalized;
}

async function avatarUrlFor(row, getAvatarReadUrl, cache) {
    if (!row?.avatar_key || row.uid === null || row.uid === undefined || typeof getAvatarReadUrl !== 'function') return null;
    const cacheKey = `${row.uid}:${row.avatar_key}`;
    if (!cache.has(cacheKey)) {
        cache.set(cacheKey, Promise.resolve().then(() => getAvatarReadUrl(row.avatar_key, row.uid))
            .catch(error => { console.warn('Community avatar URL could not be generated:', error.message); return null; }));
    }
    return cache.get(cacheKey);
}

function mapPost(row, avatarUrl) {
    return {
        id: row.id,
        username: row.username,
        handle: row.community_username || row.handle || row.username,
        author: typeof row.nickname === 'string' && row.nickname.trim() ? row.nickname.trim() : (row.community_username || row.handle || row.username),
        content: row.content,
        createdAt: new Date(row.created_at).toISOString(),
        isHidden: row.is_hidden === 1,
        avatarUrl,
        likeCount: Number(row.like_count) || 0,
        dislikeCount: Number(row.dislike_count) || 0,
        commentCount: Number(row.comment_count) || 0,
        bookmarkCount: Number(row.bookmark_count) || 0,
        viewCount: Number(row.view_count) || 0,
        viewerReaction: row.viewer_reaction === 'like' || row.viewer_reaction === 'dislike' ? row.viewer_reaction : null,
        isSaved: row.is_saved === 1,
        friendRequestStatus: ['outgoing_pending', 'incoming_pending', 'accepted'].includes(row.friend_request_status) ? row.friend_request_status : 'none'
    };
}

async function profileHash(profile) {
    if (!profile) return null;
    const value = JSON.stringify([
        profile.username, profile.community_username, profile.nickname, profile.gender,
        profile.birth_date, profile.avatar_key, profile.description
    ]);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Do not use .run() for RETURNING: D1 .first() returns the returned row or null.
async function first(db, sql, ...values) {
    return db.prepare(sql).bind(...values).first();
}
async function all(db, sql, ...values) {
    const result = await db.prepare(sql).bind(...values).all();
    if (!result || result.success !== true || !Array.isArray(result.results)) throw new Error('D1 query did not succeed');
    return result.results;
}

export function registerCommunityPostRoutes(app, {
    db, requireRegisteredCommunitySession, getAvatarReadUrl,
    ensureDatabaseInitialized = async () => {}, normalizeDisplayFormat = defaultNormalizeDisplayFormat,
    identityComparisonVerified = false
} = {}) {
    if (!app || ['get', 'post', 'patch', 'delete'].some(method => typeof app[method] !== 'function')
        || !db || typeof db.prepare !== 'function' || typeof ensureDatabaseInitialized !== 'function'
        || typeof requireRegisteredCommunitySession !== 'function' || typeof normalizeDisplayFormat !== 'function') {
        throw new TypeError('Community post routes require the application, D1 binding, initializer, and session guard.');
    }
    // The guard is authoritative; this extra invariant prevents a broken guard
    // from inadvertently querying with a missing session identity.
    function requireSessionIdentity(req, res, next) {
        if (typeof req.communitySession?.username !== 'string' || !req.communitySession.username) {
            res.set('Cache-Control', 'no-store');
            return jsonError(res, 503, 'Community authentication is temporarily unavailable.');
        }
        if (req.communitySession.community_registered !== true) {
            res.set('Cache-Control', 'no-store');
            return res.status(403).json({ success: false, registrationRequired: true, username: req.communitySession.username,
                message: 'Complete your Community registration to continue.' });
        }
        return next();
    }
    const guard = [requireRegisteredCommunitySession, requireSessionIdentity];

    app.get(PROFILE_PREFERENCES_PATH, ...guard, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            await ensureDatabaseInitialized();
            const profile = await first(db, `SELECT username, community_username, nickname, gender, birth_date, avatar_key,
                    description, preferred_locale, appearance_preference, display_format
                FROM community_profiles WHERE username = ?1 LIMIT 1`, req.communitySession.username);
            const displayFormat = profile?.display_format == null ? null : JSON.parse(profile.display_format);
            return res.status(200).json({
                success: true,
                preferredLocale: SUPPORTED_PROFILE_LOCALES.has(profile?.preferred_locale) ? profile.preferred_locale : null,
                appearancePreference: ['dark', 'light', 'system'].includes(profile?.appearance_preference) ? profile.appearance_preference : null,
                displayFormat: normalizeDisplayFormat(displayFormat),
                profileHandle: profile?.community_username || null,
                profileVersion: await profileHash(profile)
            });
        } catch (error) {
            console.error('Community profile preferences could not be loaded:', error.message);
            return jsonError(res, 503, 'Your Community preferences could not be loaded right now.');
        }
    });

    // PostgreSQL LOWER/equality depends on its configured collation. Do not
    // register this lookup unless the caller has independently verified that
    // ASCII comparisons match SQLite lower()/BINARY for the source deployment.
    if (identityComparisonVerified === true) app.get(`${COMMUNITY_POSTS_PATH}/profile/:username`, ...guard, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const username = typeof req.params?.username === 'string' ? req.params.username.trim() : '';
        if (!username || Array.from(username).length > 128 || !PROFILE_NAME_PATTERN.test(username)) {
            return jsonError(res, 400, 'The profile name is invalid.');
        }
        // The schema permits ASCII handles only. SQLite lower() is not Unicode
        // lower(); returning a 404 for a Unicode query would be misleading.
        if (!ASCII.test(username)) return jsonError(res, 503, 'The profile avatar could not be loaded right now.');
        try {
            await ensureDatabaseInitialized();
            const profile = await first(db, `SELECT CAST(profile.uid AS TEXT) AS uid, profile.username, profile.community_username,
                    profile.nickname, profile.description, profile.gender, profile.birth_date, profile.avatar_key
                FROM community_profiles profile WHERE lower(profile.community_username) = lower(?1) LIMIT 1`, username);
            if (!profile) return jsonError(res, 404, 'The profile was not found.');
            const avatarUrl = await avatarUrlFor(profile, getAvatarReadUrl, new Map());
            return res.status(200).json({
                success: true, username: profile.username, handle: profile.community_username,
                nickname: profile.nickname, gender: profile.gender, birthDate: profile.birth_date,
                isOwnProfile: typeof req.communitySession?.username === 'string'
                    && req.communitySession.username.toLocaleLowerCase() === profile.username.toLocaleLowerCase(),
                description: typeof profile.description === 'string' ? profile.description : '',
                avatarPresent: Boolean(profile.avatar_key), avatarUrl
            });
        } catch (error) {
            console.error('Community profile avatar could not be loaded:', error.message);
            return jsonError(res, 503, 'The profile avatar could not be loaded right now.');
        }
    });

    app.get(COMMUNITY_POSTS_PATH, ...guard, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const limit = parsePageSize(req.query?.limit);
        if (limit === null) return jsonError(res, 400, `Choose a page size between 1 and ${COMMUNITY_POST_MAX_PAGE_SIZE}.`);
        const author = parseAuthor(req.query?.author);
        if (author === undefined) return jsonError(res, 400, 'The author name is invalid.');
        const cursor = parseCursor(req.query?.cursor);
        if (cursor === undefined) return jsonError(res, 400, 'The feed cursor is invalid.');
        // Out-of-schema years cannot be compared as fixed-width UTC text.
        if ((author !== null && (identityComparisonVerified !== true || !ASCII.test(author)))
            || (cursor && !/^(?!0000)\d{4}-/.test(cursor.createdAt))) {
            return jsonError(res, 503, 'The Community feed is temporarily unavailable. Please try again.');
        }
        try {
            await ensureDatabaseInitialized();
            const authorFilter = author === null ? '' : `AND post.username = (
                SELECT profile.username FROM community_profiles profile WHERE lower(profile.community_username) = lower(?5) LIMIT 1
            )`;
            const sql = `SELECT post.id, post.username, post.content, post.created_at, post.is_hidden,
                    CAST(profile.uid AS TEXT) AS uid, profile.community_username, profile.nickname, profile.avatar_key,
                    (SELECT COUNT(*) FROM community_post_reactions WHERE post_id = post.id AND reaction = 'like') AS like_count,
                    (SELECT COUNT(*) FROM community_post_reactions WHERE post_id = post.id AND reaction = 'dislike') AS dislike_count,
                    (SELECT COUNT(*) FROM community_post_comments WHERE post_id = post.id) AS comment_count,
                    (SELECT COUNT(*) FROM community_post_bookmarks WHERE post_id = post.id) AS bookmark_count,
                    (SELECT COUNT(*) FROM community_post_views WHERE post_id = post.id) AS view_count,
                    (SELECT reaction FROM community_post_reactions WHERE post_id = post.id AND username = ?4 LIMIT 1) AS viewer_reaction,
                    EXISTS (SELECT 1 FROM community_post_bookmarks WHERE post_id = post.id AND username = ?4) AS is_saved,
                    CASE WHEN friendship.status = 'accepted' THEN 'accepted'
                         WHEN friendship.status = 'pending' AND friendship.requester_username = ?4 THEN 'outgoing_pending'
                         WHEN friendship.status = 'pending' AND friendship.requester_username = post.username THEN 'incoming_pending'
                         ELSE 'none' END AS friend_request_status
                FROM community_posts post
                LEFT JOIN community_profiles profile ON profile.username = post.username
                LEFT JOIN community_friend_requests friendship
                    ON friendship.user_a = min(?4 COLLATE BINARY, post.username COLLATE BINARY)
                   AND friendship.user_b = max(?4 COLLATE BINARY, post.username COLLATE BINARY)
                WHERE (?1 IS NULL OR (post.created_at, post.id) < (?1, ?2))
                  AND (post.is_hidden = 0 OR post.username = ?4)
                  ${authorFilter}
                ORDER BY post.created_at DESC, post.id DESC LIMIT ?3`;
            const values = [cursor?.createdAt || null, cursor?.id.toLowerCase() || null, limit + 1, req.communitySession.username];
            if (author !== null) values.push(author);
            const result = await all(db, sql, ...values);
            const hasMore = result.length > limit;
            const rows = result.slice(0, limit);
            const avatarCache = new Map();
            const posts = await Promise.all(rows.map(async row => mapPost(row, await avatarUrlFor(row, getAvatarReadUrl, avatarCache))));
            const viewerProfile = await first(db, `SELECT CAST(profile.uid AS TEXT) AS uid, profile.community_username, profile.avatar_key
                FROM community_profiles profile WHERE profile.username = ?1 LIMIT 1`, req.communitySession.username);
            return res.status(200).json({
                success: true,
                viewer: { username: req.communitySession.username, handle: viewerProfile?.community_username || req.communitySession.username,
                    avatarUrl: await avatarUrlFor(viewerProfile, getAvatarReadUrl, avatarCache) },
                posts, nextCursor: hasMore ? encodeCursor(rows[rows.length - 1]) : null
            });
        } catch (error) {
            console.error('Community feed could not be loaded:', error.message);
            return jsonError(res, 503, 'The Community feed is temporarily unavailable. Please try again.');
        }
    });

    app.delete(`${COMMUNITY_POSTS_PATH}/:postId`, ...guard, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const postId = req.params?.postId;
        if (typeof postId !== 'string' || !UUID_PATTERN.test(postId)) return jsonError(res, 400, 'The post id is invalid.');
        try {
            await ensureDatabaseInitialized();
            const row = await first(db, 'DELETE FROM community_posts WHERE id = ?1 AND username = ?2 RETURNING id', postId.toLowerCase(), req.communitySession.username);
            if (!row) return jsonError(res, 404, 'The post was not found.');
            return res.status(200).json({ success: true, id: row.id });
        } catch (error) {
            console.error('Community post could not be deleted:', error.message);
            return jsonError(res, 503, 'The post could not be deleted right now. Please try again.');
        }
    });

    app.patch(`${COMMUNITY_POSTS_PATH}/:postId`, ...guard, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const postId = req.params?.postId;
        if (typeof postId !== 'string' || !UUID_PATTERN.test(postId)) return jsonError(res, 400, 'The post id is invalid.');
        if (typeof req.body?.isHidden !== 'boolean') return jsonError(res, 400, 'The hidden state must be a boolean.');
        try {
            await ensureDatabaseInitialized();
            const row = await first(db, 'UPDATE community_posts SET is_hidden = ?3 WHERE id = ?1 AND username = ?2 RETURNING id, is_hidden',
                postId.toLowerCase(), req.communitySession.username, req.body.isHidden ? 1 : 0);
            if (!row) return jsonError(res, 404, 'The post was not found.');
            return res.status(200).json({ success: true, id: row.id, isHidden: row.is_hidden === 1 });
        } catch (error) {
            console.error('Community post visibility could not be changed:', error.message);
            return jsonError(res, 503, 'The post visibility could not be changed right now. Please try again.');
        }
    });

    app.post(COMMUNITY_POSTS_PATH, ...guard, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const content = normalizeContent(req.body?.content);
        if (content === null) return jsonError(res, 400, `Write a post with 1 to ${COMMUNITY_POST_MAX_LENGTH} characters.`);
        try {
            await ensureDatabaseInitialized();
            // One statement makes the count-and-insert atomic on D1. PostgreSQL's
            // original two-statement implementation had a concurrent-write race.
            const row = await first(db, `INSERT INTO community_posts (username, content)
                SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM community_posts
                    WHERE username = ?1 AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 minutes')) < 5
                RETURNING id, username, content, created_at`, req.communitySession.username, content);
            if (!row) return res.status(429).set('Retry-After', '600').json({
                success: false, message: 'You have posted several updates recently. Please try again later.'
            });
            const profile = await first(db, `SELECT CAST(profile.uid AS TEXT) AS uid, profile.community_username, profile.nickname, profile.avatar_key
                FROM community_profiles profile WHERE profile.username = ?1 LIMIT 1`, req.communitySession.username) || {};
            const mapped = { ...row, uid: profile.uid, community_username: profile.community_username, nickname: profile.nickname, avatar_key: profile.avatar_key };
            const avatarUrl = await avatarUrlFor(mapped, getAvatarReadUrl, new Map());
            return res.status(201).json({ success: true, post: mapPost(mapped, avatarUrl) });
        } catch (error) {
            console.error('Community post could not be published:', error.message);
            return jsonError(res, 503, 'Your post could not be published right now. Please try again.');
        }
    });
}
