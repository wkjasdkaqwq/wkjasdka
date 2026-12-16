const test = require("node:test");
const assert = require("node:assert/strict");
const {
    WEBAUTHN_RP_ID,
    WEBAUTHN_REGISTRATION_ORIGIN,
    WEBAUTHN_AUTHENTICATION_ORIGINS,
    UPDATE_LOGIN_PASSKEY_CHALLENGE_SQL
} = require("./login-passkey");

test("WebAuthn accepts the account center registration origin and both first-party sign-in origins", () => {
    assert.equal(WEBAUTHN_RP_ID, "specialgo.net");
    assert.equal(WEBAUTHN_REGISTRATION_ORIGIN, "https://account.specialgo.net");
    assert.deepEqual(WEBAUTHN_AUTHENTICATION_ORIGINS, [
        "https://specialgo.net",
        "https://account.specialgo.net"
    ]);
});

test("login passkey challenges select passkey verification before assertion validation", () => {
    assert.match(UPDATE_LOGIN_PASSKEY_CHALLENGE_SQL, /selected_method\s*=\s*'passkey'/i);
    assert.match(UPDATE_LOGIN_PASSKEY_CHALLENGE_SQL, /webauthn_challenge\s*=\s*\$2/i);
});
