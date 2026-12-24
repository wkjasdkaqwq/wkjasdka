// Runs only in the disposable tree, inside run.sh's isolated network namespace.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const appDir = dirname(fileURLToPath(import.meta.url));
const root = process.env.EXPERIMENT_ROOT;
assert.ok(root?.startsWith('/tmp/community-local-workerd.'));
const project = join(root, 'project');
const wrangler = join(project, 'node_modules/.bin/wrangler');
const config = join(appDir, 'wrangler.toml');
const persist = join(root, 'state');
const groups = new Set();
const hash = text => createHash('sha256').update(text).digest('hex');
const tokens = { aliceAccount: 'a'.repeat(64), alice: 'b'.repeat(64), bobAccount: 'c'.repeat(64), bob: 'd'.repeat(64), pendingAccount: 'e'.repeat(64), pending: 'f'.repeat(64) };
const future = '2099-01-01T00:00:00.000Z';
const origin = 'https://liuyanlin.wkjasdka.net';
const connectOrigin = 'https://connect.specialgo.net';
const posts = '/api/community/posts';
const push = '/api/community/push-subscriptions';
const endpoint = 'https://fcm.googleapis.com/fcm/send/fictional-loopback-test';
const key1 = 'A'.repeat(87), auth1 = 'B'.repeat(24), key2 = 'C'.repeat(87), auth2 = 'D'.repeat(24);
const sub = (key = key1, auth = auth1) => ({ endpoint, keys: { p256dh: key, auth } });

function signalGroup(pid, signal) {
    try { process.kill(-pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
}
function terminateAll() { for (const pid of groups) signalGroup(pid, 'SIGKILL'); }
process.on('SIGINT', () => { terminateAll(); process.exit(130); });
process.on('SIGTERM', () => { terminateAll(); process.exit(143); });
function launch(args) {
    const child = spawn(wrangler, args, { cwd: appDir, env: process.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    groups.add(child.pid);
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', data => { stdout = (stdout + data).slice(-200000); });
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-200000); });
    const closed = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) => resolve({ code, signal }));
    });
    return { child, closed, output: () => ({ stdout, stderr }) };
}
async function cli(args) {
    const p = launch(args);
    const timer = setTimeout(() => signalGroup(p.child.pid, 'SIGKILL'), 60000);
    try {
        const result = await p.closed;
        const { stdout, stderr } = p.output();
        assert.equal(result.code, 0, `local Wrangler CLI failed (${result.signal}):\n${stdout}\n${stderr}`);
        return stdout;
    } finally {
        clearTimeout(timer);
        signalGroup(p.child.pid, 'SIGKILL'); // also stop any remaining child processes
        groups.delete(p.child.pid);
    }
}
const localD1Args = ['d1', 'execute', 'DB', '--local', '--persist-to', persist, '--config', config];
async function query(sql) {
    const out = await cli([...localD1Args, '--command', sql, '--json']);
    const parsed = JSON.parse(out);
    assert.ok(Array.isArray(parsed) && parsed[0]?.success === true && Array.isArray(parsed[0].results), 'unexpected local D1 CLI result');
    return parsed[0].results;
}
async function executeFile(path) { await cli([...localD1Args, '--file', path, '--yes']); }

async function seed() {
    // Constants are fictional ASCII fixtures; no request or external input is
    // interpolated. Their SHA-256 hashes, not raw tokens, are inserted by CLI.
    const lines = [];
    for (const name of ['alice', 'bob', 'pending']) {
        lines.push(`INSERT INTO login_users (username,password_salt,password_hash) VALUES ('${name}','fictional-salt','fictional-hash');`);
        lines.push(`INSERT INTO login_sessions (token_hash,username,expires_at) VALUES ('${hash(tokens[name + 'Account'])}','${name}','${future}');`);
        lines.push(`INSERT INTO community_sessions (token_hash,username,source_session_hash,expires_at) VALUES ('${hash(tokens[name])}','${name}','${hash(tokens[name + 'Account'])}','${future}');`);
        if (name !== 'pending') {
            lines.push(`INSERT INTO community_account_links (username,link_method) VALUES ('${name}','explicit_confirmation');`);
            lines.push(`INSERT INTO community_profiles (username,community_username,uid,nickname,avatar_key) VALUES ('${name}','${name}-handle',${name === 'alice' ? 1 : 2},'${name}',NULL);`);
        }
    }
    const file = join(root, 'fictional-seed.sql');
    await writeFile(file, lines.join('\n') + '\n', { mode: 0o600 });
    await executeFile(file);
}
async function request(path, { method = 'GET', user, account, bearer, requestOrigin = origin, body } = {}) {
    const headers = {};
    if (user) headers.Cookie = `wkjasdka_community_session=${tokens[user]}`;
    if (account) headers.Cookie = `specialgo_session=${tokens[account + 'Account']}`;
    if (bearer) headers.Authorization = `Bearer ${tokens[bearer + 'Account']}`;
    if (requestOrigin !== null) headers.Origin = requestOrigin;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch('http://127.0.0.1:18787' + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000)
    });
    assert.equal(res.headers.get('x-local-workerd-experiment'), 'loopback-only', 'response not from local experiment');
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}
function status(result, code) {
    assert.equal(result.status, code, `unexpected HTTP status; body=${JSON.stringify(result.body)}`);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    return result.body;
}
async function waitReady(dev) {
    const end = Date.now() + 45000;
    while (Date.now() < end) {
        if (dev.child.exitCode !== null || dev.child.signalCode !== null) throw new Error(`wrangler dev exited:\n${JSON.stringify(dev.output())}`);
        try { const r = await request(posts); if (r.status === 401) return; }
        catch (_) { /* still starting */ }
        await sleep(250);
    }
    throw new Error(`wrangler dev did not become ready:\n${JSON.stringify(dev.output())}`);
}
async function stop(dev) {
    if (!dev) return;
    signalGroup(dev.child.pid, 'SIGTERM');
    await Promise.race([dev.closed.catch(() => {}), sleep(3000)]);
    signalGroup(dev.child.pid, 'SIGKILL');
    await Promise.race([dev.closed.catch(() => {}), sleep(3000)]);
    groups.delete(dev.child.pid);
}
async function main() {
    console.log('Applying 0001_initial.sql to an empty Wrangler local D1...');
    assert.equal((await query("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='login_users'"))[0].n, 0);
    await executeFile(join(appDir, '../migrations/0001_initial.sql'));
    await seed();
    assert.equal((await query('SELECT count(*) AS n FROM login_users'))[0].n, 3);
    console.log('Seeded three fictional ASCII users via local D1 CLI.');
    const dev = launch(['dev', '--local', '--ip', '127.0.0.1', '--port', '18787', '--inspector-ip', '127.0.0.1', '--inspector-port', '18788', '--persist-to', persist, '--config', config, '--show-interactive-dev-session=false']);
    try {
        await waitReady(dev);
        console.log('Wrangler local dev ready; exercising workerd Node HTTP adapter over loopback.');
        let r = await request(posts);
        status(r, 401);
        assert.ok(r.headers.getSetCookie().some(v => v.startsWith('wkjasdka_community_session=')));
        r = await request(posts, { user: 'pending' });
        assert.equal(status(r, 403).registrationRequired, true);
        assert.equal(r.body.username, 'pending');
        for (const requestOrigin of [null, 'https://evil.example', connectOrigin]) {
            r = await request(posts, { method: 'POST', user: 'alice', requestOrigin, body: { content: 'blocked' } });
            status(r, 403);
        }
        for (const requestOrigin of [origin, connectOrigin]) {
            r = await request('/api/community/register', { method: 'POST', user: 'pending', requestOrigin });
            assert.match(status(r, 501).message, /not implemented/);
        }
        status(await request('/api/community/register', { method: 'POST', user: 'pending', requestOrigin: 'https://evil.example' }), 403);
        status(await request('/api/community/register', { method: 'POST', requestOrigin: origin }), 401);
        assert.equal((await query('SELECT count(*) AS n FROM community_posts'))[0].n, 0);
        console.log('PASS: unauthenticated, registration-required, registration-path and Origin checks');

        status(await request('/__local_only/account-guard'), 401);
        status(await request('/__local_only/account-guard', { method: 'POST', account: 'alice', requestOrigin: 'https://evil.example' }), 403);
        r = await request('/__local_only/account-guard', { bearer: 'alice' });
        assert.equal(status(r, 200).username, 'alice');
        const cookies = r.headers.getSetCookie();
        assert.equal(cookies.length, 2, `expected two distinct Set-Cookie headers, got ${JSON.stringify(cookies)}`);
        const accountCookie = cookies.find(v => v.startsWith('specialgo_session='));
        const communityCookie = cookies.find(v => v.startsWith('wkjasdka_community_session='));
        assert.ok(accountCookie && communityCookie);
        for (const cookie of cookies) { assert.match(cookie, /HttpOnly/i); assert.match(cookie, /Secure/i); assert.match(cookie, /SameSite=Lax/i); }
        assert.match(accountCookie, /Domain=\.specialgo\.net/i);
        assert.doesNotMatch(communityCookie, /Domain=/i);
        status(await request('/__local_only/account-guard', { account: 'alice' }), 200);
        console.log('PASS: real account guard, Bearer-to-cookie renewal, two Set-Cookie headers and no-store');

        r = await request(posts, { method: 'POST', user: 'alice', body: { content: '  Fictional local post\r\nsecond line  ' } });
        const created = status(r, 201).post;
        assert.equal(created.username, 'alice'); assert.equal(created.content, 'Fictional local post\nsecond line');
        assert.equal(created.avatarUrl, null);
        const id = created.id;
        assert.match(id, /^[0-9a-f-]{36}$/);
        r = await request(posts, { user: 'bob' });
        let feed = status(r, 200);
        assert.equal(feed.viewer.avatarUrl, null); assert.equal(feed.posts.length, 1);
        assert.equal(feed.posts[0].id, id); assert.equal(feed.posts[0].avatarUrl, null);
        for (let i = 0; i < 2; i++) {
            r = await request(`${posts}/${id}/reaction`, { method: 'PUT', user: 'bob', body: { reaction: 'like' } });
            assert.equal(status(r, 200).likeCount, 1);
        }
        r = await request(`${posts}/${id}/comments`, { method: 'POST', user: 'bob', body: { content: 'Fictional local comment' } });
        assert.equal(status(r, 201).comment.username, 'bob'); assert.equal(r.body.comment.avatarUrl, null); assert.equal(r.body.commentCount, 1);
        r = await request(`${posts}/${id}/comments`, { user: 'alice' });
        assert.equal(status(r, 200).comments[0].content, 'Fictional local comment');
        assert.equal(r.body.comments[0].avatarUrl, null);
        r = await request(posts, { user: 'bob' }); feed = status(r, 200);
        assert.equal(feed.posts[0].likeCount, 1); assert.equal(feed.posts[0].commentCount, 1); assert.equal(feed.posts[0].viewerReaction, 'like');
        status(await request(`${posts}/${id}`, { method: 'PATCH', user: 'bob', body: { isHidden: true } }), 404);
        assert.equal(status(await request(`${posts}/${id}`, { method: 'PATCH', user: 'alice', body: { isHidden: true } }), 200).isHidden, true);
        assert.equal(status(await request(posts, { user: 'bob' }), 200).posts.length, 0);
        status(await request(`${posts}/${id}`, { user: 'bob' }), 404);
        status(await request(`${posts}/${id}/comments`, { method: 'POST', user: 'bob', body: { content: 'must not persist' } }), 404);
        r = await request(posts, { user: 'alice' }); assert.equal(status(r, 200).posts[0].isHidden, true);
        r = await request(`${posts}/${id}`, { user: 'alice' }); assert.equal(status(r, 200).post.isHidden, true);
        assert.equal((await query('SELECT count(*) AS n FROM community_post_comments'))[0].n, 1);
        console.log('PASS: post/feed, replayed like, comment, null avatars and owner-only hidden visibility');

        r = await request(`${push}/public-key`, { user: 'alice' });
        assert.equal(status(r, 200).publicKey, 'V'.repeat(87));
        status(await request(`${push}/public-key`), 401);
        assert.equal(status(await request(`${push}/public-key`, { user: 'pending' }), 403).registrationRequired, true);
        status(await request(push, { method: 'POST', user: 'alice', requestOrigin: 'https://evil.example', body: sub() }), 403);
        status(await request(push, { method: 'POST', user: 'alice', body: { endpoint: 'https://untrusted.example/x', keys: { p256dh: key1, auth: auth1 } } }), 400);
        assert.equal((await query('SELECT count(*) AS n FROM community_push_subscriptions'))[0].n, 0);
        status(await request(push, { method: 'POST', user: 'alice', body: sub() }), 200);
        status(await request(push, { method: 'POST', user: 'alice', body: sub() }), 200);
        let rows = await query('SELECT username,p256dh,auth FROM community_push_subscriptions');
        assert.deepEqual(rows, [{ username: 'alice', p256dh: key1, auth: auth1 }]);
        status(await request(push, { method: 'DELETE', user: 'bob', body: { endpoint } }), 200);
        assert.equal((await query('SELECT username FROM community_push_subscriptions'))[0].username, 'alice');
        status(await request(push, { method: 'POST', user: 'bob', body: sub(key2, auth2) }), 200);
        rows = await query('SELECT username,p256dh,auth FROM community_push_subscriptions');
        assert.deepEqual(rows, [{ username: 'bob', p256dh: key2, auth: auth2 }]);
        status(await request(push, { method: 'DELETE', user: 'alice', body: { endpoint } }), 200);
        assert.equal((await query('SELECT username FROM community_push_subscriptions'))[0].username, 'bob');
        status(await request(push, { method: 'DELETE', user: 'bob', body: { endpoint } }), 200);
        status(await request(push, { method: 'DELETE', user: 'bob', body: { endpoint } }), 200);
        assert.equal((await query('SELECT count(*) AS n FROM community_push_subscriptions'))[0].n, 0);
        status(await request(push, { method: 'POST', user: 'bob', body: sub() }), 200);
        await query("DELETE FROM community_account_links WHERE username='bob' RETURNING username");
        assert.equal(status(await request(push, { method: 'POST', user: 'bob', body: sub(key2, auth2) }), 403).registrationRequired, true);
        assert.equal(status(await request(push, { method: 'DELETE', user: 'bob', body: { endpoint } }), 403).registrationRequired, true);
        rows = await query('SELECT username,p256dh,auth FROM community_push_subscriptions');
        assert.deepEqual(rows, [{ username: 'bob', p256dh: key1, auth: auth1 }]);
        await query("INSERT INTO community_account_links (username,link_method) VALUES ('bob','explicit_confirmation') RETURNING username");
        await query(`DELETE FROM login_sessions WHERE token_hash='${hash(tokens.bobAccount)}' RETURNING username`);
        status(await request(push, { method: 'POST', user: 'bob', body: sub(key2, auth2) }), 401);
        status(await request(push, { method: 'DELETE', user: 'bob', body: { endpoint } }), 401);
        status(await request(posts, { user: 'bob' }), 401);
        rows = await query('SELECT username,p256dh,auth FROM community_push_subscriptions');
        assert.deepEqual(rows, [{ username: 'bob', p256dh: key1, auth: auth1 }]);
        assert.equal((await query("SELECT count(*) AS n FROM community_sessions WHERE username='bob'"))[0].n, 0);
        console.log('PASS: local D1 push save/replay/rebind/delete/replay and registration/source-session revocation');
        console.log('ALL LOCAL WORKERD/D1 CHECKS PASSED');
    } finally {
        await stop(dev);
        console.log('Stopped local Wrangler/workerd process group.');
    }
}
try { await main(); }
catch (error) { console.error(error.stack || error); process.exitCode = 1; }
finally { terminateAll(); }
