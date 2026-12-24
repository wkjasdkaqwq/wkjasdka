// Local relational experiments only. These injected keys are fixtures, not an
// implementation of email syntax, IDNA, Unicode, ownership, or delivery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
const baseline=readFileSync(new URL('./migrations/0001_initial.sql',import.meta.url),'utf8');

test('0001 per-table email indexes alone do not enforce cross-table uniqueness', () => {
    const db=new DatabaseSync(':memory:');
    try {
        db.exec('PRAGMA foreign_keys=ON'); db.exec(baseline);
        db.exec("INSERT INTO login_users(username,password_salt,password_hash) VALUES ('alice','s','h'),('bob','s','h')");
        db.prepare('INSERT INTO account_profiles(uid,username,email,first_name,last_name,nickname,birth_date,gender) VALUES(?,?,?,?,?,?,?,?)').run(1,'alice','Case@example.test','a','b','c','2000-01-01','female');
        // Distinct indexes do not see one another: the baseline permits this.
        db.prepare('INSERT INTO account_email_addresses(username,email) VALUES(?,?)').run('bob','case@example.test');
        assert.equal(db.prepare("SELECT count(*) n FROM account_profiles WHERE lower(email)='case@example.test'").get().n,1);
        assert.equal(db.prepare("SELECT count(*) n FROM account_email_addresses WHERE lower(email)='case@example.test'").get().n,1);
    } finally {db.close();}
});

test('illustrative single verified registry rejects cross-role duplicate keys but preserves pending scope', () => {
    const db=new DatabaseSync(':memory:');
    try {
        db.exec(`PRAGMA foreign_keys=ON;
            CREATE TABLE accounts(id TEXT PRIMARY KEY NOT NULL) STRICT;
            CREATE TABLE verified(email_key TEXT PRIMARY KEY NOT NULL COLLATE BINARY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                delivery_email TEXT NOT NULL, is_primary INTEGER NOT NULL CHECK(is_primary IN(0,1))) STRICT;
            CREATE UNIQUE INDEX one_primary_per_account ON verified(account_id) WHERE is_primary=1;
            CREATE TABLE pending(account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                email_key TEXT NOT NULL COLLATE BINARY, PRIMARY KEY(account_id,email_key)) STRICT;
            INSERT INTO accounts(id) VALUES ('a'),('b');`);
        const insert=db.prepare('INSERT INTO verified(email_key,account_id,delivery_email,is_primary) VALUES(?,?,?,?)');
        insert.run('same-key','a','中国@example.test',1);
        // A secondary for another account cannot take the primary's key.
        for(let i=0;i<3;i++) assert.throws(()=>insert.run('same-key','b','其他@example.test',0),/UNIQUE/);
        assert.throws(()=>insert.run('other-key','a','other@example.test',1),/UNIQUE/);
        // Pending rows are private to the account and do not reserve global verified keys.
        db.exec("INSERT INTO pending(account_id,email_key) VALUES ('a','same-key'),('b','same-key')");
        insert.run('other-key','a','other@example.test',0);
        db.exec("BEGIN; UPDATE verified SET is_primary=0 WHERE account_id='a' AND email_key='same-key'; UPDATE verified SET is_primary=1 WHERE account_id='a' AND email_key='other-key'; COMMIT");
        assert.equal(db.prepare("SELECT delivery_email FROM verified WHERE account_id='a' AND is_primary=1").get().delivery_email,'other@example.test');
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
        // The index guarantees at most one primary, not at least one.
        db.exec("UPDATE verified SET is_primary=0 WHERE account_id='a'");
        assert.equal(db.prepare("SELECT count(*) n FROM verified WHERE account_id='a' AND is_primary=1").get().n,0);
    } finally {db.close();}
});
