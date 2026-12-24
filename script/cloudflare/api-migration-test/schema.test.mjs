// Run with Node.js >= 22.5: node --test schema.test.mjs
// Uses only an in-memory SQLite database; no D1 or remote resources are touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const sql = readFileSync(new URL('./migrations/0001_initial.sql', import.meta.url), 'utf8');
const future = '2030-01-01T12:34:56.789Z';
const tables = {
    login_users: 'username password_salt password_hash created_at password_changed_at',
    login_sessions: 'token_hash session_id username created_at user_agent device_name expires_at',
    account_totp: 'username secret_ciphertext secret_iv secret_tag enabled_at setup_expires_at setup_attempts management_failed_attempts management_failure_window_started_at last_used_step created_at',
    account_recovery_code_sets: 'username enabled_at disabled_at updated_at',
    account_two_step_settings: 'username enabled_at updated_at',
    account_recovery_codes: 'id username code_hash code_ciphertext code_iv code_tag created_at used_at',
    account_recovery_action_otps: 'username session_token_hash action method destination code_hash attempts created_at expires_at consumed_at',
    account_recovery_action_send_events: 'id username target_hash ip_hash created_at',
    login_totp_challenges: 'token_hash username attempts selected_method selected_destination_hash code_hash code_expires_at webauthn_challenge created_at last_attempt_at expires_at',
    login_mfa_send_events: 'id username destination_hash ip_hash created_at',
    account_phone_numbers: 'username phone_number verified_at',
    account_phone_pending_otps: 'username phone_number session_token_hash userid code_hash expires_at attempts created_at',
    account_phone_send_reservations: 'username session_token_hash challenge_id created_at',
    account_phone_send_events: 'id username phone_hash ip_hash created_at',
    account_webauthn_users: 'username user_id created_at',
    account_passkeys: 'credential_id username public_key counter transports device_type backed_up display_name created_at',
    account_passkey_registration_challenges: 'challenge username session_token_hash created_at expires_at',
    account_passkey_authentication_challenges: 'challenge username session_token_hash created_at expires_at',
    login_session_handoffs: 'handoff_token_hash session_token_hash created_at expires_at consumed_at',
    community_sso_codes: 'code_hash state_hash code_challenge client_id redirect_uri source_session_hash created_at expires_at consumed_at',
    community_sessions: 'token_hash username source_session_hash created_at expires_at',
    community_account_links: 'username linked_at link_method selected_profile_fields initial_profile_synced_at manual_profile_synced_at last_manual_profile_fields',
    community_posts: 'id username content created_at is_hidden',
    community_post_reactions: 'post_id username reaction created_at updated_at',
    community_post_bookmarks: 'post_id username created_at',
    community_post_views: 'post_id username created_at',
    community_post_comments: 'id post_id username content created_at',
    app_migrations: 'migration_key applied_at',
    account_language_preferences: 'username primary_locale additional_locales updated_at',
    account_appearance_preferences: 'username appearance_preference updated_at',
    account_display_format_preferences: 'username display_format updated_at',
    account_language_sync_codes: 'code_hash state_hash code_challenge source_session_hash created_at expires_at consumed_at',
    account_language_sync_sessions: 'token_hash username source_session_hash created_at expires_at revoked_at',
    account_profiles: 'uid username email first_name last_name nickname birth_date gender description created_at avatar_key',
    community_profiles: 'username community_username uid nickname gender birth_date description avatar_key specialgo_uid phone_number email preferred_locale appearance_preference display_format created_at updated_at',
    community_friend_requests: 'id user_a user_b requester_username status created_at updated_at',
    community_push_subscriptions: 'endpoint username p256dh auth created_at updated_at',
    account_email_addresses: 'email_id username email created_at',
    account_email_preferences: 'username email use_for_account_verification verification_state enable_effective_at disable_effective_at receive_security_notifications updated_at',
    account_email_preference_pending_otps: 'username email delivery_email action session_token_hash code_hash attempts created_at expires_at',
    account_email_unverified_addresses: 'id username email created_at',
    account_email_pending_otps: 'username email session_token_hash code_hash attempts created_at expires_at',
    account_email_send_events: 'id username email_hash ip_hash created_at',
    registration_email_challenges: 'email code_hash attempts created_at expires_at consumed_at',
    registration_email_send_events: 'id email ip_hash created_at',
    registration_email_tickets: 'token_hash email created_at expires_at consumed_at'
};
const indexes = `login_users_username_case_insensitive_idx login_sessions_session_id_idx login_sessions_expires_at_idx
account_recovery_codes_status_idx account_recovery_action_send_account_idx account_recovery_action_send_target_idx account_recovery_action_send_ip_idx
login_totp_challenges_expires_idx login_totp_challenges_failure_window_idx login_mfa_send_account_idx login_mfa_send_destination_idx login_mfa_send_ip_idx
account_phone_pending_expires_idx account_phone_send_account_idx account_phone_send_phone_idx account_phone_send_ip_idx
account_passkeys_username_created_idx account_passkey_challenges_expires_idx account_passkey_auth_challenges_expires_idx
community_sso_codes_expires_at_idx community_sessions_expires_at_idx community_posts_feed_idx community_posts_user_feed_idx
community_post_reactions_post_reaction_idx community_post_bookmarks_user_created_idx community_post_comments_post_created_idx community_post_comments_user_created_idx
account_profiles_email_case_insensitive_idx community_friend_requests_requester_created_idx community_friend_requests_pending_recipient_idx
community_push_subscriptions_username_idx community_profiles_community_username_ci_idx account_email_addresses_email_case_insensitive_idx
account_email_addresses_user_created_idx account_email_preferences_user_email_ci_idx account_email_preference_pending_otps_expires_idx
account_email_unverified_addresses_user_email_ci_idx account_email_unverified_addresses_user_created_idx account_email_pending_otps_expires_idx
account_email_send_user_idx account_email_send_email_idx account_email_send_ip_idx registration_email_send_events_email_created_idx
registration_email_send_events_ip_created_idx registration_email_tickets_email_created_idx account_language_sync_codes_expires_at_idx
account_language_sync_sessions_source_idx`.trim().split(/\s+/);

// Expected child-column, parent table/column and ON UPDATE action. Every listed
// foreign key has ON DELETE CASCADE; the source has deliberately different
// update actions between account-owned and community-owned tables.
const userOnly = `login_sessions account_totp account_recovery_code_sets account_two_step_settings
account_recovery_codes account_recovery_action_send_events login_totp_challenges login_mfa_send_events
account_phone_numbers account_webauthn_users account_passkeys community_account_links account_language_preferences
account_appearance_preferences account_display_format_preferences account_profiles account_email_addresses
account_email_preferences account_email_unverified_addresses account_email_send_events`.trim().split(/\s+/);
const userAndSession = `account_recovery_action_otps account_phone_pending_otps account_phone_send_reservations
account_passkey_registration_challenges account_passkey_authentication_challenges account_email_preference_pending_otps
account_email_pending_otps`.trim().split(/\s+/);
const expectedFks = {};
for (const name of userOnly) expectedFks[name] = [['username', 'login_users', 'username', 'NO ACTION']];
for (const name of userAndSession) expectedFks[name] = [
    ['username', 'login_users', 'username', 'NO ACTION'],
    ['session_token_hash', 'login_sessions', 'token_hash', 'NO ACTION']
];
expectedFks.login_session_handoffs = [['session_token_hash', 'login_sessions', 'token_hash', 'NO ACTION']];
for (const name of ['community_sso_codes', 'account_language_sync_codes']) {
    expectedFks[name] = [['source_session_hash', 'login_sessions', 'token_hash', 'NO ACTION']];
}
for (const name of ['community_sessions', 'account_language_sync_sessions']) {
    expectedFks[name] = [['username', 'login_users', 'username', 'NO ACTION'], ['source_session_hash', 'login_sessions', 'token_hash', 'NO ACTION']];
}
for (const name of ['community_posts', 'community_profiles', 'community_push_subscriptions']) {
    expectedFks[name] = [['username', 'login_users', 'username', 'CASCADE']];
}
for (const name of ['community_post_reactions', 'community_post_bookmarks', 'community_post_views', 'community_post_comments']) {
    expectedFks[name] = [['username', 'login_users', 'username', 'CASCADE'], ['post_id', 'community_posts', 'id', 'NO ACTION']];
}
expectedFks.community_friend_requests = ['user_a', 'user_b', 'requester_username'].map(column => [column, 'login_users', 'username', 'CASCADE']);

function database() {
    const db = new DatabaseSync(':memory:');
    // Local SQLite needs per-connection enforcement; D1 enables this itself.
    db.exec('PRAGMA foreign_keys = ON');
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    db.exec(sql);
    return db;
}
function addUser(db, name) {
    db.prepare('INSERT INTO login_users (username, password_salt, password_hash) VALUES (?, ?, ?)').run(name, 'salt', 'hash');
}
function addSession(db, user = 'alice', token = 'session') {
    db.prepare('INSERT INTO login_sessions (token_hash, username, expires_at) VALUES (?, ?, ?)').run(token, user, future);
}
function reject(db, query, params = []) {
    assert.throws(() => db.prepare(query).run(...params), /constraint|malformed JSON|datatype mismatch|primary locale must not occur/i, query);
}
function names(rows) { return rows.map(row => row.name).sort(); }

test('baseline creates the complete final table and column set and all explicit indexes', () => {
    const db = database();
    try {
        assert.deepEqual(names(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()), Object.keys(tables).sort());
        assert.deepEqual(names(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND sql IS NOT NULL").all()), [...indexes].sort());
        for (const [table, columns] of Object.entries(tables)) {
            const info = db.prepare(`PRAGMA table_info(${table})`).all();
            assert.deepEqual(names(info), columns.split(/\s+/).sort(), table);
            assert.match(db.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(table).sql, /\bSTRICT$/i, table);
        }
        for (const [table, column] of [['account_profiles', 'avatar_key'], ['community_profiles', 'community_username'], ['account_phone_pending_otps', 'code_hash']]) {
            const info = db.prepare(`PRAGMA table_info(${table})`).all().find(c => c.name === column);
            assert.ok(info, `${table}.${column}`);
            if (column !== 'avatar_key') assert.equal(info.notnull, 1, `${table}.${column}`);
        }
        const idx = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'community_friend_requests_pending_recipient_idx'").get().sql;
        assert.match(idx, /WHERE status = 'pending'/i);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { db.close(); }
});

test('all foreign key targets and delete/update actions match the source', () => {
    const db = database();
    try {
        for (const table of Object.keys(tables)) {
            const actual = db.prepare(`PRAGMA foreign_key_list(${table})`).all()
                .map(f => [f.from, f.table, f.to, f.on_update, f.on_delete].join('/')).sort();
            const expected = (expectedFks[table] || []).map(f => [...f, 'CASCADE'].join('/')).sort();
            assert.deepEqual(actual, expected, table);
        }
    } finally { db.close(); }
});

test('idempotent create statements preserve existing rows and never seed or reset data', () => {
    const db = database();
    try {
        const code = sql.replace(/^\s*--.*$/gm, '');
        assert.doesNotMatch(code, /^\s*(?:DROP|DELETE|ALTER)\b/im);
        const createCount = (code.match(/\bCREATE\b/gi) || []).length;
        assert.equal(createCount, (code.match(/\bCREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|TRIGGER)\s+IF\s+NOT\s+EXISTS\b/gi) || []).length);
        assert.equal(db.prepare('SELECT count(*) AS n FROM app_migrations').get().n, 0);
        addUser(db, 'alice'); addSession(db);
        db.prepare('INSERT INTO community_posts (username, content) VALUES (?, ?)').run('alice', 'preserve');
        db.prepare('INSERT INTO account_language_preferences (username, primary_locale, additional_locales) VALUES (?, ?, ?)').run('alice', 'en', '["fr"]');
        db.exec(sql); db.exec(sql);
        assert.equal(db.prepare('SELECT count(*) AS n FROM login_users').get().n, 1);
        assert.equal(db.prepare('SELECT content FROM community_posts').get().content, 'preserve');
        assert.equal(db.prepare('SELECT additional_locales FROM account_language_preferences').get().additional_locales, '["fr"]');
        assert.equal(db.prepare('SELECT count(*) AS n FROM app_migrations').get().n, 0);
    } finally { db.close(); }
});

test('ASCII identity and email uniqueness fail closed, including NUL and Unicode', () => {
    const db = database();
    try {
        addUser(db, 'Alice'); addUser(db, 'bob'); addUser(db, 'charlie');
        reject(db, 'INSERT INTO login_users (username, password_salt, password_hash) VALUES (?, ?, ?)', ['aLiCe', 's', 'h']);
        for (const name of ['Émile', 'alice\0suffix']) reject(db, 'INSERT INTO login_users (username, password_salt, password_hash) VALUES (?, ?, ?)', [name, 's', 'h']);
        db.prepare('INSERT INTO community_profiles (username, community_username, uid) VALUES (?, ?, ?)').run('Alice', 'Handle', 1);
        reject(db, 'INSERT INTO community_profiles (username, community_username, uid) VALUES (?, ?, ?)', ['bob', 'HANDLE', 2]);
        reject(db, 'INSERT INTO community_profiles (username, community_username, uid) VALUES (?, ?, ?)', ['bob', 'é', 2]);
        reject(db, 'INSERT INTO community_profiles (username, uid) VALUES (?, ?)', ['bob', 2]);
        reject(db, 'INSERT INTO community_profiles (username, community_username, uid) VALUES (?, ?, ?)', ['bob', 'bob', -1]);
        const profile = 'INSERT INTO account_profiles (uid, username, email, first_name, last_name, nickname, birth_date, gender) VALUES (?, ?, ?, ?, ?, ?, ?, ?)';
        db.prepare(profile).run(1, 'Alice', 'Foo@Example.test', 'F', 'L', 'N', '2000-01-01', 'female');
        reject(db, 'INSERT INTO account_profiles (username, email, first_name, last_name, nickname, birth_date, gender) VALUES (?, ?, ?, ?, ?, ?, ?)', ['bob', 'bob@example.test', 'F', 'L', 'N', '2000-01-01', 'male']);
        reject(db, profile, [-1, 'bob', 'bob@example.test', 'F', 'L', 'N', '2000-01-01', 'male']);
        reject(db, profile, [2, 'bob', 'foo@example.test', 'F', 'L', 'N', '2000-01-01', 'male']);
        reject(db, profile, [2, 'bob', 'é@example.test', 'F', 'L', 'N', '2000-01-01', 'male']);
        reject(db, profile, [2, 'bob', 'bob@example.test', 'F', 'L', 'N', '2000-1-1', 'male']);
        reject(db, 'UPDATE community_profiles SET birth_date = ? WHERE username = ?', ['not-a-date', 'Alice']);
        db.prepare('INSERT INTO account_email_addresses (username, email) VALUES (?, ?)').run('Alice', 'One@Example.test');
        reject(db, 'INSERT INTO account_email_addresses (username, email) VALUES (?, ?)', ['bob', 'one@example.test']);
        db.prepare('INSERT INTO account_email_preferences (username, email) VALUES (?, ?)').run('Alice', 'A@Example.test');
        reject(db, 'INSERT INTO account_email_preferences (username, email) VALUES (?, ?)', ['Alice', 'a@example.test']);
        db.prepare('INSERT INTO account_email_unverified_addresses (username, email) VALUES (?, ?)').run('Alice', 'Other@Example.test');
        reject(db, 'INSERT INTO account_email_unverified_addresses (username, email) VALUES (?, ?)', ['Alice', 'other@example.test']);
        // Unverified email may be held by different users; it must not reserve a verified address.
        db.prepare('INSERT INTO account_email_unverified_addresses (username, email) VALUES (?, ?)').run('bob', 'other@example.test');
        db.prepare('INSERT INTO account_email_addresses (username, email) VALUES (?, ?)').run('charlie', 'other@example.test');
    } finally { db.close(); }
});

test('authentication constraints reject bad attempts, action, session, and phone code', () => {
    const db = database();
    try {
        addUser(db, 'alice'); addUser(db, 'bob'); addSession(db);
        reject(db, 'INSERT INTO login_sessions (token_hash, username, expires_at) VALUES (?, ?, ?)', ['missing', 'unknown', future]);
        const otp = 'INSERT INTO account_recovery_action_otps (username, session_token_hash, action, method, destination, code_hash, attempts, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)';
        for (const [action, method, attempts] of [['oops', 'phone', 0], ['generate', 'other', 0], ['generate', 'phone', 6], ['generate', 'phone', -1]]) {
            reject(db, otp, ['alice', 'session', action, method, 'x', 'hash', attempts, future]);
        }
        db.prepare(otp).run('alice', 'session', 'two_step_disable', 'phone', 'x', 'hash', 5, future);
        reject(db, 'INSERT INTO account_phone_pending_otps (username, phone_number, session_token_hash, userid, expires_at) VALUES (?, ?, ?, ?, ?)', ['alice', '123', 'session', 'u', future]);
        reject(db, 'INSERT INTO account_email_pending_otps (username, email, session_token_hash, code_hash, attempts, expires_at) VALUES (?, ?, ?, ?, ?, ?)', ['alice', 'x', 'session', 'hash', 6, future]);
        reject(db, 'INSERT INTO account_email_preference_pending_otps (username, email, delivery_email, action, session_token_hash, code_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)', ['alice', 'x', 'y', 'oops', 'session', 'hash', future]);
        reject(db, 'INSERT INTO registration_email_challenges (email, code_hash, attempts, expires_at) VALUES (?, ?, ?, ?)', ['x', 'hash', -1, future]);
        db.prepare('INSERT INTO account_recovery_codes (username, code_hash) VALUES (?, ?)').run('alice', 'h');
        reject(db, 'INSERT INTO account_recovery_codes (username, code_hash) VALUES (?, ?)', ['alice', 'h']);
        db.prepare('INSERT INTO account_phone_numbers (username, phone_number) VALUES (?, ?)').run('alice', '123');
        reject(db, 'INSERT INTO account_phone_numbers (username, phone_number) VALUES (?, ?)', ['bob', '123']);
        db.prepare('INSERT INTO account_webauthn_users (username, user_id) VALUES (?, ?)').run('alice', 'web-id');
        reject(db, 'INSERT INTO account_webauthn_users (username, user_id) VALUES (?, ?)', ['bob', 'web-id']);
        reject(db, 'INSERT INTO account_passkeys (credential_id, username, public_key, device_type, backed_up, display_name) VALUES (?, ?, ?, ?, ?, ?)', ['k', 'alice', Buffer.from('key'), 'singleDevice', 2, 'n']);
    } finally { db.close(); }
});

test('email verification state and date consistency are enforced', () => {
    const db = database();
    try {
        addUser(db, 'alice');
        const q = 'INSERT INTO account_email_preferences (username, email, verification_state, enable_effective_at, disable_effective_at) VALUES (?, ?, ?, ?, ?)';
        reject(db, q, ['alice', '1@x', 'pending_enable', null, null]);
        reject(db, q, ['alice', '2@x', 'pending_disable', future, null]);
        reject(db, q, ['alice', '3@x', 'enabled', future, null]);
        reject(db, q, ['alice', '4@x', 'unknown', null, null]);
        db.prepare(q).run('alice', '5@x', 'pending_enable', future, null);
        db.prepare(q).run('alice', '6@x', 'pending_disable', null, future);
        const defaults = db.prepare('SELECT use_for_account_verification, receive_security_notifications FROM account_email_preferences WHERE email = ?').get('5@x');
        assert.equal(defaults.use_for_account_verification, 1); assert.equal(defaults.receive_security_notifications, 0);
    } finally { db.close(); }
});

test('JSON and primary language constraints hold on both insert and update', () => {
    const db = database();
    try {
        addUser(db, 'alice'); addUser(db, 'bob');
        const q = 'INSERT INTO account_language_preferences (username, primary_locale, additional_locales) VALUES (?, ?, ?)';
        reject(db, q, ['alice', 'en', '["en","fr"]']);
        reject(db, q, ['alice', 'en', '{}']);
        reject(db, q, ['alice', 'en', 'not-json']);
        reject(db, q, ['alice', 'xx', '[]']);
        db.prepare(q).run('alice', 'en', '["fr"]');
        reject(db, 'UPDATE account_language_preferences SET primary_locale = ? WHERE username = ?', ['fr', 'alice']);
        reject(db, 'UPDATE account_language_preferences SET additional_locales = ? WHERE username = ?', ['["en"]', 'alice']);
        db.prepare('INSERT INTO community_account_links (username, link_method) VALUES (?, ?)').run('alice', 'explicit_confirmation');
        const link = db.prepare('SELECT selected_profile_fields, last_manual_profile_fields FROM community_account_links').get();
        assert.equal(link.selected_profile_fields, '[]'); assert.equal(link.last_manual_profile_fields, '[]');
        reject(db, 'UPDATE community_account_links SET selected_profile_fields = ? WHERE username = ?', ['{}', 'alice']);
        db.prepare('INSERT INTO account_passkeys (credential_id, username, public_key, device_type, display_name) VALUES (?, ?, ?, ?, ?)').run('pk', 'alice', Buffer.from('key'), 'multiDevice', 'device');
        assert.equal(db.prepare('SELECT transports FROM account_passkeys').get().transports, '[]');
        reject(db, 'UPDATE account_passkeys SET transports = ? WHERE credential_id = ?', ['{}', 'pk']);
        db.prepare('INSERT INTO account_display_format_preferences (username) VALUES (?)').run('alice');
        assert.equal(JSON.parse(db.prepare('SELECT display_format FROM account_display_format_preferences').get().display_format).dateOrder, 'YMD');
        reject(db, 'UPDATE account_display_format_preferences SET display_format = ? WHERE username = ?', ['oops', 'alice']);
        db.prepare('INSERT INTO community_profiles (username, community_username, uid) VALUES (?, ?, ?)').run('alice', 'a', 1);
        reject(db, 'UPDATE community_profiles SET display_format = ? WHERE username = ?', ['oops', 'alice']);
    } finally { db.close(); }
});

test('community constraints, composite uniqueness, and update/delete cascades', () => {
    const db = database();
    try {
        for (const user of ['alice', 'bob', 'charlie']) addUser(db, user);
        reject(db, 'INSERT INTO community_posts (username, content) VALUES (?, ?)', ['alice', '']);
        reject(db, 'INSERT INTO community_posts (username, content) VALUES (?, ?)', ['alice', 'x'.repeat(5001)]);
        reject(db, 'INSERT INTO community_posts (username, content) VALUES (?, ?)', ['alice', 'a\0b']);
        db.prepare('INSERT INTO community_posts (username, content) VALUES (?, ?)').run('alice', 'hello');
        const post = db.prepare('SELECT id, is_hidden FROM community_posts').get();
        assert.equal(post.is_hidden, 0);
        reject(db, 'UPDATE community_posts SET is_hidden = 2 WHERE id = ?', [post.id]);
        db.prepare('INSERT INTO community_post_reactions (post_id, username, reaction) VALUES (?, ?, ?)').run(post.id, 'bob', 'like');
        reject(db, 'INSERT INTO community_post_reactions (post_id, username, reaction) VALUES (?, ?, ?)', [post.id, 'bob', 'dislike']);
        reject(db, 'INSERT INTO community_post_reactions (post_id, username, reaction) VALUES (?, ?, ?)', [post.id, 'charlie', 'bad']);
        db.prepare('INSERT INTO community_post_bookmarks (post_id, username) VALUES (?, ?)').run(post.id, 'bob');
        reject(db, 'INSERT INTO community_post_bookmarks (post_id, username) VALUES (?, ?)', [post.id, 'bob']);
        db.prepare('INSERT INTO community_post_views (post_id, username) VALUES (?, ?)').run(post.id, 'bob');
        reject(db, 'INSERT INTO community_post_views (post_id, username) VALUES (?, ?)', [post.id, 'bob']);
        db.prepare('INSERT INTO community_post_comments (post_id, username, content) VALUES (?, ?, ?)').run(post.id, 'bob', 'comment');
        reject(db, 'INSERT INTO community_post_comments (post_id, username, content) VALUES (?, ?, ?)', [post.id, 'bob', 'x'.repeat(2001)]);
        const fq = 'INSERT INTO community_friend_requests (user_a, user_b, requester_username, status) VALUES (?, ?, ?, ?)';
        reject(db, fq, ['alice', 'bob', 'charlie', 'pending']);
        reject(db, fq, ['alice', 'bob', 'alice', 'wrong']);
        db.prepare(fq).run('alice', 'bob', 'alice', 'pending');
        reject(db, fq, ['alice', 'bob', 'bob', 'accepted']);
        db.prepare('UPDATE login_users SET username = ? WHERE username = ?').run('robert', 'bob');
        assert.equal(db.prepare('SELECT username FROM community_post_reactions').get().username, 'robert');
        assert.equal(db.prepare('SELECT user_b FROM community_friend_requests').get().user_b, 'robert');
        db.prepare('DELETE FROM community_posts WHERE id = ?').run(post.id);
        for (const table of ['community_post_reactions', 'community_post_bookmarks', 'community_post_views', 'community_post_comments']) {
            assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0, table);
        }
        db.prepare('DELETE FROM login_users WHERE username = ?').run('robert');
        assert.equal(db.prepare('SELECT count(*) AS n FROM community_friend_requests').get().n, 0);
    } finally { db.close(); }
});

test('session and user deletion revoke dependent sessions and authorization codes', () => {
    const db = database();
    try {
        addUser(db, 'alice'); addSession(db);
        db.prepare('INSERT INTO community_sessions (token_hash, username, source_session_hash, expires_at) VALUES (?, ?, ?, ?)').run('community', 'alice', 'session', future);
        db.prepare('INSERT INTO community_sso_codes (code_hash, state_hash, code_challenge, client_id, redirect_uri, source_session_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('sso', 's', 'c', 'id', 'uri', 'session', future);
        db.prepare('INSERT INTO account_language_sync_codes (code_hash, state_hash, code_challenge, source_session_hash, expires_at) VALUES (?, ?, ?, ?, ?)').run('lang-code', 's', 'c', 'session', future);
        db.prepare('INSERT INTO account_language_sync_sessions (token_hash, username, source_session_hash, expires_at) VALUES (?, ?, ?, ?)').run('lang-token', 'alice', 'session', future);
        db.prepare('DELETE FROM login_sessions WHERE token_hash = ?').run('session');
        for (const table of ['community_sessions', 'community_sso_codes', 'account_language_sync_codes', 'account_language_sync_sessions']) {
            assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0, table);
        }
        addSession(db); db.prepare('INSERT INTO account_totp (username, secret_ciphertext, secret_iv, secret_tag) VALUES (?, ?, ?, ?)').run('alice', 'cipher', 'iv', 'tag');
        db.prepare('DELETE FROM login_users WHERE username = ?').run('alice');
        assert.equal(db.prepare('SELECT count(*) AS n FROM login_sessions').get().n, 0);
        assert.equal(db.prepare('SELECT count(*) AS n FROM account_totp').get().n, 0);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { db.close(); }
});

test('UUID defaults and UTC millisecond timestamps are consistent and validated', () => {
    const db = database();
    try {
        addUser(db, 'alice'); addUser(db, 'bob'); addSession(db);
        db.prepare('INSERT INTO account_recovery_codes (username, code_hash) VALUES (?, ?)').run('alice', 'h');
        db.prepare('INSERT INTO community_posts (username, content) VALUES (?, ?)').run('alice', 'post');
        const post = db.prepare('SELECT id, created_at FROM community_posts').get();
        db.prepare('INSERT INTO community_post_comments (post_id, username, content) VALUES (?, ?, ?)').run(post.id, 'alice', 'comment');
        db.prepare('INSERT INTO community_friend_requests (user_a, user_b, requester_username, status) VALUES (?, ?, ?, ?)').run('alice', 'bob', 'alice', 'pending');
        db.prepare('INSERT INTO account_email_addresses (username, email) VALUES (?, ?)').run('alice', 'one@x');
        db.prepare('INSERT INTO account_email_unverified_addresses (username, email) VALUES (?, ?)').run('alice', 'two@x');
        const ids = [db.prepare('SELECT session_id AS id FROM login_sessions').get().id, post.id];
        for (const table of ['account_recovery_codes', 'community_post_comments', 'community_friend_requests', 'account_email_unverified_addresses']) ids.push(db.prepare(`SELECT id FROM ${table}`).get().id);
        ids.push(db.prepare('SELECT email_id AS id FROM account_email_addresses').get().id);
        for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        assert.equal(new Set(ids).size, ids.length);
        reject(db, 'UPDATE login_sessions SET session_id = ? WHERE token_hash = ?', ['not-a-uuid', 'session']);
        reject(db, 'INSERT INTO community_posts (id, username, content) VALUES (?, ?, ?)', ['invalid-id', 'alice', 'post']);
        reject(db, 'INSERT INTO community_post_views (post_id, username) VALUES (?, ?)', ['not-a-uuid', 'bob']);
        const otherSession = 'INSERT INTO login_sessions (token_hash, session_id, username, expires_at) VALUES (?, ?, ?, ?)';
        reject(db, otherSession, ['other-session', ids[0], 'bob', future]);
        const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
        assert.match(post.created_at, utc);
        assert.match(db.prepare('SELECT created_at FROM login_users LIMIT 1').get().created_at, utc);
        assert.equal(db.prepare('SELECT expires_at > created_at AS live FROM login_sessions').get().live, 1);
        for (const timestamp of ['2030-01-01T12:34:56Z', '2030-01-01 12:34:56', '2030-01-01T13:34:56.789+01:00', 'invalid']) {
            reject(db, 'INSERT INTO login_sessions (token_hash, username, expires_at) VALUES (?, ?, ?)', ['bad', 'alice', timestamp]);
        }
        reject(db, 'UPDATE login_users SET password_changed_at = ? WHERE username = ?', ['yesterday', 'alice']);
        // Every timestamp has the same guard, not just columns sampled above.
        for (const [table, columns] of Object.entries(tables)) {
            const definition = db.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(table).sql;
            for (const col of columns.split(/\s+/).filter(c => c.endsWith('_at'))) {
                assert.ok(definition.includes(`strftime('%Y-%m-%dT%H:%M:%fZ', ${col}) IS ${col}`), `${table}.${col}`);
            }
        }
    } finally { db.close(); }
});
