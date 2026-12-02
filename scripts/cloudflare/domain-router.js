const APEX_HOST = "wkjasdka.net";
const MAIN_HOST = "liuyanlin.wkjasdka.net";
const ABOUT_HOST = "about.wkjasdka.net";
const SPECIALGO_HOST = "specialgo.net";
const ACCOUNT_HOST = "account.specialgo.net";
const API_HOST = "wkjasdka.onrender.com";
const SPECIALGO_PROXY_HEADER = "X-Specialgo-Origin-Proxy";
const SPECIALGO_PAGES = new Set([
  "/specialgo.html",
  "/specialgo-register.html",
  "/specialgo-recovery.html",
]);

function redirectToHttps(url) {
  const secure = new URL(url.href);
  secure.protocol = "https:";
  secure.port = "";
  return Response.redirect(secure.toString(), 301);
}

export default {
  async fetch(request) {
    const incoming = new URL(request.url);

    if (incoming.hostname === APEX_HOST) {
      const destination = new URL(incoming.href);
      destination.protocol = "https:";
      destination.hostname = MAIN_HOST;
      destination.port = "";
      return Response.redirect(destination.toString(), 301);
    }

    if (incoming.hostname === MAIN_HOST) {
      if (incoming.protocol !== "https:") return redirectToHttps(incoming);

      if (
        incoming.pathname === "/specialgo-accountcentre.html" &&
        request.headers.get(SPECIALGO_PROXY_HEADER) !== "1"
      ) {
        const destination = new URL(incoming.href);
        destination.hostname = ACCOUNT_HOST;
        destination.pathname = "/";
        destination.port = "";
        return Response.redirect(destination.toString(), 301);
      }

      if (
        SPECIALGO_PAGES.has(incoming.pathname) &&
        request.headers.get(SPECIALGO_PROXY_HEADER) !== "1"
      ) {
        const destination = new URL(incoming.href);
        destination.hostname = SPECIALGO_HOST;
        destination.port = "";
        return Response.redirect(destination.toString(), 301);
      }

      const upstream = new URL(incoming.href);
      if (upstream.pathname === "/") upstream.pathname = "/wkjasdka.html";
      return fetch(new Request(upstream.toString(), request));
    }

    if (incoming.hostname === ABOUT_HOST) {
      if (incoming.protocol !== "https:") return redirectToHttps(incoming);

      const upstream = new URL(incoming.href);
      upstream.hostname = MAIN_HOST;
      upstream.port = "";
      if (upstream.pathname === "/") upstream.pathname = "/about.html";
      return fetch(new Request(upstream.toString(), request));
    }

    if (incoming.hostname === ACCOUNT_HOST) {
      if (incoming.protocol !== "https:") return redirectToHttps(incoming);
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: { Allow: "GET, HEAD" },
        });
      }

      const pagePaths = {
        "/": "/specialgo-accountcentre.html",
        "/accountcentre": "/specialgo-accountcentre.html",
      };
      const upstreamPath = pagePaths[incoming.pathname] ||
        (incoming.pathname === "/specialgo-accountcentre.html" ? incoming.pathname : null);

      if (upstreamPath) {
        const upstream = new URL(incoming.href);
        upstream.hostname = MAIN_HOST;
        upstream.pathname = upstreamPath;
        upstream.port = "";
        const headers = new Headers(request.headers);
        headers.set(SPECIALGO_PROXY_HEADER, "1");
        return fetch(new Request(upstream.toString(), {
          method: request.method,
          headers,
          redirect: "manual",
        }));
      }

      return new Response("Not Found", { status: 404 });
    }

    if (incoming.hostname === SPECIALGO_HOST) {
      if (incoming.protocol !== "https:") return redirectToHttps(incoming);

      if (incoming.pathname === "/api" || incoming.pathname.startsWith("/api/")) {
        const upstream = new URL(incoming.href);
        upstream.hostname = API_HOST;
        upstream.port = "";
        return fetch(new Request(upstream.toString(), request));
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: { Allow: "GET, HEAD" },
        });
      }

      if (incoming.pathname === "/register/" || incoming.pathname === "/recovery/") {
        const canonical = new URL(incoming.href);
        canonical.pathname = canonical.pathname.slice(0, -1);
        return Response.redirect(canonical.toString(), 301);
      }

      if (incoming.pathname === "/community.html") {
        const upstream = new URL(incoming.href);
        upstream.hostname = MAIN_HOST;
        upstream.port = "";
        const headers = new Headers(request.headers);
        headers.set(SPECIALGO_PROXY_HEADER, "1");
        return fetch(new Request(upstream.toString(), {
          method: request.method,
          headers,
          redirect: "manual",
        }));
      }

      if (
        incoming.pathname === "/accountcentre" ||
        incoming.pathname === "/specialgo-accountcentre"
      ) {
        const destination = new URL(incoming.href);
        destination.hostname = ACCOUNT_HOST;
        destination.pathname = "/";
        destination.port = "";
        return Response.redirect(destination.toString(), 301);
      }

      if (incoming.pathname === "/index.html") {
        const destination = new URL(incoming.href);
        destination.hostname = MAIN_HOST;
        destination.pathname = "/";
        destination.port = "";
        return Response.redirect(destination.toString(), 302);
      }

      const pagePaths = {
        "/": "/specialgo.html",
        "/register": "/specialgo-register.html",
        "/recovery": "/specialgo-recovery.html",
      };
      const assetPath =
        incoming.pathname.startsWith("/index/") ||
        incoming.pathname.startsWith("/resource/") ||
        incoming.pathname === "/scripts/i18n.js" ||
        incoming.pathname === "/scripts/registration-country-picker.js";
      const upstreamPath = pagePaths[incoming.pathname] ||
        (SPECIALGO_PAGES.has(incoming.pathname) || assetPath ? incoming.pathname : null);

      if (upstreamPath) {
        const upstream = new URL(incoming.href);
        upstream.hostname = MAIN_HOST;
        upstream.pathname = upstreamPath;
        upstream.port = "";
        const headers = new Headers(request.headers);
        headers.set(SPECIALGO_PROXY_HEADER, "1");
        return fetch(new Request(upstream.toString(), {
          method: request.method,
          headers,
          redirect: "manual",
        }));
      }

      return new Response("Not Found", { status: 404 });
    }

    return fetch(request);
  },
};
