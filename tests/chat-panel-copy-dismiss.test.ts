// @vitest-environment happy-dom
//
// #377 regression tests for the floating selection-Copy button's dismissal
// wiring: these drive a real ChatPanel through document-level mousedown /
// mouseup / selectionchange events and the button's own click flow. The
// document selection and client rects are stubbed (happy-dom has no layout),
// which is exactly the seam the production code reads through.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatPanel } from "../app/src/renderer/chat/chat-panel.js";

interface FakeSelection {
  isCollapsed: boolean;
  rangeCount: number;
  anchorNode: Node | null;
  anchorOffset: number;
  focusNode: Node | null;
  focusOffset: number;
  getRangeAt: (i: number) => unknown;
  removeAllRanges: () => void;
}

const COLLAPSED: FakeSelection = {
  isCollapsed: true,
  rangeCount: 0,
  anchorNode: null,
  anchorOffset: 0,
  focusNode: null,
  focusOffset: 0,
  getRangeAt: () => {
    throw new Error("no range");
  },
  removeAllRanges: () => {},
};

let currentSelection: FakeSelection = COLLAPSED;

function makeSelection(container: HTMLElement, text: string): FakeSelection {
  const node = document.createTextNode(text);
  container.appendChild(node);
  const range = {
    commonAncestorContainer: node,
    getBoundingClientRect: () => ({
      top: 100,
      bottom: 120,
      left: 100,
      right: 300,
      width: 200,
      height: 20,
    }),
    cloneContents: () => {
      const frag = document.createDocumentFragment();
      frag.appendChild(document.createTextNode(text));
      return frag;
    },
  };
  return {
    isCollapsed: false,
    rangeCount: 1,
    anchorNode: node,
    anchorOffset: 0,
    focusNode: node,
    focusOffset: text.length,
    getRangeAt: () => range,
    removeAllRanges: vi.fn(),
  };
}

function setup(): { container: HTMLElement; btn: HTMLButtonElement } {
  const container = document.createElement("div");
  // happy-dom has no layout: give the chat scrollport a real viewport band so
  // computeCopyButtonPlacement sees the selection as visible inside it.
  container.getBoundingClientRect = () => ({ top: 0, bottom: 700, left: 0, right: 900 }) as DOMRect;
  document.body.appendChild(container);
  new ChatPanel(container);
  const btn = document.querySelector<HTMLButtonElement>(".chat-copy-btn")!;
  expect(btn).not.toBeNull();
  return { container, btn };
}

function fire(target: EventTarget, type: string): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
}

function selectionchange(): void {
  document.dispatchEvent(new Event("selectionchange"));
}

beforeEach(() => {
  document.body.innerHTML = "";
  currentSelection = COLLAPSED;
  vi.spyOn(window, "getSelection").mockImplementation(
    () => currentSelection as unknown as Selection,
  );
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("copy button dismissal on click-elsewhere (#377)", () => {
  it("stays dismissed after a click that leaves the selection intact (chrome / input / scrollbar)", () => {
    const { container, btn } = setup();
    currentSelection = makeSelection(container, "hello world");
    selectionchange();
    expect(btn.hidden).toBe(false);

    // Click on something non-selectable: mousedown hides, no selectionchange
    // fires, and the mouseup re-validation used to bring the button back.
    fire(document.body, "mousedown");
    expect(btn.hidden).toBe(true);
    fire(document.body, "mouseup");
    expect(btn.hidden).toBe(true);

    // Later re-validations (scroll, textarea-internal selectionchange) must
    // not resurrect it either while the selection is unchanged.
    selectionchange();
    expect(btn.hidden).toBe(true);
  });

  it("re-shows for a genuinely new selection after a dismissal", () => {
    const { container, btn } = setup();
    currentSelection = makeSelection(container, "first");
    selectionchange();
    fire(document.body, "mousedown");
    fire(document.body, "mouseup");
    expect(btn.hidden).toBe(true);

    currentSelection = makeSelection(container, "second");
    selectionchange();
    expect(btn.hidden).toBe(false);
  });

  it("re-shows when the same text is re-selected via a drag (collapse lifts suppression)", () => {
    const { container, btn } = setup();
    const sel = makeSelection(container, "same text");
    currentSelection = sel;
    selectionchange();
    fire(document.body, "mousedown");
    fire(document.body, "mouseup");
    expect(btn.hidden).toBe(true);

    // Drag over the same text again: mousedown, the browser collapses the
    // selection, the drag rebuilds the identical range, mouseup.
    fire(document.body, "mousedown");
    currentSelection = COLLAPSED;
    selectionchange();
    currentSelection = sel;
    selectionchange();
    fire(document.body, "mouseup");
    expect(btn.hidden).toBe(false);
  });
});

describe("copy button dismissal after clicking it (#377)", () => {
  function stubClipboard(ok: boolean): ReturnType<typeof vi.fn> {
    const writeText = ok
      ? vi.fn().mockResolvedValue(undefined)
      : vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    return writeText;
  }

  it("shows a confirmation beat then dismisses and clears the selection", async () => {
    const writeText = stubClipboard(true);
    const { container, btn } = setup();
    const sel = (currentSelection = makeSelection(container, "copy me"));
    selectionchange();

    fire(btn, "mousedown"); // on the button itself: must not dismiss
    expect(btn.hidden).toBe(false);
    btn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledWith("copy me");
    expect(btn.textContent).toContain("Copied");
    expect(btn.hidden).toBe(false);

    await vi.advanceTimersByTimeAsync(1200);
    expect(btn.hidden).toBe(true);
    expect(sel.removeAllRanges).toHaveBeenCalled();
  });

  it("dismisses honestly when the clipboard write is refused, keeping the selection", async () => {
    stubClipboard(false);
    const { container, btn } = setup();
    const sel = (currentSelection = makeSelection(container, "copy me"));
    selectionchange();

    btn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(btn.textContent).toContain("Copy failed");

    await vi.advanceTimersByTimeAsync(1200);
    expect(btn.hidden).toBe(true);
    expect(sel.removeAllRanges).not.toHaveBeenCalled();

    // The surviving selection stays dismissed on later re-validation...
    selectionchange();
    expect(btn.hidden).toBe(true);
    // ...but a new selection shows the button again.
    currentSelection = makeSelection(container, "another");
    selectionchange();
    expect(btn.hidden).toBe(false);
  });

  it("does not let the stale confirmation timer clobber a newer selection", async () => {
    stubClipboard(true);
    const { container, btn } = setup();
    const first = (currentSelection = makeSelection(container, "first"));
    selectionchange();
    btn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(btn.textContent).toContain("Copied");

    // During the beat the user selects something else.
    const second = (currentSelection = makeSelection(container, "second"));
    selectionchange();
    expect(btn.hidden).toBe(false);

    await vi.advanceTimersByTimeAsync(1200);
    expect(btn.hidden).toBe(false); // still up for the new selection
    expect(btn.textContent).toContain("Copy"); // label restored
    expect(second.removeAllRanges).not.toHaveBeenCalled();
    expect(first.removeAllRanges).not.toHaveBeenCalled();
  });

  it("does not clear a re-selection of the identical range made during the beat", async () => {
    stubClipboard(true);
    const { container, btn } = setup();
    const sel = (currentSelection = makeSelection(container, "same range"));
    selectionchange();
    btn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(btn.textContent).toContain("Copied");

    // Within the beat the user collapses and re-selects the exact same text:
    // identical signature, but a NEW selection the timer must not clear.
    currentSelection = COLLAPSED;
    selectionchange();
    currentSelection = sel;
    selectionchange();
    expect(btn.hidden).toBe(false);

    await vi.advanceTimersByTimeAsync(1200);
    expect(btn.hidden).toBe(false);
    expect(sel.removeAllRanges).not.toHaveBeenCalled();
  });

  it("does not suppress a re-selected identical range when a slow copy fails", async () => {
    let reject: (e: Error) => void = () => {};
    const writeText = vi.fn().mockImplementation(() => new Promise((_res, rej) => (reject = rej)));
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const { container, btn } = setup();
    const sel = (currentSelection = makeSelection(container, "same range"));
    selectionchange();
    btn.click();

    // While the clipboard write is still pending, collapse and re-select the
    // identical range. The late failure must not suppress this new selection.
    currentSelection = COLLAPSED;
    selectionchange();
    currentSelection = sel;
    selectionchange();

    reject(new Error("denied"));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1200);
    expect(btn.hidden).toBe(false);
    selectionchange();
    expect(btn.hidden).toBe(false);
  });

  it("hides instead of lingering when the selection vanished before the click lands", () => {
    stubClipboard(true);
    const { container, btn } = setup();
    currentSelection = makeSelection(container, "gone soon");
    selectionchange();
    expect(btn.hidden).toBe(false);

    currentSelection = COLLAPSED;
    btn.click();
    expect(btn.hidden).toBe(true);
  });
});

describe("copy button dismissal on keyboard copy (#534)", () => {
  function keyboardCopy(container: HTMLElement): { setData: ReturnType<typeof vi.fn> } {
    const setData = vi.fn();
    const e = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "clipboardData", { value: { setData } });
    container.dispatchEvent(e);
    return { setData };
  }

  it("hides the button on Cmd/Ctrl+C but keeps the selection", () => {
    const { container, btn } = setup();
    const sel = (currentSelection = makeSelection(container, "copy me"));
    selectionchange();
    expect(btn.hidden).toBe(false);

    const { setData } = keyboardCopy(container);
    expect(setData).toHaveBeenCalledWith("text/plain", "copy me");
    expect(btn.hidden).toBe(true);
    expect(sel.removeAllRanges).not.toHaveBeenCalled();

    // The copied selection survives, and later re-validation must not bring
    // the button back for it.
    selectionchange();
    fire(document.body, "mouseup");
    container.dispatchEvent(new Event("scroll"));
    expect(btn.hidden).toBe(true);
  });

  it("re-shows once the selection actually changes after a keyboard copy", () => {
    const { container, btn } = setup();
    currentSelection = makeSelection(container, "first");
    selectionchange();
    keyboardCopy(container);
    expect(btn.hidden).toBe(true);

    currentSelection = makeSelection(container, "first and more");
    selectionchange();
    expect(btn.hidden).toBe(false);
  });
});

describe("copy button stylesheet (#534)", () => {
  // .chat-copy-btn sets display:inline-flex, an author rule that beats the UA
  // [hidden] { display: none }. Without an explicit override every
  // `btn.hidden = true` above is invisible in the real app, so check the
  // computed style against the stylesheet the app actually loads.
  it("really hides the button, not just its hidden property", () => {
    const style = document.createElement("style");
    style.textContent = readFileSync(resolve(process.cwd(), "app/src/renderer/styles.css"), "utf8");
    document.head.append(style);
    try {
      const { container, btn } = setup();
      expect(btn.hidden).toBe(true);
      expect(getComputedStyle(btn).display).toBe("none");

      currentSelection = makeSelection(container, "visible");
      selectionchange();
      expect(btn.hidden).toBe(false);
      expect(getComputedStyle(btn).display).toBe("inline-flex");
    } finally {
      style.remove();
    }
  });
});

describe("a disposed panel", () => {
  it("removes its copy button and stops listening to document events", () => {
    const { container, btn } = setup();
    const before = new Set(document.querySelectorAll(".chat-copy-btn"));
    const panel = new ChatPanel(container);
    const own = [...document.querySelectorAll<HTMLButtonElement>(".chat-copy-btn")].find(
      (b) => !before.has(b),
    )!;
    panel.dispose();
    expect(own.isConnected).toBe(false);

    currentSelection = makeSelection(container, "after the panel went");
    selectionchange();
    expect(own.hidden).toBe(true);
    expect(btn.hidden).toBe(false);
  });

  it("stops handling copies and plan-draft clicks on its container", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const panel = new ChatPanel(container);
    container.innerHTML =
      '<div class="plan-draft-card" data-plan-draft-body="plan"><button class="plan-draft-approve"></button></div>';
    const actions = vi.fn();
    container.addEventListener("plan-draft-action", actions);
    panel.dispose();

    currentSelection = makeSelection(container, "copied after the panel went");
    const copy = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(copy, "clipboardData", { value: { setData: vi.fn() } });
    container.dispatchEvent(copy);
    expect(copy.defaultPrevented).toBe(false);

    container.querySelector<HTMLButtonElement>(".plan-draft-approve")!.click();
    expect(actions).not.toHaveBeenCalled();
    expect(container.querySelector(".plan-draft-card")!.classList.contains("approved")).toBe(false);
  });
});

describe("a panel outside the document's own tree", () => {
  function inShadow(): { host: HTMLElement; container: HTMLElement; btn: HTMLButtonElement } {
    const host = document.body.appendChild(document.createElement("div"));
    const pane = host.attachShadow({ mode: "open" }).appendChild(document.createElement("div"));
    const container = pane.appendChild(document.createElement("div"));
    container.getBoundingClientRect = () =>
      ({ top: 0, bottom: 700, left: 0, right: 900 }) as DOMRect;
    new ChatPanel(container);
    return { host, container, btn: container.nextElementSibling as HTMLButtonElement };
  }

  function composedSelection(container: HTMLElement, text: string, host: HTMLElement) {
    const node = container.appendChild(document.createTextNode(text));
    return {
      ...COLLAPSED,
      rangeCount: 1,
      anchorNode: host,
      focusNode: host,
      getRangeAt: () => document.createRange(),
      getComposedRanges: () => [
        { startContainer: node, startOffset: 0, endContainer: node, endOffset: text.length },
      ],
    };
  }

  it("puts the copy button beside its container, in the same tree", () => {
    const { container, btn } = inShadow();
    expect(btn.classList.contains("chat-copy-btn")).toBe(true);
    expect(btn.getRootNode()).toBe(container.getRootNode());
    expect(document.querySelector(".chat-copy-btn")).toBeNull();
  });

  it("copies the selection a shadow root hides from the document as markdown", () => {
    const { host, container } = inShadow();
    currentSelection = composedSelection(container, "hello world", host) as FakeSelection;
    let data: string | undefined;
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { setData: (_type: string, value: string) => (data = value) },
    });
    container.dispatchEvent(event);
    expect(data).toBe("hello world");
    expect(event.defaultPrevented).toBe(true);
  });

  it("reads the selection where getComposedRanges takes the shadow roots as arguments", () => {
    const { host, container } = inShadow();
    const node = container.appendChild(document.createTextNode("hello world"));
    currentSelection = {
      ...COLLAPSED,
      rangeCount: 1,
      anchorNode: host,
      focusNode: host,
      getComposedRanges: (...roots: unknown[]) => {
        if (!(roots[0] instanceof ShadowRoot)) throw new TypeError("not a ShadowRoot");
        return [{ startContainer: node, startOffset: 0, endContainer: node, endOffset: 11 }];
      },
    } as FakeSelection;
    let data: string | undefined;
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { setData: (_type: string, value: string) => (data = value) },
    });
    container.dispatchEvent(event);
    expect(data).toBe("hello world");
  });

  it("keeps the button for a click on it that the shadow root retargets to its host", () => {
    const { host, btn } = inShadow();
    btn.hidden = false;
    const icon = btn.querySelector("svg")!;
    const event = new MouseEvent("mousedown", { bubbles: true, composed: true });
    Object.defineProperty(event, "composedPath", { value: () => [icon, btn, host, document] });
    host.dispatchEvent(event);
    expect(btn.hidden).toBe(false);
  });
});

describe("the copy button under a containing block", () => {
  it("lands where the selection is when an ancestor offsets fixed positions", () => {
    const plain = setup();
    currentSelection = makeSelection(plain.container, "hello world");
    selectionchange();
    const placed = { top: plain.btn.style.top, left: plain.btn.style.left };

    document.body.innerHTML = "";
    const { container, btn } = setup();
    btn.getBoundingClientRect = () =>
      ({ top: parseFloat(btn.style.top) + 150, left: parseFloat(btn.style.left) + 300 }) as DOMRect;
    currentSelection = makeSelection(container, "hello world");
    selectionchange();
    const landed = btn.getBoundingClientRect();
    expect(btn.hidden).toBe(false);
    expect(`${landed.top}px`).toBe(placed.top);
    expect(`${landed.left}px`).toBe(placed.left);
  });
});
