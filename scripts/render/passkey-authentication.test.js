const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { generateAuthenticationOptions } = require("@simplewebauthn/server");

test("generates a passkey assertion request restricted to registered credentials", async () => {
    const credentialId = crypto.randomBytes(32).toString("base64url");
    const options = await generateAuthenticationOptions({
        rpID: "specialgo.net",
        challenge: crypto.randomBytes(32),
        timeout: 120_000,
        userVerification: "required",
        allowCredentials: [{
            id: credentialId,
            transports: ["internal"]
        }]
    });

    assert.equal(options.rpId, "specialgo.net");
    assert.equal(options.userVerification, "required");
    assert.equal(options.allowCredentials.length, 1);
    assert.equal(options.allowCredentials[0].id, credentialId);
    assert.equal(options.allowCredentials[0].type, "public-key");
    assert.deepEqual(options.allowCredentials[0].transports, ["internal"]);
    assert.match(options.challenge, /^[A-Za-z0-9_-]+$/);
});
