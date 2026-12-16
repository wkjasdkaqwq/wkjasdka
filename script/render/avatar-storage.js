const crypto = require("crypto");
const {
    DeleteObjectCommand,
    GetObjectCommand,
    PutObjectCommand,
    S3Client
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");

const AVATAR_URL_TTL_SECONDS = 15 * 60;
const AVATAR_KEY_PATTERN = /^avatars\/(0|[1-9]\d*)\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.webp$/i;
let cachedClient;
let cachedConfigFingerprint;

class AvatarStorageConfigurationError extends Error {
    constructor() {
        super("R2 avatar storage is not configured.");
        this.name = "AvatarStorageConfigurationError";
        this.code = "R2_NOT_CONFIGURED";
    }
}

function getR2Configuration() {
    const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
    const bucket = (process.env.R2_BUCKET_NAME || "").trim();
    const accessKeyId = (process.env.R2_ACCESS_KEY_ID || "").trim();
    const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || "").trim();

    if (!/^[a-f0-9]{32}$/i.test(accountId)
        || !/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/.test(bucket)
        || !accessKeyId || !secretAccessKey) {
        throw new AvatarStorageConfigurationError();
    }
    return { accountId, bucket, accessKeyId, secretAccessKey };
}

function getR2Client() {
    const configuration = getR2Configuration();
    const fingerprint = [
        configuration.accountId,
        configuration.bucket,
        configuration.accessKeyId,
        configuration.secretAccessKey
    ].join("\u0000");
    if (!cachedClient || fingerprint !== cachedConfigFingerprint) {
        cachedClient?.destroy();
        cachedClient = new S3Client({
            region: "auto",
            endpoint: `https://${configuration.accountId}.r2.cloudflarestorage.com`,
            credentials: {
                accessKeyId: configuration.accessKeyId,
                secretAccessKey: configuration.secretAccessKey
            },
            maxAttempts: 2,
            requestChecksumCalculation: "WHEN_REQUIRED"
        });
        cachedConfigFingerprint = fingerprint;
    }
    return { client: cachedClient, bucket: configuration.bucket };
}

function createAvatarObjectKey(uid) {
    const normalizedUid = String(uid);
    if (!/^(0|[1-9]\d*)$/.test(normalizedUid)) {
        throw new TypeError("Invalid account UID.");
    }
    return `avatars/${normalizedUid}/${crypto.randomUUID()}.webp`;
}

function isAvatarObjectKeyForUser(key, uid) {
    if (typeof key !== "string") return false;
    const match = key.match(AVATAR_KEY_PATTERN);
    return Boolean(match && match[1] === String(uid));
}

async function putAvatarObject(key, body) {
    if (!AVATAR_KEY_PATTERN.test(key)) throw new TypeError("Invalid avatar object key.");
    const { client, bucket } = getR2Client();
    await client.send(new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: "image/webp",
        CacheControl: "private, max-age=300",
        Metadata: { purpose: "account-avatar" }
    }));
}

async function getAvatarReadUrl(key, uid) {
    if (!isAvatarObjectKeyForUser(key, uid)) throw new TypeError("Invalid avatar object key.");
    const { client, bucket } = getR2Client();
    return getSignedUrl(client, new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ResponseCacheControl: "private, max-age=300",
        ResponseContentType: "image/webp"
    }), { expiresIn: AVATAR_URL_TTL_SECONDS });
}

async function deleteAvatarObject(key, uid) {
    if (!isAvatarObjectKeyForUser(key, uid)) return false;
    const { client, bucket } = getR2Client();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    return true;
}

module.exports = {
    AVATAR_URL_TTL_SECONDS,
    AvatarStorageConfigurationError,
    createAvatarObjectKey,
    deleteAvatarObject,
    getAvatarReadUrl,
    getR2Client,
    isAvatarObjectKeyForUser,
    putAvatarObject
};
