// Verifies src/db/schema.ts against a database built from the SQL migrations:
// every migration table must be described by drizzle with the same column
// order, names, notnull/pk flags, and every drizzle foreign key must exist in
// the migration (and vice versa).
import test from "node:test";
import assert from "node:assert/strict";
import { getTableConfig, sqliteTable, SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { eq, sql } from "drizzle-orm";
import { createFakeD1, asD1 } from "./fake-d1.ts";
import { createDb, guard, runBatch, changesOf } from "../src/db/db.ts";
import * as schema from "../src/db/schema.ts";
import { loginUsers } from "../src/db/schema.ts";

function migratedDb() {
    const fake = createFakeD1();
    fake.applyMigration("../migrations/0001_account_core.sql");
    fake.applyMigration("../migrations/0002_login_security.sql");
    fake.applyMigration("../migrations/0003_community_sso.sql"); fake.applyMigration("../migrations/0004_community_core.sql"); fake.applyMigration("../migrations/0005_community_push.sql"); fake.applyMigration("../migrations/0006_account_emails_language_sync.sql");
    fake.applyMigration("../migrations/0007_community_sponsor_badges.sql");
    return fake;
}

const INTERNAL_TABLES = new Set(["sqlite_sequence", "d1_migrations"]);

test("drizzle schema matches the migration DDL exactly", () => {
    const fake = migratedDb();
    const raw = fake._raw;
    const migrationTables = (raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
        .map(r => r.name)
        .filter(n => !n.startsWith("sqlite_") && !n.startsWith("_cf") && !INTERNAL_TABLES.has(n));
    const drizzleTables = Object.values(schema).filter(t => typeof t === "object" && "getSQL" in t) as unknown as SQLiteTable[];
    const drizzleNames = new Set(drizzleTables.map(t => getTableConfig(t).name));
    for (const name of migrationTables) assert.ok(drizzleNames.has(name), `migration table ${name} missing from schema.ts`);
    for (const table of drizzleTables) {
        const cfg = getTableConfig(table);
        assert.ok(migrationTables.includes(cfg.name), `schema table ${cfg.name} has no migration`);
        const info = raw.prepare(`PRAGMA table_info("${cfg.name}")`).all() as { name: string; notnull: number; pk: number }[];
        assert.deepEqual(info.map(c => c.name), cfg.columns.map(c => c.name), `${cfg.name} column order`);
        const byName = new Map(info.map(c => [c.name, c]));
        const compositePk = new Set(cfg.primaryKeys.flatMap(pk => pk.columns.map(c => c.name)));
        for (const col of cfg.columns) {
            const actual = byName.get(col.name)!;
            assert.equal(Boolean(col.notNull), actual.notnull === 1 || actual.pk >= 1, `${cfg.name}.${col.name} notnull`);
            assert.equal(col.primary || compositePk.has(col.name), actual.pk >= 1, `${cfg.name}.${col.name} primary key`);
            const DRIZZLE_TO_SQLITE: Record<string, string> = { string: "text", number: "integer", boolean: "integer", buffer: "blob", array: "text", json: "text", bigint: "integer" };
            const expectedType = col.getSQLType().toLowerCase();
            const actualType = (actual as unknown as { type: string }).type.toLowerCase();
            assert.ok(actualType === expectedType || (expectedType === "text" && actualType === "text"), `${cfg.name}.${col.name} type ${actualType} != ${expectedType}`);
        }
        const fks = (raw.prepare(`PRAGMA foreign_key_list("${cfg.name}")`).all() as { table: string; from: string; to: string; on_delete: string; on_update: string }[])
            .map(f => `${f.from}->${f.table}.${f.to}:${f.on_delete.toLowerCase()}/${f.on_update.toLowerCase()}`)
            .sort();
        const drizzleFks = cfg.foreignKeys
            .map(fk => {
                const ref = fk.reference();
                return `${ref.columns[0].name}->${getTableConfig(ref.foreignTable).name}.${ref.foreignColumns[0].name}:${(fk.onDelete ?? "NO ACTION").toLowerCase()}/${(fk.onUpdate ?? "NO ACTION").toLowerCase()}`;
            })
            .sort();
        assert.deepEqual(drizzleFks, fks, `${cfg.name} foreign keys`);
    }
});

test("drizzle generated SQL is valid SQLite and round-trips typed values", async () => {
    const fake = migratedDb();
    const db = createDb(asD1(fake));
    const dialect = new SQLiteSyncDialect();
    // Render the insert through the dialect to prove the generated SQL parses.
    const now = new Date("2026-12-24T07:00:00.000Z");
    const insert = db.insert(loginUsers).values({
        username: "alice", usernameKey: "alice", accountId: "00000000-0000-4000-8000-000000000001",
        passwordSalt: "s", passwordHash: "h", createdAt: now, passwordChangedAt: null
    });
    dialect.sqlToQuery(insert.getSQL());
    const r = await insert.run();
    assert.equal(changesOf(r), 1);
    const row = await db.select().from(loginUsers).where(eq(loginUsers.username, "alice")).get();
    assert.ok(row);
    assert.ok(row.createdAt instanceof Date);
    assert.equal(row.createdAt.toISOString(), now.toISOString());
    assert.equal(row.status, "active");
    assert.equal(row.sessionEpoch, 1);
    const upd = await db.update(loginUsers).set({ sessionEpoch: 2 }).where(eq(loginUsers.accountId, "missing")).run();
    assert.equal(changesOf(upd), 0);
});

test("guard() aborts a batch whose conditional write missed", async () => {
    const fake = migratedDb();
    const db = createDb(asD1(fake));
    const accountId = "00000000-0000-4000-8000-000000000002";
    await db.insert(loginUsers).values({ username: "bob", usernameKey: "bob", accountId, passwordSalt: "s", passwordHash: "h" }).run();
    const results = await runBatch(db, [
        db.update(loginUsers).set({ sessionEpoch: 2 }).where(eq(loginUsers.accountId, accountId)),
        guard(db, 1)
    ]);
    assert.equal(changesOf(results[0]), 1);
    await assert.rejects(runBatch(db, [
        db.update(loginUsers).set({ sessionEpoch: 3 }).where(eq(loginUsers.accountId, "missing")),
        guard(db, 1)
    ]), /CHECK constraint failed|ok = 1/i);
    // Earlier zero-row writes are covered by postconditions; a missing one commits.
    await runBatch(db, [
        db.update(loginUsers).set({ sessionEpoch: 9 }).where(eq(loginUsers.accountId, "missing")),
        db.insert(loginUsers).values({ username: "carol", usernameKey: "carol", accountId: "00000000-0000-4000-8000-000000000003", passwordSalt: "s", passwordHash: "h" }),
        guard(db, 1, sqliteTableExists("carol"))
    ]);
});

function sqliteTableExists(name: string) {
    return sql`EXISTS (SELECT 1 FROM login_users WHERE username = ${name})`;
}
