const test = require("node:test");
const assert = require("node:assert/strict");
const {
    COMMUNITY_PROFILE_SYNC_FIELDS,
    importCommunityProfileFields,
    normalizeCommunityProfileSyncFields
} = require("./community-profile-sync");

test("Community profile import fields are allowlisted, deduplicated and reject malformed input", () => {
    assert.deepEqual(normalizeCommunityProfileSyncFields(undefined), []);
    assert.deepEqual(normalizeCommunityProfileSyncFields(["avatar", "name", "avatar"]), ["avatar", "name"]);
    assert.deepEqual(normalizeCommunityProfileSyncFields([...COMMUNITY_PROFILE_SYNC_FIELDS]), [...COMMUNITY_PROFILE_SYNC_FIELDS]);
    assert.equal(normalizeCommunityProfileSyncFields("avatar"), null);
    assert.equal(normalizeCommunityProfileSyncFields(["avatar", "password"]), null);
    assert.equal(normalizeCommunityProfileSyncFields(new Array(8).fill("name")), null);
});

test("manual profile import updates only explicitly selected Community columns", async () => {
    let statement;
    const client = {
        async query(sql, values) {
            statement = { sql, values };
            return { rowCount: 1, rows: [{ username: "alice" }] };
        }
    };

    assert.equal(await importCommunityProfileFields(client, "alice", ["name", "avatar"]), true);
    assert.deepEqual(statement.values, ["alice", ["name", "avatar"]]);
    assert.match(statement.sql, /INSERT INTO community_profiles/);
    assert.match(statement.sql, /FROM account_profiles profile/);
    assert.match(statement.sql, /nickname = CASE WHEN 'name' = ANY\(\$2::text\[\]\)/);
    assert.match(statement.sql, /avatar_key = CASE WHEN 'avatar' = ANY\(\$2::text\[\]\)/);
    assert.match(statement.sql, /phone_number = CASE WHEN 'phone' = ANY\(\$2::text\[\]\)/);
    assert.doesNotMatch(statement.sql, /description\s*=\s*CASE/i, "Community-owned descriptions are never overwritten by imports");
});

test("profile import reports when the source account profile no longer exists", async () => {
    const result = await importCommunityProfileFields({
        async query() { return { rowCount: 0, rows: [] }; }
    }, "missing", ["name"]);
    assert.equal(result, false);
});
