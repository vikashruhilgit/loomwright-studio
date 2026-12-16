// @vitest-environment jsdom
// D115: beside the composer's Workspace picker, which projects the member serves now (`GET /agents/:id` `serves`),
// so the picker (the charter's workspaces only) is never read as "what it's working on". The live case: LW Manager's
// charter listed only studio-sandbox while it served loomwright (project 3) as Manager.
import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ServedProject } from "../../api/contract";
import { servesLine } from "./ChatComposer";
import { agent, kit, renderChat, resetChat, thread } from "./testkit";

afterEach(resetChat);

const SANDBOX = "/Users/o/studio-work/studio-sandbox";
const LOOMWRIGHT = "/Users/o/studio-work/loomwright";
const served = (workspace_id: number, path: string, repo: string, listed: boolean | null): ServedProject => ({ workspace_id, path, repo, listed, auto_mode: listed !== true, allowed_kinds: 0 });

function picker(): HTMLSelectElement {
  return screen.getByLabelText("Workspace") as HTMLSelectElement;
}

describe("composer: what the member serves (D115)", () => {
  it("names the served projects, and the one its charter doesn't list, with a link to Team", async () => {
    const k = kit({
      roster: [agent("wright"), agent("lw-manager", { display_name: "LW Manager" })],
      threads: { "lw-manager": thread([]) },
      workspaces: { "lw-manager": [SANDBOX] },
      serves: { "lw-manager": [served(1, SANDBOX, "o/studio-sandbox", true), served(3, LOOMWRIGHT, "o/loomwright", false)] },
    });
    await renderChat(k, "#/chat/lw-manager");
    const line = await screen.findByTestId("chat-serves");
    expect(line.textContent).toContain("LW Manager serves studio-sandbox, loomwright as Manager.");
    expect(screen.getByTestId("chat-serves-unlisted").textContent).toBe("Not in its charter, so not offered here: loomwright.");
    expect(screen.getByTestId("chat-serves-team").getAttribute("href")).toBe("#/team/lw-manager");
    // The picker still offers only the charter's workspaces.
    await waitFor(() => expect([...picker().options].map((o) => o.textContent)).toEqual(["No workspace", SANDBOX]));
  });

  it("after the owner adds it, the picker lists the loomwright checkout and the line names nothing missing", async () => {
    const k = kit({
      roster: [agent("wright"), agent("lw-manager", { display_name: "LW Manager" })],
      threads: { "lw-manager": thread([]) },
      workspaces: { "lw-manager": [SANDBOX, LOOMWRIGHT] },
      serves: { "lw-manager": [served(1, SANDBOX, "o/studio-sandbox", true), served(3, LOOMWRIGHT, "o/loomwright", true)] },
    });
    await renderChat(k, "#/chat/lw-manager");
    await waitFor(() => expect([...picker().options].map((o) => o.textContent)).toEqual(["No workspace", SANDBOX, LOOMWRIGHT]));
    expect(screen.queryByTestId("chat-serves-unlisted")).toBeNull();
  });

  it("an unreadable charter claims nothing is missing: it says the charter couldn't be read", async () => {
    const k = kit({
      roster: [agent("wright"), agent("lw-manager", { display_name: "LW Manager" })],
      threads: { "lw-manager": thread([]) },
      workspaces: { "lw-manager": null },
      serves: { "lw-manager": [served(1, SANDBOX, "o/studio-sandbox", null), served(3, LOOMWRIGHT, "o/loomwright", null)] },
    });
    await renderChat(k, "#/chat/lw-manager");
    const line = await screen.findByTestId("chat-serves");
    expect(line.textContent).toContain("LW Manager serves studio-sandbox, loomwright as Manager.");
    expect(screen.queryByTestId("chat-serves-unlisted")).toBeNull();
    expect(screen.getByTestId("chat-serves-unread").textContent).toBe("Its charter's workspaces couldn't be read.");
  });

  it("says nothing for a member that serves no project, or a kernel before D115", async () => {
    const k = kit({ threads: { pim: thread([]) } });
    await renderChat(k, "#/chat/pim");
    await waitFor(() => expect([...picker().options].map((o) => o.textContent)).toEqual(["No workspace", "~/work/a"]));
    expect(screen.queryByTestId("chat-serves")).toBeNull();
    expect(servesLine("Pim", [])).toBeUndefined();
  });
});
