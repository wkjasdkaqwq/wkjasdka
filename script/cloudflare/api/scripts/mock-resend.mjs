// Local stand-in for https://api.resend.com and https://textbelt.com used by
// workerd/dev e2e tests. POST /emails stores the message and returns { id }.
// POST /text (form-urlencoded, Textbelt) stores { kind: "sms", phone, message }
// and returns { success: true, textId }. GET /_messages returns everything
// received. Test-only; never deployed.
import http from "node:http";

export function startMockResend(port = 8799) {
    const messages = [];
    const server = http.createServer((req, res) => {
        if (req.method === "POST" && req.url === "/emails") {
            let body = "";
            req.on("data", chunk => { body += chunk; });
            req.on("end", () => {
                try {
                    const message = JSON.parse(body);
                    message.kind = "email";
                    message.receivedAt = new Date().toISOString();
                    message.id = `mock-${messages.length + 1}`;
                    messages.push(message);
                    res.writeHead(200, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ id: message.id }));
                } catch {
                    res.writeHead(400, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ error: { message: "bad json" } }));
                }
            });
            return;
        }
        if (req.method === "POST" && req.url === "/text") {
            let body = "";
            req.on("data", chunk => { body += chunk; });
            req.on("end", () => {
                const form = new URLSearchParams(body);
                const sms = { kind: "sms", to: [form.get("phone")], message: form.get("message"), hasKey: Boolean(form.get("key")), id: `mock-sms-${messages.length + 1}`, receivedAt: new Date().toISOString() };
                messages.push(sms);
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ success: true, textId: sms.id, quotaRemaining: 1000 }));
            });
            return;
        }
        if (req.method === "GET" && req.url === "/_messages") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(messages));
            return;
        }
        res.writeHead(404).end();
    });
    return new Promise(resolve => server.listen(port, process.env.MOCK_RESEND_HOST || "127.0.0.1", () => resolve({ server, messages, close: () => new Promise(r => server.close(r)) })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const { close } = await startMockResend(Number(process.argv[2] || 8799));
    console.log("mock resend listening on 8799");
    process.on("SIGTERM", () => close().then(() => process.exit(0)));
}
