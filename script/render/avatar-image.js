const sharp = require("sharp");

const MAX_AVATAR_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_AVATAR_INPUT_PIXELS = 25_000_000;
const MAX_AVATAR_EDGE = 10_000;
const AVATAR_OUTPUT_EDGE = 512;
const ACCEPTED_IMAGE_FORMATS = new Set(["jpeg", "png", "webp"]);
const FORMAT_CONTENT_TYPES = {
    jpeg: new Set(["image/jpeg", "image/jpg"]),
    png: new Set(["image/png"]),
    webp: new Set(["image/webp"])
};

class AvatarImageError extends Error {
    constructor(code, message) {
        super(message);
        this.name = "AvatarImageError";
        this.code = code;
    }
}

async function normalizeAvatarImage(buffer, declaredMimeType) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new AvatarImageError("INVALID_IMAGE", "The uploaded image is empty or invalid.");
    }
    if (buffer.length > MAX_AVATAR_UPLOAD_BYTES) {
        throw new AvatarImageError("IMAGE_TOO_LARGE", "The uploaded image exceeds the size limit.");
    }

    let image;
    let metadata;
    try {
        image = sharp(buffer, {
            failOn: "error",
            limitInputPixels: MAX_AVATAR_INPUT_PIXELS,
            animated: false
        });
        metadata = await image.metadata();
    } catch {
        throw new AvatarImageError("INVALID_IMAGE", "The uploaded file is not a valid image.");
    }

    const format = metadata.format;
    if (!ACCEPTED_IMAGE_FORMATS.has(format)) {
        throw new AvatarImageError("UNSUPPORTED_IMAGE", "Use a JPEG, PNG, or WebP image.");
    }
    const declaredType = typeof declaredMimeType === "string" ? declaredMimeType.toLowerCase().trim() : "";
    if (!FORMAT_CONTENT_TYPES[format].has(declaredType)) {
        throw new AvatarImageError("INVALID_IMAGE_TYPE", "The image content type does not match the uploaded file.");
    }
    if (!Number.isInteger(metadata.width) || !Number.isInteger(metadata.height)
        || metadata.width < 1 || metadata.height < 1
        || metadata.width > MAX_AVATAR_EDGE || metadata.height > MAX_AVATAR_EDGE
        || metadata.width * metadata.height > MAX_AVATAR_INPUT_PIXELS) {
        throw new AvatarImageError("IMAGE_DIMENSIONS", "The uploaded image dimensions exceed the limit.");
    }
    if (metadata.pages && metadata.pages > 1) {
        throw new AvatarImageError("ANIMATED_IMAGE", "Animated images are not supported for avatars.");
    }

    try {
        const output = await image
            .rotate()
            .resize(AVATAR_OUTPUT_EDGE, AVATAR_OUTPUT_EDGE, {
                fit: "inside",
                withoutEnlargement: true
            })
            .webp({ quality: 86, effort: 4 })
            .toBuffer({ resolveWithObject: true });
        if (output.data.length === 0) {
            throw new Error("Empty normalized image.");
        }
        return {
            buffer: output.data,
            width: output.info.width,
            height: output.info.height,
            contentType: "image/webp"
        };
    } catch (error) {
        if (error instanceof AvatarImageError) throw error;
        throw new AvatarImageError("INVALID_IMAGE", "The uploaded file could not be processed as an image.");
    }
}

module.exports = {
    MAX_AVATAR_UPLOAD_BYTES,
    MAX_AVATAR_INPUT_PIXELS,
    AVATAR_OUTPUT_EDGE,
    AvatarImageError,
    normalizeAvatarImage
};
