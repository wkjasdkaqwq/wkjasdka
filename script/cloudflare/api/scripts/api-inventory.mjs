#!/usr/bin/env node
// Item 9 launch checklist: list every HTTP route the Render backend serves and
// show where the Worker serves it. Exits 1 when a Render route has no Worker
// counterpart, so the inventory can gate a deployment.
//
//   node scripts/api-inventory.mjs            # human table
//   node scripts/api-inventory.mjs --json     # machine-readable
//   node scripts/api-inventory.mjs --write    # also refresh docs/API_INVENTORY.md
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const apiRoot = join(here, "..");
const scriptRoot = join(apiRoot, "..", "..");

const RENDER_SOURCES = ["render/server.js", "render/language-sync.js"];
const WORKER_SOURCES = readdirSync(join(apiRoot, "src", "routes"))
    .filter(name => name.endsWith(".ts"))
    .map(name => join("src", "routes", name));

const ROUTE_CALL = /\bapp\.(get|post|put|patch|delete|all|use)\(\s*(["'`])([^"'`]+)\2/g;
const ROUTE_CONSTANT = /(?:export\s+)?const\s+(\w+)\s*=\s*(["'`])([^"'`]+)\2/g;
const ROUTE_CONSTANT_CALL = /\bapp\.(get|post|put|patch|delete|all|use)\(\s*(\w+)\s*,/g;
const PATH_LOOP = /for \(const (\w+) of (\[[^\]]+\]|\w+)\)/g;
const QUOTED = /"([^"]+)"/g;

function lineOf(text, index) {
    let line = 1;
    for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
    return line;
}

/** Routes registered through a `for (const path of [...])` loop. */
function loopPaths(text) {
    const out = new Set();
    for (const loop of text.matchAll(PATH_LOOP)) {
        const [, variable, iterable] = loop;
        if (!new RegExp(`\\bapp\\.\\w+\\(${variable}[,)]`).test(text)) continue;
        let body = iterable;
        if (!body.startsWith("[")) {
            const array = text.match(new RegExp(`const ${iterable} = \\[([^\\]]+)\\]`));
            if (!array) continue;
            body = array[1];
        }
        for (const quoted of body.matchAll(QUOTED)) out.add(quoted[1]);
    }
    return out;
}

function collect(files, root) {
    const routes = new Map();
    for (const file of files) {
        const text = readFileSync(join(root, file), "utf8");
        const loops = loopPaths(text);
        const constants = new Map([...text.matchAll(ROUTE_CONSTANT)].map(([, name, , path]) => [name, path]));
        for (const match of text.matchAll(ROUTE_CALL)) {
            const [, method, , path] = match;
            if (!path.startsWith("/")) continue;
            if (path === "*" || path.startsWith("/uploads")) continue; // static, not API
            const key = `${method.toUpperCase()} ${path}`;
            if (!routes.has(key)) routes.set(key, { method: method.toUpperCase(), path, file, line: lineOf(text, match.index) });
        }
        for (const match of text.matchAll(ROUTE_CONSTANT_CALL)) {
            const [, method, name] = match;
            const path = constants.get(name);
            if (!path?.startsWith("/") || path === "*" || path.startsWith("/uploads")) continue;
            const key = `${method.toUpperCase()} ${path}`;
            if (!routes.has(key)) routes.set(key, { method: method.toUpperCase(), path, file, line: lineOf(text, match.index) });
        }
        for (const path of loops) {
            const key = `GET ${path}`;
            if (!routes.has(key)) routes.set(key, { method: "GET", path, file, line: lineOf(text, text.indexOf(path)) });
        }
    }
    return routes;
}

const render = collect(RENDER_SOURCES, scriptRoot);
const worker = collect(WORKER_SOURCES, apiRoot);
const isApi = path => path.startsWith("/api") || ["/", "/health", "/db-check"].includes(path);

const rows = [];
for (const [key, route] of render) {
    if (!isApi(route.path)) continue;
    const counterpart = worker.get(key);
    rows.push({
        method: route.method,
        path: route.path,
        render: `${route.file}:${route.line}`,
        worker: counterpart ? `${counterpart.file}:${counterpart.line}` : null,
        status: counterpart ? "migrated" : "MISSING"
    });
}
const renderPaths = new Set([...render].filter(([, r]) => isApi(r.path)).map(([k]) => k));
for (const [key, route] of worker) {
    if (!isApi(route.path) || renderPaths.has(key)) continue;
    rows.push({ method: route.method, path: route.path, render: null, worker: `${route.file}:${route.line}`, status: "worker-only" });
}
rows.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));

const counts = { migrated: 0, missing: 0, "worker-only": 0 };
for (const row of rows) counts[row.status === "MISSING" ? "missing" : row.status]++;

if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ counts, routes: rows }, null, 2));
} else {
    const width = Math.max(...rows.map(r => r.method.length));
    for (const row of rows) {
        const marker = row.status === "migrated" ? "ok  " : row.status === "MISSING" ? "MISS" : "new ";
        console.log(`${marker} ${row.method.padEnd(width)} ${row.path.padEnd(62)} ${row.worker ?? row.render}`);
    }
    console.log(`\n${counts.migrated} migrated, ${counts.missing} missing, ${counts["worker-only"]} worker-only`);
}

if (process.argv.includes("--write")) {
    const lines = [
        "# API inventory: Render → Cloudflare Worker",
        "",
        "Generated by `node scripts/api-inventory.mjs --write`. A Render route listed as",
        "missing has no Worker counterpart and blocks the cutover.",
        "",
        `| Status | Method | Path | Render | Worker |`,
        `| --- | --- | --- | --- | --- |`,
        ...rows.map(r => `| ${r.status} | ${r.method} | \`${r.path}\` | ${r.render ?? "—"} | ${r.worker ?? "—"} |`),
        "",
        `Totals: ${counts.migrated} migrated, ${counts.missing} missing, ${counts["worker-only"]} worker-only (${rows.length} routes).`,
        ""
    ];
    mkdirSync(join(apiRoot, "docs"), { recursive: true });
    const out = join(apiRoot, "docs", "API_INVENTORY.md");
    writeFileSync(out, lines.join("\n"));
    console.log(`wrote ${relative(scriptRoot, out)}`);
}

process.exitCode = counts.missing > 0 ? 1 : 0;
