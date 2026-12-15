// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { createChatLines } from "../app/src/renderer/whats-happening-chat.js";
import { createOrbitNarration } from "../app/src/renderer/whats-happening-orbit.js";
import type { WhatsHappeningInlineElement } from "../app/src/renderer/whats-happening/views/whats-happening-inline.js";

/** A chat with the What's Happening hook, and a way to draw user messages into it. */
function chat() {
  const narration = createOrbitNarration({
    readFile: async () => ({ ok: false }),
    describeModelError: (message) => message,
    syncEveryMs: 0,
  });
  const container = document.createElement("div");
  const dock = document.createElement("div");
  document.body.append(container, dock);
  const buildUrl = (ref: { kind: string; id: string }) =>
    `https://galaxy.test/${ref.kind}/${ref.id}`;
  let activityShown = 0;
  const cardsShown: string[] = [];
  const lines = createChatLines(narration, dock, buildUrl, (groupId) =>
    groupId ? cardsShown.push(groupId) : activityShown++,
  );
  const hook = lines.hook;
  const message = (text: string, replayed = false, id?: string): WhatsHappeningInlineElement => {
    const el = document.createElement("div");
    el.className = "user-turn";
    el.dataset.promptNum = String(container.querySelectorAll(".user-turn").length + 1);
    container.append(el);
    hook(el, { text, replayed, ...(id ? { id } : {}) });
    // Slash commands' lines go under their bubble; /approve's, like messages', to the dock.
    const underBubble = text.startsWith("/") && !text.startsWith("/approve");
    const line = underBubble ? el.nextElementSibling : dock.lastElementChild;
    return line as WhatsHappeningInlineElement;
  };
  // pi seeing a message: a run starting with it, its timestamp as its id.
  const piSees = (text: string, timestamp: number) => {
    narration.onAgentEvent({ type: "agent_start" });
    narration.onAgentEvent({
      type: "message_start",
      message: { role: "user", content: [{ type: "text", text }], timestamp },
    });
  };
  return {
    narration,
    container,
    dock,
    message,
    piSees,
    lines,
    shownActivity: () => activityShown,
    cardsShown,
  };
}

describe("What's Happening under Orbit's chat messages", () => {
  it("puts a line under each bubble, and gives it its message once pi has seen it", () => {
    const { message, piSees, narration } = chat();
    const line = message("Trim the reads");
    expect(line.tagName.toLowerCase()).toBe("whats-happening-inline");
    expect(line.hideIfNothingHappened).toBe(true);
    expect(line.buildUrl?.({ kind: "dataset", id: "d1", label: "d1" })).toBe(
      "https://galaxy.test/dataset/d1",
    );
    expect(line.userMessageId).toBeUndefined();

    piSees("Trim the reads", 111);
    expect(line.userMessageId).toBe("111");
    expect(line.state).toBe(narration.state);
  });

  it("matches in send order, skipping bubbles pi never saw", () => {
    const { message, piSees } = chat();
    const help = message("/help");
    const first = message("continue");
    const second = message("continue");
    piSees("continue", 1);
    piSees("continue", 2);
    expect([help.userMessageId, first.userMessageId, second.userMessageId]).toEqual([
      undefined,
      "1",
      "2",
    ]);
  });

  it("matches a replayed bubble by its id, and never by its text", () => {
    const { message, piSees, narration } = chat();
    const known = message("Trim the reads", true, "3");
    expect(known.userMessageId).toBe("3");
    expect(known.state).toBe(narration.state);

    const old = message("How many histories?", true);
    const fresh = message("How many histories?");
    piSees("How many histories?", 5);
    expect(old.userMessageId).toBeUndefined();
    expect(fresh.userMessageId).toBe("5");
  });

  it("docks the latest message's line, and moves it into the chat when the next message is sent", () => {
    const { message, container, dock } = chat();
    const first = message("Run my workflow");
    expect(first.parentElement).toBe(dock);

    // A slash command leaves the docked line where it is, its own line under its bubble.
    const help = message("/help");
    expect(first.parentElement).toBe(dock);
    expect(help.parentElement).toBe(container);

    // The next message takes the dock; the line before it joins the chat, before its bubble.
    const second = message("How many histories?");
    expect(second.parentElement).toBe(dock);
    const secondRow = container.lastElementChild;
    expect(secondRow?.previousElementSibling).toBe(first);
  });

  it("shows a run approved from an earlier session on its /approve line, stacked in the dock", () => {
    const { message, dock, narration } = chat();
    const asking = message("How many histories?");
    const approve = message("/approve prop-old");
    expect([...dock.children]).toEqual([asking, approve]);

    narration.onAgentEvent({ type: "agent_start" });
    narration.onAgentEvent({
      type: "message_start",
      message: {
        role: "user",
        content: [
          { type: "text", text: "[Orbit approval] The user approved prop-old. Submit it." },
        ],
        timestamp: 7,
      },
    });
    expect(approve.userMessageId).toBe("7");
  });

  it("drops the /approve line when the run shows in the docked line of the message that asked for it", () => {
    const { message, narration, piSees, dock } = chat();
    message("Propose the run");
    piSees("Propose the run", 1);
    narration.onAgentEvent({
      type: "tool_execution_end",
      toolCallId: "p",
      toolName: "loom_propose",
      result: { content: [{ type: "text", text: "Proposed prop-new\n| Label | Run |" }] },
    });
    narration.onAgentEvent({ type: "agent_end" });
    const approve = message("/approve prop-new");
    narration.onNotify("Approved prop-new (attempt 1, spec_revision 2)");
    narration.onAgentEvent({ type: "agent_start" });
    narration.onAgentEvent({
      type: "message_start",
      message: {
        role: "user",
        content: [
          { type: "text", text: "[Orbit approval] The user approved prop-new. Submit it." },
        ],
        timestamp: 2,
      },
    });
    expect(approve.userMessageId).toBeUndefined();
    expect(approve.isConnected).toBe(false);
    expect(dock.children).toHaveLength(1);
    expect((dock.lastElementChild as WhatsHappeningInlineElement).showElsewhere).toBe(true);
  });

  it("shows the approved run on the /approve line when the message that asked for it has left the dock", () => {
    const { message, narration, piSees, dock } = chat();
    const asking = message("Propose the run");
    piSees("Propose the run", 1);
    narration.onAgentEvent({
      type: "tool_execution_end",
      toolCallId: "p",
      toolName: "loom_propose",
      result: { content: [{ type: "text", text: "Proposed prop-new\n| Label | Run |" }] },
    });
    narration.onAgentEvent({ type: "agent_end" });
    // Another message in between moves the asking line into the chat.
    const between = message("How many histories?");
    piSees("How many histories?", 2);
    narration.onAgentEvent({ type: "agent_end" });
    expect(asking.parentElement).not.toBe(dock);

    const approve = message("/approve prop-new");
    narration.onNotify("Approved prop-new (attempt 1, spec_revision 2)");
    narration.onAgentEvent({ type: "agent_start" });
    narration.onAgentEvent({
      type: "message_start",
      message: {
        role: "user",
        content: [
          { type: "text", text: "[Orbit approval] The user approved prop-new. Submit it." },
        ],
        timestamp: 3,
      },
    });
    expect(approve.userMessageId).toBe("1");
    expect([...dock.children]).toEqual([between, approve]);
    expect([between.showElsewhere, approve.showElsewhere]).toEqual([false, true]);
  });

  it("lets only the latest docked line say what else is running, and opens Activity on its click", () => {
    const { message, dock, shownActivity } = chat();
    const first = message("Run my workflow");
    expect(first.showElsewhere).toBe(true);
    const second = message("How many histories?");
    expect([first.showElsewhere, second.showElsewhere]).toEqual([false, true]);
    second.dispatchEvent(new CustomEvent("show-activity", { bubbles: true, composed: true }));
    expect(shownActivity()).toBe(1);
    expect(dock.lastElementChild).toBe(second);
  });

  it("opens Activity at a line's card, docked or in the chat", () => {
    const { message, cardsShown } = chat();
    const first = message("Run my workflow");
    message("How many histories?");
    // The first line has left the dock for the chat; its button still works there.
    first.dispatchEvent(
      new CustomEvent("show-card", { detail: { groupId: "g1" }, bubbles: true, composed: true }),
    );
    expect(cardsShown).toEqual(["g1"]);
  });

  it("gives each matched message its number in the chat, and shows its bubble when asked", () => {
    const { message, piSees, lines, container } = chat();
    message("Trim the reads");
    message("Align them");
    piSees("Trim the reads", 1);
    piSees("Align them", 2);
    expect([lines.messageLabel("1"), lines.messageLabel("2"), lines.messageLabel("9")]).toEqual([
      "1",
      "2",
      undefined,
    ]);
    lines.showMessage("2");
    const second = container.querySelectorAll(".user-turn")[1];
    expect(second.classList.contains("wh-shown")).toBe(true);
  });

  it("forgets lines a cleared chat took away, docked ones too", () => {
    const { message, piSees, container, dock } = chat();
    message("Trim the reads");
    container.replaceChildren();
    const after = message("Trim the reads");
    expect(dock.children).toHaveLength(1);
    expect(container.querySelector("whats-happening-inline")).toBeNull();
    piSees("Trim the reads", 9);
    expect(after.userMessageId).toBe("9");
  });
});
