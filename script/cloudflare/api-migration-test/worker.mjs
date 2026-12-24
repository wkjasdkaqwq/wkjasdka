// Migration smoke test only. This is not the production API.
// No user data is read, written, imported or deleted by this Worker.
export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname !== "/healthz") {
            return Response.json({ error: "Not found" }, {
                status: 404,
                headers: { "Cache-Control": "no-store" }
            });
        }
        if (request.method !== "GET") {
            return Response.json({ error: "Method not allowed" }, {
                status: 405,
                headers: { "Allow": "GET", "Cache-Control": "no-store" }
            });
        }
        try {
            const row = await env.DB.prepare("SELECT 1 AS ok").first();
            if (row?.ok !== 1) throw new Error("D1 readiness check failed");
            return Response.json({ service: "migration-test", database: "ready" }, {
                headers: { "Cache-Control": "no-store" }
            });
        } catch (error) {
            console.error("D1 readiness check failed");
            return Response.json({ service: "migration-test", database: "unavailable" }, {
                status: 503,
                headers: { "Cache-Control": "no-store" }
            });
        }
    }
};
