-- LOCAL REHEARSAL ONLY: NOT A MIGRATION. Do not apply to any D1 database.
-- Intentionally incomplete: email tables and all application writers/readers are
-- unchanged. Caller MUST wrap this whole file in one transaction and rollback
-- on any error. The guard is the first data-changing operation.
CREATE TABLE _identity_empty_guard (ok INTEGER NOT NULL CHECK(ok = 1)) STRICT;
INSERT INTO _identity_empty_guard(ok) SELECT CASE WHEN (
    EXISTS (SELECT 1 FROM login_users LIMIT 1) OR
    EXISTS (SELECT 1 FROM login_sessions LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_totp LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_recovery_code_sets LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_two_step_settings LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_recovery_codes LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_recovery_action_otps LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_recovery_action_send_events LIMIT 1) OR
    EXISTS (SELECT 1 FROM login_totp_challenges LIMIT 1) OR
    EXISTS (SELECT 1 FROM login_mfa_send_events LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_phone_numbers LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_phone_pending_otps LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_phone_send_reservations LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_phone_send_events LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_webauthn_users LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_passkeys LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_passkey_registration_challenges LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_passkey_authentication_challenges LIMIT 1) OR
    EXISTS (SELECT 1 FROM login_session_handoffs LIMIT 1) OR
    EXISTS (SELECT 1 FROM community_sso_codes LIMIT 1) OR
    EXISTS (SELECT 1 FROM community_sessions LIMIT 1) OR
    EXISTS (SELECT 1 FROM community_account_links LIMIT 1) OR
    EXISTS (SELECT 1 FROM community_posts LIMIT 1) OR
    EXISTS (SELECT 1 FROM community_post_reactions LIMIT 1) OR
    EXISTS (SELECT 1 FROM community_post_bookmarks LIMIT 1) OR
    EXISTS (SELECT 1 FROM community_post_views LIMIT 1) OR
    EXISTS (SELECT 1 FROM community_post_comments LIMIT 1) OR
    EXISTS (SELECT 1 FROM app_migrations LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_language_preferences LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_appearance_preferences LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_display_format_preferences LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_language_sync_codes LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_language_sync_sessions LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_profiles LIMIT 1) OR
    EXISTS (SELECT 1 FROM community_profiles LIMIT 1) OR
    EXISTS (SELECT 1 FROM community_friend_requests LIMIT 1) OR
    EXISTS (SELECT 1 FROM community_push_subscriptions LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_email_addresses LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_email_preferences LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_email_preference_pending_otps LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_email_unverified_addresses LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_email_pending_otps LIMIT 1) OR
    EXISTS (SELECT 1 FROM account_email_send_events LIMIT 1) OR
    EXISTS (SELECT 1 FROM registration_email_challenges LIMIT 1) OR
    EXISTS (SELECT 1 FROM registration_email_send_events LIMIT 1) OR
    EXISTS (SELECT 1 FROM registration_email_tickets LIMIT 1) OR
    EXISTS (SELECT 1 FROM migration_test_security_rate_limits LIMIT 1)
) THEN 0 ELSE 1 END;
DROP TABLE _identity_empty_guard;

CREATE TABLE login_users_identity_rebuild (
    username TEXT NOT NULL PRIMARY KEY CHECK (length(username) > 0 AND instr(username, char(0)) = 0),
    username_key TEXT NOT NULL COLLATE BINARY CHECK (length(username_key) > 0 AND instr(username_key, char(0)) = 0),
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    password_changed_at TEXT CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', password_changed_at) IS password_changed_at)
) STRICT;
DROP TABLE login_users;
ALTER TABLE login_users_identity_rebuild RENAME TO login_users;
CREATE UNIQUE INDEX login_users_identity_key_v1_idx ON login_users (username_key COLLATE BINARY);

CREATE TABLE community_profiles_identity_rebuild (
    username TEXT NOT NULL PRIMARY KEY REFERENCES login_users(username) ON UPDATE CASCADE ON DELETE CASCADE,
    community_username TEXT NOT NULL CHECK (length(community_username) > 0 AND instr(community_username, char(0)) = 0),
    community_username_key TEXT NOT NULL COLLATE BINARY CHECK (length(community_username_key) > 0 AND instr(community_username_key, char(0)) = 0),
    uid INTEGER NOT NULL CHECK (uid >= 0),
    nickname TEXT,
    gender TEXT,
    birth_date TEXT CHECK (strftime('%Y-%m-%d', birth_date) IS birth_date),
    description TEXT,
    avatar_key TEXT,
    specialgo_uid INTEGER,
    phone_number TEXT,
    email TEXT,
    preferred_locale TEXT,
    appearance_preference TEXT,
    display_format TEXT CHECK (display_format IS NULL OR json_valid(display_format)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at) IS updated_at)
) STRICT;
DROP TABLE community_profiles;
ALTER TABLE community_profiles_identity_rebuild RENAME TO community_profiles;
CREATE UNIQUE INDEX community_profiles_identity_key_v1_idx ON community_profiles (community_username_key COLLATE BINARY);
