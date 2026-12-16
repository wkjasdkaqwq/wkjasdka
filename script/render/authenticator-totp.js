const crypto = require("node:crypto");

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const BASE32_LOOKUP = new Map([...BASE32_ALPHABET].map((character, index) => [character, index]));

function encodeBase32(bytes) {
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

function decodeBase32(secret) {
    if (typeof secret !== "string" || secret.length === 0 || !/^[A-Z2-7]+$/.test(secret)) {
        throw new TypeError("secret must be a non-empty, unpadded uppercase Base32 string");
    }

    const remainder = secret.length % 8;
    if (![0, 2, 4, 5, 7].includes(remainder)) {
        throw new TypeError("secret has an invalid Base32 length");
    }

    const output = [];
    let accumulator = 0;
    let bits = 0;
    for (const character of secret) {
        accumulator = (accumulator << 5) | BASE32_LOOKUP.get(character);
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            output.push((accumulator >>> bits) & 0xff);
        }
        accumulator &= (1 << bits) - 1;
    }

    // 未使用的尾部位必须为零，确保输入为规范 Base32 编码。
    if (accumulator !== 0) throw new TypeError("secret has non-zero unused Base32 bits");
    return Buffer.from(output);
}

function validateDigits(digits) {
    if (digits !== 6 && digits !== 8) throw new RangeError("digits must be 6 or 8");
}

function validatePeriod(period) {
    if (!Number.isSafeInteger(period) || period <= 0) throw new RangeError("period must be a positive integer");
}

function timestampToStep(timestamp, period) {
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp) || timestamp < 0) {
        throw new RangeError("timestamp must be a finite, non-negative millisecond value");
    }
    const step = Math.floor(timestamp / (period * 1000));
    if (!Number.isSafeInteger(step)) throw new RangeError("timestamp is outside the supported range");
    return step;
}

function generateSecret(bytes = 20) {
    if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new RangeError("bytes must be a positive integer");
    return encodeBase32(crypto.randomBytes(bytes));
}

function buildOtpAuthUri({ issuer, accountName, secret, digits = 6, period = 30 } = {}) {
    if (typeof issuer !== "string" || issuer.length === 0) throw new TypeError("issuer must be a non-empty string");
    if (typeof accountName !== "string" || accountName.length === 0) throw new TypeError("accountName must be a non-empty string");
    decodeBase32(secret);
    validateDigits(digits);
    validatePeriod(period);

    const label = encodeURIComponent(`${issuer}:${accountName}`);
    const parameters = new URLSearchParams({
        secret,
        issuer,
        algorithm: "SHA1",
        digits: String(digits),
        period: String(period)
    });
    return `otpauth://totp/${label}?${parameters.toString()}`;
}

function codeForStep(secretBytes, step, digits) {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const digest = crypto.createHmac("sha1", secretBytes).update(counter).digest();
    const offset = digest[digest.length - 1] & 0x0f;
    const binary = ((digest[offset] & 0x7f) << 24)
        | ((digest[offset + 1] & 0xff) << 16)
        | ((digest[offset + 2] & 0xff) << 8)
        | (digest[offset + 3] & 0xff);
    const modulus = 10 ** digits;
    return String(binary % modulus).padStart(digits, "0");
}

function generateTotpCode(secret, timestamp = Date.now(), digits = 6) {
    const secretBytes = decodeBase32(secret);
    validateDigits(digits);
    const step = timestampToStep(timestamp, 30);
    return codeForStep(secretBytes, step, digits);
}

function findMatchingTotpStep(secret, code, timestamp = Date.now(), window = 1) {
    const secretBytes = decodeBase32(secret);
    if (typeof code !== "string" || !/^\d+$/.test(code) || (code.length !== 6 && code.length !== 8)) {
        throw new TypeError("code must contain exactly 6 or 8 digits");
    }
    if (!Number.isSafeInteger(window) || window < 0) throw new RangeError("window must be a non-negative integer");

    const currentStep = timestampToStep(timestamp, 30);
    const lowerStep = Math.max(0, currentStep - window);
    const upperStep = currentStep + window;
    if (!Number.isSafeInteger(upperStep)) throw new RangeError("timestamp and window are outside the supported range");

    const supplied = Buffer.from(code, "ascii");
    let matchedStep = null;
    for (let step = lowerStep; step <= upperStep; step += 1) {
        const expected = Buffer.from(codeForStep(secretBytes, step, code.length), "ascii");
        if (crypto.timingSafeEqual(supplied, expected)) matchedStep = step;
    }
    return matchedStep;
}

module.exports = {
    generateSecret,
    buildOtpAuthUri,
    generateTotpCode,
    findMatchingTotpStep
};
