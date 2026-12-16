const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { generateRegistrationOptions } = require("@simplewebauthn/server");

test("generates a discoverable platform-authenticator passkey registration request", async () => {
    const options = await generateRegistrationOptions({
        rpName: "SpecialGo",
        rpID: "specialgo.net",
        userID: crypto.randomBytes(32),
        userName: "test",
        userDisplayName: "test",
        challenge: crypto.randomBytes(32),
        attestationType: "none",
        authenticatorSelection: {
            authenticatorAttachment: "platform",
            residentKey: "required",
            requireResidentKey: true,
            userVerification: "required"
        }
    });

    assert.equal(options.rp.id, "specialgo.net");
    assert.equal(options.rp.name, "SpecialGo");
    assert.equal(options.authenticatorSelection.authenticatorAttachment, "platform");
    assert.equal(options.authenticatorSelection.residentKey, "required");
    assert.equal(options.authenticatorSelection.userVerification, "required");
    assert.equal(options.attestation, "none");
    assert.match(options.challenge, /^[A-Za-z0-9_-]+$/);
    assert.match(options.user.id, /^[A-Za-z0-9_-]+$/);
});
