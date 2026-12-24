// End-to-end Community Web Push (migration item 7) against a running Worker
// (wrangler dev with local D1, or the remote staging Worker) configured with
// COMMUNITY_VAPID_* and COMMUNITY_PUSH_TEST_HOSTS=<mock push host:port>.
//
// web-push only speaks TLS, so the mock (scripts/mock-push.mjs, plain HTTP on
// 0.0.0.0:8790) is reached through an HTTPS origin that forwards to it:
//   npx tsx scripts/workerd-e2e-push.mjs http://127.0.0.1:8787 http://127.0.0.1:8799 \
//       https://8790-<sandbox>.manus.computer [http://127.0.0.1:8790]
import assert from "node:assert/strict";
import { createECDH, createPublicKey, randomBytes, verify } from "node:crypto";
import { COMMUNITY_ORIGIN, ORIGIN, openEnv, step, sleep } from "./e2e-community-common.mjs";

const env = await openEnv(process.argv);
const pushOrigin = (process.argv[4] || "").replace(/\/$/, "");
const control = (process.argv[5] || `http://127.0.0.1:${new URL(pushOrigin || "http://x:8790").port || "8790"}`).replace(/\/$/, "");
assert.ok(pushOrigin.startsWith("https://"), "pass the HTTPS origin that forwards to the mock push server");
const PUSH = "/api/community/push-subscriptions";
const stamp = Date.now();

async function controlCall(method, path, body) {
    const r = await fetch(`${control}${path}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    assert.equal(r.status, 200, `${path} ${r.status}`);
    return r.json();
}
const received = () => controlCall("GET", "/_received");

function subscription() {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const auth = randomBytes(16).toString("base64url");
    const privateKey = ecdh.getPrivateKey().toString("base64url");
    const p256dh = ecdh.getPublicKey(undefined, "uncompressed").toString("base64url");
    return { auth, privateKey, endpoint: `${pushOrigin}/push/${auth}`, keys: { p256dh, auth } };
}

function checkVapid(header) {
    const m = /^vapid t=([^,]+),\s*k=([A-Za-z0-9_-]+)$/.exec(String(header));
    assert.ok(m, `VAPID header: ${header}`);
    const [head, claims64, sig] = m[1].split(".");
    const claims = JSON.parse(Buffer.from(claims64, "base64url").toString());
    assert.equal(claims.aud, pushOrigin);
    assert.match(claims.sub, /^(https:\/\/|mailto:.*@)/);
    assert.ok(claims.exp > Date.now() / 1000);
    const k = Buffer.from(m[2], "base64url");
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: k.subarray(1, 33).toString("base64url"), y: k.subarray(33).toString("base64url") }, format: "jwk" });
    assert.ok(verify("sha256", Buffer.from(`${head}.${claims64}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url")), "VAPID signature verifies");
}

async function waitFor(predicate, label, timeoutMs = 20000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
        const list = await received();
        const hit = list.find(predicate);
        if (hit) return hit;
        await sleep(300);
    }
    throw new Error(`timed out waiting for ${label}`);
}

try {
    await controlCall("POST", "/_reset");
    const alice = await env.communityLogin({ email: `e2e-push-a-${stamp}@example.com`, firstName: "Push", lastName: "Alice", ip: "198.51.100.81" });
    const bob = await env.communityLogin({ email: `e2e-push-b-${stamp}@example.com`, firstName: "Push", lastName: "Bob", ip: "198.51.100.82" });
    step(`two Community accounts registered (${alice.username}, ${bob.username})`);

    const anon = await env.call("GET", `${PUSH}/public-key`, { cookie: "", origin: null, ip: alice.ip });
    assert.equal(anon.status, 401);
    assert.equal(anon.cacheControl, "no-store");
    const key = await env.call("GET", `${PUSH}/public-key`, { cookie: alice.community, origin: null, ip: alice.ip });
    assert.equal(key.status, 200, JSON.stringify(key.json));
    assert.equal(key.cacheControl, "no-store");
    assert.match(key.json.publicKey, /^[A-Za-z0-9_-]{80,100}$/);
    assert.equal((await env.call("POST", PUSH, { cookie: alice.community, origin: ORIGIN, ip: alice.ip, body: {} })).status, 403, "cross-site write refused");
    for (const body of [{}, { endpoint: "https://fcm.googleapis.com/x" }, { endpoint: "https://example.com/x", keys: { p256dh: "a".repeat(20), auth: "b".repeat(20) } }]) {
        const r = await env.call("POST", PUSH, { cookie: alice.community, origin: COMMUNITY_ORIGIN, ip: alice.ip, body });
        assert.equal(r.status, 400, JSON.stringify(body));
        assert.equal(r.json.message, "The push subscription is invalid.");
    }
    assert.equal((await env.call("DELETE", PUSH, { cookie: alice.community, origin: COMMUNITY_ORIGIN, ip: alice.ip, body: { endpoint: "https://example.com/x" } })).json.message, "The push endpoint is invalid.");
    step("public-key, guards and validation");

    const aliceSub = subscription();
    const bobSub = subscription();
    await controlCall("POST", "/_keys", { auth: aliceSub.auth, privateKey: aliceSub.privateKey });
    await controlCall("POST", "/_keys", { auth: bobSub.auth, privateKey: bobSub.privateKey });
    for (const [who, sub] of [[alice, aliceSub], [bob, bobSub]]) {
        const r = await env.call("POST", PUSH, { cookie: who.community, origin: COMMUNITY_ORIGIN, ip: who.ip, body: { endpoint: sub.endpoint, keys: sub.keys } });
        assert.equal(r.status, 200, JSON.stringify(r.json));
        assert.deepEqual(r.json, { success: true });
        assert.equal(r.cacheControl, "no-store");
    }
    step("two browser subscriptions saved");

    // Friend request → push to the recipient only, encrypted, with VAPID.
    const FRIENDS = "/api/community/friend-requests";
    assert.equal((await env.call("POST", FRIENDS, { cookie: alice.community, origin: COMMUNITY_ORIGIN, ip: alice.ip, body: { recipientHandle: bob.username } })).status, 201);
    const incoming = await waitFor(r => r.auth === bobSub.auth, "friend-request push");
    assert.equal(incoming.code, 201);
    assert.equal(incoming.error, null);
    assert.equal(incoming.headers.contentEncoding, "aes128gcm");
    assert.equal(incoming.headers.ttl, "86400");
    assert.equal(incoming.headers.urgency, "high");
    checkVapid(incoming.headers.authorization);
    const payload = JSON.parse(incoming.plaintext);
    assert.equal(payload.title, "Liuyanlin Community");
    assert.ok(payload.body.includes("Push Alice") || payload.body.includes(alice.username), payload.body);
    assert.equal(payload.url, "/community?tab=notification");
    assert.match(payload.tag, /^community-friend-[0-9a-f-]+$/);
    assert.equal((await received()).filter(r => r.auth === aliceSub.auth).length, 0, "requester gets nothing");
    step("friend request delivered: aes128gcm + VAPID + expected payload");

    // Cross-account DELETE is a no-op: Bob's delete of Alice's endpoint leaves it subscribed.
    assert.equal((await env.call("DELETE", PUSH, { cookie: bob.community, origin: COMMUNITY_ORIGIN, ip: bob.ip, body: { endpoint: aliceSub.endpoint } })).status, 200);
    const accepted = await env.call("POST", FRIENDS, { cookie: bob.community, origin: COMMUNITY_ORIGIN, ip: bob.ip, body: { recipientHandle: alice.username } });
    assert.equal(accepted.json.outcome, "accepted");
    const acceptedPush = await waitFor(r => r.auth === aliceSub.auth, "friend-accepted push");
    assert.match(JSON.parse(acceptedPush.plaintext).iosTitle, /\S/);
    step("cross-account DELETE is a no-op; accepted push still reaches the requester");

    // 410 → the Worker deletes the subscription; no further pushes for that device.
    await controlCall("POST", "/_status", { code: 410 });
    const removed = await env.call("POST", FRIENDS, { cookie: bob.community, origin: COMMUNITY_ORIGIN, ip: bob.ip, body: { recipientHandle: alice.username, action: "remove" } });
    assert.equal(removed.json?.outcome, "removed", JSON.stringify(removed));
    const again = await env.call("POST", FRIENDS, { cookie: alice.community, origin: COMMUNITY_ORIGIN, ip: alice.ip, body: { recipientHandle: bob.username } });
    assert.equal(again.status, 201, JSON.stringify(again));
    await waitFor(r => r.auth === bobSub.auth && r.code === 410, "410 response");
    // Bob (recipient) cannot remove a pending request; Alice cancels and re-sends instead.
    assert.equal((await env.call("POST", FRIENDS, { cookie: bob.community, origin: COMMUNITY_ORIGIN, ip: bob.ip, body: { recipientHandle: alice.username, action: "remove" } })).status, 409);
    await sleep(1500); // let the Worker finish the delete that follows the 410
    assert.equal((await env.call("POST", FRIENDS, { cookie: alice.community, origin: COMMUNITY_ORIGIN, ip: alice.ip, body: { recipientHandle: bob.username, action: "remove" } })).json.outcome, "removed");
    assert.equal((await env.call("POST", FRIENDS, { cookie: alice.community, origin: COMMUNITY_ORIGIN, ip: alice.ip, body: { recipientHandle: bob.username } })).status, 201);
    await sleep(4000);
    const after = await received();
    assert.equal(after.filter(r => r.auth === bobSub.auth).length, 2, "410 subscription removed; the next request is not delivered");
    assert.equal(after.filter(r => r.auth === bobSub.auth && r.code === 410).length, 1);
    step("410 response removes the subscription");

    // Explicit DELETE by the owner removes the other device too.
    assert.equal((await env.call("DELETE", PUSH, { cookie: alice.community, origin: COMMUNITY_ORIGIN, ip: alice.ip, body: { endpoint: aliceSub.endpoint } })).status, 200);
    assert.equal((await env.call("DELETE", PUSH, { cookie: alice.community, origin: COMMUNITY_ORIGIN, ip: alice.ip, body: { endpoint: aliceSub.endpoint } })).status, 200, "idempotent");
    step("owner DELETE removes the subscription");

    // Diagnostics: the Render window has ended, so any body is an accepted no-op.
    const diag = await env.call("POST", `${PUSH}/diagnostics`, { cookie: alice.community, origin: COMMUNITY_ORIGIN, ip: alice.ip, body: { garbage: true } });
    assert.equal(diag.status, 200);
    assert.deepEqual(diag.json, { success: true });
    step("diagnostics endpoint answers 200 after its deadline");
    console.log("PUSH E2E PASSED");
} finally {
    await env.close();
}
