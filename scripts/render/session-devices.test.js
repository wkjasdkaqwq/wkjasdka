const test = require("node:test");
const assert = require("node:assert/strict");
const { isSessionId, normalizeSessionDeviceName, MAX_DEVICE_NAME_LENGTH } = require("./session-devices");

test("accepts a UUID v4 session identifier and rejects malformed identifiers", () => {
    assert.equal(isSessionId("d9428888-122b-4e87-b8a1-1c6a7c42c2b1"), true);
    assert.equal(isSessionId("not-a-session-id"), false);
    assert.equal(isSessionId("d9428888-122b-1e87-b8a1-1c6a7c42c2b1"), false);
    assert.equal(isSessionId(null), false);
});

test("normalizes device labels and preserves Unicode names", () => {
    assert.equal(normalizeSessionDeviceName("  Work   iPhone  "), "Work iPhone");
    assert.equal(normalizeSessionDeviceName("我的手机"), "我的手机");
});

test("rejects empty, overlong and control-character device labels", () => {
    assert.equal(normalizeSessionDeviceName("  "), "");
    assert.equal(normalizeSessionDeviceName("x".repeat(MAX_DEVICE_NAME_LENGTH + 1)), "");
    assert.equal(normalizeSessionDeviceName("Phone\nName"), "");
});
