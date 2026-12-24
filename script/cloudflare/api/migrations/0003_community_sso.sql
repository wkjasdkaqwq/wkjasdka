-- Production D1 schema, migration 0003: Community SSO, Community sessions,
-- Community account links/profiles and the account preference tables that the
-- Community profile import reads (migration item 3).
-- Ported from Render's initializeDatabase() community tables
-- (script/render/server.js 963-1015, 1186-1210) and community-profile-sync.js,
-- with the account_id identity decision of 0001 applied: community rows
-- reference login_users(account_id), never the mutable username, so renaming
-- an account cannot orphan or reassign Community state.
--
-- Render used pg_advisory_xact_lock to serialise Community handle allocation.
-- D1 has no interactive transactions or advisory locks, so the allocation is
-- arbitrated by UNIQUE(community_username): concurrent pickers collide and the
-- loser retries with the next candidate (see lib/community-profile-sync.ts).

-- Authorization codes for /api/sso/community/authorize (PKCE, 60 s, one use).
CREATE TABLE IF NOT EXISTS community_sso_codes (
    code_hash TEXT NOT NULL PRIMARY KEY,
    state_hash TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    client_id TEXT NOT NULL CHECK (client_id IN ('wkjasdka-community', 'wkjasdka-community-connect')),
    redirect_uri TEXT NOT NULL,
    source_session_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
    consumed_at TEXT CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', consumed_at) IS consumed_at)
) STRICT;
CREATE INDEX IF NOT EXISTS community_sso_codes_expires_at_idx ON community_sso_codes (expires_at);

-- Community sessions. expires_at is the source session's expiry at issue time;
-- a Community session additionally dies with its source session and account
-- (ON DELETE CASCADE on both references).
CREATE TABLE IF NOT EXISTS community_sessions (
    token_hash TEXT NOT NULL PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    source_session_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at)
) STRICT;
CREATE INDEX IF NOT EXISTS community_sessions_expires_at_idx ON community_sessions (expires_at);
CREATE INDEX IF NOT EXISTS community_sessions_source_idx ON community_sessions (source_session_hash);

-- "This SpecialGo account is registered for Community."
-- selected_profile_fields / last_manual_profile_fields: JSON arrays of the
-- COMMUNITY_PROFILE_SYNC_FIELDS values (Render: TEXT[]).
CREATE TABLE IF NOT EXISTS community_account_links (
    account_id TEXT NOT NULL PRIMARY KEY REFERENCES login_users(account_id) ON DELETE CASCADE,
    linked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', linked_at) IS linked_at),
    link_method TEXT NOT NULL CHECK (link_method IN ('legacy_session', 'explicit_confirmation')),
    selected_profile_fields TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(selected_profile_fields) AND json_type(selected_profile_fields) = 'array'),
    initial_profile_synced_at TEXT CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', initial_profile_synced_at) IS initial_profile_synced_at),
    manual_profile_synced_at TEXT CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', manual_profile_synced_at) IS manual_profile_synced_at),
    last_manual_profile_fields TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(last_manual_profile_fields) AND json_type(last_manual_profile_fields) = 'array')
) STRICT;

-- Community's own copy of the public profile (filled by importCommunityProfileFields).
CREATE TABLE IF NOT EXISTS community_profiles (
    account_id TEXT NOT NULL PRIMARY KEY REFERENCES login_users(account_id) ON DELETE CASCADE,
    community_username TEXT NOT NULL,
    uid INTEGER NOT NULL CHECK (uid >= 0),
    nickname TEXT,
    gender TEXT,
    birth_date TEXT CHECK (birth_date IS NULL OR strftime('%Y-%m-%d', birth_date) IS birth_date),
    description TEXT,
    avatar_key TEXT,
    phone_number TEXT,
    email TEXT,
    preferred_locale TEXT,
    appearance_preference TEXT,
    display_format TEXT CHECK (display_format IS NULL OR (json_valid(display_format) AND json_type(display_format) = 'object')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at) IS updated_at)
) STRICT;
-- D1 has no advisory locks; handle allocation relies on this uniqueness.
CREATE UNIQUE INDEX IF NOT EXISTS community_profiles_community_username_idx ON community_profiles (community_username);
CREATE UNIQUE INDEX IF NOT EXISTS community_profiles_uid_idx ON community_profiles (uid);

-- Account preference tables read by the Community profile import (language,
-- appearance, display format). Ported from server.js; keyed by account_id.
CREATE TABLE IF NOT EXISTS account_language_preferences (
    account_id TEXT NOT NULL PRIMARY KEY REFERENCES login_users(account_id) ON DELETE CASCADE,
    primary_locale TEXT NOT NULL CHECK (primary_locale IN ('en', 'zh-CN', 'ru', 'de', 'fr', 'zh-HK', 'zh-TW', 'zh-MO')),
    additional_locales TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(additional_locales) AND json_type(additional_locales) = 'array'),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at) IS updated_at)
) STRICT;

CREATE TABLE IF NOT EXISTS account_appearance_preferences (
    account_id TEXT NOT NULL PRIMARY KEY REFERENCES login_users(account_id) ON DELETE CASCADE,
    appearance_preference TEXT NOT NULL DEFAULT 'system' CHECK (appearance_preference IN ('dark', 'light', 'system')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at) IS updated_at)
) STRICT;

CREATE TABLE IF NOT EXISTS account_display_format_preferences (
    account_id TEXT NOT NULL PRIMARY KEY REFERENCES login_users(account_id) ON DELETE CASCADE,
    display_format TEXT NOT NULL DEFAULT '{"dateOrder":"YMD","monthDisplay":"numeric","dateSeparator":"period","timeFormat":"12-hour","midnightHour":"zero","amPmMarker":"shown"}' CHECK (json_valid(display_format) AND json_type(display_format) = 'object'),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at) IS updated_at)
) STRICT;

UPDATE schema_meta SET schema_version = 3, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1;
