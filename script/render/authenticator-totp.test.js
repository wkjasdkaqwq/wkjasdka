const test = require("node:test");
const assert = require("node:assert/strict");
const {
    generateSecret,
    buildOtpAuthUri,
    generateTotpCode,
    findMatchingTotpStep
} = require("./authenticator-totp");

const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

function decodeBase32ForTest(encoded) {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let accumulator = 0;
    let bits = 0;
    const bytes = [];
    for (const character of encoded) {
        accumulator = (accumulator << 5) | alphabet.indexOf(character);
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            bytes.push((accumulator >>> bits) & 0xff);
        }
        accumulator &= (1 << bits) - 1;
    }
    return Buffer.from(bytes);
}

test("matches RFC 6238 SHA1 eight-digit test vectors", () => {
    const vectors = [
        [59, "94287082"],
        [1111111109, "07081804"],
        [1111111111, "14050471"],
        [1234567890, "89005924"],
        [2000000000, "69279037"]
    ];

    for (const [seconds, expected] of vectors) {
        assert.equal(generateTotpCode(RFC_SECRET, seconds * 1000, 8), expected);
    }
});

test("generates unpadded uppercase RFC 4648 Base32 secrets that decode to requested bytes", () => {
    for (const byteLength of [1, 7, 20, 32]) {
        const secret = generateSecret(byteLength);
        assert.match(secret, /^[A-Z2-7]+$/);
        assert.equal(secret.includes("="), false);
        assert.equal(decodeBase32ForTest(secret).length, byteLength);
    }
    assert.notEqual(generateSecret(), generateSecret());
});

test("generates six-digit codes by default and accepts only codes in the configured window", () => {
    const timestamp = 1700000000000;
    const currentStep = Math.floor(timestamp / 30000);
    const currentCode = generateTotpCode(RFC_SECRET, timestamp);
    const previousCode = generateTotpCode(RFC_SECRET, (currentStep - 1) * 30000);
    const outsideCode = generateTotpCode(RFC_SECRET, (currentStep - 2) * 30000);

    assert.match(currentCode, /^\d{6}$/);
    assert.equal(findMatchingTotpStep(RFC_SECRET, currentCode, timestamp), currentStep);
    assert.equal(findMatchingTotpStep(RFC_SECRET, previousCode, timestamp), currentStep - 1);
    assert.equal(findMatchingTotpStep(RFC_SECRET, outsideCode, timestamp), null);
});

test("builds a compatible otpauth URI with encoded issuer and account label", () => {
    const uri = buildOtpAuthUri({
        issuer: "Example & Co",
        accountName: "alice+work@example.com/東京",
        secret: RFC_SECRET
    });
    const parsed = new URL(uri);

    assert.equal(parsed.protocol, "otpauth:");
    assert.equal(parsed.hostname, "totp");
    assert.equal(decodeURIComponent(parsed.pathname.slice(1)), "Example & Co:alice+work@example.com/東京");
    assert.equal(parsed.searchParams.get("secret"), RFC_SECRET);
    assert.equal(parsed.searchParams.get("issuer"), "Example & Co");
    assert.equal(parsed.searchParams.get("algorithm"), "SHA1");
    assert.equal(parsed.searchParams.get("digits"), "6");
    assert.equal(parsed.searchParams.get("period"), "30");

    const customized = new URL(buildOtpAuthUri({ issuer: "Issuer", accountName: "name", secret: RFC_SECRET, digits: 8, period: 45 }));
    assert.equal(customized.searchParams.get("digits"), "8");
    assert.equal(customized.searchParams.get("period"), "45");
});

test("rejects malformed Base32, options, timestamps, and OTP values", () => {
    for (const secret of ["", "abcd", "ABC=", "A", "ABC", "MZ"]) {
        assert.throws(() => generateTotpCode(secret, 0));
    }
    assert.throws(() => generateSecret(0));
    assert.throws(() => generateSecret(1.5));
    assert.throws(() => generateTotpCode(RFC_SECRET, 0, 7));
    assert.throws(() => generateTotpCode(RFC_SECRET, -1));
    assert.throws(() => generateTotpCode(RFC_SECRET, Number.NaN));

    for (const options of [
        { issuer: "", accountName: "name", secret: RFC_SECRET },
        { issuer: "issuer", accountName: "", secret: RFC_SECRET },
        { issuer: "issuer", accountName: "name", secret: "ABC=" },
        { issuer: "issuer", accountName: "name", secret: RFC_SECRET, digits: 7 },
        { issuer: "issuer", accountName: "name", secret: RFC_SECRET, period: 0 },
        { issuer: "issuer", accountName: "name", secret: RFC_SECRET, period: 1.5 }
    ]) {
        assert.throws(() => buildOtpAuthUri(options));
    }

    for (const code of ["12345", "1234567", "12a456", " 123456"]) {
        assert.throws(() => findMatchingTotpStep(RFC_SECRET, code, 0));
    }
    assert.throws(() => findMatchingTotpStep(RFC_SECRET, "123456", 0, -1));
});
