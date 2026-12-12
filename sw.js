// Mi Cartera — service worker: makes the app installable and usable offline.
const VERSION = 'micartera-v15';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png', './favicon.png'];
const LIB = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(SHELL);
    try { await c.add(new Request(LIB, { mode: 'cors' })); } catch (err) { /* se cacheará en el primer uso */ }
    self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

// ---------- Recordatorios con la app cerrada ----------
// La app guarda en IndexedDB ('micartera' › 'kv') la lista de recordatorios con su fecha.
// Android despierta al service worker de vez en cuando (periodicsync) y aquí se muestran los que tocan.
function kv(mode, fn) {
  return new Promise((res, rej) => {
    const r = indexedDB.open('micartera', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onerror = () => rej(r.error);
    r.onsuccess = () => { const t = r.result.transaction('kv', mode), q = fn(t.objectStore('kv')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); };
  });
}
const kvGet = k => kv('readonly', s => s.get(k)).catch(() => null);
const kvSet = (k, v) => kv('readwrite', s => s.put(v, k)).catch(() => null);

async function checkReminders() {
  if (await kvGet('serverPush')) return; // si el servidor manda las alertas, no se duplican aquí
  const rem = (await kvGet('reminders')) || [], shown = new Set((await kvGet('shown')) || []), now = Date.now();
  let changed = false;
  for (const r of rem) {
    if (r.at <= now && now <= r.until && !shown.has(r.id)) {
      await self.registration.showNotification(r.title, { body: r.body, tag: r.id, icon: 'icon-192.png', badge: 'icon-192.png', data: { open: 'avisos' } });
      shown.add(r.id); changed = true;
    }
  }
  if (changed) await kvSet('shown', [...shown].slice(-400));
}
// ---------- Alertas al instante desde tu servidor (push) ----------
// El servidor solo "despierta" al móvil; aquí se piden las alertas nuevas con tu clave y se muestran.
self.addEventListener('push', e => {
  e.waitUntil((async () => {
    const conn = (await kvGet('conn')) || {};
    const since = (await kvGet('pushSince')) || 0;
    let list = [];
    try {
      if (conn.worker && conn.key) {
        const r = await fetch(conn.worker.replace(/\/+$/, '') + '/api/alerts?since=' + since, { headers: { Authorization: 'Bearer ' + conn.key } });
        if (r.ok) list = await r.json();
      }
    } catch (err) { /* sin conexión */ }
    if (!Array.isArray(list) || !list.length) {
      await self.registration.showNotification('Mi Cartera', { body: 'Tienes avisos nuevos. Ábrela para verlos.', tag: 'push', icon: 'icon-192.png', badge: 'icon-192.png', data: { open: 'avisos' } });
      return;
    }
    await kvSet('pushSince', Math.max(...list.map(a => a.t)));
    const hist = (await kvGet('avisos')) || [];
    hist.unshift(...list.slice().reverse().map(a => ({ ...a, read: false, srv: true })));
    await kvSet('avisos', hist.slice(0, 60));
    const show = list.slice(-4);
    for (const a of show) await self.registration.showNotification(a.title, { body: a.body, tag: 'srv-' + a.id, icon: 'icon-192.png', badge: 'icon-192.png', data: { tk: a.tk } });
    if (list.length > show.length) await self.registration.showNotification(`Y ${list.length - show.length} avisos más`, { body: 'Ábrelos en la campana de Mi Cartera', tag: 'srv-mas', icon: 'icon-192.png', badge: 'icon-192.png', data: { open: 'avisos' } });
  })());
});

self.addEventListener('periodicsync', e => { if (e.tag === 'recordatorios') e.waitUntil(checkReminders()); });

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const data = e.notification.data || {};
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if ('focus' in c) { await c.focus(); c.postMessage({ open: data.tk ? 'ficha' : 'avisos', tk: data.tk }); return; } }
    await self.clients.openWindow('./');
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // La propia app: primero la red (para recibir mejoras), si no hay conexión, la copia guardada.
  if (url.origin === location.origin) {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) (await caches.open(VERSION)).put(req, res.clone());
        return res;
      } catch (err) {
        return (await caches.match(req, { ignoreSearch: true })) || (await caches.match('./index.html'));
      }
    })());
    return;
  }
  // Librería, fuentes y logos: primero la copia guardada, y se refresca en segundo plano.
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    const hit = await c.match(req);
    const net = fetch(req).then(res => { if (res && (res.ok || res.type === 'opaque')) c.put(req, res.clone()); return res; }).catch(() => null);
    return hit || (await net) || Response.error();
  })());
});
