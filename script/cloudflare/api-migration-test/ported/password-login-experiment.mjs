// LOCAL SYNTHETIC EXPERIMENT ONLY. Never deploy, mount online, or use real accounts.
// Reference: script/render/server.js:5386-5530 and migrations/0001_initial.sql.
// This exports an Express-style registrar, opens no listener and is not imported
// by worker.mjs. The caller must supply JSON parsing and no-store for parser errors.
// Only printable-ASCII synthetic usernames / primary account_profiles.email are
// supported. This is NOT a production Unicode identity or email solution.
// The legacy username field is trimmed and preferred to a matching primary email;
// secondary emails are deliberately excluded. Unsupported identifiers get 401.
//
// One INSERT ... SELECT rechecks the exact observed row identity/fingerprint,
// password salt/hash, profile/primary email, username precedence and two-step
// setting. A changed snapshot or enabled MFA returns 503 before issuing a cookie.
// Exceptions can only return 503 and clear staged cookies while headers are unsent.
// This intentionally does NOT implement the legacy MFA challenge, 409/429 or
// availableMethods response. A missing setting is treated as disabled even if an
// enabled factor exists: future account initialization must establish its meaning
// safely and coordinate all MFA writers. Comparing rowid, creation time and other
// observed fields helps catch replacement/rename, but 0001 has no immutable,
// non-reusable account ID or monotonic revisions. Changes reverted to identical
// values (ABA), including delete/recreate with copied fingerprints and MFA
// enable/disable between reads, cannot be detected. No claim of detecting all
// historical changes is possible without schema and coordinated-writer changes.
// Atomicity is only at the INSERT statement snapshot; later changes need their own
// coordinated session revocation policy. The DB must be authoritative (no cache or
// replica), support D1 INSERT RETURNING, and enforce FK. A lost/invalid DB response
// after commit can leave a session hash without delivery of its token. A response
// failure after the cookie headers were sent cannot retract them: delivery and
// client behavior are uncertain, and a usable session may already exist.
// The hash is the only token persisted. Neither sensitive objects nor raw database
// errors are logged. The caller must redact upstream logs and protect transport.
//
// Missing: rate limits, dummy KDF/timing equalization, login security/CSRF/origin
// policies, Unicode identity, complete MFA/flow control, cleanup of expired sessions,
// real D1/Worker concurrency and failure semantics, browser and clock validation.
// Without these and a stable versioned account identity this cannot be production.

import { verifyPassword, generateSessionToken } from './credentials.mjs';
import { hashSessionToken, setSessionCookie, SESSION_TTL_MS } from './security-session.mjs';

export const PASSWORD_LOGIN_EXPERIMENT_PATH = '/api/login';
const BAD_CREDENTIALS = '某些数据可能不对';
const UNAVAILABLE = '登录服务暂时不可用，请稍后重试。';
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;
const SALT = /^(?:[0-9a-f]{32}|[0-9a-f]{64})$/i;
const HASH = /^[0-9a-f]{128}$/i;

// The two result rows can legitimately be different accounts: the user's name
// takes priority over another user's primary email with the same spelling.
const LOOKUP = `SELECT u.rowid AS user_rowid, u.username, u.created_at,
        u.password_changed_at, u.password_salt, u.password_hash,
        p.rowid AS profile_rowid, p.uid AS profile_uid, p.email AS profile_email,
        t.rowid AS setting_rowid, t.enabled_at AS two_step_enabled_at,
        t.updated_at AS setting_updated_at,
        CASE WHEN lower(u.username) = lower(?1) THEN 1 ELSE 0 END AS name_match
    FROM login_users AS u
    LEFT JOIN account_profiles AS p ON p.username = u.username
    LEFT JOIN account_two_step_settings AS t ON t.username = u.username
    WHERE lower(u.username) = lower(?1) OR lower(p.email) = lower(?1)
    ORDER BY name_match DESC LIMIT 3`;

// No preflight SELECT authorizes issuance. All snapshot checks and the final
// username-first decision occur inside this single atomic write statement.
const INSERT = `INSERT INTO login_sessions (token_hash, username, expires_at, user_agent)
    SELECT ?1, u.username, ?2, ?3 FROM login_users AS u
    LEFT JOIN account_profiles AS p ON p.username = u.username
    LEFT JOIN account_two_step_settings AS t ON t.username = u.username
    WHERE u.rowid = ?4 AND u.username = ?5 COLLATE BINARY
      AND u.created_at = ?6 COLLATE BINARY AND u.password_changed_at IS ?7
      AND u.password_salt = ?8 COLLATE BINARY AND u.password_hash = ?9 COLLATE BINARY
      AND p.rowid IS ?10 AND p.uid IS ?11 AND p.email IS ?12
      AND t.rowid IS ?13 AND t.enabled_at IS ?14 AND t.updated_at IS ?15
      AND t.enabled_at IS NULL
      AND (lower(u.username) = lower(?16) OR (
          lower(p.email) = lower(?16) AND NOT EXISTS (
              SELECT 1 FROM login_users AS preferred
              WHERE lower(preferred.username) = lower(?16)
          )))
    RETURNING token_hash, username, expires_at`;

function instant(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return false;
    const time = Date.parse(value);
    return Number.isFinite(time) && new Date(time).toISOString() === value;
}
function nullableInstant(value) { return value === null || instant(value); }
function id(value) { return Number.isSafeInteger(value) && value > 0; }
function ascii(value, max) {
    return typeof value === 'string' && value.length > 0 && value.length <= max && PRINTABLE_ASCII.test(value);
}
function validRow(row) {
    if (!row || typeof row !== 'object' || Array.isArray(row)
        || !id(row.user_rowid) || !ascii(row.username, 128) || !instant(row.created_at)
        || !nullableInstant(row.password_changed_at) || typeof row.password_salt !== 'string'
        || !SALT.test(row.password_salt) || typeof row.password_hash !== 'string' || !HASH.test(row.password_hash)
        || (row.name_match !== 0 && row.name_match !== 1)) return false;
    const profileOk = row.profile_rowid === null
        ? row.profile_uid === null && row.profile_email === null
        : id(row.profile_rowid) && Number.isSafeInteger(row.profile_uid) && row.profile_uid >= 0 && ascii(row.profile_email, 254);
    const settingOk = row.setting_rowid === null
        ? row.two_step_enabled_at === null && row.setting_updated_at === null
        : id(row.setting_rowid) && nullableInstant(row.two_step_enabled_at) && instant(row.setting_updated_at);
    return profileOk && settingOk;
}
function resultRows(result, max) {
    if (!result || result.success !== true || !Array.isArray(result.results) || result.results.length > max) {
        throw new Error('Invalid database reply');
    }
    return result.results;
}
function failure(res, status, message) { return res.status(status).json({ success: false, message }); }

export function registerPasswordLoginExperiment(app, { db, ensureDatabaseInitialized } = {}) {
    if (!app || typeof app.post !== 'function' || !db || typeof db.prepare !== 'function'
        || typeof ensureDatabaseInitialized !== 'function') {
        throw new TypeError('Local login experiment needs an app, D1-style database and explicit initializer.');
    }
    app.post(PASSWORD_LOGIN_EXPERIMENT_PATH, async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const rawName = typeof req.body?.username === 'string' ? req.body.username : '';
        const username = rawName.trim();
        const password = typeof req.body?.password === 'string' ? req.body.password : '';
        // Reject non-ASCII even in surrounding whitespace: this slice is synthetic only.
        if (!ascii(rawName, 2048) || !ascii(username, 128) || !password || password.length > 1024) {
            return failure(res, 401, BAD_CREDENTIALS);
        }
        try {
            await ensureDatabaseInitialized();
            const rows = resultRows(await db.prepare(LOOKUP).bind(username).all(), 2);
            if (rows.length === 0) return failure(res, 401, BAD_CREDENTIALS);
            if (!rows.every(validRow) || (rows.length === 2 && (rows[0].name_match !== 1 || rows[1].name_match !== 0))) {
                throw new Error('Invalid identity result');
            }
            const user = rows[0];
            if (!await verifyPassword(password, user.password_salt, user.password_hash)) {
                return failure(res, 401, BAD_CREDENTIALS);
            }
            if (user.two_step_enabled_at !== null) return failure(res, 503, UNAVAILABLE);
            const token = generateSessionToken();
            const tokenHash = await hashSessionToken(token);
            const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
            const userAgent = (req.get('User-Agent') || '').slice(0, 512) || null;
            const written = resultRows(await db.prepare(INSERT).bind(
                tokenHash, expiresAt, userAgent, user.user_rowid, user.username, user.created_at,
                user.password_changed_at, user.password_salt, user.password_hash,
                user.profile_rowid, user.profile_uid, user.profile_email,
                user.setting_rowid, user.two_step_enabled_at, user.setting_updated_at, username
            ).all(), 1);
            if (written.length !== 1 || !written[0] || written[0].token_hash !== tokenHash
                || written[0].username !== user.username || written[0].expires_at !== expiresAt) {
                throw new Error('Session not confirmed');
            }
            setSessionCookie(res, token);
            return res.status(200).json({ success: true, message: 'Login success', expiresAt });
        } catch (_) {
            // Never forward the caught object: D1/adapter exceptions can include secrets.
            // A failing response adapter may already have staged a Set-Cookie header.
            if (res.headersSent) {
                try { res.destroy(); } catch (_) { /* connection already lost */ }
                return;
            }
            try { res.removeHeader('Set-Cookie'); }
            catch (_) { try { res.destroy(); } catch (_) {} return; }
            return failure(res, 503, UNAVAILABLE);
        }
    });
}
