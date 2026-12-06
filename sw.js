"use strict";
/* RAWSTATE service worker — Web Push for admin order notifications.
 * Deliberately no offline cache: the storefront must never go stale. */
self.addEventListener("install", function () {
  self.skipWaiting();
});
self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", function (event) {
  var data = { title: "Order Baru — RAWSTATE", body: "Pesanan baru masuk.", url: "/" };
  if (event.data) {
    try {
      var j = event.data.json();
      if (j.title) data.title = j.title;
      if (j.body) data.body = j.body;
      if (j.url) data.url = j.url;
      if (j.tag) data.tag = j.tag;
    } catch (e) {
      data.body = event.data.text() || data.body;
    }
  }
  var opts = {
    body: data.body,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    vibrate: [200, 100, 200],
    tag: data.tag || "order-baru",
    renotify: true,
    data: { url: data.url },
  };
  event.waitUntil(self.registration.showNotification(data.title, opts));
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (wins) {
      for (var i = 0; i < wins.length; i++) {
        if (wins[i].url.indexOf(url) !== -1 || wins[i].url.indexOf(self.location.origin) === 0) {
          return wins[i].focus();
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
