const COMMUNITY_PUSH_SUBSCRIPTIONS_PATH = "/api/community/push-subscriptions";
const COMMUNITY_PUSH_PUBLIC_KEY_PATH = `${COMMUNITY_PUSH_SUBSCRIPTIONS_PATH}/public-key`;
const COMMUNITY_PUSH_DIAGNOSTICS_PATH = `${COMMUNITY_PUSH_SUBSCRIPTIONS_PATH}/diagnostics`;
const COMMUNITY_PUSH_DIAGNOSTICS_END = Date.parse("2026-12-22T13:00:00Z");
const COMMUNITY_PUSH_DIAGNOSTIC_STAGES = new Set([
    "setup", "permission", "vapid_fetch", "vapid_response", "vapid_key_validation",
    "service_worker_register", "service_worker_ready", "service_worker_get_registration", "push_subscription_lookup",
    "push_subscription_replace", "push_manager_subscribe", "subscription_save", "subscription_check", "subscription_setup",
    "existing_registration_lookup", "existing_subscription_lookup", "android_worker_inspect", "android_key_inspect"
]);
const COMMUNITY_PUSH_DIAGNOSTIC_OUTCOMES = new Set(["started", "waiting", "failed", "succeeded"]);
const COMMUNITY_PUSH_DIAGNOSTIC_DETAILS = new Set([
    "", "Waiting", "Error", "AbortError", "NotAllowedError", "NotSupportedError", "SecurityError",
    "TypeError", "RangeError", "ReferenceError", "URIError", "EvalError", "InvalidStateError", "NetworkError",
    "TimeoutError", "NotFoundError", "NotReadableError", "ConstraintError", "DataCloneError", "EncodingError",
    "InvalidAccessError", "OperationError", "DataError", "UnknownError", "SyntaxError", "QuotaExceededError"
]);
const COMMUNITY_PUSH_INSPECTION_DETAILS = new Map([
    ["android_worker_inspect", new Set([
        "WorkerActiveSameScope", "WorkerActiveOtherScope", "WorkerInactiveSameScope", "WorkerInactiveOtherScope",
        "WorkerMissing", "WorkerUnexpectedScript", "WorkerInspectFailed"
    ])],
    ["android_key_inspect", new Set([
        "KeyValid", "KeyBadFormat", "KeyImportFailed", "KeyImportUnsupported", "KeyUnavailable"
    ])]
]);
const COMMUNITY_PUSH_ABORT_CATEGORIES = new Set([
    "AbortNoActiveWorker", "AbortNoServiceWorker", "AbortPushServiceUnavailable", "AbortRegistrationLimit",
    "AbortPushServiceError", "AbortNetworkFailure", "AbortStorageError", "AbortStorageCorrupt",
    "AbortPublicKeyUnavailable", "AbortRendererShutdown", "AbortNoServerKey", "AbortUnsupportedSender",
    "AbortWorkerContextUnavailable", "AbortOther"
]);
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
    pushConfigured = true,
    diagnosticsNow = () => Date.now(),
    diagnosticsLog = message => console.info(message)
}) {
    if (!app || !pool || typeof ensureDatabaseInitialized !== "function"
        || typeof requireRegisteredCommunitySession !== "function") {
        throw new TypeError("Community push-subscription routes require the application, database, initializer, and session guard.");
    }

    // Short-lived, non-identifying diagnostics for Windows and Android Chrome push setup.
    // No username, user agent, endpoint, keys, error message, or request body is logged.
    const diagnosticRateLimits = new Map();
    app.post(COMMUNITY_PUSH_DIAGNOSTICS_PATH, requireRegisteredCommunitySession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const username = req.communitySession?.username;
        if (typeof username !== "string" || !username) return jsonError(res, 401, "Unauthenticated");
        const now = diagnosticsNow();
        if (now >= COMMUNITY_PUSH_DIAGNOSTICS_END) {
            diagnosticRateLimits.clear();
            return res.status(200).json({ success: true });
        }
        const userAgent = req.headers?.["user-agent"] || "";
        if (typeof userAgent !== "string") return res.status(200).json({ success: true });
        const isChrome = /(?:^|[\s(])(?:Chrome|Chromium)\//i.test(userAgent);
        const isSupportedPlatform = /Windows NT/i.test(userAgent) || /Android/i.test(userAgent);
        if (!isSupportedPlatform || !isChrome
            || /(?:Edg|OPR|Opera|Vivaldi|YaBrowser|QQBrowser|UCBrowser|SamsungBrowser|Whale|Brave|Firefox)/i.test(userAgent)) {
            return res.status(200).json({ success: true });
        }
        const body = req.body;
        if (!body || typeof body !== "object" || Array.isArray(body)
            || Object.keys(body).some(key => !["stage", "outcome", "detail"].includes(key))
            || !COMMUNITY_PUSH_DIAGNOSTIC_STAGES.has(body.stage)
            || !COMMUNITY_PUSH_DIAGNOSTIC_OUTCOMES.has(body.outcome)
            || (body.detail !== undefined && typeof body.detail !== "string")) {
            return jsonError(res, 400, "Invalid diagnostic.");
        }
        const detail = body.detail || "";
        // JavaScript's $ also matches before a final line terminator; require
        // exact length so status details cannot inject extra log lines.
        const isAbortCategory = body.stage === "push_manager_subscribe" && body.outcome === "failed"
            && COMMUNITY_PUSH_ABORT_CATEGORIES.has(detail);
        const inspectionDetails = COMMUNITY_PUSH_INSPECTION_DETAILS.get(body.stage);
        if (inspectionDetails
            ? body.outcome !== "succeeded" || !inspectionDetails.has(detail)
            : !COMMUNITY_PUSH_DIAGNOSTIC_DETAILS.has(detail) && !isAbortCategory
                && !(detail.length === 8 && /^HTTP_[1-5][0-9]{2}$/.test(detail))) {
            return jsonError(res, 400, "Invalid diagnostic.");
        }
        let limit = diagnosticRateLimits.get(username);
        if (!limit) {
            // Do not evict an active account: that would reset its limit and
            // allow account churn to bypass it. Suppress new entries if full.
            if (diagnosticRateLimits.size >= 1000) {
                for (const [key, value] of diagnosticRateLimits) {
                    if (now - value.since >= 60000) diagnosticRateLimits.delete(key);
                }
                if (diagnosticRateLimits.size >= 1000) return res.status(200).json({ success: true });
            }
            limit = { since: now, count: 0 };
        } else if (now - limit.since >= 60000) {
            limit = { since: now, count: 0 };
        }
        if (limit.count >= 20) return res.status(200).json({ success: true });
        limit.count += 1;
        diagnosticRateLimits.set(username, limit);
        diagnosticsLog(`Community push diagnostic: ${body.stage} ${body.outcome}${detail ? ` ${detail}` : ""}`);
        return res.status(200).json({ success: true });
    });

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
        } catch (_) {
            console.error("Community push subscription could not be saved.");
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
        } catch (_) {
            console.error("Community push subscription could not be removed.");
            return jsonError(res, 503, "The push subscription could not be removed right now.");
        }
    });
}

module.exports = {
    COMMUNITY_PUSH_SUBSCRIPTIONS_PATH,
    COMMUNITY_PUSH_PUBLIC_KEY_PATH,
    COMMUNITY_PUSH_DIAGNOSTICS_PATH,
    COMMUNITY_PUSH_DIAGNOSTICS_END,
    COMMUNITY_PUSH_ENDPOINT_HOSTS,
    COMMUNITY_VAPID_PUBLIC_KEY_PATTERN,
    isHttpsPushEndpoint,
    parsePushSubscription,
    registerCommunityPushSubscriptionRoutes
};
