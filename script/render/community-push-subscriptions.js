const COMMUNITY_PUSH_SUBSCRIPTIONS_PATH = "/api/community/push-subscriptions";
const COMMUNITY_PUSH_PUBLIC_KEY_PATH = `${COMMUNITY_PUSH_SUBSCRIPTIONS_PATH}/public-key`;
const COMMUNITY_VAPID_PUBLIC_KEY_PATTERN = /^[A-Za-z0-9_-]{80,100}$/;
const COMMUNITY_PUSH_KEY_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;
const COMMUNITY_PUSH_ENDPOINT_HOSTS = Object.freeze([
    "fcm.googleapis.com",
    "push.services.mozilla.com",
    "web.push.apple.com",
    "notify.windows.com"
]);

function jsonError(res, status, message) {
    return res.status(status).json({ success: false, message });
}

function isHttpsPushEndpoint(value) {
    if (typeof value !== "string" || value.length > 4096) return false;
    try {
        const endpoint = new URL(value);
        const hostname = endpoint.hostname.toLowerCase().replace(/\.$/, "");
        const trustedHost = COMMUNITY_PUSH_ENDPOINT_HOSTS.some(host =>
            hostname === host || hostname.endsWith(`.${host}`)
        );
        return endpoint.protocol === "https:"
            && (!endpoint.port || endpoint.port === "443")
            && !endpoint.username
            && !endpoint.password
            && trustedHost;
    } catch (_) {
        return false;
    }
}

function parsePushSubscription(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const endpoint = value.endpoint;
    const p256dh = value.keys?.p256dh;
    const auth = value.keys?.auth;
    if (!isHttpsPushEndpoint(endpoint)
        || typeof p256dh !== "string" || !COMMUNITY_PUSH_KEY_PATTERN.test(p256dh)
        || typeof auth !== "string" || !COMMUNITY_PUSH_KEY_PATTERN.test(auth)) {
        return null;
    }
    return { endpoint, p256dh, auth };
}

function registerCommunityPushSubscriptionRoutes(app, {
    pool,
    ensureDatabaseInitialized,
    requireRegisteredCommunitySession,
    vapidPublicKey = process.env.COMMUNITY_VAPID_PUBLIC_KEY,
    pushConfigured = true
}) {
    if (!app || !pool || typeof ensureDatabaseInitialized !== "function"
        || typeof requireRegisteredCommunitySession !== "function") {
        throw new TypeError("Community push-subscription routes require the application, database, initializer, and session guard.");
    }

    app.get(COMMUNITY_PUSH_PUBLIC_KEY_PATH, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const username = req.communitySession?.username;
        if (typeof username !== "string" || !username) return jsonError(res, 401, "Unauthenticated");
        if (pushConfigured !== true || typeof vapidPublicKey !== "string"
            || !COMMUNITY_VAPID_PUBLIC_KEY_PATTERN.test(vapidPublicKey)) {
            return jsonError(res, 503, "Browser push is not configured.");
        }
        return res.status(200).json({ success: true, publicKey: vapidPublicKey });
    });

    app.post(COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const username = req.communitySession?.username;
        if (typeof username !== "string" || !username) return jsonError(res, 401, "Unauthenticated");
        if (pushConfigured !== true) return jsonError(res, 503, "Browser push is not configured.");
        const subscription = parsePushSubscription(req.body);
        if (!subscription) return jsonError(res, 400, "The push subscription is invalid.");

        try {
            await ensureDatabaseInitialized();
            await pool.query(
                `INSERT INTO community_push_subscriptions (endpoint, username, p256dh, auth)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (endpoint)
                 DO UPDATE SET username = EXCLUDED.username,
                               p256dh = EXCLUDED.p256dh,
                               auth = EXCLUDED.auth,
                               updated_at = NOW()`,
                [subscription.endpoint, username, subscription.p256dh, subscription.auth]
            );
            return res.status(200).json({ success: true });
        } catch (error) {
            console.error("Community push subscription could not be saved:", error.message);
            return jsonError(res, 503, "The push subscription could not be saved right now.");
        }
    });

    app.delete(COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const username = req.communitySession?.username;
        if (typeof username !== "string" || !username) return jsonError(res, 401, "Unauthenticated");
        const endpoint = req.body?.endpoint;
        if (!isHttpsPushEndpoint(endpoint)) return jsonError(res, 400, "The push endpoint is invalid.");

        try {
            await ensureDatabaseInitialized();
            await pool.query(
                "DELETE FROM community_push_subscriptions WHERE username = $1 AND endpoint = $2",
                [username, endpoint]
            );
            return res.status(200).json({ success: true });
        } catch (error) {
            console.error("Community push subscription could not be removed:", error.message);
            return jsonError(res, 503, "The push subscription could not be removed right now.");
        }
    });
}

module.exports = {
    COMMUNITY_PUSH_SUBSCRIPTIONS_PATH,
    COMMUNITY_PUSH_PUBLIC_KEY_PATH,
    COMMUNITY_PUSH_ENDPOINT_HOSTS,
    COMMUNITY_VAPID_PUBLIC_KEY_PATTERN,
    isHttpsPushEndpoint,
    parsePushSubscription,
    registerCommunityPushSubscriptionRoutes
};
