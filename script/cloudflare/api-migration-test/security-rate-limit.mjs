// Migration-test utility only: this module is not connected to an API.
//
// A caller MUST derive keyHash with a secret-keyed HMAC (e.g. HMAC-SHA-256)
// over a domain-separated, normalized value, using distinct namespaces for
// action/policy and account vs IP. Never pass a raw username or IP, or an unkeyed hash. A hex
// format check cannot prove that a value was actually produced by an HMAC.
// Keep the HMAC key outside the database and never take it from a request.
// Call this once for each account AND IP; deny if either denies or errors.
// Separate calls are not an all-or-nothing transaction. Evaluate both even
// when one denies, so denied requests still consume both dimensions.
//
// A window starts with its first request and ends exclusively at resetAtMs.
// Every request, including a denied one, consumes an attempt. windowMs is
// fixed at window creation; a new windowMs applies at the next reset.
// maxAttempts is checked against the total count using the current call's
// value, so callers must use consistent, trusted policy configuration.
// Fixed windows permit bursts across a window boundary. Expired rows are
// reused, not automatically deleted; plan bounded cleanup with database time.
//
// Time comes from SQLite's UTC clock, not from a potentially skewed Worker or
// request. SQLite guarantees that 'now' is stable within one sqlite3_step().
// If the database clock moves backwards, the old window is retained, counting
// continues, and retry-after grows. A database clock that jumps forward may
// reset a window early; no wall-clock-only fixed window can detect that. This
// utility requires a trustworthy database clock and makes no stronger claim.

const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const DB_NOW_MS = `(CAST(strftime('%s', 'now') AS INTEGER) * 1000
    + CAST(substr(strftime('%f', 'now'), 4, 3) AS INTEGER))`;

// One write statement per dimension. ?1 and ?2 are the only dynamic SQL
// values. The count saturates at MAX_SAFE rather than wrapping; maxAttempts
// must be below that value, so a saturated counter can never be allowed.
const CONSUME_SQL = `
INSERT INTO migration_test_security_rate_limits
    (key_hash, window_start_ms, window_end_ms, attempts)
VALUES (?1, ${DB_NOW_MS}, ${DB_NOW_MS} + ?2, 1)
ON CONFLICT (key_hash) DO UPDATE SET
    attempts = CASE
        WHEN excluded.window_start_ms >= migration_test_security_rate_limits.window_end_ms THEN 1
        WHEN migration_test_security_rate_limits.attempts < 9007199254740991
            THEN migration_test_security_rate_limits.attempts + 1
        ELSE migration_test_security_rate_limits.attempts
    END,
    window_start_ms = CASE
        WHEN excluded.window_start_ms >= migration_test_security_rate_limits.window_end_ms
            THEN excluded.window_start_ms
        ELSE migration_test_security_rate_limits.window_start_ms
    END,
    window_end_ms = CASE
        WHEN excluded.window_start_ms >= migration_test_security_rate_limits.window_end_ms
            THEN excluded.window_end_ms
        ELSE migration_test_security_rate_limits.window_end_ms
    END
RETURNING attempts, window_start_ms, window_end_ms, ${DB_NOW_MS} AS observed_now_ms
`;

function closed(reason, retryAfterSeconds = 1) {
    return { allowed: false, reason, remaining: 0, resetAtMs: null, retryAfterSeconds };
}

/**
 * Atomically record one request in one account OR IP bucket.
 * @param {D1Database} db A D1 binding with prepare/bind/first methods.
 * @param {{keyHash: string, maxAttempts: number, windowMs: number}} options
 *   keyHash is exactly 64 lowercase hexadecimal characters. maxAttempts and
 *   windowMs are positive safe integers; maxAttempts must be < MAX_SAFE.
 * @returns {Promise<{allowed: boolean, reason: string, remaining: number,
 *   resetAtMs: number|null, retryAfterSeconds: number}>} Denials have a
 *   positive whole-second Retry-After. Invalid input and DB errors deny rather
 *   than throw; they have no known reset time. Do not expose internal reasons
 *   or raw database errors to end users.
 */
export async function consumeSecurityRateLimit(db, options) {
    let retryOnFailure = 1;
    try {
        if (!options || typeof options !== "object" || Array.isArray(options)) {
            return closed("invalid_input");
        }
        const { keyHash, maxAttempts, windowMs } = options;
        if (typeof keyHash !== "string" || keyHash.length !== 64 ||
            !/^[0-9a-f]{64}$/.test(keyHash) ||
            !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts >= MAX_SAFE ||
            !Number.isSafeInteger(windowMs) || windowMs < 1) {
            return closed("invalid_input");
        }
        // DB recovery time is unknown; avoid advising an enormous delay on a
        // storage/configuration failure. This is not the active window's TTL.
        retryOnFailure = Math.min(60, Math.max(1, Math.ceil(windowMs / 1000)));

        const row = await db.prepare(CONSUME_SQL).bind(keyHash, windowMs).first();
        if (!row || !Number.isSafeInteger(row.attempts) || row.attempts < 1 ||
            !Number.isSafeInteger(row.window_start_ms) || row.window_start_ms < 0 ||
            !Number.isSafeInteger(row.window_end_ms) || row.window_end_ms <= row.window_start_ms ||
            !Number.isSafeInteger(row.observed_now_ms) || row.observed_now_ms < 0 ||
            row.window_end_ms <= row.observed_now_ms) {
            return closed("storage_error", retryOnFailure);
        }

        const allowed = row.attempts <= maxAttempts;
        return {
            allowed,
            reason: allowed ? "ok" : "limit_exceeded",
            remaining: Math.max(0, maxAttempts - row.attempts),
            resetAtMs: row.window_end_ms,
            retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((row.window_end_ms - row.observed_now_ms) / 1000))
        };
    } catch {
        // This includes binding, query, constraint and malformed-adapter errors.
        // A failed response may still have committed: retrying may overcount.
        return closed("storage_error", retryOnFailure);
    }
}
