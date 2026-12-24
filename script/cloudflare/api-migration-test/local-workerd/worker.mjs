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
import { registerPasswordLoginExperiment } from '../ported/password-login-experiment.mjs';
import { verifyRegistrationCode } from '../ported/registration-code-store.mjs';
import { hmacRegistrationValue } from '../ported/credentials.mjs';
import { REGISTRATION_SECRET, REGISTRATION_CODE, REGISTRATION_EMAILS, CREATED, FUTURE } from './fixtures.mjs';

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use(express.json({ limit: '64kb' }));
app.use((err, _req, res, _next) => res.status(err.status || 400).json({ success: false, message: 'Invalid request body.' }));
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
registerPasswordLoginExperiment(app, { db, ensureDatabaseInitialized });

// Fixed synthetic fixture selector only: this is NOT a registration API or a
// general SQL interface. Never expose a raw ticket, OTP, password or fake key.
app.post('/__local_only/registration-verify', async (req, res) => {
    const email = Object.hasOwn(REGISTRATION_EMAILS, req.body?.fixture) ? REGISTRATION_EMAILS[req.body.fixture] : null;
    const result = await verifyRegistrationCode(db, { email, code: req.body?.code, secret: REGISTRATION_SECRET });
    if (!result.ok) return res.json({ ok: false });
    const tokenValid = /^[a-f0-9]{64}$/.test(result.registrationToken);
    const ticketHash = hmacRegistrationValue(`registration-ticket:${result.registrationToken}`, REGISTRATION_SECRET);
    return res.json({ ok: true, tokenValid, ticketHash, expiresInSeconds: result.expiresInSeconds, expiresAt: result.expiresAt });
});

// Fixed SQL only. With the runner's temporary fault-injection trigger active,
// observe zero direct changes while every other guard postcondition is true.
// The runner resets this diagnostic write before calling the real module.
app.post('/__local_only/changes-probe', async (_req, res) => {
    try {
        const email = REGISTRATION_EMAILS.guard;
        const codeHash = hmacRegistrationValue(`registration-email-code:${email}:${REGISTRATION_CODE}`, REGISTRATION_SECRET);
        const ticketHash = '1'.repeat(64);
        const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
        const plus30 = "strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 minutes')";
        const result = await db.batch([
            db.prepare(`INSERT INTO registration_email_tickets (token_hash,email,created_at,expires_at)
                SELECT ?,email,${now},${plus30} FROM registration_email_challenges
                WHERE email=? AND consumed_at IS NULL RETURNING token_hash`).bind(ticketHash, email),
            db.prepare(`UPDATE registration_email_challenges SET consumed_at=${now}
                WHERE email=? AND consumed_at IS NULL RETURNING email`).bind(email),
            db.prepare(`SELECT changes() AS previous_changes, EXISTS (
                SELECT 1 FROM registration_email_challenges AS c
                JOIN registration_email_tickets AS t ON t.token_hash = ? COLLATE BINARY
                WHERE c.email = ? COLLATE BINARY AND c.code_hash = ? COLLATE BINARY
                  AND c.created_at = ? AND c.expires_at = ? AND c.attempts >= 0 AND c.attempts < 5
                  AND c.consumed_at IS NOT NULL AND c.expires_at > ${now}
                  AND t.email = c.email COLLATE BINARY AND t.consumed_at IS NULL
                  AND t.expires_at > ${now}
                  AND t.expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', t.created_at, '+30 minutes')
            ) AS otherwise_valid`).bind(ticketHash, email, codeHash, CREATED, FUTURE)
        ]);
        if (!Array.isArray(result) || result.length !== 3 || result.some(r => r?.success !== true)
            || result[0].results?.length !== 1 || result[1].results?.length !== 0
            || result[2].results?.length !== 1) return res.status(503).json({ success: false });
        const { previous_changes, otherwise_valid } = result[2].results[0];
        return res.json({ previous_changes, otherwise_valid });
    } catch (_) { return res.status(503).json({ success: false }); }
});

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
