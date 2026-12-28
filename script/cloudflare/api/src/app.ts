// Express application factory shared by the Worker entry (src/index.ts) and
// the local tests. Everything environment-specific is injected so tests can
// run against node:sqlite with a fake D1 binding.
import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import { createDb } from "./db/db.ts";
import { createSchemaGate } from "./db/schema-gate.ts";
import { createHmac, SESSION_COOKIE_NAME } from "./lib/account-security.ts";
import { createResendSender } from "./lib/mail.ts";
import { registerRegistrationRoutes } from "./routes/registration.ts";
import { createSessionAuth } from "./lib/session-auth.ts";
import { registerLoginRoutes } from "./routes/login.ts";
import { registerAccountSessionRoutes } from "./routes/account-session.ts";
import { registerAccountMfaRoutes } from "./routes/account-mfa.ts";
import { registerCommunitySsoRoutes } from "./routes/community-sso.ts";
import { registerAccountProfileRoutes } from "./routes/account-profile.ts";
import { registerCommunityPostRoutes } from "./routes/community-posts.ts";
import { registerCommunityFriendRoutes } from "./routes/community-friends.ts";
import { registerAccountAvatarRoutes } from "./routes/account-avatar.ts";
import { registerCommunityPushRoutes } from "./routes/community-push.ts";
import { registerAccountEmailRoutes } from "./routes/account-emails.ts";
import { registerAccountPreferenceRoutes } from "./routes/account-preferences.ts";
import { registerLanguageSyncRoutes } from "./routes/language-sync.ts";
import { registerSystemRoutes } from "./routes/system.ts";
import { registerSponsorBadgeRoutes } from "./routes/sponsor-badges.ts";
import { createCommunityPushDelivery, type CommunityPushDelivery } from "./lib/community-push.ts";
import webPush from "web-push";
import { avatarSignerFromEnv, createGetAvatarReadUrl, type GetAvatarReadUrl } from "./lib/avatar-url.ts";
import type { AvatarCodecs } from "./lib/avatar-image.ts";
import type { AvatarStorage } from "./lib/avatar-storage.ts";
import type { SendFriendPush } from "./lib/community-friend-push.ts";
import type { AppDeps, AppEnv, Logger, SendEmail } from "./types.ts";

export const ALLOWED_ORIGINS = [
    "https://wkjasdkaqwq.github.io",
    "https://wkjasdka.net",
    "https://liuyanlin.wkjasdka.net",
    "https://about.wkjasdka.net",
    "https://specialgo.net",
    "https://account.specialgo.net"
];
const SPONSOR_AVATAR_ORIGIN = "https://sponsor.wkjasdka.net";
const AVATAR_PREFERENCES_PATH = "/api/wkjasdka-language-sync/preferences";
const SPONSOR_BADGE_CLAIM_PATH = "/api/sponsor-badges/claim";

export interface CreateAppOptions {
    db: D1Database;
    env?: AppEnv;
    now?: () => number;
    sendEmail?: SendEmail;
    logger?: Logger;
    fetchImpl?: typeof fetch;
    /** item 6: overrides the default signed avatar URLs (tests). */
    getAvatarReadUrl?: GetAvatarReadUrl;
    /** item 6: private R2 binding wrapper; uploads answer 503 without it. */
    avatars?: AvatarStorage;
    /** item 6: Squoosh codecs for avatar re-encoding; uploads answer 503 without them. */
    avatarCodecs?: AvatarCodecs;
    /** item 6: PUBLIC_BASE_URL for signed avatar URLs (falls back to the request origin). */
    avatarBaseUrl?: string;
    /** item 7: overrides Web Push delivery for friend events (tests). */
    sendPushNotification?: SendFriendPush;
    /** item 7: overrides the whole Web Push delivery (tests). */
    pushDelivery?: CommunityPushDelivery;
    /** item 7: ExecutionContext.waitUntil for fire-and-forget delivery (Worker entry). */
    waitUntil?: (promise: Promise<unknown>) => void;
}

export interface AppWithDeps extends Express {
    deps: AppDeps;
}

export function createApp({ db: d1, env = {}, now, sendEmail, logger = console, fetchImpl, getAvatarReadUrl, sendPushNotification, pushDelivery, waitUntil, avatars, avatarCodecs, avatarBaseUrl }: CreateAppOptions): AppWithDeps {
    const db = createDb(d1);
    const ensureSchema = createSchemaGate(db);
    const hmac = createHmac(env);
    const sender = sendEmail || createResendSender(env);
    const clock = now || (() => Date.now());
    const app = express();
    app.disable("x-powered-by");
    app.set("trust proxy", 1);
    app.use(express.json({ limit: "64kb" }));
    const standardCors = cors({
        origin: ALLOWED_ORIGINS,
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
        allowedHeaders: ["Content-Type", "Authorization"],
        credentials: true
    });
    const sponsorAvatarCors = cors({
        origin: SPONSOR_AVATAR_ORIGIN,
        methods: ["GET"],
        allowedHeaders: ["Accept"],
        credentials: true
    });
    const sponsorBadgeClaimCors = cors({
        origin: SPONSOR_AVATAR_ORIGIN,
        methods: ["POST"],
        allowedHeaders: ["Accept", "Content-Type"]
    });
    app.use((req, res, next) => {
        if (req.path === SPONSOR_BADGE_CLAIM_PATH && req.get("Origin") === SPONSOR_AVATAR_ORIGIN) {
            return sponsorBadgeClaimCors(req, res, next);
        }
        if (req.method === "GET" && req.path === AVATAR_PREFERENCES_PATH
            && req.query.includeAvatar === "1" && req.get("Origin") === SPONSOR_AVATAR_ORIGIN) {
            return sponsorAvatarCors(req, res, next);
        }
        return standardCors(req, res, next);
    });

    const avatarSigner = avatarSignerFromEnv(env);
    const avatarReadUrl = getAvatarReadUrl ?? createGetAvatarReadUrl({ signer: avatarSigner, baseUrl: avatarBaseUrl, now: clock });

    const deps: AppDeps = {
        db,
        ensureSchema,
        hmac,
        sendEmail: sender,
        env,
        now: clock,
        logger,
        fetchImpl: fetchImpl || globalThis.fetch,
        sessionAuth: createSessionAuth({ db, ensureSchema, logger, now: clock, sessionCookieName: SESSION_COOKIE_NAME })
    };

    app.get("/api/health", async (_req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        try {
            await ensureSchema();
            return res.status(200).json({ ok: true });
        } catch (error) {
            return res.status(503).json({ ok: false, error: (error as Error).message });
        }
    });

    registerRegistrationRoutes(app, deps);
    registerLoginRoutes(app, deps);
    registerAccountSessionRoutes(app, { ...deps, sessionCookieName: SESSION_COOKIE_NAME });
    registerAccountMfaRoutes(app, deps);
    registerCommunitySsoRoutes(app, deps);
    registerAccountProfileRoutes(app, deps, { signer: avatarSigner, baseUrl: avatarBaseUrl, storage: avatars });
    registerAccountAvatarRoutes(app, deps, { signer: avatarSigner, baseUrl: avatarBaseUrl, storage: avatars, codecs: avatarCodecs });
    registerCommunityPostRoutes(app, deps, { getAvatarReadUrl: avatarReadUrl });
    // item 7: real Web Push delivery (Render: COMMUNITY_VAPID_* + web-push).
    const pushTestHosts = (env.COMMUNITY_PUSH_TEST_HOSTS || "").split(",").map(host => host.trim()).filter(Boolean);
    const delivery = pushDelivery ?? createCommunityPushDelivery({
        db,
        webPush,
        publicKey: env.COMMUNITY_VAPID_PUBLIC_KEY,
        privateKey: env.COMMUNITY_VAPID_PRIVATE_KEY,
        subject: env.COMMUNITY_VAPID_SUBJECT,
        logger,
        extraHosts: pushTestHosts
    });
    registerCommunityPushRoutes(app, deps, {
        delivery,
        vapidPublicKey: env.COMMUNITY_VAPID_PUBLIC_KEY,
        extraHosts: pushTestHosts
    });
    registerCommunityFriendRoutes(app, deps, { sendPushNotification: sendPushNotification ?? delivery.sendToUser, waitUntil });
    // item 9: Render routes missing from items 1-8.
    registerSystemRoutes(app, deps);
    registerAccountEmailRoutes(app, deps);
    registerAccountPreferenceRoutes(app, deps);
    registerLanguageSyncRoutes(app, deps, { getAvatarReadUrl: avatarReadUrl });
    registerSponsorBadgeRoutes(app, deps);

    app.use((_req: Request, res: Response) => res.status(404).json({ success: false, message: "Not found." }));
    // Express JSON body parser errors (malformed JSON, too large).
    app.use((error: (Error & { type?: string; status?: number }) | null, _req: Request, res: Response, _next: NextFunction) => {
        if (error && (error.type === "entity.parse.failed" || error.status === 400)) {
            return res.status(400).json({ success: false, message: "The request body is invalid." });
        }
        if (error && error.status === 413) {
            return res.status(413).json({ success: false, message: "The request body is too large." });
        }
        logger.error?.("Unhandled request error:", error?.message);
        return res.status(500).json({ success: false, message: "Internal server error." });
    });
    return Object.assign(app, { deps });
}
