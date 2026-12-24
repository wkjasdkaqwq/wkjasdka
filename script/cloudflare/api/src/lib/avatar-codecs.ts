// AvatarCodecs on Squoosh WebAssembly codecs (@jsquash/*), replacing sharp.
// The .wasm binaries are supplied by the caller (src/lib/avatar-codecs-wasm.ts
// in the Worker via Wrangler's `Data` rule; test helpers read them from
// node_modules) so this module stays platform-neutral and bundler-friendly.
import jpegDecode, { init as initJpegDecode } from "@jsquash/jpeg/decode.js";
import pngDecode, { init as initPngDecode } from "@jsquash/png/decode.js";
import { initSync as initPngSync } from "@jsquash/png/codec/pkg/squoosh_png.js";
import { initSync as initResizeSync } from "@jsquash/resize/lib/resize/pkg/squoosh_resize.js";
import webpDecode, { init as initWebpDecode } from "@jsquash/webp/decode.js";
import webpEncGlue from "@jsquash/webp/codec/enc/webp_enc.js";
import resizeImage, { initResize } from "@jsquash/resize/index.js";
import { defaultOptions as webpEncodeDefaults } from "@jsquash/webp/meta.js";
import type { AvatarCodecs, AvatarFormat, DecodedImage } from "./avatar-image.ts";

export interface AvatarWasmSources {
    jpegDecode: WasmSource;
    pngDecode: WasmSource;
    webpDecode: WasmSource;
    webpEncode: WasmSource;
    resize: WasmSource;
}

/** Raw wasm bytes (tests, read from node_modules) or a compiled module (Worker). */
export type WasmSource = Uint8Array | ArrayBuffer | WebAssembly.Module;
const asBytes = (value: Uint8Array | ArrayBuffer): Uint8Array => (value instanceof Uint8Array ? value : new Uint8Array(value));
const toModule = (value: WasmSource): WebAssembly.Module => (value instanceof WebAssembly.Module ? value : new WebAssembly.Module(asBytes(value)));

/** jsquash's emscripten wrappers accept a pre-compiled module. */
function emscriptenInit(glue: (options: Record<string, unknown>) => Promise<unknown>, wasm: WebAssembly.Module, options: Record<string, unknown> = {}) {
    return glue({
        noInitialRun: true,
        instantiateWasm(imports: WebAssembly.Imports, callback: (instance: WebAssembly.Instance) => void) {
            const instance = new WebAssembly.Instance(wasm, imports);
            callback(instance);
            return instance.exports;
        },
        ...options
    });
}

interface WebpEncoderModule {
    encode(data: Uint8ClampedArray, width: number, height: number, options: Record<string, unknown>): Uint8Array | null;
}

/** workerd provides ImageData; Node (tests) does not. */
function ensureImageData(): void {
    const g = globalThis as unknown as { ImageData?: new (data: Uint8ClampedArray, width: number, height: number) => DecodedImage };
    if (typeof g.ImageData === "function") return;
    g.ImageData = class ImageData implements DecodedImage {
        readonly data: Uint8ClampedArray;
        readonly width: number;
        readonly height: number;
        constructor(data: Uint8ClampedArray, width: number, height: number) {
            if (data.length !== width * height * 4) throw new RangeError("ImageData size mismatch");
            this.data = data;
            this.width = width;
            this.height = height;
        }
    };
}

export function createAvatarCodecs(sources: AvatarWasmSources): AvatarCodecs {
    let ready: Promise<WebpEncoderModule> | null = null;
    const init = () => {
        if (ready) return ready;
        ready = (async () => {
            ensureImageData();
            // wasm-bindgen __wbg_init() calls WebAssembly.instantiate(), which
            // workerd forbids at runtime ("Wasm code generation disallowed").
            // initSync() builds the instance from the precompiled module with
            // `new WebAssembly.Instance`; the async init then returns early.
            const pngModule = toModule(sources.pngDecode);
            const resizeModule = toModule(sources.resize);
            initPngSync(pngModule);
            initResizeSync(resizeModule);
            await initPngDecode(pngModule);
            // The .d.ts files predate the "accept a pre-compiled module" change in jsquash 1.5.
            (initJpegDecode as unknown as (m: WebAssembly.Module) => Promise<void>)(toModule(sources.jpegDecode));
            (initWebpDecode as unknown as (m: WebAssembly.Module) => Promise<void>)(toModule(sources.webpDecode));
            await initResize(resizeModule);
            // Bypass @jsquash/webp/encode's SIMD autodetect so the exact module we
            // ship is the one instantiated (the SIMD glue needs the SIMD build).
            return emscriptenInit(webpEncGlue as unknown as (options: Record<string, unknown>) => Promise<unknown>, toModule(sources.webpEncode)) as Promise<WebpEncoderModule>;
        })();
        ready.catch(() => { ready = null; });
        return ready;
    };
    const decode = async (format: AvatarFormat, bytes: Uint8Array): Promise<DecodedImage> => {
        await init();
        // sharp did rotate() (EXIF auto-orient). This mozjpeg build rotates when
        // preserveOrientation is true (verified by pixel test: EXIF 6 → 90° CW).
        // jsquash types ask for ArrayBuffer; the codecs copy BufferSource input anyway.
        const input = bytes as unknown as ArrayBuffer;
        const image = format === "jpeg" ? await jpegDecode(input, { preserveOrientation: true }) : format === "png" ? await pngDecode(input) : await webpDecode(input);
        return { data: image.data, width: image.width, height: image.height };
    };
    return {
        decode,
        async resize(image, width, height) {
            await init();
            const out = await resizeImage({ data: image.data, width: image.width, height: image.height } as unknown as ImageData, {
                width, height, method: "lanczos3", fitMethod: "stretch", premultiply: true, linearRGB: true
            });
            return { data: out.data, width: out.width, height: out.height };
        },
        async encodeWebp(image, quality) {
            const encoder = await init();
            const result = encoder.encode(image.data, image.width, image.height, { ...webpEncodeDefaults, quality, method: 4 });
            if (!result) throw new Error("WebP encoding failed.");
            return result instanceof Uint8Array ? result : new Uint8Array(result as ArrayBuffer);
        }
    };
}
