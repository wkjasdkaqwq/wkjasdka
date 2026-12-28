-- Persist self-reported sponsor badge awards by immutable account id.
-- The award is idempotent per account; the self_reported source is auditable.
CREATE TABLE IF NOT EXISTS community_sponsor_badges (
    account_id TEXT NOT NULL PRIMARY KEY REFERENCES login_users(account_id) ON DELETE CASCADE,
    awarded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', awarded_at) IS awarded_at),
    award_source TEXT NOT NULL DEFAULT 'self_reported' CHECK (award_source = 'self_reported')
) STRICT;

-- A ticket is created only after validating the account session on the
-- account.specialgo.net top-level navigation. It is short-lived and consumed
-- atomically with the badge insert; only hashes of raw tickets are persisted.
CREATE TABLE IF NOT EXISTS community_sponsor_claim_tickets (
    ticket_hash TEXT NOT NULL PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES login_users(account_id) ON DELETE CASCADE,
    source_session_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
    state_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
    expires_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
    consumed_at TEXT CHECK (consumed_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', consumed_at) IS consumed_at)
) STRICT;
CREATE INDEX IF NOT EXISTS community_sponsor_claim_tickets_expires_idx
    ON community_sponsor_claim_tickets(expires_at);

UPDATE schema_meta SET schema_version = 7, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1;
