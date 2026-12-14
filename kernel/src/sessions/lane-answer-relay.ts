// D90: a kernel session's own `lane-answer` call, read by the session gate.
//
// A run session (a parallel run's coordinator) can answer a lane itself: Loomwright's `lane-answer <lane_dir> <id>`
// through its admitted `automate-lanes.sh` / `automate-helpers.sh`, directly with `--answer '<label>'` (18.18.0) or with
// the answer on stdin (`echo '{"answers":…}' | bash … lane-answer …`, D84). Seen live 2026-12-13: coordinator session
// 551, resumed with the Manager's stop answer, ran `lane-answer … L10 toolu_01U38… --answer 'Re-plan now' --via
// lw-manager` on the question the owner was holding (card #164), and Studio then read the card as answered outside it.
//
// So the session gate reads every such call before it runs: on a question held for the owner (`../approvals/hold.ts`) it is
// refused `owner_hold`; otherwise the kernel records who ran it (`lane_answer_relayed`, with Studio's `answered_by`), so
// the card it closes says who chose. Everything read from the command is untrusted text: matched, never run here.

import { basename, resolve } from "node:path";
import { answeredByName, managerAutoMode } from "../approvals/provenance.js";
import { laneQuestionHold } from "../approvals/hold.js";
import { appendEvent } from "../loop/internal.js";
import { LANE_ANSWER_RELAYED_EVENT } from "../loomwright/lane-view.js";
import { isLaneName, lanesRootOf } from "../loomwright/lanes.js";
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { LANE_ANSWER_SCRIPTS, laneAnswerStdinCall, pipelineStages } from "./pipelines.js";
import { parseBashCommand } from "./shell-words.js";

/** A `lane-answer` call as the command names it. */
export interface LaneAnswerCall {
  readonly dir: string;
  readonly id: string;
  /** The chosen label(s) when the command carries them (`--answer`, or the stdin JSON's `answers`), joined with " / ". */
  readonly label: string | null;
  readonly via: string | null;
}

/** The value of option `name` in `words` (`--name v` or `--name=v`), else `undefined`. Pure. */
function optionOf(words: readonly string[], name: string): string | undefined {
  for (const [i, w] of words.entries()) {
    if (w === name) return words[i + 1];
    if (w.startsWith(`${name}=`)) return w.slice(name.length + 1);
  }
  return undefined;
}

/**
 * The `lane-answer` call `command` runs, or `undefined` for any other command: `bash <…/automate-lanes.sh or
 * automate-helpers.sh> lane-answer <lane dir> <id> …`, alone or as the second stage of the D84 stdin pipe. A
 * `--deliver-pending` call is none: it delivers an answer chosen before, and chooses nothing. Pure.
 */
export function laneAnswerCallOf(command: string): LaneAnswerCall | undefined {
  const stages = pipelineStages(command);
  let call = command;
  let stdinLabel: string | null = null;
  if (stages !== undefined) {
    const second = laneAnswerStdinCall(stages);
    if (second === undefined) return undefined;
    call = second;
    const literal = /^echo '([^']*)'$/.exec(stages[0] as string)?.[1];
    try {
      const answers = (JSON.parse(literal ?? "{}") as { answers?: Record<string, unknown> }).answers ?? {};
      const labels = Object.values(answers).filter((v): v is string => typeof v === "string");
      stdinLabel = labels.length === 0 ? null : labels.join(" / ");
    } catch {
      stdinLabel = null;
    }
  }
  const parsed = parseBashCommand(call);
  if (parsed.kind !== "words") return undefined;
  const [program, path, sub, dir, id] = parsed.words;
  if (program !== "bash" || path === undefined || !LANE_ANSWER_SCRIPTS.has(basename(path)) || sub !== "lane-answer") return undefined;
  if (dir === undefined || id === undefined || dir.startsWith("-") || id.startsWith("-")) return undefined;
  if (parsed.words.includes("--deliver-pending")) return undefined;
  return { dir, id, label: optionOf(parsed.words, "--answer") ?? stdinLabel, via: optionOf(parsed.words, "--via") ?? null };
}

/** The open linked run and lane whose directory is `dir` (`<checkout>-lanes/<run>/L<n>`), or `undefined`. */
export function laneAt(store: Store, dir: string): { readonly lane_run: number; readonly parent_run_id: string; readonly lane: string } | undefined {
  const lane = basename(dir);
  if (!isLaneName(lane)) return undefined;
  let wanted: string;
  try {
    wanted = resolvedPath(resolve(dir));
  } catch {
    wanted = resolve(dir);
  }
  const runs = store.prepare<[], { id: number; checkout: string; parent_run_id: string }>("SELECT id, checkout, parent_run_id FROM lane_runs WHERE settled_at IS NULL ORDER BY id DESC").all();
  for (const r of runs) {
    const root = lanesRootOf(r.checkout, r.parent_run_id);
    let resolvedRoot: string;
    try {
      resolvedRoot = resolvedPath(root);
    } catch {
      resolvedRoot = root;
    }
    if (`${root}/${lane}` === resolve(dir) || `${resolvedRoot}/${lane}` === wanted) return { lane_run: r.id, parent_run_id: r.parent_run_id, lane };
  }
  return undefined;
}

/** What the session gate reads off a `lane-answer` call: its question, and the card that holds it, if any. */
export interface LaneAnswerRelay {
  readonly call: LaneAnswerCall;
  readonly target: { readonly lane_run: number; readonly parent_run_id: string; readonly lane: string };
  readonly held?: number;
}

/** The relay `command` is, when it is a `lane-answer` call on a lane of an open linked run; else `undefined`. */
export function laneAnswerRelayOf(store: Store, command: string): LaneAnswerRelay | undefined {
  const call = laneAnswerCallOf(command);
  if (call === undefined) return undefined;
  const target = laneAt(store, call.dir);
  if (target === undefined) return undefined;
  const held = laneQuestionHold(store, target.lane_run, target.lane, call.id);
  return { call, target, ...(held === undefined ? {} : { held }) };
}

/** Record an allowed relay: session `sessionId` of crew member `agent` ran `lane-answer` itself. */
export function recordLaneAnswerRelay(store: Store, sessionId: number, agent: string | null, relay: LaneAnswerRelay, at: string): void {
  const auto = agent !== null && managerAutoMode(store, agent);
  const answeredBy = answeredByName(store, agent, agent === null ? null : auto ? "auto" : "allowed_kinds", sessionId);
  appendEvent(
    store,
    LANE_ANSWER_RELAYED_EVENT,
    { sessionId, taskId: null },
    {
      by: agent, session: sessionId, ...(answeredBy === undefined ? {} : { answered_by: answeredBy }),
      lane_run: relay.target.lane_run, parent_run_id: relay.target.parent_run_id, lane: relay.target.lane, tool_use_id: relay.call.id,
      label: relay.call.label, via: relay.call.via,
    },
    at,
  );
}
