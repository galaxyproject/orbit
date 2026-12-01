/**
 * The GTN index's freshness policy: when a cached index may be served, when it must be rebuilt,
 * and what happens when a rebuild fails. Shell-neutral.
 *
 * Nothing here touches the filesystem. Building the index costs ~35 requests and ~26MB off
 * training.galaxyproject.org (shared/gtn-index.js explains why there is no cheaper way), so it is
 * built once and kept; *where* it is kept is the shell's business and arrives as a `GtnIndexStore`
 * -- a file under Orbit's state dir, a file under the MCP server's cache dir, IndexedDB in a
 * browser worker. The store moves bytes and reports an age; every rule below lives here, so the
 * shells cannot drift apart on them.
 *
 * This module is in the browser's import graph (`shared/` carries only a handful of Node edges and
 * pi-host.orbit.test.ts pins them), which is why the fs lives behind the seam rather than here.
 */

import { GTN_INDEX_VERSION, buildGtnIndex } from "./gtn-index.js";

/** How long a built index is served before it is rebuilt. */
export const GTN_INDEX_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * How long a *stale* index is served after a failed rebuild before another rebuild is attempted.
 *
 * Serving yesterday's tutorials beats erroring, but only until GTN is reachable again. Without
 * this the first outage pinned the stale copy for the life of the process: the memo was set and
 * never re-checked, so a session that happened to start during a blip never saw GTN recover.
 */
export const GTN_INDEX_STALE_RETRY_MS = 10 * 60 * 1000;

/**
 * @typedef {object} GtnIndexStore
 * @property {() => { index: any, ageMs: number } | undefined} read
 *   The stored index and how old it is, or undefined when there is nothing readable. Age is the
 *   store's business: a file uses its mtime.
 * @property {(index: any) => void} write
 *   Replace the stored index. Must not throw -- a store that cannot write costs a rebuild later,
 *   which is not worth failing a search over.
 * @property {string} key
 *   Identifies the storage location, so two callers onto the same store share one build.
 */

/** @type {Map<string, { index: any, at: number, stale: boolean }>} */
const memo = new Map();
/** @type {Map<string, Promise<any>>} */
const inFlight = new Map();

/** Drop the in-memory copy. Tests use it; nothing in a session needs to. */
export function resetGtnIndexMemo() {
  memo.clear();
  inFlight.clear();
}

/** Whether a memo entry may still be served. @param {{ at: number, stale: boolean }} entry */
function memoUsable(entry) {
  const age = Date.now() - entry.at;
  return age < (entry.stale ? GTN_INDEX_STALE_RETRY_MS : GTN_INDEX_TTL_MS);
}

/**
 * Whether a freshly built index is complete enough to persist.
 *
 * `buildGtnIndex` does not fail the whole build when one topic 503s -- losing one topic's
 * tutorials beats losing the search -- but the result is then a hole, and writing it over a
 * complete cache trades a transient GTN blip for a day of silently missing material. A partial
 * build is used for this call and kept in memory under the stale retry window; the stored copy is
 * left alone unless there is nothing stored, in which case partial beats empty.
 * @param {any} index
 */
function isComplete(index) {
  return (index?.failures?.length ?? 0) === 0;
}

/**
 * The index: from memory, then the store, then GTN.
 *
 * @param {{
 *   store: GtnIndexStore,
 *   force?: boolean,
 *   signal?: { aborted: boolean },
 *   onProgress?: (done: number, total: number) => void,
 *   fetchJson?: (url: string) => Promise<unknown>,
 * }} opts
 */
export async function loadGtnIndex(opts) {
  const { store } = opts;
  const key = store.key;

  if (!opts.force) {
    const held = memo.get(key);
    // Age-checked, unlike the first cut of this module, where `memo.has(key)` short-circuited the
    // TTL entirely: a desktop session left open for a week never refreshed, because the TTL was
    // only ever consulted on the store read that the memo skipped.
    if (held && memoUsable(held)) return held.index;

    const stored = store.read();
    if (stored && usable(stored.index)) {
      // A partial index gets the short window, not the full day. It is only ever stored when
      // there was nothing better, so it is a placeholder: serving it for 24h would turn one
      // 503 during the first build into a day of silently missing topics, which is the same
      // trade the write-side guard refuses.
      const complete = isComplete(stored.index);
      if (stored.ageMs < (complete ? GTN_INDEX_TTL_MS : GTN_INDEX_STALE_RETRY_MS)) {
        memo.set(key, { index: stored.index, at: Date.now() - stored.ageMs, stale: !complete });
        return stored.index;
      }
    }
  }

  const running = inFlight.get(key);
  if (running) return awaitWith(running, opts.signal);

  const build = (async () => {
    try {
      const index = await buildGtnIndex({
        fetchJson: opts.fetchJson ?? defaultFetchJson,
        onProgress: opts.onProgress,
      });
      const complete = isComplete(index);
      // A partial build is real work and answers this call, but it is only persisted when there
      // is nothing better already stored.
      if (complete || !usable(store.read()?.index)) store.write(index);
      memo.set(key, { index, at: Date.now(), stale: !complete });
      return index;
    } catch (error) {
      const stored = store.read();
      if (stored && usable(stored.index)) {
        // Marked stale, so it is re-checked in minutes rather than held for the day a fresh
        // index would have earned.
        memo.set(key, { index: stored.index, at: Date.now(), stale: true });
        return stored.index;
      }
      throw error;
    } finally {
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, build);
  return awaitWith(build, opts.signal);
}

/**
 * Wait for the shared build, but give up early if *this* caller is cancelled.
 *
 * The build deliberately does not take a caller's signal. One build serves every caller onto the
 * same store, so handing it the first caller's AbortSignal let that caller cancel the others:
 * Orbit passes the per-tool-call signal, two GTN tools can run at once, and the first call is the
 * slow one a user is most likely to interrupt -- which took the second call down with it. A
 * cancelled caller now stops waiting and the build runs on to populate the cache, which is the
 * work someone was about to want anyway.
 *
 * @param {Promise<any>} build @param {{ aborted: boolean, addEventListener?: Function } | undefined} signal
 */
function awaitWith(build, signal) {
  if (!signal) return build;
  if (signal.aborted) return Promise.reject(abortError());
  if (typeof signal.addEventListener !== "function") return build;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    const done = () => signal.removeEventListener?.("abort", onAbort);
    build.then(
      (v) => {
        done();
        resolve(v);
      },
      (e) => {
        done();
        reject(e);
      },
    );
  });
}

function abortError() {
  const err = new Error("GTN index load aborted");
  err.name = "AbortError";
  return err;
}

/** A stored payload this build can actually read. @param {any} index */
export function usable(index) {
  return index?.version === GTN_INDEX_VERSION && (index.materials?.length ?? 0) > 0;
}

/** @param {string} url */
async function defaultFetchJson(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
  return resp.json();
}
