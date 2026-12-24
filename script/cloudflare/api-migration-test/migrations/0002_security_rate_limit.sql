-- Migration-test-only table. No production data, raw accounts, IPs, or HMAC
-- secrets belong here. Keys must be HMAC-SHA-256 hex, with account/IP domain
-- separation performed by the caller; shape validation cannot prove HMAC use.
-- Times are UTC Unix milliseconds. Expired rows are reused atomically on the
-- next request; a future bounded cleanup job must only remove expired rows.
CREATE TABLE migration_test_security_rate_limits (
    key_hash TEXT PRIMARY KEY NOT NULL
        CHECK (typeof(key_hash) = 'text' AND length(key_hash) = 64
            AND length(CAST(key_hash AS BLOB)) = 64
            AND key_hash NOT GLOB '*[^0-9a-f]*'),
    window_start_ms INTEGER NOT NULL
        CHECK (typeof(window_start_ms) = 'integer'
            AND window_start_ms >= 0 AND window_start_ms <= 9007199254740991),
    window_end_ms INTEGER NOT NULL
        CHECK (typeof(window_end_ms) = 'integer'
            AND window_end_ms > window_start_ms AND window_end_ms <= 9007199254740991),
    attempts INTEGER NOT NULL
        CHECK (typeof(attempts) = 'integer' AND attempts BETWEEN 1 AND 9007199254740991)
) WITHOUT ROWID;

CREATE INDEX migration_test_security_rate_limits_expiry_idx
    ON migration_test_security_rate_limits (window_end_ms);
