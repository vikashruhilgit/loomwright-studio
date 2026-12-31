// @vitest-environment jsdom
// D324: a playbook that waits for a page to change or a Loomwright run to end, in plain words: the list, the detail, Wright's
// card and Schedules. The kernel's sentences are shown as they are.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { TriggerWatch } from "../../api/contract";
import { createCommandRegistry } from "../../commands/registry";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { PlaybookCard } from "../chat/cards";
import { triggerSchedule } from "../chat/model";
import { playbook, trigger } from "../chat/testkit";
import { linkTarget } from "../menubar/links";
import { lastResultWords, specLine } from "../schedules/model";
import { PLAYBOOKS_TEST_IDS as IDS, triggerText } from "./model";
import { PlaybooksScreen } from "./PlaybooksScreen";

afterEach(cleanup);

const WATCH: TriggerWatch = {
  waits: "the page https://harbour.test/tickets changes",
  counts: "All text of the page. Dates and times don't count.",
  looks: "It looks every hour. Looking uses no AI.",
  looked_at: "2026-12-31T08:00:00.000Z",
  found: "Nothing that counts has changed.",
  failed: false,
  started_at: null,
};
const poll = (watch: Partial<TriggerWatch> = {}) => trigger(5, { kind: "poll", playbook: "tickets", last_result: "nothing_new", watch: { ...WATCH, ...watch } });

/** The list as it was before its row was opened. */
const LIST = { text: "" };

async function detail(watch: Partial<TriggerWatch> = {}): Promise<HTMLElement> {
  const fake = fakeBridge();
  fake.route("GET /status", () => ok({ kernel: { version: "0", uptime_s: 1, pid: 1 } }));
  fake.route("GET /playbooks", () => ok({ playbooks: [playbook(1, { slug: "tickets", name: "Tickets", trigger_id: 5 })] }));
  fake.route("GET /triggers", () => ok({ triggers: [poll(watch)] }));
  fake.route("GET /approvals", () => ok({ approvals: [] }));
  fake.route("GET /agents", () => ok({ agents: [] }));
  fake.route("GET /playbooks/:id/runs", () => ok({ runs: [], next_before: null }));
  fake.route("GET /playbooks/:id/versions", () => ok({ versions: [] }));
  fake.route("GET /budget/usage", () => ok({ rows: [], limits: [], cap_state: [] }));
  render(<PlaybooksScreen api={fake.bridge} registry={createCommandRegistry()} />);
  await waitFor(() => expect(screen.getByTestId(IDS.screen).textContent).toContain("When the page https://harbour.test/tickets changes"));
  LIST.text = screen.getByTestId(IDS.screen).textContent ?? "";
  fireEvent.click(screen.getByTestId(IDS.open));
  return screen.findByTestId(IDS.detail);
}

it("the detail says what it waits for, what counts, when it looks, and what the last look found", async () => {
  const text = (await detail()).textContent ?? "";
  for (const words of [WATCH.waits, WATCH.counts, WATCH.looks, "Next look", "Last start", "none yet"]) expect(text).toContain(words);
  expect(screen.getByTestId(IDS.lastLook).textContent).toMatch(/Nothing that counts has changed\.$/);
  expect(text).not.toContain("poll every");
});

it("a failed look says so and why; one that hasn't looked says that", async () => {
  await detail({ failed: true, found: "The page asks for a sign-in." });
  expect(LIST.text).toContain("the last look failed");
  expect(screen.getByTestId(IDS.lastLook).textContent).toMatch(/It failed\. The page asks for a sign-in\.$/);
  cleanup();
  await detail({ looked_at: null, found: null });
  expect(screen.getByTestId(IDS.lastLook).textContent).toBe("It hasn't looked yet.");
});

it("Wright's card shows it with who does the work", () => {
  const fake = fakeBridge();
  render(<PlaybookCard api={fake.bridge} playbookId={1} playbook={playbook(1, { slug: "tickets", owning_agent: "mason" })} trigger={poll()} agent="wright" ownerName="Mason" />);
  const card = screen.getByRole("region", { name: "Playbook tickets" });
  for (const words of ["Starts when", WATCH.waits, "What counts", WATCH.counts, "When it looks", WATCH.looks, "Who does it", "Mason"]) expect(card.textContent).toContain(words);
});

it("the short texts say it too", () => {
  expect(triggerText(poll({ failed: true }), { trigger_id: 5 })).toBe("when the page https://harbour.test/tickets changes · the last look failed");
  expect(triggerSchedule(poll())).toBe("starts when the page https://harbour.test/tickets changes");
  expect(specLine(poll(), new Date())).toBe("when the page https://harbour.test/tickets changes");
  expect(lastResultWords("nothing_new")).toBe("looked, nothing new");
  expect(linkTarget({ ok: true, status: 200, body: { notification: { source: "kernel:watch-problem", title: "Can't look for “Tickets”" } } })).toEqual({ kind: "open", hash: "#/playbooks" });
});
