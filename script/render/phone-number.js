const crypto = require("crypto");
const VERIFICATION_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const VERIFICATION_CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const VERIFICATION_CODE_DIGITS = "23456789";

function normalizeE164Phone(value) {
    if (typeof value !== "string") return "";
    const phone = value.trim();
    return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : "";
}

function maskPhoneNumber(phone) {
    if (typeof phone !== "string" || !/^\+[1-9]\d{7,14}$/.test(phone)) return null;
    return `${phone.slice(0, 3)}${"•".repeat(Math.max(3, phone.length - 5))}${phone.slice(-2)}`;
}

function createPhoneChallengeId() {
    return crypto.randomBytes(24).toString("hex");
}

function generateAlphaNumericCode() {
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

function normalizeAlphaNumericCode(value) {
    if (typeof value !== "string") return "";
    const code = value.trim().toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{5}$/.test(code) || !/[A-Z]/.test(code) || !/[2-9]/.test(code)) return "";
    return code;
}

function getClientIp(req) {
    return typeof req.ip === "string" && req.ip ? req.ip : "unknown";
}

function classifyTextbeltRejection(result, status) {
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

module.exports = {
    normalizeE164Phone,
    maskPhoneNumber,
    createPhoneChallengeId,
    generateAlphaNumericCode,
    normalizeAlphaNumericCode,
    getClientIp,
    classifyTextbeltRejection
};
