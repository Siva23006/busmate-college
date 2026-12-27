// Tiny in-memory cache for data many passengers ask for at once (routes, stops, timetable,
// the bus list). Entries live a few seconds; admin changes clear the network entries at once.
const store = new Map(); // key -> { at, ttl, value | promise }

/** Returns the cached value for `key`, or runs `load()` once (concurrent callers share it). */
async function memo(key, ttlMs, load) {
  const hit = store.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
  if (store.size > 2000) { // long-running server: drop entries that have expired
    const now = Date.now();
    for (const [k, e] of store) if (now - e.at >= e.ttl) store.delete(k);
  }
  const value = load();
  store.set(key, { at: Date.now(), ttl: ttlMs, value });
  try {
    return await value;
  } catch (err) {
    store.delete(key); // never cache a failure
    throw err;
  }
}

function clear(prefix = '') {
  for (const k of store.keys()) if (k.startsWith(prefix)) store.delete(k);
}

module.exports = { memo, clear };
