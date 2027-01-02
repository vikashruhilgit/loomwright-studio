// The window pin (Criterion 8): the main process's one window is
// context-isolated, with no Node integration, sandboxed, and loads the
// preload; the renderer can't open windows or navigate away; and the main
// process answers the bridge's channels only for its own window.
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => {
  const windows: {
    options: Record<string, unknown>;
    contents?: unknown;
    sent: [string, unknown][];
    openHandler?: () => unknown;
    navigate?: (e: { preventDefault(): void }) => void;
    contextMenu?: (e: unknown, params: unknown) => void;
    loaded?: string;
    /** How often its page was loaded again. */
    reloads?: number;
    /** `nativeTheme.themeSource` at the moment this window was constructed. */
    themeAtCreation?: string;
  }[] = [];
  /** The windows themselves; `windows` has what each one holds. */
  const frames: unknown[] = [];
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  // The app's own preferences live in a throwaway dir (the unpackaged-run seam), seeded with a dark theme.
  const fs = process.getBuiltinModule("node:fs");
  const prefsDir = fs.mkdtempSync(`${process.getBuiltinModule("node:os").tmpdir()}/studio-main-test-`);
  fs.writeFileSync(`${prefsDir}/prefs.json`, JSON.stringify({ notifications: true, theme: "dark" }));
  process.env.STUDIO_APP_PREFS_DIR = prefsDir;
  // The main process's resolved data dir, a real throwaway dir so the kernel-log channel can find (or not find) a file in it.
  const dataDir = fs.mkdtempSync(`${process.getBuiltinModule("node:os").tmpdir()}/studio-main-data-`);
  // What the mocked OS holds and was asked: the login item, the theme, the folders `shell.openPath` was handed
  // and the paths `shell.showItemInFolder` was handed.
  const os = { login: { openAtLogin: false, status: "not-registered" }, loginSets: [] as unknown[], themeSource: "system", opened: [] as string[], shown: [] as string[] };
  // The folder picker: every `dialog.showOpenDialog` call (the parent window's contents, or none, and the options), and what it answers next.
  const picker = {
    calls: [] as { parent: unknown; options: unknown }[],
    answer: { canceled: false, filePaths: ["/Users/o/code/studio-sandbox"] } as unknown,
  };
  // The application menu set, every context menu popped up, and every clipboard write.
  const menus = { app: undefined as unknown, popups: [] as { template: unknown; options: unknown }[], clipboard: [] as string[] };
  // The microphone permission macOS holds, and every question it was asked to show.
  const mic = { status: "not-determined", asked: [] as string[] };
  // A talk's stand-in microphone, and what listens to the app, the window, its page and the Mac, by event name.
  const talk = { open: 0, opened: 0 };
  // What the app told its keeper, on Windows.
  const keeper: string[] = [];
  // The addresses of its own it told Electron about, and answers.
  const schemes: unknown[] = [];
  const events = new Map<string, ((...args: unknown[]) => void)[]>();
  const on = (name: string, listener: unknown): void => void events.set(name, [...(events.get(name) ?? []), listener as (...args: unknown[]) => void]);
  Object.assign(process, { getSystemVersion: () => "26.0" });
  return {
    talk,
    keeper,
    schemes,
    events,
    on,
    mic,
    menus,
    windows,
    frames,
    handlers,
    prefsDir,
    dataDir,
    os,
    picker,
    permission: undefined as undefined | ((c: unknown, p: string, decide: (ok: boolean) => void) => void),
  };
});

/** The kernel connection, faked: each `openFeed` waits until the test opens it. */
const kernel = vi.hoisted(() => {
  const feeds: { after: number; onFrame: (f: unknown) => void; closed: boolean; open: () => void }[] = [];
  // What `connection()` answers; a test sets it to try a kernel that is not connected.
  const where: { current: unknown } = { current: { state: "connected", port: 1 } };
  // Every address `shell.openExternal` was handed.
  const opened: string[] = [];
  // What `request()` answers; a test sets it to try a kernel answer that carries an address.
  const answer: { current: unknown } = { current: { ok: true, status: 200, body: {} } };
  return { feeds, where, opened, answer };
});

vi.mock("./kernel-connection", () => ({
  API_HOST: "127.0.0.1",
  createKernelConnection: () => ({
    connection: async () => kernel.where.current,
    request: async () => kernel.answer.current,
    voiceApproval: async () => ({ ok: true, status: 200, body: { on: false } }),
    openFeed: (after: number, onFrame: (f: unknown) => void) =>
      new Promise((done) => {
        const feed = {
          after,
          onFrame,
          closed: false,
          open: () => done({ state: { state: "connected", port: 1 }, handle: { close: () => void (feed.closed = true) } }),
        };
        kernel.feeds.push(feed);
      }),
  }),
}));

// The data dir is the test's own, and nothing reads a token.
/**
 * Tests never start a keeper: on Windows it would be a program of its own that outlives them. Its type is the real one's,
 * because only Windows uses it, and a stand-in that fell behind would be found only there.
 */
vi.mock("./keeper", () => {
  const standIn: typeof import("./keeper") = {
    KEEPER_WORD: "keeper",
    isKeeperStart: () => false,
    keeperDir: () => "",
    runKeeper: async () => undefined,
    createOwnKeeper: () => ({ start: () => void electron.keeper.push("start"), opened: () => void electron.keeper.push("opened"), leave: () => void electron.keeper.push("leave") }),
  };
  return standIn;
});

// Only Windows has one, and it would look at the computer that runs the tests.
vi.mock("./setup", () => ({ isSetupAction: () => false, isMacSetupAction: () => false, setUpMac: async () => undefined, playedPcFile: () => undefined, setUpWindows: () => ({ begin: async () => undefined, get: async () => ({ step: "none" }), press: async () => undefined }) }));

/** How often the saved logins were locked (D316). */
const logins = vi.hoisted(() => ({ locks: 0 }));
vi.mock("./wallet/logins", async (original) => {
  const real = await original<typeof import("./wallet/logins")>();
  const createSavedLogins: typeof real.createSavedLogins = (options) => {
    const made = real.createSavedLogins(options);
    return { ...made, lock: () => ((logins.locks += 1), made.lock()) };
  };
  return { ...real, createSavedLogins };
});

vi.mock("./kernel-place", async (original) => ({
  ...(await original<typeof import("./kernel-place")>()),
  resolveDataDir: () => electron.dataDir,
  tokenReaderFor: () => async () => undefined,
}));

// The real rules of a talk, over a stand-in microphone that macOS allows.
vi.mock("./talk", async (original) => {
  const real = await original<typeof import("./talk")>();
  const ears = {
    problem: () => null,
    open: () => {
      electron.talk.open += 1;
      electron.talk.opened += 1;
      return { close: () => void (electron.talk.open -= 1) };
    },
    speak: () => ({ close: () => undefined, tell: () => undefined }),
  };
  return { ...real, macEars: () => ears, createTalk: (parts: Parameters<typeof real.createTalk>[0]) => real.createTalk({ ...parts, microphone: async () => "allowed" }) };
});

vi.mock("electron", () => {
  class WebContentsView {
    readonly webContents: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      const record: (typeof electron.windows)[number] = { options, sent: [], themeAtCreation: electron.os.themeSource };
      electron.windows.push(record);
      this.webContents = {
        setWindowOpenHandler: (handler: () => unknown) => {
          record.openHandler = handler;
        },
        on: (event: string, listener: (e: { preventDefault(): void }) => void) => {
          electron.on(`page ${event}`, listener);
          if (event === "will-navigate") record.navigate = listener;
          if (event === "context-menu") record.contextMenu = listener as unknown as (e: unknown, params: unknown) => void;
        },
        send: (channel: string, value: unknown) => void record.sent.push([channel, value]),
        isDestroyed: () => false,
        once: () => undefined,
        loadFile: async (path: string) => void (record.loaded = path),
        reload: () => void (record.reloads = (record.reloads ?? 0) + 1),
      };
      record.contents = this.webContents;
    }
    setBounds(): void {}
    setBackgroundColor(): void {}
  }
  const SCREEN = { id: 1, workArea: { x: 0, y: 25, width: 1440, height: 875 } };
  class BaseWindow {
    readonly contentView = { addChildView: (): void => undefined, on: (): void => undefined, getBounds: () => ({ x: 0, y: 0, width: 1180, height: 760 }) };
    constructor() {
      electron.frames.push(this);
    }
    once(): void {}
    isDestroyed(): boolean {
      return false;
    }
    on(event: string, listener: unknown): void {
      electron.on(`window ${event}`, listener);
    }
    show(): void {}
    isMinimized(): boolean {
      return false;
    }
  }
  return {
    BaseWindow,
    WebContentsView,
    app: {
      isPackaged: false,
      getAppPath: () => "/the/app",
      getPath: (name: string) => (name === "home" ? "/Users/o" : electron.prefsDir),
      getLoginItemSettings: () => ({ ...electron.os.login }),
      setLoginItemSettings: (settings: { openAtLogin: boolean }) => {
        electron.os.loginSets.push(settings);
        electron.os.login = { openAtLogin: settings.openAtLogin, status: settings.openAtLogin ? "enabled" : "not-registered" };
      },
      whenReady: async () => undefined,
      requestSingleInstanceLock: () => true,
      setAppUserModelId: () => undefined,
      on: (event: string, listener: unknown) => electron.on(`app ${event}`, listener),
      prependOnceListener: (event: string, listener: unknown) => electron.on(`app ${event}`, listener),
      quit: () => undefined,
    },
    powerMonitor: { on: (event: string, listener: unknown) => electron.on(`mac ${event}`, listener) },
    ipcMain: {
      handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
        electron.handlers.set(channel, handler);
      },
    },
    session: {
      defaultSession: {
        setPermissionRequestHandler: (handler: (c: unknown, p: string, decide: (ok: boolean) => void) => void) => {
          electron.permission = handler;
        },
        protocol: { handle: (scheme: string) => void electron.schemes.push(`answers ${scheme}`) },
      },
    },
    protocol: { registerSchemesAsPrivileged: (schemes: unknown) => void electron.schemes.push(schemes) },
    Tray: class {
      on(): void {}
      setImage(): void {}
      setTitle(): void {}
      setToolTip(): void {}
      setContextMenu(): void {}
    },
    Menu: {
      buildFromTemplate: (template: unknown) => ({
        template,
        popup: (options: unknown) => void electron.menus.popups.push({ template, options }),
      }),
      setApplicationMenu: (menu: unknown) => void (electron.menus.app = menu),
    },
    clipboard: { writeText: async (text: string) => void electron.menus.clipboard.push(text) },
    nativeImage: {
      createFromBitmap: () => ({ setTemplateImage: (): void => undefined, resize: () => ({ toBitmap: () => Buffer.alloc(0) }) }),
      createEmpty: () => ({ addRepresentation: (): void => undefined }),
    },
    systemPreferences: {
      on: () => undefined,
      subscribeWorkspaceNotification: (event: string, listener: unknown) => electron.on(`mac ${event}`, listener),
      getAnimationSettings: () => ({ prefersReducedMotion: false }),
      getMediaAccessStatus: () => electron.mic.status,
      askForMediaAccess: async (kind: string) => {
        electron.mic.asked.push(kind);
        electron.mic.status = "granted";
        return true;
      },
    },
    dialog: {
      showMessageBox: async () => ({ response: 0 }),
      showOpenDialog: async (...args: unknown[]) => {
        const [first, second] = args;
        const parented = args.length > 1;
        electron.picker.calls.push({ parent: parented ? (first as { webContents?: unknown }).webContents : undefined, options: parented ? second : first });
        if (electron.picker.answer instanceof Error) throw electron.picker.answer;
        return electron.picker.answer;
      },
    },
    screen: { getPrimaryDisplay: () => SCREEN, getAllDisplays: () => [SCREEN] },
    nativeTheme: {
      on: () => undefined,
      get themeSource() {
        return electron.os.themeSource;
      },
      set themeSource(value: string) {
        electron.os.themeSource = value;
      },
    },
    shell: {
      openExternal: async (url: string) => {
        kernel.opened.push(url);
      },
      openPath: async (path: string) => {
        electron.os.opened.push(path);
        return "";
      },
      showItemInFolder: (path: string) => {
        electron.os.shown.push(path);
      },
    },
  };
});


beforeAll(async () => {
  await import("./main");
  await vi.waitFor(() => expect(electron.windows).toHaveLength(1));
});

afterAll(() => {
  process.getBuiltinModule("node:fs").rmSync(electron.prefsDir, { recursive: true, force: true });
  process.getBuiltinModule("node:fs").rmSync(electron.dataDir, { recursive: true, force: true });
});

describe("the main window", () => {
  it("is context-isolated, with no Node integration, sandboxed", () => {
    const prefs = electron.windows[0]?.options.webPreferences as Record<string, unknown>;
    expect(prefs.contextIsolation).toBe(true);
    expect(prefs.nodeIntegration).toBe(false);
    expect(prefs.sandbox).toBe(true);
    expect(prefs.webSecurity).toBe(true);
  });

  it("loads the built preload and the built renderer from the app", () => {
    const prefs = electron.windows[0]?.options.webPreferences as Record<string, unknown>;
    expect(prefs.preload).toBe(join("/the/app", "dist-electron", "preload.cjs"));
    expect(electron.windows[0]?.loaded).toBe(join("/the/app", "dist", "index.html"));
  });

  it("denies every new window, every navigation and every permission", () => {
    expect(electron.windows[0]?.openHandler?.()).toEqual({ action: "deny" });
    const prevented = vi.fn();
    electron.windows[0]?.navigate?.({ preventDefault: prevented });
    expect(prevented).toHaveBeenCalledOnce();
    const decide = vi.fn();
    electron.permission?.(undefined, "media", decide);
    expect(decide).toHaveBeenCalledWith(false);
  });

  it("still refuses its own window the microphone, the camera and everything else, before and after the owner's press", async () => {
    const own = electron.windows[0]?.contents;
    // Electron's list, from `setPermissionRequestHandler`'s documentation.
    const every = ["clipboard-read", "clipboard-sanitized-write", "display-capture", "fullscreen", "geolocation", "idle-detection", "media", "mediaKeySystem", "midi", "midiSysex", "notifications", "pointerLock", "keyboardLock", "openExternal", "speaker-selection", "storage-access", "top-level-storage-access", "window-management", "fileSystem", "unknown"];
    const ask = electron.permission as unknown as (c: unknown, p: string, decide: (ok: boolean) => void, details: unknown) => void;
    const answers = (): boolean[] => {
      const got: boolean[] = [];
      for (const contents of [own, {}, undefined]) {
        for (const permission of every) ask(contents, permission, (ok) => void got.push(ok), {});
        for (const mediaTypes of [["audio"], ["video"], ["audio", "video"], []]) ask(contents, "media", (ok) => void got.push(ok), { mediaTypes });
      }
      return got;
    };
    expect(new Set(answers())).toEqual(new Set([false]));
    electron.mic.status = "not-determined";
    await electron.handlers.get("studio:microphone:ask")?.({ sender: own });
    // Off a Mac, `microphone.ts` never asks; the refusals below hold either way.
    expect(electron.mic.status).toBe(process.platform === "darwin" ? "granted" : "not-determined");
    expect(answers()).toHaveLength(3 * (every.length + 4));
    expect(new Set(answers())).toEqual(new Set([false]));
  });

  it("has one address of its own, which may stream and nothing more", () => {
    expect(electron.schemes).toEqual([[{ scheme: "frame-clip", privileges: { standard: true, stream: true } }], "answers frame-clip"]);
  });

  it("handles exactly the bridge's channels, and refuses a caller that is not its window", async () => {
    expect([...electron.handlers.keys()].sort()).toEqual([
      "studio:browser:can",
      "studio:browser:place",
      "studio:choose-folder",
      "studio:connection",
      "studio:feed:subscribe",
      "studio:feed:unsubscribe",
      ...(process.platform === "win32" ? [] : ["studio:floating:get", "studio:floating:set", "studio:floating:tell", "studio:floating:wants:get"]),
      "studio:home-dir",
      "studio:kept-tabs:act",
      "studio:kept-tabs:get",
      "studio:kernel-update:get",
      "studio:kernel-update:keep",
      "studio:kernel-update:start",
      "studio:kernel-update:stop",
      "studio:mac-setup:get",
      "studio:mac-setup:press",
      "studio:microphone:ask",
      "studio:microphone:get",
      "studio:microphone:settings",
      "studio:open-external",
      "studio:own-tabs:act",
      "studio:own-tabs:get",
      "studio:own-tabs:place",
      "studio:own-tabs:read",
      "studio:own-tabs:still",
      "studio:prefs:get",
      "studio:prefs:set",
      "studio:quit:answer",
      "studio:quit:waits",
      "studio:request",
      "studio:reveal-data-dir",
      "studio:reveal-kernel-log",
      "studio:setup:get",
      "studio:setup:press",
      "studio:talk-phrases:cancel",
      "studio:talk-phrases:check",
      "studio:talk-phrases:get",
      "studio:talk-phrases:listen",
      "studio:talk-phrases:remove",
      "studio:talk-phrases:reset",
      "studio:talk-phrases:save",
      "studio:talk:cards",
      "studio:talk:hold",
      "studio:talk:limits:get",
      "studio:talk:limits:set",
      "studio:talk:mute",
      "studio:talk:speak",
      "studio:talk:start",
      "studio:talk:stop",
      "studio:talk:stop-card",
      "studio:talk:tone:get",
      "studio:talk:tone:set",
      "studio:voice-approval:cancel",
      "studio:voice-approval:get",
      "studio:voice-approval:listen",
      "studio:voice-approval:save",
      "studio:voice-approval:set",
      "studio:voice-approval:weakness",
      "studio:voice:get",
      "studio:voice:more",
      "studio:voice:play",
      "studio:voice:set",
      "studio:voice:stop",
    ]);
    const handler = electron.handlers.get("studio:request");
    await expect(Promise.resolve(handler?.({ sender: {} }, { method: "GET", path: "/status" }))).rejects.toThrow("refused");
    await expect(Promise.resolve(handler?.({ sender: electron.windows[0]?.contents }, { method: "GET", path: "/status" }))).resolves.toEqual({
      ok: true,
      status: 200,
      body: {},
    });
  });
});

describe("copy and paste", () => {
  const flags = { canCut: false, canCopy: true, canPaste: false, canSelectAll: true, canUndo: false, canRedo: false };
  type Item = { id?: string; role?: string; label?: string; submenu?: Item[]; click?: () => void };

  it("pops up a context menu over the window built from the event's params", () => {
    const record = electron.windows[0];
    expect(record?.contextMenu).toBeTypeOf("function");
    const before = electron.menus.popups.length;
    record?.contextMenu?.({}, { isEditable: false, selectionText: "node forks.js", linkURL: "https://github.com/o/r/pull/1", editFlags: flags });
    const shown = electron.menus.popups[before];
    expect((shown?.options as { window?: unknown }).window).toBe(electron.frames[0]);
    const items = shown?.template as Item[];
    expect(items.map((i) => i.id ?? i.role ?? "-")).toEqual(["copy-link", "-", "copy", "-", "selectAll"]);
    items[0]?.click?.();
    expect(electron.menus.clipboard.at(-1)).toBe("https://github.com/o/r/pull/1");
  });

  it("sets an application menu with an Edit menu of the copy and paste roles", () => {
    const menu = electron.menus.app as { template: Item[] };
    const edit = menu.template.find((m) => m.label === "Edit");
    expect(edit?.submenu?.map((i) => i.role).filter((r) => r !== undefined)).toEqual(expect.arrayContaining(["undo", "redo", "cut", "copy", "paste", "selectAll"]));
  });
});

describe("the open-external channel", () => {
  const START = "http://127.0.0.1:1/connectors/github/app/start?state=abc";
  const owner = () => ({ sender: electron.windows[0]?.contents });
  const open = (url: unknown, event: unknown = owner()) => Promise.resolve(electron.handlers.get("studio:open-external")?.(event, url));
  const connected = { state: "connected", port: 1 };

  beforeEach(() => {
    kernel.opened.length = 0;
    kernel.where.current = connected;
  });
  afterEach(() => {
    kernel.where.current = connected;
  });

  it("opens each of the three allowed forms in the system browser and answers true", async () => {
    for (const url of [START, "https://github.com/settings/installations", "https://github.com/settings/apps/my-app"]) {
      await expect(open(url)).resolves.toBe(true);
    }
    expect(kernel.opened).toEqual([START, "https://github.com/settings/installations", "https://github.com/settings/apps/my-app"]);
  });

  it("refuses a caller that is not the window, and opens nothing", async () => {
    await expect(open(START, { sender: {} })).rejects.toThrow("refused");
    await expect(open(START, { sender: undefined })).rejects.toThrow("refused");
    expect(kernel.opened).toEqual([]);
  });

  it("answers false for an address off the allowlist, and opens nothing", async () => {
    for (const url of [
      "https://example.com/",
      "https://github.com/settings/apps",
      "http://127.0.0.1:2/connectors/github/app/start?state=abc",
      "http://localhost:1/connectors/github/app/start?state=abc",
      "javascript:alert(1)",
      "file:///etc/passwd",
    ]) {
      await expect(open(url)).resolves.toBe(false);
    }
    expect(kernel.opened).toEqual([]);
  });

  it("answers false for an argument that is not a string, and opens nothing", async () => {
    for (const arg of [undefined, null, 7, { href: START }, [START]]) {
      await expect(open(arg)).resolves.toBe(false);
    }
    expect(kernel.opened).toEqual([]);
  });

  it("answers false while the kernel is not connected, even for an allowed address, and opens nothing", async () => {
    for (const state of [
      { state: "not_installed", dataDir: "/the/data" },
      { state: "unreachable", reason: "api_unreachable" },
    ]) {
      kernel.where.current = state;
      await expect(open(START)).resolves.toBe(false);
      await expect(open("https://github.com/settings/installations")).resolves.toBe(false);
    }
    expect(kernel.opened).toEqual([]);
  });

  it("follows the kernel's current port at call time", async () => {
    kernel.where.current = { state: "connected", port: 2 };
    await expect(open(START)).resolves.toBe(false);
    await expect(open("http://127.0.0.1:2/connectors/github/app/start?state=abc")).resolves.toBe(true);
    expect(kernel.opened).toEqual(["http://127.0.0.1:2/connectors/github/app/start?state=abc"]);
  });

  it("answers false when the system browser can't be opened, without leaking the address", async () => {
    const { shell } = await import("electron");
    const original = shell.openExternal;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    shell.openExternal = async () => {
      throw new Error(`no handler for ${START}`);
    };
    try {
      await expect(open(START)).resolves.toBe(false);
      expect(warn.mock.calls.flat().join(" ")).not.toContain("state=abc");
    } finally {
      shell.openExternal = original;
      warn.mockRestore();
    }
  });

  it("leaves the window's navigation and window-open guards in place", () => {
    expect(electron.windows[0]?.openHandler?.()).toEqual({ action: "deny" });
  });

  describe("an address the kernel answered", () => {
    const AUTHORIZE = "https://auth.atlassian.com/authorize?state=abc123";
    const UPGRADE = "https://github.com/apps/loomwright-studio/installations/new/permissions?target_id=9";
    const request = (req: unknown, answer: unknown) => {
      kernel.answer.current = answer;
      return Promise.resolve(electron.handlers.get("studio:request")?.(owner(), req));
    };
    const connectReq = (kind: string) => ({ method: "POST", path: "/connectors/mcp/:kind/connect", params: { kind } });
    const connectAnswer = (url: string, expires = new Date(Date.now() + 600_000).toISOString()) => ({ ok: true, status: 200, body: { authorize_url: url, expires_at: expires } });
    const cancel = (kind: string) => request({ method: "POST", path: "/connectors/mcp/:kind/connect/cancel", params: { kind } }, { ok: true, status: 200, body: {} });

    afterEach(async () => {
      await cancel("jira");
      await cancel("clickup");
      await request({ method: "GET", path: "/connectors/github/app/upgrade" }, { ok: true, status: 200, body: { url: null } });
      kernel.answer.current = { ok: true, status: 200, body: {} };
    });

    it("refuses the address before the kernel has answered it", async () => {
      await expect(open(AUTHORIZE)).resolves.toBe(false);
      await expect(open(UPGRADE)).resolves.toBe(false);
      expect(kernel.opened).toEqual([]);
    });

    it("opens a connect's authorize_url and hands the renderer the answer unchanged", async () => {
      const answer = connectAnswer(AUTHORIZE);
      await expect(request(connectReq("jira"), answer)).resolves.toBe(answer);
      await expect(open(AUTHORIZE)).resolves.toBe(true);
      await expect(open(`${AUTHORIZE}&x=1`)).resolves.toBe(false);
      await expect(open("https://example.com/")).resolves.toBe(false);
      expect(kernel.opened).toEqual([AUTHORIZE]);
    });

    it("opens the App upgrade url", async () => {
      await request({ method: "GET", path: "/connectors/github/app/upgrade" }, { ok: true, status: 200, body: { url: UPGRADE } });
      await expect(open(UPGRADE)).resolves.toBe(true);
      expect(kernel.opened).toEqual([UPGRADE]);
    });

    it("refuses an authorize_url once its window has expired", async () => {
      await request(connectReq("jira"), connectAnswer(AUTHORIZE, new Date(Date.now() - 1_000).toISOString()));
      await expect(open(AUTHORIZE)).resolves.toBe(false);
      expect(kernel.opened).toEqual([]);
    });

    it("refuses an authorize_url after that kind's cancel", async () => {
      await request(connectReq("jira"), connectAnswer(AUTHORIZE));
      await cancel("jira");
      await expect(open(AUTHORIZE)).resolves.toBe(false);
      expect(kernel.opened).toEqual([]);
    });

    it("refuses an authorize_url once the next connect has replaced it", async () => {
      const next = "https://auth.atlassian.com/authorize?state=second";
      await request(connectReq("jira"), connectAnswer(AUTHORIZE));
      await request(connectReq("jira"), connectAnswer(next));
      await expect(open(AUTHORIZE)).resolves.toBe(false);
      await expect(open(next)).resolves.toBe(true);
    });

    it("remembers nothing from a refused connect, and still refuses while the kernel is not connected", async () => {
      await request(connectReq("jira"), { ok: false, status: 409, body: { error: "connect_in_progress", message: "x" } });
      await expect(open(AUTHORIZE)).resolves.toBe(false);
      await request(connectReq("jira"), connectAnswer(AUTHORIZE));
      kernel.where.current = { state: "unreachable", reason: "api_unreachable" };
      await expect(open(AUTHORIZE)).resolves.toBe(false);
      expect(kernel.opened).toEqual([]);
    });

    it("opens the two fixed policy-card pages and refuses their off-list neighbours", async () => {
      for (const url of ["https://github.com/acme/widgets/settings", "https://github.com/settings/billing/plans"]) await expect(open(url)).resolves.toBe(true);
      for (const url of ["https://github.com/acme/widgets/settings?x=1", "https://github.com/acme/widgets/settings/branches", "https://github.com/-acme/widgets/settings", "https://github.com/settings/billing"]) {
        await expect(open(url)).resolves.toBe(false);
      }
      expect(kernel.opened).toEqual(["https://github.com/acme/widgets/settings", "https://github.com/settings/billing/plans"]);
    });

    it("refuses a caller that is not the window, and remembers nothing from it", async () => {
      kernel.answer.current = connectAnswer(AUTHORIZE);
      await expect(Promise.resolve(electron.handlers.get("studio:request")?.({ sender: {} }, connectReq("jira")))).rejects.toThrow("refused");
      await expect(open(AUTHORIZE)).resolves.toBe(false);
    });
  });
});

describe("the preferences channels", () => {
  const owner = () => ({ sender: electron.windows[0]?.contents });
  const call = (channel: string, event: unknown, ...args: unknown[]) => Promise.resolve(electron.handlers.get(channel)?.(event, ...args));

  beforeEach(() => {
    electron.os.loginSets.length = 0;
    electron.os.opened.length = 0;
  });

  it("applies the stored theme before the window is created", () => {
    expect(electron.windows[0]?.themeAtCreation).toBe("dark");
    expect(electron.os.themeSource).toBe("dark");
  });

  it("refuses a caller that is not the window, on each channel, and changes and opens nothing", async () => {
    const [asked, opened] = [[...electron.mic.asked], [...kernel.opened]];
    for (const sender of [{}, undefined]) {
      await expect(call("studio:prefs:get", { sender })).rejects.toThrow("refused");
      await expect(call("studio:prefs:set", { sender }, { theme: "light", launchAtLogin: true })).rejects.toThrow("refused");
      await expect(call("studio:reveal-data-dir", { sender })).rejects.toThrow("refused");
      for (const channel of ["get", "set", "play", "stop", "more"]) await expect(call(`studio:voice:${channel}`, { sender }, { wordsPerMinute: 300 })).rejects.toThrow("refused");
      for (const channel of ["get", "ask", "settings"]) await expect(call(`studio:microphone:${channel}`, { sender })).rejects.toThrow("refused");
      for (const channel of ["start", "stop"]) await expect(call(`studio:talk:${channel}`, { sender })).rejects.toThrow("refused");
    }
    expect(electron.os.loginSets).toEqual([]);
    expect(electron.os.opened).toEqual([]);
    expect(electron.mic.asked).toEqual(asked);
    expect(electron.talk.opened).toBe(0);
    expect(kernel.opened).toEqual(opened);
    expect(electron.os.themeSource).toBe("dark");
  });

  it("answers the window's get and applies its valid set", async () => {
    await expect(call("studio:prefs:get", owner())).resolves.toEqual({ launchAtLogin: { enabled: false, status: "not-registered" }, theme: "dark" });
    await expect(call("studio:prefs:set", owner(), { launchAtLogin: true, theme: "light" })).resolves.toEqual({
      launchAtLogin: { enabled: true, status: "enabled" },
      theme: "light",
    });
    expect(electron.os.loginSets).toEqual([{ openAtLogin: true }]);
    expect(electron.os.themeSource).toBe("light");
  });

  it("refuses an invalid patch without throwing, answering the unchanged state", async () => {
    await expect(call("studio:prefs:set", owner(), { theme: "purple", launchAtLogin: false })).resolves.toMatchObject({ theme: "light", launchAtLogin: { enabled: true } });
    await expect(call("studio:prefs:set", owner(), "dark")).resolves.toMatchObject({ theme: "light" });
    expect(electron.os.loginSets).toEqual([]);
  });

  it("reveals the main process's own data dir and ignores any argument the renderer sends", async () => {
    await expect(call("studio:reveal-data-dir", owner())).resolves.toBe(true);
    await expect(call("studio:reveal-data-dir", owner(), "/Users/o/.ssh")).resolves.toBe(true);
    expect(electron.os.opened).toEqual([electron.dataDir, electron.dataDir]);
  });
});

describe("the home-dir channel", () => {
  const owner = () => ({ sender: electron.windows[0]?.contents });
  const call = (event: unknown, ...args: unknown[]) => Promise.resolve(electron.handlers.get("studio:home-dir")?.(event, ...args));

  it("answers the main process's home folder, with or without an argument", async () => {
    await expect(call(owner())).resolves.toBe("/Users/o");
    await expect(call(owner(), "userData")).resolves.toBe("/Users/o");
  });

  it("refuses a caller that is not the window", async () => {
    for (const sender of [{}, undefined]) await expect(call({ sender })).rejects.toThrow("refused");
  });
});

describe("the choose-folder channel", () => {
  const owner = () => ({ sender: electron.windows[0]?.contents });
  const call = (event: unknown, ...args: unknown[]) => Promise.resolve(electron.handlers.get("studio:choose-folder")?.(event, ...args));

  beforeEach(() => {
    electron.picker.calls.length = 0;
    electron.picker.answer = { canceled: false, filePaths: ["/Users/o/code/studio-sandbox"] };
  });

  it("opens a choose-a-folder sheet on the owner's window and answers the chosen absolute path", async () => {
    await expect(call(owner())).resolves.toBe("/Users/o/code/studio-sandbox");
    expect(electron.picker.calls).toEqual([{ parent: electron.windows[0]?.contents, options: { properties: ["openDirectory"] } }]);
  });

  it("ignores any argument the renderer sends: the options are the main process's own", async () => {
    await expect(call(owner(), { defaultPath: "/Users/o/.ssh", properties: ["openFile", "showHiddenFiles"] })).resolves.toBe("/Users/o/code/studio-sandbox");
    expect(electron.picker.calls.map((c) => c.options)).toEqual([{ properties: ["openDirectory"] }]);
  });

  it("answers null when the owner cancels, chooses nothing, or the answer is not an absolute path", async () => {
    for (const answer of [
      { canceled: true, filePaths: [] },
      { canceled: true, filePaths: ["/Users/o/code/x"] },
      { canceled: false, filePaths: [] },
      { canceled: false, filePaths: ["code/relative"] },
    ]) {
      electron.picker.answer = answer;
      await expect(call(owner()), JSON.stringify(answer)).resolves.toBeNull();
    }
  });

  it("rejects when the dialog can't be shown, so the renderer does not read it as a cancel", async () => {
    electron.picker.answer = new Error("no dialog");
    await expect(call(owner())).rejects.toThrow("no dialog");
  });

  it("refuses a caller that is not the window, and opens no dialog", async () => {
    for (const sender of [{}, undefined]) await expect(call({ sender })).rejects.toThrow("refused");
    expect(electron.picker.calls).toEqual([]);
  });
});

describe("the kernel-log channel", () => {
  const fs = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  const owner = () => ({ sender: electron.windows[0]?.contents });
  const call = (event: unknown, ...args: unknown[]) => Promise.resolve(electron.handlers.get("studio:reveal-kernel-log")?.(event, ...args));
  const logsDir = () => path.join(electron.dataDir, "logs");
  const logFile = () => path.join(logsDir(), "kernel.err.log");

  beforeEach(() => {
    electron.os.shown.length = 0;
    fs.rmSync(logsDir(), { recursive: true, force: true });
  });
  afterEach(() => {
    fs.rmSync(logsDir(), { recursive: true, force: true });
  });

  it("reveals <dataDir>/logs/kernel.err.log and ignores any argument the renderer sends", async () => {
    fs.mkdirSync(logsDir());
    fs.writeFileSync(logFile(), "boot\n");
    await expect(call(owner())).resolves.toBe("revealed");
    await expect(call(owner(), "/Users/o/.ssh")).resolves.toBe("revealed");
    await expect(call(owner(), { path: "/etc/passwd" })).resolves.toBe("revealed");
    expect(electron.os.shown).toEqual([logFile(), logFile(), logFile()]);
  });

  it("refuses a caller that is not the window, and reveals nothing", async () => {
    fs.mkdirSync(logsDir());
    fs.writeFileSync(logFile(), "boot\n");
    for (const sender of [{}, undefined]) await expect(call({ sender })).rejects.toThrow("refused");
    expect(electron.os.shown).toEqual([]);
  });

  it("answers missing, and reveals nothing, when there is no log, no logs folder, or the path is not a file", async () => {
    await expect(call(owner())).resolves.toBe("missing");
    fs.mkdirSync(logsDir());
    await expect(call(owner())).resolves.toBe("missing");
    fs.mkdirSync(logFile());
    await expect(call(owner())).resolves.toBe("missing");
    fs.rmSync(logsDir(), { recursive: true });
    fs.writeFileSync(logsDir(), "a file where the folder should be");
    await expect(call(owner())).resolves.toBe("missing");
    expect(electron.os.shown).toEqual([]);
  });

  it("answers failed, and reveals nothing, when the log cannot be read for any other reason, without leaking the path", async () => {
    fs.mkdirSync(logsDir());
    // A link that points at itself: stat fails with ELOOP, not ENOENT.
    fs.symlinkSync(logFile(), logFile());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await expect(call(owner())).resolves.toBe("failed");
      expect(warn.mock.calls.flat().join(" ")).not.toContain(electron.dataDir);
    } finally {
      warn.mockRestore();
    }
    expect(electron.os.shown).toEqual([]);
  });
});

describe("the feed relay", () => {
  const subscribe = (after: unknown) => electron.handlers.get("studio:feed:subscribe")?.({ sender: electron.windows[0]?.contents }, after) as Promise<unknown>;
  const unsubscribe = () => electron.handlers.get("studio:feed:unsubscribe")?.({ sender: electron.windows[0]?.contents }) as Promise<unknown>;

  it("forwards the open feed's frames to the window, from a sanitised `after`", async () => {
    kernel.feeds.length = 0;
    const done = subscribe(-3);
    kernel.feeds[0]?.open();
    await done;
    expect(kernel.feeds[0]?.after).toBe(0);
    kernel.feeds[0]?.onFrame({ type: "heartbeat", latest_id: 1 });
    expect(electron.windows[0]?.sent.at(-1)).toEqual(["studio:feed:frame", { type: "heartbeat", latest_id: 1 }]);
    await unsubscribe();
    expect(kernel.feeds[0]?.closed).toBe(true);
  });

  it("closes a feed that a later subscribe or an unsubscribe superseded while it was opening", async () => {
    kernel.feeds.length = 0;
    electron.windows[0]?.sent.splice(0);
    const first = subscribe(1);
    const second = subscribe(2);
    kernel.feeds[1]?.open();
    kernel.feeds[0]?.open();
    await Promise.all([first, second]);
    expect(kernel.feeds[0]?.closed).toBe(true);
    expect(kernel.feeds[1]?.closed).toBe(false);
    kernel.feeds[0]?.onFrame({ type: "heartbeat", latest_id: 9 });
    expect(electron.windows[0]?.sent).toEqual([]);

    const third = subscribe(3);
    await unsubscribe();
    kernel.feeds[2]?.open();
    await third;
    expect(kernel.feeds[1]?.closed).toBe(true);
    expect(kernel.feeds[2]?.closed).toBe(true);
  });
});

describe("a window whose page ended", () => {
  it("B2: loads it again", () => {
    for (const listener of electron.events.get("page render-process-gone") ?? []) listener({}, { reason: "crashed" });
    expect(electron.windows[0]?.reloads).toBe(1);
  });
});

describe("a talk's microphone", () => {
  const own = () => ({ sender: electron.windows[0]?.contents });
  const fire = (name: string, ...args: unknown[]): void => {
    expect(electron.events.get(name) ?? []).not.toHaveLength(0);
    for (const listener of electron.events.get(name) ?? []) listener(...args);
  };

  // `why`: what the window is told, when it didn't end the talk itself. Closing comes last: no window is left after it.
  it.each([
    ["hold", null, () => electron.handlers.get("studio:talk:hold")?.(own())],
    ["mute", null, () => electron.handlers.get("studio:talk:mute")?.(own())],
    ["End talk", null, () => electron.handlers.get("studio:talk:stop")?.(own())],
    ["a reload", null, () => fire("page did-start-navigation", { isMainFrame: true, isSameDocument: false })],
    ["a crashed page", null, () => fire("page render-process-gone", {}, { reason: "crashed" })],
    ["sleep", "asleep", () => fire("mac suspend")],
    ["a locked screen", "locked", () => fire("mac lock-screen")],
    // The screen's own sleep is a macOS notice.
    ...(process.platform === "darwin" ? [["a dark screen", "dark", () => fire("mac NSWorkspaceScreensDidSleepNotification")] as const] : []),
    ["quitting", null, () => fire("app before-quit")],
    ["closing the window", null, () => fire("window closed")],
  ] as const)("%s closes it at once", async (_name, why, end) => {
    await expect(electron.handlers.get("studio:talk:start")?.(own())).resolves.toBe("started");
    expect(electron.talk.open).toBe(1);
    void end();
    expect(electron.talk.open).toBe(0);
    if (why !== null) expect(electron.windows[0]?.sent.filter(([channel]) => channel !== "studio:kept-tabs:changed").at(-1)).toEqual(["studio:talk:event", { t: "ended", why }]);
  });

  it("locks the saved logins when the Mac is left alone, somebody else's account comes to the front, and on quit", () => {
    for (const event of ["mac suspend", "mac lock-screen", "mac user-did-resign-active", "app before-quit"]) {
      const before = logins.locks;
      fire(event, { preventDefault: () => undefined });
      expect([event, logins.locks]).toEqual([event, before + 1]);
    }
  });

  it("isn't closed by moving between Studio's own screens", async () => {
    // The first window has closed; `activate` makes the next.
    fire("app activate");
    const next = { sender: electron.windows[1]?.contents };
    await electron.handlers.get("studio:talk:start")?.(next);
    fire("page did-start-navigation", { isMainFrame: true, isSameDocument: true });
    fire("page did-start-navigation", { isMainFrame: false, isSameDocument: false });
    expect(electron.talk.open).toBe(1);
    await electron.handlers.get("studio:talk:stop")?.(next);
    expect(electron.talk.open).toBe(0);
  });
});

// Last, because Studio has quit then.
describe.runIf(process.platform === "win32")("the app and its keeper, on Windows", () => {
  it("tries a missing keeper anew when Studio is opened again, and starts none once Studio quits", () => {
    electron.keeper.length = 0;
    const tell = (event: string, ...args: unknown[]): void => electron.events.get(event)?.forEach((told) => told(...args));
    tell("app second-instance", {}, []);
    expect(electron.keeper).toEqual(["opened"]);
    tell("app before-quit", { preventDefault: () => undefined });
    expect(electron.keeper).toEqual(["opened", "leave"]);
  });
});
