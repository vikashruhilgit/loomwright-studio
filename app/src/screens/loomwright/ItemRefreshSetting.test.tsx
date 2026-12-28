// @vitest-environment jsdom
// D193: "Keep item states fresh" in Merging and lanes. Off until the owner saves it on; a refusal is shown, never a change.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { ItemRefreshSetting } from "./ItemRefreshSetting";
import { refused } from "./test-fixtures";

afterEach(cleanup);

const PICK = "loomwright-settings-item-refresh-pick";
const SAVE = "loomwright-settings-item-refresh-save";

describe("the item list setting", () => {
  it("is off as the kernel says, and saves only on Save", async () => {
    let on = false;
    const sent: unknown[] = [];
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/item-refresh", () => ok({ workspace_id: 5, on }));
    fake.route("PUT /loomwright/workspaces/:id/item-refresh", (req) => {
      sent.push(req.body);
      on = true;
      return ok({ workspace_id: 5, on });
    });
    render(<ItemRefreshSetting api={fake.bridge} workspace={5} pollMs={10_000} />);
    expect(((await screen.findByTestId(PICK)) as HTMLSelectElement).value).toBe("off");
    fireEvent.change(screen.getByTestId(PICK), { target: { value: "on" } });
    expect(sent).toEqual([]);
    expect(screen.getByTestId("loomwright-settings-item-refresh-now").textContent).toContain("Not saved yet.");
    fireEvent.click(screen.getByTestId(SAVE));
    await waitFor(() => expect(screen.getByTestId("loomwright-settings-item-refresh").getAttribute("data-value")).toBe("on"));
    expect(sent).toEqual([{ on: true }]);
  });

  it("says why a save was refused and keeps what is stored", async () => {
    const fake = fakeBridge();
    fake.route("GET /loomwright/workspaces/:id/item-refresh", () => ok({ workspace_id: 5, on: false }));
    fake.route("PUT /loomwright/workspaces/:id/item-refresh", () => refused(403, "forbidden", "Owner only."));
    render(<ItemRefreshSetting api={fake.bridge} workspace={5} pollMs={10_000} />);
    fireEvent.change(await screen.findByTestId(PICK), { target: { value: "on" } });
    fireEvent.click(screen.getByTestId(SAVE));
    expect((await screen.findByRole("alert")).textContent).toMatch(/ Nothing was changed\.$/);
    expect(screen.getByTestId("loomwright-settings-item-refresh").getAttribute("data-value")).toBe("off");
  });
});
