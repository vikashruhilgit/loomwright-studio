// D147: the AI for each step section's words, pure. Loomwright owns every seat, provider, default and rule; this file only says
// them in the owner's words: which stage a seat belongs to, what the step does, what a provider is called, and why a
// seat runs where it does (Loomwright's own SOURCE / REASON, never a reason Studio made up). A seat or reason this
// file doesn't know is still shown, under "Other steps" or in Loomwright's own word, never dropped.
import type { DetectResponse, RoutingSeat, RoutingStatus } from "../../api/contract";
import { countText } from "../../components/format";
import { WORDS } from "../../platform/words";

export interface StageDef {
  readonly id: string;
  readonly title: string;
  /** One line beside the stage title: when these steps run. */
  readonly when: string;
  readonly seats: readonly string[];
}

/** The five stages (owner-approved, 2026-12-18), in the order a run meets them. */
export const STAGES: readonly StageDef[] = Object.freeze([
  { id: "plan", title: "Plan", when: "Before any code is written", seats: ["product_owner", "orchestrator", "plan_reviewer"] },
  { id: "build", title: "Build", when: "While each task is worked on", seats: ["worker"] },
  { id: "self-heal", title: "Self-heal", when: "After the tasks are joined, before the PR", seats: ["rubric_grader", "heal_voter", "refute", "heal_fix"] },
  { id: "pr", title: "PR review and fix", when: "Once the PR is open", seats: ["drain_reviewer", "fallback_reviewer", "evaluate_reviewer", "drain_fix"] },
  { id: "one-off", title: "One-off commands", when: "Only when you start the command", seats: ["code_reviewer", "red_team", "postmortem_classifier", "dreaming_analysis", "capability_check"] },
]);

/** What each step does, in a few words. The seat id stays in the row's tooltip. */
export const SEAT_WORDS: Readonly<Record<string, string>> = Object.freeze({
  product_owner: "Writes the stories and what counts as done",
  orchestrator: "Splits the work into tasks",
  plan_reviewer: "Reviews the plan before work starts",
  worker: "Edits the code for each task",
  rubric_grader: "Grades the result against the plan's checklist",
  heal_voter: "Gives a second review of the joined change",
  refute: "Checks that each finding is real",
  heal_fix: "Fixes what self-heal found",
  drain_reviewer: "Reviews the PR",
  fallback_reviewer: "Reviews the PR when the usual review can't run",
  evaluate_reviewer: "Reviews each round of a looping run",
  drain_fix: "Fixes the PR's review findings",
  code_reviewer: "Code review",
  red_team: "Security review",
  postmortem_classifier: "Sorts a merged PR's review rounds by cause",
  dreaming_analysis: "Finds lessons in past sessions",
  capability_check: "Looks for new features worth adopting",
});

/** Loomwright's provider names, as people say them, and the id `/detect` knows each by. */
export const PROVIDERS: Readonly<Record<string, { readonly name: string; readonly detect: string }>> = Object.freeze({
  claude: { name: "Claude", detect: "claude" },
  grok: { name: "Grok", detect: "grok" },
  codex: { name: "Codex", detect: "codex" },
  gemini: { name: "Gemini", detect: "gemini" },
  cursor: { name: "Cursor", detect: "cursor-agent" },
  copilot: { name: "Copilot", detect: "copilot" },
});

export const providerName = (p: string): string => (Object.hasOwn(PROVIDERS, p) ? (PROVIDERS[p] as { name: string }).name : p);

/** The provider a configured cell asks for first (`grok:grok-4` → grok; a list → its first entry), or null. */
export function askedProvider(cell: RoutingSeat["configured"]): string | null {
  const first = typeof cell === "string" ? cell : (cell?.[0] ?? null);
  if (first === null) return null;
  const p = first.split(":")[0] ?? "";
  return p === "" ? null : p;
}

/** The provider and model a row shows: "Claude", "Grok · grok-4", or "Stopped". */
export function runsOn(seat: RoutingSeat): string {
  if (seat.provider === null) return "Stopped";
  return seat.model === null ? providerName(seat.provider) : `${providerName(seat.provider)} · ${seat.model}`;
}

export type WhyTone = "default" | "set" | "fallback" | "stopped";

/** Why the seat runs where it does, in words, from Loomwright's SOURCE and REASON. */
export function whyOf(seat: RoutingSeat): { readonly text: string; readonly tone: WhyTone } {
  const asked = askedProvider(seat.configured);
  const name = asked === null ? "the chosen AI" : providerName(asked);
  switch (seat.reason) {
    case null:
      break;
    case "provider_not_granted":
      return { text: `Uses Claude: ${name} isn't allowed for this repo`, tone: "fallback" };
    case "write_not_granted":
      return { text: `Uses Claude: ${name} isn't allowed to edit code here`, tone: "fallback" };
    case "provider_unavailable":
      return { text: `Uses Claude: ${name} isn't installed where runs start`, tone: "fallback" };
    case "provider_unavailable_strict":
      return { text: `Stops: ${name} isn't installed where runs start, and Strict is on`, tone: "stopped" };
    case "config_unparseable":
      return { text: "Uses Claude: this project's routing settings can't be read", tone: "fallback" };
    case "invalid_provider":
      return { text: "Uses Claude: the chosen AI or model isn't one Loomwright knows", tone: "fallback" };
    case "unknown_seat":
      return { text: "Uses Claude: Loomwright doesn't know this step", tone: "fallback" };
    case "routing_default_not_claude":
      return { text: "Uses Claude: only Claude can be the default for every step", tone: "fallback" };
    default:
      return seat.provider === null ? { text: `Stops: ${seat.reason.replace(/_/g, " ")}`, tone: "stopped" } : { text: `Uses ${providerName(seat.provider)}: ${seat.reason.replace(/_/g, " ")}`, tone: "fallback" };
  }
  if (seat.provider === null) return { text: "Stops: Strict is on", tone: "stopped" };
  switch (seat.source) {
    case "config":
      return { text: "Set for this project", tone: "set" };
    case "flag":
    case "route_flag":
      return { text: "Set for this run", tone: "set" };
    case "voter_provider_alias":
      return { text: "Set by the self-heal second-review setting", tone: "set" };
    default:
      return { text: "Loomwright's default", tone: "default" };
  }
}

export interface StageGroup {
  readonly stage: StageDef;
  readonly seats: readonly RoutingSeat[];
}

/** The stages with the seats Loomwright reported, in stage order, plus "Other steps" for any seat no stage names. */
export function stagesOf(status: RoutingStatus): readonly StageGroup[] {
  const byId = new Map(status.seats.map((s) => [s.id, s]));
  const named = new Set(STAGES.flatMap((s) => s.seats));
  const out: StageGroup[] = STAGES.map((stage) => ({ stage, seats: stage.seats.map((id) => byId.get(id)).filter((s): s is RoutingSeat => s !== undefined) })).filter((g) => g.seats.length > 0);
  const others = status.seats.filter((s) => !named.has(s.id));
  if (others.length > 0) out.push({ stage: { id: "other", title: "Other steps", when: "Steps this Studio doesn't group yet", seats: others.map((s) => s.id) }, seats: others });
  return out;
}

const onWord = (s: RoutingSeat): string => (s.provider === null ? "Stopped" : providerName(s.provider));

/** A stage's one-line summary: "All 4 on Claude", "On Claude" (one step), or "3 on Claude · 1 on Grok". */
export function stageSummary(seats: readonly RoutingSeat[]): string {
  const counts = new Map<string, number>();
  for (const s of seats) counts.set(onWord(s), (counts.get(onWord(s)) ?? 0) + 1);
  if (counts.size === 1) {
    const only = onWord(seats[0] as RoutingSeat);
    if (only === "Stopped") return seats.length === 1 ? "Stops" : "Every step stops";
    return seats.length === 1 ? `On ${only}` : `All ${seats.length} on ${only}`;
  }
  return [...counts.entries()].map(([p, n]) => (p === "Stopped" ? `${n} stopped` : `${n} on ${p}`)).join(" · ");
}

/** Steps of a stage that run on Claude although the project asked for another AI: said on the closed line too. */
export const notAsChosen = (seats: readonly RoutingSeat[]): number => seats.filter((s) => whyOf(s).tone === "fallback").length;

/** The whole routing in one line, at the top of its section. */
export function routingSummary(status: RoutingStatus): string {
  const total = status.seats.length;
  const off = status.seats.filter((s) => s.provider !== "claude");
  if (off.length === 0) return `All ${total} steps on Claude`;
  // Each outcome off Claude is counted on its own, as stageSummary does: "1 on Grok · 1 stopped".
  const counts = new Map<string, number>();
  for (const s of off) counts.set(onWord(s), (counts.get(onWord(s)) ?? 0) + 1);
  const parts = [...counts.entries()].map(([p, n]) => (p === "Stopped" ? `${n} stopped` : `${n} on ${p}`));
  return [`${total - off.length} of ${total} steps on Claude`, ...parts].join(" · ");
}

/** One provider as the tab lists it: on this Mac (from `/detect`) and allowed for this repo (Loomwright's grants). */
export interface ProviderLine {
  readonly id: string;
  readonly name: string;
  /** null: this Mac wasn't read (yet), or `/detect` doesn't know the provider. */
  readonly installed: boolean | null;
  readonly version: string | null;
  readonly login: "logged_in" | "not_logged_in" | "unknown" | null;
  /** `always`: Claude never needs a grant. `read`: granted for this repo. `none`: not granted. */
  readonly allowed: "always" | "read" | "none";
  /** Write steps this provider may edit code in. */
  readonly writes: readonly string[];
  /** The project's own routing asks for it (Loomwright's `requested`). */
  readonly requested: boolean;
}

/** Every provider Loomwright routes to, with what this Mac has. `detect` undefined: not read yet. */
export function providerLines(status: RoutingStatus, detect: DetectResponse | undefined): readonly ProviderLine[] {
  const known = Object.keys(PROVIDERS);
  const ids = [...new Set([...known, ...status.grants, ...status.requested, ...Object.values(status.write_grants).flat()])];
  return ids.map((id) => {
    const detectId = Object.hasOwn(PROVIDERS, id) ? (PROVIDERS[id] as { detect: string }).detect : id;
    const found = detect?.ai.find((a) => a.id === detectId);
    const writes = Object.entries(status.write_grants)
      .filter(([, list]) => list.includes(id))
      .map(([seat]) => seat);
    return {
      id,
      name: providerName(id),
      installed: found === undefined ? null : found.found,
      version: found?.found === true ? found.version : null,
      login: found?.found === true ? found.login : null,
      allowed: id === "claude" ? "always" : status.grants.includes(id) ? "read" : "none",
      writes,
      requested: status.requested.includes(id),
    };
  });
}

/** When the chosen AI can't run, in words (Loomwright's `routing.on_unavailable`; unset is its default, use Claude). */
export function onUnavailableWords(v: string | null): { readonly text: string; readonly set: boolean } {
  if (v === "strict") return { text: "Stop the step and tell me", set: true };
  if (v === "fallback_to_default") return { text: "Use Claude instead", set: true };
  if (v === null) return { text: "Use Claude instead", set: false };
  return { text: `Loomwright's setting: ${v.replace(/_/g, " ")}`, set: true };
}

// ---- D147 step 3: changing the routing (pure) -------------------------------------------------------------------

/**
 * What a step is set to in the owner's draft: a cell `<provider>[:<model>]`, or null for "Claude, Loomwright's
 * default" (nothing set for the step). An ordered list Loomwright holds reads as its first entry; it changes only when
 * the owner picks something for that step.
 */
export type Cell = string | null;

export interface RoutingDraft {
  readonly seats: Readonly<Record<string, Cell>>;
  readonly onUnavailable: "fallback_to_default" | "strict";
}

const firstCell = (c: RoutingSeat["configured"]): Cell => (typeof c === "string" ? c : (c?.[0] ?? null));

/** The draft that says what Loomwright has now. */
export function draftOf(status: RoutingStatus): RoutingDraft {
  return {
    seats: Object.fromEntries(status.seats.map((s) => [s.id, firstCell(s.configured)])),
    onUnavailable: status.on_unavailable === "strict" ? "strict" : "fallback_to_default",
  };
}

/** The Save body: only what the owner changed from `base`. Empty (`{}`) when nothing changed. */
export function saveBodyOf(base: RoutingDraft, draft: RoutingDraft): { seats?: Record<string, Cell>; on_unavailable?: RoutingDraft["onUnavailable"] } {
  const seats: Record<string, Cell> = {};
  for (const [id, cell] of Object.entries(draft.seats)) if (base.seats[id] !== cell) seats[id] = cell;
  return {
    ...(Object.keys(seats).length === 0 ? {} : { seats }),
    ...(draft.onUnavailable === base.onUnavailable ? {} : { on_unavailable: draft.onUnavailable }),
  };
}

/** How many things a Save would change. */
export const changeCount = (base: RoutingDraft, draft: RoutingDraft): number => {
  const b = saveBodyOf(base, draft);
  return Object.keys(b.seats ?? {}).length + (b.on_unavailable === undefined ? 0 : 1);
};

/** A provider of a cell (`grok:m` → grok; null → claude). */
export const providerOfCell = (cell: Cell): string => (cell === null ? "claude" : (cell.split(":")[0] ?? cell));

/** One choice in a step's menu. */
export interface Choice {
  /** The cell it sets, as a string for a `<select>` value: "" is Claude's default. */
  readonly value: string;
  readonly label: string;
}

const MODEL_VALUE = /^[A-Za-z0-9._/@+:-]{1,128}$/;

/** Measured once, 2026-12-18 (loomwright#1242): a one-word Grok reply used 14,523 tokens. */
export const GROK_OVERHEAD_TOKENS = 14_523;

/**
 * The choices for a step, from what is real: Claude (Loomwright's default) and Claude's models as this Mac's
 * `supportedModels()` lists them, then each routed provider this Mac has installed. The current cell is always kept,
 * so a step set to something this Mac lacks still shows it. Nothing is typed.
 */
export function choicesFor(current: Cell, detect: DetectResponse | undefined): readonly Choice[] {
  const out: Choice[] = [{ value: "", label: "Claude (default)" }];
  const seen = new Set<string>([""]);
  const claudeModels = new Map<string, string>();
  for (const list of Object.values(detect?.models ?? {})) for (const m of list.rows) if (m.value !== "default" && MODEL_VALUE.test(m.value) && !claudeModels.has(m.value)) claudeModels.set(m.value, m.display_name);
  for (const [value, name] of claudeModels) {
    out.push({ value: `claude:${value}`, label: `Claude · ${name}` });
    seen.add(`claude:${value}`);
  }
  for (const [id, p] of Object.entries(PROVIDERS)) {
    if (id === "claude") continue;
    if (detect?.ai.find((a) => a.id === p.detect)?.found !== true) continue;
    out.push({ value: id, label: p.name });
    seen.add(id);
  }
  if (current !== null && !seen.has(current)) {
    const [p, m] = [providerOfCell(current), current.includes(":") ? current.slice(current.indexOf(":") + 1) : null];
    // Only a provider this Mac lacks is marked; an installed one's model that /detect doesn't list is still real.
    const absent = p !== "claude" && detect !== undefined && detect.ai.find((a) => a.id === (PROVIDERS[p]?.detect ?? p))?.found !== true;
    out.push({ value: current, label: `${providerName(p)}${m === null ? "" : ` · ${m}`}${absent ? ` (not on this ${WORDS.computer})` : ""}` });
  }
  return out;
}

/** A stage's draft value when every step in it agrees, else null ("Mixed"). */
export function stageCell(seats: readonly RoutingSeat[], draft: RoutingDraft): { readonly same: boolean; readonly cell: Cell } {
  const cells = [...new Set(seats.map((s) => draft.seats[s.id] ?? null))];
  return cells.length === 1 ? { same: true, cell: cells[0] ?? null } : { same: false, cell: null };
}

/** What a step will need before its new AI runs it, from the draft and Loomwright's grants; null when nothing. */
export function needsOf(seat: RoutingSeat, cell: Cell, status: RoutingStatus): { readonly kind: "allow" | "allow_write"; readonly provider: string } | null {
  const p = providerOfCell(cell);
  if (p === "claude") return null;
  if (seat.kind === "write") return (status.write_grants[seat.id] ?? []).includes(p) ? null : { kind: "allow_write", provider: p };
  return status.grants.includes(p) ? null : { kind: "allow", provider: p };
}

/**
 * Before a Save that routes a step to another AI: what Loomwright's check sends, honestly. The check runs once per
 * Save and sends its test prompt to every installed AI tool, not only the one chosen, so Grok's cost is named
 * whenever this Mac has Grok installed (or `/detect` wasn't read).
 */
export function saveCheckNote(base: RoutingDraft, draft: RoutingDraft, detect: DetectResponse | undefined): string | null {
  const changed = Object.entries(saveBodyOf(base, draft).seats ?? {}).filter(([, c]) => providerOfCell(c) !== "claude");
  if (changed.length === 0) return null;
  const grok = detect === undefined || detect.ai.find((a) => a.id === "grok")?.found === true;
  return [
    "Saving checks each installed AI tool once, with one short test prompt that holds no repo content, so it uses a little of each one's usage.",
    grok ? `On Grok each prompt, the test included, costs about ${countText(GROK_OVERHEAD_TOKENS)} tokens before it reads anything (measured 2026-12-18).` : null,
  ]
    .filter((l): l is string => l !== null)
    .join(" ");
}
