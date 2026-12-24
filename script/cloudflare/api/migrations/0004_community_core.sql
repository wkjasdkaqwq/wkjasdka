-- Production D1 schema, migration 0004: Community core (migration item 4).
-- Ported from Render's community_posts / community_post_comments /
-- community_post_reactions / community_post_bookmarks / community_post_views /
-- community_friend_requests (pg_schema.json; created in server.js
-- initializeDatabase()). The 0001 identity decision applies: every Community
-- row references login_users(account_id), never the mutable username, so a
-- rename keeps posts, comments and friendships attached to the same account.
--
-- Concurrency notes (D1 has no interactive transactions):
--   * counters (likes, comments, bookmarks, views) are derived with COUNT(*)
--     from the relation tables instead of denormalised columns, so they cannot
--     drift under concurrent writes.
--   * reactions/bookmarks/views are idempotent upserts keyed by
--     (post_id, account_id); the client may safely retry.
--   * rate limits (posts 5 / 10 min, comments 20 / 1 h) are enforced with a
--     conditional INSERT guarded by the batch's _txn_guard, so two parallel
-- submissions cannot both pass the limit check (see community-core.ts).

-- Community handle lookup key (NFKC + full case fold, src/identity). Render
-- matched handles with PostgreSQL LOWER(), which SQLite's ASCII-only lower()
-- cannot reproduce; the key keeps the same "case-insensitive, Unicode-aware"
-- lookup and additionally makes handles unique under that fold.
ALTER TABLE community_profiles ADD COLUMN community_username_key TEXT;
UPDATE community_profiles SET community_username_key = lower(community_username) WHERE community_username_key IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS community_profiles_community_username_key_idx ON community_profiles (community_username_key);

CREATE TABLE IF NOT EXISTS community_posts (
    id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 36 AND id GLOB '????????-????-????-????-????????????' AND length(replace(id, '-', '')) = 32 AND replace(id, '-', '') NOT GLOB '*[^0-9a-f]*'),
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 5000),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    is_hidden INTEGER NOT NULL DEFAULT 0 CHECK (is_hidden IN (0, 1))
) STRICT;
-- Feed: WHERE is_hidden = 0 OR account_id = :viewer ORDER BY created_at DESC, id DESC
CREATE INDEX IF NOT EXISTS community_posts_feed_idx ON community_posts (is_hidden, created_at DESC, id DESC);
-- Profile feed and the post rate limit (account_id + recent window).
CREATE INDEX IF NOT EXISTS community_posts_account_idx ON community_posts (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS community_post_comments (
    id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 36 AND id GLOB '????????-????-????-????-????????????' AND length(replace(id, '-', '')) = 32 AND replace(id, '-', '') NOT GLOB '*[^0-9a-f]*'),
    post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 2000),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at)
) STRICT;
CREATE INDEX IF NOT EXISTS community_post_comments_post_idx ON community_post_comments (post_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS community_post_comments_account_idx ON community_post_comments (account_id, created_at);

CREATE TABLE IF NOT EXISTS community_post_reactions (
    post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    reaction TEXT NOT NULL CHECK (reaction IN ('like', 'dislike')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at) IS updated_at),
    PRIMARY KEY (post_id, account_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS community_post_reactions_count_idx ON community_post_reactions (post_id, reaction);

CREATE TABLE IF NOT EXISTS community_post_bookmarks (
    post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    PRIMARY KEY (post_id, account_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS community_post_views (
    post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    PRIMARY KEY (post_id, account_id)
) STRICT, WITHOUT ROWID;

-- One row per unordered pair (account_a < account_b, BINARY collation =
-- Render's LEAST/GREATEST(... COLLATE "C")). Written by migration item 5; the
-- Community feed/detail already read it for friendRequestStatus.
CREATE TABLE IF NOT EXISTS community_friend_requests (
    id TEXT NOT NULL PRIMARY KEY CHECK (length(id) = 36 AND id GLOB '????????-????-????-????-????????????' AND length(replace(id, '-', '')) = 32 AND replace(id, '-', '') NOT GLOB '*[^0-9a-f]*'),
    account_a TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    account_b TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    requester_account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at) IS updated_at),
    CHECK (account_a < account_b),
    CHECK (requester_account_id = account_a OR requester_account_id = account_b),
    UNIQUE (account_a, account_b)
) STRICT;
CREATE INDEX IF NOT EXISTS community_friend_requests_b_idx ON community_friend_requests (account_b, status);
CREATE INDEX IF NOT EXISTS community_friend_requests_requester_idx ON community_friend_requests (requester_account_id, status);

UPDATE schema_meta SET schema_version = 4, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1;
