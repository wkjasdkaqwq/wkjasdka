const test = require("node:test");
const assert = require("node:assert/strict");
const { createECDH } = require("node:crypto");
const { createCommunityPushDelivery } = require("./community-push-delivery");
const {
    COMMUNITY_FRIEND_REQUESTS_PATH,
    FRIEND_REQUEST_RATE_LIMIT,
    accountPair,
    parseCommunityHandle,
    registerCommunityFriendRequestRoutes
} = require("./community-friend-requests");

const REQUESTER = "alice";
const RECIPIENT = "bob";
const CREATED_AT = "2026-12-20T12:00:00.000Z";
const FRIEND_PUSH_CASES = [
    ["en", "Alice A sent you a friend request.", "Friend request", "You and Alice A are now friends.", "Friend request accepted"],
    ["zh-cn", "Alice A 向你发送了好友请求。", "好友请求", "你和 Alice A 已成为好友。", "好友请求已接受"],
    ["zh-hk", "Alice A 向你發送了好友請求。", "好友請求", "你和 Alice A 現在已成為好友。", "好友請求已接受"],
    ["zh-mo", "Alice A 向你發送了好友請求。", "好友請求", "你和 Alice A 現在已成為好友。", "好友請求已接受"],
    ["zh-tw", "Alice A 向你送出了好友請求。", "好友請求", "你和 Alice A 現在已成為好友。", "好友請求已接受"],
    ["fr", "Alice A vous a envoyé une demande d’amitié.", "Demande d’amitié", "Vous et Alice A êtes désormais amis.", "Demande d’amitié acceptée"],
    ["de", "Alice A hat dir eine Freundschaftsanfrage gesendet.", "Freundschaftsanfrage", "Du und Alice A seid jetzt befreundet.", "Freundschaftsanfrage angenommen"],
    ["ru", "Alice A отправил(-а) вам запрос в друзья.", "Запрос в друзья", "Вы с Alice A теперь друзья.", "Запрос в друзья принят"]
];

function createHarness(options = {}) {
    const routes = new Map();
    const statements = [];
    const pushNotifications = [];
    const profiles = options.profiles || [
        { username: REQUESTER, handle: "alice-community", nickname: "Alice A", preferred_locale: "en" },
        { username: RECIPIENT, handle: "bob-community", nickname: "Bob B", preferred_locale: options.recipientLocale === undefined ? "en" : options.recipientLocale }
    ];
    const guard = options.guard || ((_req, _res, next) => next());
    const state = {
        existing: options.existing ? { ...options.existing } : null,
        recentCount: options.recentCount || 0,
        committed: false,
        rolledBack: false,
        released: false,
        lockKeys: []
    };
    const client = {
        async query(sql, values = []) {
            statements.push({ sql, values, source: "client" });
            if (sql === "BEGIN") return { rows: [] };
            if (sql === "COMMIT") { state.committed = true; return { rows: [] }; }
            if (sql === "ROLLBACK") { state.rolledBack = true; return { rows: [] }; }
            if (sql.includes("pg_advisory_xact_lock")) {
                state.lockKeys.push(values[0]);
                return { rows: [] };
            }
            if (sql.includes("FROM community_friend_requests") && sql.includes("FOR UPDATE")) {
                return { rows: state.existing ? [{ ...state.existing }] : [] };
            }
            if (sql.includes("COUNT(*)::int AS request_count")) {
                return { rows: [{ request_count: state.recentCount }] };
            }
            if (sql.includes("SET status = 'accepted'")) {
                state.existing = { ...state.existing, status: "accepted" };
                return { rowCount: 1, rows: [{ ...state.existing }] };
            }
            if (sql.includes("SET status = 'declined'")) {
                state.existing = { ...state.existing, status: "declined" };
                return { rowCount: 1, rows: [{ ...state.existing }] };
            }
            if (sql.includes("DELETE FROM community_friend_requests")) {
                if (options.failRemove) throw new Error("simulated friendship removal failure");
                const removed = state.existing?.status === "accepted"
                    || (state.existing?.status === "pending" && state.existing.requester_username === values[2]);
                if (removed) state.existing = null;
                return { rowCount: removed ? 1 : 0, rows: removed ? [{ id: "request-accepted" }] : [] };
            }
            if (sql.includes("SET requester_username = $3, status = 'pending'")) {
                state.existing = {
                    id: state.existing.id,
                    user_a: values[0],
                    user_b: values[1],
                    requester_username: values[2],
                    status: "pending",
                    created_at: CREATED_AT
                };
                return { rowCount: 1, rows: [{ ...state.existing }] };
            }
            if (sql.includes("INSERT INTO community_friend_requests")) {
                if (options.failInsert) throw new Error("simulated insert failure");
                state.existing = {
                    id: "request-1",
                    user_a: values[0],
                    user_b: values[1],
                    requester_username: values[2],
                    status: "pending",
                    created_at: CREATED_AT
                };
                return { rowCount: 1, rows: [{ ...state.existing }] };
            }
            throw new Error(`Unexpected client SQL: ${sql}`);
        },
        release() { state.released = true; }
    };
    const pool = {
        async query(sql, values = []) {
            statements.push({ sql, values, source: "pool" });
            if (sql.includes("WITH friend_events AS")) {
                return { rowCount: options.notifications?.length || 0, rows: options.notifications || [] };
            }
            if (sql.includes("FROM community_friend_requests request") && sql.includes("request.status = 'accepted'")) {
                return { rowCount: options.friends?.length || 0, rows: options.friends || [] };
            }
            if (sql.includes("FROM community_profiles recipient")) {
                const recipientHandle = String(values[0]).toLocaleLowerCase();
                const requesterUsername = values[1];
                const recipient = profiles.find(profile => profile.handle.toLocaleLowerCase() === recipientHandle);
                if (!recipient) return { rowCount: 0, rows: [] };
                const requester = profiles.find(profile => profile.username === requesterUsername);
                return {
                    rowCount: 1,
                    rows: [{
                        recipient_username: recipient.username,
                        recipient_handle: recipient.handle,
                        recipient_locale: recipient.preferred_locale,
                        requester_username: requester?.username || null,
                        requester_display_name: requester?.nickname || requester?.handle || requester?.username || null
                    }]
                };
            }
            throw new Error(`Unexpected pool SQL: ${sql}`);
        },
        async connect() { return client; }
    };
    const app = {
        get(path, ...handlers) { routes.set(`GET ${path}`, handlers); },
        post(path, ...handlers) { routes.set(`POST ${path}`, handlers); }
    };
    let initializationCount = 0;
    registerCommunityFriendRequestRoutes(app, {
        pool,
        ensureDatabaseInitialized: async () => { initializationCount += 1; },
        requireRegisteredCommunitySession: guard,
        sendPushNotification: options.sendPushNotification || ((username, payload) => {
            pushNotifications.push({ username, payload });
        })
    });

    async function call({ body = { recipientHandle: "bob-community" }, username = REQUESTER } = {}) {
        const response = {
            statusCode: 200,
            headers: {},
            body: undefined,
            set(name, value) { this.headers[name] = value; return this; },
            status(code) { this.statusCode = code; return this; },
            json(value) { this.body = value; return this; }
        };
        const request = { method: "POST", path: COMMUNITY_FRIEND_REQUESTS_PATH, body, communitySession: { username } };
        const handlers = routes.get(`POST ${COMMUNITY_FRIEND_REQUESTS_PATH}`);
        assert.ok(handlers, "friend-request endpoint should be mounted");
        const handler = handlers[handlers.length - 1];
        await new Promise((resolve, reject) => {
            try {
                handlers[0](request, response, () => Promise.resolve(handler(request, response)).then(resolve, reject));
            } catch (error) { reject(error); }
        });
        return response;
    }

    async function callNotifications({ username = REQUESTER } = {}) {
        const response = {
            statusCode: 200,
            headers: {},
            body: undefined,
            set(name, value) { this.headers[name] = value; return this; },
            status(code) { this.statusCode = code; return this; },
            json(value) { this.body = value; return this; }
        };
        const request = { method: "GET", path: COMMUNITY_FRIEND_REQUESTS_PATH, communitySession: { username } };
        const handlers = routes.get(`GET ${COMMUNITY_FRIEND_REQUESTS_PATH}`);
        assert.ok(handlers, "friend-notifications endpoint should be mounted");
        const handler = handlers[handlers.length - 1];
        await new Promise((resolve, reject) => {
            try {
                handlers[0](request, response, () => Promise.resolve(handler(request, response)).then(resolve, reject));
            } catch (error) { reject(error); }
        });
        return response;
    }

    return { call, callNotifications, routes, guard, statements, state, pushNotifications, get initializationCount() { return initializationCount; } };
}

test("friend-request handles are normalized and reject malformed values", () => {
    assert.equal(parseCommunityHandle("  Ａlice_01  "), "Alice_01");
    assert.equal(parseCommunityHandle(""), null);
    assert.equal(parseCommunityHandle("../bob"), null);
    assert.equal(parseCommunityHandle("a".repeat(129)), null);
    assert.equal(parseCommunityHandle(["bob"]), null);
    assert.equal(FRIEND_REQUEST_RATE_LIMIT, 20);
});

test("account pairs use UTF-8 byte ordering without NULs", () => {
    assert.deepEqual(accountPair("𐐀", "中"), ["中", "𐐀"]);
    assert.deepEqual(accountPair("alice", "bob"), ["alice", "bob"]);
});

test("friend-request route is mounted behind the registered Community session guard", () => {
    const guard = () => {};
    const routes = new Map();
    const app = {
        get(path, ...handlers) { routes.set(`GET ${path}`, handlers); },
        post(path, ...handlers) { routes.set(`POST ${path}`, handlers); }
    };
    registerCommunityFriendRequestRoutes(app, {
        pool: {}, ensureDatabaseInitialized: async () => {}, requireRegisteredCommunitySession: guard
    });
    assert.equal(routes.get(`GET ${COMMUNITY_FRIEND_REQUESTS_PATH}`)[0], guard);
    assert.equal(routes.get(`POST ${COMMUNITY_FRIEND_REQUESTS_PATH}`)[0], guard);
});

test("friend notifications return incoming requests and accepted friendships for the signed-in account", async () => {
    const harness = createHarness({ notifications: [
        {
            id: "incoming-1", status: "pending", other_username: RECIPIENT,
            other_handle: "bob-community", other_display_name: "Bob B", notification_at: CREATED_AT
        },
        {
            id: "accepted-1", status: "accepted", other_username: "carol",
            other_handle: "carol-community", other_display_name: "Carol C", notification_at: "2026-12-20T13:00:00.000Z"
        }
    ], friends: [
        { id: "accepted-1", other_username: "carol", other_handle: "carol-community", other_display_name: "Carol C" }
    ] });
    const response = await harness.callNotifications();
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["Cache-Control"], "no-store");
    assert.deepEqual(response.body, {
        success: true,
        notifications: [
            {
                id: "incoming-1", type: "incoming_request", status: "pending", username: RECIPIENT,
                handle: "bob-community", displayName: "Bob B", createdAt: CREATED_AT
            },
            {
                id: "accepted-1", type: "friend_accepted", status: "accepted", username: "carol",
                handle: "carol-community", displayName: "Carol C", createdAt: "2026-12-20T13:00:00.000Z"
            }
        ],
        friends: [{ id: "accepted-1", username: "carol", handle: "carol-community", displayName: "Carol C" }]
    });
    const query = harness.statements.find(item => item.sql.includes("WITH friend_events AS"));
    assert.deepEqual(query.values, [REQUESTER]);
    assert.match(query.sql, /request\.requester_username <> \$1/);
    assert.match(query.sql, /request\.status = 'accepted'/);
    assert.match(query.sql, /LIMIT 50/);
    const friendsQuery = harness.statements.find(item => item.sql.includes("request.status = 'accepted'"));
    assert.deepEqual(friendsQuery.values, [REQUESTER]);
    assert.match(friendsQuery.sql, /CASE WHEN request\.user_a = \$1 THEN request\.user_b ELSE request\.user_a END/);
    assert.equal(harness.initializationCount, 1);
});

test("accepted friend lists resolve the other account from either side of the friendship", async () => {
    const harness = createHarness({ friends: [
        { id: "accepted-1", other_username: REQUESTER, other_handle: "alice-community", other_display_name: "Alice A" }
    ] });
    const response = await harness.callNotifications({ username: RECIPIENT });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body.friends, [{
        id: "accepted-1", username: REQUESTER, handle: "alice-community", displayName: "Alice A"
    }]);
    const friendsQuery = harness.statements.find(item => item.sql.includes("request.status = 'accepted'"));
    assert.deepEqual(friendsQuery.values, [RECIPIENT]);
});

test("friend notifications reject an absent Community session before querying the database", async () => {
    const harness = createHarness();
    const response = await harness.callNotifications({ username: null });
    assert.equal(response.statusCode, 401);
    assert.equal(response.headers["Cache-Control"], "no-store");
    assert.equal(harness.statements.length, 0);
});

test("invalid recipient handles are rejected before database access", async () => {
    const harness = createHarness();
    const response = await harness.call({ body: { recipientHandle: "../bob" } });
    assert.equal(response.statusCode, 400);
    assert.equal(response.headers["Cache-Control"], "no-store");
    assert.equal(harness.statements.length, 0);
});

test("self-requests, missing profiles, and unregistered requester profiles are rejected", async () => {
    const selfHarness = createHarness({ profiles: [{ username: REQUESTER, handle: "alice-community" }] });
    const self = await selfHarness.call({ body: { recipientHandle: "alice-community" } });
    assert.equal(self.statusCode, 400);
    assert.equal(selfHarness.statements.some(item => item.sql.includes("BEGIN")), false);

    const missingHarness = createHarness();
    const missing = await missingHarness.call({ body: { recipientHandle: "missing" } });
    assert.equal(missing.statusCode, 404);
    assert.equal(missingHarness.statements.some(item => item.sql.includes("BEGIN")), false);

    const noRequesterProfileHarness = createHarness({ profiles: [{ username: RECIPIENT, handle: "bob-community" }] });
    const unavailable = await noRequesterProfileHarness.call();
    assert.equal(unavailable.statusCode, 409);
    assert.equal(noRequesterProfileHarness.statements.some(item => item.sql.includes("BEGIN")), false);
});

test("a request persists under the authenticated account, not a body-supplied sender", async () => {
    const harness = createHarness();
    const response = await harness.call({ body: { recipientHandle: "bob-community", requesterUsername: "mallory" } });
    assert.equal(response.statusCode, 201);
    assert.equal(response.headers["Cache-Control"], "no-store");
    assert.deepEqual(response.body, {
        success: true,
        status: "pending",
        outcome: "sent",
        request: {
            id: "request-1",
            status: "pending",
            recipientHandle: "bob-community",
            createdAt: CREATED_AT
        }
    });
    assert.equal(harness.state.existing.requester_username, REQUESTER);
    assert.deepEqual(harness.state.lockKeys.length, 2);
    assert.ok(harness.state.lockKeys.every(key => !key.includes("\u0000")));
    assert.equal(harness.state.committed, true);
    assert.equal(harness.state.rolledBack, false);
    assert.equal(harness.state.released, true);
    assert.deepEqual(harness.pushNotifications, [{
        username: RECIPIENT,
        payload: {
            title: "Liuyanlin Community",
            body: "Alice A sent you a friend request.",
            iosTitle: "Friend request",
            tag: "community-friend-request-1",
            url: "/community?tab=notification"
        }
    }]);
    const lookup = harness.statements.find(item => item.sql.includes("FROM community_profiles recipient"));
    assert.deepEqual(lookup.values, ["bob-community", REQUESTER]);
    const insert = harness.statements.find(item => item.sql.includes("INSERT INTO community_friend_requests"));
    assert.deepEqual(insert.values, [REQUESTER, RECIPIENT, REQUESTER]);
    assert.equal(harness.initializationCount, 1);
});

test("friend-request push iOS title and body use the recipient's saved Community locale", async () => {
    for (const [recipientLocale, expectedBody, expectedIosTitle] of FRIEND_PUSH_CASES) {
        const harness = createHarness({ recipientLocale });
        assert.equal((await harness.call()).statusCode, 201);
        assert.equal(harness.pushNotifications[0].username, RECIPIENT);
        assert.equal(harness.pushNotifications[0].payload.title, "Liuyanlin Community", `${recipientLocale} title`);
        assert.equal(harness.pushNotifications[0].payload.body, expectedBody, `${recipientLocale} body`);
        assert.equal(harness.pushNotifications[0].payload.iosTitle, expectedIosTitle, `${recipientLocale} iOS title`);
    }
});

test("repeating an outgoing pending request is idempotent", async () => {
    const harness = createHarness({ existing: {
        id: "request-existing", user_a: REQUESTER, user_b: RECIPIENT,
        requester_username: REQUESTER, status: "pending", created_at: CREATED_AT
    } });
    const response = await harness.call();
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.outcome, "already_pending");
    assert.equal(response.body.status, "pending");
    assert.equal(harness.pushNotifications.length, 0);
    assert.equal(harness.statements.some(item => item.sql.includes("INSERT INTO community_friend_requests")), false);
    assert.equal(harness.state.committed, true);
});

test("a reverse pending request is accepted when the recipient adds the requester", async () => {
    const harness = createHarness({ existing: {
        id: "request-reverse", user_a: REQUESTER, user_b: RECIPIENT,
        requester_username: RECIPIENT, status: "pending", created_at: CREATED_AT
    } });
    const response = await harness.call();
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.status, "accepted");
    assert.equal(response.body.outcome, "accepted");
    assert.equal(harness.state.existing.status, "accepted");
    assert.deepEqual(harness.pushNotifications, [{
        username: RECIPIENT,
        payload: {
            title: "Liuyanlin Community",
            body: "You and Alice A are now friends.",
            iosTitle: "Friend request accepted",
            tag: "community-friend-request-reverse",
            url: "/community?tab=notification"
        }
    }]);
    assert.ok(harness.statements.some(item => item.sql.includes("SET status = 'accepted'")));
    assert.equal(harness.statements.some(item => item.sql.includes("COUNT(*)::int AS request_count")), false);
});

test("friend-accepted push iOS title and body use the original requester's saved Community locale", async () => {
    for (const [recipientLocale, , , expectedBody, expectedIosTitle] of FRIEND_PUSH_CASES) {
        const harness = createHarness({ recipientLocale, existing: {
            id: "request-reverse", user_a: REQUESTER, user_b: RECIPIENT,
            requester_username: RECIPIENT, status: "pending", created_at: CREATED_AT
        } });
        assert.equal((await harness.call()).statusCode, 200);
        assert.equal(harness.pushNotifications[0].username, RECIPIENT);
        assert.equal(harness.pushNotifications[0].payload.title, "Liuyanlin Community", `${recipientLocale} title`);
        assert.equal(harness.pushNotifications[0].payload.body, expectedBody, `${recipientLocale} body`);
        assert.equal(harness.pushNotifications[0].payload.iosTitle, expectedIosTitle, `${recipientLocale} iOS title`);
    }
});

test("localized friend events pass through push delivery to every subscription", async () => {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const subscriptions = [
        { endpoint: "https://fcm.googleapis.com/send/android", p256dh: "p1", auth: "a1" },
        { endpoint: "https://web.push.apple.com/send/ios", p256dh: "p2", auth: "a2" }
    ];
    const sends = [];
    const pending = [];
    const delivery = createCommunityPushDelivery({
        pool: { async query(sql, params) {
            assert.match(sql, /FROM community_push_subscriptions/);
            assert.deepEqual(params, [RECIPIENT]);
            return { rows: subscriptions };
        } },
        webPush: {
            setVapidDetails() {},
            async sendNotification(subscription, payload) { sends.push({ subscription, payload: JSON.parse(payload) }); }
        },
        publicKey: ecdh.getPublicKey().toString("base64url"),
        privateKey: Buffer.from(ecdh.getPrivateKey().toString("hex").padStart(64, "0"), "hex").toString("base64url"),
        subject: "mailto:push@example.test"
    });
    assert.equal(delivery.isConfigured, true);

    for (const accepted of [false, true]) {
        sends.length = 0;
        pending.length = 0;
        const harness = createHarness({ recipientLocale: "zh-cn", existing: accepted ? {
            id: "request-reverse", user_a: REQUESTER, user_b: RECIPIENT,
            requester_username: RECIPIENT, status: "pending", created_at: CREATED_AT
        } : null, sendPushNotification(username, payload) {
            const result = delivery.sendToUser(username, payload);
            pending.push(result);
            return result;
        } });
        assert.equal((await harness.call()).statusCode, accepted ? 200 : 201);
        assert.deepEqual(await Promise.all(pending), [{ sent: 2, failed: 0, expired: 0, disabled: false }]);
        assert.deepEqual(sends.map(send => send.subscription.endpoint), subscriptions.map(item => item.endpoint));
        for (const send of sends) {
            assert.deepEqual(send.payload, {
                title: "Liuyanlin Community",
                body: accepted ? "你和 Alice A 已成为好友。" : "Alice A 向你发送了好友请求。",
                iosTitle: accepted ? "好友请求已接受" : "好友请求",
                tag: accepted ? "community-friend-request-reverse" : "community-friend-request-1",
                url: "/community?tab=notification"
            });
        }
    }
});

test("friend push titles and bodies share locale normalization and English fallback for both events", async () => {
    const cases = [
        [" ZH_CN ", FRIEND_PUSH_CASES[1]],
        ["Fr", FRIEND_PUSH_CASES[5]],
        ["fr-FR", FRIEND_PUSH_CASES[0]],
        ["", FRIEND_PUSH_CASES[0]],
        [null, FRIEND_PUSH_CASES[0]],
        [42, FRIEND_PUSH_CASES[0]],
        ["constructor", FRIEND_PUSH_CASES[0]],
        ["__proto__", FRIEND_PUSH_CASES[0]]
    ];
    for (const [recipientLocale, [, requestBody, requestTitle, acceptedBody, acceptedTitle]] of cases) {
        for (const accepted of [false, true]) {
            const harness = createHarness({ recipientLocale, existing: accepted ? {
                id: "request-reverse", user_a: REQUESTER, user_b: RECIPIENT,
                requester_username: RECIPIENT, status: "pending", created_at: CREATED_AT
            } : null });
            const response = await harness.call();
            assert.equal(response.statusCode, accepted ? 200 : 201, `${recipientLocale} status`);
            const { username, payload } = harness.pushNotifications[0];
            assert.equal(username, RECIPIENT);
            assert.equal(payload.title, "Liuyanlin Community");
            assert.equal(payload.body, accepted ? acceptedBody : requestBody, `${recipientLocale} body`);
            assert.equal(payload.iosTitle, accepted ? acceptedTitle : requestTitle, `${recipientLocale} iOS title`);
        }
    }
});

test("an incoming friend request can be declined by its recipient", async () => {
    const harness = createHarness({ existing: {
        id: "request-incoming", user_a: REQUESTER, user_b: RECIPIENT,
        requester_username: RECIPIENT, status: "pending", created_at: CREATED_AT
    } });
    const response = await harness.call({ username: REQUESTER, body: { recipientHandle: "bob-community", action: "decline" } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.status, "declined");
    assert.equal(response.body.outcome, "declined");
    assert.equal(harness.state.existing.status, "declined");
    assert.equal(harness.state.committed, true);
    assert.equal(harness.state.rolledBack, false);
    const update = harness.statements.find(item => item.sql.includes("SET status = 'declined'"));
    assert.deepEqual(update.values, ["request-incoming", REQUESTER]);
});

test("a user cannot decline an outgoing or nonexistent friend request", async () => {
    const outgoingHarness = createHarness({ existing: {
        id: "request-outgoing", user_a: REQUESTER, user_b: RECIPIENT,
        requester_username: REQUESTER, status: "pending", created_at: CREATED_AT
    } });
    const outgoing = await outgoingHarness.call({ body: { recipientHandle: "bob-community", action: "decline" } });
    assert.equal(outgoing.statusCode, 409);
    assert.equal(outgoingHarness.state.rolledBack, true);
    assert.equal(outgoingHarness.statements.some(item => item.sql.includes("SET status = 'declined'")), false);

    const missingHarness = createHarness();
    const missing = await missingHarness.call({ body: { recipientHandle: "bob-community", action: "decline" } });
    assert.equal(missing.statusCode, 409);
    assert.equal(missingHarness.state.rolledBack, true);
});

test("either participant can remove an accepted friendship under the pair lock", async () => {
    const harness = createHarness({ existing: {
        id: "request-accepted", user_a: REQUESTER, user_b: RECIPIENT,
        requester_username: REQUESTER, status: "accepted", created_at: CREATED_AT
    } });
    const response = await harness.call({ body: { recipientHandle: "bob-community", action: "remove" } });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { success: true, status: "removed", outcome: "removed" });
    assert.equal(harness.state.existing, null);
    assert.equal(harness.state.committed, true);
    assert.equal(harness.state.rolledBack, false);
    assert.equal(harness.state.lockKeys.length, 2);
    const deletion = harness.statements.find(item => item.sql.includes("DELETE FROM community_friend_requests"));
    assert.deepEqual(deletion.values, ["request-accepted", "accepted", REQUESTER]);
    assert.match(deletion.sql, /status = \$2/);
    assert.match(deletion.sql, /\$2 = 'accepted' OR requester_username = \$3/);

    const otherSide = createHarness({ existing: {
        id: "request-accepted", user_a: REQUESTER, user_b: RECIPIENT,
        requester_username: REQUESTER, status: "accepted", created_at: CREATED_AT
    } });
    const reciprocal = await otherSide.call({ username: RECIPIENT, body: { recipientHandle: "alice-community", action: "remove" } });
    assert.equal(reciprocal.statusCode, 200);
    assert.equal(otherSide.state.existing, null);
});

test("the original requester can cancel an outgoing pending request", async () => {
    const harness = createHarness({ existing: {
        id: "request-pending", user_a: REQUESTER, user_b: RECIPIENT,
        requester_username: REQUESTER, status: "pending", created_at: CREATED_AT
    } });
    const response = await harness.call({ body: { recipientHandle: "bob-community", action: "remove" } });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { success: true, status: "removed", outcome: "removed" });
    assert.equal(harness.state.existing, null);
    assert.equal(harness.state.committed, true);
    const deletion = harness.statements.find(item => item.sql.includes("DELETE FROM community_friend_requests"));
    assert.deepEqual(deletion.values, ["request-pending", "pending", REQUESTER]);
    assert.match(deletion.sql, /requester_username = \$3/);

    const recipientAttempt = createHarness({ existing: {
        id: "request-pending", user_a: REQUESTER, user_b: RECIPIENT,
        requester_username: REQUESTER, status: "pending", created_at: CREATED_AT
    } });
    const rejected = await recipientAttempt.call({
        username: RECIPIENT,
        body: { recipientHandle: "alice-community", action: "remove" }
    });
    assert.equal(rejected.statusCode, 409);
    assert.equal(recipientAttempt.state.rolledBack, true);
    assert.equal(recipientAttempt.statements.some(item => item.sql.includes("DELETE FROM community_friend_requests")), false);
});

test("a user cannot remove a nonexistent or pending friendship", async () => {
    for (const existing of [null, {
        id: "request-pending", user_a: REQUESTER, user_b: RECIPIENT,
        requester_username: RECIPIENT, status: "pending", created_at: CREATED_AT
    }]) {
        const harness = createHarness({ existing });
        const response = await harness.call({ body: { recipientHandle: "bob-community", action: "remove" } });
        assert.equal(response.statusCode, 409);
        assert.equal(response.body.success, false);
        assert.equal(harness.state.rolledBack, true);
        assert.equal(harness.statements.some(item => item.sql.includes("DELETE FROM community_friend_requests")), false);
    }
});

test("friendship removal database failures roll back", async () => {
    const harness = createHarness({ failRemove: true, existing: {
        id: "request-accepted", user_a: REQUESTER, user_b: RECIPIENT,
        requester_username: REQUESTER, status: "accepted", created_at: CREATED_AT
    } });
    const response = await harness.call({ body: { recipientHandle: "bob-community", action: "remove" } });
    assert.equal(response.statusCode, 503);
    assert.match(response.body.message, /friendship could not be removed/i);
    assert.equal(harness.state.rolledBack, true);
    assert.equal(harness.state.committed, false);
});

test("an existing accepted relationship is returned without a new request", async () => {
    const harness = createHarness({ existing: {
        id: "request-accepted", user_a: REQUESTER, user_b: RECIPIENT,
        requester_username: REQUESTER, status: "accepted", created_at: CREATED_AT
    } });
    const response = await harness.call();
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.status, "accepted");
    assert.equal(response.body.outcome, "already_friends");
    assert.equal(harness.statements.some(item => item.sql.includes("INSERT INTO community_friend_requests")), false);
});

test("a sender exceeding the hourly request limit is rate limited and rolled back", async () => {
    const harness = createHarness({ recentCount: 20 });
    const response = await harness.call();
    assert.equal(response.statusCode, 429);
    assert.equal(response.headers["Retry-After"], "3600");
    assert.equal(response.body.success, false);
    assert.equal(harness.state.rolledBack, true);
    assert.equal(harness.state.committed, false);
    assert.equal(harness.statements.some(item => item.sql.includes("INSERT INTO community_friend_requests")), false);
});

test("database write failures roll back and return a service error", async () => {
    const harness = createHarness({ failInsert: true });
    const response = await harness.call();
    assert.equal(response.statusCode, 503);
    assert.equal(response.body.success, false);
    assert.equal(harness.state.rolledBack, true);
    assert.equal(harness.state.committed, false);
    assert.equal(harness.state.released, true);
});
