// D172: the project's two path lists in Run settings, Loomwright's owner-only automation-profile keys `risk_paths`
// (loomwright#1269: which changed paths make a PR high-risk for the merge gate) and `append_files` (loomwright#1270:
// exact files many items only append to, which a per-PR parallel run leaves out of its overlap check). Loomwright reads
// both itself; Studio reads and passes neither. Each value is Loomwright's, read through its cockpit report and saved
// through its cockpit action on the owner's Save (`GET|PUT /loomwright/workspaces/:id/risk-paths` and `/append-files`;
// the kernel refuses a kernel-started session, and Loomwright refuses the key inside a run or lane), as D151's cleanup
// setting is. Studio proposes no list (invariant 1): an unset list says "Not set: Loomwright's built-in check", and the
// example under the box is text the owner may copy, never filled in. A row shows only when the active install declares
// its key (`undeclared` renders nothing). Every kernel string renders as React text only.
import { useId, useState } from "react";
import type { PathListKey, PathListView, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { readAppendFiles, readRiskPaths, replyProblem, setAppendFiles, setRiskPaths, usePolledRead } from "./cockpit-api";
import type { Reply } from "../schedules/model";
import { Note, SettingRow } from "./parts";
import { repoLine } from "./WaveSetting";
import { useOwnerDraft } from "./ProjectSettings";

/** Loomwright's own bounds (`automation-profile.sh` `ap_valid`). */
export const PATH_LIST_MAX = 100;
const ENTRY_MAX = 200;
const PATTERN_CHARS = /^[A-Za-z0-9._/@+*?-]+$/;
const FILE_CHARS = /^[A-Za-z0-9._/@+-]+$/;
const PATTERN_BAD = /^\/|\/\/|(^|\/)\.\.?(\/|$)/;
const FILE_BAD = /^\/|\/$|\/\/|(^|\/)\.\.?(\/|$)/;

/** Why one line is not an entry Loomwright takes for `key`, in the owner's words, or null. Loomwright checks again. */
export function entryProblem(key: PathListKey, entry: string): string | null {
  const shown = `"${entry.slice(0, 60)}"`;
  if (entry.length > ENTRY_MAX) return `${shown} is longer than ${ENTRY_MAX} characters.`;
  if (key === "risk_paths") {
    if (!PATTERN_CHARS.test(entry)) return `${shown} has a character Loomwright doesn't take. Use letters, digits and . _ / @ + * ? - only.`;
    if (PATTERN_BAD.test(entry)) return `${shown} starts with /, has // or has a . or .. part.`;
    return null;
  }
  if (!FILE_CHARS.test(entry)) return `${shown} has a character Loomwright doesn't take. Name exact files: letters, digits and . _ / @ + - only, no * or ?.`;
  if (FILE_BAD.test(entry)) return `${shown} starts or ends with /, has // or has a . or .. part. Name a file, not a folder.`;
  return null;
}

/** The box's text as a list: one entry per line, spaces at the ends trimmed, blank lines left out. */
export const linesOf = (text: string): string[] =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");

/** Why the whole list can't be saved, or null. */
export function listProblem(key: PathListKey, list: readonly string[]): string | null {
  if (list.length > PATH_LIST_MAX) return `Loomwright takes at most ${PATH_LIST_MAX} entries; this list has ${list.length}.`;
  for (const e of list) {
    const why = entryProblem(key, e);
    if (why !== null) return why;
  }
  return null;
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((e, i) => e === b[i]);

/** Each list's words. What still always parks and what an unset list means are Loomwright's, said as such. */
interface ListWords {
  readonly title: string;
  readonly label: string;
  readonly testId: string;
  /** What the list does when it has entries. */
  readonly does: string;
  /** What Loomwright does with nothing set. */
  readonly builtIn: string;
  /** What no list changes. */
  readonly always: string;
  readonly format: string;
  readonly timing: string;
  /** The Loomwright session's suggestion for Loomwright's own repo, shown as text to copy (D172). */
  readonly example: readonly string[];
  readonly saved: string;
}

export const LIST_WORDS: Readonly<Record<PathListKey, ListWords>> = Object.freeze({
  risk_paths: {
    title: "Paths that make a PR high-risk",
    label: "High-risk paths, one per line",
    testId: "loomwright-settings-risk",
    does: "A PR that changes one of these paths waits for you instead of merging on its own; under Merge when green, a PR outside the list can merge on its own.",
    builtIn:
      "Loomwright's built-in check flags a PR that touches any skills/, agents/, commands/ or hooks/ path, has a word such as token anywhere in its diff, or changes more than 400 lines. On a repo of agent prompts that is nearly every PR.",
    always:
      "Whatever the list says, a PR that changes a protected file still waits for you: test and lint configs, guard scripts, hooks.json, CI workflows, .supervisor/config.json, the merge gate's own scripts, and instruction files such as CLAUDE.md. There is no per-PR override.",
    format: "One path pattern per line, such as hooks/ or scripts/guard-*. At most 100.",
    timing: "The merge gate reads it each time it checks a PR, so PRs already waiting are checked against a change.",
    example: [".github/workflows/", "hooks/", "agents/", "commands/", "command-parts/", "scripts/guard-*"],
    saved: "Saved by Loomwright. The merge gate uses it the next time it checks a PR.",
  },
  append_files: {
    title: "Files many items append to",
    label: "Append-only files, one per line",
    testId: "loomwright-settings-append",
    does: "In a parallel run with Wave PR off, two items that share only these files can run side by side.",
    builtIn: "Without a list, an item waits while any running lane lists a file it lists.",
    always:
      "Every other shared file still makes an item wait, and wave runs don't read this list. If two PRs really clash in a listed file, the second one waits for you when it catches up with the base; nothing resolves it for you.",
    format: "One exact file path per line, such as docs/ARCHITECTURE_CONTRACTS.md. No * or ?, no folders. At most 100.",
    timing: "A per-PR run reads it each time it picks which items to start.",
    example: ["loomwright/docs/ARCHITECTURE_CONTRACTS.md", "loomwright/capabilities.json"],
    saved: "Saved by Loomwright. A per-PR run uses it the next time it picks items to start.",
  },
});

/** Where the stored value came from, in the owner's words. An empty list is "not set", whoever stored it. */
export function listSourceWords(value: readonly string[], source: "profile" | "default"): string {
  if (value.length === 0) return source === "default" ? "Not set: Loomwright's built-in check." : "Not set (cleared for this repo): Loomwright's built-in check.";
  return `Set for this repo: ${value.length} ${value.length === 1 ? "entry" : "entries"}.`;
}

const about = (w: ListWords, repo: string | null) => (
  <>
    <p>{`${w.does} ${w.timing}`}</p>
    <p>{`Not set: ${w.builtIn}`}</p>
    <p>{w.always}</p>
    <p>{"Only you set this list, here or with Loomwright's /setup automate. Loomwright refuses it from inside a run or lane, and Wright or a Manager can only suggest one."}</p>
    {repoLine(repo)}
  </>
);

type ListRead = Reply<Partial<Record<PathListKey, PathListView>>>;
type ListReply = Reply<{ readonly ok: boolean; readonly awaiting_approval?: boolean }>;

/** Each list's two calls; both bodies carry the view under the key's own name. */
const API: Readonly<Record<PathListKey, { readonly read: (api: StudioBridge, id: number, fresh?: boolean) => Promise<ListRead>; readonly save: (api: StudioBridge, id: number, value: readonly string[]) => Promise<ListReply>; readonly path: string }>> =
  Object.freeze({
    risk_paths: { read: readRiskPaths, save: (api, id, value) => setRiskPaths(api, id, { value }), path: "/loomwright/workspaces/:id/risk-paths" },
    append_files: { read: readAppendFiles, save: (api, id, value) => setAppendFiles(api, id, { value }), path: "/loomwright/workspaces/:id/append-files" },
  });

export function PathListSetting({ api, workspace, pollMs, listKey }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number; readonly listKey: PathListKey }) {
  const w = LIST_WORDS[listKey];
  const calls = API[listKey];
  const polled = usePolledRead(`settings-${listKey}:${workspace}`, () => calls.read(api, workspace), (r) => r[listKey]?.state === "reading", pollMs);
  const { read, reload } = polled;
  const view: PathListView | undefined = read.lastOk?.[listKey];
  const form = useOwnerDraft<string>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const boxId = useId();
  // D172: an install that doesn't declare the key has nothing for the owner to set: no row at all.
  if (view?.state === "undeclared") return null;
  if (view === undefined || view.state === "reading") {
    const latest = read.latest;
    const text = view !== undefined ? `Reading Loomwright's ${w.title.toLowerCase()}…` : latest === undefined || latest.kind === "ok" ? "Reading this setting…" : `This setting can't be read: ${replyProblem(`GET ${calls.path}`, latest)}.`;
    return <SettingRow title={w.title} testId={`${w.testId}-row`} status={<Note testId={`${w.testId}-state`}>{text}</Note>} about={about(w, null)} />;
  }
  if (view.state === "absent")
    return (
      <SettingRow
        title={w.title}
        testId={`${w.testId}-absent`}
        status={
          <p className="loomwright-setting-now" data-testid={`${w.testId}-why`}>
            {safe(view.why)}{" "}
            <button type="button" className="loomwright-inline-action" onClick={() => void calls.read(api, workspace, true).then(() => reload())} data-testid={`${w.testId}-refresh`}>
              Read it again
            </button>
          </p>
        }
        about={about(w, null)}
      />
    );
  const stored = view.value;
  const text = form.draft ?? stored.join("\n");
  const list = linesOf(text);
  const invalid = listProblem(listKey, list);
  const dirty = !form.settling && !sameList(list, stored);
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaid(null);
    const reply = await calls.save(api, workspace, list);
    setBusy(false);
    if (reply.kind === "refused") setProblem(safe(reply.message ?? reply.error));
    else if (reply.kind !== "ok") setProblem(replyProblem(`PUT ${calls.path}`, reply));
    else if (reply.body.ok !== true) {
      setSaid(reply.body.awaiting_approval ? "Not saved yet: it waits for your approval in Approvals." : "Not saved: Loomwright didn't confirm it.");
    } else {
      setSaid(w.saved);
      form.saved();
    }
    reload();
  };
  return (
    <SettingRow
      title={w.title}
      testId={w.testId}
      data={{ "data-count": String(stored.length), "data-source": view.source }}
      status={
        <p className="loomwright-setting-now" data-testid={`${w.testId}-now`}>
          <span data-testid={`${w.testId}-help`}>{stored.length === 0 ? w.builtIn : w.does}</span>{" "}
          {dirty ? (
            <span role="status" data-testid={`${w.testId}-unsaved`}>
              Not saved yet.
            </span>
          ) : (
            <span data-testid={`${w.testId}-source`}>{listSourceWords(stored, view.source)}</span>
          )}
        </p>
      }
      control={
        <div className="field-group">
          <label className="field-label" htmlFor={boxId}>
            {w.label}
          </label>
          <textarea
            id={boxId}
            className="field-control loomwright-path-list"
            rows={Math.min(8, Math.max(3, list.length + 1))}
            value={text}
            readOnly={busy}
            spellCheck={false}
            placeholder="Not set"
            aria-invalid={invalid !== null ? "true" : undefined}
            aria-describedby={`${boxId}-format`}
            onChange={(e) => {
              form.edit(e.target.value);
              setSaid(null);
            }}
            data-testid={`${w.testId}-value`}
          />
        </div>
      }
      actionShown={(dirty && invalid === null) || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!dirty || invalid !== null} onClick={() => void save()} aria-label={`Save ${w.title.toLowerCase()}`} data-testid={`${w.testId}-save`}>
          Save
        </Button>
      }
      about={about(w, view.repo)}
    >
      <p className="loomwright-note" id={`${boxId}-format`} data-testid={`${w.testId}-always`}>
        {`${w.always} ${w.format}`}
      </p>
      <p className="loomwright-note" data-testid={`${w.testId}-example`}>
        {"Example, the list suggested for Loomwright's own repo (copy what fits; Studio fills in nothing): "}
        <code>{w.example.join("  ")}</code>
      </p>
      {invalid === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid={`${w.testId}-invalid`}>
          {invalid}
        </p>
      )}
      {view.advisory === null ? null : <Note testId={`${w.testId}-advisory`}>{`Loomwright: ${safe(view.advisory)}`}</Note>}
      {said === null ? null : (
        <p className="loomwright-note" role="status" data-testid={`${w.testId}-saved`}>
          {said}
        </p>
      )}
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid={`${w.testId}-problem`}>
          {problem}
        </p>
      )}
    </SettingRow>
  );
}
