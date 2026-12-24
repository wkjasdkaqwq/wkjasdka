// Isolated migration candidate ONLY. Not mounted by worker.mjs and not production ready.
// Based on script/render/server.js:489-571,585-639 and community-sso.js:31-40.
//
// Integration contract:
// - Inject `db`, a D1 binding implementing prepare(sql).bind(...).all(), with
//   schema 0001 applied and foreign keys enabled; do not use a stale read replica
//   or cache for authentication/revocation reads. `.all()` must return D1's
//   {success: true, results: [...]}; failures and malformed replies fail closed.
// - Inject `ensureDatabaseInitialized()`, an async initializer/readiness check.
//   The caller owns migrations and data integrity. It is invoked only after
//   the input/origin checks. An intentionally no-op initializer must be explicit.
// - Optionally inject `onError(label, error)`; by default only a generic label
//   goes to console. Custom logging must not expose secrets or private data.
// - Runtime needs Web Crypto's global crypto.subtle, TextEncoder and Date.now().
//   The adapter must supply genuine Express-style req.method, req.path, req.get()
//   and res.set/status/json/cookie/clearCookie. `req.path` must correspond to the
//   original application path: mounting beneath a Router can change it.
// - This module does not implement login, SSO, registration, CORS, routing,
//   same-request transactional authorization, or recent password verification.
//   The source's recent-verification guard uses per-process state and MUST NOT be
//   replaced by a local Map; implement a reviewed shared, expiry-aware store.
// - Times in schema 0001 are fixed-width UTC ISO text. Database current time is
//   used for validation; the account Bearer migration and cookie TTL use the
//   runtime clock, as in Render. UTC clock agreement must be checked on deployment.
// - The query additionally rejects a source session belonging to a different
//   user. Render joins by source token alone; its SSO creates matching identities.
//   Audit legacy data before rollout. This and D1 type/error checks are hardening.
// - This checks at a statement snapshot only. A sensitive later mutation needs
//   its own atomic session/identity recheck; revocation after the guard races.

export const SESSION_COOKIE_NAME = 'specialgo_session';
export const COMMUNITY_SESSION_COOKIE = 'wkjasdka_community_session';
export const SESSION_TTL_MS = 64 * 24 * 60 * 60 * 1000;
export const COMMUNITY_ORIGIN = 'https://liuyanlin.wkjasdka.net';
export const CONNECT_ORIGIN = 'https://connect.specialgo.net';
const ACCOUNT_ORIGINS = new Set(['https://specialgo.net', 'https://account.specialgo.net']);
const TOKEN_PATTERN = /^[a-f0-9]{64}$/i;
const NO_STORE = 'no-store';

// Deliberately identical to community-sso.js: first match wins, whitespace is
// trimmed, and values are not decoded, unquoted, lowercased or split on '='.
export function getRequestCookie(req, name) {
    const header = typeof req?.get === 'function' ? req.get('Cookie') || '' : req?.headers?.cookie || '';
    for (const part of header.split(';')) {
        const separator = part.indexOf('=');
        if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
        return part.slice(separator + 1).trim();
    }
    return '';
}

export async function hashSessionToken(token) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function setSessionCookie(res, token) {
    return res.cookie(SESSION_COOKIE_NAME, token, {
        domain: '.specialgo.net', path: '/', maxAge: SESSION_TTL_MS,
        httpOnly: true, secure: true, sameSite: 'lax'
    });
}
export function clearSessionCookie(res) {
    return res.clearCookie(SESSION_COOKIE_NAME, {
        domain: '.specialgo.net', path: '/', httpOnly: true, secure: true, sameSite: 'lax'
    });
}
// For a separately reviewed future issuer only. No token generation or SSO here.
// No Domain attribute: the cookie belongs to the exact host that sets it.
export function setCommunitySessionCookie(res, token, expiresAt) {
    const maxAge = Math.max(0, new Date(expiresAt).getTime() - Date.now());
    return res.cookie(COMMUNITY_SESSION_COOKIE, token, {
        path: '/', maxAge, httpOnly: true, secure: true, sameSite: 'lax'
    });
}
export function clearCommunitySessionCookie(res) {
    return res.clearCookie(COMMUNITY_SESSION_COOKIE, {
        path: '/', httpOnly: true, secure: true, sameSite: 'lax'
    });
}

const ACCOUNT_SQL = `SELECT u.username, s.expires_at, s.token_hash
    FROM login_sessions s JOIN login_users u ON u.username = s.username
    WHERE s.token_hash = ?1 AND s.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    LIMIT 1`;
const RENEW_ACCOUNT_SQL = `UPDATE login_sessions SET expires_at = ?2
    WHERE token_hash = ?1 AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    RETURNING expires_at`;
const COMMUNITY_SQL = `SELECT u.username, community.expires_at, community.token_hash,
        EXISTS (SELECT 1 FROM community_account_links links WHERE links.username = u.username) AS community_registered
    FROM community_sessions community
    JOIN login_users u ON u.username = community.username
    JOIN login_sessions source ON source.token_hash = community.source_session_hash
    WHERE community.token_hash = ?1
      AND source.username = community.username
      AND community.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      AND source.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    LIMIT 1`;

async function selectOne(db, sql, ...values) {
    const result = await db.prepare(sql).bind(...values).all();
    if (!result || result.success !== true || !Array.isArray(result.results) || result.results.length > 1) {
        throw new Error('Unexpected D1 result');
    }
    if (result.results.length === 1 && (!result.results[0] || typeof result.results[0] !== 'object' || Array.isArray(result.results[0]))) {
        throw new Error('Unexpected D1 row');
    }
    return result.results.length === 0 ? null : result.results[0];
}
function isCanonicalInstant(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
    const time = Date.parse(value);
    return Number.isFinite(time) && new Date(time).toISOString() === value;
}
function checkRow(row, expectedHash) {
    if (!row || typeof row !== 'object' || typeof row.username !== 'string'
        || !isCanonicalInstant(row.expires_at) || row.token_hash !== expectedHash) {
        throw new Error('Unexpected D1 session row');
    }
}
function toBoolean(value) {
    if (value === 1 || value === true) return true;
    if (value === 0 || value === false) return false;
    throw new Error('Unexpected D1 registration boolean');
}
function defaultError(label) { console.error(label); }

export function createSessionGuards({ db, ensureDatabaseInitialized, onError = defaultError } = {}) {
    if (!db || typeof db.prepare !== 'function' || typeof ensureDatabaseInitialized !== 'function'
        || typeof onError !== 'function') {
        throw new TypeError('Session guards require a D1 binding, explicit initializer, and error logger.');
    }
    function log(label, error) {
        // Logging failure must not cause authentication to pass or break the 503.
        try { onError(label, error); } catch (_) { /* deliberately ignored */ }
    }
    async function requireSession(req, res, next) {
        res.set('Cache-Control', NO_STORE);
        // Never use an identity supplied by a previous/untrusted middleware.
        delete req.loginSession;
        const rawCookie = getRequestCookie(req, SESSION_COOKIE_NAME);
        const cookieToken = TOKEN_PATTERN.test(rawCookie) ? rawCookie : '';
        const unsafeMethod = !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase());
        const requestOrigin = req.get('Origin');
        if (cookieToken && unsafeMethod && !ACCOUNT_ORIGINS.has(requestOrigin)) {
            return res.status(403).json({ success: false, message: 'Request origin is not allowed.' });
        }
        const bearer = (req.get('Authorization') || '').match(/^Bearer ([a-f0-9]{64})$/i);
        const candidates = [
            { token: cookieToken, source: 'cookie' },
            { token: bearer?.[1] || '', source: 'bearer' }
        ].filter(candidate => candidate.token);
        if (!candidates.length) {
            clearSessionCookie(res);
            return res.status(401).json({ success: false, message: 'Unauthenticated' });
        }
        try {
            await ensureDatabaseInitialized();
            for (const candidate of candidates) {
                const tokenHash = await hashSessionToken(candidate.token);
                const row = await selectOne(db, ACCOUNT_SQL, tokenHash);
                if (row === null) continue;
                checkRow(row, tokenHash);
                let expiresAt = row.expires_at;
                if (candidate.source === 'bearer') {
                    const migratedExpiry = new Date(Date.now() + SESSION_TTL_MS).toISOString();
                    const migrated = await selectOne(db, RENEW_ACCOUNT_SQL, tokenHash, migratedExpiry);
                    if (migrated === null) continue;
                    if (typeof migrated !== 'object' || !isCanonicalInstant(migrated.expires_at)) {
                        throw new Error('Unexpected D1 renewal row');
                    }
                    expiresAt = migrated.expires_at;
                    setSessionCookie(res, candidate.token);
                }
                req.loginSession = { username: row.username, expires_at: expiresAt, token_hash: row.token_hash };
                return next();
            }
            clearSessionCookie(res);
            return res.status(401).json({ success: false, message: 'Unauthenticated' });
        } catch (error) {
            delete req.loginSession;
            log('Session validation failed:', error);
            return res.status(503).json({ success: false, message: '登录服务暂时不可用，请稍后重试。' });
        }
    }
    async function requireCommunitySession(req, res, next) {
        res.set('Cache-Control', NO_STORE);
        delete req.communitySession;
        const token = getRequestCookie(req, COMMUNITY_SESSION_COOKIE);
        const unsafeMethod = !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase());
        const requestOrigin = req.get('Origin');
        const allowedOrigin = requestOrigin === COMMUNITY_ORIGIN
            || (req.path === '/api/community/register' && requestOrigin === CONNECT_ORIGIN);
        if (unsafeMethod && !allowedOrigin) {
            return res.status(403).json({ success: false, message: 'Request origin is not allowed.' });
        }
        if (!TOKEN_PATTERN.test(token)) {
            clearCommunitySessionCookie(res);
            return res.status(401).json({ success: false, message: 'Unauthenticated' });
        }
        try {
            await ensureDatabaseInitialized();
            const tokenHash = await hashSessionToken(token);
            const row = await selectOne(db, COMMUNITY_SQL, tokenHash);
            if (row === null) {
                clearCommunitySessionCookie(res);
                return res.status(401).json({ success: false, message: 'Unauthenticated' });
            }
            checkRow(row, tokenHash);
            req.communitySession = { username: row.username, expires_at: row.expires_at,
                token_hash: row.token_hash, community_registered: toBoolean(row.community_registered) };
            return next();
        } catch (error) {
            delete req.communitySession;
            log('Community session validation failed:', error);
            return res.status(503).json({ success: false, message: 'Community authentication is temporarily unavailable.' });
        }
    }
    async function requireRegisteredCommunitySession(req, res, next) {
        return requireCommunitySession(req, res, () => {
            if (req.communitySession.community_registered !== true) {
                return res.status(403).json({ success: false, registrationRequired: true,
                    username: req.communitySession.username, message: 'Complete your Community registration to continue.' });
            }
            return next();
        });
    }
    return { requireSession, requireCommunitySession, requireRegisteredCommunitySession };
}
