// Cloudflare Worker entry. The Express app runs on a node:http server via the
// nodejs_compat flag; httpServerHandler routes Worker requests to the server
// listening on port 8080. Bindings (env) are only available per request, so
// the app is built lazily from the first request's env in this isolate.
import { createServer, type ServerResponse } from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { httpServerHandler } from "cloudflare:node";
import { createApp, type AppWithDeps } from "./app.ts";
import type { AppEnv } from "./types.ts";
import { createWorkerAvatarCodecs } from "./lib/avatar-codecs-wasm.ts";
import { createR2AvatarStorage } from "./lib/avatar-storage.ts";
import { PRESERVED_USER_AGENT_HEADER } from "./lib/account-security.ts";

const PORT = 8080;
let app: AppWithDeps | null = null;
let boundDb: D1Database | null = null;
let boundAvatars: R2Bucket | null = null;
let avatarCodecs: ReturnType<typeof createWorkerAvatarCodecs> | null = null;
let currentEnv: AppEnv | null = null;
// item 7: friend-push delivery runs after the response; Workers cancel that
// work unless it is registered with ctx.waitUntil. Each request carries its
// ExecutionContext in an AsyncLocalStorage (falling back to the latest one
// when the compat server does not propagate the context).
const requestContext = new AsyncLocalStorage<ExecutionContext>();
let latestContext: ExecutionContext | null = null;
function currentWaitUntil(promise: Promise<unknown>): void {
    const ctx = requestContext.getStore() ?? latestContext;
    if (!ctx) return;
    ctx.waitUntil(promise);
}

const server = createServer((req, res: ServerResponse) => {
    const env = currentEnv;
    if (!env?.DB) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: false, message: "Database binding DB is missing." }));
        return;
    }
    if (!app || boundDb !== env.DB || boundAvatars !== (env.AVATARS ?? null)) {
        boundDb = env.DB;
        boundAvatars = env.AVATARS ?? null;
        avatarCodecs = avatarCodecs ?? createWorkerAvatarCodecs();
        app = createApp({
            db: env.DB,
            env,
            avatars: env.AVATARS ? createR2AvatarStorage(env.AVATARS) : undefined,
            avatarCodecs,
            avatarBaseUrl: env.PUBLIC_BASE_URL,
            waitUntil: currentWaitUntil
        });
    }
    app(req, res);
});
server.listen(PORT);

const nodeHandler = httpServerHandler({ port: PORT });

// cloudflare:node's httpServerHandler parses header values as comma-separated
// lists and keeps only the first element, so a browser User-Agent such as
// "... (KHTML, like Gecko) CriOS/159 ..." reaches Express truncated at the
// comma (observed in production: device list showed "Unknown"). Copy the real
// header into an internal header (percent-encoded, so it contains no commas)
// that clients cannot spoof because it is always overwritten here.
function preserveUserAgent(request: Request): Request {
    const headers = new Headers(request.headers);
    headers.delete(PRESERVED_USER_AGENT_HEADER);
    const userAgent = request.headers.get("user-agent");
    if (userAgent) headers.set(PRESERVED_USER_AGENT_HEADER, encodeURIComponent(userAgent));
    return new Request(request, { headers });
}

export default {
    fetch(request: Request, env: AppEnv, ctx: ExecutionContext) {
        currentEnv = env;
        latestContext = ctx;
        // The binding types httpServerHandler as a general ExportedHandler;
        // with a port it always provides fetch.
        return requestContext.run(ctx, () => nodeHandler.fetch!(preserveUserAgent(request) as Parameters<NonNullable<ExportedHandler["fetch"]>>[0], env, ctx));
    }
};
