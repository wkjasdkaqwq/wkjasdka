// Local stand-in for a browser push service (RFC 8030 receiver side) used by
// the Web Push e2e tests (migration item 7). Plain HTTP: workerd's web-push
// speaks TLS, so e2e reaches it through an HTTPS forwarding URL (staging) or
// the sandbox's https://<port>-....manus.computer forwarding.
//
//   POST /_keys     {auth, privateKey}  register the receiver's raw P-256 private key
//   POST /_status   {code}           queue a response code for the next push
//   POST /_reset                     forget everything
//   GET  /_received                  decrypted pushes + request headers
//   POST /push/:auth                 the push itself (web-push aes128gcm)
//
// Test-only; never deployed.
import http from "node:http";
import { createRequire } from "node:module";
import { createECDH } from "node:crypto";

const ece = createRequire(import.meta.url)("http_ece");

export function startMockPush(port = 8790) {
    const keys = new Map();
    const received = [];
    const statuses = [];
    const server = http.createServer((req, res) => {
        const json = (code, value) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
        const chunks = [];
        req.on("data", chunk => { chunks.push(chunk); });
        req.on("end", () => {
            const raw = Buffer.concat(chunks);
            const body = raw.toString("utf8");
            if (req.method === "POST" && req.url === "/_keys") {
                const { auth, privateKey } = JSON.parse(body);
                const ecdh = createECDH("prime256v1");
                ecdh.setPrivateKey(Buffer.from(privateKey, "base64url"));
                keys.set(auth, ecdh);
                return json(200, { ok: true });
            }
            if (req.method === "POST" && req.url === "/_status") {
                statuses.push(JSON.parse(body).code);
                return json(200, { ok: true });
            }
            if (req.method === "POST" && req.url === "/_reset") {
                keys.clear(); received.length = 0; statuses.length = 0;
                return json(200, { ok: true });
            }
            if (req.method === "GET" && req.url === "/_received") return json(200, received);
            if (req.method === "GET" && req.url === "/_health") return json(200, { ok: true });
            if (req.method === "POST" && (req.url || "").startsWith("/push/")) {
                const auth = (req.url || "").split("/")[2] || "";
                const ecdh = keys.get(auth);
                let plaintext = null;
                let error = null;
                if (ecdh && raw.length) {
                    try {
                        plaintext = ece.decrypt(raw, { version: "aes128gcm", privateKey: ecdh, authSecret: Buffer.from(auth, "base64url") }).toString("utf8");
                    } catch (e) { error = String(e && e.message); }
                }
                const code = statuses.shift() ?? 201;
                received.push({
                    auth, code, error, plaintext, length: raw.length, receivedAt: new Date().toISOString(),
                    headers: {
                        authorization: req.headers.authorization,
                        ttl: req.headers.ttl,
                        urgency: req.headers.urgency,
                        contentEncoding: req.headers["content-encoding"],
                        contentLength: req.headers["content-length"]
                    }
                });
                res.writeHead(code, { Location: `https://mock-push.invalid/receipt/${received.length}` });
                return res.end();
            }
            return json(404, { error: "not found" });
        });
    });
    return new Promise((resolve, reject) => {
        server.on("error", reject);
        server.listen(port, "0.0.0.0", () => resolve({
            port,
            close: () => new Promise(r => server.close(() => r()))
        }));
    });
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const port = Number(process.env.PORT || process.argv[2] || 8790);
    startMockPush(port).then(m => console.log(`mock push listening on 0.0.0.0:${m.port}`));
}
