// Account preference endpoints ported from script/render/server.js 4616-5010:
// appearance preference (GET/PUT), Display Format preference (GET/PUT) and
// account language preferences (6 endpoints).
//
// D1 rewrites: Render read the language row with FOR UPDATE and updated it in
// the same transaction. D1 has no row locks, so every update is a
// compare-and-swap on (primary_locale, additional_locales) with a short
// re-read/retry loop; concurrent requests therefore never lose an update.
// Raw SQL fragments spell table names out (a column inside sql`` renders
// unqualified, which is ambiguous in JOINs).
import type { Express, Request, Response } from "express";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { DEFAULT_DISPLAY_FORMAT, normalizeDisplayFormat } from "../lib/community-display-format.ts";
import { changedOne, guard, runBatch } from "../db/db.ts";
import {
    accountAppearancePreferences,
    accountDisplayFormatPreferences,
    accountLanguagePreferences,
    loginSessions
} from "../db/schema.ts";
import type { AppDeps } from "../types.ts";

export const ACCOUNT_LANGUAGE_LOCALES: ReadonlySet<string> = new Set(["en", "zh-CN", "ru", "de", "fr", "zh-HK", "zh-TW", "zh-MO"]);
export const APPEARANCE_PREFERENCES: ReadonlySet<string> = new Set(["dark", "light", "system"]);
const LANGUAGE_UPDATE_ATTEMPTS = 5;

export function normalizeAccountLanguageLocale(value: unknown): string | null {
    return typeof value === "string" && ACCOUNT_LANGUAGE_LOCALES.has(value) ? value : null;
}

type AccountLocale = "en" | "zh-CN" | "ru" | "de" | "fr" | "zh-HK" | "zh-TW" | "zh-MO";
type LocaleRow = { primaryLocale: string; additionalLocales: string[] };

export function languagePreferencesResponse(row: Pick<LocaleRow, "primaryLocale" | "additionalLocales">) {
    return {
        success: true as const,
        primaryLocale: row.primaryLocale,
        additionalLocales: Array.isArray(row.additionalLocales) ? row.additionalLocales : []
    };
}

/** Render's [primary, ...additional] de-duplicated list. */
function localeList(row: Pick<LocaleRow, "primaryLocale" | "additionalLocales">): string[] {
    return [row.primaryLocale, ...(Array.isArray(row.additionalLocales) ? row.additionalLocales : [])]
        .filter((value, index, values) => values.indexOf(value) === index);
}

function normalizeStoredLocales(row: { primaryLocale: string; additionalLocales: unknown }): LocaleRow {
    const additional = Array.isArray(row.additionalLocales)
        ? row.additionalLocales.filter((value): value is string => typeof value === "string")
        : [];
    return { primaryLocale: row.primaryLocale, additionalLocales: additional };
}

function errorName(error: unknown): string | undefined {
    return error && typeof error === "object" && typeof (error as { name?: unknown }).name === "string"
        ? (error as { name: string }).name : undefined;
}

class MissingLanguageRow extends Error {
    constructor() {
        super("No saved language preferences were found.");
        this.name = "MissingLanguageRow";
    }
}

export function registerAccountPreferenceRoutes(app: Express, deps: AppDeps): void {
    const { db, ensureSchema, logger = console, now = () => Date.now(), sessionAuth } = deps;
    const { requireSession } = sessionAuth;

    async function sessionCurrent(req: Request): Promise<boolean> {
        const session = req.loginSession!; // set by requireSession
        const nowIso = new Date(now()).toISOString();
        const result = await db.select({ one: sql<number>`1` }).from(loginSessions)
            .where(and(
                eq(loginSessions.tokenHash, session.token_hash),
                eq(loginSessions.accountId, session.account_id),
                gt(loginSessions.expiresAt, new Date(nowIso)),
                isNull(loginSessions.revokedAt)
            )).limit(1);
        return result.length === 1;
    }

    const sessionChanged = (res: Response) => res.status(409).json({ success: false, message: "Your account or session changed. Please try again." });
    const liveSession = (req: Request, nowIso: string) => sql`EXISTS (SELECT 1 FROM login_sessions s
        WHERE s.token_hash = ${req.loginSession!.token_hash} AND s.account_id = ${req.loginSession!.account_id}
          AND s.expires_at > ${nowIso} AND s.revoked_at IS NULL)`;

    // --- appearance (Render 4616-4670) --------------------------------------
    app.get("/api/account/appearance-preference", requireSession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            await ensureSchema();
            const row = await db.select({ appearancePreference: accountAppearancePreferences.appearancePreference })
                .from(accountAppearancePreferences).where(eq(accountAppearancePreferences.accountId, req.loginSession!.account_id)).limit(1).get();
            return res.json({ success: true, appearancePreference: row?.appearancePreference || "system", preferenceSaved: Boolean(row) });
        } catch (error) {
            logger.error?.("Account appearance preference read failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to load your appearance preference right now." });
        }
    });

    app.put("/api/account/appearance-preference", requireSession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const appearancePreference = typeof raw.appearancePreference === "string" ? raw.appearancePreference.trim().toLowerCase() : "";
        if (!APPEARANCE_PREFERENCES.has(appearancePreference)) {
            return res.status(400).json({ success: false, message: "Choose dark, light, or system appearance." });
        }
        const accountId = req.loginSession!.account_id;
        try {
            await ensureSchema();
            if (!await sessionCurrent(req)) return sessionChanged(res);
            const nowIso = new Date(now()).toISOString();
            try {
                await runBatch(db, [
                    db.insert(accountAppearancePreferences).select(sql`SELECT ${accountId}, ${appearancePreference}, ${nowIso}
                        WHERE ${liveSession(req, nowIso)}`)
                        .onConflictDoUpdate({
                            target: accountAppearancePreferences.accountId,
                            set: { appearancePreference: appearancePreference as "dark" | "light" | "system", updatedAt: new Date(nowIso) }
                        }),
                    guard(db, 1, sql`EXISTS (SELECT 1 FROM account_appearance_preferences WHERE account_id = ${accountId} AND appearance_preference = ${appearancePreference})`)
                ]);
            } catch (error) {
                if (await sessionCurrent(req)) throw error;
                return sessionChanged(res);
            }
            return res.json({ success: true, appearancePreference });
        } catch (error) {
            logger.error?.("Account appearance preference save failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to save your appearance preference right now." });
        }
    });

    // --- display format (Render 4672-4721) ----------------------------------
    app.get("/api/account/display-format-preference", requireSession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            await ensureSchema();
            const row = await db.select({ displayFormat: accountDisplayFormatPreferences.displayFormat })
                .from(accountDisplayFormatPreferences).where(eq(accountDisplayFormatPreferences.accountId, req.loginSession!.account_id)).limit(1).get();
            const displayFormat = normalizeDisplayFormat(row?.displayFormat) || DEFAULT_DISPLAY_FORMAT;
            return res.json({ success: true, displayFormat, preferenceSaved: Boolean(row) });
        } catch (error) {
            logger.error?.("Account Display Format preference read failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to load your Display Format preference right now." });
        }
    });

    app.put("/api/account/display-format-preference", requireSession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const displayFormat = normalizeDisplayFormat(raw.displayFormat);
        if (!displayFormat) return res.status(400).json({ success: false, message: "Choose valid date and time display options." });
        const accountId = req.loginSession!.account_id;
        try {
            await ensureSchema();
            if (!await sessionCurrent(req)) return sessionChanged(res);
            const nowIso = new Date(now()).toISOString();
            const json = JSON.stringify(displayFormat);
            try {
                await runBatch(db, [
                    db.insert(accountDisplayFormatPreferences).select(sql`SELECT ${accountId}, ${json}, ${nowIso}
                        WHERE ${liveSession(req, nowIso)}`)
                        .onConflictDoUpdate({
                            target: accountDisplayFormatPreferences.accountId,
                            set: { displayFormat, updatedAt: new Date(nowIso) }
                        }),
                    guard(db, 1, sql`EXISTS (SELECT 1 FROM account_display_format_preferences WHERE account_id = ${accountId} AND display_format = ${json})`)
                ]);
            } catch (error) {
                if (await sessionCurrent(req)) throw error;
                return sessionChanged(res);
            }
            return res.json({ success: true, displayFormat });
        } catch (error) {
            logger.error?.("Account Display Format preference save failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to save your Display Format preference right now." });
        }
    });

    // --- language preferences (Render 4723-5010) ---------------------------

    async function readLanguageRow(accountId: string): Promise<LocaleRow | undefined> {
        const row = await db.select({
            primaryLocale: accountLanguagePreferences.primaryLocale,
            additionalLocales: accountLanguagePreferences.additionalLocales
        }).from(accountLanguagePreferences).where(eq(accountLanguagePreferences.accountId, accountId)).limit(1).get();
        return row ? normalizeStoredLocales(row) : undefined;
    }

    async function ensureLanguageRow(accountId: string, primaryLocale: string): Promise<void> {
        await db.insert(accountLanguagePreferences).values({ accountId, primaryLocale: primaryLocale as AccountLocale, additionalLocales: [] })
            .onConflictDoNothing({ target: accountLanguagePreferences.accountId }).run();
    }

    type LanguageStep =
        | { reply: (row: LocaleRow) => Response }
        | { next: LocaleRow; reply: (row: LocaleRow) => Response };

    /**
     * Render: SELECT ... FOR UPDATE, mutate, UPDATE ... RETURNING inside one
     * transaction. Here: read, compute, then UPDATE ... WHERE <row still the
     * same>; on a lost race, re-read and retry. The response is built only
     * after the write lands (Render's res.json() runs before the write on
     * purpose-built callbacks never: sending inside the retry loop would
     * answer before knowing whether the CAS matched).
     */
    async function mutateLanguages(res: Response, accountId: string, step: (row: LocaleRow) => LanguageStep): Promise<Response> {
        for (let attempt = 0; attempt < LANGUAGE_UPDATE_ATTEMPTS; attempt++) {
            const row = await readLanguageRow(accountId);
            if (!row) throw new MissingLanguageRow();
            const outcome = step(row);
            if (!("next" in outcome)) return outcome.reply(row);
            const next = outcome.next;
            const result = await db.update(accountLanguagePreferences).set({
                primaryLocale: next.primaryLocale as AccountLocale,
                additionalLocales: next.additionalLocales,
                updatedAt: new Date(now())
            }).where(and(
                eq(accountLanguagePreferences.accountId, accountId),
                eq(accountLanguagePreferences.primaryLocale, row.primaryLocale as AccountLocale),
                sql`additional_locales = ${JSON.stringify(row.additionalLocales)}`
            )).run();
            if (changedOne(result)) return outcome.reply(next);
        }
        throw new Error("Account language preferences changed concurrently.");
    }

    app.get("/api/account/language-preferences", requireSession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            await ensureSchema();
            const row = await readLanguageRow(req.loginSession!.account_id);
            if (!row) return res.json({ success: true, primaryLocale: null, additionalLocales: [] });
            return res.json(languagePreferencesResponse(row));
        } catch (error) {
            logger.error?.("Account language preferences read failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to load your language preferences right now." });
        }
    });

    app.post("/api/account/language-preferences/initialize", requireSession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const primaryLocale = normalizeAccountLanguageLocale(raw.primaryLocale);
        if (!primaryLocale) return res.status(400).json({ success: false, message: "Choose a supported primary language." });
        const accountId = req.loginSession!.account_id;
        try {
            await ensureSchema();
            if (!await sessionCurrent(req)) return sessionChanged(res);
            await ensureLanguageRow(accountId, primaryLocale);
            const row = await readLanguageRow(accountId);
            return res.json(languagePreferencesResponse(row ?? { primaryLocale, additionalLocales: [] }));
        } catch (error) {
            logger.error?.("Account language preferences initialization failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to initialize your language preferences right now." });
        }
    });

    app.post("/api/account/language-preferences/languages", requireSession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const locale = normalizeAccountLanguageLocale(raw.locale);
        const requestedPrimaryLocale = raw.primaryLocale === undefined ? "en" : normalizeAccountLanguageLocale(raw.primaryLocale);
        if (!locale || !requestedPrimaryLocale) return res.status(400).json({ success: false, message: "Choose a supported language." });
        const accountId = req.loginSession!.account_id;
        try {
            await ensureSchema();
            if (!await sessionCurrent(req)) return sessionChanged(res);
            await ensureLanguageRow(accountId, requestedPrimaryLocale);
            return await mutateLanguages(res, accountId, row => {
                const currentLocales = localeList(row);
                const alreadyAdded = currentLocales.includes(locale);
                const nextLocales = currentLocales.filter(item => item !== locale);
                nextLocales.push(locale);
                const next: LocaleRow = { primaryLocale: nextLocales[0], additionalLocales: nextLocales.slice(1) };
                const unchanged = row.primaryLocale === next.primaryLocale
                    && JSON.stringify(row.additionalLocales) === JSON.stringify(next.additionalLocales);
                return {
                    next,
                    reply: saved => res.json({ ...languagePreferencesResponse(saved), added: !alreadyAdded, movedToEnd: alreadyAdded && !unchanged })
                };
            });
        } catch (error) {
            if (error instanceof MissingLanguageRow) return res.status(404).json({ success: false, message: "No saved language preferences were found." });
            logger.error?.("Account additional language save failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to save this language right now." });
        }
    });

    app.delete("/api/account/language-preferences/languages", requireSession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const locale = normalizeAccountLanguageLocale(raw.locale);
        if (!locale) return res.status(400).json({ success: false, message: "Choose a supported language." });
        const accountId = req.loginSession!.account_id;
        try {
            await ensureSchema();
            if (!await sessionCurrent(req)) return sessionChanged(res);
            return await mutateLanguages(res, accountId, row => {
                const currentLocales = localeList(row);
                if (!currentLocales.includes(locale)) {
                    return { reply: saved => res.json({ ...languagePreferencesResponse(saved), removed: false }) };
                }
                if (currentLocales.length === 1) {
                    return { reply: () => res.status(409).json({ success: false, message: "Keep at least one language preference." }) };
                }
                const nextLocales = currentLocales.filter(item => item !== locale);
                const next: LocaleRow = { primaryLocale: nextLocales[0], additionalLocales: nextLocales.slice(1) };
                return { next, reply: saved => res.json({ ...languagePreferencesResponse(saved), removed: true }) };
            });
        } catch (error) {
            if (error instanceof MissingLanguageRow) return res.status(404).json({ success: false, message: "No saved language preferences were found." });
            logger.error?.("Account language preference removal failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to remove this language right now." });
        }
    });

    app.put("/api/account/language-preferences/order", requireSession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const locales = raw.locales;
        if (!Array.isArray(locales) || locales.length < 1 || locales.length > ACCOUNT_LANGUAGE_LOCALES.size
            || locales.some(locale => !normalizeAccountLanguageLocale(locale))
            || new Set(locales).size !== locales.length) {
            return res.status(400).json({ success: false, message: "Provide each saved language exactly once." });
        }
        const requested = locales as string[];
        const accountId = req.loginSession!.account_id;
        try {
            await ensureSchema();
            if (!await sessionCurrent(req)) return sessionChanged(res);
            return await mutateLanguages(res, accountId, row => {
                const currentLocales = localeList(row);
                if (requested.length !== currentLocales.length || currentLocales.some(locale => !requested.includes(locale))) {
                    return { reply: () => res.status(409).json({ success: false, message: "Your saved language list changed. Reload and try again." }) };
                }
                const next: LocaleRow = { primaryLocale: requested[0], additionalLocales: requested.slice(1) };
                const unchanged = row.primaryLocale === next.primaryLocale
                    && JSON.stringify(row.additionalLocales) === JSON.stringify(next.additionalLocales);
                return { next, reply: saved => res.json(languagePreferencesResponse(saved)) };
            });
        } catch (error) {
            if (error instanceof MissingLanguageRow) return res.status(404).json({ success: false, message: "No saved language preferences were found." });
            logger.error?.("Account language preference order update failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to reorder your languages right now." });
        }
    });

    app.put("/api/account/language-preferences/primary", requireSession, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const raw = (req.body ?? {}) as Record<string, unknown>;
        const primaryLocale = normalizeAccountLanguageLocale(raw.locale);
        if (!primaryLocale) return res.status(400).json({ success: false, message: "Choose a supported primary language." });
        const accountId = req.loginSession!.account_id;
        try {
            await ensureSchema();
            if (!await sessionCurrent(req)) return sessionChanged(res);
            await ensureLanguageRow(accountId, primaryLocale);
            return await mutateLanguages(res, accountId, row => {
                if (row.primaryLocale === primaryLocale) return { reply: saved => res.json(languagePreferencesResponse(saved)) };
                const additionalLocales = [...row.additionalLocales];
                if (!additionalLocales.includes(row.primaryLocale)) additionalLocales.unshift(row.primaryLocale);
                const filtered = additionalLocales.filter(locale => locale !== primaryLocale);
                const next: LocaleRow = { primaryLocale, additionalLocales: filtered };
                return { next, reply: saved => res.json(languagePreferencesResponse(saved)) };
            });
        } catch (error) {
            if (error instanceof MissingLanguageRow) return res.status(404).json({ success: false, message: "No saved language preferences were found." });
            logger.error?.("Account primary language save failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to save your primary language right now." });
        }
    });
}
