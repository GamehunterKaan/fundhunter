// Service worker: makes the site open instantly on a return visit, and work
// with no connection at all.
//
// The case for it here is not really offline. It is that every visitor
// downloads data/funds.json on boot — 475KB gzipped and growing with the
// universe — plus five source files, before anything can be drawn. All of it is
// static, all of it changes once a night, and a browser that already has
// yesterday's copy should not be waiting on the network to draw a page.
//
// Four rules, and the differences between them are the whole design:
//
//   the document      network first. A deploy has to be able to reach people.
//                     The cached copy is the fallback, not the default.
//   data/             network first, for the same reason and more urgently.
//                     See below.
//   the source        from cache immediately, and replaced as ONE set. The
//                     modules import from each other, so a new ui.js over an old
//                     core.js is not an old page, it is a blank one.
//   everything else   stale while revalidate: answer from cache immediately,
//   same-origin       fetch in the background, keep the new copy for next time.
//   cross-origin      never touched. The live tape and the quote scan are the
//                     only two, both are 15-minute market data, and a cached
//                     price is a WRONG price rather than an old page.
//
// Why data/ cannot be stale-while-revalidate, though it was: the files there are
// rewritten once a night and read once a day, and those two numbers are the same
// number. A visitor who opens the site daily is served the copy fetched on the
// previous visit, every visit — the fresh one is only ever the copy nobody looks
// at. That is not a cache occasionally being behind, it is a cache that is
// structurally never right, and on a page whose headline figure is a price it
// showed people yesterday's price and called it today's.
//
// It is not costly to fix, because these files carry ETags. Asking costs a 304
// and no bytes at all on the days nothing changed; the one day it did change is
// the one day the download is worth making. Every figure is still stamped with
// the date it closed on, which is what makes the offline fallback honest — but
// a date stamp is an explanation of a stale number, not a substitute for a
// fresh one.

// Bump to retire every previous cache. There is no build step and no hashed
// filenames, so this constant is the only thing that can force one.
const VERSION = 'fh-v4';

/** Where a newer set of the source waits until the next page load takes it. */
const PENDING = `${VERSION}-next`;

/** Paths whose freshness is the point, and the one subtree inside them that is not. */
const DATA = /\/data\//;
const LOGOS = /\/data\/logos\//;

/** How long a data request may hold the page up before the cache answers instead. */
const DATA_TIMEOUT_MS = 3000;

/**
 * What is worth having before it is asked for.
 *
 * The source, and the rest of the shell. Deliberately NOT funds.json: it is the
 * biggest thing here, and precaching it would make the first visit slower to
 * serve a second visit that may never come.
 */
const CODE = [
  './core.js',
  './ui.js',
  './analytics.js',
  './quotes.js',
  './live.js',
  './styles.css',
];
const SHELL = [
  './',
  './index.html',
  './icon.svg',
  './site.webmanifest',
];

const isCode = (url) => CODE.some((file) => url.pathname === new URL(file, self.location.href).pathname);

/**
 * The whole source, or an error if any one file of it would not come.
 *
 * The cache mode is not decoration: GitHub Pages lets a browser reuse a file for
 * ten minutes without asking, so a plain fetch straight after a deploy fills a
 * new cache with the old source.
 */
function fetchCode(mode) {
  return Promise.all(CODE.map(async (file) => {
    const response = await fetch(new Request(file, { cache: mode }));
    if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
    return [file, response];
  }));
}

const putAll = (cache, files) =>
  Promise.all(files.map(([file, response]) => cache.put(file, response)));

/** Look for a newer source behind a page load, and set it aside for the next one. */
async function refreshCode() {
  try {
    const files = await fetchCode('no-cache');
    await putAll(await caches.open(PENDING), files);
  } catch {
    // One file short is no set at all; the one in use stays as it is.
  }
}

/**
 * Take the set that was put aside, if all of it is there.
 *
 * Done before a document is answered and never in the middle of a page, which is
 * the only moment when nobody has half of the old one.
 */
async function takePending() {
  const next = await caches.open(PENDING);
  const files = await Promise.all(CODE.map(async (file) => [file, await next.match(file)]));
  if (files.some(([, response]) => !response)) return;
  await putAll(await caches.open(VERSION), files);
  await caches.delete(PENDING);
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    // The source all together: without every file of it there is no version to
    // install, the previous worker carries on, and the browser tries again.
    const code = await fetchCode('reload');
    const cache = await caches.open(VERSION);
    await putAll(cache, code);
    // The rest individually, and tolerantly: a renamed icon must not leave the
    // worker permanently uninstalled.
    await Promise.all(SHELL.map((url) =>
      cache.add(new Request(url, { cache: 'reload' })).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

/** Put a response in the cache, if it is one worth keeping. */
async function keep(request, response) {
  // `basic` excludes opaque cross-origin responses, which have no status worth
  // trusting and would poison the cache with something unreadable.
  if (!response || !response.ok || response.type !== 'basic') return response;
  const cache = await caches.open(VERSION);
  cache.put(request, response.clone()).catch(() => {});
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // The live tape and the quote scan. Never cached, never intercepted: a stale
  // quote is a wrong number, and this worker has no business between the page
  // and a market feed.
  if (url.origin !== self.location.origin) return;

  // The document: network first, so a deploy is not held back by a cache. The
  // cached copy answers only when the network cannot.
  if (request.mode === 'navigate') {
    // Never a reason for the page not to open: a full disk leaves the old set.
    const taken = takePending().catch(() => {});
    event.waitUntil(taken.then(refreshCode));
    event.respondWith((async () => {
      await taken;
      try {
        return await keep(request, await fetch(request));
      } catch {
        return (await caches.match(request))
          ?? (await caches.match('./index.html'))
          ?? Response.error();
      }
    })());
    return;
  }

  // The data. Network first, with the cache as the fallback rather than the
  // default — see the note at the top of this file.
  //
  // Logos are the exception and stay on the rule below: 632 near-immutable
  // files, a screenful of them at a time, where being a night late costs a
  // monogram nobody notices and asking would cost a round trip per row.
  if (DATA.test(url.pathname) && !LOGOS.test(url.pathname)) {
    event.respondWith((async () => {
      const network = fetch(request).catch(() => null);
      // A connection that hangs is worse than one that fails outright: with no
      // bound, a boot on a dead network waits out the browser's own timeout
      // while a perfectly good copy sits in the cache. The budget is five times
      // what a changed funds.json takes to arrive in full. Cleared on the way
      // out, so the common case does not leave a timer behind per request.
      let timer;
      const budget = new Promise((resolve) => { timer = setTimeout(resolve, DATA_TIMEOUT_MS); });
      const fresh = await Promise.race([network, budget]);
      clearTimeout(timer);
      if (fresh?.ok) return keep(request, fresh);

      // Still in flight, or back with a 404: last night's copy beats both a
      // spinner and an error.
      const cached = await caches.match(request);
      if (cached) {
        event.waitUntil(network.then((r) => (r?.ok ? keep(request, r) : null)));
        return cached;
      }
      // Nothing cached, so there is nothing to do but wait it out. A first
      // visit has to pay for its data whatever the connection is doing.
      return (await network) ?? Response.error();
    })());
    return;
  }

  // The source, from the set in use. A file missing from it is not kept when it
  // comes: on its own it could be of another version than the rest.
  if (isCode(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(VERSION);
      return (await cache.match(request)) ?? fetch(request);
    })());
    return;
  }

  // Everything else same-origin: the logos, the icon, the manifest. Answer from
  // cache at once and refresh behind it. Being a visit behind is the right trade
  // here in a way it never was for the data — nothing in this group is a figure
  // anybody reads.
  event.respondWith((async () => {
    const cached = await caches.match(request);
    const network = fetch(request)
      .then((response) => keep(request, response))
      .catch(() => null);
    if (cached) {
      // Not awaited: the whole point is that the page does not wait for it.
      event.waitUntil(network);
      return cached;
    }
    return (await network) ?? Response.error();
  })());
});
