// Helpers for the avatar tests (item 6): the Worker gets its codecs from
// Wrangler `Data` wasm modules; Node tests compile the same .wasm files from
// node_modules, and multipart bodies are built by hand to exercise the exact
// wire format a browser produces.
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createAvatarCodecs } from "../src/lib/avatar-codecs.ts";
import type { AvatarCodecs } from "../src/lib/avatar-image.ts";

let codecs: AvatarCodecs | null = null;

/** One shared codec set per test process (jsquash initializes module singletons). */
export function nodeAvatarCodecs(): AvatarCodecs {
    if (codecs) return codecs;
    const wasm = (path: string) => new Uint8Array(readFileSync(new URL(`../node_modules/${path}`, import.meta.url)));
    codecs = createAvatarCodecs({
        jpegDecode: wasm("@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm"),
        pngDecode: wasm("@jsquash/png/codec/pkg/squoosh_png_bg.wasm"),
        webpDecode: wasm("@jsquash/webp/codec/dec/webp_dec.wasm"),
        webpEncode: wasm("@jsquash/webp/codec/enc/webp_enc.wasm"),
        resize: wasm("@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm")
    });
    return codecs;
}

export interface MultipartPart {
    name?: string;
    filename?: string;
    contentType?: string;
    data: Uint8Array | string;
    /** Overrides/extends the generated part headers. */
    headers?: Record<string, string>;
}

export function multipartBody(parts: MultipartPart[]): { body: Uint8Array; contentType: string } {
    const boundary = `----wkjasdka${randomBytes(8).toString("hex")}`;
    const encoder = new TextEncoder();
    const chunks: Uint8Array[] = [];
    for (const part of parts) {
        const headers: string[] = [];
        if (part.headers) for (const [k, v] of Object.entries(part.headers)) headers.push(`${k}: ${v}`);
        if (part.name !== undefined || part.filename !== undefined) {
            let disposition = "Content-Disposition: form-data";
            if (part.name !== undefined) disposition += `; name="${part.name}"`;
            if (part.filename !== undefined) disposition += `; filename="${part.filename}"`;
            headers.unshift(disposition);
        }
        if (part.contentType) headers.push(`Content-Type: ${part.contentType}`);
        chunks.push(encoder.encode(`--${boundary}\r\n${headers.join("\r\n")}\r\n\r\n`));
        chunks.push(typeof part.data === "string" ? encoder.encode(part.data) : part.data);
        chunks.push(encoder.encode("\r\n"));
    }
    chunks.push(encoder.encode(`--${boundary}--\r\n`));
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const body = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
    return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

/** In-memory request for the parser unit tests. */
export function fakeMultipartRequest(contentType: string, body: Uint8Array): { headers: Record<string, string>; [Symbol.asyncIterator]: () => AsyncIterator<Uint8Array> } {
    return {
        headers: { "content-type": contentType, "content-length": String(body.length) },
        async *[Symbol.asyncIterator]() {
            // Chunked in odd sizes so the reader sees split boundaries.
            for (let i = 0; i < body.length; i += 777) yield body.subarray(i, Math.min(body.length, i + 777));
        }
    };
}
