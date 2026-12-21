const express = require("express");
const fs = require("fs/promises");
const path = require("path");
const cors = require("cors");
const multer = require("multer");
const { Pool } = require("pg");
const crypto = require("crypto");
const { promisify } = require("util");
const {
    MAX_AVATAR_UPLOAD_BYTES,
    AvatarImageError,
    normalizeAvatarImage
} = require("./avatar-image");
const {
    AvatarStorageConfigurationError,
    createAvatarObjectKey,
    deleteAvatarObject,
    getAvatarReadUrl,
    getR2Client,
    isAvatarObjectKeyForUser,
    putAvatarObject
} = require("./avatar-storage");
const { isSessionId, normalizeSessionDeviceName } = require("./session-devices");
const { PasswordVerificationTickets } = require("./password-verification");
const { RecentSecurityVerifications } = require("./recent-security-verification");
const QRCode = require("qrcode");
const {
    generateSecret: generateTotpSecret,
    buildOtpAuthUri,
    findMatchingTotpStep
} = require("./authenticator-totp");
const {
    normalizeE164Phone,
    maskPhoneNumber,
    createPhoneChallengeId,
    generateAlphaNumericCode,
    normalizeAlphaNumericCode,
    getClientIp,
    classifyTextbeltRejection
} = require("./phone-number");
const {
    generateAuthenticationOptions,
    generateRegistrationOptions,
    verifyAuthenticationResponse,
    verifyRegistrationResponse
} = require("@simplewebauthn/server");
const {
    WEBAUTHN_RP_ID,
    WEBAUTHN_REGISTRATION_ORIGIN,
    WEBAUTHN_AUTHENTICATION_ORIGINS,
    UPDATE_LOGIN_PASSKEY_CHALLENGE_SQL
} = require("./login-passkey");
const {
    COMMUNITY_ORIGIN,
    COMMUNITY_URL,
    COMMUNITY_SSO_CALLBACK_URL,
    COMMUNITY_SSO_CLIENT_ID,
    CONNECT_ORIGIN,
    CONNECT_URL,
    COMMUNITY_CONNECT_SSO_CALLBACK_URL,
    COMMUNITY_CONNECT_SSO_CLIENT_ID,
    COMMUNITY_SSO_STATE_COOKIE,
    COMMUNITY_SSO_VERIFIER_COOKIE,
    COMMUNITY_SESSION_COOKIE,
    COMMUNITY_SSO_CODE_TTL_MS,
    COMMUNITY_SESSION_TTL_MS,
    COMMUNITY_SSO_CALLBACK_PATH,
    s256Challenge,
    safeStringEqual,
    getRequestCookie
} = require("./community-sso");
const { ensureLanguageSyncSchema, registerLanguageSyncRoutes } = require("./language-sync");
const { registerCommunityPostRoutes } = require("./community-posts");
const { registerCommunityPostInteractionRoutes } = require("./community-post-interactions");
const { registerCommunityFriendRequestRoutes } = require("./community-friend-requests");
const { createCommunityPushDelivery } = require("./community-push-delivery");
const { registerCommunityPushSubscriptionRoutes } = require("./community-push-subscriptions");
const webPush = require("web-push");
const { ensureProfileDescriptionMigration } = require("./account-profile-descriptions");
const {
    COMMUNITY_PROFILE_BACKFILL_FIELDS,
    backfillLinkedCommunityProfiles,
    importCommunityProfileFields,
    normalizeCommunityConnectionFields,
    normalizeCommunityProfileSyncFields
} = require("./community-profile-sync");
const { DEFAULT_DISPLAY_FORMAT, normalize: normalizeDisplayFormat } = require("../community-display-format");

const app = express();
const pool = new Pool({
    connectionString: process.env.DATABASE_URL
});
const scryptAsync = promisify(crypto.scrypt);
const PASSWORD_KEY_LENGTH = 64;

const SESSION_TTL_MS = 64 * 24 * 60 * 60 * 1000;
const SESSION_COOKIE_NAME = "specialgo_session";
const SESSION_HANDOFF_TTL_MS = 2 * 60 * 1000;
const ACCOUNT_LANGUAGE_LOCALES = new Set(["en", "zh-CN", "ru", "de", "fr", "zh-HK", "zh-TW", "zh-MO"]);
const PASSWORD_VERIFY_WINDOW_MS = 15 * 60 * 1000;
const PASSWORD_VERIFY_MAX_FAILURES = 5;
const passwordVerifyAttempts = new Map();
const passwordVerificationTickets = new PasswordVerificationTickets();
const recentSecurityVerifications = new RecentSecurityVerifications();
const WEBAUTHN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const REGISTRATION_CODE_TTL_MS = 10 * 60 * 1000;
const REGISTRATION_TICKET_TTL_MS = 30 * 60 * 1000;
const REGISTRATION_CODE_ATTEMPT_LIMIT = 5;
const AUTHENTICATOR_SETUP_TTL_MS = 10 * 60 * 1000;
const LOGIN_TOTP_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const AUTHENTICATOR_ATTEMPT_LIMIT = 5;
const AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT = 5;
const AUTHENTICATOR_FAILURE_WINDOW_MS = 15 * 60 * 1000;

function normalizeAccountLanguageLocale(value) {
    return typeof value === "string" && ACCOUNT_LANGUAGE_LOCALES.has(value) ? value : null;
}

function accountLanguagePreferencesResponse(row) {
    return {
        success: true,
        primaryLocale: row.primary_locale,
        additionalLocales: Array.isArray(row.additional_locales) ? row.additional_locales : []
    };
}

function getRegistrationHmacSecret() {
    const secret = process.env.EMAIL_OTP_HMAC_SECRET;
    if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
        throw new Error("EMAIL_OTP_HMAC_SECRET must contain at least 32 bytes.");
    }
    return secret;
}

function hmacRegistrationValue(value) {
    return crypto.createHmac("sha256", getRegistrationHmacSecret())
        .update(value, "utf8")
        .digest("hex");
}

function getAuthenticatorEncryptionKey() {
    return Buffer.from(crypto.hkdfSync(
        "sha256",
        Buffer.from(getRegistrationHmacSecret(), "utf8"),
        Buffer.from("specialgo-account-security", "utf8"),
        Buffer.from("totp-secret-encryption-v1", "utf8"),
        32
    ));
}

function encryptAuthenticatorSecret(secret) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", getAuthenticatorEncryptionKey(), iv);
    cipher.setAAD(Buffer.from("account_totp.secret.v1", "utf8"));
    const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
    return {
        ciphertext: ciphertext.toString("base64"),
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64")
    };
}

function decryptAuthenticatorSecret(row) {
    const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        getAuthenticatorEncryptionKey(),
        Buffer.from(row.secret_iv, "base64")
    );
    decipher.setAAD(Buffer.from("account_totp.secret.v1", "utf8"));
    decipher.setAuthTag(Buffer.from(row.secret_tag, "base64"));
    return Buffer.concat([
        decipher.update(Buffer.from(row.secret_ciphertext, "base64")),
        decipher.final()
    ]).toString("utf8");
}

function getRecoveryCodeEncryptionKey() {
    return Buffer.from(crypto.hkdfSync(
        "sha256",
        Buffer.from(getRegistrationHmacSecret(), "utf8"),
        Buffer.from("specialgo-account-security", "utf8"),
        Buffer.from("recovery-code-encryption-v1", "utf8"),
        32
    ));
}

function encryptRecoveryCode(code) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", getRecoveryCodeEncryptionKey(), iv);
    cipher.setAAD(Buffer.from("account_recovery_codes.code.v1", "utf8"));
    const ciphertext = Buffer.concat([cipher.update(code, "utf8"), cipher.final()]);
    return {
        ciphertext: ciphertext.toString("base64"),
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64")
    };
}

function decryptRecoveryCode(row) {
    const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        getRecoveryCodeEncryptionKey(),
        Buffer.from(row.code_iv, "base64")
    );
    decipher.setAAD(Buffer.from("account_recovery_codes.code.v1", "utf8"));
    decipher.setAuthTag(Buffer.from(row.code_tag, "base64"));
    return Buffer.concat([
        decipher.update(Buffer.from(row.code_ciphertext, "base64")),
        decipher.final()
    ]).toString("utf8");
}

function isAuthenticatorManagementLocked(row) {
    const attempts = Number(row?.management_failed_attempts || 0);
    const windowStartedAt = row?.management_failure_window_started_at
        ? new Date(row.management_failure_window_started_at).getTime()
        : NaN;
    return attempts >= AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT
        && Number.isFinite(windowStartedAt)
        && windowStartedAt > Date.now() - AUTHENTICATOR_FAILURE_WINDOW_MS;
}

function setAuthenticatorManagementRetryAfter(res, row) {
    const windowStartedAt = row?.management_failure_window_started_at
        ? new Date(row.management_failure_window_started_at).getTime()
        : NaN;
    const remainingMs = Number.isFinite(windowStartedAt)
        ? Math.max(1000, windowStartedAt + AUTHENTICATOR_FAILURE_WINDOW_MS - Date.now())
        : AUTHENTICATOR_FAILURE_WINDOW_MS;
    res.set("Retry-After", String(Math.ceil(remainingMs / 1000)));
}

async function recordAuthenticatorManagementFailure(client, username) {
    const result = await client.query(
        `UPDATE account_totp
         SET management_failed_attempts = CASE
                WHEN management_failure_window_started_at IS NULL
                  OR management_failure_window_started_at <= clock_timestamp() - ($2::double precision * INTERVAL '1 millisecond')
                THEN 1 ELSE management_failed_attempts + 1 END,
             management_failure_window_started_at = CASE
                WHEN management_failure_window_started_at IS NULL
                  OR management_failure_window_started_at <= clock_timestamp() - ($2::double precision * INTERVAL '1 millisecond')
                THEN clock_timestamp() ELSE management_failure_window_started_at END
         WHERE username = $1
         RETURNING management_failed_attempts, management_failure_window_started_at`,
        [username, AUTHENTICATOR_FAILURE_WINDOW_MS]
    );
    return result.rows[0];
}

function normalizeAuthenticatorCode(value) {
    if (typeof value !== "string") return "";
    const code = value.trim();
    return /^\d{6}$/.test(code) ? code : "";
}

const RECOVERY_CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const RECOVERY_CODE_COUNT = 10;

function normalizeRecoveryCode(value) {
    if (typeof value !== "string") return "";
    const compact = value.trim().toUpperCase().replaceAll("-", "");
    return /^[A-Z0-9]{12}$/.test(compact) ? compact : "";
}

function generateRecoveryCode() {
    const compact = Array.from({ length: 12 }, () => RECOVERY_CODE_ALPHABET[crypto.randomInt(RECOVERY_CODE_ALPHABET.length)]).join("");
    return compact.match(/.{4}/g).join("-");
}

function hashRecoveryCode(username, code) {
    return hmacRegistrationValue(`account-recovery-code:${username.toLowerCase()}:${code}`);
}

function safeHexEqual(left, right) {
    if (typeof left !== "string" || typeof right !== "string"
        || !/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) {
        return false;
    }
    return crypto.timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function normalizeRegistrationEmail(value) {
    if (typeof value !== "string") return "";
    const email = value.trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
    return email;
}

function normalizeRegistrationName(value) {
    if (typeof value !== "string") return "";
    const name = value.trim().replace(/\s+/gu, " ");
    if (!name || name.length > 80 || /[\x00-\x1f\x7f]/u.test(name)) return "";
    return name;
}

function normalizeAccountUsername(value) {
    if (typeof value !== "string") return "";
    const username = value.trim().normalize("NFKC");
    const length = Array.from(username).length;
    if (length < 1 || length > 128 || !/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(username)) return "";
    return username;
}

function normalizeAccountNickname(value) {
    if (typeof value !== "string") return "";
    const nickname = value.trim().replace(/\s+/gu, " ");
    const length = Array.from(nickname).length;
    if (!length || length > 161 || /[\x00-\x1f\x7f]/u.test(nickname)) return "";
    return nickname;
}

function normalizeRegistrationBirthDate(value, timezoneOffsetMinutes) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
    const timezoneOffset = Number(timezoneOffsetMinutes);
    if (!Number.isInteger(timezoneOffset) || timezoneOffset < -840 || timezoneOffset > 840) return "";
    const [year, month, day] = value.split("-").map(Number);
    if (year < 1 || month < 1 || month > 12 || day < 1) return "";
    const leapYear = year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
    const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (day > daysInMonth[month - 1]) return "";
    const today = new Date(Date.now() - timezoneOffset * 60_000).toISOString().slice(0, 10);
    return value <= today ? value : "";
}

function generateRegistrationUsername(firstName, lastName) {
    const nameBase = `${firstName}${lastName}`
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, "")
        .slice(0, 48) || "user";
    const digitCount = crypto.randomInt(2, 7);
    const digits = String(crypto.randomInt(10 ** (digitCount - 1), 10 ** digitCount));
    return `${nameBase}${digits}`;
}

async function getNextReusableRegistrationUid(client) {
    const result = await client.query(`
        SELECT candidate.uid
        FROM generate_series(
            0::bigint,
            COALESCE((SELECT MAX(uid) + 1 FROM account_profiles), 0::bigint)
        ) AS candidate(uid)
        WHERE NOT EXISTS (
            SELECT 1 FROM account_profiles profile WHERE profile.uid = candidate.uid
        )
        ORDER BY candidate.uid
        LIMIT 1
    `);
    if (result.rowCount !== 1) throw new Error("Could not allocate a registration UID.");
    return result.rows[0].uid;
}

async function acquireRegistrationLocks(client, keys) {
    for (const key of [...new Set(keys)].sort()) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
    }
}

app.use(express.json({ limit: "64kb" }));
app.set("trust proxy", 1);
app.use(cors({
    origin: [
        "https://wkjasdkaqwq.github.io",
        "https://wkjasdka.net",
        "https://liuyanlin.wkjasdka.net",
        "https://about.wkjasdka.net",
        "https://specialgo.net",
        "https://account.specialgo.net"
    ],
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true
}));

const avatarUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: MAX_AVATAR_UPLOAD_BYTES,
        files: 1,
        fields: 0,
        parts: 1,
        fieldNameSize: 64
    },
    fileFilter: (_req, file, callback) => {
        const allowedTypes = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
        if (!allowedTypes.has((file.mimetype || "").toLowerCase())) {
            const error = new Error("Unsupported avatar media type.");
            error.code = "AVATAR_UNSUPPORTED_MIME";
            return callback(error);
        }
        return callback(null, true);
    }
});

function parseAvatarMultipart(req, res, next) {
    if (!req.is("multipart/form-data")) {
        return res.status(415).json({ success: false, message: "Upload the avatar as multipart form data." });
    }
    avatarUpload.single("avatar")(req, res, error => {
        if (!error) return next();
        if (error.code === "LIMIT_FILE_SIZE") {
            return res.status(413).json({ success: false, message: "The avatar must be 5 MB or smaller." });
        }
        if (error.code === "AVATAR_UNSUPPORTED_MIME") {
            return res.status(415).json({ success: false, message: "Use a JPEG, PNG, or WebP image." });
        }
        return res.status(400).json({ success: false, message: "The avatar upload request is invalid." });
    });
}

async function createPasswordHash(password) {
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = await scryptAsync(password, salt, PASSWORD_KEY_LENGTH);
    return { salt, hash: hash.toString("hex") };
}

function hashSessionToken(token) {
    return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

function getSessionUserAgent(req) {
    return (req.get("User-Agent") || "").slice(0, 512) || null;
}

function setSessionCookie(res, token) {
    res.cookie(SESSION_COOKIE_NAME, token, {
        domain: ".specialgo.net",
        path: "/",
        maxAge: SESSION_TTL_MS,
        httpOnly: true,
        secure: true,
        sameSite: "lax"
    });
}

function clearSessionCookie(res) {
    res.clearCookie(SESSION_COOKIE_NAME, {
        domain: ".specialgo.net",
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "lax"
    });
}

function getSessionCookieToken(req) {
    const value = getRequestCookie(req, SESSION_COOKIE_NAME);
    return /^[a-f0-9]{64}$/i.test(value) ? value : "";
}

// All paths that copy an existing account avatar into Community must take this
// transaction lock before reading the source; cleanup holds it through the R2
// deletion. A database lock is necessary because requests can reach different
// server instances. Uploads only publish freshly generated, immutable keys.
const AVATAR_REFERENCE_LOCK = "account-community-avatar-reference-v1";
async function lockAvatarReferences(client) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [AVATAR_REFERENCE_LOCK]);
}

async function deleteAvatarObjectIfUnreferenced(avatarKey, uid) {
    if (typeof avatarKey !== "string" || !avatarKey || uid === null || uid === undefined
        || !isAvatarObjectKeyForUser(avatarKey, uid)) return;
    const client = await pool.connect();
    try {
        // READ COMMITTED takes the reference snapshot after any lock wait.
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await lockAvatarReferences(client);
        const references = await client.query(
            `SELECT EXISTS (
                        SELECT 1 FROM account_profiles
                        WHERE uid = $1 AND avatar_key = $2
                    ) OR EXISTS (
                        SELECT 1 FROM community_profiles
                        WHERE uid = $1 AND avatar_key = $2
                    ) AS is_referenced`,
            [uid, avatarKey]
        );
        if (references.rows[0]?.is_referenced === false) await deleteAvatarObject(avatarKey, uid);
        await client.query("COMMIT");
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function requireSession(req, res, next) {
    res.set("Cache-Control", "no-store");
    const cookieToken = getSessionCookieToken(req);
    const unsafeMethod = !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase());
    const requestOrigin = req.get("Origin");
    if (cookieToken && unsafeMethod
        && requestOrigin !== "https://specialgo.net"
        && requestOrigin !== "https://account.specialgo.net") {
        return res.status(403).json({ success: false, message: "Request origin is not allowed." });
    }
    const bearerMatch = (req.get("Authorization") || "").match(/^Bearer ([a-f0-9]{64})$/i);
    const candidates = [
        { token: cookieToken, source: "cookie" },
        { token: bearerMatch?.[1] || "", source: "bearer" }
    ].filter(candidate => candidate.token);

    if (!candidates.length) {
        clearSessionCookie(res);
        return res.status(401).json({ success: false, message: "Unauthenticated" });
    }
    try {
        await ensureDatabaseInitialized();
        for (const candidate of candidates) {
            const tokenHash = hashSessionToken(candidate.token);
            const result = await pool.query(
                `SELECT u.username, s.expires_at, s.token_hash
                 FROM login_sessions s
                 JOIN login_users u ON u.username = s.username
                 WHERE s.token_hash = $1 AND s.expires_at > NOW()
                 LIMIT 1`,
                [tokenHash]
            );
            if (result.rowCount !== 1) continue;

            req.loginSession = result.rows[0];
            if (candidate.source === "bearer") {
                const migratedExpiry = new Date(Date.now() + SESSION_TTL_MS).toISOString();
                const migrated = await pool.query(
                    `UPDATE login_sessions
                     SET expires_at = $2
                     WHERE token_hash = $1 AND expires_at > NOW()
                     RETURNING expires_at`,
                    [tokenHash, migratedExpiry]
                );
                if (migrated.rowCount !== 1) continue;
                req.loginSession.expires_at = migrated.rows[0].expires_at;
                setSessionCookie(res, candidate.token);
            }
            return next();
        }

        clearSessionCookie(res);
        return res.status(401).json({ success: false, message: "Unauthenticated" });
    } catch (error) {
        console.error("Session validation failed:", error.message);
        return res.status(503).json({ success: false, message: "登录服务暂时不可用，请稍后重试。" });
    }
}

function setCommunitySessionCookie(res, token, expiresAt) {
    const maxAge = Math.max(0, new Date(expiresAt).getTime() - Date.now());
    res.cookie(COMMUNITY_SESSION_COOKIE, token, {
        path: "/",
        maxAge,
        httpOnly: true,
        secure: true,
        sameSite: "lax"
    });
}

function clearCommunityCookies(res) {
    const commonOptions = { path: COMMUNITY_SSO_CALLBACK_PATH, httpOnly: true, secure: true, sameSite: "lax" };
    res.clearCookie(COMMUNITY_SSO_STATE_COOKIE, commonOptions);
    res.clearCookie(COMMUNITY_SSO_VERIFIER_COOKIE, commonOptions);
}

function clearCommunitySessionCookie(res) {
    res.clearCookie(COMMUNITY_SESSION_COOKIE, {
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "lax"
    });
}

function requireRecentSecurityVerification(req, res, next) {
    if (!recentSecurityVerifications.has(req.loginSession?.token_hash)) {
        return res.status(403).json({
            success: false,
            verificationRequired: true,
            message: "Verify your password again before managing passkeys."
        });
    }
    return next();
}

async function requireCommunitySession(req, res, next) {
    res.set("Cache-Control", "no-store");
    const token = getRequestCookie(req, COMMUNITY_SESSION_COOKIE);
    const unsafeMethod = !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase());
    const requestOrigin = req.get("Origin");
    const allowedOrigin = requestOrigin === COMMUNITY_ORIGIN
        || (req.path === "/api/community/register" && requestOrigin === CONNECT_ORIGIN);
    if (unsafeMethod && !allowedOrigin) {
        return res.status(403).json({ success: false, message: "Request origin is not allowed." });
    }
    if (!/^[a-f0-9]{64}$/i.test(token)) {
        clearCommunitySessionCookie(res);
        return res.status(401).json({ success: false, message: "Unauthenticated" });
    }
    try {
        await ensureDatabaseInitialized();
        const result = await pool.query(
            `SELECT u.username, community.expires_at, community.token_hash,
                    EXISTS (
                        SELECT 1 FROM community_account_links links
                        WHERE links.username = u.username
                    ) AS community_registered
             FROM community_sessions community
             JOIN login_users u ON u.username = community.username
             JOIN login_sessions source ON source.token_hash = community.source_session_hash
             WHERE community.token_hash = $1
               AND community.expires_at > NOW()
               AND source.expires_at > NOW()
             LIMIT 1`,
            [hashSessionToken(token)]
        );
        if (result.rowCount !== 1) {
            clearCommunitySessionCookie(res);
            return res.status(401).json({ success: false, message: "Unauthenticated" });
        }
        req.communitySession = result.rows[0];
        return next();
    } catch (error) {
        console.error("Community session validation failed:", error.message);
        return res.status(503).json({ success: false, message: "Community authentication is temporarily unavailable." });
    }
}

async function requireRegisteredCommunitySession(req, res, next) {
    return requireCommunitySession(req, res, () => {
        if (req.communitySession.community_registered !== true) {
            return res.status(403).json({
                success: false,
                registrationRequired: true,
                username: req.communitySession.username,
                message: "Complete your Community registration to continue."
            });
        }
        return next();
    });
}

async function initializeDatabase() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS login_users (
            username TEXT PRIMARY KEY,
            password_salt TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);

    await pool.query(`
        ALTER TABLE login_users
        ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ
    `);

    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS login_users_username_case_insensitive_idx
        ON login_users (LOWER(username))
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS login_sessions (
            token_hash TEXT PRIMARY KEY,
            session_id UUID NOT NULL DEFAULT gen_random_uuid(),
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            user_agent TEXT,
            device_name TEXT,
            expires_at TIMESTAMPTZ NOT NULL
        )
    `);

    await pool.query(`
        ALTER TABLE login_sessions
        ADD COLUMN IF NOT EXISTS user_agent TEXT
    `);

    await pool.query(`
        ALTER TABLE login_sessions
        ADD COLUMN IF NOT EXISTS session_id UUID
    `);

    await pool.query(`
        ALTER TABLE login_sessions
        ADD COLUMN IF NOT EXISTS device_name TEXT
    `);

    await pool.query(`
        UPDATE login_sessions
        SET session_id = gen_random_uuid()
        WHERE session_id IS NULL
    `);

    await pool.query(`
        ALTER TABLE login_sessions
        ALTER COLUMN session_id SET DEFAULT gen_random_uuid(),
        ALTER COLUMN session_id SET NOT NULL
    `);

    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS login_sessions_session_id_idx
        ON login_sessions (session_id)
    `);

    await pool.query(`
        CREATE INDEX IF NOT EXISTS login_sessions_expires_at_idx
        ON login_sessions (expires_at)
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_totp (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            secret_ciphertext TEXT NOT NULL,
            secret_iv TEXT NOT NULL,
            secret_tag TEXT NOT NULL,
            enabled_at TIMESTAMPTZ,
            setup_expires_at TIMESTAMPTZ,
            setup_attempts INTEGER NOT NULL DEFAULT 0,
            management_failed_attempts INTEGER NOT NULL DEFAULT 0,
            management_failure_window_started_at TIMESTAMPTZ,
            last_used_step BIGINT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`ALTER TABLE account_totp ADD COLUMN IF NOT EXISTS management_failed_attempts INTEGER NOT NULL DEFAULT 0`);
    await pool.query(`ALTER TABLE account_totp ADD COLUMN IF NOT EXISTS management_failure_window_started_at TIMESTAMPTZ`);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_recovery_code_sets (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            enabled_at TIMESTAMPTZ,
            disabled_at TIMESTAMPTZ,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_two_step_settings (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            enabled_at TIMESTAMPTZ,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    // Preserve existing login-MFA behavior for accounts already protected by
    // TOTP or recovery codes. Explicit opt-outs are never overwritten.
    await pool.query(`
        INSERT INTO account_two_step_settings (username, enabled_at, updated_at)
        SELECT users.username, NOW(), NOW()
        FROM login_users users
        WHERE EXISTS (SELECT 1 FROM account_totp totp WHERE totp.username = users.username AND totp.enabled_at IS NOT NULL)
           OR EXISTS (SELECT 1 FROM account_recovery_code_sets codes
                      WHERE codes.username = users.username AND codes.enabled_at IS NOT NULL AND codes.disabled_at IS NULL)
        ON CONFLICT (username) DO NOTHING
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_recovery_codes (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            code_hash TEXT NOT NULL,
            code_ciphertext TEXT,
            code_iv TEXT,
            code_tag TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            used_at TIMESTAMPTZ,
            UNIQUE (username, code_hash)
        )
    `);
    await pool.query(`ALTER TABLE account_recovery_codes ADD COLUMN IF NOT EXISTS code_ciphertext TEXT`);
    await pool.query(`ALTER TABLE account_recovery_codes ADD COLUMN IF NOT EXISTS code_iv TEXT`);
    await pool.query(`ALTER TABLE account_recovery_codes ADD COLUMN IF NOT EXISTS code_tag TEXT`);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS account_recovery_codes_status_idx
        ON account_recovery_codes (username, used_at)
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_recovery_action_otps (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            session_token_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
            action TEXT NOT NULL CHECK (action IN ('generate', 'disable', 'two_step_enable', 'two_step_disable')),
            method TEXT NOT NULL CHECK (method IN ('email', 'phone')),
            destination TEXT NOT NULL,
            code_hash TEXT NOT NULL,
            attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL,
            consumed_at TIMESTAMPTZ
        )
    `);
    await pool.query(`ALTER TABLE account_recovery_action_otps DROP CONSTRAINT IF EXISTS account_recovery_action_otps_action_check`);
    await pool.query(`ALTER TABLE account_recovery_action_otps ADD CONSTRAINT account_recovery_action_otps_action_check CHECK (action IN ('generate', 'disable', 'two_step_enable', 'two_step_disable'))`);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_recovery_action_send_events (
            id BIGSERIAL PRIMARY KEY,
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            target_hash TEXT NOT NULL,
            ip_hash TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS account_recovery_action_send_account_idx ON account_recovery_action_send_events (username, created_at DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS account_recovery_action_send_target_idx ON account_recovery_action_send_events (target_hash, created_at DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS account_recovery_action_send_ip_idx ON account_recovery_action_send_events (ip_hash, created_at DESC)`);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS login_totp_challenges (
            token_hash TEXT PRIMARY KEY,
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            attempts INTEGER NOT NULL DEFAULT 0,
            selected_method TEXT,
            selected_destination_hash TEXT,
            code_hash TEXT,
            code_expires_at TIMESTAMPTZ,
            webauthn_challenge TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            last_attempt_at TIMESTAMPTZ,
            expires_at TIMESTAMPTZ NOT NULL
        )
    `);
    await pool.query(`ALTER TABLE login_totp_challenges ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE login_totp_challenges ADD COLUMN IF NOT EXISTS selected_method TEXT`);
    await pool.query(`ALTER TABLE login_totp_challenges ADD COLUMN IF NOT EXISTS selected_destination_hash TEXT`);
    await pool.query(`ALTER TABLE login_totp_challenges ADD COLUMN IF NOT EXISTS code_hash TEXT`);
    await pool.query(`ALTER TABLE login_totp_challenges ADD COLUMN IF NOT EXISTS code_expires_at TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE login_totp_challenges ADD COLUMN IF NOT EXISTS webauthn_challenge TEXT`);
    await pool.query(`
        UPDATE login_totp_challenges SET last_attempt_at = created_at
        WHERE attempts > 0 AND last_attempt_at IS NULL
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS login_totp_challenges_expires_idx
        ON login_totp_challenges (expires_at)
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS login_totp_challenges_failure_window_idx
        ON login_totp_challenges (username, last_attempt_at)
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS login_mfa_send_events (
            id BIGSERIAL PRIMARY KEY,
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            destination_hash TEXT NOT NULL,
            ip_hash TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS login_mfa_send_account_idx ON login_mfa_send_events (username, created_at DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS login_mfa_send_destination_idx ON login_mfa_send_events (destination_hash, created_at DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS login_mfa_send_ip_idx ON login_mfa_send_events (ip_hash, created_at DESC)`);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_phone_numbers (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            phone_number TEXT NOT NULL UNIQUE,
            verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_phone_pending_otps (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            phone_number TEXT NOT NULL,
            session_token_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
            userid TEXT NOT NULL UNIQUE,
            code_hash TEXT,
            expires_at TIMESTAMPTZ NOT NULL,
            attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`ALTER TABLE account_phone_pending_otps ADD COLUMN IF NOT EXISTS code_hash TEXT`);
    await pool.query(`DELETE FROM account_phone_pending_otps WHERE code_hash IS NULL`);
    await pool.query(`ALTER TABLE account_phone_pending_otps ALTER COLUMN code_hash SET NOT NULL`);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS account_phone_pending_expires_idx
        ON account_phone_pending_otps (expires_at)
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_phone_send_reservations (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            session_token_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
            challenge_id TEXT NOT NULL UNIQUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_phone_send_events (
            id BIGSERIAL PRIMARY KEY,
            username TEXT NOT NULL,
            phone_hash TEXT NOT NULL,
            ip_hash TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS account_phone_send_account_idx ON account_phone_send_events (username, created_at DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS account_phone_send_phone_idx ON account_phone_send_events (phone_hash, created_at DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS account_phone_send_ip_idx ON account_phone_send_events (ip_hash, created_at DESC)`);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_webauthn_users (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            user_id TEXT NOT NULL UNIQUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_passkeys (
            credential_id TEXT PRIMARY KEY,
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            public_key BYTEA NOT NULL,
            counter BIGINT NOT NULL DEFAULT 0,
            transports TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
            device_type TEXT NOT NULL CHECK (device_type IN ('singleDevice', 'multiDevice')),
            backed_up BOOLEAN NOT NULL DEFAULT FALSE,
            display_name TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS account_passkeys_username_created_idx
        ON account_passkeys (username, created_at)
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_passkey_registration_challenges (
            challenge TEXT PRIMARY KEY,
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            session_token_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS account_passkey_challenges_expires_idx
        ON account_passkey_registration_challenges (expires_at)
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_passkey_authentication_challenges (
            challenge TEXT PRIMARY KEY,
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            session_token_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS account_passkey_auth_challenges_expires_idx
        ON account_passkey_authentication_challenges (expires_at)
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS login_session_handoffs (
            handoff_token_hash TEXT PRIMARY KEY,
            session_token_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL,
            consumed_at TIMESTAMPTZ
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_sso_codes (
            code_hash TEXT PRIMARY KEY,
            state_hash TEXT NOT NULL,
            code_challenge TEXT NOT NULL,
            client_id TEXT NOT NULL,
            redirect_uri TEXT NOT NULL,
            source_session_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL,
            consumed_at TIMESTAMPTZ
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS community_sso_codes_expires_at_idx
        ON community_sso_codes (expires_at)
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_sessions (
            token_hash TEXT PRIMARY KEY,
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            source_session_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS community_sessions_expires_at_idx
        ON community_sessions (expires_at)
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_account_links (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            link_method TEXT NOT NULL CHECK (link_method IN ('legacy_session', 'explicit_confirmation')),
            selected_profile_fields TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
            initial_profile_synced_at TIMESTAMPTZ,
            manual_profile_synced_at TIMESTAMPTZ,
            last_manual_profile_fields TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]
        )
    `);
    await pool.query(`ALTER TABLE community_account_links ADD COLUMN IF NOT EXISTS selected_profile_fields TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`);
    await pool.query(`ALTER TABLE community_account_links ADD COLUMN IF NOT EXISTS initial_profile_synced_at TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE community_account_links ADD COLUMN IF NOT EXISTS manual_profile_synced_at TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE community_account_links ADD COLUMN IF NOT EXISTS last_manual_profile_fields TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_posts (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            username TEXT NOT NULL REFERENCES login_users(username) ON UPDATE CASCADE ON DELETE CASCADE,
            content TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 5000),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            is_hidden BOOLEAN NOT NULL DEFAULT FALSE
        )
    `);
    await pool.query(`
        ALTER TABLE community_posts
        ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT FALSE
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS community_posts_feed_idx
        ON community_posts (created_at DESC, id DESC)
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS community_posts_user_feed_idx
        ON community_posts (username, created_at DESC, id DESC)
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_post_reactions (
            post_id UUID NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
            username TEXT NOT NULL REFERENCES login_users(username) ON UPDATE CASCADE ON DELETE CASCADE,
            reaction TEXT NOT NULL CHECK (reaction IN ('like', 'dislike')),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (post_id, username)
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS community_post_reactions_post_reaction_idx
        ON community_post_reactions (post_id, reaction)
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_post_bookmarks (
            post_id UUID NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
            username TEXT NOT NULL REFERENCES login_users(username) ON UPDATE CASCADE ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (post_id, username)
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS community_post_bookmarks_user_created_idx
        ON community_post_bookmarks (username, created_at DESC)
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_post_views (
            post_id UUID NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
            username TEXT NOT NULL REFERENCES login_users(username) ON UPDATE CASCADE ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (post_id, username)
        )
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_post_comments (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            post_id UUID NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
            username TEXT NOT NULL REFERENCES login_users(username) ON UPDATE CASCADE ON DELETE CASCADE,
            content TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 2000),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS community_post_comments_post_created_idx
        ON community_post_comments (post_id, created_at, id)
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS community_post_comments_user_created_idx
        ON community_post_comments (username, created_at DESC)
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS app_migrations (
            migration_key TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);

    const migrationClient = await pool.connect();
    try {
        await migrationClient.query("BEGIN");
        const legacyLinkMigration = await migrationClient.query(
            `INSERT INTO app_migrations (migration_key)
             VALUES ('community_account_links_legacy_backfill_v1')
             ON CONFLICT (migration_key) DO NOTHING
             RETURNING migration_key`
        );
        if (legacyLinkMigration.rowCount === 1) {
            await migrationClient.query(
                `INSERT INTO community_account_links (username, linked_at, link_method)
                 SELECT community.username, MIN(community.created_at), 'legacy_session'
                 FROM community_sessions community
                 GROUP BY community.username
                 ON CONFLICT (username) DO NOTHING`
            );
        }
        await migrationClient.query("COMMIT");
    } catch (error) {
        await migrationClient.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        migrationClient.release();
    }

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_language_preferences (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            primary_locale TEXT NOT NULL CHECK (primary_locale IN ('en', 'zh-CN', 'ru', 'de', 'fr', 'zh-HK', 'zh-TW', 'zh-MO')),
            additional_locales TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CHECK (array_position(additional_locales, primary_locale) IS NULL)
        )
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_appearance_preferences (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            appearance_preference TEXT NOT NULL DEFAULT 'system'
                CHECK (appearance_preference IN ('dark', 'light', 'system')),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_display_format_preferences (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            display_format JSONB NOT NULL DEFAULT '{"dateOrder":"YMD","monthDisplay":"numeric","dateSeparator":"period","timeFormat":"12-hour","midnightHour":"zero","amPmMarker":"shown"}'::jsonb,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await ensureLanguageSyncSchema(pool);

    const languagePreferenceResetClient = await pool.connect();
    try {
        await languagePreferenceResetClient.query("BEGIN");
        const resetMigration = await languagePreferenceResetClient.query(
            `INSERT INTO app_migrations (migration_key)
             VALUES ('account_language_preferences_reset_en_gb_default_v1')
             ON CONFLICT (migration_key) DO NOTHING
             RETURNING migration_key`
        );
        if (resetMigration.rowCount === 1) {
            const deletedPreferences = await languagePreferenceResetClient.query(
                "DELETE FROM account_language_preferences"
            );
            console.info(`Cleared ${deletedPreferences.rowCount} saved account language preference rows.`);
        }
        await languagePreferenceResetClient.query("COMMIT");
    } catch (error) {
        await languagePreferenceResetClient.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        languagePreferenceResetClient.release();
    }

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_profiles (
            uid BIGINT PRIMARY KEY CHECK (uid >= 0),
            username TEXT NOT NULL UNIQUE REFERENCES login_users(username) ON DELETE CASCADE,
            email TEXT NOT NULL,
            first_name TEXT NOT NULL,
            last_name TEXT NOT NULL,
            nickname TEXT NOT NULL,
            birth_date DATE NOT NULL,
            gender TEXT NOT NULL CHECK (gender IN ('male', 'female', 'prefer-not-to-say')),
            description TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    const profileDescriptionMigration = await ensureProfileDescriptionMigration(pool);
    if (profileDescriptionMigration.applied) {
        console.info(`Updated descriptions for ${profileDescriptionMigration.updatedRows} account profiles.`);
    }
    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS account_profiles_email_case_insensitive_idx
        ON account_profiles (LOWER(email))
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_profiles (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON UPDATE CASCADE ON DELETE CASCADE,
            community_username TEXT,
            uid BIGINT NOT NULL CHECK (uid >= 0),
            nickname TEXT,
            gender TEXT,
            birth_date DATE,
            description TEXT,
            avatar_key TEXT,
            specialgo_uid BIGINT,
            phone_number TEXT,
            email TEXT,
            preferred_locale TEXT,
            appearance_preference TEXT,
            display_format JSONB,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`ALTER TABLE community_profiles ADD COLUMN IF NOT EXISTS community_username TEXT`);
    await pool.query(`ALTER TABLE community_profiles ADD COLUMN IF NOT EXISTS gender TEXT`);
    await pool.query(`ALTER TABLE community_profiles ADD COLUMN IF NOT EXISTS birth_date DATE`);
    await pool.query(`ALTER TABLE community_profiles ADD COLUMN IF NOT EXISTS display_format JSONB`);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_friend_requests (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_a TEXT NOT NULL REFERENCES login_users(username) ON UPDATE CASCADE ON DELETE CASCADE,
            user_b TEXT NOT NULL REFERENCES login_users(username) ON UPDATE CASCADE ON DELETE CASCADE,
            requester_username TEXT NOT NULL REFERENCES login_users(username) ON UPDATE CASCADE ON DELETE CASCADE,
            status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined')),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (user_a, user_b),
            CHECK (requester_username IN (user_a, user_b))
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS community_friend_requests_requester_created_idx
        ON community_friend_requests (requester_username, created_at DESC)
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS community_friend_requests_pending_recipient_idx
        ON community_friend_requests (user_a, user_b, requester_username)
        WHERE status = 'pending'
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS community_push_subscriptions (
            endpoint TEXT PRIMARY KEY,
            username TEXT NOT NULL REFERENCES login_users(username) ON UPDATE CASCADE ON DELETE CASCADE,
            p256dh TEXT NOT NULL,
            auth TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS community_push_subscriptions_username_idx
        ON community_push_subscriptions (username)
    `);
    const communityProfileDescriptionClient = await pool.connect();
    try {
        await communityProfileDescriptionClient.query("BEGIN");
        const descriptionSnapshotMigration = await communityProfileDescriptionClient.query(
            `INSERT INTO app_migrations (migration_key)
             VALUES ('community_profiles_preserve_existing_community_descriptions_v1')
             ON CONFLICT (migration_key) DO NOTHING
             RETURNING migration_key`
        );
        if (descriptionSnapshotMigration.rowCount === 1) {
            await communityProfileDescriptionClient.query(
                `INSERT INTO community_profiles (username, uid, description)
                 SELECT profile.username, profile.uid, profile.description
                 FROM account_profiles profile
                 JOIN community_account_links links ON links.username = profile.username
                 ON CONFLICT (username) DO NOTHING`
            );
        }
        await communityProfileDescriptionClient.query("COMMIT");
    } catch (error) {
        await communityProfileDescriptionClient.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        communityProfileDescriptionClient.release();
    }

    const communityProfileBackfillClient = await pool.connect();
    try {
        await communityProfileBackfillClient.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await lockAvatarReferences(communityProfileBackfillClient);
        const profileBackfillMigration = await communityProfileBackfillClient.query(
            `INSERT INTO app_migrations (migration_key)
             VALUES ('community_profiles_backfill_nickname_avatar_v1')
             ON CONFLICT (migration_key) DO NOTHING
             RETURNING migration_key`
        );
        if (profileBackfillMigration.rowCount === 1) {
            const importedCount = await backfillLinkedCommunityProfiles(communityProfileBackfillClient);
            await communityProfileBackfillClient.query(
                `UPDATE community_account_links links
                 SET selected_profile_fields = $1,
                     initial_profile_synced_at = COALESCE(links.initial_profile_synced_at, NOW())
                 WHERE EXISTS (
                     SELECT 1 FROM account_profiles profile
                     WHERE profile.username = links.username
                 )`,
                [[...COMMUNITY_PROFILE_BACKFILL_FIELDS]]
            );
            console.info(`Imported Community nicknames and avatars for ${importedCount} linked accounts.`);
        }
        await communityProfileBackfillClient.query("COMMIT");
    } catch (error) {
        await communityProfileBackfillClient.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        communityProfileBackfillClient.release();
    }

    const communityHandleClient = await pool.connect();
    try {
        await communityHandleClient.query("BEGIN");
        await communityHandleClient.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["community-profile-public-handle-migration-v1"]);
        const handleMigration = await communityHandleClient.query(
            `INSERT INTO app_migrations (migration_key)
             VALUES ('community_profiles_public_username_v1')
             ON CONFLICT (migration_key) DO NOTHING
             RETURNING migration_key`
        );
        if (handleMigration.rowCount === 1) {
            const profiles = await communityHandleClient.query(
                `SELECT username, uid, COALESCE(NULLIF(BTRIM(community_username), ''), username) AS desired_handle
                 FROM community_profiles
                 ORDER BY username
                 FOR UPDATE`
            );
            const reservedHandles = new Set(profiles.rows.map(row => String(row.desired_handle).toLocaleLowerCase()));
            const assignedHandles = new Set();
            for (const profile of profiles.rows) {
                const originalHandle = String(profile.desired_handle);
                let handle = originalHandle;
                if (assignedHandles.has(handle.toLocaleLowerCase())) {
                    const base = `member-${profile.uid}`;
                    handle = base;
                    let suffix = 2;
                    while (reservedHandles.has(handle.toLocaleLowerCase()) || assignedHandles.has(handle.toLocaleLowerCase())) {
                        handle = `${base}-${suffix}`;
                        suffix += 1;
                    }
                }
                assignedHandles.add(handle.toLocaleLowerCase());
                await communityHandleClient.query(
                    `UPDATE community_profiles SET community_username = $2 WHERE username = $1`,
                    [profile.username, handle]
                );
            }
        }
        await communityHandleClient.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS community_profiles_community_username_ci_idx
             ON community_profiles (LOWER(community_username))`
        );
        await communityHandleClient.query(`ALTER TABLE community_profiles ALTER COLUMN community_username SET NOT NULL`);
        await communityHandleClient.query("COMMIT");
    } catch (error) {
        await communityHandleClient.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        communityHandleClient.release();
    }

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_email_addresses (
            email_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            email TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS account_email_addresses_email_case_insensitive_idx
        ON account_email_addresses (LOWER(email))
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS account_email_addresses_user_created_idx
        ON account_email_addresses (username, created_at DESC)
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_email_preferences (
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            email TEXT NOT NULL,
            use_for_account_verification BOOLEAN NOT NULL DEFAULT TRUE,
            verification_state TEXT NOT NULL DEFAULT 'inactive'
                CHECK (verification_state IN ('inactive', 'pending_enable', 'enabled', 'pending_disable')),
            enable_effective_at TIMESTAMPTZ,
            disable_effective_at TIMESTAMPTZ,
            receive_security_notifications BOOLEAN NOT NULL DEFAULT FALSE,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (username, email)
        )
    `);
    await pool.query(`ALTER TABLE account_email_preferences ADD COLUMN IF NOT EXISTS verification_state TEXT NOT NULL DEFAULT 'inactive'`);
    await pool.query(`ALTER TABLE account_email_preferences ADD COLUMN IF NOT EXISTS enable_effective_at TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE account_email_preferences ADD COLUMN IF NOT EXISTS disable_effective_at TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE account_email_preferences ADD COLUMN IF NOT EXISTS receive_security_notifications BOOLEAN NOT NULL DEFAULT FALSE`);
    await pool.query(`ALTER TABLE account_email_preferences ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
    await pool.query(`
        DO $$ BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'account_email_preferences_state_check') THEN
            ALTER TABLE account_email_preferences ADD CONSTRAINT account_email_preferences_state_check
              CHECK (verification_state IN ('inactive', 'pending_enable', 'enabled', 'pending_disable'));
          END IF;
          IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'account_email_preferences_state_dates_check') THEN
            ALTER TABLE account_email_preferences ADD CONSTRAINT account_email_preferences_state_dates_check CHECK (
              (verification_state = 'pending_enable' AND enable_effective_at IS NOT NULL AND disable_effective_at IS NULL)
              OR (verification_state = 'pending_disable' AND disable_effective_at IS NOT NULL AND enable_effective_at IS NULL)
              OR (verification_state IN ('inactive', 'enabled') AND enable_effective_at IS NULL AND disable_effective_at IS NULL)
            );
          END IF;
        END $$
    `);
    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS account_email_preferences_user_email_ci_idx
        ON account_email_preferences (username, LOWER(email))
    `);
    const emailPreferenceMigrationClient = await pool.connect();
    try {
        await emailPreferenceMigrationClient.query("BEGIN");
        const emailPreferenceMigration = await emailPreferenceMigrationClient.query(
            `INSERT INTO app_migrations (migration_key)
             VALUES ('account_email_preferences_initial_backfill_v1')
             ON CONFLICT (migration_key) DO NOTHING
             RETURNING migration_key`
        );
        if (emailPreferenceMigration.rowCount === 1) {
            await emailPreferenceMigrationClient.query(`
                UPDATE account_email_preferences
                SET verification_state = CASE WHEN use_for_account_verification THEN 'enabled' ELSE 'inactive' END,
                    enable_effective_at = NULL, disable_effective_at = NULL
                WHERE verification_state = 'inactive' AND use_for_account_verification = TRUE
            `);
            // The previous UI did not persist this preference. Preserve its effective
            // default (enabled) for existing primary addresses, but keep secondary
            // addresses opt-in and never overwrite a preference row already present.
            await emailPreferenceMigrationClient.query(`
                UPDATE account_email_preferences AS preferences
                SET receive_security_notifications = TRUE
                FROM account_profiles AS profiles
                WHERE preferences.username = profiles.username
                  AND LOWER(preferences.email) = LOWER(profiles.email)
            `);
            await emailPreferenceMigrationClient.query(`
                INSERT INTO account_email_preferences
                    (username, email, use_for_account_verification, verification_state, receive_security_notifications)
                SELECT username, LOWER(email), TRUE, 'enabled', TRUE
                FROM account_profiles
                ON CONFLICT DO NOTHING
            `);
            // Preserve the old effective behavior for verified secondary addresses.
            await emailPreferenceMigrationClient.query(`
                INSERT INTO account_email_preferences (username, email, use_for_account_verification, verification_state)
                SELECT addresses.username, LOWER(addresses.email), TRUE, 'enabled'
                FROM account_email_addresses AS addresses
                ON CONFLICT (username, email) DO NOTHING
            `);
        }
        await emailPreferenceMigrationClient.query("COMMIT");
    } catch (error) {
        await emailPreferenceMigrationClient.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        emailPreferenceMigrationClient.release();
    }

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_email_preference_pending_otps (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            email TEXT NOT NULL,
            delivery_email TEXT NOT NULL,
            action TEXT NOT NULL CHECK (action IN ('enable', 'disable', 'cancel_disable')),
            session_token_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
            code_hash TEXT NOT NULL,
            attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL
        )
    `);
    await pool.query(`ALTER TABLE account_email_preference_pending_otps DROP CONSTRAINT IF EXISTS account_email_preference_pending_otps_action_check`);
    await pool.query(`ALTER TABLE account_email_preference_pending_otps ADD CONSTRAINT account_email_preference_pending_otps_action_check CHECK (action IN ('enable', 'disable', 'cancel_disable'))`);
    await pool.query(`CREATE INDEX IF NOT EXISTS account_email_preference_pending_otps_expires_idx ON account_email_preference_pending_otps (expires_at)`);

    // Unverified addresses are deliberately separate from globally unique,
    // trusted account addresses. They must not reserve an address for login.
    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_email_unverified_addresses (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            email TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS account_email_unverified_addresses_user_email_ci_idx
        ON account_email_unverified_addresses (username, LOWER(email))
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS account_email_unverified_addresses_user_created_idx
        ON account_email_unverified_addresses (username, created_at DESC)
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_email_pending_otps (
            username TEXT PRIMARY KEY REFERENCES login_users(username) ON DELETE CASCADE,
            email TEXT NOT NULL,
            session_token_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
            code_hash TEXT NOT NULL,
            attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS account_email_pending_otps_expires_idx
        ON account_email_pending_otps (expires_at)
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS account_email_send_events (
            id BIGSERIAL PRIMARY KEY,
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            email_hash TEXT NOT NULL,
            ip_hash TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS account_email_send_user_idx ON account_email_send_events (username, created_at DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS account_email_send_email_idx ON account_email_send_events (email_hash, created_at DESC)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS account_email_send_ip_idx ON account_email_send_events (ip_hash, created_at DESC)`);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS registration_email_challenges (
            email TEXT PRIMARY KEY,
            code_hash TEXT NOT NULL,
            attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL,
            consumed_at TIMESTAMPTZ
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS registration_email_send_events (
            id BIGSERIAL PRIMARY KEY,
            email TEXT NOT NULL,
            ip_hash TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS registration_email_send_events_email_created_idx
        ON registration_email_send_events (email, created_at DESC)
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS registration_email_send_events_ip_created_idx
        ON registration_email_send_events (ip_hash, created_at DESC)
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS registration_email_tickets (
            token_hash TEXT PRIMARY KEY,
            email TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL,
            consumed_at TIMESTAMPTZ
        )
    `);
    await pool.query(`
        CREATE INDEX IF NOT EXISTS registration_email_tickets_email_created_idx
        ON registration_email_tickets (email, created_at DESC)
    `);

    const seedUsername = (process.env.BOOTSTRAP_LOGIN_USERNAME || "").trim();
    const seedPassword = process.env.BOOTSTRAP_LOGIN_PASSWORD || "";
    if (!seedUsername || !seedPassword) return;

    const existing = await pool.query(
        "SELECT 1 FROM login_users WHERE LOWER(username) = LOWER($1)",
        [seedUsername]
    );
    if (existing.rowCount > 0) return;

    const { salt, hash } = await createPasswordHash(seedPassword);
    const inserted = await pool.query(
        `INSERT INTO login_users (username, password_salt, password_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [seedUsername, salt, hash]
    );
    if (inserted.rowCount > 0) {
        console.log("Temporary bootstrap login account created.");
    }
}

let databaseInitialization;
function ensureDatabaseInitialized() {
    if (!databaseInitialization) {
        databaseInitialization = initializeDatabase().catch(error => {
            databaseInitialization = null;
            throw error;
        });
    }
    return databaseInitialization;
}

registerLanguageSyncRoutes(app, { pool, ensureDatabaseInitialized, getAvatarReadUrl });
registerCommunityPostRoutes(app, {
    pool,
    ensureDatabaseInitialized,
    requireRegisteredCommunitySession,
    getAvatarReadUrl
});
registerCommunityPostInteractionRoutes(app, {
    pool,
    ensureDatabaseInitialized,
    requireRegisteredCommunitySession,
    getAvatarReadUrl
});
const communityPushDelivery = createCommunityPushDelivery({
    pool,
    webPush,
    publicKey: process.env.COMMUNITY_VAPID_PUBLIC_KEY,
    privateKey: process.env.COMMUNITY_VAPID_PRIVATE_KEY,
    subject: process.env.COMMUNITY_VAPID_SUBJECT
});
registerCommunityFriendRequestRoutes(app, {
    pool,
    ensureDatabaseInitialized,
    requireRegisteredCommunitySession,
    sendPushNotification: communityPushDelivery.sendToUser
});
registerCommunityPushSubscriptionRoutes(app, {
    pool,
    ensureDatabaseInitialized,
    requireRegisteredCommunitySession,
    vapidPublicKey: process.env.COMMUNITY_VAPID_PUBLIC_KEY,
    pushConfigured: communityPushDelivery.isConfigured
});

app.get("/", (req, res) => {
    res.json({
        name: "wkjasdka API",
        status: "running"
    });
});

app.get("/health", async (req, res) => {
    try {
        await ensureDatabaseInitialized();
        await pool.query("SELECT 1");
        res.status(200).json({ status: "ok", database: "connected" });
    } catch (error) {
        console.error("Health check failed:", error.message);
        res.status(503).json({ status: "error", database: "unavailable" });
    }
});

app.get("/db-check", async (req, res) => {
    try {
        const result = await pool.query("SELECT NOW()");
        res.json({
            status: "connected",
            database_time: result.rows[0].now
        });
    } catch (error) {
        console.error("Database connection failed:", error.message);
        res.status(500).json({
            status: "error",
            message: "Database connection failed"
        });
    }
});

app.get("/api/session", requireSession, (req, res) => {
    res.status(200).json({
        success: true,
        username: req.loginSession.username,
        expiresAt: req.loginSession.expires_at
    });
});

app.get("/api/sso/community/authorize", async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.set("Referrer-Policy", "no-referrer");
    const { client_id: clientId, redirect_uri: redirectUri, state, code_challenge: codeChallenge,
        code_challenge_method: codeChallengeMethod } = req.query;
    const expectedCallbackUrl = clientId === COMMUNITY_SSO_CLIENT_ID ? COMMUNITY_SSO_CALLBACK_URL
        : (clientId === COMMUNITY_CONNECT_SSO_CLIENT_ID ? COMMUNITY_CONNECT_SSO_CALLBACK_URL : null);
    const loginNext = clientId === COMMUNITY_CONNECT_SSO_CLIENT_ID
        ? "wkjasdka-community-connect" : "wkjasdka-community";
    if (!expectedCallbackUrl || redirectUri !== expectedCallbackUrl
        || typeof state !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(state)
        || typeof codeChallenge !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)
        || codeChallengeMethod !== "S256") {
        return res.status(400).json({ success: false, message: "Invalid Community sign-in request." });
    }

    const sourceToken = getSessionCookieToken(req);
    if (!sourceToken) {
        const loginUrl = new URL("https://specialgo.net/specialgo.html");
        loginUrl.searchParams.set("next", loginNext);
        clearSessionCookie(res);
        return res.redirect(302, loginUrl.toString());
    }

    try {
        await ensureDatabaseInitialized();
        const source = await pool.query(
            `SELECT sessions.token_hash, sessions.username, sessions.expires_at
             FROM login_sessions sessions
             JOIN login_users users ON users.username = sessions.username
             WHERE sessions.token_hash = $1 AND sessions.expires_at > NOW()
             LIMIT 1`,
            [hashSessionToken(sourceToken)]
        );
        if (source.rowCount !== 1) {
            const loginUrl = new URL("https://specialgo.net/specialgo.html");
            loginUrl.searchParams.set("next", loginNext);
            clearSessionCookie(res);
            return res.redirect(302, loginUrl.toString());
        }

        await pool.query("DELETE FROM community_sso_codes WHERE expires_at <= NOW() OR consumed_at IS NOT NULL");
        const authorizationCode = crypto.randomBytes(32).toString("hex");
        const expiresAt = new Date(Date.now() + COMMUNITY_SSO_CODE_TTL_MS).toISOString();
        await pool.query(
            `INSERT INTO community_sso_codes
                (code_hash, state_hash, code_challenge, client_id, redirect_uri, source_session_hash, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [hashSessionToken(authorizationCode), hashSessionToken(state), codeChallenge,
                clientId, redirectUri, source.rows[0].token_hash, expiresAt]
        );
        const callback = new URL(redirectUri);
        callback.searchParams.set("code", authorizationCode);
        callback.searchParams.set("state", state);
        return res.redirect(302, callback.toString());
    } catch (error) {
        console.error("Community SSO authorization failed:", error.message);
        return res.status(503).json({ success: false, message: "Community sign-in is temporarily unavailable." });
    }
});

async function completeCommunitySsoCallback(req, res, clientId, callbackUrl, returnUrl) {
    res.set("Cache-Control", "no-store");
    res.set("Pragma", "no-cache");
    res.set("Referrer-Policy", "no-referrer");
    const reject = (status = 401) => {
        clearCommunityCookies(res);
        return res.status(status).json({ success: false, message: "The Community sign-in link is invalid or has expired. Please try again." });
    };
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const state = typeof req.query.state === "string" ? req.query.state : "";
    const stateCookie = getRequestCookie(req, COMMUNITY_SSO_STATE_COOKIE);
    const verifier = getRequestCookie(req, COMMUNITY_SSO_VERIFIER_COOKIE);
    if (!/^[a-f0-9]{64}$/i.test(code) || !/^[A-Za-z0-9_-]{43}$/.test(state)
        || !/^[A-Za-z0-9_-]{43}$/.test(verifier) || !safeStringEqual(state, stateCookie)) {
        return reject(400);
    }

    let client;
    try {
        await ensureDatabaseInitialized();
        client = await pool.connect();
        await client.query("BEGIN");
        const authorization = await client.query(
            `SELECT codes.code_hash, codes.state_hash, codes.code_challenge,
                    codes.client_id, codes.redirect_uri, codes.source_session_hash,
                    source.username, source.expires_at AS source_expires_at
             FROM community_sso_codes codes
             JOIN login_sessions source ON source.token_hash = codes.source_session_hash
             WHERE codes.code_hash = $1
               AND codes.state_hash = $2
               AND codes.client_id = $3
               AND codes.redirect_uri = $4
               AND codes.expires_at > NOW()
               AND codes.consumed_at IS NULL
               AND source.expires_at > NOW()
             LIMIT 1
             FOR UPDATE OF codes, source`,
            [hashSessionToken(code), hashSessionToken(state), clientId, callbackUrl]
        );
        if (authorization.rowCount !== 1
            || !safeStringEqual(authorization.rows[0].code_challenge, s256Challenge(verifier))) {
            await client.query("ROLLBACK");
            client.release();
            client = null;
            return reject();
        }

        const consumed = await client.query(
            `UPDATE community_sso_codes
             SET consumed_at = NOW()
             WHERE code_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
             RETURNING code_hash`,
            [hashSessionToken(code)]
        );
        if (consumed.rowCount !== 1) {
            await client.query("ROLLBACK");
            client.release();
            client = null;
            return reject();
        }

        const communityToken = crypto.randomBytes(32).toString("hex");
        const communityExpiresAt = new Date(authorization.rows[0].source_expires_at).toISOString();
        await client.query(
            `INSERT INTO community_sessions (token_hash, username, source_session_hash, expires_at)
             VALUES ($1, $2, $3, $4)`,
            [hashSessionToken(communityToken), authorization.rows[0].username,
                authorization.rows[0].source_session_hash, communityExpiresAt]
        );
        await client.query("COMMIT");
        client.release();
        client = null;

        setCommunitySessionCookie(res, communityToken, communityExpiresAt);
        clearCommunityCookies(res);
        return res.redirect(303, returnUrl);
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Community SSO code exchange failed:", error.message);
        return res.status(503).json({ success: false, message: "Community sign-in is temporarily unavailable." });
    } finally {
        if (client) client.release();
    }
}

app.get("/api/sso/community/callback", (req, res) =>
    completeCommunitySsoCallback(req, res, COMMUNITY_SSO_CLIENT_ID, COMMUNITY_SSO_CALLBACK_URL, COMMUNITY_URL)
);

app.get("/api/sso/community/connect-callback", (req, res) =>
    completeCommunitySsoCallback(req, res, COMMUNITY_CONNECT_SSO_CLIENT_ID,
        COMMUNITY_CONNECT_SSO_CALLBACK_URL, CONNECT_URL)
);

app.post("/api/session/handoff", requireSession, async (req, res) => {
    const handoffCode = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + SESSION_HANDOFF_TTL_MS).toISOString();
    try {
        await pool.query("DELETE FROM login_session_handoffs WHERE expires_at <= NOW() OR consumed_at IS NOT NULL");
        const result = await pool.query(
            `INSERT INTO login_session_handoffs (handoff_token_hash, session_token_hash, expires_at)
             SELECT $1, token_hash, $3
             FROM login_sessions
             WHERE token_hash = $2 AND expires_at > NOW()
             RETURNING handoff_token_hash`,
            [hashSessionToken(handoffCode), req.loginSession.token_hash, expiresAt]
        );
        if (result.rowCount !== 1) return res.status(401).json({ success: false, message: "Unauthenticated" });
        return res.status(201).json({ success: true, handoffCode, expiresAt });
    } catch (error) {
        console.error("Session handoff creation failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to continue to your account right now." });
    }
});

app.post("/api/session/exchange", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const handoffCode = typeof req.body?.handoffCode === "string" ? req.body.handoffCode.trim() : "";
    if (!/^[a-f0-9]{64}$/i.test(handoffCode)) {
        return res.status(400).json({ success: false, message: "The sign-in handoff has expired. Please sign in again." });
    }
    let client;
    try {
        await ensureDatabaseInitialized();
        client = await pool.connect();
        await client.query("BEGIN");
        const handoffHash = hashSessionToken(handoffCode);
        const handoff = await client.query(
            `SELECT h.handoff_token_hash, s.username
             FROM login_session_handoffs h
             JOIN login_sessions s ON s.token_hash = h.session_token_hash
             WHERE h.handoff_token_hash = $1
               AND h.expires_at > NOW()
               AND h.consumed_at IS NULL
               AND s.expires_at > NOW()
             LIMIT 1 FOR UPDATE OF h`,
            [handoffHash]
        );
        if (handoff.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(401).json({ success: false, message: "The sign-in handoff has expired. Please sign in again." });
        }
        const sessionToken = crypto.randomBytes(32).toString("hex");
        const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
        const consumedHandoff = await client.query(
            `UPDATE login_session_handoffs
             SET consumed_at = NOW()
             WHERE handoff_token_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
             RETURNING handoff_token_hash`,
            [handoffHash]
        );
        if (consumedHandoff.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(401).json({ success: false, message: "The sign-in handoff has expired. Please sign in again." });
        }
        await client.query(
            `INSERT INTO login_sessions (token_hash, username, expires_at, user_agent)
             VALUES ($1, $2, $3, $4)`,
            [hashSessionToken(sessionToken), handoff.rows[0].username, expiresAt, getSessionUserAgent(req)]
        );
        await client.query("COMMIT");
        setSessionCookie(res, sessionToken);
        return res.status(201).json({ success: true, sessionToken, expiresAt });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Session handoff exchange failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to verify your sign-in session right now." });
    } finally {
        if (client) client.release();
    }
});

app.post("/api/logout", requireSession, async (req, res) => {
    await pool.query("DELETE FROM login_sessions WHERE token_hash = $1", [req.loginSession.token_hash]);
    clearSessionCookie(res);
    return res.status(200).json({ success: true });
});

// Call while holding phone-account:<username>. A request can have passed
// requireSession before a rename or revocation. Keep the session locked until
// commit so revocation cannot complete ahead of a previously authorized write.
async function isAccountSessionCurrent(client, session) {
    const result = await client.query(
        `SELECT 1 FROM login_sessions
         WHERE token_hash = $1 AND username = $2 FOR KEY SHARE`,
        [session.token_hash, session.username]
    );
    if (result.rowCount !== 1) return false;
    // Check after acquiring the row lock: NOW() is frozen at transaction start.
    const active = await client.query(
        "SELECT 1 FROM login_sessions WHERE token_hash = $1 AND expires_at > clock_timestamp()",
        [session.token_hash]
    );
    return active.rowCount === 1;
}

app.get("/api/account/phone-number", requireSession, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT verified.phone_number, verified.verified_at, pending.phone_number AS pending_phone_number,
                    pending.expires_at AS pending_expires_at, pending.created_at AS pending_created_at
             FROM login_sessions session
             LEFT JOIN account_phone_numbers verified ON verified.username = session.username
             LEFT JOIN account_phone_pending_otps pending
               ON pending.username = session.username AND pending.session_token_hash = session.token_hash
                  AND pending.expires_at > NOW() AND pending.attempts < 5
             WHERE session.token_hash = $1 AND session.expires_at > NOW()`,
            [req.loginSession.token_hash]
        );
        if (result.rowCount !== 1) return res.status(401).json({ success: false, message: "Unauthenticated" });
        const row = result.rows[0];
        const resendAt = row.pending_created_at ? new Date(new Date(row.pending_created_at).getTime() + 60_000) : null;
        return res.status(200).json({
            success: true,
            phoneNumber: maskPhoneNumber(row.phone_number),
            verifiedAt: row.verified_at || null,
            pendingPhoneNumber: row.pending_phone_number || null,
            pendingExpiresAt: row.pending_expires_at || null,
            resendAvailableAt: resendAt && resendAt > new Date() ? resendAt : null
        });
    } catch (error) {
        console.error("Phone number status query failed:", error.message);
        return res.status(503).json({ success: false, message: "Phone settings are temporarily unavailable." });
    }
});

app.post("/api/account/phone-number/send-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
    const phone = normalizeE164Phone(req.body?.phoneNumber);
    if (!phone) return res.status(400).json({ success: false, message: "Enter a valid international phone number." });
    const apiKey = process.env.TEXTBELT_API_KEY;
    if (!apiKey) return res.status(503).json({ success: false, message: "Phone verification is temporarily unavailable." });
    let code;
    let codeHash;
    let challengeId;
    try {
        code = generateAlphaNumericCode();
        codeHash = hmacRegistrationValue(`phone-verification-code:${req.loginSession.username}:${phone}:${code}`);
        challengeId = createPhoneChallengeId();
    } catch (_error) {
        return res.status(503).json({ success: false, message: "Phone verification is temporarily unavailable." });
    }
    let client;
    let reservationCreated = false;
    let stage = "rate_limit_database";
    let providerStatus = null;
    let providerRejection = null;
    try {
        const phoneHash = hmacRegistrationValue(`phone:${phone}`);
        const ipHash = hmacRegistrationValue(`ip:${getClientIp(req)}`);
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [`phone-account:${req.loginSession.username}`, `phone-target:${phoneHash}`, `phone-ip:${ipHash}`]);
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account changed. Please try again." });
        }
        const already = await client.query("SELECT 1 FROM account_phone_numbers WHERE phone_number = $1 AND username <> $2 LIMIT 1", [phone, req.loginSession.username]);
        if (already.rowCount) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "This phone number cannot be added to this account." });
        }
        const limits = await client.query(
            `SELECT
               (SELECT COUNT(*) FROM account_phone_send_events WHERE username = $1 AND created_at > NOW() - INTERVAL '1 hour') AS account_hour,
               (SELECT MAX(created_at) FROM account_phone_send_events WHERE username = $1) AS account_last,
               (SELECT COUNT(*) FROM account_phone_send_events WHERE phone_hash = $2 AND created_at > NOW() - INTERVAL '1 hour') AS phone_hour,
               (SELECT MAX(created_at) FROM account_phone_send_events WHERE phone_hash = $2) AS phone_last,
               (SELECT COUNT(*) FROM account_phone_send_events WHERE ip_hash = $3 AND created_at > NOW() - INTERVAL '1 hour') AS ip_hour`,
            [req.loginSession.username, phoneHash, ipHash]
        );
        const limit = limits.rows[0];
        const cooldown = [limit.account_last, limit.phone_last].some(value => value && Date.now() - new Date(value).getTime() < 60_000);
        if (cooldown || Number(limit.account_hour) >= 5 || Number(limit.phone_hour) >= 5 || Number(limit.ip_hour) >= 20) {
            await client.query("ROLLBACK");
            return res.status(429).json({ success: false, message: "Please wait before requesting another verification code." });
        }
        await client.query("INSERT INTO account_phone_send_events (username, phone_hash, ip_hash) VALUES ($1, $2, $3)", [req.loginSession.username, phoneHash, ipHash]);
        await client.query(
            `INSERT INTO account_phone_send_reservations (username, session_token_hash, challenge_id)
             VALUES ($1, $2, $3)
             ON CONFLICT (username) DO UPDATE SET session_token_hash = EXCLUDED.session_token_hash,
               challenge_id = EXCLUDED.challenge_id, created_at = NOW()`,
            [req.loginSession.username, req.loginSession.token_hash, challengeId]
        );
        await client.query("COMMIT");
        reservationCreated = true;
        client.release();
        client = null;
        stage = "provider_request";
        const message = `SpecialGo verification code: ${code}. It expires in 5 minutes. Do not share it.`;
        const body = new URLSearchParams({ phone, message, key: apiKey });
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10_000);
        let provider;
        try {
            const response = await fetch("https://textbelt.com/text", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body, signal: controller.signal });
            providerStatus = response.status;
            stage = "provider_response";
            provider = await response.json();
            if (!response.ok || provider?.success !== true) {
                providerRejection = classifyTextbeltRejection(provider, response.status);
                throw new Error("Text provider rejected request");
            }
        } finally { clearTimeout(timeout); }
        stage = "pending_database";
        const expiresAt = new Date(Date.now() + 5 * 60_000);
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [`phone-account:${req.loginSession.username}`]);
        const sessionCurrent = await isAccountSessionCurrent(client, req.loginSession);
        const reservation = await client.query(
            `DELETE FROM account_phone_send_reservations
             WHERE username = $1 AND session_token_hash = $2 AND challenge_id = $3
             RETURNING challenge_id`,
            [req.loginSession.username, req.loginSession.token_hash, challengeId]
        );
        if (!sessionCurrent || reservation.rowCount !== 1) {
            await client.query("COMMIT");
            reservationCreated = false;
            return res.status(409).json({ success: false, message: "This verification request was cancelled or your account changed. Request a new code." });
        }
        await client.query(
            `INSERT INTO account_phone_pending_otps (username, phone_number, session_token_hash, userid, code_hash, expires_at, attempts)
             VALUES ($1, $2, $3, $4, $5, $6, 0)
             ON CONFLICT (username) DO UPDATE SET phone_number = EXCLUDED.phone_number,
               session_token_hash = EXCLUDED.session_token_hash, userid = EXCLUDED.userid, code_hash = EXCLUDED.code_hash,
               expires_at = EXCLUDED.expires_at, attempts = 0, created_at = NOW()`,
            [req.loginSession.username, phone, req.loginSession.token_hash, challengeId, codeHash, expiresAt]
        );
        await client.query("COMMIT");
        reservationCreated = false;
        return res.status(200).json({ success: true, maskedPhoneNumber: maskPhoneNumber(phone), expiresAt, expiresInSeconds: 300, retryAfterSeconds: 60, resendAfterSeconds: 60 });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        if (reservationCreated) {
            // Only remove this send's reservation: a newer request may have replaced it.
            const connection = client || pool;
            await connection.query("DELETE FROM account_phone_send_reservations WHERE challenge_id = $1", [challengeId]).catch(() => {});
        }
        const reason = stage === "provider_response"
            ? (providerRejection || (error?.name === "AbortError" ? "timeout" : "invalid_response"))
            : stage === "provider_request" ? (error?.name === "AbortError" ? "timeout" : "network_or_request") : "database_or_internal";
        const diagnostic = { stage, reason };
        if (Number.isInteger(providerStatus) && providerStatus >= 100 && providerStatus <= 599) diagnostic.providerStatus = providerStatus;
        if (stage.endsWith("_database") && typeof error?.code === "string" && /^[0-9A-Z]{5}$/.test(error.code)) diagnostic.sqlState = error.code;
        console.error("Phone verification send failed:", JSON.stringify(diagnostic));
        return res.status(503).json({ success: false, message: "Unable to send a verification code right now." });
    } finally { if (client) client.release(); }
});

app.post("/api/account/phone-number/verify-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
    const code = normalizeAlphaNumericCode(req.body?.code);
    if (!code) return res.status(400).json({ success: false, message: "Enter the 5-character letter-and-number verification code." });
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [`phone-account:${req.loginSession.username}`]);
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account changed. Please try again." });
        }
        const pending = await client.query(
            `SELECT phone_number, code_hash, attempts FROM account_phone_pending_otps
             WHERE username = $1 AND session_token_hash = $2 AND expires_at > NOW() AND attempts < 5 FOR UPDATE`,
            [req.loginSession.username, req.loginSession.token_hash]
        );
        if (pending.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(400).json({ success: false, message: "The verification code has expired. Request a new code." });
        }
        const record = pending.rows[0];
        const expectedCodeHash = hmacRegistrationValue(`phone-verification-code:${req.loginSession.username}:${record.phone_number}:${code}`);
        const valid = safeHexEqual(record.code_hash, expectedCodeHash);
        if (!valid) {
            await client.query("UPDATE account_phone_pending_otps SET attempts = attempts + 1 WHERE username = $1", [req.loginSession.username]);
            await client.query("COMMIT");
            return res.status(400).json({ success: false, message: "The verification code is invalid or expired." });
        }
        const saved = await client.query(
            `INSERT INTO account_phone_numbers (username, phone_number) VALUES ($1, $2)
             ON CONFLICT (username) DO UPDATE SET phone_number = EXCLUDED.phone_number, verified_at = NOW()
             RETURNING phone_number, verified_at`,
            [req.loginSession.username, record.phone_number]
        );
        await client.query("DELETE FROM account_phone_pending_otps WHERE username = $1", [req.loginSession.username]);
        await client.query("DELETE FROM account_phone_send_reservations WHERE username = $1", [req.loginSession.username]);
        await client.query("COMMIT");
        return res.status(200).json({ success: true, maskedPhoneNumber: maskPhoneNumber(saved.rows[0].phone_number), verifiedAt: saved.rows[0].verified_at });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        if (error.code === "23505") return res.status(409).json({ success: false, message: "This phone number is already linked to another account." });
        return res.status(503).json({ success: false, message: "Unable to verify this code right now." });
    } finally { if (client) client.release(); }
});

app.delete("/api/account/phone-number/pending", requireSession, requireRecentSecurityVerification, async (req, res) => {
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [`phone-account:${req.loginSession.username}`]);
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account changed. Please try again." });
        }
        await client.query(
            "DELETE FROM account_phone_pending_otps WHERE username = $1 AND session_token_hash = $2",
            [req.loginSession.username, req.loginSession.token_hash]
        );
        await client.query(
            "DELETE FROM account_phone_send_reservations WHERE username = $1 AND session_token_hash = $2",
            [req.loginSession.username, req.loginSession.token_hash]
        );
        await client.query("COMMIT");
        return res.status(200).json({ success: true });
    } catch (_error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        return res.status(503).json({ success: false, message: "Unable to cancel phone verification right now." });
    } finally { if (client) client.release(); }
});

app.delete("/api/account/phone-number", requireSession, requireRecentSecurityVerification, async (req, res) => {
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [`phone-account:${req.loginSession.username}`]);
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account changed. Please try again." });
        }
        if (await isLastAvailableTwoStepFactor(client, req.loginSession.username, "Phone")) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Add another available verification method before removing this phone number." });
        }
        await client.query("DELETE FROM account_phone_numbers WHERE username = $1", [req.loginSession.username]);
        await client.query("DELETE FROM account_phone_pending_otps WHERE username = $1", [req.loginSession.username]);
        await client.query("DELETE FROM account_phone_send_reservations WHERE username = $1", [req.loginSession.username]);
        await client.query("COMMIT");
        return res.status(200).json({ success: true });
    } catch (_error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        return res.status(503).json({ success: false, message: "Unable to remove the phone number right now." });
    } finally { if (client) client.release(); }
});

app.get("/api/account/emails", requireSession, async (req, res) => {
    let client;
    try {
        const username = req.loginSession.username;
        client = await pool.connect();
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const [result, primaryPreference] = await Promise.all([
            client.query(
                `SELECT addresses.email_id, addresses.email, to_char(addresses.created_at, 'YYYY.MM.DD') AS added_date,
                        addresses.verified, preferences.verification_state, preferences.enable_effective_at,
                        preferences.disable_effective_at, preferences.receive_security_notifications,
                        CASE
                          WHEN NOT addresses.verified THEN FALSE
                          WHEN preferences.username IS NULL THEN addresses.is_primary
                          WHEN preferences.verification_state = 'enabled' THEN TRUE
                          WHEN preferences.verification_state = 'pending_enable' AND preferences.enable_effective_at <= NOW() THEN TRUE
                          WHEN preferences.verification_state = 'pending_disable' AND preferences.disable_effective_at > NOW() THEN TRUE
                          ELSE FALSE
                        END AS currently_usable,
                        CASE
                          WHEN NOT addresses.verified THEN FALSE
                          WHEN preferences.username IS NULL THEN addresses.is_primary
                          WHEN preferences.verification_state IN ('enabled', 'pending_enable') THEN TRUE
                          ELSE FALSE
                        END AS use_for_account_verification,
                        CASE
                          WHEN NOT addresses.verified THEN 'unverified'
                          WHEN preferences.username IS NULL AND addresses.is_primary THEN 'enabled'
                          WHEN preferences.verification_state = 'pending_enable' AND preferences.enable_effective_at <= NOW() THEN 'enabled'
                          WHEN preferences.verification_state = 'pending_disable' AND preferences.disable_effective_at <= NOW() THEN 'inactive'
                          WHEN preferences.verification_state IS NULL THEN 'inactive'
                          ELSE preferences.verification_state
                        END AS resolved_state,
                        addresses.is_primary
                 FROM (
                     SELECT email_id, email, created_at, TRUE AS verified, FALSE AS is_primary
                     FROM account_email_addresses WHERE username = $1
                     UNION ALL
                     SELECT id AS email_id, email, created_at, FALSE AS verified, FALSE AS is_primary
                     FROM account_email_unverified_addresses WHERE username = $1
                 ) AS addresses
                 LEFT JOIN account_email_preferences AS preferences
                   ON preferences.username = $1 AND LOWER(preferences.email) = LOWER(addresses.email)
                 ORDER BY addresses.created_at, addresses.email_id`,
                [username]
            ),
            client.query(
                `SELECT profile.email,
                        CASE
                          WHEN preferences.username IS NULL THEN TRUE
                          WHEN preferences.verification_state = 'enabled' THEN TRUE
                          WHEN preferences.verification_state = 'pending_enable' AND preferences.enable_effective_at <= NOW() THEN TRUE
                          WHEN preferences.verification_state = 'pending_disable' AND preferences.disable_effective_at > NOW() THEN TRUE
                          ELSE FALSE
                        END AS currently_usable,
                        CASE WHEN preferences.verification_state IN ('enabled', 'pending_enable') THEN TRUE
                             WHEN preferences.username IS NULL THEN TRUE ELSE FALSE END AS use_for_account_verification,
                        CASE WHEN preferences.verification_state = 'pending_enable' AND preferences.enable_effective_at <= NOW() THEN 'enabled'
                             WHEN preferences.verification_state = 'pending_disable' AND preferences.disable_effective_at <= NOW() THEN 'inactive'
                             WHEN preferences.verification_state IS NULL THEN 'enabled'
                             ELSE preferences.verification_state END AS resolved_state,
                        preferences.enable_effective_at, preferences.disable_effective_at,
                        COALESCE(preferences.receive_security_notifications, TRUE) AS receive_security_notifications
                 FROM account_profiles AS profile
                 LEFT JOIN account_email_preferences AS preferences
                   ON preferences.username = profile.username AND LOWER(preferences.email) = LOWER(profile.email)
                 WHERE profile.username = $1`,
                [username]
            )
        ]);
        await client.query("COMMIT");
        const primary = primaryPreference.rows[0];
        return res.status(200).json({
            success: true,
            primaryEmail: primary?.email || null,
            primaryEmailUseForAccountVerification: primary?.use_for_account_verification === true,
            primaryEmailVerificationState: primary?.resolved_state || 'enabled',
            primaryEmailCurrentlyUsableForAccountVerification: primary?.currently_usable === true,
            primaryEmailVerificationEffectiveAt: primary?.enable_effective_at || null,
            primaryEmailVerificationDisableAt: primary?.disable_effective_at || null,
            primaryEmailReceivesSecurityNotifications: primary?.receive_security_notifications !== false,
            emailAddresses: result.rows.map(row => ({
                id: row.email_id,
                email: row.email,
                addedDate: row.added_date,
                verified: row.verified,
                useForAccountVerification: row.use_for_account_verification,
                verificationState: row.resolved_state,
                currentlyUsableForAccountVerification: row.currently_usable,
                verificationEffectiveAt: row.enable_effective_at,
                verificationDisableAt: row.disable_effective_at,
                receiveSecurityNotifications: row.verified && row.receive_security_notifications === true
            }))
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Account email addresses request failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to load your email addresses right now." });
    } finally { if (client) client.release(); }
});

app.put("/api/account/emails/preferences", requireSession, requireRecentSecurityVerification, async (req, res) => {
    const email = normalizeRegistrationEmail(req.body?.email);
    const enabled = req.body?.useForAccountVerification;
    const securityNotifications = req.body?.receiveSecurityNotifications;
    if (!email || (typeof enabled !== "boolean" && typeof securityNotifications !== "boolean")
        || (typeof enabled === 'boolean' && typeof securityNotifications === 'boolean')) {
        return res.status(400).json({ success: false, message: "Choose an email address and one valid preference." });
    }
    const username = req.loginSession.username;
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [`account-email-user:${username.toLowerCase()}`, `registration-email:${email}`]);
        const currentSession = await client.query(
            `SELECT 1 FROM login_sessions WHERE token_hash = $1 AND username = $2 AND expires_at > NOW()`,
            [req.loginSession.token_hash, username]
        );
        if (currentSession.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        const verifiedAddress = await client.query(
            `SELECT email FROM account_profiles WHERE username = $1 AND LOWER(email) = LOWER($2)
             UNION ALL
             SELECT email FROM account_email_addresses WHERE username = $1 AND LOWER(email) = LOWER($2)
             LIMIT 1`,
            [username, email]
        );
        if (verifiedAddress.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "Only verified email addresses can be used for account verification." });
        }
        if (typeof securityNotifications === 'boolean') {
            const verified = await client.query(
                `SELECT 1 FROM account_profiles WHERE username = $1 AND LOWER(email) = LOWER($2)
                 UNION ALL SELECT 1 FROM account_email_addresses WHERE username = $1 AND LOWER(email) = LOWER($2) LIMIT 1`,
                [username, email]
            );
            if (verified.rowCount !== 1) {
                await client.query("ROLLBACK");
                return res.status(404).json({ success: false, message: "Only verified email addresses can receive account security notifications." });
            }
            const isPrimary = email.toLowerCase() === (await client.query("SELECT LOWER(email) AS email FROM account_profiles WHERE username = $1", [username])).rows[0]?.email;
            await client.query(
                `INSERT INTO account_email_preferences
                   (username, email, use_for_account_verification, verification_state, receive_security_notifications)
                 VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (username, email) DO UPDATE
                   SET receive_security_notifications = EXCLUDED.receive_security_notifications, updated_at = NOW()`,
                [username, email.toLowerCase(), isPrimary, isPrimary ? 'enabled' : 'inactive', securityNotifications]
            );
            await client.query("COMMIT");
            return res.status(200).json({ success: true, email, receiveSecurityNotifications: securityNotifications });
        }

        if (enabled) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, verificationCodeRequired: true, message: "Verify a code sent to an email currently enabled for account verification." });
        }

        const currentPreference = await client.query(
            `SELECT verification_state, enable_effective_at, disable_effective_at
             FROM account_email_preferences WHERE username = $1 AND LOWER(email) = LOWER($2) FOR UPDATE`,
            [username, email]
        );
        const storedState = currentPreference.rows[0]?.verification_state || 'enabled';
        if (storedState === 'pending_disable' && currentPreference.rows[0].disable_effective_at > new Date()) {
            const disableAt = currentPreference.rows[0].disable_effective_at;
            await client.query("COMMIT");
            return res.status(200).json({ success: true, email, useForAccountVerification: false,
                verificationState: 'pending_disable', verificationDisableAt: disableAt });
        }
        const enabledMatured = storedState === 'pending_enable' && currentPreference.rows[0].enable_effective_at <= new Date();
        const stateIsEffective = storedState === 'enabled' || enabledMatured
            || (storedState === 'pending_disable' && currentPreference.rows[0].disable_effective_at > new Date());
        if (stateIsEffective) {
            const remaining = await client.query(
                `SELECT COUNT(DISTINCT LOWER(addresses.email))::int AS count
                 FROM (
                     SELECT email FROM account_profiles WHERE username = $1
                     UNION ALL
                     SELECT email FROM account_email_addresses WHERE username = $1
                 ) AS addresses
                 LEFT JOIN account_email_preferences AS preferences
                   ON preferences.username = $1 AND LOWER(preferences.email) = LOWER(addresses.email)
                 WHERE LOWER(addresses.email) <> LOWER($2)
                   AND ((preferences.username IS NULL AND LOWER(addresses.email) = LOWER((SELECT email FROM account_profiles WHERE username = $1)))
                    OR preferences.verification_state = 'enabled'
                    OR (preferences.verification_state = 'pending_enable' AND preferences.enable_effective_at <= NOW())
                    )`,
                [username, email]
            );
            if (remaining.rows[0].count < 1) {
                await client.query("ROLLBACK");
                return res.status(409).json({
                    success: false,
                    message: "Keep at least one verified email address enabled for account verification.",
                    lastVerificationEmail: true
                });
            }
            if (storedState === 'enabled' || enabledMatured) {
                await client.query("ROLLBACK");
                return res.status(409).json({ success: false, verificationCodeRequired: true, action: 'disable',
                    message: "Verify a code sent to an email currently enabled for account verification before turning this off." });
            }
        }
        const nextState = stateIsEffective ? 'pending_disable' : 'inactive';
        await client.query(
            `INSERT INTO account_email_preferences
               (username, email, use_for_account_verification, verification_state, enable_effective_at, disable_effective_at)
             VALUES ($1, $2, FALSE, $3, NULL, CASE WHEN $3 = 'pending_disable' THEN NOW() + INTERVAL '30 days' ELSE NULL END)
             ON CONFLICT (username, email) DO UPDATE SET
               use_for_account_verification = FALSE, verification_state = EXCLUDED.verification_state,
               enable_effective_at = NULL, disable_effective_at = EXCLUDED.disable_effective_at, updated_at = NOW()`,
            [username, email.toLowerCase(), nextState]
        );
        await client.query("COMMIT");
        return res.status(200).json({
            success: true, email, useForAccountVerification: false, verificationState: nextState,
            verificationDisableAt: nextState === 'pending_disable' ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() : null
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Account email preference update failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to update this email setting right now." });
    } finally { if (client) client.release(); }
});

app.post("/api/account/emails/preferences/send-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const email = normalizeRegistrationEmail(req.body?.email);
    const deliveryEmail = normalizeRegistrationEmail(req.body?.deliveryEmail);
    if (!email || !deliveryEmail) return res.status(400).json({ success: false, message: "Choose a verified address and a delivery address." });
    const apiKey = (process.env.RESEND_API_KEY || "").trim();
    const fromEmail = (process.env.RESEND_FROM_EMAIL || "").trim();
    if (!apiKey || !fromEmail) return res.status(503).json({ success: false, message: "Email verification is not configured yet." });

    const username = req.loginSession.username;
    let code, codeHash, deliveryHash, ipHash;
    try {
        code = generateAlphaNumericCode();
        deliveryHash = hmacRegistrationValue(`account-email-target:${deliveryEmail}`);
        ipHash = hmacRegistrationValue(`account-email-ip:${getClientIp(req)}`);
    } catch (_error) { return res.status(503).json({ success: false, message: "Email verification is temporarily unavailable." }); }

    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [
            `account-email-user:${username.toLowerCase()}`,
            `account-email-target:${deliveryHash}`,
            `account-email-ip:${ipHash}`,
            `registration-email:${email}`
        ]);
        const currentSession = await client.query(
            `SELECT 1 FROM login_sessions WHERE token_hash = $1 AND username = $2 AND expires_at > NOW()`,
            [req.loginSession.token_hash, username]
        );
        if (currentSession.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        const target = await client.query(
            `SELECT profile.email, preference.verification_state, preference.enable_effective_at, preference.disable_effective_at
             FROM account_profiles profile
             LEFT JOIN account_email_preferences preference ON preference.username = profile.username AND LOWER(preference.email) = LOWER(profile.email)
             WHERE profile.username = $1 AND LOWER(profile.email) = LOWER($2)
             UNION ALL
             SELECT addresses.email, preference.verification_state, preference.enable_effective_at, preference.disable_effective_at
             FROM account_email_addresses addresses
             LEFT JOIN account_email_preferences preference ON preference.username = addresses.username AND LOWER(preference.email) = LOWER(addresses.email)
             WHERE addresses.username = $1 AND LOWER(addresses.email) = LOWER($2)`,
            [username, email]
        );
        if (target.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "Only a verified email address can be enabled for account verification." });
        }
        const row = target.rows[0];
        const state = row.verification_state || 'enabled';
        const enableMatured = state === 'pending_enable' && row.enable_effective_at <= new Date();
        const disableStillPending = state === 'pending_disable' && row.disable_effective_at > new Date();
        if (state === 'pending_enable' && !enableMatured) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "This email address is already waiting to become active." });
        }
        const action = disableStillPending ? 'cancel_disable'
            : (state === 'enabled' || enableMatured ? 'disable' : 'enable');
        if (action === 'disable') {
            const remaining = await client.query(
                `SELECT COUNT(DISTINCT LOWER(addresses.email))::int AS count
                 FROM (
                     SELECT email FROM account_profiles WHERE username = $1
                     UNION ALL
                     SELECT email FROM account_email_addresses WHERE username = $1
                 ) AS addresses
                 LEFT JOIN account_email_preferences AS preferences
                   ON preferences.username = $1 AND LOWER(preferences.email) = LOWER(addresses.email)
                 WHERE LOWER(addresses.email) <> LOWER($2)
                   AND ((preferences.username IS NULL AND LOWER(addresses.email) = LOWER((SELECT email FROM account_profiles WHERE username = $1)))
                    OR preferences.verification_state = 'enabled'
                    OR (preferences.verification_state = 'pending_enable' AND preferences.enable_effective_at <= NOW())
                    )`, [username, email]
            );
            if (remaining.rows[0].count < 1) {
                await client.query("ROLLBACK");
                return res.status(409).json({ success: false,
                    message: "Keep at least one verified email address enabled for account verification.",
                    lastVerificationEmail: true });
            }
        }
        const delivery = await client.query(
            `SELECT 1 FROM (
               SELECT profile.email, preference.verification_state, preference.enable_effective_at, preference.disable_effective_at,
                      (preference.username IS NULL OR preference.verification_state = 'enabled'
                       OR (preference.verification_state = 'pending_enable' AND preference.enable_effective_at <= NOW())
                       OR (preference.verification_state = 'pending_disable' AND preference.disable_effective_at > NOW())) AS usable
               FROM account_profiles profile
               LEFT JOIN account_email_preferences preference ON preference.username = profile.username AND LOWER(preference.email) = LOWER(profile.email)
               WHERE profile.username = $1
               UNION ALL
               SELECT addresses.email, preference.verification_state, preference.enable_effective_at, preference.disable_effective_at,
                      (preference.verification_state = 'enabled'
                       OR (preference.verification_state = 'pending_enable' AND preference.enable_effective_at <= NOW())
                       OR (preference.verification_state = 'pending_disable' AND preference.disable_effective_at > NOW())) AS usable
               FROM account_email_addresses addresses
               LEFT JOIN account_email_preferences preference ON preference.username = addresses.username AND LOWER(preference.email) = LOWER(addresses.email)
               WHERE addresses.username = $1
             ) eligible WHERE LOWER(eligible.email) = LOWER($2) AND eligible.usable = TRUE`,
            [username, deliveryEmail]
        );
        if (delivery.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Choose an email address currently enabled for account verification as the delivery address." });
        }

        codeHash = hmacRegistrationValue(`account-email-preference:${username}:${email}:${deliveryEmail}:${action}:${code}`);
        const limits = await client.query(
            `SELECT COUNT(*) FILTER (WHERE username = $1 AND created_at > NOW() - INTERVAL '1 hour') AS account_hour,
                    MAX(created_at) FILTER (WHERE username = $1) AS account_last,
                    COUNT(*) FILTER (WHERE email_hash = $2 AND created_at > NOW() - INTERVAL '1 hour') AS email_hour,
                    MAX(created_at) FILTER (WHERE email_hash = $2) AS email_last,
                    COUNT(*) FILTER (WHERE ip_hash = $3 AND created_at > NOW() - INTERVAL '1 hour') AS ip_hour
             FROM account_email_send_events`, [username, deliveryHash, ipHash]
        );
        const limit = limits.rows[0];
        const coolingDown = [limit.account_last, limit.email_last].some(value => value && Date.now() - new Date(value).getTime() < 60_000);
        if (coolingDown || Number(limit.account_hour) >= 5 || Number(limit.email_hour) >= 5 || Number(limit.ip_hour) >= 20) {
            await client.query("ROLLBACK");
            return res.status(429).json({ success: false, message: "Please wait before requesting another verification code.", retryAfterSeconds: 60 });
        }
        await client.query("DELETE FROM account_email_send_events WHERE created_at < NOW() - INTERVAL '2 days'");
        await client.query("INSERT INTO account_email_send_events (username, email_hash, ip_hash) VALUES ($1, $2, $3)", [username, deliveryHash, ipHash]);
        await client.query(
            `INSERT INTO account_email_preference_pending_otps
               (username, email, delivery_email, action, session_token_hash, code_hash, attempts, created_at, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, 0, NOW(), NOW() + ($7::double precision * INTERVAL '1 millisecond'))
             ON CONFLICT (username) DO UPDATE SET email = EXCLUDED.email, delivery_email = EXCLUDED.delivery_email,
               action = EXCLUDED.action, session_token_hash = EXCLUDED.session_token_hash, code_hash = EXCLUDED.code_hash,
               attempts = 0, created_at = NOW(), expires_at = EXCLUDED.expires_at`,
            [username, email, deliveryEmail, action, req.loginSession.token_hash, codeHash, REGISTRATION_CODE_TTL_MS]
        );
        await client.query("COMMIT");
        client.release(); client = null;
        const { Resend } = await import("resend");
        const resend = new Resend(apiKey);
        const result = await resend.emails.send({
            from: fromEmail, to: [deliveryEmail], subject: "Confirm your SpecialGo email preference",
            text: `Your SpecialGo email preference verification code is ${code}. It expires in 10 minutes. Do not share this code with anyone.`,
            html: `<p>Your SpecialGo email preference verification code is:</p><p style="font-size:24px;font-weight:700;letter-spacing:4px">${code}</p><p>This code expires in 10 minutes. Do not share it with anyone.</p>`
        });
        if (result?.error) {
            await pool.query("UPDATE account_email_preference_pending_otps SET expires_at = NOW() WHERE username = $1 AND code_hash = $2", [username, codeHash]);
            return res.status(503).json({ success: false, message: "Unable to send the verification email right now." });
        }
        return res.status(200).json({ success: true, action, deliveryEmail, expiresInSeconds: REGISTRATION_CODE_TTL_MS / 1000, retryAfterSeconds: 60 });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        if (codeHash) await pool.query("UPDATE account_email_preference_pending_otps SET expires_at = NOW() WHERE username = $1 AND code_hash = $2", [username, codeHash]).catch(() => {});
        console.error("Account email preference code request failed:", error.message);
        return res.status(503).json({ success: false, message: "Email verification is temporarily unavailable." });
    } finally { if (client) client.release(); }
});

app.post("/api/account/emails/preferences/verify-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const email = normalizeRegistrationEmail(req.body?.email);
    const deliveryEmail = normalizeRegistrationEmail(req.body?.deliveryEmail);
    const code = normalizeAlphaNumericCode(req.body?.code);
    if (!email || !deliveryEmail || !code) return res.status(400).json({ success: false, message: "Enter the 5-character verification code." });
    const username = req.loginSession.username;
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [`account-email-user:${username.toLowerCase()}`, `registration-email:${email}`]);
        const currentSession = await client.query("SELECT 1 FROM login_sessions WHERE token_hash = $1 AND username = $2 AND expires_at > NOW()", [req.loginSession.token_hash, username]);
        if (currentSession.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        const pending = await client.query(
            `SELECT email, delivery_email, action, code_hash, attempts FROM account_email_preference_pending_otps
             WHERE username = $1 AND email = $2 AND delivery_email = $3 AND session_token_hash = $4
               AND expires_at > NOW() AND attempts < $5 FOR UPDATE`,
            [username, email, deliveryEmail, req.loginSession.token_hash, REGISTRATION_CODE_ATTEMPT_LIMIT]
        );
        if (pending.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(400).json({ success: false, message: "The verification code is invalid or expired. Request a new code." });
        }
        const action = pending.rows[0].action;
        const expectedHash = hmacRegistrationValue(`account-email-preference:${username}:${email}:${deliveryEmail}:${action}:${code}`);
        if (!safeHexEqual(pending.rows[0].code_hash, expectedHash)) {
            await client.query("UPDATE account_email_preference_pending_otps SET attempts = attempts + 1 WHERE username = $1", [username]);
            await client.query("COMMIT");
            return res.status(400).json({ success: false, message: "The verification code is invalid or expired." });
        }
        const target = await client.query(
            `SELECT preference.verification_state, preference.enable_effective_at, preference.disable_effective_at
             FROM (
               SELECT profile.email FROM account_profiles profile WHERE profile.username = $1
               UNION ALL SELECT addresses.email FROM account_email_addresses addresses WHERE addresses.username = $1
             ) addresses
             LEFT JOIN account_email_preferences preference ON preference.username = $1 AND LOWER(preference.email) = LOWER(addresses.email)
             WHERE LOWER(addresses.email) = LOWER($2) LIMIT 1`, [username, email]
        );
        if (target.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "This verified email address could not be found." });
        }
        const row = target.rows[0];
        const state = row.verification_state || 'enabled';
        const enableMatured = state === 'pending_enable' && row.enable_effective_at <= new Date();
        if ((action === 'enable' && (state === 'enabled' || state === 'pending_enable' || (state === 'pending_disable' && row.disable_effective_at > new Date())))
            || (action === 'disable' && state !== 'enabled' && !enableMatured)
            || (action === 'cancel_disable' && (state !== 'pending_disable' || row.disable_effective_at <= new Date()))) {
            await client.query("DELETE FROM account_email_preference_pending_otps WHERE username = $1", [username]);
            await client.query("COMMIT");
            return res.status(409).json({ success: false, message: "This email preference changed. Please try again." });
        }
        if (action === 'enable') {
            await client.query(
                `INSERT INTO account_email_preferences (username, email, use_for_account_verification, verification_state, enable_effective_at, disable_effective_at)
                 VALUES ($1, $2, TRUE, 'pending_enable', NOW() + INTERVAL '30 days', NULL)
                 ON CONFLICT (username, email) DO UPDATE SET use_for_account_verification = TRUE, verification_state = 'pending_enable',
                   enable_effective_at = NOW() + INTERVAL '30 days', disable_effective_at = NULL, updated_at = NOW()`,
                [username, email]
            );
        } else if (action === 'cancel_disable') {
            await client.query(
                `UPDATE account_email_preferences SET use_for_account_verification = TRUE, verification_state = 'enabled',
                   enable_effective_at = NULL, disable_effective_at = NULL, updated_at = NOW()
                 WHERE username = $1 AND LOWER(email) = LOWER($2)`, [username, email]
            );
        } else {
            const remaining = await client.query(
                `SELECT COUNT(DISTINCT LOWER(addresses.email))::int AS count
                 FROM (
                     SELECT email FROM account_profiles WHERE username = $1
                     UNION ALL
                     SELECT email FROM account_email_addresses WHERE username = $1
                 ) AS addresses
                 LEFT JOIN account_email_preferences AS preferences
                   ON preferences.username = $1 AND LOWER(preferences.email) = LOWER(addresses.email)
                 WHERE LOWER(addresses.email) <> LOWER($2)
                   AND ((preferences.username IS NULL AND LOWER(addresses.email) = LOWER((SELECT email FROM account_profiles WHERE username = $1)))
                    OR preferences.verification_state = 'enabled'
                    OR (preferences.verification_state = 'pending_enable' AND preferences.enable_effective_at <= NOW())
                    )`, [username, email]
            );
            if (remaining.rows[0].count < 1) {
                await client.query("DELETE FROM account_email_preference_pending_otps WHERE username = $1", [username]);
                await client.query("COMMIT");
                return res.status(409).json({ success: false,
                    message: "Keep at least one verified email address enabled for account verification.",
                    lastVerificationEmail: true });
            }
            if (await isLastAvailableTwoStepFactor(client, username, "Email")) {
                await client.query("ROLLBACK");
                return res.status(409).json({ success: false, message: "Add another available verification method before disabling account verification for this email." });
            }
            await client.query(
                `UPDATE account_email_preferences SET use_for_account_verification = FALSE, verification_state = 'pending_disable',
                   enable_effective_at = NULL, disable_effective_at = NOW() + INTERVAL '30 days', updated_at = NOW()
                 WHERE username = $1 AND LOWER(email) = LOWER($2)`, [username, email]
            );
        }
        await client.query("DELETE FROM account_email_preference_pending_otps WHERE username = $1", [username]);
        await client.query("COMMIT");
        const resultState = action === 'enable' ? 'pending_enable' : (action === 'disable' ? 'pending_disable' : 'enabled');
        const verificationDisableAt = action === 'disable' ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() : null;
        return res.status(200).json({
            success: true, email, verificationState: resultState,
            useForAccountVerification: action !== 'disable',
            verificationEffectiveAt: action === 'enable' ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() : null,
            verificationDisableAt,
            currentlyUsableForAccountVerification: action !== 'enable'
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Account email preference verification failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to update this email preference right now." });
    } finally { if (client) client.release(); }
});

app.delete("/api/account/emails", requireSession, requireRecentSecurityVerification, async (req, res) => {
    const email = normalizeRegistrationEmail(req.body?.email);
    if (!email) return res.status(400).json({ success: false, message: "Choose a valid email address to delete." });
    const username = req.loginSession.username;
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [`account-email-user:${username.toLowerCase()}`, `registration-email:${email}`]);
        const currentSession = await client.query(
            `SELECT 1 FROM login_sessions WHERE token_hash = $1 AND username = $2 AND expires_at > NOW()`,
            [req.loginSession.token_hash, username]
        );
        if (currentSession.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }

        const profile = await client.query(
            `SELECT email FROM account_profiles WHERE username = $1 FOR UPDATE`,
            [username]
        );
        if (profile.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "This account email address could not be found." });
        }
        const primaryEmail = profile.rows[0].email;
        const isPrimary = primaryEmail.toLowerCase() === email.toLowerCase();
        const verified = await client.query(
            `SELECT email_id, email FROM account_email_addresses
             WHERE username = $1 AND LOWER(email) = LOWER($2) FOR UPDATE`,
            [username, email]
        );
        const unverified = await client.query(
            `SELECT id, email FROM account_email_unverified_addresses
             WHERE username = $1 AND LOWER(email) = LOWER($2) FOR UPDATE`,
            [username, email]
        );
        if (!isPrimary && verified.rowCount === 0 && unverified.rowCount === 0) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "This email address is not on your account." });
        }

        let isEnabled = false;
        let isPendingDisable = false;
        if (isPrimary || verified.rowCount > 0) {
            const preference = await client.query(
                `SELECT verification_state, enable_effective_at, disable_effective_at FROM account_email_preferences
                 WHERE username = $1 AND LOWER(email) = LOWER($2) LIMIT 1`,
                [username, email]
            );
            const pref = preference.rows[0];
            const state = pref?.verification_state || 'enabled';
            const enabledMatured = state === 'pending_enable' && pref.enable_effective_at <= new Date();
            isPendingDisable = state === 'pending_disable' && pref.disable_effective_at > new Date();
            isEnabled = state === 'enabled' || enabledMatured || isPendingDisable;
            if (isPendingDisable) {
                await client.query("ROLLBACK");
                return res.status(409).json({
                    success: false,
                    message: "This email cannot be deleted during its 30-day account verification grace period. Verify a code to cancel deactivation, or wait until the period ends.",
                    emailPendingDeactivation: true,
                    verificationDisableAt: pref.disable_effective_at
                });
            }
        }
        if (isEnabled) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                success: false,
                message: "Turn off account verification for this email address before deleting it.",
                emailEnabledForVerification: true
            });
        }

        let newPrimaryEmail = primaryEmail;
        if (isPrimary) {
            const replacement = await client.query(
                `SELECT addresses.email
                 FROM account_email_addresses AS addresses
                 LEFT JOIN account_email_preferences AS preferences
                   ON preferences.username = addresses.username AND LOWER(preferences.email) = LOWER(addresses.email)
                 WHERE addresses.username = $1 AND LOWER(addresses.email) <> LOWER($2)
                   AND ((preferences.username IS NULL AND LOWER(addresses.email) = LOWER((SELECT email FROM account_profiles WHERE username = $1)))
                     OR preferences.verification_state = 'enabled'
                     OR (preferences.verification_state = 'pending_enable' AND preferences.enable_effective_at <= NOW()))
                 ORDER BY addresses.created_at, addresses.email_id
                 LIMIT 1 FOR UPDATE OF addresses`,
                [username, email]
            );
            if (replacement.rowCount !== 1) {
                await client.query("ROLLBACK");
                return res.status(409).json({
                    success: false,
                    message: "Keep at least one verified email address enabled for account verification.",
                    lastVerificationEmail: true
                });
            }
            newPrimaryEmail = replacement.rows[0].email;
            await client.query("UPDATE account_profiles SET email = $2 WHERE username = $1", [username, newPrimaryEmail]);
            await client.query(
                "DELETE FROM account_email_addresses WHERE username = $1 AND LOWER(email) = LOWER($2)",
                [username, newPrimaryEmail]
            );
        } else if (verified.rowCount > 0) {
            await client.query("DELETE FROM account_email_addresses WHERE username = $1 AND LOWER(email) = LOWER($2)", [username, email]);
        } else {
            await client.query("DELETE FROM account_email_unverified_addresses WHERE username = $1 AND LOWER(email) = LOWER($2)", [username, email]);
            await client.query("DELETE FROM account_email_pending_otps WHERE username = $1 AND LOWER(email) = LOWER($2)", [username, email]);
        }
        await client.query("DELETE FROM account_email_preferences WHERE username = $1 AND LOWER(email) = LOWER($2)", [username, email]);
        await client.query("DELETE FROM account_email_preference_pending_otps WHERE username = $1 AND LOWER(email) = LOWER($2)", [username, email]);

        const remainingVerificationEmails = await client.query(
            `SELECT COUNT(DISTINCT LOWER(addresses.email))::int AS count
             FROM (
                 SELECT email FROM account_profiles WHERE username = $1
                 UNION ALL
                 SELECT email FROM account_email_addresses WHERE username = $1
             ) AS addresses
             LEFT JOIN account_email_preferences AS preferences
               ON preferences.username = $1 AND LOWER(preferences.email) = LOWER(addresses.email)
             WHERE (preferences.username IS NULL AND LOWER(addresses.email) = LOWER((SELECT email FROM account_profiles WHERE username = $1)))
                OR preferences.verification_state = 'enabled'
                OR (preferences.verification_state = 'pending_enable' AND preferences.enable_effective_at <= NOW())
                OR (preferences.verification_state = 'pending_disable' AND preferences.disable_effective_at > NOW())`,
            [username]
        );
        if (remainingVerificationEmails.rows[0].count < 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                success: false,
                message: "Keep at least one verified email address enabled for account verification.",
                lastVerificationEmail: true
            });
        }
        const newPrimaryPreference = await client.query(
            `SELECT profile.email,
                    CASE WHEN preferences.username IS NULL OR preferences.verification_state = 'enabled'
                           OR (preferences.verification_state = 'pending_enable' AND preferences.enable_effective_at <= NOW())
                           OR (preferences.verification_state = 'pending_disable' AND preferences.disable_effective_at > NOW())
                         THEN TRUE ELSE FALSE END AS currently_usable,
                    CASE WHEN preferences.username IS NULL THEN 'enabled'
                         WHEN preferences.verification_state = 'pending_enable' AND preferences.enable_effective_at <= NOW() THEN 'enabled'
                         WHEN preferences.verification_state = 'pending_disable' AND preferences.disable_effective_at <= NOW() THEN 'inactive'
                         ELSE preferences.verification_state END AS resolved_state,
                    preferences.enable_effective_at, preferences.disable_effective_at,
                    COALESCE(preferences.receive_security_notifications, TRUE) AS receive_security_notifications
             FROM account_profiles profile
             LEFT JOIN account_email_preferences preferences
               ON preferences.username = profile.username AND LOWER(preferences.email) = LOWER(profile.email)
             WHERE profile.username = $1`, [username]
        );
        const primaryPref = newPrimaryPreference.rows[0];
        await client.query("COMMIT");
        return res.status(200).json({
            success: true,
            deletedEmail: email,
            primaryEmail: newPrimaryEmail,
            primaryEmailUseForAccountVerification: primaryPref?.resolved_state === 'enabled' || primaryPref?.resolved_state === 'pending_enable',
            primaryEmailVerificationState: primaryPref?.resolved_state || 'enabled',
            primaryEmailCurrentlyUsableForAccountVerification: primaryPref?.currently_usable === true,
            primaryEmailVerificationEffectiveAt: primaryPref?.enable_effective_at || null,
            primaryEmailVerificationDisableAt: primaryPref?.disable_effective_at || null,
            primaryEmailReceivesSecurityNotifications: primaryPref?.receive_security_notifications !== false
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Account email deletion failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to delete this email address right now." });
    } finally { if (client) client.release(); }
});

app.post("/api/account/emails", requireSession, requireRecentSecurityVerification, async (req, res) => {
    const email = normalizeRegistrationEmail(req.body?.email);
    if (!email) return res.status(400).json({ success: false, message: "Enter a valid email address." });

    const username = req.loginSession.username;
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        // This lock is also held by the verification and username-change flows.
        await acquireRegistrationLocks(client, [`account-email-user:${username.toLowerCase()}`]);
        // A rename may have completed after requireSession read this username.
        const currentSession = await client.query(
            `SELECT 1 FROM login_sessions
             WHERE token_hash = $1 AND username = $2 AND expires_at > NOW()`,
            [req.loginSession.token_hash, username]
        );
        if (currentSession.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        const existing = await client.query(
            `SELECT 1 FROM account_profiles WHERE username = $1 AND LOWER(email) = LOWER($2)
             UNION ALL
             SELECT 1 FROM account_email_addresses WHERE username = $1 AND LOWER(email) = LOWER($2)
             UNION ALL
             SELECT 1 FROM account_email_unverified_addresses WHERE username = $1 AND LOWER(email) = LOWER($2)
             LIMIT 1`,
            [username, email]
        );
        if (existing.rowCount > 0) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "This email address is already added to your account." });
        }

        const count = await client.query(
            `SELECT COUNT(*)::int AS count FROM account_email_unverified_addresses WHERE username = $1`,
            [username]
        );
        if (count.rows[0].count >= 50) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "You can add at most 50 unverified email addresses." });
        }

        const added = await client.query(
            `INSERT INTO account_email_unverified_addresses (username, email)
             VALUES ($1, $2)
             RETURNING id, email, to_char(created_at, 'YYYY.MM.DD') AS added_date`,
            [username, email]
        );
        await client.query("COMMIT");
        return res.status(201).json({
            success: true,
            emailAddress: {
                id: added.rows[0].id,
                email: added.rows[0].email,
                addedDate: added.rows[0].added_date,
                verified: false
            }
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        if (error.code === "23505") {
            return res.status(409).json({ success: false, message: "This email address is already added to your account." });
        }
        console.error("Account email add failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to add this email address right now." });
    } finally { if (client) client.release(); }
});

app.post("/api/account/emails/send-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const email = normalizeRegistrationEmail(req.body?.email);
    if (!email) return res.status(400).json({ success: false, message: "Enter a valid email address." });

    const apiKey = (process.env.RESEND_API_KEY || "").trim();
    const fromEmail = (process.env.RESEND_FROM_EMAIL || "").trim();
    if (!apiKey || !fromEmail) {
        return res.status(503).json({ success: false, message: "Email verification is not configured yet." });
    }

    const username = req.loginSession.username;
    let code;
    let codeHash;
    let emailHash;
    let ipHash;
    try {
        code = generateAlphaNumericCode();
        codeHash = hmacRegistrationValue(`account-email-verification:${username}:${email}:${code}`);
        emailHash = hmacRegistrationValue(`account-email-target:${email}`);
        ipHash = hmacRegistrationValue(`account-email-ip:${getClientIp(req)}`);
    } catch (_error) {
        return res.status(503).json({ success: false, message: "Email verification is temporarily unavailable." });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [
            `account-email-user:${username.toLowerCase()}`,
            `account-email-target:${emailHash}`,
            `account-email-ip:${ipHash}`,
            `registration-email:${email}`
        ]);

        // A username change can finish while this request waits for the user lock.
        // Do not create a pending OTP or rate-limit event for the stale username.
        const currentSession = await client.query(
            `SELECT 1 FROM login_sessions
             WHERE token_hash = $1 AND username = $2 AND expires_at > NOW()`,
            [req.loginSession.token_hash, username]
        );
        if (currentSession.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }

        const existing = await client.query(
            `SELECT 1 FROM account_profiles WHERE LOWER(email) = LOWER($1)
             UNION ALL
             SELECT 1 FROM account_email_addresses WHERE LOWER(email) = LOWER($1)
             UNION ALL
             SELECT 1 FROM login_users WHERE LOWER(username) = LOWER($1)
             LIMIT 1`,
            [email]
        );
        if (existing.rowCount > 0) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "This email address is already linked to an account." });
        }

        const limits = await client.query(
            `SELECT
               COUNT(*) FILTER (WHERE username = $1 AND created_at > NOW() - INTERVAL '1 hour') AS account_hour,
               MAX(created_at) FILTER (WHERE username = $1) AS account_last,
               COUNT(*) FILTER (WHERE email_hash = $2 AND created_at > NOW() - INTERVAL '1 hour') AS email_hour,
               MAX(created_at) FILTER (WHERE email_hash = $2) AS email_last,
               COUNT(*) FILTER (WHERE ip_hash = $3 AND created_at > NOW() - INTERVAL '1 hour') AS ip_hour
             FROM account_email_send_events`,
            [username, emailHash, ipHash]
        );
        const limit = limits.rows[0];
        const coolingDown = [limit.account_last, limit.email_last].some(value => value && Date.now() - new Date(value).getTime() < 60_000);
        if (coolingDown || Number(limit.account_hour) >= 5 || Number(limit.email_hour) >= 5 || Number(limit.ip_hour) >= 20) {
            await client.query("ROLLBACK");
            return res.status(429).json({ success: false, message: "Please wait before requesting another verification code.", retryAfterSeconds: 60 });
        }

        await client.query("DELETE FROM account_email_send_events WHERE created_at < NOW() - INTERVAL '2 days'");
        await client.query(
            `INSERT INTO account_email_send_events (username, email_hash, ip_hash)
             VALUES ($1, $2, $3)`,
            [username, emailHash, ipHash]
        );
        await client.query(
            `INSERT INTO account_email_pending_otps (username, email, session_token_hash, code_hash, attempts, created_at, expires_at)
             VALUES ($1, $2, $3, $4, 0, NOW(), NOW() + ($5::double precision * INTERVAL '1 millisecond'))
             ON CONFLICT (username) DO UPDATE SET
                email = EXCLUDED.email,
                session_token_hash = EXCLUDED.session_token_hash,
                code_hash = EXCLUDED.code_hash,
                attempts = 0,
                created_at = NOW(),
                expires_at = EXCLUDED.expires_at`,
            [username, email, req.loginSession.token_hash, codeHash, REGISTRATION_CODE_TTL_MS]
        );
        await client.query("COMMIT");
        client.release();
        client = null;

        const { Resend } = await import("resend");
        const resend = new Resend(apiKey);
        const result = await resend.emails.send({
            from: fromEmail,
            to: [email],
            subject: "Add an email address to your SpecialGo account",
            text: `Your SpecialGo email verification code is ${code}. It expires in 10 minutes. Do not share this code with anyone.`,
            html: `<p>Your SpecialGo email verification code is:</p><p style="font-size:24px;font-weight:700;letter-spacing:4px">${code}</p><p>This code expires in 10 minutes. Do not share it with anyone.</p>`
        });
        if (result?.error) {
            await pool.query(
                `UPDATE account_email_pending_otps
                 SET expires_at = NOW()
                 WHERE username = $1 AND email = $2 AND code_hash = $3`,
                [username, email, codeHash]
            );
            console.error("Account email verification was rejected by Resend:", result.error.message || "Unknown error");
            return res.status(503).json({ success: false, message: "Unable to send the verification email right now." });
        }
        return res.status(200).json({ success: true, expiresInSeconds: REGISTRATION_CODE_TTL_MS / 1000, retryAfterSeconds: 60 });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        if (codeHash) {
            await pool.query(
                `UPDATE account_email_pending_otps
                 SET expires_at = NOW()
                 WHERE username = $1 AND email = $2 AND code_hash = $3`,
                [username, email, codeHash]
            ).catch(() => {});
        }
        if (error.code === "23505") return res.status(409).json({ success: false, message: "This email address is already linked to an account." });
        console.error("Account email verification request failed:", error.message);
        return res.status(503).json({ success: false, message: "Email verification is temporarily unavailable." });
    } finally { if (client) client.release(); }
});

app.post("/api/account/emails/verify-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const email = normalizeRegistrationEmail(req.body?.email);
    const code = normalizeAlphaNumericCode(req.body?.code);
    if (!email || !code) {
        return res.status(400).json({ success: false, message: "Enter a valid email address and 5-character verification code." });
    }

    const username = req.loginSession.username;
    let expectedCodeHash;
    let targetHash;
    try {
        expectedCodeHash = hmacRegistrationValue(`account-email-verification:${username}:${email}:${code}`);
        targetHash = hmacRegistrationValue(`account-email-target:${email}`);
    } catch (_error) {
        return res.status(503).json({ success: false, message: "Email verification is temporarily unavailable." });
    }
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [
            `account-email-user:${username.toLowerCase()}`,
            `account-email-target:${targetHash}`,
            `registration-email:${email}`
        ]);
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        const pending = await client.query(
            `SELECT email, code_hash, attempts
             FROM account_email_pending_otps
             WHERE username = $1 AND email = $2 AND session_token_hash = $3
               AND expires_at > NOW() AND attempts < $4
             LIMIT 1 FOR UPDATE`,
            [username, email, req.loginSession.token_hash, REGISTRATION_CODE_ATTEMPT_LIMIT]
        );
        if (pending.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(400).json({ success: false, message: "The verification code is invalid or expired. Request a new code." });
        }

        if (!safeHexEqual(pending.rows[0].code_hash, expectedCodeHash)) {
            await client.query("UPDATE account_email_pending_otps SET attempts = attempts + 1 WHERE username = $1", [username]);
            await client.query("COMMIT");
            return res.status(400).json({ success: false, message: "The verification code is invalid or expired." });
        }

        const existing = await client.query(
            `SELECT 1 FROM account_profiles WHERE LOWER(email) = LOWER($1)
             UNION ALL
             SELECT 1 FROM account_email_addresses WHERE LOWER(email) = LOWER($1)
             UNION ALL
             SELECT 1 FROM login_users WHERE LOWER(username) = LOWER($1)
             LIMIT 1`,
            [email]
        );
        if (existing.rowCount > 0) {
            await client.query("DELETE FROM account_email_pending_otps WHERE username = $1", [username]);
            await client.query("COMMIT");
            return res.status(409).json({ success: false, message: "This email address is already linked to an account." });
        }

        const added = await client.query(
            `WITH unverified AS (
                 DELETE FROM account_email_unverified_addresses
                 WHERE username = $1 AND LOWER(email) = LOWER($2)
                 RETURNING id, created_at
             )
             INSERT INTO account_email_addresses (email_id, username, email, created_at)
             SELECT COALESCE((SELECT id FROM unverified), gen_random_uuid()), $1, $2,
                    COALESCE((SELECT created_at FROM unverified), NOW())
             RETURNING email_id, email, to_char(created_at, 'YYYY.MM.DD') AS added_date`,
            [username, email]
        );
        await client.query(
            `INSERT INTO account_email_preferences
               (username, email, use_for_account_verification, verification_state, receive_security_notifications)
             VALUES ($1, $2, FALSE, 'inactive', FALSE)
             ON CONFLICT (username, email) DO NOTHING`,
            [username, added.rows[0].email.toLowerCase()]
        );
        await client.query("DELETE FROM account_email_pending_otps WHERE username = $1", [username]);
        await client.query("COMMIT");
        return res.status(201).json({
            success: true,
            emailAddress: {
                id: added.rows[0].email_id,
                email: added.rows[0].email,
                addedDate: added.rows[0].added_date,
                verified: true,
                useForAccountVerification: false,
                verificationState: 'inactive',
                currentlyUsableForAccountVerification: false,
                receiveSecurityNotifications: false
            }
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        if (error.code === "23505") return res.status(409).json({ success: false, message: "This email address is already linked to an account." });
        console.error("Account email verification check failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to verify this email address right now." });
    } finally { if (client) client.release(); }
});

app.get("/api/account/sessions", requireSession, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT session_id, device_name, created_at, expires_at, user_agent, token_hash = $2 AS is_current
             FROM login_sessions
             WHERE username = $1 AND expires_at > NOW()
             ORDER BY (token_hash = $2) DESC, created_at DESC
             LIMIT 50`,
            [req.loginSession.username, req.loginSession.token_hash]
        );
        return res.status(200).json({
            success: true,
            sessions: result.rows.map(session => ({
                id: session.session_id,
                deviceName: session.device_name,
                createdAt: session.created_at,
                expiresAt: session.expires_at,
                userAgent: session.user_agent || (session.is_current ? getSessionUserAgent(req) : null),
                isCurrent: session.is_current === true
            }))
        });
    } catch (error) {
        console.error("Signed-in devices request failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to load signed-in devices right now." });
    }
});

app.get("/api/account/password/status", requireSession, async (req, res) => {
    try {
        const result = await pool.query(
            "SELECT password_changed_at FROM login_users WHERE username = $1 LIMIT 1",
            [req.loginSession.username]
        );
        if (result.rowCount !== 1) return res.status(404).json({ success: false });
        return res.status(200).json({ success: true, lastChanged: result.rows[0].password_changed_at });
    } catch (error) {
        console.error("Password status request failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to load password status right now." });
    }
});

app.post("/api/account/password/change", requireSession, requireRecentSecurityVerification, async (req, res) => {
    const newPassword = req.body?.newPassword;
    const logoutOtherDevices = req.body?.logoutOtherDevices;
    if (typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 1024) {
        return res.status(400).json({ success: false, message: "Use a password with at least 8 characters." });
    }
    if (typeof logoutOtherDevices !== "boolean") {
        return res.status(400).json({ success: false, message: "Choose whether to sign out of other devices." });
    }

    const salt = crypto.randomBytes(32).toString("hex");
    let client;
    try {
        const passwordHash = (await scryptAsync(newPassword, salt, PASSWORD_KEY_LENGTH)).toString("hex");
        client = await pool.connect();
        await client.query("BEGIN");
        const updated = await client.query(
            `UPDATE login_users
             SET password_salt = $2, password_hash = $3, password_changed_at = NOW()
             WHERE username = $1
             RETURNING password_changed_at`,
            [req.loginSession.username, salt, passwordHash]
        );
        if (updated.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "Account not found." });
        }
        let signedOutCount = 0;
        if (logoutOtherDevices) {
            const revoked = await client.query(
                "DELETE FROM login_sessions WHERE username = $1 AND token_hash <> $2",
                [req.loginSession.username, req.loginSession.token_hash]
            );
            signedOutCount = revoked.rowCount;
        }
        await client.query("COMMIT");
        return res.status(200).json({
            success: true,
            lastChanged: updated.rows[0].password_changed_at,
            signedOutCount
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Password change failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to change your password right now." });
    } finally {
        if (client) client.release();
    }
});

app.post("/api/account/verify-password", requireSession, async (req, res) => {
    res.set("Cache-Control", "no-store");

    const password = req.body?.password;
    if (typeof password !== "string" || password.length === 0 || password.length > 1024) {
        return res.status(400).json({ success: false, message: "Enter a valid password." });
    }

    const username = req.loginSession.username;
    const now = Date.now();
    for (const [key, attempt] of passwordVerifyAttempts) {
        if (now - attempt.windowStartedAt >= PASSWORD_VERIFY_WINDOW_MS) {
            passwordVerifyAttempts.delete(key);
        }
    }
    let attempt = passwordVerifyAttempts.get(username);
    if (attempt && now - attempt.windowStartedAt >= PASSWORD_VERIFY_WINDOW_MS) {
        passwordVerifyAttempts.delete(username);
        attempt = undefined;
    }
    if (attempt && attempt.failures >= PASSWORD_VERIFY_MAX_FAILURES) {
        const retryAfter = Math.max(1, Math.ceil((attempt.windowStartedAt + PASSWORD_VERIFY_WINDOW_MS - now) / 1000));
        res.set("Retry-After", String(retryAfter));
        return res.status(429).json({ success: false, message: "Too many attempts. Try again later." });
    }

    try {
        const result = await pool.query(
            "SELECT password_salt, password_hash FROM login_users WHERE username = $1 LIMIT 1",
            [username]
        );
        if (result.rowCount !== 1) {
            return res.status(403).json({ success: false, message: "Password verification failed." });
        }

        const { password_salt: salt, password_hash: savedHash } = result.rows[0];
        const candidateHash = await scryptAsync(password, salt, PASSWORD_KEY_LENGTH);
        const expectedHash = Buffer.from(savedHash, "hex");
        if (candidateHash.length !== expectedHash.length || !crypto.timingSafeEqual(candidateHash, expectedHash)) {
            const updatedAttempt = passwordVerifyAttempts.get(username);
            if (updatedAttempt && now - updatedAttempt.windowStartedAt < PASSWORD_VERIFY_WINDOW_MS) {
                updatedAttempt.failures += 1;
            } else {
                passwordVerifyAttempts.set(username, { failures: 1, windowStartedAt: now });
            }
            return res.status(403).json({ success: false, message: "Password verification failed." });
        }

        passwordVerifyAttempts.delete(username);
        const verificationTicket = passwordVerificationTickets.issue(req.loginSession.token_hash);
        return res.status(200).json({ success: true, verificationTicket });
    } catch (error) {
        console.error("Account password verification failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to verify your password right now." });
    }
});

app.post("/api/account/consume-password-verification", requireSession, (req, res) => {
    res.set("Cache-Control", "no-store");
    const ticket = req.body?.ticket;
    if (!passwordVerificationTickets.consume(ticket, req.loginSession.token_hash)) {
        return res.status(403).json({ success: false, message: "Password verification has expired. Please try again." });
    }
    recentSecurityVerifications.mark(req.loginSession.token_hash);
    return res.status(200).json({ success: true });
});

app.get("/api/account/passkeys/count", requireSession, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const result = await pool.query(
            `SELECT COUNT(*)::int AS count
             FROM account_passkeys
             WHERE username = $1`,
            [req.loginSession.username]
        );
        return res.status(200).json({ success: true, count: result.rows[0]?.count ?? 0 });
    } catch (error) {
        console.error("Passkey count request failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to load passkey count right now." });
    }
});

app.get("/api/account/authenticator", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const result = await pool.query(
            `SELECT enabled_at FROM account_totp WHERE username = $1`,
            [req.loginSession.username]
        );
        const enabledAt = result.rows[0]?.enabled_at || null;
        return res.status(200).json({ success: true, enabled: Boolean(enabledAt), enabledAt });
    } catch (error) {
        console.error("Authenticator status request failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to load authenticator status right now." });
    }
});

app.get("/api/account/authenticator/status", requireSession, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const result = await pool.query(
            `SELECT enabled_at FROM account_totp WHERE username = $1`,
            [req.loginSession.username]
        );
        const enabledAt = result.rows[0]?.enabled_at || null;
        return res.status(200).json({ success: true, enabled: Boolean(enabledAt), enabledAt });
    } catch (error) {
        console.error("Authenticator overview status request failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to load authenticator status right now." });
    }
});

async function getRecoveryCodeStatus(queryable, username) {
    const result = await queryable.query(
        `SELECT recovery_set.enabled_at, recovery_set.disabled_at,
                COUNT(code.id)::int AS total_count,
                COUNT(code.id) FILTER (WHERE code.used_at IS NOT NULL)::int AS used_count,
                COUNT(code.id) FILTER (WHERE code.used_at IS NULL)::int AS available_count
         FROM account_recovery_code_sets recovery_set
         LEFT JOIN account_recovery_codes code ON code.username = recovery_set.username
         WHERE recovery_set.username = $1
         GROUP BY recovery_set.enabled_at, recovery_set.disabled_at`,
        [username]
    );
    const row = result.rows[0];
    const enabled = Boolean(row?.enabled_at && !row.disabled_at);
    return {
        enabled,
        enabledAt: enabled ? row.enabled_at : null,
        totalCount: Number(row?.total_count || 0),
        usedCount: Number(row?.used_count || 0),
        availableCount: Number(row?.available_count || 0)
    };
}

async function getRecoveryCodeVerificationTargets(queryable, username) {
    const [emails, phone] = await Promise.all([
        queryable.query(
            `SELECT DISTINCT eligible.email
             FROM (
               SELECT profile.email,
                      (preference.username IS NULL OR preference.verification_state = 'enabled'
                       OR (preference.verification_state = 'pending_enable' AND preference.enable_effective_at <= NOW())
                       OR (preference.verification_state = 'pending_disable' AND preference.disable_effective_at > NOW())) AS usable
               FROM account_profiles profile
               LEFT JOIN account_email_preferences preference
                 ON preference.username = profile.username AND LOWER(preference.email) = LOWER(profile.email)
               WHERE profile.username = $1
               UNION ALL
               SELECT address.email,
                      (preference.verification_state = 'enabled'
                       OR (preference.verification_state = 'pending_enable' AND preference.enable_effective_at <= NOW())
                       OR (preference.verification_state = 'pending_disable' AND preference.disable_effective_at > NOW())) AS usable
               FROM account_email_addresses address
               LEFT JOIN account_email_preferences preference
                 ON preference.username = address.username AND LOWER(preference.email) = LOWER(address.email)
               WHERE address.username = $1
             ) eligible
             WHERE eligible.usable = TRUE
             ORDER BY eligible.email`,
            [username]
        ),
        queryable.query(
            `SELECT phone_number FROM account_phone_numbers
             WHERE username = $1 AND verified_at IS NOT NULL LIMIT 1`,
            [username]
        )
    ]);
    return {
        emails: emails.rows.map(row => row.email),
        phone: normalizeE164Phone(phone.rows[0]?.phone_number) || null
    };
}

async function getTwoStepAvailableMethods(queryable, username) {
    const [totp, recovery, passkeys, targets] = await Promise.all([
        queryable.query("SELECT 1 FROM account_totp WHERE username=$1 AND enabled_at IS NOT NULL LIMIT 1", [username]),
        queryable.query(`SELECT 1 FROM account_recovery_code_sets codes WHERE codes.username=$1 AND codes.enabled_at IS NOT NULL AND codes.disabled_at IS NULL AND EXISTS (SELECT 1 FROM account_recovery_codes item WHERE item.username=codes.username AND item.used_at IS NULL) LIMIT 1`, [username]),
        queryable.query("SELECT 1 FROM account_passkeys WHERE username=$1 LIMIT 1", [username]),
        getRecoveryCodeVerificationTargets(queryable, username)
    ]);
    const methods = [];
    if (totp.rowCount) methods.push("Authenticator");
    if (recovery.rowCount) methods.push("Recovery code");
    if (targets.emails.length) methods.push("Email");
    if (targets.phone) methods.push("Phone");
    if (passkeys.rowCount) methods.push("Passkey");
    return { methods, targets };
}

async function isLastAvailableTwoStepFactor(queryable, username, method) {
    await acquireRegistrationLocks(queryable, [`two-step-factors:${username.toLowerCase()}`]);
    const state = await queryable.query("SELECT 1 FROM account_two_step_settings WHERE username=$1 AND enabled_at IS NOT NULL", [username]);
    if (!state.rowCount) return false;
    const factors = await getTwoStepAvailableMethods(queryable, username);
    if (!factors.methods.includes(method)) return false;
    if (method === "Passkey") {
        const remaining = await queryable.query("SELECT COUNT(*)::int AS count FROM account_passkeys WHERE username=$1", [username]);
        return Number(remaining.rows[0].count) <= 1;
    }
    if (method === "Email" && factors.targets.emails.length > 1) return false;
    return factors.methods.length <= 1;
}

app.get("/api/account/two-step/summary", requireSession, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const state = await pool.query("SELECT enabled_at FROM account_two_step_settings WHERE username=$1", [req.loginSession.username]);
        return res.json({ success: true, enabled: Boolean(state.rows[0]?.enabled_at) });
    } catch (error) {
        console.error("Two-step summary request failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to load two-step verification status right now." });
    }
});

app.get("/api/account/two-step/status", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const [state, factors] = await Promise.all([
            pool.query("SELECT enabled_at FROM account_two_step_settings WHERE username=$1", [req.loginSession.username]),
            getTwoStepAvailableMethods(pool, req.loginSession.username)
        ]);
        const enabledAt = state.rows[0]?.enabled_at || null;
        const verificationMethods = [
            ...(factors.targets.emails.length ? ["Email"] : []),
            ...(factors.targets.phone ? ["Phone"] : [])
        ];
        return res.json({ success: true, enabled: Boolean(enabledAt), enabledAt, availableMethods: factors.methods, verificationMethods });
    } catch (error) {
        console.error("Two-step status request failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to load two-step verification status right now." });
    }
});

app.post("/api/account/two-step/send-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const username = req.loginSession.username;
    const action = req.body?.action === "enable" ? "two_step_enable" : req.body?.action === "disable" ? "two_step_disable" : "";
    const method = String(req.body?.method || "").toLowerCase();
    if (!action || !["email", "phone"].includes(method)) return res.status(400).json({ success: false, message: "Choose a valid verification method." });
    const apiKey = method === "email" ? (process.env.RESEND_API_KEY || "").trim() : "";
    const fromEmail = method === "email" ? (process.env.RESEND_FROM_EMAIL || "").trim() : "";
    const textbeltKey = method === "phone" ? process.env.TEXTBELT_API_KEY : "";
    if ((method === "email" && (!apiKey || !fromEmail)) || (method === "phone" && !textbeltKey)) return res.status(503).json({ success: false, message: "This verification method is temporarily unavailable." });
    let code, destination, codeHash;
    try {
        code = generateAlphaNumericCode();
        const ipHash = hmacRegistrationValue(`recovery-action-ip:${getClientIp(req)}`);
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            await acquireRegistrationLocks(client, [`account-email-user:${username.toLowerCase()}`, `phone-account:${username.toLowerCase()}`, `recovery-action:${username.toLowerCase()}`]);
            if (!await isAccountSessionCurrent(client, req.loginSession)) { await client.query("ROLLBACK"); return res.status(409).json({ success: false, message: "Your account or session changed." }); }
            const targets = await getRecoveryCodeVerificationTargets(client, username);
            destination = method === "email" ? targets.emails[0] : targets.phone;
            if (!destination) { await client.query("ROLLBACK"); return res.status(409).json({ success: false, message: "No currently available email or verified phone matches this method." }); }
            const targetHash = hmacRegistrationValue(`recovery-action-target:${method}:${destination.toLowerCase()}`);
            codeHash = hmacRegistrationValue(`recovery-action-otp:${username.toLowerCase()}:${req.loginSession.token_hash}:${action}:${method}:${destination.toLowerCase()}:${code}`);
            const limits = await client.query(`SELECT COUNT(*) FILTER (WHERE username=$1 AND created_at>NOW()-INTERVAL '1 hour') AS acct, MAX(created_at) FILTER (WHERE username=$1) AS acct_last, COUNT(*) FILTER (WHERE target_hash=$2 AND created_at>NOW()-INTERVAL '1 hour') AS target, MAX(created_at) FILTER (WHERE target_hash=$2) AS target_last, COUNT(*) FILTER (WHERE ip_hash=$3 AND created_at>NOW()-INTERVAL '1 hour') AS ip FROM account_recovery_action_send_events`, [username,targetHash,ipHash]);
            const limit=limits.rows[0];
            if ([limit.acct_last,limit.target_last].some(t=>t&&Date.now()-new Date(t).getTime()<60000)||Number(limit.acct)>=5||Number(limit.target)>=5||Number(limit.ip)>=20) { await client.query("ROLLBACK"); return res.status(429).json({ success:false,message:"Please wait before requesting another verification code." }); }
            await client.query("INSERT INTO account_recovery_action_send_events(username,target_hash,ip_hash) VALUES($1,$2,$3)",[username,targetHash,ipHash]);
            await client.query(`INSERT INTO account_recovery_action_otps(username,session_token_hash,action,method,destination,code_hash,attempts,created_at,expires_at,consumed_at) VALUES($1,$2,$3,$4,$5,$6,0,NOW(),NOW()+INTERVAL '5 minutes',NULL) ON CONFLICT(username) DO UPDATE SET session_token_hash=EXCLUDED.session_token_hash,action=EXCLUDED.action,method=EXCLUDED.method,destination=EXCLUDED.destination,code_hash=EXCLUDED.code_hash,attempts=0,created_at=NOW(),expires_at=EXCLUDED.expires_at,consumed_at=NULL`,[username,req.loginSession.token_hash,action,method,destination,codeHash]);
            await client.query("COMMIT");
        } catch(error) { await client.query("ROLLBACK").catch(()=>{}); throw error; } finally { client.release(); }
        if(method==="email") { const {Resend}=await import("resend"); const sent=await new Resend(apiKey).emails.send({from:fromEmail,to:[destination],subject:"Your SpecialGo security verification code",text:`Your SpecialGo verification code is ${code}. It expires in 5 minutes. Do not share it.`,html:`<p>Your SpecialGo verification code is:</p><p style="font-size:24px;font-weight:700;letter-spacing:4px">${code}</p><p>This code expires in 5 minutes. Do not share it.</p>`}); if(sent?.error) throw new Error("Email delivery failed"); }
        else { const controller=new AbortController(); const timeout=setTimeout(()=>controller.abort(),10000); try { const response=await fetch("https://textbelt.com/text",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({phone:destination,message:`SpecialGo verification code: ${code}. Expires in 5 minutes.`,key:textbeltKey}),signal:controller.signal}); const result=await response.json(); if(!response.ok||result?.success!==true) throw new Error("SMS delivery failed"); } finally { clearTimeout(timeout); } }
        return res.json({success:true,method:method==="email"?"Email":"Phone",expiresInSeconds:300});
    } catch(error) { if(codeHash) await pool.query("UPDATE account_recovery_action_otps SET expires_at=NOW() WHERE username=$1 AND code_hash=$2",[username,codeHash]).catch(()=>{}); console.error("Two-step code delivery failed:",method,error.name); return res.status(503).json({success:false,message:"Unable to send the verification code right now."}); }
});

app.post("/api/account/two-step/confirm", requireSession, requireRecentSecurityVerification, async (req,res)=>{
    res.set("Cache-Control","no-store"); const username=req.loginSession.username;
    const action=req.body?.action==="enable"?"two_step_enable":req.body?.action==="disable"?"two_step_disable":"";
    const method=String(req.body?.method||"").toLowerCase(); const code=normalizeAlphaNumericCode(req.body?.code);
    if(!action||!["email","phone"].includes(method)||!code)return res.status(400).json({success:false,message:"Enter the verification code."});
    const client=await pool.connect();
    try {
        await client.query("BEGIN"); await acquireRegistrationLocks(client,[`account-authenticator:${username.toLowerCase()}`,`recovery-action:${username.toLowerCase()}`,`two-step-factors:${username.toLowerCase()}`]);
        const pending=await client.query("SELECT * FROM account_recovery_action_otps WHERE username=$1 AND session_token_hash=$2 AND action=$3 AND method=$4 AND expires_at>NOW() AND consumed_at IS NULL AND attempts<5 FOR UPDATE",[username,req.loginSession.token_hash,action,method]);
        if(!pending.rowCount){await client.query("ROLLBACK");return res.status(400).json({success:false,message:"The verification code is invalid or expired."});}
        const challenge=pending.rows[0]; const expected=hmacRegistrationValue(`recovery-action-otp:${username.toLowerCase()}:${req.loginSession.token_hash}:${action}:${method}:${challenge.destination.toLowerCase()}:${code}`);
        if(!safeHexEqual(expected,challenge.code_hash)){await client.query("UPDATE account_recovery_action_otps SET attempts=attempts+1 WHERE username=$1",[username]);await client.query("COMMIT");return res.status(401).json({success:false,message:"The verification code is incorrect."});}
        const targets=await getRecoveryCodeVerificationTargets(client,username);
        if(method==="email"&&!targets.emails.some(e=>e.toLowerCase()===challenge.destination.toLowerCase())){await client.query("ROLLBACK");return res.status(409).json({success:false,message:"This email is no longer available for account verification."});}
        if(method==="phone"&&targets.phone!==challenge.destination){await client.query("ROLLBACK");return res.status(409).json({success:false,message:"This phone is no longer available for account verification."});}
        if(action==="two_step_enable") { const factors=await getTwoStepAvailableMethods(client,username); if(!factors.methods.length){await client.query("ROLLBACK");return res.status(409).json({success:false,message:"Add at least one available verification method before enabling two-step verification."});} await client.query("INSERT INTO account_two_step_settings(username,enabled_at,updated_at) VALUES($1,NOW(),NOW()) ON CONFLICT(username) DO UPDATE SET enabled_at=NOW(),updated_at=NOW()",[username]); }
        else { const factors=await getTwoStepAvailableMethods(client,username); if(!factors.methods.length){await client.query("ROLLBACK");return res.status(409).json({success:false,message:"Keep at least one available verification method."});} await client.query("UPDATE account_two_step_settings SET enabled_at=NULL,updated_at=NOW() WHERE username=$1",[username]); }
        await client.query("UPDATE account_recovery_action_otps SET consumed_at=NOW() WHERE username=$1",[username]);
        const state=await client.query("SELECT enabled_at FROM account_two_step_settings WHERE username=$1",[username]); await client.query("COMMIT");
        return res.json({success:true,enabled:Boolean(state.rows[0]?.enabled_at),enabledAt:state.rows[0]?.enabled_at||null});
    } catch(error){await client.query("ROLLBACK").catch(()=>{});console.error("Two-step setting update failed:",error.name);return res.status(503).json({success:false,message:"Unable to update two-step verification right now."});} finally{client.release();}
});

app.get("/api/account/recovery-codes/verification-methods", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const targets = await getRecoveryCodeVerificationTargets(pool, req.loginSession.username);
        const methods = targets.emails.map(email => ({ method: "email", email, label: `Email · ${email}` }));
        if (targets.phone) methods.push({ method: "phone", label: `Phone · ${maskPhoneNumber(targets.phone)}` });
        return res.status(200).json({ success: true, methods });
    } catch (error) {
        console.error("Recovery action verification methods failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to load verification methods right now." });
    }
});

app.post("/api/account/recovery-codes/send-code", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const username = req.loginSession.username;
    const action = req.body?.action;
    const method = req.body?.method;
    const email = method === "email" ? normalizeRegistrationEmail(req.body?.email) : "";
    if (!new Set(["generate", "disable"]).has(action) || !new Set(["email", "phone"]).has(method)
        || (method === "email" && !email)) {
        return res.status(400).json({ success: false, message: "Choose a valid recovery code action and verification method." });
    }
    const apiKey = method === "phone" ? process.env.TEXTBELT_API_KEY : "";
    const resendApiKey = method === "email" ? (process.env.RESEND_API_KEY || "").trim() : "";
    const fromEmail = method === "email" ? (process.env.RESEND_FROM_EMAIL || "").trim() : "";
    if ((method === "phone" && !apiKey) || (method === "email" && (!resendApiKey || !fromEmail))) {
        return res.status(503).json({ success: false, message: method === "phone"
            ? "Phone verification is temporarily unavailable."
            : "Email verification is not configured yet." });
    }

    let code;
    let codeHash;
    let destination;
    let targetHash;
    let ipHash;
    try {
        code = generateAlphaNumericCode();
        ipHash = hmacRegistrationValue(`recovery-action-ip:${getClientIp(req)}`);
    } catch (_error) {
        return res.status(503).json({ success: false, message: "Recovery code verification is temporarily unavailable." });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [
            `account-authenticator:${username.toLowerCase()}`,
            `account-email-user:${username.toLowerCase()}`,
            `phone-account:${username.toLowerCase()}`,
            `recovery-action:${username.toLowerCase()}`
        ]);
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        const targets = await getRecoveryCodeVerificationTargets(client, username);
        destination = method === "email"
            ? (targets.emails.find(candidate => candidate.toLowerCase() === email) || null)
            : targets.phone;
        if (!destination) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "This verification method is no longer available for your account." });
        }
        targetHash = hmacRegistrationValue(`recovery-action-target:${method}:${destination.toLowerCase()}`);
        codeHash = hmacRegistrationValue(`recovery-action-otp:${username.toLowerCase()}:${req.loginSession.token_hash}:${action}:${method}:${destination.toLowerCase()}:${code}`);
        const limits = await client.query(
            `SELECT COUNT(*) FILTER (WHERE username = $1 AND created_at > NOW() - INTERVAL '1 hour') AS account_hour,
                    MAX(created_at) FILTER (WHERE username = $1) AS account_last,
                    COUNT(*) FILTER (WHERE target_hash = $2 AND created_at > NOW() - INTERVAL '1 hour') AS target_hour,
                    MAX(created_at) FILTER (WHERE target_hash = $2) AS target_last,
                    COUNT(*) FILTER (WHERE ip_hash = $3 AND created_at > NOW() - INTERVAL '1 hour') AS ip_hour
             FROM account_recovery_action_send_events`,
            [username, targetHash, ipHash]
        );
        const limit = limits.rows[0];
        const coolingDown = [limit.account_last, limit.target_last].some(value => value && Date.now() - new Date(value).getTime() < 60_000);
        if (coolingDown || Number(limit.account_hour) >= 5 || Number(limit.target_hour) >= 5 || Number(limit.ip_hour) >= 20) {
            await client.query("ROLLBACK");
            return res.status(429).json({ success: false, message: "Please wait before requesting another verification code.", retryAfterSeconds: 60 });
        }
        await client.query("DELETE FROM account_recovery_action_send_events WHERE created_at < NOW() - INTERVAL '2 days'");
        await client.query(
            "INSERT INTO account_recovery_action_send_events (username, target_hash, ip_hash) VALUES ($1, $2, $3)",
            [username, targetHash, ipHash]
        );
        await client.query(
            `INSERT INTO account_recovery_action_otps
               (username, session_token_hash, action, method, destination, code_hash, attempts, created_at, expires_at, consumed_at)
             VALUES ($1, $2, $3, $4, $5, $6, 0, NOW(), NOW() + INTERVAL '5 minutes', NULL)
             ON CONFLICT (username) DO UPDATE SET session_token_hash = EXCLUDED.session_token_hash,
               action = EXCLUDED.action, method = EXCLUDED.method, destination = EXCLUDED.destination,
               code_hash = EXCLUDED.code_hash, attempts = 0, created_at = NOW(),
               expires_at = EXCLUDED.expires_at, consumed_at = NULL`,
            [username, req.loginSession.token_hash, action, method, destination, codeHash]
        );
        await client.query("COMMIT");
        client.release();
        client = null;

        if (method === "email") {
            const { Resend } = await import("resend");
            const resend = new Resend(resendApiKey);
            const sent = await resend.emails.send({
                from: fromEmail,
                to: [destination],
                subject: "Your SpecialGo recovery code security code",
                text: `Your SpecialGo verification code is ${code}. It expires in 5 minutes. Do not share this code with anyone.`,
                html: `<p>Your SpecialGo verification code is:</p><p style="font-size:24px;font-weight:700;letter-spacing:4px">${code}</p><p>This code expires in 5 minutes. Do not share it with anyone.</p>`
            });
            if (sent?.error) throw new Error("Email provider rejected request");
        } else {
            const message = `SpecialGo verification code: ${code}. It expires in 5 minutes. Do not share it.`;
            const body = new URLSearchParams({ phone: destination, message, key: apiKey });
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 10_000);
            try {
                const response = await fetch("https://textbelt.com/text", {
                    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body, signal: controller.signal
                });
                const result = await response.json();
                if (!response.ok || result?.success !== true) throw new Error("Text provider rejected request");
            } finally { clearTimeout(timeout); }
        }
        return res.status(200).json({
            success: true, action, method,
            destination: method === "email" ? destination : maskPhoneNumber(destination),
            expiresInSeconds: 300, retryAfterSeconds: 60
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        if (codeHash) {
            await pool.query(
                "UPDATE account_recovery_action_otps SET expires_at = NOW() WHERE username = $1 AND code_hash = $2",
                [username, codeHash]
            ).catch(() => {});
        }
        console.error("Recovery action verification code delivery failed:", method, error.name);
        return res.status(503).json({ success: false, message: method === "phone"
            ? "Unable to send the verification code right now."
            : "Unable to send the verification email right now." });
    } finally {
        if (client) client.release();
    }
});

app.get("/api/account/recovery-codes/status", requireSession, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const status = await getRecoveryCodeStatus(pool, req.loginSession.username);
        return res.status(200).json({ success: true, ...status });
    } catch (error) {
        console.error("Recovery code overview request failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to load recovery code status right now." });
    }
});

app.get("/api/account/recovery-codes", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const username = req.loginSession.username;
        const status = await getRecoveryCodeStatus(pool, username);
        let codes = [];
        let usedCodes = [];
        if (status.enabled) {
            const result = await pool.query(
                `SELECT code_ciphertext, code_iv, code_tag, used_at
                 FROM account_recovery_codes
                 WHERE username = $1 AND code_ciphertext IS NOT NULL
                 ORDER BY created_at, id`,
                [username]
            );
            codes = result.rows.map(decryptRecoveryCode);
            usedCodes = result.rows.map(row => row.used_at !== null);
        }
        return res.status(200).json({ success: true, ...status, codes, usedCodes });
    } catch (error) {
        console.error("Recovery code status request failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to load recovery codes right now." });
    }
});

async function consumeRecoveryActionOtp(client, req, expectedAction) {
    const username = req.loginSession.username;
    const method = req.body?.method;
    const code = normalizeAlphaNumericCode(req.body?.code);
    const email = method === "email" ? normalizeRegistrationEmail(req.body?.email) : "";
    if (!new Set(["email", "phone"]).has(method) || !code || (method === "email" && !email)) {
        return { status: 400, message: "Enter the 5-character verification code." };
    }
    const pending = await client.query(
        `SELECT session_token_hash, action, method, destination, code_hash, attempts, expires_at, consumed_at
         FROM account_recovery_action_otps WHERE username = $1 FOR UPDATE`,
        [username]
    );
    if (pending.rowCount !== 1) return { status: 400, message: "Request a new verification code to continue." };
    const challenge = pending.rows[0];
    if (challenge.consumed_at || new Date(challenge.expires_at).getTime() <= Date.now()
        || Number(challenge.attempts) >= 5 || challenge.session_token_hash !== req.loginSession.token_hash
        || challenge.action !== expectedAction || challenge.method !== method
        || (method === "email" && challenge.destination.toLowerCase() !== email)) {
        return { status: 400, message: "The verification code is invalid or expired. Request a new code." };
    }
    const targets = await getRecoveryCodeVerificationTargets(client, username);
    const targetStillAvailable = method === "email"
        ? targets.emails.some(candidate => candidate.toLowerCase() === challenge.destination.toLowerCase())
        : targets.phone === challenge.destination;
    if (!targetStillAvailable) {
        return { status: 409, message: "This verification method is no longer available for your account." };
    }
    const expectedHash = hmacRegistrationValue(
        `recovery-action-otp:${username.toLowerCase()}:${req.loginSession.token_hash}:${expectedAction}:${method}:${challenge.destination.toLowerCase()}:${code}`
    );
    if (!safeHexEqual(challenge.code_hash, expectedHash)) {
        const attempts = Number(challenge.attempts) + 1;
        await client.query(
            "UPDATE account_recovery_action_otps SET attempts = $2 WHERE username = $1",
            [username, attempts]
        );
        return attempts >= 5
            ? { status: 429, message: "Too many incorrect codes. Request a new verification code." }
            : { status: 400, message: "The verification code is incorrect. Please try again." };
    }
    const consumed = await client.query(
        `UPDATE account_recovery_action_otps SET consumed_at = clock_timestamp()
         WHERE username = $1 AND consumed_at IS NULL AND expires_at > clock_timestamp() AND attempts < 5`,
        [username]
    );
    if (consumed.rowCount !== 1) return { status: 400, message: "The verification code has expired. Request a new code." };
    return null;
}

app.post("/api/account/recovery-codes/generate", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const username = req.loginSession.username;
    const codes = new Set();
    while (codes.size < RECOVERY_CODE_COUNT) codes.add(generateRecoveryCode());
    let client;
    try {
        getRegistrationHmacSecret();
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [
            `account-authenticator:${username.toLowerCase()}`,
            `account-email-user:${username.toLowerCase()}`,
            `phone-account:${username.toLowerCase()}`,
            `recovery-action:${username.toLowerCase()}`
        ]);
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        const verificationFailure = await consumeRecoveryActionOtp(client, req, "generate");
        if (verificationFailure) {
            await client.query("COMMIT");
            return res.status(verificationFailure.status).json({ success: false, message: verificationFailure.message });
        }
        await client.query("DELETE FROM account_recovery_codes WHERE username = $1", [username]);
        const enabled = await client.query(
            `INSERT INTO account_recovery_code_sets (username, enabled_at, disabled_at, updated_at)
             VALUES ($1, clock_timestamp(), NULL, clock_timestamp())
             ON CONFLICT (username) DO UPDATE SET
                enabled_at = clock_timestamp(), disabled_at = NULL, updated_at = clock_timestamp()
             RETURNING enabled_at`,
            [username]
        );
        for (const code of codes) {
            const encrypted = encryptRecoveryCode(code);
            await client.query(
                `INSERT INTO account_recovery_codes
                    (username, code_hash, code_ciphertext, code_iv, code_tag)
                 VALUES ($1, $2, $3, $4, $5)`,
                [username, hashRecoveryCode(username, normalizeRecoveryCode(code)),
                    encrypted.ciphertext, encrypted.iv, encrypted.tag]
            );
        }
        await client.query("COMMIT");
        return res.status(200).json({
            success: true,
            enabled: true,
            enabledAt: enabled.rows[0].enabled_at,
            totalCount: RECOVERY_CODE_COUNT,
            usedCount: 0,
            availableCount: RECOVERY_CODE_COUNT,
            codes: [...codes]
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Recovery code generation failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to generate recovery codes right now." });
    } finally {
        if (client) client.release();
    }
});

app.post("/api/account/recovery-codes/disable", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const username = req.loginSession.username;
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [
            `account-authenticator:${username.toLowerCase()}`,
            `account-email-user:${username.toLowerCase()}`,
            `phone-account:${username.toLowerCase()}`,
            `recovery-action:${username.toLowerCase()}`
        ]);
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        const verificationFailure = await consumeRecoveryActionOtp(client, req, "disable");
        if (verificationFailure) {
            await client.query("COMMIT");
            return res.status(verificationFailure.status).json({ success: false, message: verificationFailure.message });
        }
        if (await isLastAvailableTwoStepFactor(client, username, "Recovery code")) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Add another available verification method before disabling recovery codes." });
        }
        await client.query(
            `UPDATE account_recovery_code_sets
             SET disabled_at = clock_timestamp(), updated_at = clock_timestamp()
             WHERE username = $1 AND enabled_at IS NOT NULL AND disabled_at IS NULL`,
            [username]
        );
        await client.query("COMMIT");
        return res.status(200).json({ success: true, enabled: false });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Recovery code disable failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to disable recovery codes right now." });
    } finally {
        if (client) client.release();
    }
});

app.post("/api/account/authenticator/setup", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const username = req.loginSession.username;
    let client;
    let secret;
    let expiresAt;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [`account-authenticator:${username.toLowerCase()}`]);
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }

        const current = await client.query(
            `SELECT secret_ciphertext, secret_iv, secret_tag, enabled_at, setup_expires_at, setup_attempts,
                    management_failed_attempts, management_failure_window_started_at
             FROM account_totp WHERE username = $1 FOR UPDATE`,
            [username]
        );
        if (current.rows[0]?.enabled_at) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "An authenticator is already enabled." });
        }
        if (isAuthenticatorManagementLocked(current.rows[0])) {
            await client.query("ROLLBACK");
            setAuthenticatorManagementRetryAfter(res, current.rows[0]);
            return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
        }

        const pending = current.rows[0];
        if (pending?.setup_expires_at
            && new Date(pending.setup_expires_at).getTime() > Date.now()
            && pending.setup_attempts < AUTHENTICATOR_ATTEMPT_LIMIT) {
            secret = decryptAuthenticatorSecret(pending);
            expiresAt = pending.setup_expires_at;
        } else {
            secret = generateTotpSecret();
            const encrypted = encryptAuthenticatorSecret(secret);
            const saved = await client.query(
                `INSERT INTO account_totp
                    (username, secret_ciphertext, secret_iv, secret_tag, setup_expires_at, setup_attempts, last_used_step)
                 VALUES ($1, $2, $3, $4, clock_timestamp() + ($5::double precision * INTERVAL '1 millisecond'), 0, NULL)
                 ON CONFLICT (username) DO UPDATE SET
                    secret_ciphertext = EXCLUDED.secret_ciphertext,
                    secret_iv = EXCLUDED.secret_iv,
                    secret_tag = EXCLUDED.secret_tag,
                    enabled_at = NULL,
                    setup_expires_at = EXCLUDED.setup_expires_at,
                    setup_attempts = 0,
                    last_used_step = NULL
                 RETURNING setup_expires_at`,
                [username, encrypted.ciphertext, encrypted.iv, encrypted.tag, AUTHENTICATOR_SETUP_TTL_MS]
            );
            expiresAt = saved.rows[0].setup_expires_at;
        }
        await client.query("COMMIT");

        const otpauthUri = buildOtpAuthUri({ issuer: "SpecialGo", accountName: username, secret });
        const qrDataUrl = await QRCode.toDataURL(otpauthUri, { errorCorrectionLevel: "M", margin: 2, width: 260 });
        return res.status(200).json({ success: true, secret, qrDataUrl, expiresAt });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Authenticator setup failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to start authenticator setup right now." });
    } finally {
        if (client) client.release();
    }
});

app.post("/api/account/authenticator/cancel-setup", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const username = req.loginSession.username;
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [`account-authenticator:${username.toLowerCase()}`]);
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }

        const current = await client.query(
            `SELECT enabled_at, management_failed_attempts, management_failure_window_started_at
             FROM account_totp WHERE username = $1 FOR UPDATE`,
            [username]
        );
        if (current.rows[0]?.enabled_at) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "An enabled authenticator cannot be cancelled as setup." });
        }
        if (isAuthenticatorManagementLocked(current.rows[0])) {
            await client.query("ROLLBACK");
            setAuthenticatorManagementRetryAfter(res, current.rows[0]);
            return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
        }
        if (!current.rows[0]) {
            await client.query("COMMIT");
            return res.status(200).json({ success: true, cancelled: false });
        }

        const replacementSecret = generateTotpSecret();
        const encrypted = encryptAuthenticatorSecret(replacementSecret);
        const cancelled = await client.query(
            `UPDATE account_totp
             SET secret_ciphertext = $2, secret_iv = $3, secret_tag = $4,
                 setup_expires_at = NULL, setup_attempts = 0, last_used_step = NULL
             WHERE username = $1 AND enabled_at IS NULL
             RETURNING username`,
            [username, encrypted.ciphertext, encrypted.iv, encrypted.tag]
        );
        await client.query("COMMIT");
        return res.status(200).json({ success: true, cancelled: cancelled.rowCount === 1 });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Authenticator setup cancellation failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to cancel authenticator setup right now." });
    } finally {
        if (client) client.release();
    }
});

app.post("/api/account/authenticator/enable", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const code = normalizeAuthenticatorCode(req.body?.code);
    if (!code) return res.status(400).json({ success: false, message: "Enter the current 6-digit authenticator code." });

    const username = req.loginSession.username;
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [`account-authenticator:${username.toLowerCase()}`]);
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }

        const pending = await client.query(
            `SELECT secret_ciphertext, secret_iv, secret_tag, setup_attempts,
                    management_failed_attempts, management_failure_window_started_at
             FROM account_totp
             WHERE username = $1 AND enabled_at IS NULL
               AND setup_expires_at > clock_timestamp()
             LIMIT 1 FOR UPDATE`,
            [username]
        );
        if (pending.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Authenticator setup has expired. Start setup again." });
        }
        if (isAuthenticatorManagementLocked(pending.rows[0])) {
            await client.query("ROLLBACK");
            setAuthenticatorManagementRetryAfter(res, pending.rows[0]);
            return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
        }
        if (pending.rows[0].setup_attempts >= AUTHENTICATOR_ATTEMPT_LIMIT) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Authenticator setup has expired. Start setup again." });
        }

        const secret = decryptAuthenticatorSecret(pending.rows[0]);
        const matchedStep = findMatchingTotpStep(secret, code, Date.now(), 1);
        if (matchedStep === null) {
            await client.query("UPDATE account_totp SET setup_attempts = setup_attempts + 1 WHERE username = $1", [username]);
            const failure = await recordAuthenticatorManagementFailure(client, username);
            await client.query("COMMIT");
            if (Number(failure.management_failed_attempts) >= AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT) {
                setAuthenticatorManagementRetryAfter(res, failure);
                return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
            }
            return res.status(400).json({ success: false, message: "That code is incorrect or has expired. Try the current code from your authenticator app." });
        }

        const enabled = await client.query(
            `UPDATE account_totp
             SET enabled_at = clock_timestamp(), setup_expires_at = NULL, setup_attempts = 0,
                 management_failed_attempts = 0, management_failure_window_started_at = NULL,
                 last_used_step = $2
             WHERE username = $1 AND enabled_at IS NULL
             RETURNING enabled_at`,
            [username, matchedStep]
        );
        if (enabled.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Authenticator setup changed. Please try again." });
        }
        await client.query("COMMIT");
        return res.status(200).json({ success: true, enabled: true, enabledAt: enabled.rows[0].enabled_at });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Authenticator enable failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to enable your authenticator right now." });
    } finally {
        if (client) client.release();
    }
});

app.post("/api/account/authenticator/disable", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const code = normalizeAuthenticatorCode(req.body?.code);
    if (!code) return res.status(400).json({ success: false, message: "Enter the current 6-digit authenticator code." });

    const username = req.loginSession.username;
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [`account-authenticator:${username.toLowerCase()}`]);
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }

        const active = await client.query(
            `SELECT secret_ciphertext, secret_iv, secret_tag, last_used_step,
                    management_failed_attempts, management_failure_window_started_at
             FROM account_totp WHERE username = $1 AND enabled_at IS NOT NULL FOR UPDATE`,
            [username]
        );
        if (active.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "No authenticator is currently enabled." });
        }
        if (isAuthenticatorManagementLocked(active.rows[0])) {
            await client.query("ROLLBACK");
            setAuthenticatorManagementRetryAfter(res, active.rows[0]);
            return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
        }
        const secret = decryptAuthenticatorSecret(active.rows[0]);
        const matchedStep = findMatchingTotpStep(secret, code, Date.now(), 1);
        if (matchedStep === null || (active.rows[0].last_used_step !== null
            && matchedStep <= Number(active.rows[0].last_used_step))) {
            const failure = await recordAuthenticatorManagementFailure(client, username);
            await client.query("COMMIT");
            if (Number(failure.management_failed_attempts) >= AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT) {
                setAuthenticatorManagementRetryAfter(res, failure);
                return res.status(429).json({ success: false, message: "Too many incorrect authenticator codes. Please wait before trying again." });
            }
            return res.status(400).json({ success: false, message: "That code is incorrect, expired, or has already been used." });
        }
        if (await isLastAvailableTwoStepFactor(client, username, "Authenticator")) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Add another available verification method before disabling your authenticator." });
        }
        await client.query("DELETE FROM account_totp WHERE username = $1", [username]);
        await client.query("DELETE FROM login_totp_challenges WHERE username = $1", [username]);
        await client.query("COMMIT");
        return res.status(200).json({ success: true, enabled: false });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Authenticator disable failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to disable your authenticator right now." });
    } finally {
        if (client) client.release();
    }
});

app.get("/api/account/passkeys", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const result = await pool.query(
            `SELECT credential_id, display_name, device_type, backed_up, created_at
             FROM account_passkeys
             WHERE username = $1
             ORDER BY created_at DESC, credential_id ASC`,
            [req.loginSession.username]
        );
        return res.status(200).json({
            success: true,
            passkeys: result.rows.map(passkey => ({
                credentialId: passkey.credential_id,
                displayName: passkey.display_name,
                deviceType: passkey.device_type,
                backedUp: passkey.backed_up,
                createdAt: passkey.created_at
            }))
        });
    } catch (error) {
        console.error("Passkey list request failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to load your passkeys right now." });
    }
});

app.patch("/api/account/passkeys/:credentialId", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const credentialId = req.params.credentialId;
    const displayName = normalizeSessionDeviceName(req.body?.displayName);
    if (typeof credentialId !== "string" || !/^[A-Za-z0-9_-]{1,2048}$/.test(credentialId)) {
        return res.status(400).json({ success: false, message: "Invalid passkey identifier." });
    }
    if (!displayName) {
        return res.status(400).json({ success: false, message: "Enter a passkey name of 1 to 48 characters." });
    }
    try {
        const result = await pool.query(
            `UPDATE account_passkeys
             SET display_name = $3
             WHERE username = $1 AND credential_id = $2
             RETURNING credential_id, display_name`,
            [req.loginSession.username, credentialId, displayName]
        );
        if (result.rowCount !== 1) {
            return res.status(404).json({ success: false, message: "Passkey not found." });
        }
        return res.status(200).json({
            success: true,
            passkey: {
                credentialId: result.rows[0].credential_id,
                displayName: result.rows[0].display_name
            }
        });
    } catch (error) {
        console.error("Passkey rename request failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to rename this passkey right now." });
    }
});

app.delete("/api/account/passkeys/:credentialId", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const credentialId = req.params.credentialId;
    if (typeof credentialId !== "string" || !/^[A-Za-z0-9_-]{1,2048}$/.test(credentialId)) {
        return res.status(400).json({ success: false, message: "Invalid passkey identifier." });
    }
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        if (await isLastAvailableTwoStepFactor(client, req.loginSession.username, "Passkey")) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Add another available verification method before deleting your last passkey." });
        }
        const result = await client.query(
            `DELETE FROM account_passkeys
             WHERE username = $1 AND credential_id = $2
             RETURNING credential_id`,
            [req.loginSession.username, credentialId]
        );
        if (result.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "Passkey not found." });
        }
        await client.query("COMMIT");
        return res.status(200).json({ success: true });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Passkey deletion request failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to delete this passkey right now." });
    } finally {
        if (client) client.release();
    }
});

app.post("/api/account/passkeys/registration-options", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const username = req.loginSession.username;
        const userId = crypto.randomBytes(32).toString("base64url");
        await pool.query(
            `INSERT INTO account_webauthn_users (username, user_id)
             VALUES ($1, $2)
             ON CONFLICT (username) DO NOTHING`,
            [username, userId]
        );
        const userResult = await pool.query(
            "SELECT user_id FROM account_webauthn_users WHERE username = $1 LIMIT 1",
            [username]
        );
        if (userResult.rowCount !== 1) throw new Error("Could not load the account's WebAuthn user handle.");

        const existingPasskeys = await pool.query(
            `SELECT credential_id, transports
             FROM account_passkeys
             WHERE username = $1`,
            [username]
        );
        const options = await generateRegistrationOptions({
            rpName: "SpecialGo",
            rpID: WEBAUTHN_RP_ID,
            userID: Buffer.from(userResult.rows[0].user_id, "base64url"),
            userName: username,
            userDisplayName: username,
            challenge: crypto.randomBytes(32),
            timeout: 120_000,
            attestationType: "none",
            preferredAuthenticatorType: "localDevice",
            excludeCredentials: existingPasskeys.rows.map(passkey => ({
                id: passkey.credential_id,
                transports: passkey.transports
            })),
            authenticatorSelection: {
                authenticatorAttachment: "platform",
                residentKey: "required",
                requireResidentKey: true,
                userVerification: "required"
            }
        });
        const expiresAt = new Date(Date.now() + WEBAUTHN_CHALLENGE_TTL_MS).toISOString();
        await pool.query(
            `DELETE FROM account_passkey_registration_challenges
             WHERE expires_at <= NOW()
                OR (username = $1 AND session_token_hash = $2)`,
            [username, req.loginSession.token_hash]
        );
        await pool.query(
            `INSERT INTO account_passkey_registration_challenges
                (challenge, username, session_token_hash, expires_at)
             VALUES ($1, $2, $3, $4)`,
            [options.challenge, username, req.loginSession.token_hash, expiresAt]
        );
        return res.status(200).json({ success: true, options });
    } catch (error) {
        console.error("Passkey registration options failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to start passkey creation right now." });
    }
});

app.post("/api/account/passkeys/register", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const response = req.body?.credential;
    if (!response || response.type !== "public-key" || typeof response.id !== "string"
        || !response.response || typeof response.response.clientDataJSON !== "string"
        || typeof response.response.attestationObject !== "string") {
        return res.status(400).json({ success: false, message: "The passkey registration response is incomplete." });
    }

    let challenge;
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        const pending = await client.query(
            `SELECT challenge
             FROM account_passkey_registration_challenges
             WHERE username = $1
               AND session_token_hash = $2
               AND expires_at > NOW()
             ORDER BY created_at DESC
             LIMIT 1
             FOR UPDATE`,
            [req.loginSession.username, req.loginSession.token_hash]
        );
        if (pending.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(400).json({ success: false, message: "Passkey setup expired. Please try again." });
        }
        challenge = pending.rows[0].challenge;
        await client.query(
            "DELETE FROM account_passkey_registration_challenges WHERE challenge = $1",
            [challenge]
        );
        await client.query("COMMIT");
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Passkey registration challenge lookup failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to verify passkey setup right now." });
    } finally {
        if (client) client.release();
    }

    try {
        const verification = await verifyRegistrationResponse({
            response,
            expectedChallenge: challenge,
            expectedOrigin: WEBAUTHN_REGISTRATION_ORIGIN,
            expectedRPID: WEBAUTHN_RP_ID,
            requireUserVerification: true
        });
        if (!verification.verified || !verification.registrationInfo) {
            return res.status(400).json({ success: false, message: "The authenticator could not verify this passkey." });
        }

        const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
        const saved = await pool.query(
            `INSERT INTO account_passkeys
                (credential_id, username, public_key, counter, transports, device_type, backed_up, display_name)
             VALUES ($1, $2, $3, $4, $5, $6, $7,
                'Passkey')
             ON CONFLICT (credential_id) DO NOTHING
             RETURNING credential_id, display_name, device_type, backed_up, created_at`,
            [
                credential.id,
                req.loginSession.username,
                Buffer.from(credential.publicKey),
                credential.counter,
                credential.transports || [],
                credentialDeviceType,
                credentialBackedUp
            ]
        );
        if (saved.rowCount !== 1) {
            return res.status(409).json({ success: false, message: "This passkey is already registered." });
        }
        const passkey = saved.rows[0];
        return res.status(201).json({
            success: true,
            passkey: {
                credentialId: passkey.credential_id,
                displayName: passkey.display_name,
                deviceType: passkey.device_type,
                backedUp: passkey.backed_up,
                createdAt: passkey.created_at
            }
        });
    } catch (error) {
        console.warn("Passkey registration response rejected:", error.message);
        return res.status(400).json({ success: false, message: "Passkey creation could not be verified. Please try again." });
    }
});

app.post("/api/account/passkeys/authentication-options", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const username = req.loginSession.username;
        const passkeys = await pool.query(
            `SELECT credential_id, transports
             FROM account_passkeys
             WHERE username = $1
             ORDER BY created_at DESC`,
            [username]
        );
        if (passkeys.rowCount === 0) {
            return res.status(200).json({ success: true, noPasskeys: true });
        }

        const options = await generateAuthenticationOptions({
            rpID: WEBAUTHN_RP_ID,
            timeout: 120_000,
            userVerification: "required",
            challenge: crypto.randomBytes(32),
            allowCredentials: passkeys.rows.map(passkey => ({
                id: passkey.credential_id,
                transports: passkey.transports
            }))
        });
        const expiresAt = new Date(Date.now() + WEBAUTHN_CHALLENGE_TTL_MS).toISOString();
        await pool.query(
            `DELETE FROM account_passkey_authentication_challenges
             WHERE expires_at <= NOW()
                OR (username = $1 AND session_token_hash = $2)`,
            [username, req.loginSession.token_hash]
        );
        await pool.query(
            `INSERT INTO account_passkey_authentication_challenges
                (challenge, username, session_token_hash, expires_at)
             VALUES ($1, $2, $3, $4)`,
            [options.challenge, username, req.loginSession.token_hash, expiresAt]
        );
        return res.status(200).json({ success: true, options });
    } catch (error) {
        console.error("Passkey authentication options failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to start passkey verification right now." });
    }
});

app.post("/api/account/passkeys/authenticate", requireSession, requireRecentSecurityVerification, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const response = req.body?.credential;
    if (!response || response.type !== "public-key"
        || typeof response.id !== "string" || typeof response.rawId !== "string"
        || response.id !== response.rawId
        || !response.response || typeof response.response.clientDataJSON !== "string"
        || typeof response.response.authenticatorData !== "string"
        || typeof response.response.signature !== "string") {
        return res.status(400).json({ success: false, message: "The passkey verification response is incomplete." });
    }

    let challenge;
    let passkey;
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        const pending = await client.query(
            `SELECT challenge
             FROM account_passkey_authentication_challenges
             WHERE username = $1
               AND session_token_hash = $2
               AND expires_at > NOW()
             ORDER BY created_at DESC
             LIMIT 1
             FOR UPDATE`,
            [req.loginSession.username, req.loginSession.token_hash]
        );
        if (pending.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(400).json({ success: false, message: "Passkey verification expired. Please try again." });
        }
        challenge = pending.rows[0].challenge;
        await client.query(
            "DELETE FROM account_passkey_authentication_challenges WHERE challenge = $1",
            [challenge]
        );
        const storedPasskey = await client.query(
            `SELECT credential_id, public_key, counter, transports
             FROM account_passkeys
             WHERE username = $1 AND credential_id = $2
             LIMIT 1`,
            [req.loginSession.username, response.id]
        );
        await client.query("COMMIT");
        if (storedPasskey.rowCount !== 1) {
            return res.status(400).json({ success: false, message: "This passkey is not registered for this account." });
        }
        passkey = storedPasskey.rows[0];
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Passkey authentication challenge lookup failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to verify this passkey right now." });
    } finally {
        if (client) client.release();
    }

    let verification;
    try {
        verification = await verifyAuthenticationResponse({
            response,
            expectedChallenge: challenge,
            expectedOrigin: WEBAUTHN_REGISTRATION_ORIGIN,
            expectedRPID: WEBAUTHN_RP_ID,
            credential: {
                id: passkey.credential_id,
                publicKey: new Uint8Array(passkey.public_key),
                counter: Number(passkey.counter),
                transports: passkey.transports
            },
            requireUserVerification: true
        });
    } catch (error) {
        console.warn("Passkey authentication response rejected:", error.message);
        return res.status(400).json({ success: false, message: "Passkey verification failed. Please try again." });
    }
    if (!verification.verified || !verification.authenticationInfo?.userVerified) {
        return res.status(400).json({ success: false, message: "Passkey verification failed. Please try again." });
    }

    try {
        const { newCounter, credentialDeviceType, credentialBackedUp } = verification.authenticationInfo;
        const updated = await pool.query(
            `UPDATE account_passkeys
             SET counter = $1, device_type = $2, backed_up = $3
             WHERE username = $4 AND credential_id = $5`,
            [newCounter, credentialDeviceType, credentialBackedUp, req.loginSession.username, passkey.credential_id]
        );
        if (updated.rowCount !== 1) {
            return res.status(400).json({ success: false, message: "This passkey is no longer registered for this account." });
        }
        return res.status(200).json({ success: true, verified: true });
    } catch (error) {
        console.error("Passkey authentication result could not be saved:", error.message);
        return res.status(503).json({ success: false, message: "Passkey verification succeeded, but its status could not be saved." });
    }
});

app.patch("/api/account/sessions/:sessionId", requireSession, async (req, res) => {
    const { sessionId } = req.params;
    const deviceName = normalizeSessionDeviceName(req.body?.deviceName);
    if (!isSessionId(sessionId)) {
        return res.status(400).json({ success: false, message: "Invalid device session." });
    }
    if (!deviceName) {
        return res.status(400).json({ success: false, message: "Enter a device name of up to 48 characters." });
    }

    try {
        const result = await pool.query(
            `UPDATE login_sessions
             SET device_name = $3
             WHERE session_id = $1::uuid
               AND username = $2
               AND expires_at > NOW()
             RETURNING device_name`,
            [sessionId, req.loginSession.username, deviceName]
        );
        if (result.rowCount !== 1) {
            return res.status(404).json({ success: false, message: "That signed-in device could not be found." });
        }
        return res.status(200).json({ success: true, deviceName: result.rows[0].device_name });
    } catch (error) {
        console.error("Signed-in device rename failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to rename this device right now." });
    }
});

app.delete("/api/account/sessions/:sessionId", requireSession, async (req, res) => {
    const { sessionId } = req.params;
    if (!isSessionId(sessionId)) {
        return res.status(400).json({ success: false, message: "Invalid device session." });
    }

    try {
        const result = await pool.query(
            `DELETE FROM login_sessions
             WHERE session_id = $1::uuid
               AND username = $2
               AND token_hash <> $3
               AND expires_at > NOW()
             RETURNING session_id`,
            [sessionId, req.loginSession.username, req.loginSession.token_hash]
        );
        if (result.rowCount !== 1) {
            return res.status(404).json({ success: false, message: "That signed-in device could not be found." });
        }
        return res.status(200).json({ success: true });
    } catch (error) {
        console.error("Signed-in device sign-out failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to sign out this device right now." });
    }
});

const APPEARANCE_PREFERENCES = new Set(["dark", "light", "system"]);

app.get("/api/account/appearance-preference", requireSession, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT appearance_preference
             FROM account_appearance_preferences
             WHERE username = $1
             LIMIT 1`,
            [req.loginSession.username]
        );
        return res.status(200).json({
            success: true,
            appearancePreference: result.rows[0]?.appearance_preference || "system",
            preferenceSaved: result.rowCount === 1
        });
    } catch (error) {
        console.error("Account appearance preference read failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to load your appearance preference right now." });
    }
});

app.put("/api/account/appearance-preference", requireSession, async (req, res) => {
    const appearancePreference = typeof req.body?.appearancePreference === "string"
        ? req.body.appearancePreference.trim().toLowerCase()
        : "";
    if (!APPEARANCE_PREFERENCES.has(appearancePreference)) {
        return res.status(400).json({ success: false, message: "Choose dark, light, or system appearance." });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        const result = await client.query(
            `INSERT INTO account_appearance_preferences (username, appearance_preference)
             VALUES ($1, $2)
             ON CONFLICT (username) DO UPDATE
             SET appearance_preference = EXCLUDED.appearance_preference,
                 updated_at = NOW()
             RETURNING appearance_preference`,
            [req.loginSession.username, appearancePreference]
        );
        await client.query("COMMIT");
        return res.status(200).json({ success: true, appearancePreference: result.rows[0].appearance_preference });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Account appearance preference save failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to save your appearance preference right now." });
    } finally {
        if (client) client.release();
    }
});

app.get("/api/account/display-format-preference", requireSession, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT display_format
             FROM account_display_format_preferences
             WHERE username = $1
             LIMIT 1`,
            [req.loginSession.username]
        );
        const displayFormat = normalizeDisplayFormat(result.rows[0]?.display_format) || DEFAULT_DISPLAY_FORMAT;
        return res.status(200).json({ success: true, displayFormat, preferenceSaved: result.rowCount === 1 });
    } catch (error) {
        console.error("Account Display Format preference read failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to load your Display Format preference right now." });
    }
});

app.put("/api/account/display-format-preference", requireSession, async (req, res) => {
    const displayFormat = normalizeDisplayFormat(req.body?.displayFormat);
    if (!displayFormat) {
        return res.status(400).json({ success: false, message: "Choose valid date and time display options." });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        const result = await client.query(
            `INSERT INTO account_display_format_preferences (username, display_format)
             VALUES ($1, $2::jsonb)
             ON CONFLICT (username) DO UPDATE
             SET display_format = EXCLUDED.display_format,
                 updated_at = NOW()
             RETURNING display_format`,
            [req.loginSession.username, JSON.stringify(displayFormat)]
        );
        await client.query("COMMIT");
        return res.status(200).json({ success: true, displayFormat: result.rows[0].display_format });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Account Display Format preference save failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to save your Display Format preference right now." });
    } finally {
        if (client) client.release();
    }
});

app.get("/api/account/language-preferences", requireSession, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT primary_locale, additional_locales
             FROM account_language_preferences
             WHERE username = $1
             LIMIT 1`,
            [req.loginSession.username]
        );
        if (result.rowCount !== 1) {
            return res.status(200).json({ success: true, primaryLocale: null, additionalLocales: [] });
        }
        return res.status(200).json(accountLanguagePreferencesResponse(result.rows[0]));
    } catch (error) {
        console.error("Account language preferences read failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to load your language preferences right now." });
    }
});

app.post("/api/account/language-preferences/initialize", requireSession, async (req, res) => {
    const primaryLocale = normalizeAccountLanguageLocale(req.body?.primaryLocale);
    if (!primaryLocale) {
        return res.status(400).json({ success: false, message: "Choose a supported primary language." });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        await client.query(
            `INSERT INTO account_language_preferences (username, primary_locale)
             VALUES ($1, $2)
             ON CONFLICT (username) DO NOTHING`,
            [req.loginSession.username, primaryLocale]
        );
        const result = await client.query(
            `SELECT primary_locale, additional_locales
             FROM account_language_preferences
             WHERE username = $1
             FOR UPDATE`,
            [req.loginSession.username]
        );
        await client.query("COMMIT");
        return res.status(200).json(accountLanguagePreferencesResponse(result.rows[0]));
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Account language preferences initialization failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to initialize your language preferences right now." });
    } finally {
        if (client) client.release();
    }
});

app.post("/api/account/language-preferences/languages", requireSession, async (req, res) => {
    const locale = normalizeAccountLanguageLocale(req.body?.locale);
    const requestedPrimaryLocale = req.body?.primaryLocale === undefined
        ? "en"
        : normalizeAccountLanguageLocale(req.body.primaryLocale);
    if (!locale || !requestedPrimaryLocale) {
        return res.status(400).json({ success: false, message: "Choose a supported language." });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        await client.query(
            `INSERT INTO account_language_preferences (username, primary_locale)
             VALUES ($1, $2)
             ON CONFLICT (username) DO NOTHING`,
            [req.loginSession.username, requestedPrimaryLocale]
        );
        const current = await client.query(
            `SELECT primary_locale, additional_locales
             FROM account_language_preferences
             WHERE username = $1
             FOR UPDATE`,
            [req.loginSession.username]
        );
        const row = current.rows[0];
        const currentLocales = [row.primary_locale, ...(Array.isArray(row.additional_locales) ? row.additional_locales : [])]
            .filter((value, index, values) => values.indexOf(value) === index);
        const alreadyAdded = currentLocales.includes(locale);
        const nextLocales = currentLocales.filter(item => item !== locale);
        nextLocales.push(locale);
        const primaryLocale = nextLocales[0];
        const additionalLocales = nextLocales.slice(1);
        const unchanged = row.primary_locale === primaryLocale
            && JSON.stringify(row.additional_locales || []) === JSON.stringify(additionalLocales);
        let updatedRow = row;
        if (!unchanged) {
            const updated = await client.query(
                `UPDATE account_language_preferences
                 SET primary_locale = $2, additional_locales = $3, updated_at = NOW()
                 WHERE username = $1
                 RETURNING primary_locale, additional_locales`,
                [req.loginSession.username, primaryLocale, additionalLocales]
            );
            updatedRow = updated.rows[0];
        }
        await client.query("COMMIT");
        return res.status(200).json({
            ...accountLanguagePreferencesResponse(updatedRow),
            added: !alreadyAdded,
            movedToEnd: alreadyAdded && !unchanged
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Account additional language save failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to save this language right now." });
    } finally {
        if (client) client.release();
    }
});

app.delete("/api/account/language-preferences/languages", requireSession, async (req, res) => {
    const locale = normalizeAccountLanguageLocale(req.body?.locale);
    if (!locale) return res.status(400).json({ success: false, message: "Choose a supported language." });

    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        const current = await client.query(
            `SELECT primary_locale, additional_locales
             FROM account_language_preferences
             WHERE username = $1
             FOR UPDATE`,
            [req.loginSession.username]
        );
        if (current.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "No saved language preferences were found." });
        }
        const row = current.rows[0];
        const currentLocales = [row.primary_locale, ...(Array.isArray(row.additional_locales) ? row.additional_locales : [])]
            .filter((value, index, values) => values.indexOf(value) === index);
        if (!currentLocales.includes(locale)) {
            await client.query("COMMIT");
            return res.status(200).json({ ...accountLanguagePreferencesResponse(row), removed: false });
        }
        if (currentLocales.length === 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Keep at least one language preference." });
        }
        const nextLocales = currentLocales.filter(item => item !== locale);
        const updated = await client.query(
            `UPDATE account_language_preferences
             SET primary_locale = $2, additional_locales = $3, updated_at = NOW()
             WHERE username = $1
             RETURNING primary_locale, additional_locales`,
            [req.loginSession.username, nextLocales[0], nextLocales.slice(1)]
        );
        await client.query("COMMIT");
        return res.status(200).json({ ...accountLanguagePreferencesResponse(updated.rows[0]), removed: true });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Account language preference removal failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to remove this language right now." });
    } finally {
        if (client) client.release();
    }
});

app.put("/api/account/language-preferences/order", requireSession, async (req, res) => {
    const locales = req.body?.locales;
    if (!Array.isArray(locales) || locales.length < 1 || locales.length > ACCOUNT_LANGUAGE_LOCALES.size
        || locales.some(locale => !normalizeAccountLanguageLocale(locale))
        || new Set(locales).size !== locales.length) {
        return res.status(400).json({ success: false, message: "Provide each saved language exactly once." });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        const current = await client.query(
            `SELECT primary_locale, additional_locales
             FROM account_language_preferences
             WHERE username = $1
             FOR UPDATE`,
            [req.loginSession.username]
        );
        if (current.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "No saved language preferences were found." });
        }
        const row = current.rows[0];
        const currentLocales = [row.primary_locale, ...(Array.isArray(row.additional_locales) ? row.additional_locales : [])]
            .filter((value, index, values) => values.indexOf(value) === index);
        if (locales.length !== currentLocales.length || currentLocales.some(locale => !locales.includes(locale))) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your saved language list changed. Reload and try again." });
        }
        const primaryLocale = locales[0];
        const additionalLocales = locales.slice(1);
        const unchanged = row.primary_locale === primaryLocale
            && JSON.stringify(row.additional_locales || []) === JSON.stringify(additionalLocales);
        if (unchanged) {
            await client.query("COMMIT");
            return res.status(200).json(accountLanguagePreferencesResponse(row));
        }
        const updated = await client.query(
            `UPDATE account_language_preferences
             SET primary_locale = $2, additional_locales = $3, updated_at = NOW()
             WHERE username = $1
             RETURNING primary_locale, additional_locales`,
            [req.loginSession.username, primaryLocale, additionalLocales]
        );
        await client.query("COMMIT");
        return res.status(200).json(accountLanguagePreferencesResponse(updated.rows[0]));
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Account language preference order update failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to reorder your languages right now." });
    } finally {
        if (client) client.release();
    }
});

app.put("/api/account/language-preferences/primary", requireSession, async (req, res) => {
    const primaryLocale = normalizeAccountLanguageLocale(req.body?.locale);
    if (!primaryLocale) {
        return res.status(400).json({ success: false, message: "Choose a supported primary language." });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        await client.query(
            `INSERT INTO account_language_preferences (username, primary_locale)
             VALUES ($1, $2)
             ON CONFLICT (username) DO NOTHING`,
            [req.loginSession.username, primaryLocale]
        );
        const current = await client.query(
            `SELECT primary_locale, additional_locales
             FROM account_language_preferences
             WHERE username = $1
             FOR UPDATE`,
            [req.loginSession.username]
        );
        const row = current.rows[0];
        let additionalLocales = Array.isArray(row.additional_locales) ? [...row.additional_locales] : [];
        if (row.primary_locale !== primaryLocale) {
            if (!additionalLocales.includes(row.primary_locale)) additionalLocales.unshift(row.primary_locale);
            additionalLocales = additionalLocales.filter(locale => locale !== primaryLocale);
            const updated = await client.query(
                `UPDATE account_language_preferences
                 SET primary_locale = $2, additional_locales = $3, updated_at = NOW()
                 WHERE username = $1
                 RETURNING primary_locale, additional_locales`,
                [req.loginSession.username, primaryLocale, additionalLocales]
            );
            await client.query("COMMIT");
            return res.status(200).json(accountLanguagePreferencesResponse(updated.rows[0]));
        }
        await client.query("COMMIT");
        return res.status(200).json(accountLanguagePreferencesResponse(row));
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Account primary language save failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to save your primary language right now." });
    } finally {
        if (client) client.release();
    }
});

app.get("/api/account/profile", requireSession, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT profile.uid, profile.username, profile.email, profile.nickname, profile.first_name, profile.last_name, profile.gender,
                    to_char(profile.created_at, 'YYYY.MM.DD') AS created_date,
                    to_char(profile.birth_date, 'YYYY-MM-DD') AS birth_date,
                    to_jsonb(profile)->>'avatar_key' AS avatar_key,
                    EXISTS (
                        SELECT 1 FROM community_account_links links
                        WHERE links.username = profile.username
                    ) AS community_linked,
                    (SELECT links.selected_profile_fields
                     FROM community_account_links links
                     WHERE links.username = profile.username) AS community_selected_profile_fields,
                    (SELECT COALESCE(links.manual_profile_synced_at, links.initial_profile_synced_at)
                     FROM community_account_links links
                     WHERE links.username = profile.username) AS community_profile_synced_at,
                    (SELECT links.last_manual_profile_fields
                     FROM community_account_links links
                     WHERE links.username = profile.username) AS community_last_manual_profile_fields
             FROM account_profiles profile
             WHERE profile.username = $1
             LIMIT 1`,
            [req.loginSession.username]
        );
        if (result.rowCount !== 1) {
            return res.status(404).json({ success: false, message: "Account profile not found." });
        }
        const profile = result.rows[0];
        return res.status(200).json({
            success: true,
            uid: String(profile.uid),
            username: profile.username,
            email: profile.email,
            createdDate: profile.created_date,
            nickname: profile.nickname,
            firstName: profile.first_name,
            lastName: profile.last_name,
            gender: profile.gender,
            birthDate: profile.birth_date,
            communityLinked: profile.community_linked === true,
            communitySelectedProfileFields: Array.isArray(profile.community_selected_profile_fields)
                ? profile.community_selected_profile_fields
                : [],
            communityLastManualProfileFields: Array.isArray(profile.community_last_manual_profile_fields)
                ? profile.community_last_manual_profile_fields
                : [],
            communityProfileSyncedAt: profile.community_profile_synced_at
                ? new Date(profile.community_profile_synced_at).toISOString()
                : null,
            avatarUrl: profile.avatar_key
                ? await getAvatarReadUrl(profile.avatar_key, profile.uid)
                : null
        });
    } catch (error) {
        console.error("Account profile read failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to load your account profile right now." });
    }
});

app.post("/api/account/community-profile/sync", requireSession, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const selectedProfileFields = normalizeCommunityProfileSyncFields(req.body?.selectedProfileFields);
    if (selectedProfileFields === null || selectedProfileFields.length === 0) {
        return res.status(400).json({ success: false, message: "Select at least one Community profile field to retrieve." });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        if (selectedProfileFields.includes("avatar")) await lockAvatarReferences(client);
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
        }
        const link = await client.query(
            `SELECT username
             FROM community_account_links
             WHERE username = $1
             FOR UPDATE`,
            [req.loginSession.username]
        );
        if (link.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, communityLinked: false, message: "Connect your SpecialGo account to Community first." });
        }
        let previousCommunityAvatar = null;
        if (selectedProfileFields.includes("avatar")) {
            const previousAvatarResult = await client.query(
                `SELECT profile.uid, community.avatar_key
                 FROM account_profiles profile
                 LEFT JOIN community_profiles community ON community.username = profile.username
                 WHERE profile.username = $1
                 LIMIT 1`,
                [req.loginSession.username]
            );
            previousCommunityAvatar = previousAvatarResult.rows[0] || null;
        }
        const profileSaved = await importCommunityProfileFields(client, req.loginSession.username, selectedProfileFields);
        if (!profileSaved) throw new Error("The SpecialGo account profile was not found during Community profile retrieval.");
        await client.query(
            `UPDATE community_account_links
             SET manual_profile_synced_at = NOW(), last_manual_profile_fields = $2
             WHERE username = $1`,
            [req.loginSession.username, selectedProfileFields]
        );
        await client.query("COMMIT");
        // Do not hold one pool connection while cleanup borrows another.
        client.release();
        client = null;
        if (previousCommunityAvatar?.avatar_key) {
            try {
                await deleteAvatarObjectIfUnreferenced(previousCommunityAvatar.avatar_key, previousCommunityAvatar.uid);
            } catch (cleanupError) {
                console.warn("Replaced Community avatar cleanup failed:", cleanupError.name);
            }
        }
        return res.status(200).json({ success: true, syncedFields: selectedProfileFields });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Manual Community profile retrieval failed:", error.message);
        return res.status(503).json({ success: false, message: "Community profile information could not be retrieved right now." });
    } finally {
        if (client) client.release();
    }
});

app.post("/api/account/avatar", requireSession, parseAvatarMultipart, async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!req.file) {
        return res.status(400).json({ success: false, message: "Choose one avatar image to upload." });
    }

    let profile;
    try {
        const result = await pool.query(
            `SELECT profile.uid, to_jsonb(profile)->>'avatar_key' AS avatar_key
             FROM account_profiles profile
             WHERE profile.username = $1
             LIMIT 1`,
            [req.loginSession.username]
        );
        if (result.rowCount !== 1) {
            return res.status(404).json({ success: false, message: "Account profile not found." });
        }
        profile = result.rows[0];
        getR2Client();
    } catch (error) {
        if (error instanceof AvatarStorageConfigurationError) {
            return res.status(503).json({ success: false, message: "Avatar storage is not configured yet." });
        }
        console.error("Avatar profile lookup failed:", error.code || error.name);
        return res.status(503).json({ success: false, message: "Unable to prepare the avatar upload right now." });
    }

    let normalizedImage;
    try {
        normalizedImage = await normalizeAvatarImage(req.file.buffer, req.file.mimetype);
    } catch (error) {
        if (error instanceof AvatarImageError) {
            const status = error.code === "IMAGE_TOO_LARGE" ? 413
                : error.code === "UNSUPPORTED_IMAGE" ? 415
                    : 400;
            return res.status(status).json({ success: false, message: error.message });
        }
        console.error("Avatar image processing failed:", error.name);
        return res.status(400).json({ success: false, message: "The uploaded file could not be processed as an image." });
    }

    const objectKey = createAvatarObjectKey(profile.uid);
    try {
        await putAvatarObject(objectKey, normalizedImage.buffer);
    } catch (error) {
        console.error("Avatar object upload failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to store the avatar right now." });
    }

    let avatarUrl;
    try {
        avatarUrl = await getAvatarReadUrl(objectKey, profile.uid);
    } catch (error) {
        try {
            await deleteAvatarObject(objectKey, profile.uid);
        } catch (cleanupError) {
            console.warn("Unreferenced avatar cleanup failed:", cleanupError.name);
        }
        console.error("Avatar read URL signing failed:", error.name);
        return res.status(503).json({ success: false, message: "Unable to prepare the avatar response right now." });
    }

    let updated;
    try {
        updated = await pool.query(
            `UPDATE account_profiles
             SET avatar_key = $1
             WHERE username = $2
               AND avatar_key IS NOT DISTINCT FROM $3
             RETURNING uid`,
            [objectKey, req.loginSession.username, profile.avatar_key]
        );
    } catch (error) {
        if (error.code === "42703") {
            try {
                await deleteAvatarObject(objectKey, profile.uid);
            } catch (cleanupError) {
                console.warn("Unreferenced avatar cleanup failed:", cleanupError.name);
            }
            return res.status(503).json({ success: false, message: "Avatar database setup is not complete yet." });
        }
        // The UPDATE may still commit after a connection failure, or have
        // already been copied to Community. Keep the object on uncertainty;
        // an unlocked follow-up read cannot safely establish either outcome.
        console.warn("Avatar upload cleanup was skipped due to an uncertain update outcome.");
        console.error("Avatar profile update failed:", error.code || error.name);
        return res.status(503).json({ success: false, message: "Unable to save the avatar right now." });
    }

    if (updated.rowCount !== 1) {
        try {
            await deleteAvatarObject(objectKey, profile.uid);
        } catch (cleanupError) {
            console.warn("Unreferenced avatar cleanup failed:", cleanupError.name);
        }
        return res.status(409).json({ success: false, message: "Your avatar changed in another request. Please try again." });
    }

    if (profile.avatar_key && profile.avatar_key !== objectKey
        && isAvatarObjectKeyForUser(profile.avatar_key, profile.uid)) {
        try {
            await deleteAvatarObjectIfUnreferenced(profile.avatar_key, profile.uid);
        } catch (error) {
            console.warn("Previous avatar cleanup failed:", error.name);
        }
    }

    return res.status(200).json({ success: true, avatarUrl });
});

app.put("/api/account/profile", requireSession, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const hasUsernameUpdate = req.body?.username !== undefined;
    const hasNicknameUpdate = req.body?.nickname !== undefined;
    const hasFirstNameUpdate = req.body?.firstName !== undefined;
    const hasLastNameUpdate = req.body?.lastName !== undefined;
    const hasNameUpdate = hasFirstNameUpdate || hasLastNameUpdate;
    const hasGenderUpdate = req.body?.gender !== undefined;
    const hasBirthDateUpdate = req.body?.birthDate !== undefined;
    const username = hasUsernameUpdate ? normalizeAccountUsername(req.body.username) : null;
    const nickname = hasNicknameUpdate ? normalizeAccountNickname(req.body.nickname) : null;
    const firstName = hasNameUpdate ? normalizeRegistrationName(req.body?.firstName) : null;
    const lastName = hasNameUpdate ? normalizeRegistrationName(req.body?.lastName) : null;
    const gender = hasGenderUpdate ? req.body.gender : null;
    const birthDate = hasBirthDateUpdate
        ? normalizeRegistrationBirthDate(req.body.birthDate, req.body.timezoneOffsetMinutes)
        : null;
    if ((!hasUsernameUpdate && !hasNicknameUpdate && !hasNameUpdate && !hasGenderUpdate && !hasBirthDateUpdate)
        || (hasUsernameUpdate && !username)
        || (hasNicknameUpdate && !nickname)
        || (hasNameUpdate && (!firstName || !lastName))
        || (hasGenderUpdate && !["male", "female", "prefer-not-to-say"].includes(gender))
        || (hasBirthDateUpdate && !birthDate)) {
        return res.status(400).json({ success: false, message: "Enter valid account profile details." });
    }

    const currentUsername = req.loginSession.username;
    const requestedUsername = username || currentUsername;
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN");
        await acquireRegistrationLocks(client, [
            `account-profile:${currentUsername.toLowerCase()}`,
            `account-username:${requestedUsername.toLowerCase()}`,
            `account-email-user:${currentUsername.toLowerCase()}`,
            `account-email-user:${requestedUsername.toLowerCase()}`,
            `account-authenticator:${currentUsername.toLowerCase()}`,
            `account-authenticator:${requestedUsername.toLowerCase()}`,
            // Phone endpoints use the exact stored username as their lock key.
            `phone-account:${currentUsername}`,
            `phone-account:${requestedUsername}`
        ]);
        const current = await client.query(
            `SELECT users.password_salt, users.password_hash, profile.nickname
             FROM login_users users
             JOIN account_profiles profile ON profile.username = users.username
             WHERE users.username = $1
             FOR UPDATE OF users, profile`,
            [currentUsername]
        );
        // Match password changes' user-then-session lock order before any write.
        if (!await isAccountSessionCurrent(client, req.loginSession)) {
            await client.query("ROLLBACK");
            return res.status(409).json({ success: false, message: "Your account changed. Please try again." });
        }
        if (current.rowCount !== 1) {
            await client.query("ROLLBACK");
            return res.status(404).json({ success: false, message: "Account profile not found." });
        }

        let updatedUsername = currentUsername;
        if (requestedUsername.toLowerCase() !== currentUsername.toLowerCase()) {
            await client.query(
                `INSERT INTO login_users (username, password_salt, password_hash, password_changed_at, created_at)
                 SELECT $1, password_salt, password_hash, password_changed_at, created_at
                 FROM login_users
                 WHERE username = $2`,
                [requestedUsername, currentUsername]
            );
            await client.query("UPDATE account_profiles SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE login_sessions SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE community_sessions SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE community_account_links SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE community_profiles SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE account_webauthn_users SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE account_passkeys SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE account_passkey_registration_challenges SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE account_totp SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE account_two_step_settings SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE login_mfa_send_events SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("DELETE FROM login_totp_challenges WHERE username = $1", [currentUsername]);
            await client.query("UPDATE account_email_addresses SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE account_email_preferences SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE account_language_preferences SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE account_appearance_preferences SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE account_display_format_preferences SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            // Preference-code hashes include the username, so invalidate them on rename.
            await client.query("DELETE FROM account_email_preference_pending_otps WHERE username = $1", [currentUsername]);
            await client.query("UPDATE account_email_unverified_addresses SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE account_email_send_events SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE account_phone_numbers SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            await client.query("UPDATE account_phone_send_events SET username = $1 WHERE username = $2", [requestedUsername, currentUsername]);
            // Phone OTP hashes include the old username, so invalidate rather than migrate them.
            await client.query("DELETE FROM account_phone_pending_otps WHERE username = $1", [currentUsername]);
            await client.query("DELETE FROM account_phone_send_reservations WHERE username = $1", [currentUsername]);
            await client.query("DELETE FROM login_users WHERE username = $1", [currentUsername]);
            updatedUsername = requestedUsername;
        }

        const updatedProfile = await client.query(
            `UPDATE account_profiles
             SET nickname = $1,
                 first_name = COALESCE($2, first_name),
                 last_name = COALESCE($3, last_name),
                 gender = COALESCE($4, gender),
                 birth_date = COALESCE($5::date, birth_date)
             WHERE username = $6
             RETURNING uid, username, nickname, first_name, last_name, gender,
                       to_char(birth_date, 'YYYY-MM-DD') AS birth_date`,
            [nickname || current.rows[0].nickname, firstName, lastName, gender, birthDate, updatedUsername]
        );
        await client.query("COMMIT");
        return res.status(200).json({
            success: true,
            uid: String(updatedProfile.rows[0].uid),
            username: updatedProfile.rows[0].username,
            nickname: updatedProfile.rows[0].nickname,
            firstName: updatedProfile.rows[0].first_name,
            lastName: updatedProfile.rows[0].last_name,
            gender: updatedProfile.rows[0].gender,
            birthDate: updatedProfile.rows[0].birth_date
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        if (error.code === "23505") {
            return res.status(409).json({ success: false, message: "That username is already in use." });
        }
        console.error("Account profile update failed:", error.message);
        return res.status(503).json({ success: false, message: "Unable to save your account profile right now." });
    } finally {
        if (client) client.release();
    }
});

app.post("/api/login", async (req, res) => {
    res.set("Cache-Control", "no-store");

    const username = typeof req.body?.username === "string" ? req.body.username.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!username || !password || username.length > 128 || password.length > 1024) {
        return res.status(401).json({ success: false, message: "某些数据可能不对" });
    }

    try {
        await ensureDatabaseInitialized();
        const result = await pool.query(
            `SELECT users.username, users.password_salt, users.password_hash
             FROM login_users users
             LEFT JOIN account_profiles profiles ON profiles.username = users.username
             WHERE LOWER(users.username) = LOWER($1) OR LOWER(profiles.email) = LOWER($1)
             ORDER BY (LOWER(users.username) = LOWER($1)) DESC
             LIMIT 1`,
            [username]
        );
        if (result.rowCount !== 1) {
            return res.status(401).json({ success: false, message: "某些数据可能不对" });
        }

        const { password_salt: salt, password_hash: savedHash } = result.rows[0];
        const candidateHash = await scryptAsync(password, salt, PASSWORD_KEY_LENGTH);
        const expectedHash = Buffer.from(savedHash, "hex");
        if (candidateHash.length !== expectedHash.length || !crypto.timingSafeEqual(candidateHash, expectedHash)) {
            return res.status(401).json({ success: false, message: "某些数据可能不对" });
        }

        const accountUsername = result.rows[0].username;
        let client;
        try {
            client = await pool.connect();
            await client.query("BEGIN");
            await acquireRegistrationLocks(client, [`account-authenticator:${accountUsername.toLowerCase()}`]);
            const authenticator = await client.query(
                `SELECT 1 FROM account_totp WHERE username = $1 AND enabled_at IS NOT NULL FOR UPDATE`,
                [accountUsername]
            );
            const recoveryCodes = await client.query(
                `SELECT 1 FROM account_recovery_code_sets recovery_set
                 WHERE recovery_set.username = $1 AND recovery_set.enabled_at IS NOT NULL AND recovery_set.disabled_at IS NULL
                   AND EXISTS (SELECT 1 FROM account_recovery_codes code WHERE code.username = recovery_set.username AND code.used_at IS NULL)
                 FOR UPDATE`,
                [accountUsername]
            );
            const twoStep = await client.query(
                `SELECT enabled_at FROM account_two_step_settings WHERE username = $1 FOR UPDATE`,
                [accountUsername]
            );
            if (twoStep.rows[0]?.enabled_at) {
                const [targets, passkeys] = await Promise.all([
                    getRecoveryCodeVerificationTargets(client, accountUsername),
                    client.query("SELECT credential_id, transports FROM account_passkeys WHERE username = $1 ORDER BY created_at DESC", [accountUsername])
                ]);
                const availableMethods = [];
                if (authenticator.rowCount === 1) availableMethods.push("Authenticator");
                if (recoveryCodes.rowCount === 1) availableMethods.push("Recovery code");
                if (targets.emails.length) availableMethods.push("Email");
                if (targets.phone) availableMethods.push("Phone");
                if (passkeys.rowCount) availableMethods.push("Passkey");
                if (!availableMethods.length) {
                    await client.query("COMMIT");
                    return res.status(409).json({ success: false, message: "Two-step verification is enabled but no verification method is currently available. Contact support." });
                }
                await client.query(
                    `DELETE FROM login_totp_challenges
                     WHERE (last_attempt_at IS NULL AND expires_at <= clock_timestamp())
                        OR last_attempt_at <= clock_timestamp() - ($1::double precision * INTERVAL '1 millisecond')`,
                    [AUTHENTICATOR_FAILURE_WINDOW_MS]
                );
                const recentFailures = await client.query(
                    `SELECT COALESCE(SUM(attempts), 0)::int AS attempts
                     FROM login_totp_challenges
                     WHERE username = $1
                       AND last_attempt_at > clock_timestamp() - ($2::double precision * INTERVAL '1 millisecond')`,
                    [accountUsername, AUTHENTICATOR_FAILURE_WINDOW_MS]
                );
                if (recentFailures.rows[0].attempts >= AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT) {
                    await client.query("COMMIT");
                    res.set("Retry-After", String(Math.ceil(AUTHENTICATOR_FAILURE_WINDOW_MS / 1000)));
                    return res.status(429).json({
                        success: false,
                        message: "Too many incorrect authenticator codes. Please wait before trying again."
                    });
                }

                const challengeToken = crypto.randomBytes(32).toString("hex");
                await client.query(
                    `INSERT INTO login_totp_challenges (token_hash, username, expires_at)
                     VALUES ($1, $2, clock_timestamp() + ($3::double precision * INTERVAL '1 millisecond'))`,
                    [hashSessionToken(challengeToken), accountUsername, LOGIN_TOTP_CHALLENGE_TTL_MS]
                );
                let passkeyOptions = null;
                if (passkeys.rowCount) {
                    passkeyOptions = await generateAuthenticationOptions({
                        rpID: WEBAUTHN_RP_ID,
                        timeout: 120_000,
                        userVerification: "required",
                        allowCredentials: passkeys.rows.map(passkey => ({ id: passkey.credential_id, transports: passkey.transports }))
                    });
                    await client.query(UPDATE_LOGIN_PASSKEY_CHALLENGE_SQL, [hashSessionToken(challengeToken), passkeyOptions.challenge]);
                }
                await client.query("COMMIT");
                return res.status(200).json({
                    success: true,
                    authenticatorRequired: true,
                    authenticatorAvailable: authenticator.rowCount === 1,
                    recoveryCodeAvailable: recoveryCodes.rowCount === 1,
                    availableMethods,
                    challengeToken,
                    passkeyOptions,
                    expiresInSeconds: LOGIN_TOTP_CHALLENGE_TTL_MS / 1000
                });
            }

            await client.query("DELETE FROM login_sessions WHERE expires_at <= clock_timestamp()");
            const sessionToken = crypto.randomBytes(32).toString("hex");
            const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
            await client.query(
                `INSERT INTO login_sessions (token_hash, username, expires_at, user_agent)
                 VALUES ($1, $2, $3, $4)`,
                [hashSessionToken(sessionToken), accountUsername, expiresAt, getSessionUserAgent(req)]
            );
            await client.query("COMMIT");

            setSessionCookie(res, sessionToken);
            return res.status(200).json({
                success: true,
                message: "Login success",
                expiresAt
            });
        } catch (error) {
            if (client) await client.query("ROLLBACK").catch(() => {});
            throw error;
        } finally {
            if (client) client.release();
        }
    } catch (error) {
        console.error("Login request failed:", error.message);
        return res.status(503).json({ success: false, message: "登录服务暂时不可用，请稍后重试。" });
    }
});

app.post("/api/login/send-mfa-code", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const token = typeof req.body?.challengeToken === "string" && /^[a-f0-9]{64}$/i.test(req.body.challengeToken) ? req.body.challengeToken : "";
    const method = String(req.body?.method || "").toLowerCase();
    if (!token || !["email", "phone"].includes(method)) return res.status(400).json({ success: false, message: "Choose a valid challenge and verification method." });
    let codeHash, destination;
    try {
        const code = generateAlphaNumericCode();
        const ipHash = hmacRegistrationValue(`login-mfa-ip:${getClientIp(req)}`);
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            const challenge = await client.query("SELECT username FROM login_totp_challenges WHERE token_hash=$1 AND expires_at>NOW() AND attempts<$2 FOR UPDATE", [hashSessionToken(token), AUTHENTICATOR_ATTEMPT_LIMIT]);
            if (!challenge.rowCount) { await client.query("ROLLBACK"); return res.status(401).json({ success: false, restartLogin: true, message: "Sign in again to continue." }); }
            const username = challenge.rows[0].username;
            const gate = await client.query("SELECT 1 FROM account_two_step_settings WHERE username=$1 AND enabled_at IS NOT NULL", [username]);
            if (!gate.rowCount) { await client.query("ROLLBACK"); return res.status(401).json({ success: false, restartLogin: true, message: "This login challenge is no longer active." }); }
            const targets = await getRecoveryCodeVerificationTargets(client, username);
            destination = method === "email" ? targets.emails[0] : targets.phone;
            if (!destination) { await client.query("ROLLBACK"); return res.status(409).json({ success: false, message: "This verification method is no longer available." }); }
            const destHash = hmacRegistrationValue(`login-mfa-target:${method}:${destination.toLowerCase()}`);
            const limits = await client.query(`SELECT COUNT(*) FILTER(WHERE username=$1 AND created_at>NOW()-INTERVAL '1 hour') AS account, MAX(created_at) FILTER(WHERE username=$1) AS account_last, COUNT(*) FILTER(WHERE destination_hash=$2 AND created_at>NOW()-INTERVAL '1 hour') AS destination, MAX(created_at) FILTER(WHERE destination_hash=$2) AS destination_last, COUNT(*) FILTER(WHERE ip_hash=$3 AND created_at>NOW()-INTERVAL '1 hour') AS ip FROM login_mfa_send_events`, [username,destHash,ipHash]);
            const row=limits.rows[0];
            if ([row.account_last,row.destination_last].some(t=>t&&Date.now()-new Date(t).getTime()<60000)||Number(row.account)>=5||Number(row.destination)>=5||Number(row.ip)>=20) { await client.query("ROLLBACK"); return res.status(429).json({success:false,message:"Please wait before requesting another verification code."}); }
            await client.query("DELETE FROM login_mfa_send_events WHERE created_at<NOW()-INTERVAL '2 days'");
            codeHash=hmacRegistrationValue(`login-mfa-code:${username.toLowerCase()}:${hashSessionToken(token)}:${method}:${destination.toLowerCase()}:${code}`);
            await client.query("INSERT INTO login_mfa_send_events(username,destination_hash,ip_hash) VALUES($1,$2,$3)",[username,destHash,ipHash]);
            await client.query("UPDATE login_totp_challenges SET selected_method=$2, selected_destination_hash=$3, code_hash=$4, code_expires_at=NOW()+INTERVAL '5 minutes' WHERE token_hash=$1",[hashSessionToken(token),method,destHash,codeHash]);
            await client.query("COMMIT");
        } catch(error){await client.query("ROLLBACK").catch(()=>{});throw error;} finally{client.release();}
        if(method==="email") {const apiKey=(process.env.RESEND_API_KEY||"").trim(),from=(process.env.RESEND_FROM_EMAIL||"").trim();if(!apiKey||!from)throw new Error("Email unavailable");const {Resend}=await import("resend");const sent=await new Resend(apiKey).emails.send({from,to:[destination],subject:"Your SpecialGo sign-in verification code",text:`Your SpecialGo sign-in code is ${code}. It expires in 5 minutes. Do not share it.`,html:`<p>Your SpecialGo sign-in code is:</p><p style="font-size:24px;font-weight:700;letter-spacing:4px">${code}</p><p>This code expires in 5 minutes. Do not share it.</p>`});if(sent?.error)throw new Error("Email delivery failed");}
        else {const key=process.env.TEXTBELT_API_KEY;if(!key)throw new Error("Phone unavailable");const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),10000);try{const response=await fetch("https://textbelt.com/text",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({phone:destination,message:`SpecialGo sign-in code: ${code}. Expires in 5 minutes.`,key}),signal:controller.signal});const result=await response.json();if(!response.ok||result?.success!==true)throw new Error("SMS delivery failed");}finally{clearTimeout(timeout);}}
        return res.json({success:true,expiresInSeconds:300});
    } catch(error) {if(codeHash)await pool.query("UPDATE login_totp_challenges SET code_expires_at=NOW() WHERE token_hash=$1 AND code_hash=$2",[hashSessionToken(token),codeHash]).catch(()=>{});console.error("Login MFA code delivery failed:",method,error.name);return res.status(503).json({success:false,message:"Unable to send the verification code right now."});}
});

app.post("/api/login/passkey-options", async (req,res)=>{
    res.set("Cache-Control","no-store");
    const token=typeof req.body?.challengeToken==="string"&&/^[a-f0-9]{64}$/i.test(req.body.challengeToken)?req.body.challengeToken:"";
    if(!token)return res.status(400).json({success:false,message:"Invalid login challenge."});
    try{
        const challengeHash=hashSessionToken(token);const pending=await pool.query(`SELECT challenge.username FROM login_totp_challenges challenge JOIN account_two_step_settings setting ON setting.username=challenge.username AND setting.enabled_at IS NOT NULL WHERE challenge.token_hash=$1 AND challenge.expires_at>NOW() AND challenge.attempts<$2`,[challengeHash,AUTHENTICATOR_ATTEMPT_LIMIT]);
        if(!pending.rowCount)return res.status(401).json({success:false,restartLogin:true,message:"Sign in again to continue."});
        const username=pending.rows[0].username;const passkeys=await pool.query("SELECT credential_id,transports FROM account_passkeys WHERE username=$1",[username]);
        if(!passkeys.rowCount)return res.status(409).json({success:false,message:"No passkey is available for this account."});
        const options=await generateAuthenticationOptions({rpID:WEBAUTHN_RP_ID,timeout:120000,userVerification:"required",allowCredentials:passkeys.rows.map(row=>({id:row.credential_id,transports:row.transports}))});
        const updated=await pool.query(UPDATE_LOGIN_PASSKEY_CHALLENGE_SQL,[challengeHash,options.challenge]);
        if(!updated.rowCount)return res.status(401).json({success:false,restartLogin:true,message:"Sign in again to continue."});
        return res.json({success:true,options});
    }catch(error){console.error("Login passkey options failed:",error.name);return res.status(503).json({success:false,message:"Unable to start passkey verification right now."});}
});

app.post("/api/login/verify-authenticator", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const token = typeof req.body?.challengeToken === "string" && /^[a-f0-9]{64}$/i.test(req.body.challengeToken) ? req.body.challengeToken : "";
    let method = typeof req.body?.method === "string" ? req.body.method : "";
    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    const assertion = req.body?.assertion;
    if (!token) return res.status(400).json({ success: false, message: "Enter a valid verification challenge." });
    if (!method) method = normalizeAuthenticatorCode(code) ? "Authenticator" : "Recovery code";
    if (!["Authenticator", "Recovery code", "Email", "Phone", "Passkey"].includes(method)) return res.status(400).json({ success: false, message: "Choose an available verification method." });
    if (method === "Passkey" && (!assertion || assertion.type !== "public-key" || typeof assertion.id !== "string" || assertion.id !== assertion.rawId || typeof assertion.response?.clientDataJSON !== "string" || typeof assertion.response?.authenticatorData !== "string" || typeof assertion.response?.signature !== "string")) return res.status(400).json({ success: false, message: "The passkey response is incomplete." });
    if (method !== "Passkey" && !code) return res.status(400).json({ success: false, message: "Enter the verification code." });
    const challengeHash = hashSessionToken(token);
    let client;
    try {
        await ensureDatabaseInitialized();
        client = await pool.connect();
        await client.query("BEGIN");
        const result = await client.query(
            `SELECT challenge.username, challenge.attempts, challenge.selected_method, challenge.selected_destination_hash,
                    challenge.code_hash, challenge.code_expires_at, challenge.webauthn_challenge,
                    authenticator.secret_ciphertext, authenticator.secret_iv, authenticator.secret_tag,
                    authenticator.enabled_at AS authenticator_enabled_at, authenticator.last_used_step,
                    recovery_set.enabled_at AS recovery_enabled_at, recovery_set.disabled_at AS recovery_disabled_at
             FROM login_totp_challenges challenge
             JOIN account_two_step_settings setting ON setting.username=challenge.username AND setting.enabled_at IS NOT NULL
             LEFT JOIN account_totp authenticator ON authenticator.username=challenge.username
             LEFT JOIN account_recovery_code_sets recovery_set ON recovery_set.username=challenge.username
             WHERE challenge.token_hash=$1 AND challenge.expires_at>clock_timestamp() AND challenge.attempts<$2
             FOR UPDATE OF challenge`, [challengeHash, AUTHENTICATOR_ATTEMPT_LIMIT]);
        if (!result.rowCount) { await client.query("ROLLBACK"); return res.status(401).json({ success: false, restartLogin: true, message: "The login verification challenge expired. Sign in again." }); }
        const row=result.rows[0], username=row.username;
        const recent=await client.query(`SELECT COALESCE(SUM(attempts),0)::int AS attempts FROM login_totp_challenges WHERE username=$1 AND last_attempt_at>clock_timestamp()-($2::double precision*INTERVAL '1 millisecond')`,[username,AUTHENTICATOR_FAILURE_WINDOW_MS]);
        if(Number(recent.rows[0].attempts)>=AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT){await client.query("COMMIT");res.set("Retry-After",String(Math.ceil(AUTHENTICATOR_FAILURE_WINDOW_MS/1000)));return res.status(429).json({success:false,message:"Too many incorrect verification attempts. Please wait."});}
        let verified=false, matchedStep=null, newCounter=null, credentialId=null;
        if(method==="Authenticator"&&row.authenticator_enabled_at&&/^\d{6}$/.test(code)){
            const step=findMatchingTotpStep(decryptAuthenticatorSecret(row),code,Date.now(),1);
            const last=row.last_used_step===null?null:Number(row.last_used_step);
            verified=step!==null&&(last===null||step>last); matchedStep=verified?step:null;
        } else if(method==="Recovery code"&&row.recovery_enabled_at&&!row.recovery_disabled_at){
            const normalized=normalizeRecoveryCode(code); if(normalized){const hash=hashRecoveryCode(username,normalized);const found=await client.query("SELECT id FROM account_recovery_codes WHERE username=$1 AND code_hash=$2 AND used_at IS NULL LIMIT 1 FOR UPDATE",[username,hash]);if(found.rowCount){const used=await client.query("UPDATE account_recovery_codes SET used_at=clock_timestamp() WHERE id=$1 AND used_at IS NULL RETURNING id",[found.rows[0].id]);verified=used.rowCount===1;}}
        } else if((method==="Email"||method==="Phone")&&row.selected_method===method.toLowerCase()&&row.code_hash&&row.code_expires_at&&new Date(row.code_expires_at).getTime()>Date.now()){
            const targets=await getRecoveryCodeVerificationTargets(client,username);
            const candidates=method==="Email"?targets.emails.map(email=>[method.toLowerCase(),email]):(targets.phone?[[method.toLowerCase(),targets.phone]]:[]);
            for(const [kind,destination] of candidates){const destinationHash=hmacRegistrationValue(`login-mfa-target:${kind}:${destination.toLowerCase()}`);if(!safeHexEqual(destinationHash,row.selected_destination_hash))continue;const expected=hmacRegistrationValue(`login-mfa-code:${username.toLowerCase()}:${challengeHash}:${kind}:${destination.toLowerCase()}:${code.toUpperCase()}`);verified=safeHexEqual(expected,row.code_hash);if(verified)break;}
        } else if(method==="Passkey"&&row.selected_method==="passkey"&&row.webauthn_challenge){
            const stored=await client.query("SELECT credential_id,public_key,counter,transports FROM account_passkeys WHERE username=$1 AND credential_id=$2 LIMIT 1 FOR UPDATE",[username,assertion.id]);
            if(stored.rowCount){try{const auth=await verifyAuthenticationResponse({response:assertion,expectedChallenge:row.webauthn_challenge,expectedOrigin:WEBAUTHN_AUTHENTICATION_ORIGINS,expectedRPID:WEBAUTHN_RP_ID,credential:{id:stored.rows[0].credential_id,publicKey:new Uint8Array(stored.rows[0].public_key),counter:Number(stored.rows[0].counter),transports:stored.rows[0].transports},requireUserVerification:true});if(auth.verified&&auth.authenticationInfo?.userVerified){verified=true;newCounter=auth.authenticationInfo.newCounter;credentialId=stored.rows[0].credential_id;}}catch(error){console.warn("Login passkey response rejected:",error.message);}}
        }
        if(!verified){await client.query("UPDATE login_totp_challenges SET attempts=attempts+1,last_attempt_at=clock_timestamp() WHERE token_hash=$1",[challengeHash]);await client.query("COMMIT");return res.status(401).json({success:false,message:"The verification code or passkey is invalid, expired, or already used."});}
        if(matchedStep!==null)await client.query("UPDATE account_totp SET last_used_step=$2 WHERE username=$1",[username,matchedStep]);
        if(credentialId)await client.query("UPDATE account_passkeys SET counter=$1 WHERE username=$2 AND credential_id=$3",[newCounter,username,credentialId]);
        await client.query("DELETE FROM login_totp_challenges WHERE token_hash=$1",[challengeHash]);
        const sessionToken=crypto.randomBytes(32).toString("hex"),expiresAt=new Date(Date.now()+SESSION_TTL_MS).toISOString();
        await client.query("DELETE FROM login_sessions WHERE expires_at<=clock_timestamp()");
        await client.query("INSERT INTO login_sessions(token_hash,username,expires_at,user_agent) VALUES($1,$2,$3,$4)",[hashSessionToken(sessionToken),username,expiresAt,getSessionUserAgent(req)]);
        await client.query("COMMIT");setSessionCookie(res,sessionToken);return res.json({success:true,message:"Login success",expiresAt});
    } catch(error){if(client)await client.query("ROLLBACK").catch(()=>{});console.error("Login MFA verification failed:",error.name);return res.status(503).json({success:false,message:"Unable to verify your sign-in method right now."});} finally{if(client)client.release();}
});

app.post("/api/register/send-code", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const email = normalizeRegistrationEmail(req.body?.email);
    if (!email) {
        return res.status(400).json({ success: false, message: "Please enter a valid email address." });
    }

    const apiKey = (process.env.RESEND_API_KEY || "").trim();
    const fromEmail = (process.env.RESEND_FROM_EMAIL || "").trim();
    if (!apiKey || !fromEmail) {
        return res.status(503).json({ success: false, message: "Email verification is not configured yet." });
    }

    let code;
    let codeHash;
    try {
        getRegistrationHmacSecret();
        const ipAddress = req.ip || req.socket.remoteAddress || "unknown";
        const ipHash = hmacRegistrationValue(`registration-ip:${ipAddress}`);
        code = generateAlphaNumericCode();
        codeHash = hmacRegistrationValue(`registration-email-code:${email}:${code}`);

        await ensureDatabaseInitialized();
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            await acquireRegistrationLocks(client, [`registration-email:${email}`, `registration-ip:${ipHash}`]);

            const existingEmail = await client.query(
                `SELECT 1 FROM account_profiles WHERE LOWER(email) = LOWER($1)
                 UNION ALL
                 SELECT 1 FROM account_email_addresses WHERE LOWER(email) = LOWER($1)
                 UNION ALL
                 SELECT 1 FROM login_users WHERE LOWER(username) = LOWER($1)
                 LIMIT 1`,
                [email]
            );
            if (existingEmail.rowCount > 0) {
                await client.query("ROLLBACK");
                return res.status(409).json({
                    success: false,
                    message: "An account already exists for this email. Please sign in or use Account recovery."
                });
            }

            const emailRate = await client.query(
                `SELECT COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '1 hour') AS hourly_count,
                        MAX(created_at) AS latest_at
                 FROM registration_email_send_events
                 WHERE email = $1`,
                [email]
            );
            const emailCount = Number(emailRate.rows[0].hourly_count);
            const latestAt = emailRate.rows[0].latest_at;
            const coolingDown = latestAt && Date.now() - new Date(latestAt).getTime() < 60_000;
            const ipRate = await client.query(
                `SELECT COUNT(*) AS hourly_count
                 FROM registration_email_send_events
                 WHERE ip_hash = $1 AND created_at >= NOW() - INTERVAL '1 hour'`,
                [ipHash]
            );

            if (coolingDown || emailCount >= 5 || Number(ipRate.rows[0].hourly_count) >= 20) {
                await client.query("ROLLBACK");
                return res.status(429).json({ success: false, message: "Too many requests. Please try again later." });
            }

            await client.query("DELETE FROM registration_email_send_events WHERE created_at < NOW() - INTERVAL '2 days'");
            await client.query("DELETE FROM registration_email_tickets WHERE expires_at <= NOW() OR consumed_at IS NOT NULL");
            await client.query("DELETE FROM registration_email_challenges WHERE expires_at <= NOW() OR consumed_at IS NOT NULL");
            await client.query("DELETE FROM registration_email_tickets WHERE email = $1 AND consumed_at IS NULL", [email]);
            await client.query(
                `INSERT INTO registration_email_send_events (email, ip_hash)
                 VALUES ($1, $2)`,
                [email, ipHash]
            );
            await client.query(
                `INSERT INTO registration_email_challenges (email, code_hash, attempts, created_at, expires_at, consumed_at)
                 VALUES ($1, $2, 0, NOW(), NOW() + ($3::double precision * INTERVAL '1 millisecond'), NULL)
                 ON CONFLICT (email) DO UPDATE SET
                    code_hash = EXCLUDED.code_hash,
                    attempts = 0,
                    created_at = NOW(),
                    expires_at = EXCLUDED.expires_at,
                    consumed_at = NULL`,
                [email, codeHash, REGISTRATION_CODE_TTL_MS]
            );
            await client.query("COMMIT");
        } catch (error) {
            await client.query("ROLLBACK").catch(() => {});
            throw error;
        } finally {
            client.release();
        }

        const { Resend } = await import("resend");
        const resend = new Resend(apiKey);
        const result = await resend.emails.send({
            from: fromEmail,
            to: [email],
            subject: "Your SpecialGo verification code",
            text: `Your SpecialGo verification code is ${code}. It expires in 10 minutes. If you did not request this code, you can ignore this email.`,
            html: `<p>Your SpecialGo verification code is:</p><p style="font-size:24px;font-weight:700;letter-spacing:4px">${code}</p><p>This code expires in 10 minutes. If you did not request it, you can ignore this email.</p>`
        });
        if (result?.error) {
            await pool.query(
                `UPDATE registration_email_challenges
                 SET consumed_at = NOW(), expires_at = NOW()
                 WHERE email = $1 AND code_hash = $2`,
                [email, codeHash]
            );
            console.error("Registration verification email was rejected by Resend:", result.error.message || "Unknown Resend error");
            return res.status(503).json({ success: false, message: "Unable to send the verification email right now. Please try later." });
        }

        return res.status(200).json({ success: true, message: "If the address can receive mail, a verification code has been sent." });
    } catch (error) {
        if (codeHash) {
            await pool.query(
                `UPDATE registration_email_challenges
                 SET consumed_at = NOW(), expires_at = NOW()
                 WHERE email = $1 AND code_hash = $2`,
                [email, codeHash]
            ).catch(() => {});
        }
        console.error("Registration verification email request failed:", error.message);
        return res.status(503).json({ success: false, message: "Email verification is temporarily unavailable. Please try again later." });
    }
});

app.post("/api/register/verify-code", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const email = normalizeRegistrationEmail(req.body?.email);
    const code = typeof req.body?.code === "string" ? req.body.code.trim().toUpperCase() : "";
    if (!email || !/^[A-Z0-9]{5}$/.test(code)) {
        return res.status(400).json({ success: false, message: "The email or verification code is invalid." });
    }

    try {
        getRegistrationHmacSecret();
        await ensureDatabaseInitialized();
        const client = await pool.connect();
        const registrationToken = crypto.randomBytes(32).toString("hex");
        const codeHash = hmacRegistrationValue(`registration-email-code:${email}:${code}`);
        const tokenHash = hmacRegistrationValue(`registration-ticket:${registrationToken}`);
        try {
            await client.query("BEGIN");
            await acquireRegistrationLocks(client, [`registration-email:${email}`]);
            const challengeResult = await client.query(
                `SELECT code_hash, attempts
                 FROM registration_email_challenges
                 WHERE email = $1 AND expires_at > NOW() AND consumed_at IS NULL
                   AND attempts < $2
                 FOR UPDATE`,
                [email, REGISTRATION_CODE_ATTEMPT_LIMIT]
            );
            if (challengeResult.rowCount !== 1) {
                await client.query("COMMIT");
                return res.status(400).json({ success: false, message: "The email or verification code is invalid or expired." });
            }

            if (!safeHexEqual(challengeResult.rows[0].code_hash, codeHash)) {
                await client.query(
                    `UPDATE registration_email_challenges
                     SET attempts = attempts + 1
                     WHERE email = $1`,
                    [email]
                );
                await client.query("COMMIT");
                return res.status(400).json({ success: false, message: "The email or verification code is invalid or expired." });
            }

            await client.query(
                `UPDATE registration_email_challenges
                 SET consumed_at = NOW()
                 WHERE email = $1`,
                [email]
            );
            await client.query("DELETE FROM registration_email_tickets WHERE expires_at <= NOW() OR consumed_at IS NOT NULL");
            await client.query(
                `INSERT INTO registration_email_tickets (token_hash, email, expires_at)
                 VALUES ($1, $2, NOW() + ($3::double precision * INTERVAL '1 millisecond'))`,
                [tokenHash, email, REGISTRATION_TICKET_TTL_MS]
            );
            await client.query("COMMIT");
            return res.status(200).json({
                success: true,
                message: "Email verified.",
                registrationToken,
                expiresInSeconds: REGISTRATION_TICKET_TTL_MS / 1000
            });
        } catch (error) {
            await client.query("ROLLBACK").catch(() => {});
            throw error;
        } finally {
            client.release();
        }
    } catch (error) {
        console.error("Registration verification check failed:", error.message);
        return res.status(503).json({ success: false, message: "Email verification is temporarily unavailable. Please try again later." });
    }
});

app.post("/api/register/complete", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const registrationToken = typeof req.body?.registrationToken === "string"
        ? req.body.registrationToken.trim()
        : "";
    const firstName = normalizeRegistrationName(req.body?.firstName);
    const lastName = normalizeRegistrationName(req.body?.lastName);
    const birthDate = normalizeRegistrationBirthDate(req.body?.birthDate, req.body?.timezoneOffsetMinutes);
    const gender = typeof req.body?.gender === "string" ? req.body.gender : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";

    if (!/^[a-f0-9]{64}$/i.test(registrationToken)) {
        return res.status(400).json({ success: false, message: "Email verification has expired. Please verify your email again." });
    }
    if (!firstName || !lastName || !birthDate || !["male", "female", "prefer-not-to-say"].includes(gender)) {
        return res.status(400).json({ success: false, message: "Please check your name, date of birth, and gender." });
    }
    if (!password.trim() || password.length < 8 || password.length > 1024) {
        return res.status(400).json({ success: false, message: "Password must be between 8 and 1024 characters." });
    }

    let client;
    try {
        const tokenHash = hmacRegistrationValue(`registration-ticket:${registrationToken}`);
        await ensureDatabaseInitialized();
        const activeTicket = await pool.query(
            `SELECT email
             FROM registration_email_tickets
             WHERE token_hash = $1 AND expires_at > NOW() AND consumed_at IS NULL
             LIMIT 1`,
            [tokenHash]
        );
        if (activeTicket.rowCount !== 1) {
            return res.status(400).json({ success: false, message: "Email verification has expired. Please verify your email again." });
        }

        const email = activeTicket.rows[0].email;
        const { salt, hash } = await createPasswordHash(password);
        const nickname = `${firstName} ${lastName}`;
        client = await pool.connect();
        await client.query("BEGIN");

        const ticketResult = await client.query(
            `SELECT email
             FROM registration_email_tickets
             WHERE token_hash = $1 AND expires_at > NOW() AND consumed_at IS NULL
             FOR UPDATE`,
            [tokenHash]
        );
        if (ticketResult.rowCount !== 1 || ticketResult.rows[0].email !== email) {
            await client.query("ROLLBACK");
            return res.status(400).json({ success: false, message: "Email verification has expired. Please verify your email again." });
        }

        await acquireRegistrationLocks(client, [`registration-email:${email}`, "registration-uid-allocation"]);
        const existingEmail = await client.query(
            `SELECT 1 FROM account_profiles WHERE LOWER(email) = LOWER($1)
             UNION ALL
             SELECT 1 FROM account_email_addresses WHERE LOWER(email) = LOWER($1)
             UNION ALL
             SELECT 1 FROM login_users WHERE LOWER(username) = LOWER($1)
             LIMIT 1`,
            [email]
        );
        if (existingEmail.rowCount > 0) {
            await client.query(
                "UPDATE registration_email_tickets SET consumed_at = NOW() WHERE token_hash = $1 AND consumed_at IS NULL",
                [tokenHash]
            );
            await client.query("COMMIT");
            return res.status(409).json({
                success: false,
                message: "An account already exists for this email. Please sign in or use Account recovery."
            });
        }

        let username = "";
        for (let attempt = 0; attempt < 20; attempt += 1) {
            const candidate = generateRegistrationUsername(firstName, lastName);
            const insertedUser = await client.query(
                `INSERT INTO login_users (username, password_salt, password_hash)
                 VALUES ($1, $2, $3)
                 ON CONFLICT DO NOTHING
                 RETURNING username`,
                [candidate, salt, hash]
            );
            if (insertedUser.rowCount === 1) {
                username = insertedUser.rows[0].username;
                break;
            }
        }
        if (!username) throw new Error("Could not generate a unique registration username.");

        const uid = await getNextReusableRegistrationUid(client);
        await client.query(
            `INSERT INTO account_profiles (uid, username, email, first_name, last_name, nickname, birth_date, gender)
             VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8)`,
            [uid, username, email, firstName, lastName, nickname, birthDate, gender]
        );
        await client.query(
            `INSERT INTO account_email_preferences
                (username, email, use_for_account_verification, verification_state, receive_security_notifications)
             VALUES ($1, LOWER($2), TRUE, 'enabled', TRUE)
             ON CONFLICT DO NOTHING`,
            [username, email]
        );
        const sessionToken = crypto.randomBytes(32).toString("hex");
        const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
        const handoffCode = crypto.randomBytes(32).toString("hex");
        const handoffExpiresAt = new Date(Date.now() + SESSION_HANDOFF_TTL_MS).toISOString();
        await client.query(
            `INSERT INTO login_sessions (token_hash, username, expires_at, user_agent)
             VALUES ($1, $2, $3, $4)`,
            [hashSessionToken(sessionToken), username, expiresAt, getSessionUserAgent(req)]
        );
        await client.query(
            `INSERT INTO login_session_handoffs (handoff_token_hash, session_token_hash, expires_at)
             VALUES ($1, $2, $3)`,
            [hashSessionToken(handoffCode), hashSessionToken(sessionToken), handoffExpiresAt]
        );
        const consumedTicket = await client.query(
            `UPDATE registration_email_tickets
             SET consumed_at = NOW()
             WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > NOW()
             RETURNING token_hash`,
            [tokenHash]
        );
        if (consumedTicket.rowCount !== 1) throw new Error("Registration ticket expired while the account was being created.");

        await client.query("COMMIT");
        setSessionCookie(res, sessionToken);
        return res.status(201).json({
            success: true,
            message: "Account created successfully.",
            handoffCode,
            expiresAt
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        if (error.code === "23505") {
            return res.status(409).json({ success: false, message: "An account already exists for this email. Please sign in or use Account recovery." });
        }
        console.error("Registration completion failed:", error.message);
        return res.status(503).json({ success: false, message: "We could not create your account right now. Please try again later." });
    } finally {
        if (client) client.release();
    }
});

const PORT = process.env.PORT || 10000;
app.get("/api/community/session", requireCommunitySession, (req, res) => {
    return res.status(200).json({
        success: true,
        username: req.communitySession.username,
        communityRegistered: req.communitySession.community_registered === true,
        expiresAt: req.communitySession.expires_at
    });
});

app.post("/api/community/register", requireCommunitySession, async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (req.body?.confirm !== true) {
        return res.status(400).json({ success: false, message: "Confirm the SpecialGo account to register for Community." });
    }
    const selectedProfileFields = normalizeCommunityConnectionFields(req.body?.selectedProfileFields);
    if (selectedProfileFields === null) {
        return res.status(400).json({ success: false, message: "The selected Community profile fields are invalid." });
    }
    let client;
    try {
        client = await pool.connect();
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await lockAvatarReferences(client);
        const linked = await client.query(
            `INSERT INTO community_account_links (username, link_method)
             VALUES ($1, 'explicit_confirmation')
             ON CONFLICT (username) DO NOTHING
             RETURNING username`,
            [req.communitySession.username]
        );
        if (linked.rowCount === 1) {
            await client.query(
                `UPDATE community_account_links
                 SET selected_profile_fields = $2
                 WHERE username = $1`,
                [req.communitySession.username, selectedProfileFields]
            );
            const profileCreated = await importCommunityProfileFields(client, req.communitySession.username, selectedProfileFields);
            if (!profileCreated) throw new Error("The SpecialGo account profile was not found during Community connection.");
            await client.query(
                `UPDATE community_account_links
                 SET initial_profile_synced_at = NOW()
                 WHERE username = $1`,
                [req.communitySession.username]
            );
        }
        await client.query("COMMIT");
        return res.status(200).json({
            success: true,
            username: req.communitySession.username,
            communityRegistered: true,
            importedFields: linked.rowCount === 1 ? selectedProfileFields : []
        });
    } catch (error) {
        if (client) await client.query("ROLLBACK").catch(() => {});
        console.error("Community registration failed:", error.message);
        return res.status(503).json({ success: false, message: "Community registration is temporarily unavailable. Please try again." });
    } finally {
        if (client) client.release();
    }
});

app.get("/api/community/community-page", requireRegisteredCommunitySession, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const pagePath = path.resolve(__dirname, "_protected/community.html");
        const html = await fs.readFile(pagePath, "utf8");
        return res.status(200).type("html").send(html);
    } catch (error) {
        console.error("Protected community page could not be read:", error.message);
        return res.status(503).json({ success: false, message: "Community page is temporarily unavailable." });
    }
});

app.get("/api/community-page", requireRegisteredCommunitySession, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const pagePath = path.resolve(__dirname, "_protected/community.html");
        const html = await fs.readFile(pagePath, "utf8");
        return res.status(200).type("html").send(html);
    } catch (error) {
        console.error("Protected community page could not be read:", error.message);
        return res.status(503).json({ success: false, message: "Community page is temporarily unavailable." });
    }
});

async function startServer() {
    if (process.env.RUN_AVATAR_DB_MIGRATION === "001_account_avatar") {
        await ensureDatabaseInitialized();
        const migrationPath = path.join(__dirname, "migrations", "001_account_avatar.sql");
        const migrationSql = await fs.readFile(migrationPath, "utf8");
        await pool.query(migrationSql);
        console.log("Avatar database migration 001 applied.");
    }

    app.listen(PORT, "0.0.0.0", () => {
        console.log(`API running on port ${PORT}`);
        ensureDatabaseInitialized()
            .then(() => console.log("Database schema ready."))
            .catch(error => console.error("Database initialization failed:", error.message));
    });
}

startServer().catch(error => {
    console.error("API startup failed:", error.message);
    process.exit(1);
});
// Avatar schema migration is opt-in and must never run during an ordinary deployment.
// Set RUN_AVATAR_DB_MIGRATION to the exact migration filename to apply it once.
// Clear the flag immediately after verifying the migration.
