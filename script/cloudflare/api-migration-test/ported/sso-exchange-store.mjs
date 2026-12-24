// Experimental storage primitives only; NOT an HTTP route or a production port.
// Requires migrations/0001_initial.sql exactly as reviewed (no extra triggers),
// D1 batch atomicity/ordering, foreign keys, primary writes, and Web Crypto.
// No credentials, verifier or state are stored in plaintext. The PKCE S256
// challenge is a public digest, as in the original implementation.
//
// A batch consists of (1) an INSERT with a LEFT JOIN that ALWAYS attempts one
// row: ineligible codes yield NULL NOT NULL fields and abort the entire batch;
// (2) consumption; (3) a constraint-failing SQL guard if the postcondition is
// absent. It does NOT depend on changes(), nor on post-commit row-count checks
// to undo a bad write. Batch errors include both invalid credentials and storage
// failures and deliberately propagate indistinguishably; HTTP mapping is out of
// scope. A network error can be an ambiguous commit: never return the token on
// error and do not assume a thrown error implies the server did not commit.

const COMMUNITY_CALLBACKS = Object.freeze({
    'wkjasdka-community': 'https://liuyanlin.wkjasdka.net/community/sso/callback',
    'wkjasdka-community-connect': 'https://connect.specialgo.net/community/sso/callback'
});
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const encoder = new TextEncoder();
const isHexToken = value => typeof value === 'string' && value.length === 64 && /^[a-f0-9]+$/i.test(value);
const isState = value => typeof value === 'string' && value.length === 43 && /^[A-Za-z0-9_-]+$/.test(value);
const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
async function digest(value) {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}
async function sameState(left, right) {
    // HMAC verification supplies a timing-resistant equality comparison through
    // WebCrypto on both Workers and Node. Both inputs have fixed validated size.
    const key = await crypto.subtle.importKey('raw', crypto.getRandomValues(new Uint8Array(32)),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(left));
    return crypto.subtle.verify('HMAC', key, signature, encoder.encode(right));
}
async function newToken() {
    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    return { token, tokenHash: hex(await digest(token)) };
}
function challengeFromDigest(bytes) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function invalid() { return { ok: false, reason: 'invalid_input' }; }
function assertResult(result) {
    // This is only a response/adapter sanity check, not an atomicity mechanism.
    if (!Array.isArray(result) || result.length !== 3 || result.some(r => r?.success !== true)
        || !Array.isArray(result[0].results) || result[0].results.length !== 1) {
        throw new Error('Invalid D1 batch response');
    }
    return result[0].results[0];
}

/** Redeem a Community SSO code. Invalid/missing/expired/mismatched DB rows
 * cause the batch to throw (just like storage errors); format errors return
 * invalid_input. Caller must not issue any cookie unless ok:true is returned.
 * This primitive neither creates authorization codes nor handles HTTP cookies. */
export async function exchangeCommunityCode(db, { code, state, stateCookie, verifier, clientId, redirectUri } = {}) {
    if (!isHexToken(code) || !isState(state) || !isState(stateCookie) || !isState(verifier)
        || typeof clientId !== 'string' || typeof redirectUri !== 'string'
        || !Object.hasOwn(COMMUNITY_CALLBACKS, clientId) || COMMUNITY_CALLBACKS[clientId] !== redirectUri) return invalid();
    if (!await sameState(state, stateCookie)) return invalid();
    const [codeHashBytes, stateHashBytes, verifierDigest] = await Promise.all([
        digest(code), digest(state), digest(verifier)
    ]);
    const codeHash = hex(codeHashBytes);
    const challenge = challengeFromDigest(verifierDigest);
    // Preserve the original timing-resistant PKCE comparison. This read is
    // advisory only: all fields, including challenge, are checked again in the
    // atomic write. A stale read can reject a valid request, never grant one.
    const stored = await db.prepare('SELECT code_challenge FROM community_sso_codes WHERE code_hash = ?')
        .bind(codeHash).first();
    if (!isState(stored?.code_challenge) || !await sameState(challenge, stored.code_challenge)) return invalid();
    const fresh = await newToken();
    const insert = db.prepare(`
        INSERT INTO community_sessions (token_hash, username, source_session_hash, expires_at)
        SELECT ?, source.username, source.token_hash, source.expires_at
        FROM (SELECT 1) AS anchor
        LEFT JOIN community_sso_codes AS code ON code.code_hash = ? AND code.state_hash = ?
            AND code.client_id = ? AND code.redirect_uri = ? AND code.code_challenge = ?
            AND code.consumed_at IS NULL AND code.expires_at > ${NOW}
        LEFT JOIN login_sessions AS source ON source.token_hash = code.source_session_hash
            AND source.expires_at > ${NOW}
        RETURNING username, source_session_hash, expires_at
    `).bind(fresh.tokenHash, codeHash, hex(stateHashBytes), clientId, redirectUri, challenge);
    const consume = db.prepare(`UPDATE community_sso_codes SET consumed_at = ${NOW}
        WHERE code_hash = ? AND consumed_at IS NULL`).bind(codeHash);
    const guard = db.prepare(`
        INSERT INTO community_sessions (token_hash, username, source_session_hash, expires_at)
        SELECT NULL, NULL, NULL, NULL WHERE NOT EXISTS (
            SELECT 1 FROM community_sso_codes AS code
            JOIN community_sessions AS made ON made.token_hash = ? AND made.source_session_hash = code.source_session_hash
            JOIN login_sessions AS source ON source.token_hash = code.source_session_hash
            WHERE code.code_hash = ? AND code.consumed_at IS NOT NULL
              AND code.expires_at > ${NOW} AND source.expires_at > ${NOW}
              AND made.username = source.username AND made.expires_at = source.expires_at
        )
    `).bind(fresh.tokenHash, codeHash);
    const row = assertResult(await db.batch([insert, consume, guard]));
    return { ok: true, token: fresh.token, username: row.username,
        sourceSessionHash: row.source_session_hash, expiresAt: row.expires_at };
}

/** Redeem a one-use login handoff. The derived login session is independent of
 * the source after commit, matching the original /api/session/exchange.
 * Deliberately does not persist User-Agent: review metadata handling separately
 * before integration (the original endpoint records a truncated User-Agent). */
export async function exchangeLoginHandoff(db, { handoffCode } = {}) {
    const code = typeof handoffCode === 'string' ? handoffCode.trim() : '';
    if (!isHexToken(code)) return invalid();
    const [codeHashBytes, fresh] = await Promise.all([digest(code), newToken()]);
    const codeHash = hex(codeHashBytes);
    const insert = db.prepare(`
        INSERT INTO login_sessions (token_hash, username, expires_at)
        SELECT ?, source.username, strftime('%Y-%m-%dT%H:%M:%fZ','now','+64 days')
        FROM (SELECT 1) AS anchor
        LEFT JOIN login_session_handoffs AS handoff ON handoff.handoff_token_hash = ?
            AND handoff.consumed_at IS NULL AND handoff.expires_at > ${NOW}
        LEFT JOIN login_sessions AS source ON source.token_hash = handoff.session_token_hash
            AND source.expires_at > ${NOW}
        RETURNING username, expires_at
    `).bind(fresh.tokenHash, codeHash);
    const consume = db.prepare(`UPDATE login_session_handoffs SET consumed_at = ${NOW}
        WHERE handoff_token_hash = ? AND consumed_at IS NULL`).bind(codeHash);
    const guard = db.prepare(`
        INSERT INTO login_sessions (token_hash, username, expires_at)
        SELECT NULL, NULL, NULL WHERE NOT EXISTS (
            SELECT 1 FROM login_session_handoffs AS handoff
            JOIN login_sessions AS source ON source.token_hash = handoff.session_token_hash
            JOIN login_sessions AS made ON made.token_hash = ? AND made.username = source.username
            WHERE handoff.handoff_token_hash = ? AND handoff.consumed_at IS NOT NULL
              AND handoff.expires_at > ${NOW} AND source.expires_at > ${NOW}
        )
    `).bind(fresh.tokenHash, codeHash);
    const row = assertResult(await db.batch([insert, consume, guard]));
    return { ok: true, token: fresh.token, username: row.username, expiresAt: row.expires_at };
}
