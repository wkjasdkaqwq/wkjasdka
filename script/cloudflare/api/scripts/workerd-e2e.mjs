// End-to-end registration flow against a running Worker (wrangler dev, local
// D1 or remote staging D1) plus the mock Resend server.
//   node scripts/workerd-e2e.mjs http://127.0.0.1:8787 http://127.0.0.1:8799
import assert from "node:assert/strict";
import { startMockResend } from "./mock-resend.mjs";

const base = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
const mockUrl = process.argv[3];
const mock = mockUrl ? null : await startMockResend(8799);
const mail = mockUrl || "http://127.0.0.1:8799";
const email = `e2e-${Date.now()}@example.com`;

async function post(path, body, headers = {}) {
    const r = await fetch(base + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": "198.51.100.23", ...headers },
        body: JSON.stringify(body)
    });
    return { status: r.status, body: await r.json(), headers: r.headers };
}
async function messages() {
    return (await fetch(`${mail}/_messages`)).json();
}

try {
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200, "health");
    console.log("health ok");

    const send = await post("/api/register/send-code", { email });
    assert.equal(send.status, 200, JSON.stringify(send.body));
    const inbox = (await messages()).filter(m => m.to?.[0] === email);
    assert.equal(inbox.length, 1, "email delivered to mock");
    const code = inbox[0].text.match(/code is ([A-Z0-9]{5})/)[1];
    console.log("send-code ok, code received");

    const wrongCode = code === "ABCD2" ? "WXYZ3" : "ABCD2";
    const wrong = await post("/api/register/verify-code", { email, code: wrongCode });
    assert.equal(wrong.status, 400, "wrong code rejected");
    console.log("wrong code rejected");

    const verify = await post("/api/register/verify-code", { email, code });
    assert.equal(verify.status, 200, JSON.stringify(verify.body));
    console.log("verify-code ok");

    const complete = await post("/api/register/complete", {
        registrationToken: verify.body.registrationToken,
        firstName: "Workerd",
        lastName: "E2E",
        birthDate: "2000-02-02",
        timezoneOffsetMinutes: 480,
        gender: "female",
        password: "workerd e2e password"
    });
    assert.equal(complete.status, 201, JSON.stringify(complete.body));
    assert.match(complete.body.handoffCode, /^[a-f0-9]{64}$/);
    assert.match(String(complete.headers.get("set-cookie")), /specialgo_session=[a-f0-9]{64}/);
    console.log("complete ok (201, session cookie + handoff)");

    const reuse = await post("/api/register/complete", {
        registrationToken: verify.body.registrationToken,
        firstName: "Workerd", lastName: "E2E", birthDate: "2000-02-02", timezoneOffsetMinutes: 480, gender: "female", password: "another password"
    });
    assert.equal(reuse.status, 400, "ticket reuse rejected");
    console.log("ticket reuse rejected");

    const dup = await post("/api/register/send-code", { email: email.toUpperCase() });
    assert.equal(dup.status, 409, "duplicate email rejected");
    console.log("duplicate email rejected (409)");
    console.log("E2E PASSED for", email);
} finally {
    if (mock) await mock.close();
}
