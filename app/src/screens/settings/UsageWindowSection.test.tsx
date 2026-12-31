// @vitest-environment jsdom
// D322: the usage window as a setting, in place of a tooltip that named a command.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { windowText } from "../../components/UsageBadge";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { UsageWindowSection } from "./UsageWindowSection";

afterEach(cleanup);

it("saves whole days once, and says a proposal is one until then", async () => {
  const fake = fakeBridge();
  const puts: unknown[] = [];
  let window: object = { days: 14, set_by: "default" };
  fake.route("GET /usage-window", () => ok({ window }));
  fake.route("PUT /usage-window", (r) => {
    puts.push(r.body);
    window = { ...(r.body as object), set_by: "owner" };
    return ok({ window });
  });
  render(<UsageWindowSection api={fake.bridge} offline={false} active />);
  const field = await screen.findByTestId<HTMLInputElement>("settings-usage-days");
  expect(field.value).toBe("14");
  expect(screen.getByTestId("settings-usage-window").textContent).toContain("Studio's proposal until you change it.");
  for (const bad of ["0", "3651", "abc", ""]) {
    fireEvent.change(field, { target: { value: bad } });
    fireEvent.blur(field);
    expect(screen.getByText("1 to 3650")).toBeTruthy();
  }
  expect(puts).toEqual([]);
  fireEvent.change(field, { target: { value: "30" } });
  fireEvent.submit(field.closest("form") as HTMLFormElement);
  fireEvent.blur(field);
  await waitFor(() => expect(field.disabled).toBe(false));
  expect(puts).toEqual([{ days: 30 }]);
  expect(field.value).toBe("30");
  expect(screen.getByTestId("settings-usage-window").textContent).not.toContain("proposal");
});

it("a refused change says so, and the tooltip names the setting, never a command", async () => {
  const fake = fakeBridge();
  fake.route("GET /usage-window", () => ok({ window: { days: 14, set_by: "owner" } }));
  fake.route("PUT /usage-window", () => ({ ok: false, status: 500, body: { error: "internal" } }) as never);
  render(<UsageWindowSection api={fake.bridge} offline={false} active />);
  const field = await screen.findByTestId<HTMLInputElement>("settings-usage-days");
  fireEvent.change(field, { target: { value: "30" } });
  fireEvent.blur(field);
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(windowText({ days: 14, set_by: "default" })).toMatch(/^Recent means the last 14 days\. Change it in Settings, This .+\.$/);
});
