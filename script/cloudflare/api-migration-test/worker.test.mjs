import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.mjs";

const url = path => `https://example.test${path}`;

test("health checks the bound database without touching application data", async () => {
    let sql;
    const env = { DB: { prepare(query) { sql = query; return { first: async () => ({ ok: 1 }) }; } } };
    const response = await worker.fetch(new Request(url("/healthz")), env);
    assert.equal(response.status, 200);
    assert.equal(sql, "SELECT 1 AS ok");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { service: "migration-test", database: "ready" });
});

test("an unavailable database fails closed without leaking details", async () => {
    const env = { DB: { prepare() { throw new Error("sensitive internal detail"); } } };
    const response = await worker.fetch(new Request(url("/healthz")), env);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { service: "migration-test", database: "unavailable" });
});

test("other routes and methods are rejected without querying D1", async () => {
    const env = { DB: { prepare() { throw new Error("unexpected query"); } } };
    assert.equal((await worker.fetch(new Request(url("/api/login")), env)).status, 404);
    const response = await worker.fetch(new Request(url("/healthz"), { method: "POST" }), env);
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET");
});
