import type { GtnIndex } from "./gtn-index.js";

export const GTN_INDEX_TTL_MS: number;
export const GTN_INDEX_STALE_RETRY_MS: number;

/**
 * Where a shell keeps the built index. The freshness rules are not the store's business; it
 * moves bytes and reports an age.
 */
export interface GtnIndexStore {
  /** Identifies the location, so two callers onto the same store share one build. */
  key: string;
  /** The stored index and its age, or undefined when there is nothing readable. */
  read(): { index: unknown; ageMs: number } | undefined;
  /** Replace the stored index. Must not throw. */
  write(index: GtnIndex): void;
}

/** Whether a stored payload is one this build can read (right version, non-empty). */
export function usable(index: unknown): boolean;

export function resetGtnIndexMemo(): void;

export function loadGtnIndex(opts: {
  store: GtnIndexStore;
  force?: boolean;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  fetchJson?: (url: string) => Promise<unknown>;
}): Promise<GtnIndex>;
