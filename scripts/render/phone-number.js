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

module.exports = {
    normalizeE164Phone,
    maskPhoneNumber,
    createPhoneChallengeId,
    generateAlphaNumericCode,
    normalizeAlphaNumericCode,
    getClientIp
};
