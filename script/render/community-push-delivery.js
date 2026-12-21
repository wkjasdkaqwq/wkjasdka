const { createECDH, timingSafeEqual } = require("node:crypto");
const { isHttpsPushEndpoint } = require("./community-push-subscriptions");

const COMMUNITY_VAPID_PUBLIC_KEY_PATTERN = /^[A-Za-z0-9_-]{80,100}$/;
const COMMUNITY_VAPID_PRIVATE_KEY_PATTERN = /^[A-Za-z0-9_-]{40,50}$/;
const COMMUNITY_PUSH_SUBSCRIPTION_LIMIT = 50;
const COMMUNITY_PUSH_TTL_SECONDS = 60 * 60 * 24;

function vapidKeyPairMatches(publicKey, privateKey) {
    if (!COMMUNITY_VAPID_PUBLIC_KEY_PATTERN.test(publicKey || "")
        || !COMMUNITY_VAPID_PRIVATE_KEY_PATTERN.test(privateKey || "")) return false;
    try {
        const expectedPublicKey = Buffer.from(publicKey, "base64url");
        const privateKeyBytes = Buffer.from(privateKey, "base64url");
        if (expectedPublicKey.length !== 65 || expectedPublicKey[0] !== 4 || privateKeyBytes.length !== 32) return false;
        const ecdh = createECDH("prime256v1");
        ecdh.setPrivateKey(privateKeyBytes);
        const derivedPublicKey = ecdh.getPublicKey(undefined, "uncompressed");
        return derivedPublicKey.length === expectedPublicKey.length
            && timingSafeEqual(derivedPublicKey, expectedPublicKey);
    } catch (_) {
        return false;
    }
}

function isValidVapidSubject(value) {
    if (typeof value !== "string" || value.length > 255) return false;
    try {
        const subject = new URL(value);
        if (subject.protocol === "https:") {
            return Boolean(subject.hostname) && !subject.username && !subject.password;
        }
        return subject.protocol === "mailto:" && subject.pathname.includes("@");
    } catch (_) {
        return false;
    }
}

function cleanText(value, fallback, maximumLength) {
    if (typeof value !== "string") return fallback;
    const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
    return cleaned ? cleaned.slice(0, maximumLength) : fallback;
}

function normalizePushPayload(payload) {
    const notification = payload && typeof payload === "object" && !Array.isArray(payload)
        ? payload
        : {};
    // Keep titles bounded like the standard title without cutting a UTF-16 surrogate pair.
    const iosTitle = cleanText(notification.iosTitle, "", 120).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
    return {
        title: cleanText(notification.title, "Liuyanlin Community", 120),
        body: cleanText(notification.body, "You have a new Community notification.", 500),
        tag: cleanText(notification.tag, "community-notification", 120),
        url: notification.url === "/community?tab=notification"
            ? notification.url
            : "/community?tab=notification",
        ...(iosTitle ? { iosTitle } : {})
    };
}

function createCommunityPushDelivery({
    pool,
    webPush,
    publicKey,
    privateKey,
    subject,
    logger = console
}) {
    if (!pool || typeof pool.query !== "function" || !webPush
        || typeof webPush.setVapidDetails !== "function"
        || typeof webPush.sendNotification !== "function") {
        throw new TypeError("Community push delivery requires a database pool and the web-push library.");
    }

    const anyVapidValueProvided = [publicKey, privateKey, subject].some(value => value !== undefined && value !== null && value !== "");
    let isConfigured = false;
    if (vapidKeyPairMatches(publicKey, privateKey)
        && isValidVapidSubject(subject)) {
        try {
            webPush.setVapidDetails(subject, publicKey, privateKey);
            isConfigured = true;
        } catch (_) {
            logger.warn?.("Community Web Push VAPID configuration is invalid; delivery is disabled.");
        }
    } else if (anyVapidValueProvided) {
        logger.warn?.("Community Web Push VAPID configuration is incomplete or invalid; delivery is disabled.");
    }

    async function sendToUser(username, payload) {
        if (!isConfigured || typeof username !== "string" || !username) {
            return { sent: 0, failed: 0, disabled: !isConfigured };
        }

        const subscriptionsResult = await pool.query(
            `SELECT endpoint, p256dh, auth
             FROM community_push_subscriptions
             WHERE username = $1
             ORDER BY updated_at DESC
             LIMIT ${COMMUNITY_PUSH_SUBSCRIPTION_LIMIT}`,
            [username]
        );
        const subscriptions = Array.isArray(subscriptionsResult.rows) ? subscriptionsResult.rows : [];
        const message = JSON.stringify(normalizePushPayload(payload));
        let sent = 0;
        let failed = 0;
        let expired = 0;

        async function removeSubscription(endpoint) {
            try {
                await pool.query(
                    "DELETE FROM community_push_subscriptions WHERE username = $1 AND endpoint = $2",
                    [username, endpoint]
                );
                return true;
            } catch (_) {
                logger.warn?.("A Community push subscription could not be removed.");
                return false;
            }
        }

        await Promise.all(subscriptions.map(async subscription => {
            if (!isHttpsPushEndpoint(subscription.endpoint)) {
                failed += 1;
                await removeSubscription(subscription.endpoint);
                return;
            }
            try {
                await webPush.sendNotification({
                    endpoint: subscription.endpoint,
                    keys: { p256dh: subscription.p256dh, auth: subscription.auth }
                }, message, {
                    TTL: COMMUNITY_PUSH_TTL_SECONDS,
                    urgency: "high",
                    timeout: 5000
                });
                sent += 1;
            } catch (error) {
                failed += 1;
                const statusCode = Number(error?.statusCode);
                if (statusCode === 404 || statusCode === 410) {
                    if (await removeSubscription(subscription.endpoint)) expired += 1;
                } else {
                    logger.warn?.("Community Web Push delivery failed.", Number.isInteger(statusCode) ? statusCode : "unknown");
                }
            }
        }));

        return { sent, failed, expired, disabled: false };
    }

    return Object.freeze({ isConfigured, sendToUser });
}

module.exports = {
    COMMUNITY_VAPID_PUBLIC_KEY_PATTERN,
    COMMUNITY_VAPID_PRIVATE_KEY_PATTERN,
    COMMUNITY_PUSH_SUBSCRIPTION_LIMIT,
    COMMUNITY_PUSH_TTL_SECONDS,
    vapidKeyPairMatches,
    isValidVapidSubject,
    normalizePushPayload,
    createCommunityPushDelivery
};
