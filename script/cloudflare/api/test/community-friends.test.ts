// Community friend requests (migration item 5): notifications + friends list,
// send / accept (incl. reverse pending) / decline / remove, declined re-send,
// rate limit, rename, origin guard, concurrent insert race and push payloads.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { ACCOUNT_ORIGIN, COMMUNITY_ORIGIN, call, createAccount, registerCommunity, withServer, type Ctx } from "./community-helpers.ts";
import { FRIEND_PUSH_MESSAGES } from "../src/lib/community-friend-push.ts";
import type { FriendPushPayload } from "../src/lib/community-friend-push.ts";

const C = COMMUNITY_ORIGIN;
const FRIENDS = "/api/community/friend-requests";

interface Push { accountId: string; payload: FriendPushPayload }

async function request(ctx: Ctx, cookie: string, body: Record<string, unknown>, origin: string | null = C) {
    return call(ctx, "POST", FRIENDS, { cookie, origin, body });
}

function step(name: string) { console.log(`ok - ${name}`); }

test("Friend requests: send, notifications, reverse accept, feed status, rename, remove", async () => {
    const pushes: Push[] = [];
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com", "Alice", "Anderson");
        const bob = await createAccount(ctx, "bob@example.com", "Bob", "Brown");
        const aliceC = await registerCommunity(ctx, alice);
        const bobC = await registerCommunity(ctx, bob);
        // Render used the locale of the profile named in the request body:
        // alice's for bob's accept (the receiver), bob's for alice's request.
        ctx.d1._raw.prepare("UPDATE community_profiles SET preferred_locale = ' ZH_TW ' WHERE account_id = ?").run(alice.accountId);

        // Guards
        assert.equal((await call(ctx, "GET", FRIENDS, { cookie: "", origin: null })).status, 401);
        assert.equal((await call(ctx, "GET", FRIENDS, { cookie: alice.cookie, origin: null })).status, 401);
        assert.equal((await request(ctx, aliceC, { recipientHandle: bob.username }, ACCOUNT_ORIGIN)).status, 403);

        // Validation
        assert.equal((await request(ctx, aliceC, { recipientHandle: "../bob" })).status, 400);
        assert.equal((await request(ctx, aliceC, { recipientHandle: 42 })).status, 400);
        assert.equal((await request(ctx, aliceC, { recipientHandle: "ghost-handle" })).status, 404);
        assert.equal((await request(ctx, aliceC, { recipientHandle: alice.username.toUpperCase() })).status, 400);

        // Send (case-insensitive handle)
        const sent = await request(ctx, aliceC, { recipientHandle: bob.username.toUpperCase(), requesterUsername: "mallory" });
        assert.equal(sent.status, 201, JSON.stringify(sent.json));
        assert.equal(sent.json!.status, "pending");
        assert.equal(sent.json!.outcome, "sent");
        const requestRow = sent.json!.request as Record<string, unknown>;
        assert.equal(requestRow.status, "pending");
        assert.equal(requestRow.recipientHandle, bob.username);
        assert.deepEqual(pushes.map(p => [p.accountId, p.payload]), [[bob.accountId, {
            title: "Liuyanlin Community", body: "Alice Anderson sent you a friend request.", iosTitle: "Friend request",
            tag: `community-friend-${requestRow.id}`, url: "/community?tab=notification"
        }]]);
        const dbRow = ctx.d1._raw.prepare("SELECT requester_account_id FROM community_friend_requests WHERE id = ?").get(requestRow.id as string) as Record<string, string>;
        assert.equal(dbRow.requester_account_id, alice.accountId, "requester comes from the session, not the body");
        const again = await request(ctx, aliceC, { recipientHandle: bob.username });
        assert.equal(again.status, 200);
        assert.equal(again.json!.outcome, "already_pending");
        assert.equal(pushes.length, 1, "no push for a repeated request");

        // Notifications: incoming for bob, nothing for alice (outgoing is not a notification).
        const bobList = await call(ctx, "GET", FRIENDS, { cookie: bobC, origin: null });
        assert.equal(bobList.status, 200, JSON.stringify(bobList.json));
        assert.equal((bobList.json!.notifications as unknown[]).length, 1);
        const notification = (bobList.json!.notifications as Record<string, unknown>[])[0];
        assert.deepEqual({ ...notification, createdAt: undefined }, {
            id: requestRow.id, type: "incoming_request", status: "pending",
            username: alice.username, handle: alice.username, displayName: "Alice Anderson", createdAt: undefined
        });
        assert.equal(notification.createdAt, requestRow.createdAt);
        assert.deepEqual(bobList.json!.friends, []);
        assert.deepEqual((await call(ctx, "GET", FRIENDS, { cookie: aliceC, origin: null })).json!.notifications, []);

        // Feed shows the outgoing request.
        assert.equal((await call(ctx, "POST", "/api/community/posts", { cookie: bobC, origin: C, body: { content: "hi" } })).status, 201);
        const feed = await call(ctx, "GET", "/api/community/posts", { cookie: aliceC, origin: null });
        assert.equal((feed.json!.posts as Record<string, unknown>[])[0].friendRequestStatus, "outgoing_pending");

        // Decline, then the declined row is reused by a new request.
        const declined = await request(ctx, bobC, { recipientHandle: alice.username, action: "decline" });
        assert.equal(declined.status, 200, JSON.stringify(declined.json));
        assert.equal(declined.json!.outcome, "declined");
        assert.equal((declined.json!.request as Record<string, unknown>).id, requestRow.id);
        assert.deepEqual((await call(ctx, "GET", FRIENDS, { cookie: bobC, origin: null })).json!.notifications, []);
        assert.equal((await request(ctx, aliceC, { recipientHandle: bob.username, action: "decline" })).status, 409, "cannot decline your own outgoing request");
        assert.equal((await request(ctx, bobC, { recipientHandle: alice.username, action: "decline" })).status, 409, "nothing left to decline");
        assert.equal((await request(ctx, aliceC, { recipientHandle: bob.username, action: "remove" })).status, 409, "declined pair has nothing to remove");
        ctx.clock.t += 1000;
        const resent = await request(ctx, aliceC, { recipientHandle: bob.username });
        assert.equal(resent.status, 200);
        assert.equal(resent.json!.outcome, "sent");
        assert.equal((resent.json!.request as Record<string, unknown>).id, requestRow.id, "declined row is reactivated");
        assert.notEqual((resent.json!.request as Record<string, unknown>).createdAt as string, requestRow.createdAt as string);
        assert.equal(pushes.length, 2);

        // Recipient adding the requester accepts the pending request.
        pushes.length = 0;
        const accepted = await request(ctx, bobC, { recipientHandle: alice.username });
        assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
        assert.equal(accepted.json!.status, "accepted");
        assert.equal(accepted.json!.outcome, "accepted");
        assert.deepEqual(pushes.map(p => [p.accountId, p.payload]), [[alice.accountId, {
            title: "Liuyanlin Community", body: "你和 Bob Brown 現在已成為好友。", iosTitle: "好友請求已接受",
            tag: `community-friend-${requestRow.id}`, url: "/community?tab=notification"
        }]], "accepted push uses the locale of the handle in the body (the original requester)");
        const aliceFriends = (await call(ctx, "GET", FRIENDS, { cookie: aliceC, origin: null })).json!.friends as Record<string, unknown>[];
        assert.deepEqual(aliceFriends.map(f => ({ id: f.id, username: f.username, handle: f.handle, displayName: f.displayName })), [
            { id: requestRow.id, username: bob.username, handle: bob.username, displayName: "Bob Brown" }
        ]);
        const aliceNotes = (await call(ctx, "GET", FRIENDS, { cookie: aliceC, origin: null })).json!.notifications as Record<string, unknown>[];
        assert.equal(aliceNotes.length, 1);
        assert.equal(aliceNotes[0].type, "friend_accepted");
        assert.equal((await request(ctx, aliceC, { recipientHandle: bob.username })).json!.outcome, "already_friends");
        const acceptedFeed = await call(ctx, "GET", "/api/community/posts", { cookie: aliceC, origin: null });
        assert.equal((acceptedFeed.json!.posts as Record<string, unknown>[])[0].friendRequestStatus, "accepted");

        // Rename is reflected through the join.
        const renamed = await call(ctx, "PUT", "/api/account/profile", { cookie: bob.cookie, body: { username: "bobby-b" } });
        assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
        const afterRename = (await call(ctx, "GET", FRIENDS, { cookie: aliceC, origin: null })).json!.friends as Record<string, unknown>[];
        assert.equal(afterRename[0].username, "bobby-b");
        assert.equal(afterRename[0].handle, bob.username, "Community handle is unchanged by an account rename");

        // Remove: either side.
        assert.equal((await request(ctx, bobC, { recipientHandle: alice.username, action: "remove" })).json!.outcome, "removed");
        assert.deepEqual((await call(ctx, "GET", FRIENDS, { cookie: aliceC, origin: null })).json!.friends, []);
        assert.equal((await request(ctx, aliceC, { recipientHandle: bob.username, action: "remove" })).status, 409);

        // Pending request: only the requester can cancel it.
        assert.equal((await request(ctx, aliceC, { recipientHandle: bob.username })).status, 201);
        assert.equal((await request(ctx, bobC, { recipientHandle: alice.username, action: "remove" })).status, 409);
        assert.equal((await request(ctx, aliceC, { recipientHandle: bob.username, action: "remove" })).json!.outcome, "removed");
        assert.equal(ctx.d1._raw.prepare("SELECT COUNT(*) n FROM community_friend_requests").get()!.n, 0);
        step("send/accept/decline/remove");
    }, { sendPushNotification: (accountId: string, payload: FriendPushPayload) => { pushes.push({ accountId, payload }); } });
});

test("Friend requests: locale fallbacks, push failures and missing Community profile", async () => {
    const pushes: Push[] = [];
    const errors: unknown[][] = [];
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com", "Alice", "Anderson");
        const bob = await createAccount(ctx, "bob@example.com", "Bob", "Brown");
        const aliceC = await registerCommunity(ctx, alice);
        const bobC = await registerCommunity(ctx, bob);

        // Requester Community profile missing → 409.
        const profile = ctx.d1._raw.prepare("SELECT * FROM community_profiles WHERE account_id = ?").get(bob.accountId) as Record<string, unknown>;
        ctx.d1._raw.prepare("DELETE FROM community_profiles WHERE account_id = ?").run(bob.accountId);
        const missingProfile = await request(ctx, bobC, { recipientHandle: alice.username });
        assert.equal(missingProfile.status, 409);
        assert.equal(missingProfile.json!.message, "Your Community profile is not available yet.");
        const columns = Object.keys(profile);
        ctx.d1._raw.prepare(`INSERT INTO community_profiles (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
            .run(...columns.map(c => profile[c] as string));

        // Failing push delivery never fails the request.
        for (const locale of ["constructor", "__proto__", 42 as unknown as string, "fr-FR", ""]) {
            ctx.d1._raw.prepare("UPDATE community_profiles SET preferred_locale = ? WHERE account_id = ?").run(locale, bob.accountId);
            const before = pushes.length;
            const res = await request(ctx, aliceC, { recipientHandle: bob.username });
            assert.ok(res.status === 201 || res.status === 200, `${locale} ${res.status}`);
            assert.equal(pushes.length, before + 1);
            assert.equal(pushes.at(-1)!.payload.body, FRIEND_PUSH_MESSAGES.en.request.replace("{name}", "Alice Anderson"));
            await request(ctx, aliceC, { recipientHandle: bob.username, action: "remove" });
        }
        await new Promise(r => setTimeout(r, 10));
        assert.ok(errors.some(args => String(args[0]).includes("friend-request push delivery failed")));
        step("locales and push failures");
    }, {
        sendPushNotification: async (accountId: string, payload: FriendPushPayload) => {
            pushes.push({ accountId, payload });
            throw Object.assign(new Error("push down"), { statusCode: 502 });
        },
        logger: { error: (...args: unknown[]) => errors.push(args), warn: () => undefined, info: () => undefined, log: () => undefined }
    });
});

test("Friend requests: hourly rate limit (20 / 1 h) per requester, others unaffected", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com", "Alice", "Anderson");
        const bob = await createAccount(ctx, "bob@example.com", "Bob", "Brown");
        const aliceC = await registerCommunity(ctx, alice);
        const bobC = await registerCommunity(ctx, bob);
        const insertUser = (name: string) => {
            const id = crypto.randomUUID();
            ctx.d1._raw.prepare("INSERT INTO login_users (username, username_key, account_id, password_salt, password_hash) VALUES (?, ?, ?, 's', 'h')").run(name, name, id);
            return id;
        };
        const at = new Date(ctx.clock.t).toISOString();
        for (let i = 0; i < 20; i++) {
            const other = insertUser(`ghost${i}`);
            const [a, b] = [alice.accountId, other].sort();
            ctx.d1._raw.prepare("INSERT INTO community_friend_requests (id, account_a, account_b, requester_account_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)")
                .run(crypto.randomUUID(), a, b, alice.accountId, at, at);
        }
        const limited = await request(ctx, aliceC, { recipientHandle: bob.username });
        assert.equal(limited.status, 429);
        assert.equal(limited.headers.get("Retry-After"), "3600");
        assert.equal((await request(ctx, aliceC, { recipientHandle: bob.username })).status, 429);
        assert.equal((await request(ctx, bobC, { recipientHandle: alice.username })).status, 201, "bob is not limited");
        ctx.clock.t += 60 * 60 * 1000 + 1;
        // bob's earlier request to alice is still pending, so alice's new request accepts it.
        const rolled = await request(ctx, aliceC, { recipientHandle: bob.username });
        assert.equal(rolled.status, 200, JSON.stringify(rolled.json));
        assert.equal(rolled.json!.outcome, "accepted");
        step("rate limit");
    });
});

test("Friend requests: concurrent insert loses to the other side and accepts instead", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com", "Alice", "Anderson");
        const bob = await createAccount(ctx, "bob@example.com", "Bob", "Brown");
        const aliceC = await registerCommunity(ctx, alice);
        const bobC = await registerCommunity(ctx, bob);
        const [a, b] = [alice.accountId, bob.accountId].sort();
        let fired = false;
        ctx.d1.hooks.beforeExecute = (sql, params) => {
            if (!fired && /insert into "community_friend_requests"/i.test(sql)) {
                fired = true;
                const at = new Date(ctx.clock.t).toISOString();
                // bob's request lands between alice's read and her INSERT.
                ctx.d1._raw.prepare("INSERT INTO community_friend_requests (id, account_a, account_b, requester_account_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)")
                    .run(crypto.randomUUID(), a, b, bob.accountId, at, at);
            }
            void params;
        };
        const res = await request(ctx, aliceC, { recipientHandle: bob.username });
        ctx.d1.hooks.beforeExecute = null;
        assert.equal(fired, true);
        assert.equal(res.status, 200, JSON.stringify(res.json));
        assert.equal(res.json!.outcome, "accepted");
        const row = ctx.d1._raw.prepare("SELECT status, requester_account_id FROM community_friend_requests").get() as Record<string, string>;
        assert.equal(row.status, "accepted");
        assert.equal(row.requester_account_id, bob.accountId);
        void bobC;
        step("concurrent insert race");
    });
});
