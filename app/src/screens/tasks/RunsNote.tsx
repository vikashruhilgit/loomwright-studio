// What the Tasks board says about the Loomwright runs while they are not known (D196): the line under the field for an
// earlier or a failed reading, and the columns' own words, so no empty column claims that nothing runs or waits.
import type { ReactNode } from "react";
import type { PausedRunUnreadable } from "../../api/contract";
import type { ReadStep } from "../../components/Failure/failure-model";
import { ReadFailure, ReadSentence, alsoOf } from "../../components/Failure/ReadFailure";
import { Button } from "../../components/Button/Button";
import { timeText } from "../../components/format";
import { LoadingLine } from "../../components/Loader/Loader";
import { printable } from "../approvals/printable";
import { lastPart } from "../../platform/paths";
import type { ColumnId } from "./model";
import type { RunsRead, RunsReader } from "./runs-read";

const shows = (read: RunsRead): boolean => read.runs.length + read.unclosed.length > 0;
const folder = (path: string): string => printable(lastPart(path) ?? path);

const READ_RUNS: ReadStep = { action: "Read the Loomwright runs", request: "GET /automate/paused-runs" };

/** The projects the kernel answered it couldn't read: their names on screen, its reasons behind the icon. */
function Unread({ where, children }: { readonly where: readonly PausedRunUnreadable[]; readonly children: (told: string) => ReactNode }) {
  const [first, ...rest] = where;
  if (first === undefined) return children("");
  const refused = (u: PausedRunUnreadable) => ({ kind: "refused", status: 200, error: u.reason, message: undefined, body: { error: u.reason } }) as const;
  return (
    <ReadFailure latest={refused(first)} step={READ_RUNS} of={where.map((u) => u.checkout).join("\n")} more={rest.map((u) => alsoOf(refused(u), READ_RUNS))}>
      {() => children(`The kernel couldn't read the Loomwright runs in ${where.map((u) => folder(u.checkout)).join(", ")}.`)}
    </ReadFailure>
  );
}

export function RunsNote({ read }: { readonly read: RunsReader }) {
  if (read.state === "known") return null;
  const earlier = read.at !== undefined && shows(read) ? `Showing them as read at ${timeText(new Date(read.at), { hour: "2-digit", minute: "2-digit" })}.` : "";
  if (read.state === "reading") return earlier === "" ? null : <LoadingLine text={`Reading the Loomwright runs again. ${earlier}`} onRetry={read.retry} testId="tasks-runs-again" />;
  const line = (told: string) => (
    <span role="status" data-testid="tasks-runs-failed">
      {[told, earlier].filter((x) => x !== "").join(" ")}
    </span>
  );
  return (
    <>
      {read.problem?.kind === "unread" ? (
        <ReadSentence latest={read.problem.latest} step={READ_RUNS} down="The kernel didn't answer when asked for the Loomwright runs.">
          {(why) => line(`The Loomwright runs couldn't be read. ${why}`)}
        </ReadSentence>
      ) : (
        read.problem === undefined ? (
          line("")
        ) : (
          <Unread where={read.problem.where}>{line}</Unread>
        )
      )}
      <Button size="row" variant="ghost" onClick={read.retry} data-testid="tasks-runs-retry">
        Try again
      </Button>
    </>
  );
}

/** Whether the first reading is under way with no earlier one to show: the Working column says so where the card will land. */
export function readingRuns(read: RunsRead): boolean {
  return read.state === "reading" && !shows(read);
}

export const unknownWords = (read: RunsRead): string => (read.state === "reading" ? "Not known until the Loomwright runs are read." : "Not known: the Loomwright runs couldn't be read.");

/** An empty column's words while the runs are not known, in place of "Nothing is running.". */
export function RunsUnknown({ read, column }: { readonly read: RunsReader; readonly column: ColumnId }) {
  if (column === "work" && readingRuns(read)) return <LoadingLine text="Reading the Loomwright runs…" onRetry={read.retry} testId="tasks-runs-reading" />;
  return <span className="tasks-unknown">{unknownWords(read)}</span>;
}
