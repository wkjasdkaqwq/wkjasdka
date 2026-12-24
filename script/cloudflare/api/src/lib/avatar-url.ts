// Avatar read URLs. Render served signed R2 URLs from lib/avatar-storage.js;
// the D1 port keeps the same call shape so Community responses do not change
// between items. Until item 6 (R2 signed URLs) lands, every caller gets null,
// which the frontends already handle as "no avatar".
//
// item 6: replace the implementation with R2 GetObject + presigned URL
// (avatars are private; the object key is never exposed to clients).
export type GetAvatarReadUrl = (avatarKey: string, uid: number) => Promise<string | null>;

export async function getAvatarReadUrl(_avatarKey: string, _uid: number): Promise<string | null> {
    return null;
}
