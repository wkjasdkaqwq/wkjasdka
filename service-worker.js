self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  event.waitUntil((async () => {
    let payload = {};
    try {
      const parsedPayload = event.data ? event.data.json() : {};
      payload = parsedPayload && typeof parsedPayload === "object" && !Array.isArray(parsedPayload)
        ? parsedPayload
        : {};
    } catch (_) {
      payload = { body: event.data?.text() || "You have a new Community notification." };
    }

    let targetUrl;
    try {
      targetUrl = new URL(payload.url || "/community?tab=notification", self.location.origin);
    } catch (_) {
      targetUrl = new URL("/community?tab=notification", self.location.origin);
    }
    if (targetUrl.origin !== self.location.origin) {
      targetUrl = new URL("/community?tab=notification", self.location.origin);
    }

    const title = typeof payload.title === "string" && payload.title.trim()
      ? payload.title.trim().slice(0, 120)
      : "Community";
    const userAgent = self.navigator?.userAgent || "";
    const isIOS = /iPhone|iPad|iPod/i.test(userAgent)
      || (self.navigator?.platform === "MacIntel" && self.navigator?.maxTouchPoints > 1);
    // iOS adds the Home Screen web app name to notifications automatically.
    // Leave the title empty when it is the same name to avoid rendering it twice.
    const displayTitle = isIOS && title === "Liuyanlin Community" ? "" : title;
    const body = typeof payload.body === "string" && payload.body.trim()
      ? payload.body.trim().slice(0, 500)
      : "You have a new Community notification.";
    const tag = typeof payload.tag === "string" && payload.tag.trim()
      ? payload.tag.trim().slice(0, 120)
      : "community-notification";

    await self.registration.showNotification(displayTitle, {
      body,
      tag,
      data: { url: targetUrl.href }
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    let targetUrl;
    try {
      targetUrl = new URL(
        event.notification.data?.url || "/community?tab=notification",
        self.location.origin
      );
    } catch (_) {
      targetUrl = new URL("/community?tab=notification", self.location.origin);
    }
    if (targetUrl.origin !== self.location.origin) {
      targetUrl = new URL("/community?tab=notification", self.location.origin);
    }

    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existingWindow = windows.find((client) => {
      try {
        return new URL(client.url).origin === self.location.origin;
      } catch (_) {
        return false;
      }
    });

    if (existingWindow) {
      try {
        await existingWindow.navigate(targetUrl.href);
        return await existingWindow.focus();
      } catch (_) {
        // If navigating an existing window is unavailable, open a new same-origin tab.
      }
    }
    return self.clients.openWindow(targetUrl.href);
  })());
});
