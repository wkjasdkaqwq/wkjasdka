const COMMUNITY_PROFILE_SYNC_FIELDS = Object.freeze([
    "name",
    "avatar",
    "gender",
    "birthDate",
    "phone",
    "email",
    "language",
    "appearance",
    "displayFormat"
]);
const COMMUNITY_PROFILE_BACKFILL_FIELDS = Object.freeze(["name", "avatar"]);
const COMMUNITY_PROFILE_REQUIRED_CONNECTION_FIELDS = Object.freeze(["name", "avatar"]);

const COMMUNITY_PROFILE_SYNC_FIELD_SET = new Set(COMMUNITY_PROFILE_SYNC_FIELDS);
const COMMUNITY_HANDLE_ALLOCATION_LOCK = "community-profile-public-handle-allocation-v1";

function normalizeCommunityProfileSyncFields(value) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > COMMUNITY_PROFILE_SYNC_FIELDS.length) return null;
    const fields = [...new Set(value)];
    if (fields.some(field => typeof field !== "string" || !COMMUNITY_PROFILE_SYNC_FIELD_SET.has(field))) return null;
    return fields;
}

function normalizeCommunityConnectionFields(value) {
    const fields = normalizeCommunityProfileSyncFields(value);
    if (fields === null) return null;
    return [...new Set([...COMMUNITY_PROFILE_REQUIRED_CONNECTION_FIELDS, ...fields])];
}

async function initialCommunityUsername(client, username) {
    const existing = await client.query(
        `SELECT community_username FROM community_profiles WHERE username = $1 LIMIT 1`,
        [username]
    );
    if (existing.rows[0]?.community_username) return existing.rows[0].community_username;

    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [COMMUNITY_HANDLE_ALLOCATION_LOCK]);
    const source = await client.query(`SELECT uid FROM account_profiles WHERE username = $1 LIMIT 1`, [username]);
    if (!source.rows.length) return null;
    const isTaken = async candidate => {
        const result = await client.query(
            `SELECT 1 FROM community_profiles
             WHERE LOWER(community_username) = LOWER($1) AND username <> $2
             LIMIT 1`,
            [candidate, username]
        );
        return result.rowCount > 0;
    };
    if (!await isTaken(username)) return username;
    const base = `member-${source.rows[0].uid}`;
    let candidate = base;
    let suffix = 2;
    while (await isTaken(candidate)) {
        candidate = `${base}-${suffix}`;
        suffix += 1;
    }
    return candidate;
}

async function importCommunityProfileFields(client, username, fields) {
    const selectedFields = normalizeCommunityProfileSyncFields(fields);
    if (selectedFields === null) throw new TypeError("The selected Community profile fields are invalid.");
    const communityUsername = await initialCommunityUsername(client, username);
    if (!communityUsername) return false;

    const result = await client.query(
        `INSERT INTO community_profiles (
            username, community_username, uid, nickname, gender, birth_date, avatar_key, phone_number,
            email, preferred_locale, appearance_preference, display_format, updated_at
         )
         SELECT profile.username,
                $3,
                profile.uid,
                -- Community's name support is the display nickname only; legal names are not imported.
                CASE WHEN 'name' = ANY($2::text[]) THEN profile.nickname END,
                CASE WHEN 'gender' = ANY($2::text[]) THEN profile.gender END,
                CASE WHEN 'birthDate' = ANY($2::text[]) THEN profile.birth_date END,
                CASE WHEN 'avatar' = ANY($2::text[]) THEN to_jsonb(profile)->>'avatar_key' END,
                CASE WHEN 'phone' = ANY($2::text[]) THEN phone.phone_number END,
                CASE WHEN 'email' = ANY($2::text[]) THEN profile.email END,
                CASE WHEN 'language' = ANY($2::text[]) THEN language.primary_locale END,
                CASE WHEN 'appearance' = ANY($2::text[]) THEN appearance.appearance_preference END,
                CASE WHEN 'displayFormat' = ANY($2::text[]) THEN COALESCE(display_format.display_format, $4::jsonb) END,
                NOW()
         FROM account_profiles profile
         LEFT JOIN account_phone_numbers phone ON phone.username = profile.username
         LEFT JOIN account_language_preferences language ON language.username = profile.username
         LEFT JOIN account_appearance_preferences appearance ON appearance.username = profile.username
         LEFT JOIN account_display_format_preferences display_format ON display_format.username = profile.username
         WHERE profile.username = $1
         ON CONFLICT (username) DO UPDATE SET
            community_username = COALESCE(community_profiles.community_username, EXCLUDED.community_username),
            uid = EXCLUDED.uid,
            nickname = CASE WHEN 'name' = ANY($2::text[]) THEN EXCLUDED.nickname ELSE community_profiles.nickname END,
            gender = CASE WHEN 'gender' = ANY($2::text[]) THEN EXCLUDED.gender ELSE community_profiles.gender END,
            birth_date = CASE WHEN 'birthDate' = ANY($2::text[]) THEN EXCLUDED.birth_date ELSE community_profiles.birth_date END,
            avatar_key = CASE WHEN 'avatar' = ANY($2::text[]) THEN EXCLUDED.avatar_key ELSE community_profiles.avatar_key END,
            phone_number = CASE WHEN 'phone' = ANY($2::text[]) THEN EXCLUDED.phone_number ELSE community_profiles.phone_number END,
            email = CASE WHEN 'email' = ANY($2::text[]) THEN EXCLUDED.email ELSE community_profiles.email END,
            preferred_locale = CASE WHEN 'language' = ANY($2::text[]) THEN EXCLUDED.preferred_locale ELSE community_profiles.preferred_locale END,
            appearance_preference = CASE WHEN 'appearance' = ANY($2::text[]) THEN EXCLUDED.appearance_preference ELSE community_profiles.appearance_preference END,
            display_format = CASE WHEN 'displayFormat' = ANY($2::text[]) THEN EXCLUDED.display_format ELSE community_profiles.display_format END,
            updated_at = NOW()
         RETURNING username`,
        [username, selectedFields, communityUsername, JSON.stringify({
            dateOrder: "YMD",
            monthDisplay: "numeric",
            dateSeparator: "period",
            timeFormat: "12-hour",
            midnightHour: "zero",
            amPmMarker: "shown"
        })]
    );
    return result.rowCount === 1;
}

async function backfillLinkedCommunityProfiles(client) {
    const result = await client.query(
        `INSERT INTO community_profiles (username, community_username, uid, nickname, avatar_key, updated_at)
         SELECT profile.username, profile.username, profile.uid, profile.nickname,
                to_jsonb(profile)->>'avatar_key', NOW()
         FROM account_profiles profile
         JOIN community_account_links links ON links.username = profile.username
         ON CONFLICT (username) DO UPDATE SET
            community_username = COALESCE(community_profiles.community_username, EXCLUDED.community_username),
            uid = EXCLUDED.uid,
            nickname = EXCLUDED.nickname,
            avatar_key = EXCLUDED.avatar_key,
            updated_at = NOW()
         RETURNING username`
    );
    return result.rowCount;
}

module.exports = {
    COMMUNITY_PROFILE_BACKFILL_FIELDS,
    COMMUNITY_PROFILE_REQUIRED_CONNECTION_FIELDS,
    COMMUNITY_PROFILE_SYNC_FIELDS,
    backfillLinkedCommunityProfiles,
    importCommunityProfileFields,
    normalizeCommunityConnectionFields,
    normalizeCommunityProfileSyncFields
};
