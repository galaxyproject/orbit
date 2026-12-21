import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  loadSessionHistory,
  MAX_ARGUMENT_CHARS,
  MAX_GALAXY_RESULT_CHARS,
  MAX_RESULT_CHARS,
} from "../app/src/main/session-replay.js";

/** Writes pi session entries to a temporary file and returns its path. */
function sessionFile(entries: unknown[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-replay-"));
  const file = path.join(dir, "session.jsonl");
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n"));
  return file;
}

const message = (message: Record<string, unknown>) => ({ type: "message", message });

describe("loadSessionHistory", () => {
  it("keeps each message's timestamp, and each tool call's arguments, result and times", () => {
    const file = sessionFile([
      { type: "session", cwd: "/x" },
      message({ role: "user", content: [{ type: "text", text: "Run cat" }], timestamp: 100 }),
      message({
        role: "assistant",
        content: [
          { type: "thinking", thinking: "…" },
          { type: "toolCall", id: "c1", name: "run_tool", arguments: { tool_id: "cat1" } },
        ],
        timestamp: 200,
      }),
      message({
        role: "toolResult",
        toolCallId: "c1",
        toolName: "run_tool",
        content: [{ type: "text", text: '{"success":true}' }],
        isError: false,
        durationMs: 150,
        timestamp: 400,
      }),
      message({ role: "assistant", content: [{ type: "text", text: "Done." }], timestamp: 500 }),
    ]);
    expect(loadSessionHistory(file)).toEqual([
      { role: "user", text: "Run cat", timestamp: 100 },
      {
        role: "assistant",
        text: "",
        timestamp: 200,
        tools: [
          {
            id: "c1",
            name: "run_tool",
            arguments: { tool_id: "cat1" },
            resultText: '{"success":true}',
            isError: false,
            startedAt: 250,
            endedAt: 400,
          },
        ],
      },
      { role: "assistant", text: "Done.", timestamp: 500 },
    ]);
  });

  it("cuts a long result and long argument strings short, keeping the arguments' shape", () => {
    const script = "x".repeat(MAX_ARGUMENT_CHARS + 500);
    const output = "y".repeat(MAX_RESULT_CHARS + 500);
    const file = sessionFile([
      message({ role: "user", content: [{ type: "text", text: "Run it" }], timestamp: 100 }),
      message({
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "c1",
            name: "bash",
            arguments: { command: script, timeout: 30, env: [{ name: "A", value: script }] },
          },
        ],
        timestamp: 200,
      }),
      message({
        role: "toolResult",
        toolCallId: "c1",
        content: [{ type: "text", text: output }],
        timestamp: 300,
      }),
    ]);
    const [tool] = loadSessionHistory(file)[1].tools!;
    const short = `${"x".repeat(MAX_ARGUMENT_CHARS)}…`;
    expect(tool.arguments).toEqual({
      command: short,
      timeout: 30,
      env: [{ name: "A", value: short }],
    });
    expect(tool.resultText).toBe(`${"y".repeat(MAX_RESULT_CHARS)}…`);
  });

  it("keeps a Galaxy result whole, for What's Happening to read", () => {
    const envelope = `{"success":true,"data":"${"z".repeat(10_000)}"}`;
    const notJson = "z".repeat(10_000);
    const tooBig = `{"success":true,"data":"${"z".repeat(MAX_GALAXY_RESULT_CHARS)}"}`;
    const call = (id: string, text: string, at: number) => [
      message({
        role: "assistant",
        content: [{ type: "toolCall", id, name: "run_tool" }],
        timestamp: at,
      }),
      message({
        role: "toolResult",
        toolCallId: id,
        content: [{ type: "text", text }],
        timestamp: at + 1,
      }),
    ];
    const file = sessionFile([
      message({ role: "user", content: [{ type: "text", text: "Go" }], timestamp: 100 }),
      ...call("c1", envelope, 200),
      ...call("c2", notJson, 300),
      ...call("c3", tooBig, 400),
    ]);
    const results = loadSessionHistory(file)
      .flatMap((s) => s.tools ?? [])
      .map((t) => t.resultText);
    expect(results).toEqual([
      envelope,
      `${notJson.slice(0, MAX_RESULT_CHARS)}…`,
      `${tooBig.slice(0, MAX_RESULT_CHARS)}…`,
    ]);
  });

  it("leaves out the session-start prompt and messages with no text", () => {
    const file = sessionFile([
      message({
        role: "user",
        content: [{ type: "text", text: "Session started. Current directory: /x" }],
      }),
      message({ role: "assistant", content: [{ type: "thinking", thinking: "…" }] }),
    ]);
    expect(loadSessionHistory(file)).toEqual([]);
  });
});
