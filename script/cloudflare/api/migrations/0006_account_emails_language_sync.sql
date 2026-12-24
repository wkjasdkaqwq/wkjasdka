-- Migration item 9: account e-mail management (Render server.js 2181-3174) and
-- the wkjasdka-language-sync SSO (Render language-sync.js).
--
-- Render stored verified secondary addresses in account_email_addresses and
-- keyed everything by username + e-mail text. Here the verified registry is
-- verified_emails (email_key PRIMARY KEY, is_primary flag) — the primary
-- address lives there with is_primary = 1 and account_profiles.email/email_key
-- mirror it — and preferences are keyed by (account_id, email_key). Only the
-- unverified list, the two pending OTP tables, the send-event log and the
-- language-sync tables are new. E-mail keys are the lower-cased, trimmed
-- address (normalizeRegistrationEmail); delivery_email keeps the original case.

CREATE TABLE IF NOT EXISTS account_email_unverified_addresses (
    id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 36 AND id GLOB '????????-????-????-????-????????????' AND length(replace(id, '-', '')) = 32 AND replace(id, '-', '') NOT GLOB '*[^0-9a-f]*'),
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    email TEXT NOT NULL CHECK (length(email) > 0 AND length(email) <= 254 AND length(CAST(email AS BLOB)) = length(email)),
    email_key TEXT NOT NULL CHECK (length(CAST(email_key AS BLOB)) = length(email_key) AND lower(email) IS email_key),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    UNIQUE (account_id, email_key)
) STRICT;
CREATE INDEX IF NOT EXISTS account_email_unverified_account_created_idx ON account_email_unverified_addresses (account_id, created_at);
CREATE INDEX IF NOT EXISTS account_email_unverified_key_idx ON account_email_unverified_addresses (email_key);

-- One pending "add this address" OTP per account (Render: username PRIMARY KEY).
CREATE TABLE IF NOT EXISTS account_email_pending_otps (
    account_id TEXT NOT NULL PRIMARY KEY REFERENCES login_users(account_id) ON DELETE CASCADE,
    email TEXT NOT NULL CHECK (length(email) > 0 AND length(email) <= 254 AND length(CAST(email AS BLOB)) = length(email)),
    email_key TEXT NOT NULL CHECK (length(CAST(email_key AS BLOB)) = length(email_key) AND lower(email) IS email_key),
    session_token_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at)
) STRICT;
CREATE INDEX IF NOT EXISTS account_email_pending_session_idx ON account_email_pending_otps (session_token_hash);

-- One pending enable/disable/cancel_disable OTP per account.
CREATE TABLE IF NOT EXISTS account_email_preference_pending_otps (
    account_id TEXT NOT NULL PRIMARY KEY REFERENCES login_users(account_id) ON DELETE CASCADE,
    email TEXT NOT NULL CHECK (length(email) > 0 AND length(email) <= 254 AND length(CAST(email AS BLOB)) = length(email)),
    email_key TEXT NOT NULL CHECK (length(CAST(email_key AS BLOB)) = length(email_key) AND lower(email) IS email_key),
    delivery_email TEXT NOT NULL CHECK (length(CAST(delivery_email AS BLOB)) = length(delivery_email)),
    delivery_email_key TEXT NOT NULL CHECK (length(CAST(delivery_email_key AS BLOB)) = length(delivery_email_key) AND lower(delivery_email) IS delivery_email_key),
    action TEXT NOT NULL CHECK (action IN ('enable', 'disable', 'cancel_disable')),
    session_token_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at)
) STRICT;
CREATE INDEX IF NOT EXISTS account_email_pref_pending_session_idx ON account_email_preference_pending_otps (session_token_hash);

CREATE TABLE IF NOT EXISTS account_email_send_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    email_hash TEXT NOT NULL,
    ip_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at)
) STRICT;
CREATE INDEX IF NOT EXISTS account_email_send_account_created_idx ON account_email_send_events (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS account_email_send_email_created_idx ON account_email_send_events (email_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS account_email_send_ip_created_idx ON account_email_send_events (ip_hash, created_at DESC);

-- wkjasdka-language-sync (Render language-sync.js): authorization codes and
-- the access tokens exchanged for them. Both die with the source session.
CREATE TABLE IF NOT EXISTS account_language_sync_codes (
    code_hash TEXT NOT NULL PRIMARY KEY,
    state_hash TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    source_session_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
    consumed_at TEXT CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', consumed_at) IS consumed_at)
) STRICT;
CREATE INDEX IF NOT EXISTS account_language_sync_codes_expires_at_idx ON account_language_sync_codes (expires_at);

CREATE TABLE IF NOT EXISTS account_language_sync_sessions (
    token_hash TEXT NOT NULL PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    source_session_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
    revoked_at TEXT CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', revoked_at) IS revoked_at)
) STRICT;
CREATE INDEX IF NOT EXISTS account_language_sync_sessions_source_idx ON account_language_sync_sessions (source_session_hash);

CREATE INDEX IF NOT EXISTS account_email_pending_otps_expires_idx ON account_email_pending_otps (expires_at);
CREATE INDEX IF NOT EXISTS account_email_preference_pending_otps_expires_idx ON account_email_preference_pending_otps (expires_at);

UPDATE schema_meta SET schema_version = 6, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1;
