const crypto = require("crypto");

const COMMUNITY_ORIGIN = "https://liuyanlin.wkjasdka.net";
const COMMUNITY_URL = `${COMMUNITY_ORIGIN}/community.html`;
const COMMUNITY_SSO_CALLBACK_URL = `${COMMUNITY_ORIGIN}/community/sso/callback`;
const COMMUNITY_SSO_CLIENT_ID = "wkjasdka-community";
const CONNECT_ORIGIN = "https://connect.specialgo.net";
const CONNECT_URL = `${CONNECT_ORIGIN}/next=${encodeURIComponent(COMMUNITY_URL)}`;
const COMMUNITY_CONNECT_SSO_CALLBACK_URL = `${CONNECT_ORIGIN}/community/sso/callback`;
const COMMUNITY_CONNECT_SSO_CLIENT_ID = "wkjasdka-community-connect";
const COMMUNITY_SSO_STATE_COOKIE = "wkjasdka_community_sso_state";
const COMMUNITY_SSO_VERIFIER_COOKIE = "wkjasdka_community_sso_verifier";
const COMMUNITY_SESSION_COOKIE = "wkjasdka_community_session";
const COMMUNITY_SSO_CODE_TTL_MS = 60 * 1000;
const COMMUNITY_SESSION_TTL_MS = 64 * 24 * 60 * 60 * 1000;
const COMMUNITY_SSO_CALLBACK_PATH = "/community/sso/callback";

function s256Challenge(verifier) {
    return crypto.createHash("sha256").update(verifier, "utf8").digest("base64url");
}

function safeStringEqual(left, right) {
    if (typeof left !== "string" || typeof right !== "string") return false;
    const leftBuffer = Buffer.from(left, "utf8");
    const rightBuffer = Buffer.from(right, "utf8");
    return leftBuffer.length > 0
        && leftBuffer.length === rightBuffer.length
        && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function getRequestCookie(req, name) {
    const header = typeof req?.get === "function"
        ? req.get("Cookie") || ""
        : req?.headers?.cookie || "";
    for (const part of header.split(";")) {
        const separator = part.indexOf("=");
        if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
        return part.slice(separator + 1).trim();
    }
    return "";
}

module.exports = {
    COMMUNITY_ORIGIN,
    COMMUNITY_URL,
    COMMUNITY_SSO_CALLBACK_URL,
    COMMUNITY_SSO_CLIENT_ID,
    CONNECT_ORIGIN,
    CONNECT_URL,
    COMMUNITY_CONNECT_SSO_CALLBACK_URL,
    COMMUNITY_CONNECT_SSO_CLIENT_ID,
    COMMUNITY_SSO_STATE_COOKIE,
    COMMUNITY_SSO_VERIFIER_COOKIE,
    COMMUNITY_SESSION_COOKIE,
    COMMUNITY_SSO_CODE_TTL_MS,
    COMMUNITY_SESSION_TTL_MS,
    COMMUNITY_SSO_CALLBACK_PATH,
    s256Challenge,
    safeStringEqual,
    getRequestCookie
};
