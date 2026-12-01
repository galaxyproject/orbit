/**
 * The GTN index's freshness policy.
 *
 * This module shipped with no tests at all, which is how three separate staleness bugs got in:
 * the in-memory copy ignored the TTL, a single failed rebuild pinned the stale index for the life
 * of the process, and one caller's AbortSignal cancelled a build other callers were waiting on.
 * Each has a case below, named for the behaviour rather than the bug.
 *
 * No network and no filesystem: the store is a fake and the fetcher is injected, so every case
 * here is about the rules, which is the whole reason the rules were lifted out of the fs code.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  GTN_INDEX_STALE_RETRY_MS,
  GTN_INDEX_TTL_MS,
  loadGtnIndex,
  resetGtnIndexMemo,
} from "../shared/gtn-index-cache.js";
import { GTN_INDEX_VERSION } from "../shared/gtn-index.js";

/** A store held in memory, with an age the test controls. */
function fakeStore(key = "test") {
  const state: { index: any; writtenAt: number } | undefined = undefined;
  let held: typeof state = state;
  let writes = 0;
  return {
    key,
    read: () => (held ? { index: held.index, ageMs: Date.now() - held.writtenAt } : undefined),
    write(index: any) {
      writes += 1;
      held = { index, writtenAt: Date.now() };
    },
    /** Test helpers, not part of GtnIndexStore. */
    seed(index: any, ageMs = 0) {
      held = { index, writtenAt: Date.now() - ageMs };
    },
    get stored() {
      return held?.index;
    },
    get writes() {
      return writes;
    },
  };
}

/** A fetcher that serves `topics` topics, each with one material, counting its calls. */
function fakeGtn(opts: { fail?: Set<string>; marker?: string; delayMs?: number } = {}) {
  let calls = 0;
  const fetchJson = async (url: string) => {
    calls += 1;
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    if (url.endsWith("topics.json")) return { assembly: { title: "A" }, evolution: { title: "E" } };
    const topic = url.split("/").pop()!.replace(".json", "");
    if (opts.fail?.has(topic)) throw new Error(`HTTP 503 for ${topic}`);
    return {
      title: topic,
      materials: [
        { id: `${topic}/t1`, title: `${topic} ${opts.marker ?? "v1"}`, type: "tutorial" },
      ],
    };
  };
  return {
    fetchJson,
    get calls() {
      return calls;
    },
  };
}

const complete = () => ({
  version: GTN_INDEX_VERSION,
  built_at: new Date().toISOString(),
  topics: [],
  materials: [{ id: "assembly/t1", title: "stored", draft: false, workflows: [], tools: [] }],
  failures: [],
});

beforeEach(() => resetGtnIndexMemo());

describe("in-memory copy", () => {
  it("serves the held index inside the TTL without rebuilding", async () => {
    const store = fakeStore();
    const gtn = fakeGtn();
    await loadGtnIndex({ store, fetchJson: gtn.fetchJson });
    const calls = gtn.calls;
    await loadGtnIndex({ store, fetchJson: gtn.fetchJson });
    expect(gtn.calls).toBe(calls);
  });

  it("rebuilds once the TTL has passed, rather than holding it for the session", async () => {
    // The original bug: `memo.has(file)` short-circuited before the TTL was ever consulted, so a
    // desktop session left open for a week served the index it happened to build on day one.
    vi.useFakeTimers();
    try {
      const store = fakeStore();
      const first = fakeGtn({ marker: "day-one" });
      const a = await loadGtnIndex({ store, fetchJson: first.fetchJson });
      expect(a.materials[0].title).toContain("day-one");

      vi.advanceTimersByTime(GTN_INDEX_TTL_MS + 1);

      const second = fakeGtn({ marker: "day-two" });
      const b = await loadGtnIndex({ store, fetchJson: second.fetchJson });
      expect(b.materials[0].title).toContain("day-two");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a failed rebuild", () => {
  it("serves the stale stored index rather than erroring", async () => {
    const store = fakeStore();
    store.seed(complete(), GTN_INDEX_TTL_MS + 1);
    const index = await loadGtnIndex({
      store,
      fetchJson: async () => {
        throw new Error("ENOTFOUND training.galaxyproject.org");
      },
    });
    expect(index.materials[0].title).toBe("stored");
  });

  it("retries once the stale window is up, instead of pinning it for the process", async () => {
    // The original bug: the stale copy went into the memo with no timestamp, so the first outage
    // meant yesterday's tutorials for as long as the process lived -- GTN coming back changed
    // nothing, because nothing ever looked again.
    vi.useFakeTimers();
    try {
      const store = fakeStore();
      store.seed(complete(), GTN_INDEX_TTL_MS + 1);
      const stale = await loadGtnIndex({
        store,
        fetchJson: async () => {
          throw new Error("GTN is down");
        },
      });
      expect(stale.materials[0].title).toBe("stored");

      vi.advanceTimersByTime(GTN_INDEX_STALE_RETRY_MS + 1);

      const back = fakeGtn({ marker: "recovered" });
      const fresh = await loadGtnIndex({ store, fetchJson: back.fetchJson });
      expect(fresh.materials[0].title).toContain("recovered");
    } finally {
      vi.useRealTimers();
    }
  });

  it("propagates the error when there is nothing stored to fall back to", async () => {
    await expect(
      loadGtnIndex({
        store: fakeStore(),
        fetchJson: async () => {
          throw new Error("GTN is down");
        },
      }),
    ).rejects.toThrow("GTN is down");
  });
});

describe("a partial build", () => {
  it("is not written over a complete cached index", async () => {
    // dSizovs, reviewing #665: a 503 on one topic replaced a good cache with a holed one, and it
    // was then served as fresh for a day.
    const store = fakeStore();
    store.seed(complete(), GTN_INDEX_TTL_MS + 1);
    const writesBefore = store.writes;

    const index = await loadGtnIndex({
      store,
      fetchJson: fakeGtn({ fail: new Set(["assembly"]) }).fetchJson,
    });

    expect(index.failures.map((f: any) => f.topic)).toEqual(["assembly"]);
    expect(store.writes).toBe(writesBefore);
    expect(store.stored.materials[0].title).toBe("stored");
  });

  it("is stored when there is nothing better, because partial beats empty", async () => {
    const store = fakeStore();
    const index = await loadGtnIndex({
      store,
      fetchJson: fakeGtn({ fail: new Set(["assembly"]) }).fetchJson,
    });
    expect(index.failures).toHaveLength(1);
    expect(store.stored).toBeDefined();
  });

  it("is re-attempted after the stale window rather than held for the full day", async () => {
    vi.useFakeTimers();
    try {
      const store = fakeStore();
      await loadGtnIndex({ store, fetchJson: fakeGtn({ fail: new Set(["assembly"]) }).fetchJson });
      vi.advanceTimersByTime(GTN_INDEX_STALE_RETRY_MS + 1);
      const healthy = fakeGtn({ marker: "whole" });
      const index = await loadGtnIndex({ store, fetchJson: healthy.fetchJson });
      expect(index.failures).toHaveLength(0);
      expect(index.materials).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("concurrent callers", () => {
  it("share one build rather than each pulling 26MB", async () => {
    const store = fakeStore();
    const gtn = fakeGtn({ delayMs: 5 });
    const [a, b] = await Promise.all([
      loadGtnIndex({ store, fetchJson: gtn.fetchJson }),
      loadGtnIndex({ store, fetchJson: gtn.fetchJson }),
    ]);
    expect(a).toBe(b);
    expect(gtn.calls).toBe(3); // topics.json + two topics, fetched once
  });

  it("let one caller cancel without cancelling the others", async () => {
    // The original bug: the shared build took the first caller's AbortSignal, so cancelling one
    // GTN tool call rejected every other call waiting on the same build -- and the first call is
    // the slow one a user is most likely to interrupt.
    const store = fakeStore();
    const gtn = fakeGtn({ delayMs: 10 });
    const ac = new AbortController();

    const cancelled = loadGtnIndex({ store, fetchJson: gtn.fetchJson, signal: ac.signal });
    const other = loadGtnIndex({ store, fetchJson: gtn.fetchJson });
    ac.abort();

    await expect(cancelled).rejects.toThrow(/abort/i);
    await expect(other).resolves.toMatchObject({ failures: [] });
  });

  it("rejects a caller whose signal is already aborted", async () => {
    await expect(
      loadGtnIndex({
        store: fakeStore(),
        fetchJson: fakeGtn().fetchJson,
        signal: AbortSignal.abort(),
      }),
    ).rejects.toThrow(/abort/i);
  });
});

describe("a stored index this build cannot read", () => {
  it("is rebuilt rather than served", async () => {
    const store = fakeStore();
    store.seed({ ...complete(), version: GTN_INDEX_VERSION - 1 });
    const gtn = fakeGtn({ marker: "rebuilt" });
    const index = await loadGtnIndex({ store, fetchJson: gtn.fetchJson });
    expect(index.materials[0].title).toContain("rebuilt");
  });

  it("does not count as a fallback when a rebuild fails", async () => {
    const store = fakeStore();
    store.seed({ ...complete(), materials: [] }, GTN_INDEX_TTL_MS + 1);
    await expect(
      loadGtnIndex({
        store,
        fetchJson: async () => {
          throw new Error("GTN is down");
        },
      }),
    ).rejects.toThrow("GTN is down");
  });
});
