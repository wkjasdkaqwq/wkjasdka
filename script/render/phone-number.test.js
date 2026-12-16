const test = require("node:test");
const assert = require("node:assert/strict");
const {
    normalizeE164Phone,
    maskPhoneNumber,
    createPhoneChallengeId,
    generateAlphaNumericCode,
    normalizeAlphaNumericCode,
    classifyTextbeltRejection
} = require("./phone-number");

test("accepts only E.164 phone numbers with 8 to 15 digits", () => {
    assert.equal(normalizeE164Phone("+14155552671"), "+14155552671");
    for (const invalid of ["4155552671", "+012345678", "+1234567", "+1234567890123456", "+1 4155552671"]) {
        assert.equal(normalizeE164Phone(invalid), "");
    }
});

test("masks phone numbers and generates opaque phone challenge ids", () => {
    const mask = maskPhoneNumber("+14155552671");
    assert.match(mask, /^\+14•+71$/);
    const id = createPhoneChallengeId();
    assert.match(id, /^[a-f0-9]{48}$/);
    assert.notEqual(id, createPhoneChallengeId());
});

test("generates the same five-character alphanumeric codes used by email verification", () => {
    for (let index = 0; index < 100; index += 1) {
        const code = generateAlphaNumericCode();
        assert.match(code, /^[A-HJ-NP-Z2-9]{5}$/);
        assert.match(code, /[A-Z]/);
        assert.match(code, /[2-9]/);
    }
});

test("normalizes valid alphanumeric codes and rejects malformed values", () => {
    assert.equal(normalizeAlphaNumericCode("ab3cd"), "AB3CD");
    for (const invalid of ["", "12345", "ABCDE", "AB1CD", "ABO2D", "ABC-2", "ABCDE6"]) {
        assert.equal(normalizeAlphaNumericCode(invalid), "");
    }
});

test("classifies provider rejections without returning raw provider messages", () => {
    assert.equal(classifyTextbeltRejection({ error: "Out of quota" }, 200), "quota_or_credit");
    assert.equal(classifyTextbeltRejection({ error: "Invalid API key" }, 200), "authentication");
    assert.equal(classifyTextbeltRejection({ error: "Invalid API key or no quota remaining" }, 200), "authentication_or_quota");
    assert.equal(classifyTextbeltRejection({ error: "Incomplete request" }, 400), "invalid_request");
    assert.equal(classifyTextbeltRejection({ error: "Too many requests" }, 429), "rate_limit");
    assert.equal(classifyTextbeltRejection({ error: "Phone number rejected" }, 200), "destination");
    assert.equal(classifyTextbeltRejection({}, 503), "provider_server");
    assert.equal(classifyTextbeltRejection({ error: "Unexpected private detail" }, 200), "other_rejection");
    assert.equal(classifyTextbeltRejection(null, 200), "other_rejection");
});
