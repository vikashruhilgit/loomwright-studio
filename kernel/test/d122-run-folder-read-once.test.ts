// D122: the kernel reads an unchanged run file once. Live, 2026-12-16 04:23–04:31Z (kernel pid 12570), 40 of 90
// `studio status` calls timed out at 5 s while the main thread sat in `readFileSync` and `lstatSync` over
// `<checkout>/.supervisor/automate/*.md`. A replay on a copy of the owner's data dir and checkouts counted 503
// `readRunState` calls in 120 s, about 4 per 1 s tick (the unattended update check, and the Manager stop wake's
// `activeRunId` and `resumeComing`), each reading and parsing every run file again. These tests pin that several
// consumers in one tick read each run file's text once, and that a changed file is still read on the next call.
import { closeSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ text: [] as string[], opened: [] as string[], at: new Map<unknown, string>() }));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const path = (p: unknown): string => (typeof p === "string" ? p : String(p));
  return {
    ...fs,
    readFileSync: ((p: unknown, ...rest: unknown[]) => {
      const opened = reads.at.get(p);
      reads.text.push(opened ?? path(p));
      // Opened for its text, not for its title.
      if (opened !== undefined) reads.opened.splice(reads.opened.lastIndexOf(opened), 1);
      return (fs.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof fs.readFileSync,
    openSync: ((p: unknown, ...rest: unknown[]) => {
      const fd = (fs.openSync as (...a: unknown[]) => unknown)(p, ...rest);
      reads.opened.push(path(p));
      reads.at.set(fd, path(p));
      return fd;
    }) as typeof fs.openSync,
  };
});

const { readActiveRunState } = await import("../src/automate/retired-runs.js");
const { activeRunId } = await import("../src/automate/question-routing.js");
const { updateCheck } = await import("../src/loomwright/plugin-update.js");
const { cachedRunFileNames, readRunState } = await import("../src/automate/run-state.js");
const { toolEnv } = await import("./fixtures/loomwright-run-files/harness.js");

type Env = ReturnType<typeof toolEnv>;
let env: Env;
let dir: string;

const RUNS = ["automate-2026-12-01-000001", "automate-2026-12-02-000002", "automate-2026-12-03-000003"] as const;
const runText = (title: string, status: string): string => `# Automate Run: ${title}\n\n## Status: ${status}\n`;

/** The run files' texts read since the last reset (`readFileSync` on a run-folder `.md`). */
const textReads = (): string[] => reads.text.filter((p) => p.startsWith(dir) && p.endsWith(".md"));
/** The run-folder files opened for their title (`head`). */
const opens = (): string[] => reads.opened.filter((p) => p.startsWith(dir));
const reset = (): void => {
  reads.text.length = 0;
  reads.opened.length = 0;
};

beforeEach(() => {
  env = toolEnv();
  dir = join(env.checkout, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  // Two done runs and the running one, a sidecar with no run-file title, and a symlink: as the owner's folders hold.
  writeFileSync(join(dir, `${RUNS[0]}.md`), runText("one", "done"));
  writeFileSync(join(dir, `${RUNS[1]}.md`), runText("two", "done"));
  writeFileSync(join(dir, `${RUNS[2]}.md`), runText("three", "running"));
  writeFileSync(join(dir, `${RUNS[2]}.supervisor-result.md`), "# Supervisor result\n");
  symlinkSync(join(dir, `${RUNS[0]}.md`), join(dir, "linked.md"));
  reset();
});

afterEach(() => {
  env.close();
});

describe("D122: an unchanged run file is read once", () => {
  it("the timer consumers of one tick read each run file's text once, not once each (the 2026-12-16 stall)", () => {
    // One tick's consumers, as the replay found them: the stop wake's activeRunId (three times per stop), the
    // unattended update check, and a plain state read.
    const ids = [activeRunId(env.store, env.checkout), activeRunId(env.store, env.checkout), activeRunId(env.store, env.checkout)];
    const check = updateCheck(env.store, [{ id: 1, path: env.checkout }]);
    const state = readActiveRunState(env.store, env.checkout);

    expect(ids).toEqual([RUNS[2], RUNS[2], RUNS[2]]);
    expect(check.blockers).toEqual([]);
    expect(state.ok && state.runs.map((r) => `${r.run_id} ${r.status}`)).toEqual([`${RUNS[0]} done`, `${RUNS[1]} done`, `${RUNS[2]} running`]);
    // Five consumers, three run files: three reads in all. Before D122, fifteen (and twenty title opens).
    expect(textReads().sort()).toEqual(RUNS.map((r) => join(dir, `${r}.md`)).sort());
    expect(opens()).toHaveLength(4);
  });

  it("a run file Loomwright rewrites in place is read again at once, even at the same size and modification time", () => {
    const path = join(dir, `${RUNS[2]}.md`);
    expect(activeRunId(env.store, env.checkout)).toBe(RUNS[2]);
    const before = statSync(path);
    // `running` → `paused ` keeps the size; the old mtime put back leaves only the change time to show it.
    const fd = openSync(path, "r+");
    writeSync(fd, runText("three", "paused "));
    closeSync(fd);
    utimesSync(path, before.atime, before.mtime);
    reset();

    const read = readRunState(env.checkout);
    expect(read.ok && read.runs.find((r) => r.run_id === RUNS[2])?.status).toBe("paused");
    expect(textReads()).toEqual([path]);
  });

  it("a run file replaced by rename, a new one and a removed one are each seen on the next call", () => {
    expect(readRunState(env.checkout).ok).toBe(true);
    const tmp = join(dir, "tmp.partial");
    writeFileSync(tmp, runText("one again", "done"));
    renameSync(tmp, join(dir, `${RUNS[0]}.md`));
    writeFileSync(join(dir, "automate-2026-12-04-000004.md"), runText("four", "paused"));
    rmSync(join(dir, `${RUNS[1]}.md`));
    reset();

    const read = readRunState(env.checkout);
    expect(read.ok && read.runs.map((r) => `${r.run_id} ${r.title}`)).toEqual([`${RUNS[0]} one again`, `${RUNS[2]} three`, "automate-2026-12-04-000004 four"]);
    expect(textReads().sort()).toEqual([join(dir, `${RUNS[0]}.md`), join(dir, "automate-2026-12-04-000004.md")].sort());
  });

  it("a failed read is still answered on every call, never kept as no runs", () => {
    writeFileSync(join(dir, "not a run id.md"), runText("bad", "running"));
    expect(readRunState(env.checkout)).toEqual({ ok: false, reason: "run_file_name_unusable" });
    expect(readRunState(env.checkout)).toEqual({ ok: false, reason: "run_file_name_unusable" });
    rmSync(join(dir, "not a run id.md"));
    expect(readRunState(env.checkout).ok).toBe(true);
  });

  it("a run shared between calls can't be changed by one caller", () => {
    writeFileSync(join(dir, `${RUNS[0]}.md`), `${runText("one", "done")}\n## Current\n- item: a.md | status: merged | pr: none | branch: b\n`);
    const read = readRunState(env.checkout);
    if (!read.ok) throw new Error("expected a read");
    const current = read.runs.find((r) => r.run_id === RUNS[0])?.current;
    expect(current?.item).toBe("a.md");
    expect(Object.isFrozen(current)).toBe(true);
    expect(() => {
      (current as { item: string }).item = "changed.md";
    }).toThrow(TypeError);
    const again = readRunState(env.checkout);
    expect(again.ok && again.runs.find((r) => r.run_id === RUNS[0])?.current?.item).toBe("a.md");
  });
  it("a removed file leaves the cache even while another file fails the read closed", () => {
    expect(readRunState(env.checkout).ok).toBe(true);
    expect(cachedRunFileNames(env.checkout)).toContain(`${RUNS[1]}.md`);
    // A file the loop returns early on, kept in the folder, and a run file removed beside it.
    writeFileSync(join(dir, "not a run id.md"), runText("bad", "running"));
    rmSync(join(dir, `${RUNS[1]}.md`));
    expect(readRunState(env.checkout)).toEqual({ ok: false, reason: "run_file_name_unusable" });
    expect(readRunState(env.checkout)).toEqual({ ok: false, reason: "run_file_name_unusable" });
    expect(cachedRunFileNames(env.checkout)).not.toContain(`${RUNS[1]}.md`);
  });
  it("a run folder read every tick outlives 64 newer folders read once: the least recently read goes first", () => {
    const root = mkdtempSync(join(tmpdir(), "d122-lru-"));
    try {
      expect(readRunState(env.checkout).ok).toBe(true);
      reset();
      const others: string[] = [];
      for (let i = 0; i < 64; i++) {
        const other = join(root, `c${i}`);
        mkdirSync(join(other, ".supervisor", "automate"), { recursive: true });
        writeFileSync(join(other, ".supervisor", "automate", `${RUNS[0]}.md`), runText(`other ${i}`, "done"));
        others.push(other);
        // One tick: a folder never seen before, and the owner's checkout read again.
        expect(readRunState(other).ok).toBe(true);
        expect(readRunState(env.checkout).ok).toBe(true);
      }
      // 65 folders for 64 places: the oldest folder read once is dropped, never the one read every tick, so its run
      // files were not read again on any tick (first-seen eviction dropped it and read all three again).
      expect(textReads()).toEqual([]);
      expect(cachedRunFileNames(env.checkout)).toContain(`${RUNS[2]}.md`);
      expect(cachedRunFileNames(others[0] as string)).toEqual([]);
      expect(cachedRunFileNames(others[63] as string)).toEqual([`${RUNS[0]}.md`]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
