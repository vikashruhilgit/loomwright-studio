// lc-7: the Automate runs tab reads a checkout's Loomwright meta branch (through git, never the working tree or a
// fetch) and lists every backlog plan doc with the runs that worked on it. A real git repo per test: a `main` checkout
// whose `.gitignore` names the meta branch, and that branch holding run files, a sidecar, a stale `running` run file,
// requirement files and plan docs, read at `refs/remotes/origin/loomwright-meta`.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectRuns, itemStatusOf, ownItemStatus, parsePlanDoc, readAutomateHistory, readRunDetail } from "../src/automate/run-history.js";
import type { MetaRunRead, RunHistoryRun } from "../src/automate/run-history.js";
import { readRunState, summarizeRuns } from "../src/automate/run-state.js";
import { isMetaBranchName, metaBranchOf, readMetaBranch } from "../src/loomwright/run-state-checkout.js";

const PR = (n: number): string => `https://github.com/acme/widgets/pull/${n}`;
const A = ".supervisor/requirements/set/2026-12-01-100000-a-first.md";
const B = ".supervisor/requirements/set/2026-12-01-100100-b-second.md";
const C = ".supervisor/requirements/later/2026-12-04-090000-c-third.md";
const PLAN_SET = ".supervisor/requirements/set/_BACKLOG-2026-12-01-090000-the-set.md";
const PLAN_LATER = ".supervisor/requirements/later/_BACKLOG-2026-12-04-090000-later.md";
const PLAN_INDEX = ".supervisor/requirements/old/_BACKLOG-2026-11-01-090000-old-index.md";

const runFile = (title: string, status: string, source: string, queue: readonly string[], progress: readonly string[] = []): string =>
  [`# Automate Run: ${title}`, `## Status: ${status}`, "## Source", `- ${source}`, "## Run Config", "- mode: safe", "## Queue", ...queue, "## Current", "## Progress", ...progress].join("\n");

let tmp: string;
let ws: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
}

function put(root: string, rel: string, text: string): void {
  const path = join(root, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

/** A checkout on `main` naming `loomwright-meta` in its `.gitignore`, and that branch's files at origin's ref. */
function repo(metaFiles: Readonly<Record<string, string>>, gitignore = "node_modules/\n# >>> loomwright /setup memory BEGIN >>>\n# loomwright-meta-branch: loomwright-meta\n# <<< loomwright /setup memory END <<<\n"): void {
  git(tmp, "init", "-q", "-b", "main", ws);
  put(ws, ".gitignore", gitignore);
  git(ws, "add", ".gitignore");
  git(ws, "commit", "-q", "-m", "main");
  git(ws, "switch", "-q", "--orphan", "loomwright-meta");
  for (const [rel, text] of Object.entries(metaFiles)) put(ws, rel, text);
  git(ws, "add", "-f", ".supervisor");
  git(ws, "commit", "-q", "-m", "meta");
  git(ws, "update-ref", "refs/remotes/origin/loomwright-meta", "HEAD");
  git(ws, "switch", "-q", "-f", "main");
  git(ws, "branch", "-q", "-D", "loomwright-meta");
  rmSync(join(ws, ".supervisor"), { recursive: true, force: true });
}

const META: Readonly<Record<string, string>> = {
  ".supervisor/automate/automate-2026-12-01-100000.md": runFile("the set", "done", `backlog ${PLAN_SET}`, [`- [x] ${A}`, `- [x] ${B}`], [
    `- 2026-12-01T10:00:00Z closeout ${PR(11)}: stamped — ${A}`,
    `- 2026-12-01T11:00:00Z closeout ${PR(12)}: stamped — ${B}`,
  ]),
  ".supervisor/automate/automate-2026-12-01-100000.supervisor-result.md": "## Supervisor Result\n",
  // A lane file a run left reading `running`, months ago.
  ".supervisor/automate/automate-2026-10-20-112616-L2.md": runFile("lane two", "running", "folder .supervisor/requirements/old", [`- [ ] ${C}`]),
  // The same run the checkout also holds: the checkout's copy wins.
  ".supervisor/automate/automate-2026-11-30-080000.md": runFile("meta copy", "paused", "folder .supervisor/requirements/work", ["- [ ] .supervisor/requirements/work/01-x.md"]),
  [A]: "# a\n## Status: done\n- **Brief:** .supervisor/jobs/done/2026-12-01-a-first.md\n",
  [B]: "# b\n## Status: done\n- **Brief:** unknown\n",
  [C]: "# c\n## Status: pending\n",
  [PLAN_SET]: `# The set\n## Status: done\n## Checklist\n- [x] ${A}\n- [x] ${B}\n`,
  [PLAN_LATER]: `# Later\n## Checklist\n- [ ] ${C}\n`,
  [PLAN_INDEX]: "# Old index\n## Status: done (index document — nothing to implement)\n## Checklist\n- [x] .supervisor/requirements/old/01-y.md\n",
};

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "run-history-meta-"));
  ws = join(tmp, "ws");
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("the meta branch a checkout names", () => {
  it("is the `# loomwright-meta-branch: <name>` line of its .gitignore, never `off` or a name git or a ref could misread", () => {
    mkdirSync(ws);
    for (const [line, want] of [
      ["# loomwright-meta-branch: loomwright-meta", "loomwright-meta"],
      ["# loomwright-meta-branch: team/meta", "team/meta"],
      ["# loomwright-meta-branch: off", undefined],
      ["# loomwright-meta-branch: ../evil", undefined],
      ["# loomwright-meta-branch: -x", undefined],
      ["# loomwright-meta-branch: a..b", undefined],
      ["# loomwright-meta-branch: meta.lock", undefined],
      ["loomwright-meta-branch: not-a-comment", undefined],
    ] as const) {
      writeFileSync(join(ws, ".gitignore"), `node_modules/\n${line}\n`);
      expect(metaBranchOf(ws), line).toBe(want);
    }
    expect(isMetaBranchName("refs/heads/x")).toBe(true);
    expect(isMetaBranchName("x/.hidden")).toBe(false);
  });

  it("is read at origin's ref through git: its run-folder .md files and every _BACKLOG plan doc, at one commit", () => {
    repo(META);
    const read = readMetaBranch(ws);
    expect(read?.ok).toBe(true);
    if (read === undefined || !read.ok) return;
    expect(read.meta).toMatchObject({ branch: "loomwright-meta", ref: "refs/remotes/origin/loomwright-meta" });
    expect(read.meta.automate.map((e) => e.path).sort()).toEqual([
      ".supervisor/automate/automate-2026-10-20-112616-L2.md",
      ".supervisor/automate/automate-2026-11-30-080000.md",
      ".supervisor/automate/automate-2026-12-01-100000.md",
      ".supervisor/automate/automate-2026-12-01-100000.supervisor-result.md",
    ]);
    expect(read.meta.planDocs.map((e) => e.path).sort()).toEqual([PLAN_LATER, PLAN_INDEX, PLAN_SET].sort());
    const texts = read.meta.read([`${read.meta.commit}:${A}`, `${read.meta.commit}:nope.md`, "0".repeat(40)], 1024);
    expect([...texts.keys()]).toEqual([`${read.meta.commit}:${A}`]);
  });

  it("is undefined when the checkout names none, and says why when the branch has no ref here", () => {
    git(tmp, "init", "-q", "-b", "main", ws);
    expect(readMetaBranch(ws)).toBeUndefined();
    writeFileSync(join(ws, ".gitignore"), "# loomwright-meta-branch: loomwright-meta\n");
    expect(readMetaBranch(ws)).toEqual({ ok: false, branch: "loomwright-meta", reason: "no_ref" });
  });
});

describe("readAutomateHistory over a checkout and its meta branch", () => {
  it("lists the meta branch's runs with the checkout's, each once (the checkout's copy wins), never a sidecar", () => {
    repo(META);
    put(ws, ".supervisor/automate/automate-2026-11-30-080000.md", runFile("checkout copy", "done", "folder .supervisor/requirements/work", ["- [x] .supervisor/requirements/work/01-x.md"]));
    const read = readAutomateHistory(ws, 0, 50, readMetaBranch(ws));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.meta).toMatchObject({ branch: "loomwright-meta" });
    expect(read.page.runs.map((r) => [r.run_id, r.origin, r.kind === "run" ? r.status : r.error])).toEqual([
      ["automate-2026-12-01-100000", "meta", "done"],
      ["automate-2026-11-30-080000", "checkout", "done"],
      ["automate-2026-10-20-112616-L2", "meta", "running"],
    ]);
  });

  it("reads an item's brief from the meta branch when the checkout has no requirement file", () => {
    repo(META);
    const read = readAutomateHistory(ws, 0, 50, readMetaBranch(ws));
    const run = read.ok ? (read.page.runs[0] as RunHistoryRun) : undefined;
    expect(run?.items.map((i) => [i.path, i.brief, i.prs.map((p) => p.number)])).toEqual([
      [A, ".supervisor/jobs/done/2026-12-01-a-first.md", [11]],
      [B, null, [12]],
    ]);
  });

  it("never makes the workspace live: run-state.ts still reads only the checkout, whatever the meta branch says", () => {
    repo(META);
    const read = readAutomateHistory(ws, 0, 50, readMetaBranch(ws));
    expect(read.ok && read.page.runs.some((r) => r.kind === "run" && r.status === "running" && r.origin === "meta")).toBe(true);
    const state = readRunState(ws);
    expect(state.ok && summarizeRuns(state)).toMatchObject({ state: "idle", run_id: null });
  });

  it("lists every plan doc newest first with the runs that worked on it; a plan no run touched has none", () => {
    repo(META);
    const read = readAutomateHistory(ws, 0, 50, readMetaBranch(ws));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.plans.map((p) => [p.path, p.title, p.index, p.items.map((i) => i.checked), p.runs.map((r) => r.run_id)])).toEqual([
      // A lane's run file is its parent's lane, never a plan's run (2026-12-11).
      [PLAN_LATER, "Later", false, [false], []],
      [PLAN_SET, "The set", false, [true, true], ["automate-2026-12-01-100000"]],
      [PLAN_INDEX, "Old index", true, [true], []],
    ]);
  });

  it("gives each plan item the newest run's check-off, or null when no run queued it", () => {
    repo(META);
    const read = readAutomateHistory(ws, 0, 50, readMetaBranch(ws));
    expect(read.ok && read.plans.map((p) => p.items.map((i) => i.run_check))).toEqual([["open"], ["done", "done"], [null]]);
  });

  it("keeps the checkout's runs and says why when the meta branch can't be read", () => {
    git(tmp, "init", "-q", "-b", "main", ws);
    writeFileSync(join(ws, ".gitignore"), "# loomwright-meta-branch: loomwright-meta\n");
    put(ws, ".supervisor/automate/automate-2026-11-30-080000.md", runFile("own", "done", "folder x", ["- [x] x/01.md"]));
    const read = readAutomateHistory(ws, 0, 50, readMetaBranch(ws));
    expect(read.ok && read.meta).toEqual({ branch: "loomwright-meta", error: "no_ref" });
    expect(read.ok && read.page.runs.map((r) => r.run_id)).toEqual(["automate-2026-11-30-080000"]);
  });

  it("reads each meta blob once: a second read of an unchanged branch parses nothing new", () => {
    repo(META);
    const real = readMetaBranch(ws);
    if (real === undefined || !real.ok) throw new Error("no meta");
    const read = vi.fn(real.meta.read);
    const meta: MetaRunRead = { ok: true, meta: { ...real.meta, read } };
    collectRuns(ws, meta);
    const first = read.mock.calls.length;
    collectRuns(ws, meta);
    expect(read.mock.calls.length).toBe(first);
  });
});

describe("parsePlanDoc", () => {
  it("resolves a bare checklist name beside the plan doc and a folder-relative one under requirements, and drops `..`", () => {
    const plan = parsePlanDoc(".supervisor/requirements/auth-switch/_BACKLOG-x.md", "# T\n## Checklist\n- [ ] 2026-11-08-a.md\n- [x] phase-8-20/b.md\n- [ ] .supervisor/requirements/c/d.md\n- [ ] ../../etc/e.md\n", "meta");
    expect(plan.items.map((i) => i.path)).toEqual([
      ".supervisor/requirements/auth-switch/2026-11-08-a.md",
      ".supervisor/requirements/phase-8-20/b.md",
      ".supervisor/requirements/c/d.md",
    ]);
  });

  it("reads the title, status, index mark and every checklist line under any heading, and only `.md` checklist paths", () => {
    const plan = parsePlanDoc("p/_BACKLOG.md", "# T\n## Status: done (index document)\n## Order\n- [ ] not/this.md\n## Checklist\n- [ ] a/01.md\n- [x] a/02.md\n- [ ] not a path\n## Next\n", "checkout");
    expect(plan).toEqual({
      kind: "plan",
      path: "p/_BACKLOG.md",
      origin: "checkout",
      title: "T",
      status: "done (index document)",
      index: true,
      items: [
        { path: ".supervisor/requirements/not/this.md", checked: false },
        { path: ".supervisor/requirements/a/01.md", checked: false },
        { path: ".supervisor/requirements/a/02.md", checked: true },
      ],
    });
  });

  // The live case (workspace 3, 2026-12-19): this plan doc lists its items under `## Order`, not `## Checklist`, and is
  // stamped `done (index document …)`. Studio read no items, so the Automate runs tab called it Settled while
  // Loomwright's board read its 5 unchecked items open. `resolve-backlog` (Loomwright 18.29.0, `automate-helpers.d/intake.sh`)
  // run on this doc queues exactly the 5 unchecked paths below; the findings table's item ids are not checklist lines.
  it("reads a plan doc's items listed under `## Order` as Loomwright's resolve-backlog does (routing A/B plan doc)", () => {
    const R = ".supervisor/requirements";
    const doc = [
      "# Backlog: routed write seats, and what the Claude-vs-Grok A/B found",
      "",
      "## Status: done (index document — nothing to implement)",
      "",
      "One tracked list for every issue the A/B surfaced.",
      "",
      "## Order (run top to bottom)",
      "",
      `- [x] ${R}/2026-12-05-203000-routed-write-seats-run-or-say-blocked-and-the-provider-writes-the-code.md`,
      `- [x] ${R}/2026-12-06-073000-hooks-write-to-the-checkout-the-session-works-in.md`,
      `- [ ] ${R}/2026-12-06-090001-review-loop-honours-the-repos-routing.md`,
      `- [ ] ${R}/2026-12-06-090002-review-loop-can-read-ci-and-run-tests.md`,
      `- [ ] ${R}/2026-12-05-203001-routed-edit-runs-in-the-background-with-a-configurable-time-limit.md`,
      `- [ ] ${R}/2026-12-06-090003-routing-needs-a-real-end-to-end-run.md`,
      `- [ ] ${R}/2026-12-06-090004-provider-check-gives-the-same-answer-twice.md`,
      "",
      "## Findings → item",
      "",
      "| # | Finding | Caused by | Item | State (2026-12-06) |",
      "|---|---|---|---|---|",
      "| 6 | The detached review-and-fix loop pushed Claude-written fixes onto the Grok PR | Loomwright | 090001 | pending |",
      "",
      "## After the fixes land",
      "Re-run the A/B on the same 4 plans from a fresh base.",
    ].join("\n");
    const plan = parsePlanDoc(`${R}/_BACKLOG-2026-12-06-090000-routing-and-ab-findings.md`, doc, "checkout");
    expect(plan.index).toBe(true);
    expect(plan.items.filter((i) => i.checked)).toHaveLength(2);
    expect(plan.items.filter((i) => !i.checked).map((i) => i.path)).toEqual([
      `${R}/2026-12-06-090001-review-loop-honours-the-repos-routing.md`,
      `${R}/2026-12-06-090002-review-loop-can-read-ci-and-run-tests.md`,
      `${R}/2026-12-05-203001-routed-edit-runs-in-the-background-with-a-configurable-time-limit.md`,
      `${R}/2026-12-06-090003-routing-needs-a-real-end-to-end-run.md`,
      `${R}/2026-12-06-090004-provider-check-gives-the-same-answer-twice.md`,
    ]);
  });

  // Observed 2026-12-19: Loomwright 18.29.0's `automate-helpers.sh resolve-backlog`, run on exactly this doc (saved as
  // `.supervisor/requirements/_BACKLOG.md`, each item file `## Status: pending`), queued exactly a/01.md and a/05.md: the
  // indented line is no item, the ✅ and `# Status: done` lines are done, 01 is queued from its unchecked line though
  // another line checks it, and 04 (checked twice) is not queued. The unchecked items below are those two.
  it("reads checklist lines as Loomwright does: column 0 only, a done marker checks a line, a repeated path is one item", () => {
    const A = ".supervisor/requirements/a";
    const doc = ["## Order", `- [x] ${A}/01.md`, `  - [ ] ${A}/indented.md`, `- [ ] ${A}/02.md ✅`, `- [ ] ${A}/03.md  # Status: done`, "## Checklist", `- [ ] ${A}/01.md`, `- [x] ${A}/04.md`, `- [x] ${A}/04.md`, `- [ ] ${A}/05.md`].join("\n");
    const items = parsePlanDoc(".supervisor/requirements/_BACKLOG.md", doc, "meta").items;
    expect(items).toEqual([
      { path: `${A}/01.md`, checked: false },
      { path: `${A}/02.md`, checked: true },
      { path: `${A}/03.md`, checked: true },
      { path: `${A}/04.md`, checked: true },
      { path: `${A}/05.md`, checked: false },
    ]);
    expect(items.filter((i) => !i.checked).map((i) => i.path)).toEqual([`${A}/01.md`, `${A}/05.md`]);
  });
});

describe("lc-9: folder backlogs and each item's own status", () => {
  it("reads an item file's stamps as Loomwright's /backlog does", () => {
    expect(itemStatusOf("## Status: pending\n\n## Status: done\n- **Brief:** x")).toBe("done");
    expect(itemStatusOf("## Status: done_with_escalation — ABANDONED (superseded)")).toBe("abandoned");
    expect(itemStatusOf("## Status: done_with_escalation\n- owed: x")).toBe("done");
    expect(itemStatusOf("## Status: done (PR #3, merge abc)")).toBe("done");
    expect(itemStatusOf("## Status: ready")).toBe("open");
    expect(itemStatusOf("## Status: pending — after 03")).toBe("open");
    expect(itemStatusOf("## Status: pending-review")).toBe("unknown");
    // The FIRST line decides when nothing is done: a later pending does not reopen a parked item.
    expect(itemStatusOf("## Status: parked (owner has no Copilot access)\n\n## Status: pending")).toBe("parked");
    expect(itemStatusOf("## Status: brief-shipped\n- **Brief:** x")).toBe("brief_shipped");
    expect(itemStatusOf("## Status: proposed")).toBe("proposed");
    expect(itemStatusOf("## Status: operator-run")).toBe("unknown");
    expect(itemStatusOf("# no status")).toBeNull();
    // A done stamp quoted inside a closed code fence is an example, not a stamp; an unclosed fence still counts.
    expect(itemStatusOf("## Status: pending\n```\n## Status: done\n```\n")).toBe("open");
    expect(itemStatusOf("## Status: pending\n```\n## Status: done\n")).toBe("done");
  });

  it("reads a parked item's merge or split target, in Loomwright's parse", () => {
    expect(ownItemStatus("## Status: parked (merged with 07 into `08-x.md`)")).toEqual({ parkedInto: "08-x.md" });
    // Loomwright (18.3.0 to 18.7.1) needs a word between `(merged` and `into`, so this form is not followed there (nor here).
    expect(ownItemStatus("## Status: parked (merged into `08-x.md`)")).toEqual({ status: "parked" });
    expect(ownItemStatus("## Status: parked (split 2026-11-02 into 39e-a, 39f-b)")).toEqual({ parkedInto: "39e-a" });
    expect(ownItemStatus("## Status: parked (merged with 07 into 11-y)")).toEqual({ parkedInto: "11-y" });
    expect(ownItemStatus("## Status: parked (owner has no access)")).toEqual({ status: "parked" });
  });

  it("follows a parked item to its target, says parked when the target is gone, and unknown on a cycle", () => {
    repo({
      ...META,
      ".supervisor/requirements/msf/01-a.md": "# a\n## Status: parked (merged with 07 into `08-b`)\n",
      ".supervisor/requirements/msf/08-b.md": "# b\n## Status: pending\n\n## Status: done\n",
      ".supervisor/requirements/msf/02-c.md": "# c\n## Status: parked (split 2026-11-02 into msf/09-gone)\n",
      ".supervisor/requirements/msf/03-d.md": "# d\n## Status: parked (merged with x into 04-e)\n",
      ".supervisor/requirements/msf/04-e.md": "# e\n## Status: parked (merged with y into 03-d)\n",
      ".supervisor/requirements/msf/05-f.md": "# f\n## Status: parked (merged with z into `other/10-g.md`)\n",
      ".supervisor/requirements/other/10-g.md": "# g\n## Status: ready\n",
    });
    const read = readAutomateHistory(ws, 0, 50, readMetaBranch(ws));
    const msf = read.ok ? read.plans.find((p) => p.path === ".supervisor/requirements/msf") : undefined;
    expect(msf?.items.map((i) => [i.path.slice(i.path.lastIndexOf("/") + 1), i.status])).toEqual([
      ["01-a.md", "done"],
      ["02-c.md", "parked"],
      ["03-d.md", "unknown"],
      ["04-e.md", "unknown"],
      ["05-f.md", "open"],
      ["08-b.md", "done"],
    ]);
  });

  it("leaves out what Loomwright never counts as an item: overviews, notes, READMEs and operator-run work", () => {
    repo({
      ...META,
      ".supervisor/requirements/twin/00-overview.md": "# overview\n",
      ".supervisor/requirements/twin/01-a.md": "# a\n## Status: pending\n",
      ".supervisor/requirements/twin/README.md": "# readme\n",
      ".supervisor/requirements/twin/operator-run/01-walk.md": "# walk\n## Status: pending\n",
      ".supervisor/requirements/operator-run/02-x.md": "# x\n## Status: pending\n",
    });
    const read = readAutomateHistory(ws, 0, 50, readMetaBranch(ws));
    const folders = read.ok ? read.plans.filter((p) => p.kind === "folder") : [];
    expect(folders.map((p) => [p.path, p.items.map((i) => i.path.slice(i.path.lastIndexOf("/") + 1))])).toEqual([[".supervisor/requirements/twin", ["01-a.md"]]]);
  });

  it("lists a folder with no plan doc as a folder backlog (never proposed/), its items' own status from the meta branch", () => {
    repo({
      ...META,
      ".supervisor/requirements/archive-approved/01-a.md": "# a\n## Status: pending\n",
      ".supervisor/requirements/archive-approved/02-b.md": "# b\n## Status: pending\n\n## Status: done\n",
      ".supervisor/requirements/archive-approved/_notes.md": "# not an item\n",
      ".supervisor/requirements/proposed/automate-x--draft.md": "# a draft\n",
    });
    const read = readAutomateHistory(ws, 0, 50, readMetaBranch(ws));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const folders = read.plans.filter((p) => p.kind === "folder");
    expect(folders.map((p) => [p.path, p.title, p.origin, p.items.map((i) => [i.path.slice(i.path.lastIndexOf("/") + 1), i.status])])).toEqual([
      [".supervisor/requirements/archive-approved", "archive-approved", "meta", [["01-a.md", "open"], ["02-b.md", "done"]]],
    ]);
    expect(folders[0]?.runs).toEqual([]);
    // A plan doc's items carry their own status too: A's file on the meta branch is stamped done.
    expect(read.plans.find((p) => p.title === "The set")?.items.map((i) => i.status)).toEqual(["done", "done"]);
  });

  it("ties a folder backlog to a run whose source is that folder", () => {
    repo({
      ...META,
      ".supervisor/requirements/work/01-x.md": "# x\n## Status: pending\n",
      ".supervisor/automate/automate-2026-11-01-000000.md": runFile("work", "done", "folder .supervisor/requirements/work/", ["- [x] .supervisor/requirements/other/01.md"]),
    });
    const read = readAutomateHistory(ws, 0, 50, readMetaBranch(ws));
    const work = read.ok ? read.plans.find((p) => p.path === ".supervisor/requirements/work") : undefined;
    // Its source names the folder; META's paused run also queues `work/01-x.md`. Both are on it, newest first.
    expect(work?.runs.map((r) => r.run_id)).toEqual(["automate-2026-11-30-080000", "automate-2026-11-01-000000"]);
  });
});

describe("lc-9: readRunDetail", () => {
  it("answers one run from the meta branch with its config, current block and whole Progress timeline", () => {
    repo(META);
    const read = readRunDetail(ws, "automate-2026-12-01-100000", readMetaBranch(ws));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.detail.run).toMatchObject({ run_id: "automate-2026-12-01-100000", origin: "meta", status: "done" });
    expect(read.detail.meta).toMatchObject({ branch: "loomwright-meta" });
    expect(read.detail.config).toEqual(["mode: safe"]);
    expect(read.detail.progress).toEqual([
      { at: "2026-12-01T10:00:00Z", text: `closeout ${PR(11)}: stamped — ${A}` },
      { at: "2026-12-01T11:00:00Z", text: `closeout ${PR(12)}: stamped — ${B}` },
    ]);
    expect(read.detail.progress_cut).toBe(0);
    expect(read.detail.run.items[0]?.brief).toBe(".supervisor/jobs/done/2026-12-01-a-first.md");
  });

  it("prefers the checkout's file, keeps the newest 1000 Progress lines and says how many it cut", () => {
    repo(META);
    const many = Array.from({ length: 1005 }, (_, i) => `- 2026-12-01T10:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z step ${i}`);
    put(ws, ".supervisor/automate/automate-2026-12-01-100000.md", runFile("own", "running", "folder x", ["- [ ] x/01.md"], many));
    const read = readRunDetail(ws, "automate-2026-12-01-100000", readMetaBranch(ws));
    expect(read.ok && [read.detail.run.origin, read.detail.meta, read.detail.progress.length, read.detail.progress_cut, read.detail.progress[0]?.text]).toEqual(["checkout", null, 1000, 5, "step 5"]);
  });

  it("is not_found for a run no file holds, and invalid_input for an id that is no run id", () => {
    repo(META);
    expect(readRunDetail(ws, "automate-2000-01-01-000000", readMetaBranch(ws))).toMatchObject({ ok: false, error: "not_found" });
    expect(readRunDetail(ws, "automate-2026-12-01-100000.supervisor-result", readMetaBranch(ws))).toMatchObject({ ok: false, error: "not_found" });
    expect(readRunDetail(ws, "../etc/passwd", readMetaBranch(ws))).toMatchObject({ ok: false, error: "invalid_input" });
  });
});
