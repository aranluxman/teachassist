// Offline copies are restricted to this app's public, static files.
// Login, marks, backup and chat requests are always network-only.
const SHELL = 'ta-shell-v18';
const PRECACHE = [
  'index.html', 'app.html', 'css/app-lock.css', 'css/assistant.css', 'css/calendar.css',
  'css/custom.css', 'css/glass.css', 'css/graph.css', 'css/guidance-hub.css', 'css/liquid.css',
  'css/mobile.css', 'css/motion.css', 'css/notes.css', 'css/polish.css', 'css/refresh.css',
  'css/signin.css', 'css/student-tools.css', 'css/style.css', 'css/ui.css', 'css/v5.css',
  'css/v6.css', 'css/v7.css', 'icons/apple-touch-icon.png', 'icons/icon-32.png',
  'icons/logo-176.webp', 'manifest.webmanifest', 'icons/icon-192.png',
  'js/app-lock.js', 'js/app-main.js', 'js/calendar-store.js', 'js/class-times.js',
  'js/cloud-store.js', 'js/config.js', 'js/course-names.js', 'js/courses.js', 'js/customize.js',
  'js/demo-data.js', 'js/device-sign-in.js', 'js/device-store.js', 'js/glass.js', 'js/history.js',
  'js/install.js', 'js/liquid-lens.js', 'js/motion.js', 'js/notifications.js', 'js/personalization.js',
  'js/request-signal.js', 'js/router.js', 'js/schedule.js', 'js/schools.js',
  'js/sign-in-progress.js', 'js/sign-in.js', 'js/site-address.js', 'js/student-store.js',
  'js/subjects.js', 'js/swipe.js', 'js/ta-client.js', 'js/teachers.js', 'js/term.js',
  'js/theme.js', 'js/ui-kit.js',
];
const OPTIONAL = [
  'data/schools.json', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'legal/legal.css',
  'legal/privacy.html', 'legal/delete.html', 'legal/terms.html',
  'js/assistant.js', 'js/calendar.js', 'js/course-detail.js', 'js/dreams.js',
  'js/evaluation-photo-store.js', 'js/evaluation-photos.js', 'js/gpa.js', 'js/grade-export.js',
  'js/grade-math.js', 'js/guidance.js', 'js/notes-store.js', 'js/notes.js',
  'js/notification-settings.js', 'js/ossd.js', 'js/profile.js', 'js/settings-panel.js',
  'js/settings.js', 'js/volunteer.js',
];

// Cloudflare Pages redirects HTML documents to clean paths. An offline
// navigation can ask for either spelling, including the root and /app.
const scope = self.registration.scope;
const files = new Map();
for (const path of [...PRECACHE, ...OPTIONAL]) {
  const key = new URL(path, scope);
  files.set(key.pathname, key.href);
  if (path.endsWith('.html')) files.set(key.pathname.slice(0, -5), key.href);
}
files.set(new URL(scope).pathname, new URL('index.html', scope).href);

function cacheable(key, response) {
  if (response.status !== 200 || /\b(?:no-store|private)\b/i.test(response.headers.get('Cache-Control') || '')) return false;
  if (!response.url) return true;
  const actual = new URL(response.url);
  return actual.origin === self.location.origin && !actual.search && files.get(actual.pathname) === key;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    // Finish staging the core before replacing a working offline version.
    // Small batches leave room for marks and user-initiated requests.
    const todo = [...PRECACHE];
    async function load() {
      while (todo.length) {
        const key = new URL(todo.shift(), scope).href;
        const response = await fetch(key, { cache: 'no-cache' });
        if (!cacheable(key, response)) throw new Error('App shell unavailable');
        await cache.put(key, response);
      }
    }
    await Promise.all(Array.from({ length: 4 }, load));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (/^ta-shell-v\d+$/.test(key) && key !== SHELL) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

async function fallback(key) {
  try {
    const cached = await (await caches.open(SHELL)).match(key);
    // Navigation requests cannot consume a cached redirect chain.
    if (cached?.redirected) return new Response(cached.body, cached);
    return cached;
  } catch { return null; }
}

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  const key = files.get(url.pathname);
  if (!key || req.headers.has('Authorization') || req.headers.has('Range')) return;
  let write;
  const result = (async () => {
    let response;
    try { response = await fetch(req); }
    catch (error) {
      const cached = await fallback(key);
      if (cached) return cached;
      throw error;
    }
    if (response.status >= 500) return (await fallback(key)) || response;
    // An explicit sign-in query can use the offline shell, but no query
    // string or personalized response is ever written to Cache Storage.
    if (!url.search && req.cache !== 'no-store' && cacheable(key, response)) {
      const copy = response.clone();
      write = caches.open(SHELL).then(cache => cache.put(key, copy)).catch(() => {});
    }
    return response;
  })();
  event.respondWith(result);
  // A full disk or disabled Cache Storage must not lose a network response.
  event.waitUntil(result.then(() => write, () => {}));
});

const isApp = client => /\/app(\.html)?$/.test(new URL(client.url).pathname);
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = windows.find(isApp);
    if (app) return app.focus();
    return self.clients.openWindow(new URL('app.html#courses', self.registration.scope).href);
  })());
});
