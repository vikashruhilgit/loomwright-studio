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
import { PathListSetting, entryProblem, linesOf, listProblem, listSourceWords, usePathListRead } from "./PathListSetting";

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

function Harness({ fake, listKey, merges }: { readonly fake: FakeBridge; readonly listKey: PathListKey; readonly merges?: boolean }) {
  return <PathListSetting api={fake.bridge} workspace={5} polled={usePathListRead(fake.bridge, 5, 10_000, listKey)} listKey={listKey} merges={merges} />;
}
const mount = (fake: FakeBridge, key: PathListKey, merges?: boolean) => render(<Harness fake={fake} listKey={key} merges={merges} />);
/** Opens the row's box; it opens by itself only while it holds unsaved text. */
const open = async (key: PathListKey) => fireEvent.click(await screen.findByTestId(`${ID[key]}-edit`));
const box = (key: PathListKey) => screen.getByTestId(`${ID[key]}-value`) as HTMLTextAreaElement;
const saveButton = (key: PathListKey) => screen.getByTestId(`${ID[key]}-save`) as HTMLButtonElement;

describe("the risk path list", () => {
  it("unset: says Loomwright's built-in check, what still always waits, and fills in nothing", async () => {
    mount(kernel("risk_paths", available([], "default")), "risk_paths");
    expect((await screen.findByTestId("loomwright-settings-risk-source")).textContent).toBe("Not set: Loomwright's built-in check.");
    expect(screen.getByTestId("loomwright-settings-risk-help").textContent).toBe("With no list, Loomwright's own check decides which PRs wait for you.");
    expect(screen.queryByTestId("loomwright-settings-risk-value")).toBeNull();
    expect(screen.getByTestId("loomwright-settings-risk-edit").textContent).toBe("Add entries");
    const about = document.getElementById(screen.getByTestId("loomwright-settings-risk-about").getAttribute("aria-controls") ?? "")?.textContent;
    expect(about).toMatch(/flags changes to skills, agents, commands or hooks, words such as token, and changes over 400 lines/);
    expect(about).toMatch(/Protected files always wait for you, whatever the list says: test and lint setups, guard scripts/);
    expect(about).toContain("Only you can set this list. Wright and the Manager can only suggest one.");
    expect(about).toContain("Loomwright keeps this for acme/widgets");
    await open("risk_paths");
    expect(box("risk_paths").value).toBe("");
    expect(screen.getByRole("textbox", { name: "One path per line" })).toBeTruthy();
    expect(screen.getByTestId("loomwright-settings-risk-example").textContent).toContain(".github/workflows/  hooks/  agents/  commands/  command-parts/  scripts/guard-*");
    expect(saveButton("risk_paths").disabled).toBe(true);
  });

  it("closed: shows the first three entries and how many more, and opens on Edit", async () => {
    mount(kernel("risk_paths", available(["hooks/", "agents/", "commands/", "a/", "b/"], "profile")), "risk_paths");
    expect((await screen.findByTestId("loomwright-settings-risk-entries")).textContent).toBe("hooks/, agents/, commands/, and 2 more");
    const edit = screen.getByTestId("loomwright-settings-risk-edit");
    expect([edit.textContent, edit.getAttribute("aria-expanded")]).toEqual(["Edit 5 entries", "false"]);
    fireEvent.click(edit);
    expect([edit.textContent, edit.getAttribute("aria-expanded")]).toEqual(["Close", "true"]);
    expect(box("risk_paths").value.split("\n")).toHaveLength(5);
    fireEvent.click(edit);
    expect(screen.queryByTestId("loomwright-settings-risk-value")).toBeNull();
  });

  it("stays open while it holds unsaved text, and Undo drops that text", async () => {
    mount(kernel("risk_paths", available(["hooks/"], "profile")), "risk_paths");
    await open("risk_paths");
    fireEvent.change(box("risk_paths"), { target: { value: "hooks/\nagents/" } });
    // No way to fold it away until it is saved or undone.
    expect(screen.queryByTestId("loomwright-settings-risk-edit")).toBeNull();
    fireEvent.click(screen.getByTestId("loomwright-settings-risk-undo"));
    expect(screen.queryByTestId("loomwright-settings-risk-value")).toBeNull();
    expect(screen.getByTestId("loomwright-settings-risk-entries").textContent).toBe("hooks/");
  });

  it("says it only matters when Loomwright merges, where the owner merges", async () => {
    mount(kernel("risk_paths", available(["hooks/"], "profile")), "risk_paths", false);
    expect((await screen.findByTestId("loomwright-settings-risk-help")).textContent).toBe("Only matters when Loomwright merges.");
    cleanup();
    mount(kernel("risk_paths", available(["hooks/"], "profile")), "risk_paths", true);
    expect((await screen.findByTestId("loomwright-settings-risk-help")).textContent).toBe("A PR that changes one of these waits for you.");
  });

  it("saves the owner's list only on Save, one entry per line, then shows where it came from", async () => {
    const fake = kernel("risk_paths", available([], "default"));
    fake.route(`PUT ${ROUTE.risk_paths}`, (req) => {
      fake.state.sent.push(req.body);
      fake.state.view = available((req.body as { value: string[] }).value, "profile");
      return ok({ ok: true, risk_paths: fake.state.view });
    });
    mount(fake, "risk_paths");
    await open("risk_paths");
    fireEvent.change(box("risk_paths"), { target: { value: " hooks/ \n\nscripts/guard-*\n" } });
    expect(fake.state.sent).toEqual([]);
    expect(screen.getByTestId("loomwright-settings-risk-unsaved").textContent).toBe("Not saved yet. It counts from the next time Loomwright checks a PR, including PRs already waiting.");
    fireEvent.click(saveButton("risk_paths"));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-risk").getAttribute("data-count")).toBe("2"));
    expect(fake.state.sent).toEqual([{ value: ["hooks/", "scripts/guard-*"] }]);
    expect(screen.getByTestId("loomwright-settings-risk").getAttribute("data-source")).toBe("profile");
    expect(screen.getByTestId("loomwright-settings-risk-saved").textContent).toBe("Saved. It counts from the next time Loomwright checks a PR, including PRs already waiting.");
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-risk-source").textContent).toBe("Set for this repo: 2 entries."));
  });

  it("names a bad entry and keeps Save off; nothing is sent", async () => {
    const fake = kernel("risk_paths", available([], "default"));
    fake.route(`PUT ${ROUTE.risk_paths}`, (req) => {
      fake.state.sent.push(req.body);
      return ok({ ok: true, risk_paths: fake.state.view });
    });
    mount(fake, "risk_paths");
    await open("risk_paths");
    fireEvent.change(box("risk_paths"), { target: { value: "hooks/\n../secrets" } });
    expect(screen.getByTestId("loomwright-settings-risk-invalid").textContent).toMatch(/"\.\.\/secrets" starts with \/, has \/\/ or has a \. or \.\. part/);
    expect(saveButton("risk_paths").disabled).toBe(true);
    expect(fake.state.sent).toEqual([]);
  });

  it("shows Loomwright's refusal in words, and the stored list stays", async () => {
    const fake = kernel("risk_paths", available(["hooks/"], "profile"));
    fake.route(`PUT ${ROUTE.risk_paths}`, () => refused(409, "refused", "Loomwright didn't save it: automation_profile_refused owner_only"));
    mount(fake, "risk_paths");
    await open("risk_paths");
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
    expect(screen.getByTestId("loomwright-settings-append-help").textContent).toBe("With no list, an item waits while a running lane lists the same file.");
    expect(screen.getByTestId("loomwright-settings-append").textContent).toMatch(/Any other shared file still makes an item wait\..*It counts only while each lane opens its own PR/);
    cleanup();
    mount(kernel("append_files", available(["loomwright/capabilities.json"], "profile")), "append_files");
    expect((await screen.findByTestId("loomwright-settings-append-source")).textContent).toBe("Set for this repo: 1 entry.");
    expect(screen.getByTestId("loomwright-settings-append-help").textContent).toBe("Two items that share only these files can still run side by side.");
  });

  it("refuses a pattern: append_files takes exact files only", async () => {
    mount(kernel("append_files", available([], "default")), "append_files");
    await open("append_files");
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
