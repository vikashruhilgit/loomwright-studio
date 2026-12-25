// @vitest-environment jsdom
// D172: the project's two path lists in Merging and lanes, Loomwright's owner-only keys `risk_paths` and `append_files`. Each
// says what the list does and what still always waits for the owner, says "Not set: Loomwright's built-in check" when
// unset and where a set value came from, names a bad entry before anything is sent, saves only on the owner's Save
// through its one route, shows Loomwright's refusal in words, shows the suggestion only as text (nothing filled in), and
// renders nothing at all on an install that doesn't declare the key. Before D172 they could be set only with
// Loomwright's `/setup automate`.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { PathListKey, PathListView } from "../../api/contract";
import { type FakeBridge, fakeBridge, ok } from "../../store/fake-bridge";
import { refused } from "./test-fixtures";
import { PathListSetting, entryProblem, linesOf, listProblem, listSourceWords } from "./PathListSetting";

afterEach(cleanup);

const ROUTE: Record<PathListKey, string> = { risk_paths: "/loomwright/workspaces/:id/risk-paths", append_files: "/loomwright/workspaces/:id/append-files" };
const ID: Record<PathListKey, string> = { risk_paths: "loomwright-settings-risk", append_files: "loomwright-settings-append" };

const available = (value: readonly string[], source: "profile" | "default"): PathListView => ({ state: "available", value, source, repo: "acme/widgets", advisory: null, plugin_version: "19.0.0" });

type Fake = FakeBridge & { state: { view: PathListView; sent: unknown[]; reads: number } };

function kernel(key: PathListKey, first: PathListView): Fake {
  const fake = fakeBridge() as Fake;
  fake.state = { view: first, sent: [], reads: 0 };
  fake.route(`GET ${ROUTE[key]}`, () => {
    fake.state.reads += 1;
    return ok({ workspace_id: 5, [key]: fake.state.view });
  });
  return fake;
}

const mount = (fake: FakeBridge, key: PathListKey) => render(<PathListSetting api={fake.bridge} workspace={5} pollMs={10_000} listKey={key} />);
const box = (key: PathListKey) => screen.getByTestId(`${ID[key]}-value`) as HTMLTextAreaElement;
const saveButton = (key: PathListKey) => screen.getByTestId(`${ID[key]}-save`) as HTMLButtonElement;

describe("the risk path list", () => {
  it("unset: says Loomwright's built-in check, what still always waits, and fills in nothing", async () => {
    mount(kernel("risk_paths", available([], "default")), "risk_paths");
    expect((await screen.findByTestId("loomwright-settings-risk-source")).textContent).toBe("Not set: Loomwright's built-in check.");
    expect(screen.getByTestId("loomwright-settings-risk-help").textContent).toMatch(/built-in check flags a PR that touches any skills\/, agents\/, commands\/ or hooks\/ path/);
    expect(screen.getByTestId("loomwright-settings-risk-always").textContent).toMatch(/still waits for you: test and lint configs, guard scripts, hooks\.json, CI workflows/);
    expect(box("risk_paths").value).toBe("");
    expect(screen.getByTestId("loomwright-settings-risk-example").textContent).toContain(".github/workflows/  hooks/  agents/  commands/  command-parts/  scripts/guard-*");
    expect(saveButton("risk_paths").disabled).toBe(true);
    const about = document.getElementById(screen.getByTestId("loomwright-settings-risk-about").getAttribute("aria-controls") ?? "");
    expect(about?.textContent).toContain("Loomwright refuses it from inside a run or lane");
    expect(about?.textContent).toContain("Loomwright keeps this for acme/widgets");
  });

  it("saves the owner's list only on Save, one entry per line, then shows where it came from", async () => {
    const fake = kernel("risk_paths", available([], "default"));
    fake.route(`PUT ${ROUTE.risk_paths}`, (req) => {
      fake.state.sent.push(req.body);
      fake.state.view = available((req.body as { value: string[] }).value, "profile");
      return ok({ ok: true, risk_paths: fake.state.view });
    });
    mount(fake, "risk_paths");
    await screen.findByTestId("loomwright-settings-risk-value");
    fireEvent.change(box("risk_paths"), { target: { value: " hooks/ \n\nscripts/guard-*\n" } });
    expect(fake.state.sent).toEqual([]);
    expect(screen.getByTestId("loomwright-settings-risk-unsaved").textContent).toBe("Not saved yet.");
    fireEvent.click(saveButton("risk_paths"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-risk").getAttribute("data-count")).toBe("2"));
    expect(fake.state.sent).toEqual([{ value: ["hooks/", "scripts/guard-*"] }]);
    expect(screen.getByTestId("loomwright-settings-risk").getAttribute("data-source")).toBe("profile");
    expect(screen.getByTestId("loomwright-settings-risk-saved").textContent).toBe("Saved by Loomwright. The merge gate uses it the next time it checks a PR.");
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-risk-source").textContent).toBe("Set for this repo: 2 entries."));
  });

  it("names a bad entry and keeps Save off; nothing is sent", async () => {
    const fake = kernel("risk_paths", available([], "default"));
    fake.route(`PUT ${ROUTE.risk_paths}`, (req) => {
      fake.state.sent.push(req.body);
      return ok({ ok: true, risk_paths: fake.state.view });
    });
    mount(fake, "risk_paths");
    await screen.findByTestId("loomwright-settings-risk-value");
    fireEvent.change(box("risk_paths"), { target: { value: "hooks/\n../secrets" } });
    expect(screen.getByTestId("loomwright-settings-risk-invalid").textContent).toMatch(/"\.\.\/secrets" starts with \/, has \/\/ or has a \. or \.\. part/);
    expect(saveButton("risk_paths").disabled).toBe(true);
    expect(fake.state.sent).toEqual([]);
  });

  it("shows Loomwright's refusal in words, and the stored list stays", async () => {
    const fake = kernel("risk_paths", available(["hooks/"], "profile"));
    fake.route(`PUT ${ROUTE.risk_paths}`, () => refused(409, "refused", "Loomwright didn't save it: automation_profile_refused owner_only"));
    mount(fake, "risk_paths");
    await screen.findByTestId("loomwright-settings-risk-value");
    expect(box("risk_paths").value).toBe("hooks/");
    fireEvent.change(box("risk_paths"), { target: { value: "agents/" } });
    fireEvent.click(saveButton("risk_paths"));
    expect((await screen.findByTestId("loomwright-settings-risk-problem")).textContent).toMatch(/owner_only/);
    expect(screen.getByTestId("loomwright-settings-risk").getAttribute("data-count")).toBe("1");
  });
});

describe("the append-only file list", () => {
  it("unset: says what an item does without a list; set: says it is the repo's own", async () => {
    mount(kernel("append_files", available([], "default")), "append_files");
    expect((await screen.findByTestId("loomwright-settings-append-source")).textContent).toBe("Not set: Loomwright's built-in check.");
    expect(screen.getByTestId("loomwright-settings-append-help").textContent).toBe("Without a list, an item waits while any running lane lists a file it lists.");
    expect(screen.getByTestId("loomwright-settings-append-always").textContent).toMatch(/Every other shared file still makes an item wait, and wave runs don't read this list/);
    cleanup();
    mount(kernel("append_files", available(["loomwright/capabilities.json"], "profile")), "append_files");
    expect((await screen.findByTestId("loomwright-settings-append-source")).textContent).toBe("Set for this repo: 1 entry.");
    expect(screen.getByTestId("loomwright-settings-append-help").textContent).toMatch(/two items that share only these files can run side by side/);
  });

  it("refuses a pattern: append_files takes exact files only", async () => {
    mount(kernel("append_files", available([], "default")), "append_files");
    await screen.findByTestId("loomwright-settings-append-value");
    fireEvent.change(box("append_files"), { target: { value: "scripts/guard-*" } });
    expect(screen.getByTestId("loomwright-settings-append-invalid").textContent).toMatch(/no \* or \?/);
    expect(saveButton("append_files").disabled).toBe(true);
  });
});

describe("either list on an install that doesn't take it", () => {
  it("renders nothing when the install doesn't declare the key", async () => {
    for (const key of ["risk_paths", "append_files"] as const) {
      const fake = kernel(key, { state: "undeclared", why: "This Loomwright (18.28.0) has no risk path list. Update Loomwright to set it here.", plugin_version: "18.28.0" });
      const { container } = mount(fake, key);
      await waitFor(() => expect(fake.state.reads).toBeGreaterThan(0));
      // the first answer lands, and the "Reading…" row it replaces goes with nothing in its place
      await waitFor(() => expect(screen.queryByTestId(`${ID[key]}-row`)).toBeNull());
      expect(container.textContent).toBe("");
      cleanup();
    }
  });

  it("an install that declares the key but can't read its profile shows why, and no box", async () => {
    mount(kernel("risk_paths", { state: "absent", why: "This Loomwright (19.0.0) can't read its automation profile: store unreadable.", plugin_version: "19.0.0" }), "risk_paths");
    expect((await screen.findByTestId("loomwright-settings-risk-why")).textContent).toMatch(/store unreadable/);
    expect(screen.queryByTestId("loomwright-settings-risk-value")).toBeNull();
  });
});

describe("the rules (pure)", () => {
  it("mirror Loomwright's: patterns for risk_paths, exact files for append_files, at most 100", () => {
    expect(linesOf(" a \n\n b\n")).toEqual(["a", "b"]);
    expect(entryProblem("risk_paths", "scripts/guard-*")).toBeNull();
    expect(entryProblem("append_files", "loomwright/docs/ARCHITECTURE_CONTRACTS.md")).toBeNull();
    expect(entryProblem("append_files", "docs/")).toMatch(/Name a file, not a folder/);
    expect(entryProblem("risk_paths", "/abs")).not.toBeNull();
    expect(entryProblem("risk_paths", "has space")).not.toBeNull();
    expect(listProblem("append_files", Array.from({ length: 101 }, (_, i) => `f${i}`))).toBe("Loomwright takes at most 100 entries; this list has 101.");
    expect(listSourceWords([], "profile")).toBe("Not set (cleared for this repo): Loomwright's built-in check.");
  });
});
