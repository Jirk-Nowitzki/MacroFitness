// MacroFitness service worker: shows weigh-in reminder notifications.
//
// Reminders are sent by the Cloudflare Worker (worker/reminders.js) as empty
// pushes, so the text lives here. Tapping the notification opens the Weight page.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('Time to weigh in ⚖️', {
    body: "Log today's weight in MacroFitness to keep your progress on track.",
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    tag: 'weigh-in',          // replaces an older reminder instead of stacking
    renotify: true,
    data: { url: '/weight.html' },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/weight.html', self.location.origin).href;
  event.waitUntil((async () => {
    const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const tab of tabs) {
      if (new URL(tab.url).origin === self.location.origin && 'focus' in tab) {
        await tab.focus();
        if ('navigate' in tab) return tab.navigate(target);
        return;
      }
    }
    return self.clients.openWindow(target);
  })());
});
