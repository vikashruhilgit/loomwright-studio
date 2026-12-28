// D172: the project's two path lists in Merging and lanes, Loomwright's owner-only automation-profile keys `risk_paths`
// (loomwright#1269: which changed paths make a PR high-risk for the merge gate) and `append_files` (loomwright#1270:
// exact files many items only append to, which a per-PR parallel run leaves out of its overlap check). Loomwright reads
// both itself; Studio reads and passes neither. Each value is Loomwright's, read through its cockpit report and saved
// through its cockpit action on the owner's Save (`GET|PUT /loomwright/workspaces/:id/risk-paths` and `/append-files`;
// the kernel refuses a kernel-started session, and Loomwright refuses the key inside a run or lane), as D151's cleanup
// setting is. Studio proposes no list (invariant 1): an unset list says "Not set: Loomwright's built-in check", and the
// example under the box is text the owner may copy, never filled in. D203: the box opens on Edit, and by itself while it
// holds text that isn't saved. A row shows only when the active install declares
// its key (`undeclared` renders nothing). Every kernel string renders as React text only.
import { useId, useState } from "react";
import type { PathListKey, PathListView, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { type PolledRead, readAppendFiles, readRiskPaths, setAppendFiles, setRiskPaths, usePolledRead } from "./cockpit-api";
import type { Reply } from "../schedules/model";
import { Note, OldRead, ROW_READING, ROW_UNREAD, SettingRow, Unread } from "./parts";
import { repoLine } from "./WaveSetting";
import { useKept } from "../../shell/navigation";
import { useOwnerDraft } from "./ProjectSettings";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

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

/** Each list's words. What still always waits and what an unset list means are Loomwright's, said as such. */
interface ListWords {
  readonly title: string;
  readonly label: string;
  readonly testId: string;
  /** What the list does when it has entries. */
  readonly does: string;
  /** What happens with nothing set. */
  readonly none: string;
  readonly about: readonly string[];
  readonly format: string;
  /** When a change counts. */
  readonly when: string;
  /** The Loomwright session's suggestion for Loomwright's own repo, shown as text to copy (D172). */
  readonly example: readonly string[];
}

const ONLY_YOU = "Only you can set this list. Wright and the Manager can only suggest one.";

export const LIST_WORDS: Readonly<Record<PathListKey, ListWords>> = Object.freeze({
  risk_paths: {
    title: "Paths you always merge yourself",
    label: "One path per line",
    testId: "loomwright-settings-risk",
    does: "A PR that changes one of these waits for you.",
    none: "With no list, Loomwright's own check decides which PRs wait for you.",
    about: [
      "With no list, Loomwright uses its own check instead. That flags changes to skills, agents, commands or hooks, words such as token, and changes over 400 lines.",
      "Protected files always wait for you, whatever the list says: test and lint setups, guard scripts, hooks.json, GitHub workflows, .supervisor/config.json, the merge check's own scripts, and instruction files such as CLAUDE.md. No single PR can be let through.",
      ONLY_YOU,
    ],
    format: "For example hooks/ or scripts/guard-*. At most 100.",
    when: "It counts from the next time Loomwright checks a PR, including PRs already waiting.",
    example: [".github/workflows/", "hooks/", "agents/", "commands/", "command-parts/", "scripts/guard-*"],
  },
  append_files: {
    title: "Files many items may add to at once",
    label: "One exact file per line",
    testId: "loomwright-settings-append",
    does: "Two items that share only these files can still run side by side.",
    none: "With no list, an item waits while a running lane lists the same file.",
    about: [
      "Any other shared file still makes an item wait. If two PRs truly clash in a listed file, the second waits for you when it catches up; nothing settles it for you.",
      "It counts only while each lane opens its own PR.",
      ONLY_YOU,
    ],
    format: "No folders and no * or ?. At most 100.",
    when: "It counts the next time a run picks an item.",
    example: ["loomwright/docs/ARCHITECTURE_CONTRACTS.md", "loomwright/capabilities.json"],
  },
});

/** The first entries, for a closed list. */
const SHOWN = 3;
export const entriesLine = (list: readonly string[]): string => `${list.slice(0, SHOWN).join(", ")}${list.length > SHOWN ? `, and ${list.length - SHOWN} more` : ""}`;

/** Where the stored value came from, in the owner's words. An empty list is "not set", whoever stored it. */
export function listSourceWords(value: readonly string[], source: "profile" | "default"): string {
  if (value.length === 0) return source === "default" ? "Not set: Loomwright's built-in check." : "Not set (cleared for this repo): Loomwright's built-in check.";
  return `Set for this repo: ${value.length} ${value.length === 1 ? "entry" : "entries"}.`;
}

const about = (w: ListWords, repo: string | null) => (
  <>
    {w.about.map((line) => (
      <p key={line}>{line}</p>
    ))}
    {repoLine(repo)}
  </>
);

type ListBody = Partial<Record<PathListKey, PathListView>>;
type ListRead = Reply<ListBody>;
type ListReply = Reply<{ readonly ok: boolean; readonly awaiting_approval?: boolean }>;

/** Each list's two calls; both bodies carry the view under the key's own name. */
const API: Readonly<Record<PathListKey, { readonly read: (api: StudioBridge, id: number, fresh?: boolean) => Promise<ListRead>; readonly save: (api: StudioBridge, id: number, value: readonly string[]) => Promise<ListReply>; readonly path: "/loomwright/workspaces/:id/risk-paths" | "/loomwright/workspaces/:id/append-files"; readonly step: string }>> =
  Object.freeze({
    risk_paths: { read: readRiskPaths, save: (api, id, value) => setRiskPaths(api, id, { value }), path: "/loomwright/workspaces/:id/risk-paths", step: "Save the risky paths" },
    append_files: { read: readAppendFiles, save: (api, id, value) => setAppendFiles(api, id, { value }), path: "/loomwright/workspaces/:id/append-files", step: "Save the files many items may add to" },
  });

export const usePathListRead = (api: StudioBridge, workspace: number, pollMs: number, listKey: PathListKey): PolledRead<ListBody> =>
  usePolledRead(`settings-${listKey}:${workspace}`, () => API[listKey].read(api, workspace), (r) => r[listKey]?.state === "reading", pollMs);

/** `merges`: whether Loomwright merges this project's PRs by itself; false makes the risk list matter only then. */
export function PathListSetting({ api, workspace, polled, listKey, merges = true }: { readonly api: StudioBridge; readonly workspace: number; readonly polled: PolledRead<ListBody>; readonly listKey: PathListKey; readonly merges?: boolean | undefined }) {
  const w = LIST_WORDS[listKey];
  const calls = API[listKey];
  const { read, reload } = polled;
  const view: PathListView | undefined = read.lastOk?.[listKey];
  const form = useOwnerDraft<string>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [open, setOpen] = useKept(`settings-${listKey}:${workspace}:open`, false);
  const boxId = useId();
  // D172: an install that doesn't declare the key has nothing for the owner to set: no row at all.
  if (view?.state === "undeclared") return null;
  if (view === undefined || view.state === "reading")
    return <SettingRow title={w.title} testId={`${w.testId}-row`} status={<Unread testId={`${w.testId}-state`} polled={polled} reading={ROW_READING} failed={ROW_UNREAD} route={`GET ${calls.path}`} />} about={about(w, null)} />;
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
  // Text that isn't saved is never folded away.
  const typed = form.draft !== null && !form.settling;
  const editing = open || typed || busy;
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaid(null);
    const reply = await calls.save(api, workspace, list);
    setBusy(false);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: calls.step, request: `PUT ${calls.path}`, undone: "nothing was changed", check: "Look at the list before you save it again." }));
    else if (reply.body.ok !== true) {
      setSaid(reply.body.awaiting_approval ? "Not saved yet: it waits for your approval in Approvals." : "Not saved: Loomwright didn't confirm it.");
    } else {
      setSaid(`Saved. ${w.when}`);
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
          <span data-testid={`${w.testId}-help`}>{stored.length === 0 ? w.none : listKey === "risk_paths" && !merges ? "Only matters when Loomwright merges." : w.does}</span>{" "}
          {dirty ? (
            <span role="status" data-testid={`${w.testId}-unsaved`}>
              {`Not saved yet. ${w.when}`}
            </span>
          ) : (
            <span data-testid={`${w.testId}-source`}>{listSourceWords(stored, view.source)}</span>
          )}
        </p>
      }
      control={
        typed || busy ? (
          <Button variant="ghost" disabled={busy} onClick={() => { form.undo(); setProblem(null); setOpen(false); }} aria-label={`Undo changes to ${w.title.toLowerCase()}`} data-testid={`${w.testId}-undo`}>
            Undo
          </Button>
        ) : (
          <Button variant="secondary" aria-expanded={open} onClick={() => setOpen((o) => !o)} aria-label={open ? `Close ${w.title.toLowerCase()}` : undefined} data-testid={`${w.testId}-edit`}>
            {open ? "Close" : stored.length === 0 ? "Add entries" : `Edit ${stored.length} ${stored.length === 1 ? "entry" : "entries"}`}
          </Button>
        )
      }
      actionShown={(dirty && invalid === null) || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!dirty || invalid !== null} onClick={() => void save()} aria-label={`Save ${w.title.toLowerCase()}`} data-testid={`${w.testId}-save`}>
          Save
        </Button>
      }
      about={about(w, view.repo)}
    >
      {editing ? (
        <div className="loomwright-list-box">
          <label className="loomwright-quiet" htmlFor={boxId}>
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
              form.edit(e.target.value, e.target.value === stored.join("\n"));
              setSaid(null);
              setOpen(true);
            }}
            data-testid={`${w.testId}-value`}
          />
          <p className="loomwright-note" id={`${boxId}-format`} data-testid={`${w.testId}-format`}>
            {w.format}
          </p>
          <p className="loomwright-note" data-testid={`${w.testId}-example`}>
            {"Example, the list suggested for Loomwright's own repo (copy what fits; Studio fills in nothing): "}
            <code>{w.example.join("  ")}</code>
          </p>
        </div>
      ) : stored.length === 0 ? null : (
        <p className="loomwright-mono loomwright-quiet" data-testid={`${w.testId}-entries`}>
          {entriesLine(stored.map((e) => safe(e)))}
        </p>
      )}
      <OldRead testId={`${w.testId}-old`} route={`GET ${calls.path}`} polled={polled} />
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
      <FailureText failure={problem} className="loomwright-problem" testId={`${w.testId}-problem`} />
    </SettingRow>
  );
}
