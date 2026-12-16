const DEFAULT_TTL_MS = 10 * 60 * 1000;
const MAX_SESSIONS = 10_000;

class RecentSecurityVerifications {
    constructor({ ttlMs = DEFAULT_TTL_MS, now = Date.now } = {}) {
        this.ttlMs = ttlMs;
        this.now = now;
        this.sessions = new Map();
    }

    removeExpired(now = this.now()) {
        for (const [sessionTokenHash, verifiedAt] of this.sessions) {
            if (verifiedAt + this.ttlMs <= now) this.sessions.delete(sessionTokenHash);
        }
    }

    mark(sessionTokenHash) {
        if (typeof sessionTokenHash !== "string" || !sessionTokenHash) {
            throw new TypeError("A session token hash is required to mark recent security verification.");
        }
        const now = this.now();
        this.removeExpired(now);
        this.sessions.delete(sessionTokenHash);
        while (this.sessions.size >= MAX_SESSIONS) {
            this.sessions.delete(this.sessions.keys().next().value);
        }
        this.sessions.set(sessionTokenHash, now);
    }

    has(sessionTokenHash) {
        if (typeof sessionTokenHash !== "string" || !sessionTokenHash) return false;
        const now = this.now();
        this.removeExpired(now);
        const verifiedAt = this.sessions.get(sessionTokenHash);
        return typeof verifiedAt === "number" && verifiedAt + this.ttlMs > now;
    }
}

module.exports = { RecentSecurityVerifications, DEFAULT_TTL_MS };
