// D110: a kernel run step whose end only relays lane questions that Studio cards wakes no coordinator.
//
// Live case, run automate-2026-12-09-005520, 2026-12-16 08:56:07Z (the owner's studio.db, read only): coordinator 667's
// `automate-lanes.sh lane-wait` (step …31c750) exited 0 with one `lane-wait: question L20 toolu_013unn… asked …` line and
// the `lane-wait: relay — show each question to the owner verbatim …` hint (event 127863). The run-step check woke a
// coordinator for it (127865 `coordinator_wake`, `by: run_step`; 127866 `settled: woke`), and in the same tick the lane
// question pass carded the same question (#208, 127870/127872 `lane_question_notified`). The Manager (671) answered #208;
// coordinator 670 only restated the run's status. The same happened for 663 (#205/#206) and 667 (#207), about $3 a day.
// D63 already says the owner's lane question never wakes a coordinator, since Studio relays it; a step's end (D95) did
// not apply that rule.
//
// The rule: an exited step whose output is lane-wait's relay alone (`question` event lines and the `relay` hint, nothing
// else: no `state`, `deliver`, `relaunch`, `act`, `idle` or `timeout` line, no stray line) and every one of whose
// questions Studio cards (a `lane_question_notified` with its card, or one the lane inbox lists now that
// `laneCardPayload` can card, which the lane-question pass cards on its next read) is settled `carded`: no wake. The
// decision reads the lane's pending questions (the inbox), not the events written so far, because the step check runs
// before the lane-question pass in the same tick (live: 127866 before 127870). Anything else — a scope hold, a question
// with no card and none possible, one the inbox no longer lists, an unreadable inbox or install, an output too big to
// read whole — leaves the step's end as it was: it wakes. The restart after the answer belongs to the answer's own path
// (the Manager's `kernel_run_question_answer`, D64, or the card's delivery in `lane-card.ts`, each a `lane-answer` that
// relaunches the lane; live, the Manager's `lane_answered` 127902) and to D63's lane watch, which wakes the coordinator
// on the lane's next event as `lane-wait` would have.
import { openRunFile } from "../fence/read-plain.js";
import { closeSync, fstatSync, readSync } from "node:fs";
import { LANE_QUESTION_NOTIFIED_EVENT, answersScopeQuestion, laneCardPayload } from "../loomwright/lane-view.js";
import { SCOPE_HOLD_ID, isLaneName, isToolUseId, laneInbox, runScript } from "../loomwright/lanes.js";
import type { ScriptRun } from "../loomwright/lanes.js";
import type { LaneRunRow } from "../loomwright/lane-watch.js";
import type { Store } from "../store/store.js";

/** The settle of a step whose relay Studio cards (`run_step_settled.settled`). */
export const RELAY_CARDED = "carded";
/** The largest step output read whole for its relay: lane-wait prints a line per event, never this much. */
const MAX_RELAY_OUTPUT_BYTES = 64 * 1024;

/** One question a lane-wait relay reported. */
export interface RelayQuestion {
  readonly lane: string;
  readonly tool_use_id: string;
}

const QUESTION_LINE = /^lane-wait: question (\S+) (\S+) asked \S+ — /;
const RELAY_HINT = "lane-wait: relay — ";

/**
 * The questions of a lane-wait output that is a relay alone (one or more `question` lines and its `relay` hint, and no
 * other line), or `undefined` for any other output (an event the coordinator itself acts on, an unknown line, a file
 * that can't be read whole). Reads Loomwright's documented `lane-wait` lines (`automate-lanes.d/status.sh`), as data.
 */
export function relayQuestionsOf(path: string): RelayQuestion[] | undefined {
  let fd: number | undefined;
  let text: string;
  try {
    fd = openRunFile(path);
    const size = fstatSync(fd).size;
    if (size > MAX_RELAY_OUTPUT_BYTES) return undefined;
    const buf = Buffer.alloc(size);
    readSync(fd, buf, 0, size, 0);
    text = buf.toString("utf8");
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const questions: RelayQuestion[] = [];
  let relay = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    if (line.startsWith(RELAY_HINT)) {
      relay = true;
      continue;
    }
    const m = QUESTION_LINE.exec(line);
    if (m === null) return undefined;
    const [, lane, id] = m as unknown as [string, string, string];
    if (!isLaneName(lane) || !isToolUseId(id)) return undefined;
    if (!questions.some((q) => q.lane === lane && q.tool_use_id === id)) questions.push({ lane, tool_use_id: id });
  }
  return relay && questions.length > 0 ? questions : undefined;
}

/** Whether lane question `q` of linked run `run` already has its Studio card (`lane_question_notified` with `approval_id`). */
function carded(store: Store, run: Pick<LaneRunRow, "id">, q: RelayQuestion): boolean {
  return (
    store
      .prepare<[string, number, string, string], number>(
        `SELECT 1 FROM events WHERE kind = ? AND json_valid(payload_json) AND json_extract(payload_json, '$.lane_run') = ?
           AND json_extract(payload_json, '$.lane') = ? AND json_extract(payload_json, '$.tool_use_id') = ?
           AND json_extract(payload_json, '$.approval_id') IS NOT NULL LIMIT 1`,
      )
      .pluck()
      .get(LANE_QUESTION_NOTIFIED_EVENT, run.id, q.lane, q.tool_use_id) !== undefined
  );
}

export interface RelayCardedDeps {
  /** The coordinator session's Loomwright install (`installOfSession`); absent: no inbox read, so a question not yet carded wakes. */
  readonly installOf?: (sessionId: number) => string | undefined;
  readonly run?: ScriptRun;
}

/**
 * The questions of the step output at `output` when it is a lane-wait relay alone and Studio cards every one of them
 * (now, or on the lane-question pass's next read of the inbox); otherwise `undefined`, and the step's end wakes as before.
 * Never throws.
 */
export async function relayCardedOf(store: Store, run: LaneRunRow, output: string, deps: RelayCardedDeps): Promise<readonly RelayQuestion[] | undefined> {
  try {
    const questions = relayQuestionsOf(output);
    if (questions === undefined || questions.some((q) => q.tool_use_id === SCOPE_HOLD_ID)) return undefined;
    const uncarded = questions.filter((q) => !carded(store, run, q));
    if (uncarded.length === 0) return questions;
    const install = deps.installOf?.(run.coordinator_session);
    if (install === undefined) return undefined;
    const inbox = await laneInbox(deps.run ?? runScript, install, run.checkout, run.parent_run_id);
    if (!inbox.ok) return undefined;
    const scopeAnswers = answersScopeQuestion(install);
    for (const q of uncarded) {
      const pending = inbox.questions.find((p) => p.lane === q.lane && p.tool_use_id === q.tool_use_id);
      if (pending === undefined || laneCardPayload(run, pending, scopeAnswers) === undefined) return undefined;
    }
    return questions;
  } catch {
    return undefined;
  }
}
