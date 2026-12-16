const WEBAUTHN_RP_ID = "specialgo.net";
const WEBAUTHN_REGISTRATION_ORIGIN = "https://account.specialgo.net";
const WEBAUTHN_AUTHENTICATION_ORIGINS = [
    "https://specialgo.net",
    "https://account.specialgo.net"
];

const UPDATE_LOGIN_PASSKEY_CHALLENGE_SQL =
    "UPDATE login_totp_challenges SET selected_method='passkey', webauthn_challenge=$2 WHERE token_hash=$1 AND expires_at>NOW()";

module.exports = {
    WEBAUTHN_RP_ID,
    WEBAUTHN_REGISTRATION_ORIGIN,
    WEBAUTHN_AUTHENTICATION_ORIGINS,
    UPDATE_LOGIN_PASSKEY_CHALLENGE_SQL
};
