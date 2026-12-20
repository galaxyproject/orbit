// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyOrbitTheme } from "../app/src/renderer/theme.js";

let style: HTMLStyleElement;

beforeEach(() => {
  style = document.createElement("style");
  style.textContent = readFileSync(resolve(process.cwd(), "app/src/renderer/styles.css"), "utf8");
  document.head.appendChild(style);
});

afterEach(() => {
  style.remove();
  document.body.innerHTML = "";
  delete document.documentElement.dataset.theme;
});

const token = (el: Element, name: string) => getComputedStyle(el).getPropertyValue(name).trim();

describe("the theme on an element other than the document's root", () => {
  it("gives the element it is applied to the light tokens", () => {
    const page = document.body.appendChild(document.createElement("div"));
    applyOrbitTheme("light", page);
    expect(token(page, "--bg")).toBe("#f6f8fb");
    expect(getComputedStyle(page).colorScheme).toBe("light");
  });

  it("gives a light element in a shadow root the footer sizes", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const shadow = host.attachShadow({ mode: "open" });
    const shadowStyle = shadow.appendChild(document.createElement("style"));
    shadowStyle.textContent = style.textContent!.replace(/@import[^;]*;/, "");
    const page = shadow.appendChild(document.createElement("div"));
    applyOrbitTheme("light", page);
    const control = page.appendChild(document.createElement("button"));
    control.className = "footer-control";
    expect(token(page, "--footer-ctrl-height")).toBe("24px");
    expect(token(page, "--footer-ctrl-padding-x")).toBe("10px");
    expect(getComputedStyle(control).fontSize).toBe("11px");
    expect(token(page, "--bg")).toBe("#f6f8fb");
  });
});

describe("the collapsed artifact pane", () => {
  it("collapses under whichever element holds the state", () => {
    const page = document.body.appendChild(document.createElement("div"));
    page.innerHTML =
      '<div id="chat-pane"></div><div id="divider"></div><div id="artifact-pane"></div>';
    expect(getComputedStyle(page.querySelector("#artifact-pane")!).display).not.toBe("none");
    page.classList.add("artifact-collapsed");
    expect(getComputedStyle(page.querySelector("#artifact-pane")!).display).toBe("none");
    expect(getComputedStyle(page.querySelector("#divider")!).display).toBe("none");
  });
});
