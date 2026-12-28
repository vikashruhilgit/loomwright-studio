// @vitest-environment jsdom
// Settings → Away (D51, AC9) against a scripted bridge (`fake-bridge.ts`) answering the four away routes the way
// `kernel/src/console/away.ts` does: the pure readers (`parseAway`, `countOf`, `awayDraft`, `awaySummary`); off by
// default (no field, nothing stored); turning it on shows two empty whole-number fields and only Save stores them;
// invalid input (0, negative, decimal, empty, too big) is refused before any request; the kernel's own 400 sentence;
// a pending ask's pause time and Keep running; turning it off; the away-paused state (read from `pause_origin`); no
// read or write while offline; and nothing says "Claude Code". The kernel's routes are covered by
// `kernel/test/console-away.test.ts`.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiRequest, ApiResult, StatusBody } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { whenLabel } from "../schedules/model";
import { AWAY_TEST_IDS as IDS, AwaySection, awayDraft, awaySummary, countOf, parseAway } from "./AwaySection";
import { STATUS } from "./test-support";

afterEach(cleanup);

interface Stored {
  readonly after_days: number;
  readonly wait_hours: number;
}

/** A kernel holding the away setting, answering `GET /away`, `PUT /away`, `POST /away/off` and `POST /away/keep`. */
interface Kernel {
  readonly fake: FakeBridge;
  setting: Stored | null;
  seenAt: string | null;
  pauseAt: string | null;
  status: StatusBody;
}

const SEEN = "2026-11-20T09:00:00.000Z";
const PAUSE_AT = "2026-12-03T18:30:00.000Z";

function createKernel(setting: Stored | null = null, over: Partial<Pick<Kernel, "pauseAt" | "status">> = {}): Kernel {
  const fake = fakeBridge();
  const kernel: Kernel = { fake, setting, seenAt: setting === null ? null : SEEN, pauseAt: over.pauseAt ?? null, status: over.status ?? STATUS };
  const answer = (): ApiResult<unknown> =>
    ok({ away: kernel.setting === null ? null : { ...kernel.setting, seen_at: kernel.seenAt, pending_ask: kernel.pauseAt === null ? null : { asked_at: SEEN, pause_at: kernel.pauseAt } } });
  fake.route("GET /status", () => ok(kernel.status));
  fake.route("GET /away", answer);
  fake.route("PUT /away", (req: ApiRequest) => {
    const body = req.body as { after_days?: unknown; wait_hours?: unknown };
    if (typeof body.after_days !== "number" || typeof body.wait_hours !== "number") return { ok: false, status: 400, body: { error: "invalid_input", message: "after_days must be a whole number of days from 1 to 3650" } };
    kernel.setting = { after_days: body.after_days, wait_hours: body.wait_hours };
    kernel.seenAt = new Date().toISOString();
    kernel.pauseAt = null;
    return answer();
  });
  fake.route("POST /away/off", () => {
    kernel.setting = null;
    kernel.seenAt = null;
    kernel.pauseAt = null;
    return answer();
  });
  fake.route("POST /away/keep", () => {
    kernel.seenAt = new Date().toISOString();
    kernel.pauseAt = null;
    return answer();
  });
  return kernel;
}

const writes = (k: Kernel): string[] => k.fake.requests.filter((r) => r.req.method !== "GET").map((r) => `${r.req.method} ${r.req.path}`);
const toggle = (): HTMLButtonElement => screen.getByTestId(IDS.toggle) as HTMLButtonElement;
const field = (id: string): HTMLInputElement => screen.getByTestId(id) as HTMLInputElement;
const text = (id: string): string => screen.getByTestId(id).textContent ?? "";

async function mount(kernel: Kernel, offline = false) {
  const view = render(<AwaySection api={kernel.fake.bridge} offline={offline} />);
  if (!offline) await waitFor(() => expect(screen.queryByTestId(IDS.loading)).toBeNull());
  return view;
}

// ---- The pure readers -----------------------------------------------------------------------------------------------

describe("parseAway", () => {
  it("reads off as null, on as the view, and anything else as not the shape", () => {
    expect(parseAway({ away: null })).toBeNull();
    expect(parseAway({ away: { after_days: 3, wait_hours: 12, seen_at: SEEN, pending_ask: null } })).toEqual({ afterDays: 3, waitHours: 12, seenAt: SEEN, pauseAt: null });
    expect(parseAway({ away: { after_days: 3, wait_hours: 12, seen_at: null, pending_ask: { asked_at: SEEN, pause_at: PAUSE_AT } } })).toEqual({ afterDays: 3, waitHours: 12, seenAt: null, pauseAt: PAUSE_AT });
    for (const body of [undefined, null, {}, { away: 1 }, { away: { after_days: 0, wait_hours: 1 } }, { away: { after_days: 1.5, wait_hours: 1 } }, { away: { after_days: "3", wait_hours: 1 } }, { away: { after_days: 1, wait_hours: 9_000 } }]) {
      expect(parseAway(body), JSON.stringify(body)).toBeUndefined();
    }
  });
});

describe("countOf and awayDraft", () => {
  it("accept only whole numbers from 1 to the kernel's bound", () => {
    expect(countOf("1", 10)).toBe(1);
    expect(countOf(" 7 ", 10)).toBe(7);
    expect(countOf("10", 10)).toBe(10);
    for (const t of ["", " ", "0", "-1", "1.5", "1e2", "+3", "11", "abc", "3 days", "0x10"]) expect(countOf(t, 10), JSON.stringify(t)).toBeUndefined();
  });

  it("awayDraft names each bad field and sends nothing until both are good", () => {
    expect(awayDraft("3", "12")).toEqual({ ok: true, after_days: 3, wait_hours: 12 });
    expect(awayDraft("0", "12")).toEqual({ ok: false, days: "A whole number of days from 1 to 3650." });
    expect(awayDraft("3", "-1")).toEqual({ ok: false, hours: "A whole number of hours from 1 to 8760." });
    expect(awayDraft("", "")).toEqual({ ok: false, days: "A whole number of days from 1 to 3650.", hours: "A whole number of hours from 1 to 8760." });
  });

  it("awaySummary says the two numbers and when the owner was last seen", () => {
    const now = new Date(SEEN);
    expect(awaySummary({ afterDays: 1, waitHours: 1, seenAt: null, pauseAt: null }, now)).toBe("On: asks after 1 day without you, then pauses scheduled work 1 hour later. Last seen not yet recorded.");
    expect(awaySummary({ afterDays: 3, waitHours: 12, seenAt: SEEN, pauseAt: null }, now)).toBe(`On: asks after 3 days without you, then pauses scheduled work 12 hours later. Last seen ${whenLabel(SEEN, now)}.`);
  });
});

// ---- The section ----------------------------------------------------------------------------------------------------

describe("AwaySection", () => {
  it("off by default: the switch is off, no field, nothing stored, and the section says scheduled work never pauses", async () => {
    const kernel = createKernel();
    const { container } = await mount(kernel);
    await waitFor(() => expect(text(IDS.summary)).toBe("Off. Scheduled work never pauses because you are away."));
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(toggle().getAttribute("aria-label")).toBe("Away pause is off");
    expect(container.querySelectorAll("input")).toHaveLength(0);
    expect(screen.queryByTestId(IDS.pending)).toBeNull();
    expect(screen.getByRole("region", { name: "Away" })).toBeTruthy();
    expect(writes(kernel)).toEqual([]);
    expect(container.textContent).not.toMatch(/claude code|claude\.ai/i);
  });

  it("turning it on shows two empty fields; Cancel stores nothing", async () => {
    const kernel = createKernel();
    await mount(kernel);
    await waitFor(() => expect(toggle().disabled).toBe(false));
    fireEvent.click(toggle());
    expect(field(IDS.days).value).toBe("");
    expect(field(IDS.hours).value).toBe("");
    expect(text(IDS.summary)).toBe("Off until you press Save.");
    fireEvent.click(screen.getByTestId(IDS.cancel));
    expect(screen.queryByTestId(IDS.days)).toBeNull();
    expect(writes(kernel)).toEqual([]);
  });

  it.each([
    ["0", "12"],
    ["-1", "12"],
    ["1.5", "12"],
    ["", "12"],
    ["3", "0"],
    ["3", "2.5"],
    ["3", ""],
    ["3651", "12"],
  ])("invalid input (days %j, hours %j) is refused before any request, naming the field", async (days, hours) => {
    const kernel = createKernel();
    await mount(kernel);
    await waitFor(() => expect(toggle().disabled).toBe(false));
    fireEvent.click(toggle());
    fireEvent.change(field(IDS.days), { target: { value: days } });
    fireEvent.change(field(IDS.hours), { target: { value: hours } });
    fireEvent.click(screen.getByTestId(IDS.save));
    await act(async () => {
      await Promise.resolve();
    });
    expect(writes(kernel)).toEqual([]);
    expect(screen.getAllByText(/^A whole number of (days|hours) from 1 to/).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole("textbox").some((el) => el.getAttribute("aria-invalid") === "true")).toBe(true);
  });

  it("on: Save sends the two whole numbers once, and the section shows them with the switch on", async () => {
    const kernel = createKernel();
    await mount(kernel);
    await waitFor(() => expect(toggle().disabled).toBe(false));
    fireEvent.click(toggle());
    fireEvent.change(field(IDS.days), { target: { value: " 3 " } });
    fireEvent.change(field(IDS.hours), { target: { value: "12" } });
    fireEvent.click(screen.getByTestId(IDS.save));
    await waitFor(() => expect(text(IDS.summary)).toMatch(/^On: asks after 3 days without you, then pauses scheduled work 12 hours later\. Last seen /));
    expect(writes(kernel)).toEqual(["PUT /away"]);
    expect(kernel.fake.requestsTo("PUT /away")[0]?.req.body).toEqual({ after_days: 3, wait_hours: 12 });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(field(IDS.days).value).toBe("3");
    expect(field(IDS.hours).value).toBe("12");
    expect(screen.queryByTestId(IDS.cancel)).toBeNull();
  });

  it("the kernel's own 400 sentence is shown as text, and nothing changes on screen", async () => {
    const kernel = createKernel();
    kernel.fake.route("PUT /away", () => ({ ok: false, status: 400, body: { error: "invalid_input", message: "after_days must be a whole number of days from 1 to 3650" } }));
    await mount(kernel);
    await waitFor(() => expect(toggle().disabled).toBe(false));
    fireEvent.click(toggle());
    fireEvent.change(field(IDS.days), { target: { value: "3" } });
    fireEvent.change(field(IDS.hours), { target: { value: "4" } });
    fireEvent.click(screen.getByTestId(IDS.save));
    await waitFor(() => expect(text(IDS.notice)).toBe("after_days must be a whole number of days from 1 to 3650. Nothing was changed."));
    expect(text(IDS.summary)).toBe("Off until you press Save.");
  });

  it("a pending ask shows its pause time and Keep running, which sends POST /away/keep and clears it", async () => {
    const kernel = createKernel({ after_days: 3, wait_hours: 12 }, { pauseAt: PAUSE_AT });
    await mount(kernel);
    await waitFor(() => expect(text(IDS.pending)).toContain(`Asked: scheduled work pauses ${whenLabel(PAUSE_AT, new Date())} unless you act first.`));
    fireEvent.click(screen.getByTestId(IDS.keep));
    await waitFor(() => expect(screen.queryByTestId(IDS.pending)).toBeNull());
    expect(writes(kernel)).toEqual(["POST /away/keep"]);
  });

  it("turning it off sends POST /away/off and shows off", async () => {
    const kernel = createKernel({ after_days: 3, wait_hours: 12 });
    await mount(kernel);
    await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(toggle());
    await waitFor(() => expect(text(IDS.summary)).toBe("Off. Scheduled work never pauses because you are away."));
    expect(writes(kernel)).toEqual(["POST /away/off"]);
    expect(screen.queryByTestId(IDS.days)).toBeNull();
  });

  it("away-paused: says the away setting paused scheduled work and what releases it; an owner pause does not", async () => {
    const kernel = createKernel({ after_days: 3, wait_hours: 12 }, { status: { ...STATUS, paused: true, pause_origin: "away" } });
    await mount(kernel);
    await waitFor(() => expect(text(IDS.paused)).toBe("Paused by your away setting. Unpause or Resume releases it."));
    cleanup();
    const owner = createKernel({ after_days: 3, wait_hours: 12 }, { status: { ...STATUS, paused: true, pause_origin: "owner" } });
    await mount(owner);
    await waitFor(() => expect(owner.fake.requestsTo("GET /status").length).toBeGreaterThan(0));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId(IDS.paused)).toBeNull();
  });

  it("offline: no read, no write, and the state is unknown", async () => {
    const kernel = createKernel({ after_days: 3, wait_hours: 12 });
    await mount(kernel, true);
    expect(screen.getByTestId(IDS.unknown).textContent).toBe("Unknown until the kernel answers.");
    expect(kernel.fake.requestsTo("GET /away")).toHaveLength(0);
    expect(screen.queryByTestId(IDS.toggle)).toBeNull();
  });

  // ---- Focus after an action (the WorkspacesSection pattern: nothing lands on body) --------------------------------

  it("Cancel moves focus to the switch, and a reopened draft starts empty", async () => {
    const kernel = createKernel();
    await mount(kernel);
    await waitFor(() => expect(toggle().disabled).toBe(false));
    fireEvent.click(toggle());
    fireEvent.change(field(IDS.days), { target: { value: "5" } });
    const cancel = screen.getByTestId(IDS.cancel);
    cancel.focus();
    fireEvent.click(cancel);
    await waitFor(() => expect(document.activeElement).toBe(toggle()));
    fireEvent.click(toggle());
    expect(field(IDS.days).value).toBe("");
  });

  it("a successful Keep running moves focus to the summary (the Keep running button is gone)", async () => {
    const kernel = createKernel({ after_days: 3, wait_hours: 12 }, { pauseAt: PAUSE_AT });
    await mount(kernel);
    await waitFor(() => expect(screen.getByTestId(IDS.keep)).toBeTruthy());
    screen.getByTestId(IDS.keep).focus();
    fireEvent.click(screen.getByTestId(IDS.keep));
    await waitFor(() => expect(screen.queryByTestId(IDS.pending)).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(IDS.summary)));
  });

  it("a failed Keep running keeps focus on Keep running", async () => {
    const kernel = createKernel({ after_days: 3, wait_hours: 12 }, { pauseAt: PAUSE_AT });
    kernel.fake.route("POST /away/keep", () => ({ ok: false, status: 500, body: { error: "boom" } }));
    await mount(kernel);
    await waitFor(() => expect(screen.getByTestId(IDS.keep)).toBeTruthy());
    fireEvent.click(screen.getByTestId(IDS.keep));
    await waitFor(() => expect(screen.queryByTestId(IDS.notice)).not.toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(IDS.keep)));
  });

  it("Save moves focus to the summary; turning off moves it to the switch", async () => {
    const kernel = createKernel();
    await mount(kernel);
    await waitFor(() => expect(toggle().disabled).toBe(false));
    fireEvent.click(toggle());
    fireEvent.change(field(IDS.days), { target: { value: "3" } });
    fireEvent.change(field(IDS.hours), { target: { value: "12" } });
    fireEvent.click(screen.getByTestId(IDS.save));
    await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("true"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(IDS.summary)));
    fireEvent.click(toggle());
    await waitFor(() => expect(screen.queryByTestId(IDS.days)).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(toggle()));
  });

  // A disabled button refuses focus: a focus move whose target the kernel dropping disabled (or a cleared ask removed)
  // falls back to the summary instead of landing on <body>.
  it("Cancel after the kernel drops: the switch is disabled, so focus falls back to the summary", async () => {
    const kernel = createKernel();
    const view = await mount(kernel);
    await waitFor(() => expect(toggle().disabled).toBe(false));
    fireEvent.click(toggle());
    view.rerender(<AwaySection api={kernel.fake.bridge} offline />);
    expect(toggle().disabled).toBe(true);
    const cancel = screen.getByTestId(IDS.cancel);
    cancel.focus();
    fireEvent.click(cancel);
    expect(screen.queryByTestId(IDS.days)).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(screen.getByTestId(IDS.summary));
  });

  it("a failed Keep running that answers after the kernel drops: Keep running is disabled, so focus falls back to the summary", async () => {
    const kernel = createKernel({ after_days: 3, wait_hours: 12 }, { pauseAt: PAUSE_AT });
    let answer: (r: ApiResult<unknown>) => void = () => undefined;
    kernel.fake.route("POST /away/keep", () => new Promise<ApiResult<unknown>>((resolve) => (answer = resolve)));
    const view = await mount(kernel);
    await waitFor(() => expect(screen.getByTestId(IDS.keep)).toBeTruthy());
    screen.getByTestId(IDS.keep).focus();
    fireEvent.click(screen.getByTestId(IDS.keep));
    await waitFor(() => expect(kernel.fake.requestsTo("POST /away/keep")).toHaveLength(1));
    view.rerender(<AwaySection api={kernel.fake.bridge} offline />);
    await act(async () => {
      answer({ ok: false, status: 500, body: { error: "boom" } });
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByTestId(IDS.notice)).not.toBeNull());
    expect((screen.getByTestId(IDS.keep) as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId(IDS.summary));
  });

  it("a focus move is one attempt: a later unrelated render does not move focus", async () => {
    const kernel = createKernel({ after_days: 3, wait_hours: 12 });
    const view = await mount(kernel);
    await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(toggle());
    await waitFor(() => expect(document.activeElement).toBe(toggle()));
    fireEvent.click(toggle());
    fireEvent.change(field(IDS.days), { target: { value: "4" } });
    field(IDS.days).focus();
    const reads = kernel.fake.requestsTo("GET /away").length;
    emit(kernel, "away_setting_changed");
    await waitFor(() => expect(kernel.fake.requestsTo("GET /away").length).toBeGreaterThan(reads));
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    view.rerender(<AwaySection api={kernel.fake.bridge} offline={false} />);
    expect(document.activeElement).toBe(field(IDS.days));
  });

  // ---- A feed-triggered read never replaces what the owner is typing ------------------------------------------------

  let eventId = 1;
  const emit = (kernel: Kernel, kind: string): void => {
    const id = eventId;
    eventId += 1;
    act(() => kernel.fake.emit({ type: "event", id, at: new Date(id * 1000).toISOString(), kind, session_id: null, task_id: null, payload: {} }));
  };

  it("a re-read while the owner is editing moves the summary and the pending line, not the typed numbers", async () => {
    const kernel = createKernel({ after_days: 3, wait_hours: 12 });
    await mount(kernel);
    await waitFor(() => expect(field(IDS.days).value).toBe("3"));
    fireEvent.change(field(IDS.days), { target: { value: "7" } });
    kernel.pauseAt = PAUSE_AT;
    kernel.setting = { after_days: 4, wait_hours: 6 };
    emit(kernel, "away_ask_posted");
    await waitFor(() => expect(screen.queryByTestId(IDS.pending)).not.toBeNull());
    expect(text(IDS.summary)).toMatch(/^On: asks after 4 days without you, then pauses scheduled work 6 hours later\./);
    expect(field(IDS.days).value).toBe("7");
    expect(field(IDS.hours).value).toBe("12");
  });

  it("a re-read with nothing typed moves the fields to the stored numbers", async () => {
    const kernel = createKernel({ after_days: 3, wait_hours: 12 });
    await mount(kernel);
    await waitFor(() => expect(field(IDS.days).value).toBe("3"));
    kernel.setting = { after_days: 4, wait_hours: 6 };
    emit(kernel, "away_setting_changed");
    await waitFor(() => expect(field(IDS.days).value).toBe("4"));
    expect(field(IDS.hours).value).toBe("6");
  });

  it("turned off elsewhere mid-edit: the typed numbers stay, as a draft Save can store", async () => {
    const kernel = createKernel({ after_days: 3, wait_hours: 12 });
    await mount(kernel);
    await waitFor(() => expect(field(IDS.days).value).toBe("3"));
    fireEvent.change(field(IDS.days), { target: { value: "2" } });
    kernel.setting = null;
    emit(kernel, "away_setting_changed");
    await waitFor(() => expect(text(IDS.summary)).toBe("Off until you press Save."));
    expect(field(IDS.days).value).toBe("2");
    expect(field(IDS.hours).value).toBe("12");
    fireEvent.click(screen.getByTestId(IDS.save));
    await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("true"));
    expect(kernel.fake.requestsTo("PUT /away")[0]?.req.body).toEqual({ after_days: 2, wait_hours: 12 });
    // The Save answer ends the edit: a later read moves the fields again.
    kernel.setting = { after_days: 9, wait_hours: 9 };
    emit(kernel, "away_setting_changed");
    await waitFor(() => expect(field(IDS.days).value).toBe("9"));
  });

  it("a failed read is said, with Try again; a body that is not the setting is not shown as off", async () => {
    const kernel = createKernel();
    kernel.fake.route("GET /away", () => ok({ away: { after_days: 0 } }));
    await mount(kernel);
    await waitFor(() => expect(text(IDS.errorDetail)).toBe("Studio couldn't read the kernel's answer. Nothing was changed."));
    expect(screen.queryByTestId(IDS.toggle)).toBeNull();
    kernel.fake.route("GET /away", () => ok({ away: null }));
    fireEvent.click(screen.getByTestId(IDS.retry));
    await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("false"));
  });
});
