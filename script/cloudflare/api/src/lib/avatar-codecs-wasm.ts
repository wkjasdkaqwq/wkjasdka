// The Squoosh codecs used for avatar processing (migration item 6). The
// `?module` imports are compiled by Wrangler at build time into
// WebAssembly.Module values (workerd rejects runtime compilation of wasm
// bytes). Only src/index.ts imports this file so the unit tests can build
// codecs from node_modules instead.
import jpegDecode from "@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm?module";
// `?module` makes Wrangler import the precompiled WebAssembly.Module (runtime
// compilation of wasm bytes is forbidden in workerd).
import pngDecode from "@jsquash/png/codec/pkg/squoosh_png_bg.wasm?module";
import webpDecode from "@jsquash/webp/codec/dec/webp_dec.wasm?module";
import webpEncode from "@jsquash/webp/codec/enc/webp_enc.wasm?module";
import resize from "@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm?module";
import { createAvatarCodecs } from "./avatar-codecs.ts";
import type { AvatarCodecs } from "./avatar-image.ts";

// jsquash's PNG/resize bindings are wasm-bindgen modules that accept a
// pre-compiled module as init input; jpeg/webp accept it through init(module).
export function createWorkerAvatarCodecs(): AvatarCodecs {
    return createAvatarCodecs({
        jpegDecode: jpegDecode as unknown as WebAssembly.Module,
        pngDecode: pngDecode as unknown as WebAssembly.Module,
        webpDecode: webpDecode as unknown as WebAssembly.Module,
        webpEncode: webpEncode as unknown as WebAssembly.Module,
        resize: resize as unknown as WebAssembly.Module
    });
}
