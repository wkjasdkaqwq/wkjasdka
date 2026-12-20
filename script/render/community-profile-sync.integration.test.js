const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { Pool } = require('pg');

// Explicit opt-in against a disposable local PostgreSQL instance; never production.
const pgPort = process.env.COMMUNITY_SYNC_TEST_PG_PORT;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hash = token => crypto.createHash('sha256').update(token).digest('hex');
async function unusedPort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return port;
}

test('manual Community synchronization writes only the selected current values', { skip: !pgPort, timeout: 90000 }, async t => {
    assert.match(pgPort, /^[0-9]{1,5}$/);
    const schema = `community_sync_${crypto.randomBytes(8).toString('hex')}`;
    const connection = { host: '127.0.0.1', port: Number(pgPort), user: 'postgres', database: 'postgres', password: 'unused', ssl: false };
    const admin = new Pool(connection);
    let db;
    let child;
    let output = '';
    t.after(async () => {
        if (child && child.exitCode === null && child.signalCode === null) {
            child.kill('SIGTERM');
            await Promise.race([new Promise(resolve => child.once('exit', resolve)), sleep(3000)]);
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }
        if (db) await db.end();
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await admin.end();
    });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const options = `-c search_path=${schema}`;
    db = new Pool({ ...connection, options });
    const port = await unusedPort();
    const url = `http://127.0.0.1:${port}`;
    const databaseUrl = `postgresql://postgres:unused@127.0.0.1:${pgPort}/postgres?options=${encodeURIComponent(options)}`;
    child = spawn(process.execPath, ['-e', 'require("./server.js")'], {
        cwd: __dirname,
        env: { PATH: '/usr/bin:/bin', NODE_ENV: 'test', PORT: String(port), DATABASE_URL: databaseUrl,
            EMAIL_OTP_HMAC_SECRET: 'isolated-community-sync-test-not-real' },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.on('data', chunk => { output += chunk.toString(); });
    child.stderr.on('data', chunk => { output += chunk.toString(); });
    let ready = false;
    for (let i = 0; i < 100; i += 1) {
        if (child.exitCode !== null) break;
        try { if ((await fetch(`${url}/health`)).ok) { ready = true; break; } } catch (_) {}
        await sleep(100);
    }
    assert.ok(ready, `test server failed to start: ${output}`);

    const accountToken = crypto.randomBytes(32).toString('hex');
    const communityToken = crypto.randomBytes(32).toString('hex');
    await db.query("INSERT INTO login_users (username, password_salt, password_hash) VALUES ('alice', 'salt', 'hash')");
    await db.query("INSERT INTO account_profiles (uid, username, email, first_name, last_name, nickname, birth_date, gender) VALUES (101, 'alice', 'private@example.test', 'Legal', 'Name', 'New Alice', '2000-04-05', 'female')");
    await db.query("INSERT INTO login_sessions (token_hash, username, expires_at) VALUES ($1, 'alice', NOW() + INTERVAL '1 day')", [hash(accountToken)]);
    await db.query("INSERT INTO community_sessions (token_hash, username, source_session_hash, expires_at) VALUES ($1, 'alice', $2, NOW() + INTERVAL '1 day')", [hash(communityToken), hash(accountToken)]);
    await db.query("INSERT INTO community_account_links (username, link_method, selected_profile_fields) VALUES ('alice', 'explicit_confirmation', ARRAY['name', 'avatar'])");
    await db.query("INSERT INTO community_profiles (username, community_username, uid, nickname, gender, birth_date, email, description, preferred_locale, appearance_preference) VALUES ('alice', 'alice-community', 101, 'Old Alice', 'male', '1990-01-01', 'community@example.test', 'Community owned', 'en', 'light')");
    await db.query("INSERT INTO account_language_preferences (username, primary_locale) VALUES ('alice', 'zh-CN')");
    await db.query("INSERT INTO account_appearance_preferences (username, appearance_preference) VALUES ('alice', 'dark')");
    const format = { dateOrder: 'DMY', monthDisplay: 'numeric', dateSeparator: 'slash', timeFormat: '24-hour', midnightHour: 'zero', amPmMarker: 'shown' };
    await db.query("INSERT INTO account_display_format_preferences (username, display_format) VALUES ('alice', $1)", [format]);

    async function api(method, route, body, community = false) {
        const headers = community ? { Cookie: `wkjasdka_community_session=${communityToken}` } : { Authorization: `Bearer ${accountToken}` };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(`${url}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(12000) });
        return { status: response.status, body: await response.json() };
    }
    const preference = () => api('GET', '/api/community/posts/profile-preferences', undefined, true);
    const profile = () => api('GET', '/api/community/posts/profile/alice-community', undefined, true);
    const before = await preference();
    assert.equal(before.body.preferredLocale, 'en');
    assert.equal((await profile()).body.nickname, 'Old Alice', 'source edits must not leak without manual authorization');

    const fields = ['name', 'gender', 'birthDate', 'language', 'appearance', 'displayFormat'];
    const synced = await api('POST', '/api/account/community-profile/sync', { selectedProfileFields: fields });
    assert.equal(synced.status, 200, JSON.stringify(synced.body));
    assert.deepEqual(synced.body.syncedFields, fields);
    const after = await preference();
    assert.equal(after.body.preferredLocale, 'zh-CN');
    assert.equal(after.body.appearancePreference, 'dark');
    assert.deepEqual(after.body.displayFormat, format);
    assert.notEqual(after.body.profileVersion, before.body.profileVersion);
    const imported = await profile();
    assert.equal(imported.body.nickname, 'New Alice');
    assert.equal(imported.body.gender, 'female');
    assert.equal(imported.body.birthDate, '2000-04-05');
    assert.equal(imported.body.description, 'Community owned');
    const row = (await db.query("SELECT email, phone_number FROM community_profiles WHERE username = 'alice'")).rows[0];
    assert.equal(row.email, 'community@example.test');
    assert.equal(row.phone_number, null);

    await db.query("UPDATE account_profiles SET nickname = 'Later Account Name', gender = 'male' WHERE username = 'alice'");
    await db.query("UPDATE account_appearance_preferences SET appearance_preference = 'light' WHERE username = 'alice'");
    assert.equal((await profile()).body.nickname, 'New Alice');
    assert.equal((await preference()).body.appearancePreference, 'dark');
    const partial = await api('POST', '/api/account/community-profile/sync', { selectedProfileFields: ['gender'] });
    assert.equal(partial.status, 200);
    assert.equal((await profile()).body.gender, 'male');
    assert.equal((await profile()).body.nickname, 'New Alice');
    assert.equal((await preference()).body.appearancePreference, 'dark');
    assert.equal((await api('POST', '/api/account/community-profile/sync', { selectedProfileFields: ['password'] })).status, 400);
});
