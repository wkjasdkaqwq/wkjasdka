const ALLOWED_HOSTS = new Set(["sponsor.wkjasdka.net", "about.wkjasdka.net"]);
const ALLOWED_PATHS = new Set(["/", "/index.html", "/about.html", "/community", "/community.html"]);

export default {
  async fetch(request) {
    const incoming = new URL(request.url);
    if (!ALLOWED_HOSTS.has(incoming.hostname) || incoming.pathname !== "/language/sync/start") {
      return new Response("Not Found", { status: 404 });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }

    let target = new URL(`https://${incoming.hostname}/`);
    const value = incoming.searchParams.get("return");
    if (value && value.length <= 1024 && value.startsWith("/") && !value.startsWith("//") && !/[\u0000-\u0020\\]/.test(value)) {
      try {
        const candidate = new URL(value, target);
        if (candidate.origin === target.origin && !candidate.hash && ALLOWED_PATHS.has(candidate.pathname)) {
          target = candidate;
        }
      } catch (_) {}
    }
    // Old cached pages see the marker before attempting another sign-in check.
    target.searchParams.set("wkjasdka_language_sync", "skipped");
    return new Response(null, {
      status: 302,
      headers: {
        Location: target.href,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  },
};
