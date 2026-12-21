/**
 * `<whats-happening-inline>`: one user message's work on one line, for under
 * its chat bubble. The line says where the work stands, with what it made as
 * chips, and a button that fires `show-card` (detail: `{ groupId }`) so the
 * host can show the message's card where the full list is.
 *
 * It follows one card: the work the message started, with its follow-ups and
 * retries inside. In the rare case the message has more work besides, a quiet
 * note says so.
 *
 * With `show-elsewhere`, it also says when something else is still going on
 * (other messages' work, Galaxy jobs), as a button that fires `show-activity`
 * so the host can show the full list.
 */

import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";

import { currentActivity, groupsForUserMessage, runEnded } from "../core/narrator.js";
import { rowsOf } from "../core/rows.js";
import type { NarrationGroup, NarrationState } from "../core/types.js";
import { cardStyles, hostOf, isFinished, liveRuns, madeRefs, summaryLine } from "./card.js";
import { actionButton, chip, galaxyStyles, type Tone } from "./galaxy.js";
import {
  anyFailed,
  cardTone,
  doneAt,
  elapsed,
  NarrationView,
  nowText,
  partStyles,
  shorten,
  type DrawContext,
} from "./parts.js";

export class WhatsHappeningInlineElement extends NarrationView {
  static override properties = {
    ...NarrationView.properties,
    userMessageId: { type: String, attribute: "user-message-id" },
    hideIfNothingHappened: { type: Boolean, attribute: "hide-if-nothing-happened" },
    showElsewhere: { type: Boolean, attribute: "show-elsewhere" },
  };

  /** The user message whose work to show. */
  declare userMessageId?: string;

  /**
   * Once the message's work is over, draw nothing if it never touched Galaxy or
   * asked the user something, for a host whose chat already shows the
   * assistant's reply. While the work is going, the line shows. Off by default.
   */
  declare hideIfNothingHappened: boolean;

  /**
   * Also say when anything else is going on (other messages' work, Galaxy jobs
   * they started), with a button that fires `show-activity`; e.g. for the line
   * docked above a chat's input. Off by default.
   */
  declare showElsewhere: boolean;

  constructor() {
    super();
    this.hideIfNothingHappened = false;
    this.showElsewhere = false;
  }

  static override styles = [
    partStyles,
    cardStyles,
    galaxyStyles,
    css`
      .more {
        margin-left: 8px;
        font-size: 0.92em;
      }
      .row {
        display: flex;
        align-items: baseline;
        gap: 8px;
      }
      .row > .line {
        flex: 1;
        min-width: 0;
      }
      .view {
        flex: none;
        padding: 0 6px;
        border: 1px solid transparent;
        border-radius: 5px;
        background: none;
        color: var(--wh-muted, GrayText);
        font: inherit;
        font-size: 0.92em;
        white-space: nowrap;
        cursor: pointer;
      }
      .view:hover {
        border-color: var(--wh-border, rgba(127, 127, 127, 0.4));
        color: inherit;
      }
      .view .go {
        display: inline-block;
        margin-left: 3px;
        color: var(--wh-accent, currentColor);
        font-weight: 700;
        transition: transform 0.15s;
      }
      .view:hover .go {
        transform: translate(1px, -1px);
      }
      .pulse.live {
        display: inline-block;
        margin-right: 6px;
        color: var(--wh-working, currentColor);
        vertical-align: middle;
      }
      .live-run {
        margin-left: 18px;
      }
      .line-chips {
        display: inline-flex;
        flex-wrap: wrap;
        gap: 5px;
        margin-left: 8px;
        vertical-align: middle;
      }
      .with-elsewhere {
        display: flex;
        align-items: flex-start;
        gap: 8px;
      }
      .with-elsewhere > .own {
        flex: 1;
        min-width: 0;
      }
      .elsewhere {
        flex: none;
        margin-left: auto;
        padding: 0 6px;
        border: 1px solid var(--wh-border, rgba(127, 127, 127, 0.4));
        border-radius: 5px;
        background: none;
        color: inherit;
        font: inherit;
        font-size: 0.92em;
        cursor: pointer;
      }
      .elsewhere:hover {
        border-color: currentColor;
      }
      .elsewhere.waiting {
        border-color: var(--wh-waiting, #b88a00);
        color: var(--wh-waiting, #b88a00);
      }
    `,
  ];

  /** The tone of the line last drawn, for the host's styles (`data-tone`); none when nothing is drawn. */
  #tone?: Tone;

  protected override updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    if (this.#tone) this.dataset.tone = this.#tone;
    else delete this.dataset.tone;
  }

  /** Only the message's own work: a line ticking for everyone else's cost every chat line a redraw a second. */
  protected override get live(): boolean {
    if (!this.userMessageId) return false;
    const ids = new Set(groupsForUserMessage(this.state, this.userMessageId).map((g) => g.id));
    return currentActivity(this.state).some((line) => line.groupId && ids.has(line.groupId));
  }

  override render() {
    const ctx = this.context;
    const groups = this.userMessageId ? groupsForUserMessage(ctx.state, this.userMessageId) : [];
    const line = this.#line(ctx, groups);
    const others = this.showElsewhere ? goingOnElsewhere(ctx.state, groups) : NONE_ELSEWHERE;
    if (others.running + others.waiting === 0) return line;
    const show = (event: Event) =>
      event.currentTarget?.dispatchEvent(
        new CustomEvent("show-activity", { bubbles: true, composed: true }),
      );
    return html`<div class="with-elsewhere">
      <div class="own">${line}</div>
      <button
        class="elsewhere ${others.waiting > 0 ? "waiting" : ""}"
        title="Show everything going on"
        @click=${show}
      >
        ${elsewhereText(others)} ›
      </button>
    </div>`;
  }

  /** The message's own line, with a way to its card; nothing when it has none to show. */
  #line(ctx: DrawContext, groups: readonly NarrationGroup[]): TemplateResult | typeof nothing {
    // The main card: the work this message itself started (follow-ups live inside it).
    const main =
      groups.find((g) => g.messages.some((m) => m.id === this.userMessageId)) ?? groups[0];
    if (!main) return nothing;
    const followUps = groups.filter((g) => hostOf(ctx.state, g) === main);
    const more = groups.filter((g) => g !== main && !followUps.includes(g)).length;
    this.#tone = undefined;
    if (this.hideIfNothingHappened && groups.every(isFinished) && !tookAction(groups))
      return nothing;
    this.#tone = cardTone(main, followUps);
    // What the work made, as chips on the line itself, so it opens in Galaxy in one click.
    const made = madeRefs([main, ...followUps], ctx);
    const shown = made.slice(0, MAX_CHIPS);
    const view = (event: Event) =>
      event.currentTarget?.dispatchEvent(
        new CustomEvent("show-card", {
          detail: { groupId: main.id },
          bubbles: true,
          composed: true,
        }),
      );
    return html`<div class="row">
        <span class="line"
          >${inlineLine(main, followUps, ctx)}${
            more > 0 ? html`<span class="more">+${more} more in Activity</span>` : nothing
          }${
            shown.length > 0
              ? html`<span class="line-chips"
                  >${shown.map((ref) => chip(ref, ctx))}${
                    made.length > shown.length
                      ? html`<span class="more">+${made.length - shown.length}</span>`
                      : nothing
                  }</span
                >`
              : nothing
          }</span
        >
        <button class="view" title="Show this message's card in Activity" @click=${view}>
          View in Activity<span class="go" aria-hidden="true">↗</span>
        </button>
      </div>
      ${liveRuns([main, ...followUps], ctx)}`;
  }
}

/** How many of the things a message's work made show as chips on its line. */
const MAX_CHIPS = 3;

/** What is going on outside a message's own work: what is waiting on the user, and what is running (other groups at work, Galaxy jobs). */
interface Elsewhere {
  running: number;
  waiting: number;
}

const NONE_ELSEWHERE: Elsewhere = { running: 0, waiting: 0 };

function goingOnElsewhere(state: NarrationState, own: readonly NarrationGroup[]): Elsewhere {
  const ids = new Set(own.map((g) => g.id));
  const lines = currentActivity(state).filter((line) => !line.groupId || !ids.has(line.groupId));
  const waiting = lines.filter((line) => line.kind === "waiting").length;
  return { running: lines.length - waiting, waiting };
}

/** "⏸ 1 waiting for you · ⏳ 2 more running": what waits on the user first. */
function elsewhereText({ running, waiting }: Elsewhere): string {
  return [
    waiting > 0 ? `⏸ ${waiting} waiting for you` : "",
    running > 0 ? `⏳ ${running} more running` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Where a message's work stands, in one line, with how long it has taken. */
function inlineLine(
  main: NarrationGroup,
  followUps: readonly NarrationGroup[],
  ctx: DrawContext,
): TemplateResult | string {
  const all = [main, ...followUps];
  const took = elapsed((all.every(isFinished) ? doneAt(all, ctx.now) : ctx.now) - main.startedAt);
  // Whatever is at work right now: the message's own work, or a follow-up on it.
  // While Galaxy runs something for it, that says more than the assistant thinking.
  const live = all.find((g) => g.status === "active" && g.now);
  const galaxyAtWork = all.some((g) =>
    g.entries.some((e) => e.status === "running" && e.startedRuns),
  );
  if (live?.now && !(live.now.waitingOn === "assistant" && galaxyAtWork))
    return html`<span class="pulse live"></span>${nowText(live.now, ctx)} · ${took} so far`;
  const waiting = all.flatMap((g) => g.waitingFor ?? [])[0];
  if (waiting)
    return html`⏸ To continue, ${waiting.text} · waiting
    ${elapsed(ctx.now - waiting.since)}${actionButton(waiting.action)}`;
  if (all.some((g) => !isFinished(g))) {
    // What Galaxy is working on, the harness's label for it, and how far it has got when counted.
    const running = all
      .flatMap((g) => g.entries)
      .find((e) => e.status === "running" && e.startedRuns);
    if (!running) return `⏳ Galaxy is still working · ${took} so far`;
    const progress = running.startedRuns?.find(
      (r) => r.progress && r.progress.totalJobs > 0,
    )?.progress;
    // A workflow run's counts, or a tool run's own jobs when it has several.
    const toolJobs = running.startedRuns?.filter((r) => r.kind === "job") ?? [];
    const jobs = progress
      ? ` · ${progress.completedJobs} of ${progress.totalJobs} jobs`
      : toolJobs.length > 1
        ? ` · ${toolJobs.filter(runEnded).length} of ${toolJobs.length} jobs`
        : "";
    const label = running.startedRuns?.find((r) => r.label)?.label;
    return `⏳ ${running.title}${label ? ` · "${label}"` : ""}${jobs} · ${took} so far`;
  }
  if (main.status === "stopped") {
    // No error: the user stopped it.
    return main.error
      ? `❌ Stopped after ${took}: ${shorten(main.error, 120)}`
      : `⏹ You stopped it after ${took}`;
  }
  const summary = summaryLine(main, followUps, ctx);
  const done = anyFailed(all) ? `⚠️ Done with failures in ${took}` : `✅ Done in ${took}`;
  return summary ? `${done} · ${summary}` : done;
}

/** Whether any of this work touched Galaxy or is waiting on the user. */
function tookAction(groups: readonly NarrationGroup[]): boolean {
  return groups.some((g) => {
    const { rows, checks } = rowsOf(g);
    return rows.length > 0 || checks.length > 0 || (g.waitingFor?.length ?? 0) > 0;
  });
}

/** Registers the element under a tag name, once; returns the tag it is defined under. */
export function defineWhatsHappeningInline(tag = "whats-happening-inline"): string {
  if (!customElements.get(tag)) {
    customElements.define(tag, class extends WhatsHappeningInlineElement {});
  }
  return tag;
}
