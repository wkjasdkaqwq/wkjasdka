const test = require("node:test");
const assert = require("node:assert/strict");
const { RecentSecurityVerifications } = require("./recent-security-verification");

function createVerifications(overrides = {}) {
    let now = 1_000;
    const service = new RecentSecurityVerifications({
        ttlMs: 500,
        now: () => now,
        ...overrides
    });
    return { service, setTime: value => { now = value; } };
}

test("records verification for only the matching login session", () => {
    const { service } = createVerifications();
    service.mark("session-hash-a");
    assert.equal(service.has("session-hash-a"), true);
    assert.equal(service.has("session-hash-b"), false);
});

test("expires recent verification after its time window", () => {
    const { service, setTime } = createVerifications();
    service.mark("session-hash-a");
    setTime(1_500);
    assert.equal(service.has("session-hash-a"), false);
});

test("refreshes the verification window when a session is verified again", () => {
    const { service, setTime } = createVerifications();
    service.mark("session-hash-a");
    setTime(1_400);
    service.mark("session-hash-a");
    setTime(1_800);
    assert.equal(service.has("session-hash-a"), true);
});

test("rejects missing session hashes", () => {
    const { service } = createVerifications();
    assert.equal(service.has(""), false);
    assert.equal(service.has(null), false);
    assert.throws(() => service.mark(""), /session token hash is required/i);
});
