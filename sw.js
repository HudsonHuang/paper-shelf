/* Paper Shelf — PDF cache.
 *
 * The reader asks for PDFs with byte ranges (PDF.js), so a plain cache would
 * only ever store partial responses. This worker keeps one full copy per PDF
 * and answers both full and ranged requests from it. Everything else on the
 * site is untouched: the handler only takes over `/pdfs/*.pdf`.
 */
const CACHE = "paper-shelf-pdfs-v1";
const MAX_BYTES = 80 * 1024 * 1024;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function isPdf(url) {
  const path = new URL(url).pathname;
  return path.includes("/pdfs/") && path.toLowerCase().endsWith(".pdf");
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !isPdf(request.url)) return;
  event.respondWith(handle(request));
});

async function handle(request) {
  const cache = await caches.open(CACHE);
  const range = request.headers.get("range");

  if (!range) {
    const hit = await cache.match(request.url, { ignoreVary: true, ignoreSearch: true });
    if (hit) return hit;
  } else {
    // Ranged request: serve a slice of a previously cached full copy.
    const hit = await cache.match(request.url, { ignoreVary: true, ignoreSearch: true });
    if (hit) {
      try {
        const buffer = await hit.arrayBuffer();
        return slice(buffer, range);
      } catch (_) {
        // fall through to the network
      }
    }
  }

  const response = await fetch(request);
  if (!range && response.status === 200) {
    const length = Number(response.headers.get("content-length") || 0);
    if (length && length <= MAX_BYTES) {
      const copy = response.clone();
      cache.put(request.url, copy).catch(() => {});
    }
  }
  return response;
}

function slice(buffer, rangeHeader) {
  const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
  const total = buffer.byteLength;
  const base = {
    "Content-Type": "application/pdf",
    "Accept-Ranges": "bytes",
  };
  if (!match) return new Response(buffer, { status: 200, headers: base });
  let start = match[1] ? parseInt(match[1], 10) : 0;
  let end = match[2] ? parseInt(match[2], 10) : total - 1;
  if (!Number.isFinite(start) || start < 0) start = 0;
  if (!Number.isFinite(end) || end >= total) end = total - 1;
  if (start > end || start >= total) {
    return new Response(null, {
      status: 416,
      headers: { ...base, "Content-Range": `bytes */${total}` },
    });
  }
  const chunk = buffer.slice(start, end + 1);
  return new Response(chunk, {
    status: 206,
    headers: {
      ...base,
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Content-Length": String(chunk.byteLength),
    },
  });
}
