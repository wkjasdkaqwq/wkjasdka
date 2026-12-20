const COMMUNITY_FRIEND_REQUESTS_PATH = "/api/community/friend-requests";
const FRIEND_REQUEST_RATE_LIMIT = 20;
const FRIEND_REQUEST_RATE_WINDOW_SQL = "INTERVAL '1 hour'";
const FRIEND_REQUEST_STATUSES = new Set(["pending", "accepted", "declined"]);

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

function registerCommunityFriendRequestRoutes(app, {
    pool,
    ensureDatabaseInitialized,
    requireRegisteredCommunitySession
}) {
    if (!app || !pool || typeof ensureDatabaseInitialized !== "function"
        || typeof requireRegisteredCommunitySession !== "function") {
        throw new TypeError("Community friend-request routes require the application, database, initializer, and session guard.");
    }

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
                        requester.username AS requester_username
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
            return res.status(existing ? 200 : 201).json({
                success: true,
                status: "pending",
                outcome: "sent",
                request: mapRequest(created.rows[0], recipient.recipient_handle)
            });
        } catch (error) {
            if (transactionOpen && client) await client.query("ROLLBACK").catch(() => {});
            console.error("Community friend request could not be saved:", error.message);
            return jsonError(res, 503, "The friend request could not be sent right now. Please try again.");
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
