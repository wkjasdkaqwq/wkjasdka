const SPONSOR_HOST = "sponsor.wkjasdka.net";
const SITE_ORIGIN = "https://liuyanlin.wkjasdka.net";

export default {
  async fetch(request) {
    const incoming = new URL(request.url);

    if (incoming.hostname !== SPONSOR_HOST) {
      return new Response("Not Found", { status: 404 });
    }

    if (incoming.protocol !== "https:") {
      const secure = new URL(incoming.href);
      secure.protocol = "https:";
      secure.port = "";
      return Response.redirect(secure.href, 301);
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { Allow: "GET, HEAD" },
      });
    }

    const upstream = new URL(incoming.href);
    upstream.protocol = "https:";
    upstream.hostname = new URL(SITE_ORIGIN).hostname;
    upstream.port = "";

    if (upstream.pathname === "/" || upstream.pathname === "/index.html") {
      upstream.pathname = "/sponsor/";
    } else if (upstream.pathname === "/sponsor") {
      upstream.pathname = "/sponsor/";
    }

    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.delete("x-forwarded-host");
    headers.delete("forwarded");

    return fetch(new Request(upstream.href, {
      method: request.method,
      headers,
      redirect: "manual",
    }));
  },
};
