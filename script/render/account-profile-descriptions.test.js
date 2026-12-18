const test = require("node:test");
const assert = require("node:assert/strict");
const {
    PROFILE_DESCRIPTION_CLEANUP_MIGRATION_KEY,
    LEGACY_PROFILE_DESCRIPTION_SEEDS,
    PROFILE_DESCRIPTION_SEEDS,
    ensureProfileDescriptionMigration
} = require("./account-profile-descriptions");

function makePool({ existingMigrationKeys = [], seedRowsUpdated = 6, failUpdate = false } = {}) {
    const calls = [];
    const client = {
        async query(sql, values) {
            calls.push({ scope: "client", sql, values });
            if (sql.includes("INSERT INTO app_migrations")) {
                return { rowCount: existingMigrationKeys.includes(values[0]) ? 0 : 1, rows: [] };
            }
            if (sql.includes("UPDATE account_profiles")) {
                if (failUpdate) throw new Error("description update failed");
                return { rowCount: seedRowsUpdated, rows: [] };
            }
            return { rowCount: 0, rows: [] };
        },
        release() { calls.push({ scope: "client", sql: "RELEASE" }); }
    };
    const pool = {
        async query(sql, values) {
            calls.push({ scope: "pool", sql, values });
            return { rowCount: 0, rows: [] };
        },
        async connect() { calls.push({ scope: "pool", sql: "CONNECT" }); return client; }
    };
    return { pool, calls };
}

test("profile migration clears only known generated descriptions and never seeds random bios", async () => {
    const { pool, calls } = makePool({ seedRowsUpdated: 6 });
    const result = await ensureProfileDescriptionMigration(pool);

    assert.deepEqual(result, { applied: true, updatedRows: 6 });
    assert.match(calls[0].sql, /ALTER TABLE account_profiles ADD COLUMN IF NOT EXISTS description TEXT/);
    const markers = calls.filter(call => call.sql.includes("INSERT INTO app_migrations"));
    assert.deepEqual(markers.map(marker => marker.values[0]), [PROFILE_DESCRIPTION_CLEANUP_MIGRATION_KEY]);
    const cleanup = calls.find(call => call.sql.includes("UPDATE account_profiles"));
    assert.ok(cleanup);
    assert.match(cleanup.sql, /SET description = NULL\s+WHERE description = ANY\(\$1::text\[\]\)/);
    assert.doesNotMatch(cleanup.sql, /random\(\)|floor\(/i);
    assert.equal(cleanup.values.length, 1, "the SQL uses one placeholder for the whole text array");
    assert.deepEqual(cleanup.values, [[...PROFILE_DESCRIPTION_SEEDS, ...LEGACY_PROFILE_DESCRIPTION_SEEDS]]);
    assert.equal(PROFILE_DESCRIPTION_SEEDS.length, 6);
    assert.equal(LEGACY_PROFILE_DESCRIPTION_SEEDS.length, 6);
    assert.equal(calls.filter(call => call.sql === "BEGIN").length, 1);
    assert.equal(calls.filter(call => call.sql === "COMMIT").length, 1);
});

test("cleanup migration does not overwrite user-authored descriptions or run twice", async () => {
    const { pool, calls } = makePool({ existingMigrationKeys: [PROFILE_DESCRIPTION_CLEANUP_MIGRATION_KEY] });
    const result = await ensureProfileDescriptionMigration(pool);

    assert.deepEqual(result, { applied: false, updatedRows: 0 });
    assert.equal(calls.some(call => call.sql.includes("UPDATE account_profiles")), false);
    assert.equal(calls.filter(call => call.sql === "COMMIT").length, 1);
});

test("profile description cleanup rolls back and releases the connection on failure", async () => {
    const { pool, calls } = makePool({ failUpdate: true });

    await assert.rejects(ensureProfileDescriptionMigration(pool), /description update failed/);
    assert.ok(calls.some(call => call.sql === "ROLLBACK"));
    assert.ok(calls.some(call => call.sql === "RELEASE"));
});
