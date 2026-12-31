// The preload pin (Criterion 8): exactly one key, `api`, goes on `window`
// through `contextBridge.exposeInMainWorld`, and it only forwards to the main
// process over IPC: no `ipcRenderer`, no channel names, no Node API and no
// token reach the renderer.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { HAS_KEPT_TABS, HAS_OWN_TABS } from "./channels";

const electron = vi.hoisted(() => ({
  exposed: [] as { key: string; value: unknown }[],
  invoked: [] as { channel: string; args: unknown[] }[],
  listeners: new Map<string, ((event: unknown, value: unknown) => void)[]>(),
}));

vi.mock("electron", () => ({
  contextBridge: {
    exposeInMainWorld: (key: string, value: unknown) => {
      electron.exposed.push({ key, value });
    },
  },
  webFrame: { getZoomFactor: () => 1.25 },
  ipcRenderer: {
    invoke: async (channel: string, ...args: unknown[]) => {
      electron.invoked.push({ channel, args });
      return { channel };
    },
    on: (channel: string, listener: (event: unknown, value: unknown) => void) => {
      electron.listeners.set(channel, [...(electron.listeners.get(channel) ?? []), listener]);
    },
    removeListener: (channel: string, listener: (event: unknown, value: unknown) => void) => {
      electron.listeners.set(
        channel,
        (electron.listeners.get(channel) ?? []).filter((l) => l !== listener),
      );
    },
  },
}));

// The Mac's bridge, whatever computer runs this: it has every part. What Windows leaves out is its own test below.
beforeAll(async () => {
  const real = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
  Object.defineProperty(process, "platform", { ...real, value: "darwin" });
  try {
    await import("./preload");
  } finally {
    Object.defineProperty(process, "platform", real);
  }
});

function bridge(): Record<string, unknown> {
  return electron.exposed[0]?.value as Record<string, unknown>;
}

describe("the preload bridge", () => {
  it("exposes exactly one key, api, once", () => {
    expect(electron.exposed.map((e) => e.key)).toEqual(["api"]);
  });

  it("has the owner's own tabs only where the main process says so, with just their seven calls", async () => {
    expect(bridge()).not.toHaveProperty("ownTabs");
    process.argv.push(HAS_OWN_TABS);
    vi.resetModules();
    await import("./preload");
    process.argv.pop();
    const own = (electron.exposed.pop()?.value as { ownTabs: Record<string, (...args: unknown[]) => unknown> }).ownTabs;
    expect(Object.keys(own).sort()).toEqual(["act", "get", "onState", "place", "read", "still", "zoom"]);
    const before = electron.invoked.length;
    await own.get?.();
    await own.act?.({ do: "new" }, "more");
    await own.place?.(null, "none");
    await own.place?.(null, "none", true);
    await own.place?.(null, "over", undefined, true, "more");
    await own.read?.(1, "https://shop.example/", "more");
    await own.still?.(1, "https://shop.example/", "more");
    expect(own.zoom?.()).toBe(1.25);
    expect(electron.invoked.splice(before)).toEqual([
      { channel: "studio:own-tabs:get", args: [] },
      { channel: "studio:own-tabs:act", args: [{ do: "new" }] },
      { channel: "studio:own-tabs:place", args: [null, "none", undefined, undefined] },
      { channel: "studio:own-tabs:place", args: [null, "none", true, undefined] },
      { channel: "studio:own-tabs:place", args: [null, "over", undefined, true] },
      { channel: "studio:own-tabs:read", args: [1, "https://shop.example/"] },
      { channel: "studio:own-tabs:still", args: [1, "https://shop.example/"] },
    ]);
  });

  it("has the kept sign-ins only where the main process says so, and hears only whether they are locked", async () => {
    expect(bridge()).not.toHaveProperty("keptTabs");
    process.argv.push(HAS_KEPT_TABS);
    vi.resetModules();
    await import("./preload");
    process.argv.pop();
    const kept = (electron.exposed.pop()?.value as { keptTabs: Record<string, (...args: unknown[]) => unknown> }).keptTabs;
    expect(Object.keys(kept).sort()).toEqual(["act", "get", "onChange"]);
    const before = electron.invoked.length;
    await kept.get?.("more");
    await kept.act?.({ do: "lock" }, "more");
    expect(electron.invoked.splice(before)).toEqual([
      { channel: "studio:kept-tabs:get", args: [] },
      { channel: "studio:kept-tabs:act", args: [{ do: "lock" }] },
    ]);
    const heard = vi.fn();
    kept.onChange?.(heard);
    for (const listener of electron.listeners.get("studio:kept-tabs:changed") ?? []) listener({}, { locked: true, waiting: 1 });
    expect(heard.mock.calls).toEqual([[{ locked: true, waiting: 1 }]]);
  });

  it("holds only the bridge's methods: nothing that is ipcRenderer, a Node API or a secret", () => {
    const api = bridge();
    expect(Object.keys(api).sort()).toEqual(["browser", "chooseFolder", "connection", "feed", "floating", "homeDir", "microphone", "onHistorySwipe", "onNavigate", "openExternal", "platform", "prefs", "quit", "request", "revealKernelLog", "talk", "talkPhrases", "voice", "voiceApproval"]);
    expect(Object.keys(api.voice as object).sort()).toEqual(["get", "more", "play", "set", "stop"]);
    expect(Object.keys(api.microphone as object).sort()).toEqual(["ask", "get", "openSettings"]);
    expect(Object.keys(api.talk as object).sort()).toEqual(["cards", "hold", "limits", "mute", "onEvent", "setLimits", "setTone", "speak", "start", "stop", "stopCard", "tone"]);
    expect(Object.keys(api.talkPhrases as object).sort()).toEqual(["cancel", "check", "get", "listen", "onTry", "remove", "reset", "save"]);
    expect(Object.keys(api.floating as object).sort()).toEqual(["get", "onPress", "onWants", "set", "tell", "wants"]);
    expect(Object.keys(api.feed as object).sort()).toEqual(["onFrame", "subscribe", "unsubscribe"]);
    expect(Object.keys(api.prefs as object).sort()).toEqual(["get", "revealDataDir", "set"]);
    expect(Object.keys(api.browser as object).sort()).toEqual(["can", "onShown", "place"]);
    expect(Object.keys(api.quit as object).sort()).toEqual(["answer", "onAsked", "waits"]);
    const parts = [api.browser, api.quit, api.feed, api.prefs, api.voice, api.microphone, api.talk, api.floating, api.voiceApproval, api.talkPhrases];
    for (const value of [...Object.values(api), ...parts.flatMap((part) => Object.values(part as object))]) {
      if (!parts.includes(value) && value !== api.platform) expect(typeof value).toBe("function");
    }
    expect(JSON.stringify(Object.keys(api))).not.toMatch(/token|ipc|require|process/i);
  });

  it("gives the computer's name and nothing more", async () => {
    expect(bridge()["platform"]).toBe("mac");
    const real = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
    try {
      for (const [os, name] of [["win32", "windows"], ["linux", "mac"], ["darwin", "mac"]] as const) {
        Object.defineProperty(process, "platform", { ...real, value: os });
        vi.resetModules();
        await import("./preload");
        const api = electron.exposed.pop()?.value as Record<string, unknown>;
        expect(api.platform).toBe(name);
        // Windows has no talk yet, so its window is given nothing to start one with.
        expect(["voice", "microphone", "talk", "floating", "voiceApproval", "talkPhrases"].filter((part) => part in api)).toEqual(name === "windows" ? [] : ["voice", "microphone", "talk", "floating", "voiceApproval", "talkPhrases"]);
        // The first start is Windows' alone, and gives the page three calls.
        expect(Object.keys((api.setup as object | undefined) ?? {})).toEqual(name === "windows" ? ["get", "press", "onState"] : []);
      }
    } finally {
      Object.defineProperty(process, "platform", real);
    }
  });

  it("forwards each call to the main process over its channel", async () => {
    const api = bridge() as unknown as {
      connection(): Promise<unknown>;
      request(r: unknown): Promise<unknown>;
      feed: { subscribe(after: number): Promise<unknown>; unsubscribe(): Promise<unknown> };
      openExternal(url: string): Promise<unknown>;
      homeDir(...args: unknown[]): Promise<unknown>;
      chooseFolder(...args: unknown[]): Promise<unknown>;
      revealKernelLog(...args: unknown[]): Promise<unknown>;
      prefs: { get(): Promise<unknown>; set(patch: unknown): Promise<unknown>; revealDataDir(...args: unknown[]): Promise<unknown> };
      voice: { get(): Promise<unknown>; set(patch: unknown): Promise<unknown>; play(...args: unknown[]): Promise<unknown>; stop(...args: unknown[]): Promise<unknown>; more(...args: unknown[]): Promise<unknown> };
      microphone: { get(...args: unknown[]): Promise<unknown>; ask(...args: unknown[]): Promise<unknown>; openSettings(...args: unknown[]): Promise<unknown> };
      talk: { tone(...args: unknown[]): Promise<unknown>; setTone(...args: unknown[]): Promise<unknown>; hold(...args: unknown[]): Promise<unknown>; limits(...args: unknown[]): Promise<unknown>; setLimits(...args: unknown[]): Promise<unknown>; speak(...args: unknown[]): Promise<unknown>; start(...args: unknown[]): Promise<unknown>; stop(...args: unknown[]): Promise<unknown> };
    };
    const request = { method: "GET", path: "/status" };
    await api.connection();
    await api.request(request);
    await api.feed.subscribe(7);
    await api.feed.unsubscribe();
    await api.openExternal("https://github.com/settings/installations");
    await api.homeDir("x");
    await api.chooseFolder({ defaultPath: "/Users/o/.ssh" });
    await api.revealKernelLog("/Users/o/.ssh");
    await api.prefs.get();
    await api.prefs.set({ theme: "dark" });
    await api.prefs.revealDataDir("/Users/o/.ssh");
    await api.voice.get();
    await api.voice.set({ wordsPerMinute: 200 });
    await api.voice.play("words from the renderer");
    await api.voice.stop("x");
    await api.voice.more("x-apple.systempreferences:other");
    await api.microphone.get("camera");
    await api.microphone.ask("camera");
    await api.microphone.openSettings("x-apple.systempreferences:other");
    await api.talk.start("/bin/sh");
    await api.talk.stop("x");
    await api.talk.speak({ t: "hush", n: 1 }, "x");
    await api.talk.hold("x");
    await api.talk.limits("x");
    await api.talk.setLimits({ quiet: null }, "x");
    await api.talk.tone("x");
    await api.talk.setTone("off", "x");
    expect(electron.invoked).toEqual([
      { channel: "studio:connection", args: [] },
      { channel: "studio:request", args: [request] },
      { channel: "studio:feed:subscribe", args: [7] },
      { channel: "studio:feed:unsubscribe", args: [] },
      { channel: "studio:open-external", args: ["https://github.com/settings/installations"] },
      // The home folder sends nothing: an argument is dropped at the preload.
      { channel: "studio:home-dir", args: [] },
      // The folder picker sends nothing: the main process owns the dialog's options.
      { channel: "studio:choose-folder", args: [] },
      // The kernel log sends nothing: the main process reveals its own log, never a path from the renderer.
      { channel: "studio:reveal-kernel-log", args: [] },
      { channel: "studio:prefs:get", args: [] },
      { channel: "studio:prefs:set", args: [{ theme: "dark" }] },
      // Reveal sends nothing: the main process opens its own data dir, never a path from the renderer.
      { channel: "studio:reveal-data-dir", args: [] },
      { channel: "studio:voice:get", args: [] },
      { channel: "studio:voice:set", args: [{ wordsPerMinute: 200 }] },
      // Play sends nothing: the main process speaks its own sample, never words from the renderer.
      { channel: "studio:voice:play", args: [] },
      { channel: "studio:voice:stop", args: [] },
      // The pages of System Settings and the microphone send nothing: the main process names both itself.
      { channel: "studio:voice:more", args: [] },
      { channel: "studio:microphone:get", args: [] },
      { channel: "studio:microphone:ask", args: [] },
      { channel: "studio:microphone:settings", args: [] },
      { channel: "studio:talk:start", args: [] },
      { channel: "studio:talk:stop", args: [] },
      { channel: "studio:talk:speak", args: [{ t: "hush", n: 1 }] },
      { channel: "studio:talk:hold", args: [] },
      { channel: "studio:talk:limits:get", args: [] },
      { channel: "studio:talk:limits:set", args: [{ quiet: null }] },
      { channel: "studio:talk:tone:get", args: [] },
      { channel: "studio:talk:tone:set", args: ["off"] },
    ]);
  });

  it("hands a listener only the payload, never the IPC event, and unsubscribes it", () => {
    const api = bridge() as unknown as { feed: { onFrame(l: (f: unknown) => void): () => void } };
    const seen: unknown[] = [];
    const off = api.feed.onFrame((frame) => seen.push(frame));
    const [listener] = electron.listeners.get("studio:feed:frame") ?? [];
    listener?.({ sender: "the IPC event" }, { type: "heartbeat", latest_id: 3 });
    expect(seen).toEqual([{ type: "heartbeat", latest_id: 3 }]);
    off();
    expect(electron.listeners.get("studio:feed:frame")).toEqual([]);
  });
});
