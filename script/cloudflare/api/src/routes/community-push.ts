// Community Web Push routes (migration item 7), ported from Render's
// community-push-subscriptions.js:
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
    COMMUNITY_PUSH_PUBLIC_KEY_PATH,
    COMMUNITY_PUSH_SUBSCRIPTIONS_PATH,
    COMMUNITY_VAPID_PUBLIC_KEY_PATTERN,
    createPushEndpointValidator,
    parsePushSubscription,
    type CommunityPushDelivery
} from "../lib/community-push.ts";
import { createCommunitySessionGuard } from "../lib/community-sso.ts";
import type { AppDeps } from "../types.ts";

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
    const key = communityPushSubscriptions;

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
