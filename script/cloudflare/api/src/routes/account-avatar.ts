// Avatar upload and signed reads (migration item 6).
//   POST /api/account/avatar                     (Render server.js 5140-5249)
//   GET  /api/community/avatars/:uid/:file       (replaces R2 S3 presigned GETs)
//
// D1 port notes:
//   * The compare-and-swap keeps Render's predicate semantics: PostgreSQL
//     `avatar_key IS NOT DISTINCT FROM $old` ≡ SQLite `avatar_key IS ?old`
//     (NULL-safe, so a concurrent first upload also loses). The row is keyed by
//     account_id (uid is unchanged during a rename).
//   * Render deleted the new object whenever the update certainly did not
//     happen, and kept it when the outcome was unknown. The same rules apply.
//   * The reference check before deleting a replaced object runs as one read;
//     uploads always publish fresh UUID keys and the CAS only accepts the key
//     that was observed, so a key that becomes unreferenced can never become
//     referenced again (Render needed a global advisory lock only because a
//     concurrent CAS could re-read the old key; here a second upload with the
//     same stale key fails the CAS instead).
import type { Express, Request, Response } from "express";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db/db.ts";
import { accountProfiles, communityProfiles } from "../db/schema.ts";
import { normalizeAvatarImage, AvatarImageError, type AvatarCodecs } from "../lib/avatar-image.ts";
import { parseAvatarMultipart } from "../lib/avatar-multipart.ts";
import {
    AVATAR_CACHE_CONTROL,
    AVATAR_CONTENT_TYPE,
    AVATAR_KEY_PREFIX,
    AvatarStorageConfigurationError,
    avatarKeySegments,
    createAvatarObjectKey,
    isAvatarObjectKeyForUser,
    type AvatarStorage,
    type AvatarUrlSigner
} from "../lib/avatar-storage.ts";
import type { AppDeps } from "../types.ts";

export interface AvatarRouteOptions {
    storage?: AvatarStorage;
    codecs?: AvatarCodecs;
    signer: AvatarUrlSigner;
    /** PUBLIC_BASE_URL; otherwise derived from the request (x-forwarded-proto aware). */
    baseUrl?: string;
}

export function requestBaseUrl(req: Request, configured?: string): string {
    if (configured) return configured.replace(/\/+$/, "");
    const forwarded = req.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const protocol = forwarded === "https" || forwarded === "http" ? forwarded : req.protocol;
    return `${protocol}://${req.get("host")}`;
}

/** Renders the signed read URL for an avatar key; throws when unconfigured. */
export async function signAvatarReadUrl(signer: AvatarUrlSigner, baseUrl: string, avatarKey: string, uid: number | string, atMs: number): Promise<string> {
    const segments = avatarKeySegments(avatarKey);
    if (!segments || segments.uid !== String(uid)) throw new TypeError("Invalid avatar object key.");
    const { exp, sig } = await signer.sign(segments.uid, segments.file, atMs);
    return `${baseUrl}/api/community/avatars/${segments.uid}/${segments.file}?exp=${exp}&sig=${sig}`;
}

/**
 * Render deleteAvatarObjectIfUnreferenced (server.js 461): deletes only when
 * neither the account profile nor the Community profile of this uid uses it.
 */
export async function deleteAvatarObjectIfUnreferenced(storage: AvatarStorage | undefined, db: Db, avatarKey: unknown, uid: number | null | undefined): Promise<boolean> {
    if (typeof avatarKey !== "string" || !avatarKey || uid === null || uid === undefined || !isAvatarObjectKeyForUser(avatarKey, uid)) return false;
    const reference = await db
        .select({ one: sql<number>`(EXISTS (SELECT 1 FROM ${accountProfiles} WHERE ${accountProfiles.uid} = ${uid} AND ${accountProfiles.avatarKey} = ${avatarKey})
            OR EXISTS (SELECT 1 FROM ${communityProfiles} WHERE ${communityProfiles.uid} = ${uid} AND ${communityProfiles.avatarKey} = ${avatarKey}))` })
        .from(accountProfiles)
        .where(eq(accountProfiles.uid, uid))
        .limit(1)
        .get();
    if (!reference || Number(reference.one) !== 1) {
        if (!storage) throw new AvatarStorageConfigurationError();
        await storage.delete(avatarKey);
        return true;
    }
    return false;
}

export function registerAccountAvatarRoutes(app: Express, deps: AppDeps, options: AvatarRouteOptions): void {
    const { db, ensureSchema, logger, now, sessionAuth } = deps;
    const { storage, codecs, signer } = options;

    const cleanup = async (key: string) => {
        try {
            await storage!.delete(key);
        } catch (error) {
            logger.warn?.("Unreferenced avatar cleanup failed:", (error as Error).name);
        }
    };

    app.post("/api/account/avatar", sessionAuth.requireSession, async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const session = req.loginSession!;
        let parsed;
        try {
            parsed = await parseAvatarMultipart(req);
        } catch (error) {
            logger.warn?.("Avatar multipart read failed:", (error as Error).name);
            return res.status(400).json({ success: false, message: "The avatar upload request is invalid." });
        }
        if (!parsed.ok) return res.status(parsed.status).json({ success: false, message: parsed.message });
        if (!parsed.file) return res.status(400).json({ success: false, message: "Choose one avatar image to upload." });
        if (parsed.file.buffer.length === 0) {
            return res.status(400).json({ success: false, message: "The uploaded image is empty or invalid." });
        }

        let profile: { uid: number; avatarKey: string | null } | undefined;
        try {
            await ensureSchema();
            profile = await db
                .select({ uid: accountProfiles.uid, avatarKey: accountProfiles.avatarKey })
                .from(accountProfiles)
                .where(eq(accountProfiles.accountId, session.account_id))
                .limit(1)
                .get();
        } catch (error) {
            logger.error?.("Avatar profile lookup failed:", (error as Error).name);
            return res.status(503).json({ success: false, message: "Unable to prepare the avatar upload right now." });
        }
        if (!profile) return res.status(404).json({ success: false, message: "Account profile not found." });
        if (!storage || !codecs || !deps.env.EMAIL_OTP_HMAC_SECRET) {
            return res.status(503).json({ success: false, message: "Avatar storage is not configured yet." });
        }

        let normalized;
        try {
            normalized = await normalizeAvatarImage(parsed.file.buffer, parsed.file.mimeType, codecs);
        } catch (error) {
            if (error instanceof AvatarImageError) {
                if (deps.env.AVATAR_DEBUG) logger.warn?.("Avatar image rejected:", error.code, (error.cause as Error | undefined)?.stack ?? error.cause);
                const status = error.code === "IMAGE_TOO_LARGE" ? 413 : error.code === "UNSUPPORTED_IMAGE" ? 415 : 400;
                return res.status(status).json({ success: false, message: error.message });
            }
            logger.error?.("Avatar image processing failed:", (error as Error).name);
            return res.status(400).json({ success: false, message: "The uploaded file could not be processed as an image." });
        }

        const objectKey = createAvatarObjectKey(profile.uid);
        try {
            await storage.put(objectKey, normalized.buffer);
        } catch (error) {
            logger.error?.("Avatar object upload failed:", (error as Error).name);
            return res.status(503).json({ success: false, message: "Unable to store the avatar right now." });
        }

        let avatarUrl: string;
        try {
            avatarUrl = await signAvatarReadUrl(signer, requestBaseUrl(req, options.baseUrl), objectKey, profile.uid, now());
        } catch (error) {
            await cleanup(objectKey);
            logger.error?.("Avatar read URL signing failed:", (error as Error).name);
            return res.status(503).json({ success: false, message: "Unable to prepare the avatar response right now." });
        }

        let changes: number;
        try {
            const result = await db
                .update(accountProfiles)
                .set({ avatarKey: objectKey })
                .where(and(eq(accountProfiles.accountId, session.account_id), sql`${accountProfiles.avatarKey} IS ${profile.avatarKey}`))
                .run();
            const meta = result as { meta?: { changes?: number } } | undefined;
            changes = Number(meta?.meta?.changes ?? 0);
        } catch (error) {
            // The UPDATE may still commit; keep the object on uncertainty.
            logger.warn?.("Avatar upload cleanup was skipped due to an uncertain update outcome.");
            logger.error?.("Avatar profile update failed:", (error as Error).name);
            return res.status(503).json({ success: false, message: "Unable to save the avatar right now." });
        }
        if (changes !== 1) {
            await cleanup(objectKey);
            return res.status(409).json({ success: false, message: "Your avatar changed in another request. Please try again." });
        }

        if (profile.avatarKey && profile.avatarKey !== objectKey && isAvatarObjectKeyForUser(profile.avatarKey, profile.uid)) {
            try {
                await deleteAvatarObjectIfUnreferenced(storage, db, profile.avatarKey, profile.uid);
            } catch (error) {
                logger.warn?.("Previous avatar cleanup failed:", (error as Error).name);
            }
        }
        return res.status(200).json({ success: true, avatarUrl });
    });

    app.get("/api/community/avatars/:uid/:file", async (req: Request, res: Response) => {
        res.set("Cache-Control", "no-store");
        const uid = String(req.params.uid);
        const file = String(req.params.file);
        if (!/^(0|[1-9]\d{0,9})$/.test(uid) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$/i.test(file)
            || !isAvatarObjectKeyForUser(`${AVATAR_KEY_PREFIX}/${uid}/${file}`, uid)) {
            return res.status(403).json({ success: false, message: "The avatar link is invalid or has expired." });
        }
        const at = now();
        let valid = false;
        try {
            valid = await signer.verify(uid, file, typeof req.query.exp === "string" ? req.query.exp : undefined, typeof req.query.sig === "string" ? req.query.sig : undefined, at);
        } catch (error) {
            logger.error?.("Avatar link verification failed:", (error as Error).name);
        }
        if (!valid) return res.status(403).json({ success: false, message: "The avatar link is invalid or has expired." });
        if (!storage) return res.status(503).json({ success: false, message: "Avatar storage is not configured yet." });
        let object;
        try {
            object = await storage.get(`${AVATAR_KEY_PREFIX}/${uid}/${file}`)
                ?? await storage.get(`avatars/${uid}/${file}`);
        } catch (error) {
            logger.error?.("Avatar object read failed:", (error as Error).name);
            return res.status(503).json({ success: false, message: "Unable to load the avatar right now." });
        }
        if (!object) return res.status(404).json({ success: false, message: "The avatar was not found." });
        res.set("Content-Type", object.contentType || AVATAR_CONTENT_TYPE);
        res.set("Cache-Control", object.cacheControl || AVATAR_CACHE_CONTROL);
        res.set("X-Content-Type-Options", "nosniff");
        return res.status(200).send(Buffer.from(object.body));
    });

}
