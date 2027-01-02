// wkjasdka language sync SSO ported from script/render/language-sync.js.
//   GET    /api/sso/wkjasdka-language/authorize
//   POST   /api/wkjasdka-language-sync/exchange
//   GET    /api/wkjasdka-language-sync/preferences
//   PUT    /api/wkjasdka-language-sync/primary   (liuyanlin pages, access cookie)
//   DELETE /api/wkjasdka-language-sync
//
// Differences forced by Workers + D1 (same policy as Community SSO, item 3):
// the source login session must still be live (not expired, not revoked,
// active account, current session_epoch / security_revision), not merely
// unexpired as on Render. Code consumption and the access-token insert happen
// in one D1 batch guarded by postconditions, so a code can never be exchanged
// twice even under concurrent requests. Raw SQL spells table names out (a
// column inside sql`` renders unqualified, which is ambiguous in JOINs).
import crypto from "node:crypto";
import type { Express, Request, Response } from "express";
import { and, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import {
    getRequestCookie,
    s256Challenge,
    safeStringEqual
} from "../lib/community-sso.ts";
import { SESSION_COOKIE_NAME, SIGNED_IN_HINT_COOKIE_NAME } from "../lib/account-security.ts";
import { iso } from "../lib/security.ts";
import { guard, runBatch } from "../db/db.ts";
import {
    accountAppearancePreferences,
    accountLanguagePreferences,
    accountLanguageSyncCodes,
    accountLanguageSyncSessions,
    accountProfiles,
    communitySponsorBadges,
    loginSessions,
    loginUsers
} from "../db/schema.ts";
import type { GetAvatarReadUrl } from "../lib/avatar-url.ts";
import { normalizeAccountLanguageLocale } from "./account-preferences.ts";
import type { AppDeps } from "../types.ts";

export const LANGUAGE_SYNC_CLIENT_ID = "wkjasdka-language-sync";
export const LANGUAGE_SYNC_CALLBACK_URL = "https://liuyanlin.wkjasdka.net/";
export const LANGUAGE_SYNC_SIGNED_OUT_CALLBACK_URL = `${LANGUAGE_SYNC_CALLBACK_URL}?wkjasdka_language_sync=skipped`;
export const LANGUAGE_SYNC_ACCESS_COOKIE = "wkjasdka_language_sync";
export const LANGUAGE_SYNC_STATE_COOKIE = "wkjasdka_language_sync_state";
export const LANGUAGE_SYNC_VERIFIER_COOKIE = "wkjasdka_language_sync_verifier";
export const LANGUAGE_SYNC_EXCHANGE_COOKIE_PATH = "/api/wkjasdka-language-sync/exchange";
export const LANGUAGE_SYNC_CODE_TTL_MS = 2 * 60 * 1000;
export const LANGUAGE_SYNC_MAIN_ORIGINS: ReadonlySet<string> = new Set([
    "https://wkjasdka.net",
    "https://liuyanlin.wkjasdka.net"
]);

export const LANGUAGE_SYNC_RETURN_PARAM = "wkjasdka_language_return";
const LANGUAGE_SYNC_RETURN_PATHS: ReadonlySet<string> = new Set(["/", "/community", "/community.html", "/about.html"]);
const LANGUAGE_SYNC_RETURN_TABS: ReadonlySet<string> = new Set(["feed", "friend", "group", "notification", "search", "event", "collection", "activity"]);

/**
 * Where liuyanlin should continue after the language-sync round trip (e.g. the
 * post-login chain /language/sync/start?return=/community.html). Only
 * same-site page paths are accepted; anything else falls back to "/".
 */
export function normalizeLanguageSyncReturn(value: unknown): string {
    if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.length > 64
        || /[\u0000-\u0020\\]/.test(value)) return "/";
    let url: URL;
    try {
        url = new URL(value, LANGUAGE_SYNC_CALLBACK_URL);
    } catch {
        return "/";
    }
    if (url.origin !== "https://liuyanlin.wkjasdka.net" || url.hash || !LANGUAGE_SYNC_RETURN_PATHS.has(url.pathname)) return "/";
    for (const key of url.searchParams.keys()) {
        if (key !== "tab") return "/";
    }
    const tab = url.searchParams.get("tab");
    if (tab !== null && !LANGUAGE_SYNC_RETURN_TABS.has(tab)) return "/";
    return `${url.pathname}${url.search}`;
}

const STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;

const dateOf = (instant: string): Date => new Date(instant);

function sha256(value: string): string {
    return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function isToken(value: unknown): value is string {
    return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

function isState(value: unknown): value is string {
    return typeof value === "string" && STATE_PATTERN.test(value);
}

function errorName(error: unknown): string | undefined {
    return error && typeof error === "object" && typeof (error as { name?: unknown }).name === "string"
        ? (error as { name: string }).name : undefined;
}

function setNoStore(res: Response): void {
    res.set("Cache-Control", "no-store");
    res.set("Pragma", "no-cache");
    res.set("Referrer-Policy", "no-referrer");
}

const OAUTH_COOKIE_OPTIONS = { path: LANGUAGE_SYNC_EXCHANGE_COOKIE_PATH, httpOnly: true, secure: true, sameSite: "lax" as const };

function clearAccessCookie(res: Response): void {
    res.clearCookie(LANGUAGE_SYNC_ACCESS_COOKIE, { path: "/", httpOnly: true, secure: true, sameSite: "lax" });
}

function clearOAuthCookies(res: Response): void {
    res.clearCookie(LANGUAGE_SYNC_STATE_COOKIE, OAUTH_COOKIE_OPTIONS);
    res.clearCookie(LANGUAGE_SYNC_VERIFIER_COOKIE, OAUTH_COOKIE_OPTIONS);
}

function setAccessCookie(res: Response, token: string, expiresAt: string, at: number): void {
    res.cookie(LANGUAGE_SYNC_ACCESS_COOKIE, token, {
        path: "/",
        maxAge: Math.max(0, new Date(expiresAt).getTime() - at),
        httpOnly: true,
        secure: true,
        sameSite: "lax"
    });
}

function requestOriginIsAllowed(req: Request): boolean {
    return LANGUAGE_SYNC_MAIN_ORIGINS.has(req.get("Origin") || "");
}

function queryValue(req: Request, name: string): unknown {
    const value = (req.query ?? {})[name];
    return Array.isArray(value) ? value[0] : value;
}

/** Live source session (expiry, revocation, account status and security epoch). */
const liveSource = (nowIso: string) => sql`(login_sessions.expires_at > ${nowIso} AND login_sessions.revoked_at IS NULL
    AND login_users.status = 'active'
    AND login_users.session_epoch = login_sessions.session_epoch
    AND login_users.security_revision = login_sessions.security_revision)`;

export function registerLanguageSyncRoutes(app: Express, deps: AppDeps, options: { getAvatarReadUrl?: GetAvatarReadUrl } = {}): void {
    const { db, ensureSchema, logger = console, now = () => Date.now() } = deps;
    const sourceJoin = eq(loginUsers.accountId, loginSessions.accountId);

    /** Account behind a live language-sync access cookie, or null. */
    const loadConnectedAccount = async (accessToken: string, nowIso: string) => db.select({
        accountId: accountLanguageSyncSessions.accountId
    }).from(accountLanguageSyncSessions).innerJoin(loginSessions, eq(loginSessions.tokenHash, accountLanguageSyncSessions.sourceSessionHash))
        .innerJoin(loginUsers, sourceJoin)
        .where(and(
            eq(accountLanguageSyncSessions.tokenHash, sha256(accessToken)),
            isNull(accountLanguageSyncSessions.revokedAt),
            gt(accountLanguageSyncSessions.expiresAt, dateOf(nowIso)),
            liveSource(nowIso)
        )).limit(1).get();

    // --- authorize (Render language-sync.js 109) ----------------------------
    app.get("/api/sso/wkjasdka-language/authorize", async (req, res) => {
        setNoStore(res);
        const clientId = queryValue(req, "client_id");
        const redirectUri = queryValue(req, "redirect_uri");
        const state = queryValue(req, "state");
        const codeChallenge = queryValue(req, "code_challenge");
        const codeChallengeMethod = queryValue(req, "code_challenge_method");
        if (clientId !== LANGUAGE_SYNC_CLIENT_ID || redirectUri !== LANGUAGE_SYNC_CALLBACK_URL
            || !isState(state)
            || typeof codeChallenge !== "string" || !STATE_PATTERN.test(codeChallenge)
            || codeChallengeMethod !== "S256") {
            return res.status(400).json({ success: false, message: "Invalid language authorization request." });
        }
        const returnPath = normalizeLanguageSyncReturn(queryValue(req, "return"));
        const signedOutCallback = returnPath === "/"
            ? LANGUAGE_SYNC_SIGNED_OUT_CALLBACK_URL
            : `${LANGUAGE_SYNC_CALLBACK_URL}#${new URLSearchParams({ wkjasdka_language_sync: "skipped", [LANGUAGE_SYNC_RETURN_PARAM]: returnPath }).toString()}`;
        const sourceToken = getRequestCookie(req, SESSION_COOKIE_NAME);
        if (!isToken(sourceToken)) return res.redirect(302, signedOutCallback);
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const sourceHash = sha256(sourceToken);
            const source = await db.select({ tokenHash: loginSessions.tokenHash })
                .from(loginSessions).innerJoin(loginUsers, sourceJoin)
                .where(and(eq(loginSessions.tokenHash, sourceHash), liveSource(nowIso)))
                .limit(1).get();
            if (!source) return res.redirect(302, signedOutCallback);
            await db.delete(accountLanguageSyncCodes)
                .where(or(lte(accountLanguageSyncCodes.expiresAt, dateOf(nowIso)), sql`consumed_at IS NOT NULL`))
                .run();
            const code = crypto.randomBytes(32).toString("hex");
            const expiresIso = iso(at + LANGUAGE_SYNC_CODE_TTL_MS);
            await db.insert(accountLanguageSyncCodes).values({
                codeHash: sha256(code),
                stateHash: sha256(state),
                codeChallenge,
                sourceSessionHash: source.tokenHash,
                createdAt: dateOf(nowIso),
                expiresAt: dateOf(expiresIso)
            }).run();
            const params = new URLSearchParams({ wkjasdka_language_code: code, state });
            if (returnPath !== "/") params.set(LANGUAGE_SYNC_RETURN_PARAM, returnPath);
            return res.redirect(302, `${LANGUAGE_SYNC_CALLBACK_URL}#${params.toString()}`);
        } catch (error) {
            logger.error?.("Wkjasdka language authorization failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Language sync is temporarily unavailable." });
        }
    });

    // --- exchange (Render language-sync.js 165) -----------------------------
    app.post("/api/wkjasdka-language-sync/exchange", async (req, res) => {
        setNoStore(res);
        if (!requestOriginIsAllowed(req)) {
            clearOAuthCookies(res);
            return res.status(403).json({ success: false, message: "Request origin is not allowed." });
        }
        const body = (req.body ?? {}) as Record<string, unknown>;
        const code = typeof body.code === "string" ? body.code.trim() : "";
        const state = typeof body.state === "string" ? body.state.trim() : "";
        const stateCookie = getRequestCookie(req, LANGUAGE_SYNC_STATE_COOKIE);
        const verifier = getRequestCookie(req, LANGUAGE_SYNC_VERIFIER_COOKIE);
        if (!isToken(code) || !isState(state) || !isState(stateCookie)
            || typeof verifier !== "string" || !VERIFIER_PATTERN.test(verifier)
            || !safeStringEqual(sha256(state), sha256(stateCookie))) {
            clearOAuthCookies(res);
            return res.status(400).json({ success: false, message: "The language authorization has expired. Please try again." });
        }
        const codeHash = sha256(code);
        const expired = () => res.status(401).json({ success: false, message: "The language authorization has expired. Please try again." });
        const alreadyUsed = () => res.status(401).json({ success: false, message: "The language authorization has already been used." });
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const authorization = await db.select({
                codeHash: accountLanguageSyncCodes.codeHash,
                stateHash: accountLanguageSyncCodes.stateHash,
                codeChallenge: accountLanguageSyncCodes.codeChallenge,
                sourceSessionHash: accountLanguageSyncCodes.sourceSessionHash,
                accountId: loginSessions.accountId,
                expiresAt: loginSessions.expiresAt
            }).from(accountLanguageSyncCodes).innerJoin(loginSessions, eq(loginSessions.tokenHash, accountLanguageSyncCodes.sourceSessionHash))
                .innerJoin(loginUsers, sourceJoin)
                .where(and(
                    eq(accountLanguageSyncCodes.codeHash, codeHash),
                    gt(accountLanguageSyncCodes.expiresAt, dateOf(nowIso)),
                    isNull(accountLanguageSyncCodes.consumedAt),
                    liveSource(nowIso)
                )).limit(1).get();
            if (!authorization
                || !safeStringEqual(authorization.stateHash, sha256(state))
                || !safeStringEqual(authorization.codeChallenge, s256Challenge(verifier))) {
                clearOAuthCookies(res);
                return expired();
            }
            const sourceExpiresIso = new Date(authorization.expiresAt).toISOString();
            const accessToken = crypto.randomBytes(32).toString("hex");
            const accessHash = sha256(accessToken);
            try {
                await runBatch(db, [
                    db.update(accountLanguageSyncCodes).set({ consumedAt: dateOf(nowIso) })
                        .where(and(
                            eq(accountLanguageSyncCodes.codeHash, codeHash),
                            isNull(accountLanguageSyncCodes.consumedAt),
                            gt(accountLanguageSyncCodes.expiresAt, dateOf(nowIso))
                        )),
                    db.insert(accountLanguageSyncSessions).select(sql`SELECT ${accessHash}, ${authorization.accountId}, ${authorization.sourceSessionHash}, ${nowIso}, ${sourceExpiresIso}, NULL
                        WHERE EXISTS (SELECT 1 FROM account_language_sync_codes c
                            WHERE c.code_hash = ${codeHash} AND c.consumed_at = ${nowIso})
                          AND EXISTS (SELECT 1 FROM login_sessions s INNER JOIN login_users u ON u.account_id = s.account_id
                            WHERE s.token_hash = ${authorization.sourceSessionHash}
                              AND s.expires_at > ${nowIso} AND s.revoked_at IS NULL AND u.status = 'active'
                              AND u.session_epoch = s.session_epoch AND u.security_revision = s.security_revision)`),
                    guard(db, 1, sql`EXISTS (SELECT 1 FROM account_language_sync_sessions WHERE token_hash = ${accessHash})`)
                ]);
            } catch (error) {
                const after = await db.select({ consumedAt: accountLanguageSyncCodes.consumedAt, expiresAt: accountLanguageSyncCodes.expiresAt })
                    .from(accountLanguageSyncCodes).where(eq(accountLanguageSyncCodes.codeHash, codeHash)).limit(1).get();
                if (after?.consumedAt) { clearOAuthCookies(res); return alreadyUsed(); }
                if (!after || new Date(after.expiresAt).getTime() <= at) { clearOAuthCookies(res); return expired(); }
                throw error;
            }
            setAccessCookie(res, accessToken, sourceExpiresIso, at);
            clearOAuthCookies(res);
            return res.status(201).json({ success: true, expiresAt: sourceExpiresIso });
        } catch (error) {
            logger.error?.("Wkjasdka language code exchange failed:", errorName(error));
            clearOAuthCookies(res);
            return res.status(503).json({ success: false, message: "Language sync is temporarily unavailable." });
        }
    });

    // --- preferences (Render language-sync.js 248) --------------------------
    app.get("/api/wkjasdka-language-sync/preferences", async (req, res) => {
        setNoStore(res);
        const includeAvatar = queryValue(req, "includeAvatar") === "1";
        const accessToken = getRequestCookie(req, LANGUAGE_SYNC_ACCESS_COOKIE);
        // Whether this browser has a login session (only used by the frontend to
        // avoid starting the SSO sync for signed-out visitors).
        const signedIn = getRequestCookie(req, SIGNED_IN_HINT_COOKIE_NAME) === "1";
        if (!isToken(accessToken)) {
            if (accessToken) clearAccessCookie(res);
            return res.json({ success: true, connected: false, signedIn, primaryLocale: null, ...(includeAvatar ? { avatarUrl: null } : {}) });
        }
        try {
            await ensureSchema();
            const at = now();
            const nowIso = iso(at);
            const connected = await loadConnectedAccount(accessToken, nowIso);
            if (!connected) {
                clearAccessCookie(res);
                return res.json({ success: true, connected: false, signedIn: getRequestCookie(req, SIGNED_IN_HINT_COOKIE_NAME) === "1", primaryLocale: null, appearancePreference: null, ...(includeAvatar ? { avatarUrl: null } : {}) });
            }
            const response: Record<string, unknown> = { success: true, connected: true, signedIn: true };
            if (!includeAvatar) {
                const [appearance, preferences] = await Promise.all([
                    db.select({ value: accountAppearancePreferences.appearancePreference }).from(accountAppearancePreferences)
                        .where(eq(accountAppearancePreferences.accountId, connected.accountId)).limit(1).get(),
                    db.select({ value: accountLanguagePreferences.primaryLocale }).from(accountLanguagePreferences)
                        .where(eq(accountLanguagePreferences.accountId, connected.accountId)).limit(1).get()
                ]);
                // null when the account never chose a language: the page then keeps
                // (and records) the visitor's current language instead of forcing "en".
                response.primaryLocale = preferences?.value ?? null;
                response.appearancePreference = appearance?.value || "system";
            }
            if (includeAvatar) {
                const [profile, sponsorBadge] = await Promise.all([
                    db.select({ uid: accountProfiles.uid, firstName: accountProfiles.firstName, lastName: accountProfiles.lastName, avatarKey: accountProfiles.avatarKey })
                        .from(accountProfiles).where(eq(accountProfiles.accountId, connected.accountId)).limit(1).get(),
                    db.select({ accountId: communitySponsorBadges.accountId })
                        .from(communitySponsorBadges).where(eq(communitySponsorBadges.accountId, connected.accountId)).limit(1).get()
                ]);
                const firstName = typeof profile?.firstName === "string" ? profile.firstName.trim() : "";
                const lastName = typeof profile?.lastName === "string" ? profile.lastName.trim() : "";
                const accountName = firstName || lastName;
                response.avatarInitial = Array.from(accountName)[0]?.toLocaleUpperCase() || "S";
                response.avatarUrl = profile?.avatarKey && typeof options.getAvatarReadUrl === "function"
                    ? await options.getAvatarReadUrl(profile.avatarKey, profile.uid)
                    : null;
                response.hasSponsorBadge = Boolean(sponsorBadge);
            }
            return res.json(response);
        } catch (error) {
            logger.error?.("Wkjasdka language preference sync read failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to load your account language right now." });
        }
    });

    // --- primary language from liuyanlin pages ------------------------------
    // Lets a language picked on wkjasdka.net / liuyanlin (where Safari and
    // other browsers block the specialgo.net session cookie) become the account
    // language, exactly like PUT /api/account/language-preferences/primary.
    app.put("/api/wkjasdka-language-sync/primary", async (req, res) => {
        setNoStore(res);
        if (!requestOriginIsAllowed(req)) {
            return res.status(403).json({ success: false, message: "Request origin is not allowed." });
        }
        const accessToken = getRequestCookie(req, LANGUAGE_SYNC_ACCESS_COOKIE);
        if (!isToken(accessToken)) {
            clearAccessCookie(res);
            return res.status(401).json({ success: false, connected: false, message: "Sign in to save your language." });
        }
        const locale = normalizeAccountLanguageLocale(((req.body ?? {}) as Record<string, unknown>).locale) as
            typeof accountLanguagePreferences.$inferInsert.primaryLocale | null;
        if (!locale) {
            return res.status(400).json({ success: false, message: "Choose a supported primary language." });
        }
        try {
            await ensureSchema();
            const nowIso = iso(now());
            const connected = await loadConnectedAccount(accessToken, nowIso);
            if (!connected) {
                clearAccessCookie(res);
                return res.status(401).json({ success: false, connected: false, message: "Sign in to save your language." });
            }
            const row = await db.select({ primaryLocale: accountLanguagePreferences.primaryLocale, additionalLocales: accountLanguagePreferences.additionalLocales })
                .from(accountLanguagePreferences).where(eq(accountLanguagePreferences.accountId, connected.accountId)).limit(1).get();
            let additionalLocales: string[] = Array.isArray(row?.additionalLocales) ? [...row.additionalLocales] : [];
            if (row && row.primaryLocale !== locale) {
                if (!additionalLocales.includes(row.primaryLocale)) additionalLocales.unshift(row.primaryLocale);
                additionalLocales = additionalLocales.filter(value => value !== locale);
            }
            if (!row || row.primaryLocale !== locale) {
                await db.insert(accountLanguagePreferences)
                    .values({ accountId: connected.accountId, primaryLocale: locale, additionalLocales, updatedAt: new Date(nowIso) })
                    .onConflictDoUpdate({
                        target: accountLanguagePreferences.accountId,
                        set: { primaryLocale: locale, additionalLocales, updatedAt: new Date(nowIso) }
                    }).run();
            }
            return res.json({ success: true, primaryLocale: locale, additionalLocales });
        } catch (error) {
            logger.error?.("Wkjasdka language primary save failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to save your language right now." });
        }
    });

    // --- disconnect (Render language-sync.js 332) ---------------------------
    app.delete("/api/wkjasdka-language-sync", async (req, res) => {
        setNoStore(res);
        if (!requestOriginIsAllowed(req)) {
            return res.status(403).json({ success: false, message: "Request origin is not allowed." });
        }
        const accessToken = getRequestCookie(req, LANGUAGE_SYNC_ACCESS_COOKIE);
        if (!isToken(accessToken)) {
            clearAccessCookie(res);
            return res.json({ success: true, connected: false });
        }
        try {
            await ensureSchema();
            await db.update(accountLanguageSyncSessions).set({ revokedAt: dateOf(iso(now())) })
                .where(and(eq(accountLanguageSyncSessions.tokenHash, sha256(accessToken)), isNull(accountLanguageSyncSessions.revokedAt)))
                .run();
            clearAccessCookie(res);
            return res.json({ success: true, connected: false });
        } catch (error) {
            logger.error?.("Wkjasdka language sync revoke failed:", errorName(error));
            return res.status(503).json({ success: false, message: "Unable to disconnect language sync right now." });
        }
    });
}
