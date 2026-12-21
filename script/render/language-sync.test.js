const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
    ACCESS_COOKIE,
    CALLBACK_URL,
    CLIENT_ID,
    STATE_COOKIE,
    VERIFIER_COOKIE,
    registerLanguageSyncRoutes
} = require("./language-sync");
const { s256Challenge } = require("./community-sso");

const ORIGIN = "https://liuyanlin.wkjasdka.net";
const LOGIN_COOKIE = "specialgo_session";
const hash = value => crypto.createHash("sha256").update(value, "utf8").digest("hex");

function createHarness() {
    const routes = new Map();
    const codes = new Map();
    const sourceSessions = new Map();
    const syncSessions = new Map();
    const preferences = new Map();
    const appearancePreferences = new Map();
    const profiles = new Map();
    const pool = {
        async query(sql, values = []) {
            if (sql.includes("FROM login_sessions sessions")) {
                const source = sourceSessions.get(values[0]);
                if (!source || new Date(source.expires_at).getTime() <= Date.now()) return { rowCount: 0, rows: [] };
                return { rowCount: 1, rows: [{ token_hash: values[0], expires_at: source.expires_at }] };
            }
            if (sql.includes("INSERT INTO account_language_sync_codes")) {
                codes.set(values[0], {
                    code_hash: values[0], state_hash: values[1], code_challenge: values[2],
                    source_session_hash: values[3], expires_at: values[4], consumed_at: null
                });
                return { rowCount: 1, rows: [] };
            }
            if (sql.includes("FROM account_language_sync_sessions sync")) {
                const sync = syncSessions.get(values[0]);
                const source = sync && sourceSessions.get(sync.source_session_hash);
                if (!sync || sync.revoked_at || new Date(sync.expires_at).getTime() <= Date.now()
                    || !source || new Date(source.expires_at).getTime() <= Date.now()) {
                    return { rowCount: 0, rows: [] };
                }
                return { rowCount: 1, rows: [{ username: sync.username }] };
            }
            if (sql.includes("FROM account_appearance_preferences")) {
                const preference = appearancePreferences.get(values[0]);
                return { rowCount: preference ? 1 : 0, rows: preference ? [{ appearance_preference: preference }] : [] };
            }
            if (sql.includes("FROM account_language_preferences")) {
                const locale = preferences.get(values[0]);
                return { rowCount: locale ? 1 : 0, rows: locale ? [{ primary_locale: locale }] : [] };
            }
            if (sql.includes("FROM account_profiles profile")) {
                const profile = profiles.get(values[0]);
                return { rowCount: profile ? 1 : 0, rows: profile ? [profile] : [] };
            }
            if (sql.includes("UPDATE account_language_sync_sessions")) {
                const sync = syncSessions.get(values[0]);
                if (sync && !sync.revoked_at) sync.revoked_at = new Date().toISOString();
                return { rowCount: sync ? 1 : 0, rows: [] };
            }
            if (sql.includes("DELETE FROM account_language_sync_codes")) {
                for (const [key, value] of codes) {
                    if (new Date(value.expires_at).getTime() <= Date.now() || value.consumed_at) codes.delete(key);
                }
                return { rowCount: 0, rows: [] };
            }
            throw new Error(`Unexpected pool query: ${sql}`);
        },
        async connect() {
            return {
                async query(sql, values = []) {
                    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rowCount: 0, rows: [] };
                    if (sql.includes("SELECT codes.code_hash, codes.state_hash")) {
                        const code = codes.get(values[0]);
                        const source = code && sourceSessions.get(code.source_session_hash);
                        if (!code || code.consumed_at || new Date(code.expires_at).getTime() <= Date.now()
                            || !source || new Date(source.expires_at).getTime() <= Date.now()) {
                            return { rowCount: 0, rows: [] };
                        }
                        return {
                            rowCount: 1,
                            rows: [{
                                ...code,
                                username: source.username,
                                source_expires_at: source.expires_at
                            }]
                        };
                    }
                    if (sql.includes("UPDATE account_language_sync_codes")) {
                        const code = codes.get(values[0]);
                        if (!code || code.consumed_at || new Date(code.expires_at).getTime() <= Date.now()) {
                            return { rowCount: 0, rows: [] };
                        }
                        code.consumed_at = new Date().toISOString();
                        return { rowCount: 1, rows: [{ code_hash: values[0] }] };
                    }
                    if (sql.includes("INSERT INTO account_language_sync_sessions")) {
                        syncSessions.set(values[0], {
                            token_hash: values[0], username: values[1], source_session_hash: values[2],
                            expires_at: values[3], revoked_at: null
                        });
                        return { rowCount: 1, rows: [] };
                    }
                    throw new Error(`Unexpected client query: ${sql}`);
                },
                release() {}
            };
        }
    };
    const app = {
        get(path, handler) { routes.set(`GET ${path}`, handler); },
        post(path, handler) { routes.set(`POST ${path}`, handler); },
        delete(path, handler) { routes.set(`DELETE ${path}`, handler); }
    };
    registerLanguageSyncRoutes(app, {
        pool,
        ensureDatabaseInitialized: async () => {},
        async getAvatarReadUrl(key, uid) { return `https://avatar.example.test/${uid}/${key.split("/").at(-1)}?signed=1`; }
    });

    async function call(method, path, { query = {}, headers = {}, body = {} } = {}) {
        const response = {
            statusCode: 200,
            headers: {},
            cookies: [],
            clearCookies: [],
            body: undefined,
            redirectTarget: null,
            set(name, value) { this.headers[name] = value; return this; },
            status(code) { this.statusCode = code; return this; },
            json(value) { this.body = value; return this; },
            redirect(code, target) {
                if (target === undefined) { target = code; code = 302; }
                this.statusCode = code;
                this.redirectTarget = target;
                return this;
            },
            cookie(name, value, options) { this.cookies.push({ name, value, options }); return this; },
            clearCookie(name, options) { this.clearCookies.push({ name, options }); return this; }
        };
        const request = {
            method,
            path,
            query,
            headers,
            body,
            get(name) {
                const key = Object.keys(headers).find(candidate => candidate.toLowerCase() === name.toLowerCase());
                return key ? headers[key] : undefined;
            }
        };
        const handler = routes.get(`${method} ${path}`);
        assert.ok(handler, `No route registered for ${method} ${path}`);
        await handler(request, response);
        return response;
    }

    return { call, sourceSessions, syncSessions, preferences, appearancePreferences, profiles, codes };
}

function makeAuthorization(username = "alice") {
    const verifier = crypto.randomBytes(32).toString("base64url");
    const state = crypto.randomBytes(32).toString("base64url");
    const sourceToken = crypto.randomBytes(32).toString("hex");
    return {
        verifier,
        state,
        sourceToken,
        query: {
            client_id: CLIENT_ID,
            redirect_uri: CALLBACK_URL,
            state,
            code_challenge: s256Challenge(verifier),
            code_challenge_method: "S256"
        },
        cookie: `${LOGIN_COOKIE}=${sourceToken}`,
        sourceHash: hash(sourceToken),
        username
    };
}

function callbackFields(location) {
    return Object.fromEntries(new URL(location).hash.slice(1).split("&").map(pair => {
        const [key, value] = pair.split("=");
        return [decodeURIComponent(key), decodeURIComponent(value)];
    }));
}

async function issueAuthorization(harness, credentials = makeAuthorization()) {
    harness.sourceSessions.set(credentials.sourceHash, {
        username: credentials.username,
        expires_at: new Date(Date.now() + 60_000).toISOString()
    });
    const response = await harness.call("GET", "/api/sso/wkjasdka-language/authorize", {
        query: credentials.query,
        headers: { Cookie: credentials.cookie }
    });
    assert.equal(response.statusCode, 302);
    return { credentials, fields: callbackFields(response.redirectTarget) };
}

function exchangeRequest(fields, verifier, origin = ORIGIN) {
    return {
        headers: {
            Origin: origin,
            Cookie: `${STATE_COOKIE}=${fields.state}; ${VERIFIER_COOKIE}=${verifier}`
        },
        body: { code: fields.wkjasdka_language_code, state: fields.state }
    };
}

test("language sync returns signed-out visitors to the marked main site and validates the fixed PKCE client", async () => {
    const harness = createHarness();
    const credentials = makeAuthorization();
    const noSession = await harness.call("GET", "/api/sso/wkjasdka-language/authorize", { query: credentials.query });
    assert.equal(noSession.statusCode, 302);
    assert.equal(noSession.redirectTarget, `${CALLBACK_URL}?wkjasdka_language_sync=skipped`);

    const expiredSession = await harness.call("GET", "/api/sso/wkjasdka-language/authorize", {
        query: credentials.query,
        headers: { Cookie: credentials.cookie }
    });
    assert.equal(expiredSession.statusCode, 302);
    assert.equal(expiredSession.redirectTarget, `${CALLBACK_URL}?wkjasdka_language_sync=skipped`);

    const invalid = await harness.call("GET", "/api/sso/wkjasdka-language/authorize", {
        query: { ...credentials.query, redirect_uri: "https://attacker.example/" },
        headers: { Cookie: credentials.cookie }
    });
    assert.equal(invalid.statusCode, 400);

    const invalidSignedOut = await harness.call("GET", "/api/sso/wkjasdka-language/authorize", {
        query: { ...credentials.query, redirect_uri: "https://attacker.example/" }
    });
    assert.equal(invalidSignedOut.statusCode, 400);
});

test("language sync exchange enforces Origin and PKCE, consumes codes once, and reads the latest primary language", async () => {
    const harness = createHarness();
    const { credentials, fields } = await issueAuthorization(harness);
    assert.equal(new URL(CALLBACK_URL).origin, ORIGIN);
    assert.equal(fields.state, credentials.state);

    const wrongOrigin = await harness.call("POST", "/api/wkjasdka-language-sync/exchange", {
        ...exchangeRequest(fields, credentials.verifier, "https://attacker.example")
    });
    assert.equal(wrongOrigin.statusCode, 403);
    assert.ok(wrongOrigin.clearCookies.some(cookie => cookie.name === STATE_COOKIE));

    const wrongPkce = await harness.call("POST", "/api/wkjasdka-language-sync/exchange", {
        ...exchangeRequest(fields, crypto.randomBytes(32).toString("base64url"))
    });
    assert.equal(wrongPkce.statusCode, 401);

    const exchanged = await harness.call("POST", "/api/wkjasdka-language-sync/exchange", {
        ...exchangeRequest(fields, credentials.verifier)
    });
    assert.equal(exchanged.statusCode, 201);
    const accessCookie = exchanged.cookies.find(cookie => cookie.name === ACCESS_COOKIE);
    assert.ok(accessCookie);
    assert.equal(accessCookie.options.httpOnly, true);
    assert.equal(accessCookie.options.secure, true);
    assert.equal(accessCookie.options.sameSite, "lax");
    const accessTokenHash = hash(accessCookie.value);

    harness.preferences.set("alice", "zh-CN");
    harness.appearancePreferences.set("alice", "dark");
    const readFirst = await harness.call("GET", "/api/wkjasdka-language-sync/preferences", {
        headers: { Cookie: `${ACCESS_COOKIE}=${accessCookie.value}` }
    });
    assert.deepEqual(readFirst.body, { success: true, connected: true, primaryLocale: "zh-CN", appearancePreference: "dark" });
    harness.preferences.set("alice", "de");
    harness.appearancePreferences.set("alice", "light");
    const readLatest = await harness.call("GET", "/api/wkjasdka-language-sync/preferences", {
        headers: { Cookie: `${ACCESS_COOKIE}=${accessCookie.value}` }
    });
    assert.equal(readLatest.body.primaryLocale, "de");
    assert.equal(readLatest.body.appearancePreference, "light");
    assert.ok(harness.syncSessions.has(accessTokenHash));

    const replay = await harness.call("POST", "/api/wkjasdka-language-sync/exchange", {
        ...exchangeRequest(fields, credentials.verifier)
    });
    assert.equal(replay.statusCode, 401);
});

test("preferences optionally includes a signed avatar URL only for an active linked session", async () => {
    const harness = createHarness();
    const signedOut = await harness.call("GET", "/api/wkjasdka-language-sync/preferences", { query: { includeAvatar: "1" } });
    assert.deepEqual(signedOut.body, { success: true, connected: false, primaryLocale: null, avatarUrl: null });

    const { credentials, fields } = await issueAuthorization(harness, makeAuthorization("avataruser"));
    const exchange = await harness.call("POST", "/api/wkjasdka-language-sync/exchange", {
        ...exchangeRequest(fields, credentials.verifier)
    });
    assert.equal(exchange.statusCode, 201);
    const accessToken = exchange.cookies.find(cookie => cookie.name === ACCESS_COOKIE).value;
    harness.profiles.set("avataruser", {
        uid: 42,
        first_name: "alice",
        last_name: "Example",
        avatar_key: "avatars/42/123e4567-e89b-42d3-a456-426614174000.webp"
    });

    const profile = await harness.call("GET", "/api/wkjasdka-language-sync/preferences", {
        query: { includeAvatar: "1" },
        headers: { Cookie: `${ACCESS_COOKIE}=${accessToken}` }
    });
    assert.equal(profile.body.connected, true);
    assert.equal(profile.body.avatarUrl, "https://avatar.example.test/42/123e4567-e89b-42d3-a456-426614174000.webp?signed=1");
    assert.equal(profile.body.avatarInitial, "A", "avatar initials use the account center's first-name-first rule");
    assert.equal("primaryLocale" in profile.body, false, "avatar-only reads must not expose current account language");
    assert.equal("appearancePreference" in profile.body, false, "avatar-only reads must not expose current account appearance");
    assert.equal(profile.headers["Cache-Control"], "no-store");
    assert.equal("username" in profile.body, false);

    harness.profiles.set("avataruser", { uid: 42, first_name: "alice", last_name: "Example" });
    const noAvatar = await harness.call("GET", "/api/wkjasdka-language-sync/preferences", {
        query: { includeAvatar: "1" },
        headers: { Cookie: `${ACCESS_COOKIE}=${accessToken}` }
    });
    assert.equal(noAvatar.body.connected, true);
    assert.equal(noAvatar.body.avatarUrl, null);
    assert.equal(noAvatar.body.avatarInitial, "A");

    harness.profiles.set("avataruser", {
        uid: 42,
        first_name: "alice",
        last_name: "Example",
        avatar_key: "avatars/42/123e4567-e89b-42d3-a456-426614174000.webp"
    });
    const accessHeader = `${ACCESS_COOKIE}=${accessToken}`;
    const disconnected = await harness.call("DELETE", "/api/wkjasdka-language-sync", {
        headers: { Origin: ORIGIN, Cookie: accessHeader }
    });
    assert.equal(disconnected.body.connected, false);
    const afterRevoke = await harness.call("GET", "/api/wkjasdka-language-sync/preferences", {
        query: { includeAvatar: "1" },
        headers: { Cookie: accessHeader }
    });
    assert.deepEqual(afterRevoke.body, {
        success: true,
        connected: false,
        primaryLocale: null,
        appearancePreference: null,
        avatarUrl: null
    });
});

test("language sync rejects expired codes and invalid state, supports revocation, and ends with the source session", async () => {
    const harness = createHarness();
    const expiredAuthorization = await issueAuthorization(harness);
    harness.codes.get(hash(expiredAuthorization.fields.wkjasdka_language_code)).expires_at = new Date(Date.now() - 1).toISOString();
    const expired = await harness.call("POST", "/api/wkjasdka-language-sync/exchange", {
        ...exchangeRequest(expiredAuthorization.fields, expiredAuthorization.credentials.verifier)
    });
    assert.equal(expired.statusCode, 401);

    const authorization = await issueAuthorization(harness);
    const invalidState = await harness.call("POST", "/api/wkjasdka-language-sync/exchange", {
        headers: {
            Origin: ORIGIN,
            Cookie: `${STATE_COOKIE}=${crypto.randomBytes(32).toString("base64url")}; ${VERIFIER_COOKIE}=${authorization.credentials.verifier}`
        },
        body: { code: authorization.fields.wkjasdka_language_code, state: authorization.fields.state }
    });
    assert.equal(invalidState.statusCode, 400);

    const exchange = await harness.call("POST", "/api/wkjasdka-language-sync/exchange", {
        ...exchangeRequest(authorization.fields, authorization.credentials.verifier)
    });
    assert.equal(exchange.statusCode, 201);
    const access = exchange.cookies.find(cookie => cookie.name === ACCESS_COOKIE).value;
    const accessHeader = `${ACCESS_COOKIE}=${access}`;

    const deniedRevoke = await harness.call("DELETE", "/api/wkjasdka-language-sync", {
        headers: { Origin: "https://attacker.example", Cookie: accessHeader }
    });
    assert.equal(deniedRevoke.statusCode, 403);

    const revoked = await harness.call("DELETE", "/api/wkjasdka-language-sync", {
        headers: { Origin: ORIGIN, Cookie: accessHeader }
    });
    assert.equal(revoked.body.connected, false);
    const disconnected = await harness.call("GET", "/api/wkjasdka-language-sync/preferences", { headers: { Cookie: accessHeader } });
    assert.equal(disconnected.body.connected, false);

    const second = await issueAuthorization(harness, makeAuthorization("bob"));
    const secondExchange = await harness.call("POST", "/api/wkjasdka-language-sync/exchange", {
        ...exchangeRequest(second.fields, second.credentials.verifier)
    });
    const secondAccess = secondExchange.cookies.find(cookie => cookie.name === ACCESS_COOKIE).value;
    harness.sourceSessions.delete(second.credentials.sourceHash);
    const invalidatedByLogout = await harness.call("GET", "/api/wkjasdka-language-sync/preferences", {
        headers: { Cookie: `${ACCESS_COOKIE}=${secondAccess}` }
    });
    assert.equal(invalidatedByLogout.body.connected, false);
});
