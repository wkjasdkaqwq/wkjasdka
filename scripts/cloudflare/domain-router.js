const APEX_HOST = "wkjasdka.net";
const MAIN_HOST = "liuyanlin.wkjasdka.net";
const ABOUT_HOST = "about.wkjasdka.net";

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

    if (incoming.hostname === ABOUT_HOST) {
      if (incoming.protocol !== "https:") {
        const secureUrl = new URL(incoming.href);
        secureUrl.protocol = "https:";
        secureUrl.port = "";
        return Response.redirect(secureUrl.toString(), 301);
      }

      const upstream = new URL(incoming.href);
      upstream.hostname = MAIN_HOST;
      upstream.port = "";
      if (upstream.pathname === "/") upstream.pathname = "/about.html";

      const upstreamRequest = new Request(upstream.toString(), request);
      return fetch(upstreamRequest);
    }

    return fetch(request);
  },
};
