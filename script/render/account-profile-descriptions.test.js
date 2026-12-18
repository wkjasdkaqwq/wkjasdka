const test = require("node:test");
const assert = require("node:assert/strict");
const {
    PROFILE_DESCRIPTION_MIGRATION_KEY,
    PROFILE_DESCRIPTION_SEEDS,
    ensureProfileDescriptionMigration
} = require("./account-profile-descriptions");

function makePool({ migrationRowCount = 1, updatedRowCount = 6, failUpdate = false } = {}) {
    const calls = [];
    const client = {
        async query(sql, values) {
            calls.push({ scope: "client", sql, values });
            if (sql.includes("INSERT INTO app_migrations")) return { rowCount: migrationRowCount, rows: [] };
            if (sql.includes("UPDATE account_profiles")) {
                if (failUpdate) throw new Error("seed failed");
                return { rowCount: updatedRowCount, rows: [] };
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

test("profile description migration adds the column and randomly fills only empty descriptions once", async () => {
    const { pool, calls } = makePool();
    const result = await ensureProfileDescriptionMigration(pool);

    assert.deepEqual(result, { applied: true, updatedRows: 6 });
    assert.match(calls[0].sql, /ALTER TABLE account_profiles ADD COLUMN IF NOT EXISTS description TEXT/);
    const marker = calls.find(call => call.sql.includes("INSERT INTO app_migrations"));
    assert.deepEqual(marker.values, [PROFILE_DESCRIPTION_MIGRATION_KEY]);
    const update = calls.find(call => call.sql.includes("UPDATE account_profiles"));
    assert.ok(update);
    assert.match(update.sql, /floor\(random\(\) \* 6\)::integer \+ 1/);
    assert.match(update.sql, /WHERE description IS NULL OR BTRIM\(description\) = ''/);
    assert.deepEqual(update.values, PROFILE_DESCRIPTION_SEEDS);
    assert.ok(calls.some(call => call.sql === "COMMIT"));
});

test("profile description migration does not reseed after its migration marker exists", async () => {
    const { pool, calls } = makePool({ migrationRowCount: 0 });
    const result = await ensureProfileDescriptionMigration(pool);

    assert.deepEqual(result, { applied: false, updatedRows: 0 });
    assert.equal(calls.some(call => call.sql.includes("UPDATE account_profiles")), false);
    assert.ok(calls.some(call => call.sql === "COMMIT"));
});

test("profile description migration rolls back and releases the connection on failure", async () => {
    const { pool, calls } = makePool({ failUpdate: true });

    await assert.rejects(ensureProfileDescriptionMigration(pool), /seed failed/);
    assert.ok(calls.some(call => call.sql === "ROLLBACK"));
    assert.ok(calls.some(call => call.sql === "RELEASE"));
});
