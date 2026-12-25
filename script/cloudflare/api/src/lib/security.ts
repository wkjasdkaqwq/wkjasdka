// Account security primitives ported 1:1 from Render:
//   authenticator-totp.js, phone-number.js, session-devices.js and the crypto
//   helpers in server.js (141-281). Key derivation, AES-GCM AAD strings, HMAC
//   domains and the Base32/TOTP implementation are identical so secrets
//   encrypted on Render decrypt unchanged on the Worker.
import crypto from "node:crypto";
import type { Request, Response } from "express";
import { getRegistrationHmacSecret, SIGNED_IN_HINT_COOKIE_NAME } from "./account-security.ts";
import type { AppEnv } from "../types.ts";

export const PASSWORD_VERIFY_WINDOW_MS = 15 * 60 * 1000;
export const PASSWORD_VERIFY_MAX_FAILURES = 5;
export const PASSWORD_VERIFICATION_TICKET_TTL_MS = 60 * 1000;
export const RECENT_SECURITY_VERIFICATION_TTL_MS = 10 * 60 * 1000;
export const AUTHENTICATOR_SETUP_TTL_MS = 10 * 60 * 1000;
export const LOGIN_TOTP_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const LOGIN_CODE_TTL_MS = 5 * 60 * 1000;
export const AUTHENTICATOR_ATTEMPT_LIMIT = 5;
export const AUTHENTICATOR_ACCOUNT_ATTEMPT_LIMIT = 5;
export const AUTHENTICATOR_FAILURE_WINDOW_MS = 15 * 60 * 1000;
export const WEBAUTHN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const LOGIN_SEND_PER_HOUR = 5;
export const LOGIN_SEND_PER_IP_PER_HOUR = 20;
export const LOGIN_SEND_COOLDOWN_MS = 60_000;
export const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_FAILURE_MAX_PER_ACCOUNT = 5;
export const LOGIN_FAILURE_MAX_PER_IP = 20;
export const SESSION_COOKIE_DOMAIN = ".specialgo.net";

export const iso = (ms: number): string => new Date(ms).toISOString();

// --- encryption (server.js 141-211) ---

export interface EncryptedAesGcm {
    ciphertext: string;
    iv: string;
    tag: string;
}

export interface EncryptedSecurityFields {
    secret_iv?: string | null;
    code_iv?: string | null;
    secret_tag?: string | null;
    code_tag?: string | null;
    secret_ciphertext?: string | null;
    code_ciphertext?: string | null;
}

function deriveKey(env: AppEnv, info: string): Buffer {
    return Buffer.from(crypto.hkdfSync(
        "sha256",
        Buffer.from(getRegistrationHmacSecret(env), "utf8"),
        Buffer.from("specialgo-account-security", "utf8"),
        Buffer.from(info, "utf8"),
        32
    ));
}

function encryptAesGcm(key: Buffer, aad: string, plaintext: string): EncryptedAesGcm {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(aad, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return { ciphertext: ciphertext.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

function decryptAesGcm(key: Buffer, aad: string, row: EncryptedSecurityFields): string {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from((row.secret_iv ?? row.code_iv)!, "base64"));
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(Buffer.from((row.secret_tag ?? row.code_tag)!, "base64"));
    return Buffer.concat([
        decipher.update(Buffer.from((row.secret_ciphertext ?? row.code_ciphertext)!, "base64")),
        decipher.final()
    ]).toString("utf8");
}

export function encryptAuthenticatorSecret(env: AppEnv, secret: string): EncryptedAesGcm {
    return encryptAesGcm(deriveKey(env, "totp-secret-encryption-v1"), "account_totp.secret.v1", secret);
}

export function decryptAuthenticatorSecret(env: AppEnv, row: EncryptedSecurityFields): string {
    return decryptAesGcm(deriveKey(env, "totp-secret-encryption-v1"), "account_totp.secret.v1", row);
}

export function encryptRecoveryCode(env: AppEnv, code: string): EncryptedAesGcm {
    return encryptAesGcm(deriveKey(env, "recovery-code-encryption-v1"), "account_recovery_codes.code.v1", code);
}

export function decryptRecoveryCode(env: AppEnv, row: EncryptedSecurityFields): string {
    return decryptAesGcm(deriveKey(env, "recovery-code-encryption-v1"), "account_recovery_codes.code.v1", row);
}

// --- TOTP (authenticator-totp.js) ---

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const BASE32_LOOKUP = new Map([...BASE32_ALPHABET].map((character, index) => [character, index]));

function encodeBase32(bytes: Uint8Array): string {
    let output = "";
    let accumulator = 0;
    let bits = 0;
    for (const byte of bytes) {
        accumulator = (accumulator << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            output += BASE32_ALPHABET[(accumulator >>> bits) & 31];
        }
        accumulator &= (1 << bits) - 1;
    }
    if (bits > 0) output += BASE32_ALPHABET[(accumulator << (5 - bits)) & 31];
    return output;
}

function decodeBase32(secret: unknown): Buffer {
    if (typeof secret !== "string" || secret.length === 0 || !/^[A-Z2-7]+$/.test(secret)) {
        throw new TypeError("secret must be a non-empty, unpadded uppercase Base32 string");
    }
    const remainder = secret.length % 8;
    if (![0, 2, 4, 5, 7].includes(remainder)) throw new TypeError("secret has an invalid Base32 length");
    const output = [];
    let accumulator = 0;
    let bits = 0;
    for (const character of secret) {
        accumulator = (accumulator << 5) | BASE32_LOOKUP.get(character)!;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            output.push((accumulator >>> bits) & 0xff);
        }
        accumulator &= (1 << bits) - 1;
    }
    if (accumulator !== 0) throw new TypeError("secret has non-zero unused Base32 bits");
    return Buffer.from(output);
}

export function generateTotpSecret(bytes = 20): string {
    return encodeBase32(crypto.randomBytes(bytes));
}

export function buildOtpAuthUri({
    issuer,
    accountName,
    secret,
    digits = 6,
    period = 30
}: {
    issuer?: unknown;
    accountName?: unknown;
    secret?: unknown;
    digits?: string | number;
    period?: string | number;
} = {}): string {
    if (typeof issuer !== "string" || issuer.length === 0) throw new TypeError("issuer must be a non-empty string");
    if (typeof accountName !== "string" || accountName.length === 0) throw new TypeError("accountName must be a non-empty string");
    decodeBase32(secret);
    const label = encodeURIComponent(`${issuer}:${accountName}`);
    const parameters = new URLSearchParams({
        secret: String(secret), issuer, algorithm: "SHA1", digits: String(digits), period: String(period)
    });
    return `otpauth://totp/${label}?${parameters.toString()}`;
}

function codeForStep(secretBytes: Buffer, step: number, digits: number): string {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const digest = crypto.createHmac("sha1", secretBytes).update(counter).digest();
    const offset = digest[digest.length - 1] & 0x0f;
    const binary = ((digest[offset] & 0x7f) << 24)
        | ((digest[offset + 1] & 0xff) << 16)
        | ((digest[offset + 2] & 0xff) << 8)
        | (digest[offset + 3] & 0xff);
    return String(binary % (10 ** digits)).padStart(digits, "0");
}

export function generateTotpCode(secret: string, timestamp = Date.now(), digits = 6): string {
    return codeForStep(decodeBase32(secret), Math.floor(timestamp / 30000), digits);
}

export function findMatchingTotpStep(secret: string, code: unknown, timestamp = Date.now(), window = 1): number | null {
    const secretBytes = decodeBase32(secret);
    if (typeof code !== "string" || !/^\d+$/.test(code) || (code.length !== 6 && code.length !== 8)) {
        throw new TypeError("code must contain exactly 6 or 8 digits");
    }
    const currentStep = Math.floor(timestamp / 30000);
    const supplied = Buffer.from(code, "ascii");
    let matchedStep = null;
    for (let step = Math.max(0, currentStep - window); step <= currentStep + window; step += 1) {
        const expected = Buffer.from(codeForStep(secretBytes, step, code.length), "ascii");
        if (crypto.timingSafeEqual(supplied, expected)) matchedStep = step;
    }
    return matchedStep;
}

export function normalizeAuthenticatorCode(value: unknown): string {
    if (typeof value !== "string") return "";
    const code = value.trim();
    return /^\d{6}$/.test(code) ? code : "";
}

// --- recovery codes (server.js 257-273) ---

const RECOVERY_CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
export const RECOVERY_CODE_COUNT = 10;

export function normalizeRecoveryCode(value: unknown): string {
    if (typeof value !== "string") return "";
    const compact = value.trim().toUpperCase().replaceAll("-", "");
    return /^[A-Z0-9]{12}$/.test(compact) ? compact : "";
}

export function generateRecoveryCode(): string {
    const compact = Array.from({ length: 12 }, () => RECOVERY_CODE_ALPHABET[crypto.randomInt(RECOVERY_CODE_ALPHABET.length)]).join("");
    return compact.match(/.{4}/g)!.join("-");
}

// Render: `account-recovery-code:${username.toLowerCase()}:${code}`. Kept
// exactly (JS toLowerCase on the display username) so hashes written on Render
// verify unchanged after the data migration.
export function recoveryCodeHmacValue(username: unknown, code: string): string {
    return `account-recovery-code:${String(username).toLowerCase()}:${code}`;
}

// --- device names (session-devices.js) ---

const SESSION_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export const MAX_DEVICE_NAME_LENGTH = 48;

export function isSessionId(value: unknown): boolean {
    return typeof value === "string" && SESSION_ID_PATTERN.test(value);
}

export function normalizeSessionDeviceName(value: unknown): string {
    if (typeof value !== "string" || /[\u0000-\u001f\u007f-\u009f]/u.test(value)) return "";
    const name = value.trim().replace(/\s+/gu, " ");
    const length = Array.from(name).length;
    if (!length || length > MAX_DEVICE_NAME_LENGTH) return "";
    return name;
}

// --- phone numbers (phone-number.js) ---

export function normalizeE164Phone(value: unknown): string {
    if (typeof value !== "string") return "";
    const phone = value.trim();
    return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : "";
}

export function maskPhoneNumber(phone: unknown): string | null {
    if (typeof phone !== "string" || !/^\+[1-9]\d{7,14}$/.test(phone)) return null;
    return `${phone.slice(0, 3)}${"•".repeat(Math.max(3, phone.length - 5))}${phone.slice(-2)}`;
}

export function createPhoneChallengeId(): string {
    return crypto.randomBytes(24).toString("hex");
}

export function normalizeAlphaNumericCode(value: unknown): string {
    if (typeof value !== "string") return "";
    const code = value.trim().toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{5}$/.test(code) || !/[A-Z]/.test(code) || !/[2-9]/.test(code)) return "";
    return code;
}

export type TextbeltRejectionReason =
    | "authentication_or_quota"
    | "quota_or_credit"
    | "authentication"
    | "invalid_request"
    | "rate_limit"
    | "destination"
    | "authentication_or_access"
    | "provider_server"
    | "other_rejection"
    | "timeout"
    | "network_or_request";

export type TextbeltSmsResult =
    | { ok: true; status: number }
    | { ok: false; status: number; reason: TextbeltRejectionReason };

export interface TextbeltResponse {
    success?: unknown;
    error?: unknown;
}

export function classifyTextbeltRejection(result: TextbeltResponse | null | undefined, status: number): TextbeltRejectionReason {
    const message = typeof result?.error === "string" ? result.error.toLowerCase() : "";
    const quota = /quota|credit|balance|insufficient funds/.test(message);
    const authentication = /invalid.{0,20}key|key.{0,20}invalid|key.{0,20}expired|unauthori[sz]ed|authentication/.test(message);
    if (quota && authentication) return "authentication_or_quota";
    if (quota) return "quota_or_credit";
    if (authentication) return "authentication";
    if (/incomplete request|missing.{0,20}(phone|message|key)/.test(message)) return "invalid_request";
    if (/rate.limit|too many|throttl/.test(message) || status === 429) return "rate_limit";
    if (/country|region|destination|phone|number|carrier|voip/.test(message)) return "destination";
    if (status === 401 || status === 403) return "authentication_or_access";
    if (status >= 500 && status <= 599) return "provider_server";
    return "other_rejection";
}

function isErrorPropertyRecord(error: unknown): error is { name?: unknown; message?: unknown } {
    return (typeof error === "object" && error !== null) || typeof error === "function";
}

function errorProperty(error: unknown, key: "name" | "message"): unknown {
    if (isErrorPropertyRecord(error)) {
        return key in error ? error[key] : undefined;
    }
    return undefined;
}

// Textbelt sender (server.js 3534 etc.). The base URL is overridable only so
// local/workerd tests can point at a mock; production leaves it unset.
export async function sendTextbeltSms(
    env: AppEnv,
    fetchImpl: typeof fetch,
    { phone, message, apiKey }: { phone: string; message: string; apiKey: string }
): Promise<TextbeltSmsResult> {
    const base = ((env?.TEXTBELT_BASE_URL || "").trim() || "https://textbelt.com").replace(/\/+$/, "");
    const body = new URLSearchParams({ phone, message, key: apiKey });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
        const response = await fetchImpl(`${base}/text`, {
            method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body, signal: controller.signal
        });
        let result: TextbeltResponse | null = null;
        try { result = await response.json<TextbeltResponse>(); } catch { /* non-JSON */ }
        if (!response.ok || result?.success !== true) {
            return { ok: false, status: response.status, reason: classifyTextbeltRejection(result, response.status) };
        }
        return { ok: true, status: response.status };
    } catch (error) {
        return { ok: false, status: 0, reason: errorProperty(error, "name") === "AbortError" ? "timeout" : "network_or_request" };
    } finally {
        clearTimeout(timeout);
    }
}

// --- cookies (server.js 437-450) ---

export function clearSessionCookie(res: Response, sessionCookieName: string): void {
    res.clearCookie(sessionCookieName, {
        domain: SESSION_COOKIE_DOMAIN,
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "lax"
    });
    res.clearCookie(SIGNED_IN_HINT_COOKIE_NAME, {
        domain: SESSION_COOKIE_DOMAIN,
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "none"
    });
}

export function readCookie(req: Request, name: string): string {
    const header = req.get("Cookie") || "";
    for (const part of header.split(";")) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        if (part.slice(0, index).trim() === name) {
            try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return ""; }
        }
    }
    return "";
}

export function getSessionCookieToken(req: Request, sessionCookieName: string): string {
    const value = readCookie(req, sessionCookieName);
    return /^[a-f0-9]{64}$/i.test(value) ? value : "";
}
