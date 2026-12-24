// End-to-end Community friend requests (migration item 5) against a running
// Worker (wrangler dev local D1, or the remote staging Worker) plus the mock
// email server: request → notification → accept (via the reverse add), feed
// friendRequestStatus, decline, cancel, remove, rename and validation.
//   npx tsx scripts/workerd-e2e-friends.mjs http://127.0.0.1:8787 http://127.0.0.1:8799
import assert from "node:assert/strict";
import { COMMUNITY_ORIGIN, ORIGIN, openEnv, step } from "./e2e-community-common.mjs";

const env = await openEnv(process.argv);
const stamp = Date.now();
const FRIENDS = "/api/community/friend-requests";

try {
    const alice = await env.communityLogin({ email: `e2e-friends-a-${stamp}@example.com`, firstName: "Friend", lastName: "Alice", ip: "198.51.100.71" });
    const bob = await env.communityLogin({ email: `e2e-friends-b-${stamp}@example.com`, firstName: "Friend", lastName: "Bob", ip: "198.51.100.72" });
    step(`two accounts registered in Community (${alice.username}, ${bob.username})`);

    const post = (who, body, opts = {}) => env.call("POST", FRIENDS, {
        cookie: who.community, origin: COMMUNITY_ORIGIN, ip: who.ip, body, ...opts
    });
    const list = async who => {
        const r = await env.call("GET", FRIENDS, { cookie: who.community, origin: null, ip: who.ip });
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.equal(r.cacheControl, "no-store");
        return r.json;
    };

    // --- validation + guards ---
    assert.equal((await env.call("GET", FRIENDS, { cookie: "", origin: null, ip: alice.ip })).status, 401);
    assert.equal((await post(alice, { recipientHandle: bob.username }, { origin: ORIGIN })).status, 403);
    assert.equal((await post(alice, { recipientHandle: "../bob" })).status, 400);
    assert.equal((await post(alice, { recipientHandle: "ghost-handle" })).status, 404);
    assert.equal((await post(alice, { recipientHandle: bob.username.toUpperCase().replace(/./, c => c.toUpperCase()) })).status, 201, "handles are case-insensitive");
    assert.deepEqual((await list(alice)).notifications, [], "own outgoing request is not a notification");
    const bobInbox = await list(bob);
    assert.equal(bobInbox.notifications.length, 1);
    const incoming = bobInbox.notifications[0];
    assert.equal(incoming.type, "incoming_request");
    assert.equal(incoming.status, "pending");
    assert.equal(incoming.username, alice.username);
    assert.equal(incoming.displayName, "Friend Alice");
    step("validation, origin guard, case-insensitive send, incoming notification");

    // --- feed status ---
    assert.equal((await env.call("POST", "/api/community/posts", { cookie: alice.community, origin: COMMUNITY_ORIGIN, ip: alice.ip, body: { content: "friends e2e" } })).status, 201);
    const feedForBob = await env.call("GET", "/api/community/posts", { cookie: bob.community, origin: null, ip: bob.ip });
    assert.equal(feedForBob.json.posts.find(p => p.username === alice.username).friendRequestStatus, "incoming_pending");
    step("feed reports incoming_pending");

    // --- decline, re-send, accept via reverse add ---
    assert.equal((await post(alice, { recipientHandle: bob.username, action: "decline" })).status, 409, "requester cannot decline");
    const declined = await post(bob, { recipientHandle: alice.username, action: "decline" });
    assert.equal(declined.status, 200, JSON.stringify(declined.json));
    assert.equal(declined.json.outcome, "declined");
    assert.equal((await list(bob)).notifications.length, 0);
    const resent = await post(alice, { recipientHandle: bob.username });
    assert.equal(resent.status, 200, JSON.stringify(resent.json));
    assert.equal(resent.json.outcome, "sent");
    assert.equal(resent.json.request.id, declined.json.request.id, "declined row is reused");
    const accepted = await post(bob, { recipientHandle: alice.username });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
    assert.equal(accepted.json.outcome, "accepted");
    const aliceList = await list(alice);
    assert.equal(aliceList.friends.length, 1);
    assert.equal(aliceList.friends[0].username, bob.username);
    assert.equal(aliceList.notifications[0].type, "friend_accepted");
    assert.equal((await list(bob)).friends[0].username, alice.username);
    assert.equal((await post(alice, { recipientHandle: bob.username })).json.outcome, "already_friends");
    assert.equal((await env.call("GET", "/api/community/posts", { cookie: bob.community, origin: null, ip: bob.ip })).json.posts.find(p => p.username === alice.username).friendRequestStatus, "accepted");
    step("decline → re-send → reverse accept; both lists and feed show the friendship");

    // --- rename is reflected ---
    const renamed = await env.call("PUT", "/api/account/profile", { cookie: bob.account, ip: bob.ip, body: { username: `friend-bob-${stamp}` } });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
    assert.equal((await list(alice)).friends[0].username, `friend-bob-${stamp}`);
    step("rename is reflected through the join");

    // --- remove + cancel ---
    assert.equal((await post(bob, { recipientHandle: alice.username, action: "remove" })).json.outcome, "removed");
    assert.deepEqual((await list(alice)).friends, []);
    assert.equal((await post(alice, { recipientHandle: bob.username, action: "remove" })).status, 409);
    assert.equal((await post(alice, { recipientHandle: bob.username })).status, 201);
    assert.equal((await post(bob, { recipientHandle: alice.username, action: "remove" })).status, 409, "recipient cannot cancel a pending request");
    assert.equal((await post(alice, { recipientHandle: bob.username, action: "remove" })).json.outcome, "removed");
    assert.deepEqual((await list(alice)).notifications, []);
    step("remove by either friend; only the requester can cancel a pending request");
    console.log(`E2E FRIENDS PASSED for ${alice.email} / ${bob.email}`);
} finally {
    await env.close();
}
