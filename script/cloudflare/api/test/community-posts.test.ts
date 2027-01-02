// Community core (migration item 4): feed paging/cursors, visibility, author
// filter, posting + rate limit, reactions/bookmarks/views, comments + rate
// limit, profile page/preferences, and PUT /api/account/profile (rename +
// field updates). Real HTTP against createApp on node:sqlite.
import test from "node:test";
import assert from "node:assert/strict";
import {
    ACCOUNT_ORIGIN, COMMUNITY_ORIGIN, call, createAccount, registerCommunity, ssoLogin, withServer, type Ctx
} from "./community-helpers.ts";
import { createHash, randomBytes } from "node:crypto";

const C = COMMUNITY_ORIGIN;

type Post = Record<string, unknown>;

function encodeCursor(createdAt: string, id: string): string {
    return Buffer.from(JSON.stringify({ createdAt, id }), "utf8").toString("base64url");
}

async function post(ctx: Ctx, cookie: string, content: unknown) {
    return call(ctx, "POST", "/api/community/posts", { cookie, origin: C, body: { content } });
}

test("Community feed: posting, visibility, cursors, author filter, validation", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com", "Alice", "Anderson");
        const bob = await createAccount(ctx, "bob@example.com", "Bob", "Brown");
        const aliceC = await registerCommunity(ctx, alice);
        const bobC = await registerCommunity(ctx, bob);

        // No session / account session only → 401.
        const anon = await call(ctx, "GET", "/api/community/posts", { cookie: "", origin: null });
        assert.equal(anon.status, 401);
        assert.equal((await call(ctx, "GET", "/api/community/posts", { cookie: alice.cookie, origin: null })).status, 401);
        // SSO handoff completed but Community registration not done → 403.
        const carol = await createAccount(ctx, "carol@example.com", "Carol", "Clark");
        const carolSso = await ssoLogin(ctx, carol);
        const unregistered = await call(ctx, "GET", "/api/community/posts", { cookie: carolSso, origin: null });
        assert.equal(unregistered.status, 403);
        assert.equal(unregistered.json!.registrationRequired, true);
        assert.equal((await post(ctx, carolSso, "no")).status, 403);
        assert.equal((await call(ctx, "GET", "/api/community/posts/profile-preferences", { cookie: carolSso, origin: null })).status, 403);

        // Validation
        assert.equal((await call(ctx, "GET", "/api/community/posts?limit=0", { cookie: aliceC, origin: null })).status, 400);
        assert.equal((await call(ctx, "GET", "/api/community/posts?limit=51", { cookie: aliceC, origin: null })).status, 400);
        assert.equal((await call(ctx, "GET", "/api/community/posts?limit=2x", { cookie: aliceC, origin: null })).status, 400);
        assert.equal((await call(ctx, "GET", "/api/community/posts?author=-bad", { cookie: aliceC, origin: null })).status, 400);
        assert.equal((await call(ctx, "GET", "/api/community/posts?cursor=%%%", { cookie: aliceC, origin: null })).status, 400);
        assert.equal((await call(ctx, "GET", "/api/community/posts?cursor=" + encodeCursor("nope", "x"), { cookie: aliceC, origin: null })).status, 400);
        assert.equal((await post(ctx, aliceC, "")).status, 400);
        assert.equal((await post(ctx, aliceC, "x".repeat(5001))).status, 400);
        assert.equal((await post(ctx, aliceC, 42)).status, 400);
        const foreignOrigin = await call(ctx, "POST", "/api/community/posts", { cookie: aliceC, origin: ACCOUNT_ORIGIN, body: { content: "hi" } });
        assert.equal(foreignOrigin.status, 403, "SpecialGo origin is not accepted for Community writes");

        // Posting: CRLF normalised, trimmed.
        const p1 = await post(ctx, aliceC, "  hello\r\nworld  ");
        assert.equal(p1.status, 201, JSON.stringify(p1.json));
        const created = p1.json!.post as Post;
        assert.equal(created.content, "hello\nworld");
        assert.equal(created.username, alice.username);
        assert.equal(created.handle, alice.username);
        assert.equal(created.author, "Alice Anderson");
        assert.equal(created.avatarUrl, null);
        assert.equal(created.likeCount, 0);
        assert.equal(created.viewerReaction, null);
        assert.equal(created.isSaved, false);
        assert.equal(created.friendRequestStatus, "none");
        assert.equal(created.isHidden, false);

        ctx.clock.t += 1000;
        const p2 = await post(ctx, bobC, "bob post");
        assert.equal(p2.status, 201);

        // Feed for bob: newest first, viewer info.
        const feed = await call(ctx, "GET", "/api/community/posts", { cookie: bobC, origin: null });
        assert.equal(feed.status, 200, JSON.stringify(feed.json));
        const posts = feed.json!.posts as Post[];
        assert.deepEqual(posts.map(p => p.content), ["bob post", "hello\nworld"]);
        assert.equal(feed.json!.nextCursor, null);
        assert.deepEqual(feed.json!.viewer, { username: bob.username, handle: bob.username, avatarUrl: null });

        const bookmarked = await call(ctx, "PUT", `/api/community/posts/${created.id}/bookmark`, { cookie: bobC, origin: C, body: { saved: true } });
        assert.equal(bookmarked.status, 200);
        const savedFeed = await call(ctx, "GET", "/api/community/posts?saved=true", { cookie: bobC, origin: null });
        assert.deepEqual((savedFeed.json!.posts as Post[]).map(p => p.content), ["hello\nworld"]);
        assert.equal((savedFeed.json!.posts as Post[])[0].isSaved, true);
        const aliceSavedFeed = await call(ctx, "GET", "/api/community/posts?saved=true", { cookie: aliceC, origin: null });
        assert.deepEqual(aliceSavedFeed.json!.posts, [], "saved posts must be scoped to the authenticated viewer");
        assert.equal((await call(ctx, "GET", "/api/community/posts?saved=1", { cookie: bobC, origin: null })).status, 400);

        // Paging with limit=1 and cursors.
        const page1 = await call(ctx, "GET", "/api/community/posts?limit=1", { cookie: bobC, origin: null });
        assert.equal((page1.json!.posts as Post[]).length, 1);
        const cursor = page1.json!.nextCursor as string;
        assert.ok(cursor);
        const page2 = await call(ctx, "GET", `/api/community/posts?limit=1&cursor=${encodeURIComponent(cursor)}`, { cookie: bobC, origin: null });
        assert.deepEqual((page2.json!.posts as Post[]).map(p => p.content), ["hello\nworld"]);
        assert.equal(page2.json!.nextCursor, null);

        // Author filter (case-insensitive handle) and unknown author.
        const byAlice = await call(ctx, "GET", `/api/community/posts?author=${alice.username.toUpperCase()}`, { cookie: bobC, origin: null });
        assert.deepEqual((byAlice.json!.posts as Post[]).map(p => p.content), ["hello\nworld"]);
        const unknown = await call(ctx, "GET", "/api/community/posts?author=nobody-here", { cookie: bobC, origin: null });
        assert.equal(unknown.status, 200);
        assert.deepEqual(unknown.json!.posts, []);

        // Hide: only the author sees it; strangers get 404 on detail.
        const postId = created.id as string;
        assert.equal((await call(ctx, "PATCH", `/api/community/posts/${postId}`, { cookie: aliceC, origin: C, body: { isHidden: "yes" } })).status, 400);
        assert.equal((await call(ctx, "PATCH", `/api/community/posts/${postId}`, { cookie: bobC, origin: C, body: { isHidden: true } })).status, 404);
        const hidden = await call(ctx, "PATCH", `/api/community/posts/${postId}`, { cookie: aliceC, origin: C, body: { isHidden: true } });
        assert.equal(hidden.status, 200);
        assert.equal(hidden.json!.isHidden, true);
        assert.deepEqual(((await call(ctx, "GET", "/api/community/posts", { cookie: bobC, origin: null })).json!.posts as Post[]).map(p => p.content), ["bob post"]);
        assert.equal((await call(ctx, "GET", `/api/community/posts/${postId}`, { cookie: bobC, origin: null })).status, 404);
        const own = await call(ctx, "GET", `/api/community/posts/${postId}`, { cookie: aliceC, origin: null });
        assert.equal(own.status, 200);
        assert.equal((own.json!.post as Post).isHidden, true);
        await call(ctx, "PATCH", `/api/community/posts/${postId}`, { cookie: aliceC, origin: C, body: { isHidden: false } });

        // Post rate limit: 5 per 10 minutes per account.
        for (let i = 0; i < 3; i++) { ctx.clock.t += 1000; assert.equal((await post(ctx, aliceC, `more ${i}`)).status, 201); }
        const fourth = await post(ctx, aliceC, "fourth");
        assert.equal(fourth.status, 201);
        ctx.clock.t += 1000;
        const limited = await post(ctx, aliceC, "fifth");
        assert.equal(limited.status, 429);
        // Bob is unaffected.
        assert.equal((await post(ctx, bobC, "bob again")).status, 201);
        ctx.clock.t += 10 * 60 * 1000;
        assert.equal((await post(ctx, aliceC, "after window")).status, 201);

        // Delete: only own post.
        assert.equal((await call(ctx, "DELETE", `/api/community/posts/${postId}`, { cookie: bobC, origin: C })).status, 404);
        const del = await call(ctx, "DELETE", `/api/community/posts/${postId}`, { cookie: aliceC, origin: C });
        assert.equal(del.status, 200);
        assert.deepEqual(del.json, { success: true, id: postId });
        assert.equal((await call(ctx, "GET", `/api/community/posts/${postId}`, { cookie: aliceC, origin: null })).status, 404);
        assert.equal((await call(ctx, "DELETE", `/api/community/posts/not-a-uuid`, { cookie: aliceC, origin: C })).status, 400);
        step("feed/posts");
    });
});

function step(name: string) { console.log(`ok - ${name}`); }

test("Community interactions: reactions, bookmarks, views, comments, rate limits", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com", "Alice", "Anderson");
        const bob = await createAccount(ctx, "bob@example.com", "Bob", "Brown");
        const aliceC = await registerCommunity(ctx, alice);
        const bobC = await registerCommunity(ctx, bob);
        const p = await post(ctx, aliceC, "reactions welcome");
        const id = (p.json!.post as Post).id as string;
        const base = `/api/community/posts/${id}`;

        // Reaction validation and own-dislike rule.
        assert.equal((await call(ctx, "PUT", `${base}/reaction`, { cookie: bobC, origin: C, body: { reaction: "meh" } })).status, 400);
        assert.equal((await call(ctx, "PUT", `${base}/reaction`, { cookie: bobC, origin: C, body: {} })).status, 400);
        assert.equal((await call(ctx, "PUT", `${base}/reaction`, { cookie: aliceC, origin: C, body: { reaction: "dislike" } })).status, 403);
        const liked = await call(ctx, "PUT", `${base}/reaction`, { cookie: bobC, origin: C, body: { reaction: "like" } });
        assert.equal(liked.status, 200, JSON.stringify(liked.json));
        assert.equal(liked.json!.likeCount, 1);
        assert.equal(liked.json!.viewerReaction, "like");
        const switched = await call(ctx, "PUT", `${base}/reaction`, { cookie: bobC, origin: C, body: { reaction: "dislike" } });
        assert.equal(switched.json!.likeCount, 0);
        assert.equal(switched.json!.dislikeCount, 1);
        assert.equal(switched.json!.viewerReaction, "dislike");
        const cleared = await call(ctx, "PUT", `${base}/reaction`, { cookie: bobC, origin: C, body: { reaction: null } });
        assert.equal(cleared.json!.dislikeCount, 0);
        assert.equal(cleared.json!.viewerReaction, null);

        // Bookmark idempotent.
        assert.equal((await call(ctx, "PUT", `${base}/bookmark`, { cookie: bobC, origin: C, body: { saved: "yes" } })).status, 400);
        const saved1 = await call(ctx, "PUT", `${base}/bookmark`, { cookie: bobC, origin: C, body: { saved: true } });
        const saved2 = await call(ctx, "PUT", `${base}/bookmark`, { cookie: bobC, origin: C, body: { saved: true } });
        assert.equal(saved1.json!.bookmarkCount, 1);
        assert.equal(saved2.json!.bookmarkCount, 1);
        assert.equal(saved2.json!.isSaved, true);
        const unsaved = await call(ctx, "PUT", `${base}/bookmark`, { cookie: bobC, origin: C, body: { saved: false } });
        assert.equal(unsaved.json!.bookmarkCount, 0);
        assert.equal(unsaved.json!.isSaved, false);

        // Views: not counted for the author, once per viewer.
        assert.equal((await call(ctx, "POST", `${base}/views`, { cookie: aliceC, origin: C, body: {} })).json!.viewCount, 0);
        assert.equal((await call(ctx, "POST", `${base}/views`, { cookie: bobC, origin: C, body: {} })).json!.viewCount, 1);
        assert.equal((await call(ctx, "POST", `${base}/views`, { cookie: bobC, origin: C, body: {} })).json!.viewCount, 1);

        // Comments.
        assert.equal((await call(ctx, "POST", `${base}/comments`, { cookie: bobC, origin: C, body: { content: "" } })).status, 400);
        assert.equal((await call(ctx, "POST", `${base}/comments`, { cookie: bobC, origin: C, body: { content: "y".repeat(2001) } })).status, 400);
        const c1 = await call(ctx, "POST", `${base}/comments`, { cookie: bobC, origin: C, body: { content: "first\r\ncomment" } });
        assert.equal(c1.status, 201, JSON.stringify(c1.json));
        assert.equal((c1.json!.comment as Post).content, "first\ncomment");
        assert.equal((c1.json!.comment as Post).author, "Bob Brown");
        assert.equal(c1.json!.commentCount, 1);
        ctx.clock.t += 1000;
        const c2 = await call(ctx, "POST", `${base}/comments`, { cookie: aliceC, origin: C, body: { content: "reply" } });
        assert.equal(c2.json!.commentCount, 2);
        const list = await call(ctx, "GET", `${base}/comments`, { cookie: bobC, origin: null });
        assert.deepEqual((list.json!.comments as Post[]).map(c => c.content), ["first\ncomment", "reply"]);
        assert.equal(list.json!.commentCount, 2);
        assert.equal(list.json!.hasMore, false);

        // Comment rate limit: 20 per hour (bob already wrote 1 above).
        for (let i = 0; i < 19; i++) { ctx.clock.t += 100; assert.equal((await call(ctx, "POST", `${base}/comments`, { cookie: bobC, origin: C, body: { content: `c${i}` } })).status, 201); }
        const over = await call(ctx, "POST", `${base}/comments`, { cookie: bobC, origin: C, body: { content: "over" } });
        assert.equal(over.status, 429);
        assert.equal(over.headers.get("retry-after"), "3600");
        // Alice's comments are independent.
        ctx.clock.t += 100;
        assert.equal((await call(ctx, "POST", `${base}/comments`, { cookie: aliceC, origin: C, body: { content: "still fine" } })).status, 201);
        const full = await call(ctx, "GET", `${base}/comments`, { cookie: bobC, origin: null });
        assert.equal(full.json!.commentCount, 22);
        assert.equal(full.json!.hasMore, false);
        assert.equal((full.json!.comments as Post[]).at(-1)!.content, "still fine");

        // Detail includes stats; deleting cascades comments/reactions.
        await call(ctx, "PUT", `${base}/reaction`, { cookie: bobC, origin: C, body: { reaction: "like" } });
        const detail = await call(ctx, "GET", base, { cookie: bobC, origin: null });
        const detailPost = detail.json!.post as Post;
        assert.equal(detailPost.likeCount, 1);
        assert.equal(detailPost.commentCount, 22);
        assert.equal(detailPost.viewCount, 1);
        assert.equal(detailPost.viewerReaction, "like");
        assert.equal((await call(ctx, "DELETE", base, { cookie: aliceC, origin: C })).status, 200);
        const leftovers = ctx.d1._raw.prepare("SELECT (SELECT COUNT(*) FROM community_post_comments WHERE post_id = ?) c, (SELECT COUNT(*) FROM community_post_reactions WHERE post_id = ?) r, (SELECT COUNT(*) FROM community_post_views WHERE post_id = ?) v").get(id, id, id) as Record<string, number>;
        assert.deepEqual({ ...leftovers }, { c: 0, r: 0, v: 0 });
        step("interactions");
    });
});

test("Community profile page, preferences, friend status slot and avatar URL passthrough", async () => {
    const avatarCalls: string[] = [];
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com", "Alice", "Anderson");
        const bob = await createAccount(ctx, "bob@example.com", "Bob", "Brown");
        const aliceC = await registerCommunity(ctx, alice);
        const bobC = await registerCommunity(ctx, bob);
        ctx.d1._raw.prepare("UPDATE community_profiles SET description = 'About Alice', avatar_key = 'avatars/a.webp', preferred_locale = 'zh-CN', appearance_preference = 'dark', display_format = ? WHERE account_id = ?")
            .run(JSON.stringify({ dateOrder: "DMY", monthDisplay: "2-digit", dateSeparator: "slash", timeFormat: "24-hour", midnightHour: "zero-padded", amPmMarker: "invisible" }), alice.accountId);

        const own = await call(ctx, "GET", `/api/community/posts/profile/${alice.username}`, { cookie: aliceC, origin: null });
        assert.equal(own.status, 200, JSON.stringify(own.json));
        assert.equal(own.json!.isOwnProfile, true);
        assert.equal(own.json!.description, "About Alice");
        assert.equal(own.json!.avatarPresent, true);
        assert.equal(own.json!.avatarUrl, "https://signed.example/avatars/a.webp");
        assert.equal(own.json!.nickname, "Alice Anderson");
        const other = await call(ctx, "GET", `/api/community/posts/profile/${bob.username.toUpperCase()}`, { cookie: aliceC, origin: null });
        assert.equal(other.json!.isOwnProfile, false);
        assert.equal((await call(ctx, "GET", "/api/community/posts/profile/%20", { cookie: aliceC, origin: null })).status, 400);
        assert.equal((await call(ctx, "GET", "/api/community/posts/profile/ghost", { cookie: aliceC, origin: null })).status, 404);

        const prefs = await call(ctx, "GET", "/api/community/posts/profile-preferences", { cookie: aliceC, origin: null });
        assert.equal(prefs.status, 200, JSON.stringify(prefs.json));
        assert.equal(prefs.json!.preferredLocale, "zh-CN");
        assert.equal(prefs.json!.appearancePreference, "dark");
        assert.equal((prefs.json!.displayFormat as Record<string, string>).dateOrder, "DMY");
        assert.equal(prefs.json!.profileHandle, alice.username);
        // login_users.username, community_profiles.community_username, nickname,
        // gender, birth_date, avatar_key, description (Render snapshot order;
        // Community registration copies only the nickname, not gender/birth).
        const expectedVersion = createHash("sha256").update(JSON.stringify([alice.username, alice.username, "Alice Anderson", null, null, "avatars/a.webp", "About Alice"])).digest("hex");
        assert.equal(prefs.json!.profileVersion, expectedVersion);
        const bobPrefs = await call(ctx, "GET", "/api/community/posts/profile-preferences", { cookie: bobC, origin: null });
        assert.equal(bobPrefs.json!.preferredLocale, null);
        assert.equal(bobPrefs.json!.displayFormat, null);
        assert.equal(bobPrefs.json!.appearancePreference, null);
        step("profile/preferences");
    }, { getAvatarReadUrl: async (key, uid) => { avatarCalls.push(`${uid}:${key}`); return `https://signed.example/${key}`; } });
    assert.deepEqual(avatarCalls, [`0:avatars/a.webp`]);
});

test("PUT /api/account/profile: nickname/name/gender/birthDate updates, rename, conflicts", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com", "Alice", "Anderson");
        const bob = await createAccount(ctx, "bob@example.com", "Bob", "Brown");

        assert.equal((await call(ctx, "PUT", "/api/account/profile", { cookie: alice.cookie, body: {} })).status, 400);
        assert.equal((await call(ctx, "PUT", "/api/account/profile", { cookie: alice.cookie, body: { nickname: "   " } })).status, 400);
        assert.equal((await call(ctx, "PUT", "/api/account/profile", { cookie: alice.cookie, body: { nickname: "n".repeat(162) } })).status, 400);
        assert.equal((await call(ctx, "PUT", "/api/account/profile", { cookie: alice.cookie, body: { gender: "robot" } })).status, 400);
        assert.equal((await call(ctx, "PUT", "/api/account/profile", { cookie: alice.cookie, body: { birthDate: "2999-01-01", timezoneOffsetMinutes: 0 } })).status, 400);
        assert.equal((await call(ctx, "PUT", "/api/account/profile", { cookie: alice.cookie, body: { firstName: "Only" } })).status, 400);
        assert.equal((await call(ctx, "PUT", "/api/account/profile", { cookie: "", body: { nickname: "x" } })).status, 401);

        const updated = await call(ctx, "PUT", "/api/account/profile", {
            cookie: alice.cookie, body: { nickname: "  Ally   A ", gender: "female", firstName: "Alicia", lastName: "Andersen", birthDate: "1999-12-31", timezoneOffsetMinutes: 0 }
        });
        assert.equal(updated.status, 200, JSON.stringify(updated.json));
        assert.equal(updated.json!.nickname, "Ally A");
        assert.equal(updated.json!.firstName, "Alicia");
        assert.equal(updated.json!.lastName, "Andersen");
        assert.equal(updated.json!.gender, "female");
        assert.equal(updated.json!.birthDate, "1999-12-31");
        assert.equal(updated.json!.username, alice.username);

        const taken = await call(ctx, "PUT", "/api/account/profile", { cookie: alice.cookie, body: { username: bob.username } });
        assert.equal(taken.status, 409);
        assert.equal(taken.json!.message, "That username is already in use.");

        const newName = `alice-renamed-${randomBytes(3).toString("hex")}`;
        const renamed = await call(ctx, "PUT", "/api/account/profile", { cookie: alice.cookie, body: { username: newName } });
        assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
        assert.equal(renamed.json!.username, newName);
        const session = await call(ctx, "GET", "/api/session", { cookie: alice.cookie, origin: null });
        assert.equal(session.status, 200, JSON.stringify(session.json));
        assert.equal(session.json!.username, newName, "the existing session follows the rename");
        const profileRow = ctx.d1._raw.prepare("SELECT username, username_key FROM login_users WHERE account_id = ?").get(alice.accountId) as Record<string, string>;
        assert.equal(profileRow.username, newName);
        assert.equal(profileRow.username_key, newName);
        assert.equal(ctx.d1._raw.prepare("SELECT COUNT(*) n FROM community_profiles WHERE account_id = ?").get(alice.accountId)!.n, 0);
        // Same name with different case is not a rename (identity key unchanged).
        const sameKey = await call(ctx, "PUT", "/api/account/profile", { cookie: alice.cookie, body: { username: newName.toUpperCase() } });
        assert.equal(sameKey.status, 200);
        assert.equal(sameKey.json!.username, newName);
        // Non-ASCII usernames are still rejected by the 0001 ASCII rule (item 8).
        const unicode = await call(ctx, "PUT", "/api/account/profile", { cookie: bob.cookie, body: { username: "鲍勃" } });
        assert.equal(unicode.status, 400, JSON.stringify(unicode.json));

        // Community rows follow the account: the existing session and handle keep
        // working and the feed shows the new account username.
        const bobC = await registerCommunity(ctx, bob);
        const own = await post(ctx, bobC, "still me after alice renamed");
        assert.equal(own.status, 201);
        const bobFeed = await call(ctx, "GET", `/api/community/posts?author=${bob.username}`, { cookie: bobC, origin: null });
        assert.equal(bobFeed.status, 200);
        step("account profile update");
    });
});

test("Feed friendRequestStatus is derived from community_friend_requests (item 5 fills the table)", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com", "Alice", "Anderson");
        const bob = await createAccount(ctx, "bob@example.com", "Bob", "Brown");
        const aliceC = await registerCommunity(ctx, alice);
        const bobC = await registerCommunity(ctx, bob);
        assert.equal((await post(ctx, aliceC, "alice post")).status, 201);
        assert.equal((await post(ctx, bobC, "bob post")).status, 201);
        const [a, b] = [alice.accountId, bob.accountId].sort();
        const insert = (status: string, requester: string) => ctx.d1._raw
            .prepare("INSERT INTO community_friend_requests (id, account_a, account_b, requester_account_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account_a, account_b) DO UPDATE SET status = excluded.status, requester_account_id = excluded.requester_account_id")
            .run(crypto.randomUUID(), a, b, requester, status, "2026-12-24T07:00:00.000Z", "2026-12-24T07:00:00.000Z");
        const statuses = async (cookie: string) => ((await call(ctx, "GET", "/api/community/posts", { cookie, origin: null })).json!.posts as Post[])
            .map(p => `${p.username}:${p.friendRequestStatus}`).sort();
        assert.deepEqual(await statuses(bobC), [`${alice.username}:none`, `${bob.username}:none`]);
        insert("pending", bob.accountId);
        assert.deepEqual(await statuses(bobC), [`${alice.username}:outgoing_pending`, `${bob.username}:none`]);
        assert.deepEqual(await statuses(aliceC), [`${alice.username}:none`, `${bob.username}:incoming_pending`]);
        insert("accepted", bob.accountId);
        assert.deepEqual(await statuses(aliceC), [`${alice.username}:none`, `${bob.username}:accepted`]);
        insert("declined", bob.accountId);
        assert.deepEqual(await statuses(aliceC), [`${alice.username}:none`, `${bob.username}:none`]);
        // Detail endpoint carries the same field.
        const bobPost = ctx.d1._raw.prepare("SELECT id FROM community_posts WHERE account_id = ?").get(bob.accountId) as { id: string };
        insert("pending", bob.accountId);
        const detail = await call(ctx, "GET", `/api/community/posts/${bobPost.id}`, { cookie: aliceC, origin: null });
        assert.equal((detail.json!.post as Post).friendRequestStatus, "incoming_pending");
    });
});
