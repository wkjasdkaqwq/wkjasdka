const APEX_HOST = "wkjasdka.net";
const MAIN_HOST = "liuyanlin.wkjasdka.net";
const ABOUT_HOST = "about.wkjasdka.net";
const SPECIALGO_HOST = "specialgo.net";
const ACCOUNT_HOST = "account.specialgo.net";
const CONNECT_HOST = "connect.specialgo.net";
const API_HOST = "wkjasdka.onrender.com";
const SPECIALGO_PROXY_HEADER = "X-Specialgo-Origin-Proxy";
const COMMUNITY_ORIGIN = `https://${MAIN_HOST}`;
const COMMUNITY_CALLBACK_PATH = "/community/sso/callback";
const CONNECT_CALLBACK_PATH = "/community/sso/callback";
const SPECIALGO_PAGES = new Set([
  "/specialgo.html",
  "/specialgo-register.html",
  "/specialgo-recovery.html",
  "/specialgo-verify.html",
]);
const SECURITY_VERIFY_TARGETS = new Set([
  "/security/2fa",
  "/security/passkey",
  "/security/password",
  "/security/phone-number",
  "/security/email",
  "/security/authenticator",
  "/security/login-request",
  "/security/recovery-code",
]);

function canonicalCommunityTab(value) {
  if (value === "friends") return "friend";
  if (value === "groups") return "group";
  return ["feed", "friend", "group", "notification", "search", "event", "collection", "activity"].includes(value) ? value : "feed";
}

function redirectToHttps(url) {
  const secure = new URL(url.href);
  secure.protocol = "https:";
  secure.port = "";
  return Response.redirect(secure.toString(), 301);
}

const LANGUAGE_SYNC_RETURN_PATHS = new Set(["/", "/community", "/community.html", "/about.html"]);
const LANGUAGE_SYNC_RETURN_TABS = new Set(["feed", "friend", "group", "notification", "search", "event", "collection", "activity"]);

// Mirrors normalizeLanguageSyncReturn in the API Worker: only same-site page
// paths are allowed as the post-sync destination.
function languageSyncReturnPath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.length > 64
    || /[\u0000-\u0020\\]/.test(value)) return "/";
  let url;
  try {
    url = new URL(value, COMMUNITY_ORIGIN);
  } catch (_) {
    return "/";
  }
  if (url.origin !== COMMUNITY_ORIGIN || url.hash || !LANGUAGE_SYNC_RETURN_PATHS.has(url.pathname)) return "/";
  for (const key of url.searchParams.keys()) {
    if (key !== "tab") return "/";
  }
  const tab = url.searchParams.get("tab");
  if (tab !== null && !LANGUAGE_SYNC_RETURN_TABS.has(tab)) return "/";
  return `${url.pathname}${url.search}`;
}

function hasLanguageAccessCookie(request) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0 || part.slice(0, index).trim() !== "wkjasdka_language_sync") continue;
    return /^[a-f0-9]{64}$/i.test(part.slice(index + 1).trim());
  }
  return false;
}

function randomBase64Url() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function createS256Challenge(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fetchApi(request, env) {
  const incoming = new URL(request.url);
  const origin = request.headers.get("Origin");
  const sponsorAvatarRead = incoming.pathname === "/api/wkjasdka-language-sync/preferences"
    && incoming.searchParams.get("includeAvatar") === "1"
    && origin === "https://sponsor.wkjasdka.net";
  if (sponsorAvatarRead && request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Methods": "GET",
        "Access-Control-Allow-Headers": "Accept",
        "Vary": "Origin",
        "Cache-Control": "no-store",
      },
    });
  }
  if (env?.API_WORKER_ENABLED === "true") {
    if (typeof env.API_WORKER?.fetch !== "function") {
      return new Response("API Worker unavailable", {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      });
    }
    return env.API_WORKER.fetch(request).then(response => {
      if (!sponsorAvatarRead || request.method !== "GET") return response;
      const headers = new Headers(response.headers);
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Access-Control-Allow-Credentials", "true");
      const vary = (headers.get("Vary") || "").split(",").map(value => value.trim()).filter(Boolean);
      if (!vary.some(value => value.toLowerCase() === "origin")) vary.push("Origin");
      headers.set("Vary", vary.join(", "));
      headers.set("Cache-Control", "no-store");
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    });
  }
  return fetch(request);
}

export default {
  async fetch(request, env) {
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

      if (incoming.pathname.startsWith("/scripts/")) {
        const destination = new URL(incoming.href);
        destination.pathname = `/script/${incoming.pathname.slice("/scripts/".length)}`;
        return Response.redirect(destination.toString(), 308);
      }

      if (incoming.pathname.startsWith("/index/")) {
        const destination = new URL(incoming.href);
        destination.pathname = `/resource/${incoming.pathname.slice("/index/".length)}`;
        return Response.redirect(destination.toString(), 308);
      }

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

      if (incoming.pathname === "/community/sso/start") {
        if (request.method !== "GET") {
          return new Response("Method Not Allowed", {
            status: 405,
            headers: { Allow: "GET" },
          });
        }
        const state = randomBase64Url();
        const verifier = randomBase64Url();
        const challenge = await createS256Challenge(verifier);
        const destination = new URL("https://specialgo.net/api/sso/community/authorize");
        destination.searchParams.set("client_id", "wkjasdka-community");
        destination.searchParams.set("redirect_uri", `${COMMUNITY_ORIGIN}${COMMUNITY_CALLBACK_PATH}`);
        destination.searchParams.set("state", state);
        destination.searchParams.set("code_challenge", challenge);
        destination.searchParams.set("code_challenge_method", "S256");
        const headers = new Headers({
          Location: destination.toString(),
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        });
        headers.append("Set-Cookie", `wkjasdka_community_sso_state=${state}; Path=${COMMUNITY_CALLBACK_PATH}; Max-Age=300; Secure; HttpOnly; SameSite=Lax`);
        headers.append("Set-Cookie", `wkjasdka_community_sso_verifier=${verifier}; Path=${COMMUNITY_CALLBACK_PATH}; Max-Age=300; Secure; HttpOnly; SameSite=Lax`);
        return new Response(null, { status: 302, headers });
      }

      if (incoming.pathname === "/language/sync/start") {
        if (request.method !== "GET") {
          return new Response("Method Not Allowed", {
            status: 405,
            headers: { Allow: "GET" },
          });
        }
        const returnPath = languageSyncReturnPath(incoming.searchParams.get("return"));
        const signInCheck = incoming.searchParams.get("check") === "1";
        if ((signInCheck || returnPath !== "/") && hasLanguageAccessCookie(request)) {
          // Already synced on this browser: no round trip needed.
          return new Response(null, {
            status: 302,
            headers: {
              Location: `${COMMUNITY_ORIGIN}${returnPath}`,
              "Cache-Control": "no-store",
              "Referrer-Policy": "no-referrer",
            },
          });
        }
        const state = randomBase64Url();
        const verifier = randomBase64Url();
        const challenge = await createS256Challenge(verifier);
        const destination = new URL("https://specialgo.net/api/sso/wkjasdka-language/authorize");
        destination.searchParams.set("client_id", "wkjasdka-language-sync");
        destination.searchParams.set("redirect_uri", `https://${MAIN_HOST}/`);
        destination.searchParams.set("state", state);
        destination.searchParams.set("code_challenge", challenge);
        destination.searchParams.set("code_challenge_method", "S256");
        if (returnPath !== "/") destination.searchParams.set("return", returnPath);
        const headers = new Headers({
          Location: destination.toString(),
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        });
        headers.append("Set-Cookie", `wkjasdka_language_sync_state=${state}; Path=/api/wkjasdka-language-sync/exchange; Max-Age=300; Secure; HttpOnly; SameSite=Lax`);
        headers.append("Set-Cookie", `wkjasdka_language_sync_verifier=${verifier}; Path=/api/wkjasdka-language-sync/exchange; Max-Age=300; Secure; HttpOnly; SameSite=Lax`);
        return new Response(null, { status: 302, headers });
      }

      if (incoming.pathname === COMMUNITY_CALLBACK_PATH) {
        if (request.method !== "GET") {
          return new Response("Method Not Allowed", {
            status: 405,
            headers: { Allow: "GET" },
          });
        }
        const upstream = new URL(`https://${API_HOST}/api/sso/community/callback`);
        upstream.search = incoming.search;
        const headers = new Headers(request.headers);
        headers.set("Cache-Control", "no-store");
        return fetchApi(new Request(upstream.toString(), {
          method: "GET",
          headers,
          redirect: "manual",
        }), env);
      }

      if (incoming.pathname.startsWith("/community-api/")) {
        const upstream = new URL(`https://${API_HOST}/api/community${incoming.pathname.slice("/community-api".length)}`);
        upstream.search = incoming.search;
        return fetchApi(new Request(upstream.toString(), request), env);
      }

      if (new Set([
        "/api/sponsor-badges/claim",
        "/api/wkjasdka-language-sync/preferences",
        "/api/wkjasdka-language-sync/exchange",
        "/api/wkjasdka-language-sync/primary",
        "/api/wkjasdka-language-sync",
      ]).has(incoming.pathname)) {
        const upstream = new URL(`https://${API_HOST}${incoming.pathname}`);
        upstream.search = incoming.search;
        return fetchApi(new Request(upstream.toString(), request), env);
      }

      if (
        incoming.pathname === "/community" &&
        (request.method === "GET" || request.method === "HEAD") &&
        incoming.searchParams.get("tab") !== canonicalCommunityTab(incoming.searchParams.get("tab"))
      ) {
        const destination = new URL(incoming.href);
        destination.searchParams.set("tab", canonicalCommunityTab(incoming.searchParams.get("tab")));
        return new Response(null, {
          status: 302,
          headers: {
            Location: destination.toString(),
            "Cache-Control": "no-store",
          },
        });
      }

      if (incoming.pathname === "/community.html") {
        const destination = new URL(incoming.href);
        destination.pathname = "/community";
        destination.searchParams.set("tab", canonicalCommunityTab(destination.searchParams.get("tab")));
        return Response.redirect(destination.toString(), 301);
      }

      if (/^\/community\/profile\/(?:@[^/]+|me)\/?$/.test(incoming.pathname)) {
        const destination = new URL(incoming.href);
        destination.pathname = "/community";
        return fetch(new Request(destination.toString(), request));
      }

      const upstream = new URL(incoming.href);
      if (upstream.pathname === "/") upstream.pathname = "/wkjasdka.html";
      return fetch(new Request(upstream.toString(), request));
    }

    if (incoming.hostname === ABOUT_HOST) {
      if (incoming.protocol !== "https:") return redirectToHttps(incoming);

      if (incoming.pathname.startsWith("/scripts/")) {
        const destination = new URL(incoming.href);
        destination.pathname = `/script/${incoming.pathname.slice("/scripts/".length)}`;
        return Response.redirect(destination.toString(), 308);
      }

      const upstream = new URL(incoming.href);
      upstream.hostname = MAIN_HOST;
      upstream.port = "";
      if (upstream.pathname === "/") upstream.pathname = "/about.html";
      return fetch(new Request(upstream.toString(), request));
    }

    if (incoming.hostname === CONNECT_HOST) {
      if (incoming.protocol !== "https:") return redirectToHttps(incoming);

      if (incoming.pathname.startsWith("/scripts/")) {
        const destination = new URL(incoming.href);
        destination.pathname = `/script/${incoming.pathname.slice("/scripts/".length)}`;
        return Response.redirect(destination.toString(), 308);
      }

      if (incoming.pathname === "/community/sso/start") {
        if (request.method !== "GET") {
          return new Response("Method Not Allowed", {
            status: 405,
            headers: { Allow: "GET" },
          });
        }
        const state = randomBase64Url();
        const verifier = randomBase64Url();
        const challenge = await createS256Challenge(verifier);
        const destination = new URL("https://specialgo.net/api/sso/community/authorize");
        destination.searchParams.set("client_id", "wkjasdka-community-connect");
        destination.searchParams.set("redirect_uri", `https://${CONNECT_HOST}${CONNECT_CALLBACK_PATH}`);
        destination.searchParams.set("state", state);
        destination.searchParams.set("code_challenge", challenge);
        destination.searchParams.set("code_challenge_method", "S256");
        const headers = new Headers({
          Location: destination.toString(),
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        });
        headers.append("Set-Cookie", `wkjasdka_community_sso_state=${state}; Path=${CONNECT_CALLBACK_PATH}; Max-Age=300; Secure; HttpOnly; SameSite=Lax`);
        headers.append("Set-Cookie", `wkjasdka_community_sso_verifier=${verifier}; Path=${CONNECT_CALLBACK_PATH}; Max-Age=300; Secure; HttpOnly; SameSite=Lax`);
        return new Response(null, { status: 302, headers });
      }

      if (incoming.pathname === CONNECT_CALLBACK_PATH) {
        if (request.method !== "GET") {
          return new Response("Method Not Allowed", {
            status: 405,
            headers: { Allow: "GET" },
          });
        }
        const upstream = new URL(`https://${API_HOST}/api/sso/community/connect-callback`);
        upstream.search = incoming.search;
        const headers = new Headers(request.headers);
        headers.set("Cache-Control", "no-store");
        return fetchApi(new Request(upstream.toString(), {
          method: "GET",
          headers,
          redirect: "manual",
        }), env);
      }

      if (incoming.pathname.startsWith("/community-api/")) {
        const upstream = new URL(`https://${API_HOST}/api/community${incoming.pathname.slice("/community-api".length)}`);
        upstream.search = incoming.search;
        return fetchApi(new Request(upstream.toString(), request), env);
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: { Allow: "GET, HEAD" },
        });
      }
      const connectAssetPath = incoming.pathname.startsWith("/resource/") || new Set([
        "/script/i18n.js",
        "/script/language-sync.js",
        "/script/auth-page-i18n.js",
      ]).has(incoming.pathname);
      if (connectAssetPath) {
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
      let validConnectTarget = false;
      if (incoming.pathname.startsWith("/next=")) {
        try {
          const target = new URL(decodeURIComponent(incoming.pathname.slice("/next=".length)));
          validConnectTarget = target.protocol === "https:"
            && target.origin === COMMUNITY_ORIGIN
            && target.pathname === "/community.html"
            && !target.search
            && !target.hash;
        } catch (_) {
          validConnectTarget = false;
        }
      }
      if (!validConnectTarget) {
        return Response.redirect("https://account.specialgo.net/", 302);
      }
      const upstream = new URL(incoming.href);
      upstream.hostname = MAIN_HOST;
      upstream.pathname = "/specialgo-community-register.html";
      upstream.port = "";
      const headers = new Headers(request.headers);
      headers.set(SPECIALGO_PROXY_HEADER, "1");
      return fetch(new Request(upstream.toString(), {
        method: request.method,
        headers,
        redirect: "manual",
      }));
    }

    if (incoming.hostname === ACCOUNT_HOST) {
      if (incoming.protocol !== "https:") return redirectToHttps(incoming);
      if (incoming.pathname.startsWith("/scripts/")) {
        const destination = new URL(incoming.href);
        destination.pathname = `/script/${incoming.pathname.slice("/scripts/".length)}`;
        return Response.redirect(destination.toString(), 308);
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: { Allow: "GET, HEAD" },
        });
      }

      const pagePaths = {
        "/": "/specialgo-accountcentre.html",
        "/accountcentre": "/specialgo-accountcentre.html",
        "/security": "/specialgo-accountcentre.html",
        "/preferences": "/specialgo-accountcentre.html",
        "/accessibility": "/specialgo-accountcentre.html",
        "/privacy": "/specialgo-accountcentre.html",
      };
      const normalizedPath = incoming.pathname.replace(/\/+$/, "") || "/";
      if (normalizedPath === "/accessibility" && incoming.pathname !== normalizedPath) {
        const canonical = new URL(incoming.href);
        canonical.pathname = normalizedPath;
        return Response.redirect(canonical.toString(), 308);
      }
      const securitySubroutePaths = new Set([
        "/security/2fa",
        "/security/passkey",
        "/security/password",
        "/security/phone-number",
        "/security/email",
        "/security/authenticator",
        "/security/login-request",
        "/security/recovery-code",
      ]);
      const accountAssetPaths = new Set([
        "/script/i18n.js",
        "/script/loading-animation.js",
        "/script/account-language-preferences.js",
        "/script/account-accessibility-shortcuts.js",
        "/script/language-picker.css",
      ]);
      const isAccountAsset = accountAssetPaths.has(incoming.pathname) ||
        incoming.pathname.startsWith("/resource/language/");
      const upstreamPath = pagePaths[normalizedPath] ||
        (securitySubroutePaths.has(normalizedPath) ? "/specialgo-accountcentre.html" :
          (normalizedPath === "/specialgo-accountcentre.html" ? normalizedPath :
            (isAccountAsset ? incoming.pathname : null)));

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

      if (incoming.pathname.startsWith("/scripts/")) {
        const destination = new URL(incoming.href);
        destination.pathname = `/script/${incoming.pathname.slice("/scripts/".length)}`;
        return Response.redirect(destination.toString(), 308);
      }

      if (incoming.pathname.startsWith("/index/")) {
        const destination = new URL(incoming.href);
        destination.pathname = `/resource/${incoming.pathname.slice("/index/".length)}`;
        return Response.redirect(destination.toString(), 308);
      }

      if (incoming.pathname === "/api/sso/community/authorize") {
        if (request.method !== "GET") {
          return new Response("Method Not Allowed", {
            status: 405,
            headers: { Allow: "GET" },
          });
        }
        const upstream = new URL(incoming.href);
        upstream.hostname = API_HOST;
        upstream.port = "";
        return fetchApi(new Request(upstream.toString(), {
          method: "GET",
          headers: new Headers(request.headers),
          redirect: "manual",
        }), env);
      }

      if (incoming.pathname === "/api" || incoming.pathname.startsWith("/api/")) {
        const upstream = new URL(incoming.href);
        upstream.hostname = API_HOST;
        upstream.port = "";
        return fetchApi(new Request(upstream.toString(), request), env);
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: { Allow: "GET, HEAD" },
        });
      }

      if (incoming.pathname === "/register/" || incoming.pathname === "/recovery/" || incoming.pathname === "/verify/") {
        const canonical = new URL(incoming.href);
        canonical.pathname = canonical.pathname.slice(0, -1);
        return Response.redirect(canonical.toString(), 301);
      }

      if (incoming.pathname === "/verify" && !SECURITY_VERIFY_TARGETS.has(incoming.searchParams.get("next"))) {
        return Response.redirect("https://account.specialgo.net/", 302);
      }

      if (incoming.pathname === "/community.html") {
        const destination = new URL(incoming.href);
        destination.hostname = MAIN_HOST;
        destination.port = "";
        return Response.redirect(destination.toString(), 301);
      }

      if (
        incoming.pathname === "/accountcentre" ||
        incoming.pathname === "/specialgo-accountcentre" ||
        incoming.pathname === "/preferences" ||
        incoming.pathname === "/preferences/" ||
        incoming.pathname === "/accessibility" ||
        incoming.pathname === "/accessibility/"
      ) {
        const destination = new URL(incoming.href);
        destination.hostname = ACCOUNT_HOST;
        destination.pathname = incoming.pathname.startsWith("/preferences")
          ? "/preferences"
          : incoming.pathname.startsWith("/accessibility") ? "/accessibility" : "/";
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
        "/verify": "/specialgo-verify.html",
      };
      const assetPath =
        incoming.pathname.startsWith("/index/") ||
        incoming.pathname.startsWith("/resource/") ||
        incoming.pathname === "/script/i18n.js" ||
        incoming.pathname === "/script/language-sync.js" ||
        incoming.pathname === "/script/auth-page-i18n.js" ||
        incoming.pathname === "/script/registration-country-picker.js";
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
