/**
 * The message card, shared by every view: a header, then the changes made for
 * the message as rows (what each made, as links into Galaxy; its reads and
 * checks folded underneath; a failure's reason; a workflow run's progress),
 * then the harness's own follow-ups, folded. A finished card folds to one
 * summary line; what the user opens or closes stays that way.
 */

import { css, html, nothing, type TemplateResult } from "lit";

import { anchorUserMessage, rootGroup, runEnded } from "../core/narrator.js";
import { galaxyRef } from "../core/refs.js";
import { rowsOf } from "../core/rows.js";
import type {
  GalaxyRef,
  GalaxyRun,
  InvocationStep,
  NarrationEntry,
  NarrationGroup,
  NarrationRow,
  NarrationState,
} from "../core/types.js";
import { actionButton, chip, progressBar, statePill } from "./galaxy.js";
import {
  cardState,
  cardTitle,
  cardTone,
  elapsed,
  followUpTitle,
  nowText,
  shorten,
  type DrawContext,
} from "./parts.js";

/** The kinds of Galaxy object worth linking to from a row, in the order they show. */
const LINKED_KINDS: readonly GalaxyRef["kind"][] = [
  "dataset",
  "collection",
  "history",
  "invocation",
  "workflow",
];

/**
 * The group whose card a follow-up shows in: the one holding the user message
 * the follow-up is anchored to, else the first turn of its chain. Undefined
 * for every other group.
 */
export function hostOf(state: NarrationState, group: NarrationGroup): NarrationGroup | undefined {
  if (!group.followUp) return undefined;
  const message = anchorUserMessage(state, group);
  if (message) return state.groups.find((g) => g !== group && g.messages.includes(message));
  // No user message behind it (e.g. work approved from an earlier session): the chain's first turn.
  const root = rootGroup(state, group);
  return root !== group ? root : undefined;
}

/** Cards for these groups, newest first; follow-ups go inside the card they belong to. */
export function cards(groups: readonly NarrationGroup[], ctx: DrawContext): TemplateResult[] {
  const hosted = new Set(groups.filter((g) => hostOf(ctx.state, g)));
  return groups
    .filter((g) => !hosted.has(g))
    .reverse()
    .map((group) =>
      card(
        group,
        ctx,
        groups.filter((f) => hostOf(ctx.state, f) === group),
      ),
    );
}

/** One message's card, with its follow-ups. */
export function card(
  group: NarrationGroup,
  ctx: DrawContext,
  followUps: readonly NarrationGroup[] = [],
): TemplateResult {
  const history = historyOf([group, ...followUps]);
  const header = html`<header>
    <span>${messageButton(group, ctx)}${cardTitle(group, ctx)}</span>
    <span class="state"
      >${statePill(
        cardTone(group, followUps),
        cardState(group, ctx, followUps).replace(/^\S+\s/u, ""),
      )}</span
    >
  </header>`;
  const body = cardBody(group, ctx, followUps);
  if (!isFinished(group) || followUps.some((f) => !isFinished(f))) {
    // At work: the rows show what is made as it comes; the history is a click away.
    return html`<section class="card" data-group-id=${group.id}>
      ${header}${madeLine([group, ...followUps], history, ctx, false)}${liveRuns(
        [group, ...followUps],
        ctx,
      )}${body}
    </section>`;
  }
  // Finished: one summary line, opening to the rows.
  const summary = summaryLine(group, followUps, ctx);
  const hasRows =
    rowsOf(group).rows.length > 0 || rowsOf(group).checks.length > 0 || followUps.length > 0;
  return html`<section class="card" data-group-id=${group.id}>
    ${header}${madeLine([group, ...followUps], history, ctx)}${
      group.status === "stopped" ? stoppedLine(group, ctx) : nothing
    }
    ${
      // Nothing done in Galaxy: the header alone.
      hasRows ? fold(`card:${group.id}`, false, html`${summary}`, body, ctx, "summary") : nothing
    }
  </section>`;
}

/**
 * The host's label for the user message a card serves (e.g. its number in the
 * chat), as a button asking the host to show that message. Nothing when the
 * host gives no label, or no user message is behind the card.
 */
function messageButton(group: NarrationGroup, ctx: DrawContext): TemplateResult | typeof nothing {
  const id = anchorUserMessage(ctx.state, group)?.id;
  const label = id ? ctx.messageLabel?.(id) : undefined;
  if (!id || !label) return nothing;
  const show = (event: Event) =>
    event.currentTarget?.dispatchEvent(
      new CustomEvent("show-message", {
        detail: { userMessageId: id },
        bubbles: true,
        composed: true,
      }),
    );
  return html`<button class="message" title="Show this message in the chat" @click=${show}>
    ${label}
  </button>`;
}

/**
 * What a message's work made, as chips in view on its folded card, with the
 * history it went into: one click from the card into Galaxy. While the work
 * goes on, only the history (its rows show what is made). Nothing when the
 * work changed nothing.
 */
function madeLine(
  groups: readonly NarrationGroup[],
  history: GalaxyRef | undefined,
  ctx: DrawContext,
  withMade = true,
): TemplateResult | typeof nothing {
  const made = withMade ? madeRefs(groups, ctx).filter((r) => r.kind !== "history") : [];
  const changed = groups.some((g) => rowsOf(g).rows.length > 0);
  if (!changed || (made.length === 0 && !history)) return nothing;
  return html`<div class="chips made">
    ${made.map((ref) => chip(ref, ctx))}${history ? chip(history, ctx, "History") : nothing}
  </div>`;
}

/**
 * The workflow runs a message's work started that Galaxy is still on, each as
 * a chip into Galaxy with a progress bar and its job count: in view however
 * deep in the card (a follow-up, a fold) the run's own row sits.
 */
export function liveRuns(
  groups: readonly NarrationGroup[],
  ctx: DrawContext,
): TemplateResult | typeof nothing {
  const runs = groups.flatMap((g) =>
    g.entries
      .filter((e) => e.status === "running")
      .flatMap((e) => (e.startedRuns ?? []).filter((r) => r.kind === "invocation" && !runEnded(r)))
      .map((run) => ({ run, server: g.server })),
  );
  if (runs.length === 0) return nothing;
  return html`${runs.map(({ run, server }) => {
    const p = run.progress;
    const ref = galaxyRef("invocation", run.id, {
      ...(run.label ? { name: run.label } : {}),
      ...(server ? { server } : {}),
    });
    return html`<div class="live-run">
      ${chip(ref, ctx)}${
        p?.totalJobs
          ? html`${progressBar(p.completedJobs, p.failedJobs, p.totalJobs)}<span class="count"
                >${p.completedJobs} of ${p.totalJobs} jobs</span
              >`
          : html`<span class="count">starting…</span>`
      }
    </div>`;
  })}`;
}

/** The history a message's work happened in, when the calls named one: the one they made, else one they used. */
function historyOf(groups: readonly NarrationGroup[]): GalaxyRef | undefined {
  const refs = groups.flatMap((g) => g.entries.flatMap((e) => e.galaxyRefs));
  const histories = refs.filter((r) => r.kind === "history");
  return histories.find((r) => r.role === "output") ?? histories[0];
}

/** What a message's work made in Galaxy that is worth linking to, newest first, each once. */
export function madeRefs(groups: readonly NarrationGroup[], ctx: DrawContext): GalaxyRef[] {
  const seen = new Set<string>();
  return groups
    .flatMap((g) => g.entries)
    .filter((e) => e.kind === "change" && e.status === "done")
    .flatMap((e) => outputsOf(e, ctx))
    .reverse()
    .filter((r) => !seen.has(`${r.kind}:${r.id}`) && seen.add(`${r.kind}:${r.id}`));
}

/** A change's outputs worth showing, in the order of their kinds; a nameless one only as a link into Galaxy. */
function outputsOf(entry: NarrationEntry, ctx: DrawContext): GalaxyRef[] {
  return LINKED_KINDS.flatMap((kind) =>
    entry.galaxyRefs
      .filter(
        (r) => r.role === "output" && r.kind === kind && (r.label !== r.id || ctx.buildUrl?.(r)),
      )
      .map((r) => {
        // A run Galaxy gave no name goes by the harness's label for it.
        const label = r.name ? undefined : entry.startedRuns?.find((s) => s.id === r.id)?.label;
        return label ? { ...r, name: label } : r;
      }),
  );
}

/** Done or stopped, with no Galaxy work of its own still running. */
export function isFinished(group: NarrationGroup): boolean {
  return (
    (group.status === "done" || group.status === "stopped") &&
    !group.entries.some((e) => e.status === "running")
  );
}

/**
 * "3 changes to your Galaxy · 1 failed", or what the card looked at; empty when
 * it did nothing in Galaxy, since the harness's own reply already says so.
 */
export function summaryLine(
  group: NarrationGroup,
  followUps: readonly NarrationGroup[],
  ctx: DrawContext,
): string {
  // What changed counts the follow-ups too: the run after an approval is the message's work.
  const all = [group, ...followUps].map((g) => rowsOf(g));
  const rows = all.flatMap((r) => r.rows);
  const checks = all.flatMap((r) => r.checks);
  const failed = rows.filter((r) => r.change.status === "failed").length;
  const parts: string[] = [];
  if (rows.length > 0) {
    parts.push(`${rows.length} change${rows.length === 1 ? "" : "s"} to your Galaxy`);
    if (failed > 0) parts.push(`${failed} failed`);
  } else if (checks.length > 0) {
    parts.push(
      `Looked at your Galaxy (${checks.length} check${checks.length === 1 ? "" : "s"}), changed nothing`,
    );
  }
  if (followUps.length > 0) parts.push(followedUpLabel(followUps.length, ctx));
  return parts.join(" · ");
}

/** Everything inside a card: its live line, waits, error, rows, checks and follow-ups. */
export function cardBody(
  group: NarrationGroup,
  ctx: DrawContext,
  followUps: readonly NarrationGroup[],
): TemplateResult {
  const { rows, checks } = rowsOf(group);
  return html`
    ${
      group.status === "active" && group.now
        ? html`<div class="now">
            <span class="pulse"></span>${nowText(group.now, ctx)}
            <span class="age">${elapsed(ctx.now - group.now.since)}</span>
          </div>`
        : nothing
    }
    ${(group.waitingFor ?? []).map(
      (w) => html`<div class="wait">⏸ To continue, ${w.text}${actionButton(w.action)}</div>`,
    )}
    ${group.status === "stopped" && isFinished(group) ? nothing : stoppedLine(group, ctx)}
    ${rows.map((row) => changeRow(row, ctx))}
    ${
      rows.length === 0 && checks.length > 0
        ? html`<div class="note">
            Looked at your Galaxy (${checks.length} check${checks.length === 1 ? "" : "s"}), changed
            nothing
          </div>`
        : nothing
    }
    ${checks.length > 0 ? checksFold(`checks:${group.id}`, checks, ctx) : nothing}
    ${followUps.length > 0 ? followUpsFold(group, followUps, ctx) : nothing}
  `;
}

/** Why a group stopped: one line, with the whole error on demand; with no error, the user stopped it. */
function stoppedLine(group: NarrationGroup, ctx: DrawContext): TemplateResult | typeof nothing {
  if (group.status !== "stopped") return nothing;
  if (!group.error) return html`<div class="reason">You stopped it</div>`;
  return reason("Stopped", group.error, group.error, `error:${group.id}`, ctx);
}

/** One change: its outcome, what it made, why it failed, its earlier tries, its run, its checks. */
function changeRow(row: NarrationRow, ctx: DrawContext): TemplateResult {
  const entry = row.change;
  const outputs = outputsOf(entry, ctx);
  const lost = entry.startedRuns?.find((r) => r.untracked);
  // The harness's own description of the run, quoted so it isn't read as the workflow's name.
  const labels = (entry.startedRuns ?? []).flatMap((r) => (r.label ? [r.label] : []));
  return html`<div class="row">
    <div class="title">${ICON[entry.status]} ${titleOf(entry)}</div>
    ${labels.map((label) => html`<div class="detail">"${label}"</div>`)}
    ${
      outputs.length > 0
        ? html`<div class="chips">${outputs.map((ref) => chip(ref, ctx))}</div>`
        : entry.status === "done" && entry.detail
          ? html`<div class="detail">${entry.detail}</div>`
          : nothing
    }
    ${
      entry.status === "failed"
        ? reason("", entry.detail, entry.failureMessage, `error:${entry.id}`, ctx)
        : nothing
    }
    ${
      entry.status === "untracked" && lost
        ? html`<div class="detail">No longer followed (last seen ${lost.state})</div>`
        : nothing
    }
    ${row.attempts.map(
      (attempt) =>
        html`<div class="attempt">
          ✗ An earlier try failed${attempt.detail ? `: ${shorten(attempt.detail, 160)}` : ""}
        </div>`,
    )}
    ${(entry.startedRuns ?? []).map((run) => workflowRun(run, entry.id, ctx))}
    ${row.children.length > 0 ? checksFold(`checks:${entry.id}`, row.children, ctx) : nothing}
  </div>`;
}

const ICON: Record<NarrationEntry["status"], string> = {
  running: "⏳",
  done: "✅",
  failed: "❌",
  untracked: "⚠️",
};

/** How a change is told, by how it went. */
function titleOf(entry: NarrationEntry): string {
  if (entry.status === "done") return entry.doneTitle ?? entry.title;
  if (entry.status === "failed") return entry.failedTitle ?? entry.title;
  return entry.title;
}

/**
 * A reason in one line, cut short for the row; when the whole message says
 * more, "full error" opens it.
 */
function reason(
  lead: string,
  short: string | undefined,
  whole: string | undefined,
  key: string,
  ctx: DrawContext,
): TemplateResult | typeof nothing {
  if (!short && !whole) return lead ? html`<div class="reason">${lead}</div>` : nothing;
  const line = shorten(short ?? whole ?? "", 160);
  const text = lead ? `${lead}: ${line}` : line;
  if (!whole || whole.trim() === line) return html`<div class="reason">${text}</div>`;
  return html`<div class="reason">${text}</div>
    ${fold(key, false, html`full error`, html`<pre class="error">${whole}</pre>`, ctx)}`;
}

/** A workflow run under its row: how far it has got, and its steps. */
function workflowRun(
  run: GalaxyRun,
  entryId: string,
  ctx: DrawContext,
): TemplateResult | typeof nothing {
  if (run.kind !== "invocation" || (!run.steps && !run.progress)) return nothing;
  const steps = run.steps ?? [];
  const jobs = steps.flatMap((s) => s.jobs ?? []);
  // Counts only once Galaxy has reported jobs: "0 of 0 jobs done" says nothing.
  const progress = run.progress?.totalJobs
    ? `${run.progress.completedJobs} of ${run.progress.totalJobs} jobs done${
        run.progress.failedJobs ? ` · ${run.progress.failedJobs} failed` : ""
      }`
    : jobs.length > 0
      ? `${jobs.filter((j) => j.state === "ok").length} of ${jobs.length} jobs done`
      : "";
  const total = run.progress?.totalJobs ?? jobs.length;
  const done = run.progress?.totalJobs
    ? run.progress.completedJobs
    : jobs.filter((j) => j.state === "ok").length;
  const failed = run.progress?.failedJobs ?? jobs.filter((j) => j.state === "error").length;
  return html`
    ${total > 0 ? progressBar(done, failed, total) : nothing}
    ${progress ? html`<div class="detail">${progress}</div>` : nothing}
    ${
      steps.length > 0
        ? fold(
            `steps:${entryId}:${run.id}`,
            false,
            html`${steps.length} steps`,
            html`${steps.map((step) => html`<div class="item">${stepLine(step)}</div>`)}`,
            ctx,
          )
        : nothing
    }
  `;
}

/** "Step 2: fastp — 1 ok, 1 running"; a step whose jobs Galaxy didn't list has no counts. */
function stepLine(step: InvocationStep): string {
  const label = step.label ? `: ${step.label}` : "";
  return `Step ${step.index + 1}${label}${step.jobs ? ` — ${jobCounts(step.jobs)}` : ""}`;
}

/** "2 ok, 1 running". */
function jobCounts(jobs: readonly { state: string }[]): string {
  const counts = new Map<string, number>();
  for (const job of jobs) counts.set(job.state, (counts.get(job.state) ?? 0) + 1);
  return [...counts].map(([state, n]) => `${n} ${state}`).join(", ");
}

/** Reads and checks, folded into "N checks". */
function checksFold(
  key: string,
  entries: readonly NarrationEntry[],
  ctx: DrawContext,
): TemplateResult {
  return fold(
    key,
    false,
    html`${entries.length} check${entries.length === 1 ? "" : "s"}`,
    html`${entries.map(
      (e) =>
        html`<div class="item">
          ${
            e.status === "failed"
              ? `✗ ${e.title}${e.detail ? `: ${shorten(e.detail, 160)}` : ""}`
              : e.status === "running"
                ? `${e.title}…`
                : (e.doneTitle ?? e.title)
          }
        </div>`,
    )}`,
    ctx,
  );
}

/** The harness's follow-ups on this message's work, folded; open by itself while one is at work or failed. */
function followUpsFold(
  group: NarrationGroup,
  followUps: readonly NarrationGroup[],
  ctx: DrawContext,
): TemplateResult {
  const busy = followUps.some((f) => !isFinished(f) || f.status === "stopped");
  const checked = followUps.reduce(
    (n, f) => n + f.entries.filter((e) => e.kind !== "internal").length,
    0,
  );
  const label = `${followedUpLabel(followUps.length, ctx)}${checked > 0 ? ` · checked ${checked} thing${checked === 1 ? "" : "s"}` : ""}`;
  return fold(
    `followups:${group.id}`,
    busy,
    html`${label}`,
    html`${followUps.map(
      (f) =>
        html`<div class="followup">
          <div class="followup-state">
            ${followUpTitle(f) ? `${followUpTitle(f)} · ` : ""}${cardState(f, ctx)}
          </div>
          ${cardBody(f, ctx, [])}
        </div>`,
    )}`,
    ctx,
  );
}

/** "Orbit followed up (2)", or with no name, "Followed up on its own (2)". */
function followedUpLabel(count: number, ctx: DrawContext): string {
  const who = ctx.assistantName ? `${ctx.assistantName} followed up` : "Followed up on its own";
  return `${who} (${count})`;
}

/** A fold the user can open and close; it remembers their choice by key across redraws. */
function fold(
  key: string,
  byDefault: boolean,
  label: TemplateResult,
  content: TemplateResult,
  ctx: DrawContext,
  className = "fold",
): TemplateResult {
  const open = ctx.isOpen(key, byDefault);
  // The browser also fires "toggle" when the view itself opens or closes a fold;
  // only a change away from what was drawn is the user's choice.
  const onToggle = (event: Event) => {
    const now = (event.target as HTMLDetailsElement).open;
    if (now !== open) ctx.setOpen(key, now);
  };
  return html`<details class=${className} ?open=${open} @toggle=${onToggle}>
    <summary>${label}</summary>
    ${content}
  </details>`;
}

/** Styles for the card, through `--wh-*` custom properties with neutral defaults. */
export const cardStyles = css`
  .card header {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-weight: 600;
  }
  .card header .message {
    margin-right: 6px;
    padding: 0 6px;
    border: 1px solid var(--wh-border, rgba(127, 127, 127, 0.4));
    border-radius: 5px;
    background: none;
    color: inherit;
    font: inherit;
    font-size: 0.85em;
    cursor: pointer;
  }
  .card header .message:hover {
    border-color: currentColor;
  }
  .card .state {
    flex: none;
    white-space: nowrap;
  }
  .now,
  .wait,
  .note,
  .reason {
    margin: 4px 0 0 12px;
  }
  .now {
    display: flex;
    align-items: center;
    gap: 7px;
    color: var(--wh-working, inherit);
    font-weight: 600;
  }
  .now .age {
    color: var(--wh-muted, GrayText);
    font-weight: normal;
    font-variant-numeric: tabular-nums;
  }
  .wait {
    padding: 5px 9px;
    border-radius: 6px;
    background: var(--wh-accent-bg, rgba(230, 180, 0, 0.18));
    font-weight: 600;
  }
  .live-run {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 8px 0 2px;
  }
  .live-run .progress {
    flex: 1;
    margin: 0;
  }
  .live-run .count {
    color: var(--wh-muted, GrayText);
    font-size: 0.9em;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .chips.made {
    margin: 8px 0 2px;
  }
  .note,
  .detail,
  .item,
  .attempt,
  .followup-state {
    color: var(--wh-muted, GrayText);
  }
  .row {
    margin: 6px 0 0 12px;
  }
  .row .title {
    font-weight: 600;
  }
  .detail,
  .attempt,
  .row .reason,
  .row .fold {
    margin: 2px 0 0 18px;
    font-size: 0.92em;
  }
  .item {
    margin: 1px 0 0 14px;
    font-size: 0.92em;
  }
  /* Every fold says it opens: its own chevron, the pointer, and a hover underline. */
  details > summary {
    list-style: none;
    cursor: pointer;
    color: var(--wh-muted, GrayText);
  }
  details > summary::-webkit-details-marker {
    display: none;
  }
  details > summary::before {
    content: "▸";
    display: inline-block;
    width: 1.1em;
    color: var(--wh-text, inherit);
  }
  details[open] > summary::before {
    content: "▾";
  }
  details > summary:hover {
    text-decoration: underline;
  }
  details.summary {
    margin: 4px 0 0 12px;
  }
  details.summary > summary {
    color: inherit;
  }
  .fold {
    margin: 4px 0 0 12px;
  }
  .followup {
    margin: 4px 0 0 12px;
    padding-left: 10px;
    border-left: 2px solid var(--wh-border, rgba(127, 127, 127, 0.4));
  }
  pre.error {
    margin: 4px 0 0 14px;
    white-space: pre-wrap;
    font-size: 0.85em;
  }
`;
