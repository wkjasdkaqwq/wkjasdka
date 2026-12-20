const test = require("node:test");
const assert = require("node:assert/strict");
const {
    COMMENT_MAX_LENGTH,
    COMMENT_RATE_LIMIT,
    COMMUNITY_POSTS_PATH,
    normalizeComment,
    parsePostId,
    registerCommunityPostInteractionRoutes
} = require("./community-post-interactions");

const USER = "alice";
const OTHER_USER = "bob";
const UUID_A = "123e4567-e89b-42d3-a456-426614174000";

function createHarness(pool, options = {}) {
    const routes = new Map();
    const guard = options.guard || ((_req, _res, next) => next());
    const app = {
        get(path, ...handlers) { routes.set(`GET ${path}`, handlers); },
        post(path, ...handlers) { routes.set(`POST ${path}`, handlers); },
        put(path, ...handlers) { routes.set(`PUT ${path}`, handlers); }
    };
    registerCommunityPostInteractionRoutes(app, {
        pool,
        ensureDatabaseInitialized: options.ensureDatabaseInitialized || (async () => {}),
        requireRegisteredCommunitySession: guard,
        getAvatarReadUrl: options.getAvatarReadUrl
    });

    async function call(method, suffix, { body = {}, username = USER, postId = UUID_A } = {}) {
        const routePath = `${COMMUNITY_POSTS_PATH}${suffix}`;
        const response = {
            statusCode: 200,
            headers: {},
            body: undefined,
            set(name, value) { this.headers[name] = value; return this; },
            status(code) { this.statusCode = code; return this; },
            json(value) { this.body = value; return this; }
        };
        const request = { method, path: routePath, params: { postId }, query: {}, body, communitySession: { username } };
        const handlers = routes.get(`${method} ${routePath}`);
        assert.ok(handlers, `Missing ${method} ${routePath}`);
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

function statsRow(overrides = {}) {
    return {
        like_count: "3",
        dislike_count: "1",
        comment_count: "4",
        bookmark_count: "6",
        view_count: "9",
        viewer_reaction: "like",
        is_saved: true,
        ...overrides
    };
}

test("comment content is normalized and limited by Unicode characters", () => {
    assert.equal(normalizeComment("  hello\r\ncommunity  "), "hello\ncommunity");
    assert.equal(normalizeComment(" \n\t "), null);
    assert.equal(normalizeComment("界".repeat(COMMENT_MAX_LENGTH)).length, COMMENT_MAX_LENGTH);
    assert.equal(normalizeComment("x".repeat(COMMENT_MAX_LENGTH + 1)), null);
    assert.equal(normalizeComment(12), null);
    assert.equal(COMMENT_RATE_LIMIT, 20);
    assert.equal(parsePostId(UUID_A), UUID_A);
    assert.equal(parsePostId("not-a-uuid"), null);
});

test("all interaction endpoints are mounted behind the registered Community session guard", () => {
    const guard = () => {};
    const app = {
        get(path, ...handlers) { this.routes.set(`GET ${path}`, handlers); },
        post(path, ...handlers) { this.routes.set(`POST ${path}`, handlers); },
        put(path, ...handlers) { this.routes.set(`PUT ${path}`, handlers); },
        routes: new Map()
    };
    registerCommunityPostInteractionRoutes(app, {
        pool: {}, ensureDatabaseInitialized: async () => {}, requireRegisteredCommunitySession: guard
    });
    for (const [method, suffix] of [
        ["GET", "/:postId"], ["PUT", "/:postId/reaction"], ["PUT", "/:postId/bookmark"],
        ["POST", "/:postId/views"], ["GET", "/:postId/comments"], ["POST", "/:postId/comments"]
    ]) assert.equal(app.routes.get(`${method} ${COMMUNITY_POSTS_PATH}${suffix}`)[0], guard);
});

test("reaction validation rejects bad ids and values before querying the database", async () => {
    let queryCount = 0;
    const harness = createHarness({ async query() { queryCount += 1; return { rows: [] }; } });
    const invalidId = await harness.call("PUT", "/:postId/reaction", { postId: "bad-id", body: { reaction: "like" } });
    const invalidReaction = await harness.call("PUT", "/:postId/reaction", { body: { reaction: "heart" } });
    const missingReaction = await harness.call("PUT", "/:postId/reaction", { body: {} });
    assert.equal(invalidId.statusCode, 400);
    assert.equal(invalidReaction.statusCode, 400);
    assert.equal(missingReaction.statusCode, 400);
    assert.equal(queryCount, 0);
});

test("reactions use the authenticated username and a single unique per-post upsert", async () => {
    const statements = [];
    const harness = createHarness({
        async query(sql, values) {
            statements.push({ sql, values });
            if (sql.includes("FROM community_posts") && sql.includes("is_hidden")) return { rows: [{ id: UUID_A, username: OTHER_USER, is_hidden: false }] };
            if (sql.includes("SELECT") && sql.includes("community_post_reactions") && sql.includes("like_count")) return { rows: [statsRow({ viewer_reaction: "dislike", like_count: "4" })] };
            return { rowCount: 1, rows: [] };
        }
    });
    const response = await harness.call("PUT", "/:postId/reaction", { username: USER, body: { reaction: "dislike" } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.viewerReaction, "dislike");
    assert.equal(response.body.likeCount, 4);
    assert.equal(response.body.dislikeCount, 1);
    const write = statements.find(item => item.sql.includes("INSERT INTO community_post_reactions"));
    assert.ok(write);
    assert.match(write.sql, /ON CONFLICT \(post_id, username\) DO UPDATE SET reaction = EXCLUDED\.reaction/);
    assert.deepEqual(write.values, [UUID_A, USER, "dislike"]);
    assert.equal(statements[0].values[1], USER);
});

test("post authors cannot add a dislike reaction to their own post", async () => {
    const statements = [];
    const harness = createHarness({
        async query(sql, values) {
            statements.push({ sql, values });
            if (sql.includes("FROM community_posts") && sql.includes("is_hidden")) {
                return { rows: [{ id: UUID_A, username: USER, is_hidden: false }] };
            }
            if (sql.includes("like_count")) return { rows: [statsRow({ viewer_reaction: null })] };
            return { rowCount: 1, rows: [] };
        }
    });
    const rejected = await harness.call("PUT", "/:postId/reaction", { username: USER, body: { reaction: "dislike" } });
    assert.equal(rejected.statusCode, 403);
    assert.equal(statements.some(item => item.sql.includes("INSERT INTO community_post_reactions")), false);

    statements.length = 0;
    const liked = await harness.call("PUT", "/:postId/reaction", { username: USER, body: { reaction: "like" } });
    assert.equal(liked.statusCode, 200, "authors may still like their own posts");
    assert.deepEqual(statements.find(item => item.sql.includes("INSERT INTO community_post_reactions")).values, [UUID_A, USER, "like"]);

    statements.length = 0;
    const cleared = await harness.call("PUT", "/:postId/reaction", { username: USER, body: { reaction: null } });
    assert.equal(cleared.statusCode, 200, "an existing reaction can still be cleared");
    assert.deepEqual(statements.find(item => item.sql.includes("DELETE FROM community_post_reactions")).values, [UUID_A, USER]);
});

test("clearing a reaction deletes only the signed-in user's reaction", async () => {
    const statements = [];
    const harness = createHarness({
        async query(sql, values) {
            statements.push({ sql, values });
            if (sql.includes("FROM community_posts")) return { rows: [{ id: UUID_A, username: OTHER_USER }] };
            if (sql.includes("like_count")) return { rows: [statsRow({ viewer_reaction: null })] };
            return { rowCount: 1, rows: [] };
        }
    });
    const response = await harness.call("PUT", "/:postId/reaction", { body: { reaction: null } });
    assert.equal(response.statusCode, 200);
    const remove = statements.find(item => item.sql.includes("DELETE FROM community_post_reactions"));
    assert.deepEqual(remove.values, [UUID_A, USER]);
});

test("hidden posts cannot be interacted with by other users", async () => {
    let writeCount = 0;
    const harness = createHarness({
        async query(sql) {
            if (sql.includes("FROM community_posts")) return { rows: [] };
            writeCount += 1;
            return { rows: [] };
        }
    });
    const response = await harness.call("PUT", "/:postId/bookmark", { body: { saved: true } });
    assert.equal(response.statusCode, 404);
    assert.equal(writeCount, 0);
});

test("single-post detail returns the Community handle and profile data without reading SpecialGo profiles", async () => {
    let statement;
    const harness = createHarness({
        async query(sql, values) {
            statement = { sql, values };
            if (sql.includes("FROM community_posts post")) {
                return { rows: [{ id: UUID_A, username: OTHER_USER, community_username: "bob-community", content: "Hello", created_at: "2026-12-16T10:00:00.000Z", is_hidden: false, uid: 22, nickname: "Bob C", avatar_key: null,
                    like_count: "0", dislike_count: "0", comment_count: "0", bookmark_count: "0", view_count: "0", viewer_reaction: null, is_saved: false,
                    friend_request_status: "incoming_pending" }] };
            }
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    });
    const response = await harness.call("GET", "/:postId");
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.post.username, OTHER_USER);
    assert.equal(response.body.post.handle, "bob-community");
    assert.equal(response.body.post.author, "Bob C");
    assert.equal(response.body.post.friendRequestStatus, "incoming_pending");
    assert.match(statement.sql, /LEFT JOIN community_profiles profile/);
    assert.match(statement.sql, /LEAST\(\$2::text COLLATE "C", post\.username COLLATE "C"\)/);
    assert.doesNotMatch(statement.sql, /account_profiles/i);
    assert.deepEqual(statement.values, [UUID_A, USER]);
});

test("bookmarks are stored with a per-account unique key and return the saved state", async () => {
    const statements = [];
    const harness = createHarness({
        async query(sql, values) {
            statements.push({ sql, values });
            if (sql.includes("FROM community_posts")) return { rows: [{ id: UUID_A, username: OTHER_USER }] };
            if (sql.includes("like_count")) return { rows: [statsRow({ is_saved: true })] };
            return { rowCount: 1, rows: [] };
        }
    });
    const response = await harness.call("PUT", "/:postId/bookmark", { body: { saved: true } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.isSaved, true);
    assert.equal(response.body.bookmarkCount, 6);
    const write = statements.find(item => item.sql.includes("INSERT INTO community_post_bookmarks"));
    assert.match(write.sql, /ON CONFLICT \(post_id, username\) DO NOTHING/);
    assert.deepEqual(write.values, [UUID_A, USER]);
});

test("views are deduplicated by account and never count the post author's own view", async () => {
    const statements = [];
    const harness = createHarness({
        async query(sql, values) {
            statements.push({ sql, values });
            if (sql.includes("FROM community_posts")) return { rows: [{ id: UUID_A, username: OTHER_USER }] };
            if (sql.includes("like_count")) return { rows: [statsRow({ view_count: "10" })] };
            return { rowCount: 0, rows: [] };
        }
    });
    const viewerResponse = await harness.call("POST", "/:postId/views");
    assert.equal(viewerResponse.body.viewCount, 10);
    const insert = statements.find(item => item.sql.includes("INSERT INTO community_post_views"));
    assert.match(insert.sql, /ON CONFLICT \(post_id, username\) DO NOTHING/);
    assert.deepEqual(insert.values, [UUID_A, USER]);

    statements.length = 0;
    await harness.call("POST", "/:postId/views", { username: OTHER_USER });
    assert.equal(statements.some(item => item.sql.includes("INSERT INTO community_post_views")), false);
});

test("comment posting stores normalized text under the authenticated account", async () => {
    const statements = [];
    const harness = createHarness({
        async query(sql, values) {
            statements.push({ sql, values });
            if (sql.includes("FROM community_posts")) return { rows: [{ id: UUID_A, username: OTHER_USER }] };
            if (sql.includes("COUNT(*)::int AS comment_count")) return { rows: [{ comment_count: 0 }] };
            if (sql.includes("INSERT INTO community_post_comments")) return { rowCount: 1, rows: [{ id: "comment-1", post_id: UUID_A, username: USER, content: values[2], created_at: "2026-12-16T10:00:00.000Z" }] };
            if (sql.includes("FROM community_profiles profile")) return { rows: [{ uid: null, community_username: "alice-community", nickname: "Alice", avatar_key: null }] };
            if (sql.includes("like_count")) return { rows: [statsRow({ comment_count: "5" })] };
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    });
    const response = await harness.call("POST", "/:postId/comments", { body: { content: "  Hello\r\nworld  " } });
    assert.equal(response.statusCode, 201);
    assert.equal(response.body.comment.content, "Hello\nworld");
    assert.equal(response.body.comment.author, "Alice");
    assert.equal(response.body.comment.username, USER);
    assert.equal(response.body.comment.handle, "alice-community");
    assert.equal(response.body.commentCount, 5);
    const insert = statements.find(item => item.sql.includes("INSERT INTO community_post_comments"));
    assert.deepEqual(insert.values, [UUID_A, USER, "Hello\nworld"]);
});

test("invalid and oversized comments are rejected before database work", async () => {
    let queryCount = 0;
    const harness = createHarness({ async query() { queryCount += 1; return { rows: [] }; } });
    const invalidId = await harness.call("POST", "/:postId/comments", { postId: "invalid", body: { content: "valid" } });
    const empty = await harness.call("POST", "/:postId/comments", { body: { content: "  " } });
    const oversized = await harness.call("POST", "/:postId/comments", { body: { content: "x".repeat(COMMENT_MAX_LENGTH + 1) } });
    assert.equal(invalidId.statusCode, 400);
    assert.equal(empty.statusCode, 400);
    assert.equal(oversized.statusCode, 400);
    assert.equal(queryCount, 0);
});

test("comment listing is restricted to visible posts and returns no-store latest comments", async () => {
    const statements = [];
    const harness = createHarness({
        async query(sql, values) {
            statements.push({ sql, values });
            if (sql.includes("FROM community_posts")) return { rows: [{ id: UUID_A, username: OTHER_USER }] };
            if (sql.includes("FROM community_post_comments comment")) return { rows: [
                { id: "comment-1", username: OTHER_USER, community_username: "bob-community", nickname: "Bob", content: "Hi", created_at: "2026-12-16T09:00:00.000Z", uid: null, avatar_key: null }
            ] };
            if (sql.includes("like_count")) return { rows: [statsRow({ comment_count: "1" })] };
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    });
    const response = await harness.call("GET", "/:postId/comments");
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["Cache-Control"], "no-store");
    assert.equal(response.body.comments[0].author, "Bob");
    assert.equal(response.body.comments[0].username, OTHER_USER);
    assert.equal(response.body.comments[0].handle, "bob-community");
    assert.equal(response.body.comments[0].content, "Hi");
    assert.equal(response.body.hasMore, false);
    assert.ok(statements.some(item => item.sql.includes("ORDER BY comment.created_at DESC")));
    const commentSelect = statements.find(item => item.sql.includes("FROM community_post_comments comment"));
    assert.match(commentSelect.sql, /LEFT JOIN community_profiles profile/);
    assert.doesNotMatch(commentSelect.sql, /account_profiles/i);
    assert.ok(statements.every(item => !item.values || !item.values.includes("mallory")));
});
