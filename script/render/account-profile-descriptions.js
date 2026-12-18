"use strict";

const PROFILE_DESCRIPTION_MIGRATION_KEY = "account_profile_random_descriptions_v1";
const PROFILE_DESCRIPTION_ENGLISH_MIGRATION_KEY = "account_profile_expanded_english_descriptions_v1";
const LEGACY_PROFILE_DESCRIPTION_SEEDS = Object.freeze([
    "喜欢记录生活中的小发现，保持好奇，慢慢前进。",
    "在这里分享日常与灵感，也期待认识新朋友。",
    "热爱交流与探索，正在收集有趣的瞬间。",
    "喜欢简单的生活，也乐于尝试新鲜事物。",
    "认真生活，偶尔分享一些想法和小故事。",
    "欢迎来到我的主页，一起分享生活里的新鲜事。"
]);
const PROFILE_DESCRIPTION_SEEDS = Object.freeze([
    "I love noticing the small discoveries tucked into everyday life. Staying curious, learning as I go, and taking things one step at a time help me keep moving forward.",
    "I enjoy sharing bits of daily life and the ideas that inspire me. I’m always happy to meet new people, trade stories, and discover fresh perspectives along the way.",
    "I’m drawn to thoughtful conversations and new things to explore. These days, I’m collecting the little moments that make life interesting and the stories that come with them.",
    "I appreciate a simple, balanced way of life, but I’m always open to trying something new. A new place, pastime, or idea can turn an ordinary day into a welcome adventure.",
    "I try to live with care and make room for the little things that matter. Every so often, I share a thought, a small story, or a moment that brightened my day.",
    "Welcome to my profile. I enjoy sharing everyday moments and new discoveries, and I hope we can exchange stories, ideas, and a little inspiration along the way."
]);

async function runDescriptionMigration(pool, migrationKey, updateSql, updateValues) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const migration = await client.query(
            `INSERT INTO app_migrations (migration_key)
             VALUES ($1)
             ON CONFLICT (migration_key) DO NOTHING
             RETURNING migration_key`,
            [migrationKey]
        );

        if (migration.rowCount !== 1) {
            await client.query("COMMIT");
            return { applied: false, updatedRows: 0 };
        }

        const updated = await client.query(updateSql, updateValues);
        await client.query("COMMIT");
        return { applied: true, updatedRows: updated.rowCount || 0 };
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function ensureProfileDescriptionMigration(pool) {
    if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
        throw new TypeError("Profile description migration requires a PostgreSQL pool.");
    }

    await pool.query("ALTER TABLE account_profiles ADD COLUMN IF NOT EXISTS description TEXT");

    const initialMigration = await runDescriptionMigration(
        pool,
        PROFILE_DESCRIPTION_MIGRATION_KEY,
        `UPDATE account_profiles
         SET description = (ARRAY[$1::text, $2::text, $3::text, $4::text, $5::text, $6::text])[floor(random() * 6)::integer + 1]
         WHERE description IS NULL OR BTRIM(description) = ''`,
        PROFILE_DESCRIPTION_SEEDS
    );
    const englishRewriteMigration = await runDescriptionMigration(
        pool,
        PROFILE_DESCRIPTION_ENGLISH_MIGRATION_KEY,
        `UPDATE account_profiles
         SET description = (ARRAY[$1::text, $2::text, $3::text, $4::text, $5::text, $6::text])[floor(random() * 6)::integer + 1]
         WHERE description = ANY($7::text[])`,
        [...PROFILE_DESCRIPTION_SEEDS, LEGACY_PROFILE_DESCRIPTION_SEEDS]
    );

    return {
        applied: initialMigration.applied || englishRewriteMigration.applied,
        updatedRows: initialMigration.updatedRows + englishRewriteMigration.updatedRows
    };
}

module.exports = {
    PROFILE_DESCRIPTION_MIGRATION_KEY,
    PROFILE_DESCRIPTION_ENGLISH_MIGRATION_KEY,
    LEGACY_PROFILE_DESCRIPTION_SEEDS,
    PROFILE_DESCRIPTION_SEEDS,
    ensureProfileDescriptionMigration
};
