// Shows alerts even when the dashboard is closed.
addEventListener('install', () => skipWaiting());
addEventListener('activate', e => e.waitUntil(clients.claim()));
addEventListener('push', e => { let m = {}; try { m = e.data.json(); } catch {} e.waitUntil(registration.showNotification(m.title || 'Hotspot', { body: m.body || '', icon: 'icon-192.png', tag: 'router', renotify: true })); });
addEventListener('notificationclick', e => { e.notification.close(); e.waitUntil(clients.matchAll({ type: 'window' }).then(l => l.length ? l[0].focus() : clients.openWindow('./'))); });
