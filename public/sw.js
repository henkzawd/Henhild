/* Familie service worker. Hand-written and small on purpose. */
const VERSION = "v3";
const STATIC_CACHE = `static-${VERSION}`;
const PAGE_CACHE = `pages-${VERSION}`;
const OFFLINE_URL = "/offline";
// Money and settings are never kept on the phone.
const PRIVATE = ["/budsjett", "/abonnementer", "/innstillinger"];
const isPrivate = (path) => PRIVATE.some((p) => path === p || path.startsWith(`${p}/`));

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => cache.addAll([OFFLINE_URL, "/icons/icon-192.png"]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== STATIC_CACHE && k !== PAGE_CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/auth/")) return;

  // Build assets are content-hashed: cache first.
  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(STATIC_CACHE).then((c) => c.put(request, copy));
            }
            return res;
          }),
      ),
    );
    return;
  }

  // Pages: network first, fall back to the last copy, then to the offline page.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res.ok && !res.redirected && !isPrivate(url.pathname)) {
            const copy = res.clone();
            caches.open(PAGE_CACHE).then((c) => c.put(request, copy));
          }
          return res;
        })
        .catch(
          async () =>
            (await caches.match(request, { ignoreVary: true })) ||
            // "/handleliste?liste=…" opens the list page that was kept.
            (await caches.match(request, { ignoreVary: true, ignoreSearch: true })) ||
            caches.match(OFFLINE_URL),
        ),
    );
  }
});

// Moving around inside the app never loads a whole page, so the list page asks to be kept, with everything it needs.
self.addEventListener("message", (event) => {
  if (event.data?.type !== "keep-page" || event.data.url !== "/handleliste") return;
  event.waitUntil(keepPage(event.data.url).catch(() => {}));
});

async function keepPage(url) {
  const pages = await caches.open(PAGE_CACHE);
  const kept = await pages.match(url, { ignoreVary: true });
  // The goods themselves are kept by the page; the frame around them only needs to be fairly new.
  if (kept && Date.now() - Date.parse(kept.headers.get("date") || 0) < 60 * 60 * 1000) return;
  const res = await fetch(url, { credentials: "same-origin", headers: { Accept: "text/html" } });
  if (!res.ok || res.redirected) return;
  const html = await res.clone().text();
  const assets = [...new Set(html.match(/\/_next\/static\/[^"'\\\s<>)]+/g) || [])];
  const files = await caches.open(STATIC_CACHE);
  await Promise.all(
    assets.map(async (asset) => {
      if (await caches.match(asset)) return;
      const file = await fetch(asset);
      if (file.ok) await files.put(asset, file);
    }),
  );
  await pages.put(url, res);
}

// Reminders ---------------------------------------------------------------

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "3. skift", body: event.data ? event.data.text() : "" };
  }
  const options = {
    body: data.body || "",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: data.tag,
    renotify: Boolean(data.tag),
    data,
  };
  // Buttons show on Android and desktop. iPhone shows the notification without them;
  // tapping it opens the task with the same buttons.
  if (data.taskId && data.token) {
    options.actions = [
      { action: "done", title: "Gjort" },
      { action: "snooze", title: "Utsett 1 time" },
    ];
  }
  event.waitUntil(self.registration.showNotification(data.title || "3. skift", options));
});

self.addEventListener("notificationclick", (event) => {
  const data = event.notification.data || {};
  event.notification.close();

  if ((event.action === "done" || event.action === "snooze") && data.taskId) {
    event.waitUntil(
      fetch("/api/push/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId: data.taskId, token: data.token, action: event.action, preset: "1h" }),
      })
        .then((res) => {
          if (!res.ok) throw new Error("Not saved");
        })
        // It wasn't saved, so open the task instead of letting them think it was.
        .catch(() => self.clients.openWindow(data.url || "/oppgaver")),
    );
    return;
  }

  const target = new URL(data.url || "/", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client) {
          client.navigate(target);
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
