// Account security primitives ported 1:1 from script/render/server.js
// (lines 127-335) so hashes, HMAC domains and validation rules stay identical.
import crypto from "node:crypto";
import type { BinaryLike } from "node:crypto";
import { promisify } from "node:util";
import type { Request, Response } from "express";
import { identityName } from "../identity/identity-keys.ts";
import type { AppEnv, HmacFn } from "../types.ts";

const scryptAsync = promisify<BinaryLike, BinaryLike, number, Buffer>(crypto.scrypt);

export const PASSWORD_KEY_LENGTH = 64;
export const SESSION_TTL_MS = 64 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE_NAME = "specialgo_session";
// Cross-site hint (SameSite=None) read by /api/wkjasdka-language-sync/preferences
// so liuyanlin pages only start language sync for signed-in browsers. It holds
// no secret ("1"); a forged value only costs its own browser one SSO round trip,
// because the authorize endpoint still checks the real HttpOnly session.
export const SIGNED_IN_HINT_COOKIE_NAME = "specialgo_signed_in";
export const SESSION_HANDOFF_TTL_MS = 2 * 60 * 1000;

// phone-number.js VERIFICATION_CODE_ALPHABET / LETTERS / DIGITS
const VERIFICATION_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const VERIFICATION_CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const VERIFICATION_CODE_DIGITS = "23456789";

export function getRegistrationHmacSecret(env: AppEnv): string {
    const secret = env?.EMAIL_OTP_HMAC_SECRET;
    if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
        throw new Error("EMAIL_OTP_HMAC_SECRET must contain at least 32 bytes.");
    }
    return secret;
}

export function createHmac(env: AppEnv): HmacFn {
    const secret = getRegistrationHmacSecret(env);
    return value => crypto.createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

export function safeHexEqual(left: unknown, right: unknown): boolean {
    if (typeof left !== "string" || typeof right !== "string"
        || !/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) {
        return false;
    }
    return crypto.timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

export function hashSessionToken(token: string): string {
    return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

export function randomToken(bytes = 32): string {
    return crypto.randomBytes(bytes).toString("hex");
}

export function generateAlphaNumericCode(): string {
    const characters = [
        VERIFICATION_CODE_LETTERS[crypto.randomInt(VERIFICATION_CODE_LETTERS.length)],
        VERIFICATION_CODE_DIGITS[crypto.randomInt(VERIFICATION_CODE_DIGITS.length)]
    ];
    while (characters.length < 5) {
        characters.push(VERIFICATION_CODE_ALPHABET[crypto.randomInt(VERIFICATION_CODE_ALPHABET.length)]);
    }
    for (let index = characters.length - 1; index > 0; index -= 1) {
        const swapIndex = crypto.randomInt(index + 1);
        [characters[index], characters[swapIndex]] = [characters[swapIndex], characters[index]];
    }
    return characters.join("");
}

export async function createPasswordHash(password: string): Promise<{ salt: string; hash: string }> {
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = await scryptAsync(password, salt, PASSWORD_KEY_LENGTH);
    return { salt, hash: hash.toString("hex") };
}

export async function verifyPasswordHash(password: string, salt: unknown, expectedHex: unknown): Promise<boolean> {
    if (typeof expectedHex !== "string" || !/^[a-f0-9]{128}$/i.test(expectedHex)) return false;
    const hash = await scryptAsync(password, String(salt), PASSWORD_KEY_LENGTH);
    return crypto.timingSafeEqual(hash, Buffer.from(expectedHex, "hex"));
}

// --- validation (Render server.js 283-335) ---

export function normalizeRegistrationEmail(value: unknown): string {
    if (typeof value !== "string") return "";
    const email = value.trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
    // Stricter than Render: e-mail keys must be printable ASCII, because the D1
    // schema stores the lower-cased key verbatim (ASCII-only CHECK constraints)
    // and non-ASCII (e.g. fullwidth or IDN) addresses would be confusable keys.
    if (!/^[\x21-\x7e]+$/.test(email)) return "";
    return email;
}

export function normalizeRegistrationName(value: unknown): string {
    if (typeof value !== "string") return "";
    const name = value.trim().replace(/\s+/gu, " ");
    if (!name || name.length > 80 || /[\x00-\x1f\x7f]/u.test(name)) return "";
    return name;
}

export function normalizeRegistrationBirthDate(value: unknown, timezoneOffsetMinutes: unknown): string {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
    const timezoneOffset = Number(timezoneOffsetMinutes);
    if (!Number.isInteger(timezoneOffset) || timezoneOffset < -840 || timezoneOffset > 840) return "";
    const [year, month, day] = value.split("-").map(Number);
    if (year < 1 || month < 1 || month > 12 || day < 1) return "";
    const leapYear = year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
    const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (day > daysInMonth[month - 1]) return "";
    const today = new Date(Date.now() - timezoneOffset * 60_000).toISOString().slice(0, 10);
    return value <= today ? value : "";
}

// D1's login_users username and username_key checks require ASCII. Keep Unicode
// legal names in profile fields, but generate a compatible ASCII login name.
export function generateRegistrationUsername(firstName: string, lastName: string): string {
    const nameBase = `${firstName}${lastName}`
        .normalize("NFKD")
        .toLowerCase()
        .replace(/ß/g, "ss")
        .replace(/\p{M}/gu, "")
        .replace(/[^a-z0-9]/g, "")
        .slice(0, 48) || "user";
    const digitCount = crypto.randomInt(2, 7);
    const digits = String(crypto.randomInt(10 ** (digitCount - 1), 10 ** digitCount));
    return `${nameBase}${digits}`;
}

export function usernameIdentityKey(username: unknown): string | null {
    const identity = identityName(username);
    if (!identity) return null;
    // Generated usernames are lowercase ASCII; identity keys still use full
    // case folding for user-selected names such as "straße".
    return identity.key;
}

export function getClientIp(req: Request): string {
    return typeof req.ip === "string" && req.ip ? req.ip : "unknown";
}

// Set by src/index.ts from the original Worker request: cloudflare:node's
// httpServerHandler truncates header values at the first ", ".
export const PRESERVED_USER_AGENT_HEADER = "x-specialgo-user-agent";

export function getSessionUserAgent(req: Request): string | null {
    let value = "";
    const preserved = req.get(PRESERVED_USER_AGENT_HEADER);
    if (preserved) {
        try {
            value = decodeURIComponent(preserved);
        } catch {
            value = "";
        }
    }
    if (!value) value = req.get("User-Agent") || "";
    return value.slice(0, 512) || null;
}

export function setSessionCookie(res: Response, token: string): void {
    res.cookie(SESSION_COOKIE_NAME, token, {
        domain: ".specialgo.net",
        path: "/",
        maxAge: SESSION_TTL_MS,
        httpOnly: true,
        secure: true,
        sameSite: "lax"
    });
    res.cookie(SIGNED_IN_HINT_COOKIE_NAME, "1", {
        domain: ".specialgo.net",
        path: "/",
        maxAge: SESSION_TTL_MS,
        httpOnly: true,
        secure: true,
        sameSite: "none"
    });
}

export const ACCOUNT_GENDERS = ["male", "female", "prefer-not-to-say"];
