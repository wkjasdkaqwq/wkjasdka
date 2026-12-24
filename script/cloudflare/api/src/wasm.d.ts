// Wrangler `?module` wasm imports resolve to a pre-compiled module.
declare module "*.wasm?module" {
    const module: WebAssembly.Module;
    export default module;
}
