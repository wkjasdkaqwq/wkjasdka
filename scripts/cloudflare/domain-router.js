const APEX_HOST = "wkjasdka.net";
const MAIN_HOST = "liuyanlin.wkjasdka.net";
const ABOUT_HOST = "about.wkjasdka.net";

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

    return fetch(request);
  },
};
