// A worker thread used only by identity.test.mjs; never touches D1.
import { workerData, parentPort } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { identityName } from './identity-keys.mjs';

const db = new DatabaseSync(workerData.path);
const gate = new Int32Array(workerData.gate);
try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000');
    Atomics.add(gate, 0, 1);
    Atomics.notify(gate, 0);
    while (Atomics.load(gate, 0) < 2) {
        if (Atomics.wait(gate, 0, 1, 10000) === 'timed-out') throw new Error('race rendezvous timed out');
    }
    const x = identityName(workerData.value);
    if (!x) throw new Error('invalid race fixture');
    db.exec('BEGIN IMMEDIATE');
    if (workerData.kind === 'username') {
        db.prepare('INSERT INTO login_users(username,username_key,password_salt,password_hash) VALUES(?,?,?,?)').run(x.display,x.key,'s','h');
    } else {
        db.prepare('INSERT INTO community_profiles(username,community_username,community_username_key,uid) VALUES(?,?,?,?)').run(workerData.owner,x.display,x.key,workerData.uid);
    }
    db.exec('COMMIT');
    parentPort.postMessage({ok: true});
} catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    parentPort.postMessage({ok: false, message: error.message});
} finally { db.close(); }
