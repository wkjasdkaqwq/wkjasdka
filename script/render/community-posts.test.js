const test = require("node:test");
const assert = require("node:assert/strict");
const {
    COMMUNITY_POST_MAX_LENGTH,
    COMMUNITY_POSTS_PATH,
    encodeCursor,
    normalizeContent,
    parseAuthor,
    parseCursor,
    parsePageSize,
    registerCommunityPostRoutes
} = require("./community-posts");

const USER = "alice";
const UUID_A = "123e4567-e89b-42d3-a456-426614174000";
const UUID_B = "123e4567-e89b-42d3-a456-426614174001";

function createHarness(pool, options = {}) {
    const routes = new Map();
    const guard = options.guard || ((_req, _res, next) => next());
    const app = {
        get(path, ...handlers) { routes.set(`GET ${path}`, handlers); },
        post(path, ...handlers) { routes.set(`POST ${path}`, handlers); },
        patch(path, ...handlers) { routes.set(`PATCH ${path}`, handlers); },
        delete(path, ...handlers) { routes.set(`DELETE ${path}`, handlers); }
    };
    const getAvatarReadUrl = options.getAvatarReadUrl || (async (key, uid) => `https://avatar.test/${uid}/${key}?signed=1`);
    registerCommunityPostRoutes(app, {
        pool,
        ensureDatabaseInitialized: async () => {},
        requireRegisteredCommunitySession: guard,
        getAvatarReadUrl
    });

    async function call(method, { query = {}, body = {}, username = USER, postId, profileUsername, requestedRoutePath } = {}) {
        const routePath = requestedRoutePath || (profileUsername !== undefined
            ? `${COMMUNITY_POSTS_PATH}/profile/:username`
            : method === "DELETE" || method === "PATCH" ? `${COMMUNITY_POSTS_PATH}/:postId` : COMMUNITY_POSTS_PATH);
        const response = {
            statusCode: 200,
            headers: {},
            body: undefined,
            set(name, value) { this.headers[name] = value; return this; },
            status(code) { this.statusCode = code; return this; },
            json(value) { this.body = value; return this; }
        };
        const request = { method, path: routePath, params: { postId, username: profileUsername }, query, body, communitySession: { username } };
        const handlers = routes.get(`${method} ${routePath}`);
        assert.ok(handlers, `Missing ${method} route`);
        const handler = handlers[handlers.length - 1];
        await new Promise((resolve, reject) => {
            try {
                handlers[0](request, response, () => Promise.resolve(handler(request, response)).then(resolve, reject));
            } catch (error) { reject(error); }
        });
        return response;
    }

    return { call, routes };
}

function postRow(id, username, content, createdAt, avatarKey = null, uid = null, nickname = null) {
    return { id, username, content, created_at: createdAt, avatar_key: avatarKey, uid, nickname };
}

test("post content is normalized and limited by Unicode characters", () => {
    assert.equal(normalizeContent("  hello\r\ncommunity  "), "hello\ncommunity");
    assert.equal(normalizeContent(" \n\t "), null);
    assert.equal(normalizeContent("x".repeat(COMMUNITY_POST_MAX_LENGTH + 1)), null);
    assert.equal(normalizeContent("界".repeat(COMMUNITY_POST_MAX_LENGTH)).length, COMMUNITY_POST_MAX_LENGTH);
    assert.equal(normalizeContent(12), null);
});

test("feed limits and cursors reject malformed values and round-trip valid cursors", () => {
    assert.equal(parsePageSize(undefined), 20);
    assert.equal(parsePageSize("50"), 50);
    assert.equal(parsePageSize("0"), null);
    assert.equal(parsePageSize("51"), null);
    assert.equal(parsePageSize("abc"), null);
    assert.equal(parseCursor("bad"), undefined);
    assert.equal(parseCursor("@@"), undefined);
    const row = postRow(UUID_A, USER, "hello", "2026-12-01T12:00:00.000Z");
    assert.deepEqual(parseCursor(encodeCursor(row)), { createdAt: "2026-12-01T12:00:00.000Z", id: UUID_A });
});

test("author names are normalized and reject malformed or oversized values", () => {
    assert.equal(parseAuthor(undefined), null);
    assert.equal(parseAuthor("  alice  "), "alice");
    assert.equal(parseAuthor("Ａｌｉｃｅ"), "Alice");
    assert.equal(parseAuthor(""), undefined);
    assert.equal(parseAuthor("../alice"), undefined);
    assert.equal(parseAuthor("alice/../bob"), undefined);
    assert.equal(parseAuthor("a".repeat(129)), undefined);
    assert.equal(parseAuthor(["alice"]), undefined);
});

test("profile locale reads only the authenticated user's saved Community preference", async () => {
    const queries = [];
    const harness = createHarness({
        async query(sql, values) {
            queries.push({ sql, values });
            return { rowCount: 1, rows: [{ username: USER, community_username: "alice-community", nickname: "Alice", gender: "female", birth_date: "1995-06-17", avatar_key: "private-key", preferred_locale: "zh-TW", appearance_preference: "dark", display_format: { dateOrder: "DMY", monthDisplay: "long", dateSeparator: "slash", timeFormat: "24-hour", midnightHour: "zero-padded", amPmMarker: "shown" } }] };
        }
    });
    const response = await harness.call("GET", { requestedRoutePath: "/api/community/posts/profile-preferences" });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["Cache-Control"], "no-store");
    assert.equal(response.body.success, true);
    assert.equal(response.body.preferredLocale, "zh-TW");
    assert.equal(response.body.appearancePreference, "dark");
    assert.equal(response.body.profileHandle, "alice-community");
    assert.match(response.body.profileVersion, /^[0-9a-f]{64}$/);
    assert.deepEqual(response.body.displayFormat, { dateOrder: "DMY", monthDisplay: "long", dateSeparator: "slash", timeFormat: "24-hour", midnightHour: "zero-padded", amPmMarker: "shown" });
    assert.doesNotMatch(JSON.stringify(response.body), /private-key/);
    assert.equal(queries.length, 1);
    assert.match(queries[0].sql, /FROM community_profiles/);
    assert.doesNotMatch(queries[0].sql, /account_profiles|account_language_preferences/);
    assert.deepEqual(queries[0].values, [USER]);
});

test("Community profile version is stable and changes only with its own profile snapshot", async () => {
    const row = { username: USER, community_username: "alice", nickname: "Before", avatar_key: "key-a", appearance_preference: "system" };
    const harness = createHarness({ async query() { return { rows: [{ ...row }] }; } });
    const read = () => harness.call("GET", { requestedRoutePath: "/api/community/posts/profile-preferences" });
    const before = await read();
    row.appearance_preference = "light";
    const preferencesChanged = await read();
    assert.equal(preferencesChanged.body.profileVersion, before.body.profileVersion);
    assert.equal(preferencesChanged.body.appearancePreference, "light");
    row.nickname = "After";
    const profileChanged = await read();
    assert.notEqual(profileChanged.body.profileVersion, before.body.profileVersion);
    row.avatar_key = null;
    const avatarCleared = await read();
    assert.notEqual(avatarCleared.body.profileVersion, profileChanged.body.profileVersion);
    row.description = "Updated Community description";
    const descriptionChanged = await read();
    assert.notEqual(descriptionChanged.body.profileVersion, avatarCleared.body.profileVersion);
    row.appearance_preference = "invalid";
    assert.equal((await read()).body.appearancePreference, null);
});

test("feed reads recent posts, returns an opaque next cursor, and signs author and viewer avatars", async () => {
    const queries = [];
    const pool = {
        async query(sql, values) {
            queries.push({ sql, values });
            if (sql.includes("FROM community_posts post")) {
                return { rowCount: 2, rows: [
                    { ...postRow(UUID_A, "alice", "latest", "2026-12-02T12:00:00.000Z", "avatars/1/a.webp", 1, "Alice A"), community_username: "alice-community", is_hidden: true,
                        like_count: "7", dislike_count: "2", comment_count: "4", bookmark_count: "6", view_count: "19", viewer_reaction: "like", is_saved: true, friend_request_status: "outgoing_pending" },
                    { ...postRow(UUID_B, "bob", "older", "2026-12-01T12:00:00.000Z", null, 2, "Bob B"), is_hidden: false }
                ] };
            }
            if (sql.includes("FROM community_profiles profile")) {
                return { rowCount: 1, rows: [{ uid: 1, community_username: "viewer-community", avatar_key: "avatars/1/a.webp" }] };
            }
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    };
    let signCount = 0;
    const harness = createHarness(pool, { getAvatarReadUrl: async () => { signCount += 1; return "https://avatar.test/a.webp?signed=1"; } });
    const response = await harness.call("GET", { query: { limit: "1" } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["Cache-Control"], "no-store");
    assert.equal(response.body.success, true);
    assert.equal(response.body.viewer.username, USER);
    assert.equal(response.body.viewer.handle, "viewer-community");
    assert.equal(response.body.viewer.avatarUrl, "https://avatar.test/a.webp?signed=1");
    assert.equal(response.body.posts.length, 1);
    assert.equal(response.body.posts[0].author, "Alice A");
    assert.equal(response.body.posts[0].username, "alice");
    assert.equal(response.body.posts[0].handle, "alice-community");
    assert.equal(response.body.posts[0].content, "latest");
    assert.equal(response.body.posts[0].avatarUrl, "https://avatar.test/a.webp?signed=1");
    assert.equal(response.body.posts[0].likeCount, 7);
    assert.equal(response.body.posts[0].dislikeCount, 2);
    assert.equal(response.body.posts[0].commentCount, 4);
    assert.equal(response.body.posts[0].bookmarkCount, 6);
    assert.equal(response.body.posts[0].viewCount, 19);
    assert.equal(response.body.posts[0].viewerReaction, "like");
    assert.equal(response.body.posts[0].isSaved, true);
    assert.equal(response.body.posts[0].friendRequestStatus, "outgoing_pending");
    assert.ok(response.body.nextCursor);
    assert.equal(signCount, 1, "the same account avatar is signed once within one feed response");
    assert.doesNotMatch(queries[0].sql, /account_profiles/i, "Community feed profile data comes only from the Community-owned table");
    assert.match(queries[0].sql, /ORDER BY post\.created_at DESC, post\.id DESC/);
    assert.match(queries[0].sql, /post\.is_hidden = FALSE OR post\.username = \$4/);
    assert.match(queries[0].sql, /LEAST\(\$4::text COLLATE "C", post\.username COLLATE "C"\)/);
    assert.deepEqual(queries[0].values, [null, null, 2, USER]);
    assert.equal(response.body.posts[0].isHidden, true);
});

test("feed rejects invalid cursors before querying the database", async () => {
    let queryCount = 0;
    const harness = createHarness({ async query() { queryCount += 1; return { rows: [] }; } });
    const response = await harness.call("GET", { query: { cursor: "not-a-cursor" } });
    assert.equal(response.statusCode, 400);
    assert.equal(queryCount, 0);
});

test("author feed filters by the validated author and preserves the feed response fields", async () => {
    const statements = [];
    const harness = createHarness({
        async query(sql, values) {
            statements.push({ sql, values });
            if (sql.includes("FROM community_posts post")) {
                return { rows: [{
                    ...postRow(UUID_A, "Alice", "author post", "2026-12-02T12:00:00.000Z", null, 1, "Alice A"), community_username: "Alice-Community",
                    is_hidden: false,
                    like_count: "1", dislike_count: "0", comment_count: "2", bookmark_count: "3", view_count: "4",
                    viewer_reaction: null, is_saved: false
                }] };
            }
            if (sql.includes("FROM community_profiles profile")) return { rows: [{ uid: 7, avatar_key: null }] };
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    });

    const response = await harness.call("GET", { query: { author: "  ALICE-COMMUNITY  " } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["Cache-Control"], "no-store");
    assert.equal(response.body.success, true);
    assert.deepEqual(Object.keys(response.body).sort(), ["nextCursor", "posts", "success", "viewer"]);
    assert.equal(response.body.posts.length, 1);
    assert.equal(response.body.posts[0].username, "Alice");
    assert.equal(response.body.posts[0].handle, "Alice-Community");
    assert.equal(response.body.posts[0].content, "author post");
    assert.equal(response.body.posts[0].likeCount, 1);
    assert.match(statements[0].sql, /post\.username = \([\s\S]*FROM community_profiles profile[\s\S]*LOWER\(profile\.community_username\) = LOWER\(\$5\)/);
    assert.match(statements[0].sql, /post\.is_hidden = FALSE OR post\.username = \$4/);
    assert.deepEqual(statements[0].values, [null, null, 21, USER, "ALICE-COMMUNITY"]);
});

test("author feed hides another user's hidden posts but includes the viewer's own hidden posts", async () => {
    const hiddenRow = {
        ...postRow(UUID_A, "alice", "private to alice", "2026-12-02T12:00:00.000Z"),
        is_hidden: true
    };
    async function readAs(username) {
        let feedStatement;
        const harness = createHarness({
            async query(sql, values) {
                if (sql.includes("FROM community_posts post")) {
                    feedStatement = { sql, values };
                    return { rows: username === "alice" ? [hiddenRow] : [] };
                }
                if (sql.includes("FROM community_profiles profile")) return { rows: [] };
                throw new Error(`Unexpected SQL: ${sql}`);
            }
        });
        const response = await harness.call("GET", { username, query: { author: "alice" } });
        assert.equal(response.statusCode, 200);
        assert.match(feedStatement.sql, /post\.is_hidden = FALSE OR post\.username = \$4/);
        assert.match(feedStatement.sql, /post\.username = \([\s\S]*FROM community_profiles profile[\s\S]*LOWER\(profile\.community_username\) = LOWER\(\$5\)/);
        assert.equal(feedStatement.values[3], username, "visibility is tied to the authenticated viewer, not the requested author");
        assert.equal(feedStatement.values[4], "alice");
        return response.body.posts;
    }

    assert.deepEqual(await readAs("bob"), []);
    const ownHiddenPosts = await readAs("alice");
    assert.equal(ownHiddenPosts.length, 1);
    assert.equal(ownHiddenPosts[0].isHidden, true);
});

test("author feeds retain bounded limit and descending tuple-cursor pagination", async () => {
    const cursor = { createdAt: "2026-12-02T12:00:00.000Z", id: UUID_A };
    const nextRows = [
        { ...postRow(UUID_B, "bob", "page item", "2026-12-01T12:00:00.000Z"), is_hidden: false },
        { ...postRow("123e4567-e89b-42d3-a456-426614174002", "bob", "lookahead", "2026-11-30T12:00:00.000Z"), is_hidden: false }
    ];
    const statements = [];
    const harness = createHarness({
        async query(sql, values) {
            statements.push({ sql, values });
            if (sql.includes("FROM community_posts post")) return { rows: nextRows };
            if (sql.includes("FROM community_profiles profile")) return { rows: [] };
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    });

    const response = await harness.call("GET", {
        query: { author: "bob", limit: "1", cursor: encodeCursor({ created_at: cursor.createdAt, id: cursor.id }) }
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.posts.length, 1);
    assert.equal(response.body.posts[0].content, "page item");
    assert.equal(response.body.nextCursor, encodeCursor(nextRows[0]));
    assert.deepEqual(statements[0].values, [cursor.createdAt, cursor.id, 2, USER, "bob"]);
    assert.match(statements[0].sql, /ORDER BY post\.created_at DESC, post\.id DESC/);
    assert.match(statements[0].sql, /LIMIT \$3/);
});

test("author feed rejects invalid authors and page sizes before querying the database", async () => {
    let queryCount = 0;
    const harness = createHarness({ async query() { queryCount += 1; return { rows: [] }; } });
    const invalidAuthor = await harness.call("GET", { query: { author: "../alice" } });
    const oversizedAuthor = await harness.call("GET", { query: { author: "a".repeat(129) } });
    const nonStringAuthor = await harness.call("GET", { query: { author: ["alice"] } });
    const invalidLimit = await harness.call("GET", { query: { author: "alice", limit: "51" } });
    assert.equal(invalidAuthor.statusCode, 400);
    assert.equal(oversizedAuthor.statusCode, 400);
    assert.equal(nonStringAuthor.statusCode, 400);
    assert.equal(invalidLimit.statusCode, 400);
    assert.equal(queryCount, 0);
});

test("profile lookup returns the description and signs the profile image", async () => {
    const statements = [];
    const harness = createHarness({
        async query(sql, values) {
            statements.push({ sql, values });
            return { rows: [{ uid: "uid-7", username: USER, community_username: "alice-community", nickname: "Alice A", gender: "female", birth_date: "1995-06-17", description: "保持好奇，慢慢前进。", avatar_key: "avatars/alice.webp" }] };
        }
    });
    const response = await harness.call("GET", { profileUsername: "alice-community" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, {
        success: true,
        username: USER,
        handle: "alice-community",
        nickname: "Alice A",
        gender: "female",
        birthDate: "1995-06-17",
        isOwnProfile: true,
        description: "保持好奇，慢慢前进。",
        avatarPresent: true,
        avatarUrl: "https://avatar.test/uid-7/avatars/alice.webp?signed=1"
    });
    assert.equal(response.headers["Cache-Control"], "no-store");
    assert.match(statements[0].sql, /profile\.description/);
    assert.match(statements[0].sql, /profile\.gender/);
    assert.match(statements[0].sql, /to_char\(profile\.birth_date, 'YYYY-MM-DD'\) AS birth_date/);
    assert.match(statements[0].sql, /FROM community_profiles profile/);
    assert.doesNotMatch(statements[0].sql, /account_profiles/i);
    assert.match(statements[0].sql, /LOWER\(profile\.community_username\) = LOWER\(\$1\)/);
    assert.deepEqual(statements[0].values, ["alice-community"]);
});

test("profile lookup does not grant edit ownership when viewing someone else's profile", async () => {
    const harness = createHarness({
        async query() {
            return { rows: [{ uid: "uid-7", username: USER, community_username: "alice-community", nickname: "Alice A", description: "", avatar_key: null }] };
        }
    });
    const response = await harness.call("GET", { username: "bob", profileUsername: "alice-community" });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.isOwnProfile, false);
    assert.equal(response.body.avatarPresent, false);
});

test("profile avatar lookup rejects malformed usernames without querying the database", async () => {
    let queryCount = 0;
    const harness = createHarness({ async query() { queryCount += 1; return { rows: [] }; } });
    const response = await harness.call("GET", { profileUsername: "../alice" });
    assert.equal(response.statusCode, 400);
    assert.equal(queryCount, 0);
});

test("deleting a post validates its id before querying the database", async () => {
    let queryCount = 0;
    const harness = createHarness({ async query() { queryCount += 1; return { rowCount: 0, rows: [] }; } });
    const response = await harness.call("DELETE", { postId: "not-a-uuid" });
    assert.equal(response.statusCode, 400);
    assert.equal(queryCount, 0);
});

test("a registered account can delete its own post", async () => {
    const statements = [];
    const harness = createHarness({
        async query(sql, values) {
            statements.push({ sql, values });
            return { rowCount: 1, rows: [{ id: UUID_A }] };
        }
    });
    const response = await harness.call("DELETE", { postId: UUID_A, username: USER });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { success: true, id: UUID_A });
    assert.match(statements[0].sql, /DELETE FROM community_posts[\s\S]*WHERE id = \$1 AND username = \$2/);
    assert.deepEqual(statements[0].values, [UUID_A, USER]);
});

test("an account cannot delete another user's post", async () => {
    let statement;
    const harness = createHarness({
        async query(sql, values) {
            statement = { sql, values };
            return { rowCount: 0, rows: [] };
        }
    });
    const response = await harness.call("DELETE", { postId: UUID_A, username: "bob" });
    assert.equal(response.statusCode, 404);
    assert.deepEqual(statement.values, [UUID_A, "bob"]);
    assert.match(statement.sql, /WHERE id = \$1 AND username = \$2/);
});

test("a post visibility change validates its id and boolean before querying the database", async () => {
    let queryCount = 0;
    const harness = createHarness({ async query() { queryCount += 1; return { rowCount: 0, rows: [] }; } });
    const invalidId = await harness.call("PATCH", { postId: "not-a-uuid", body: { isHidden: true } });
    const invalidState = await harness.call("PATCH", { postId: UUID_A, body: { isHidden: "true" } });
    assert.equal(invalidId.statusCode, 400);
    assert.equal(invalidState.statusCode, 400);
    assert.equal(queryCount, 0);
});

test("a registered account can hide and unhide its own post", async () => {
    const statements = [];
    const harness = createHarness({
        async query(sql, values) {
            statements.push({ sql, values });
            return { rowCount: 1, rows: [{ id: UUID_A, is_hidden: values[2] }] };
        }
    });
    const hidden = await harness.call("PATCH", { postId: UUID_A, username: USER, body: { isHidden: true } });
    const visible = await harness.call("PATCH", { postId: UUID_A, username: USER, body: { isHidden: false } });
    assert.equal(hidden.statusCode, 200);
    assert.deepEqual(hidden.body, { success: true, id: UUID_A, isHidden: true });
    assert.equal(visible.body.isHidden, false);
    assert.match(statements[0].sql, /UPDATE community_posts[\s\S]*SET is_hidden = \$3[\s\S]*WHERE id = \$1 AND username = \$2/);
    assert.deepEqual(statements[0].values, [UUID_A, USER, true]);
    assert.deepEqual(statements[1].values, [UUID_A, USER, false]);
});

test("an account cannot change another user's post visibility", async () => {
    let statement;
    const harness = createHarness({
        async query(sql, values) { statement = { sql, values }; return { rowCount: 0, rows: [] }; }
    });
    const response = await harness.call("PATCH", { postId: UUID_A, username: "bob", body: { isHidden: true } });
    assert.equal(response.statusCode, 404);
    assert.deepEqual(statement.values, [UUID_A, "bob", true]);
    assert.match(statement.sql, /WHERE id = \$1 AND username = \$2/);
});

test("publishing stores normalized text for the authenticated Community account", async () => {
    const statements = [];
    const pool = {
        async query(sql, values) {
            statements.push({ sql, values });
            if (sql.includes("COUNT(*)")) return { rows: [{ post_count: 0 }] };
            if (sql.includes("INSERT INTO community_posts")) {
                return { rowCount: 1, rows: [postRow(UUID_A, USER, values[1], "2026-12-02T12:00:00.000Z")] };
            }
            if (sql.includes("FROM community_profiles profile")) {
                return { rowCount: 1, rows: [{ uid: 1, community_username: "alice-community", nickname: "Alice A", avatar_key: "avatars/1/a.webp" }] };
            }
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    };
    let guarded = false;
    const harness = createHarness(pool, { guard(_req, _res, next) { guarded = true; next(); } });
    const response = await harness.call("POST", { body: { content: "  Hello\r\nworld  " } });
    assert.equal(guarded, true);
    assert.equal(response.statusCode, 201);
    assert.equal(response.body.success, true);
    assert.deepEqual(statements[1].values, [USER, "Hello\nworld"]);
    assert.equal(response.body.post.author, "Alice A");
    assert.equal(response.body.post.handle, "alice-community");
    assert.equal(response.body.post.content, "Hello\nworld");
    assert.equal(response.body.post.avatarUrl, "https://avatar.test/1/avatars/1/a.webp?signed=1");
});

test("publishing rejects empty and oversized content and enforces the account rate limit", async () => {
    let insertCount = 0;
    const pool = {
        async query(sql) {
            if (sql.includes("COUNT(*)")) return { rows: [{ post_count: 5 }] };
            if (sql.includes("INSERT INTO community_posts")) { insertCount += 1; return { rows: [] }; }
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    };
    const harness = createHarness(pool);
    const empty = await harness.call("POST", { body: { content: " \n " } });
    const long = await harness.call("POST", { body: { content: "x".repeat(COMMUNITY_POST_MAX_LENGTH + 1) } });
    assert.equal(empty.statusCode, 400);
    assert.equal(long.statusCode, 400);
    assert.equal(insertCount, 0);
    const limited = await harness.call("POST", { body: { content: "rate-limited" } });
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.headers["Retry-After"], "600");
    assert.equal(insertCount, 0);
});

test("post routes are mounted behind the registered Community session guard", () => {
    const guard = () => {};
    const routes = new Map();
    const app = {
        get(path, ...handlers) { routes.set(`GET ${path}`, handlers); },
        post(path, ...handlers) { routes.set(`POST ${path}`, handlers); },
        patch(path, ...handlers) { routes.set(`PATCH ${path}`, handlers); },
        delete(path, ...handlers) { routes.set(`DELETE ${path}`, handlers); }
    };
    registerCommunityPostRoutes(app, { pool: {}, ensureDatabaseInitialized: async () => {}, requireRegisteredCommunitySession: guard });
    assert.equal(routes.get(`GET ${COMMUNITY_POSTS_PATH}/profile/:username`)[0], guard);
    assert.equal(routes.get(`GET ${COMMUNITY_POSTS_PATH}`)[0], guard);
    assert.equal(routes.get(`POST ${COMMUNITY_POSTS_PATH}`)[0], guard);
    assert.equal(routes.get(`PATCH ${COMMUNITY_POSTS_PATH}/:postId`)[0], guard);
    assert.equal(routes.get(`DELETE ${COMMUNITY_POSTS_PATH}/:postId`)[0], guard);
});
