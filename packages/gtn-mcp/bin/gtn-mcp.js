#!/usr/bin/env node
// stdio entry point for the GTN MCP server.
//
// MCP over stdio puts one JSON-RPC message per line on stdout, so nothing else may be written
// there: every diagnostic in this file goes to stderr, or it would corrupt the stream.

import fs from "node:fs";
import readline from "node:readline";
import { loadGtnIndex } from "../lib/vendor/gtn-index-cache.js";
import { cacheFile, fileStore } from "../lib/store.js";
import { handleMcpMessage } from "../lib/server.js";

const file = cacheFile();
const store = fileStore(file);

const ctx = {
  getIndex: () => loadGtnIndex({ store }),
  /** The tools that reach past the index do their own fetching through this. */
  fetchJson: async (url) => {
    const resp = await fetch(url);
    // A 404 is an answer for the public server listing, not a failure.
    if (resp.status === 404) return undefined;
    if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
    return resp.json();
  },
};

/** One line out, one message. */
function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

/**
 * Work that must finish before the process may exit.
 *
 * stdin closing does not mean the work is done: a tool that fetches can still be in flight, and
 * exiting on `close` drops its reply. A client that keeps the pipe open never notices, but one
 * that writes its requests and closes -- a script, a test -- loses exactly the slow answers.
 *
 * `--build-index` goes in here too. It used to sit outside this set, so
 * `gtn-mcp --build-index < /dev/null` closed stdin immediately, found nothing pending and exited
 * 0 in half a second having written no index and printed no error -- silently, in the two places
 * the flag exists for, a postinstall step and a cron entry, both of which close stdin.
 */
const pending = new Set();

/** Register a promise as work in flight, and keep the set clean. */
function track(work) {
  pending.add(work);
  work.finally(() => pending.delete(work));
  return work;
}

if (process.argv.includes("--build-index")) {
  // A way to pay the one slow call up front.
  track(
    loadGtnIndex({ store, force: true }).then(
      (index) => {
        process.stderr.write(
          `[gtn-mcp] indexed ${index.materials.length} materials to ${file}\n` +
            (index.failures.length
              ? `[gtn-mcp] ${index.failures.length} topic(s) failed: ` +
                `${index.failures.map((f) => f.topic).join(", ")}\n`
              : ""),
        );
        // A partial index is not a successful build: a caller priming a cache wants to know, and
        // a non-zero exit is how a postinstall or a cron entry finds out.
        process.exitCode = index.failures.length ? 2 : 0;
      },
      (error) => {
        process.stderr.write(`[gtn-mcp] index build failed: ${error?.message ?? error}\n`);
        process.exitCode = 1;
      },
    ),
  );
} else if (!fs.existsSync(file)) {
  process.stderr.write(`[gtn-mcp] no cached index yet; the first search will build one\n`);
}

const rl = readline.createInterface({ input: process.stdin });

rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }
  // Messages are answered as they complete rather than in order: JSON-RPC matches on id, and
  // serialising them would make a slow first call (the index build) block every later one.
  track(
    handleMcpMessage(message, ctx)
      .then((response) => {
        if (response) send(response);
      })
      .catch((error) => {
        process.stderr.write(`[gtn-mcp] ${error?.stack ?? error}\n`);
        if (message?.id !== undefined && message?.id !== null) {
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32603, message: String(error?.message ?? error) },
          });
        }
      }),
  );
});

rl.on("close", () => {
  // Drain, then go. New work cannot arrive once stdin is closed, but work already running can
  // still start more of its own, so this settles repeatedly rather than once.
  void (async () => {
    while (pending.size) await Promise.allSettled([...pending]);
    // stdout is a pipe, so a write is not on the wire when `write` returns, and `process.exit`
    // discards whatever is still buffered -- which drops exactly the last reply this drain
    // exists to deliver. Rare enough to pass most runs and fail under load.
    if (process.stdout.writableLength > 0) {
      await new Promise((resolve) => process.stdout.once("drain", resolve));
    }
    process.exit(process.exitCode ?? 0);
  })();
});
