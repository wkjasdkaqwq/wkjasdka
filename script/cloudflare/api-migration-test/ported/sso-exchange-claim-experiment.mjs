// LOCAL SYNTHETIC EXPERIMENT ONLY. NEVER deploy, migrate, mount, or route traffic.
// This is not imported by the Worker, and is NOT an applied migration. Use only
// an empty local SQLite database, 0001_initial.sql, and LOCAL_ONLY_CLAIM_SCHEMA.
//
// A batch needs one authoritative, serialized, transactional connection, ordered
// statements, connection-local changes(), SQLite RETURNING and enabled FKs.
// None of these assumptions is verified for this experiment on remote D1; local
// node:sqlite is not D1. No extra business/claim triggers or hostile adapter are
// supported. Foreign keys must be enabled and existing rows must be consistent;
// this module does not check those prerequisites. Fault-injection triggers and
// disabled-FK tests deliberately violate these premises.
//
// The first statement creates a temporary-in-meaning marker for EVERY request:
// claimed=1 is the conditional claim, claimed=0 is its negative witness. This
// makes an ignored claim distinguishable from confirmed invalidity. Even an
// invalid request performs marker INSERT/UPDATE/DELETE, with write and contention
// costs. The marker row is logically deleted before commit, including invalid
// input; no physical erasure from storage, WAL, logs or backups is guaranteed.
// Marker data includes username and hashed identifiers. The authorization
// linearization point of a COMMITTED exchange is its claim statement, under the
// write transaction's serialization: ticket and source must expire strictly
// after its single database-clock millisecond. Expiry at equality is invalid;
// no later wall-clock recheck retroactively changes that decision. Consequently a
// community session may already be expired by commit/delivery; handoff sessions
// are independent and expire 64 days after the claim's DB time. This is a chosen
// experiment contract, not a claim of perfect parity with PostgreSQL/Render:
// PostgreSQL NOW() is transaction-start time; legacy handoff expiry uses the
// application's clock, and its session also stores a User-Agent.
//
// Each write is chained through changes(); a phase CHECK guard validates actual
// linked rows, not just a post-commit count. Deletion requires phase=1. A final
// SELECT raises a SQLite integer-overflow error unless deletion changed exactly
// one row and no marker remains. Unlike a guard INSERT, this SELECT cannot be
// suppressed by a table trigger. Constraints and SQL errors must abort the batch.
// Deletion rechecks the postcondition, and the final SELECT returns a fresh
// linked-row proof of selected fields. Some unsupported AFTER DELETE mutations
// are detected only after commit, while other changes are not detected at all;
// none can be guaranteed rolled back by client-side reply validation. The reply
// checks batch shape and specified linked fields, but negative proof fields may
// be shape-checked only; no check authenticates a fabricated adapter response.
// Detectably malformed or lost replies return error even if committed: never
// return a token or assume rollback. Skipped/fabricated statements by an adapter, untrusted triggers,
// ABA/reassignment of source session identities, time/clock trust, PKCE timing,
// issuance, rate limits, cleanup, HTTP and real authentication remain unresolved.
// 0001 has no immutable issuance identity or non-reusable ticket generation:
// reassigning a source token can redeem as a different username, and deleting
// and reissuing an identical ticket can permit another redemption. Tests expose
// both blockers. One-time behavior assumes no such reassignment or token reuse.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

// Deliberately separate from migrations: callers must explicitly create it locally.
export const LOCAL_ONLY_CLAIM_SCHEMA = `
CREATE TABLE local_sso_exchange_claim_experiment (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=64 AND id NOT GLOB '*[^0-9a-f]*'),
    kind TEXT NOT NULL CHECK (kind IN ('community','handoff')),
    ticket_hash TEXT NOT NULL CHECK (length(ticket_hash)=64 AND ticket_hash NOT GLOB '*[^0-9a-f]*'),
    session_hash TEXT NOT NULL CHECK (length(session_hash)=64 AND session_hash NOT GLOB '*[^0-9a-f]*'),
    claimed INTEGER NOT NULL CHECK (claimed IN (0,1)),
    claimed_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', claimed_at, '+0 seconds') IS claimed_at),
    source_hash TEXT, username TEXT, source_expires_at TEXT, ticket_expires_at TEXT, session_expires_at TEXT,
    phase INTEGER NOT NULL DEFAULT 0 CHECK (phase IN (0,1)),
    CHECK ((claimed=0 AND source_hash IS NULL AND username IS NULL AND source_expires_at IS NULL
            AND ticket_expires_at IS NULL AND session_expires_at IS NULL)
        OR (claimed=1 AND source_hash IS NOT NULL AND username IS NOT NULL AND source_expires_at IS NOT NULL
            AND length(source_hash)=64 AND source_hash NOT GLOB '*[^0-9a-f]*'
            AND ticket_expires_at IS NOT NULL AND session_expires_at IS NOT NULL
            AND strftime('%Y-%m-%dT%H:%M:%fZ',source_expires_at,'+0 seconds') IS source_expires_at
            AND strftime('%Y-%m-%dT%H:%M:%fZ',ticket_expires_at,'+0 seconds') IS ticket_expires_at
            AND strftime('%Y-%m-%dT%H:%M:%fZ',session_expires_at,'+0 seconds') IS session_expires_at))
) STRICT;`;

const CLAIM = 'local_sso_exchange_claim_experiment';
const CLIENTS = Object.freeze({
    'wkjasdka-community': 'https://liuyanlin.wkjasdka.net/community/sso/callback',
    'wkjasdka-community-connect': 'https://connect.specialgo.net/community/sso/callback'
});
const hex64 = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const inputHex = x => typeof x === 'string' && /^[a-f0-9]{64}$/i.test(x);
const b64 = x => typeof x === 'string' && /^[A-Za-z0-9_-]{43}$/.test(x);
const digest = x => createHash('sha256').update(x).digest('hex');
const challenge = x => createHash('sha256').update(x).digest('base64url');
const random = () => randomBytes(32).toString('hex');
const instant = x => {
    if (typeof x !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x)) return false;
    const n = Date.parse(x);
    return Number.isFinite(n) && new Date(n).toISOString() === x;
};
const equalState = (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b));
const invalid = () => ({ ok: false, reason: 'invalid' });
const error = () => ({ ok: false, reason: 'error' });

// SQL identifiers are exclusively from this static map, never request input.
function statements(kind) {
    const community = kind === 'community';
    const ticketTable = community ? 'community_sso_codes' : 'login_session_handoffs';
    const ticketId = community ? 'code_hash' : 'handoff_token_hash';
    const sourceId = community ? 'source_session_hash' : 'session_token_hash';
    const sessionTable = community ? 'community_sessions' : 'login_sessions';
    // ?1 claim ID, ?2 ticket hash, ?3 output hash, ?4 state hash, ?5 S256,
    // ?6 client ID, ?7 redirect. Handoff binds empty strings for ?4..?7.
    const binding = community ? 'AND t.state_hash=?4 AND t.code_challenge=?5 AND t.client_id=?6 AND t.redirect_uri=?7' : '';
    const expiry = community ? 's.expires_at' : "strftime('%Y-%m-%dT%H:%M:%fZ', clock.at, '+64 days')";
    const sessionColumns = community ? 'token_hash, username, source_session_hash, expires_at' : 'token_hash, username, expires_at';
    const sessionValues = community ? 'c.session_hash, c.username, c.source_hash, c.session_expires_at' : 'c.session_hash, c.username, c.session_expires_at';
    const returnedSession = community ? 'token_hash, username, source_session_hash, expires_at' : 'token_hash, username, expires_at';
    const madeSource = community ? 'AND made.source_session_hash=c.source_hash' : '';
    const expectedExpiry = community ? 'c.source_expires_at' : "strftime('%Y-%m-%dT%H:%M:%fZ', c.claimed_at, '+64 days')";
    // At consumption/guard, compare the real rows and all original bindings to the
    // marker. The inserted token hash must be unique: a collision is an error, not
    // a preexisting session that can be mistaken for a newly created one.
    const matching = phase => `FROM ${CLAIM} c
        JOIN ${ticketTable} t ON t.${ticketId}=c.ticket_hash AND t.${sourceId}=c.source_hash
        JOIN login_sessions s ON s.token_hash=c.source_hash AND s.username=c.username
            AND s.expires_at=c.source_expires_at AND s.expires_at>c.claimed_at
        JOIN ${sessionTable} made ON made.token_hash=c.session_hash AND made.username=c.username
            AND made.expires_at=c.session_expires_at ${madeSource}
        WHERE c.id=?1 AND c.kind='${kind}' AND c.claimed=1 AND c.phase=${phase}
            AND c.ticket_hash=?2 AND c.session_hash=?3
            AND c.session_expires_at=${expectedExpiry}
            AND t.expires_at=c.ticket_expires_at AND t.expires_at>c.claimed_at ${binding}`;
    return [
        `WITH clock(at) AS MATERIALIZED (SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        INSERT INTO ${CLAIM} (id,kind,ticket_hash,session_hash,claimed,claimed_at,source_hash,username,source_expires_at,ticket_expires_at,session_expires_at)
        SELECT ?1,'${kind}',?2,?3, CASE WHEN s.token_hash IS NULL THEN 0 ELSE 1 END, clock.at,
          s.token_hash,s.username,s.expires_at, CASE WHEN s.token_hash IS NULL THEN NULL ELSE t.expires_at END,
          CASE WHEN s.token_hash IS NULL THEN NULL ELSE ${expiry} END
        FROM clock LEFT JOIN ${ticketTable} t ON t.${ticketId}=?2 AND t.consumed_at IS NULL
            AND t.expires_at>clock.at ${binding}
        LEFT JOIN login_sessions s ON s.token_hash=t.${sourceId} AND s.expires_at>clock.at
        RETURNING id,kind,ticket_hash,session_hash,claimed,claimed_at,source_hash,username,source_expires_at,ticket_expires_at,session_expires_at,phase`,
        `INSERT INTO ${sessionTable} (${sessionColumns}) SELECT ${sessionValues} FROM ${CLAIM} c
         WHERE c.id=?1 AND c.kind='${kind}' AND c.ticket_hash=?2 AND c.session_hash=?3
           AND c.claimed=1 AND c.phase=0 AND changes()=1 RETURNING ${returnedSession}`,
        `UPDATE ${ticketTable} SET consumed_at=(SELECT claimed_at FROM ${CLAIM} WHERE id=?1)
         WHERE ${ticketId}=?2 AND consumed_at IS NULL AND changes()=1
           AND EXISTS (SELECT 1 ${matching(0)} AND t.consumed_at IS NULL)
         RETURNING ${ticketId} AS ticket_hash, ${sourceId} AS source_hash, consumed_at`,
        `UPDATE ${CLAIM} SET phase=CASE WHEN
           (claimed=0 AND changes()=0) OR
           (claimed=1 AND changes()=1 AND EXISTS (SELECT 1 ${matching(0)} AND t.consumed_at=c.claimed_at))
           THEN 1 ELSE -1 END WHERE id=?1 RETURNING id,claimed,phase`,
        `DELETE FROM ${CLAIM} WHERE id=?1 AND phase=1 AND (claimed=0 OR EXISTS
           (SELECT 1 ${matching(1)} AND t.consumed_at=c.claimed_at)) RETURNING id,claimed,phase`,
        `WITH proof AS (SELECT t.consumed_at AS confirmed_at, s.username AS confirmed_username,
                s.token_hash AS confirmed_source, made.expires_at AS confirmed_expires
            FROM ${ticketTable} t JOIN login_sessions s ON s.token_hash=t.${sourceId}
            JOIN ${sessionTable} made ON made.token_hash=?3 AND made.username=s.username
                AND made.expires_at=${community ? 's.expires_at' : "strftime('%Y-%m-%dT%H:%M:%fZ',t.consumed_at,'+64 days')"}
                ${community ? 'AND made.source_session_hash=s.token_hash' : ''}
            WHERE t.${ticketId}=?2 AND t.consumed_at IS NOT NULL
                AND t.expires_at>t.consumed_at AND s.expires_at>t.consumed_at ${binding})
        SELECT CASE WHEN changes()=1 AND NOT EXISTS (SELECT 1 FROM ${CLAIM} WHERE id=?1)
           THEN 1 ELSE abs(-9223372036854775808) END AS clean,
           p.confirmed_at,p.confirmed_username,p.confirmed_source,p.confirmed_expires
        FROM (SELECT 1) anchor LEFT JOIN proof p ON 1=1`
    ];
}

function exact(row, names) {
    return row !== null && typeof row === 'object' && !Array.isArray(row)
        && Object.keys(row).length === names.length && names.every(k => Object.hasOwn(row, k));
}
function reply(result, kind, id, ticketHash, tokenHash) {
    if (!Array.isArray(result) || result.length !== 6 || result.some(x => !x || x.success !== true || !Array.isArray(x.results))) throw Error('batch shape');
    const [claimRows, sessionRows, consumeRows, guardRows, deleteRows, cleanupRows] = result.map(x => x.results);
    if (claimRows.length !== 1 || guardRows.length !== 1 || deleteRows.length !== 1 || cleanupRows.length !== 1) throw Error('missing proof');
    const c = claimRows[0], g = guardRows[0], d = deleteRows[0], clean = cleanupRows[0];
    if (!exact(c, ['id','kind','ticket_hash','session_hash','claimed','claimed_at','source_hash','username','source_expires_at','ticket_expires_at','session_expires_at','phase'])
        || c.id !== id || c.kind !== kind || c.ticket_hash !== ticketHash || c.session_hash !== tokenHash
        || ![0,1].includes(c.claimed) || c.phase !== 0 || !instant(c.claimed_at)
        || !exact(g,['id','claimed','phase']) || g.id !== id || g.claimed !== c.claimed || g.phase !== 1
        || !exact(d,['id','claimed','phase']) || d.id !== id || d.claimed !== c.claimed || d.phase !== 1
        || !exact(clean,['clean','confirmed_at','confirmed_username','confirmed_source','confirmed_expires'])
        || clean.clean !== 1) throw Error('bad proof');
    const confirmation = [clean.confirmed_at,clean.confirmed_username,clean.confirmed_source,clean.confirmed_expires];
    if (!confirmation.every(x => x === null) && !(instant(clean.confirmed_at) && typeof clean.confirmed_username === 'string'
        && hex64(clean.confirmed_source) && instant(clean.confirmed_expires))) throw Error('bad final row');
    if (c.claimed === 0) {
        if ([c.source_hash,c.username,c.source_expires_at,c.ticket_expires_at,c.session_expires_at].some(x => x !== null)
            || sessionRows.length !== 0 || consumeRows.length !== 0) throw Error('bad negative proof');
        // An existing session may coincidentally have this candidate token hash;
        // it is not evidence that this invalid request created a session.
        return invalid();
    }
    if (!hex64(c.source_hash) || typeof c.username !== 'string' || !instant(c.source_expires_at)
        || !instant(c.ticket_expires_at) || !instant(c.session_expires_at)
        || c.source_expires_at <= c.claimed_at || c.ticket_expires_at <= c.claimed_at) throw Error('bad claim');
    const expectedExpiry = kind === 'community' ? c.source_expires_at : new Date(Date.parse(c.claimed_at) + 64*86400000).toISOString();
    if (c.session_expires_at !== expectedExpiry || sessionRows.length !== 1 || consumeRows.length !== 1) throw Error('bad rows');
    const s = sessionRows[0], t = consumeRows[0];
    const fields = kind === 'community' ? ['token_hash','username','source_session_hash','expires_at'] : ['token_hash','username','expires_at'];
    if (!exact(s,fields) || s.token_hash !== tokenHash || s.username !== c.username || s.expires_at !== c.session_expires_at
        || (kind === 'community' && s.source_session_hash !== c.source_hash)
        || !exact(t,['ticket_hash','source_hash','consumed_at']) || t.ticket_hash !== ticketHash
        || t.source_hash !== c.source_hash || t.consumed_at !== c.claimed_at
        || clean.confirmed_at !== c.claimed_at || clean.confirmed_username !== c.username
        || clean.confirmed_source !== c.source_hash || clean.confirmed_expires !== c.session_expires_at) throw Error('bad returning');
    return { ok: true, username: c.username, sourceSessionHash: c.source_hash, expiresAt: c.session_expires_at, claimedAt: c.claimed_at };
}

/** Test-only injected factories permit deterministic collision/fault scenarios. */
async function exchange(db, kind, input, factories = {}) {
    try {
        if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') return error();
        let raw, stateHash = '', pkce = '', client = '', redirect = '';
        if (kind === 'community') {
            const { code, state, stateCookie, verifier, clientId, redirectUri } = input ?? {};
            if (!inputHex(code) || !b64(state) || !b64(stateCookie) || !b64(verifier)
                || typeof clientId !== 'string' || !Object.hasOwn(CLIENTS,clientId) || CLIENTS[clientId] !== redirectUri
                || !equalState(state,stateCookie)) return invalid();
            raw = code; stateHash = digest(state); pkce = challenge(verifier); client = clientId; redirect = redirectUri;
        } else {
            raw = typeof input?.handoffCode === 'string' ? input.handoffCode.trim() : '';
            if (!inputHex(raw)) return invalid();
        }
        const token = (factories.tokenFactory ?? random)(), id = (factories.claimFactory ?? random)();
        if (!hex64(token) || !hex64(id)) return error();
        const ticketHash = digest(raw), tokenHash = digest(token);
        const params = [id,ticketHash,tokenHash,stateHash,pkce,client,redirect];
        // SQLite bind counts differ across statements, so use explicit arrays per SQL.
        const indexes = kind === 'community' ? [[1,2,3,4,5,6,7],[1,2,3],[1,2,3,4,5,6,7],[1,2,3,4,5,6,7],[1,2,3,4,5,6,7],[1,2,3,4,5,6,7]]
            : [[1,2,3],[1,2,3],[1,2,3],[1,2,3],[1,2,3],[1,2,3]];
        const batch = statements(kind).map((sql,i) => db.prepare(sql).bind(...indexes[i].map(n => params[n-1])));
        const result = reply(await db.batch(batch), kind, id, ticketHash, tokenHash);
        return result.ok ? { ...result, token } : result;
    } catch (_) { return error(); }
}

export const exchangeCommunityClaimExperiment = (db, input, factories) => exchange(db, 'community', input, factories);
export const exchangeHandoffClaimExperiment = (db, input, factories) => exchange(db, 'handoff', input, factories);
