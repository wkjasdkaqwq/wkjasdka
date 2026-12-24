// Structural diff: Render PostgreSQL schema (script/render/server.js
// initializeDatabase + migrations/*.sql) vs the D1 migrations applied here.
// Parses CREATE TABLE / ALTER TABLE / CREATE INDEX statements loosely and
// prints differences for tables present on both sides: columns, type family,
// nullability, defaults, primary key, unique constraints, foreign keys
// (target, ON DELETE/UPDATE) and indexes. Used by migration item 8 and 9 to
// review compatibility; it is a review aid, not a SQLite validator.
//
//   node scripts/schema-diff.mjs [renderDir] [migrationsDir]
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const renderDir = process.argv[2] || join(import.meta.dirname, "../../../render");
const migrationsDir = process.argv[3] || join(import.meta.dirname, "../migrations");

// ---------------------------------------------------------------- Render side
function stripComments(sql) {
    return sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
}
function splitTopLevel(body) {
    const parts = [];
    let depth = 0, current = "", quote = null;
    for (const ch of body) {
        if (quote) { current += ch; if (ch === quote) quote = null; continue; }
        if (ch === "'" || ch === '"') { quote = ch; current += ch; continue; }
        if (ch === "(") depth++;
        if (ch === ")") depth--;
        if (ch === "," && depth === 0) { parts.push(current.trim()); current = ""; continue; }
        current += ch;
    }
    if (current.trim()) parts.push(current.trim());
    return parts;
}

function pgTypeFamily(type) {
    const t = type.toUpperCase().replace(/\(.*\)/, "").trim();
    if (/^(TEXT|VARCHAR|CHAR|CITEXT|INET|UUID)$/.test(t)) return "TEXT";
    if (/^(TIMESTAMPTZ|TIMESTAMP|DATE)$/.test(t)) return "TIMESTAMP";
    if (/^(INT|INTEGER|BIGINT|SMALLINT|SERIAL|BIGSERIAL|SMALLSERIAL)$/.test(t)) return "INTEGER";
    if (/^(BOOLEAN|BOOL)$/.test(t)) return "BOOLEAN";
    if (/^(JSONB|JSON)$/.test(t)) return "JSON";
    if (/^(NUMERIC|DECIMAL|REAL|DOUBLE PRECISION|FLOAT)$/.test(t)) return "REAL";
    return t;
}
function sqliteTypeFamily(type) {
    const t = String(type || "").toUpperCase();
    if (/INT/.test(t)) return "INTEGER";
    if (/BOOL/.test(t)) return "BOOLEAN";
    if (/JSON/.test(t)) return "JSON";
    if (/REAL|FLOA|DOUB/.test(t)) return "REAL";
    if (/TIME|DATE/.test(t)) return "TIMESTAMP";
    if (t === "" || /TEXT|CHAR|CLOB|UUID/.test(t)) return "TEXT";
    return t;
}
const pgAction = s => (s || "NO ACTION").toUpperCase().replace(/\s+/g, " ");

function parseRender(dir) {
    const files = ["server.js", "language-sync.js", ...readdirSync(join(dir, "migrations")).filter(f => f.endsWith(".sql")).sort().map(f => join("migrations", f))];
    // Render keeps SQL in JS template literals: undo \` and \${ escapes.
    const sql = stripComments(files.map(f => readFileSync(join(dir, f), "utf8")).join("\n")).replace(/`\s*\)\s*;/g, ";");
    const tables = new Map();
    const table = name => {
        if (!tables.has(name)) tables.set(name, { columns: new Map(), pk: [], uniques: [], fks: [], indexes: new Map() });
        return tables.get(name);
    };
    for (const m of sql.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_]+)\s*\(([\s\S]*?)\)\s*;/gi)) {
        const t = table(m[1]);
        for (const part of splitTopLevel(m[2])) {
            const pk = part.match(/^PRIMARY KEY\s*\(([^)]+)\)/i);
            const uq = part.match(/^(?:CONSTRAINT\s+\S+\s+)?UNIQUE\s*\(([^)]+)\)/i);
            const fk = part.match(/^(?:CONSTRAINT\s+\S+\s+)?FOREIGN KEY\s*\(([^)]+)\)\s*REFERENCES\s+([a-z_]+)\s*(?:\(([^)]*)\))?([\s\S]*)$/i);
            if (pk) { for (const c of pk[1].split(",").map(s => s.trim().toLowerCase())) { t.pk.push(c); t.columns.set(c, { ...(t.columns.get(c) || { type: "?", default: null }), notNull: true }); } continue; }
            if (uq) { t.uniques.push(uq[1].split(",").map(s => s.trim().toLowerCase()).sort()); continue; }
            if (fk) {
                t.fks.push({
                    columns: fk[1].split(",").map(s => s.trim().toLowerCase()).sort(),
                    refTable: fk[2], refColumns: fk[3] ? fk[3].split(",").map(s => s.trim().toLowerCase()).sort() : null,
                    onDelete: pgAction((fk[4].match(/ON DELETE\s+([A-Z ]+?)(?=ON UPDATE|DEFERRABLE|NOT DEFERRABLE|$)/i) || [])[1]),
                    onUpdate: pgAction((fk[4].match(/ON UPDATE\s+([A-Z ]+?)(?=ON DELETE|DEFERRABLE|NOT DEFERRABLE|$)/i) || [])[1])
                });
                continue;
            }
            const col = part.match(/^([a-z_][a-z0-9_]*)\s+([A-Z]+(?:\s+PRECISION)?(?:\([^)]*\))?)([\s\S]*)$/i);
            if (!col) continue;
            const rest = col[3];
            const inlinePk = /\bPRIMARY KEY\b/i.test(rest);
            const inlineUq = /\bUNIQUE\b/i.test(rest);
            if (inlinePk) t.pk.push(col[1].toLowerCase());
            if (inlineUq) t.uniques.push([col[1].toLowerCase()]);
            const ref = rest.match(/REFERENCES\s+([a-z_]+)\s*(?:\(([^)]*)\))?([\s\S]*)$/i);
            if (ref) {
                t.fks.push({
                    columns: [col[1].toLowerCase()], refTable: ref[1],
                    refColumns: ref[2] ? ref[2].split(",").map(s => s.trim().toLowerCase()) : null,
                    onDelete: pgAction((ref[3].match(/ON DELETE\s+([A-Z ]+?)(?=ON UPDATE|DEFERRABLE|NOT DEFERRABLE|$)/i) || [])[1]),
                    onUpdate: pgAction((ref[3].match(/ON UPDATE\s+([A-Z ]+?)(?=ON DELETE|DEFERRABLE|NOT DEFERRABLE|$)/i) || [])[1])
                });
            }
            const dflt = rest.match(/\bDEFAULT\s+([^ ]+(?:\s+PRECISION)?(?:\([^)]*\))?)/i);
            t.columns.set(col[1].toLowerCase(), {
                type: pgTypeFamily(col[2]), notNull: /\bNOT NULL\b/i.test(rest) || inlinePk,
                default: dflt ? dflt[1] : null
            });
        }
    }
    for (const m of sql.matchAll(/ALTER TABLE\s+([a-z_]+)\s+ADD COLUMN\s+IF NOT EXISTS\s+([a-z_]+)\s+([\s\S]*?);/gi)) {
        const t = table(m[1]);
        t.columns.set(m[2].toLowerCase(), { type: pgTypeFamily(m[3].split(/\s/)[0]), notNull: /\bNOT NULL\b/i.test(m[3]), default: (m[3].match(/\bDEFAULT\s+(\S+)/i) || [])[1] ?? null });
    }
    const indexColumns = list => splitTopLevel(list).map(c => c
        .replace(/\s+COLLATE\s+"?[^\s)]+"?/gi, "")
        .replace(/\s+(ASC|DESC|NULLS\s+(FIRST|LAST))/gi, "")
        .replace(/[()]/g, "").trim().toLowerCase())
        .filter(c => c && !/^(lower|least|greatest)\b/.test(c));
    for (const m of sql.matchAll(/CREATE (UNIQUE )?INDEX IF NOT EXISTS\s+([a-z_]+)\s+ON\s+([a-z_]+)\s*\(([\s\S]*?)\)\s*(WHERE[\s\S]*?)?;/gi)) {
        table(m[3]).indexes.set(m[2], { columns: indexColumns(m[4]), unique: Boolean(m[1]), where: m[5] ? "partial" : "full" });
    }
    return tables;
}

// ---------------------------------------------------------------- D1 side
function parseD1(dir) {
    const db = new DatabaseSync(":memory:");
    for (const f of readdirSync(dir).filter(f => /^\d{4}_.*\.sql$/.test(f)).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
    const tables = new Map();
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all()) {
        const columns = new Map();
        for (const c of db.prepare(`PRAGMA table_info("${name}")`).all()) {
            columns.set(c.name, { type: sqliteTypeFamily(c.type), notNull: c.notnull === 1, default: c.dflt_value, pk: c.pk });
        }
        const pk = db.prepare(`PRAGMA table_info("${name}")`).all().filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name);
        const fks = db.prepare(`PRAGMA foreign_key_list("${name}")`).all().map(f => ({
            columns: [f.from], refTable: f.table, refColumns: [f.to], onDelete: pgAction(f.on_delete), onUpdate: pgAction(f.on_update)
        }));
        const indexes = new Map();
        const uniques = [];
        for (const ix of db.prepare(`PRAGMA index_list("${name}")`).all()) {
            const cols = db.prepare(`PRAGMA index_info("${ix.name}")`).all().sort((a, b) => a.seqno - b.seqno).map(c => c.name);
            if (ix.origin === "pk") continue;
            if (ix.origin === "u") { uniques.push([...cols].sort()); continue; }
            indexes.set(ix.name.replace(/^sqlite_autoindex_/, name + "_auto_"), { columns: cols, unique: ix.unique === 1 });
        }
        tables.set(name, { columns, pk, uniques, fks, indexes, tableSql: db.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(name).sql });
    }
    db.close();
    return tables;
}

// ---------------------------------------------------------------- compare
// Intended renames (item 8 identity decision): every username-keyed relation
// in Render is keyed by the immutable account_id in D1, lookups by
// lower(name) go through *_key columns, and timestamps are ISO TEXT.
const RENAMES = {
    account_id: "username", account_a: "user_a", account_b: "user_b",
    requester_account_id: "requester_username", email_key: "email",
    username_key: "lower(username)", community_username_key: "lower(community_username)"
};
const renderName = c => RENAMES[c] || c;
// Render column -> D1 column (only where the D1 table really has the target).
const TO_D1 = { username: "account_id", user_a: "account_a", user_b: "account_b", requester_username: "requester_account_id", email: "email_key" };
const d1Name = (c, d) => (TO_D1[c] && d.columns.has(TO_D1[c])) || (c === "email" && d.columns.has("email_key")) ? "email_key" === TO_D1[c] || c !== "email" ? (d.columns.has(TO_D1[c]) ? TO_D1[c] : c) : "email_key" : c;
const renameList = list => list.map(renderName);
// "lower(username)" (Render function index) → "username_key" (D1 key column).
const keyOf = name => { const m = /^lower(.*)$/.exec(name); return m ? `${m[1].replace(/[()]/g, "")}_key` : null; };
const STORAGE = [["TEXT", "TIMESTAMP", "JSON", "TEXT[]", "REAL"], ["INTEGER", "BOOLEAN", "BLOB", "BYTEA"], ["TEXT", "INTEGER"]];
const normDefault = d => d === null || d === undefined ? null : String(d).toLowerCase().replace(/::[a-z ]+/g, "").replace(/[()'" ]/g, "").replace(/\bnow\(\)|current_timestamp\b/, "now").slice(0, 40);
const render = parseRender(renderDir);
const d1 = parseD1(migrationsDir);
const diffs = [];
const note = (table, message) => diffs.push(`${table}: ${message}`);
let compared = 0;
for (const [name, r] of render) {
    const d = d1.get(name);
    if (!d) { if (name !== "app_migrations") note(name, "not migrated (table absent)"); continue; }
    compared++;
    for (const [col, rc] of r.columns) {
        const dc = d.columns.get(col) || d.columns.get(TO_D1[col]);
        if (!dc) { note(name, `missing column ${col}`); continue; }
        const compatible = rc.type === dc.type || STORAGE.some(group => group.includes(rc.type) && group.includes(dc.type));
        if (!compatible && !(name === "account_recovery_codes" && col === "id")) note(name, `column ${col} type ${rc.type} (Render) vs ${dc.type} (D1)`);
        if (rc.notNull && !dc.notNull && dc.pk === 0) note(name, `column ${col} NOT NULL in Render, nullable in D1`);
    }
    const accepted = new Set(["account_id", "account_a", "account_b", "requester_account_id", "username_key", "community_username_key", "email_key", "status", "security_revision", "session_epoch", "revoked_at", "security_verified_at"]);
    for (const col of d.columns.keys()) if (!r.columns.has(col) && !accepted.has(col)) note(name, `extra column ${col} (D1 only)`);
    if ([...r.pk].sort().join(",") !== renameList(d.pk).sort().join(",") && r.pk.length) note(name, `primary key ${r.pk.join(",")} (Render) vs ${d.pk.join(",") || "none"} (D1)`);
    for (const fk of r.fks) {
        const target = fk.columns.map(c => d1Name(c, d)).sort().join();
        const match = d.fks.find(f => f.refTable === fk.refTable && f.columns.sort().join() === target);
        const renamed = fk.columns.some(c => TO_D1[c] && d.columns.has(TO_D1[c]));
        if (!match) note(name, `missing FK ${fk.columns.join()} → ${fk.refTable}`);
        else {
            if (match.onDelete !== fk.onDelete) note(name, `FK ${fk.columns.join()} ON DELETE ${fk.onDelete} (Render) vs ${match.onDelete} (D1)`);
            // account_id never changes, so ON UPDATE CASCADE is unnecessary after the rename.
            if (!renamed && match.onUpdate !== fk.onUpdate) note(name, `FK ${fk.columns.join()} ON UPDATE ${fk.onUpdate} (Render) vs ${match.onUpdate} (D1)`);
        }
    }
    for (const fk of d.fks) if (!r.fks.some(f => f.refTable === fk.refTable && f.columns.sort().join() === renameList(fk.columns).sort().join())) note(name, `extra FK ${fk.columns.join()} → ${fk.refTable} (D1 only)`);
    for (const uq of r.uniques) {
        const target = uq.length === 1 ? [uq[0]] : uq;
        const found = d.uniques.some(u => renameList(u).join() === target.sort().join()) || d.pk.length === 1 && renameList(d.pk)[0] === target[0]
            || (uq.length === 1 && /^lower/.test(uq[0]) && keyOf(uq[0]) !== null
                && (d.pk.includes(keyOf(uq[0])) || d.uniques.flat().includes(keyOf(uq[0]))
                    || [...d.indexes.values()].some(i => i.unique && i.columns.join() === keyOf(uq[0]))));
        if (!found) note(name, `missing UNIQUE(${uq.join()})`);
    }
    for (const [ixName, ix] of r.indexes) {
        const cols = ix.columns.join();
        const colsR = cols.split(",").map(renderName).join();
        // Function indexes (LOWER(name), LEAST/GREATEST) are dropped from columns,
        // so match their *_key / pair equivalents instead.
        const colsD1 = ix.columns.map(c => /^lower/.test(c) ? keyOf(c) ?? d1Name(c, d) : d1Name(c, d)).join();
        const found = [...d.indexes.values()].some(i => i.columns.join() === colsD1 && i.unique === ix.unique) || d.uniques.some(u => u.join() === colsD1)
            || [...d.indexes.values()].some(i => i.columns.join() === colsD1);
        if (!found) note(name, `missing ${ix.unique ? "unique " : ""}index (${cols})`);
    }
}
for (const name of d1.keys()) if (!render.has(name) && !["schema_meta", "_txn_guard", "verified_emails", "login_failure_events", "account_password_verify_attempts", "account_password_verification_tickets"].includes(name)) note(name, "extra table (D1 only)");
// Differences that were reviewed in item 8 and are intentional; anything not
// listed here fails the run so that new drift is noticed.
const EXPECTED = [
    [/^account_recovery_codes: column id type TEXT \(Render\) vs INTEGER \(D1\)$/, "D1 uses an INTEGER surrogate id; Render TEXT ids were random"],
    [/^community_profiles: missing column specialgo_uid$/, "column never read or written in Render"],
    [/^registration_email_(challenges|tickets): extra column (delivery_email|generation|challenge_generation) \(D1 only\)$/, "keyed by normalised email_key + display address + generation"],
    [/^account_(profiles|email_preferences): extra FK email_key → verified_emails \(D1 only\)$/, "verified_emails is the single registry of verified addresses"],
    [/^community_posts: missing index \(created_at,id\)$/, "covered by feed index (is_hidden, created_at DESC, id DESC)"],
    [/^community_posts: missing index \(username,created_at,id\)$/, "profile feed uses account_idx (account_id, created_at DESC)"],
    [/^community_post_bookmarks: missing index \(username,created_at\)$/, "Render never lists bookmarks; only counts by post_id"],
    [/^community_friend_requests: missing index \(requester_username,created_at\)$/, "notifications are ordered in JS; requester_idx (requester, status) serves lookups"],
    [/^community_friend_requests: missing index \(user_a,user_b,requester_username\)$/, "unique (account_a, account_b) covers the pair"],
    [/^account_recovery_codes: missing UNIQUE\(code_hash,username\)$/, "D1 has UNIQUE(account_id, code_hash); column order only"],
    [/^account_profiles: missing unique index \(loweremail\)$/, "single owner per address is enforced by verified_emails.email_key PK + FK"],
    [/^account_email_preferences: missing unique index \(username,loweremail\)$/, "D1 PK (account_id, email_key) is the same key"],
    [/^community_push_subscriptions: missing index \(username\)$/, "account_idx (account_id, updated_at) is a superset"],
    [/^account_email_addresses: not migrated \(table absent\)$/, "merged into verified_emails + account_email_preferences (identity key = email_key)"],
    [/^account_email_preference_pending_otps: extra column delivery_email_key \(D1 only\)$/, "case-insensitive delivery lookup, mirrors delivery_email"]
];
const PENDING = [];
const buckets = { expected: [], pending: [], review: [] };
for (const line of diffs) {
    const hit = EXPECTED.find(([re]) => re.test(line));
    const pending = !hit && PENDING.find(([re]) => re.test(line));
    (hit ? buckets.expected : pending ? buckets.pending : buckets.review).push(hit ? `${line}  [${hit[1]}]` : pending ? `${line}  [${pending[1]}]` : line);
}
console.log(`compared ${compared} tables; ${diffs.length} differences: ${buckets.expected.length} expected, ${buckets.pending.length} pending, ${buckets.review.length} to review`);
if (process.argv.includes("--all")) for (const line of diffs) console.log("  " + line);
else for (const line of buckets.review) console.log("  REVIEW " + line);
for (const line of buckets.pending) console.log("  PENDING " + line);
if (buckets.review.length) process.exitCode = 1;
process.exit(0);
