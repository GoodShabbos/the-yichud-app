// Only shows notifications. It never stores pages, so the app is always the latest version.
const messages = {
  accepted: ['A Shomer has accepted', 'Open the app to see who is coming.'],
  done: ['Shmira complete', 'The person no longer needs a Shomer. Thank you for helping.'],
};
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let kind;
  try { kind = e.data.json().kind; } catch { /* use the general message */ }
  const [title, body] = messages[kind] ?? ['The Yichud App', 'Open the app to see what has changed.'];
  e.waitUntil(self.registration.showNotification(title, { body, icon: '/icon.svg', tag: kind }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((all) => (all[0] ? all[0].focus() : self.clients.openWindow('/'))));
});
