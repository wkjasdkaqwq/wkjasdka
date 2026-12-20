const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { Pool } = require("pg");
const profileSync = require("./community-profile-sync");
const avatarStorage = require("./avatar-storage");
const { AvatarImageError } = require("./avatar-image");

// Opt in only to a dedicated LOCAL PostgreSQL instance. Each run creates and
// drops its own randomly named schema, without touching production accounts.
const pgPort = process.env.AVATAR_CONCURRENCY_TEST_PG_PORT;
const source = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");

function section(start, end) {
    const first = source.indexOf(start);
    const last = source.indexOf(end, first + start.length);
    assert.ok(first >= 0 && last > first, `Missing server section: ${start}`);
    return source.slice(first, last);
}

const lockAndCleanup = section('const AVATAR_REFERENCE_LOCK =', '\nasync function requireSession(');
const syncRoute = section('app.post("/api/account/community-profile/sync"', '\napp.post("/api/account/avatar"');
const uploadRoute = section('app.post("/api/account/avatar"', '\napp.put("/api/account/profile"');
const registerRoute = section('app.post("/api/community/register"', '\napp.get("/api/community/community-page"');
const backfillBlock = section('    const communityProfileBackfillClient = await pool.connect();', '\n    const communityHandleClient = await pool.connect();');

function ordered(text, ...parts) {
    let previous = -1;
    for (const part of parts) {
        const position = text.indexOf(part, previous + 1);
        assert.ok(position > previous, `Expected ${part} after prior operation`);
        previous = position;
    }
}

test("all existing-avatar writers and reclamation take the same transaction lock before use", () => {
    ordered(lockAndCleanup, 'BEGIN ISOLATION LEVEL READ COMMITTED', 'await lockAvatarReferences(client)', 'const references = await client.query', 'await deleteAvatarObject(avatarKey, uid)', 'await client.query("COMMIT")');
    ordered(syncRoute, 'BEGIN ISOLATION LEVEL READ COMMITTED', 'await lockAvatarReferences(client)', 'await importCommunityProfileFields', 'await client.query("COMMIT")');
    ordered(registerRoute, 'BEGIN ISOLATION LEVEL READ COMMITTED', 'await lockAvatarReferences(client)', 'await importCommunityProfileFields', 'await client.query("COMMIT")');
    ordered(backfillBlock, 'BEGIN ISOLATION LEVEL READ COMMITTED', 'await lockAvatarReferences(communityProfileBackfillClient)', 'await backfillLinkedCommunityProfiles', 'await communityProfileBackfillClient.query("COMMIT")');
    assert.match(lockAndCleanup, /references\.rows\[0\]\?\.is_referenced === false/);
    assert.match(uploadRoute, /avatar_key IS NOT DISTINCT FROM \$3/);
    assert.match(uploadRoute, /status\(409\).*Your avatar changed in another request/);
    const uncertain = section('// The UPDATE may still commit after a connection failure', '\n    if (updated.rowCount !== 1)');
    assert.doesNotMatch(uncertain, /await deleteAvatarObject/);
});

function deferred() {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    return { promise, resolve };
}

function response() {
    return {
        statusCode: 200,
        set() { return this; },
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitUntil(predicate, label) {
    for (let i = 0; i < 100; i += 1) {
        if (await predicate()) return;
        await sleep(20);
    }
    throw new Error(`Timed out waiting for ${label}`);
}

function avatarKey(uid = 42) {
    return `avatars/${uid}/${crypto.randomUUID()}.webp`;
}

async function createHarness(t) {
    assert.match(pgPort, /^[0-9]{1,5}$/);
    assert.ok(Number(pgPort) > 0 && Number(pgPort) <= 65535);
    const schema = `avatar_race_${crypto.randomBytes(8).toString("hex")}`;
    const connection = { host: "127.0.0.1", port: Number(pgPort), user: "postgres", database: "postgres", password: "unused-test-value", ssl: false, sslnegotiation: "postgres" };
    const admin = new Pool({ ...connection, options: "-c search_path=public" });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const db = new Pool({ ...connection, options: `-c search_path=${schema} -c application_name=${schema}`, max: 12 });
    t.after(async () => {
        await db.end();
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await admin.end();
    });
    await db.query(`
        CREATE TABLE account_profiles (
            username text PRIMARY KEY, uid bigint NOT NULL UNIQUE, nickname text,
            gender text, birth_date date, email text, avatar_key text
        );
        CREATE TABLE community_profiles (
            username text PRIMARY KEY, community_username text, uid bigint NOT NULL,
            nickname text, gender text, birth_date date, avatar_key text, phone_number text,
            email text, preferred_locale text, appearance_preference text,
            display_format jsonb, updated_at timestamptz DEFAULT now()
        );
        CREATE TABLE community_account_links (
            username text PRIMARY KEY, link_method text, selected_profile_fields text[],
            initial_profile_synced_at timestamptz, manual_profile_synced_at timestamptz,
            last_manual_profile_fields text[]
        );
        CREATE TABLE account_phone_numbers (username text PRIMARY KEY, phone_number text);
        CREATE TABLE account_language_preferences (username text PRIMARY KEY, primary_locale text);
        CREATE TABLE account_appearance_preferences (username text PRIMARY KEY, appearance_preference text);
        CREATE TABLE account_display_format_preferences (username text PRIMARY KEY, display_format jsonb);
        CREATE TABLE app_migrations (migration_key text PRIMARY KEY);
    `);
    const hooks = {};
    const objects = new Set();
    const deleted = [];
    const pool = {
        connect: () => db.connect(),
        async query(sql, values) {
            const result = await db.query(sql, values);
            if (sql.includes("SELECT profile.uid, to_jsonb(profile)->>'avatar_key' AS avatar_key") && hooks.afterUploadLookup) {
                await hooks.afterUploadLookup(result, values);
            }
            if (sql.includes("SET avatar_key = $1") && hooks.afterUploadUpdate) {
                await hooks.afterUploadUpdate(result, values);
            }
            return result;
        }
    };
    const routes = {};
    const app = { post(route, ...handlers) { routes[route] = handlers.at(-1); } };
    const noMiddleware = () => {};
    const context = vm.createContext({
        app, pool, console,
        requireSession: noMiddleware,
        requireCommunitySession: noMiddleware,
        parseAvatarMultipart: noMiddleware,
        isAccountSessionCurrent: async () => true,
        AvatarImageError,
        AvatarStorageConfigurationError: avatarStorage.AvatarStorageConfigurationError,
        createAvatarObjectKey: avatarStorage.createAvatarObjectKey,
        isAvatarObjectKeyForUser: avatarStorage.isAvatarObjectKeyForUser,
        getR2Client() { return {}; },
        async putAvatarObject(key) { objects.add(key); },
        async getAvatarReadUrl(key) {
            if (hooks.signFailure) throw new Error("signing unavailable");
            return `https://avatar.invalid/${key}`;
        },
        async deleteAvatarObject(key) {
            if (hooks.beforeDelete) await hooks.beforeDelete(key);
            objects.delete(key);
            deleted.push(key);
        },
        async normalizeAvatarImage() { return { buffer: Buffer.from("normalized") }; },
        normalizeCommunityProfileSyncFields: profileSync.normalizeCommunityProfileSyncFields,
        normalizeCommunityConnectionFields: profileSync.normalizeCommunityConnectionFields,
        COMMUNITY_PROFILE_BACKFILL_FIELDS: profileSync.COMMUNITY_PROFILE_BACKFILL_FIELDS,
        async importCommunityProfileFields(...args) {
            const result = await profileSync.importCommunityProfileFields(...args);
            if (hooks.afterImport) await hooks.afterImport(...args);
            return result;
        },
        async backfillLinkedCommunityProfiles(...args) {
            const result = await profileSync.backfillLinkedCommunityProfiles(...args);
            if (hooks.afterBackfill) await hooks.afterBackfill();
            return result;
        }
    });
    vm.runInContext(`${lockAndCleanup}\n${syncRoute}\n${uploadRoute}\n${registerRoute}\n` +
        `globalThis.cleanup = deleteAvatarObjectIfUnreferenced;\n` +
        `globalThis.runBackfill = async () => { ${backfillBlock} };`, context, { filename: "server-avatar-sections.js" });
    async function call(route, body = {}, file = null) {
        const res = response();
        const req = { body, file, loginSession: { username: "alice", token_hash: "test" }, communitySession: { username: "alice" } };
        await routes[route](req, res);
        return res;
    }
    const sync = fields => call("/api/account/community-profile/sync", { selectedProfileFields: fields });
    const upload = () => call("/api/account/avatar", {}, { buffer: Buffer.from("input"), mimetype: "image/png" });
    const register = () => call("/api/community/register", { confirm: true, selectedProfileFields: [] });
    async function seed(accountKey, communityKey, linked = true) {
        await db.query("INSERT INTO account_profiles (username, uid, nickname, gender, birth_date, email, avatar_key) VALUES ('alice', 42, 'Alice', 'female', '2000-01-01', 'alice@example.test', $1)", [accountKey]);
        if (linked) {
            await db.query("INSERT INTO community_account_links (username, link_method) VALUES ('alice', 'test')");
            await db.query("INSERT INTO community_profiles (username, uid, community_username, avatar_key, nickname) VALUES ('alice', 42, 'alice-community', $1, 'Before')", [communityKey]);
        }
        if (accountKey) objects.add(accountKey);
        if (communityKey) objects.add(communityKey);
    }
    async function current() {
        const result = await db.query(`SELECT account.avatar_key AS account_key, community.avatar_key AS community_key,
                                              community.nickname AS community_name, community.gender AS community_gender
                                       FROM account_profiles account LEFT JOIN community_profiles community USING (username)
                                       WHERE account.username = 'alice'`);
        return result.rows[0];
    }
    async function waitForLock() {
        await waitUntil(async () => {
            const result = await db.query(
                `SELECT COUNT(*)::int AS waiting FROM pg_stat_activity
                 WHERE application_name = $1 AND wait_event_type = 'Lock' AND wait_event = 'advisory'`,
                [schema]
            );
            return result.rows[0].waiting > 0;
        }, "an advisory lock waiter");
    }
    return { db, hooks, objects, deleted, context, sync, upload, register, seed, current, waitForLock };
}

test("avatar reference races with real PostgreSQL", { skip: !pgPort, timeout: 30000 }, async t => {
    await t.test("uncommitted manual sync protects K1 while upload replaces it with K2", async t => {
        const h = await createHarness(t);
        const k0 = avatarKey(), k1 = avatarKey();
        await h.seed(k1, k0);
        const entered = deferred(), release = deferred();
        h.hooks.afterImport = async () => { entered.resolve(); await release.promise; };
        const syncing = h.sync(["avatar"]);
        await entered.promise;
        const uploading = h.upload();
        await waitUntil(async () => (await h.current()).account_key !== k1, "upload CAS commit");
        await h.waitForLock();
        const middle = await h.current();
        assert.equal(middle.community_key, k0, "the sync is still uncommitted");
        assert.ok(h.objects.has(k1));
        assert.ok(!h.deleted.includes(k1), "cleanup must wait for the syncing transaction");
        release.resolve();
        const [synced, uploaded] = await Promise.all([syncing, uploading]);
        assert.equal(synced.statusCode, 200);
        assert.equal(uploaded.statusCode, 200);
        const final = await h.current();
        assert.equal(final.community_key, k1);
        assert.notEqual(final.account_key, k1);
        assert.ok(h.objects.has(k1));
        assert.ok(h.objects.has(final.account_key));
        assert.ok(!h.objects.has(k0), "the now-unreferenced previous Community avatar can be reclaimed");
    });

    await t.test("cleanup holds the lock between its reference check and object deletion", async t => {
        const h = await createHarness(t);
        const old = avatarKey(), current = avatarKey();
        await h.seed(current, current);
        h.objects.add(old);
        const entered = deferred(), release = deferred();
        let imported = false;
        h.hooks.beforeDelete = async key => { if (key === old) { entered.resolve(); await release.promise; } };
        h.hooks.afterImport = async () => { imported = true; };
        const cleanup = h.context.cleanup(old, 42);
        await entered.promise;
        const syncing = h.sync(["avatar"]);
        await h.waitForLock();
        assert.equal(imported, false, "reference writer must not read while deletion holds the lock");
        release.resolve();
        await cleanup;
        assert.equal((await syncing).statusCode, 200);
        assert.equal((await h.current()).community_key, current);
        assert.ok(!h.objects.has(old));
        assert.ok(h.objects.has(current));
    });

    await t.test("Community registration waits for cleanup and imports only authorized fields", async t => {
        const h = await createHarness(t);
        const old = avatarKey(), current = avatarKey();
        await h.seed(current, null, false);
        h.objects.add(old);
        const entered = deferred(), release = deferred();
        let imported = false;
        h.hooks.beforeDelete = async key => { if (key === old) { entered.resolve(); await release.promise; } };
        h.hooks.afterImport = async () => { imported = true; };
        const cleanup = h.context.cleanup(old, 42);
        await entered.promise;
        const registering = h.register();
        await h.waitForLock();
        assert.equal(imported, false);
        release.resolve();
        await cleanup;
        const registered = await registering;
        assert.equal(registered.statusCode, 200);
        assert.deepEqual(Array.from(registered.body.importedFields), ["name", "avatar"]);
        const final = await h.current();
        assert.equal(final.community_key, current);
        assert.equal(final.community_name, "Alice");
        assert.equal(final.community_gender, null, "gender was not authorized");
        assert.ok(h.objects.has(current));
    });

    await t.test("one-time legacy backfill waits for cleanup before reading avatar keys", async t => {
        const h = await createHarness(t);
        const old = avatarKey(), current = avatarKey();
        await h.seed(current, old);
        // The old key is not referenced, so it is eligible for the paused delete.
        await h.db.query("UPDATE community_profiles SET avatar_key = NULL WHERE username = 'alice'");
        const entered = deferred(), release = deferred();
        let backfilled = false;
        h.hooks.beforeDelete = async key => { if (key === old) { entered.resolve(); await release.promise; } };
        h.hooks.afterBackfill = async () => { backfilled = true; };
        const cleanup = h.context.cleanup(old, 42);
        await entered.promise;
        const backfill = h.context.runBackfill();
        await h.waitForLock();
        assert.equal(backfilled, false);
        release.resolve();
        await cleanup;
        await backfill;
        assert.equal((await h.current()).community_key, current);
        assert.ok(h.objects.has(current));
        const migration = await h.db.query("SELECT migration_key FROM app_migrations WHERE migration_key = 'community_profiles_backfill_nickname_avatar_v1'");
        assert.equal(migration.rowCount, 1);
    });

    await t.test("non-avatar sync does not copy an unselected avatar", async t => {
        const h = await createHarness(t);
        const old = avatarKey(), current = avatarKey();
        await h.seed(current, old);
        assert.equal((await h.sync(["name"])).statusCode, 200);
        const final = await h.current();
        assert.equal(final.community_key, old);
        assert.equal(final.community_name, "Alice");
        assert.ok(h.objects.has(old));
    });

    await t.test("non-avatar sync does not wait for slow avatar cleanup", async t => {
        const h = await createHarness(t);
        const unused = avatarKey(), current = avatarKey();
        await h.seed(current, null);
        h.objects.add(unused);
        const entered = deferred(), release = deferred();
        h.hooks.beforeDelete = async () => { entered.resolve(); await release.promise; };
        const cleanup = h.context.cleanup(unused, 42);
        await entered.promise;
        try {
            const result = await Promise.race([h.sync(["name"]), sleep(1500).then(() => null)]);
            assert.ok(result, "name-only sync must not wait for object deletion");
            assert.equal(result.statusCode, 200);
        } finally {
            release.resolve();
            await cleanup;
        }
    });

    await t.test("simultaneous uploads keep optimistic CAS and discard only the loser", async t => {
        const h = await createHarness(t);
        const old = avatarKey();
        await h.seed(old, old);
        const bothLooked = deferred(), release = deferred();
        let lookups = 0;
        h.hooks.afterUploadLookup = async () => {
            lookups += 1;
            if (lookups === 2) bothLooked.resolve();
            await release.promise;
        };
        const first = h.upload(), second = h.upload();
        await bothLooked.promise;
        release.resolve();
        const results = await Promise.all([first, second]);
        assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 409]);
        const final = await h.current();
        assert.equal(final.community_key, old);
        assert.notEqual(final.account_key, old);
        assert.ok(h.objects.has(old));
        assert.ok(h.objects.has(final.account_key));
        assert.equal(h.deleted.length, 1, "only the losing fresh upload was deleted");
        assert.notEqual(h.deleted[0], final.account_key);
    });

    await t.test("uncertain upload outcome never deletes a key already copied to Community", async t => {
        const h = await createHarness(t);
        const old = avatarKey();
        await h.seed(old, old);
        let uncertainKey;
        h.hooks.afterUploadUpdate = async (_result, values) => {
            h.hooks.afterUploadUpdate = null;
            uncertainKey = values[0];
            assert.equal((await h.sync(["avatar"])).statusCode, 200);
            const replacement = avatarKey();
            h.objects.add(replacement);
            await h.db.query("UPDATE account_profiles SET avatar_key = $1 WHERE username = 'alice'", [replacement]);
            const error = new Error("simulated lost commit acknowledgement");
            error.code = "ECONNRESET";
            throw error;
        };
        const result = await h.upload();
        assert.equal(result.statusCode, 503);
        assert.equal(result.body.message, "Unable to save the avatar right now.");
        const final = await h.current();
        assert.equal(final.community_key, uncertainKey);
        assert.notEqual(final.account_key, uncertainKey);
        assert.ok(h.objects.has(uncertainKey));
        assert.ok(!h.deleted.includes(uncertainKey));
    });

    await t.test("known pre-commit upload errors retain their response and cleanup behavior", async t => {
        const h = await createHarness(t);
        const old = avatarKey();
        await h.seed(old, old);
        h.hooks.signFailure = true;
        const signingError = await h.upload();
        assert.equal(signingError.statusCode, 503);
        assert.equal(signingError.body.message, "Unable to prepare the avatar response right now.");
        assert.equal(h.deleted.length, 1);
        assert.ok(!h.objects.has(h.deleted[0]));
        assert.ok(h.objects.has(old));
        h.hooks.signFailure = false;
        await h.db.query("ALTER TABLE account_profiles DROP COLUMN avatar_key");
        const missingColumn = await h.upload();
        assert.equal(missingColumn.statusCode, 503);
        assert.equal(missingColumn.body.message, "Avatar database setup is not complete yet.");
        assert.equal(h.deleted.length, 2);
        assert.ok(!h.objects.has(h.deleted[1]));
        assert.ok(h.objects.has(old));
    });

    await t.test("failed object cleanup remains best effort and releases its transaction lock", async t => {
        const h = await createHarness(t);
        const old = avatarKey(), current = avatarKey();
        await h.seed(current, old);
        h.hooks.beforeDelete = async key => { if (key === old) throw new Error("storage unavailable"); };
        const result = await h.sync(["avatar"]);
        assert.equal(result.statusCode, 200);
        assert.equal((await h.current()).community_key, current);
        assert.ok(h.objects.has(old));
        h.hooks.beforeDelete = null;
        await h.context.cleanup(old, 42);
        assert.ok(!h.objects.has(old));
    });
});
