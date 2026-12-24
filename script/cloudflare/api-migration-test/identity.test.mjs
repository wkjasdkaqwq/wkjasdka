// Local-only, real SQLite, never opens or mutates Cloudflare resources.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { identityName, IDENTITY_KEY_VERSION } from './identity-keys.mjs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const baseline = read('./migrations/0001_initial.sql');
const security = read('./migrations/0002_security_rate_limit.sql');
const rehearsal = read('./identity-rehearsal.sql');
const future = '2030-01-01T00:00:00.000Z';

function open(path = ':memory:') {
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys=ON');
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    db.exec(baseline); db.exec(security);
    // Simulates an existing database whose two historical migrations are recorded.
    db.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP); INSERT INTO d1_migrations(name) VALUES ('0001_initial.sql'), ('0002_security_rate_limit.sql')");
    return db;
}
function exercise(db, sql = rehearsal) {
    db.exec('BEGIN');
    try { db.exec(sql); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
}
function insertUser(db, raw) {
    const x = identityName(raw); assert.ok(x);
    db.prepare('INSERT INTO login_users(username, username_key, password_salt, password_hash) VALUES(?, ?, ?, ?)').run(x.display, x.key, 's', 'h');
    return x;
}
function insertHandle(db, owner, raw, uid) {
    const x = identityName(raw); assert.ok(x);
    db.prepare('INSERT INTO community_profiles(username, community_username, community_username_key, uid) VALUES(?,?,?,?)').run(owner, x.display, x.key, uid);
    return x;
}
function schema(db, type) {
    return db.prepare('SELECT name, tbl_name, sql FROM sqlite_schema WHERE type=? AND name NOT LIKE ? ORDER BY name').all(type, 'sqlite_%').map(r => ({...r}));
}
function fks(db) {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    return Object.fromEntries(tables.map(({name}) => [name, db.prepare(`PRAGMA foreign_key_list("${name}")`).all().map(r => ({...r}))]));
}

test('pinned Unicode names: CJK, normalization, full folds and explicit exclusions', () => {
    const key = x => identityName(x)?.key;
    for (const [a,b] of [['Ａｌｉｃｅ','alice'], ['Straße','STRASSE'], ['Σ','ς'], ['e\u0301','É'], ['K','k'], ['中文用户','中文用户']]) assert.equal(key(a), key(b), `${a}/${b}`);
    assert.notEqual(key('I'), key('ı')); // default (non-Turkic) folding
    assert.notEqual(key('İ'), key('I')); // dotted I folds to i + combining dot
    assert.equal(identityName('  Ｔest  ').display, 'Test');
    assert.equal(identityName('中文').version, IDENTITY_KEY_VERSION);
    for (const invalid of ['', '_user', 'a@b', 'a\0b', 'a\u200db', '\ud800', '\u{1C89}', 'x'.repeat(129)]) assert.equal(identityName(invalid), null, JSON.stringify(invalid));
    assert.ok(identityName('𠀀'.repeat(128))); // source update counts code points, not UTF-16
    assert.equal(identityName('a'.repeat(2049)), null);
    assert.notEqual(key('paypal'), key('pаypal')); // Cyrillic a: confusables remain distinct
});

test('empty recorded 0001/0002 database rebuild preserves FKs, triggers and bookkeeping', () => {
    const db = open();
    try {
        const beforeFks = fks(db), triggers = schema(db, 'trigger');
        const beforeTables = schema(db, 'table').map(r => r.name);
        exercise(db);
        assert.deepEqual(fks(db), beforeFks);
        assert.deepEqual(schema(db, 'trigger'), triggers);
        assert.deepEqual(schema(db, 'table').map(r => r.name), beforeTables);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
        assert.deepEqual(db.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map(x=>x.name), ['0001_initial.sql', '0002_security_rate_limit.sql']);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE type='index' AND name IN ('login_users_identity_key_v1_idx','community_profiles_identity_key_v1_idx')").get().n, 2);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE type='index' AND name IN ('login_users_username_case_insensitive_idx','community_profiles_community_username_ci_idx')").get().n, 0);
        insertUser(db, '中文用户');
        db.prepare('INSERT INTO login_sessions(token_hash, username, expires_at) VALUES(?,?,?)').run('s1', '中文用户', future);
        db.prepare('INSERT INTO community_posts(username,content) VALUES(?,?)').run('中文用户','hello');
        insertHandle(db, '中文用户', '中文社区', 1);
        assert.throws(() => db.prepare('INSERT INTO community_profiles(username, community_username, community_username_key, uid) VALUES(?,?,?,?)').run('不存在','x','x',2), /FOREIGN KEY/);
        assert.throws(() => db.prepare('INSERT INTO account_language_preferences(username,primary_locale,additional_locales) VALUES(?,?,?)').run('中文用户','en','["en"]'), /primary locale/);
        assert.throws(() => db.prepare('UPDATE login_users SET username=? WHERE username=?').run('改名','中文用户'), /FOREIGN KEY/); // account sessions NO ACTION
        assert.equal(db.prepare('SELECT count(*) n FROM community_posts').get().n, 1);
        db.prepare('DELETE FROM login_users WHERE username=?').run('中文用户');
        assert.equal(db.prepare('SELECT count(*) n FROM community_posts').get().n, 0);
        assert.equal(db.prepare('SELECT count(*) n FROM login_sessions').get().n, 0);
        assert.equal(db.prepare('SELECT count(*) n FROM community_profiles').get().n, 0);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { db.close(); }
});

test('guard refuses existing parent/children and independent rows with no cascade or partial schema', () => {
    for (const kind of ['user-and-child','independent-event']) {
        const db=open();
        try {
            if(kind==='user-and-child') {
                db.exec("INSERT INTO login_users(username,password_salt,password_hash) VALUES ('alice','s','h'); INSERT INTO community_posts(username,content) VALUES('alice','do not delete'); INSERT INTO account_language_preferences(username,primary_locale) VALUES('alice','en')");
            } else db.prepare('INSERT INTO registration_email_send_events(email,ip_hash) VALUES(?,?)').run('sample@example.test','hash');
            const original=schema(db,'table'), originalTriggers=schema(db,'trigger'), originalIndexes=schema(db,'index');
            assert.throws(() => exercise(db), /CHECK constraint failed/);
            assert.deepEqual(schema(db,'table'), original);
            assert.deepEqual(schema(db,'trigger'), originalTriggers);
            assert.deepEqual(schema(db,'index'), originalIndexes);
            assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
            if(kind==='user-and-child') assert.equal(db.prepare('SELECT content FROM community_posts').get().content,'do not delete');
            else assert.equal(db.prepare('SELECT count(*) n FROM registration_email_send_events').get().n,1);
        } finally {db.close();}
    }
});

test('injected failure after parent rebuild rolls back DDL and old ASCII behavior', () => {
    const db=open();
    try {
        const before=schema(db,'table'), indexes=schema(db,'index'), triggers=schema(db,'trigger');
        assert.throws(() => exercise(db, rehearsal + '\nINSERT INTO nonexistent_table VALUES (1);'), /no such table/);
        assert.deepEqual(schema(db,'table'),before); assert.deepEqual(schema(db,'index'),indexes); assert.deepEqual(schema(db,'trigger'),triggers);
        assert.throws(() => db.prepare('INSERT INTO login_users(username,password_salt,password_hash) VALUES(?,?,?)').run('中文','s','h'), /CHECK/);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { db.close(); }
});

test('unique BINARY keys reject repeated insert and update collisions, lookups recover exact foreign key', () => {
    const db=open();
    try {
        exercise(db);
        insertUser(db,'Straße'); insertUser(db,'用户'); insertUser(db,'Друг');
        for(let i=0;i<3;i++) assert.throws(() => insertUser(db,'STRASSE'), /UNIQUE/);
        assert.throws(() => db.prepare('UPDATE login_users SET username_key=? WHERE username=?').run(identityName('strasse').key,'用户'),/UNIQUE/);
        const resolved=db.prepare('SELECT username FROM login_users WHERE username_key = ? COLLATE BINARY').get(identityName('STRASSE').key).username;
        assert.equal(resolved,'Straße');
        db.prepare('INSERT INTO login_sessions(token_hash,username,expires_at) VALUES(?,?,?)').run('hash',resolved,future);
        assert.throws(() => db.prepare('INSERT INTO login_sessions(token_hash,username,expires_at) VALUES(?,?,?)').run('wrong','STRASSE',future), /FOREIGN KEY/);
        insertHandle(db,'Straße','Σ',1);
        for(let i=0;i<3;i++) assert.throws(() => insertHandle(db,'用户','ς',2),/UNIQUE/);
        insertHandle(db,'用户','中文',2);
        assert.throws(() => db.prepare('UPDATE community_profiles SET community_username=?, community_username_key=? WHERE username=?').run('σ',identityName('σ').key,'用户'),/UNIQUE/);
        assert.equal(db.prepare('SELECT username FROM community_profiles WHERE community_username_key = ?').get(identityName('ς').key).username,'Straße');
    } finally { db.close(); }
});

test('database enforces keys but cannot verify Unicode derivation; email baseline remains blocked', () => {
    const db=open();
    try {
        exercise(db); insertUser(db,'Alice');
        assert.throws(() => db.prepare('INSERT INTO login_users(username,password_salt,password_hash) VALUES(?,?,?)').run('Bob','s','h'),/NOT NULL/);
        // This demonstrates an actual bypass, NOT a valid application operation.
        db.prepare('INSERT INTO login_users(username, username_key, password_salt, password_hash) VALUES(?,?,?,?)').run('ALICE','forged-key','s','h');
        assert.equal(db.prepare('SELECT count(*) n FROM login_users').get().n,2);
        assert.throws(() => db.prepare('INSERT INTO account_profiles(uid,username,email,first_name,last_name,nickname,birth_date,gender) VALUES(?,?,?,?,?,?,?,?)').run(1,'Alice','中文@example.test','a','b','c','2000-01-01','male'), /CHECK/);
    } finally {db.close();}
});

test('deferring checks does not prevent DROP parent cascades', () => {
    const db=open();
    try {
        db.exec("INSERT INTO login_users(username,password_salt,password_hash) VALUES ('alice','s','h'); INSERT INTO community_posts(username,content) VALUES('alice','would be deleted')");
        db.exec('BEGIN; PRAGMA defer_foreign_keys=ON; DROP TABLE login_users');
        assert.equal(db.prepare('SELECT count(*) n FROM community_posts').get().n, 0);
        db.exec('ROLLBACK');
        assert.equal(db.prepare('SELECT count(*) n FROM community_posts').get().n, 1);
    } finally { db.close(); }
});

test('independent SQLite writers concurrently contend for identical username and handle keys', async () => {
    const dir=mkdtempSync(join(tmpdir(),'identity-race-'));
    const path=join(dir,'race.sqlite');
    const db=open(path);
    function worker(data, gate) {
        return new Promise((resolve,reject) => {
            const w = new Worker(new URL('./identity-concurrency-helper.mjs',import.meta.url), {workerData: {...data,path,gate}});
            let message;
            w.on('message', m=>{message=m;});
            w.on('error', reject);
            w.on('exit', code=> code === 0 && message ? resolve(message) : reject(new Error(`worker failed: ${code}`)));
        });
    }
    try {
        exercise(db);
        for (let run=0; run<3; run++) {
            const gate=new SharedArrayBuffer(4);
            const [a,b]=await Promise.all([
                worker({kind:'username',value:`Straße${run}`},gate),
                worker({kind:'username',value:`STRASSE${run}`},gate)
            ]);
            assert.equal([a,b].filter(r=>r.ok).length,1);
            assert.match([a,b].find(r=>!r.ok).message,/UNIQUE/);
        }
        insertUser(db,'user1'); insertUser(db,'user2');
        const gate=new SharedArrayBuffer(4);
        const results=await Promise.all([
            worker({kind:'handle',owner:'user1',value:'Σ',uid:1},gate),
            worker({kind:'handle',owner:'user2',value:'ς',uid:2},gate)
        ]);
        assert.equal(results.filter(r=>r.ok).length,1);
        assert.match(results.find(r=>!r.ok).message,/UNIQUE/);
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {db.close(); rmSync(dir,{recursive:true,force:true});}
});
