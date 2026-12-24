// Community Web Push (migration item 7), ported from
// script/render/community-push-subscriptions.js and community-push-delivery.js.
//
// Render keyed subscriptions and delivery by username. The D1 port keys them
// by account_id (0005), so renames keep every device subscribed. Everything
// else is kept: endpoint allowlist, key formats, VAPID pair validation,
// payload normalisation, the 50-device cap ordered by updated_at, TTL 24 h,
// urgency "high", 5 s timeout, and removal of endpoints answering 404/410.
//
// Delivery uses the same web-push library as Render (VAPID ES256 JWT +
// aes128gcm payload encryption). Verified in workerd: node:crypto's
// createECDH/createCipheriv and node:https requests all run under
// nodejs_compat, so no reimplementation of RFC 8291 is needed.
import { createECDH, timingSafeEqual } from "node:crypto";
import type webPush from "web-push";
import { asc, desc, eq } from "drizzle-orm";
import type { Db } from "../db/db.ts";
import { communityPushSubscriptions } from "../db/schema.ts";
import type { Logger } from "../types.ts";
import type { FriendPushPayload, SendFriendPush } from "./community-friend-push.ts";

export const COMMUNITY_PUSH_SUBSCRIPTIONS_PATH = "/api/community/push-subscriptions";
export const COMMUNITY_PUSH_PUBLIC_KEY_PATH = `${COMMUNITY_PUSH_SUBSCRIPTIONS_PATH}/public-key`;
export const COMMUNITY_PUSH_DIAGNOSTICS_PATH = `${COMMUNITY_PUSH_SUBSCRIPTIONS_PATH}/diagnostics`;
/** Render's Windows/Android Chrome diagnostic window; it has already ended. */
export const COMMUNITY_PUSH_DIAGNOSTICS_END = Date.parse("2026-12-22T13:00:00Z");
export const COMMUNITY_VAPID_PUBLIC_KEY_PATTERN = /^[A-Za-z0-9_-]{80,100}$/;
export const COMMUNITY_VAPID_PRIVATE_KEY_PATTERN = /^[A-Za-z0-9_-]{40,50}$/;
export const COMMUNITY_PUSH_KEY_PATTERN = /^[A-Za-z0-9_-]{16,256}$/;
export const COMMUNITY_PUSH_ENDPOINT_HOSTS: readonly string[] = Object.freeze([
    "fcm.googleapis.com",
    "push.services.mozilla.com",
    "web.push.apple.com",
    "notify.windows.com"
]);
export const COMMUNITY_PUSH_SUBSCRIPTION_LIMIT = 50;
export const COMMUNITY_PUSH_TTL_SECONDS = 60 * 60 * 24;
export const COMMUNITY_PUSH_TIMEOUT_MS = 5000;
export const COMMUNITY_PUSH_DIAGNOSTIC_STAGES: ReadonlySet<string> = new Set([
    "setup", "permission", "vapid_fetch", "vapid_response", "vapid_key_validation",
    "service_worker_register", "service_worker_ready", "service_worker_get_registration", "push_subscription_lookup",
    "push_subscription_replace", "push_manager_subscribe", "subscription_save", "subscription_check", "subscription_setup",
    "existing_registration_lookup", "existing_subscription_lookup", "android_worker_inspect", "android_key_inspect"
]);
export const COMMUNITY_PUSH_DIAGNOSTIC_OUTCOMES: ReadonlySet<string> = new Set(["started", "waiting", "failed", "succeeded"]);
export const COMMUNITY_PUSH_DIAGNOSTIC_DETAILS: ReadonlySet<string> = new Set([
    "", "Waiting", "Error", "AbortError", "NotAllowedError", "NotSupportedError", "SecurityError",
    "TypeError", "RangeError", "ReferenceError", "URIError", "EvalError", "InvalidStateError", "NetworkError",
    "TimeoutError", "NotFoundError", "NotReadableError", "ConstraintError", "DataCloneError", "EncodingError",
    "InvalidAccessError", "OperationError", "DataError", "UnknownError", "SyntaxError", "QuotaExceededError"
]);
export const COMMUNITY_PUSH_INSPECTION_DETAILS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
    ["android_worker_inspect", new Set([
        "WorkerActiveSameScope", "WorkerActiveOtherScope", "WorkerInactiveSameScope", "WorkerInactiveOtherScope",
        "WorkerMissing", "WorkerUnexpectedScript", "WorkerInspectFailed"
    ])],
    ["android_key_inspect", new Set([
        "KeyValid", "KeyBadFormat", "KeyImportFailed", "KeyImportUnsupported", "KeyUnavailable"
    ])]
]);
export const COMMUNITY_PUSH_ABORT_CATEGORIES: ReadonlySet<string> = new Set([
    "AbortNoActiveWorker", "AbortNoServiceWorker", "AbortPushServiceUnavailable", "AbortRegistrationLimit",
    "AbortPushServiceError", "AbortNetworkFailure", "AbortStorageError", "AbortStorageCorrupt",
    "AbortPublicKeyUnavailable", "AbortRendererShutdown", "AbortNoServerKey", "AbortUnsupportedSender",
    "AbortWorkerContextUnavailable", "AbortOther"
]);

/**
 * Endpoint allowlist. Production accepts only https on the default port of
 * the four browser push services (Render's rule). COMMUNITY_PUSH_TEST_HOSTS
 * adds exact "host[:port]" entries for local/staging e2e (plain http allowed
 * on those hosts only); production must not set it.
 */
export function createPushEndpointValidator(extraHosts: readonly string[] = []) {
    const extras = new Set(extraHosts.map(host => host.trim().toLowerCase()).filter(Boolean));
    return function isAllowedPushEndpoint(value: unknown): value is string {
        if (typeof value !== "string" || value.length > 4096) return false;
        let endpoint: URL;
        try {
            endpoint = new URL(value);
        } catch {
            return false;
        }
        if (endpoint.username || endpoint.password) return false;
        const hostname = endpoint.hostname.toLowerCase().replace(/\.$/, "");
        const port = endpoint.port || (endpoint.protocol === "https:" ? "443" : "80");
        if (extras.size && extras.has(`${hostname}:${port}`) && (endpoint.protocol === "https:" || endpoint.protocol === "http:")) return true;
        const trustedHost = COMMUNITY_PUSH_ENDPOINT_HOSTS.some(host => hostname === host || hostname.endsWith(`.${host}`));
        return endpoint.protocol === "https:" && port === "443" && trustedHost;
    };
}

export const isHttpsPushEndpoint = createPushEndpointValidator();

export interface PushSubscriptionInput {
    endpoint: string;
    p256dh: string;
    auth: string;
}

export function parsePushSubscription(value: unknown, isAllowed: (endpoint: unknown) => boolean = isHttpsPushEndpoint): PushSubscriptionInput | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const body = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } | null };
    const endpoint = body.endpoint;
    const p256dh = body.keys?.p256dh;
    const auth = body.keys?.auth;
    if (!isAllowed(endpoint)
        || typeof p256dh !== "string" || !COMMUNITY_PUSH_KEY_PATTERN.test(p256dh)
        || typeof auth !== "string" || !COMMUNITY_PUSH_KEY_PATTERN.test(auth)) {
        return null;
    }
    return { endpoint: endpoint as string, p256dh, auth };
}

// ---------------------------------------------------------------------------
// VAPID + payload helpers (community-push-delivery.js)
// ---------------------------------------------------------------------------

export function vapidKeyPairMatches(publicKey: string | undefined | null, privateKey: string | undefined | null): boolean {
    if (!COMMUNITY_VAPID_PUBLIC_KEY_PATTERN.test(publicKey || "")
        || !COMMUNITY_VAPID_PRIVATE_KEY_PATTERN.test(privateKey || "")) return false;
    try {
        const expectedPublicKey = Buffer.from(publicKey!, "base64url");
        const privateKeyBytes = Buffer.from(privateKey!, "base64url");
        if (expectedPublicKey.length !== 65 || expectedPublicKey[0] !== 4 || privateKeyBytes.length !== 32) return false;
        const ecdh = createECDH("prime256v1");
        ecdh.setPrivateKey(privateKeyBytes);
        const derivedPublicKey = ecdh.getPublicKey(undefined, "uncompressed");
        return derivedPublicKey.length === expectedPublicKey.length && timingSafeEqual(derivedPublicKey, expectedPublicKey);
    } catch {
        return false;
    }
}

export function isValidVapidSubject(value: unknown): boolean {
    if (typeof value !== "string" || value.length > 255) return false;
    try {
        const subject = new URL(value);
        if (subject.protocol === "https:") return Boolean(subject.hostname) && !subject.username && !subject.password;
        return subject.protocol === "mailto:" && subject.pathname.includes("@");
    } catch {
        return false;
    }
}

function cleanText(value: unknown, fallback: string, maximumLength: number): string {
    if (typeof value !== "string") return fallback;
    const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
    return cleaned ? cleaned.slice(0, maximumLength) : fallback;
}

export interface NormalizedPushPayload {
    title: string;
    body: string;
    tag: string;
    url: string;
    iosTitle?: string;
}

export function normalizePushPayload(payload: unknown): NormalizedPushPayload {
    const notification = (payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {}) as FriendPushPayload & { iosTitle?: unknown };
    // Keep titles bounded like the standard title without cutting a UTF-16 surrogate pair.
    const iosTitle = cleanText(notification.iosTitle, "", 120).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
    return {
        title: cleanText(notification.title, "Liuyanlin Community", 120),
        body: cleanText(notification.body, "You have a new Community notification.", 500),
        tag: cleanText(notification.tag, "community-notification", 120),
        url: "/community?tab=notification",
        ...(iosTitle ? { iosTitle } : {})
    };
}

export interface CommunityPushDelivery {
    readonly isConfigured: boolean;
    readonly sendToUser: SendFriendPush & ((accountId: string, payload: unknown) => Promise<{ sent: number; failed: number; expired: number; disabled: boolean }>);
}

export interface CommunityPushDeliveryOptions {
    db: Db;
    webPush: typeof webPush;
    publicKey?: string;
    privateKey?: string;
    subject?: string;
    logger?: Logger;
    /** Test-only extra endpoint hosts (see createPushEndpointValidator). */
    extraHosts?: readonly string[];
}

export function createCommunityPushDelivery({ db, webPush, publicKey, privateKey, subject, logger = console, extraHosts = [] }: CommunityPushDeliveryOptions): CommunityPushDelivery {
    const isAllowed = createPushEndpointValidator(extraHosts);
    const anyVapidValueProvided = [publicKey, privateKey, subject].some(value => value !== undefined && value !== null && value !== "");
    let isConfigured = false;
    if (vapidKeyPairMatches(publicKey, privateKey) && isValidVapidSubject(subject)) {
        try {
            webPush.setVapidDetails(subject!, publicKey!, privateKey!);
            isConfigured = true;
        } catch {
            logger.warn?.("Community Web Push VAPID configuration is invalid; delivery is disabled.");
        }
    } else if (anyVapidValueProvided) {
        logger.warn?.("Community Web Push VAPID configuration is incomplete or invalid; delivery is disabled.");
    }

    async function sendToUser(accountId: string, payload: unknown) {
        if (!isConfigured || typeof accountId !== "string" || !accountId) {
            return { sent: 0, failed: 0, expired: 0, disabled: !isConfigured };
        }
        const subscriptions = await db
            .select({ endpoint: communityPushSubscriptions.endpoint, p256dh: communityPushSubscriptions.p256dh, auth: communityPushSubscriptions.auth })
            .from(communityPushSubscriptions)
            .where(eq(communityPushSubscriptions.accountId, accountId))
            .orderBy(desc(communityPushSubscriptions.updatedAt), asc(communityPushSubscriptions.endpoint))
            .limit(COMMUNITY_PUSH_SUBSCRIPTION_LIMIT);
        const message = JSON.stringify(normalizePushPayload(payload));
        let sent = 0;
        let failed = 0;
        let expired = 0;

        async function removeSubscription(endpoint: string): Promise<boolean> {
            try {
                await db.delete(communityPushSubscriptions).where(eq(communityPushSubscriptions.endpoint, endpoint)).run();
                return true;
            } catch {
                logger.warn?.("A Community push subscription could not be removed.");
                return false;
            }
        }

        await Promise.all(subscriptions.map(async subscription => {
            if (!isAllowed(subscription.endpoint)) {
                failed += 1;
                await removeSubscription(subscription.endpoint);
                return;
            }
            try {
                await webPush.sendNotification({
                    endpoint: subscription.endpoint,
                    keys: { p256dh: subscription.p256dh, auth: subscription.auth }
                }, message, { TTL: COMMUNITY_PUSH_TTL_SECONDS, urgency: "high", timeout: COMMUNITY_PUSH_TIMEOUT_MS });
                sent += 1;
            } catch (error) {
                failed += 1;
                const statusCode = Number((error as { statusCode?: unknown } | null)?.statusCode);
                if (statusCode === 404 || statusCode === 410) {
                    if (await removeSubscription(subscription.endpoint)) expired += 1;
                } else {
                    logger.warn?.("Community Web Push delivery failed.", Number.isInteger(statusCode) ? statusCode : "unknown");
                }
            }
        }));
        return { sent, failed, expired, disabled: false };
    }

    return Object.freeze({ isConfigured, sendToUser });
}
