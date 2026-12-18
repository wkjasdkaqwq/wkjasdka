const test = require("node:test");
const assert = require("node:assert/strict");
const {
    PROFILE_DESCRIPTION_MIGRATION_KEY,
    PROFILE_DESCRIPTION_ENGLISH_MIGRATION_KEY,
    LEGACY_PROFILE_DESCRIPTION_SEEDS,
    PROFILE_DESCRIPTION_SEEDS,
    ensureProfileDescriptionMigration
} = require("./account-profile-descriptions");

function makePool({
    existingMigrationKeys = [PROFILE_DESCRIPTION_MIGRATION_KEY, PROFILE_DESCRIPTION_ENGLISH_MIGRATION_KEY],
    emptyRowsUpdated = 6,
    legacyRowsUpdated = 0,
    failUpdate = false
} = {}) {
    const calls = [];
    const client = {
        async query(sql, values) {
            calls.push({ scope: "client", sql, values });
            if (sql.includes("INSERT INTO app_migrations")) {
                return { rowCount: existingMigrationKeys.includes(values[0]) ? 0 : 1, rows: [] };
            }
            if (sql.includes("UPDATE account_profiles")) {
                if (failUpdate) throw new Error("description update failed");
                const isLegacyRewrite = sql.includes("ANY($7::text[])");
                return { rowCount: isLegacyRewrite ? legacyRowsUpdated : emptyRowsUpdated, rows: [] };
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

test("profile description migration seeds expanded English and marks the legacy rewrite once", async () => {
    const { pool, calls } = makePool({
        existingMigrationKeys: [],
        emptyRowsUpdated: 6,
        legacyRowsUpdated: 0
    });
    const result = await ensureProfileDescriptionMigration(pool);

    assert.deepEqual(result, { applied: true, updatedRows: 6 });
    assert.match(calls[0].sql, /ALTER TABLE account_profiles ADD COLUMN IF NOT EXISTS description TEXT/);
    const markers = calls.filter(call => call.sql.includes("INSERT INTO app_migrations"));
    assert.deepEqual(markers.map(marker => marker.values[0]), [
        PROFILE_DESCRIPTION_MIGRATION_KEY,
        PROFILE_DESCRIPTION_ENGLISH_MIGRATION_KEY
    ]);
    const initialUpdate = calls.find(call => call.sql.includes("UPDATE account_profiles") && call.sql.includes("BTRIM(description)"));
    assert.ok(initialUpdate);
    assert.match(initialUpdate.sql, /floor\(random\(\) \* 6\)::integer \+ 1/);
    assert.deepEqual(initialUpdate.values, PROFILE_DESCRIPTION_SEEDS);
    assert.equal(PROFILE_DESCRIPTION_SEEDS.length, 6);
    assert.ok(PROFILE_DESCRIPTION_SEEDS.every(description => description.length > 100));
    assert.ok(PROFILE_DESCRIPTION_SEEDS.every(description => !/[\u3400-\u9fff]/u.test(description)));
    const legacyUpdate = calls.find(call => call.sql.includes("ANY($7::text[])"));
    assert.ok(legacyUpdate);
    assert.deepEqual(legacyUpdate.values, [...PROFILE_DESCRIPTION_SEEDS, LEGACY_PROFILE_DESCRIPTION_SEEDS]);
    assert.equal(calls.filter(call => call.sql === "COMMIT").length, 2);
});

test("English migration replaces only known legacy Chinese descriptions once", async () => {
    const { pool, calls } = makePool({
        existingMigrationKeys: [PROFILE_DESCRIPTION_MIGRATION_KEY],
        legacyRowsUpdated: 6
    });
    const result = await ensureProfileDescriptionMigration(pool);

    assert.deepEqual(result, { applied: true, updatedRows: 6 });
    assert.equal(calls.some(call => call.sql.includes("BTRIM(description)")), false);
    const rewrite = calls.find(call => call.sql.includes("ANY($7::text[])"));
    assert.ok(rewrite);
    assert.match(rewrite.sql, /WHERE description = ANY\(\$7::text\[\]\)/);
    assert.deepEqual(rewrite.values[6], LEGACY_PROFILE_DESCRIPTION_SEEDS);
});

test("profile description migrations do not overwrite descriptions after both markers exist", async () => {
    const { pool, calls } = makePool();
    const result = await ensureProfileDescriptionMigration(pool);

    assert.deepEqual(result, { applied: false, updatedRows: 0 });
    assert.equal(calls.some(call => call.sql.includes("UPDATE account_profiles")), false);
    assert.equal(calls.filter(call => call.sql === "COMMIT").length, 2);
});

test("profile description migration rolls back and releases the connection on failure", async () => {
    const { pool, calls } = makePool({ existingMigrationKeys: [], failUpdate: true });

    await assert.rejects(ensureProfileDescriptionMigration(pool), /description update failed/);
    assert.ok(calls.some(call => call.sql === "ROLLBACK"));
    assert.ok(calls.some(call => call.sql === "RELEASE"));
});
