// Isolated experiment ONLY: never imported, mounted or deployed by this file.
// Based on render/server.js:1673-1825, render/community-sso.js and the two
// start/callback paths in cloudflare/domain-router.js. No network calls.
//
// Integration assumptions, NOT a production-readiness claim:
// - Explicitly inject a primary D1 binding and readiness function. Schema must be
//   0001_initial.sql, with foreign keys enforced and no extra triggers. D1 .all()
//   and transactional, ordered .batch() must have their documented semantics.
//   exchangeCommunityCode's preflight uses .first(); it is only advisory. The
//   exchange's guarded INSERT/consume/postcondition batch is the authority.
// - The preflight identity is rechecked together with token hash, user existence
//   and DB-clock expiry in the SAME INSERT..SELECT that issues the code. A zero
//   row or malformed response is 503; no authorization code is returned. A
//   revocation after insertion cascades to the code/session if FKs are enforced.
//   This schema does not store an issuance username in the code: a session token
//   must NEVER be reassigned to another username between issuance and redemption.
// - The server/edge/access logs, injected readiness check and D1 adapter must not
//   log request URLs, cookies, authorization headers, tokens, states, verifiers,
//   SQL bind values or upstream errors. This module itself emits no logs at all.
// - SQL gives the code a 60-second DB-clock TTL; the original used Date.now().
//   Source/code checks use DB time, but the session cookie Max-Age uses runtime
//   Date.now() in security-session.mjs. Clock skew, expiry between statements,
//   response delivery and actual D1 semantics need verification. A successful
//   transaction can become unusable before delivery due to expiry or revocation.
// - Compared with Render: duplicate/unknown query parameters and duplicate SSO
//   cookies fail 400; a post-read source invalidation fails 503, rather than
//   issuing a code. A missing code or PKCE mismatch remains 401; valid-format
//   mismatched state/client, replay, expired/revoked rows etc. can trigger a
//   constraint failure indistinguishable from D1 errors and therefore are 503
//   rather than 401. Malformed inputs/state-cookie mismatch are 400. Any 503
//   preserves SSO cookies, as Render's error path did. Old authorization cleanup
//   DELETE is deliberately omitted; expired/consumed code retention and cleanup
//   require a separate bounded design. Invalid requests never clean or write.
// - A timeout, transport failure or malformed acknowledgement may occur AFTER a
//   successful commit: a 503 never delivers the generated secret, but an orphan
//   code or consumed code/community session can exist. Do not assume rollback or
//   retry success. This has no real Cloudflare/Workers/D1 or browser E2E test.
// - Route/proxy integration must preserve multiple Set-Cookie headers, external
//   host-only cookie scope, the external /community/sso/callback cookie path and
//   the router's mapping to the two distinct internal callback paths. GET only.

import {
    SESSION_COOKIE_NAME, getRequestCookie, hashSessionToken,
    clearSessionCookie, setCommunitySessionCookie
} from './security-session.mjs';
import { exchangeCommunityCode } from './sso-exchange-store.mjs';

const CLIENTS = Object.freeze({
    'wkjasdka-community': Object.freeze({
        callback: 'https://liuyanlin.wkjasdka.net/community/sso/callback',
        result: 'https://liuyanlin.wkjasdka.net/community.html'
    }),
    'wkjasdka-community-connect': Object.freeze({
        callback: 'https://connect.specialgo.net/community/sso/callback',
        result: 'https://connect.specialgo.net/next=https%3A%2F%2Fliuyanlin.wkjasdka.net%2Fcommunity.html'
    })
});
const STATE_COOKIE = 'wkjasdka_community_sso_state';
const VERIFIER_COOKIE = 'wkjasdka_community_sso_verifier';
const CALLBACK_PATH = '/community/sso/callback';
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const SELECT_SOURCE = `SELECT source.token_hash, source.username, source.expires_at
    FROM login_sessions AS source JOIN login_users AS users ON users.username = source.username
    WHERE source.token_hash = ?1 AND source.expires_at > ${NOW} LIMIT 1`;
const ISSUE_CODE = `INSERT INTO community_sso_codes
    (code_hash, state_hash, code_challenge, client_id, redirect_uri, source_session_hash, expires_at)
    SELECT ?1, ?2, ?3, ?4, ?5, source.token_hash,
        strftime('%Y-%m-%dT%H:%M:%fZ','now','+60 seconds')
    FROM login_sessions AS source JOIN login_users AS users ON users.username = source.username
    WHERE source.token_hash = ?6 AND source.username = ?7 AND source.expires_at > ${NOW}
    RETURNING code_hash`;
const HEX = /^[a-f0-9]+$/i;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const isHex = value => typeof value === 'string' && value.length === 64 && HEX.test(value);
const isState = value => typeof value === 'string' && value.length === 43 && BASE64URL.test(value);
const isInstant = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
    const time = Date.parse(value);
    return Number.isFinite(time) && new Date(time).toISOString() === value;
};
const jsonError = (res, status, message) => res.status(status).json({ success: false, message });
const unavailable = res => jsonError(res, 503, 'Community sign-in is temporarily unavailable.');

// Parse the raw request URL, not req.query: Express query-parser configuration
// must not turn duplicates/bracketed names into trusted scalar parameters.
function queryValues(req, keys) {
    if (typeof req.originalUrl !== 'string' || !req.originalUrl.startsWith('/')) return null;
    const params = new URL(req.originalUrl, 'http://local.invalid').searchParams;
    const allowed = new Set(keys), result = Object.create(null);
    for (const [key, value] of params) {
        if (!allowed.has(key) || Object.hasOwn(result, key)) return null;
        result[key] = value;
    }
    return keys.every(key => Object.hasOwn(result, key)) ? result : null;
}
function cookieCount(req, name) {
    return (req.get('Cookie') || '').split(';').reduce((count, part) => {
        const i = part.indexOf('=');
        return count + (i >= 0 && part.slice(0, i).trim() === name ? 1 : 0);
    }, 0);
}
function clearSsoCookies(res) {
    const options = { path: CALLBACK_PATH, httpOnly: true, secure: true, sameSite: 'lax' };
    res.clearCookie(STATE_COOKIE, options);
    res.clearCookie(VERIFIER_COOKIE, options);
}
function loginRedirect(res, clientId) {
    const login = new URL('https://specialgo.net/specialgo.html');
    login.searchParams.set('next', clientId);
    clearSessionCookie(res);
    return res.redirect(302, login.toString());
}
async function one(db, sql, ...values) {
    const result = await db.prepare(sql).bind(...values).all();
    if (!result || result.success !== true || !Array.isArray(result.results) || result.results.length > 1) throw new Error('D1 result');
    const row = result.results[0];
    if (row !== undefined && (!row || typeof row !== 'object' || Array.isArray(row))) throw new Error('D1 row');
    return row ?? null;
}
async function sameState(a, b) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', crypto.getRandomValues(new Uint8Array(32)),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    const signature = await crypto.subtle.sign('HMAC', key, enc.encode(a));
    return crypto.subtle.verify('HMAC', key, signature, enc.encode(b));
}
function freshCode() {
    return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
}

/** Register only on an explicitly supplied Express-compatible app; never auto-mount. */
export function registerCommunitySsoHttpRoutes(app, { db, ensureDatabaseInitialized } = {}) {
    if (!app || typeof app.get !== 'function' || !db || typeof db.prepare !== 'function'
        || typeof db.batch !== 'function' || typeof ensureDatabaseInitialized !== 'function') {
        throw new TypeError('Community SSO requires an application, primary D1 binding and explicit initializer.');
    }
    app.get('/api/sso/community/authorize', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        res.set('Referrer-Policy', 'no-referrer');
        const q = queryValues(req, ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method']);
        if (!q || !Object.hasOwn(CLIENTS, q.client_id) || q.redirect_uri !== CLIENTS[q.client_id].callback
            || !isState(q.state) || !isState(q.code_challenge) || q.code_challenge_method !== 'S256') {
            return jsonError(res, 400, 'Invalid Community sign-in request.');
        }
        const sourceToken = getRequestCookie(req, SESSION_COOKIE_NAME);
        // Ambiguous duplicate session cookies are not accepted as authentication.
        if (cookieCount(req, SESSION_COOKIE_NAME) !== 1 || !isHex(sourceToken)) return loginRedirect(res, q.client_id);
        try {
            await ensureDatabaseInitialized();
            const sourceHash = await hashSessionToken(sourceToken);
            const source = await one(db, SELECT_SOURCE, sourceHash);
            if (!source) return loginRedirect(res, q.client_id);
            if (source.token_hash !== sourceHash || typeof source.username !== 'string' || !source.username
                || !isInstant(source.expires_at)) throw new Error('D1 source row');
            const code = freshCode();
            const [codeHash, stateHash] = await Promise.all([hashSessionToken(code), hashSessionToken(q.state)]);
            const inserted = await one(db, ISSUE_CODE, codeHash, stateHash, q.code_challenge,
                q.client_id, q.redirect_uri, sourceHash, source.username);
            if (!inserted || inserted.code_hash !== codeHash) throw new Error('D1 issue result');
            const callback = new URL(q.redirect_uri);
            callback.searchParams.set('code', code);
            callback.searchParams.set('state', q.state);
            return res.redirect(302, callback.toString());
        } catch (_) { return unavailable(res); }
    });
    async function callback(req, res, clientId) {
        res.set('Cache-Control', 'no-store');
        res.set('Pragma', 'no-cache');
        res.set('Referrer-Policy', 'no-referrer');
        const reject = status => {
            clearSsoCookies(res);
            return jsonError(res, status, 'The Community sign-in link is invalid or has expired. Please try again.');
        };
        const q = queryValues(req, ['code', 'state']);
        const stateCookie = getRequestCookie(req, STATE_COOKIE);
        const verifier = getRequestCookie(req, VERIFIER_COOKIE);
        if (!q || !isHex(q.code) || !isState(q.state) || !isState(stateCookie) || !isState(verifier)
            || cookieCount(req, STATE_COOKIE) !== 1 || cookieCount(req, VERIFIER_COOKIE) !== 1) return reject(400);
        try {
            if (!await sameState(q.state, stateCookie)) return reject(400);
            await ensureDatabaseInitialized();
            const exchanged = await exchangeCommunityCode(db, {
                code: q.code, state: q.state, stateCookie, verifier,
                clientId, redirectUri: CLIENTS[clientId].callback
            });
            if (exchanged?.ok === false && exchanged.reason === 'invalid_input') return reject(401);
            if (exchanged?.ok !== true || !isHex(exchanged.token)
                || typeof exchanged.username !== 'string' || !exchanged.username
                || !/^[a-f0-9]{64}$/.test(exchanged.sourceSessionHash || '')
                || !isInstant(exchanged.expiresAt) || Date.parse(exchanged.expiresAt) <= Date.now()) {
                throw new Error('D1 exchange result');
            }
            // Render sets the host-only session cookie, then clears both host-only
            // SSO cookies at the browser-visible callback path, not /api/... .
            setCommunitySessionCookie(res, exchanged.token, exchanged.expiresAt);
            clearSsoCookies(res);
            return res.redirect(303, CLIENTS[clientId].result);
        } catch (_) {
            // A response adapter can throw after the new cookie was staged. A
            // failure response must not accidentally deliver that session. If
            // headers were already sent, the commit/response is ambiguous.
            if (res.headersSent) {
                try { res.destroy(); } catch (_) { /* response already lost */ }
                return;
            }
            try { res.removeHeader('Set-Cookie'); }
            catch (_) {
                try { res.destroy(); } catch (_) { /* adapter failure */ }
                return;
            }
            return unavailable(res);
        }
    }
    app.get('/api/sso/community/callback', (req, res) => callback(req, res, 'wkjasdka-community'));
    app.get('/api/sso/community/connect-callback', (req, res) => callback(req, res, 'wkjasdka-community-connect'));
}
