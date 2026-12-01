/**
 * Where this server keeps its index. The freshness rules live in the vendored
 * gtn-index-cache.js; this is only the bytes.
 *
 * Orbit points it at its own state dir through GTN_MCP_CACHE_DIR; standing alone it uses the
 * usual per-user cache location.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** @returns {string} */
export function cacheFile() {
  const configured = process.env.GTN_MCP_CACHE_DIR;
  if (configured) return path.join(configured, "index.json");
  const base =
    process.env.XDG_CACHE_HOME ||
    (process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Caches")
      : path.join(os.homedir(), ".cache"));
  return path.join(base, "gtn-mcp", "index.json");
}

/**
 * A GtnIndexStore over one JSON file.
 * @param {string} file
 */
export function fileStore(file) {
  return {
    key: file,

    read() {
      try {
        const stat = fs.statSync(file);
        return {
          index: JSON.parse(fs.readFileSync(file, "utf-8")),
          ageMs: Math.max(0, Date.now() - stat.mtimeMs),
        };
      } catch {
        return undefined;
      }
    },

    /** @param {any} index */
    write(index) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // Write beside the target and rename, so a crash mid-write cannot leave a half-written
        // index that the next run would parse as a cache hit.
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
        // stdout carries the JSON-RPC stream; diagnostics must not go there.
        process.stderr.write(`[gtn-mcp] index cache write failed: ${err?.message ?? err}\n`);
      }
    },
  };
}
