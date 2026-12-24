// EXPERIMENT ONLY: unmounted, not production-ready. Requires Workers
// nodejs_compat for node:crypto/node:buffer; the current test Worker does not
// enable it or import this module. No account, database, ticket state or I/O.
//
// Render server.js:93-94,127-139,275-280,412-420,3227-3230,
// 3302-3305, 5391-5413, 1715-1716, 1795-1800, 1828-1839;
// community-sso.js:18-29; domain-router.js:42-50.
//
// Contract and intentional hardening:
// - Registration/bootstrap salts are 16 RANDOM BYTES; password-change salts
//   are 32 RANDOM BYTES. Both are encoded as lowercase hex, but the *text* of
//   the salt, not its hex-decoded bytes, is supplied to scrypt. Verify accepts
//   both lengths and upper/lowercase hex, without modifying the salt. Other
//   legacy salt formats are deliberately rejected: inventory and resolve them
//   before migration. Hashes are 64 bytes, decoded case-insensitively.
// - Passwords are exact strings of 1..1024 UTF-16 code units as accepted at
//   Render login; creation endpoints must separately enforce their own policy.
//   No trim, case conversion, or Unicode normalization occurs. scrypt defaults
//   are pinned to Node's N=16384, r=8, p=1, maxmem=32 MiB and keylen=64. There
//   are deliberately no options for weaker parameters or caller-supplied salt
//   on the creation paths. Never auto-fallback to a cheaper KDF.
// - Tokens are hashed as UTF-8 text, NOT decoded or lowercased. The primitive
//   accepts nonempty strings up to 1024 code units, allowing the 64-hex tokens
//   and 43-character SSO state. The request handler must validate the exact
//   token kind and perform any source-specific trimming. This limit and strict
//   format checks are intentional hardening relative to low-level Render code.
// - SSO verifiers are exactly the application's 43 base64url characters, not
//   the full range allowed by generic PKCE. No canonicalization is done.
// - HMAC key minimum is Render's 32 UTF-8 bytes, NOT proof of key entropy.
//   Provision a high-entropy secret securely, verify configuration/rotation and
//   migrate the same secret before use. Do not log or serialize it. Values are
//   hashed exactly as passed; domain prefixes/normalization belong to callers.
// - timingSafeEqual is used for equal-length, nonempty valid inputs. Invalid
//   format/length is rejected early (and length is observable); constant time
//   is not guaranteed for the whole surrounding request. Malformed hashes fail
//   closed; error messages never intentionally echo input. This is not a
//   complete authentication system or a substitute for rate limiting, atomic
//   one-time consumption, session binding, expiry, or shared ticket storage.
// - Real Worker CPU budgets/concurrency, nodejs_compat behavior, secrets and
//   legacy data compatibility remain to be verified before any integration.

import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';

const PASSWORD_KEY_LENGTH = 64;
const MAX_INPUT_LENGTH = 1024;
const SCRYPT_OPTIONS = Object.freeze({ N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 });
const HEX = /^[a-f0-9]+$/i;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function noExtraArgs(extras) {
    if (extras.length) throw new TypeError('Unexpected arguments.');
}
function requirePassword(password) {
    if (typeof password !== 'string' || password.length < 1 || password.length > MAX_INPUT_LENGTH) {
        throw new TypeError('Password must be a nonempty string of at most 1024 code units.');
    }
}
function requireSalt(salt) {
    if (typeof salt !== 'string' || (salt.length !== 32 && salt.length !== 64) || !HEX.test(salt)) {
        throw new TypeError('Password salt must be 16-byte or 32-byte hexadecimal text.');
    }
}
function isFixedHex(value, characters) {
    return typeof value === 'string' && value.length === characters && HEX.test(value);
}

// Never reject with an underlying error that could include credentials.
function scryptBytes(password, salt) {
    return new Promise((resolve, reject) => {
        try {
            crypto.scrypt(password, salt, PASSWORD_KEY_LENGTH, SCRYPT_OPTIONS, (error, result) => {
                if (error || !Buffer.isBuffer(result) || result.length !== PASSWORD_KEY_LENGTH) {
                    reject(new Error('Password derivation failed.'));
                    return;
                }
                resolve(result);
            });
        } catch (_) {
            reject(new Error('Password derivation failed.'));
        }
    });
}

export async function derivePasswordHash(password, salt, ...extras) {
    noExtraArgs(extras);
    requirePassword(password);
    requireSalt(salt);
    const bytes = await scryptBytes(password, salt);
    try { return bytes.toString('hex'); } finally { bytes.fill(0); }
}

async function newPasswordHash(password, saltBytes) {
    requirePassword(password);
    let salt;
    try { salt = crypto.randomBytes(saltBytes).toString('hex'); }
    catch (_) { throw new Error('Secure random generation failed.'); }
    return { salt, hash: await derivePasswordHash(password, salt) };
}

// Mirrors createPasswordHash for registration and bootstrap.
export async function createPasswordHash(password, ...extras) {
    noExtraArgs(extras);
    return newPasswordHash(password, 16);
}
// Mirrors /api/account/password/change's distinct salt length.
export async function createPasswordChangeHash(password, ...extras) {
    noExtraArgs(extras);
    return newPasswordHash(password, 32);
}

// Invalid password/salt arguments throw; malformed savedHash returns false.
// Callers must fail closed on exceptions and must not expose or log secrets.
export async function verifyPassword(password, salt, savedHash, ...extras) {
    noExtraArgs(extras);
    requirePassword(password);
    requireSalt(salt);
    if (!isFixedHex(savedHash, PASSWORD_KEY_LENGTH * 2)) return false;
    const candidate = await scryptBytes(password, salt);
    const expected = Buffer.from(savedHash, 'hex');
    try { return crypto.timingSafeEqual(candidate, expected); }
    finally { candidate.fill(0); expected.fill(0); }
}

// Both same-length valid comparisons invoke the platform timingSafeEqual.
export function safeHexEqual(left, right) {
    if (!isFixedHex(left, 64) || !isFixedHex(right, 64)) return false;
    return crypto.timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}
export function safeStringEqual(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string') return false;
    const a = Buffer.from(left, 'utf8');
    const b = Buffer.from(right, 'utf8');
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Used for session, handoff, SSO authorization, MFA challenge and registration
// tokens: Render generates all of these as 32 random bytes, lowercase hex.
export function generateHexToken(...extras) {
    noExtraArgs(extras);
    try { return crypto.randomBytes(32).toString('hex'); }
    catch (_) { throw new Error('Secure random generation failed.'); }
}
export const generateSessionToken = generateHexToken;
export const generateHandoffCode = generateHexToken;
export const generateSsoAuthorizationCode = generateHexToken;
export const generateCommunitySessionToken = generateHexToken;
export const generateLoginChallengeToken = generateHexToken;
export const generateRegistrationToken = generateHexToken;

// The edge router creates both SSO state and verifier this way.
export function generateSsoStateOrVerifier(...extras) {
    noExtraArgs(extras);
    try { return crypto.randomBytes(32).toString('base64url'); }
    catch (_) { throw new Error('Secure random generation failed.'); }
}
export const generateSsoState = generateSsoStateOrVerifier;
export const generateSsoVerifier = generateSsoStateOrVerifier;

export function hashSessionToken(token, ...extras) {
    noExtraArgs(extras);
    if (typeof token !== 'string' || token.length < 1 || token.length > MAX_INPUT_LENGTH) {
        throw new TypeError('Token must be a nonempty string of at most 1024 code units.');
    }
    try { return crypto.createHash('sha256').update(token, 'utf8').digest('hex'); }
    catch (_) { throw new Error('Token hashing failed.'); }
}

export function hmacRegistrationValue(value, secret, ...extras) {
    noExtraArgs(extras);
    if (typeof value !== 'string') throw new TypeError('HMAC value must be a string.');
    if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32) {
        throw new TypeError('HMAC secret must contain at least 32 UTF-8 bytes.');
    }
    try { return crypto.createHmac('sha256', secret).update(value, 'utf8').digest('hex'); }
    catch (_) { throw new Error('HMAC calculation failed.'); }
}

export function s256Challenge(verifier, ...extras) {
    noExtraArgs(extras);
    if (typeof verifier !== 'string' || verifier.length !== 43 || !BASE64URL.test(verifier)) {
        throw new TypeError('SSO verifier must be 43 base64url characters.');
    }
    try { return crypto.createHash('sha256').update(verifier, 'utf8').digest('base64url'); }
    catch (_) { throw new Error('PKCE calculation failed.'); }
}
