// The subscription cap card's logic (phase 7 item 17): a window whose reset has passed reads stale with its
// last-read time, the account reads by its display name, and only an unexpired rejected window parks work.
// Plain vitest, no DOM. The card on screen is covered by `BudgetScreen.test.tsx`.
import { describe, expect, it } from "vitest";
import type { BudgetCapState, BudgetUsageCapState } from "../../api/contract";
import { capAccountLabel, capCaption, capNote, capWindowView, extraWindows, isStale, paceText, splitAccounts, staleCaption, windowLabel, windowTime, paceLine } from "./cap";
import type { UsageCapWindow } from "./cap";

// Sun 1 Nov 2026, 14:22 local time.
const NOW = new Date(2026, 10, 1, 14, 22, 0);
const at = (...parts: [number, number, number, number, number]): string => new Date(...parts).toISOString();
const LATER = at(2026, 10, 1, 17, 0);
const PAST = at(2026, 9, 30, 0, 30);
const READ = at(2026, 9, 29, 21, 5);

const window = (o: Partial<UsageCapWindow> = {}): UsageCapWindow => ({ rate_limit_type: "five_hour", status: "allowed", utilization: 0.41, resets_at: LATER, reset_source: null, ...o });

describe("a window past its reset is stale", () => {
  it("a reset before now is stale; equal to now is stale; ahead is live", () => {
    expect(isStale(window({ resets_at: PAST }), NOW)).toBe(true);
    expect(isStale(window({ resets_at: NOW.toISOString() }), NOW)).toBe(true);
    expect(isStale(window({ resets_at: LATER }), NOW)).toBe(false);
  });

  it("no reset time and a reset that does not parse are not stale", () => {
    expect(isStale(window({ resets_at: null }), NOW)).toBe(false);
    expect(isStale(window({ resets_at: "soon" }), NOW)).toBe(false);
  });

  it("a stale window keeps its last-read status word in a neutral tone and never shows 'resets <past time>'", () => {
    const view = capWindowView(window({ status: "allowed_warning", resets_at: PAST, updated_at: READ }), NOW);
    expect(view.stale).toBe(true);
    expect(view.status).toEqual({ label: "warning", tone: "neutral" });
    expect(view.caption).toBe("last read Thu 29 Oct 21:05 · window ended Fri 30 Oct 00:30");
    expect(view.caption).not.toContain("resets");
    // The last-read utilization is old: no meter.
    expect(view.percent).toBeNull();
  });

  it("the last-read status word keeps its wording whatever it was", () => {
    expect(capWindowView(window({ status: "allowed", resets_at: PAST }), NOW).status).toEqual({ label: "allowed", tone: "neutral" });
    expect(capWindowView(window({ status: "rejected", resets_at: PAST }), NOW).status).toEqual({ label: "rejected", tone: "neutral" });
    expect(capWindowView(window({ status: "surprise", resets_at: PAST }), NOW).status).toEqual({ label: "surprise", tone: "neutral" });
  });

  it("an older kernel sends no updated_at: the caption says the last-read time is unknown", () => {
    expect(staleCaption({ resets_at: PAST }, NOW)).toBe("last read time unknown · window ended Fri 30 Oct 00:30");
    expect(staleCaption({ resets_at: PAST, updated_at: "garbage" }, NOW)).toBe("last read time unknown · window ended Fri 30 Oct 00:30");
  });

  it("a live window reads as before: its tone, a meter and 'N% used · resets <time>'", () => {
    const view = capWindowView(window({ status: "allowed_warning" }), NOW);
    expect(view).toEqual({ stale: false, status: { label: "warning", tone: "attention" }, percent: 41, caption: "41% used · 59% left · resets today 17:00, in 2h 38m" });
  });
});

describe("the live caption", () => {
  it("'N% used · resets <time>'", () => {
    expect(capCaption(window(), NOW)).toBe("41% used · 59% left · resets today 17:00, in 2h 38m");
  });

  it("a recheck reads 'reset unknown · rechecked <time>'", () => {
    expect(capCaption(window({ reset_source: "recheck" }), NOW)).toBe("41% used · 59% left · reset unknown · rechecked today 17:00");
    expect(capCaption(window({ reset_source: "recheck", resets_at: null }), NOW)).toBe("41% used · 59% left · reset unknown");
  });

  it("no reset time and no utilization say so", () => {
    expect(capCaption(window({ resets_at: null }), NOW)).toBe("41% used · 59% left · no reset time");
    expect(capCaption(window({ utilization: null }), NOW)).toBe("no figure in the last reading · resets today 17:00, in 2h 38m");
  });
});

describe("the account's display name", () => {
  const entry = (provider: string, account: string = provider) => ({ account, provider });
  const status = (provider: string, account: string): BudgetCapState => [{ account, provider, limits: [] }];

  it("the subscription provider reads 'Subscription token' when the status entry has no label or one equal to its id", () => {
    expect(capAccountLabel(entry("subscription-token"), undefined)).toBe("Subscription token");
    expect(capAccountLabel(entry("subscription-token"), [])).toBe("Subscription token");
    expect(capAccountLabel(entry("subscription-token"), status("subscription-token", ""))).toBe("Subscription token");
    expect(capAccountLabel(entry("subscription-token"), status("subscription-token", "  "))).toBe("Subscription token");
    expect(capAccountLabel(entry("subscription-token"), status("subscription-token", "subscription-token"))).toBe("Subscription token");
  });

  it("a provider with an account label reads that label", () => {
    expect(capAccountLabel(entry("subscription-token"), status("subscription-token", "work subscription"))).toBe("work subscription");
    expect(capAccountLabel(entry("subscription-token"), status("api-key", "other"))).toBe("Subscription token");
  });

  it("the API key provider reads 'Anthropic API key'; any other id shows as itself", () => {
    expect(capAccountLabel(entry("api-key"), undefined)).toBe("Anthropic API key");
    expect(capAccountLabel(entry("cli-login"), undefined)).toBe("This Mac's Claude login");
    expect(capAccountLabel(entry("other"), status("other", "other"))).toBe("other");
    expect(capAccountLabel(entry("other"), undefined)).toBe("other");
  });

  it("an entry that carries its own label (a contributed route) shows it", () => {
    expect(capAccountLabel(entry("subscription-token", "team seat"), undefined)).toBe("team seat");
  });

  it("a provider named like an Object.prototype key is shown as itself", () => {
    expect(capAccountLabel(entry("constructor"), undefined)).toBe("constructor");
    expect(capAccountLabel(entry("__proto__"), undefined)).toBe("__proto__");
  });

  it("the label is made inert text", () => {
    expect(capAccountLabel(entry("x", "a‮b"), undefined)).toBe("a\\u202eb");
  });
});

describe("the note under the windows", () => {
  const cap = (...windows: UsageCapWindow[]): BudgetUsageCapState => [{ account: "a", provider: "a", limits: windows }];

  it("says nothing is parked unless an unexpired rejected window exists", () => {
    expect(capNote(cap(window()), NOW)).toBe("No window is rejected, so nothing is parked on the cap.");
    expect(capNote(cap(window({ status: "rejected" })), NOW)).toBe("A window is rejected, so sessions wait on the cap until it resets.");
    expect(capNote(cap(window({ status: "rejected", resets_at: null })), NOW)).toBe("A window is rejected, so sessions wait on the cap until it resets.");
    expect(capNote([], NOW)).toBe("No cap state has been reported yet.");
  });

  it("an expired rejected window is not a park", () => {
    expect(capNote(cap(window({ status: "rejected", resets_at: PAST })), NOW)).toBe("A rejected window has ended, so nothing is parked on the cap.");
  });

  it("a stale 'warning' (a seven_day allowed_warning past its reset) is not a park either", () => {
    expect(capNote(cap(window({ rate_limit_type: "seven_day", status: "allowed_warning", resets_at: PAST, updated_at: READ })), NOW)).toBe("No window is rejected, so nothing is parked on the cap.");
  });

  it("an unexpired rejected window beside an expired one still parks", () => {
    expect(capNote(cap(window({ status: "rejected", resets_at: PAST }), window({ rate_limit_type: "seven_day", status: "rejected" })), NOW)).toContain("sessions wait");
  });
});

describe("D143: windows in words, pace, accounts in use", () => {
  it("names each known window in plain words; an unknown id shows as itself, marked new", () => {
    expect(windowLabel("five_hour")).toBe("5-hour session");
    expect(windowLabel("seven_day")).toBe("This week");
    expect(windowLabel("seven_day_opus")).toBe("This week, Opus");
    expect(windowLabel("seven_day_sonnet")).toBe("This week, Sonnet");
    expect(windowLabel("seven_day_overage_included")).toBe("This week, extra usage included");
    expect(windowLabel("overage")).toBe("Extra usage");
    expect(windowLabel("ten_day")).toBe("ten_day (new kind)");
  });

  it("pace is where now falls in the window, from the reset and the window's known length", () => {
    // Resets Tue 3 Nov 14:22 local: the week began Tue 27 Oct 14:22, so Sun 1 Nov 14:22 is day 6 of 7.
    expect(paceText({ rate_limit_type: "seven_day", resets_at: at(2026, 10, 3, 14, 22) }, NOW)).toBe("day 6 of 7");
    expect(paceText({ rate_limit_type: "seven_day_opus", resets_at: at(2026, 10, 8, 14, 0) }, NOW)).toBe("day 1 of 7");
    // 17:00 reset: the 5-hour window began at 12:00, so 14:22 is hour 3 of 5.
    expect(paceText({ rate_limit_type: "five_hour", resets_at: LATER }, NOW)).toBe("hour 3 of 5");
  });

  it("no pace for a past, missing or recheck-only reset, an unknown window length, or a reset beyond the window", () => {
    expect(paceText({ rate_limit_type: "seven_day", resets_at: PAST }, NOW)).toBeNull();
    expect(paceText({ rate_limit_type: "seven_day", resets_at: null }, NOW)).toBeNull();
    expect(paceText({ rate_limit_type: "five_hour", resets_at: LATER, reset_source: "recheck" }, NOW)).toBeNull();
    expect(paceText({ rate_limit_type: "overage", resets_at: LATER }, NOW)).toBeNull();
    expect(paceText({ rate_limit_type: "five_hour", resets_at: at(2026, 10, 2, 9, 0) }, NOW)).toBeNull();
  });

  it("splits accounts in use (true, null or absent) from those not in use (false)", () => {
    const e = (provider: string, in_use?: boolean | null): BudgetUsageCapState[number] => ({ account: provider, provider, limits: [], ...(in_use === undefined ? {} : { in_use }) });
    const { live, older } = splitAccounts([e("a", true), e("b", false), e("c", null), e("d")]);
    expect(live.map((x) => x.provider)).toEqual(["a", "c", "d"]);
    expect(older.map((x) => x.provider)).toEqual(["b"]);
  });

  it("extra windows are the event's windows with no row of their own, still live", () => {
    const entry: BudgetUsageCapState[number] = {
      account: "x",
      provider: "cli-login",
      limits: [window({ rate_limit_type: "seven_day" })],
      windows: {
        read_at: READ,
        list: [
          { rate_limit_type: "seven_day", utilization: 0.5, resets_at: LATER, status: "allowed" },
          { rate_limit_type: "seven_day_overage_included", utilization: 0.1, resets_at: LATER, status: "allowed" },
          { rate_limit_type: "seven_day_opus", utilization: 0.1, resets_at: PAST, status: "allowed" },
        ],
      },
    };
    expect(extraWindows(entry, NOW).map((w) => w.rate_limit_type)).toEqual(["seven_day_overage_included"]);
    expect(extraWindows({ ...entry, windows: null }, NOW)).toEqual([]);
  });

  it("the note reads only the accounts in use; only old accounts read as no reading yet", () => {
    const old: BudgetUsageCapState[number] = { account: "s", provider: "subscription-token", in_use: false, limits: [window({ status: "rejected" })] };
    expect(capNote([old], NOW)).toBe("No account in use has a reading yet. Studio learns one when a session runs.");
    expect(capNote([old, { account: "c", provider: "cli-login", in_use: true, limits: [window()] }], NOW)).toBe("No window is rejected, so nothing is parked on the cap.");
  });
});

describe("windowTime: the share of a live window gone, for the one bar", () => {
  it("is the elapsed share of the window's length with its days or hours as steps, and null whenever paceText is", () => {
    // Reset 5 days and 12 hours away: 1.5 of 7 days gone.
    const reset = new Date(NOW.getTime() + 5.5 * 86_400_000).toISOString();
    expect(windowTime({ rate_limit_type: "seven_day", resets_at: reset }, NOW)).toEqual({ percent: 21.4, steps: 7, unit: "day" });
    const fiveHour = new Date(NOW.getTime() + 2.5 * 3_600_000).toISOString();
    expect(windowTime({ rate_limit_type: "five_hour", resets_at: fiveHour }, NOW)).toEqual({ percent: 50, steps: 5, unit: "hour" });
    expect(windowTime({ rate_limit_type: "seven_day", resets_at: null }, NOW)).toBeNull();
    expect(windowTime({ rate_limit_type: "five_hour", resets_at: fiveHour, reset_source: "recheck" }, NOW)).toBeNull();
    expect(windowTime({ rate_limit_type: "seven_day", resets_at: new Date(NOW.getTime() - 1000).toISOString() }, NOW)).toBeNull();
  });
});

describe("paceLine", () => {
  it("says the use, the time gone and whether it is ahead of an even pace", () => {
    expect(paceLine("seven_day", 83, 59.6)).toBe("60% of the week gone: use is ahead of an even pace.");
    expect(paceLine("five_hour", 20, 50)).toBe("50% of the 5 hours gone: use is within an even pace.");
  });
});
