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
    // The page can identify desktop-mode iPad more reliably than WorkerNavigator.
    const workerUrl = new URL(self.location.href || "/service-worker.js", self.location.origin);
    const isIOS = workerUrl.searchParams.get("platform") === "ios"
      || /iPhone|iPad|iPod/i.test(userAgent)
      || (self.navigator?.platform === "MacIntel" && self.navigator?.maxTouchPoints > 1);
    const body = typeof payload.body === "string" && payload.body.trim()
      ? payload.body.trim().slice(0, 500)
      : "You have a new Community notification.";
    const iosTitle = typeof payload.iosTitle === "string" ? payload.iosTitle.trim().slice(0, 120) : "";
    // WebKit adds its own "from <app name>" subtitle on iOS. A blank title can
    // make iOS display the app name again, so use a non-empty event title instead.
    const useIOSTitle = isIOS && title === "Liuyanlin Community";
    const useBodyAsTitle = useIOSTitle && (!iosTitle || iosTitle === title);
    const displayTitle = useIOSTitle ? (useBodyAsTitle ? body.slice(0, 120) : iosTitle) : title;
    const displayBody = useBodyAsTitle && body.length <= 120 ? "" : body;
    const tag = typeof payload.tag === "string" && payload.tag.trim()
      ? payload.tag.trim().slice(0, 120)
      : "community-notification";

    await self.registration.showNotification(displayTitle, {
      body: displayBody,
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
