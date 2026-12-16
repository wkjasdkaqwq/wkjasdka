const test = require("node:test");
const assert = require("node:assert/strict");
const sharp = require("sharp");
const {
    MAX_AVATAR_UPLOAD_BYTES,
    AvatarImageError,
    normalizeAvatarImage
} = require("./avatar-image");
const {
    createAvatarObjectKey,
    getAvatarReadUrl,
    isAvatarObjectKeyForUser
} = require("./avatar-storage");

test("normalizes a valid PNG to a bounded WebP while preserving its aspect ratio", async () => {
    const source = await sharp({
        create: {
            width: 900,
            height: 450,
            channels: 4,
            background: { r: 240, g: 130, b: 40, alpha: 1 }
        }
    }).png().toBuffer();

    const normalized = await normalizeAvatarImage(source, "image/png");
    const metadata = await sharp(normalized.buffer).metadata();
    assert.equal(normalized.contentType, "image/webp");
    assert.equal(metadata.format, "webp");
    assert.equal(normalized.width, 512);
    assert.equal(normalized.height, 256);
    assert.equal(normalized.buffer.length > 0, true);
});

test("rejects a declared MIME type that does not match decoded image bytes", async () => {
    const source = await sharp({
        create: {
            width: 20,
            height: 20,
            channels: 3,
            background: "white"
        }
    }).png().toBuffer();

    await assert.rejects(
        normalizeAvatarImage(source, "image/jpeg"),
        error => error instanceof AvatarImageError && error.code === "INVALID_IMAGE_TYPE"
    );
});

test("rejects SVG even when submitted as an image", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
    await assert.rejects(
        normalizeAvatarImage(svg, "image/svg+xml"),
        error => error instanceof AvatarImageError && ["UNSUPPORTED_IMAGE", "INVALID_IMAGE"].includes(error.code)
    );
});

test("rejects oversized upload buffers before attempting image decoding", async () => {
    await assert.rejects(
        normalizeAvatarImage(Buffer.alloc(MAX_AVATAR_UPLOAD_BYTES + 1), "image/png"),
        error => error instanceof AvatarImageError && error.code === "IMAGE_TOO_LARGE"
    );
});

test("rejects corrupt image bytes", async () => {
    await assert.rejects(
        normalizeAvatarImage(Buffer.from("not an image"), "image/png"),
        error => error instanceof AvatarImageError && error.code === "INVALID_IMAGE"
    );
});

test("generated object keys are server-shaped and bound to the account UID", () => {
    const key = createAvatarObjectKey("2048");
    assert.match(key, /^avatars\/2048\/[0-9a-f-]{36}\.webp$/i);
    assert.equal(isAvatarObjectKeyForUser(key, "2048"), true);
    assert.equal(isAvatarObjectKeyForUser(key, "2049"), false);
    assert.equal(isAvatarObjectKeyForUser("avatars/2048/../../other.webp", "2048"), false);
});

test("creates a short-lived private R2 read URL without exposing the secret key", async () => {
    const names = ["R2_ACCOUNT_ID", "R2_BUCKET_NAME", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"];
    const original = Object.fromEntries(names.map(name => [name, process.env[name]]));
    process.env.R2_ACCOUNT_ID = "a".repeat(32);
    process.env.R2_BUCKET_NAME = "specialgo-avatars-test";
    process.env.R2_ACCESS_KEY_ID = "test-access-key-id";
    process.env.R2_SECRET_ACCESS_KEY = "never-return-this-secret";

    try {
        const key = createAvatarObjectKey("2048");
        const url = await getAvatarReadUrl(key, "2048");
        const parsed = new URL(url);
        assert.match(parsed.hostname, /r2\.cloudflarestorage\.com$/);
        assert.equal(parsed.searchParams.get("X-Amz-Expires"), "900");
        assert.ok(parsed.searchParams.get("X-Amz-Signature"));
        assert.equal(url.includes(process.env.R2_SECRET_ACCESS_KEY), false);
    } finally {
        for (const name of names) {
            if (original[name] === undefined) delete process.env[name];
            else process.env[name] = original[name];
        }
    }
});
