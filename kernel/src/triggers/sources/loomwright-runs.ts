// The `loomwright.runs` source (D324): a Loomwright run in one saved project finished, stopped, or asks something. It only
// reads: the project's run files as every other reader of the kernel does (`readActiveRunState`), and the questions that
// wait as cards. It answers no question and changes no run, and it keeps its own memory, so the project's Manager is woken
// exactly as without it.
//
// No circle: a run that this playbook started, or that another playbook which itself starts on run ends did, never counts.
// A run started from a playbook's session through the project's own start (`kernel_loomwright_action`) is that playbook's
// too. Other ways round are ended by `mostStarts`.
import { basename, join } from "node:path";
import { laneTwinOf } from "../../automate/lane-twin.js";
import { readActiveRunState } from "../../automate/retired-runs.js";
import { latestRunSessionOf, runLaunchOf, runSessionAt } from "../../automate/run-sessions.js";
import { isRunId } from "../../automate/run-state.js";
import type { RunFile } from "../../automate/run-state.js";
import { runCreatedAt } from "../../automate/run-states-seen.js";
import { runStateKey } from "../../automate/stale-run-wake.js";
import type { LoomwrightRunsPollSpec, SourceItem } from "../../integrations/types.js";
import { projectOfLaneRun, projectOfRun } from "../../loomwright/removed-project.js";
import { resolvedPath } from "../../protected-paths.js";
import { ownerQuestionsOf } from "../../sessions/owner-question.js";
import type { Store } from "../../store/store.js";
import { cutText } from "../../web/page-text.js";
import { TriggerError } from "../fire-shared.js";
import { everyWords } from "../watch-source.js";
import type { Looked, WatchProblem, WatchSource } from "../watch-source.js";

export const RUN_ENDS = ["finished", "stopped", "asks"] as const;
export type RunEnd = (typeof RUN_ENDS)[number];
const LEAST_RUN_SECONDS = 60;
const MOST_STARTS = 50;
const MAX_QUESTION = 8_000;

interface Project {
  readonly id: number;
  readonly path: string;
  readonly repo: string | null;
}
interface State {
  /** Each run's state at the last look. */
  readonly runs: Readonly<Record<string, string>>;
  /** The questions that waited at the last look, by card. */
  readonly asked: readonly number[];
  /** When it began: a run made later is new to it, an older one it hasn't seen is not. */
  readonly since: string;
}
interface Asked {
  readonly card: number;
  readonly run: string | null;
  readonly session: number | null;
  readonly text: string;
}

const bad = (why: string): TriggerError => new TriggerError("invalid_spec", why);
const projects = (store: Store): Project[] => store.prepare<[], Project>("SELECT id, path, repo FROM saved_workspaces ORDER BY id").all();
const nameOf = (p: { readonly path: string }): string => basename(p.path);

function filters(given: Readonly<Record<string, unknown>>): LoomwrightRunsPollSpec["filters"] {
  const { project, ends } = given;
  if (typeof project !== "string" || project.trim() === "" || project.length > 1_024 || /[\u0000-\u001f\u007f-\u009f]/.test(project)) throw bad("a loomwright.runs poll needs filters.project, a saved project (its owner/name, its folder's name or its full path)");
  if (!Array.isArray(ends) || ends.length === 0 || ends.some((e) => !(RUN_ENDS as readonly unknown[]).includes(e)) || new Set(ends).size !== ends.length) {
    throw bad(`a loomwright.runs poll needs filters.ends, one or more of ${RUN_ENDS.join(", ")}, each at most once`);
  }
  return { project: project.trim(), ends: RUN_ENDS.filter((e) => (ends as unknown[]).includes(e)) };
}

/** The saved project the owner's words name: one alone, or a refusal that lists what there is. */
function check(store: Store, spec: LoomwrightRunsPollSpec): LoomwrightRunsPollSpec["filters"] {
  const all = projects(store);
  const want = spec.filters.project;
  const byPath = want.startsWith("/") ? all.filter((p) => resolvedPath(p.path) === resolvedPath(want)) : [];
  const named = byPath.length > 0 ? byPath : all.filter((p) => [p.repo, nameOf(p), p.repo?.split("/")[1]].some((n) => n?.toLowerCase() === want.toLowerCase()));
  if (named.length !== 1) {
    const list = all.length === 0 ? "No project is saved yet." : `The saved projects are ${(named.length > 1 ? named : all).slice(0, 20).map((p) => `${nameOf(p)} (${p.path})`).join(", ")}.`;
    throw bad(`filters.project: ${named.length > 1 ? "more than one saved project has that name; give the full path" : "no saved project has that name"}. ${list}`);
  }
  return { ...spec.filters, project: (named[0] as Project).path };
}

const projectAt = (store: Store, path: string): Project | undefined => projects(store).find((p) => p.path === path);

/** The questions of the project's runs that wait for an answer now. A coordinator's copy of a lane's question is that question, not another. */
function questions(store: Store, project: Project, running: string | null): Asked[] {
  const rows = store
    .prepare<[], { id: number; requesting_session: number | null; payload_json: string }>(
      "SELECT id, requesting_session, payload_json FROM approvals WHERE status = 'pending' AND json_valid(payload_json) AND json_extract(payload_json, '$.kind') = 'owner_question' ORDER BY id",
    )
    .all();
  const out: Asked[] = [];
  for (const row of rows) {
    const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
    const lane = typeof payload.lane_run === "number" ? payload.lane_run : undefined;
    const launch = row.requesting_session === null ? undefined : runLaunchOf(store, row.requesting_session);
    const of = lane !== undefined ? projectOfLaneRun(store, lane) : launch === undefined ? undefined : projectOfRun(store, launch);
    if (of?.id !== project.id || (lane === undefined && laneTwinOf(store, row.id) !== undefined)) continue;
    const named = lane !== undefined ? payload.parent_run_id : (launch?.run.run_id ?? running);
    const text = (ownerQuestionsOf(payload) ?? []).map((q) => `${q.header}: ${q.question}\nAnswers: ${q.options.map((o) => o.label).join(" | ")}`).join("\n\n");
    out.push({ card: row.id, run: typeof named === "string" && isRunId(named) ? named : null, session: row.requesting_session, text: cutText(text, MAX_QUESTION) });
  }
  return out;
}

const endOf = (key: string): RunEnd | undefined => (key === "done" ? "finished" : key.startsWith("paused:") ? "stopped" : undefined);

/**
 * The playbooks whose sessions worked on run `runId`: the one it began with, and its newest. Both, since a run that
 * stopped may be resumed by the owner or by Studio itself, and it stays the run a playbook started.
 */
function startersOf(store: Store, project: Project, runId: string, created: number | undefined, asker?: number): number[] {
  const sessions = [latestRunSessionOf(store, project.path, runId), asker];
  if (created !== undefined) {
    // A run's first session names no run. It was going when the run began, or it isn't the one.
    const first = runSessionAt(store, project.path, runId, new Date(created).toISOString());
    const ended = first === undefined ? undefined : store.prepare<[number], string | null>("SELECT ended_at FROM sessions WHERE id = ?").pluck().get(first);
    if (ended == null || Date.parse(ended) >= created) sessions.push(first);
  }
  return sessions
    .flatMap((s) => {
      const run = s === undefined ? undefined : runLaunchOf(store, s)?.run;
      return [run?.playbook, run?.asked_by_playbook];
    })
    .filter((p) => typeof p === "number");
}

/** Whether a run by playbook `starter` would make a circle for `playbook`. */
function circles(store: Store, starter: number, playbook: number): boolean {
  if (starter === playbook) return true;
  const spec = store.prepare<[number], string>("SELECT t.spec_json FROM playbooks p JOIN triggers t ON t.playbook = p.slug AND t.owning_agent = p.owning_agent WHERE p.id = ? AND t.kind = 'poll'").pluck().get(starter);
  if (spec === undefined) return false;
  try {
    return (JSON.parse(spec) as { source?: unknown }).source === "loomwright.runs";
  } catch {
    return true;
  }
}

const SAYS: Readonly<Record<RunEnd, string>> = { finished: "A Loomwright run finished", stopped: "A Loomwright run stopped", asks: "A Loomwright run asks something" };
const CIRCLES = "A run ended that a playbook like this one started. That never counts, so nothing goes round in circles.";
const NO_BEGINNING = "A run ended or asked whose file doesn't say when it began, so Studio can't tell who started it. It didn't count.";

function runItem(project: Project, end: RunEnd, run: { readonly id: string; readonly revision: string; readonly text?: string | undefined }, now: Date): SourceItem {
  return {
    ref: `run:${project.id}/${run.id}`,
    revision: run.revision,
    title: `${SAYS[end]} in ${nameOf(project)}`,
    url: "",
    updated_at: now.toISOString(),
    status: end,
    ...(run.text === undefined || run.text === "" ? {} : { text: run.text }),
  };
}

interface Reading {
  readonly project: Project;
  readonly runs: readonly RunFile[];
  readonly asked: readonly Asked[];
}
function read(store: Store, spec: LoomwrightRunsPollSpec): Reading | WatchProblem {
  const project = projectAt(store, spec.filters.project);
  if (project === undefined) return { code: "project-gone", says: "Its project isn't among the saved projects any more.", lasts: true };
  const state = readActiveRunState(store, project.path);
  if (!state.ok) return { code: "runs-unread", says: "The project's runs couldn't be read.", lasts: false };
  // A lane is a part of its run, not a run that ends.
  const runs = state.runs.filter((r) => r.lane_of === undefined);
  const going = runs.filter((r) => r.status === "running");
  return { project, runs, asked: questions(store, project, going.length === 1 ? (going[0] as RunFile).run_id : null) };
}

const createdAt = (project: Project, runId: string): number | undefined => runCreatedAt(join(project.path, ".supervisor", "automate", `${runId}.md`));

/** What the run said last, as data: its title, and why it stopped. */
const about = (run: RunFile): string => [run.title === "" ? undefined : `Run: ${run.title}`, run.current?.item == null ? undefined : `Item: ${run.current.item}`, run.pause_reason === null ? undefined : `Reason: ${run.pause_reason}`].filter((l) => l !== undefined).join("\n");

function compare(store: Store, spec: LoomwrightRunsPollSpec, { project, runs, asked }: Reading, state: State | undefined, playbook: number, now: Date, room: number): Looked {
  const wants = new Set<string>(spec.filters.ends);
  const keys: Record<string, string> = Object.fromEntries(runs.map((r) => [r.run_id, runStateKey(r)]));
  const next: State = { runs: keys, asked: asked.map((a) => a.card), since: state?.since ?? now.toISOString() };
  if (state === undefined) return { state: next, items: [], found: "It looked for the first time and noted the project's runs. What ends from now on counts." };
  const items: SourceItem[] = [];
  let left = 0;
  let unknown = 0;
  let waiting = 0;
  /** `false`: it is new, and there is no room for it now. */
  const add = (item: SourceItem, starters: readonly number[]): boolean => {
    if (starters.some((s) => circles(store, s, playbook))) left += 1;
    else if (items.length < room) items.push(item);
    else {
      waiting += 1;
      return false;
    }
    return true;
  };
  // The oldest first (a run's id begins with its time), so none is passed over for good.
  for (const run of [...runs].sort((a, b) => (a.run_id < b.run_id ? -1 : 1))) {
    const key = next.runs[run.run_id] as string;
    const end = endOf(key);
    if (end === undefined || !wants.has(end) || state.runs[run.run_id] === key) continue;
    const created = createdAt(project, run.run_id);
    // An old run whose file only turned up now didn't end now.
    if (state.runs[run.run_id] === undefined && (created === undefined || created < Date.parse(state.since))) continue;
    // Without its beginning nobody can say who started it, and it may be this playbook.
    if (created === undefined) {
      unknown += 1;
      continue;
    }
    if (add(runItem(project, end, { id: run.run_id, revision: `${end} ${now.toISOString()}`, text: about(run) }, now), startersOf(store, project, run.run_id, created))) continue;
    // Remembered as it was, so it is still new at a later look.
    const was = state.runs[run.run_id];
    if (was === undefined) delete keys[run.run_id];
    else keys[run.run_id] = was;
  }
  const later = new Set<number>();
  if (wants.has("asks")) {
    for (const q of asked) {
      if (state.asked.includes(q.card)) continue;
      if (q.run !== null && createdAt(project, q.run) === undefined) {
        unknown += 1;
        continue;
      }
      const taken = add(runItem(project, "asks", { id: q.run ?? `question-${q.card}`, revision: `asks ${q.card}`, text: q.text }, now), q.run === null ? startersOf(store, project, "", undefined, q.session ?? undefined) : startersOf(store, project, q.run, createdAt(project, q.run), q.session ?? undefined));
      if (!taken) later.add(q.card);
    }
  }
  const found = items.length > 0 ? `${items.map((i) => SAYS[i.status as RunEnd]).filter((s, i, all) => all.indexOf(s) === i).join(". ")}, so it started the playbook.` : left + unknown > 0 ? [left > 0 ? CIRCLES : "", unknown > 0 ? NO_BEGINNING : ""].filter((s) => s !== "").join(" ") : "No run ended since the look before.";
  return { state: { ...next, asked: next.asked.filter((card) => !later.has(card)) } satisfies State, items, found, ...(waiting === 0 ? {} : { waiting }) };
}

export const loomwrightRuns: WatchSource<LoomwrightRunsPollSpec> = {
  source: "loomwright.runs" as const,
  filterKeys: ["project", "ends"],
  leastSeconds: LEAST_RUN_SECONDS,
  mostStarts: MOST_STARTS,
  knows: (state) => {
    const s = state as Partial<State> | null;
    return typeof s === "object" && s !== null && typeof s.runs === "object" && s.runs !== null && Array.isArray(s.asked) && typeof s.since === "string";
  },
  filters,
  check,
  look: async (store, spec) => {
    const reading = read(store, spec);
    return (at) => ("code" in reading ? { items: [], found: reading.says, problem: reading } : compare(at.store, spec, reading, at.state as State | undefined, at.playbook, at.now, at.room));
  },
  preview: async (store, spec, _deps, now) => {
    const reading = read(store, spec);
    if ("code" in reading) return { problem: reading };
    const { project, runs, asked } = reading;
    const wants = new Set<string>(spec.filters.ends);
    // The newest one that ended, as an example: run ids begin with their time.
    const ended = runs.filter((r) => wants.has(endOf(runStateKey(r)) ?? "")).sort((a, b) => (a.run_id < b.run_id ? 1 : -1))[0];
    const question = wants.has("asks") ? asked[0] : undefined;
    if (question !== undefined) return { items: [runItem(project, "asks", { id: question.run ?? `question-${question.card}`, revision: `asks ${question.card}`, text: question.text }, now)] };
    if (ended === undefined) return { items: [] };
    const end = endOf(runStateKey(ended)) as RunEnd;
    return { items: [runItem(project, end, { id: ended.run_id, revision: `${end} ${now.toISOString()}`, text: about(ended) }, now)] };
  },
  words: (store, { filters: by, interval_seconds }) => {
    const saved = projectAt(store, by.project);
    const ways = by.ends.map((e) => (e === "asks" ? "asks something" : e === "finished" ? "finishes" : "stops"));
    const list = ways.length > 1 ? `${ways.slice(0, -1).join(", ")} or ${ways.at(-1) as string}` : (ways[0] as string);
    return {
      waits: `a Loomwright run in ${nameOf(saved ?? { path: by.project })} ${list}`,
      counts: "Each time counts once. A run that this playbook started, or another playbook that waits for runs, doesn't count. It never answers or changes a run.",
      looks: `It looks ${everyWords(interval_seconds)}. Looking uses no AI. It starts at most ${MOST_STARTS} times a day.`,
    };
  },
};
