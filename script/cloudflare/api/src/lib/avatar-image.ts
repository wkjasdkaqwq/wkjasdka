// Avatar image validation and re-encoding (migration item 6), ported from
// script/render/avatar-image.js (sharp). Workers cannot load sharp's native
// bindings, so decoding/resizing/encoding run on the Squoosh WebAssembly
// codecs through an injected AvatarCodecs implementation (avatar-codecs.ts);
// this module keeps Render's limits, checks, error codes and messages.
//
//   empty            → INVALID_IMAGE   400 "The uploaded image is empty or invalid."
//   > 5 MiB          → IMAGE_TOO_LARGE 413 "The uploaded image exceeds the size limit."
//   not decodable    → INVALID_IMAGE   400 "The uploaded file is not a valid image."
//   not jpeg/png/webp→ UNSUPPORTED_IMAGE 415 "Use a JPEG, PNG, or WebP image."
//   mime mismatch    → INVALID_IMAGE_TYPE 400 "The image content type does not match the uploaded file."
//   dims > limit     → IMAGE_DIMENSIONS 400 "The uploaded image dimensions exceed the limit."
//   animated         → ANIMATED_IMAGE  400 "Animated images are not supported for avatars."
//   processing fail  → INVALID_IMAGE   400 "The uploaded file could not be processed as an image."
// Output: WebP, inside 512 × 512, never enlarged, quality 86 (as sharp's .webp({ quality: 86, effort: 4 })).

export const MAX_AVATAR_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_AVATAR_INPUT_PIXELS = 25_000_000;
export const MAX_AVATAR_EDGE = 10_000;
export const AVATAR_OUTPUT_EDGE = 512;
export const AVATAR_OUTPUT_QUALITY = 86;

export type AvatarFormat = "jpeg" | "png" | "webp";

const FORMAT_CONTENT_TYPES: Record<AvatarFormat, ReadonlySet<string>> = {
    jpeg: new Set(["image/jpeg", "image/jpg"]),
    png: new Set(["image/png"]),
    webp: new Set(["image/webp"])
};

export class AvatarImageError extends Error {
    readonly code: string;
    constructor(code: string, message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = "AvatarImageError";
        this.code = code;
    }
}

export interface DecodedImage {
    data: Uint8ClampedArray;
    width: number;
    height: number;
}

export interface AvatarCodecs {
    decode(format: AvatarFormat, bytes: Uint8Array): Promise<DecodedImage>;
    resize(image: DecodedImage, width: number, height: number): Promise<DecodedImage>;
    encodeWebp(image: DecodedImage, quality: number): Promise<Uint8Array>;
}

export interface NormalizedAvatar {
    buffer: Uint8Array;
    width: number;
    height: number;
    contentType: "image/webp";
}

const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
/** WebP stores 24-bit sizes little-endian. */
const u24 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));

/** "unknown" covers anything that is not a recognised image container. */
export type SniffedFormat = AvatarFormat | "gif" | "bmp" | "avif" | "heic" | "unknown";

export function sniffImageFormat(b: Uint8Array): SniffedFormat {
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
    if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "png";
    if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "webp";
    if (b.length >= 6 && ascii(b, 0, 3) === "GIF") return "gif";
    if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) return "bmp";
    if (b.length >= 12 && ascii(b, 4, 4) === "ftyp") {
        const brand = ascii(b, 8, 4);
        if (brand === "avif" || brand === "avis") return "avif";
        if (["heic", "heix", "heim", "heis", "mif1", "msf1"].includes(brand)) return "heic";
    }
    return "unknown";
}

interface ImageInfo {
    width: number;
    height: number;
    animated: boolean;
}

/** Dimensions without decoding pixels (Render used sharp().metadata()). */
export function readImageInfo(format: SniffedFormat, b: Uint8Array): ImageInfo | null {
    try {
        if (format === "png") {
            if (b.length < 33 || ascii(b, 12, 4) !== "IHDR") return null;
            let animated = false;
            for (let o = 8; o + 8 <= b.length;) {
                const length = u32(b, o);
                const type = ascii(b, o + 4, 4);
                if (type === "acTL") animated = true;
                if (type === "IDAT" || type === "IEND") break;
                o += 12 + length;
                if (length < 0 || o < 0) break;
            }
            return { width: u32(b, 16), height: u32(b, 20), animated };
        }
        if (format === "jpeg") {
            for (let o = 2; o + 9 < b.length;) {
                if (b[o] !== 0xff) { o++; continue; }
                const marker = b[o + 1];
                if (marker === 0xff) { o++; continue; }
                if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { o += 2; continue; }
                const length = u16(b, o + 2);
                if (length < 2) return null;
                const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
                if (isSof) return { width: u16(b, o + 7), height: u16(b, o + 5), animated: false };
                o += 2 + length;
            }
            return null;
        }
        if (format === "webp") {
            if (b.length < 30) return null;
            const chunk = ascii(b, 12, 4);
            if (chunk === "VP8X") {
                const flags = b[20];
                const animated = (flags & 0x02) !== 0 || ascii(b, 30, 4) === "ANIM";
                return { width: u24(b, 24) + 1, height: u24(b, 27) + 1, animated };
            }
            if (chunk === "VP8 ") {
                return { width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff, animated: false };
            }
            if (chunk === "VP8L") {
                const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
                return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, animated: false };
            }
            return null;
        }
        return null;
    } catch {
        return null;
    }
}

function fail(code: string, message: string, cause?: unknown): never {
    throw new AvatarImageError(code, message, cause === undefined ? undefined : { cause });
}

export async function normalizeAvatarImage(buffer: Uint8Array, declaredMimeType: unknown, codecs: AvatarCodecs): Promise<NormalizedAvatar> {
    if (!(buffer instanceof Uint8Array) || buffer.length === 0) fail("INVALID_IMAGE", "The uploaded image is empty or invalid.");
    if (buffer.length > MAX_AVATAR_UPLOAD_BYTES) fail("IMAGE_TOO_LARGE", "The uploaded image exceeds the size limit.");

    const format = sniffImageFormat(buffer);
    if (format === "unknown") fail("INVALID_IMAGE", "The uploaded file is not a valid image.");
    if (format !== "jpeg" && format !== "png" && format !== "webp") fail("UNSUPPORTED_IMAGE", "Use a JPEG, PNG, or WebP image.");
    const declaredType = typeof declaredMimeType === "string" ? declaredMimeType.toLowerCase().trim() : "";
    if (!FORMAT_CONTENT_TYPES[format].has(declaredType)) fail("INVALID_IMAGE_TYPE", "The image content type does not match the uploaded file.");

    const info = readImageInfo(format, buffer);
    if (!info || info.width < 1 || info.height < 1
        || info.width > MAX_AVATAR_EDGE || info.height > MAX_AVATAR_EDGE
        || info.width * info.height > MAX_AVATAR_INPUT_PIXELS) {
        fail("IMAGE_DIMENSIONS", "The uploaded image dimensions exceed the limit.");
    }
    if (info.animated) fail("ANIMATED_IMAGE", "Animated images are not supported for avatars.");

    let decoded: DecodedImage;
    try {
        decoded = await codecs.decode(format, buffer);
        if (!decoded || !(decoded.data instanceof Uint8ClampedArray) || decoded.width < 1 || decoded.height < 1
            || decoded.data.length < decoded.width * decoded.height * 4) {
            throw new Error("Decoded image is incomplete.");
        }
    } catch (error) {
        fail("INVALID_IMAGE", "The uploaded file is not a valid image.", error);
    }

    try {
        // sharp .resize(512, 512, { fit: "inside", withoutEnlargement: true })
        const scale = Math.min(1, AVATAR_OUTPUT_EDGE / Math.max(decoded.width, decoded.height));
        let image = decoded;
        if (scale < 1) {
            const width = Math.max(1, Math.round(decoded.width * scale));
            const height = Math.max(1, Math.round(decoded.height * scale));
            image = width === decoded.width && height === decoded.height ? decoded : await codecs.resize(decoded, width, height);
        }
        const output = await codecs.encodeWebp(image, AVATAR_OUTPUT_QUALITY);
        if (!output || output.length === 0) throw new Error("Empty normalized image.");
        return { buffer: output, width: image.width, height: image.height, contentType: "image/webp" };
    } catch (error) {
        if (error instanceof AvatarImageError) throw error;
        fail("INVALID_IMAGE", "The uploaded file could not be processed as an image.", error);
    }
}
