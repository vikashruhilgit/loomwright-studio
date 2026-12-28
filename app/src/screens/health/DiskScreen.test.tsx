// @vitest-environment jsdom
// The disk detail page (D133) over a fake bridge: what takes space, each row's kind and why it is or isn't safe, and
// the confirm flow. A cleanup is never one click: Clean… opens a confirmation in place naming the command, what it
// removes, its size, cost, undo and D71 check; a clean no check covers is report only; Ask for approval only asks for a card, and the
// page says nothing is removed until the owner approves it. Nothing is selected by default.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiRequest } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { DiskScreen } from "./DiskScreen";
import { DISK_TEST_IDS as IDS, isDiskHash, stampText } from "./disk-model";
import { DISK_AT, DISK_DOCKER_DOWN, DISK_READING } from "./disk-fixture";

const NOW = Date.parse(DISK_AT) + 3 * 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function settle(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const section = (id: string): HTMLElement => {
  const el = screen.getAllByTestId(IDS.section).find((s) => s.getAttribute("data-section") === id);
  if (el === undefined) throw new Error(`no section ${id}`);
  return el;
};
const action = (id: string): HTMLElement => {
  const el = screen.getAllByTestId(IDS.action).find((a) => a.getAttribute("data-action") === id);
  if (el === undefined) throw new Error(`no action ${id}`);
  return el;
};

function world(reading = DISK_READING) {
  const fake = fakeBridge();
  fake.route("GET /health/disk", () => ok(reading));
  fake.route("GET /health", () => ok({ health: { disks: [{ mount: "/System/Volumes/Data", holds: ["home", "tmp"], free_mb: 66_560, total_mb: 471_040 }] } }));
  return fake;
}

describe("the disk detail page (D133)", () => {
  it("is reached at #/health/disk", () => {
    expect(isDiskHash("#/health/disk")).toBe(true);
    expect(isDiskHash("#/health/disk/")).toBe(true);
    expect(isDiskHash("#/health")).toBe(false);
    expect(isDiskHash("#/health/disks")).toBe(false);
  });

  it("on Windows says what Studio's Linux uses, by its own count, and never its disk's free space", async () => {
    vi.stubGlobal("api", { platform: "windows" });
    try {
      const fake = world();
      let used: { used_mb?: number } = { used_mb: 12_288 };
      fake.route("GET /health", () => ok({ health: { disks: [{ mount: "/", holds: ["home"], free_mb: 977_028, total_mb: 1_031_018, ...used }] } }));
      render(<DiskScreen api={fake.bridge} now={() => NOW} />);
      await settle();
      expect(screen.getByTestId(IDS.composition).textContent).toContain("12 GB used by Studio's Linux");
      expect(screen.getByTestId(IDS.composition).textContent).not.toMatch(/free|954|1007/);
      cleanup();
      used = {};
      render(<DiskScreen api={fake.bridge} now={() => NOW} />);
      await settle();
      expect(screen.queryByTestId(IDS.composition)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows free of total, each section with its stamp and total, rows ranked as the kernel sent them with kind and why", async () => {
    const fake = world();
    render(<DiskScreen api={fake.bridge} now={() => NOW} />);
    await settle();
    expect(screen.getByTestId(IDS.composition).textContent).toContain("65 GB free of 460 GB");
    expect(screen.getAllByTestId(IDS.section).map((s) => s.getAttribute("data-section"))).toEqual(["docker", "leftovers", "worktrees", "caches", "downloads"]);
    const docker = section("docker");
    expect(within(docker).getByTestId(IDS.stamp).textContent).toBe("Measured 3 min ago, took 2.1 s.");
    expect(docker.textContent).toContain("29.7 GB");
    const rows = within(docker).getAllByTestId(IDS.row);
    expect(rows.map((r) => r.getAttribute("data-id"))).toEqual(["build-cache", "images-unused", "images-dangling", "volumes-unused", "images-in-use"]);
    expect(rows[3]?.textContent).toContain("may hold data");
    expect(rows[3]?.textContent).toContain("check each before you prune");
    expect(rows[4]?.textContent).toContain("no prune removes them");
    const wt = within(section("worktrees")).getAllByTestId(IDS.row);
    expect(wt[1]?.textContent).toContain("Not safe to remove: in use: process 4242 runs in it");
    expect(within(wt[1] as HTMLElement).getByRole("link", { name: "Open studio's Cleanup" }).getAttribute("href")).toBe("#/loomwright/1/cleanup");
    expect(within(section("caches")).getAllByTestId(IDS.row)[2]?.textContent).toContain("Report only: Studio doesn't clean it.");
    // Sizes carry no tone: no threshold ships (invariant 1).
    expect(document.querySelectorAll(".disk-size[data-tone]")).toHaveLength(0);
  });

  it("lists each cleanup with its exact command, what it frees and its safety; nothing is open or selected by default", async () => {
    const fake = world();
    render(<DiskScreen api={fake.bridge} now={() => NOW} />);
    await settle();
    const ids = within(section("docker")).getAllByTestId(IDS.action).map((a) => a.getAttribute("data-action"));
    expect(ids).toEqual(["docker.builder-prune", "docker.image-prune-dangling", "docker.image-prune-unused", "docker.volume-prune", "docker.system-prune"]);
    expect(action("docker.builder-prune").textContent).toContain("docker builder prune -a -f");
    expect(action("docker.builder-prune").textContent).toContain("frees about 21.5 GB");
    expect(action("docker.volume-prune").getAttribute("data-safety")).toBe("risky");
    expect(action("docker.volume-prune").textContent).toContain("may lose data");
    expect(screen.queryAllByTestId(IDS.confirm)).toHaveLength(0);
    expect(document.querySelectorAll("input[type=checkbox]:checked")).toHaveLength(0);
    expect(fake.requestsTo("POST /health/disk/clean")).toHaveLength(0);
  });

  it("Clean… opens the confirmation in place; Ask for approval asks for one card and says nothing is removed until the yes", async () => {
    const fake = world();
    fake.route("POST /health/disk/clean", () => ok({ approval_id: 41, deduped: false }));
    render(<DiskScreen api={fake.bridge} now={() => NOW} />);
    await settle();
    const item = action("docker.image-prune-dangling");
    fireEvent.click(within(item).getByTestId(IDS.clean));
    const confirm = within(item).getByTestId(IDS.confirm);
    expect(confirm.textContent).toContain("Nothing is removed until you approve it");
    expect(confirm.textContent).toContain("docker image prune -f");
    expect(confirm.textContent).toContain("<none> 1f2e3d4c5b6a");
    expect(confirm.textContent).toContain("about 1.4 GB");
    expect(confirm.textContent).toContain("Can't be undone");
    expect(fake.requestsTo("POST /health/disk/clean")).toHaveLength(0);
    fireEvent.click(within(item).getByTestId(IDS.confirmAsk));
    await settle();
    const sent = fake.requestsTo("POST /health/disk/clean");
    expect(sent.map((r) => (r.req as ApiRequest).body)).toEqual([{ action: "docker.image-prune-dangling" }]);
    const asked = within(item).getByTestId(IDS.asked);
    expect(asked.textContent).toBe("Card #41 is waiting in Approvals. Nothing is removed until you approve it.");
    expect(within(asked).getByRole("link").getAttribute("href")).toBe("#/approvals/41");
    expect(within(item).queryByTestId(IDS.confirm)).toBeNull();
  });

  it("Cancel closes the confirmation and asks nothing", async () => {
    const fake = world();
    render(<DiskScreen api={fake.bridge} now={() => NOW} />);
    await settle();
    const item = action("cache.npm");
    fireEvent.click(within(item).getByTestId(IDS.clean));
    fireEvent.click(within(item).getByTestId(IDS.confirmCancel));
    expect(within(item).queryByTestId(IDS.confirm)).toBeNull();
    expect(fake.requestsTo("POST /health/disk/clean")).toHaveLength(0);
  });

  it("D71: a cleanup no check can prove loses nothing is shown report only, with its command and why, and no Clean…", async () => {
    const fake = world();
    render(<DiskScreen api={fake.bridge} now={() => NOW} />);
    await settle();
    const item = action("docker.volume-prune");
    expect(item.getAttribute("data-offered")).toBe("no");
    expect(within(item).getByTestId(IDS.reportOnly).textContent).toBe("Report only");
    expect(within(item).queryByTestId(IDS.clean)).toBeNull();
    expect(item.textContent).toContain("docker volume prune -f");
    expect(within(item).getByTestId(IDS.check).textContent).toContain("Report only (D71): it can remove the data in a volume");
    // An offered clean shows its check inside the confirmation.
    const npm = action("cache.npm");
    fireEvent.click(within(npm).getByTestId(IDS.clean));
    expect(within(npm).getByTestId(IDS.check).textContent).toContain("refused while npm or npx is running");
    expect(fake.requestsTo("POST /health/disk/clean")).toHaveLength(0);
  });

  it("the page's limits never claim a cleanup can't delete: only a move to the Trash can be undone", async () => {
    const fake = world();
    render(<DiskScreen api={fake.bridge} now={() => NOW} />);
    await settle();
    const text = screen.getByTestId(IDS.screen).textContent ?? "";
    expect(text).toContain("Measuring never deletes anything.");
    expect(text).toContain("only a move to the Trash can be undone");
    expect(text).not.toContain("Nothing on this page deletes anything");
  });

  it("shows the kernel's refusal of an unsafe or no-longer-offered target in its words", async () => {
    const fake = world();
    fake.route("POST /health/disk/clean", () => ({ ok: false as const, status: 409, body: { error: "refused", message: "/Users/owner/Downloads/Xcode_16.dmg is a link: Studio never moves a link's target." } }));
    render(<DiskScreen api={fake.bridge} now={() => NOW} />);
    await settle();
    const item = action("downloads.trash:Xcode_16.dmg");
    expect(item.textContent).toContain("Reversible");
    fireEvent.click(within(item).getByTestId(IDS.clean));
    fireEvent.click(within(item).getByTestId(IDS.confirmAsk));
    await settle();
    expect(within(item).getByTestId(IDS.refused).textContent).toBe("That path is a link: Studio never moves a link's target. Nothing was asked.");
    expect(within(item).queryByTestId(IDS.asked)).toBeNull();
  });

  it("says when Docker's daemon is down, and measures a du-heavy section only on Measure", async () => {
    const fake = world(DISK_DOCKER_DOWN);
    fake.route("POST /health/disk/measure", () => ok({ measuring: true }));
    render(<DiskScreen api={fake.bridge} now={() => NOW} />);
    await settle();
    expect(within(section("docker")).getByTestId(IDS.note).textContent).toContain("daemon didn't answer");
    expect(within(section("docker")).queryAllByTestId(IDS.action)).toHaveLength(0);
    const caches = section("caches");
    expect(within(caches).getByTestId(IDS.stamp).textContent).toBe("Not measured yet.");
    expect(fake.requestsTo("POST /health/disk/measure")).toHaveLength(0);
    fireEvent.click(within(caches).getByTestId(IDS.measure));
    await settle();
    expect(fake.requestsTo("POST /health/disk/measure").map((r) => (r.req as ApiRequest).body)).toEqual([{ section: "caches" }]);
  });

  it("re-reads while a section is measured, then stops; a failed read keeps the last sections and says so", async () => {
    const fake = fakeBridge();
    let reading = { ...DISK_READING, measuring: ["caches" as const] };
    let fail = false;
    fake.route("GET /health/disk", () => (fail ? { ok: false as const, status: 0 as const, connection: { state: "unreachable" as const, reason: "daemon_not_running" as const } } : ok(reading)));
    render(<DiskScreen api={fake.bridge} now={() => NOW} pollMs={1000} />);
    await settle();
    expect(within(section("caches")).getByTestId(IDS.stamp).textContent).toContain("Measuring again…");
    reading = { ...DISK_READING, measuring: [] };
    await settle(1000);
    const after = fake.requestsTo("GET /health/disk").length;
    await settle(5000);
    expect(fake.requestsTo("GET /health/disk").length).toBe(after);
    fail = true;
    fireEvent.click(within(section("caches")).getByTestId(IDS.measure));
    await settle();
    expect(screen.getByTestId(IDS.problem).textContent).toBe("The kernel can't be reached. The sections below are the last ones read.");
    // The window's band says the kernel is down, for every screen at once.
    expect(screen.getByTestId(IDS.problem).closest(".failure-line")).toBeNull();
    expect(screen.getAllByTestId(IDS.section)).toHaveLength(5);
  });

  it("stamps a section with its age and how long it took", () => {
    const s = DISK_READING.sections[0]!;
    expect(stampText(s, Date.parse(DISK_AT) + 1000, false)).toBe("Measured just now, took 2.1 s.");
    expect(stampText({ ...s, took_ms: 12 }, Date.parse(DISK_AT) + 7_200_000, false)).toBe("Measured 2 h ago, took 12 ms.");
    expect(stampText({ ...s, at: null }, NOW, true)).toBe("Measuring…");
  });
});
