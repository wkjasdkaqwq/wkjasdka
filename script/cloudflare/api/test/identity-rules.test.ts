// Item 8: database compatibility and identity rules.
//  - Unicode 15.1 conformance of the host NFKC implementation (opt-in corpus,
//    see IDENTITY_UCD_DIR below) and the pinned case-folding table
//  - username / handle rules, email rules and email uniqueness
//  - foreign keys: D1-compatible definitions, enforcement and cascades
//  - Render COLLATE "C" (= UTF-8 byte order = SQLite BINARY) sorting semantics
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { once } from "node:events";
import { type AddressInfo } from "node:net";
import { identityName, IDENTITY_KEY_VERSION } from "../src/identity/identity-keys.ts";
import { fullFold } from "../src/identity/identity-unicode-data.ts";
import { normalizeRegistrationEmail } from "../src/lib/account-security.ts";
import { normalizeAccountUsername } from "../src/routes/account-profile.ts";
import { parseCommunityHandle, accountPair } from "../src/routes/community-friends.ts";
import { parseAuthor } from "../src/lib/community-core.ts";
import { createApp, type AppWithDeps } from "../src/app.ts";
import { createFakeD1, asD1 } from "./fake-d1.ts";
import type { EmailMessage, Logger, SendEmail } from "../src/types.ts";

const UCD_SHA256: Record<string, string> = {
    "NormalizationTest.txt": "871238e37e3be0696ec2bd0891119a041b052da1a84485eda05a5438724b223e",
    "CaseFolding.txt": "4e55acfdc32825a22e87670e9056a3bf94ad7c5400065778e9e10f8314372bcf",
    "UnicodeData.txt": "2fc713e6a31a87c4850a37fe2caffa4218180fadb5de86b43a143ddb4581fb86",
    "DerivedAge.txt": "04e16379344bdb9973cdb6f6bf0a5dd66f7cd41b014cd9f79d848768ae757256"
};
// The UCD files are not committed (Unicode licence/data size); point
// IDENTITY_UCD_DIR at a directory with the four 15.1.0 files to run them.
const UCD_DIR = process.env.IDENTITY_UCD_DIR ?? (existsSync("/tmp/ucd/NormalizationTest.txt") ? "/tmp/ucd" : "");

function readVerified(name: string): string {
    const bytes = readFileSync(join(UCD_DIR, name));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), UCD_SHA256[name], `${name} SHA-256`);
    return bytes.toString("utf8");
}
const sequence = (value: string) => String.fromCodePoint(...value.trim().split(/\s+/).map(x => parseInt(x, 16)));

test("pinned Unicode data file matches the reviewed generator output", () => {
    const bytes = readFileSync(join(import.meta.dirname, "../src/identity/identity-unicode-data.ts"));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), "8341dfca39ca62acf582c8a5377983bfbb1e57e2649c30e62c2752b4dffb9f4c");
});

test("host NFKC matches the official Unicode 15.1 vectors (all 19,074 rows)", { skip: !UCD_DIR }, () => {
    let count = 0;
    for (const line of readVerified("NormalizationTest.txt").split("\n")) {
        const value = line.split("#")[0].trim();
        if (!value || value.startsWith("@")) continue;
        const fields = value.split(";").slice(0, 5).map(sequence);
        for (const column of fields) assert.equal(column.normalize("NFKC"), fields[3], `normalization vector ${count}`);
        count++;
    }
    assert.equal(count, 19074);
});

test("pinned full case folding equals CaseFolding.txt status C+F (Unicode 15.1)", { skip: !UCD_DIR }, () => {
    const expected = new Map<number, string>();
    for (const line of readVerified("CaseFolding.txt").split("\n")) {
        const value = line.split("#")[0].trim();
        if (!value) continue;
        const [cp, status, mapping] = value.split(";").map(x => x.trim());
        if (status === "C" || status === "F") expected.set(parseInt(cp, 16), sequence(mapping));
    }
    assert.equal(fullFold.size, 1530);
    for (const [cp, folded] of fullFold) assert.equal(folded, expected.get(cp), `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`);
});

test("identityName: NFKC display and full-fold key", () => {
    const straße = identityName("Straße")!;
    assert.equal(straße.display, "Straße");
    assert.equal(straße.key, "strasse");
    assert.equal(straße.version, IDENTITY_KEY_VERSION);
    assert.equal(identityName("STRASSE")!.key, "strasse");
    assert.equal(identityName("Σοφία")!.key, identityName("ΣΟΦΊΑ")!.key);
    assert.notEqual(identityName("Σοφία")!.key, identityName("σοφια")!.key); // accents are significant
    assert.equal(identityName("σοφίας")!.key, identityName("ΣΟΦΊΑΣ")!.key);
    // NFKC: compatibility forms collapse, fullwidth digits/letters included.
    assert.equal(identityName("Ｊｏｈｎ１２３")!.display, "John123");
    assert.equal(identityName("Ｊｏｈｎ")!.key, identityName("john")!.key);
    assert.equal(identityName("  \u3000alice\t\n")!.display, "alice");
    // İ (U+0130) folds to "i" + combining dot, so it stays distinct from i / ı.
    assert.notEqual(identityName("İstanbul")!.key, identityName("istanbul")!.key);
    assert.notEqual(identityName("İstanbul")!.key, identityName("ıstanbul")!.key);
    // Homoglyphs from other scripts are not merged.
    assert.notEqual(identityName("аlice")!.key, identityName("alice")!.key); // Cyrillic а
    assert.equal(identityName("lisa.2024")!.key, "lisa.2024");
});

test("identityName rejects invalid, unassigned and oversized input", () => {
    for (const bad of ["", "   ", ".alice", "_alice", "-alice", "al ice", "alice!", "alice@example.com", "a".repeat(129),
        "\u0378alice", "ali\ud800ce", "alice\udc00", "alice\u200b", "😀", "\u200b"]) {
        assert.equal(identityName(bad), null, JSON.stringify(bad));
    }
    assert.equal(identityName("a".repeat(128))!.display.length, 128);
    assert.equal(identityName("9lives")!.display, "9lives");
    assert.equal(identityName("x".repeat(2048)), null);
    assert.equal(identityName("a".repeat(2047)), null);
    assert.equal(identityName(42), null);
    assert.equal(identityName(null), null);
    assert.equal(identityName(undefined), null);
});

test("username/handle validators match Render and agree on the common subset", () => {
    for (const value of ["alice", "Alice.2024", "x_y-z", "9lives", "Straße"]) {
        const expected = value;
        assert.equal(normalizeAccountUsername(value), expected);
        assert.equal(parseCommunityHandle(value), expected);
        assert.ok(identityName(value));
    }
    for (const value of [".alice", "-alice", "a b", "a".repeat(129), "", "   "]) {
        assert.equal(normalizeAccountUsername(value), "");
        assert.equal(parseCommunityHandle(value), null);
    }
    // NFKC applies to usernames and handles alike (Render server.js 297).
    assert.equal(normalizeAccountUsername("Ｊｏｈｎ"), "John");
    assert.equal(parseCommunityHandle("Ｊｏｈｎ"), "John");
    // parseAuthor maps undefined to null and non-strings to undefined (Render contract).
    assert.equal(parseAuthor(undefined), null);
    assert.equal(parseAuthor(5), undefined);
});

test("registration email rules match Render (trim + lower-case, no NFKC)", () => {
    assert.equal(normalizeRegistrationEmail("  Alice@Example.COM "), "alice@example.com");
    assert.equal(normalizeRegistrationEmail("a@b.co"), "a@b.co");
    for (const bad of ["", "a@b", "a b@c.de", "@b.de", "a@.de", "ａｌｉｃｅ@example.com", "a".repeat(250) + "@b.de", 42, null]) {
        assert.equal(normalizeRegistrationEmail(bad), "", JSON.stringify(bad));
    }
    assert.equal(normalizeRegistrationEmail("a".repeat(249) + "@b.de").length, 254);
    // Input is trimmed before validation (Render server.js 284).
    assert.equal(normalizeRegistrationEmail("a@b.de "), "a@b.de");
    // Render's regex accepts repeated dots in the domain; keep the same contract.
    assert.equal(normalizeRegistrationEmail("a@b..de"), "a@b..de");
    // Stricter than Render (which would accept them): e-mail keys are ASCII-only,
    // so fullwidth / non-ASCII addresses are rejected instead of becoming keys.
    assert.equal(normalizeRegistrationEmail("ａｌｉｃｅ@example.com"), "");
    assert.equal(normalizeRegistrationEmail("üser@example.com"), "");
    assert.equal(normalizeRegistrationEmail("a\u200b@example.com"), "");
});

// ---------- foreign keys ----------

const POST_ID = "11111111-1111-4111-8111-111111111111";
const COMMENT_ID = "22222222-2222-4222-8222-222222222222";
const FRIEND_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_ID = "44444444-4444-4444-8444-444444444444";

function migratedDb() {
    const d1 = createFakeD1();
    for (const file of ["0001_account_core", "0002_login_security", "0003_community_sso", "0004_community_core", "0005_community_push", "0006_account_emails_language_sync", "0007_community_sponsor_badges"]) {
        d1.applyMigration(`../migrations/${file}.sql`);
    }
    return d1;
}

function userTables(raw: ReturnType<typeof createFakeD1>["_raw"]): string[] {
    return (raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf%' ESCAPE '\\'").all() as { name: string }[])
        .map(r => r.name);
}

interface ForeignKey {
    table: string;
    from: string;
    refTable: string;
    to: string;
    onDelete: string;
    onUpdate: string;
}

function foreignKeys(raw: ReturnType<typeof createFakeD1>["_raw"]): ForeignKey[] {
    const list: ForeignKey[] = [];
    for (const table of userTables(raw)) {
        for (const fk of raw.prepare(`PRAGMA foreign_key_list("${table}")`).all() as { from: string; table: string; to: string; on_delete: string; on_update: string }[]) {
            list.push({ table, from: fk.from, refTable: fk.table, to: fk.to, onDelete: fk.on_delete, onUpdate: fk.on_update });
        }
    }
    return list;
}

function hasUniqueIndexOn(raw: ReturnType<typeof createFakeD1>["_raw"], table: string, columns: string[]): boolean {
    for (const ix of raw.prepare(`PRAGMA index_list("${table}")`).all() as { name: string; unique: number }[]) {
        if (!ix.unique) continue;
        const cols = (raw.prepare(`PRAGMA index_info("${ix.name}")`).all() as { name: string | null }[]).map(c => c.name);
        if (cols.length === columns.length && columns.every((c, i) => cols[i] === c)) return true;
    }
    return false;
}

test("every foreign key targets a uniquely indexed column (D1 requires it)", () => {
    const raw = migratedDb()._raw;
    const fks = foreignKeys(raw);
    assert.equal(fks.length, 64);
    for (const fk of fks) {
        const parentPk = (raw.prepare(`PRAGMA table_info("${fk.refTable}")`).all() as { name: string; pk: number }[]).filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name);
        const unique = parentPk.length === 1 && parentPk[0] === fk.to || hasUniqueIndexOn(raw, fk.refTable, [fk.to]);
        assert.ok(unique, `${fk.table}.${fk.from} → ${fk.refTable}.${fk.to} has no unique index`);
    }
    // Account-owned data cascades; account ids never change, so ON UPDATE is unnecessary.
    // The only NO ACTION is account_profiles.email_key: the primary verified address
    // of a profile cannot be deleted while the profile still points at it.
    const noAction = fks.filter(fk => fk.onDelete !== "CASCADE").map(fk => `${fk.table}.${fk.from}`);
    assert.deepEqual(noAction, ["account_profiles.email_key"]);
    for (const fk of fks) {
        if (fk.refTable === "login_users" && fk.to === "account_id") assert.equal(fk.onUpdate, "NO ACTION");
    }
    assert.equal((raw.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys, 1);
    assert.deepEqual(raw.prepare("PRAGMA foreign_key_check").all(), []);
});

test("dangling references are rejected", () => {
    const raw = migratedDb()._raw;
    const now = "2026-12-24T00:00:00.000Z";
    const attempts = [
        () => raw.prepare("INSERT INTO verified_emails (email_key, delivery_email, account_id, is_primary, verified_at) VALUES ('a@b.co', 'a@b.co', 'nobody', 1, ?)").run(now),
        () => raw.prepare("INSERT INTO login_sessions (token_hash, account_id, security_revision, session_epoch, created_at, expires_at) VALUES ('h', 'nobody', 1, 1, ?, ?)").run(now, now),
        () => raw.prepare("INSERT INTO community_posts (id, account_id, content, created_at) VALUES (?, 'nobody', 'x', ?)").run(POST_ID, now),
        () => raw.prepare("INSERT INTO community_friend_requests (id, account_a, account_b, requester_account_id, status, created_at, updated_at) VALUES (?, 'nobody', 'nobody2', 'nobody', 'pending', ?, ?)").run(FRIEND_ID, now, now)
    ];
    for (const attempt of attempts) assert.throws(attempt, /FOREIGN KEY constraint failed/);
});

test("deleting an account cascades to every account-owned table", async () => {
    const d1 = migratedDb();
    const raw = d1._raw;
    const server = await startAccountServer(d1);
    try {
        const { code, token } = await sendAndVerify(server.base, server.sent, "cascade@example.com");
        assert.ok(code);
        const done = await fetch(`${server.base}/api/register/complete`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ registrationToken: token, firstName: "Cas", lastName: "Cade", birthDate: "2000-01-02", timezoneOffsetMinutes: 0, gender: "prefer-not-to-say", password: "correct horse battery" })
        });
        assert.equal(done.status, 201);
        const accountId = (raw.prepare("SELECT account_id FROM login_users").get() as { account_id: string }).account_id;
        const now = "2026-12-24T00:00:00.000Z";
        raw.prepare("INSERT INTO community_profiles (account_id, uid, community_username, community_username_key, nickname, created_at, updated_at) VALUES (?, 0, 'cas', 'cas', 'Cas', ?, ?)").run(accountId, now, now);
        raw.prepare("INSERT INTO community_posts (id, account_id, content, created_at) VALUES (?, ?, 'hello', ?)").run(POST_ID, accountId, now);
        raw.prepare("INSERT INTO community_post_comments (id, post_id, account_id, content, created_at) VALUES (?, ?, ?, 'hi', ?)").run(COMMENT_ID, POST_ID, accountId, now);
        raw.prepare("INSERT INTO community_post_reactions (post_id, account_id, reaction, created_at) VALUES (?, ?, 'like', ?)").run(POST_ID, accountId, now);
        raw.prepare("INSERT INTO community_post_bookmarks (post_id, account_id, created_at) VALUES (?, ?, ?)").run(POST_ID, accountId, now);
        raw.prepare("INSERT INTO community_post_views (post_id, account_id, created_at) VALUES (?, ?, ?)").run(POST_ID, accountId, now);
        raw.prepare("INSERT INTO login_users (username, username_key, account_id, password_salt, password_hash, created_at) VALUES ('other', 'other', ?, 's', 'h', ?)").run(OTHER_ID, now);
        raw.prepare("INSERT INTO community_friend_requests (id, account_a, account_b, requester_account_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)").run(FRIEND_ID, ...accountPair(accountId, OTHER_ID), accountId, now, now);

        const owned = foreignKeys(raw).filter(fk => fk.refTable === "login_users" && fk.to === "account_id").map(fk => fk.table);
        const nonEmpty = owned.filter(table => (raw.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get() as { c: number }).c > 0);
        // account_profiles.email_key → verified_emails is NO ACTION; the cascade must still
        // succeed because both children of login_users are removed in the same statement.
        raw.prepare("DELETE FROM login_users WHERE account_id = ?").run(accountId);
        assert.deepEqual(raw.prepare("PRAGMA foreign_key_check").all(), []);
        assert.ok(nonEmpty.includes("verified_emails") && nonEmpty.includes("account_profiles") && nonEmpty.includes("login_sessions"));
        for (const table of owned) {
            assert.equal((raw.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get() as { c: number }).c, 0, `${table} not cascaded`);
        }
        assert.equal((raw.prepare("SELECT COUNT(*) AS c FROM community_posts").get() as { c: number }).c, 0);
        assert.equal((raw.prepare("SELECT COUNT(*) AS c FROM community_post_comments").get() as { c: number }).c, 0);
    } finally {
        await server.close();
    }
});

test("a verified email cannot be removed while an account still references it", () => {
    const raw = migratedDb()._raw;
    const now = "2026-12-24T00:00:00.000Z";
    raw.prepare("INSERT INTO login_users (username, username_key, account_id, password_salt, password_hash, created_at) VALUES ('x', 'x', ?, 's', 'h', ?)").run(OTHER_ID, now);
    raw.prepare("INSERT INTO verified_emails (email_key, delivery_email, account_id, is_primary, verified_at) VALUES ('x@example.com', 'x@example.com', ?, 1, ?)").run(OTHER_ID, now);
    raw.prepare("INSERT INTO account_profiles (uid, account_id, username, email, email_key, first_name, last_name, nickname, birth_date, gender) VALUES (0, ?, 'x', 'x@example.com', 'x@example.com', 'X', 'X', 'X', '2000-01-01', 'male')").run(OTHER_ID);
    assert.throws(() => raw.prepare("DELETE FROM verified_emails WHERE email_key = 'x@example.com'").run(), /FOREIGN KEY constraint failed/);
});

// ---------- registration server helpers ----------

const SECRET = "identity-rules-secret-0123456789abcdef";
const START = Date.parse("2026-12-24T07:00:00.000Z");

async function startAccountServer(d1: ReturnType<typeof createFakeD1>) {
    const clock = { t: START };
    const sent: EmailMessage[] = [];
    const sendEmail: SendEmail = async (message: EmailMessage) => { sent.push(message); return { ok: true, id: "email-1" }; };
    const logger: Logger = { error(...a: unknown[]) { if (process.env.IDENTITY_TEST_LOG) console.log("ERR", ...a); }, warn() {}, log() {}, info() {} };
    const app: AppWithDeps = createApp({
        db: asD1(d1),
        env: { RESEND_API_KEY: "re_test", RESEND_FROM_EMAIL: "SpecialGo <no-reply@specialgo.net>", EMAIL_OTP_HMAC_SECRET: SECRET },
        now: () => clock.t, sendEmail, logger
    });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    return { base: `http://127.0.0.1:${port}`, sent, clock, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

function postJson(base: string, path: string, body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(`${base}${path}`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.9", ...headers }, body: JSON.stringify(body)
    });
}

const profile = (password = "correct horse battery") => ({ firstName: "Test", lastName: "User", birthDate: "2000-01-02", timezoneOffsetMinutes: 0, gender: "prefer-not-to-say", password });

async function sendAndVerify(base: string, sent: EmailMessage[], email: string): Promise<{ code: string | null; token: string }> {
    const send = await postJson(base, "/api/register/send-code", { email });
    if (send.status !== 200) return { code: null, token: await send.text() };
    const code = (sent[sent.length - 1].text.match(/code is ([A-Z0-9]{5})/) as RegExpMatchArray)[1];
    const verify = await postJson(base, "/api/register/verify-code", { email, code });
    assert.equal(verify.status, 200, await verify.clone().text());
    return { code, token: ((await verify.json()) as { registrationToken: string }).registrationToken };
}

test("email uniqueness: one account per key under concurrent completion, case-insensitive", async () => {
    const d1 = migratedDb();
    const server = await startAccountServer(d1);
    try {
        const a = await sendAndVerify(server.base, server.sent, "race@example.com");
        assert.equal(a.code !== null, true, a.token);
        server.clock.t += 61_000;
        const b = await sendAndVerify(server.base, server.sent, "  RACE@Example.com ");
        assert.equal(server.sent.at(-1)!.to, "race@example.com");
        const results = await Promise.all([
            postJson(server.base, "/api/register/complete", { registrationToken: a.token, ...profile() }),
            postJson(server.base, "/api/register/complete", { registrationToken: b.token, ...profile("another password") })
        ]);
        assert.deepEqual(results.map(r => r.status).sort(), [201, 400]);
        assert.equal((d1._raw.prepare("SELECT COUNT(*) AS c FROM login_users").get() as { c: number }).c, 1);
        assert.equal((d1._raw.prepare("SELECT COUNT(*) AS c FROM verified_emails WHERE email_key = 'race@example.com'").get() as { c: number }).c, 1);
        // A pending challenge does not reserve the key, but a verified key blocks new challenges.
        server.clock.t += 61_000;
        const blocked = await postJson(server.base, "/api/register/send-code", { email: "RACE@example.com" });
        assert.equal(blocked.status, 409, await blocked.clone().text());
        const other = await postJson(server.base, "/api/register/send-code", { email: "other@example.com" });
        assert.equal(other.status, 200, await other.clone().text());
        // Non-ASCII (fullwidth) addresses are rejected as invalid input, not a 503.
        server.clock.t += 61_000;
        const wide = await postJson(server.base, "/api/register/send-code", { email: "ｒａｃｅ@example.com" });
        assert.equal(wide.status, 400, await wide.clone().text());
    } finally {
        await server.close();
    }
});

test("case-insensitive login by e-mail after registration", async () => {
    const d1 = migratedDb();
    const server = await startAccountServer(d1);
    try {
        const { token } = await sendAndVerify(server.base, server.sent, "Login.Me@Example.com");
        assert.equal((await postJson(server.base, "/api/register/complete", { registrationToken: token, ...profile() })).status, 201);
        const login = await postJson(server.base, "/api/login", { username: "LOGIN.ME@example.COM", password: "correct horse battery" });
        assert.equal(login.status, 200, await login.clone().text());
    } finally {
        await server.close();
    }
});

// ---------- sorting ----------

const utf8Order = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
const PG_C_ORDER = ["Z", "a", "b.c", "Straße", "STRASSE", "z9", "é", "ß", "中", "あ", "😀"];

test("Render COLLATE \"C\" equals UTF-8 byte order equals SQLite BINARY", () => {
    const raw = migratedDb()._raw;
    raw.exec("CREATE TEMP TABLE sort_probe (k TEXT PRIMARY KEY)");
    for (const k of PG_C_ORDER) raw.prepare("INSERT INTO sort_probe (k) VALUES (?)").run(k);
    const expected = [...PG_C_ORDER].sort(utf8Order);
    const actual = (raw.prepare("SELECT k FROM sort_probe ORDER BY k").all() as { k: string }[]).map(r => r.k);
    assert.deepEqual(actual, expected);
    const desc = (raw.prepare("SELECT k FROM sort_probe ORDER BY k DESC").all() as { k: string }[]).map(r => r.k);
    assert.deepEqual(desc, [...expected].reverse());
    // NOCASE would merge Straße/STRASSE; BINARY keeps them distinct, as in Render.
    assert.ok(expected.indexOf("STRASSE") < expected.indexOf("Straße"));
});

test("friend request pairs use the same byte order as Render LEAST/GREATEST", () => {
    const pairs: [string, string][] = [["bob", "alice"], ["alice", "bob"], ["Émile", "emile"], ["中", "Z"], ["Straße", "STRASSE"], ["x", "x"]];
    for (const [a, b] of pairs) {
        const pair = accountPair(a, b);
        const sorted = [a, b].sort(utf8Order);
        assert.deepEqual([...pair], sorted);
        assert.deepEqual([...accountPair(b, a)], sorted);
    }
    assert.deepEqual(accountPair("Straße", "STRASSE"), ["STRASSE", "Straße"]);
});
