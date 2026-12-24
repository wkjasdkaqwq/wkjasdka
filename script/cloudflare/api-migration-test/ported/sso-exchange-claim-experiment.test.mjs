// Local SQLite tests only; no network, remote D1, real users, or credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';
import { LOCAL_ONLY_CLAIM_SCHEMA, exchangeCommunityClaimExperiment, exchangeHandoffClaimExperiment } from './sso-exchange-claim-experiment.mjs';

const migration = readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8');
const CODE = 'a'.repeat(64), HANDOFF = 'b'.repeat(64), SOURCE = 'c'.repeat(64);
const STATE = 'S'.repeat(43), VERIFIER = 'V'.repeat(43);
const CLIENT = 'wkjasdka-community', CALLBACK = 'https://liuyanlin.wkjasdka.net/community/sso/callback';
const CLIENT2 = 'wkjasdka-community-connect', CALLBACK2 = 'https://connect.specialgo.net/community/sso/callback';
const FUTURE = '2099-01-01T00:00:00.000Z', PAST = '2000-01-01T00:00:00.000Z';
const CLAIM = 'local_sso_exchange_claim_experiment';
const hash = x => createHash('sha256').update(x).digest('hex');
const challenge = x => createHash('sha256').update(x).digest('base64url');
const community = () => ({ code: CODE, state: STATE, stateCookie: STATE, verifier: VERIFIER, clientId: CLIENT, redirectUri: CALLBACK });
const handoff = () => ({ handoffCode: HANDOFF });
const no = { ok: false, reason: 'invalid' }, fail = { ok: false, reason: 'error' };
const kinds = ['community','handoff'];
const tables = { community: 'community_sso_codes', handoff: 'login_session_handoffs' };
const sessionTables = { community: 'community_sessions', handoff: 'login_sessions' };
const argsFor = kind => kind === 'community' ? community() : handoff();
const run = (kind, db, args = argsFor(kind), factories) => kind === 'community'
    ? exchangeCommunityClaimExperiment(db,args,factories) : exchangeHandoffClaimExperiment(db,args,factories);

function adapter(sqlite, options = {}) {
    return {
        prepare(sql) { return { bind(...params) { options.bound?.push(...params); return { sql, params }; } }; },
        async batch(stmts) {
            options.beforeBatch?.();
            sqlite.exec('BEGIN IMMEDIATE');
            let out;
            try {
                out = stmts.map(({sql,params}, i) => {
                    options.beforeStatement?.(i);
                    if (options.skipStatement === i) return { success: true, results: [] };
                    const results = sqlite.prepare(sql).all(...params);
                    options.afterStatement?.(i);
                    return { success: true, results };
                });
                options.beforeCommit?.();
                sqlite.exec('COMMIT');
            } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
            options.afterCommit?.();
            return options.modifyReply ? options.modifyReply(out) : out;
        }
    };
}
function setup(path = ':memory:') {
    const sqlite = new DatabaseSync(path);
    sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=15000');
    sqlite.exec(migration); sqlite.exec(LOCAL_ONLY_CLAIM_SCHEMA);
    sqlite.prepare("INSERT INTO login_users(username,password_salt,password_hash) VALUES('alice','synthetic','synthetic')").run();
    sqlite.prepare('INSERT INTO login_sessions(token_hash,username,expires_at) VALUES(?,?,?)').run(hash(SOURCE),'alice',FUTURE);
    sqlite.prepare(`INSERT INTO community_sso_codes(code_hash,state_hash,code_challenge,client_id,redirect_uri,source_session_hash,expires_at)
        VALUES(?,?,?,?,?,?,?)`).run(hash(CODE),hash(STATE),challenge(VERIFIER),CLIENT,CALLBACK,hash(SOURCE),FUTURE);
    sqlite.prepare('INSERT INTO login_session_handoffs(handoff_token_hash,session_token_hash,expires_at) VALUES(?,?,?)')
        .run(hash(HANDOFF),hash(SOURCE),FUTURE);
    return sqlite;
}
function snapshot(sqlite) {
    return JSON.stringify(['login_users','login_sessions','community_sessions','community_sso_codes','login_session_handoffs',CLAIM]
        .map(table => sqlite.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()));
}
function counts(sqlite, kind) {
    const count = table => sqlite.prepare(`SELECT count(*) n FROM ${table}`).get().n;
    const ticket = sqlite.prepare(`SELECT consumed_at FROM ${tables[kind]}`).get();
    return { login: count('login_sessions'), community: count('community_sessions'), claims: count(CLAIM), consumed: ticket?.consumed_at };
}
function fixedClock(sqlite, state) {
    sqlite.function('strftime', { varargs: true }, (format, value, modifier) => {
        if (format !== '%Y-%m-%dT%H:%M:%fZ') throw Error('unexpected format');
        if (value === 'now') return modifier === '+64 days' ? new Date(Date.parse(state.now)+64*86400000).toISOString() : state.now;
        const millis = Date.parse(value);
        if (!Number.isFinite(millis) || new Date(millis).toISOString() !== value) return null;
        return modifier === '+64 days' ? new Date(millis+64*86400000).toISOString() : value;
    });
}

async function workerMain() {
    const sqlite = new DatabaseSync(workerData.path);
    sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=15000');
    parentPort.postMessage({ ready: true });
    Atomics.wait(new Int32Array(workerData.gate),0,0);
    try {
        if (workerData.revoke) {
            sqlite.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(SOURCE));
            parentPort.postMessage({done:true,revoked:true});
            return;
        }
        const a = workerData.bad ? { ...community(), verifier: 'W'.repeat(43) } : community();
        const x = await run('community',adapter(sqlite),a);
        const y = await run('handoff',adapter(sqlite));
        parentPort.postMessage({ done: true, x, y });
    } catch (e) { parentPort.postMessage({ failed: String(e) }); }
    finally { sqlite.close(); }
}

if (!isMainThread && workerData?.role === 'claim-experiment') {
    await workerMain();
} else if (isMainThread) {
    test('both kinds succeed once, preserve bindings and token hashes, clean markers, reject replay', async t => {
        const db = setup(); t.after(() => db.close()); const bound = [];
        const a = await run('community',adapter(db,{bound}));
        assert.equal(a.ok,true); assert.equal(a.username,'alice'); assert.equal(a.sourceSessionHash,hash(SOURCE));
        assert.equal(a.expiresAt,FUTURE); assert.match(a.token,/^[a-f0-9]{64}$/);
        const row = db.prepare('SELECT * FROM community_sessions').get();
        assert.equal(row.token_hash,hash(a.token)); assert.equal(row.source_session_hash,hash(SOURCE));
        assert.deepEqual(await run('community',adapter(db)),no);
        const b = await run('handoff',adapter(db,{bound}),{handoffCode:` ${HANDOFF} `});
        assert.equal(b.ok,true); assert.equal(b.username,'alice'); assert.equal(b.sourceSessionHash,hash(SOURCE));
        assert.equal(Date.parse(b.expiresAt)-Date.parse(b.claimedAt),64*86400000);
        const handoffRow = db.prepare('SELECT * FROM login_sessions WHERE token_hash=?').get(hash(b.token));
        assert.equal(handoffRow.user_agent,null); assert.equal(handoffRow.expires_at,b.expiresAt);
        assert.deepEqual(await run('handoff',adapter(db)),no);
        assert.equal(counts(db,'community').claims,0);
        for (const secret of [CODE,HANDOFF,SOURCE,STATE,VERIFIER,a.token,b.token]) assert.equal(bound.includes(secret),false);
        const dbText = snapshot(db);
        for (const secret of [CODE,HANDOFF,SOURCE,STATE,VERIFIER,a.token,b.token]) assert.equal(dbText.includes(secret),false);
        db.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(SOURCE));
        assert.equal(db.prepare('SELECT count(*) n FROM community_sessions').get().n,0);
        assert.equal(db.prepare('SELECT count(*) n FROM login_sessions WHERE token_hash=?').get(hash(b.token)).n,1);
    });

    test('all invalid formats and client/cookie bindings avoid touching the database', async () => {
        const forbidden = { prepare() { throw Error('DB touched'); }, batch() { throw Error('DB touched'); } };
        const bad = [
            {code:'x'}, {code:CODE+'\n'}, {state:STATE+'\n'}, {stateCookie:'X'.repeat(43)},
            {stateCookie:STATE+'\n'}, {verifier:'bad'}, {clientId:'__proto__'},
            {clientId:CLIENT2}, {redirectUri:CALLBACK2}, {clientId:'unknown'}, {code:null}
        ];
        for (const x of bad) assert.deepEqual(await run('community',forbidden,{...community(),...x}),no);
        for (const x of ['', 'f'.repeat(63), 'f'.repeat(64)+'x', 123, null]) assert.deepEqual(await run('handoff',forbidden,{handoffCode:x}),no);
    });

    test('well-formed wrong/missing, replay, state, PKCE, client and redirect binding are invalid with unchanged business rows', async t => {
        const db = setup(); t.after(() => db.close());
        const tests = [
            ['community',{code:'d'.repeat(64)}], ['community',{state:'X'.repeat(43),stateCookie:'X'.repeat(43)}],
            ['community',{verifier:'W'.repeat(43)}], ['community',{clientId:CLIENT2,redirectUri:CALLBACK2}],
            ['handoff',{handoffCode:'d'.repeat(64)}]
        ];
        for (const [kind,overrides] of tests) {
            const before = snapshot(db);
            assert.deepEqual(await run(kind,adapter(db),{...argsFor(kind),...overrides}),no);
            assert.equal(snapshot(db),before);
        }
        db.prepare('UPDATE community_sso_codes SET client_id=?,redirect_uri=?').run(CLIENT2,CALLBACK2);
        assert.equal((await run('community',adapter(db),{...community(),clientId:CLIENT2,redirectUri:CALLBACK2})).ok,true);
        assert.deepEqual(await run('community',adapter(db),{...community(),clientId:CLIENT2,redirectUri:CALLBACK2}),no);
        assert.equal((await run('handoff',adapter(db))).ok,true);
        assert.deepEqual(await run('handoff',adapter(db)),no);
    });

    test('source revocation before the claim yields invalid and no new writes', async t => {
        const db = setup(); t.after(() => db.close());
        db.prepare('DELETE FROM login_sessions WHERE token_hash=?').run(hash(SOURCE));
        const before = snapshot(db);
        for (const kind of kinds) { assert.deepEqual(await run(kind,adapter(db)),no); assert.equal(snapshot(db),before); }
    });

    test('millisecond expiry uses strict > at claim, for ticket and source, for both kinds', async () => {
        const now = '2026-12-24T00:00:00.123Z';
        for (const kind of kinds) for (const target of ['ticket','source']) for (const delta of [-1,0,1]) {
            const db = setup(); const clock = {now}; fixedClock(db,clock);
            const expires = new Date(Date.parse(now)+delta).toISOString();
            db.prepare(`UPDATE ${target === 'ticket' ? tables[kind] : 'login_sessions'} SET expires_at=?`).run(expires);
            const before = snapshot(db), result = await run(kind,adapter(db));
            if (delta <= 0) { assert.deepEqual(result,no,`${kind}/${target}/${delta}`); assert.equal(snapshot(db),before); }
            else {
                assert.equal(result.ok,true,`${kind}/${target}/${delta}`); assert.equal(result.claimedAt,now);
                assert.equal(db.prepare(`SELECT consumed_at FROM ${tables[kind]}`).get().consumed_at,now);
                if (kind === 'community' && target === 'source') assert.equal(result.expiresAt,expires);
            }
            db.close();
        }
    });

    test('24:00 accepted by baseline is rejected by local stricter claim before any business commit', async () => {
        for (const kind of kinds) for (const target of ['ticket','source']) {
            const db=setup();
            db.prepare(`UPDATE ${target === 'ticket' ? tables[kind] : 'login_sessions'} SET expires_at=?`)
                .run('2098-01-01T24:00:00.000Z');
            const before=snapshot(db);
            assert.deepEqual(await run(kind,adapter(db)),fail,`${kind}/${target}`);
            assert.equal(snapshot(db),before); db.close();
        }
    });

    test('clock advances between batch statements: eligibility is frozen at claim, not commit/guard', async () => {
        const start = '2026-12-24T00:00:00.123Z', boundary = '2026-12-24T00:00:00.124Z';
        for (const kind of kinds) for (const target of ['ticket','source']) {
            const db = setup(); const clock = {now:start}; fixedClock(db,clock);
            db.function('advance_clock', () => { clock.now=boundary; return 1; });
            db.prepare(`UPDATE ${target === 'ticket' ? tables[kind] : 'login_sessions'} SET expires_at=?`).run(boundary);
            db.exec(`CREATE TRIGGER advance AFTER INSERT ON ${CLAIM} BEGIN SELECT advance_clock(); END`);
            const result = await run(kind,adapter(db));
            assert.equal(result.ok,true,`${kind}/${target}`); assert.equal(result.claimedAt,start); assert.equal(clock.now,boundary);
            assert.equal(db.prepare(`SELECT consumed_at FROM ${tables[kind]}`).get().consumed_at,start);
            assert.equal(counts(db,kind).claims,0);
            db.close();
        }
    });

    test('time sampled in the claim after batch entry, not before waiting/transaction', async () => {
        for (const kind of kinds) {
            const db = setup(), clock = {now:'2026-12-24T00:00:00.123Z'}; fixedClock(db,clock);
            const boundary = '2026-12-24T00:00:00.124Z';
            db.prepare(`UPDATE ${tables[kind]} SET expires_at=?`).run(boundary);
            const before = snapshot(db);
            const result = await run(kind,adapter(db,{ beforeBatch() { clock.now=boundary; } }));
            assert.deepEqual(result,no); assert.equal(snapshot(db),before); db.close();
        }
    });

    test('token hash collisions fail and cannot fabricate success from an existing matching session', async () => {
        const token = 'f'.repeat(64), factories = {tokenFactory:() => token};
        for (const kind of kinds) for (const ignore of [false,true]) {
            const db = setup();
            if (kind === 'community') db.prepare('INSERT INTO community_sessions(token_hash,username,source_session_hash,expires_at) VALUES(?,?,?,?)').run(hash(token),'alice',hash(SOURCE),FUTURE);
            else db.prepare('INSERT INTO login_sessions(token_hash,username,expires_at) VALUES(?,?,?)').run(hash(token),'alice',FUTURE);
            if (ignore) db.exec(`CREATE TRIGGER inject BEFORE INSERT ON ${sessionTables[kind]} BEGIN SELECT RAISE(IGNORE); END`);
            const before = snapshot(db);
            assert.deepEqual(await run(kind,adapter(db),argsFor(kind),factories),fail,`${kind}/${ignore}`);
            assert.equal(snapshot(db),before); db.close();
        }
    });

    test('invalid replay remains invalid even if its candidate token is an already issued session', async () => {
        const token='f'.repeat(64), factories={tokenFactory:() => token};
        for (const kind of kinds) {
            const db=setup();
            assert.equal((await run(kind,adapter(db),argsFor(kind),factories)).ok,true);
            const before=snapshot(db);
            assert.deepEqual(await run(kind,adapter(db),argsFor(kind),factories),no);
            assert.equal(snapshot(db),before); db.close();
        }
    });

    test('preexisting claim ID collision is an error and cannot delete another marker', async () => {
        for (const kind of kinds) {
            const db=setup(), id='e'.repeat(64);
            db.prepare(`INSERT INTO ${CLAIM}(id,kind,ticket_hash,session_hash,claimed,claimed_at) VALUES(?,?,?,?,0,?)`)
                .run(id,kind,'1'.repeat(64),'2'.repeat(64),'2026-12-24T00:00:00.000Z');
            const before=snapshot(db);
            assert.deepEqual(await run(kind,adapter(db),argsFor(kind),{claimFactory:() => id}),fail);
            assert.equal(snapshot(db),before); db.close();
        }
    });

    test('each mutable stage throws or is silently ignored: constraints/cleanup roll back everything', async () => {
        for (const kind of kinds) for (const action of ["RAISE(ABORT,'injected')",'RAISE(IGNORE)']) {
            const cases = [
                ['claim',`BEFORE INSERT ON ${CLAIM}`],
                ['session',`BEFORE INSERT ON ${sessionTables[kind]}`],
                ['consume',`BEFORE UPDATE ON ${tables[kind]}`],
                ['postcondition guard',`BEFORE UPDATE ON ${CLAIM}`],
                ['claim deletion',`BEFORE DELETE ON ${CLAIM}`]
            ];
            for (const [name,event] of cases) {
                const db = setup(); db.exec(`CREATE TRIGGER inject ${event} BEGIN SELECT ${action}; END`);
                const before = snapshot(db);
                assert.deepEqual(await run(kind,adapter(db)),fail,`${kind} ${name} ${action}`);
                assert.equal(snapshot(db),before,`${kind} ${name} ${action} must roll back`); db.close();
            }
        }
    });

    test('ignored marker/guard/deletion on invalid tickets is an error, never an unproven invalid', async () => {
        for (const kind of kinds) for (const event of [`INSERT ON ${CLAIM}`,`UPDATE ON ${CLAIM}`,`DELETE ON ${CLAIM}`]) {
            const db=setup(); db.exec(`CREATE TRIGGER inject BEFORE ${event} BEGIN SELECT RAISE(IGNORE); END`);
            const before=snapshot(db), a = kind === 'community' ? {...community(),code:'d'.repeat(64)} : {handoffCode:'d'.repeat(64)};
            assert.deepEqual(await run(kind,adapter(db),a),fail); assert.equal(snapshot(db),before); db.close();
        }
    });

    test('throw before or after each statement, and before commit: batch rolls back', async () => {
        for (const kind of kinds) for (const position of ['beforeStatement','afterStatement']) for (let index=0; index<6; index++) {
            const db=setup(), before=snapshot(db);
            const options = {[position](i) { if (i===index) throw Error('injected'); }};
            assert.deepEqual(await run(kind,adapter(db,options)),fail,`${kind} ${position} ${index}`);
            assert.equal(snapshot(db),before); db.close();
        }
        for (const kind of kinds) {
            const db=setup(), before=snapshot(db);
            assert.deepEqual(await run(kind,adapter(db,{beforeCommit() { throw Error('injected'); }})),fail);
            assert.equal(snapshot(db),before); db.close();
        }
    });

    test('mutating ticket, source or session mid-batch cannot pass postcondition', async () => {
        for (const kind of kinds) for (const mutation of ['ticket consumed','ticket source','ticket expiry','source expiry','session expiry']) {
            const db=setup();
            const event = kind === 'community' ? 'community_sessions' : 'login_sessions';
            const triggerWhen = kind === 'handoff' ? `WHEN NEW.token_hash <> '${hash(SOURCE)}'` : '';
            let body;
            if (mutation === 'ticket consumed') body = `UPDATE ${tables[kind]} SET consumed_at='2020-01-01T00:00:00.000Z'`;
            if (mutation === 'ticket source') {
                db.prepare('INSERT INTO login_sessions(token_hash,username,expires_at) VALUES(?,?,?)').run('d'.repeat(64),'alice',FUTURE);
                body = `UPDATE ${tables[kind]} SET ${kind === 'community' ? 'source_session_hash' : 'session_token_hash'}='${'d'.repeat(64)}'`;
            }
            if (mutation === 'ticket expiry') body = `UPDATE ${tables[kind]} SET expires_at='2098-01-01T00:00:00.000Z'`;
            if (mutation === 'source expiry') body = `UPDATE login_sessions SET expires_at='2098-01-01T00:00:00.000Z' WHERE token_hash='${hash(SOURCE)}'`;
            if (mutation === 'session expiry') body = `UPDATE ${event} SET expires_at='2098-01-01T00:00:00.000Z' WHERE token_hash=NEW.token_hash`;
            db.exec(`CREATE TRIGGER inject AFTER INSERT ON ${event} ${triggerWhen} BEGIN ${body}; END`);
            const before=snapshot(db);
            assert.deepEqual(await run(kind,adapter(db)),fail,`${kind} ${mutation}`);
            assert.equal(snapshot(db),before,`${kind} ${mutation}`); db.close();
        }
    });

    test('binding mutations and an after-guard mutation are caught before deletion and rolled back', async () => {
        const cases = [
            ['code_challenge',challenge('W'.repeat(43))], ['state_hash',hash('X'.repeat(43))],
            ['client_id',CLIENT2], ['redirect_uri',CALLBACK2]
        ];
        for (const [column,value] of cases) {
            const db=setup();
            db.exec(`CREATE TRIGGER inject AFTER INSERT ON community_sessions BEGIN UPDATE community_sso_codes SET ${column}='${value}'; END`);
            const before=snapshot(db);
            assert.deepEqual(await run('community',adapter(db)),fail,column); assert.equal(snapshot(db),before); db.close();
        }
        for (const kind of kinds) {
            const db=setup();
            db.exec(`CREATE TRIGGER inject AFTER UPDATE ON ${CLAIM} WHEN NEW.phase=1 BEGIN DELETE FROM ${sessionTables[kind]} WHERE token_hash=NEW.session_hash; END`);
            const before=snapshot(db);
            assert.deepEqual(await run(kind,adapter(db)),fail); assert.equal(snapshot(db),before); db.close();
        }
    });

    test('unsupported after-delete trigger corrupts committed state: final proof withholds token but cannot roll back', async () => {
        for (const kind of kinds) {
            const db=setup();
            db.exec(`CREATE TRIGGER inject AFTER DELETE ON ${CLAIM} BEGIN DELETE FROM ${sessionTables[kind]} WHERE token_hash=OLD.session_hash; END`);
            const result=await run(kind,adapter(db));
            assert.deepEqual(result,fail); assert.equal(Object.hasOwn(result,'token'),false);
            const count=counts(db,kind); assert.equal(count.claims,0); assert.ok(count.consumed);
            assert.equal(count.community,0); assert.equal(count.login,1);
            assert.deepEqual(await run(kind,adapter(db)),no); db.close();
        }
    });

    test('unsupported after-delete trigger can change ticket expiry without being detected', async () => {
        for (const kind of kinds) {
            const db=setup(), altered='2098-01-01T00:00:00.000Z';
            db.exec(`CREATE TRIGGER inject AFTER DELETE ON ${CLAIM} BEGIN UPDATE ${tables[kind]} SET expires_at='${altered}'; END`);
            const result=await run(kind,adapter(db));
            // The final proof only checks expiry is after claim, not equality to
            // the original marker. Additional triggers remain unsupported.
            assert.equal(result.ok,true);
            assert.equal(db.prepare(`SELECT expires_at FROM ${tables[kind]}`).get().expires_at,altered);
            db.close();
        }
    });

    test('known limitation: disabled foreign keys permit exchange for a deleted account', async () => {
        for (const kind of kinds) {
            const db=setup(); db.exec('PRAGMA foreign_keys=OFF');
            db.prepare('DELETE FROM login_users WHERE username=?').run('alice');
            assert.ok(db.prepare('PRAGMA foreign_key_check').all().length > 0);
            const result=await run(kind,adapter(db));
            // This violates an explicit prerequisite and must never be read as
            // evidence that the experiment enforces database integrity itself.
            assert.equal(result.ok,true); assert.equal(result.username,'alice');
            db.close();
        }
    });

    test('known blocker: reassignment of an existing source token changes the redemption identity', async () => {
        for (const kind of kinds) {
            const db=setup();
            db.prepare("INSERT INTO login_users(username,password_salt,password_hash) VALUES('bob','synthetic','synthetic')").run();
            // The ticket does not store its issued-to username or a non-reusable source identity.
            db.prepare('UPDATE login_sessions SET username=? WHERE token_hash=?').run('bob',hash(SOURCE));
            const result=await run(kind,adapter(db));
            assert.equal(result.ok,true); assert.equal(result.username,'bob'); // Not evidence this is safe.
            db.close();
        }
    });

    test('known blocker: deleting and reissuing an identical ticket permits a second redemption', async () => {
        for (const kind of kinds) {
            const db=setup();
            assert.equal((await run(kind,adapter(db))).ok,true);
            db.exec(`DELETE FROM ${tables[kind]}`);
            if (kind==='community') db.prepare(`INSERT INTO community_sso_codes(code_hash,state_hash,code_challenge,client_id,redirect_uri,source_session_hash,expires_at)
                VALUES(?,?,?,?,?,?,?)`).run(hash(CODE),hash(STATE),challenge(VERIFIER),CLIENT,CALLBACK,hash(SOURCE),FUTURE);
            else db.prepare('INSERT INTO login_session_handoffs(handoff_token_hash,session_token_hash,expires_at) VALUES(?,?,?)')
                .run(hash(HANDOFF),hash(SOURCE),FUTURE);
            assert.equal((await run(kind,adapter(db))).ok,true); // No non-reusable ticket generation in 0001.
            db.close();
        }
    });

    test('post-commit response loss or malformed proof returns error with unknown committed outcome, never token', async () => {
        for (const kind of kinds) for (const mode of ['lost','bad-array','bad-status','missing-results','wrong-claim','wrong-session','wrong-ticket','wrong-guard','wrong-delete','wrong-clean','extra-column','extra-row']) {
            const db=setup();
            const options = mode === 'lost' ? {afterCommit() { throw Error('lost'); }} : {modifyReply(result) {
                if (mode==='bad-array') return result.slice(0,5);
                if (mode==='bad-status') result[2].success=false;
                if (mode==='missing-results') delete result[1].results;
                if (mode==='wrong-claim') result[0].results[0].claimed=0;
                if (mode==='wrong-session') result[1].results[0].token_hash='wrong';
                if (mode==='wrong-ticket') result[2].results[0].source_hash='wrong';
                if (mode==='wrong-guard') result[3].results[0].phase=0;
                if (mode==='wrong-delete') result[4].results[0].id='wrong';
                if (mode==='wrong-clean') result[5].results[0].clean=0;
                if (mode==='extra-column') result[1].results[0].unexpected=1;
                if (mode==='extra-row') result[2].results.push({...result[2].results[0]});
                return result;
            }};
            const result=await run(kind,adapter(db,options));
            assert.deepEqual(result,fail,`${kind} ${mode}`); assert.equal(Object.hasOwn(result,'token'),false);
            const count=counts(db,kind); assert.equal(count.claims,0); assert.ok(count.consumed);
            assert.equal(kind === 'community' ? count.community : count.login,kind === 'community' ? 1 : 2);
            assert.deepEqual(await run(kind,adapter(db)),no); db.close();
        }
    });

    test('positive proof fields and batch entries reject the tested corruptions after commit', async () => {
        for (const kind of kinds) {
            const fields = [
                ['id','kind','ticket_hash','session_hash','claimed','claimed_at','source_hash','username','source_expires_at','ticket_expires_at','session_expires_at','phase'],
                kind === 'community' ? ['token_hash','username','source_session_hash','expires_at'] : ['token_hash','username','expires_at'],
                ['ticket_hash','source_hash','consumed_at'], ['id','claimed','phase'], ['id','claimed','phase'],
                ['clean','confirmed_at','confirmed_username','confirmed_source','confirmed_expires']
            ];
            for (let i=0;i<6;i++) {
                const mutations = [
                    r => { r[i].success=false; }, r => { r[i].results=null; }, r => { r[i].results=[]; },
                    ...fields[i].map(field => r => { const row=r[i].results[0]; row[field]=typeof row[field]==='number' ? row[field]+2 : `${row[field]}!`; }),
                    ...fields[i].map(field => r => { delete r[i].results[0][field]; })
                ];
                for (const mutate of mutations) {
                    const db=setup();
                    const result=await run(kind,adapter(db,{modifyReply(r) { mutate(r); return r; }}));
                    assert.deepEqual(result,fail,`${kind} result ${i}`);
                    assert.ok(counts(db,kind).consumed); // The response was corrupted AFTER commit.
                    db.close();
                }
            }
        }
    });

    test('malformed negative proof returns error, not invalid (even after a committed no-op)', async () => {
        for (const kind of kinds) {
            const db=setup(), before=snapshot(db), a = kind === 'community' ? {...community(),code:'d'.repeat(64)} : {handoffCode:'d'.repeat(64)};
            const result=await run(kind,adapter(db,{modifyReply(r) { r[4].results[0].claimed=1; return r; }}),a);
            assert.deepEqual(result,fail); assert.equal(snapshot(db),before); db.close();
        }
    });

    test('known limitation: a same-shape corrupted negative proof field may go undetected', async () => {
        const token='f'.repeat(64), factories={tokenFactory:() => token};
        for (const kind of kinds) {
            const db=setup();
            assert.equal((await run(kind,adapter(db),argsFor(kind),factories)).ok,true);
            const before=snapshot(db);
            const result=await run(kind,adapter(db,{modifyReply(r) {
                assert.ok(r[5].results[0].confirmed_source);
                r[5].results[0].confirmed_source='1'.repeat(64);
                return r;
            }}),argsFor(kind),factories);
            // No token is returned, but the negative proof only validates field
            // shape here. A fabricated adapter response is unsupported.
            assert.deepEqual(result,no); assert.equal(snapshot(db),before); db.close();
        }
    });

    test('an adapter that silently skips the final SELECT demonstrates an unsupported partial-commit risk', async () => {
        for (const kind of kinds) {
            const db=setup();
            db.exec(`CREATE TRIGGER inject BEFORE DELETE ON ${CLAIM} BEGIN SELECT RAISE(IGNORE); END`);
            // Violates the adapter contract: the final fail-closed cleanup check was not executed.
            const result=await run(kind,adapter(db,{skipStatement:5}));
            assert.deepEqual(result,fail); assert.equal(Object.hasOwn(result,'token'),false);
            const count=counts(db,kind); assert.equal(count.claims,1); assert.ok(count.consumed);
            assert.equal(kind === 'community' ? count.community : count.login,kind === 'community' ? 1 : 2);
            db.close();
        }
    });

    test('concurrent separate SQLite connections produce exactly one redemption for each ticket', {timeout:30000}, async t => {
        const dir=mkdtempSync(join(tmpdir(),'claim-experiment-')), path=join(dir,'test.sqlite');
        const db=setup(path); db.exec('PRAGMA journal_mode=WAL');
        const gate=new SharedArrayBuffer(4), workers=[];
        t.after(async () => { await Promise.all(workers.map(w => w.terminate())); db.close(); rmSync(dir,{recursive:true,force:true}); });
        const tasks=Array.from({length:12},(_,index) => {
            const w=new Worker(new URL(import.meta.url),{workerData:{role:'claim-experiment',path,gate,bad:index%2===1}}); workers.push(w);
            let readyResolve; const ready=new Promise(resolve => { readyResolve=resolve; });
            const done=new Promise((resolve,reject) => {
                w.on('message',m => { if (m.ready) readyResolve(); else if (m.failed) reject(Error(m.failed)); else if (m.done) resolve(m); });
                w.on('error',reject); w.on('exit',code => { if (code!==0) reject(Error(`worker ${code}`)); });
            });
            return {ready,done};
        });
        await Promise.all(tasks.map(x => x.ready)); Atomics.store(new Int32Array(gate),0,1); Atomics.notify(new Int32Array(gate),0);
        const results=await Promise.all(tasks.map(x => x.done));
        assert.equal(results.filter(x => x.x.ok).length,1); assert.equal(results.filter(x => x.y.ok).length,1);
        assert.ok(results.every((x,i) => i%2===0 || x.x.reason==='invalid'));
        assert.ok(results.every(x => x.x.ok || x.x.reason==='invalid')); assert.ok(results.every(x => x.y.ok || x.y.reason==='invalid'));
        assert.deepEqual(counts(db,'community'),{login:2,community:1,claims:0,consumed:db.prepare('SELECT consumed_at FROM community_sso_codes').get().consumed_at});
        assert.ok(counts(db,'community').consumed); assert.ok(counts(db,'handoff').consumed);
    });

    test('source revocation races separate connections: no orphan community session, handoff remains independent', {timeout:30000}, async t => {
        const dir=mkdtempSync(join(tmpdir(),'claim-revoke-')), path=join(dir,'test.sqlite');
        const db=setup(path); db.exec('PRAGMA journal_mode=WAL');
        const gate=new SharedArrayBuffer(4), workers=[];
        t.after(async () => { await Promise.all(workers.map(w => w.terminate())); db.close(); rmSync(dir,{recursive:true,force:true}); });
        const tasks=Array.from({length:9},(_,i) => {
            const w=new Worker(new URL(import.meta.url),{workerData:{role:'claim-experiment',path,gate,revoke:i===8}}); workers.push(w);
            let readyResolve; const ready=new Promise(resolve => { readyResolve=resolve; });
            const done=new Promise((resolve,reject) => {
                w.on('message',m => { if (m.ready) readyResolve(); else if (m.failed) reject(Error(m.failed)); else if (m.done) resolve(m); });
                w.on('error',reject); w.on('exit',code => { if (code!==0) reject(Error(`worker ${code}`)); });
            });
            return {ready,done};
        });
        await Promise.all(tasks.map(x => x.ready)); Atomics.store(new Int32Array(gate),0,1); Atomics.notify(new Int32Array(gate),0);
        const results=await Promise.all(tasks.map(x => x.done));
        assert.equal(results[8].revoked,true);
        const x=results.slice(0,8).filter(r => r.x.ok).length, y=results.slice(0,8).filter(r => r.y.ok).length;
        assert.ok(x<=1); assert.ok(y<=1);
        assert.ok(results.slice(0,8).every(r => r.x.ok || r.x.reason==='invalid'));
        assert.ok(results.slice(0,8).every(r => r.y.ok || r.y.reason==='invalid'));
        assert.equal(db.prepare('SELECT count(*) n FROM community_sessions').get().n,0);
        assert.equal(db.prepare('SELECT count(*) n FROM community_sso_codes').get().n,0);
        assert.equal(db.prepare('SELECT count(*) n FROM login_session_handoffs').get().n,0);
        assert.equal(db.prepare('SELECT count(*) n FROM login_sessions').get().n,y);
        assert.equal(db.prepare(`SELECT count(*) n FROM ${CLAIM}`).get().n,0);
    });
}
