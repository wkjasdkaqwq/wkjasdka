const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeE164Phone, maskPhoneNumber, createOtpUserId } = require("./phone-number");

test("accepts only E.164 phone numbers with 8 to 15 digits", () => {
    assert.equal(normalizeE164Phone("+14155552671"), "+14155552671");
    for (const invalid of ["4155552671", "+012345678", "+1234567", "+1234567890123456", "+1 4155552671"]) {
        assert.equal(normalizeE164Phone(invalid), "");
    }
});

test("masks phone numbers and generates opaque provider user ids", () => {
    const mask = maskPhoneNumber("+14155552671");
    assert.match(mask, /^\+14•+71$/);
    const id = createOtpUserId();
    assert.match(id, /^[a-f0-9]{48}$/);
    assert.notEqual(id, createOtpUserId());
});
