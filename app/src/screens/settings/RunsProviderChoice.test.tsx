// @vitest-environment jsdom
// lq8 (D60): "Loomwright runs bill to", rendered against a stub bridge. Invariant 7: nothing says "Claude Code".
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiRequest, StudioBridge } from "../../api/contract";
import { type SettingsView, providerName } from "./model";
import { RunsProviderChoice, runsChoiceNote } from "./RunsProviderChoice";

afterEach(cleanup);

function view(runsProvider: SettingsView["runsProvider"], cliHealth: SettingsView["providers"][number]["health"] = { status: "ok" }): SettingsView {
  return {
    provider: { id: "api-key", account: null, health: { status: "ok" }, tokenCreatedAt: null },
    providers: [
      { id: "api-key", account: null, health: { status: "ok" }, inUse: true },
      { id: "cli-login", account: null, health: cliHealth, inUse: false },
    ],
    providerSource: "choice",
    pendingProvider: null,
    runsProvider,
    dataDir: "/d",
    notifier: "none",
    loomwright: { ok: true, installPath: "/p" },
  };
}

function bridge(status: number, body: unknown) {
  const calls: ApiRequest[] = [];
  const api = { request: vi.fn(async (req: ApiRequest) => (calls.push(req), { ok: status < 300, status, body })) } as unknown as StudioBridge;
  return { api, calls };
}

describe("Loomwright runs bill to (lq8, D60)", () => {
  it("shows nothing for an older kernel, and never the words Claude Code", () => {
    const { container } = render(<RunsProviderChoice api={bridge(200, {}).api} view={view(null)} offline={false} onChanged={() => undefined} />);
    expect(container.textContent).toBe("");
    render(<RunsProviderChoice api={bridge(200, {}).api} view={view({ inUse: "cli-login", chosen: "cli-login" })} offline={false} onChanged={() => undefined} />);
    const section = screen.getByTestId("settings-runs-choice");
    expect(section.textContent).toMatch(/Claude login on this Mac/);
    expect(section.textContent).not.toMatch(/Claude Code/);
    expect(providerName("cli-login")).toBe("Claude login on this Mac");
    for (const result of [undefined, { ok: true, status: 200, body: {} }, { ok: false, status: 409, body: { error: "provider_not_ready" } }] as const) expect(runsChoiceNote(result, "cli-login").text).not.toMatch(/Claude Code/);
  });

  it("sends the owner's choice, null for Studio's own provider, and says what happened", async () => {
    const changed = vi.fn();
    const { api, calls } = bridge(202, { in_use: null, chosen: "cli-login", restarting: true });
    render(<RunsProviderChoice api={api} view={view({ inUse: null, chosen: null })} offline={false} onChanged={changed} />);
    const rows = screen.getAllByTestId("settings-runs-row");
    fireEvent.click(rows[1]?.querySelector("button") as HTMLButtonElement);
    await waitFor(() => expect(screen.getByTestId("settings-runs-note").textContent).toMatch(/now use the Claude login on this Mac/));
    expect(calls[0]).toMatchObject({ method: "PUT", path: "/settings/runs-auth-provider", body: { provider: "cli-login" } });
    expect(changed).toHaveBeenCalled();
  });

  it("a change whose answer timed out never says nothing changed: it may still be restarting, so it reads the settings again", async () => {
    const changed = vi.fn();
    const api = { request: vi.fn(async () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } })) } as unknown as StudioBridge;
    render(<RunsProviderChoice api={api} view={view({ inUse: null, chosen: null })} offline={false} onChanged={changed} />);
    fireEvent.click(screen.getAllByTestId("settings-runs-row")[1]?.querySelector("button") as HTMLButtonElement);
    await waitFor(() => expect(screen.getByTestId("settings-runs-note").textContent).toMatch(/took too long to answer, so Studio can't tell if that worked\. The list here is read again/));
    expect(screen.getByTestId("settings-runs-note").textContent).not.toMatch(/nothing was changed/);
    expect(changed).toHaveBeenCalled();
    // A kernel that was never asked still says nothing was changed.
    expect(runsChoiceNote({ ok: false, status: 0, connection: { state: "unreachable", reason: "daemon_not_running" } }, "cli-login").text).toBe("Couldn't reach the kernel, so nothing was changed.");
  });

  it("keeps a provider whose login is not ready off", () => {
    render(<RunsProviderChoice api={bridge(200, {}).api} view={view({ inUse: null, chosen: null }, { status: "missing" })} offline={false} onChanged={() => undefined} />);
    const button = screen.getAllByTestId("settings-runs-row")[1]?.querySelector("button") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });
});
