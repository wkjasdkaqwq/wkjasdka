-- Apply explicitly after reviewing the account-avatar deployment.
-- This migration is intentionally not executed automatically during service startup.
ALTER TABLE account_profiles
    ADD COLUMN IF NOT EXISTS avatar_key TEXT;
