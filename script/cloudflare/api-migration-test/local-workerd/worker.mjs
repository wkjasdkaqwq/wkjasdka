// LOCAL EXPERIMENT ONLY. Never deploy this entry point; see README.md.
// The test runner copies this file and the unchanged candidate modules into a
// disposable tree and runs it inside a network namespace with only loopback.
import { env } from 'cloudflare:workers';
import { httpServerHandler } from 'cloudflare:node';
import express from 'express';
import { createSessionGuards, clearCommunitySessionCookie } from '../ported/security-session.mjs';
import { registerCommunityPostRoutes } from '../ported/community-posts.mjs';
import { registerCommunityPostInteractionRoutes } from '../ported/community-post-interactions.mjs';
import { registerCommunityPushSubscriptionRoutes } from '../ported/community-push-subscriptions.mjs';
import { registerAccountSessionRoutes } from '../ported/account-session-routes.mjs';
import { registerCommunitySessionRoute } from '../ported/community-session-route.mjs';
import { registerCommunitySsoHttpRoutes } from '../ported/community-sso-http.mjs';
import { registerAccountHandoffRoutes } from '../ported/account-handoff.mjs';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));
app.use((_req, res, next) => { res.set('X-Local-Workerd-Experiment', 'loopback-only'); next(); });

// Migrations and synthetic fixture insertion are performed separately by the
// local Wrangler CLI. This checks readiness only; it does not migrate or seed.
const db = env.DB;
const ensureDatabaseInitialized = async () => {
    const r = await db.prepare('SELECT 1 AS ready').all();
    if (r?.success !== true || r.results?.[0]?.ready !== 1) throw new Error('local D1 not ready');
};
const guards = createSessionGuards({ db, ensureDatabaseInitialized });
const deps = { db, ensureDatabaseInitialized, requireRegisteredCommunitySession: guards.requireRegisteredCommunitySession };
registerCommunityPostRoutes(app, deps);
registerCommunityPostInteractionRoutes(app, deps);
// Only a synthetic format-valid key and assertion; there is NO push sender.
registerCommunityPushSubscriptionRoutes(app, { ...deps, vapidPublicKey: 'V'.repeat(87), pushConfigured: true });
registerAccountSessionRoutes(app, { db, requireSession: guards.requireSession });
registerCommunitySessionRoute(app, { requireCommunitySession: guards.requireCommunitySession });
registerCommunitySsoHttpRoutes(app, { db, ensureDatabaseInitialized });
registerAccountHandoffRoutes(app, { db, ensureDatabaseInitialized });

// This probe exercises the real account guard and two independent Set-Cookie
// headers. It does not create a session or accept an identity from a request.
app.all('/__local_only/account-guard', guards.requireSession, (req, res) => {
    clearCommunitySessionCookie(res);
    return res.status(200).json({ success: true, username: req.loginSession.username });
});
// This is only a guard/original-path probe, NOT a registration implementation.
// A verified community session reaches 501; no database write is performed.
app.post('/api/community/register', guards.requireCommunitySession, (_req, res) =>
    res.status(501).json({ success: false, message: 'Registration is not implemented in this experiment.' }));

app.listen(3000);
export default httpServerHandler({ port: 3000 });
