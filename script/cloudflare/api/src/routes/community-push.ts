// Community Web Push routes (migration item 7), ported from Render's
// community-push-subscriptions.js:
//   POST   /api/community/push-subscriptions/diagnostics  (deadline 2026-12-22T13:00Z, now a 200 no-op)
//   GET    /api/community/push-subscriptions/public-key
//   POST   /api/community/push-subscriptions             upsert by endpoint
//   DELETE /api/community/push-subscriptions             body.endpoint, own subscriptions only
//
// Cross-account rules:
//   * Every route requires a registered Community session (not just a login),
//     so a plain account session cannot enumerate or register devices.
//   * The upsert is keyed by endpoint exactly like Render's
//     ON CONFLICT (endpoint) DO UPDATE, so the last account to save a browser
//     owns it. That is Render's behaviour; it lets a user only take over an
//     endpoint they can actually produce (browser push endpoints are
//     per-browser secrets), and it never reveals other users' rows.
//   * DELETE is scoped to account_id AND endpoint: one account can never
//     remove another account's subscription.
//   * Endpoints must pass the push-service allowlist (SSRF protection);
//     COMMUNITY_PUSH_TEST_HOSTS extends it for e2e only.
import type { Express, Request, Response } from "express";
import { and, eq } from "drizzle-orm";
import { communityPushSubscriptions } from "../db/schema.ts";
import {
    COMMUNITY_PUSH_ABORT_CATEGORIES,
    COMMUNITY_PUSH_DIAGNOSTIC_DETAILS,
    COMMUNITY_PUSH_DIAGNOSTIC_OUTCOMES,
    COMMUNITY_PUSH_DIAGNOSTIC_STAGES,
    COMMUNITY_PUSH_DIAGNOSTICS_END,
    COMMUNITY_PUSH_DIAGNOSTICS_PATH,
    COMMUNITY_PUSH_INSPECTION_DETAILS,
    COMMUNITY_PUSH_PUBLIC_KEY_PATH,
    COMMUNITY_PUSH_SUBSCRIPTIONS_PATH,
    COMMUNITY_VAPID_PUBLIC_KEY_PATTERN,
    createPushEndpointValidator,
    parsePushSubscription,
    type CommunityPushDelivery
} from "../lib/community-push.ts";
import { createCommunitySessionGuard } from "../lib/community-sso.ts";
import type { AppDeps } from "../types.ts";

const DIAGNOSTIC_RATE_WINDOW_MS = 60000;
const DIAGNOSTIC_RATE_LIMIT = 20;
const DIAGNOSTIC_ACCOUNT_LIMIT = 1000;
const SUPPORTED_BROWSER = /(?:^|[\s(])(?:Chrome|Chromium)\//i;
const SUPPORTED_PLATFORM = /Windows NT|Android/i;
const OTHER_BROWSER = /(?:Edg|OPR|Opera|Vivaldi|YaBrowser|QQBrowser|UCBrowser|SamsungBrowser|Whale|Brave|Firefox)/i;

function jsonError(res: Response, status: number, message: string): void {
    res.status(status).json({ success: false, message });
}

export interface CommunityPushRouteOptions {
    delivery: CommunityPushDelivery;
    vapidPublicKey?: string;
    /** Test-only extra endpoint hosts; must be empty in production. */
    extraHosts?: readonly string[];
}

export function registerCommunityPushRoutes(app: Express, deps: AppDeps, options: CommunityPushRouteOptions): void {
    const { db, ensureSchema, logger, now } = deps;
    const { delivery, vapidPublicKey, extraHosts = [] } = options;
    const { requireRegisteredCommunitySession } = createCommunitySessionGuard({ db, ensureSchema, logger, now });
    const isAllowedEndpoint = createPushEndpointValidator(extraHosts);
    const pushConfigured = delivery.isConfigured && typeof vapidPublicKey === "string" && COMMUNITY_VAPID_PUBLIC_KEY_PATTERN.test(vapidPublicKey);
    const diagnosticRateLimits = new Map<string, { since: number; count: number }>();
    const key = communityPushSubscriptions;

    // Short-lived, non-identifying diagnostics for Windows and Android Chrome
    // push setup: no username, user agent, endpoint, keys, error text or body
    // is logged. The window has ended, so this is a 200 no-op kept for the
    // deployed frontend.
    app.post(COMMUNITY_PUSH_DIAGNOSTICS_PATH, requireRegisteredCommunitySession, (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const at = now();
        if (at >= COMMUNITY_PUSH_DIAGNOSTICS_END) {
            diagnosticRateLimits.clear();
            return res.status(200).json({ success: true });
        }
        const userAgent = req.get("User-Agent") || "";
        if (!SUPPORTED_PLATFORM.test(userAgent) || !SUPPORTED_BROWSER.test(userAgent) || OTHER_BROWSER.test(userAgent)) {
            return res.status(200).json({ success: true });
        }
        const body = req.body;
        if (!body || typeof body !== "object" || Array.isArray(body)
            || Object.keys(body).some(name => !["stage", "outcome", "detail"].includes(name))
            || !COMMUNITY_PUSH_DIAGNOSTIC_STAGES.has(body.stage)
            || !COMMUNITY_PUSH_DIAGNOSTIC_OUTCOMES.has(body.outcome)
            || (body.detail !== undefined && typeof body.detail !== "string")) {
            return jsonError(res, 400, "Invalid diagnostic.");
        }
        const detail: string = body.detail || "";
        // Require the exact length (like Render): "HTTP_200\n" must not pass.
        const isAbortCategory = body.stage === "push_manager_subscribe" && body.outcome === "failed"
            && COMMUNITY_PUSH_ABORT_CATEGORIES.has(detail);
        const inspectionDetails = COMMUNITY_PUSH_INSPECTION_DETAILS.get(body.stage);
        if (inspectionDetails
            ? body.outcome !== "succeeded" || !inspectionDetails.has(detail)
            : !COMMUNITY_PUSH_DIAGNOSTIC_DETAILS.has(detail) && !isAbortCategory
                && !(detail.length === 8 && /^HTTP_[1-5][0-9]{2}$/.test(detail))) {
            return jsonError(res, 400, "Invalid diagnostic.");
        }
        const username = req.communitySession!.username;
        let limit = diagnosticRateLimits.get(username);
        if (!limit) {
            // Never evict active accounts (that would reset their window);
            // drop expired entries only, and suppress new ones while full.
            if (diagnosticRateLimits.size >= DIAGNOSTIC_ACCOUNT_LIMIT) {
                for (const [name, entry] of diagnosticRateLimits) {
                    if (at - entry.since >= DIAGNOSTIC_RATE_WINDOW_MS) diagnosticRateLimits.delete(name);
                }
                if (diagnosticRateLimits.size >= DIAGNOSTIC_ACCOUNT_LIMIT) return res.status(200).json({ success: true });
            }
            limit = { since: at, count: 0 };
        } else if (at - limit.since >= DIAGNOSTIC_RATE_WINDOW_MS) {
            limit = { since: at, count: 0 };
        }
        if (limit.count >= DIAGNOSTIC_RATE_LIMIT) return res.status(200).json({ success: true });
        limit.count += 1;
        diagnosticRateLimits.set(username, limit);
        logger.info?.(`Community push diagnostic: ${body.stage} ${body.outcome}${detail ? ` ${detail}` : ""}`);
        return res.status(200).json({ success: true });
    });

    app.get(COMMUNITY_PUSH_PUBLIC_KEY_PATH, requireRegisteredCommunitySession, (_req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        if (!pushConfigured) return jsonError(res, 503, "Browser push is not configured.");
        return res.status(200).json({ success: true, publicKey: vapidPublicKey });
    });

    app.post(COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        if (!pushConfigured) return jsonError(res, 503, "Browser push is not configured.");
        const subscription = parsePushSubscription(req.body, isAllowedEndpoint);
        if (!subscription) return jsonError(res, 400, "The push subscription is invalid.");
        try {
            await ensureSchema();
            await db.insert(key).values({
                endpoint: subscription.endpoint,
                accountId: req.communitySession!.account_id,
                p256dh: subscription.p256dh,
                auth: subscription.auth,
                createdAt: new Date(now()),
                updatedAt: new Date(now())
            }).onConflictDoUpdate({
                target: key.endpoint,
                set: {
                    accountId: req.communitySession!.account_id,
                    p256dh: subscription.p256dh,
                    auth: subscription.auth,
                    updatedAt: new Date(now())
                }
            }).run();
            return res.status(200).json({ success: true });
        } catch (error) {
            logger.error?.("Community push subscription could not be saved:", (error as Error).message);
            return jsonError(res, 503, "The push subscription could not be saved right now.");
        }
    });

    app.delete(COMMUNITY_PUSH_SUBSCRIPTIONS_PATH, requireRegisteredCommunitySession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const endpoint = req.body?.endpoint;
        if (!isAllowedEndpoint(endpoint)) return jsonError(res, 400, "The push endpoint is invalid.");
        try {
            await ensureSchema();
            await db.delete(key).where(and(
                eq(key.accountId, req.communitySession!.account_id),
                eq(key.endpoint, endpoint)
            )).run();
            return res.status(200).json({ success: true });
        } catch (error) {
            logger.error?.("Community push subscription could not be removed:", (error as Error).message);
            return jsonError(res, 503, "The push subscription could not be removed right now.");
        }
    });
}
