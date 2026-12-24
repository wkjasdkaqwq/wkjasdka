// EXPERIMENT ONLY: not mounted, not deployed, not production-ready.
// Ports only POST /api/session/handoff and /api/session/exchange from
// script/render/server.js. The caller supplies Express-compatible routing,
// body parsing, CORS and an error-free no-store layer for errors occurring
// BEFORE these handlers (e.g. malformed JSON). This module opens no listener.
//
// Dependencies: primary D1 with 0001_initial.sql, foreign keys enabled and
// prepare().bind().all()/batch() compatible with D1; an explicit readiness
// check; Web Crypto. The real security-session guard is constructed here rather
// than replaceable with a request-controlled or test-only authorization bypass.
// The handoff INSERT itself checks BOTH guarded token hash and username, joins
// the user and checks source expiry against the database clock. A zero-row
// insert means the source was revoked, expired or changed after the guard and
// returns the legacy 401. No separate preflight read can authorize this write.
// A failed/malformed write response returns 503; a transport failure after a
// commit leaves its outcome unknown. Neither code nor database errors are logged.
//
// exchangeLoginHandoff uses a transactional D1 batch to consume once and make
// an independent 64-day session. Format errors are legacy 400. Well-formed
// missing, expired, consumed or revoked-source codes cause a constraint failure
// indistinguishable here from DB failures; all are intentionally mapped to 503,
// NOT the legacy 401. This changes the frontend's expired-ticket behavior.
// Failed or ambiguous batches must never yield a response token/cookie. A
// response loss/ambiguous commit can still consume a code without delivery.
//
// Deliberately not implemented: Render's global expired/consumed handoff cleanup
// (records can accumulate), user-agent capture on exchanged sessions (the store
// leaves user_agent NULL), CORS, request body parsing, rate limiting, or full
// login/SSO. Exchange is unauthenticated and has no Origin check, matching the
// original; callers must review CORS, CSRF/login-CSRF, token exposure, ingress and
// browser behavior. Restrict and redact all upstream access/application logs.
// The security guard can set a legacy Bearer-migration cookie before issuance;
// a later issuance failure cannot undo that existing guard behavior. Runtime and
// DB clocks must agree: issuance uses runtime time, exchange uses DB time. Real
// Workers/D1, concurrency, retry, Unicode identity, browser and migration parity
// require further review/testing before any integration.

import { createSessionGuards, hashSessionToken, setSessionCookie } from './security-session.mjs';
import { exchangeLoginHandoff } from './sso-exchange-store.mjs';

export const SESSION_HANDOFF_PATH = '/api/session/handoff';
export const SESSION_EXCHANGE_PATH = '/api/session/exchange';
export const SESSION_HANDOFF_TTL_MS = 2 * 60 * 1000;

const INSERT_HANDOFF = `INSERT INTO login_session_handoffs
    (handoff_token_hash, session_token_hash, expires_at)
    SELECT ?1, source.token_hash, ?4
    FROM login_sessions AS source
    JOIN login_users AS user ON user.username = source.username
    WHERE source.token_hash = ?2 AND source.username = ?3
      AND source.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
    RETURNING handoff_token_hash, expires_at`;
const HEX_TOKEN = /^[a-f0-9]{64}$/i;
const HANDOFF_ERROR = 'Unable to continue to your account right now.';
const EXCHANGE_ERROR = 'Unable to verify your sign-in session right now.';
const INVALID_CODE = 'The sign-in handoff has expired. Please sign in again.';

function safeLog(label) {
    try { console.error(label); } catch (_) { /* logging must not alter the response */ }
}
function errorResponse(res, status, message) {
    return res.status(status).json({ success: false, message });
}
function newCode() {
    return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)),
        byte => byte.toString(16).padStart(2, '0')).join('');
}
function canonicalInstant(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
    const instant = Date.parse(value);
    return Number.isFinite(instant) && new Date(instant).toISOString() === value;
}

export function registerAccountHandoffRoutes(app, { db, ensureDatabaseInitialized } = {}) {
    if (!app || typeof app.post !== 'function' || !db || typeof db.prepare !== 'function'
        || typeof db.batch !== 'function' || typeof ensureDatabaseInitialized !== 'function') {
        throw new TypeError('Account handoff routes require an application, D1 database, and explicit initializer.');
    }
    // Ignore the guard's error object; database exceptions may contain secrets.
    const { requireSession } = createSessionGuards({ db, ensureDatabaseInitialized,
        onError: () => safeLog('Session validation failed.') });

    app.post(SESSION_HANDOFF_PATH, requireSession, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const { username, token_hash: sourceHash } = req.loginSession || {};
            if (typeof username !== 'string' || typeof sourceHash !== 'string'
                || !/^[a-f0-9]{64}$/.test(sourceHash)) throw new Error('Invalid trusted session');
            const handoffCode = newCode();
            const handoffHash = await hashSessionToken(handoffCode);
            const expiresAt = new Date(Date.now() + SESSION_HANDOFF_TTL_MS).toISOString();
            // The real guard already performed the explicit readiness check.
            const result = await db.prepare(INSERT_HANDOFF)
                .bind(handoffHash, sourceHash, username, expiresAt).all();
            if (!result || result.success !== true || !Array.isArray(result.results)
                || result.results.length > 1) throw new Error('Invalid D1 response');
            if (result.results.length === 0) return errorResponse(res, 401, 'Unauthenticated');
            const row = result.results[0];
            if (!row || row.handoff_token_hash !== handoffHash || row.expires_at !== expiresAt) {
                throw new Error('Invalid D1 row');
            }
            return res.status(201).json({ success: true, handoffCode, expiresAt });
        } catch (_) {
            safeLog('Session handoff creation failed.');
            if (res.headersSent) {
                try { res.destroy(); } catch (_) { /* response already lost */ }
                return;
            }
            return errorResponse(res, 503, HANDOFF_ERROR);
        }
    });

    app.post(SESSION_EXCHANGE_PATH, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const handoffCode = typeof req.body?.handoffCode === 'string' ? req.body.handoffCode.trim() : '';
        if (!HEX_TOKEN.test(handoffCode)) return errorResponse(res, 400, INVALID_CODE);
        try {
            await ensureDatabaseInitialized();
            const result = await exchangeLoginHandoff(db, { handoffCode });
            if (result?.ok === false && result.reason === 'invalid_input') {
                return errorResponse(res, 400, INVALID_CODE);
            }
            if (!result || result.ok !== true || typeof result.token !== 'string'
                || !/^[a-f0-9]{64}$/.test(result.token) || typeof result.username !== 'string'
                || !canonicalInstant(result.expiresAt)) {
                throw new Error('Invalid exchange result');
            }
            setSessionCookie(res, result.token);
            return res.status(201).json({ success: true, sessionToken: result.token, expiresAt: result.expiresAt });
        } catch (_) {
            safeLog('Session handoff exchange failed.');
            // A response adapter may fail after staging a Set-Cookie header.
            // Never attach the new session to a failure response. Once headers
            // were sent, no HTTP status/cookie can be safely changed.
            if (res.headersSent) {
                try { res.destroy(); } catch (_) { /* response already lost */ }
                return;
            }
            try { res.removeHeader('Set-Cookie'); }
            catch (_) {
                try { res.destroy(); } catch (_) { /* adapter failure */ }
                return;
            }
            return errorResponse(res, 503, EXCHANGE_ERROR);
        }
    });
}
