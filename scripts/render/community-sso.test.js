const test = require("node:test");
const assert = require("node:assert/strict");
const {
    s256Challenge,
    safeStringEqual,
    getRequestCookie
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
