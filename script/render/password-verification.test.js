const test = require("node:test");
const assert = require("node:assert/strict");
const { PasswordVerificationTickets } = require("./password-verification");

function createTickets(overrides = {}) {
    let now = 1_000;
    let tokenNumber = 0;
    const service = new PasswordVerificationTickets({
        ttlMs: 500,
        now: () => now,
        createToken: () => (++tokenNumber).toString(16).padStart(64, "0"),
        ...overrides
    });
    return { service, setTime: value => { now = value; } };
}

test("issues a ticket that is bound to its login session", () => {
    const { service } = createTickets();
    const ticket = service.issue("session-hash-a");

    assert.match(ticket, /^[a-f0-9]{64}$/);
    assert.equal(service.consume(ticket, "session-hash-b"), false);
    assert.equal(service.consume(ticket, "session-hash-a"), true);
});

test("verification tickets can only be consumed once", () => {
    const { service } = createTickets();
    const ticket = service.issue("session-hash-a");

    assert.equal(service.consume(ticket, "session-hash-a"), true);
    assert.equal(service.consume(ticket, "session-hash-a"), false);
});

test("expires tickets and replaces older tickets issued to the same session", () => {
    const { service, setTime } = createTickets();
    const oldTicket = service.issue("session-hash-a");
    const newTicket = service.issue("session-hash-a");

    assert.equal(service.consume(oldTicket, "session-hash-a"), false);
    assert.equal(service.consume(newTicket, "session-hash-a"), true);

    const expiringTicket = service.issue("session-hash-a");
    setTime(1_500);
    assert.equal(service.consume(expiringTicket, "session-hash-a"), false);
});

test("rejects malformed ticket inputs", () => {
    const { service } = createTickets();
    assert.equal(service.consume("not-a-ticket", "session-hash-a"), false);
    assert.equal(service.consume("0".repeat(64), ""), false);
});
