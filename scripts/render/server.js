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

app.use(express.json({ limit: "10kb" }));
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
