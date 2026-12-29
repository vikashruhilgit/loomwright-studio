// @vitest-environment jsdom
// The first start's last page (D267), against a kernel played here: the key is sent once and chosen, GitHub's connection
// brings the projects, and a copy shows how far it is. Never a real key, GitHub or kernel.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEY_PAGE } from "../../api/contract";
import type { ApiRequest, ApiResult, ProjectCopy, StudioBridge } from "../../api/contract";
import { fakeBridge } from "../../store/fake-bridge";
import { copyWords } from "../settings/ProjectCopies";
import { Accounts } from "./Accounts";

const KEY = `sk-ant-api03-${"made-up".repeat(12)}`;
const ok = (body: unknown, status = 200): ApiResult<unknown> => ({ ok: true, status, body });

let projects: ProjectCopy[];
let connected: boolean;
let keyInUse: boolean;
let refuse: Record<string, ApiResult<unknown>>;
let sent: ApiRequest[];

beforeEach(() => {
  projects = ["someone/studio-sandbox", "someone/garden-planner"].map((repo) => ({ repo, state: "none" }));
  connected = false;
  keyInUse = false;
  refuse = {};
  sent = [];
});
afterEach(cleanup);

function answer(request: ApiRequest): ApiResult<unknown> {
  sent.push(request);
  const route = `${request.method} ${request.path}`;
  if (refuse[route] !== undefined) return refuse[route];
  const repo = (request.body as { repo?: string } | undefined)?.repo;
  const put = (next: ProjectCopy): ApiResult<unknown> => ((projects = projects.map((p) => (p.repo === repo ? next : p))), ok({ project: next }, 202));
  switch (route) {
    case "GET /workspaces/copies":
      return ok({ connected, projects: connected ? projects : [] });
    case "POST /workspaces/copies":
      return put({ repo: repo ?? "", state: "copying", percent: 42, mb: 40 });
    case "POST /workspaces/copies/stop":
      return put({ repo: repo ?? "", state: "none" });
    case "GET /settings":
      return ok({
        provider: { id: keyInUse ? "api-key" : "subscription-token", account: null, health: { status: "missing" }, token_created_at: null },
        providers: [{ id: "api-key", account: null, health: { status: keyInUse ? "ok" : "missing" }, in_use: keyInUse }],
        provider_source: "default", pending_provider: null, data_dir: "/x", notifier: "none", loomwright: { ok: false, reason: "x" },
      });
    case "PUT /settings/api-key":
      return ok({ stored: true, health: { status: "ok" } });
    case "PUT /settings/auth-provider":
      return ok({ provider: "api-key", restarting: true }, 202);
    case "GET /connectors":
      return ok({ connectors: connected ? [{ id: 1, kind: "github", status: "connected", method: "app" }] : [], mcp_connections: [] });
    default:
      return ok({});
  }
}

async function open(): Promise<{ readonly bridge: ReturnType<typeof fakeBridge>; readonly done: ReturnType<typeof vi.fn>; readonly opened: string[] }> {
  const bridge = fakeBridge();
  const opened: string[] = [];
  const api: StudioBridge = { ...bridge.bridge, request: (async (request: ApiRequest) => answer(request)) as StudioBridge["request"], openExternal: async (url: string) => (opened.push(url), true) };
  const done = vi.fn();
  await act(async () => void render(<Accounts api={api} onDone={done} />));
  return { bridge, done, opened };
}
const row = (name: string): HTMLElement => screen.getByText(name, { selector: "strong" }).closest("li") as HTMLElement;
const puts = (): ApiRequest[] => sent.filter((r) => r.method !== "GET");

describe("the accounts", () => {
  it("sends a key once, empties the field, and runs the sessions on it", async () => {
    const { opened } = await open();
    fireEvent.click(screen.getByRole("button", { name: "Get a key" }));
    expect(opened).toEqual([KEY_PAGE]);
    const field = screen.getByLabelText<HTMLInputElement>("API key");
    fireEvent.change(field, { target: { value: ` ${KEY} ` } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(field.value).toBe("");
    await waitFor(() => expect(within(row("Claude")).getByText("Key saved")).toBeTruthy());
    expect(puts()).toEqual([
      { method: "PUT", path: "/settings/api-key", body: { key: KEY } },
      { method: "PUT", path: "/settings/auth-provider", body: { provider: "api-key" } },
    ]);
  });

  it("says why a key wasn't saved, and keeps the field", async () => {
    await open();
    refuse["PUT /settings/api-key"] = { ok: false, status: 400, body: { error: "invalid_key" } };
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "hello" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(screen.getByRole("alert").textContent).toContain("isn't a whole API key");
    expect(puts()).toHaveLength(1);
    expect(screen.getByLabelText("API key")).toBeTruthy();
  });

  it("can all wait, and says a key that is there already", async () => {
    keyInUse = true;
    const { done } = await open();
    await waitFor(() => expect(within(row("Claude")).getByText("Key saved")).toBeTruthy());
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Choose" }).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Do this later" }));
    expect(done).toHaveBeenCalledOnce();
    expect(puts()).toEqual([]);
  });

  it("goes on to the projects when GitHub is connected, copies one, stops it, and lets Studio open meanwhile", async () => {
    const { bridge } = await open();
    refuse["POST /connectors/github/app/setup"] = ok({ setup_url: "http://127.0.0.1:1/connectors/github/app/start?state=x", expires_at: new Date(Date.now() + 60_000).toISOString() });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Connect" })));
    expect(screen.getByRole("dialog")).toBeTruthy();
    connected = true;
    await act(async () => bridge.emit({ type: "event", id: 7, at: "2026-12-28T10:00:00.000Z", kind: "connector_status", session_id: null, task_id: null, payload: { kind: "github", status: "connected" } }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Choose your first project" })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(puts().map((r) => r.path)).toEqual(["/connectors/github/app/setup"]);
    expect(screen.getByRole("button", { name: "Do this later" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Copy studio-sandbox" }));
    const bar = await screen.findByRole("progressbar", { name: "Copying studio-sandbox" });
    expect(bar.getAttribute("aria-valuenow")).toBe("42");
    expect(within(row("studio-sandbox")).getByText("Copying, 42% (40 MB so far)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Studio" })).toBeTruthy();
    expect(screen.getByText("The copy goes on.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop copying studio-sandbox" }));
    await screen.findByRole("button", { name: "Copy studio-sandbox" });

    projects = [{ repo: "someone/studio-sandbox", state: "done" }, { repo: "other/garden-planner", state: "failed", why: "space", at: "2026-12-28T10:00:00.000Z", said: "No space left on device" }];
    await act(async () => bridge.emit({ type: "event", id: 8, at: "2026-12-28T10:00:01.000Z", kind: "connector_status", session_id: null, task_id: null, payload: {} }));
    await screen.findByText("someone/studio-sandbox");
    expect(within(row("someone/studio-sandbox")).getByText("In Studio")).toBeTruthy();
    expect(within(row("other/garden-planner")).getByText(/isn't enough free space/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again to copy other/garden-planner" })).toBeTruthy();
  });

  it("with no project to see it leads to GitHub", async () => {
    connected = true;
    projects = [];
    const { opened } = await open();
    fireEvent.click(await screen.findByRole("button", { name: "Choose on GitHub" }));
    expect(opened).toEqual(["https://github.com/settings/installations"]);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Look again" })));
    expect(sent).toContainEqual({ method: "GET", path: "/connectors/github/repos", query: { refresh: "1" } });
  });
});

it("says how far a copy is, and never how big the whole will be", () => {
  expect(copyWords({ percent: 0, mb: 0 })).toBe("Asking GitHub for it");
  expect(copyWords({ percent: 3, mb: 0 })).toBe("Copying, 3%");
  expect(copyWords({ percent: 100, mb: 96 })).toBe("Putting its files in place");
});
