// Test helper only: each worker owns a separate SQLite connection.
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';
import { registerCommunityPostInteractionRoutes } from './community-post-interactions.mjs';

const db = new DatabaseSync(workerData.path);
db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 15000');
const d1 = { prepare(sql) { return { bind(...params) { return { async all() {
    const results = db.prepare(sql).all(...params);
    return { success: true, results };
} }; } }; } };
const routes = new Map();
const app = {};
for (const method of ['get', 'put', 'post']) app[method] = (path, guard, handler) => routes.set(`${method} ${path}`, handler);
registerCommunityPostInteractionRoutes(app, { db: d1, ensureDatabaseInitialized: async () => {},
    requireRegisteredCommunitySession: (_req, _res, next) => next() });
async function call(method, suffix, body) {
    const handler = routes.get(`${method} /api/community/posts/:postId${suffix}`);
    const req = { params: { postId: workerData.post }, body, communitySession: { username: 'bob', community_registered: true } };
    const res = { code: 200, status(code) { this.code = code; return this; }, set() { return this; },
        json(value) { this.body = value; return this; } };
    await handler(req, res);
    return res.code;
}
parentPort.postMessage('ready');
Atomics.wait(new Int32Array(workerData.gate), 0, 0);
const codes = { reaction: [], bookmark: [], views: [], comments: [] };
for (let i = 0; i < workerData.requests; i++) {
    codes.reaction.push(await call('put', '/reaction', { reaction: 'like' }));
    codes.bookmark.push(await call('put', '/bookmark', { saved: true }));
    codes.views.push(await call('post', '/views', {}));
    codes.comments.push(await call('post', '/comments', { content: 'same allowed content' }));
}
db.close();
parentPort.postMessage({ codes });
