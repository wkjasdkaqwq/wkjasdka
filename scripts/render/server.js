const express = require("express");
const fs = require("fs/promises");
const path = require("path");
const cors = require("cors");
const { Pool } = require("pg");
const crypto = require("crypto");
const { promisify } = require("util");

const app = express();
const pool = new Pool({
    connectionString: process.env.DATABASE_URL
});
const scryptAsync = promisify(crypto.scrypt);
const PASSWORD_KEY_LENGTH = 64;

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const REGISTRATION_CODE_TTL_MS = 10 * 60 * 1000;
const REGISTRATION_TICKET_TTL_MS = 30 * 60 * 1000;
const REGISTRATION_CODE_ATTEMPT_LIMIT = 5;
const REGISTRATION_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const REGISTRATION_CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const REGISTRATION_CODE_DIGITS = "23456789";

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

function safeHexEqual(left, right) {
    if (typeof left !== "string" || typeof right !== "string"
        || !/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) {
        return false;
    }
    return crypto.timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function generateRegistrationCode() {
    const characters = [
        REGISTRATION_CODE_LETTERS[crypto.randomInt(REGISTRATION_CODE_LETTERS.length)],
        REGISTRATION_CODE_DIGITS[crypto.randomInt(REGISTRATION_CODE_DIGITS.length)]
    ];
    while (characters.length < 5) {
        characters.push(REGISTRATION_CODE_ALPHABET[crypto.randomInt(REGISTRATION_CODE_ALPHABET.length)]);
    }
    for (let index = characters.length - 1; index > 0; index -= 1) {
        const swapIndex = crypto.randomInt(index + 1);
        [characters[index], characters[swapIndex]] = [characters[swapIndex], characters[index]];
    }
    return characters.join("");
}

function normalizeRegistrationEmail(value) {
    if (typeof value !== "string") return "";
    const email = value.trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
    return email;
}

async function acquireRegistrationLocks(client, keys) {
    for (const key of [...new Set(keys)].sort()) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
    }
}

app.use(express.json({ limit: "10kb" }));
app.set("trust proxy", 1);
app.use(cors({
    origin: [
        "https://wkjasdkaqwq.github.io",
        "https://wkjasdka.net",
        "https://liuyanlin.wkjasdka.net",
        "https://about.wkjasdka.net",
        "https://specialgo.net"
    ],
    methods: ["GET", "POST", "PUT", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"]
}));

async function createPasswordHash(password) {
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = await scryptAsync(password, salt, PASSWORD_KEY_LENGTH);
    return { salt, hash: hash.toString("hex") };
}

function hashSessionToken(token) {
    return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

async function requireSession(req, res, next) {
    res.set("Cache-Control", "no-store");
    const match = (req.get("Authorization") || "").match(/^Bearer ([a-f0-9]{64})$/i);
    if (!match) {
        return res.status(401).json({ success: false, message: "Unauthenticated" });
    }

    try {
        await ensureDatabaseInitialized();
        const result = await pool.query(
            `SELECT u.username, s.expires_at
             FROM login_sessions s
             JOIN login_users u ON u.username = s.username
             WHERE s.token_hash = $1 AND s.expires_at > NOW()
             LIMIT 1`,
            [hashSessionToken(match[1])]
        );
        if (result.rowCount !== 1) {
            return res.status(401).json({ success: false, message: "Unauthenticated" });
        }

        req.loginSession = result.rows[0];
        return next();
    } catch (error) {
        console.error("Session validation failed:", error.message);
        return res.status(503).json({ success: false, message: "登录服务暂时不可用，请稍后重试。" });
    }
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
        CREATE UNIQUE INDEX IF NOT EXISTS login_users_username_case_insensitive_idx
        ON login_users (LOWER(username))
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS login_sessions (
            token_hash TEXT PRIMARY KEY,
            username TEXT NOT NULL REFERENCES login_users(username) ON DELETE CASCADE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            expires_at TIMESTAMPTZ NOT NULL
        )
    `);

    await pool.query(`
        CREATE INDEX IF NOT EXISTS login_sessions_expires_at_idx
        ON login_sessions (expires_at)
    `);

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
            "SELECT username, password_salt, password_hash FROM login_users WHERE LOWER(username) = LOWER($1)",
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

        await pool.query("DELETE FROM login_sessions WHERE expires_at <= NOW()");
        const sessionToken = crypto.randomBytes(32).toString("hex");
        const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
        await pool.query(
            `INSERT INTO login_sessions (token_hash, username, expires_at)
             VALUES ($1, $2, $3)`,
            [hashSessionToken(sessionToken), result.rows[0].username, expiresAt]
        );

        return res.status(200).json({
            success: true,
            message: "Login success",
            sessionToken,
            expiresAt
        });
    } catch (error) {
        console.error("Login request failed:", error.message);
        return res.status(503).json({ success: false, message: "登录服务暂时不可用，请稍后重试。" });
    }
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
        code = generateRegistrationCode();
        codeHash = hmacRegistrationValue(`registration-email-code:${email}:${code}`);

        await ensureDatabaseInitialized();
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            await acquireRegistrationLocks(client, [`registration-email:${email}`, `registration-ip:${ipHash}`]);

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

const PORT = process.env.PORT || 10000;
app.get("/api/community-page", requireSession, async (req, res) => {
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

app.listen(PORT, "0.0.0.0", () => {
    console.log(`API running on port ${PORT}`);
    ensureDatabaseInitialized()
        .then(() => console.log("Database schema ready."))
        .catch(error => console.error("Database initialization failed:", error.message));
});
