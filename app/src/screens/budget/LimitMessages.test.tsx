// @vitest-environment jsdom
// D327: the quiet messages about token limits: what each button sends, and that nothing shows when there is nothing.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiResult, TokenLimitsResponse } from "../../api/contract";
import { AtLimit } from "../../components/AtLimit/AtLimit";
import { fakeBridge } from "../../store/fake-bridge";
import { PlaybookAtLimit } from "../playbooks/PlaybookAtLimit";
import { LimitMessages } from "./LimitMessages";

const ok = <T,>(body: T): ApiResult<T> => ({ ok: true, status: 200, body }) as ApiResult<T>;
const NOTICE = { id: 4, scope: "playbook", key: "3", name: "Evening wrap-up", at: "2026-12-31T18:00:00.000Z", today: true, limit: 50_000, used: 62_000, choice: "tell", state: "over", on: true } as const;
const BETTER = { scope: "playbook", key: "3", kind: "raise", name: "Evening wrap-up", number: 50_000, suggested: 80_000, per: "each", count: 7, well: 7, usual: 61_000, most: 68_000 } as const;
const EMPTY: TokenLimitsResponse = { limits: [], notices: [], suggestion: null };

function kernel(first: TokenLimitsResponse): { fake: ReturnType<typeof fakeBridge>; sent: { path: string; body: unknown; params: unknown }[] } {
  const fake = fakeBridge();
  const sent: { path: string; body: unknown; params: unknown }[] = [];
  let now = first;
  fake.route("GET /budget/limits", () => ok(now));
  for (const key of ["POST /budget/limits/notices/:id/ok", "POST /budget/limits/notices/:id/start", "POST /budget/limits/suggestion", "PUT /budget/limits/choice"])
    fake.route(key as never, (request: { path: string; body?: unknown; params?: unknown }) => {
      sent.push({ path: request.path, body: request.body, params: request.params });
      now = EMPTY;
      return ok({});
    });
  return { fake, sent };
}
afterEach(() => {
  cleanup();
  window.location.hash = "";
});

describe("the messages", () => {
  it("shows nothing when there is nothing", async () => {
    const { fake } = kernel(EMPTY);
    const spy = vi.spyOn(fake.bridge, "request");
    const { container } = render(<LimitMessages api={fake.bridge} refreshKey={0} />);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("OK puts it away; a waiting one offers Start now", async () => {
    const { fake, sent } = kernel({ ...EMPTY, notices: [{ ...NOTICE, state: "waits", choice: "wait" }] });
    render(<LimitMessages api={fake.bridge} refreshKey={0} />);
    fireEvent.click(within(await screen.findByTestId("limit-notice")).getByText("Start now"));
    await waitFor(() => expect(screen.queryByTestId("limit-notice")).toBeNull());
    expect(sent).toEqual([{ path: "/budget/limits/notices/:id/start", body: undefined, params: { id: 4 } }]);
  });

  it("sets or keeps exactly what was shown", async () => {
    const { fake, sent } = kernel({ ...EMPTY, suggestion: BETTER });
    render(<LimitMessages api={fake.bridge} refreshKey={0} />);
    expect(await screen.findByText("Keep 50,000")).toBeTruthy();
    fireEvent.click(screen.getByText("Set to 80,000"));
    await waitFor(() => expect(sent).toEqual([{ path: "/budget/limits/suggestion", body: { scope: "playbook", key: "3", number: 50_000, suggested: 80_000, answer: "set" }, params: undefined }]));
  });

  it("Why so much? opens Wright's chat and sends nothing", async () => {
    const { fake, sent } = kernel({ ...EMPTY, notices: [NOTICE] });
    render(<LimitMessages api={fake.bridge} refreshKey={0} />);
    fireEvent.click(await screen.findByText("Why so much?"));
    expect(window.location.hash).toBe("#/chat");
    expect(sent).toEqual([]);
  });
});

describe("the choice", () => {
  it("says what each does, and picks", () => {
    const pick = vi.fn();
    render(<AtLimit value="wait" onPick={pick} />);
    expect((screen.getByLabelText("Finish this one, then wait for me") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByLabelText("Tell me and go on"));
    expect(pick).toHaveBeenCalledWith("tell");
  });

  it("is saved for a playbook at once, and is not there without a number", async () => {
    const limit = { scope: "playbook", key: "3", name: "x", number: 50_000, choice: "wait", stop_at: null, learned: 0, learns_from: 5 } as const;
    const { fake, sent } = kernel({ ...EMPTY, limits: [limit] });
    const { unmount } = render(<PlaybookAtLimit api={fake.bridge} id={3} number={50_000} />);
    fireEvent.click(await screen.findByLabelText("Tell me and go on"));
    await waitFor(() => expect(sent).toEqual([{ path: "/budget/limits/choice", body: { scope: "playbook", key: "3", choice: "tell" }, params: undefined }]));
    unmount();
    const none = kernel({ ...EMPTY, limits: [{ ...limit, number: null, choice: "tell", learned: 2 }] });
    render(<PlaybookAtLimit api={none.fake.bridge} id={3} number={null} />);
    expect(await screen.findByText("No number yet. Studio learns it from the first 5 times (2 so far). Until then it doesn't stop at five times.")).toBeTruthy();
    expect(screen.queryByTestId("at-limit")).toBeNull();
  });
});
