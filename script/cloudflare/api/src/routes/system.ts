// Root/diagnostic routes and the protected Community page.
//   GET /                        Render server.js 1631
//   GET /health                  Render server.js 1638 (D1 SELECT 1)
//   GET /db-check                Render server.js 1648 (database time)
//   GET /api/community/community-page and /api/community-page
//                                Render server.js 6058-6080, guarded by
//                                requireRegisteredCommunitySession
//
// The Community page is Render's _protected/community.html, embedded verbatim
// by scripts/embed-community-page.mjs (identical bytes, checked by sha256 in
// test/system-routes.test.ts).
import type { Express } from "express";
import { sql } from "drizzle-orm";
import { createCommunitySessionGuard } from "../lib/community-sso.ts";
import { COMMUNITY_PAGE_BYTES, COMMUNITY_PAGE_HTML, COMMUNITY_PAGE_SHA256 } from "../assets/community-html.ts";
import type { AppDeps } from "../types.ts";

export { COMMUNITY_PAGE_BYTES, COMMUNITY_PAGE_HTML, COMMUNITY_PAGE_SHA256 };

export function registerSystemRoutes(app: Express, deps: AppDeps): void {
    const { db, ensureSchema, logger = console, now = () => Date.now() } = deps;
    const { requireRegisteredCommunitySession } = createCommunitySessionGuard({ db, ensureSchema, logger, now });

    app.get("/", (_req, res) => {
        res.json({ name: "wkjasdka API", status: "running" });
    });

    app.get("/health", async (_req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            await ensureSchema();
            await db.run(sql`SELECT 1`);
            return res.status(200).json({ status: "ok", database: "connected" });
        } catch (error) {
            logger.error?.("Health check failed:", (error as Error)?.message);
            return res.status(503).json({ status: "error", database: "unavailable" });
        }
    });

    app.get("/db-check", async (_req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            await ensureSchema();
            const row = await db.get<{ database_time: string }>(sql`SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS database_time`);
            return res.json({ status: "connected", database_time: row?.database_time ?? null });
        } catch (error) {
            logger.error?.("Database connection failed:", (error as Error)?.message);
            return res.status(500).json({ status: "error", message: "Database connection failed" });
        }
    });

    const communityPage = [
        "/api/community/community-page",
        "/api/community-page"
    ];
    for (const path of communityPage) {
        app.get(path, requireRegisteredCommunitySession, (_req, res) => {
            res.set("Cache-Control", "no-store");
            return res.status(200).type("html").send(COMMUNITY_PAGE_HTML);
        });
    }
}
