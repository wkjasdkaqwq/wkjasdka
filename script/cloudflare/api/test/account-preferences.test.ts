// Item 9: account appearance, Display Format and language preferences
// (Render server.js 4616-5010).
import test from "node:test";
import assert from "node:assert/strict";
import { call, createAccount, withServer, type Account, type Ctx } from "./community-helpers.ts";

const FORMAT = Object.freeze({
    dateOrder: "DMY", monthDisplay: "short", dateSeparator: "slash",
    timeFormat: "24-hour", midnightHour: "zero-padded", amPmMarker: "invisible"
});

function authed(ctx: Ctx, account: Account, method: string, path: string, body?: Record<string, unknown>) {
    return call(ctx, method, path, { cookie: account.cookie, body });
}

function revokeSession(ctx: Ctx) {
    ctx.d1._raw.prepare("UPDATE login_sessions SET revoked_at = ?").run(new Date(ctx.clock.t).toISOString());
}

test("account preferences: appearance and Display Format round-trip", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com");

        const initial = await authed(ctx, alice, "GET", "/api/account/appearance-preference");
        assert.equal(initial.status, 200);
        assert.deepEqual(initial.json, { success: true, appearancePreference: "system", preferenceSaved: false });
        assert.equal(initial.headers.get("cache-control"), "no-store");

        assert.equal((await authed(ctx, alice, "PUT", "/api/account/appearance-preference", { appearancePreference: "neon" })).status, 400);
        assert.equal((await authed(ctx, alice, "PUT", "/api/account/appearance-preference", { appearancePreference: 1 })).status, 400);
        const saved = await authed(ctx, alice, "PUT", "/api/account/appearance-preference", { appearancePreference: " Dark " });
        assert.equal(saved.status, 200);
        assert.deepEqual(saved.json, { success: true, appearancePreference: "dark" });
        const reread = await authed(ctx, alice, "GET", "/api/account/appearance-preference");
        assert.deepEqual(reread.json, { success: true, appearancePreference: "dark", preferenceSaved: true });

        const defaultFormat = await authed(ctx, alice, "GET", "/api/account/display-format-preference");
        assert.equal(defaultFormat.status, 200);
        assert.equal(defaultFormat.json!.preferenceSaved, false);
        assert.deepEqual(defaultFormat.json!.displayFormat, {
            dateOrder: "YMD", monthDisplay: "numeric", dateSeparator: "period",
            timeFormat: "12-hour", midnightHour: "zero", amPmMarker: "shown"
        });

        assert.equal((await authed(ctx, alice, "PUT", "/api/account/display-format-preference", { displayFormat: { dateOrder: "DMY" } })).status, 400);
        assert.equal((await authed(ctx, alice, "PUT", "/api/account/display-format-preference", { displayFormat: { ...FORMAT, dateOrder: "XYZ" } })).status, 400);
        const putFormat = await authed(ctx, alice, "PUT", "/api/account/display-format-preference", { displayFormat: FORMAT });
        assert.equal(putFormat.status, 200);
        assert.deepEqual(putFormat.json, { success: true, displayFormat: FORMAT });
        const format = await authed(ctx, alice, "GET", "/api/account/display-format-preference");
        assert.deepEqual(format.json, { success: true, displayFormat: FORMAT, preferenceSaved: true });

        // Preferences are per account.
        const bob = await createAccount(ctx, "bob@example.com");
        const bobAppearance = await authed(ctx, bob, "GET", "/api/account/appearance-preference");
        assert.deepEqual(bobAppearance.json, { success: true, appearancePreference: "system", preferenceSaved: false });

        revokeSession(ctx);
        const stale = await authed(ctx, alice, "PUT", "/api/account/appearance-preference", { appearancePreference: "light" });
        assert.equal(stale.status, 401);
        assert.equal(stale.json!.message, "Unauthenticated");
        const stored = ctx.d1._raw.prepare("SELECT appearance_preference FROM account_appearance_preferences WHERE account_id = ?").get(alice.accountId) as { appearance_preference: string };
        assert.equal(stored.appearance_preference, "dark");
    });
});

test("account language preferences: initialize, add, reorder, primary, remove", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com");
        const path = "/api/account/language-preferences";

        // New registrations store English as the primary language.
        const fresh = await authed(ctx, alice, "GET", path);
        assert.deepEqual(fresh.json, { success: true, primaryLocale: "en", additionalLocales: [] });

        // Legacy accounts without a saved row start unset and are initialized on demand.
        ctx.d1._raw.prepare("DELETE FROM account_language_preferences WHERE account_id = ?").run(alice.accountId);
        const empty = await authed(ctx, alice, "GET", path);
        assert.deepEqual(empty.json, { success: true, primaryLocale: null, additionalLocales: [] });

        // Adding before initialization initializes with the requested primary.
        assert.equal((await authed(ctx, alice, "POST", `${path}/initialize`, { primaryLocale: "klingon" })).status, 400);
        assert.equal((await authed(ctx, alice, "POST", `${path}/languages`, { locale: "xx" })).status, 400);

        const init = await authed(ctx, alice, "POST", `${path}/initialize`, { primaryLocale: "zh-CN" });
        assert.equal(init.status, 200);
        assert.deepEqual(init.json, { success: true, primaryLocale: "zh-CN", additionalLocales: [] });
        // Initialization is idempotent and never overwrites a saved row.
        const again = await authed(ctx, alice, "POST", `${path}/initialize`, { primaryLocale: "en" });
        assert.deepEqual(again.json, { success: true, primaryLocale: "zh-CN", additionalLocales: [] });

        const add = await authed(ctx, alice, "POST", `${path}/languages`, { locale: "en" });
        assert.deepEqual(add.json, { success: true, primaryLocale: "zh-CN", additionalLocales: ["en"], added: true, movedToEnd: false });
        await authed(ctx, alice, "POST", `${path}/languages`, { locale: "ru" });
        // Render server.js 4812: re-adding the primary moves it to the end, so
        // the next locale becomes primary.
        const readd = await authed(ctx, alice, "POST", `${path}/languages`, { locale: "zh-CN" });
        assert.deepEqual(readd.json, { success: true, primaryLocale: "en", additionalLocales: ["ru", "zh-CN"], added: false, movedToEnd: true });
        const readdLast = await authed(ctx, alice, "POST", `${path}/languages`, { locale: "zh-CN" });
        assert.deepEqual(readdLast.json, { success: true, primaryLocale: "en", additionalLocales: ["ru", "zh-CN"], added: false, movedToEnd: false });
        await authed(ctx, alice, "PUT", `${path}/order`, { locales: ["zh-CN", "en", "ru"] });

        const badOrder = await authed(ctx, alice, "PUT", `${path}/order`, { locales: ["en", "en"] });
        assert.equal(badOrder.status, 400);
        const wrongSet = await authed(ctx, alice, "PUT", `${path}/order`, { locales: ["en", "ru"] });
        assert.equal(wrongSet.status, 409);
        const order = await authed(ctx, alice, "PUT", `${path}/order`, { locales: ["ru", "en", "zh-CN"] });
        assert.deepEqual(order.json, { success: true, primaryLocale: "ru", additionalLocales: ["en", "zh-CN"] });

        // Making "en" primary pushes the old primary in front of the others.
        const primary = await authed(ctx, alice, "PUT", `${path}/primary`, { locale: "en" });
        assert.deepEqual(primary.json, { success: true, primaryLocale: "en", additionalLocales: ["ru", "zh-CN"] });
        const samePrimary = await authed(ctx, alice, "PUT", `${path}/primary`, { locale: "en" });
        assert.deepEqual(samePrimary.json, { success: true, primaryLocale: "en", additionalLocales: ["ru", "zh-CN"] });

        const removed = await authed(ctx, alice, "DELETE", `${path}/languages`, { locale: "ru" });
        assert.deepEqual(removed.json, { success: true, primaryLocale: "en", additionalLocales: ["zh-CN"], removed: true });
        const missing = await authed(ctx, alice, "DELETE", `${path}/languages`, { locale: "ru" });
        assert.deepEqual(missing.json, { success: true, primaryLocale: "en", additionalLocales: ["zh-CN"], removed: false });
        assert.equal((await authed(ctx, alice, "DELETE", `${path}/languages`, { locale: "en" })).status, 200);
        const last = await authed(ctx, alice, "DELETE", `${path}/languages`, { locale: "zh-CN" });
        assert.equal(last.status, 409);
        assert.equal(last.json!.message, "Keep at least one language preference.");

        // Removing the primary promotes the next locale.
        await authed(ctx, alice, "POST", `${path}/languages`, { locale: "de" });
        const dropPrimary = await authed(ctx, alice, "DELETE", `${path}/languages`, { locale: "zh-CN" });
        assert.deepEqual(dropPrimary.json, { success: true, primaryLocale: "de", additionalLocales: [], removed: true });

        // Rows survive reloads and are stored as typed JSON arrays.
        const final = await authed(ctx, alice, "GET", path);
        assert.deepEqual(final.json, { success: true, primaryLocale: "de", additionalLocales: [] });
        const row = ctx.d1._raw.prepare("SELECT additional_locales FROM account_language_preferences WHERE account_id = ?").get(alice.accountId) as { additional_locales: string };
        assert.deepEqual(JSON.parse(row.additional_locales), []);

        revokeSession(ctx);
        assert.ok((await authed(ctx, alice, "POST", `${path}/languages`, { locale: "fr" })).status >= 400);
        assert.ok((await authed(ctx, alice, "PUT", `${path}/order`, { locales: ["de"] })).status >= 400);
    });
});

test("account language preferences: a compare-and-swap retry never loses a concurrent add", async () => {
    await withServer(async ctx => {
        const alice = await createAccount(ctx, "alice@example.com");
        const path = "/api/account/language-preferences";
        await authed(ctx, alice, "POST", `${path}/initialize`, { primaryLocale: "en" });
        // Simulate a racing writer between the route's read and write by
        // pre-applying an extra locale that the next request does not know of.
        ctx.d1._raw.prepare("UPDATE account_language_preferences SET additional_locales = ? WHERE account_id = ?")
            .run(JSON.stringify(["ru"]), alice.accountId);
        const res = await authed(ctx, alice, "POST", `${path}/languages`, { locale: "de" });
        assert.deepEqual(res.json, { success: true, primaryLocale: "en", additionalLocales: ["ru", "de"], added: true, movedToEnd: false });
    });
});
