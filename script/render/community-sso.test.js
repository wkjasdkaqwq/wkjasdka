const test = require("node:test");
const assert = require("node:assert/strict");
const {
    s256Challenge,
    safeStringEqual,
    getRequestCookie,
    COMMUNITY_SSO_CALLBACK_URL,
    COMMUNITY_CONNECT_SSO_CALLBACK_URL,
    COMMUNITY_CONNECT_SSO_CLIENT_ID,
    CONNECT_URL
} = require("./community-sso");

test("s256Challenge produces the RFC 7636 S256 challenge", () => {
    assert.equal(
        s256Challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
});

test("safeStringEqual accepts equal non-empty strings and rejects mismatches", () => {
    assert.equal(safeStringEqual("state-value", "state-value"), true);
    assert.equal(safeStringEqual("state-value", "state-valuE"), false);
    assert.equal(safeStringEqual("a", "longer"), false);
    assert.equal(safeStringEqual("", ""), false);
    assert.equal(safeStringEqual(undefined, "value"), false);
});

test("getRequestCookie reads a named cookie without splitting its value at equals signs", () => {
    const req = { get: name => name === "Cookie" ? "other=one; token=abc==; tail=three" : "" };
    assert.equal(getRequestCookie(req, "token"), "abc==");
    assert.equal(getRequestCookie(req, "missing"), "");
});

test("getRequestCookie supports the raw Node cookie header", () => {
    assert.equal(
        getRequestCookie({ headers: { cookie: "wkjasdka_community_session=0123abcd" } }, "wkjasdka_community_session"),
        "0123abcd"
    );
});

test("connect SSO uses a dedicated fixed callback without changing Community SSO", () => {
    assert.equal(COMMUNITY_SSO_CALLBACK_URL, "https://liuyanlin.wkjasdka.net/community/sso/callback");
    assert.equal(CONNECT_URL, "https://connect.specialgo.net/next=https%3A%2F%2Fliuyanlin.wkjasdka.net%2Fcommunity.html");
    assert.equal(COMMUNITY_CONNECT_SSO_CALLBACK_URL, "https://connect.specialgo.net/community/sso/callback");
    assert.equal(COMMUNITY_CONNECT_SSO_CLIENT_ID, "wkjasdka-community-connect");
    assert.notEqual(COMMUNITY_CONNECT_SSO_CALLBACK_URL, COMMUNITY_SSO_CALLBACK_URL);
});
