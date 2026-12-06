const crypto = require("crypto");

const DEFAULT_TTL_MS = 60 * 1000;
const MAX_TICKETS = 10_000;
const TICKET_PATTERN = /^[a-f0-9]{64}$/i;

class PasswordVerificationTickets {
    constructor({ ttlMs = DEFAULT_TTL_MS, now = Date.now, createToken = () => crypto.randomBytes(32).toString("hex") } = {}) {
        this.ttlMs = ttlMs;
        this.now = now;
        this.createToken = createToken;
        this.tickets = new Map();
    }

    removeExpired(now = this.now()) {
        for (const [ticket, record] of this.tickets) {
            if (record.expiresAt <= now) this.tickets.delete(ticket);
        }
    }

    issue(sessionTokenHash) {
        if (typeof sessionTokenHash !== "string" || !sessionTokenHash) {
            throw new TypeError("A session token hash is required to issue a verification ticket.");
        }
        const now = this.now();
        this.removeExpired(now);
        for (const [ticket, record] of this.tickets) {
            if (record.sessionTokenHash === sessionTokenHash) this.tickets.delete(ticket);
        }
        while (this.tickets.size >= MAX_TICKETS) {
            this.tickets.delete(this.tickets.keys().next().value);
        }

        let ticket = this.createToken();
        while (!TICKET_PATTERN.test(ticket) || this.tickets.has(ticket)) ticket = this.createToken();
        this.tickets.set(ticket, { sessionTokenHash, expiresAt: now + this.ttlMs });
        return ticket;
    }

    consume(ticket, sessionTokenHash) {
        if (typeof ticket !== "string" || !TICKET_PATTERN.test(ticket)
            || typeof sessionTokenHash !== "string" || !sessionTokenHash) return false;
        const now = this.now();
        this.removeExpired(now);
        const record = this.tickets.get(ticket);
        if (!record || record.sessionTokenHash !== sessionTokenHash) return false;
        this.tickets.delete(ticket);
        return true;
    }
}

module.exports = { PasswordVerificationTickets, DEFAULT_TTL_MS };
