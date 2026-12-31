// @vitest-environment jsdom
/// <reference types="node" />
// The Edit form (D198) against a scripted bridge: prefilled, only what changed is sent, the kernel's confirm shown in its
// own words, a change made elsewhere never lost or overwritten, and what stays fixed for Wright and a Manager.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentEditResponse, RosterEntry } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { MANAGER_NEEDS, MODES_NARROW_TO_WIDE, atLimitBody, changesBetween, changesBody, fieldKey, formOf, rebase, startOf, whenText, withFittingEffort } from "./edit";
import { BROWSER_LIMITS, siteOf } from "./browser";
import { navigation } from "../../shell/navigation";
import { EditCrewMember } from "./EditCrewMember";
import { TeamView } from "./TeamView";

// Finding controls by role over the whole form is slow in jsdom, more so on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

const HERE = dirname(fileURLToPath(import.meta.url));
const kernel = (file: string): string => readFileSync(resolve(HERE, "../../../../kernel/src", file), "utf8");

const VALUES: AgentEditResponse["values"] = {
  model: "sonnet",
  effort: "medium",
  limits: { tokens_per_day: null, sessions_at_once: 2, delegation_depth: null },
  display_name: "Mason",
  avatar: { shape: "fish", hue: "crew-teal" },
  persona: "Plain and brief.",
  duties: ["Review each PR", "Summarise findings"],
  boundaries: ["Comment only"],
  permission_mode: "default",
  tool_policy: { allowedTools: ["Read", "Grep"], allowedBashPrefixes: ["gh pr view"] },
  never: ["git_push", "gh_pr_review"],
  workspaces: ["/code/site"],
  browser: null,
};
const OPENED: AgentEditResponse = { id: "mason", version: "v1", values: VALUES, role: { state: "written", file: "/d/memory/mason/role.md" }, manages: [] };
const WRIGHT_OPENED: AgentEditResponse = { id: "wright", version: "w1", values: { model: "opus", effort: null, limits: VALUES.limits, browser: null }, role: null, manages: [] };

const row = (o: Partial<RosterEntry> & Pick<RosterEntry, "id" | "display_name">): RosterEntry => ({
  avatar: { shape: "fish", hue: "crew-teal" },
  status: "active",
  created_by: "owner",
  approval_id: null,
  model: "sonnet",
  effort: null,
  settings_error: null,
  tokens_today: 0,
  tokens_per_day: null,
  sessions_running: 0,
  sessions_at_once: null,
  ...o,
});
const model = (value: string, display_name: string, effort: string[]) => ({ value, resolved: null, display_name, description: "", effort });
const DETECT = { in_use: "cli-login", models: { "cli-login": { status: "ok", read_at: "t", rows: [model("sonnet", "Sonnet", ["low", "medium", "high"]), model("haiku", "Haiku", [])] } } };

interface Started {
  readonly fake: FakeBridge;
  opened: AgentEditResponse;
}

async function openEdit(name = "Mason", opened: AgentEditResponse = OPENED, running = 0): Promise<Started> {
  const fake = fakeBridge();
  const started: Started = { fake, opened };
  fake.route("GET /agents", () => ok({ agents: [row({ id: "wright", display_name: "Wright" }), row({ id: "mason", display_name: "Mason", sessions_running: running })] }));
  fake.route("GET /approvals", () => ok({ approvals: [] }));
  fake.route("GET /messages", () => ok({ messages: [] }));
  fake.route("GET /sessions", () => ok({ sessions: [] }));
  fake.route("GET /detect", () => ok(DETECT));
  fake.route("GET /workspaces", () => ok({ workspaces: [{ id: 1, path: "/code/site", repo: "o/site" }, { id: 2, path: "/code/api", repo: "o/api" }] }));
  fake.route("GET /agents/:id/edit", () => ok(started.opened));
  render(<TeamView api={fake.bridge} registry={createCommandRegistry()} />);
  fireEvent.click((await screen.findAllByTestId("team-card")).find((c) => within(c).queryByText(name, { selector: ".card-name" }) !== null) as HTMLElement);
  fireEvent.click(within(await screen.findByTestId("team-inspector")).getByRole("button", { name: "Edit" }));
  await screen.findByRole("form", { name: `Edit ${name}` });
  await waitFor(() => expect((screen.getByTestId("team-model") as HTMLSelectElement).tagName).toBe("SELECT"));
  return started;
}

const set = (label: string, value: string): void => void fireEvent.change(screen.getByLabelText(label), { target: { value } });
const rows = (): string[] => screen.queryAllByTestId("team-change").map((r) => r.textContent ?? "");
const button = (name: string): HTMLButtonElement => screen.getByRole("button", { name }) as HTMLButtonElement;
const saves = (s: Started) => s.fake.requestsTo("POST /agents/:id/edit").map((r) => r.req.body);
const refuse = (body: Record<string, unknown>, status = 409) => ({ ok: false as const, status, body: { error: "x", ...body } });

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

describe("the Edit form (D198)", () => {
  it("opens prefilled with nothing to save, lists each change with Undo, and sends only what changed", async () => {
    const s = await openEdit();
    s.fake.route("POST /agents/:id/edit", () => ok({ id: "mason", fields: ["effort"], changed: true }));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Mason");
    expect((screen.getByLabelText("Duties") as HTMLTextAreaElement).value).toBe("Review each PR\nSummarise findings");
    expect(screen.queryByLabelText("Id")).toBeNull();
    expect(button("Save").disabled).toBe(true);
    set("Effort", "high");
    set("Tokens per day", "200000");
    set("Persona", "Warm.");
    expect(rows()).toEqual(["PersonaUndonew wording", "EffortUndomedium → high", "Tokens per dayUndono limit → 200,000"]);
    expect(screen.getByText("Was medium")).toBeTruthy();
    fireEvent.click(button("Undo Persona"));
    expect(rows()).toHaveLength(2);
    fireEvent.click(button("Save"));
    const inspector = await screen.findByTestId("team-inspector");
    expect(within(inspector).getByTestId("team-insp-notice").textContent).toBe("Saved 2 changes. Used from Mason's next session. A playbook's run keeps the playbook's own model.");
    expect(saves(s)).toEqual([{ version: "v1", changes: { effort: "high", limits: { tokens_per_day: 200000 } } }]);
  });

  it("shows what happens at a token number once there is one, and sends the choice only when it changed (D327)", async () => {
    const at_limit = { tokens_per_day: null, browser_tokens: null };
    const s = await openEdit("Mason", { ...OPENED, at_limit });
    s.fake.route("POST /agents/:id/edit", () => ok({ id: "mason", fields: [], changed: true }));
    expect(screen.queryByTestId("at-limit")).toBeNull();
    set("Tokens per day", "200000");
    // A first number starts at telling, which is what the kernel does with it, so there is nothing more to list.
    expect((screen.getByLabelText("Tell me and go on") as HTMLInputElement).checked).toBe(true);
    expect(rows()).toHaveLength(1);
    fireEvent.click(screen.getByLabelText("Finish this one, then wait for me"));
    expect(rows()[1]).toBe("At its tokens per dayUndonothing → Finish this one, then wait for me");
    fireEvent.click(button("Save"));
    await screen.findByTestId("team-inspector");
    expect(saves(s)).toEqual([{ version: "v1", changes: { limits: { tokens_per_day: 200000 } }, at_limit: { tokens_per_day: "wait" } }]);
  });

  it("opens a number from before with what it does today", () => {
    const values = { ...VALUES, limits: { ...VALUES.limits, tokens_per_day: 5 } };
    const was = formOf("mason", values, { tokens_per_day: null, browser_tokens: null });
    expect(was.atLimit).toBe("wait");
    expect(changesBody(was, { ...was, atLimit: "tell" })).toEqual({});
    expect(atLimitBody(was, { ...was, atLimit: "tell" })).toEqual({ at_limit: { tokens_per_day: "tell" } });
    expect(changesBody(was, { ...was, tokensPerDay: "9" })).toEqual({ limits: { tokens_per_day: 9 } });
  });

  it("says under the Model menu why no other AI is there, with the way to AI providers (D210)", async () => {
    await openEdit();
    const model = within(await screen.findByRole("form", { name: "Edit Mason" })).getByRole("group", { name: "Model" });
    expect(model.textContent).toContain("Crew run on Claude only.");
    expect(within(model).getByRole("link", { name: "See AI providers" }).getAttribute("href")).toBe("#/settings/ai-providers");
  });

  it("asks before it gives more, in the kernel's words, and saves only with the kernel's confirm", async () => {
    const s = await openEdit();
    s.fake.route("POST /agents/:id/edit", (req) =>
      (req.body as { confirm?: string }).confirm === "c1" ? ok({ id: "mason", fields: [], changed: true }) : refuse({ error: "confirm_required", message: "m", confirm: "c1", gains: [{ field: "workspaces", text: "Can work in /code/api" }] }),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "o/api · /code/api" }));
    set("Effort", "high");
    expect(rows()[1]).toBe("WorkspacesUndoadded /code/apiGives Mason more");
    fireEvent.click(button("Save…"));
    const dialog = await screen.findByRole("dialog", { name: "Give Mason more than it has today?" });
    expect(within(dialog).getByTestId("team-gains").textContent).toBe("Can work in /code/apiWorkspaces");
    expect(dialog.textContent).toContain("1 other change is saved with this.");
    fireEvent.click(within(dialog).getByRole("button", { name: /Cancel/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(rows()).toHaveLength(2);
    fireEvent.click(button("Save…"));
    fireEvent.click(await screen.findByRole("button", { name: "Give and save" }));
    await screen.findByTestId("team-inspector");
    expect(saves(s).map((b) => (b as { confirm?: string }).confirm)).toEqual([undefined, undefined, "c1"]);
  });

  it("keeps the owner's changes when the settings changed elsewhere, and shows them against the new ones", async () => {
    const s = await openEdit();
    s.fake.route("POST /agents/:id/edit", () => refuse({ error: "changed", message: "m" }));
    set("Effort", "high");
    fireEvent.click(button("Save"));
    expect((await screen.findByTestId("team-edit-stale")).textContent).toContain("Not saved: Mason's settings changed while you were editing. Your changes are still here.");
    expect(button("Save").disabled).toBe(true);
    s.opened = { ...OPENED, version: "v2", values: { ...VALUES, effort: "low", permission_mode: "plan" } };
    fireEvent.click(button("Load the new settings"));
    await waitFor(() => expect(rows()).toEqual(["EffortUndolow → high"]));
    expect((screen.getByTestId("team-permission-mode") as HTMLSelectElement).value).toBe("plan");
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves(s)[1]).toEqual({ version: "v2", changes: { effort: "high" } }));
  });

  it("names the field of a refusal and keeps the form; a bad limit is said at the field and never sent", async () => {
    const s = await openEdit();
    s.fake.route("POST /agents/:id/edit", () => refuse({ error: "invalid_input", message: "<b>must</b> not be blank", field: "display_name" }, 400));
    set("Name", "");
    fireEvent.click(button("Save"));
    expect((await screen.findByTestId("team-edit-error")).textContent).toBe("Name: <b>must</b> not be blank. Nothing was saved.");
    expect(screen.getByLabelText("Name").getAttribute("aria-invalid")).toBe("true");
    set("Tokens per day", "lots");
    expect(screen.getByText("A whole number, 1 or more")).toBeTruthy();
    expect(button("Save").disabled).toBe(true);
  });

  it("clears a level the new model doesn't take, as a listed change", async () => {
    await openEdit();
    fireEvent.change(screen.getByTestId("team-model"), { target: { value: "haiku" } });
    // The form's own change has no Undo: Haiku takes no level.
    expect(rows()).toEqual(["ModelUndosonnet → haiku", "Effortmedium → the model's default"]);
    // Typing past a listed model on the way to another loses nothing.
    fireEvent.change(screen.getByTestId("team-model"), { target: { value: "\u0000other" } });
    fireEvent.change(screen.getByTestId("team-model-other"), { target: { value: "haiku" } });
    fireEvent.change(screen.getByTestId("team-model-other"), { target: { value: "haiku-2" } });
    expect(rows()).toEqual(["ModelUndosonnet → haiku-2"]);
  });

  it("keeps focus in the form: on the heading once loaded, and on the next Undo or the list's title after one", async () => {
    await openEdit();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: /Edit Mason/ }));
    set("Name", "Mace");
    set("Persona", "Warm.");
    button("Undo Name").focus();
    fireEvent.click(button("Undo Name"));
    expect(document.activeElement).toBe(button("Undo Persona"));
    fireEvent.click(button("Undo Persona"));
    expect(document.activeElement?.textContent).toBe("No changes yet");
  });

  it("shows wording also changed elsewhere before it is replaced", async () => {
    const s = await openEdit();
    s.fake.route("POST /agents/:id/edit", () => refuse({ error: "changed", message: "m" }));
    set("Persona", "Mine.");
    fireEvent.click(button("Save"));
    await screen.findByTestId("team-edit-stale");
    s.opened = { ...OPENED, version: "v2", values: { ...VALUES, persona: "Rewritten <b>there</b>." } };
    fireEvent.click(button("Load the new settings"));
    expect((await screen.findByTestId("team-change-elsewhere")).textContent).toBe("Also changed elsewhere, to: Rewritten <b>there</b>. Saving replaces that.");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: /Edit Mason/ }));
    fireEvent.click(button("Undo Persona"));
    expect((screen.getByLabelText("Persona") as HTMLTextAreaElement).value).toBe("Rewritten <b>there</b>.");
  });

  /** The next save answers only when told to. */
  function slowSave(s: Started, after: AgentEditResponse): () => Promise<void> {
    let answer!: () => void;
    const slow = new Promise<void>((r) => (answer = r));
    const request = s.fake.bridge.request.bind(s.fake.bridge);
    vi.spyOn(s.fake.bridge, "request").mockImplementation((async (...args: Parameters<typeof request>) => {
      if ((args[0] as { method: string }).method === "POST") await slow;
      return request(...args);
    }) as typeof request);
    s.fake.route("POST /agents/:id/edit", () => ok({ id: "mason", fields: [], changed: true }));
    return async () => {
      s.opened = after;
      await act(async () => answer());
    };
  }

  it("can't be left while a save is on its way, and keeps what is typed meanwhile, in the same field too", async () => {
    const s = await openEdit();
    const answer = slowSave(s, { ...OPENED, version: "v2", values: { ...VALUES, persona: "Mine.", effort: "high" } });
    set("Persona", "Mine.");
    set("Effort", "high");
    fireEvent.click(button("Save"));
    expect((screen.getByRole("button", { name: /Cancel/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Escape" });
    expect(screen.getByRole("form", { name: "Edit Mason" })).toBeTruthy();
    const persona = screen.getByLabelText("Persona") as HTMLTextAreaElement;
    persona.focus();
    set("Persona", "Mine. More.");
    set("Effort", "medium");
    await answer();
    // The saved text is the owner's own, never "changed elsewhere"; going back to medium is a change again.
    await waitFor(() => expect(rows()).toEqual(["PersonaUndonew wording", "EffortUndohigh → medium"]));
    expect(document.activeElement).toBe(persona);
    expect(screen.getByTestId("team-edit-done").textContent).toBe("Saved 2 changes. What you changed since is not saved yet.");
    fireEvent.click(button("Undo Persona"));
    expect(persona.value).toBe("Mine.");
  });

  it("keeps an undo that is all the owner did while it saved", async () => {
    const s = await openEdit();
    const answer = slowSave(s, { ...OPENED, version: "v2", values: { ...VALUES, persona: "Mine." } });
    set("Persona", "Mine.");
    fireEvent.click(button("Save"));
    fireEvent.click(button("Undo Persona"));
    await answer();
    await waitFor(() => expect(rows()).toEqual(["PersonaUndonew wording"]));
    expect((screen.getByLabelText("Persona") as HTMLTextAreaElement).value).toBe("Plain and brief.");
    // Undoing that too leaves nothing unsaved, and the line says no more than that.
    fireEvent.click(button("Undo Persona"));
    expect((screen.getByLabelText("Persona") as HTMLTextAreaElement).value).toBe("Mine.");
    expect(screen.getByTestId("team-edit-done").textContent).toBe("Saved 1 change.");
  });

  it("never calls the owner's own saved text a change made elsewhere, even when reading it back failed", async () => {
    const s = await openEdit();
    const answer = slowSave(s, { ...OPENED, version: "v2", values: { ...VALUES, persona: "Mine." } });
    s.fake.route("GET /agents/:id/edit", () => refuse({ error: "settings_invalid", message: "not JSON" }));
    set("Persona", "Mine.");
    fireEvent.click(button("Save"));
    set("Persona", "Mine. More.");
    await answer();
    expect((await screen.findByText(/Not JSON/)).closest("[role=alert]")?.textContent).toContain("Saved 1 change.");
    s.fake.route("GET /agents/:id/edit", () => ok(s.opened));
    fireEvent.click(button("Try again"));
    await waitFor(() => expect(screen.queryByText(/Not JSON/)).toBeNull());
    expect(screen.queryByTestId("team-edit-stale")).toBeNull();
    expect(rows()).toEqual(["PersonaUndonew wording"]);
    expect(screen.queryByTestId("team-change-elsewhere")).toBeNull();
  });

  it("keeps the changes when the owner leaves and comes back, and opens again once a save sent before that lands", async () => {
    const stop = navigation.install();
    try {
      const s = await openEdit();
      const answer = slowSave(s, { ...OPENED, version: "v2", values: { ...VALUES, effort: "high" } });
      set("Effort", "high");
      fireEvent.click(button("Save"));
      cleanup();
      render(<EditCrewMember api={s.fake.bridge} agent={row({ id: "mason", display_name: "Mason" })} crew={[]} onCancel={vi.fn()} onSaved={vi.fn()} />);
      expect(rows()).toEqual(["EffortUndomedium → high"]);
      await answer();
      await waitFor(() => expect((screen.getByLabelText("Effort") as HTMLSelectElement).value).toBe("high"));
      expect(rows()).toEqual([]);
    } finally {
      stop();
    }
  });

  it("leaves a form opened afresh alone when an older save's answer arrives", async () => {
    const stop = navigation.install();
    try {
      const s = await openEdit();
      const answer = slowSave(s, { ...OPENED, version: "v2", values: { ...VALUES, persona: "Mine." } });
      set("Persona", "Mine.");
      fireEvent.click(button("Save"));
      const again = () => render(<EditCrewMember api={s.fake.bridge} agent={row({ id: "mason", display_name: "Mason" })} crew={[]} onCancel={vi.fn()} onSaved={vi.fn()} />);
      cleanup();
      again();
      fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
      cleanup();
      again();
      expect(((await screen.findByLabelText("Persona")) as HTMLTextAreaElement).value).toBe("Plain and brief.");
      await answer();
      expect(rows()).toEqual([]);
    } finally {
      stop();
    }
  });

  it("says a refusal even after a failed re-read of kept changes, at the field and in the footer", async () => {
    const stop = navigation.install();
    try {
      const s = await openEdit();
      set("Persona", "Mine.");
      cleanup();
      s.fake.route("GET /agents/:id/edit", () => refuse({ error: "settings_invalid", message: "not JSON" }));
      render(<EditCrewMember api={s.fake.bridge} agent={row({ id: "mason", display_name: "Mason" })} crew={[]} onCancel={vi.fn()} onSaved={vi.fn()} />);
      expect(await screen.findByText(/Not JSON/)).toBeTruthy();
      s.fake.route("POST /agents/:id/edit", () => refuse({ error: "invalid_input", message: "too long", field: "persona" }, 400));
      fireEvent.click(button("Save"));
      expect((await screen.findByTestId("team-edit-error")).textContent).toBe("Persona: too long. Nothing was saved.");
      expect(screen.queryByText(/Not JSON/)).toBeNull();
      expect(screen.getByLabelText("Persona").getAttribute("aria-invalid")).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    } finally {
      stop();
    }
  });

  it("offers Try again when the settings can't be read", async () => {
    const s = await openEdit();
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
    s.fake.route("GET /agents/:id/edit", () => refuse({ error: "settings_invalid", message: "not JSON" }));
    fireEvent.click(within(await screen.findByTestId("team-inspector")).getByRole("button", { name: "Edit" }));
    expect((await screen.findByTestId("team-edit-failed")).textContent).toContain("Not JSON.");
    s.fake.route("GET /agents/:id/edit", () => ok(OPENED));
    fireEvent.click(button("Try again"));
    expect(await screen.findByRole("form", { name: "Edit Mason" })).toBeTruthy();
  });

  it("does not offer the wording of a role.md the owner edited", async () => {
    await openEdit("Mason", { ...OPENED, role: { state: "edited", file: "/d/memory/mason/role.md" } });
    expect(screen.getByTestId("team-edit-role-kept").textContent).toContain("This form won't write over your version.");
    for (const label of ["Persona", "Duties", "Boundaries"]) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.getByLabelText("Name")).toBeTruthy();
  });

  it("holds a Manager's project and what its runs need, and says why", async () => {
    await openEdit("Mason", { ...OPENED, values: { ...VALUES, never: ["git_push"] }, manages: [{ path: "/code/site", repo: "o/site" }] });
    expect((screen.getByRole("checkbox", { name: /^o\/site/ }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("Mason manages o/site. Pick another Manager on the project's Settings first.")).toBeTruthy();
    fireEvent.click(screen.getByTestId("team-choose-tools"));
    const picker = await screen.findByTestId("team-tool-picker");
    const box = (name: string) => within(picker).getByRole("checkbox", { name }) as HTMLInputElement;
    expect(box("gh_pr_create").disabled).toBe(true);
    // One it already has can still be taken off.
    expect(box("git_push").disabled).toBe(false);
  });

  it("offers Wright's model, effort and limits only, and says why the rest is fixed", async () => {
    const s = await openEdit("Wright", WRIGHT_OPENED);
    s.fake.route("POST /agents/:id/edit", () => ok({ id: "wright", fields: [], changed: true }));
    for (const label of ["Name", "Hue", "Persona", "Permission mode"]) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.queryByTestId("team-choose-tools")).toBeNull();
    expect(screen.getByTestId("team-edit-fixed").textContent).toContain("config/agents/wright.json");
    set("Requests in a row", "3");
    fireEvent.click(button("Save"));
    await waitFor(() => expect(s.fake.requestsTo("POST /agents/:id/edit")[0]?.req).toMatchObject({ params: { id: "wright" }, body: { version: "w1", changes: { limits: { delegation_depth: 3 } } } }));
  });

  it("turns the browser on with the suggested limits, asks first, and sends the whole of it (D230)", async () => {
    const s = await openEdit();
    s.fake.route("POST /agents/:id/edit", (req) =>
      (req.body as { confirm?: string }).confirm === "c1"
        ? ok({ id: "mason", fields: ["browser"], changed: true })
        : refuse({ error: "confirm_required", message: "m", confirm: "c1", gains: [{ field: "browser", text: "Read any public page that allows it" }, { field: "browser", text: "Use up to 25 pages" }] }),
    );
    expect((within(screen.getByTestId("team-browser")).getByRole("radio", { name: "Off" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByTestId("team-browser-limits")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Public pages" }));
    expect(screen.getByTestId("team-browser-limits").textContent).toContain("Suggested: 150,000, not saved");
    expect(rows()).toEqual(["BrowserUndoOff → Public pagesGives Mason more", "Model for web pagesUndonot set → Same as Mason", "Pages for one taskUndonot set → 25", "Tokens for one taskUndonot set → 150,000", "Seconds between pagesUndonot set → 5", "Minutes for one taskUndonot set → 30"]);
    set("Pages", "0");
    expect(screen.getByTestId("team-browser-problem").textContent).toBe("Each limit needs a whole number above zero.");
    expect(button("Save…").disabled).toBe(true);
    set("Pages", "20");
    fireEvent.click(button("Save…"));
    expect(within(await screen.findByTestId("team-gains")).getAllByRole("listitem").map((l) => l.textContent)).toHaveLength(2);
    expect(screen.getByRole("dialog").textContent).toContain("From its next browser task, Mason can do all of this.");
    fireEvent.click(button("Give and save"));
    await screen.findByTestId("team-inspector");
    expect(saves(s)[1]).toEqual({ version: "v1", confirm: "c1", changes: { browser: { access: "public", model: "same", limits: { pages: 20, tokens: 150_000, pause_seconds: 5, minutes: 30 } } } });
  });

  it("lets the owner pick in whose chats it may write, asks first, and says what it can't promise (D273)", async () => {
    const s = await openEdit();
    s.fake.route("POST /agents/:id/edit", (req) =>
      (req.body as { confirm?: string }).confirm === "c1"
        ? ok({ id: "mason", fields: ["other_chats"], changed: true })
        : refuse({ error: "confirm_required", message: "m", confirm: "c1", gains: [{ field: "other_chats", text: "See the names of Wright's chats" }] }),
    );
    const part = within(screen.getByTestId("team-other-chats"));
    const pick = (name: string): void => void fireEvent.click(part.getByRole("radio", { name }));
    expect((part.getByRole("radio", { name: "Off" }) as HTMLInputElement).checked).toBe(true);
    // Both limits are on the form before anything is turned on.
    expect(screen.getByTestId("team-other-chats").textContent).toContain("sees the names of those chats, which are often the first line you wrote, but not what is in them. The answer it gets can hold private things from that chat.");
    pick("Only in the chats of");
    expect(screen.getByTestId("team-browser-problem").textContent).toBe("Tick at least one agent, or pick Off.");
    expect(button("Save…").disabled).toBe(true);
    // Itself is not offered.
    expect(part.queryByRole("checkbox", { name: "Mason" })).toBeNull();
    fireEvent.click(part.getByRole("checkbox", { name: "Wright" }));
    expect(rows()).toEqual(["Writing in other chatsUndoOff → Only Wright'sGives Mason more"]);
    // The ticks are kept behind Off, and Off again is no change.
    pick("Off");
    expect(rows()).toEqual([]);
    pick("In every chat");
    expect(rows()).toEqual(["Writing in other chatsUndoOff → In every chatGives Mason more"]);
    pick("Only in the chats of");
    fireEvent.click(button("Save…"));
    expect((await screen.findByTestId("team-gains")).textContent).toBe("See the names of Wright's chatsWriting in other chats");
    fireEvent.click(button("Give and save"));
    await screen.findByTestId("team-inspector");
    expect(saves(s)[1]).toEqual({ version: "v1", confirm: "c1", changes: { other_chats: { access: "only", agents: ["wright"] } } });
  });

  it("starts Wright at every chat, and less needs no second yes (D273)", async () => {
    await openEdit("Wright", WRIGHT_OPENED);
    const part = within(screen.getByTestId("team-other-chats"));
    expect((part.getByRole("radio", { name: "In every chat" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(part.getByRole("radio", { name: "Off" }));
    expect(rows()).toEqual(["Writing in other chatsUndoIn every chat → Off"]);
    expect(button("Save").disabled).toBe(false);
  });

  it("takes sites as the owner types them, and won't save without one", async () => {
    await openEdit();
    fireEvent.click(screen.getByRole("radio", { name: "Only these sites" }));
    expect(screen.getByTestId("team-browser-problem").textContent).toBe("Add at least one site first.");
    const add = (site: string): void => {
      set("Add a site", site);
      fireEvent.keyDown(screen.getByLabelText("Add a site"), { key: "Enter" });
    };
    add("not a site");
    expect(screen.getByText("Type a site such as nodejs.org.")).toBeTruthy();
    add("https://www.NodeJS.org/en/docs");
    add("nodejs.org");
    add("mdn.test");
    expect(within(screen.getByTestId("team-browser-sites")).getAllByRole("button", { name: /^Remove/ })).toHaveLength(2);
    expect(rows()[1]).toBe("SitesUndoadded nodejs.org, mdn.test");
    fireEvent.click(button("Remove nodejs.org"));
    expect(document.activeElement).toBe(screen.getByLabelText("Add a site"));
    expect(button("Save…").disabled).toBe(false);
  });

  it("warns about Haiku, whoever chose it", async () => {
    await openEdit();
    fireEvent.click(screen.getByRole("radio", { name: "Public pages" }));
    expect(screen.queryByTestId("team-browser-haiku")).toBeNull();
    set("Model", "haiku");
    expect(screen.getByTestId("team-browser-haiku").textContent).toMatch(/^Mason runs on Haiku/);
    fireEvent.click(screen.getByRole("radio", { name: "A model I choose" }));
    // It starts on Sonnet, the safer one.
    expect((screen.getByTestId("team-browser-own") as HTMLSelectElement).value).toBe("sonnet");
    expect(screen.queryByTestId("team-browser-haiku")).toBeNull();
    expect(rows()).toContain("Model for web pagesUndonot set → Sonnet");
    set("Model for web pages", "haiku");
    expect(screen.getByTestId("team-browser-haiku").textContent).toMatch(/^Haiku is the easiest to fool/);
    fireEvent.click(screen.getByRole("radio", { name: "Ask me each time" }));
    expect(screen.queryByTestId("team-browser-haiku")).toBeNull();
  });

  it("Escape in a picker closes the picker; Escape in the form leaves it, back to the inspector, and forgets the changes", async () => {
    await openEdit();
    set("Name", "Mace");
    fireEvent.click(screen.getByTestId("team-pick-shape"));
    await screen.findByRole("dialog");
    await act(async () => void fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(rows()).toHaveLength(1);
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Escape" });
    fireEvent.click(within(await screen.findByTestId("team-inspector")).getByRole("button", { name: "Edit" }));
    await screen.findByRole("form", { name: "Edit Mason" });
    expect(rows()).toEqual([]);
  });
});

describe("the browser's part of the form (D230)", () => {
  const limits = { pages: 25, tokens: 150_000, pause_seconds: 5, minutes: 30 };
  const on = formOf("mason", { ...VALUES, browser: { access: "sites", sites: ["a.test"], model: { use: "opus" }, limits } });
  it("turning it off lists one change, keeps the rest saved, and gives nothing", () => {
    const off = { ...on, browserAccess: "off" as const, browserPages: "9" };
    expect(changesBetween(on, off).map((c) => [c.label, c.from, c.to, c.more])).toEqual([["Browser", "Only these sites", "Off", false]]);
    expect(changesBody(on, off)).toEqual({ browser: { access: "off", sites: ["a.test"], model: { use: "opus" }, limits } });
  });
  it("says what gives more: a site added, or public pages; not one taken away, a model or a limit", () => {
    const more = (patch: Partial<typeof on>) => changesBetween(on, { ...on, ...patch }).map((c) => c.more);
    expect(more({ browserSites: "a.test\nb.test" })).toEqual([true]);
    expect(more({ browserAccess: "public" })).toEqual([true]);
    expect(more({ browserModel: "ask", browserPages: "900" })).toEqual([false, false]);
    expect(more({ browserSites: "" })).toEqual([false]);
  });
  it("names the model for web pages as the form does, before and after", () => {
    const models = [{ ...model("opus", "Opus", []), resolved: "claude-opus-5-6" }, { ...model("sonnet", "Sonnet", []), resolved: "claude-sonnet-5" }];
    expect(changesBetween(on, { ...on, browserModel: "use:sonnet", model: "opus" }, models).map((c) => [c.label, c.from, c.to])).toEqual([["Model", "sonnet", "opus"], ["Model for web pages", "Opus 5.6", "Sonnet 5"]]);
    expect(changesBetween(on, { ...on, browserModel: "use:" }, models).map((c) => c.to)).toEqual(["none picked"]);
  });
  it("reads a site from what is typed", () => {
    expect(["nodejs.org", " https://WWW.nodejs.org/x?y ", "docs.a.test:8443", "nodejs", "127.0.0.1", "a b.test", "ftp://a.test", ""].map(siteOf)).toEqual(["nodejs.org", "nodejs.org", "docs.a.test", undefined, undefined, undefined, undefined, undefined]);
  });
  it("mirrors the kernel's upper limits and names every field it can refuse", () => {
    const max = /BROWSER_LIMIT_MAX[^{]*\{([^}]*)\}/.exec(kernel("browser/settings.ts"))?.[1] ?? "";
    expect(Object.fromEntries([...max.matchAll(/(\w+): ([\d_]+)/g)].map((m) => [m[1], Number(m[2]?.replaceAll("_", ""))]))).toEqual(Object.fromEntries(BROWSER_LIMITS.map((l) => [l.wire, l.max])));
    expect(["browser", "browser.sites.0", "browser.model", "browser.limits", "browser.limits.minutes"].map(fieldKey)).toEqual(["browserAccess", "browserSites", "browserModel", "browserAccess", "browserMinutes"]);
  });
});

describe("the form's model", () => {
  const was = formOf("mason", VALUES);
  it("sends nothing for the same values in another order, and each list as a whole when it changed", () => {
    expect(changesBody(was, { ...was, allowedTools: "Grep Read", workspaces: "/code/site\n" })).toEqual({});
    expect(changesBody(was, { ...was, allowedTools: "Read", hue: "crew-sky", effort: "", sessionsAtOnce: "" })).toEqual({
      avatar: { shape: "fish", hue: "crew-sky" },
      effort: null,
      tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: ["gh pr view"] },
      limits: { sessions_at_once: null },
    });
  });
  it("lists a saved effort no session can use as cleared", () => {
    const old = formOf("mason", { ...VALUES, effort: "turbo" });
    expect(changesBetween(old, startOf(old)).map((c) => [c.from, c.to])).toEqual([["turbo", "the model's default"]]);
  });
  it("rebases: a field the owner didn't touch takes the new value", () => {
    const fresh = { ...was, model: "haiku", displayName: "Other" };
    expect(rebase(was, { ...was, displayName: "Mace" }, fresh)).toEqual({ form: { ...fresh, displayName: "Mace" }, elsewhere: {} });
  });
  it("rebases a list both sides changed as additions and removals, never undoing the other side's", () => {
    const mine = { ...was, allowedTools: "Read, Edit", never: ["gh_pr_review"], workspaces: "/code/site\n/code/api" };
    const fresh = { ...was, allowedTools: "Read, Grep, WebFetch", never: ["git_push", "gh_pr_review", "mcp_write"], workspaces: "/code/docs" };
    const { form, elsewhere } = rebase(was, mine, fresh);
    expect(form).toMatchObject({ allowedTools: "Read, WebFetch, Edit", never: ["gh_pr_review", "mcp_write"], workspaces: "/code/docs\n/code/api" });
    expect(elsewhere).toEqual({});
  });
  it("rebases wording both sides changed as the owner's, and keeps the other text to show", () => {
    expect(rebase(was, { ...was, persona: "Mine." }, { ...was, persona: "Theirs." })).toEqual({ form: { ...was, persona: "Mine." }, elsewhere: { persona: "Theirs." } });
    expect(rebase(was, { ...was, persona: "Same." }, { ...was, persona: "Same." }).elsewhere).toEqual({});
  });
  it("drops a picked level the model doesn't take, but leaves a pair as it was opened", () => {
    const takes = (m: string) => m !== "haiku";
    expect(withFittingEffort(was, { ...was, model: "haiku" }, takes).effort).toBe("");
    expect(withFittingEffort({ ...was, model: "haiku" }, { ...was, model: "haiku" }, takes).effort).toBe("medium");
  });
  it("says when it applies", () => {
    const change = (patch: Partial<typeof was>) => changesBetween(was, { ...was, ...patch });
    expect(whenText("Mason", change({ displayName: "M" }), 1)).toBe("Shown everywhere as soon as you save.");
    expect(whenText("Mason", change({ persona: "M" }), 0)).toBe("Used from Mason's next session.");
    expect(whenText("Mason", change({ persona: "M" }), 1)).toBe("Mason's running session keeps what it started with. The next one uses these.");
    expect(whenText("Mason", change({ persona: "M" }), 2)).toBe("Mason's running sessions keep what they started with. The next one uses these.");
  });
  it("says the browser's part applies to the next task, also in a session that runs", () => {
    expect(whenText("Mason", changesBetween(was, { ...was, browserAccess: "public", browserPages: "9" }), 1)).toBe("Used from Mason's next browser task.");
  });
  it("knows the kernel's field names", () => {
    expect(["limits.tokens_per_day", "tool_policy.allowedTools", "tool_policy.never.0", "odd", undefined].map(fieldKey)).toEqual(["tokensPerDay", "allowedTools", "never", undefined, undefined]);
  });
  it("mirrors the kernel's mode ranks and what a Manager's runs need", () => {
    const ranks = /MODE_RANK[^{]*\{([^}]*)\}/.exec(kernel("agents/edit.ts"))?.[1] ?? "";
    expect([...ranks.matchAll(/(\w+): (\d)/g)].sort((a, b) => Number(a[2]) - Number(b[2])).map((m) => m[1])).toEqual(MODES_NARROW_TO_WIDE);
    const needs = /PAGE_RUN_NEEDS[^[]*\[\] = Object\.freeze\(\[([^\]]*)\]/.exec(kernel("loomwright/project-crew.ts"))?.[1] ?? "";
    expect([...needs.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual(MANAGER_NEEDS);
  });
});
