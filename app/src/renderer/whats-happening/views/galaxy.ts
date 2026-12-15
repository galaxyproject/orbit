/**
 * Galaxy things as the views draw them: a chip per dataset, collection,
 * history, workflow or run (its kind's icon, its number in the history, its
 * name, and a way into Galaxy), a progress bar for a workflow run, and the
 * tone a state is drawn in.
 */

import { css, html, nothing, svg, type SVGTemplateResult, type TemplateResult } from "lit";

import type { GalaxyRef, GalaxyRefKind, NameMemory, WaitAction } from "../core/types.js";
import type { DrawContext } from "./parts.js";

/** A small line icon per kind of Galaxy thing, drawn in the text's color. */
const ICONS: Partial<Record<GalaxyRefKind, SVGTemplateResult>> = {
  dataset: svg`<path d="M4 1.5h5l3 3v10H4z M9 1.5v3h3" />`,
  collection: svg`<path d="M5 3.5h7v10H5z M3 1.5h7 M3 1.5v10" />`,
  history: svg`<path d="M2.5 3h11 M2.5 8h11 M2.5 13h11" />`,
  workflow: svg`<path d="M2 3h4v3H2z M10 10h4v3h-4z M4 6v5.5h6" />`,
  invocation: svg`<path d="M5 2.5l8 5.5-8 5.5z" />`,
  job: svg`<path d="M8 2v2 M8 12v2 M2 8h2 M12 8h2 M8 5a3 3 0 1 1 0 6a3 3 0 1 1 0-6z" />`,
  tool: svg`<path d="M10.5 2a3 3 0 0 0-3 4L2 11.5 4.5 14 10 8.5a3 3 0 0 0 4-3l-2 1-1.5-1.5 1-2z" />`,
};

/** What a kind is called, for a thing Galaxy gave no name. */
const KIND_NAMES: Record<GalaxyRefKind, string> = {
  dataset: "dataset",
  collection: "collection",
  history: "history",
  workflow: "workflow",
  invocation: "workflow run",
  job: "job",
  tool: "tool",
};

function icon(kind: GalaxyRefKind): TemplateResult | typeof nothing {
  const path = ICONS[kind];
  return path
    ? html`<svg class="kind" viewBox="0 0 16 16" aria-hidden="true">${path}</svg>`
    : nothing;
}

/** A ref's name and number, from the ref, else from the names learned since it was made. */
function known(ref: GalaxyRef, names: NameMemory): { name?: string; hid?: number } {
  if (ref.name !== undefined) return { name: ref.name, hid: ref.hid };
  const item =
    ref.kind === "dataset"
      ? names.datasets[ref.id]
      : ref.kind === "collection"
        ? names.collections[ref.id]
        : undefined;
  if (item) return { name: item.name, hid: item.hid ?? ref.hid };
  const name =
    ref.kind === "history"
      ? names.histories[ref.id]
      : ref.kind === "workflow"
        ? names.workflows[ref.id]
        : undefined;
  if (name) return { name, hid: ref.hid };
  // A label that isn't the id carries the name (e.g. "#3 1.bed").
  return ref.label === ref.id
    ? { hid: ref.hid }
    : { name: ref.label.replace(/^#\d+\s+/, ""), hid: ref.hid };
}

/**
 * A Galaxy thing as a chip: its icon, its number in the history, its name, and
 * "↗" when it opens in Galaxy. `lead` comes before the name, e.g. "History".
 */
export function chip(ref: GalaxyRef, ctx: DrawContext, lead?: string): TemplateResult {
  const url = ctx.buildUrl?.(ref);
  const { name, hid } = known(ref, ctx.state.names);
  // Galaxy's ids mean nothing to a reader: a thing with no name is called by its kind.
  const shown = name ?? (lead ? undefined : KIND_NAMES[ref.kind]);
  const inner = html`${icon(ref.kind)}${lead ? html`<span class="lead">${lead}</span>` : nothing}${
    hid !== undefined ? html`<span class="hid">${hid}</span>` : nothing
  }${shown ? html`<span class="name">${shown}</span>` : nothing}${
    url ? html`<span class="go" aria-hidden="true">↗</span>` : nothing
  }`;
  return url
    ? html`<a
        class="chip ${ref.kind}"
        href=${url}
        target="_blank"
        rel="noopener noreferrer"
        title="Open ${name ? `“${name}”` : `this ${KIND_NAMES[ref.kind]}`} in Galaxy"
        >${inner}</a
      >`
    : html`<span class="chip ${ref.kind}">${inner}</span>`;
}

/** How far a workflow run has got, as a bar: done jobs, failed jobs, and the rest still to go. */
export function progressBar(done: number, failed: number, total: number): TemplateResult {
  const pct = (n: number) => `${Math.round((100 * n) / Math.max(total, 1))}%`;
  return html`<div
    class="progress"
    role="progressbar"
    aria-valuemin="0"
    aria-valuemax=${total}
    aria-valuenow=${done}
  >
    <span class="ok" style="width:${pct(done)}"></span>${
      failed > 0 ? html`<span class="failed" style="width:${pct(failed)}"></span>` : nothing
    }
  </div>`;
}

/**
 * A wait's one-click answer as a button; it fires `wh-action` (detail
 * `{ command }`) for the host to carry out. Nothing without an action.
 */
export function actionButton(action: WaitAction | undefined): TemplateResult | typeof nothing {
  if (!action) return nothing;
  const act = (event: Event) => {
    // Inside a fold's summary, the click answers the wait and leaves the fold as it is.
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget?.dispatchEvent(
      new CustomEvent("wh-action", {
        detail: { command: action.command },
        bubbles: true,
        composed: true,
      }),
    );
  };
  return html`<button class="act" title=${action.command} @click=${act}>${action.label}</button>`;
}

/** The tone a state is drawn in. */
export type Tone = "working" | "galaxy" | "waiting" | "done" | "failed";

/** A state as a small pill in its tone; a pulsing dot while something is at work. */
export function statePill(tone: Tone, text: string): TemplateResult {
  const live = tone === "working" || tone === "galaxy";
  return html`<span class="pill ${tone}"
    >${live ? html`<span class="pulse"></span>` : nothing}${text}</span
  >`;
}

/** Styles for chips, bars and pills, through `--wh-*` custom properties with neutral defaults. */
export const galaxyStyles = css`
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 6px 0 0 18px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 100%;
    padding: 2px 8px 2px 6px;
    border: 1px solid var(--wh-chip-border, rgba(127, 127, 127, 0.35));
    border-radius: 999px;
    background: var(--wh-chip-bg, rgba(127, 127, 127, 0.1));
    color: var(--wh-text, inherit);
    font-size: 0.92em;
    font-weight: 500;
    line-height: 1.5;
    text-decoration: none;
    white-space: nowrap;
  }
  a.chip:hover {
    border-color: var(--wh-accent, currentColor);
    background: var(--wh-accent-bg, rgba(127, 127, 127, 0.18));
  }
  a.chip:hover .go {
    transform: translate(1px, -1px);
  }
  .chip .kind {
    flex: none;
    width: 13px;
    height: 13px;
    fill: none;
    stroke: var(--wh-accent, currentColor);
    stroke-width: 1.4;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  .chip .lead {
    color: var(--wh-muted, GrayText);
  }
  .chip .lead + .go {
    margin-left: -2px;
  }
  .chip .hid {
    padding: 0 5px;
    border-radius: 4px;
    background: var(--wh-hid-bg, rgba(127, 127, 127, 0.25));
    font-size: 0.85em;
    font-variant-numeric: tabular-nums;
  }
  .chip .name {
    max-width: 260px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chip .go {
    color: var(--wh-accent, currentColor);
    font-weight: 700;
    transition: transform 0.15s;
  }
  .progress {
    display: flex;
    height: 6px;
    margin: 6px 0 0 18px;
    max-width: 320px;
    overflow: hidden;
    border-radius: 999px;
    background: var(--wh-track, rgba(127, 127, 127, 0.25));
  }
  .progress .ok {
    background: var(--wh-done, #2e9e5b);
    transition: width 0.4s ease;
  }
  .progress .failed {
    background: var(--wh-failed, #d64545);
  }
  .act {
    margin-left: 8px;
    padding: 2px 12px;
    border: none;
    border-radius: 999px;
    background: var(--wh-accent, #e6b400);
    color: var(--wh-on-accent, #1b1b1b);
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  .act:hover {
    filter: brightness(1.08);
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 1px 9px;
    border-radius: 999px;
    font-size: 0.9em;
    font-weight: 600;
    white-space: nowrap;
  }
  .pill.working,
  .pill.galaxy {
    background: var(--wh-working-bg, rgba(64, 140, 230, 0.16));
    color: var(--wh-working, #3b82d6);
  }
  .pill.waiting {
    background: var(--wh-accent-bg, rgba(230, 180, 0, 0.18));
    color: var(--wh-waiting, #b88a00);
  }
  .pill.done {
    background: var(--wh-done-bg, rgba(46, 158, 91, 0.15));
    color: var(--wh-done, #2e9e5b);
  }
  .pill.failed {
    background: var(--wh-failed-bg, rgba(214, 69, 69, 0.14));
    color: var(--wh-failed, #d64545);
  }
  .pulse {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
    animation: wh-pulse 1.4s ease-in-out infinite;
  }
  @keyframes wh-pulse {
    0%,
    100% {
      opacity: 1;
      transform: scale(1);
    }
    50% {
      opacity: 0.35;
      transform: scale(0.7);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .pulse {
      animation: none;
    }
  }
`;
