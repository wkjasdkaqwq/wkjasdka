const test = require("node:test");
const assert = require("node:assert/strict");
const {
    COMMUNITY_PROFILE_BACKFILL_FIELDS,
    COMMUNITY_PROFILE_REQUIRED_CONNECTION_FIELDS,
    COMMUNITY_PROFILE_SYNC_FIELDS,
    backfillLinkedCommunityProfiles,
    importCommunityProfileFields,
    normalizeCommunityConnectionFields,
    normalizeCommunityProfileSyncFields
} = require("./community-profile-sync");

test("Community profile import fields are allowlisted, deduplicated and reject malformed input", () => {
    assert.deepEqual(normalizeCommunityProfileSyncFields(undefined), []);
    assert.deepEqual(normalizeCommunityProfileSyncFields(["avatar", "name", "avatar"]), ["avatar", "name"]);
    assert.deepEqual(normalizeCommunityProfileSyncFields([...COMMUNITY_PROFILE_SYNC_FIELDS]), [...COMMUNITY_PROFILE_SYNC_FIELDS]);
    assert.equal(normalizeCommunityProfileSyncFields(["userId"]), null);
    assert.equal(normalizeCommunityProfileSyncFields("avatar"), null);
    assert.equal(normalizeCommunityProfileSyncFields(["avatar", "password"]), null);
    assert.equal(normalizeCommunityProfileSyncFields(new Array(10).fill("name")), null);
});

test("Community connection always authorizes name and avatar, while preserving other valid selections", () => {
    assert.deepEqual(COMMUNITY_PROFILE_REQUIRED_CONNECTION_FIELDS, ["name", "avatar"]);
    assert.deepEqual(normalizeCommunityConnectionFields([]), ["name", "avatar"]);
    assert.deepEqual(normalizeCommunityConnectionFields(["email", "avatar", "gender", "birthDate"]), ["name", "avatar", "email", "gender", "birthDate"]);
    assert.equal(normalizeCommunityConnectionFields(["userId"]), null);
});

test("manual profile import updates only explicitly selected Community columns", async () => {
    let statement;
    const client = {
        async query(sql, values) {
            if (sql.includes("SELECT community_username")) return { rowCount: 1, rows: [{ community_username: "alice-community" }] };
            statement = { sql, values };
            return { rowCount: 1, rows: [{ username: "alice" }] };
        }
    };

    assert.equal(await importCommunityProfileFields(client, "alice", ["name", "avatar", "gender", "birthDate"]), true);
    assert.deepEqual(statement.values, ["alice", ["name", "avatar", "gender", "birthDate"], "alice-community", JSON.stringify({ dateOrder: "YMD", monthDisplay: "numeric", dateSeparator: "period", timeFormat: "12-hour", midnightHour: "zero", amPmMarker: "shown" })]);
    assert.match(statement.sql, /INSERT INTO community_profiles/);
    assert.match(statement.sql, /community_username = COALESCE\(community_profiles\.community_username, EXCLUDED\.community_username\)/);
    assert.match(statement.sql, /FROM account_profiles profile/);
    assert.match(statement.sql, /nickname = CASE WHEN 'name' = ANY\(\$2::text\[\]\)/);
    assert.match(statement.sql, /gender = CASE WHEN 'gender' = ANY\(\$2::text\[\]\)/);
    assert.match(statement.sql, /birth_date = CASE WHEN 'birthDate' = ANY\(\$2::text\[\]\)/);
    assert.match(statement.sql, /CASE WHEN 'gender' = ANY\(\$2::text\[\]\) THEN profile\.gender END/);
    assert.match(statement.sql, /CASE WHEN 'birthDate' = ANY\(\$2::text\[\]\) THEN profile\.birth_date END/);
    assert.match(statement.sql, /avatar_key = CASE WHEN 'avatar' = ANY\(\$2::text\[\]\)/);
    assert.match(statement.sql, /phone_number = CASE WHEN 'phone' = ANY\(\$2::text\[\]\)/);
    assert.doesNotMatch(statement.sql, /profile\.(?:first_name|last_name)|specialgo_uid|userId/i,
        "Community accepts nickname under the name group, but not legal name or a separate UID field");
    assert.doesNotMatch(statement.sql, /description\s*=\s*CASE/i, "Community-owned descriptions are never overwritten by imports");
});

test("new Community profiles choose a collision-safe initial handle", async () => {
    const statements = [];
    const client = {
        async query(sql, values) {
            statements.push({ sql, values });
            if (sql.includes("SELECT community_username")) return { rowCount: 0, rows: [] };
            if (sql.includes("SELECT pg_advisory_xact_lock")) return { rowCount: 1, rows: [] };
            if (sql.includes("SELECT uid FROM account_profiles")) return { rowCount: 1, rows: [{ uid: 55 }] };
            if (sql.includes("LOWER(community_username) = LOWER($1)")) {
                return values[0] === "alice" ? { rowCount: 1, rows: [{ taken: 1 }] } : { rowCount: 0, rows: [] };
            }
            if (sql.includes("INSERT INTO community_profiles")) return { rowCount: 1, rows: [{ username: "alice" }] };
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    };

    assert.equal(await importCommunityProfileFields(client, "alice", ["name", "avatar"]), true);
    const insert = statements.find(item => item.sql.includes("INSERT INTO community_profiles"));
    assert.equal(insert.values[2], "member-55");
    assert.match(insert.sql, /community_username/);
});

test("profile import reports when the source account profile no longer exists", async () => {
    const result = await importCommunityProfileFields({
        async query() { return { rowCount: 0, rows: [] }; }
    }, "missing", ["name"]);
    assert.equal(result, false);
});

test("one-time linked-account backfill imports only nickname and avatar", async () => {
    let statement;
    const importedCount = await backfillLinkedCommunityProfiles({
        async query(sql, values) {
            statement = { sql, values };
            return { rowCount: 3, rows: [{ username: "alice" }, { username: "bob" }, { username: "casey" }] };
        }
    });

    assert.equal(importedCount, 3);
    assert.deepEqual(COMMUNITY_PROFILE_BACKFILL_FIELDS, ["name", "avatar"]);
    assert.equal(statement.values, undefined);
    assert.match(statement.sql, /INSERT INTO community_profiles \(username, community_username, uid, nickname, avatar_key, updated_at\)/);
    assert.match(statement.sql, /JOIN community_account_links links ON links\.username = profile\.username/);
    assert.match(statement.sql, /nickname = EXCLUDED\.nickname/);
    assert.match(statement.sql, /avatar_key = EXCLUDED\.avatar_key/);
    assert.match(statement.sql, /community_username = COALESCE\(community_profiles\.community_username, EXCLUDED\.community_username\)/);
    assert.doesNotMatch(statement.sql, /phone_number|specialgo_uid|preferred_locale|appearance_preference|profile\.email/i);
    assert.doesNotMatch(statement.sql, /description\s*=/i);
});
