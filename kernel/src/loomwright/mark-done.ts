// D322: the owner marks an item that looks already built (D193) as done.
//
// The stamp is Loomwright's own command, as for a draft that became a requirement (D195): `automate-helpers.sh
// backlog-stamp <item> done --pr <url> --confirm`. In branch mode it pulls the meta branch first and publishes the item
// itself. Studio writes no requirement file. Probed with Loomwright 19.5.2 (docs/OPEN_QUESTIONS.md, D322).
//
// - The pull request is the evidence, so it must be one that the item's own row names now: the merged one whose text says
//   it builds the item, or one that Loomwright's item list gives as a candidate.
// - Never while a run has the project: the command's pull changes the item files that the run reads (`checkoutBusy`).
// - An item stamped here whose publish failed is published again by the same press, since a second stamp would be refused.
//
// Imports no Agent SDK and no session manager.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { checkoutBusy } from "../automate/run-queue.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { sharedTmp } from "../sessions/work-user.js";
import type { Store } from "../store/store.js";
import type { CockpitActionDeps } from "./actions.js";
import { runJanitorScript } from "./attempt-leftovers.js";
import { PLAIN_PATH, copiesOf, failureOf, metaText, publishProblem, settled } from "./draft-requirements.js";
import { isNote, isPlanDoc, isProposed, isRequirementPath, requirementsView } from "./requirements.js";
import { automateScriptsOf } from "./run-close.js";

export const REQUIREMENT_MARKED_DONE_EVENT = "requirement_marked_done";

export type MarkDoneRefusal = "invalid_input" | "kill_switch" | "workspace_unavailable" | "loomwright_unavailable" | "marking" | "run_live" | "already_done" | "not_evidence" | "not_marked";
/** `problem`: marked in this checkout, but not published, with why. */
export type MarkDoneAnswer = { readonly ok: true; readonly problem: string | null } | { readonly ok: false; readonly error: MarkDoneRefusal; readonly message: string };

const MARKING = new WeakMap<Store, Set<string>>();

/** Mark requirement `path` of workspace `workspaceId` done, with merged pull request `pr` as the evidence. */
export async function markRequirementDone(
  deps: Pick<CockpitActionDeps, "store" | "now" | "targetOf" | "killSwitchEngaged" | "guardedRunner">,
  workspaceId: number,
  path: unknown,
  pr: unknown,
  onDone: () => void = () => undefined,
): Promise<MarkDoneAnswer> {
  const no = (error: MarkDoneRefusal, message: string): MarkDoneAnswer => ({ ok: false, error, message });
  const { store } = deps;
  if (typeof path !== "string" || !isRequirementPath(path) || isProposed(path) || isPlanDoc(path) || isNote(path) || !PLAIN_PATH.test(path)) return no("invalid_input", "path must be a requirement file of this project");
  if (typeof pr !== "number" || !Number.isSafeInteger(pr) || pr <= 0) return no("invalid_input", "pr must be a pull request's number");
  if ((deps.killSwitchEngaged ?? (() => isKillSwitchEngaged(store)))()) return no("kill_switch", "the kill switch is engaged, so nothing runs");
  const target = deps.targetOf(workspaceId);
  if ("error" in target) return no(target.error === "workspace_unavailable" ? "workspace_unavailable" : "loomwright_unavailable", target.message);
  const { workspace } = target;
  const scripts = automateScriptsOf(target.installPath);
  if (scripts === undefined || workspace.repo == null) return no("loomwright_unavailable", "Studio can't find Loomwright's own command for marking an item done");
  if (checkoutBusy(store, workspace.path, { kind: "backlog" }) !== undefined) return no("run_live", "a run is working in this project; mark the item done when it has ended");

  const copies = copiesOf(store, workspace, [path]);
  if (copies.meta === "unreadable") return no("workspace_unavailable", "the project's published requirement files can't be read now");
  const here = settled(copies.local.get(path));
  if (settled(metaText(copies, path)) || (here && copies.meta === null)) return no("already_done", "this item is already done");
  const view = requirementsView(store, { ...workspace, repo: workspace.repo });
  const file = view.requirements.find((f) => f.path === path);
  if (file === undefined || (file.facts?.built_by?.number !== pr && file.board?.candidates?.includes(pr) !== true)) return no("not_evidence", `pull request ${pr} is not one that says it built this item; look at the item again`);

  const key = `${workspaceId}\0${path}`;
  const marking = MARKING.get(store) ?? new Set<string>();
  MARKING.set(store, marking);
  if (marking.has(key)) return no("marking", "this item is being marked done now");
  marking.add(key);
  const root = workspace.path;
  const run = deps.guardedRunner ?? runJanitorScript;
  try {
    let problem: string | null;
    if (here) {
      const dir = mkdtempSync(join(sharedTmp(store.dataDir), "studio-done-"));
      try {
        const list = join(dir, "paths");
        writeFileSync(list, `${path}\n`);
        problem = publishProblem(await run(scripts.helpers, ["meta-publish", "--paths-from", list, "--root", root], root));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    } else problem = publishProblem(await run(scripts.helpers, ["backlog-stamp", path, "done", "--pr", `https://github.com/${workspace.repo}/pull/${pr}`, "--root", root, "--confirm"], root));
    appendEvent(store, REQUIREMENT_MARKED_DONE_EVENT, NO_REF, { workspace: workspaceId, path, pr, published: problem === null }, deps.now().toISOString());
    onDone();
    return { ok: true, problem };
  } catch (err) {
    return no("not_marked", failureOf(err));
  } finally {
    marking.delete(key);
  }
}
