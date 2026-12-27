// What the Tasks board says about the Loomwright runs while they are not known (D196): the filter bar's line for an
// earlier or a failed reading, and the columns' own words, so no empty column claims that nothing runs or waits.
import { Button } from "../../components/Button/Button";
import { timeText } from "../../components/format";
import { LoadingLine } from "../../components/Loader/Loader";
import { printable } from "../approvals/printable";
import { lastPart } from "../../platform/paths";
import type { RunsProblem, RunsRead, RunsReader } from "./runs-read";

const shows = (read: RunsRead): boolean => read.runs.length + read.unclosed.length > 0;
const folder = (path: string): string => printable(lastPart(path) ?? path);

function problemText(problem: RunsProblem): string {
  if (problem.kind === "no_answer") return "The kernel didn't answer when asked for the Loomwright runs.";
  if (problem.kind === "refused") return `The Loomwright runs couldn't be read (${problem.status} · ${printable(problem.code)}).`;
  return `The kernel couldn't read the Loomwright runs in ${problem.where.map((u) => `${folder(u.checkout)} (${printable(u.reason)})`).join(", ")}.`;
}

export function RunsNote({ read }: { readonly read: RunsReader }) {
  if (read.state === "known") return null;
  const earlier = read.at !== undefined && shows(read) ? `Showing them as read at ${timeText(new Date(read.at), { hour: "2-digit", minute: "2-digit" })}.` : "";
  if (read.state === "reading") return earlier === "" ? null : <LoadingLine text={`Reading the Loomwright runs again. ${earlier}`} onRetry={read.retry} testId="tasks-runs-again" />;
  return (
    <>
      <span role="status" data-testid="tasks-runs-failed">
        {[read.problem === undefined ? "" : problemText(read.problem), earlier].filter((x) => x !== "").join(" ")}
      </span>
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

/** An empty column's words while the runs are not known, in place of "Nothing is running.". */
export function RunsUnknown({ read, column }: { readonly read: RunsReader; readonly column: "wait" | "work" | "park" }) {
  if (column === "work" && readingRuns(read)) return <LoadingLine text="Reading the Loomwright runs…" onRetry={read.retry} testId="tasks-runs-reading" />;
  return <span className="tasks-unknown">{read.state === "reading" ? "Not known until the Loomwright runs are read." : "Not known: the Loomwright runs couldn't be read."}</span>;
}
