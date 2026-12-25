#!/usr/bin/env node
// Deploy a Worker bundle built by `wrangler deploy --dry-run --outdir=<dir>` using
// the Cloudflare REST API instead of `wrangler deploy`.
//
// Why: `wrangler deploy` kept returning HTTP 429 / code 10429 on the
// workers/services endpoints during the migration, while the same endpoint
// accepted a plain multipart PUT. The bundle is identical either way.
//
// Usage:
//   CLOUDFLARE_API_TOKEN=... node scripts/deploy-via-rest.mjs \
//     --account <account_id> --script wkjasdka-api-prod --dir /tmp/dist-prod \
//     --message "..." --bindings '<bindings JSON array>' \
//     [--compatibility-date 2026-12-01] [--compatibility-flags nodejs_compat] \
//     [--observability] [--main worker.js] [--service API_WORKER:<script>] [--d1 DB:<uuid>] [--r2 AVATARS:<bucket>] [--var KEY=value]
//
// Secrets already attached to the script are preserved (keep_bindings: secret_text).

import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i === -1 ? fallback : args[i + 1];
};
const flag = (name) => args.includes(`--${name}`);
const all = (name) => args.flatMap((a, i) => (a === `--${name}` ? [args[i + 1]] : []));

const account = opt("account", process.env.CLOUDFLARE_ACCOUNT_ID);
const script = opt("script");
const dir = opt("dir");
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!account || !script || !dir || !token) {
    console.error("missing --account/--script/--dir or CLOUDFLARE_API_TOKEN");
    process.exit(2);
}

const bindings = JSON.parse(opt("bindings", "[]"));
for (const spec of all("d1")) {
    const [name, id] = spec.split(":");
    bindings.push({ type: "d1", name, id });
}
for (const spec of all("r2")) {
    const [name, bucket] = spec.split(":");
    bindings.push({ type: "r2_bucket", name, bucket_name: bucket });
}
for (const spec of all("service")) {
    const [name, service] = spec.split(":");
    bindings.push({ type: "service", name, service, environment: opt("service-env", "production") });
}
for (const spec of all("var")) {
    const [name, ...rest] = spec.split("=");
    bindings.push({ type: "plain_text", name, text: rest.join("=") });
}

const mainModule = opt("main", "index.js");
const metadata = {
    main_module: mainModule,
    compatibility_date: opt("compatibility-date", "2026-12-01"),
    compatibility_flags: opt("compatibility-flags", "nodejs_compat").split(",").filter(Boolean),
    keep_bindings: ["secret_text"],
    bindings,
    observability: flag("observability") ? { enabled: true } : undefined,
    annotations: opt("message") ? { "workers/message": opt("message") } : undefined,
};

const modules = readdirSync(dir).filter((f) => f === mainModule || f.endsWith(".wasm"));
if (!modules.includes(mainModule)) {
    console.error(`no ${mainModule} in ${dir}`);
    process.exit(2);
}

const form = new FormData();
form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }), "metadata.json");
for (const file of modules) {
    const bytes = readFileSync(join(dir, file));
    const type = file.endsWith(".wasm") ? "application/wasm" : "application/javascript+module";
    form.append(file, new Blob([bytes], { type }), basename(file));
}

const url = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${script}`;
const res = await fetch(url, { method: "PUT", headers: { Authorization: `Bearer ${token}` }, body: form });
const body = await res.json();
if (!body.success) {
    console.error("deploy failed", res.status, JSON.stringify(body.errors));
    process.exit(1);
}
console.log(`uploaded ${script} (etag ${body.result?.etag}) with ${modules.length} modules; ${bindings.length} bindings`);
