// Migration item 7: Community Web Push (subscriptions, delivery, diagnostics).
// Delivery is exercised against a real node:http endpoint: web-push encrypts
// (aes128gcm), the test decrypts with http_ece and verifies the VAPID JWT.
import assert from "node:assert/strict";
import test from "node:test";
import { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createHttpsServer, globalAgent as httpsAgent } from "node:https";
import { once } from "node:events";
import { type AddressInfo } from "node:net";
import { createECDH, createPublicKey, randomBytes, verify } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import webPush from "web-push";
import {
    COMMUNITY_PUSH_DIAGNOSTICS_END,
    COMMUNITY_PUSH_SUBSCRIPTIONS_PATH,
    COMMUNITY_PUSH_PUBLIC_KEY_PATH,
    COMMUNITY_PUSH_DIAGNOSTICS_PATH,
    COMMUNITY_PUSH_ENDPOINT_HOSTS,
    createCommunityPushDelivery,
    createPushEndpointValidator,
    isHttpsPushEndpoint,
    isValidVapidSubject,
    normalizePushPayload,
    parsePushSubscription,
    vapidKeyPairMatches
} from "../src/lib/community-push.ts";
import { COMMUNITY_ORIGIN, call, createAccount, registerCommunity, ssoLogin, withServer, type Ctx, type Res } from "./community-helpers.ts";

const require = createRequire(import.meta.url);
const ece = require("http_ece") as {
    decrypt(buffer: Buffer, params: { version?: string; privateKey: unknown; authSecret?: Buffer | string }): Buffer;
};

// ---------------------------------------------------------------------------
// Mock push service (RFC 8030 receiver side). web-push always speaks TLS, so
// the mock is a self-signed HTTPS server and the test process trusts it via a
// relaxed global agent (node only; nothing in src/ changes).
// ---------------------------------------------------------------------------

httpsAgent.options.rejectUnauthorized = false;
let tls: { key: Buffer; cert: Buffer } | null = null;
function tlsFixture(): { key: Buffer; cert: Buffer } {
    if (tls) return tls;
    const dir = mkdtempSync(join(tmpdir(), "push-tls-"));
    const keyPath = join(dir, "key.pem");
    const certPath = join(dir, "cert.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", keyPath, "-out", certPath, "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
    tls = { key: readFileSync(keyPath), cert: readFileSync(certPath) };
    return tls;
}

interface ReceivedPush { path: string; code: number; headers: Record<string, string | string[] | undefined>; body: Buffer; plaintext: string }
interface MockPush { port: number; origin: string; endpoint(): string; received: ReceivedPush[]; status(next: number | number[]): void; close(): Promise<void> }

async function startMockPush(): Promise<MockPush> {
    const received: ReceivedPush[] = [];
    const statuses: (number | number[])[] = [];
    const server: Server = createHttpsServer(tlsFixture(), async (req: IncomingMessage, res: ServerResponse) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = Buffer.concat(chunks);
        let plaintext = "";
        const auth = (req.url || "").slice(1).split("/")[1];
        if (body.length) {
            const key = receiverKeys.get(auth);
            assert.ok(key, "mock push endpoint must be addressed by a known auth secret");
            plaintext = ece.decrypt(body, { version: "aes128gcm", privateKey: key.ecdh, authSecret: Buffer.from(auth, "base64url") }).toString("utf8");
        }
        const next = statuses.shift() ?? 201;
        const code = Array.isArray(next) ? (next.shift() ?? 201) : next;
        received.push({ path: req.url || "", code, headers: req.headers, body, plaintext });
        if (Array.isArray(next) && next.length === 0) { /* array exhausted */ }
        res.writeHead(code, { Location: `https://${req.headers.host}/receipt/1` });
        res.end();
    });
    const port = await new Promise<number>(resolve => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
    return {
        port,
        origin: `https://127.0.0.1:${port}`,
        endpoint: () => `https://127.0.0.1:${port}/push`,
        received,
        status(next) { statuses.push(...(Array.isArray(next) ? next : [next])); },
        close: () => new Promise<void>(r => server.close(() => r()))
    };
}

/** Browser-side subscription keys; auth secret doubles as the mock's routing id. */
const receiverKeys = new Map<string, { ecdh: ReturnType<typeof createECDH>; p256dh: string; auth: string }>();
function browserSubscription(origin: string): { endpoint: string; keys: { p256dh: string; auth: string } } {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const p256dh = ecdh.getPublicKey(undefined, "uncompressed").toString("base64url");
    const auth = randomBytes(16).toString("base64url");
    receiverKeys.set(auth, { ecdh, p256dh, auth });
    return { endpoint: `${origin}/push/${auth}`, keys: { p256dh, auth } };
}

function verifyVapidJwt(header: string | string[] | undefined, audience: string, subject: string): Record<string, unknown> {
    assert.equal(typeof header, "string");
    const match = /^vapid t=([^,]+),\s*k=([A-Za-z0-9_-]+)$/.exec(header as string);
    assert.ok(match, `VAPID Authorization header: ${String(header)}`);
    const [, token, k] = match;
    const [head, payload, signature] = token.split(".");
    const headerJson = JSON.parse(Buffer.from(head, "base64url").toString());
    assert.deepEqual({ alg: headerJson.alg, typ: headerJson.typ }, { alg: "ES256", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    assert.equal(claims.aud, audience);
    assert.equal(claims.sub, subject);
    assert.ok(claims.exp > Math.floor(Date.now() / 1000) && claims.exp <= Math.floor(Date.now() / 1000) + 86400 + 60);
    const kBytes = Buffer.from(k, "base64url");
    assert.equal(kBytes.length, 65);
    const publicKey = createPublicKey({ key: { kty: "EC", crv: "P-256", x: kBytes.subarray(1, 33).toString("base64url"), y: kBytes.subarray(33, 65).toString("base64url") }, format: "jwk" });
    assert.ok(verify("sha256", Buffer.from(`${head}.${payload}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")), "VAPID signature verifies");
    return claims;
}

const SUBJECT = "mailto:push@specialgo.net";
function vapid(): { publicKey: string; privateKey: string } {
    const keys = webPush.generateVAPIDKeys();
    assert.ok(vapidKeyPairMatches(keys.publicKey, keys.privateKey));
    return keys;
}

function count(ctx: Ctx): number {
    return Number((ctx.d1._raw.prepare("SELECT COUNT(*) n FROM community_push_subscriptions").get() as { n: number }).n);
}
function owner(ctx: Ctx, endpoint: string): string | null {
    const row = ctx.d1._raw.prepare("SELECT account_id FROM community_push_subscriptions WHERE endpoint = ?").get(endpoint) as { account_id: string } | undefined;
    return row ? row.account_id : null;
}
function save(ctx: Ctx, accountId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, updatedAt = new Date(ctx.clock.t).toISOString()): void {
    ctx.d1._raw.prepare("INSERT INTO community_push_subscriptions (endpoint, account_id, p256dh, auth, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET account_id = excluded.account_id, updated_at = excluded.updated_at")
        .run(sub.endpoint, accountId, sub.keys.p256dh, sub.keys.auth, updatedAt, updatedAt);
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test("Push endpoints: Render allowlist, credentials, ports and test hosts", () => {
    assert.ok(isHttpsPushEndpoint("https://fcm.googleapis.com/fcm/send/abc"));
    assert.ok(isHttpsPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/token"));
    assert.ok(isHttpsPushEndpoint("https://web.push.apple.com/QGVsbG8"));
    assert.ok(isHttpsPushEndpoint("https://WNS2-W.notify.windows.com/w/?token=x"));
    assert.ok(isHttpsPushEndpoint("https://fcm.googleapis.com.:443/fcm/send/abc"), "default port written explicitly");
    for (const bad of [
        "http://fcm.googleapis.com/fcm/send/abc",
        "https://fcm.googleapis.com:8443/x",
        "https://user:pw@fcm.googleapis.com/x",
        "https://user@fcm.googleapis.com/x",
        "https://evilfcm.googleapis.com/x",
        "https://fcm.googleapis.com.evil.net/x",
        "https://example.com/x",
        "https://127.0.0.1/x",
        "https://localhost/x",
        "ftp://fcm.googleapis.com/x",
        "https://fcm.googleapis.com/" + "a".repeat(4100),
        42, null, undefined, {}, []
    ]) assert.equal(isHttpsPushEndpoint(bad), false, String(bad));
    assert.deepEqual([...COMMUNITY_PUSH_ENDPOINT_HOSTS], ["fcm.googleapis.com", "push.services.mozilla.com", "web.push.apple.com", "notify.windows.com"]);

    const testOnly = createPushEndpointValidator([" 127.0.0.1:8790 ", "mock-push.test:80"]);
    assert.ok(testOnly("http://127.0.0.1:8790/push/x"));
    assert.ok(testOnly("https://127.0.0.1:8790/push/x"));
    assert.ok(testOnly("http://MOCK-push.test/push"), "explicit :80 or default port");
    assert.equal(testOnly("http://127.0.0.1:8791/push"), false, "exact host:port only");
    assert.equal(testOnly("http://localhost:8790/push"), false);
    assert.equal(testOnly("https://user@127.0.0.1:8790/push"), false, "credentials stay rejected");
    assert.ok(testOnly("https://fcm.googleapis.com/x"), "production hosts still allowed");
});

test("parsePushSubscription mirrors Render", () => {
    const keys = { p256dh: "A".repeat(87), auth: "B".repeat(22) };
    assert.deepEqual(parsePushSubscription({ endpoint: "https://fcm.googleapis.com/x", keys }), { endpoint: "https://fcm.googleapis.com/x", ...keys });
    assert.equal(parsePushSubscription({ endpoint: "https://fcm.googleapis.com/x", keys: { ...keys, auth: "short" } }), null);
    assert.equal(parsePushSubscription({ endpoint: "https://fcm.googleapis.com/x", keys: { ...keys, p256dh: `${"A".repeat(15)}=` } }), null);
    assert.equal(parsePushSubscription({ endpoint: "https://fcm.googleapis.com/x" }), null);
    assert.equal(parsePushSubscription({ endpoint: "http://fcm.googleapis.com/x", keys }), null);
    assert.equal(parsePushSubscription([{ endpoint: "https://fcm.googleapis.com/x", keys }]), null);
    assert.equal(parsePushSubscription(null), null);
    assert.equal(parsePushSubscription({ endpoint: "http://127.0.0.1:1/push", keys }), null, "no test host: still rejected");
});

test("VAPID pair/subject validation", () => {
    const keys = vapid();
    assert.ok(vapidKeyPairMatches(keys.publicKey, keys.privateKey));
    const other = vapid();
    assert.equal(vapidKeyPairMatches(other.publicKey, keys.privateKey), false);
    assert.equal(vapidKeyPairMatches(keys.publicKey, other.privateKey), false);
    assert.equal(vapidKeyPairMatches(keys.publicKey, keys.privateKey.slice(0, -1)), false);
    assert.equal(vapidKeyPairMatches(undefined, keys.privateKey), false);
    assert.equal(vapidKeyPairMatches(`${"A".repeat(64)}B=`, keys.privateKey), false, "padded base64 rejected by pattern");
    assert.ok(isValidVapidSubject("mailto:push@specialgo.net"));
    assert.ok(isValidVapidSubject("https://specialgo.net"));
    for (const bad of ["mailto:no-at-sign", "http://specialgo.net", "https://user:pw@x.net", "https://", `mailto:${"a".repeat(250)}@x.net`, 42, null]) {
        assert.equal(isValidVapidSubject(bad), false, String(bad));
    }
});

test("normalizePushPayload mirrors Render (defaults, control characters, UTF-16 limits)", () => {
    assert.deepEqual(normalizePushPayload(undefined), { title: "Liuyanlin Community", body: "You have a new Community notification.", tag: "community-notification", url: "/community?tab=notification" });
    assert.deepEqual(normalizePushPayload({ title: "  a\u0000b\n\tc  ", body: "x".repeat(600), tag: "", url: "https://evil", iosTitle: "  " }), {
        title: "a b c", body: "x".repeat(500), tag: "community-notification", url: "/community?tab=notification"
    });
    assert.equal(normalizePushPayload({ title: "t".repeat(200) }).title.length, 120);
    assert.equal(normalizePushPayload({ tag: "t".repeat(200) }).tag.length, 120);
    assert.equal(normalizePushPayload([1, 2]).title, "Liuyanlin Community");
    // iosTitle: keeps an emoji pair, drops an orphaned high surrogate at the cut.
    const emoji = "😀";
    const fits = `${"a".repeat(118)}${emoji}`;
    assert.equal(normalizePushPayload({ iosTitle: fits }).iosTitle, fits, "120 UTF-16 units incl. a full pair");
    assert.equal(normalizePushPayload({ iosTitle: `${"a".repeat(119)}${emoji}` }).iosTitle, "a".repeat(119), "orphaned high surrogate at the cut is dropped");
    assert.equal(normalizePushPayload({ iosTitle: `${"a".repeat(119)}x` }).iosTitle?.length, 120);
    assert.equal("iosTitle" in normalizePushPayload({ iosTitle: "\u007f" }), false, "empty after cleaning is omitted");
});

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

test("Delivery: real aes128gcm encryption + VAPID JWT, per-account, newest 50, expired cleanup", async () => {
    await withServer(async ctx => {
        const mock = await startMockPush();
        try {
            const keys = vapid();
            const logs: unknown[][] = [];
            const delivery = createCommunityPushDelivery({
                db: ctx.app.deps.db, webPush, ...keys, subject: SUBJECT,
                extraHosts: [`127.0.0.1:${mock.port}`],
                logger: { ...console, warn: (...a: unknown[]) => logs.push(a), info() {}, log() {} }
            });
            assert.equal(delivery.isConfigured, true);
            const a = await createAccount(ctx, "push-a@example.com", "Alice", "A");
            const b = await createAccount(ctx, "push-b@example.com", "Bob", "B");
            ctx.clock.t += 5_000;
            const first = browserSubscription(mock.origin);
            save(ctx, a.accountId, first);
            const result = await delivery.sendToUser(a.accountId, { title: "好友", body: "你好\u0000朋友", tag: "t-1", iosTitle: "好友" });
            assert.deepEqual(result, { sent: 1, failed: 0, expired: 0, disabled: false });
            assert.equal(mock.received.length, 1);
            const push = mock.received[0];
            assert.equal(push.headers["content-encoding"], "aes128gcm");
            assert.equal(push.headers.ttl, "86400");
            assert.equal(push.headers.urgency, "high");
            assert.equal(Number(push.headers["content-length"]), push.body.length);
            verifyVapidJwt(push.headers.authorization, mock.origin, SUBJECT);
            assert.deepEqual(JSON.parse(push.plaintext), { title: "好友", body: "你好 朋友", tag: "t-1", url: "/community?tab=notification", iosTitle: "好友" });
            assert.deepEqual(logs, []);

            // Other accounts never receive it.
            assert.deepEqual(await delivery.sendToUser(b.accountId, {}), { sent: 0, failed: 0, expired: 0, disabled: false });
            assert.equal(mock.received.length, 1);

            // Each failure mode on its own (one subscription at a time).
            ctx.d1._raw.prepare("DELETE FROM community_push_subscriptions").run();
            const gone = browserSubscription(mock.origin);
            save(ctx, a.accountId, gone);
            mock.status(410);
            assert.deepEqual(await delivery.sendToUser(a.accountId, {}), { sent: 0, failed: 1, expired: 1, disabled: false });
            assert.equal(owner(ctx, gone.endpoint), null, "410 removes the subscription");
            const missing = browserSubscription(mock.origin);
            save(ctx, a.accountId, missing);
            mock.status(404);
            assert.deepEqual(await delivery.sendToUser(a.accountId, {}), { sent: 0, failed: 1, expired: 1, disabled: false });
            assert.equal(owner(ctx, missing.endpoint), null, "404 removes the subscription");
            const broken = browserSubscription(mock.origin);
            save(ctx, a.accountId, broken);
            mock.status(500);
            assert.deepEqual(await delivery.sendToUser(a.accountId, {}), { sent: 0, failed: 1, expired: 0, disabled: false });
            assert.equal(owner(ctx, broken.endpoint), a.accountId, "transient failure keeps the subscription");
            assert.deepEqual(logs, [["Community Web Push delivery failed.", 500]]);

            // Non-allowlisted endpoint already in the table: removed, counted failed.
            const rogue = browserSubscription("http://127.0.0.1:1");
            save(ctx, a.accountId, rogue);
            assert.deepEqual(await delivery.sendToUser(a.accountId, {}), { sent: 1, failed: 1, expired: 0, disabled: false }, "rogue: removed without a request; kept 500-device still sent");
            assert.equal(owner(ctx, rogue.endpoint), null);

            // Only the 50 most recently updated subscriptions are attempted.
            ctx.d1._raw.prepare("DELETE FROM community_push_subscriptions").run();
            const base = Date.parse("2026-12-24T00:00:00Z");
            for (let i = 0; i < 51; i++) save(ctx, a.accountId, browserSubscription(mock.origin), new Date(base + i * 1000).toISOString());
            mock.received.length = 0;
            assert.deepEqual(await delivery.sendToUser(a.accountId, {}), { sent: 50, failed: 0, expired: 0, disabled: false });
            assert.equal(mock.received.length, 50);
            assert.equal(count(ctx), 51, "cap limits sends, not storage");
        } finally {
            await mock.close();
        }
    });
});

test("Delivery: disabled configuration never sends and logs Render's warnings", async () => {
    await withServer(async ctx => {
        const logs: unknown[][] = [];
        const logger = { ...console, warn: (...a: unknown[]) => logs.push(a), info() {}, log() {} };
        const keys = vapid();
        for (const [options, warning] of [
            [{}, null],
            [{ publicKey: keys.publicKey }, "Community Web Push VAPID configuration is incomplete or invalid; delivery is disabled."],
            [{ ...keys, subject: "mailto:nope" }, "Community Web Push VAPID configuration is incomplete or invalid; delivery is disabled."],
            [{ ...keys, subject: "http://x.net" }, "Community Web Push VAPID configuration is incomplete or invalid; delivery is disabled."],
            [{ publicKey: keys.publicKey, privateKey: vapid().privateKey, subject: SUBJECT }, "Community Web Push VAPID configuration is incomplete or invalid; delivery is disabled."]
        ] as const) {
            logs.length = 0;
            const delivery = createCommunityPushDelivery({ db: ctx.app.deps.db, webPush, ...options, logger });
            assert.equal(delivery.isConfigured, false);
            assert.deepEqual(await delivery.sendToUser("acc", { title: "x" }), { sent: 0, failed: 0, expired: 0, disabled: true });
            assert.deepEqual(logs.map(l => l[0]), warning ? [warning] : []);
        }
        // Valid keys whose subject web-push still rejects (it requires https or mailto).
        const delivery = createCommunityPushDelivery({ db: ctx.app.deps.db, webPush, ...keys, subject: SUBJECT, logger });
        assert.equal(delivery.isConfigured, true);
        assert.deepEqual(await delivery.sendToUser("", {}), { sent: 0, failed: 0, expired: 0, disabled: false });
    });
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const PUSH_ENV = (keys = vapid(), extra: Record<string, string> = {}) => ({
    env: {
        RESEND_API_KEY: "re_test", RESEND_FROM_EMAIL: "SpecialGo <no-reply@specialgo.net>", EMAIL_OTP_HMAC_SECRET: "community-sso-test-secret-0123456789abcdef",
        COMMUNITY_VAPID_PUBLIC_KEY: keys.publicKey, COMMUNITY_VAPID_PRIVATE_KEY: keys.privateKey, COMMUNITY_VAPID_SUBJECT: SUBJECT,
        ...extra
    }
});

const noStore = (res: Res) => assert.equal(res.headers.get("cache-control"), "no-store");

test("Routes: auth, Community registration, origin, public key and validation", async () => {
    await withServer(async ctx => {
        const anon = await call(ctx, "GET", COMMUNITY_PUSH_PUBLIC_KEY_PATH, { origin: null });
        assert.equal(anon.status, 401);
        noStore(anon);
        assert.deepEqual(anon.json, { success: false, message: "Unauthenticated" });
        // Unsafe methods without an Origin are refused before the token check (403); with an allowed origin: 401.
        assert.equal((await call(ctx, "POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { origin: null, body: {} })).status, 403);
        assert.equal((await call(ctx, "POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { origin: COMMUNITY_ORIGIN, body: {} })).status, 401);
        assert.equal((await call(ctx, "DELETE", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { origin: COMMUNITY_ORIGIN, body: {} })).status, 401);

        const alice = await createAccount(ctx, "push-routes@example.com", "Alice", "A");
        // A Community session that has not completed Community registration is refused (403);
        // a plain account session carries no Community cookie and is unauthenticated here (401).
        assert.equal((await call(ctx, "GET", COMMUNITY_PUSH_PUBLIC_KEY_PATH, { cookie: alice.cookie, origin: null })).status, 401);
        const unregistered = await ssoLogin(ctx, alice);
        assert.equal((await call(ctx, "GET", COMMUNITY_PUSH_PUBLIC_KEY_PATH, { cookie: unregistered, origin: null })).status, 403);
        assert.equal((await call(ctx, "POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { cookie: unregistered, origin: COMMUNITY_ORIGIN, body: {} })).status, 403);
        const community = await registerCommunity(ctx, alice);
        const publicKey = await call(ctx, "GET", COMMUNITY_PUSH_PUBLIC_KEY_PATH, { cookie: community, origin: null });
        assert.equal(publicKey.status, 200);
        noStore(publicKey);
        assert.equal((publicKey.json as { publicKey: string }).publicKey, ctx.app.deps.env.COMMUNITY_VAPID_PUBLIC_KEY);

        // Cross-site writes are refused by the Community CSRF origin check.
        assert.equal((await call(ctx, "POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { cookie: community, origin: "https://evil.example", body: {} })).status, 403);

        for (const body of [{}, { endpoint: "https://fcm.googleapis.com/x" }, { endpoint: "http://127.0.0.1:1/push", keys: { p256dh: "a".repeat(20), auth: "b".repeat(20) } }, { endpoint: "https://example.com/x", keys: { p256dh: "a".repeat(20), auth: "b".repeat(20) } }]) {
            const res = await call(ctx, "POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { cookie: community, origin: COMMUNITY_ORIGIN, body });
            assert.equal(res.status, 400, JSON.stringify(body));
            assert.deepEqual(res.json, { success: false, message: "The push subscription is invalid." });
        }
        const badDelete = await call(ctx, "DELETE", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { cookie: community, origin: COMMUNITY_ORIGIN, body: { endpoint: "http://example.com/x" } });
        assert.equal(badDelete.status, 400);
        assert.deepEqual(badDelete.json, { success: false, message: "The push endpoint is invalid." });
        assert.equal(count(ctx), 0);
    }, PUSH_ENV());
});

test("Routes: not configured → 503 Render messages; stored data untouched", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "push-off@example.com", "Alice", "A");
        const community = await registerCommunity(ctx, alice);
        const key = await call(ctx, "GET", COMMUNITY_PUSH_PUBLIC_KEY_PATH, { cookie: community, origin: null });
        assert.equal(key.status, 503);
        assert.deepEqual(key.json, { success: false, message: "Browser push is not configured." });
        const post = await call(ctx, "POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { cookie: community, origin: COMMUNITY_ORIGIN, body: { endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "a".repeat(20), auth: "b".repeat(20) } } });
        assert.equal(post.status, 503);
        assert.deepEqual(post.json, { success: false, message: "Browser push is not configured." });
    });
});

test("Routes: upsert ownership, cross-account DELETE isolation and friend-request push end to end", async () => {
    const mock = await startMockPush();
    const background: Promise<unknown>[] = [];
    try {
    await withServer(async ctx => {
        {
            const alice = await createAccount(ctx, "push-own-a@example.com", "Alice", "A");
            const bob = await createAccount(ctx, "push-own-b@example.com", "Bob", "B");
            const aliceC = await registerCommunity(ctx, alice);
            const bobC = await registerCommunity(ctx, bob);
            const sub = browserSubscription(mock.origin);

            const saveA = await call(ctx, "POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { cookie: aliceC, origin: COMMUNITY_ORIGIN, body: sub });
            assert.equal(saveA.status, 200, JSON.stringify(saveA.json));
            assert.deepEqual(saveA.json, { success: true });
            noStore(saveA);
            assert.equal(owner(ctx, sub.endpoint), alice.accountId);

            // Bob cannot delete Alice's subscription; the endpoint still exists.
            const bobDelete = await call(ctx, "DELETE", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { cookie: bobC, origin: COMMUNITY_ORIGIN, body: { endpoint: sub.endpoint } });
            assert.equal(bobDelete.status, 200);
            assert.equal(owner(ctx, sub.endpoint), alice.accountId, "cross-account DELETE is a no-op");

            // Bob's own device: Alice's friend request is delivered to the recipient only.
            const bobSub = browserSubscription(mock.origin);
            assert.equal((await call(ctx, "POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { cookie: bobC, origin: COMMUNITY_ORIGIN, body: bobSub })).status, 200);
            const sent = await call(ctx, "POST", "/api/community/friend-requests", { cookie: aliceC, origin: COMMUNITY_ORIGIN, body: { recipientHandle: bob.username } });
            assert.equal(sent.status, 201, JSON.stringify(sent.json));
            // Delivery is fire-and-forget (Render's triggerFriendPush), so wait for the mock.
            const deadline = Date.now() + 5000;
            while (!mock.received.some(r => r.path.endsWith(sub.keys.auth)) && Date.now() < deadline) await new Promise(r => setTimeout(r, 25));
            const got = mock.received.filter(r => r.path.endsWith(bobSub.keys.auth));
            assert.equal(got.length, 1, JSON.stringify(got));
            assert.equal(mock.received.filter(r => r.path.endsWith(sub.keys.auth)).length, 0, "requester's device gets nothing");
            const payload = JSON.parse(got[0].plaintext) as Record<string, unknown>;
            assert.equal(payload.title, "Liuyanlin Community");
            assert.equal(typeof payload.body, "string");
            assert.ok((payload.body as string).includes(alice.username) || (payload.body as string).includes("Alice"), payload.body as string);
            assert.equal(payload.url, "/community?tab=notification");
            assert.match(String(payload.tag), /^community-friend-/);
            assert.equal(typeof payload.iosTitle, "string", "friend pushes carry the localized iOS title");
            verifyVapidJwt(got[0].headers.authorization, mock.origin, SUBJECT);

            // Re-saving the same endpoint as Bob moves ownership (Render's ON CONFLICT(endpoint) semantics).
            ctx.clock.t += 1_000;
            assert.equal((await call(ctx, "POST", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { cookie: bobC, origin: COMMUNITY_ORIGIN, body: sub })).status, 200);
            assert.equal(owner(ctx, sub.endpoint), bob.accountId);
            assert.equal(count(ctx), 2);

            // Now Bob's delete removes both; unknown endpoints still answer 200 like Render.
            assert.equal((await call(ctx, "DELETE", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { cookie: bobC, origin: COMMUNITY_ORIGIN, body: { endpoint: sub.endpoint } })).status, 200);
            assert.equal((await call(ctx, "DELETE", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { cookie: bobC, origin: COMMUNITY_ORIGIN, body: { endpoint: bobSub.endpoint } })).status, 200);
            assert.equal(count(ctx), 0);
            assert.equal((await call(ctx, "DELETE", COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, { cookie: bobC, origin: COMMUNITY_ORIGIN, body: { endpoint: sub.endpoint } })).status, 200);
        }
    }, { ...PUSH_ENV(vapid(), { COMMUNITY_PUSH_TEST_HOSTS: `127.0.0.1:${mock.port}` }), waitUntil: (p: Promise<unknown>) => background.push(p) });
    // Workers keep fire-and-forget delivery alive via ctx.waitUntil; it must be registered.
    assert.equal(background.length >= 1, true, "friend push registered with waitUntil");
    assert.deepEqual(await Promise.all(background), background.map(() => ({ sent: 1, failed: 0, expired: 0, disabled: false })));
    } finally {
        await mock.close();
    }
});

test("Routes: diagnostics window, Chrome/Android filter and per-username rate limit", async () => {
    const keys = vapid();
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "push-diag@example.com", "Alice", "A");
        const community = await registerCommunity(ctx, alice);
        ctx.d1._raw.prepare("UPDATE community_push_subscriptions SET updated_at = ?").run(new Date().toISOString());
        const diag = (body: Record<string, unknown>, ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36") =>
            fetch(`${ctx.base}${COMMUNITY_PUSH_DIAGNOSTICS_PATH}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: COMMUNITY_ORIGIN, Cookie: community, "User-Agent": ua, "X-Forwarded-For": "203.0.113.9" }, body: JSON.stringify(body) });
        // Render's window ended on 2026-12-22; START is later, so this is a 200 no-op even with an invalid body.
        assert.ok(ctx.clock.t >= COMMUNITY_PUSH_DIAGNOSTICS_END);
        assert.equal((await diag({ garbage: true })).status, 200);
        assert.equal((await call(ctx, "POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { cookie: "", origin: null, body: {} })).status, 403, "no Origin on an unsafe method");
        assert.equal((await call(ctx, "POST", COMMUNITY_PUSH_DIAGNOSTICS_PATH, { cookie: "", origin: COMMUNITY_ORIGIN, body: {} })).status, 401);
        ctx.clock.t = COMMUNITY_PUSH_DIAGNOSTICS_END - 120_000;
        const logs: unknown[][] = [];
        const info = ctx.app.deps.logger.info;
        ctx.app.deps.logger.info = (...a: unknown[]) => logs.push(a);
        try {
            assert.equal((await diag({ stage: "setup", outcome: "failed" })).status, 200);
            assert.equal((await diag({ stage: "setup", outcome: "failed", extra: 1 })).status, 400);
            assert.equal((await diag({ stage: "nope", outcome: "failed" })).status, 400);
            assert.equal((await diag({ stage: "setup", outcome: "failed", detail: "HTTP_200\n" })).status, 400);
            assert.equal((await diag({ stage: "setup", outcome: "failed", detail: "HTTP_503" })).status, 200);
            assert.equal((await diag({ stage: "push_manager_subscribe", outcome: "failed", detail: "AbortNoActiveWorker" })).status, 200);
            assert.equal((await diag({ stage: "android_key_inspect", outcome: "failed", detail: "KeyValid" })).status, 400);
            assert.equal((await diag({ stage: "setup", outcome: "failed" }, "Mozilla/5.0 (Windows NT 10.0; rv:120.0) Gecko/20100101 Firefox/120.0")).status, 200, "non-Chrome ignored");
            for (let i = 0; i < 25; i++) assert.equal((await diag({ stage: "setup", outcome: "started" })).status, 200);
            assert.deepEqual(logs.map(l => l[0]), [
                "Community push diagnostic: setup failed",
                "Community push diagnostic: setup failed HTTP_503",
                "Community push diagnostic: push_manager_subscribe failed AbortNoActiveWorker",
                ...Array.from({ length: 17 }, () => "Community push diagnostic: setup started")
            ], "20 per minute per username, nothing logged for invalid/ignored reports");
            ctx.clock.t += 60_000;
            logs.length = 0;
            assert.equal((await diag({ stage: "setup", outcome: "started" })).status, 200);
            assert.equal(logs.length, 1, "window resets after 60 s");
        } finally {
            ctx.app.deps.logger.info = info;
        }
    }, PUSH_ENV(keys));
});
