// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { advance, EMPTY_STATE } from "../app/src/renderer/whats-happening/core/narrator.js";
import type {
  NarrationEvent,
  NarrationState,
} from "../app/src/renderer/whats-happening/core/types.js";
import {
  defineWhatsHappening,
  type WhatsHappeningElement,
} from "../app/src/renderer/whats-happening/views/whats-happening.js";
import {
  defineWhatsHappeningInline,
  type WhatsHappeningInlineElement,
} from "../app/src/renderer/whats-happening/views/whats-happening-inline.js";

const tag = defineWhatsHappening();

function play(events: NarrationEvent[]): NarrationState {
  return events.reduce<NarrationState>(advance, EMPTY_STATE);
}

/** Mounts the element with these properties and waits for it to draw. */
async function mount(props: Partial<WhatsHappeningElement>): Promise<WhatsHappeningElement> {
  const el = document.createElement(tag) as WhatsHappeningElement;
  Object.assign(el, props);
  document.body.append(el);
  await el.updateComplete;
  return el;
}

/** The element's text, one entry per line of what it draws. */
function lines(el: WhatsHappeningElement): string[] {
  return (el.shadowRoot?.textContent ?? "")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

const asked = (groupId: string, text: string, at: number, messageId?: string): NarrationEvent[] => [
  { kind: "group-start", groupId, at },
  {
    kind: "group-message",
    groupId,
    at,
    text,
    followUp: false,
    ...(messageId ? { messageId } : {}),
  },
];

afterEach(() => {
  document.body.innerHTML = "";
});

describe("<whats-happening>", () => {
  it("says what will show up before anything has happened, naming the assistant when given", async () => {
    expect(lines(await mount({}))).toEqual([
      "When your assistant starts working, each step will show up here.",
    ]);
    expect(lines(await mount({ assistantName: "Orbit" }))).toEqual([
      "When Orbit starts working, each step will show up here.",
    ]);
  });

  it("pins what is happening now above the cards, newest card first", async () => {
    const state = play([
      ...asked("m1", "Download the runs", 0),
      { kind: "group-end", groupId: "m1", at: 5_000 },
      ...asked("m2", "Trim them", 10_000),
      { kind: "model", groupId: "m2", at: 11_000, activity: "thinking" },
    ]);
    const el = await mount({ state, now: 20_000 });
    expect(lines(el)).toEqual([
      "● Thinking… (9s)",
      'You asked: "Trim them"',
      "10s",
      "Thinking…",
      "9s",
      'You asked: "Download the runs"',
      // Nothing done in Galaxy: just the header, no "Answered without…" line.
      "Done in 5s",
    ]);
  });

  it("says nothing is running once everything has settled, and redraws when the state changes", async () => {
    const el = await mount({ state: play(asked("m1", "Hi", 0)), now: 1_000 });
    expect(lines(el)[0]).toBe("● Reading your request… (1s)");
    el.state = advance(el.state, { kind: "group-end", groupId: "m1", at: 2_000 });
    await el.updateComplete;
    expect(lines(el)[0]).toBe("Nothing running");
  });

  it("says who is slow once nothing has happened for a while", async () => {
    const state = play([
      ...asked("m1", "List my histories", 0),
      { id: "a", toolName: "get_histories", phase: "start", groupId: "m1", at: 1_000 },
    ]);
    const el = await mount({ state, now: 45_000, assistantName: "Orbit" });
    expect(lines(el)[0]).toBe("● Galaxy is taking a while to answer… (44s)");
  });

  it("titles the harness's own follow-ups by the assistant's name, or neutrally", async () => {
    const state = play([
      { kind: "group-start", groupId: "f1", at: 0 },
      { kind: "group-message", groupId: "f1", at: 0, text: "[auto] check", followUp: true },
      { kind: "group-end", groupId: "f1", at: 1_000 },
    ]);
    expect(lines(await mount({ state, now: 2_000 }))).toContain("Followed up on its own");
    expect(lines(await mount({ state, now: 2_000, assistantName: "Orbit" }))).toContain(
      "Orbit followed up",
    );
  });

  it("titles a follow-up by the harness's own title, on its card and inside the card it follows up", async () => {
    const titled: NarrationEvent[] = [
      ...asked("m1", "Propose the run", 0),
      { kind: "awaiting-user", groupId: "m1", at: 500, id: "prop-1", text: "approve it" },
      { kind: "group-end", groupId: "m1", at: 1_000 },
      { kind: "group-start", groupId: "f1", at: 2_000 },
      {
        kind: "group-message",
        groupId: "f1",
        at: 2_000,
        text: "[Orbit approval] The user approved prop-1.",
        followUp: true,
        answerId: "prop-1",
        title: "The run you approved",
      },
      { kind: "group-end", groupId: "f1", at: 3_000 },
    ];
    const inside = lines(await mount({ state: play(titled), now: 4_000, assistantName: "Orbit" }));
    expect(inside.some((l) => l.startsWith("The run you approved · ✅ Done"))).toBe(true);

    const alone = play([
      { kind: "group-start", groupId: "s1", at: 0 },
      {
        kind: "group-message",
        groupId: "s1",
        at: 0,
        text: "Session started…",
        followUp: true,
        title: "Orbit started the session",
      },
      { kind: "group-end", groupId: "s1", at: 1_000 },
    ]);
    const card = lines(await mount({ state: alone, now: 2_000, assistantName: "Orbit" }));
    expect(card).toContain("Orbit started the session");
    expect(card.some((l) => l.includes("You asked"))).toBe(false);
  });
});

describe("<whats-happening> cards", () => {
  const ran = (
    id: string,
    at: number,
    outputs: { id: string; hid: number; name: string }[],
    jobs: { id: string; state: string }[] = [],
  ): NarrationEvent[] => [
    { id, toolName: "run_tool", phase: "start", groupId: "m1", at, args: { tool_id: "fastp" } },
    {
      id,
      toolName: "run_tool",
      phase: "end",
      groupId: "m1",
      at: at + 1_000,
      result: { data: { outputs, jobs }, success: true },
    },
  ];
  const look = (id: string, at: number): NarrationEvent[] => [
    { id, toolName: "get_history_contents", phase: "start", groupId: "m1", at },
    { id, toolName: "get_history_contents", phase: "end", groupId: "m1", at: at + 500 },
  ];
  const buildUrl = (ref: { kind: string; id: string }) =>
    `https://galaxy.test/${ref.kind}/${ref.id}`;

  it("shows a change with what it made as links into Galaxy, and its reads folded", async () => {
    const state = play([
      ...asked("m1", "Trim the reads", 0),
      ...look("l1", 1_000),
      ...ran("r1", 2_000, [
        { id: "d8", hid: 8, name: "trimmed_R1" },
        { id: "d9", hid: 9, name: "trimmed_R2" },
      ]),
      { kind: "model", groupId: "m1", at: 4_000, activity: "writing" },
    ]);
    const el = await mount({ state, now: 5_000, buildUrl });
    expect(lines(el)).toContain("✅ Ran fastp");
    const links = [...el.shadowRoot!.querySelectorAll("a.chip")].map((a) => [
      a.querySelector(".hid")?.textContent,
      a.querySelector(".name")?.textContent,
      a.getAttribute("href"),
    ]);
    expect(links).toEqual([
      ["8", "trimmed_R1", "https://galaxy.test/dataset/d8"],
      ["9", "trimmed_R2", "https://galaxy.test/dataset/d9"],
    ]);
    const checks = el.shadowRoot!.querySelector("details.fold");
    expect(checks?.querySelector("summary")?.textContent?.trim()).toBe("1 check");
    expect(checks?.hasAttribute("open")).toBe(false);
  });

  it("offers a wait's one-click answer as a button that asks the host to carry it out", async () => {
    const state = play([
      ...asked("m1", "Propose it", 0),
      {
        kind: "awaiting-user",
        groupId: "m1",
        at: 500,
        id: "p1",
        text: "approve it",
        action: { label: "Approve", command: "/approve p1" },
      },
      { kind: "group-end", groupId: "m1", at: 1_000 },
    ]);
    const el = await mount({ state, now: 2_000 });
    const sent: string[] = [];
    el.addEventListener("wh-action", (e) => sent.push((e as CustomEvent).detail.command));
    const buttons = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>("button.act")];
    // In the status line and in the card.
    expect(buttons.map((b) => b.textContent)).toEqual(["Approve", "Approve"]);
    buttons[0].click();
    expect(sent).toEqual(["/approve p1"]);
  });

  it("keeps a running workflow's progress in view on its card, by its label", async () => {
    const state = play([
      ...asked("m1", "Run my workflow", 0),
      {
        id: "w1",
        toolName: "invoke_workflow",
        phase: "start",
        groupId: "m1",
        at: 1_000,
        args: { workflow_id: "wf1" },
      },
      {
        id: "w1",
        toolName: "invoke_workflow",
        phase: "end",
        groupId: "m1",
        at: 2_000,
        result: { success: true, data: { id: "i1", state: "new" } },
      },
      { kind: "run-labeled", at: 2_100, id: "i1", label: "Trim and align" },
      {
        kind: "job-state",
        at: 3_000,
        id: "i1",
        state: "scheduled",
        progress: {
          totalSteps: 3,
          completedSteps: 1,
          totalJobs: 4,
          completedJobs: 1,
          failedJobs: 0,
          at: 3_000,
        },
      },
      { kind: "group-end", groupId: "m1", at: 3_500 },
    ]);
    const el = await mount({ state, now: 4_000, buildUrl });
    const live = el.shadowRoot!.querySelector(".card > .live-run");
    expect(live?.querySelector(".chip .name")?.textContent).toBe("Trim and align");
    expect(live?.querySelector(".progress")?.getAttribute("aria-valuenow")).toBe("1");
    expect(live?.querySelector(".count")?.textContent).toBe("1 of 4 jobs");
  });

  it("counts what the run after an approval changed in the card's summary", async () => {
    const state = play([
      ...asked("m1", "Propose a trim", 0),
      ...look("l1", 500),
      { kind: "awaiting-user", groupId: "m1", at: 1_000, id: "p1", text: "approve it" },
      { kind: "group-end", groupId: "m1", at: 1_500 },
      { kind: "user-replied", at: 1_800, id: "p1" },
      { kind: "group-start", groupId: "f1", at: 2_000 },
      {
        kind: "group-message",
        groupId: "f1",
        at: 2_000,
        text: "approved p1",
        followUp: true,
        answerId: "p1",
      },
      ...ran("r1", 2_500, [{ id: "d8", hid: 8, name: "out" }], [{ id: "j1", state: "ok" }]).map(
        (e) => ({
          ...e,
          groupId: "f1",
        }),
      ),
      { kind: "group-end", groupId: "f1", at: 4_000 },
    ]);
    const el = await mount({ state, now: 5_000, assistantName: "Orbit" });
    const summary = el.shadowRoot!.querySelector("details.summary > summary")?.textContent;
    expect(summary?.replace(/\s+/g, " ").trim()).toBe(
      "1 change to your Galaxy · Orbit followed up (1)",
    );
  });

  it("says a card finished with failures in the failed tone, and long times in hours", async () => {
    const state = play([
      ...asked("m1", "Run it", 0),
      { id: "x", toolName: "run_tool", phase: "start", groupId: "m1", at: 1_000 },
      {
        id: "x",
        toolName: "run_tool",
        phase: "end",
        groupId: "m1",
        at: 2_000,
        isError: true,
        result: "boom",
      },
      { kind: "group-end", groupId: "m1", at: 5_160_000 },
    ]);
    const el = await mount({ state, now: 5_200_000 });
    const pill = el.shadowRoot!.querySelector(".card header .pill");
    expect(pill?.classList.contains("failed")).toBe(true);
    expect(pill?.textContent?.trim()).toBe("Done with failures in 1h 26m");
  });

  it("shows outputs as plain labels when the host gives no links", async () => {
    const state = play([
      ...asked("m1", "Trim", 0),
      ...ran("r1", 1_000, [{ id: "d8", hid: 8, name: "out" }]),
    ]);
    const el = await mount({ state, now: 3_000 });
    expect(el.shadowRoot!.querySelectorAll("a")).toHaveLength(0);
    const chip = el.shadowRoot!.querySelector(".chip");
    expect([
      chip?.tagName,
      chip?.querySelector(".hid")?.textContent,
      chip?.querySelector(".name")?.textContent,
    ]).toEqual(["SPAN", "8", "out"]);
  });

  it("folds a finished card to one summary line, and keeps it open once the user opens it", async () => {
    const state = play([
      ...asked("m1", "Trim", 0),
      ...ran("r1", 1_000, [{ id: "d8", hid: 8, name: "out" }]),
      { kind: "group-end", groupId: "m1", at: 3_000 },
    ]);
    const el = await mount({ state, now: 4_000 });
    const summary = el.shadowRoot!.querySelector("details.summary") as HTMLDetailsElement;
    expect(summary.querySelector("summary")?.textContent?.trim()).toBe("1 change to your Galaxy");
    expect(summary.open).toBe(false);
    summary.open = true;
    summary.dispatchEvent(new Event("toggle"));
    el.now = 5_000;
    await el.updateComplete;
    expect((el.shadowRoot!.querySelector("details.summary") as HTMLDetailsElement).open).toBe(true);
  });

  it("opens and highlights a card when asked to show it", async () => {
    const state = play([
      ...asked("m1", "Trim", 0),
      ...ran("r1", 1_000, [{ id: "d8", hid: 8, name: "out" }]),
      { kind: "group-end", groupId: "m1", at: 3_000 },
      ...asked("m2", "Count", 4_000),
      { kind: "group-end", groupId: "m2", at: 5_000 },
    ]);
    const el = await mount({ state, now: 6_000 });
    await el.showCard("m1");
    const card = el.shadowRoot!.querySelector<HTMLElement>('section.card[data-group-id="m1"]')!;
    expect(card.classList.contains("shown")).toBe(true);
    expect((card.querySelector("details.summary") as HTMLDetailsElement).open).toBe(true);
  });

  it("says why a change failed in one line, with the whole error on demand, and its earlier tries", async () => {
    const message =
      'Run tool failed: 400: {"err_msg": "Parameter \'lineNum\' must be set", "err_code": 400008}\ntraceback …';
    const tryRun = (id: string, at: number, ok: boolean): NarrationEvent[] => [
      { id, toolName: "run_tool", phase: "start", groupId: "m1", at, args: { tool_id: "cat1" } },
      ok
        ? {
            id,
            toolName: "run_tool",
            phase: "end",
            groupId: "m1",
            at: at + 1,
            result: { data: { outputs: [] }, success: true },
          }
        : {
            id,
            toolName: "run_tool",
            phase: "end",
            groupId: "m1",
            at: at + 1,
            result: { success: false, message },
          },
    ];
    const failed = play([...asked("m1", "Run it", 0), ...tryRun("t1", 1_000, false)]);
    const el = await mount({ state: failed, now: 3_000 });
    expect(lines(el)).toContain("❌ cat1 failed");
    expect(lines(el)).toContain("Parameter 'lineNum' must be set");
    expect(el.shadowRoot!.querySelector("pre.error")?.textContent).toBe(message);

    const retried = play([
      ...asked("m1", "Run it", 0),
      ...tryRun("t1", 1_000, false),
      ...tryRun("t2", 2_000, true),
    ]);
    const again = await mount({ state: retried, now: 3_000 });
    expect(lines(again)).toContain("✅ Ran cat1");
    expect(lines(again)).toContain("✗ An earlier try failed: Parameter 'lineNum' must be set");
  });

  it("shows a workflow run's progress and folds its steps", async () => {
    const state = play([
      ...asked("m1", "Run the workflow", 0),
      { id: "w1", toolName: "invoke_workflow", phase: "start", groupId: "m1", at: 1_000 },
      {
        id: "w1",
        toolName: "invoke_workflow",
        phase: "end",
        groupId: "m1",
        at: 1_500,
        result: { data: { id: "i1", state: "new" }, success: true },
      },
      {
        kind: "job-state",
        at: 2_000,
        id: "i1",
        state: "scheduled",
        steps: [
          { index: 0, label: "Reads", state: "scheduled" },
          {
            index: 1,
            label: "fastp",
            state: "scheduled",
            jobs: [
              { id: "j1", state: "ok" },
              { id: "j2", state: "running" },
            ],
          },
        ],
      },
    ]);
    const el = await mount({ state, now: 3_000 });
    expect(lines(el)).toContain("1 of 2 jobs done");
    const steps = [...el.shadowRoot!.querySelectorAll("details.fold > summary")].map((s) =>
      s.textContent?.trim(),
    );
    expect(steps).toContain("2 steps");
    const items = [...el.shadowRoot!.querySelectorAll(".item")].map((i) => i.textContent?.trim());
    expect(items).toEqual(["Step 1: Reads", "Step 2: fastp — 1 ok, 1 running"]);
  });

  it("puts the harness's follow-ups in a folded section of the card they follow up on", async () => {
    const state = play([
      ...asked("m1", "Trim", 0, "u1"),
      ...ran("r1", 1_000, [{ id: "d8", hid: 8, name: "out" }], [{ id: "j1", state: "queued" }]),
      { kind: "group-end", groupId: "m1", at: 3_000 },
      { kind: "job-state", at: 9_000, id: "j1", state: "ok" },
      { kind: "group-start", groupId: "f1", at: 10_000 },
      {
        kind: "group-message",
        groupId: "f1",
        at: 10_000,
        text: "[auto] j1 finished",
        followUp: true,
        about: [{ kind: "job", id: "j1" }],
      },
      { id: "c1", toolName: "get_dataset_details", phase: "start", groupId: "f1", at: 10_500 },
      { id: "c1", toolName: "get_dataset_details", phase: "end", groupId: "f1", at: 11_000 },
      { kind: "group-end", groupId: "f1", at: 12_000 },
    ]);
    const el = await mount({ state, now: 13_000, assistantName: "Orbit" });
    expect(el.shadowRoot!.querySelectorAll("section.card")).toHaveLength(1);
    expect(lines(el)).toContain("1 change to your Galaxy · Orbit followed up (1)");
  });
});

describe("<whats-happening> message labels", () => {
  it("shows the host's label for a card's message, and asks the host to show it when clicked", async () => {
    const state = play([
      ...asked("m1", "Trim the reads", 0, "u1"),
      { kind: "group-end", groupId: "m1", at: 1_000 },
    ]);
    const el = await mount({
      state,
      now: 2_000,
      messageLabel: (id) => (id === "u1" ? "3" : undefined),
    });
    const button = el.shadowRoot!.querySelector<HTMLButtonElement>("header button.message")!;
    expect(button.textContent?.trim()).toBe("3");
    const shown: string[] = [];
    el.addEventListener("show-message", (e) => shown.push((e as CustomEvent).detail.userMessageId));
    button.click();
    expect(shown).toEqual(["u1"]);

    // Without a label from the host, no button.
    const bare = await mount({ state, now: 2_000 });
    expect(bare.shadowRoot!.querySelector("button.message")).toBeNull();
  });
});

describe("<whats-happening> workflow runs", () => {
  const buildUrl = (ref: { kind: string; id: string }) =>
    `https://galaxy.test/${ref.kind}/${ref.id}`;
  const progress = (completedJobs: number, totalJobs: number, at: number) => ({
    totalSteps: 5,
    completedSteps: 0,
    totalJobs,
    completedJobs,
    failedJobs: 0,
    at,
  });
  const invoked: NarrationEvent[] = [
    ...asked("m1", "Run my workflow", 0),
    { id: "w", toolName: "invoke_workflow", phase: "start", groupId: "m1", at: 1_000, args: {} },
    {
      id: "w",
      toolName: "invoke_workflow",
      phase: "end",
      groupId: "m1",
      at: 2_000,
      result: { success: true, data: { id: "i1", state: "new" } },
    },
  ];

  it("links a nameless run by its kind, and counts its jobs only once there are some", async () => {
    const state = play([
      ...invoked,
      {
        kind: "job-state",
        at: 5_000,
        id: "i1",
        state: "scheduled",
        progress: progress(0, 0, 5_000),
      },
    ]);
    const el = await mount({ state, now: 6_000, buildUrl });
    const link = el.shadowRoot!.querySelector("a.chip");
    expect([link?.querySelector(".name")?.textContent, link?.getAttribute("href")]).toEqual([
      "workflow run",
      "https://galaxy.test/invocation/i1",
    ]);
    expect(lines(el).join(" ")).not.toContain("0 of 0");

    // Without a way into Galaxy, a nameless run isn't listed by its id at all.
    const bare = await mount({ state, now: 6_000 });
    expect(lines(bare).join(" ")).not.toContain("i1");
  });

  it("times a card to when its Galaxy work finished, not when the turn ended", async () => {
    const state = play([
      ...invoked,
      { kind: "group-end", groupId: "m1", at: 3_000 },
      {
        kind: "job-state",
        at: 60_000,
        id: "i1",
        state: "completed",
        progress: progress(5, 5, 60_000),
      },
    ]);
    const el = await mount({ state, now: 90_000 });
    expect(lines(el)).toContain("Done in 1m 00s");
  });
});

describe("<whats-happening-inline>", () => {
  const inlineTag = defineWhatsHappeningInline();
  async function inline(
    props: Partial<WhatsHappeningInlineElement>,
  ): Promise<WhatsHappeningInlineElement> {
    const el = document.createElement(inlineTag) as WhatsHappeningInlineElement;
    Object.assign(el, props);
    document.body.append(el);
    await el.updateComplete;
    return el;
  }
  const line = (el: WhatsHappeningInlineElement) =>
    el.shadowRoot!.querySelector(".line")?.textContent?.replace(/\s+/g, " ").trim();
  const ranOne: NarrationEvent[] = [
    {
      id: "r1",
      toolName: "run_tool",
      phase: "start",
      groupId: "m1",
      at: 1_000,
      args: { tool_id: "fastp" },
    },
    {
      id: "r1",
      toolName: "run_tool",
      phase: "end",
      groupId: "m1",
      at: 2_000,
      result: { data: { outputs: [{ id: "d8", hid: 8, name: "out" }], jobs: [] }, success: true },
    },
  ];

  it("redraws every second only while its own message's work is going", async () => {
    vi.useFakeTimers({ now: 10_000 });
    try {
      const state = play([
        ...asked("m1", "Trim", 0, "u1"),
        { kind: "group-end", groupId: "m1", at: 1_000 },
        ...asked("m2", "Map", 9_000, "u2"),
        { kind: "model", groupId: "m2", at: 9_000, activity: "thinking" },
      ]);
      const done = await inline({ state, userMessageId: "u1" });
      const going = await inline({ state, userMessageId: "u2" });
      // Learning its message late still starts the clock.
      const late = await inline({ state });
      late.userMessageId = "u2";
      await late.updateComplete;
      const draws = [done, going, late].map((el) => vi.spyOn(el, "render"));
      await vi.advanceTimersByTimeAsync(3_000);
      expect(draws.map((d) => d.mock.calls.length)).toEqual([0, 3, 3]);
      expect(line(going)).toBe("Thinking… · 4s so far");
    } finally {
      vi.useRealTimers();
    }
  });

  it("draws nothing for a message with no work, or without a message", async () => {
    const state = play(asked("m1", "Hi", 0, "u1"));
    expect(
      (await inline({ state, now: 1_000, userMessageId: "u9" })).shadowRoot!.childElementCount,
    ).toBe(0);
    expect((await inline({ state, now: 1_000 })).shadowRoot!.childElementCount).toBe(0);
  });

  it("with hide-if-nothing-happened, shows while the work goes, and hides it after if it touched nothing", async () => {
    const thinking = play([
      ...asked("m1", "Trim", 0, "u1"),
      { kind: "model", groupId: "m1", at: 500, activity: "thinking" },
    ]);
    const el = await inline({ state: thinking, now: 1_000, userMessageId: "u1" });
    expect(line(el)).toBe("Thinking… · 1s so far");

    el.hideIfNothingHappened = true;
    await el.updateComplete;
    expect(line(el)).toBe("Thinking… · 1s so far");
    el.state = advance(thinking, { kind: "group-end", groupId: "m1", at: 2_000 });
    await el.updateComplete;
    expect(el.shadowRoot!.childElementCount).toBe(0);

    el.state = play([...asked("m1", "Trim", 0, "u1"), ranOne[0]]);
    await el.updateComplete;
    expect(line(el)).toMatch(/^Running fastp/);

    el.state = play([
      ...asked("m1", "Trim", 0, "u1"),
      { kind: "awaiting-user", groupId: "m1", at: 500, id: "p1", text: "approve the run" },
      { kind: "group-end", groupId: "m1", at: 600 },
    ]);
    await el.updateComplete;
    expect(line(el)).toMatch(/^⏸ To continue, approve the run/);
  });

  it("says in one line where the message's work stands, with a way to its card in Activity", async () => {
    const working = play([
      ...asked("m1", "Trim", 0, "u1"),
      { kind: "model", groupId: "m1", at: 500, activity: "thinking" },
    ]);
    const el = await inline({ state: working, now: 3_000, userMessageId: "u1" });
    expect(line(el)).toBe("Thinking… · 3s so far");
    // No card in the chat: the button asks the host to show it where the list is.
    expect(el.shadowRoot!.querySelector("details, section.card")).toBeNull();
    const view = el.shadowRoot!.querySelector<HTMLButtonElement>("button.view")!;
    expect(view.textContent?.replace(/\s+/g, " ").trim()).toBe("View in Activity↗");
    const wanted: string[] = [];
    el.addEventListener("show-card", (event) =>
      wanted.push((event as CustomEvent<{ groupId: string }>).detail.groupId),
    );
    view.click();
    expect(wanted).toEqual(["m1"]);

    const waiting = play([
      ...asked("m1", "Trim", 0, "u1"),
      { kind: "awaiting-user", groupId: "m1", at: 1_000, text: "approve fastp", id: "p1" },
      { kind: "group-end", groupId: "m1", at: 2_000 },
    ]);
    expect(line(await inline({ state: waiting, now: 3_000, userMessageId: "u1" }))).toBe(
      "⏸ To continue, approve fastp · waiting 2s",
    );

    const done = play([
      ...asked("m1", "Trim", 0, "u1"),
      ...ranOne,
      { kind: "group-end", groupId: "m1", at: 3_000 },
    ]);
    const doneLine = await inline({ state: done, now: 4_000, userMessageId: "u1" });
    expect(line(doneLine)).toMatch(/^✅ Done in 3s · 1 change to your Galaxy/);
    // What it made shows on the line itself, as a chip.
    expect(doneLine.shadowRoot!.querySelector(".line .chip .name")?.textContent).toBe("out");

    const stopped = play([
      ...asked("m1", "Trim", 0, "u1"),
      { kind: "group-end", groupId: "m1", at: 1_000, error: "model gone" },
    ]);
    expect(line(await inline({ state: stopped, now: 2_000, userMessageId: "u1" }))).toBe(
      "❌ Stopped after 1s: model gone",
    );

    // The user stopped it: said so on the line and the card, not as an error.
    const halted = play([
      ...asked("m1", "Trim", 0, "u1"),
      { kind: "group-end", groupId: "m1", at: 1_000, stopped: true },
    ]);
    expect(line(await inline({ state: halted, now: 2_000, userMessageId: "u1" }))).toBe(
      "⏹ You stopped it after 1s",
    );
    const card = await mount({ state: halted, now: 2_000 });
    expect(card.shadowRoot!.querySelector(".reason")?.textContent).toBe("You stopped it");
  });

  it("follows a follow-up at work on the message's work, and counts it once done", async () => {
    const base: NarrationEvent[] = [
      ...asked("m1", "Trim", 0, "u1"),
      {
        id: "r1",
        toolName: "run_tool",
        phase: "start",
        groupId: "m1",
        at: 1_000,
        args: { tool_id: "fastp" },
      },
      {
        id: "r1",
        toolName: "run_tool",
        phase: "end",
        groupId: "m1",
        at: 2_000,
        result: { data: { outputs: [], jobs: [{ id: "j1", state: "ok" }] }, success: true },
      },
      { kind: "group-end", groupId: "m1", at: 3_000 },
      { kind: "group-start", groupId: "f1", at: 4_000 },
      {
        kind: "group-message",
        groupId: "f1",
        at: 4_000,
        text: "[auto] j1 done",
        followUp: true,
        about: [{ kind: "job", id: "j1" }],
      },
      { kind: "model", groupId: "f1", at: 4_500, activity: "writing" },
    ];
    const el = await inline({
      state: play(base),
      now: 6_000,
      userMessageId: "u1",
      assistantName: "Orbit",
    });
    expect(line(el)).toBe("Writing a reply… · 6s so far");
    const after = await inline({
      state: play([...base, { kind: "group-end", groupId: "f1", at: 7_000 }]),
      now: 8_000,
      userMessageId: "u1",
      assistantName: "Orbit",
    });
    expect(line(after)).toBe("✅ Done in 7s · 1 change to your Galaxy · Orbit followed up (1)");
  });

  it("says what Galaxy is running, with the harness's label, and counts its jobs", async () => {
    const state = play([
      ...asked("m1", "Run my workflow", 0, "u1"),
      { id: "w", toolName: "invoke_workflow", phase: "start", groupId: "m1", at: 1_000, args: {} },
      {
        id: "w",
        toolName: "invoke_workflow",
        phase: "end",
        groupId: "m1",
        at: 2_000,
        result: { success: true, data: { id: "i1", state: "new" } },
      },
      { kind: "group-end", groupId: "m1", at: 3_000 },
      { kind: "run-labeled", at: 3_000, id: "i1", label: "Trim and count" },
      {
        kind: "job-state",
        at: 30_000,
        id: "i1",
        state: "scheduled",
        progress: {
          totalSteps: 5,
          completedSteps: 3,
          totalJobs: 5,
          completedJobs: 3,
          failedJobs: 0,
          at: 30_000,
        },
      },
    ]);
    const el = await inline({ state, now: 60_000, userMessageId: "u1" });
    expect(line(el)).toBe('⏳ Running a workflow · "Trim and count" · 3 of 5 jobs · 1m 00s so far');
  });

  it("says what Galaxy is running, not the assistant thinking, while both go on", async () => {
    const events: NarrationEvent[] = [
      ...asked("m1", "Run my workflow", 0, "u1"),
      { id: "w", toolName: "invoke_workflow", phase: "start", groupId: "m1", at: 1_000, args: {} },
      {
        id: "w",
        toolName: "invoke_workflow",
        phase: "end",
        groupId: "m1",
        at: 2_000,
        result: { success: true, data: { id: "i1", state: "new" } },
      },
      { kind: "run-labeled", at: 3_000, id: "i1", label: "Trim and count" },
      { kind: "model", groupId: "m1", at: 4_000, activity: "thinking" },
    ];
    const el = await inline({ state: play(events), now: 10_000, userMessageId: "u1" });
    expect(line(el)).toBe('⏳ Running a workflow · "Trim and count" · 10s so far');
    // The list's live status says it once, as Galaxy's.
    const list = await mount({ state: play(events), now: 10_000 });
    const status = list.shadowRoot!.querySelector(".status")!.textContent!.replace(/\s+/g, " ");
    expect(status).toContain("Galaxy is still working");
    expect(status).not.toContain("Thinking");

    // A Galaxy call of its own still shows as it is.
    el.state = play([
      ...events,
      {
        id: "c",
        toolName: "get_history_contents",
        phase: "start",
        groupId: "m1",
        at: 5_000,
        args: {},
      },
    ]);
    await el.updateComplete;
    expect(line(el)).not.toMatch(/^⏳ Running a workflow/);

    // Another message's thinking still shows beside it.
    const both = await mount({
      state: play([
        ...events,
        ...asked("m2", "Hi", 6_000, "u2"),
        { kind: "model", groupId: "m2", at: 6_500, activity: "thinking" },
      ]),
      now: 10_000,
    });
    expect(both.shadowRoot!.querySelector(".status")!.textContent).toContain("Thinking");
  });

  it("with show-elsewhere, says how much else is running and asks the host to show it", async () => {
    // The user's message got a quick answer; another message's work is still going.
    const state = play([
      ...asked("m1", "Run my workflow", 0, "u1"),
      { kind: "model", groupId: "m1", at: 500, activity: "thinking" },
      ...asked("m2", "Hi", 1_000, "u2"),
      { kind: "group-end", groupId: "m2", at: 1_500 },
    ]);
    const el = await inline({
      state,
      now: 2_000,
      userMessageId: "u2",
      hideIfNothingHappened: true,
    });
    expect(el.shadowRoot!.childElementCount).toBe(0);

    el.showElsewhere = true;
    await el.updateComplete;
    const button = el.shadowRoot!.querySelector<HTMLButtonElement>("button.elsewhere")!;
    expect(button.textContent?.replace(/\s+/g, " ").trim()).toBe("⏳ 1 more running ›");
    // Its own line stays hidden (nothing happened), the button shows alone.
    expect(el.shadowRoot!.querySelector(".row")).toBeNull();
    let shown = 0;
    el.addEventListener("show-activity", () => shown++);
    button.click();
    expect(shown).toBe(1);

    // The message's own work doesn't count as elsewhere.
    el.userMessageId = "u1";
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector("button.elsewhere")).toBeNull();
  });

  it("with show-elsewhere, says apart what waits on the user and what is running", async () => {
    // Message 1 waits on an approval; message 3's work runs; the docked line is message 2's.
    const state = play([
      ...asked("m1", "Sort it, propose first", 0, "u1"),
      { kind: "awaiting-user", groupId: "m1", at: 500, id: "prop-1", text: "approve the sort" },
      { kind: "group-end", groupId: "m1", at: 600 },
      ...asked("m2", "Hi", 1_000, "u2"),
      { kind: "group-end", groupId: "m2", at: 1_500 },
    ]);
    const el = await inline({
      state,
      now: 2_000,
      userMessageId: "u2",
      hideIfNothingHappened: true,
    });
    el.showElsewhere = true;
    await el.updateComplete;
    const button = () => el.shadowRoot!.querySelector<HTMLButtonElement>("button.elsewhere")!;
    const text = () => button().textContent?.replace(/\s+/g, " ").trim();
    expect(text()).toBe("⏸ 1 waiting for you ›");
    expect(button().classList.contains("waiting")).toBe(true);

    el.state = play([
      ...asked("m1", "Sort it, propose first", 0, "u1"),
      { kind: "awaiting-user", groupId: "m1", at: 500, id: "prop-1", text: "approve the sort" },
      { kind: "group-end", groupId: "m1", at: 600 },
      ...asked("m2", "Hi", 1_000, "u2"),
      { kind: "group-end", groupId: "m2", at: 1_500 },
      ...asked("m3", "Run my workflow", 1_600, "u3"),
      { kind: "model", groupId: "m3", at: 1_700, activity: "thinking" },
    ]);
    await el.updateComplete;
    expect(text()).toBe("⏸ 1 waiting for you · ⏳ 1 more running ›");
  });

  it("counts a tool run's jobs when it has several, and not when it has one", async () => {
    const ran = (jobs: { id: string }[]): NarrationEvent[] => [
      ...asked("m1", "Trim the reads", 0, "u1"),
      {
        id: "t",
        toolName: "run_tool",
        phase: "start",
        groupId: "m1",
        at: 1_000,
        args: { tool_id: "fastp" },
      },
      {
        id: "t",
        toolName: "run_tool",
        phase: "end",
        groupId: "m1",
        at: 2_000,
        result: { success: true, data: { jobs, outputs: [] } },
      },
      { kind: "group-end", groupId: "m1", at: 3_000 },
    ];
    const several = play([
      ...ran([{ id: "j1" }, { id: "j2" }, { id: "j3" }]),
      { kind: "job-state", at: 20_000, id: "j1", state: "ok" },
    ]);
    const el = await inline({ state: several, now: 30_000, userMessageId: "u1" });
    expect(line(el)).toBe("⏳ Running fastp · 1 of 3 jobs · 30s so far");

    el.state = play(ran([{ id: "j1" }]));
    await el.updateComplete;
    expect(line(el)).toBe("⏳ Running fastp · 30s so far");
  });

  it("follows one card, and notes any other work for the message instead of stacking it", async () => {
    const state = play([
      ...asked("m1", "Trim", 0, "u1"),
      { kind: "group-end", groupId: "m1", at: 1_000 },
      { kind: "group-start", groupId: "m2", at: 2_000 },
      {
        kind: "group-message",
        groupId: "m2",
        at: 2_000,
        text: "Trim",
        followUp: false,
        messageId: "u1",
      },
      { kind: "group-end", groupId: "m2", at: 3_000 },
    ]);
    const el = await inline({ state, now: 4_000, userMessageId: "u1" });
    expect(el.shadowRoot!.querySelectorAll(".row")).toHaveLength(1);
    // Nothing done in Galaxy: no summary, and no dot left dangling before it.
    expect(line(el)).toBe("✅ Done in 1s+1 more in Activity");
  });
});
