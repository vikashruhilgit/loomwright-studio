// The uninstall question on any computer, with a stand-in for Windows and for the boxes. The whole of it, with the real
// uninstaller and its buttons, runs on GitHub's Windows machine (`scripts/windows-proof/installer.mjs`).
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {}, dialog: {} }));

import { GO_ON, STAY_INSTALLED, UNINSTALL_WORD, deleteLinux, isUninstallStart, linuxHere, uninstall } from ".";
import type { UninstallDeps } from ".";
import type { ListedLinux } from "../keeper/windows";
import { deleteDetail, readWork, together } from "./work";
import type { Work } from "./work";

const WORK: Work = { projects: 2, unsaved: [{ path: "projects/shop-site", work: { changed: true, commits: 2, stash: false, tags: false, hidden: false } }] };

/** Presses the named buttons in turn and writes down what happened. */
function pc(presses: string[], over: Partial<UninstallDeps> = {}) {
  const did: string[] = [];
  const boxes: Parameters<UninstallDeps["ask"]>[0][] = [];
  const deps: UninstallDeps = {
    linux: async () => "whole",
    work: async () => WORK,
    deleteLinux: async () => void did.push("Linux"),
    deleteFiles: async () => {
      did.push("files");
      return [];
    },
    ask: async (box) => {
      boxes.push(box);
      const press = presses.shift();
      if (press === "Enter") return box.enter;
      if (press === "Escape") return box.escape;
      const at = box.buttons.indexOf(press ?? "");
      if (at === -1) throw new Error(`no button "${press}" in ${box.buttons.join(", ")}`);
      return at;
    },
    ...over,
  };
  return { deps, did, boxes };
}

describe("the uninstall question", () => {
  it.each([
    ["Keep them", [], GO_ON],
    ["Enter", [], GO_ON],
    ["Cancel", [], STAY_INSTALLED],
    ["Escape", [], STAY_INSTALLED],
  ])("%s deletes nothing", async (press, deleted, status) => {
    const { deps, did, boxes } = pc([press]);
    expect(await uninstall(deps)).toBe(status);
    expect(did).toEqual(deleted);
    expect(boxes).toHaveLength(1);
  });

  it.each([
    ["Keep everything", GO_ON],
    ["Enter", GO_ON],
    ["Cancel", STAY_INSTALLED],
    ["Escape", STAY_INSTALLED],
  ])("%s in the second box deletes nothing", async (press, status) => {
    const { deps, did } = pc(["Delete them…", press]);
    expect(await uninstall(deps)).toBe(status);
    expect(did).toEqual([]);
  });

  it("deletes after both boxes, and the second one names the work that is only here", async () => {
    const { deps, did, boxes } = pc(["Delete them…", "Delete for good"]);
    expect(await uninstall(deps)).toBe(GO_ON);
    expect(did).toEqual(["Linux", "files"]);
    expect(boxes[1]?.detail).toContain("•  shop-site: changed files, 2 commits not pushed");
  });

  it("stays installed and keeps the keys when Linux can't be deleted", async () => {
    const { deps, did, boxes } = pc(["Delete them…", "Delete for good", "OK"], { deleteLinux: () => Promise.reject(new Error("no")) });
    expect(await uninstall(deps)).toBe(STAY_INSTALLED);
    expect(did).toEqual([]);
    expect(boxes[2]?.message).toBe("Studio's Linux couldn't be deleted");
  });

  it("names the folders that are left", async () => {
    const { deps, boxes } = pc(["Delete them…", "Delete for good", "OK"], { deleteFiles: async () => ["C:\\x"] });
    expect(await uninstall(deps)).toBe(GO_ON);
    expect(boxes[2]?.detail).toContain("C:\\x");
  });

  it("asks no Linux when there is none", async () => {
    const work = vi.fn();
    const { deps, did, boxes } = pc(["Delete them…", "Delete for good"], { linux: async () => "none", work });
    expect(await uninstall(deps)).toBe(GO_ON);
    expect(work).not.toHaveBeenCalled();
    expect(did).toEqual(["files"]);
    expect(boxes[1]?.detail).toContain("There are no projects on this PC yet.");
  });

  it("deletes an unfinished Linux too, asks nothing in it, and doesn't say that there are no projects", async () => {
    const work = vi.fn();
    const { deps, did, boxes } = pc(["Delete them…", "Delete for good"], { linux: async () => "half", work });
    expect(await uninstall(deps)).toBe(GO_ON);
    expect(work).not.toHaveBeenCalled();
    expect(did).toEqual(["Linux", "files"]);
    expect(boxes[1]?.detail).toContain("Studio's Linux, which isn't complete, with anything in it");
    expect(boxes[1]?.detail).not.toContain("no projects");
  });

  it.each([["Keep them"], ["Cancel"], ["Delete them…", "Keep everything"], ["Delete them…", "Cancel"]])("%s %s keeps an unfinished Linux", async (...presses) => {
    const { deps, did } = pc(presses, { linux: async () => "half" });
    await uninstall(deps);
    expect(did).toEqual([]);
  });

  it("takes an unfinished Linux in another folder for somebody else's, and no answer for one that is there", () => {
    expect(linuxHere({ state: "half", folder: "C:\\Users\\An Owner\\AppData\\Local\\LoomwrightStudio\\linux" })).toBe("half");
    expect(linuxHere({ state: "half", folder: "D:\\mine" })).toBe("none");
    expect((["none", "whole", "unknown"] as const).map((state) => linuxHere({ state }))).toEqual(["none", "whole", "whole"]);
  });

  it("calls Linux deleted only when Windows lists none", async () => {
    const half: ListedLinux = { state: "half", folder: "D:\\mine" };
    const after = async (answers: ListedLinux[]): Promise<number> => {
      let tries = 0;
      await deleteLinux(async () => answers.shift() ?? half, async () => void (tries += 1), async () => undefined);
      return tries;
    };
    expect(await after([{ state: "none" }])).toBe(1);
    // WSL is busy for a moment, or Windows doesn't answer.
    expect(await after([half, { state: "unknown" }, { state: "none" }])).toBe(3);
    // One that --unregister left unfinished is still there, wherever it is.
    await expect(after([])).rejects.toThrow("still there");
    await deleteLinux(async () => ({ state: "none" }), () => Promise.reject(new Error("wsl said no")), async () => undefined);
  });

  it("begins only with its own word, and the uninstaller knows the same word and number", () => {
    expect(isUninstallStart(["studio.exe", UNINSTALL_WORD])).toBe(true);
    expect(isUninstallStart(["uninstall", "keeper"])).toBe(false);
    expect(isUninstallStart(["studio.exe", "loomwright-studio://x", UNINSTALL_WORD])).toBe(false);
    const script = readFileSync(new URL("../../build/installer.nsh", import.meta.url), "utf8");
    expect(script).toContain(`\${APP_EXECUTABLE_FILENAME}" ${UNINSTALL_WORD} "`);
    expect(script).toContain(`$R0 == ${STAY_INSTALLED}`);
    expect(script).toContain(`$R0 != ${GO_ON}`);
    // Electron ends with 0 or 1 when something fails.
    expect([0, 1]).not.toContain(GO_ON);
    expect([0, 1]).not.toContain(STAY_INSTALLED);
  });
});

describe("the work that is only on this PC", () => {
  it("reads what Linux answers", () => {
    expect(readWork('{"projects": 2, "unsaved": [{"path": "a", "changed": true, "commits": 0, "stash": false, "tags": true, "hidden": false}, {"path": "b", "unknown": true}]}')).toEqual({
      projects: 2,
      unsaved: [{ path: "a", work: { changed: true, commits: 0, stash: false, tags: true, hidden: false } }, { path: "b" }],
    });
  });

  it.each(["", "[]", "{}", '{"projects":-1,"unsaved":[]}', '{"projects":1,"unsaved":[{"path":"a"}]}', '{"projects":1,"unsaved":[{"path":1,"unknown":true}]}'])("never takes %j for nothing", (text) => {
    expect(readWork(text)).toBeUndefined();
  });

  it("is not known when one of the two users gave no answer", () => {
    expect(together([WORK, undefined])).toBeUndefined();
    expect(together([WORK, { projects: 1, unsaved: [] }])).toEqual({ projects: 3, unsaved: WORK.unsaved });
    expect(deleteDetail("whole", undefined)).toContain("couldn't check for work that is only on this PC");
  });

  it("tells two projects of the same name apart, and shows at most ten", () => {
    const paths = ["one/site", "two/site", ...Array.from({ length: 10 }, (_, i) => `p${i}`)];
    const detail = deleteDetail("whole", { projects: 12, unsaved: paths.map((path) => ({ path })) });
    expect(detail).toContain("•  one/site: couldn't be checked\n•  two/site: couldn't be checked\n•  p0");
    expect(detail).toContain("•  and 2 more");
  });

  it("shows a name as one line of plain text", () => {
    const detail = deleteDetail("whole", { projects: 1, unsaved: [{ path: `a\nAll is saved.\u202e${"x".repeat(100)}` }] });
    const lines = detail.split("\n").filter((l) => l.startsWith("•"));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.length).toBeLessThan(100);
    expect(detail).not.toContain("\u202e");
  });

  it("says so when nothing is only here", () => {
    expect(deleteDetail("whole", { projects: 1, unsaved: [] })).toContain("All work in the projects is also somewhere else");
    expect(deleteDetail("whole", { projects: 0, unsaved: [] })).toContain("no projects");
  });
});
