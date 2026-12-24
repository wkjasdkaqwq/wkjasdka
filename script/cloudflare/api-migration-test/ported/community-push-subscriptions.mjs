// Isolated migration candidate; not mounted by worker.mjs, not deployed.
// Direct translation of script/render/community-push-subscriptions.js as of
// 2026-12-24. No Web Push sender, remote call, secret generation or env reads.
//
// Caller contract:
// - Inject the REAL trusted requireRegisteredCommunitySession middleware (e.g.
//   createSessionGuards(...).requireRegisteredCommunitySession from
//   security-session.mjs), with its Community cookie/origin/DB checks intact.
//   It must set req.communitySession.username, token_hash and boolean community_registered;
//   no request body, header, or untrusted previous middleware may choose identity.
//   Worker integration additionally needs a reviewed Express-compatible request,
//   response and route adapter, preserving method, original path and headers.
// - Inject a D1 primary binding with 0001_initial.sql applied, foreign keys
//   enabled, prepare(sql).bind(...).run(), and transactional db.batch().
//   Inject an explicit readiness check; it must NOT run PostgreSQL migrations.
//   No database or schema is created by this module.
// - Inject vapidPublicKey and the trusted, strictly boolean pushConfigured
//   assertion. Caller must establish complete sender configuration (including
//   private key and subject) elsewhere; this module never receives those secrets.
//   Absent configuration fails closed. As in Render, POST checks only the
//   caller's pushConfigured === true; GET also validates the public key format.
//   The caller must ensure the boolean is not true for incomplete configuration.
//   The caller's guard, database adapters, proxies and access/error logs must
//   not log cookies, endpoints, subscription keys, diagnostics or raw errors.
// - Both writes independently recheck the guard's token hash and username, the
//   Community and matching source sessions, their DB-clock expiries, the user,
//   and the registration link in the mutation statement itself. Use only the D1
//   primary, never a stale auth replica. DELETE follows its gated mutation with
//   an authorization SELECT in the SAME D1 batch transaction, allowing a 200 for
//   an authorized nonexistent subscription. Zero rows do not roll back a D1
//   batch; the SELECT is not relied on to undo or authorize a previous write.
//   A failed/invalid/ambiguous result or absent authorization returns the same
//   generic 503 and generic log: it is not classified as revocation vs DB error.
//   If expiry passes between DELETE and the later SELECT, 503 is conservative;
//   the already-authorized deletion may have committed. True D1/workerd semantics
//   and deployment integration still require independent validation before rollout.
// - Render's conflict policy intentionally rebinds an endpoint to the caller,
//   even when it belonged to another account; possession of an endpoint and
//   keys is not verified. Last writer wins, potentially misrouting private push
//   notifications. This privacy/ownership race needs product/security review
//   before rollout. DELETE affects only caller + exact endpoint; it cannot delete
//   a subscription already rebound to another account. Raw endpoint strings
//   remain the conflict keys, exactly as in Render (no URL canonicalization).
// - A failure response cannot rule out an uncertain commit if a D1 transport
//   fails after execution. Retries are state-idempotent, not timestamp-idempotent.
// - Diagnostics expired 2026-12-22T13:00:00Z: always execute the expired
//   branch, regardless of runtime clock and without inspecting/logging the body,
//   user agent, identity, or any other diagnostic data.

export const COMMUNITY_PUSH_SUBSCRIPTIONS_PATH = '/api/community/push-subscriptions';
export const COMMUNITY_PUSH_PUBLIC_KEY_PATH = `${COMMUNITY_PUSH_SUBSCRIPTIONS_PATH}/public-key`;
export const COMMUNITY_PUSH_DIAGNOSTICS_PATH = `${COMMUNITY_PUSH_SUBSCRIPTIONS_PATH}/diagnostics`;
export const COMMUNITY_PUSH_DIAGNOSTICS_END = Date.parse('2026-12-22T13:00:00Z');
export const COMMUNITY_VAPID_PUBLIC_KEY_PATTERN = /^[A-Za-z0-9_-]{80,100}$/;
const COMMUNITY_PUSH_KEY_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;
export const COMMUNITY_PUSH_ENDPOINT_HOSTS = Object.freeze([
    'fcm.googleapis.com', 'push.services.mozilla.com', 'web.push.apple.com', 'notify.windows.com'
]);

// Keep URL parsing, length, port, suffix and regex semantics byte-for-byte
// compatible with the source (including WHATWG URL and JavaScript $ behavior).
export function isHttpsPushEndpoint(value) {
    if (typeof value !== 'string' || value.length > 4096) return false;
    try {
        const endpoint = new URL(value);
        const hostname = endpoint.hostname.toLowerCase().replace(/\.$/, '');
        const trustedHost = COMMUNITY_PUSH_ENDPOINT_HOSTS.some(host =>
            hostname === host || hostname.endsWith(`.${host}`));
        return endpoint.protocol === 'https:'
            && (!endpoint.port || endpoint.port === '443')
            && !endpoint.username && !endpoint.password && trustedHost;
    } catch (_) { return false; }
}

export function parsePushSubscription(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const endpoint = value.endpoint;
    const p256dh = value.keys?.p256dh;
    const auth = value.keys?.auth;
    if (!isHttpsPushEndpoint(endpoint)
        || typeof p256dh !== 'string' || !COMMUNITY_PUSH_KEY_PATTERN.test(p256dh)
        || typeof auth !== 'string' || !COMMUNITY_PUSH_KEY_PATTERN.test(auth)) return null;
    return { endpoint, p256dh, auth };
}

// Only trusted values from the guard are bound as username and token hash. This
// predicate is embedded in EACH mutation, never just in a preceding SELECT.
const authorized = (username, tokenHash) => `EXISTS (
    SELECT 1 FROM community_sessions community
    JOIN login_users u ON u.username = community.username
    JOIN login_sessions source ON source.token_hash = community.source_session_hash
        AND source.username = community.username
    JOIN community_account_links links ON links.username = community.username
    WHERE community.token_hash = ${tokenHash} AND community.username = ${username}
      AND community.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      AND source.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
)`;
const UPSERT = `INSERT INTO community_push_subscriptions (endpoint, username, p256dh, auth)
    SELECT ?1, ?2, ?3, ?4 WHERE ${authorized('?2', '?5')}
    ON CONFLICT (endpoint) DO UPDATE SET username = excluded.username,
    p256dh = excluded.p256dh, auth = excluded.auth,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
const DELETE = `DELETE FROM community_push_subscriptions
    WHERE username = ?1 AND endpoint = ?2 AND ${authorized('?1', '?3')}`;
const DELETE_AUTH_STATUS = `SELECT ${authorized('?1', '?2')} AS authorized`;
const jsonError = (res, status, message) => res.status(status).json({ success: false, message });

function tokenHash(req) {
    const value = req.communitySession?.token_hash;
    // SHA-256 produced by the actual guard is canonical lowercase hexadecimal.
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('Invalid trusted session');
    return value;
}
async function save(db, subscription, username, hash) {
    const result = await db.prepare(UPSERT).bind(subscription.endpoint, username, subscription.p256dh, subscription.auth, hash).run();
    if (!result || result.success !== true || result.meta?.changes !== 1) throw new Error('D1 write failed or not authorized');
}
async function remove(db, username, endpoint, hash) {
    // Do not branch between statements: both execute in the same transaction.
    // DELETE is independently gated even if a batch statement yields zero rows.
    const result = await db.batch([
        db.prepare(DELETE).bind(username, endpoint, hash),
        db.prepare(DELETE_AUTH_STATUS).bind(username, hash)
    ]);
    const mutation = result?.[0], status = result?.[1];
    if (!Array.isArray(result) || result.length !== 2 || mutation?.success !== true
        || !Number.isInteger(mutation.meta?.changes) || mutation.meta.changes < 0 || mutation.meta.changes > 1
        || status?.success !== true || !Array.isArray(status.results) || status.results.length !== 1
        || status.results[0]?.authorized !== 1) throw new Error('D1 delete failed or not authorized');
}
function safeLog(message) {
    try { console.error(message); } catch (_) { /* logging cannot alter response */ }
}

export function registerCommunityPushSubscriptionRoutes(app, {
    db, ensureDatabaseInitialized, requireRegisteredCommunitySession,
    vapidPublicKey, pushConfigured = false
} = {}) {
    if (!app || ['get', 'post', 'delete'].some(method => typeof app[method] !== 'function')
        || !db || typeof db.prepare !== 'function' || typeof db.batch !== 'function'
        || typeof ensureDatabaseInitialized !== 'function'
        || typeof requireRegisteredCommunitySession !== 'function') {
        throw new TypeError('Community push-subscription routes require the application, D1 database, initializer, and registered session guard.');
    }
    // A second check is deliberately independent of the injected guard.
    function identity(req, res) {
        res.set('Cache-Control', 'no-store');
        const username = req.communitySession?.username;
        if (typeof username !== 'string' || !username) {
            jsonError(res, 401, 'Unauthenticated');
            return null;
        }
        if (req.communitySession.community_registered !== true) {
            res.status(403).json({ success: false, registrationRequired: true, username,
                message: 'Complete your Community registration to continue.' });
            return null;
        }
        return username;
    }

    app.post(COMMUNITY_PUSH_DIAGNOSTICS_PATH, requireRegisteredCommunitySession, (req, res) => {
        if (identity(req, res) === null) return;
        return res.status(200).json({ success: true });
    });
    app.get(COMMUNITY_PUSH_PUBLIC_KEY_PATH, requireRegisteredCommunitySession, (req, res) => {
        if (identity(req, res) === null) return;
        if (pushConfigured !== true || typeof vapidPublicKey !== 'string'
            || !COMMUNITY_VAPID_PUBLIC_KEY_PATTERN.test(vapidPublicKey)) {
            return jsonError(res, 503, 'Browser push is not configured.');
        }
        return res.status(200).json({ success: true, publicKey: vapidPublicKey });
    });
    app.post(COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, requireRegisteredCommunitySession, async (req, res) => {
        const username = identity(req, res);
        if (username === null) return;
        if (pushConfigured !== true) return jsonError(res, 503, 'Browser push is not configured.');
        const subscription = parsePushSubscription(req.body);
        if (!subscription) return jsonError(res, 400, 'The push subscription is invalid.');
        try {
            const hash = tokenHash(req);
            await ensureDatabaseInitialized();
            await save(db, subscription, username, hash);
            return res.status(200).json({ success: true });
        } catch (_) {
            safeLog('Community push subscription could not be saved.');
            return jsonError(res, 503, 'The push subscription could not be saved right now.');
        }
    });
    app.delete(COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, requireRegisteredCommunitySession, async (req, res) => {
        const username = identity(req, res);
        if (username === null) return;
        const endpoint = req.body?.endpoint;
        if (!isHttpsPushEndpoint(endpoint)) return jsonError(res, 400, 'The push endpoint is invalid.');
        try {
            const hash = tokenHash(req);
            await ensureDatabaseInitialized();
            await remove(db, username, endpoint, hash);
            return res.status(200).json({ success: true });
        } catch (_) {
            safeLog('Community push subscription could not be removed.');
            return jsonError(res, 503, 'The push subscription could not be removed right now.');
        }
    });
}
