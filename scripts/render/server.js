const express = require("express");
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

app.use(express.json({ limit: "10kb" }));
app.use(cors({
    origin: "https://wkjasdkaqwq.github.io",
    methods: ["GET", "POST", "PUT", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"]
}));

async function createPasswordHash(password) {
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = await scryptAsync(password, salt, PASSWORD_KEY_LENGTH);
    return { salt, hash: hash.toString("hex") };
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
            "SELECT password_salt, password_hash FROM login_users WHERE LOWER(username) = LOWER($1)",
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

        return res.status(200).json({ success: true, message: "Login success" });
    } catch (error) {
        console.error("Login request failed:", error.message);
        return res.status(503).json({ success: false, message: "登录服务暂时不可用，请稍后重试。" });
    }
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, "0.0.0.0", () => {
    console.log(`API running on port ${PORT}`);
    ensureDatabaseInitialized()
        .then(() => console.log("Database schema ready."))
        .catch(error => console.error("Database initialization failed:", error.message));
});
