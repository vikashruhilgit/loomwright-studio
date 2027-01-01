// The tray pin (item 17, AC1, AC2, AC3, AC5): the tray shows only what the
// kernel said (a pause shows only after `GET /status` says so), the kill
// switch sends nothing unless confirmed, Quit never calls the kernel, a
// malformed answer is a failed read (never a throw), its feed is single
// flight, and a packaged app never exposes the e2e seam.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import type { ApiResult, FeedRelayFrame } from "../src/api/contract";
import { TRAY_SEAM_ENV, TRAY_SEAM_GLOBAL } from "../src/screens/menubar/state";
import type { Floating } from "./floating";
import type { TrayModel, TraySeam } from "../src/screens/menubar/state";
import type { KernelConnection } from "./kernel-connection";

interface TemplateItem {
  readonly id?: string;
  readonly label?: string;
  readonly enabled?: boolean;
  readonly type?: string;
  readonly click?: () => void;
}

const electron = vi.hoisted(() => {
  const theme = { shouldUseDarkColorsForSystemIntegratedUI: true, listeners: new Set<() => void>() };
  const trays: { onClick?: () => void; image: unknown; setImages: number; title?: string; tooltip?: string; tooltips: string[]; menu?: { template: TemplateItem[] }; gone?: boolean }[] = [];
  return {
    trays,
    theme,
    trayThrows: false,
    app: { isPackaged: false, quit: (): void => undefined },
    dialog: { showMessageBox: async (_options: Record<string, unknown>): Promise<{ response: number }> => ({ response: 0 }) },
  };
});

vi.mock("electron", () => {
  class Tray {
    readonly record: (typeof electron.trays)[number];
    constructor(image: unknown) {
      if (electron.trayThrows) throw new Error("no tray here");
      this.record = { image, setImages: 0, tooltips: [] };
      electron.trays.push(this.record);
    }
    setImage(image: unknown): void {
      this.record.image = image;
      this.record.setImages += 1;
    }
    on(event: string, listener: () => void): void {
      if (event === "click") this.record.onClick = listener;
    }
    setTitle(title: string): void {
      this.record.title = title;
    }
    setToolTip(tooltip: string): void {
      this.record.tooltip = tooltip;
      this.record.tooltips.push(tooltip);
    }
    setContextMenu(menu: { template: TemplateItem[] }): void {
      this.record.menu = menu;
    }
    destroy(): void {
      this.record.gone = true;
    }
  }
  return {
    Tray,
    Menu: { buildFromTemplate: (template: TemplateItem[]) => ({ template }) },
    nativeImage: {
      createFromBitmap: (buffer: Buffer, options: unknown) => {
        const image = { buffer, options, template: false, setTemplateImage: (on: boolean) => void (image.template = on) };
        return Object.assign(image, { resize: (size: { width: number }) => ({ toBitmap: () => Buffer.alloc(size.width ** 2 * 4, Buffer.from([0, 0, 0, 100])) }) });
      },
      createEmpty: () => {
        const sizes: { scaleFactor: number; width: number; buffer: Buffer }[] = [];
        return { sizes, addRepresentation: (one: (typeof sizes)[number]) => void sizes.push(one) };
      },
    },
    nativeTheme: Object.assign(electron.theme, {
      on: (_event: string, listener: () => void) => void electron.theme.listeners.add(listener),
      off: (_event: string, listener: () => void) => void electron.theme.listeners.delete(listener),
    }),
    app: electron.app,
    clipboard: { writeText: () => undefined },
    dialog: electron.dialog,
    systemPreferences: { on: () => undefined, off: () => undefined },
  };
});

const { createTray, KILL_CONFIRM_BUTTONS, TRAY_FEED_THROTTLE_MS, TRAY_POLL_MS } = await import("./tray");

// ---- a fake kernel ------------------------------------------------------------------

interface World {
  paused: boolean;
  engaged: boolean;
  sessions: number;
  pending: number;
}

type Answer = (method: string, path: string) => ApiResult<unknown> | undefined;

function restingStatus(world: World): unknown {
  return {
    kernel: { version: "0.0.0", uptime_s: 1, pid: 1 },
    kill_switch: { engaged: world.engaged, since: null },
    paused: world.paused,
    auth: [],
    sessions: Array.from({ length: world.sessions }, (_, i) => ({ id: i + 1 })),
    kill_unconfirmed: [],
    orphaned: [],
    queue: { pending: 0, events: [] },
    wakeups: { pending: 0, items: [] },
    tokens_today: { day: "2026-10-23", agents: [] },
    cap_state: [],
  };
}

/**
 * A kernel over `world`. `/pause`, `/unpause`, `/stop-all` and `/resume` change
 * the world only when `obeys` (a kernel that answers but has not changed yet).
 * `override` answers first when it returns a result.
 */
function fakeKernel(init: Partial<World> = {}, opts: { obeys?: boolean; override?: Answer } = {}) {
  const world: World = { paused: false, engaged: false, sessions: 0, pending: 0, ...init };
  const calls: string[] = [];
  const feeds: { after: number; onFrame: (f: FeedRelayFrame) => void; open: (handle?: boolean) => void; closed: boolean }[] = [];
  const obeys = opts.obeys ?? true;
  const answer = (method: string, path: string): ApiResult<unknown> => {
    const over = opts.override?.(method, path);
    if (over !== undefined) return over;
    if (method === "GET" && path === "/status") return { ok: true, status: 200, body: restingStatus(world) };
    if (method === "GET" && path === "/approvals") {
      return {
        ok: true,
        status: 200,
        body: { approvals: Array.from({ length: world.pending }, (_, i) => ({ id: i + 1, status: "pending" })) },
      };
    }
    if (method === "POST" && obeys) {
      if (path === "/pause") world.paused = true;
      if (path === "/unpause") world.paused = false;
      if (path === "/stop-all") world.engaged = true;
      if (path === "/resume") {
        world.engaged = false;
        world.paused = false;
      }
    }
    if (method === "POST") return { ok: true, status: 200, body: { paused: world.paused } };
    return { ok: false, status: 404, body: { error: "not_found" } };
  };
  const kernel: KernelConnection = {
    connection: async () => ({ state: "connected", port: 1 }),
    voiceApproval: async () => answer("GET", "/voice-approval"),
    clipPart: async () => answer("GET", "/frame/clip"),
    request: async (req) => {
      calls.push(`${req.method} ${req.path}`);
      return answer(req.method, req.path);
    },
    openFeed: (after, onFrame) =>
      new Promise((done) => {
        const feed = {
          after,
          onFrame,
          closed: false,
          open: (handle = true) =>
            done(
              handle
                ? { state: { state: "connected", port: 1 }, handle: { close: () => void (feed.closed = true) } }
                : { state: { state: "unreachable", reason: "connection_failed" } },
            ),
        };
        feeds.push(feed);
      }),
  };
  return { kernel, world, calls, feeds };
}

/** Lets every pending promise and the next macrotask run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((done) => setImmediate(done));
}

function seam(): TraySeam {
  const found = (globalThis as Record<string, unknown>)[TRAY_SEAM_GLOBAL] as TraySeam | undefined;
  if (found === undefined) throw new Error("no seam");
  return found;
}

const model = (): TrayModel => seam().model();
const item = (id: string) => model().items.find((i) => i.id === id);
const lastTray = () => electron.trays.at(-1);
const menuItem = (id: string) => lastTray()?.menu?.template.find((i) => i.id === id);

const showWindow = vi.fn();
const showBrowser = vi.fn();
let warn: MockInstance<typeof console.warn>;
/** Every tray a test started. Each is stopped after the test, so no poll or feed outlives it. */
const stops: (() => void)[] = [];

async function start(kernel: KernelConnection): Promise<void> {
  stops.push(createTray({ kernel, showWindow, showBrowser }));
  await settle();
}

beforeEach(() => {
  delete (globalThis as Record<string, unknown>)[TRAY_SEAM_GLOBAL];
  vi.stubEnv(TRAY_SEAM_ENV, "1");
  electron.app.isPackaged = false;
  electron.trayThrows = false;
  electron.trays.length = 0;
  electron.app.quit = vi.fn();
  electron.dialog.showMessageBox = vi.fn(async () => ({ response: 0 }));
  showWindow.mockReset();
  showBrowser.mockReset();
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  // Before the real timers return, so a tray's fake-clock timers are cleared on the clock that holds them.
  for (const stop of stops.splice(0)) stop();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  warn.mockRestore();
});

describe("what the tray shows", () => {
  it("AC1: two pending approvals at rest read waiting, count 2, title 2", async () => {
    const { kernel } = fakeKernel({ pending: 2 });
    await start(kernel);
    expect(model()).toMatchObject({ state: "waiting", count: 2, title: "2" });
    expect(lastTray()?.title).toBe("2");
    expect(lastTray()?.tooltip).toBe("Loomwright Studio: waiting on you");
    expect(menuItem("status")).toMatchObject({ label: "waiting on you · 2 waiting on you", enabled: false });
  });

  it("an empty title at 0, and only pending approvals count", async () => {
    const { kernel } = fakeKernel({ sessions: 1 }, {
      override: (method, path) =>
        method === "GET" && path === "/approvals"
          ? { ok: true, status: 200, body: { approvals: [{ id: 1, status: "approved" }, { id: 2, status: "denied" }] } }
          : undefined,
    });
    await start(kernel);
    expect(model()).toMatchObject({ state: "working", count: 0, title: "" });
    expect(lastTray()?.title).toBe("");
  });

  it("is unknown until a GET /status answer is read", async () => {
    const { kernel } = fakeKernel({}, { override: (method, path) => (path === "/status" ? { ok: false, status: 0, connection: { state: "unreachable", reason: "daemon_not_running" } } : undefined) });
    await start(kernel);
    expect(model().state).toBe("unknown");
    expect(item("kill-switch")?.enabled).toBe(true);
    expect(item("resume")?.enabled).toBe(false);
  });

  it("draws the glyph as a template image", async () => {
    const { kernel } = fakeKernel();
    await start(kernel);
    expect(lastTray()?.image).toMatchObject({ template: true, options: { width: 36, height: 36, scaleFactor: 2 } });
  });

  // D112: the live freeze of 2026-12-16 was the app's main thread stuck inside one of ~15 `setImage` calls a second
  // that a moving glyph made. The glyph is now one still image per state: `setImage` runs on a state change only.
  it("an hour of a working tray sets the image once: no frame loop, however long it works", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { kernel } = fakeKernel({ sessions: 1 });
    await start(kernel);
    expect(model().state).toBe("working");
    expect(lastTray()?.setImages).toBe(1);
    vi.advanceTimersByTime(60 * 60 * 1000);
    await settle();
    expect(lastTray()?.setImages).toBe(1);
  });

  it("an hour of a waiting tray sets the image once too", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { kernel } = fakeKernel({ pending: 1 });
    await start(kernel);
    expect(model().state).toBe("waiting");
    expect(lastTray()?.setImages).toBe(1);
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(lastTray()?.setImages).toBe(1);
  });

  it("each state change sets exactly one image, and a re-read with no change sets none", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { kernel, world, feeds } = fakeKernel({ sessions: 1 });
    await start(kernel);
    feeds[0]?.open();
    await settle();
    const working = lastTray()?.image;
    expect(lastTray()?.setImages).toBe(1);
    let id = 0;
    const frame = async (): Promise<void> => {
      id += 1;
      feeds[0]?.onFrame({ type: "heartbeat", latest_id: id });
      await settle();
      vi.advanceTimersByTime(TRAY_FEED_THROTTLE_MS);
      await settle();
    };
    world.pending = 1;
    await frame();
    expect(model().state).toBe("waiting");
    expect(lastTray()?.setImages).toBe(2);
    expect(lastTray()?.image).not.toBe(working);
    await frame();
    expect(lastTray()?.setImages).toBe(2);
    world.pending = 0;
    await frame();
    expect(model().state).toBe("working");
    expect(lastTray()?.setImages).toBe(3);
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(lastTray()?.setImages).toBe(3);
  });

  it("draws a still state once, with no frames after it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { kernel } = fakeKernel();
    await start(kernel);
    const idle = lastTray()?.image;
    vi.advanceTimersByTime(60 * 1000);
    expect(lastTray()?.image).toBe(idle);
    // Idle is the image the tray is created with: nothing to set.
    expect(lastTray()?.setImages).toBe(0);
  });

  it("re-renders the icon when the state changes", async () => {
    const { kernel, world, feeds } = fakeKernel();
    await start(kernel);
    const idleImage = lastTray()?.image;
    world.engaged = true;
    feeds[0]?.open();
    await settle();
    feeds[0]?.onFrame({ type: "heartbeat", latest_id: 3 });
    await settle();
    expect(model().state).toBe("killed");
    expect(lastTray()?.image).not.toEqual(idleImage);
  });
});

describe("Pause all and Unpause (AC2)", () => {
  it("the dot reads paused only after GET /status says paused: true", async () => {
    const { kernel, calls } = fakeKernel({}, { obeys: false });
    await start(kernel);
    calls.length = 0;
    await seam().click("pause-all");
    expect(calls.filter((c) => c === "POST /pause")).toHaveLength(1);
    // The kernel answered the pause but its /status still says paused: false.
    expect(calls).toContain("GET /status");
    expect(model().state).toBe("idle");
    // Not even for a moment between the answer and the re-read.
    expect(lastTray()?.tooltips.filter((t) => t.includes("paused"))).toEqual([]);
    expect(item("pause-all")).toBeDefined();
    expect(item("unpause")).toBeUndefined();
  });

  it("one click sends exactly one POST /pause; the re-read after it shows paused, and the item reads Unpause", async () => {
    const { kernel, calls } = fakeKernel();
    await start(kernel);
    calls.length = 0;
    await seam().click("pause-all");
    expect(calls.filter((c) => c === "POST /pause")).toHaveLength(1);
    expect(calls.indexOf("GET /status")).toBeGreaterThan(calls.indexOf("POST /pause"));
    expect(model().state).toBe("paused");
    expect(item("pause-all")).toBeUndefined();
    expect(item("unpause")).toMatchObject({ label: "Unpause", enabled: true });
    expect(menuItem("unpause")?.label).toBe("Unpause");

    calls.length = 0;
    await seam().click("unpause");
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual(["POST /unpause"]);
    expect(model().state).toBe("idle");
  });

  it("a second press while the first call runs sends nothing more", async () => {
    const { kernel, calls } = fakeKernel();
    await start(kernel);
    calls.length = 0;
    await Promise.all([seam().click("pause-all"), seam().click("pause-all")]);
    expect(calls.filter((c) => c === "POST /pause")).toHaveLength(1);
  });

  it("a failed action keeps the state as read and logs only the reason", async () => {
    const { kernel } = fakeKernel({}, { override: (method) => (method === "POST" ? { ok: false, status: 409, body: { error: "secret-body-text" } } : undefined) });
    await start(kernel);
    await seam().click("pause-all");
    expect(model().state).toBe("idle");
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines).toContain("loomwright-studio: tray: POST /pause failed: HTTP 409");
    expect(lines.join("\n")).not.toContain("secret-body-text");
  });
});

describe("a tray action that fails (D240)", () => {
  const recorded = (kernel: { request: unknown }) => vi.mocked(kernel.request as (req: { path: string; body?: unknown }) => unknown).mock.calls.map(([req]) => req).filter((req) => req.path === "/app/failures");

  it("a kill switch nobody can tell about is said in a box, with the actual error behind its second button, and kept", async () => {
    const boxes: Record<string, unknown>[] = [];
    electron.dialog.showMessageBox = vi.fn(async (options: Record<string, unknown>) => {
      boxes.push(options);
      return { response: boxes.length <= 2 ? 1 : 0 };
    });
    const { kernel } = fakeKernel({}, { override: (method, path) => (method === "POST" && path === "/stop-all" ? { ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } } : undefined) });
    const request = vi.spyOn(kernel, "request");
    await start(kernel);
    await seam().click("kill-switch");
    await vi.waitFor(() => expect(boxes).toHaveLength(3));
    expect(boxes[1]).toMatchObject({ message: "The kill switch may not have gone through.", detail: expect.stringContaining("Studio can't tell if that worked"), buttons: ["OK", "Show the actual error"] });
    expect(boxes[2]?.detail).toContain("Error: timeout");
    expect(recorded({ request })).toEqual([{ method: "POST", path: "/app/failures", body: expect.objectContaining({ action: "The kill switch", happened: "unknown", code: "timeout" }) }]);
  });

  it("a kill switch that is on but left something running is said in a box, and kept (D240)", async () => {
    const boxes: Record<string, unknown>[] = [];
    electron.dialog.showMessageBox = vi.fn(async (options: Record<string, unknown>) => (boxes.push(options), { response: boxes.length === 1 ? 1 : 0 }));
    const body = { engaged: true, sessions: [], lanes: [{ parent_run_id: "automate-1", lanes: [], error: "the lane table cannot be read" }] };
    const { kernel } = fakeKernel({}, { override: (method, path) => (method === "POST" && path === "/stop-all" ? { ok: true, status: 200, body } : undefined) });
    const request = vi.spyOn(kernel, "request");
    await start(kernel);
    await seam().click("kill-switch");
    await vi.waitFor(() => expect(boxes).toHaveLength(2));
    expect(boxes[1]).toMatchObject({ message: "The kill switch is on, but something may still be running.", detail: "Studio couldn't confirm that the lanes of run automate-1 stopped. Look at Sessions and Lanes." });
    expect(recorded({ request })).toEqual([{ method: "POST", path: "/app/failures", body: expect.objectContaining({ code: "not_all_stopped" }) }]);
  });

  it("an action that goes through opens no box", async () => {
    const { kernel } = fakeKernel();
    await start(kernel);
    await seam().click("pause-all");
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();
  });
});

describe("the kill switch and Resume (AC3)", () => {
  it("Cancel on the confirm sends nothing", async () => {
    const { kernel, calls } = fakeKernel();
    await start(kernel);
    calls.length = 0;
    await seam().click("kill-switch");
    expect(electron.dialog.showMessageBox).toHaveBeenCalledOnce();
    const options = vi.mocked(electron.dialog.showMessageBox).mock.calls[0]?.[0];
    expect(options).toMatchObject({ defaultId: 0, cancelId: 0 });
    expect((options?.buttons as string[])[0]).toBe("Cancel");
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);
    expect(model().state).toBe("idle");
  });

  it("only a confirm sends exactly one POST /stop-all", async () => {
    electron.dialog.showMessageBox = vi.fn(async () => ({ response: KILL_CONFIRM_BUTTONS.indexOf("Engage kill switch") }));
    const { kernel, calls } = fakeKernel();
    await start(kernel);
    calls.length = 0;
    await seam().click("kill-switch");
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual(["POST /stop-all"]);
    expect(model().state).toBe("killed");
    expect(item("kill-switch")?.enabled).toBe(false);
  });

  it("a confirm that cannot open sends nothing and throws nothing", async () => {
    electron.dialog.showMessageBox = vi.fn(async () => {
      throw new Error("no dialog");
    });
    const { kernel, calls } = fakeKernel();
    await start(kernel);
    calls.length = 0;
    await expect(seam().click("kill-switch")).resolves.toBeUndefined();
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  });

  it("Resume is enabled when killed or paused, and sends POST /resume", async () => {
    const { kernel, calls } = fakeKernel({ engaged: true });
    await start(kernel);
    expect(item("resume")?.enabled).toBe(true);
    calls.length = 0;
    await seam().click("resume");
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual(["POST /resume"]);
    expect(model().state).toBe("idle");

    const paused = fakeKernel({ paused: true });
    await start(paused.kernel);
    expect(item("resume")?.enabled).toBe(true);
  });

  it("Resume at rest is disabled and a press sends nothing", async () => {
    const { kernel, calls } = fakeKernel();
    await start(kernel);
    expect(item("resume")?.enabled).toBe(false);
    expect(menuItem("resume")?.enabled).toBe(false);
    calls.length = 0;
    await seam().click("resume");
    expect(calls).toEqual([]);
  });
});

describe("Open and Quit (AC5)", () => {
  it("Open shows the window", async () => {
    const { kernel } = fakeKernel();
    await start(kernel);
    menuItem("open")?.click?.();
    expect(showWindow).toHaveBeenCalledOnce();
  });

  it("Quit calls app.quit() and no kernel.request", async () => {
    const { kernel, calls } = fakeKernel();
    await start(kernel);
    calls.length = 0;
    menuItem("quit")?.click?.();
    await settle();
    expect(electron.app.quit).toHaveBeenCalledOnce();
    expect(calls).toEqual([]);
  });
});

describe("untrusted answers", () => {
  it("a {} /status body throws nothing and keeps the state as last read", async () => {
    let malformed = false;
    const { kernel, calls } = fakeKernel({ engaged: true }, { override: () => (malformed ? { ok: true, status: 200, body: {} } : undefined) });
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      await start(kernel);
      expect(model().state).toBe("killed");
      malformed = true;
      calls.length = 0;
      await seam().click("resume");
      expect(calls).toContain("GET /status");
      expect(model()).toMatchObject({ state: "killed", count: 0 });
      expect(warn.mock.calls.map((c) => String(c[0]))).toContain("loomwright-studio: tray: GET /status answered a body of the wrong shape");
      await settle();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it.each([
    ["a non-boolean engaged", { kill_switch: { engaged: "yes" }, sessions: [], cap_state: [] }],
    ["a non-boolean paused", { kill_switch: { engaged: false }, paused: "no", sessions: [], cap_state: [] }],
    ["no sessions array", { kill_switch: { engaged: false }, cap_state: [] }],
    ["a cap entry with no limits", { kill_switch: { engaged: false }, sessions: [], cap_state: [{}] }],
    ["null", null],
  ])("a /status body with %s from the start is a failed read", async (_name, body) => {
    const { kernel } = fakeKernel({ pending: 1 }, { override: (method, path) => (path === "/status" ? { ok: true, status: 200, body } : undefined) });
    await start(kernel);
    expect(model()).toMatchObject({ state: "unknown", count: 1 });
  });

  it("a good read, then an unreachable one: the state stays as last read, and the status line and tooltip say it is stale until a read answers", async () => {
    let down = false;
    const { kernel } = fakeKernel(
      { pending: 1 },
      { override: (method) => (down && method === "GET" ? { ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } } : undefined) },
    );
    await start(kernel);
    expect(model()).toMatchObject({ state: "waiting", stale: false, tooltip: "Loomwright Studio: waiting on you" });
    down = true;
    await seam().click("pause-all");
    expect(model()).toMatchObject({ state: "waiting", count: 1, title: "1", stale: true, tooltip: "Loomwright Studio: kernel not reached (last: waiting on you)" });
    expect(item("status")?.label).toBe("kernel not reached (last: waiting on you) · 1 waiting on you");
    expect(lastTray()?.tooltip).toBe("Loomwright Studio: kernel not reached (last: waiting on you)");
    expect(menuItem("status")?.label).toBe("kernel not reached (last: waiting on you) · 1 waiting on you");
    // The kernel is back: the next read clears it (the earlier POST /pause did land, so it now reads paused).
    down = false;
    await seam().click("pause-all");
    expect(model()).toMatchObject({ state: "paused", stale: false, tooltip: "Loomwright Studio: paused" });
  });

  it("a failed /approvals read alone also marks the tray stale", async () => {
    let malformed = false;
    const { kernel } = fakeKernel({}, { override: (_m, path) => (malformed && path === "/approvals" ? { ok: true, status: 200, body: {} } : undefined) });
    await start(kernel);
    malformed = true;
    await seam().click("pause-all");
    expect(model()).toMatchObject({ state: "paused", stale: true, tooltip: "Loomwright Studio: kernel not reached (last: paused)" });
  });

  it("a malformed /approvals body keeps the count as last read", async () => {
    let malformed = false;
    const { kernel } = fakeKernel({ pending: 2 }, { override: (_m, path) => (malformed && path === "/approvals" ? { ok: true, status: 200, body: { approvals: "x" } } : undefined) });
    await start(kernel);
    malformed = true;
    await seam().click("pause-all");
    expect(model()).toMatchObject({ state: "paused", count: 2 });
  });

  it("a request that rejects is a failed read, never an unhandled rejection", async () => {
    const kernel: KernelConnection = {
      connection: async () => ({ state: "connected", port: 1 }),
      voiceApproval: () => Promise.reject(new Error("boom")),
      clipPart: () => Promise.reject(new Error("boom")),
      request: async () => {
        throw new Error("boom");
      },
      openFeed: () => Promise.reject(new Error("no feed")),
    };
    await start(kernel);
    await seam().click("pause-all");
    expect(model().state).toBe("unknown");
  });
});

describe("the feed", () => {
  it("is single flight: no second openFeed while the first is pending", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { kernel, feeds } = fakeKernel();
    await start(kernel);
    expect(feeds).toHaveLength(1);
    vi.advanceTimersByTime(TRAY_POLL_MS * 3);
    await settle();
    expect(feeds).toHaveLength(1);
  });

  it("re-reads on each frame, and reopens from the last id after a close, on the next poll", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { kernel, feeds, calls } = fakeKernel();
    await start(kernel);
    feeds[0]?.open();
    await settle();
    calls.length = 0;
    // The feed is up: the poll does not read.
    vi.advanceTimersByTime(TRAY_POLL_MS);
    await settle();
    expect(calls).toEqual([]);
    // A reply being written (many a second) is not a reason to read.
    feeds[0]?.onFrame({ type: "reply_text", message_id: 9, agent: "wright", from: 0, text: "Three", whole: false });
    await settle();
    expect(calls).toEqual([]);

    feeds[0]?.onFrame({ type: "event", id: 41, at: "2026-10-23T00:00:00Z", kind: "x", session_id: null, task_id: null, payload: null });
    await settle();
    expect(calls).toContain("GET /status");

    feeds[0]?.onFrame({ type: "closed", code: 1011, reason: "" });
    await settle();
    expect(feeds).toHaveLength(1);
    vi.advanceTimersByTime(TRAY_POLL_MS);
    await settle();
    expect(feeds).toHaveLength(2);
    expect(feeds[1]?.after).toBe(41);
  });

  it("throttles feed-driven reads: a burst of frames reads at most once per window, and the last frame is never lost", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
    const { kernel, feeds, calls, world } = fakeKernel();
    await start(kernel);
    feeds[0]?.open();
    await settle();
    calls.length = 0;
    const frame = (id: number): FeedRelayFrame => ({ type: "event", id, at: "2026-10-23T00:00:00Z", kind: "x", session_id: null, task_id: null, payload: null });
    for (let id = 1; id <= 500; id += 1) feeds[0]?.onFrame(frame(id));
    await settle();
    // The first frame reads at once; the rest fold into one trailing read.
    expect(calls.filter((c) => c === "GET /status")).toHaveLength(1);
    world.paused = true;
    feeds[0]?.onFrame(frame(501));
    vi.advanceTimersByTime(TRAY_FEED_THROTTLE_MS);
    await settle();
    expect(calls.filter((c) => c === "GET /status")).toHaveLength(2);
    expect(model().state).toBe("paused");
    vi.advanceTimersByTime(TRAY_FEED_THROTTLE_MS * 4);
    await settle();
    expect(calls.filter((c) => c === "GET /status")).toHaveLength(2);
  });

  it("a backward wall-clock step never holds feed-driven reads: the next frame after the window still reads", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
    const { kernel, feeds, calls, world } = fakeKernel({ pending: 3 });
    await start(kernel);
    feeds[0]?.open();
    await settle();
    calls.length = 0;
    const frame = (id: number): FeedRelayFrame => ({ type: "event", id, at: "2026-10-23T00:00:00Z", kind: "x", session_id: null, task_id: null, payload: null });
    feeds[0]?.onFrame(frame(1));
    await settle();
    expect(calls.filter((c) => c === "GET /status")).toHaveLength(1);
    vi.advanceTimersByTime(TRAY_FEED_THROTTLE_MS);
    // The clock steps back an hour (an NTP step after wake).
    vi.setSystemTime(Date.now() - 60 * 60 * 1000);
    world.paused = true;
    feeds[0]?.onFrame(frame(2));
    await settle();
    expect(calls.filter((c) => c === "GET /status")).toHaveLength(2);
    expect(model().state).toBe("paused");
    expect(model().stale).toBe(false);
    // A frame inside the window is owed, and read when the window closes, not an hour later.
    world.paused = false;
    feeds[0]?.onFrame(frame(3));
    vi.advanceTimersByTime(TRAY_FEED_THROTTLE_MS);
    await settle();
    expect(calls.filter((c) => c === "GET /status")).toHaveLength(3);
    expect(model().state).toBe("waiting");
  });

  it("a heartbeat that does not advance the cursor reads nothing; one that does reads", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
    const { kernel, feeds, calls } = fakeKernel();
    await start(kernel);
    feeds[0]?.open();
    await settle();
    calls.length = 0;
    for (let i = 0; i < 50; i += 1) feeds[0]?.onFrame({ type: "heartbeat", latest_id: 0 } as FeedRelayFrame);
    vi.advanceTimersByTime(TRAY_FEED_THROTTLE_MS * 2);
    await settle();
    expect(calls).toEqual([]);
    feeds[0]?.onFrame({ type: "heartbeat", latest_id: 3 } as FeedRelayFrame);
    await settle();
    expect(calls).toContain("GET /status");
  });

  it("an action's re-read is immediate, not throttled", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { kernel, feeds, calls } = fakeKernel();
    await start(kernel);
    feeds[0]?.open();
    await settle();
    const frame: FeedRelayFrame = { type: "event", id: 1, at: "2026-10-23T00:00:00Z", kind: "x", session_id: null, task_id: null, payload: null };
    feeds[0]?.onFrame(frame);
    await settle();
    calls.length = 0;
    await seam().click("pause-all");
    expect(calls).toEqual(["POST /pause", "GET /status", "GET /approvals", "GET /browser/tasks"]);
    expect(model().state).toBe("paused");
  });

  it("polls while the feed is down", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { kernel, feeds, calls } = fakeKernel();
    await start(kernel);
    feeds[0]?.open(false);
    await settle();
    calls.length = 0;
    vi.advanceTimersByTime(TRAY_POLL_MS);
    await settle();
    expect(calls).toContain("GET /status");
    expect(feeds).toHaveLength(2);
  });

  it("starts no timer that keeps the process alive", async () => {
    const spy = vi.spyOn(globalThis, "setInterval");
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    try {
      const { kernel, feeds } = fakeKernel();
      await start(kernel);
      feeds[0]?.open();
      await settle();
      // Two frames inside one throttle window start the trailing timer.
      feeds[0]?.onFrame({ type: "heartbeat", latest_id: 1 } as FeedRelayFrame);
      feeds[0]?.onFrame({ type: "heartbeat", latest_id: 2 } as FeedRelayFrame);
      const handles = spy.mock.results.map((r) => r.value as NodeJS.Timeout);
      expect(handles.length).toBeGreaterThan(0);
      for (const handle of handles) {
        expect(handle.hasRef()).toBe(false);
        clearInterval(handle);
      }
      const throttle = timeouts.mock.calls.findIndex((c) => c[1] !== undefined && c[1] > 0 && c[1] <= TRAY_FEED_THROTTLE_MS);
      expect(throttle).toBeGreaterThanOrEqual(0);
      const handle = timeouts.mock.results[throttle]?.value as NodeJS.Timeout;
      expect(handle.hasRef()).toBe(false);
      clearTimeout(handle);
    } finally {
      spy.mockRestore();
      timeouts.mockRestore();
    }
  });
});

describe("the tray on Windows", () => {
  interface Drawn {
    readonly sizes: readonly { scaleFactor: number; width: number; buffer: Buffer }[];
  }
  it("draws the picture in white on a dark taskbar and black on a light one, at every size Windows asks for", async () => {
    electron.theme.shouldUseDarkColorsForSystemIntegratedUI = true;
    const { kernel } = fakeKernel();
    const stop = createTray({ kernel, showWindow, showBrowser, windows: true });
    await settle();
    expect(electron.trays).toHaveLength(1);
    expect((electron.trays[0]?.image as Drawn).sizes.map((one) => [one.scaleFactor, one.width, one.buffer.length / one.width / 4])).toEqual([[1, 16, 16], [1.25, 20, 20], [1.5, 24, 24], [2, 32, 32], [3, 48, 48]]);
    // The white is whole, and stronger than the Mac's.
    expect([...((electron.trays[0]?.image as Drawn).sizes[0]?.buffer.subarray(0, 4) ?? [])]).toEqual([255, 255, 255, 150]);
    electron.theme.shouldUseDarkColorsForSystemIntegratedUI = false;
    for (const listener of electron.theme.listeners) listener();
    expect([...((electron.trays[0]?.image as Drawn).sizes[0]?.buffer.subarray(0, 4) ?? [])]).toEqual([0, 0, 0, 150]);
    stop();
    expect(electron.theme.listeners.size).toBe(0);
  });

  it("opens Studio on a plain click, and says how many wait in its tip", async () => {
    const { kernel } = fakeKernel({ pending: 2 });
    stops.push(createTray({ kernel, showWindow, showBrowser, windows: true }));
    await settle();
    expect(electron.trays[0]?.tooltip).toBe("Loomwright Studio: 2 waiting on you");
    expect(showWindow).not.toHaveBeenCalled();
    electron.trays[0]?.onClick?.();
    expect(showWindow).toHaveBeenCalledOnce();
  });

  it("the Mac's tray has no click of its own, a template picture and the plain tip", async () => {
    const { kernel } = fakeKernel({ pending: 2 });
    await start(kernel);
    expect(electron.trays[0]?.onClick).toBeUndefined();
    expect((electron.trays[0]?.image as { template: boolean }).template).toBe(true);
    expect(electron.trays[0]?.tooltip).toBe("Loomwright Studio: waiting on you");
    expect(electron.theme.listeners.size).toBe(0);
  });
});

describe("the browser's globe", () => {
  const task = (id: number, agent = "wright") => ({ id, agent });
  /** A kernel whose browser task the test sets; Stop ends it. */
  function browsing(running: { id: number; agent: string } | undefined, agents: unknown[] = [{ id: "wright", display_name: "Wright" }, { id: "scout", display_name: "Scout" }]) {
    const now = { running, down: false, refuses: false };
    const fake = fakeKernel({}, {
      override: (method, path) => {
        if (path === "/agents") return { ok: true, status: 200, body: { agents } };
        if (path === "/browser/tasks") return now.down ? { ok: false, status: 500, body: { error: "internal" } } : { ok: true, status: 200, body: { running: now.running?.id ?? null, tasks: now.running === undefined ? [] : [now.running] } };
        if (method === "POST" && path === "/browser/tasks/:id/stop") {
          if (now.refuses) return { ok: false, status: 500, body: { error: "internal" } };
          now.running = undefined;
          return { ok: true, status: 200, body: { stopped: true } };
        }
        return undefined;
      },
    });
    return { ...fake, now };
  }
  const reread = async (): Promise<void> => {
    await seam().click("resume");
    await seam().click("pause-all");
    await seam().click("unpause");
    await settle();
  };

  it("is not there while nothing works in the browser", async () => {
    await start(browsing(undefined).kernel);
    expect(electron.trays).toHaveLength(1);
    expect(seam().browser()).toBeUndefined();
  });

  it("says who works, shows the browser, and stops that task by its number; then it is gone", async () => {
    const { kernel, calls } = browsing(task(7, "scout"));
    const asked = vi.spyOn(kernel, "request");
    await start(kernel);
    expect(electron.trays).toHaveLength(2);
    expect(lastTray()?.tooltip).toBe("Scout is using Studio's browser");
    expect(lastTray()?.menu?.template.map((i) => [i.label, i.enabled])).toEqual([["Scout is using Studio's browser", false], ["Show it", true], ["Stop", true]]);
    menuItem("show")?.click?.();
    expect(showBrowser).toHaveBeenCalledOnce();
    expect(calls.some((c) => c.startsWith("POST"))).toBe(false);
    await seam().clickBrowser("stop");
    await settle();
    expect(asked).toHaveBeenCalledWith({ method: "POST", path: "/browser/tasks/:id/stop", params: { id: 7 } });
    expect(lastTray()?.gone).toBe(true);
    expect(seam().browser()).toBeUndefined();
  });

  it("is made once for a task, however often the kernel is read, and its picture never changes (D112)", async () => {
    await start(browsing(task(7)).kernel);
    await reread();
    expect(electron.trays).toHaveLength(2);
    expect(lastTray()).toMatchObject({ setImages: 0, image: { template: true } });
  });

  it("stays when a read fails, and when Stop fails, and says so", async () => {
    const { kernel, now } = browsing(task(7));
    await start(kernel);
    now.down = true;
    await reread();
    expect(seam().browser()?.task).toBe(7);
    now.refuses = true;
    await seam().clickBrowser("stop");
    await settle();
    expect(electron.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("Stop the browser task") as unknown }));
    expect(seam().browser()?.items.find((i) => i.id === "stop")).toMatchObject({ label: "Stop", enabled: true });
  });
});

describe("the e2e seam", () => {
  it("a packaged app sets no seam, even with the env var", async () => {
    electron.app.isPackaged = true;
    const { kernel } = fakeKernel();
    await start(kernel);
    expect((globalThis as Record<string, unknown>)[TRAY_SEAM_GLOBAL]).toBeUndefined();
  });

  it("an unpackaged app without the env var sets no seam", async () => {
    vi.stubEnv(TRAY_SEAM_ENV, "");
    const { kernel } = fakeKernel();
    await start(kernel);
    expect((globalThis as Record<string, unknown>)[TRAY_SEAM_GLOBAL]).toBeUndefined();
  });

  it("keeps the model and the seam when the platform has no tray", async () => {
    electron.trayThrows = true;
    const { kernel } = fakeKernel({ pending: 1 });
    await start(kernel);
    expect(electron.trays).toHaveLength(0);
    expect(model()).toMatchObject({ state: "waiting", count: 1 });
  });
});

describe("Wright above other apps (D323)", () => {
  it("has its lines only while the window says so, between Open and the rest, and passes a press on", async () => {
    const { kernel } = fakeKernel();
    const press = vi.fn();
    let lines: ReturnType<Floating["menu"]> = [];
    let changed = (): void => undefined;
    stops.push(createTray({ kernel, showWindow, showBrowser, floating: { attend: () => undefined, end: () => undefined, menu: () => lines, press, onMenu: (told) => void (changed = told) } }));
    await settle();
    expect(item("floating")).toBeUndefined();
    lines = [{ id: "floating", label: "Hide floating Wright" }, { id: "floating-keys", label: "Use floating Wright with the keyboard" }];
    changed();
    expect(lastTray()?.menu?.template.map((i) => i.label ?? "—").slice(0, 7)).toEqual(["idle · 0 waiting on you", "—", "Open Loomwright Studio", "Hide floating Wright", "Use floating Wright with the keyboard", "—", "Pause all"]);
    await seam().click("floating");
    expect(press.mock.calls).toEqual([["floating"]]);
    lines = [];
    changed();
    await seam().click("floating");
    expect(press).toHaveBeenCalledTimes(1);
  });
});
