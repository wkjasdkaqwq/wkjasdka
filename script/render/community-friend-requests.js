const COMMUNITY_FRIEND_REQUESTS_PATH = "/api/community/friend-requests";
const FRIEND_REQUEST_RATE_LIMIT = 20;
const FRIEND_REQUEST_RATE_WINDOW_SQL = "INTERVAL '1 hour'";
const FRIEND_REQUEST_STATUSES = new Set(["pending", "accepted", "declined"]);
const COMMUNITY_PUSH_TITLE = "Liuyanlin Community";
const FRIEND_PUSH_MESSAGES = Object.freeze({
    en: {
        request: "{name} sent you a friend request.", accepted: "You and {name} are now friends.",
        requestTitle: "Friend request", acceptedTitle: "Friend request accepted"
    },
    "zh-cn": {
        request: "{name} 向你发送了好友请求。", accepted: "你和 {name} 已成为好友。",
        requestTitle: "好友请求", acceptedTitle: "好友请求已接受"
    },
    "zh-hk": {
        request: "{name} 向你發送了好友請求。", accepted: "你和 {name} 現在已成為好友。",
        requestTitle: "好友請求", acceptedTitle: "好友請求已接受"
    },
    "zh-mo": {
        request: "{name} 向你發送了好友請求。", accepted: "你和 {name} 現在已成為好友。",
        requestTitle: "好友請求", acceptedTitle: "好友請求已接受"
    },
    "zh-tw": {
        request: "{name} 向你送出了好友請求。", accepted: "你和 {name} 現在已成為好友。",
        requestTitle: "好友請求", acceptedTitle: "好友請求已接受"
    },
    fr: {
        request: "{name} vous a envoyé une demande d’amitié.", accepted: "Vous et {name} êtes désormais amis.",
        requestTitle: "Demande d’amitié", acceptedTitle: "Demande d’amitié acceptée"
    },
    de: {
        request: "{name} hat dir eine Freundschaftsanfrage gesendet.", accepted: "Du und {name} seid jetzt befreundet.",
        requestTitle: "Freundschaftsanfrage", acceptedTitle: "Freundschaftsanfrage angenommen"
    },
    ru: {
        request: "{name} отправил(-а) вам запрос в друзья.", accepted: "Вы с {name} теперь друзья.",
        requestTitle: "Запрос в друзья", acceptedTitle: "Запрос в друзья принят"
    }
});

function jsonError(res, status, message, extra = {}) {
    return res.status(status).json({ success: false, message, ...extra });
}

function parseCommunityHandle(value) {
    if (typeof value !== "string") return null;
    const handle = value.trim().normalize("NFKC");
    const length = Array.from(handle).length;
    return length > 0 && length <= 128 && /^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(handle)
        ? handle
        : null;
}

function accountPair(first, second) {
    return Buffer.compare(Buffer.from(first, "utf8"), Buffer.from(second, "utf8")) <= 0
        ? [first, second]
        : [second, first];
}

function mapRequest(row, recipientHandle) {
    return {
        id: row.id,
        status: row.status,
        recipientHandle,
        createdAt: new Date(row.created_at).toISOString()
    };
}

function cleanPushActorName(value, fallback) {
    if (typeof value !== "string") return fallback;
    const name = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80);
    return name || fallback;
}

function localizedFriendPushMessage(event, actorName, locale) {
    const normalizedLocale = typeof locale === "string" ? locale.trim().replace(/_/g, "-").toLowerCase() : "";
    const language = Object.prototype.hasOwnProperty.call(FRIEND_PUSH_MESSAGES, normalizedLocale)
        ? FRIEND_PUSH_MESSAGES[normalizedLocale]
        : FRIEND_PUSH_MESSAGES.en;
    return {
        body: (event === "accepted" ? language.accepted : language.request).replace("{name}", actorName),
        iosTitle: event === "accepted" ? language.acceptedTitle : language.requestTitle
    };
}

function triggerFriendPush(sendPushNotification, username, payload, eventType) {
    if (typeof sendPushNotification !== "function") return;
    try {
        Promise.resolve(sendPushNotification(username, payload)).catch(error => {
            const statusCode = Number(error?.statusCode);
            console.error(
                `Community ${eventType} push delivery failed.`,
                Number.isInteger(statusCode) ? statusCode : "unknown"
            );
        });
    } catch (error) {
        const statusCode = Number(error?.statusCode);
        console.error(
            `Community ${eventType} push delivery failed.`,
            Number.isInteger(statusCode) ? statusCode : "unknown"
        );
    }
}

function registerCommunityFriendRequestRoutes(app, {
    pool,
    ensureDatabaseInitialized,
    requireRegisteredCommunitySession,
    sendPushNotification
}) {
    if (!app || !pool || typeof ensureDatabaseInitialized !== "function"
        || typeof requireRegisteredCommunitySession !== "function") {
        throw new TypeError("Community friend-request routes require the application, database, initializer, and session guard.");
    }

    app.get(COMMUNITY_FRIEND_REQUESTS_PATH, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const username = req.communitySession?.username;
        if (typeof username !== "string" || !username) return jsonError(res, 401, "Unauthenticated");

        try {
            await ensureDatabaseInitialized();
            const result = await pool.query(
                `WITH friend_events AS (
                     SELECT request.id, request.status,
                            CASE WHEN request.user_a = $1 THEN request.user_b ELSE request.user_a END AS other_username,
                            CASE WHEN request.status = 'pending' THEN request.created_at ELSE request.updated_at END AS notification_at
                     FROM community_friend_requests request
                     WHERE (request.user_a = $1 OR request.user_b = $1)
                       AND (request.status = 'accepted'
                            OR (request.status = 'pending' AND request.requester_username <> $1))
                 )
                 SELECT event.id, event.status, event.other_username, event.notification_at,
                        COALESCE(NULLIF(BTRIM(profile.community_username), ''), event.other_username) AS other_handle,
                        COALESCE(NULLIF(BTRIM(profile.nickname), ''), NULLIF(BTRIM(profile.community_username), ''), event.other_username) AS other_display_name
                 FROM friend_events event
                 LEFT JOIN community_profiles profile ON profile.username = event.other_username
                 ORDER BY event.notification_at DESC, event.id DESC
                 LIMIT 50`,
                [username]
            );
            const notifications = result.rows.map(row => ({
                id: row.id,
                type: row.status === "pending" ? "incoming_request" : "friend_accepted",
                status: row.status,
                username: row.other_username,
                handle: row.other_handle,
                displayName: row.other_display_name,
                createdAt: new Date(row.notification_at).toISOString()
            }));
            const friendsResult = await pool.query(
                `SELECT request.id,
                        CASE WHEN request.user_a = $1 THEN request.user_b ELSE request.user_a END AS other_username,
                        COALESCE(NULLIF(BTRIM(profile.community_username), ''),
                                 CASE WHEN request.user_a = $1 THEN request.user_b ELSE request.user_a END) AS other_handle,
                        COALESCE(NULLIF(BTRIM(profile.nickname), ''), NULLIF(BTRIM(profile.community_username), ''),
                                 CASE WHEN request.user_a = $1 THEN request.user_b ELSE request.user_a END) AS other_display_name
                 FROM community_friend_requests request
                 LEFT JOIN community_profiles profile
                   ON profile.username = CASE WHEN request.user_a = $1 THEN request.user_b ELSE request.user_a END
                 WHERE (request.user_a = $1 OR request.user_b = $1)
                   AND request.status = 'accepted'
                 ORDER BY request.updated_at DESC, request.id DESC`,
                [username]
            );
            const friends = friendsResult.rows.map(row => ({
                id: row.id,
                username: row.other_username,
                handle: row.other_handle,
                displayName: row.other_display_name
            }));
            return res.status(200).json({ success: true, notifications, friends });
        } catch (error) {
            console.error("Community friend notifications could not be loaded:", error.message);
            return jsonError(res, 503, "Friend notifications could not be loaded right now. Please try again.");
        }
    });

    app.post(COMMUNITY_FRIEND_REQUESTS_PATH, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const recipientHandle = parseCommunityHandle(req.body?.recipientHandle);
        if (!recipientHandle) return jsonError(res, 400, "The recipient handle is invalid.");

        const requesterUsername = req.communitySession?.username;
        if (typeof requesterUsername !== "string" || !requesterUsername) {
            return jsonError(res, 401, "Unauthenticated");
        }

        let client;
        let transactionOpen = false;
        try {
            await ensureDatabaseInitialized();
            const recipientResult = await pool.query(
                `SELECT recipient.username AS recipient_username,
                        recipient.community_username AS recipient_handle,
                        recipient.preferred_locale AS recipient_locale,
                        requester.username AS requester_username,
                        COALESCE(NULLIF(BTRIM(requester.nickname), ''),
                                 NULLIF(BTRIM(requester.community_username), ''),
                                 requester.username) AS requester_display_name
                 FROM community_profiles recipient
                 LEFT JOIN community_profiles requester ON requester.username = $2
                 WHERE LOWER(recipient.community_username) = LOWER($1)
                 LIMIT 1`,
                [recipientHandle, requesterUsername]
            );
            const recipient = recipientResult.rows[0];
            if (!recipient) return jsonError(res, 404, "The Community profile was not found.");
            if (!recipient.requester_username) return jsonError(res, 409, "Your Community profile is not available yet.");
            if (String(recipient.recipient_username).toLocaleLowerCase() === String(requesterUsername).toLocaleLowerCase()) {
                return jsonError(res, 400, "You cannot send a friend request to yourself.");
            }

            const recipientUsername = recipient.recipient_username;
            const [userA, userB] = accountPair(requesterUsername, recipientUsername);
            const pairLock = `community-friend-pair:${JSON.stringify([userA, userB])}`;
            const senderLock = `community-friend-sender:${requesterUsername}`;
            const lockKeys = [pairLock, senderLock].sort();

            client = await pool.connect();
            await client.query("BEGIN");
            transactionOpen = true;
            for (const lockKey of lockKeys) {
                await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey]);
            }

            const existingResult = await client.query(
                `SELECT id, requester_username, status, created_at
                 FROM community_friend_requests
                 WHERE user_a = $1 AND user_b = $2
                 FOR UPDATE`,
                [userA, userB]
            );
            const existing = existingResult.rows[0];
            if (req.body?.action === "remove") {
                const removableStatus = existing?.status === "accepted"
                    ? "accepted"
                    : existing?.status === "pending" && existing.requester_username === requesterUsername
                        ? "pending"
                        : null;
                if (!removableStatus) {
                    await client.query("ROLLBACK");
                    transactionOpen = false;
                    return jsonError(res, 409, "There is no friendship or outgoing request to remove.");
                }
                const removed = await client.query(
                    `DELETE FROM community_friend_requests
                     WHERE id = $1 AND status = $2
                       AND ($2 = 'accepted' OR requester_username = $3)
                     RETURNING id`,
                    [existing.id, removableStatus, requesterUsername]
                );
                if (!removed.rows[0]) {
                    await client.query("ROLLBACK");
                    transactionOpen = false;
                    return jsonError(res, 409, "There is no friendship or outgoing request to remove.");
                }
                await client.query("COMMIT");
                transactionOpen = false;
                return res.status(200).json({ success: true, status: "removed", outcome: "removed" });
            }
            if (req.body?.action === "decline") {
                if (existing?.status !== "pending" || existing.requester_username === requesterUsername) {
                    await client.query("ROLLBACK");
                    transactionOpen = false;
                    return jsonError(res, 409, "There is no incoming friend request to decline.");
                }
                const declined = await client.query(
                    `UPDATE community_friend_requests
                     SET status = 'declined', updated_at = NOW()
                     WHERE id = $1 AND status = 'pending' AND requester_username <> $2
                     RETURNING id, requester_username, status, created_at`,
                    [existing.id, requesterUsername]
                );
                if (!declined.rows[0]) {
                    await client.query("ROLLBACK");
                    transactionOpen = false;
                    return jsonError(res, 409, "There is no incoming friend request to decline.");
                }
                await client.query("COMMIT");
                transactionOpen = false;
                return res.status(200).json({
                    success: true,
                    status: "declined",
                    outcome: "declined",
                    request: mapRequest(declined.rows[0], recipient.recipient_handle)
                });
            }
            if (existing?.status === "accepted") {
                await client.query("COMMIT");
                transactionOpen = false;
                return res.status(200).json({
                    success: true,
                    status: "accepted",
                    outcome: "already_friends",
                    request: mapRequest(existing, recipient.recipient_handle)
                });
            }
            if (existing?.status === "pending" && existing.requester_username === requesterUsername) {
                await client.query("COMMIT");
                transactionOpen = false;
                return res.status(200).json({
                    success: true,
                    status: "pending",
                    outcome: "already_pending",
                    request: mapRequest(existing, recipient.recipient_handle)
                });
            }
            if (existing?.status === "pending") {
                const accepted = await client.query(
                    `UPDATE community_friend_requests
                     SET status = 'accepted', updated_at = NOW()
                     WHERE id = $1
                     RETURNING id, requester_username, status, created_at`,
                    [existing.id]
                );
                await client.query("COMMIT");
                transactionOpen = false;
                triggerFriendPush(sendPushNotification, existing.requester_username, {
                    title: COMMUNITY_PUSH_TITLE,
                    ...localizedFriendPushMessage(
                        "accepted",
                        cleanPushActorName(recipient.requester_display_name, "Someone"),
                        recipient.recipient_locale
                    ),
                    tag: `community-friend-${existing.id}`,
                    url: "/community?tab=notification"
                }, "friend-accepted");
                return res.status(200).json({
                    success: true,
                    status: "accepted",
                    outcome: "accepted",
                    request: mapRequest(accepted.rows[0], recipient.recipient_handle)
                });
            }

            const recentResult = await client.query(
                `SELECT COUNT(*)::int AS request_count
                 FROM community_friend_requests
                 WHERE requester_username = $1
                   AND created_at > NOW() - ${FRIEND_REQUEST_RATE_WINDOW_SQL}
                   AND status IN ('pending', 'accepted')`,
                [requesterUsername]
            );
            if (Number(recentResult.rows[0]?.request_count) >= FRIEND_REQUEST_RATE_LIMIT) {
                await client.query("ROLLBACK");
                transactionOpen = false;
                return res.status(429).set("Retry-After", "3600").json({
                    success: false,
                    message: "You have sent too many friend requests recently. Please try again later."
                });
            }

            const created = existing
                ? await client.query(
                    `UPDATE community_friend_requests
                     SET requester_username = $3, status = 'pending', created_at = NOW(), updated_at = NOW()
                     WHERE user_a = $1 AND user_b = $2
                     RETURNING id, requester_username, status, created_at`,
                    [userA, userB, requesterUsername]
                )
                : await client.query(
                    `INSERT INTO community_friend_requests (user_a, user_b, requester_username, status)
                     VALUES ($1, $2, $3, 'pending')
                     RETURNING id, requester_username, status, created_at`,
                    [userA, userB, requesterUsername]
                );
            await client.query("COMMIT");
            transactionOpen = false;
            triggerFriendPush(sendPushNotification, recipientUsername, {
                title: COMMUNITY_PUSH_TITLE,
                ...localizedFriendPushMessage(
                    "request",
                    cleanPushActorName(recipient.requester_display_name, "Someone"),
                    recipient.recipient_locale
                ),
                tag: `community-friend-${created.rows[0].id}`,
                url: "/community?tab=notification"
            }, "friend-request");
            return res.status(existing ? 200 : 201).json({
                success: true,
                status: "pending",
                outcome: "sent",
                request: mapRequest(created.rows[0], recipient.recipient_handle)
            });
        } catch (error) {
            if (transactionOpen && client) await client.query("ROLLBACK").catch(() => {});
            console.error("Community friend request could not be saved:", error.message);
            return req.body?.action === "remove"
                ? jsonError(res, 503, "The friendship could not be removed right now. Please try again.")
                : jsonError(res, 503, "The friend request could not be sent right now. Please try again.");
        } finally {
            if (client) client.release();
        }
    });
}

module.exports = {
    COMMUNITY_FRIEND_REQUESTS_PATH,
    FRIEND_REQUEST_RATE_LIMIT,
    FRIEND_REQUEST_STATUSES,
    accountPair,
    parseCommunityHandle,
    registerCommunityFriendRequestRoutes
};
