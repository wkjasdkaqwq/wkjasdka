// Item 9: root, /health, /db-check and the protected Community page
// (Render server.js 1631-1660 and 6058-6080).
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { COMMUNITY_ORIGIN, call, createAccount, registerCommunity, withServer } from "./community-helpers.ts";
import { COMMUNITY_PAGE_BYTES, COMMUNITY_PAGE_HTML, COMMUNITY_PAGE_SHA256 } from "../src/routes/system.ts";

const SOURCE_PAGE = new URL("../../../render/_protected/community.html", import.meta.url);

test("system routes: root, health and db-check", async () => {
    await withServer(async ctx => {
        const root = await call(ctx, "GET", "/", { origin: null });
        assert.equal(root.status, 200);
        assert.deepEqual(root.json, { name: "wkjasdka API", status: "running" });

        const health = await call(ctx, "GET", "/health", { origin: null });
        assert.equal(health.status, 200);
        assert.deepEqual(health.json, { status: "ok", database: "connected" });
        assert.equal(health.headers.get("cache-control"), "no-store");

        const db = await call(ctx, "GET", "/db-check", { origin: null });
        assert.equal(db.status, 200);
        assert.equal(db.json!.status, "connected");
        assert.match(String(db.json!.database_time), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    });
});

test("system routes: health and db-check report database failures", async () => {
    await withServer(async ctx => {
        ctx.d1._raw.close(); // every later statement throws
        const down = await call(ctx, "GET", "/health", { origin: null });
        assert.equal(down.status, 503);
        assert.deepEqual(down.json, { status: "error", database: "unavailable" });
        const dbDown = await call(ctx, "GET", "/db-check", { origin: null });
        assert.equal(dbDown.status, 500);
        assert.deepEqual(dbDown.json, { status: "error", message: "Database connection failed" });
    });
});

test("system routes: the embedded Community page is byte-identical to the Render source", () => {
    const source = readFileSync(SOURCE_PAGE);
    const embedded = Buffer.from(COMMUNITY_PAGE_HTML, "utf8");
    assert.equal(statSync(SOURCE_PAGE).size, COMMUNITY_PAGE_BYTES);
    assert.equal(embedded.length, COMMUNITY_PAGE_BYTES);
    assert.ok(source.equals(embedded), "run `npm run embed:community`");
    assert.equal(createHash("sha256").update(source).digest("hex"), COMMUNITY_PAGE_SHA256);
});

test("system routes: Community page requires a registered Community session", async () => {
    await withServer(async ctx => {
        const account = await createAccount(ctx, "alice@example.com");
        const community = await registerCommunity(ctx, account);
        for (const path of ["/api/community/community-page", "/api/community-page"]) {
            const anon = await call(ctx, "GET", path, { origin: null });
            assert.equal(anon.status, 401);
            assert.equal(anon.json!.message, "Unauthenticated");

            // Logged in to the account but not to Community.
            const notRegistered = await call(ctx, "GET", path, { cookie: account.cookie, origin: null });
            assert.equal(notRegistered.status, 401);

            const page = await call(ctx, "GET", path, { cookie: community, origin: COMMUNITY_ORIGIN });
            assert.equal(page.status, 200, JSON.stringify(page.json));
            assert.match(page.headers.get("content-type") ?? "", /^text\/html/);
            assert.equal(page.headers.get("cache-control"), "no-store");
            const html = await (await fetch(`${ctx.base}${path}`, { headers: { Cookie: community } })).text();
            assert.equal(html, COMMUNITY_PAGE_HTML);
        }
    });
});
