// Avatar read URLs (migration item 6). Render handed out R2 S3 presigned GET
// URLs; this port signs short-lived URLs with an HMAC key derived from
// EMAIL_OTP_HMAC_SECRET (see avatar-storage.ts) and serves them from
// GET /api/community/avatars/:uid/:file.
//
// GetAvatarReadUrl keeps the shape used by the Community routes. It returns
// null when no public base URL is configured (feed avatars are then omitted),
// and throws AvatarStorageConfigurationError when a key is present but no
// secret/base URL exists, which callers that must report the failure (GET
// /api/account/profile, upload) treat as 503 like Render did.
import { AvatarStorageConfigurationError, createAvatarUrlSigner, type AvatarUrlSigner } from "./avatar-storage.ts";

export type GetAvatarReadUrl = (avatarKey: string, uid: number) => Promise<string | null>;

/** Default when createApp receives no getter (tests that do not pass one). */
export const getAvatarReadUrl: GetAvatarReadUrl = async () => null;

export function avatarSignerFromEnv(env: { EMAIL_OTP_HMAC_SECRET?: string }): AvatarUrlSigner {
    return createAvatarUrlSigner(env.EMAIL_OTP_HMAC_SECRET);
}

export function signAvatarUrl(signer: AvatarUrlSigner, baseUrl: string, avatarKey: string, uid: number | string, atMs: number): Promise<string> {
    const match = /^avatars\/(0|[1-9]\d*)\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.webp$/i.exec(avatarKey);
    if (!match || match[1] !== String(uid)) throw new TypeError("Invalid avatar object key.");
    const file = `${match[2]}.webp`;
    return signer.sign(match[1], file, atMs).then(({ exp, sig }) =>
        `${baseUrl.replace(/\/+$/, "")}/api/community/avatars/${match[1]}/${file}?exp=${exp}&sig=${sig}`);
}

export interface GetAvatarReadUrlOptions {
    signer: AvatarUrlSigner;
    baseUrl?: string;
    now: () => number;
}

export function createGetAvatarReadUrl({ signer, baseUrl, now }: GetAvatarReadUrlOptions): GetAvatarReadUrl {
    if (!baseUrl) {
        return async (avatarKey) => {
            if (avatarKey) throw new AvatarStorageConfigurationError("PUBLIC_BASE_URL is not configured.");
            return null;
        };
    }
    return (avatarKey, uid) => signAvatarUrl(signer, baseUrl, avatarKey, uid, now());
}
