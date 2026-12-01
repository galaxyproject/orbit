/**
 * The GtnIndexStore over the real file system: Orbit's bytes for the GTN index.
 *
 * The freshness rules live in shared/gtn-index-cache.js, which stays free of Node imports so the
 * browser worker can carry it (pi-host.orbit.test.ts pins every Node edge under `shared/`). This
 * file is the fs half, and it sits beside the 60-odd other Node-touching modules in
 * extensions/orbit, the same split provenance-fs.ts / provenance-fs-file.ts already uses.
 */

import fs from "node:fs";
import path from "node:path";
import type { GtnIndexStore } from "../../shared/gtn-index-cache.js";
import { resolveStateDir } from "../../shared/state-dir.js";

/** Orbit keeps the GTN index beside its other caches: `<state dir>/cache/gtn/index.json`. */
export function gtnIndexFile(): string {
  return path.join(resolveStateDir(), "cache", "gtn", "index.json");
}

/**
 * A store backed by one JSON file.
 *
 * Exported taking a path rather than resolving one, so the MCP server and the tests can point it
 * somewhere else without a second copy of the read/write logic.
 */
export function fileGtnIndexStore(file: string): GtnIndexStore {
  return {
    key: file,

    read() {
      try {
        const stat = fs.statSync(file);
        return {
          index: JSON.parse(fs.readFileSync(file, "utf-8")) as unknown,
          ageMs: Math.max(0, Date.now() - stat.mtimeMs),
        };
      } catch {
        // Absent, unreadable or not JSON: all mean "nothing cached", and all cost a rebuild.
        return undefined;
      }
    },

    write(index: unknown) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // Write beside the target and rename, so a crash mid-write cannot leave a half-written
        // index that the next session would parse as a cache hit.
        const tmp = `${file}.${process.pid}.tmp`;
        try {
          fs.writeFileSync(tmp, JSON.stringify(index), "utf-8");
          fs.renameSync(tmp, file);
        } catch (err) {
          try {
            fs.rmSync(tmp, { force: true });
          } catch {
            /* the temp file is the lesser problem */
          }
          throw err;
        }
      } catch (err) {
        // A cache we cannot write costs a rebuild next time, nothing more.
        console.error("[gtn] index cache write failed:", err);
      }
    },
  };
}

/** The store Orbit's GTN tools use. */
export function orbitGtnIndexStore(): GtnIndexStore {
  return fileGtnIndexStore(gtnIndexFile());
}
