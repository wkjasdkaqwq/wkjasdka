-- Production D1 schema, migration 0005: Community Web Push subscriptions
-- (migration item 7). Ported from Render's community_push_subscriptions
-- (server.js initializeDatabase() 1232-1244):
--   endpoint PK, username FK ON UPDATE CASCADE ON DELETE CASCADE,
--   p256dh, auth, created_at, updated_at, index on username.
-- The 0001 identity decision applies: subscriptions reference
-- login_users(account_id), so a rename keeps every device subscribed and a
-- deleted account loses its devices (Render's ON DELETE CASCADE).
-- Upserts stay keyed by endpoint (Render ON CONFLICT (endpoint) DO UPDATE),
-- so a browser that re-subscribes with the same endpoint refreshes its keys
-- and owner instead of piling up rows.
CREATE TABLE IF NOT EXISTS community_push_subscriptions (
    endpoint TEXT NOT NULL PRIMARY KEY CHECK (length(endpoint) BETWEEN 1 AND 4096),
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    p256dh TEXT NOT NULL CHECK (length(p256dh) BETWEEN 16 AND 256),
    auth TEXT NOT NULL CHECK (length(auth) BETWEEN 16 AND 256),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', updated_at) IS updated_at)
) STRICT;
-- Delivery reads "latest 50 devices of one account" (community-push-delivery.js).
CREATE INDEX IF NOT EXISTS community_push_subscriptions_account_idx ON community_push_subscriptions (account_id, updated_at DESC);

UPDATE schema_meta SET schema_version = 5, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1;
