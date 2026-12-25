// Avatar object storage (migration item 6), replacing script/render/avatar-storage.js.
//
// Render stored avatars in a private R2 bucket through the S3 API and handed out
// S3 presigned GET URLs (TTL 15 minutes, ResponseContentType image/webp,
// ResponseCacheControl "private, max-age=300"). A Worker cannot use SigV4
// presigning without the S3 secret, so the equivalent is kept with a private R2
// binding plus an HMAC-signed read URL served by this API:
//
//   ${PUBLIC_BASE_URL}/api/community/avatars/<uid>/<uuid>.webp?exp=<unix>&sig=<b64url>
//
// sig = HMAC-SHA256(HKDF-SHA256(EMAIL_OTP_HMAC_SECRET, "wkjasdka-avatar-url",
//                     "avatar-read-url"), "<uid>/<uuid>.webp\n<exp>").
// The object key never appears in responses other than inside that URL, and the
// bucket itself stays private. Same TTL (900 s) and the same response headers.

export const AVATAR_KEY_PREFIX = "specialgo-avatar";
// Accept the old prefix for existing references until the requested data reset.
export const AVATAR_KEY_PATTERN = /^(?:specialgo-avatar|avatars)\/(0|[1-9]\d*)\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.webp$/i;
export const AVATAR_READ_URL_TTL_SECONDS = 900;
export const AVATAR_CACHE_CONTROL = "private, max-age=300";
export const AVATAR_CONTENT_TYPE = "image/webp";

export class AvatarStorageConfigurationError extends Error {
    constructor(message = "Avatar storage is not configured.") {
        super(message);
        this.name = "AvatarStorageConfigurationError";
    }
}

/** Render createAvatarObjectKey (avatar-storage.js 62). */
export function createAvatarObjectKey(uid: number | string): string {
    const normalizedUid = String(uid);
    if (!/^(0|[1-9]\d*)$/.test(normalizedUid)) throw new TypeError("Invalid account UID.");
    return `${AVATAR_KEY_PREFIX}/${normalizedUid}/${crypto.randomUUID()}.webp`;
}

/** Render isAvatarObjectKeyForUser (avatar-storage.js 70). */
export function isAvatarObjectKeyForUser(key: unknown, uid: number | string | null | undefined): boolean {
    if (typeof key !== "string" || uid === null || uid === undefined) return false;
    const match = key.match(AVATAR_KEY_PATTERN);
    return Boolean(match && match[1] === String(uid));
}

/** Splits <prefix>/<uid>/<uuid>.webp into its read-URL segments. */
export function avatarKeySegments(key: string): { uid: string; file: string } | null {
    const match = key.match(AVATAR_KEY_PATTERN);
    return match ? { uid: match[1], file: `${match[2]}.webp` } : null;
}

export interface AvatarObject {
    body: Uint8Array;
    contentType: string;
    cacheControl: string;
    metadata: Record<string, string>;
}

export interface AvatarStorage {
    put(key: string, body: Uint8Array): Promise<void>;
    get(key: string): Promise<AvatarObject | null>;
    delete(key: string): Promise<void>;
}

/** Private R2 bucket binding (env.AVATARS). */
export function createR2AvatarStorage(bucket: R2Bucket): AvatarStorage {
    return {
        async put(key, body) {
            // Render putAvatarObject: ContentType image/webp, CacheControl
            // "private, max-age=300", Metadata purpose=account-avatar.
            await bucket.put(key, body, {
                httpMetadata: { contentType: AVATAR_CONTENT_TYPE, cacheControl: AVATAR_CACHE_CONTROL },
                customMetadata: { purpose: "account-avatar" }
            });
        },
        async get(key) {
            const object = await bucket.get(key);
            if (!object) return null;
            return {
                body: new Uint8Array(await object.arrayBuffer()),
                contentType: object.httpMetadata?.contentType || AVATAR_CONTENT_TYPE,
                cacheControl: object.httpMetadata?.cacheControl || AVATAR_CACHE_CONTROL,
                metadata: { ...(object.customMetadata ?? {}) }
            };
        },
        async delete(key) {
            await bucket.delete(key);
        }
    };
}

export interface MemoryAvatarStorage extends AvatarStorage {
    readonly objects: Map<string, AvatarObject>;
    /** Omit the error for a generic failure; pass null to stop failing. */
    failPut(error?: Error | null): void;
    failDelete(error?: Error | null): void;
}

/** Test double with Render-like key order and failure injection. */
export function createMemoryAvatarStorage(): MemoryAvatarStorage {
    const objects = new Map<string, AvatarObject>();
    let putError: Error | null = null;
    let deleteError: Error | null = null;
    return {
        objects,
        failPut(error: Error | null = new Error("put failed")) { putError = error; },
        failDelete(error: Error | null = new Error("delete failed")) { deleteError = error; },
        async put(key, body) {
            if (putError) throw putError;
            objects.set(key, { body: new Uint8Array(body), contentType: AVATAR_CONTENT_TYPE, cacheControl: AVATAR_CACHE_CONTROL, metadata: { purpose: "account-avatar" } });
        },
        async get(key) {
            const object = objects.get(key);
            return object ? { ...object, body: new Uint8Array(object.body), metadata: { ...object.metadata } } : null;
        },
        async delete(key) {
            if (deleteError) throw deleteError;
            objects.delete(key);
        }
    };
}

// ---------------------------------------------------------------------------
// Read-URL signing
// ---------------------------------------------------------------------------

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array | null {
    if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
    try {
        const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
        const binary = atob(padded);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    } catch {
        return null;
    }
}

export interface AvatarUrlSigner {
    readonly ttlSeconds: number;
    /** Throws AvatarStorageConfigurationError when no secret is configured. */
    sign(uid: string, file: string, atMs: number): Promise<{ exp: number; sig: string }>;
    verify(uid: string, file: string, exp: string | undefined, sig: string | undefined, atMs: number): Promise<boolean>;
}

export function createAvatarUrlSigner(secret: string | undefined | null): AvatarUrlSigner {
    let keyPromise: Promise<CryptoKey> | null = null;
    const key = () => {
        if (!keyPromise) {
            if (typeof secret !== "string" || !secret) throw new AvatarStorageConfigurationError();
            const base = crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
            keyPromise = base.then(secretKey => crypto.subtle.deriveKey(
                { name: "HKDF", hash: "SHA-256", salt: encoder.encode("wkjasdka-avatar-url"), info: encoder.encode("avatar-read-url") },
                secretKey,
                { name: "HMAC", hash: "SHA-256", length: 256 },
                false,
                ["sign", "verify"]
            ));
            keyPromise.catch(() => { keyPromise = null; });
        }
        return keyPromise;
    };
    const payload = (uid: string, file: string, exp: number) => encoder.encode(`${uid}/${file}\n${exp}`);
    return {
        ttlSeconds: AVATAR_READ_URL_TTL_SECONDS,
        async sign(uid, file, atMs) {
            const exp = Math.floor(atMs / 1000) + AVATAR_READ_URL_TTL_SECONDS;
            const signature = await crypto.subtle.sign("HMAC", await key(), payload(uid, file, exp));
            return { exp, sig: toBase64Url(new Uint8Array(signature)) };
        },
        async verify(uid, file, exp, sig, atMs) {
            if (!/^[1-9]\d{0,9}$/.test(exp ?? "") || !sig) return false;
            const expires = Number(exp);
            if (!Number.isSafeInteger(expires) || Math.floor(atMs / 1000) > expires) return false;
            const signature = fromBase64Url(sig);
            if (!signature || signature.length !== 32) return false;
            return crypto.subtle.verify("HMAC", await key(), signature as unknown as BufferSource, payload(uid, file, expires));
        }
    };
}
