#!/usr/bin/env node
// Unicode 15.1 conformance check for the identity implementation.
//
//   1. downloads (or reuses) the four pinned UCD 15.1.0 files into a cache
//      directory and verifies their SHA-256;
//   2. runs the NormalizationTest vectors (all 5 columns, NFKC) and the
//      CaseFolding C+F table against src/identity in the current Node runtime
//      (the same code `npm test` runs with IDENTITY_UCD_DIR=<cache>);
//   3. bundles src/identity into a throw-away Worker and repeats both checks in
//      the real Workers runtime (workerd), so ICU differences in production are
//      caught before deploy.
//
// Usage: node scripts/unicode-conformance.mjs [cacheDir] [--node-only]
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, symlinkSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SHA256 = {
    "NormalizationTest.txt": "871238e37e3be0696ec2bd0891119a041b052da1a84485eda05a5438724b223e",
    "CaseFolding.txt": "4e55acfdc32825a22e87670e9056a3bf94ad7c5400065778e9e10f8314372bcf",
    "UnicodeData.txt": "2fc713e6a31a87c4850a37fe2caffa4218180fadb5de86b43a143ddb4581fb86",
    "DerivedAge.txt": "04e16379344bdb9973cdb6f6bf0a5dd66f7cd41b014cd9f79d848768ae757256"
};
const BASE = "https://www.unicode.org/Public/15.1.0/ucd/";
const root = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const nodeOnly = args.includes("--node-only");
const cacheDir = args.find(a => !a.startsWith("--")) ?? join(tmpdir(), "ucd-15.1.0");

function parseNormalization(text) {
    const rows = [];
    for (const line of text.split("\n")) {
        const value = line.split("#")[0].trim();
        if (!value || value.startsWith("@")) continue;
        rows.push(value.split(";").slice(0, 5).map(f => f.trim().split(/\s+/).map(x => parseInt(x, 16))));
    }
    return rows;
}

function parseFolds(text) {
    const folds = {};
    for (const line of text.split("\n")) {
        const value = line.split("#")[0].trim();
        if (!value) continue;
        const [cp, status, mapping] = value.split(";").map(x => x.trim());
        if (status === "C" || status === "F") folds[cp] = mapping;
    }
    return folds;
}

async function load() {
    mkdirSync(cacheDir, { recursive: true });
    for (const [name, hash] of Object.entries(SHA256)) {
        const file = join(cacheDir, name);
        let bytes = existsSync(file) ? readFileSync(file) : null;
        if (!bytes || createHash("sha256").update(bytes).digest("hex") !== hash) {
            const response = await fetch(BASE + name);
            if (!response.ok) throw new Error(`download ${name}: HTTP ${response.status}`);
            bytes = Buffer.from(await response.arrayBuffer());
            if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new Error(`${name}: SHA-256 mismatch`);
            writeFileSync(file, bytes);
            console.log(`downloaded ${name}`);
        }
    }
    return {
        rows: parseNormalization(readFileSync(join(cacheDir, "NormalizationTest.txt"), "utf8")),
        folds: parseFolds(readFileSync(join(cacheDir, "CaseFolding.txt"), "utf8"))
    };
}

const sequence = cp => String.fromCodePoint(...cp);

async function checkHere({ rows, folds }, label) {
    const { fullFold } = await import(join(root, "src/identity/identity-unicode-data.ts"));
    const { identityName } = await import(join(root, "src/identity/identity-keys.ts"));
    let bad = 0;
    for (const [a, b, c, d] of rows) {
        for (const column of [a, b, c, d]) if (sequence(column).normalize("NFKC") !== sequence(d)) bad++;
    }
    let foldBad = 0;
    const keys = Object.keys(folds);
    if (keys.length !== fullFold.size) foldBad++;
    for (const key of keys) {
        const expected = sequence(folds[key].split(/\s+/).map(x => parseInt(x, 16)));
        if (fullFold.get(parseInt(key, 16)) !== expected) foldBad++;
    }
    const straße = identityName("Straße")?.key;
    console.log(`${label}: ${rows.length} rows / ${rows.length * 4} NFKC comparisons, ${bad} mismatches; case folding ${keys.length} entries (table ${fullFold.size}), ${foldBad} mismatches; Straße → ${straße}`);
    if (bad || foldBad || straße !== "strasse") process.exitCode = 1;
}

async function checkWorkerd({ rows, folds }) {
    const dir = join(tmpdir(), `identity-workerd-${process.pid}`);
    mkdirSync(dir, { recursive: true });
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
    writeFileSync(join(dir, "corpus.js"), `export const rows=${JSON.stringify(rows)};\nexport const folds=${JSON.stringify(folds)};\n`);
    writeFileSync(join(dir, "wrangler.toml"), `name = "identity-conformance"\nmain = "probe.ts"\ncompatibility_date = "2024-11-01"\ncompatibility_flags = ["nodejs_compat"]\n`);
    writeFileSync(join(dir, "probe.ts"), `
import { rows, folds } from "./corpus.js";
import { identityName } from ${JSON.stringify(join(root, "src/identity/identity-keys.ts"))};
import { fullFold } from ${JSON.stringify(join(root, "src/identity/identity-unicode-data.ts"))};
const seq = (cp: number[]) => String.fromCodePoint(...cp);
export default { async fetch() {
    let bad = 0;
    for (const [a, b, c, d] of rows) for (const column of [a, b, c, d]) if (seq(column).normalize("NFKC") !== seq(d)) bad++;
    let foldBad = 0; const keys = Object.keys(folds);
    if (keys.length !== fullFold.size) foldBad++;
    for (const key of keys) { const e = seq(folds[key].split(/\\s+/).map((x: string) => parseInt(x, 16))); if (fullFold.get(parseInt(key, 16)) !== e) foldBad++; }
    return Response.json({ runtime: navigator.userAgent, rows: rows.length, comparisons: rows.length * 4, bad, foldEntries: keys.length, foldBad, strasse: identityName("Straße")?.key });
} };
`);
    const port = 8000 + (process.pid % 1000);
    const child = spawn(join(root, "node_modules/.bin/wrangler"), ["dev", "--port", String(port), "--ip", "127.0.0.1"], { cwd: dir, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
    try {
        let body = null;
        for (let i = 0; i < 60 && !body; i++) {
            await new Promise(r => setTimeout(r, 1000));
            body = await fetch(`http://127.0.0.1:${port}/`).then(r => r.ok ? r.json() : null, () => null);
        }
        if (!body) throw new Error("workerd probe did not answer");
        console.log(`workerd (${body.runtime}): ${body.rows} rows / ${body.comparisons} NFKC comparisons, ${body.bad} mismatches; case folding ${body.foldEntries} entries, ${body.foldBad} mismatches; Straße → ${body.strasse}`);
        if (body.bad || body.foldBad || body.strasse !== "strasse") process.exitCode = 1;
    } finally {
        child.kill("SIGTERM");
    }
}

const corpus = await load();
await checkHere(corpus, `node ${process.version} (ICU ${process.versions.icu ?? "?"}, Unicode ${process.versions.unicode ?? "?"})`);
if (!nodeOnly) await checkWorkerd(corpus);
