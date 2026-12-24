-- Production D1 schema, migration 0001: account core (registration, identity,
-- sessions). Derived from Render's initializeDatabase schema
-- (script/cloudflare/api-migration-test/migrations/0001_initial.sql) with the
-- identity/security decisions from identity-design.md and
-- auth-invariants-design.md applied:
--
--   * login_users.account_id: immutable UUIDv4 account identity, assigned once at
--     creation and never reused. Child tables reference it, so username changes
--     never have to move rows between FKs.
--   * login_users.username_key: Unicode 15.1 NFKC + full case fold (see
--     src/identity/identity-keys.mjs, version u15.1-nfkc-fullfold-nfkc-v1).
--     UNIQUE with BINARY collation; the Worker computes keys and queries only
--     by key. username keeps the display form and stays the FK/rename key.
--   * verified_emails: single authoritative registry for every verified email
--     (primary or secondary). email_key is globally unique across all accounts,
--     replacing Render's two independent lower(email) unique indexes on
--     account_profiles and account_email_addresses. Pending/unverified
--     addresses (registration challenges, unverified_addresses) never occupy
--     an email_key.
--     email_key = the Render normalizeRegistrationEmail() output
--     (trim + JS toLowerCase). This preserves Render's collision domain for
--     ASCII addresses; a reviewed IDNA/EAI policy for non-ASCII addresses is
--     still open (identity-design.md) and tracked for migration item 8.
--   * security_revision / session_epoch: monotonic per account; sessions store
--     the values they were issued under (checked by session validation code in
--     migration item 2).
--   * registration_email_challenges.generation: monotonic per email key,
--     incremented on every send; tickets bind email_key + generation.
--
-- Conventions (same as the candidate schema): UTC instants are fixed-width TEXT
-- YYYY-MM-DDTHH:MM:SS.SSSZ, BOOLEAN is INTEGER 0/1, DATE is YYYY-MM-DD, UUIDs
-- are lowercase hyphenated v4 TEXT. All tables are STRICT. D1 enforces foreign
-- keys on every statement, also inside batches (a batch is one transaction).
--
-- schema_meta is the single-row contract row: Worker code refuses to serve
-- requests when schema_version / identity_key_version do not match.
-- _txn_guard is the guard target used by guard() in src/db/d1-pool.mjs; it is
-- never read by application code.

CREATE TABLE IF NOT EXISTS schema_meta (
    id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
    schema_version INTEGER NOT NULL,
    identity_key_version TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at) IS updated_at)
) STRICT;
INSERT INTO schema_meta (id, schema_version, identity_key_version)
VALUES (1, 1, 'u15.1-nfkc-fullfold-nfkc-v1')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS _txn_guard (
    id INTEGER NOT NULL PRIMARY KEY,
    ok INTEGER NOT NULL CHECK (ok = 1)
) STRICT;

CREATE TABLE IF NOT EXISTS login_users (
    username TEXT NOT NULL PRIMARY KEY CHECK (username <> '' AND length(CAST(username AS BLOB)) = length(username)),
    username_key TEXT NOT NULL UNIQUE CHECK (username_key <> '' AND length(CAST(username_key AS BLOB)) = length(username_key)),
    account_id TEXT NOT NULL UNIQUE CHECK (length(account_id) = 36 AND account_id GLOB '????????-????-????-????-????????????' AND length(replace(account_id, '-', '')) = 32 AND replace(account_id, '-', '') NOT GLOB '*[^0-9a-f]*'),
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    security_revision INTEGER NOT NULL DEFAULT 1 CHECK (security_revision BETWEEN 1 AND 9223372036854775807),
    session_epoch INTEGER NOT NULL DEFAULT 1 CHECK (session_epoch BETWEEN 1 AND 9223372036854775807),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    password_changed_at TEXT CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', password_changed_at) IS password_changed_at)
) STRICT;

CREATE TABLE IF NOT EXISTS verified_emails (
    email_key TEXT NOT NULL PRIMARY KEY CHECK (email_key <> '' AND length(CAST(email_key AS BLOB)) = length(email_key)),
    delivery_email TEXT NOT NULL CHECK (length(CAST(delivery_email AS BLOB)) = length(delivery_email)),
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
    claim_generation INTEGER NOT NULL DEFAULT 1 CHECK (claim_generation BETWEEN 1 AND 9223372036854775807),
    verified_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', verified_at) IS verified_at),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at)
) STRICT;
-- At most one primary verified address per account.
CREATE UNIQUE INDEX IF NOT EXISTS verified_emails_one_primary_idx ON verified_emails (account_id) WHERE is_primary = 1;

CREATE TABLE IF NOT EXISTS account_profiles (
    uid INTEGER NOT NULL PRIMARY KEY CHECK (uid >= 0),
    account_id TEXT NOT NULL UNIQUE REFERENCES login_users(account_id) ON DELETE CASCADE,
    username TEXT NOT NULL UNIQUE REFERENCES login_users(username) ON UPDATE CASCADE ON DELETE CASCADE,
    email TEXT NOT NULL,
    email_key TEXT NOT NULL REFERENCES verified_emails(email_key) ON UPDATE CASCADE,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    nickname TEXT NOT NULL,
    birth_date TEXT NOT NULL CHECK (strftime('%Y-%m-%d', birth_date) IS birth_date),
    gender TEXT NOT NULL CHECK (gender IN ('male', 'female', 'prefer-not-to-say')),
    description TEXT,
    avatar_key TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at)
) STRICT;

CREATE TABLE IF NOT EXISTS account_email_preferences (
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    email_key TEXT NOT NULL REFERENCES verified_emails(email_key) ON DELETE CASCADE ON UPDATE CASCADE,
    use_for_account_verification INTEGER NOT NULL DEFAULT 1 CHECK (use_for_account_verification IN (0, 1)),
    verification_state TEXT NOT NULL DEFAULT 'inactive' CHECK (verification_state IN ('inactive', 'pending_enable', 'enabled', 'pending_disable')),
    enable_effective_at TEXT CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', enable_effective_at) IS enable_effective_at),
    disable_effective_at TEXT CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', disable_effective_at) IS disable_effective_at),
    receive_security_notifications INTEGER NOT NULL DEFAULT 0 CHECK (receive_security_notifications IN (0, 1)),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at) IS updated_at),
    PRIMARY KEY (account_id, email_key),
    CONSTRAINT account_email_preferences_state_dates_check CHECK (
        (verification_state = 'pending_enable' AND enable_effective_at IS NOT NULL AND disable_effective_at IS NULL)
        OR (verification_state = 'pending_disable' AND disable_effective_at IS NOT NULL AND enable_effective_at IS NULL)
        OR (verification_state IN ('inactive', 'enabled') AND enable_effective_at IS NULL AND disable_effective_at IS NULL)
    )
) STRICT;

CREATE TABLE IF NOT EXISTS login_sessions (
    token_hash TEXT NOT NULL PRIMARY KEY,
    session_id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || substr('89ab',1+(random() & 3),1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))) CHECK (length(session_id) = 36 AND session_id GLOB '????????-????-????-????-????????????' AND length(replace(session_id, '-', '')) = 32 AND replace(session_id, '-', '') NOT GLOB '*[^0-9a-f]*'),
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    security_revision INTEGER NOT NULL CHECK (security_revision BETWEEN 1 AND 9223372036854775807),
    session_epoch INTEGER NOT NULL CHECK (session_epoch BETWEEN 1 AND 9223372036854775807),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    user_agent TEXT,
    device_name TEXT,
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
    revoked_at TEXT CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', revoked_at) IS revoked_at)
) STRICT;
CREATE INDEX IF NOT EXISTS login_sessions_account_idx ON login_sessions (account_id);
CREATE INDEX IF NOT EXISTS login_sessions_expires_at_idx ON login_sessions (expires_at);

CREATE TABLE IF NOT EXISTS login_session_handoffs (
    handoff_token_hash TEXT NOT NULL PRIMARY KEY,
    session_token_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
    consumed_at TEXT CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', consumed_at) IS consumed_at)
) STRICT;

CREATE TABLE IF NOT EXISTS registration_email_challenges (
    email_key TEXT NOT NULL PRIMARY KEY CHECK (email_key <> '' AND length(CAST(email_key AS BLOB)) = length(email_key)),
    delivery_email TEXT NOT NULL CHECK (length(CAST(delivery_email AS BLOB)) = length(delivery_email)),
    code_hash TEXT NOT NULL,
    generation INTEGER NOT NULL DEFAULT 1 CHECK (generation BETWEEN 1 AND 9223372036854775807),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
    consumed_at TEXT CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', consumed_at) IS consumed_at)
) STRICT;

CREATE TABLE IF NOT EXISTS registration_email_send_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email_key TEXT NOT NULL CHECK (length(CAST(email_key AS BLOB)) = length(email_key)),
    ip_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at)
) STRICT;
CREATE INDEX IF NOT EXISTS registration_email_send_events_email_created_idx ON registration_email_send_events (email_key, created_at DESC);
CREATE INDEX IF NOT EXISTS registration_email_send_events_ip_created_idx ON registration_email_send_events (ip_hash, created_at DESC);

CREATE TABLE IF NOT EXISTS registration_email_tickets (
    token_hash TEXT NOT NULL PRIMARY KEY,
    email_key TEXT NOT NULL CHECK (email_key <> '' AND length(CAST(email_key AS BLOB)) = length(email_key)),
    delivery_email TEXT NOT NULL,
    challenge_generation INTEGER NOT NULL CHECK (challenge_generation BETWEEN 1 AND 9223372036854775807),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
    consumed_at TEXT CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', consumed_at) IS consumed_at)
) STRICT;
CREATE INDEX IF NOT EXISTS registration_email_tickets_email_created_idx ON registration_email_tickets (email_key, created_at DESC);
