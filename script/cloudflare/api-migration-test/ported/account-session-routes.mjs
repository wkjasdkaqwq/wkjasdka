// EXPERIMENT ONLY: not mounted, not deployed, and not a complete auth system.
// Mirrors GET /api/session and POST /api/logout in script/render/server.js.
// Expects D1 schema 0001 with foreign keys enforced, primary writes, and the
// real createSessionGuards().requireSession mounted directly on the original
// paths. The guard sets no-store and enforces the original cookie Origin rules.
// Logout rechecks identity, token and expiry atomically in the DELETE. Its
// 401 on a guard-to-write revocation/expiry race and generic 503 on DB failure
// intentionally harden behavior compared with the old route. A failed request
// can have committed remotely: an error is NOT proof that logout did not occur.
// Child sessions/tickets are revoked by the schema's FK cascades; this has
// only been exercised against local SQLite, not the remote D1 runtime.
import { clearSessionCookie } from './security-session.mjs';

const DELETE_SESSION = `DELETE FROM login_sessions
    WHERE token_hash = ?1 AND username = ?2
      AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
    RETURNING 1 AS revoked`;

export function registerAccountSessionRoutes(app, { db, requireSession, onError = () => {} } = {}) {
    if (!app || typeof app.get !== 'function' || typeof app.post !== 'function'
        || !db || typeof db.prepare !== 'function' || typeof requireSession !== 'function'
        || typeof onError !== 'function') throw new TypeError('Invalid session route dependencies.');

    app.get('/api/session', requireSession, (req, res) => {
        return res.status(200).json({ success: true, username: req.loginSession.username,
            expiresAt: req.loginSession.expires_at });
    });

    app.post('/api/logout', requireSession, async (req, res) => {
        try {
            const { token_hash: hash, username } = req.loginSession || {};
            if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)
                || typeof username !== 'string' || !username) throw new Error('Invalid guarded session');
            const result = await db.prepare(DELETE_SESSION).bind(hash, username).all();
            if (result?.success !== true || !Array.isArray(result.results)
                || result.results.length > 1 || result.results.some(row => row?.revoked !== 1)) {
                throw new Error('Invalid D1 response');
            }
            clearSessionCookie(res);
            if (result.results.length === 0) {
                return res.status(401).json({ success: false, message: 'Unauthenticated' });
            }
            return res.status(200).json({ success: true });
        } catch (_) {
            // Never pass the raw error, SQL parameters, request or session to a logger.
            try { onError('Account logout failed'); } catch (_) { /* fail closed */ }
            return res.status(503).json({ success: false, message: 'Sign out is temporarily unavailable.' });
        }
    });
}
