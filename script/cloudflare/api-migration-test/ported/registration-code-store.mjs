// LOCAL EXPERIMENT ONLY. Not mounted, deployed, or production-ready. This is
// ONLY verification storage for server.js:5773-5843, not sending or registration.
// It requires the unmodified migrations/0001_initial.sql, no additional triggers,
// primary/consistent D1 reads and writes, and atomic, sequential D1 batch on one
// SQLite connection. In particular the guard assumes SQLite changes() reports
// the immediately preceding UPDATE's direct row count inside the same batch;
// this MUST be verified on actual Cloudflare D1 before any integration.
//
// API: verifyRegistrationCode(db, { email, code, secret }). The caller supplies
// the ALREADY canonicalized email and the high-entropy registration HMAC secret;
// this module does not obtain either from configuration. The code is trimmed
// and uppercased like Render and must be exactly five ASCII alphanumerics. The
// email is only checked for basic type/size, NOT for validity or normalization.
// Returns {ok:true, registrationToken, expiresInSeconds:1800, expiresAt} only
// after a confirmed successful batch response, otherwise {ok:false}; failure
// causes (including invalid, expired, DB errors and configuration errors) have
// the same return value, NOT necessarily indistinguishable timing or DB activity.
// Inactive challenges still branch on code equality, potentially leaking a match
// through side channels; this must be redesigned and evaluated before integration.
// Callers must neither log inputs/results nor return a token unless ok:true.
// No error text from dependencies is propagated.
//
// The initial read is ONLY for credentials.safeHexEqual and a challenge
// snapshot; it does not authorize any write. Wrong-code attempts use a single
// guarded UPDATE, incrementing the current value (not the stale read). On a
// match, the batch (1) inserts a ticket only if all challenge predicates match,
// forcing NOT NULL failure otherwise; (2) consumes the same still-live row;
// (3) forces a constraint error unless changes() is exactly one AND both rows'
// postconditions, including expiry, remain valid. Returning zero rows by itself
// NEVER rolls back a D1 batch. The ticket hash is never derived from SQL random.
// All comparisons use binary identity, the exact pre-read hash and timestamps,
// plus the current email, attempts < 5, consumed state and DB time at write.
// The timestamp snapshot detects normal replacement, not every possible ABA:
// this schema has no generation ID, and a delete/reissue with an identical hash
// and timestamps is indistinguishable. A sender MUST NOT rely on these fields
// as a unique generation and needs a reviewed, non-reused generation ID and
// atomic issuance/revocation protocol in a future migration. A same-code reissue
// also cannot revoke prior knowledge of that code. New issuance must coordinate
// with ticket invalidation; neither of those operations is implemented here.
//
// SQLite timestamps are canonical UTC millisecond TEXT, compared to DB time.
// Success cleanup of expired/consumed tickets from Render is intentionally
// omitted; records can accumulate. The ticket is independent after commit; this
// module does not consume it, create an account, verify cross-table email
// uniqueness, or provide transactional registration. Email syntax/legality,
// canonicalization, Unicode/case handling and cross-table uniqueness are NOT
// implemented. Sending, issuance, retry/idempotency, delivery/revocation races,
// rate limiting, secret provisioning/rotation, security/abuse controls, HTTP,
// access-log redaction, and account/session creation are NOT implemented.
// DB/client clock semantics, nodejs_compat, security review, real Cloudflare
// Workers/D1 transactions, changes(), failures, concurrency and multi-region
// behavior remain unverified. Local SQLite tests do not establish D1 parity.
// Network/response errors (or a malformed result) may follow a COMMIT: return no
// token, do not assume rollback, and do not retry as if the outcome were known.

import { generateRegistrationToken, hmacRegistrationValue, safeHexEqual } from './credentials.mjs';

export const REGISTRATION_CODE_ATTEMPT_LIMIT = 5;
export const REGISTRATION_TICKET_TTL_SECONDS = 1800;

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const PLUS_30_MINUTES = "strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 minutes')";
const HEX_HASH = /^[a-f0-9]{64}$/i;
const CODE = /^[A-Z0-9]{5}$/;

// Canonical timestamp sanity checks do not replace the DB's own constraints.
function canonicalInstant(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
    const n = Date.parse(value);
    return Number.isFinite(n) && new Date(n).toISOString() === value;
}
function rejected() { return { ok: false }; }

/** Verify and consume an existing challenge, issuing one hashed 30-minute ticket.
 * This primitive has no issuer, sender, HTTP handler, test hooks, or retry loop. */
export async function verifyRegistrationCode(db, input) {
    try {
        const { email, secret } = input || {};
        const code = typeof input?.code === 'string' ? input.code.trim().toUpperCase() : '';
        if (typeof email !== 'string' || email.length < 1 || email.length > 1024 || !CODE.test(code)) return rejected();

        const candidateHash = hmacRegistrationValue(`registration-email-code:${email}:${code}`, secret);
        // Do not use stale attempts/consumed/expiry as authorization. The snapshot
        // also binds the write to this observed generation as far as this schema permits.
        const snapshot = await db.prepare(`SELECT code_hash, created_at, expires_at
            FROM registration_email_challenges WHERE email = ? COLLATE BINARY`).bind(email).first();
        if (snapshot === null) return rejected();
        if (!snapshot || typeof snapshot.code_hash !== 'string' || snapshot.code_hash.length !== 64 || !HEX_HASH.test(snapshot.code_hash)
            || !canonicalInstant(snapshot.created_at) || !canonicalInstant(snapshot.expires_at)) return rejected();

        const { code_hash: observedHash, created_at: createdAt, expires_at: challengeExpiresAt } = snapshot;
        if (!safeHexEqual(observedHash, candidateHash)) {
            // Only a still-identical, active challenge may be charged. increments
            // serialize at the DB, so even simultaneous failures cannot exceed 5.
            const result = await db.prepare(`UPDATE registration_email_challenges
                SET attempts = attempts + 1
                WHERE email = ? COLLATE BINARY AND code_hash = ? COLLATE BINARY
                  AND created_at = ? AND expires_at = ? AND attempts >= 0 AND attempts < 5
                  AND consumed_at IS NULL AND expires_at > ${NOW}
                RETURNING email`).bind(email, observedHash, createdAt, challengeExpiresAt).all();
            if (!result || result.success !== true || !Array.isArray(result.results)
                || result.results.length > 1 || (result.results.length === 1 && result.results[0]?.email !== email)) return rejected();
            return rejected();
        }

        const registrationToken = generateRegistrationToken();
        const ticketHash = hmacRegistrationValue(`registration-ticket:${registrationToken}`, secret);
        // A LEFT JOIN deliberately yields NULL email on ineligibility, causing a
        // real constraint error rather than an apparently successful zero-row insert.
        const insert = db.prepare(`INSERT INTO registration_email_tickets
            (token_hash, email, created_at, expires_at)
            SELECT ?, c.email, ${NOW}, ${PLUS_30_MINUTES}
            FROM (SELECT 1) AS anchor
            LEFT JOIN registration_email_challenges AS c
              ON c.email = ? COLLATE BINARY AND c.code_hash = ? COLLATE BINARY
              AND c.created_at = ? AND c.expires_at = ?
              AND c.attempts >= 0 AND c.attempts < 5
              AND c.consumed_at IS NULL AND c.expires_at > ${NOW}
            RETURNING token_hash, email, created_at, expires_at`)
            .bind(ticketHash, email, observedHash, createdAt, challengeExpiresAt);
        const consume = db.prepare(`UPDATE registration_email_challenges SET consumed_at = ${NOW}
            WHERE email = ? COLLATE BINARY AND code_hash = ? COLLATE BINARY
              AND created_at = ? AND expires_at = ? AND attempts >= 0 AND attempts < 5
              AND consumed_at IS NULL AND expires_at > ${NOW}
              AND EXISTS (SELECT 1 FROM registration_email_tickets AS t
                          WHERE t.token_hash = ? COLLATE BINARY AND t.email = ? COLLATE BINARY
                            AND t.consumed_at IS NULL AND t.expires_at > ${NOW})
            RETURNING email`)
            .bind(email, observedHash, createdAt, challengeExpiresAt, ticketHash, email);
        // The previous UPDATE's direct change count is essential: a pre-existing
        // consumed_at cannot be mistaken for THIS update. The intentionally bad
        // insert targets a NOT NULL column and rolls back the whole batch.
        const guard = db.prepare(`INSERT INTO registration_email_challenges (email, code_hash, expires_at)
            SELECT NULL, NULL, NULL WHERE changes() IS NOT 1 OR NOT EXISTS (
              SELECT 1 FROM registration_email_challenges AS c
              JOIN registration_email_tickets AS t ON t.token_hash = ? COLLATE BINARY
              WHERE c.email = ? COLLATE BINARY AND c.code_hash = ? COLLATE BINARY
                AND c.created_at = ? AND c.expires_at = ? AND c.attempts >= 0 AND c.attempts < 5
                AND c.consumed_at IS NOT NULL AND c.expires_at > ${NOW}
                AND t.email = c.email COLLATE BINARY AND t.consumed_at IS NULL
                AND t.expires_at > ${NOW}
                AND t.expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', t.created_at, '+30 minutes')
            )`).bind(ticketHash, email, observedHash, createdAt, challengeExpiresAt);
        const result = await db.batch([insert, consume, guard]);
        if (!Array.isArray(result) || result.length !== 3 || result.some(r => r?.success !== true)
            || !Array.isArray(result[0].results) || result[0].results.length !== 1
            || !Array.isArray(result[1].results) || result[1].results.length !== 1
            || !Array.isArray(result[2].results) || result[2].results.length !== 0) return rejected();
        const ticket = result[0].results[0];
        if (!ticket || ticket.token_hash !== ticketHash || ticket.email !== email
            || result[1].results[0]?.email !== email
            || !canonicalInstant(ticket.created_at) || !canonicalInstant(ticket.expires_at)
            || Date.parse(ticket.expires_at) - Date.parse(ticket.created_at) !== REGISTRATION_TICKET_TTL_SECONDS * 1000) return rejected();
        return { ok: true, registrationToken, expiresInSeconds: REGISTRATION_TICKET_TTL_SECONDS, expiresAt: ticket.expires_at };
    } catch (_) {
        // Transport errors and constraint errors cannot safely be distinguished.
        // In particular, a thrown batch is NOT proof that it did not commit.
        return rejected();
    }
}
