// Bounded multipart/form-data parser for POST /api/account/avatar, replacing the
// multer setup in script/render/server.js (memoryStorage; limits fileSize 5 MiB,
// files 1, fields 0, parts 1, fieldNameSize 64; fileFilter accepts image/jpeg,
// image/jpg, image/png, image/webp). Multer error codes map to:
//   LIMIT_FILE_SIZE                     → 413 "The avatar must be 5 MB or smaller."
//   AVATAR_UNSUPPORTED_MIME (fileFilter) → 415 "Use a JPEG, PNG, or WebP image."
//   anything else                       → 400 "The avatar upload request is invalid."
// A non-multipart request → 415 "Upload the avatar as multipart form data."
// (the route answers 400 "Choose one avatar image to upload." when no file came).

export const AVATAR_UPLOAD_LIMIT_BYTES = 5 * 1024 * 1024;
export const AVATAR_FIELD_NAME_LIMIT = 64;
export const AVATAR_ALLOWED_MIME_TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
/** Multipart framing (boundary + per-part headers) on top of the 5 MiB file. */
const FRAMING_ALLOWANCE = 16 * 1024;
const READ_LIMIT_BYTES = AVATAR_UPLOAD_LIMIT_BYTES + FRAMING_ALLOWANCE;

export interface AvatarUploadFile {
    buffer: Uint8Array;
    mimeType: string;
    fileName: string;
}

export type AvatarMultipartResult =
    | { ok: true; file: AvatarUploadFile | null }
    | { ok: false; status: 400 | 413 | 415; message: string };

export const AVATAR_MULTIPART_MESSAGES = {
    notMultipart: "Upload the avatar as multipart form data.",
    tooLarge: "The avatar must be 5 MB or smaller.",
    unsupported: "Use a JPEG, PNG, or WebP image.",
    invalid: "The avatar upload request is invalid."
} as const;

export interface MultipartRequestLike {
    headers: Record<string, string | string[] | undefined>;
    [Symbol.asyncIterator]?: () => AsyncIterator<unknown>;
}

const invalid = (): AvatarMultipartResult => ({ ok: false, status: 400, message: AVATAR_MULTIPART_MESSAGES.invalid });

function headerValue(headers: MultipartRequestLike["headers"], name: string): string {
    const value = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

/** "multipart/form-data; boundary=..." (Express req.is semantics are not needed). */
export function parseMultipartBoundary(contentType: string): string | null {
    const match = /^\s*multipart\/form-data\s*(?:;(.*))?$/i.exec(contentType);
    if (!match) return null;
    const params = match[1] ?? "";
    const boundary = /(?:^|;)\s*boundary=(?:"([^"]{1,70})"|([^;\s]{1,70}))/i.exec(params);
    return boundary ? boundary[1] ?? boundary[2] ?? null : null;
}

function parsePartHeaders(text: string): Map<string, string> | null {
    const headers = new Map<string, string>();
    for (const line of text.split("\r\n")) {
        if (!line) continue;
        const colon = line.indexOf(":");
        if (colon <= 0) return null;
        headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
    }
    return headers;
}

function dispositionParam(value: string, name: string): string | null {
    const extended = new RegExp(`(?:^|;)\\s*${name}\\*=UTF-8''([^;]+)`, "i").exec(value);
    if (extended) {
        try { return decodeURIComponent(extended[1]); } catch { return null; }
    }
    const quoted = new RegExp(`(?:^|;)\\s*${name}="((?:[^"\\\\]|\\\\.)*)"`, "i").exec(value);
    if (quoted) return quoted[1].replace(/\\(.)/g, "$1");
    const bare = new RegExp(`(?:^|;)\\s*${name}=([^;\\s]+)`, "i").exec(value);
    return bare ? bare[1] : null;
}

function concat(chunks: Uint8Array[]): Uint8Array {
    if (chunks.length === 1) return chunks[0];
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
    return out;
}

/** Reads at most READ_LIMIT_BYTES + 1 bytes; `overflow` means the body is bigger. */
async function readBounded(req: MultipartRequestLike): Promise<{ body: Uint8Array; overflow: boolean }> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (typeof req[Symbol.asyncIterator] === "function") {
        for await (const chunk of req as AsyncIterable<unknown>) {
            const bytes = chunk instanceof Uint8Array ? chunk : typeof chunk === "string" ? new TextEncoder().encode(chunk) : null;
            if (!bytes) continue;
            const room = READ_LIMIT_BYTES + 1 - total;
            if (room <= 0) return { body: concat(chunks), overflow: true };
            chunks.push(bytes.length > room ? bytes.subarray(0, room) : bytes);
            total += Math.min(bytes.length, room);
            if (bytes.length > room) return { body: concat(chunks), overflow: true };
        }
    }
    return { body: concat(chunks), overflow: false };
}

/** Parses the first (and only allowed) file part named "avatar". */
export async function parseAvatarMultipart(req: MultipartRequestLike): Promise<AvatarMultipartResult> {
    const contentType = headerValue(req.headers, "content-type");
    const boundary = parseMultipartBoundary(contentType);
    if (!boundary) {
        if (/^\s*multipart\/form-data/i.test(contentType)) return invalid();
        return { ok: false, status: 415, message: AVATAR_MULTIPART_MESSAGES.notMultipart };
    }
    const declaredLength = Number(headerValue(req.headers, "content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > READ_LIMIT_BYTES) {
        return { ok: false, status: 413, message: AVATAR_MULTIPART_MESSAGES.tooLarge };
    }
    const { body, overflow } = await readBounded(req);
    if (overflow) return { ok: false, status: 413, message: AVATAR_MULTIPART_MESSAGES.tooLarge };

    const dashBoundary = new TextEncoder().encode(`--${boundary}`);
    const find = (needle: Uint8Array, from: number, end = body.length): number => {
        outer: for (let i = from; i + needle.length <= end; i++) {
            if (body[i] !== needle[0]) continue;
            for (let j = 1; j < needle.length; j++) if (body[i + j] !== needle[j]) continue outer;
            return i;
        }
        return -1;
    };
    const decoder = new TextDecoder();

    let position = find(dashBoundary, 0);
    if (position < 0) return invalid();
    let file: AvatarUploadFile | null = null;
    let parts = 0;
    for (;;) {
        position += dashBoundary.length;
        if (body[position] === 45 && body[position + 1] === 45) break; // "--" closing delimiter
        if (body[position] !== 13 || body[position + 1] !== 10) return invalid();
        position += 2;
        parts += 1;
        if (parts > 1) return invalid(); // LIMIT_PART_COUNT (parts: 1)

        const headerEnd = find(new Uint8Array([13, 10, 13, 10]), position);
        if (headerEnd < 0) return invalid();
        const headers = parsePartHeaders(decoder.decode(body.subarray(position, headerEnd)));
        if (!headers) return invalid();
        const disposition = headers.get("content-disposition");
        if (!disposition || !/^form-data\s*;/i.test(disposition)) return invalid();
        const name = dispositionParam(disposition, "name");
        if (name === null) return invalid();
        if (name.length > AVATAR_FIELD_NAME_LIMIT) return invalid(); // LIMIT_FIELD_NAME
        const fileName = dispositionParam(disposition, "filename");
        const dataStart = headerEnd + 4;
        const nextDelimiter = find(dashBoundary, dataStart);
        if (nextDelimiter < 0) return invalid();
        if (body[nextDelimiter - 2] !== 13 || body[nextDelimiter - 1] !== 10) return invalid();
        const dataEnd = nextDelimiter - 2;
        position = nextDelimiter;

        if (fileName === null) return invalid(); // LIMIT_FIELD_COUNT (fields: 0)
        if (name !== "avatar") return invalid(); // LIMIT_UNEXPECTED_FILE (single("avatar"))
        const mimeType = (headers.get("content-type") ?? "").toLowerCase().trim();
        if (!AVATAR_ALLOWED_MIME_TYPES.has(mimeType)) {
            return { ok: false, status: 415, message: AVATAR_MULTIPART_MESSAGES.unsupported };
        }
        const length = dataEnd - dataStart;
        if (length > AVATAR_UPLOAD_LIMIT_BYTES) return { ok: false, status: 413, message: AVATAR_MULTIPART_MESSAGES.tooLarge };
        file = { buffer: body.subarray(dataStart, dataEnd), mimeType, fileName };
    }
    return { ok: true, file };
}
