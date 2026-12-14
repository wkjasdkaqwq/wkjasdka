const crypto = require("node:crypto");
const {
    getRequestCookie,
    s256Challenge,
    safeStringEqual
} = require("./community-sso");

const CLIENT_ID = "wkjasdka-language-sync";
const CALLBACK_URL = "https://liuyanlin.wkjasdka.net/";
const SIGNED_OUT_CALLBACK_URL = `${CALLBACK_URL}?wkjasdka_language_sync=skipped`;
const LOGIN_COOKIE = "specialgo_session";
const ACCESS_COOKIE = "wkjasdka_language_sync";
const STATE_COOKIE = "wkjasdka_language_sync_state";
const VERIFIER_COOKIE = "wkjasdka_language_sync_verifier";
const EXCHANGE_COOKIE_PATH = "/api/wkjasdka-language-sync/exchange";
const CODE_TTL_MS = 2 * 60 * 1000;
const MAIN_ORIGINS = new Set([
    "https://wkjasdka.net",
    "https://liuyanlin.wkjasdka.net"
]);

function hash(value) {
    return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function isToken(value) {
    return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

function isState(value) {
    return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

function setNoStore(res) {
    res.set("Cache-Control", "no-store");
    res.set("Pragma", "no-cache");
    res.set("Referrer-Policy", "no-referrer");
}

function clearAccessCookie(res) {
    res.clearCookie(ACCESS_COOKIE, {
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "lax"
    });
}

function clearOAuthCookies(res) {
    const options = {
        path: EXCHANGE_COOKIE_PATH,
        httpOnly: true,
        secure: true,
        sameSite: "lax"
    };
    res.clearCookie(STATE_COOKIE, options);
    res.clearCookie(VERIFIER_COOKIE, options);
}

function setAccessCookie(res, token, expiresAt) {
    const maxAge = Math.max(0, new Date(expiresAt).getTime() - Date.now());
    res.cookie(ACCESS_COOKIE, token, {
        path: "/",
        maxAge,
        httpOnly: true,
        secure: true,
        sameSite: "lax"
    });
}

function requestOriginIsAllowed(req) {
    const origin = typeof req.get === "function" ? req.get("Origin") : req.headers?.origin;
    return MAIN_ORIGINS.has(origin || "");
}

async function ensureLanguageSyncSchema(pool) {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_language_sync_codes (
            code_hash TEXT PRIMARY KEY,
            state_hash TEXT NOT NULL,
            code_challenge TEXT NOT NULL,
            source_session_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL,
            consumed_at TIMESTAMPTZ
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS account_language_sync_codes_expires_at_idx
        ON account_language_sync_codes (expires_at)
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_language_sync_sessions (
            token_hash TEXT PRIMARY KEY,
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            source_session_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL,
            revoked_at TIMESTAMPTZ
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS account_language_sync_sessions_source_idx
        ON account_language_sync_sessions (source_session_hash)
    `);
}

function registerLanguageSyncRoutes(app, { pool, ensureDatabaseInitialized, getAvatarReadUrl }) {
    app.get("/api/sso/wkjasdka-language/authorize", async (req, res) => {
        setNoStore(res);
        const {
            client_id: clientId,
            redirect_uri: redirectUri,
            state,
            code_challenge: codeChallenge,
            code_challenge_method: codeChallengeMethod
        } = req.query;

        if (clientId !== CLIENT_ID || redirectUri !== CALLBACK_URL
            || !isState(state)
            || typeof codeChallenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)
            || codeChallengeMethod !== "S256") {
            return res.status(400).json({ success: false, message: "Invalid language authorization request." });
        }

        const sourceToken = getRequestCookie(req, LOGIN_COOKIE);
        if (!isToken(sourceToken)) return res.redirect(302, SIGNED_OUT_CALLBACK_URL);

        try {
            await ensureDatabaseInitialized();
            const source = await pool.query(
                `SELECT sessions.token_hash, sessions.expires_at
                 FROM login_sessions sessions
                 JOIN login_users users ON users.username = sessions.username
                 WHERE sessions.token_hash = $1 AND sessions.expires_at > clock_timestamp()
                 LIMIT 1`,
                [hash(sourceToken)]
            );
            if (source.rowCount !== 1) return res.redirect(302, SIGNED_OUT_CALLBACK_URL);

            await pool.query(
                "DELETE FROM account_language_sync_codes WHERE expires_at <= clock_timestamp() OR consumed_at IS NOT NULL"
            );
            const code = crypto.randomBytes(32).toString("hex");
            const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();
            await pool.query(
                `INSERT INTO account_language_sync_codes
                    (code_hash, state_hash, code_challenge, source_session_hash, expires_at)
                 VALUES ($1, $2, $3, $4, $5)`,
                [hash(code), hash(state), codeChallenge, source.rows[0].token_hash, expiresAt]
            );

            const callback = new URL(CALLBACK_URL);
            callback.hash = new URLSearchParams({
                wkjasdka_language_code: code,
                state
            }).toString();
            return res.redirect(302, callback.toString());
        } catch (error) {
            console.error("Wkjasdka language authorization failed:", error.message);
            return res.status(503).json({ success: false, message: "Language sync is temporarily unavailable." });
        }
    });

    app.post("/api/wkjasdka-language-sync/exchange", async (req, res) => {
        setNoStore(res);
        if (!requestOriginIsAllowed(req)) {
            clearOAuthCookies(res);
            return res.status(403).json({ success: false, message: "Request origin is not allowed." });
        }

        const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
        const state = typeof req.body?.state === "string" ? req.body.state.trim() : "";
        const stateCookie = getRequestCookie(req, STATE_COOKIE);
        const verifier = getRequestCookie(req, VERIFIER_COOKIE);
        if (!isToken(code) || !isState(state) || !isState(stateCookie)
            || typeof verifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(verifier)
            || !safeStringEqual(hash(state), hash(stateCookie))) {
            clearOAuthCookies(res);
            return res.status(400).json({ success: false, message: "The language authorization has expired. Please try again." });
        }

        let client;
        try {
            await ensureDatabaseInitialized();
            client = await pool.connect();
            await client.query("BEGIN");
            const authorization = await client.query(
                `SELECT codes.code_hash, codes.state_hash, codes.code_challenge,
                        source.token_hash AS source_session_hash,
                        source.username, source.expires_at AS source_expires_at
                 FROM account_language_sync_codes codes
                 JOIN login_sessions source ON source.token_hash = codes.source_session_hash
                 WHERE codes.code_hash = $1
                   AND codes.expires_at > clock_timestamp()
                   AND codes.consumed_at IS NULL
                   AND source.expires_at > clock_timestamp()
                 LIMIT 1 FOR UPDATE OF codes, source`,
                [hash(code)]
            );
            if (authorization.rowCount !== 1
                || !safeStringEqual(authorization.rows[0]?.state_hash || "", hash(state))
                || !safeStringEqual(authorization.rows[0]?.code_challenge || "", s256Challenge(verifier))) {
                await client.query("ROLLBACK");
                clearOAuthCookies(res);
                return res.status(401).json({ success: false, message: "The language authorization has expired. Please try again." });
            }

            const consumed = await client.query(
                `UPDATE account_language_sync_codes
                 SET consumed_at = clock_timestamp()
                 WHERE code_hash = $1 AND consumed_at IS NULL AND expires_at > clock_timestamp()
                 RETURNING code_hash`,
                [hash(code)]
            );
            if (consumed.rowCount !== 1) {
                await client.query("ROLLBACK");
                clearOAuthCookies(res);
                return res.status(401).json({ success: false, message: "The language authorization has already been used." });
            }

            const accessToken = crypto.randomBytes(32).toString("hex");
            const expiresAt = new Date(authorization.rows[0].source_expires_at).toISOString();
            await client.query(
                `INSERT INTO account_language_sync_sessions
                    (token_hash, username, source_session_hash, expires_at)
                 VALUES ($1, $2, $3, $4)`,
                [hash(accessToken), authorization.rows[0].username,
                    authorization.rows[0].source_session_hash, expiresAt]
            );
            await client.query("COMMIT");
            client.release();
            client = null;

            setAccessCookie(res, accessToken, expiresAt);
            clearOAuthCookies(res);
            return res.status(201).json({ success: true, expiresAt });
        } catch (error) {
            if (client) await client.query("ROLLBACK").catch(() => {});
            console.error("Wkjasdka language code exchange failed:", error.message);
            clearOAuthCookies(res);
            return res.status(503).json({ success: false, message: "Language sync is temporarily unavailable." });
        } finally {
            if (client) client.release();
        }
    });

    app.get("/api/wkjasdka-language-sync/preferences", async (req, res) => {
        setNoStore(res);
        const accessToken = getRequestCookie(req, ACCESS_COOKIE);
        if (!isToken(accessToken)) {
            if (accessToken) clearAccessCookie(res);
            return res.status(200).json({ success: true, connected: false, primaryLocale: null });
        }

        try {
            await ensureDatabaseInitialized();
            const connected = await pool.query(
                `SELECT sync.username
                 FROM account_language_sync_sessions sync
                 JOIN login_sessions source ON source.token_hash = sync.source_session_hash
                 WHERE sync.token_hash = $1
                   AND sync.revoked_at IS NULL
                   AND sync.expires_at > clock_timestamp()
                   AND source.expires_at > clock_timestamp()
                 LIMIT 1`,
                [hash(accessToken)]
            );
            if (connected.rowCount !== 1) {
                clearAccessCookie(res);
                return res.status(200).json({ success: true, connected: false, primaryLocale: null, appearancePreference: null });
            }
            const appearance = await pool.query(
                `SELECT appearance_preference
                 FROM account_appearance_preferences
                 WHERE username = $1
                 LIMIT 1`,
                [connected.rows[0].username]
            );
            const preferences = await pool.query(
                `SELECT primary_locale
                 FROM account_language_preferences
                 WHERE username = $1
                 LIMIT 1`,
                [connected.rows[0].username]
            );
            return res.status(200).json({
                success: true,
                connected: true,
                primaryLocale: preferences.rows[0]?.primary_locale || "en",
                appearancePreference: appearance.rows[0]?.appearance_preference || "system"
            });
        } catch (error) {
            console.error("Wkjasdka language preference sync read failed:", error.message);
            return res.status(503).json({ success: false, message: "Unable to load your account language right now." });
        }
    });

    app.get("/api/wkjasdka-language-sync/profile", async (req, res) => {
        setNoStore(res);
        const accessToken = getRequestCookie(req, ACCESS_COOKIE);
        if (!isToken(accessToken)) {
            if (accessToken) clearAccessCookie(res);
            return res.status(200).json({ success: true, connected: false, avatarUrl: null });
        }

        try {
            await ensureDatabaseInitialized();
            const connected = await pool.query(
                `SELECT sync.username
                 FROM account_language_sync_sessions sync
                 JOIN login_sessions source ON source.token_hash = sync.source_session_hash
                 WHERE sync.token_hash = $1
                   AND sync.revoked_at IS NULL
                   AND sync.expires_at > clock_timestamp()
                   AND source.expires_at > clock_timestamp()
                 LIMIT 1`,
                [hash(accessToken)]
            );
            if (connected.rowCount !== 1) {
                clearAccessCookie(res);
                return res.status(200).json({ success: true, connected: false, avatarUrl: null });
            }

            const profileResult = await pool.query(
                `SELECT profile.uid, to_jsonb(profile)->>'avatar_key' AS avatar_key
                 FROM account_profiles profile
                 WHERE profile.username = $1
                 LIMIT 1`,
                [connected.rows[0].username]
            );
            if (profileResult.rowCount !== 1) {
                return res.status(200).json({ success: true, connected: true, avatarUrl: null });
            }

            const profile = profileResult.rows[0];
            const avatarUrl = profile.avatar_key && typeof getAvatarReadUrl === "function"
                ? await getAvatarReadUrl(profile.avatar_key, profile.uid)
                : null;
            return res.status(200).json({ success: true, connected: true, avatarUrl });
        } catch (error) {
            console.error("Wkjasdka account avatar read failed:", error.message);
            return res.status(503).json({ success: false, connected: false, avatarUrl: null });
        }
    });

    app.delete("/api/wkjasdka-language-sync", async (req, res) => {
        setNoStore(res);
        if (!requestOriginIsAllowed(req)) {
            return res.status(403).json({ success: false, message: "Request origin is not allowed." });
        }
        const accessToken = getRequestCookie(req, ACCESS_COOKIE);
        if (!isToken(accessToken)) {
            clearAccessCookie(res);
            return res.status(200).json({ success: true, connected: false });
        }

        try {
            await ensureDatabaseInitialized();
            await pool.query(
                `UPDATE account_language_sync_sessions
                 SET revoked_at = clock_timestamp()
                 WHERE token_hash = $1 AND revoked_at IS NULL`,
                [hash(accessToken)]
            );
            clearAccessCookie(res);
            return res.status(200).json({ success: true, connected: false });
        } catch (error) {
            console.error("Wkjasdka language sync revoke failed:", error.message);
            return res.status(503).json({ success: false, message: "Unable to disconnect language sync right now." });
        }
    });
}

module.exports = {
    ACCESS_COOKIE,
    CALLBACK_URL,
    CLIENT_ID,
    EXCHANGE_COOKIE_PATH,
    STATE_COOKIE,
    VERIFIER_COOKIE,
    ensureLanguageSyncSchema,
    registerLanguageSyncRoutes
};
