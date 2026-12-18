"use strict";

const PROFILE_DESCRIPTION_MIGRATION_KEY = "account_profile_random_descriptions_v1";
const PROFILE_DESCRIPTION_SEEDS = Object.freeze([
    "喜欢记录生活中的小发现，保持好奇，慢慢前进。",
    "在这里分享日常与灵感，也期待认识新朋友。",
    "热爱交流与探索，正在收集有趣的瞬间。",
    "喜欢简单的生活，也乐于尝试新鲜事物。",
    "认真生活，偶尔分享一些想法和小故事。",
    "欢迎来到我的主页，一起分享生活里的新鲜事。"
]);

async function ensureProfileDescriptionMigration(pool) {
    if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
        throw new TypeError("Profile description migration requires a PostgreSQL pool.");
    }

    await pool.query("ALTER TABLE account_profiles ADD COLUMN IF NOT EXISTS description TEXT");
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const migration = await client.query(
            `INSERT INTO app_migrations (migration_key)
             VALUES ($1)
             ON CONFLICT (migration_key) DO NOTHING
             RETURNING migration_key`,
            [PROFILE_DESCRIPTION_MIGRATION_KEY]
        );

        if (migration.rowCount !== 1) {
            await client.query("COMMIT");
            return { applied: false, updatedRows: 0 };
        }

        const updated = await client.query(
            `UPDATE account_profiles
             SET description = (ARRAY[$1::text, $2::text, $3::text, $4::text, $5::text, $6::text])[floor(random() * 6)::integer + 1]
             WHERE description IS NULL OR BTRIM(description) = ''`,
            PROFILE_DESCRIPTION_SEEDS
        );
        await client.query("COMMIT");
        return { applied: true, updatedRows: updated.rowCount || 0 };
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

module.exports = {
    PROFILE_DESCRIPTION_MIGRATION_KEY,
    PROFILE_DESCRIPTION_SEEDS,
    ensureProfileDescriptionMigration
};
