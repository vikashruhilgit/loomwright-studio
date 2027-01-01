// The Electron main process: thin on purpose (D10). It owns the window, the
// kernel connection (through a `KernelPlace`: where it is and its token), the tray
// and the `loomwright-studio://` scheme. The renderer reaches the kernel only
// through the preload's `window.api`, and every API call is made here, so the
// token never enters the renderer, which is the surface that renders
// untrusted text (invariant 3).
import "./closed-output"; // First: whatever comes after it may log.
import "./start-options"; // Before anything else of Studio's: it ends a packaged start that was given a debug option.
import "./quiet-failures";
import "./late-failures";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Menu, app, clipboard, dialog, ipcMain, powerMonitor, safeStorage, screen, session, shell, systemPreferences } from "electron";
import type { BrowserWindowConstructorOptions, IpcMainInvokeEvent, OpenDialogOptions, WebContents } from "electron";
import type { ApiRequest, FeedRelayFrame, KernelLogReveal, KernelUpdate, KeptTabsAnswer, KeptTabsLock, KeptTabsState, OwnPageStill, OwnPageText, OwnTabsState, PhraseTry, SetupState, TalkCards, TalkEnd, TalkEvent } from "../src/api/contract";
import type { MacSetupState } from "../src/api/mac-setup";
import { createPhraseStore, fakeVaultThatAsks } from "./approval-phrase";
import type { Vault } from "./approval-phrase";
import { startAppHeartbeat } from "./app-heartbeat";
import { createFindBox } from "./browser/find-box";
import { createBrowserLink } from "./browser/kernel-link";
import { createBrowserOnScreen } from "./browser/on-screen";
import type { BrowserOnScreen } from "./browser/on-screen";
import type { OwnerBrowser } from "./browser/owner-browser";
import { createQuitQuestion } from "./browser/quit-question";
import type { QuitQuestion } from "./browser/quit-question";
import type { SignedInSites } from "./browser/signed-in";
import { keptTabsAct, keptTabsAction, keptTabsState, mayHaveOwnTabs, mayKeepSignIns, mayShowPage, setUpBrowser, setUpOwnerBrowser, setUpSavedLogins, setUpSignedIn, setUpWallet } from "./browser";
import { CHANNELS, HAS_KEPT_TABS, HAS_MAC_SETUP, HAS_OWN_TABS, PLAYS_WINDOWS } from "./channels";
import { appMenuTemplate, contextMenuTemplate } from "./context-menu";
import { DEEP_LINK_SCHEME, linkIn, registerDeepLinks } from "./deeplink";
import { showsWindow } from "./hidden-window";
import { createKernelConnection } from "./kernel-connection";
import type { FeedHandle, KernelConnection } from "./kernel-connection";
import { askUpdate } from "./keeper/door";
import { createOwnKeeper, isKeeperStart, keeperDir, runKeeper } from "./keeper";
import { macKernelPlace, resolveDataDir, tokenReaderFor, usesFixtureKernel, windowsKernelPlace } from "./kernel-place";
import type { KernelPlace } from "./kernel-place";
import { runningIn } from "./update";
import { createMicrophone, fakeMicrophone, macMicrophone } from "./microphone";
import type { Microphone } from "./microphone";
import { NO_KERNEL_URLS, isAllowedExternal, rememberKernelUrl } from "./open-external";
import type { KernelUrls } from "./open-external";
import { APP_USER_MODEL_ID } from "./notices";
import { createPreferences, prefsDirFor, usesFakeOs } from "./settings";
import type { Preferences } from "./settings";
import { isMacSetupAction, isSetupAction, playedPcFile, setUpMac, setUpWindows } from "./setup";
import type { MacSetup, Setup } from "./setup";
import { createTalk, fakeEars, helperDir, macEars } from "./talk";
import { createPhraseTries } from "./phrase-tries";
import type { PhraseTries } from "./phrase-tries";
import { createTalkLimits } from "./talk-limits";
import type { TalkLimitsStore } from "./talk-limits";
import { createTalkTone } from "./talk-tone";
import type { TalkToneStore } from "./talk-tone";
import { allWays, clashes, createTalkPhrases } from "./talk-phrases";
import { MUTE } from "../src/shell/said";
import type { TalkPhrasesSetup } from "./talk-phrases";
import type { Talk } from "./talk";
import { createFloating } from "./floating";
import { loadNative, nativeFile } from "./floating-native";
import { createTray, trayShown } from "./tray";
import { BROWSER_ROUTE } from "../src/screens/menubar/state";
import { createVoice, fakeSpeaker, macSpeaker } from "./voice";
import { createVoiceApproval } from "./voice-approval";
import type { VoiceApproval } from "./voice-approval";
import { createVoiceApprovalSetup } from "./voice-approval-setup";
import type { VoiceApprovalSetup } from "./voice-approval-setup";
import type { Voice } from "./voice";
import { createStudioWindow } from "./studio-window";
import type { StudioWindow } from "./studio-window";
import { MAC_FRAME, followTheme, windowsFrame } from "./window-frame";
import { SMALLEST, createWindowPlaces } from "./window-place";
import { createWindowReload } from "./window-reload";
import { isUninstallStart, runUninstall } from "./uninstall";

const WINDOWS = process.platform === "win32";

/** The window's options, in the frame its computer draws. The three security settings are pinned by `electron/main.test.ts`. */
export function windowOptions(preload: string, frame: BrowserWindowConstructorOptions = MAC_FRAME): BrowserWindowConstructorOptions {
  return {
    title: "Loomwright Studio",
    width: 1180,
    height: 760,
    minWidth: SMALLEST.width,
    minHeight: SMALLEST.height,
    show: false,
    ...frame,
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  };
}

/**
 * The kernel service's own log, under the data dir. Mirrors `STDERR_LOG_FILENAME` in `kernel/src/service/launchd.ts`
 * (kept under `<dataDir>/logs/`); the app does not import kernel sources.
 */
const KERNEL_LOG_FILE = join("logs", "kernel.err.log");

/** Wires the bridge's channels to `kernel`, answering only `owner`'s window. */
type UpdateWord = "update" | "update start" | "update stop";

function handleBridge(kernel: KernelConnection, prefs: Preferences, voice: Voice, microphone: Microphone, talk: Talk, talkLimits: TalkLimitsStore, talkTone: TalkToneStore, approval: VoiceApproval, phrase: VoiceApprovalSetup, talkPhrases: TalkPhrasesSetup, onScreen: BrowserOnScreen, quitting: QuitQuestion, dataDir: string, setup: Setup | undefined, macSetup: MacSetup | undefined, updateOf: ((word: UpdateWord) => Promise<KernelUpdate>) | undefined, ownTabs: OwnerBrowser | undefined, keptTabs: () => SignedInSites | undefined, owner: () => StudioWindow | undefined): void {
  const fromOwner = (event: IpcMainInvokeEvent): boolean => event.sender === owner()?.webContents;
  let feed: FeedHandle | undefined;
  // The addresses the kernel itself answered (an MCP authorize URL, the App upgrade URL): the open-external
  // allowlist's one dynamic input. Recorded from the request handler, read by the open handler.
  let kernelUrls: KernelUrls = NO_KERNEL_URLS;
  // Bumped by every subscribe and unsubscribe: a socket opened for a request a later one superseded is closed, never kept.
  let generation = 0;
  const closeFeed = (): void => {
    generation += 1;
    feed?.close();
    feed = undefined;
  };

  ipcMain.handle(CHANNELS.connection, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return kernel.connection();
  });
  ipcMain.handle(CHANNELS.request, async (event, request: ApiRequest) => {
    if (!fromOwner(event)) throw new Error("refused");
    const result = await kernel.request(request);
    // Record the answer, never alter it: the renderer gets exactly what the kernel said.
    kernelUrls = rememberKernelUrl(kernelUrls, request, result, Date.now());
    return result;
  });
  ipcMain.handle(CHANNELS.feedSubscribe, async (event, after: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    closeFeed();
    const mine = generation;
    const from = typeof after === "number" && Number.isSafeInteger(after) && after >= 0 ? after : 0;
    const target = event.sender;
    const opened = await kernel.openFeed(from, (frame: FeedRelayFrame) => {
      if (mine === generation && !target.isDestroyed()) target.send(CHANNELS.feedFrame, frame);
    });
    if (mine !== generation) {
      // A later subscribe or an unsubscribe arrived while this one was opening.
      opened.handle?.close();
      return opened.state;
    }
    feed = opened.handle;
    return opened.state;
  });
  ipcMain.handle(CHANNELS.feedUnsubscribe, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    closeFeed();
  });
  ipcMain.handle(CHANNELS.browserPlace, async (event, place: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    return onScreen.put(place);
  });
  ipcMain.handle(CHANNELS.browserCan, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return onScreen.can;
  });
  ipcMain.handle(CHANNELS.quitAnswer, async (event, answer: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    quitting.answer(answer);
  });
  ipcMain.handle(CHANNELS.quitWaits, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return quitting.waits();
  });
  // The one way out to the system browser. It answers `false` (never throws) for anything off the
  // allowlist, and for a kernel that is not connected, because the kernel's start page is only valid
  // on the port the kernel has now. The address is re-checked here and never trusted from the renderer.
  ipcMain.handle(CHANNELS.openExternal, async (event, url: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    if (typeof url !== "string") return false;
    const where = await kernel.connection();
    if (where.state !== "connected") return false;
    if (!isAllowedExternal(url, where.port, kernelUrls, Date.now())) return false;
    try {
      await shell.openExternal(url);
      return true;
    } catch {
      // Reasons only: never the address, whose query carries the setup `state`.
      console.warn("loomwright-studio: could not open the system browser");
      return false;
    }
  });
  // The app's own preferences (`settings.ts`). `set` validates its patch; Reveal takes no argument at all,
  // so a path from the renderer is never opened: the main process opens the data dir it resolved itself.
  ipcMain.handle(CHANNELS.prefsGet, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return prefs.get();
  });
  ipcMain.handle(CHANNELS.prefsSet, async (event, patch: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    return prefs.set(patch);
  });
  // Wright's voice (`voice.ts`). `set` validates its patch against the voices macOS lists; Play and Stop take no argument.
  ipcMain.handle(CHANNELS.voiceGet, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return voice.get();
  });
  ipcMain.handle(CHANNELS.voiceSet, async (event, patch: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    return voice.set(patch);
  });
  ipcMain.handle(CHANNELS.voicePlay, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    // In a talk the microphone would hear it.
    return talk.on() ? "stopped" : voice.play();
  });
  ipcMain.handle(CHANNELS.voiceStop, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    voice.stop();
  });
  ipcMain.handle(CHANNELS.voiceMore, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return microphone.openSettings("voices");
  });
  // The microphone permission (`microphone.ts`). All three take no argument, and none opens the microphone.
  ipcMain.handle(CHANNELS.microphoneGet, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return microphone.get();
  });
  ipcMain.handle(CHANNELS.microphoneAsk, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return microphone.ask();
  });
  ipcMain.handle(CHANNELS.microphoneSettings, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return microphone.openSettings("microphone");
  });
  // A talk (`talk.ts`). Start and Stop take no argument; only the owner's window can open the microphone.
  ipcMain.handle(CHANNELS.talkStart, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    voice.stop();
    phrase.cancel();
    talkPhrases.cancel();
    return talk.start();
  });
  ipcMain.handle(CHANNELS.talkStop, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    talk.stop("stopped");
  });
  ipcMain.handle(CHANNELS.talkHold, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    talk.hold();
  });
  ipcMain.handle(CHANNELS.talkMute, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    // On hold Settings may try a phrase. Muted, nothing has the microphone.
    voice.stop();
    phrase.cancel();
    talkPhrases.cancel();
    return talk.mute();
  });
  ipcMain.handle(CHANNELS.talkLimitsGet, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return talkLimits.get();
  });
  ipcMain.handle(CHANNELS.talkLimitsSet, async (event, patch: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    return talkLimits.set(patch);
  });
  ipcMain.handle(CHANNELS.talkToneGet, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return talkTone.get();
  });
  ipcMain.handle(CHANNELS.talkToneSet, async (event, tone: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    return talkTone.set(tone);
  });
  ipcMain.handle(CHANNELS.talkSpeak, async (event, part: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    talk.speak(part);
  });
  // Approving a card by voice (D243). The window says which cards the owner asked for; what is heard and compared stays here.
  ipcMain.handle(CHANNELS.talkCards, async (event, which: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    const checked = parseCards(which);
    return checked !== null && talk.hears() && approval.cards(checked);
  });
  ipcMain.handle(CHANNELS.talkStopCard, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    approval.cancel();
  });
  ipcMain.handle(CHANNELS.approvalGet, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return phrase.get();
  });
  ipcMain.handle(CHANNELS.approvalSet, async (event, on: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    return phrase.set(on);
  });
  ipcMain.handle(CHANNELS.phraseWeakness, async (event, text: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    return phrase.weakness(text);
  });
  ipcMain.handle(CHANNELS.phraseListen, async (event, text: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    voice.stop();
    return phrase.listen(text);
  });
  ipcMain.handle(CHANNELS.phraseCancel, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    phrase.cancel();
  });
  ipcMain.handle(CHANNELS.phraseSave, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return phrase.save();
  });
  // The owner's words to hold and end a talk (D277).
  ipcMain.handle(CHANNELS.talkPhrasesGet, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return talkPhrases.get();
  });
  ipcMain.handle(CHANNELS.talkPhrasesCheck, async (event, kind: unknown, text: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    return talkPhrases.check(kind, text);
  });
  ipcMain.handle(CHANNELS.talkPhrasesListen, async (event, kind: unknown, text: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    voice.stop();
    return talkPhrases.listen(kind, text);
  });
  ipcMain.handle(CHANNELS.talkPhrasesCancel, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return talkPhrases.cancel();
  });
  ipcMain.handle(CHANNELS.talkPhrasesSave, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return talkPhrases.save();
  });
  ipcMain.handle(CHANNELS.talkPhrasesRemove, async (event, kind: unknown, text: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    return talkPhrases.remove(kind, text);
  });
  ipcMain.handle(CHANNELS.talkPhrasesReset, async (event, kind: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    return talkPhrases.reset(kind);
  });
  ipcMain.handle(CHANNELS.revealDataDir, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return prefs.revealDataDir();
  });
  // Argument-free like Reveal: the path is the main process's own (`<dataDir>/logs/kernel.err.log`), never one from
  // the renderer. A log that is not there is answered, not revealed (there is nothing for Finder to select).
  ipcMain.handle(CHANNELS.revealKernelLog, async (event): Promise<KernelLogReveal> => {
    if (!fromOwner(event)) throw new Error("refused");
    const path = join(dataDir, KERNEL_LOG_FILE);
    try {
      if (!(await stat(path)).isFile()) return "missing";
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (code === "ENOENT" || code === "ENOTDIR") return "missing";
      // Reasons only: never the path.
      console.warn("loomwright-studio: could not read the kernel log");
      return "failed";
    }
    shell.showItemInFolder(path);
    return "revealed";
  });
  // The first start on Windows (`setup/`). A press is one word of a fixed list, and does only what fits the step it is at.
  ipcMain.handle(CHANNELS.setupGet, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return setup === undefined ? { step: "none" } : setup.get();
  });
  ipcMain.handle(CHANNELS.setupPress, async (event, action: unknown) => {
    if (!fromOwner(event) || !isSetupAction(action)) throw new Error("refused");
    await setup?.press(action);
  });
  // The same on a Mac with a Studio from a DMG (`setup/mac-setup.ts`).
  ipcMain.handle(CHANNELS.macSetupGet, async (event): Promise<MacSetupState> => {
    if (!fromOwner(event)) throw new Error("refused");
    return macSetup === undefined ? { step: "none" } : macSetup.get();
  });
  ipcMain.handle(CHANNELS.macSetupPress, async (event, action: unknown) => {
    if (!fromOwner(event) || !isMacSetupAction(action)) throw new Error("refused");
    await macSetup?.press(action);
  });
  ipcMain.handle(CHANNELS.kernelUpdateKeep, async (event): Promise<KernelUpdate> => {
    if (!fromOwner(event)) throw new Error("refused");
    await macSetup?.update.keep();
    return macSetup?.update.state() ?? { state: "none" };
  });
  // The kernel's update: on Windows (`update/`) the keeper does it, on a Mac the DMG's own steps. No argument: there is only one, the kernel that came with this Studio.
  for (const [channel, word] of [[CHANNELS.kernelUpdateGet, "update"], [CHANNELS.kernelUpdateStart, "update start"], [CHANNELS.kernelUpdateStop, "update stop"]] as const) {
    ipcMain.handle(channel, async (event): Promise<KernelUpdate> => {
      if (!fromOwner(event)) throw new Error("refused");
      return updateOf === undefined ? { state: "none" } : updateOf(word);
    });
  }
  // The owner's own tabs (D263). Addresses, titles and states go to Studio's window. A page's text only when the owner asks Wright about it (D299).
  ipcMain.handle(CHANNELS.ownTabsGet, async (event): Promise<OwnTabsState> => {
    if (!fromOwner(event)) throw new Error("refused");
    return ownTabs?.state() ?? { tabs: [], open: null, keyboard: false };
  });
  ipcMain.handle(CHANNELS.ownTabsAct, async (event, action: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    ownTabs?.act(action);
  });
  ipcMain.handle(CHANNELS.ownTabsPlace, async (event, place: unknown, cover: unknown, corner: unknown, findFree: unknown) => {
    if (!fromOwner(event)) throw new Error("refused");
    return ownTabs?.put(place, cover, corner, findFree) ?? false;
  });
  ipcMain.handle(CHANNELS.ownTabsRead, async (event, tab: unknown, address: unknown): Promise<OwnPageText> => {
    if (!fromOwner(event)) throw new Error("refused");
    return ownTabs?.read(tab, address) ?? { ok: false, why: "unread" };
  });
  ipcMain.handle(CHANNELS.ownTabsStill, async (event, tab: unknown, address: unknown): Promise<OwnPageStill> => {
    if (!fromOwner(event)) throw new Error("refused");
    return ownTabs?.still(tab, address) ?? { ok: false, why: "unread" };
  });
  // The sites the owner stays signed in to (D283).
  ipcMain.handle(CHANNELS.keptTabsGet, async (event): Promise<KeptTabsState> => {
    const sites = keptTabs();
    if (!fromOwner(event) || sites === undefined) throw new Error("refused");
    return keptTabsState(sites);
  });
  ipcMain.handle(CHANNELS.keptTabsAct, async (event, given: unknown): Promise<KeptTabsAnswer> => {
    const [sites, action] = [keptTabs(), keptTabsAction(given)];
    if (!fromOwner(event) || sites === undefined || action === undefined) throw new Error("refused");
    return keptTabsAct(sites, action);
  });
  // Read-only and argument-free: the main process answers its own home folder, never a path from the renderer.
  ipcMain.handle(CHANNELS.homeDir, async (event) => {
    if (!fromOwner(event)) throw new Error("refused");
    return app.getPath("home");
  });
  // The owner's folder picker (phase 8 item 18c), argument-free like the home folder: whatever the renderer sends is
  // dropped. A choose-a-folder sheet on the owner's window; it answers the chosen absolute path, or `null` when the
  // owner cancels. The renderer never reads the disk: the kernel checks the folder when the path is saved. A dialog
  // that can't be shown rejects, so the renderer says so instead of reading it as a cancel.
  ipcMain.handle(CHANNELS.chooseFolder, async (event): Promise<string | null> => {
    if (!fromOwner(event)) throw new Error("refused");
    const options: OpenDialogOptions = { properties: ["openDirectory"] };
    const parent = owner();
    const result = parent === undefined ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(parent, options);
    const [chosen] = result.filePaths;
    return result.canceled || chosen === undefined || !isAbsolute(chosen) ? null : chosen;
  });
}

/** How many sessions the kernel has, or undefined when it doesn't answer. */
async function sessionsOf(place: KernelPlace): Promise<number | undefined> {
  const found = await place.where();
  if (found.state !== "found") return undefined;
  const token = await place.token(found).catch(() => undefined);
  return token === undefined ? undefined : runningIn(found.port, token);
}

/** The owner's press on the update, by the word the window sent. */
function macUpdate({ update }: MacSetup, word: UpdateWord): KernelUpdate {
  if (word === "update start") void update.start();
  if (word === "update stop") update.stop();
  return update.state();
}

/** Which cards the window asked for, or `null` for anything else. */
function parseCards(which: unknown): TalkCards | null {
  if (typeof which !== "object" || which === null) return null;
  const { message, card, all } = which as Record<string, unknown>;
  const id = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
  return id(message) ? { message } : id(card) ? { card } : all === true ? { all } : null;
}

/** The key is in the Mac's Keychain, under the app's own name. Its calls wait elsewhere: macOS may ask the owner first. */
const keychainVault: Vault = {
  available: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (secret) => (await safeStorage.decryptStringAsync(secret)).result,
};

/** The renderer may never navigate away, open a window, or be granted a permission. */
function lockDown(window: StudioWindow): void {
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
}

/** The right-click menu (`context-menu.ts`): built here from the event's own params, shown over the window. */
function addContextMenu(contents: WebContents, window: () => StudioWindow | undefined): void {
  contents.on("context-menu", (_event, params) => {
    const template = contextMenuTemplate(params, {
      // Reasons only: never the address. Electron 44's main-process `clipboard.writeText` returns a Promise (hence
      // `.catch`); `e2e/selection.spec.ts` runs this against real Electron.
      copyLink: (url) => void clipboard.writeText(url).catch(() => console.warn("loomwright-studio: could not copy the link")),
    });
    const over = window();
    Menu.buildFromTemplate(template).popup(over === undefined ? {} : { window: over });
  });
}

async function main(): Promise<void> {
  if (WINDOWS) {
    // Windows starts a second Studio for a link or another press on its icon. That one hands over what it was started
    // with (`second-instance` below) and ends. On the Mac the system itself keeps to one.
    if (!app.requestSingleInstanceLock()) return app.quit();
    app.setAppUserModelId(APP_USER_MODEL_ID);
    // On the Mac the packaged app's Info.plist does this. For this Windows user only, with no administrator.
    if (app.isPackaged) app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
  }
  const dataDir = resolveDataDir(process.env);
  // Reasons only: never a token or a response body.
  const log = (line: string): void => console.warn(`loomwright-studio: ${line}`);
  const kept = WINDOWS && !usesFixtureKernel(process.env, app.isPackaged);
  const place = kept ? windowsKernelPlace(keeperDir()) : macKernelPlace({ dataDir, readToken: tokenReaderFor(process.env, app.isPackaged) });
  const kernel = createKernelConnection({ place, log });
  let window: StudioWindow | undefined;
  const send = (channel: string, value: TalkEvent | PhraseTry | SetupState | MacSetupState | OwnTabsState | KeptTabsLock | string | null): void => {
    if (window !== undefined && !window.webContents.isDestroyed()) window.webContents.send(channel, value);
  };
  // It starts the keeper once Studio's Linux is there. The keeper goes on when Studio is quit, and with it the kernel.
  const played = playedPcFile(process.env, app.isPackaged) !== undefined;
  const keeper = kept || played ? createOwnKeeper() : undefined;
  const setup =
    keeper !== undefined
      ? setUpWindows({ tell: (state) => send(CHANNELS.setupState, state), log, startKernel: keeper.start, kernelRuns: async () => (await place.where()).state === "found" })
      : undefined;
  const macSetup = WINDOWS
    ? undefined
    : await setUpMac({
        tell: (state) => send(CHANNELS.macSetupState, state),
        log,
        // Answered, and not only there: `where()` finds one that is still starting.
        kernelRuns: async () => (await sessionsOf(place)) !== undefined,
        sessions: () => sessionsOf(place),
      });
  const prefs = createPreferences({ env: process.env, isPackaged: app.isPackaged, dataDir });
  const voiceDir = (): string => prefsDirFor(process.env, app.isPackaged, () => app.getPath("userData"));
  const voice = createVoice({ dir: voiceDir, speaker: usesFakeOs(process.env, app.isPackaged) ? fakeSpeaker(voiceDir) : macSpeaker });
  const microphone = createMicrophone(
    usesFakeOs(process.env, app.isPackaged)
      ? fakeMicrophone(voiceDir)
      : macMicrophone({
          platform: process.platform,
          getMediaAccessStatus: (kind) => systemPreferences.getMediaAccessStatus(kind),
          askForMediaAccess: (kind) => systemPreferences.askForMediaAccess(kind),
          openExternal: (url) => shell.openExternal(url),
        }),
  );
  // Studio's own browser (D230). Nothing starts until the kernel has a browser task and asks for a page.
  const browser = setUpBrowser(process.env, app.isPackaged);
  const browserLink = createBrowserLink({ kernel, browser });
  /** Set once the app is ready. */
  let signedIn: SignedInSites | undefined;
  const ownTabs = mayHaveOwnTabs(app.isPackaged, process.platform)
    ? setUpOwnerBrowser(process.env, app.isPackaged, {
        window: () => window,
        tell: (state) => send(CHANNELS.ownTabsState, state),
        menu: (contents) => addContextMenu(contents, () => window),
        search: () => prefs.searchEngine(),
        outside: (address) => shell.openExternal(address),
        findBox: createFindBox(join(app.getAppPath(), "dist-electron", "find-preload.cjs"), (contents) => void contents.loadFile(join(app.getAppPath(), "dist", "find.html")).catch(() => undefined), (contents) => addContextMenu(contents, () => window)),
        leave: (how) => (how === "quit" ? app.quit() : how === "hide" ? app.hide() : window?.minimize()),
      }, () => signedIn, () => place.where())
    : undefined;
  const talkLimits = createTalkLimits(voiceDir);
  const talkTone = createTalkTone(voiceDir);
  const ears = usesFakeOs(process.env, app.isPackaged)
    ? fakeEars(voiceDir)
    : macEars({ platform: process.platform, arch: process.arch, macos: process.getSystemVersion(), dir: helperDir(app.isPackaged, process.resourcesPath, app.getAppPath()) });
  const onScreen = createBrowserOnScreen({ can: mayShowPage(process.env, app.isPackaged, process.platform), browser, window: () => window, tell: (address) => send(CHANNELS.browserShown, address) });
  const quitting = createQuitQuestion({
    busy: browserLink.busy,
    // A window that is still loading doesn't hear this, and asks by itself once it can draw the question (`quitWaits`).
    ask: () => {
      showWindow();
      send(CHANNELS.quitAsked, null);
    },
    close: () => window?.close(),
    quit: () => app.quit(),
  });
  const vault = usesFakeOs(process.env, app.isPackaged) ? fakeVaultThatAsks(() => existsSync(join(voiceDir(), "keychain-asks"))) : keychainVault;
  const phrases = createPhraseStore(voiceDir, vault);
  const approval = createVoiceApproval({
    kernel: (method, path, body) => kernel.voiceApproval(method, path, body),
    phrase: () => phrases.read(),
    talkPhrases: () => talkPhrases.get(),
    say: (lines) => talk.say(lines),
    hush: (n) => talk.hush(n),
    ring: () => talk.ring(),
    watch: (t, n) => talk.watch(t, n),
    tell: (event) => send(CHANNELS.talkEvent, event),
  });
  const talk: Talk = createTalk({
    ears,
    gate: approval,
    microphone: () => microphone.get(),
    voice: () => voice.chosen(),
    longest: async () => {
      const { longest } = await talkLimits.get();
      return longest === null ? null : longest * 60_000;
    },
    tell: (event) => send(CHANNELS.talkEvent, event),
  });
  /** Only one of a talk and the two that try a phrase has the microphone. */
  const triesFor = (channel: string, busy: () => boolean): PhraseTries => createPhraseTries({ ears, microphone: () => microphone.get(), talking: () => talk.on() || busy(), tell: (heard) => send(channel, heard) });
  const talkTries = triesFor(CHANNELS.talkPhrasesTry, () => approvalTries.on());
  const approvalTries: PhraseTries = triesFor(CHANNELS.phraseTry, () => talkTries.on());
  const talkPhrases = createTalkPhrases({ dir: voiceDir, tries: talkTries, approval: () => phrases.read() });
  const phrase = createVoiceApprovalSetup({
    store: phrases,
    tries: approvalTries,
    clashes: async (spellings) => clashes([...allWays(await talkPhrases.get()), MUTE], spellings),
    kernel: (method, body) => kernel.voiceApproval(method, "/voice-approval", body),
    use: (spellings) => approval.use(spellings),
  });
  /** Closes the microphone, whoever has it. */
  const quiet = (why: TalkEnd): void => {
    talk.stop(why);
    phrase.cancel();
    talkPhrases.cancel();
  };
  const shows = showsWindow(process.env, app.isPackaged);

  const places = createWindowPlaces(voiceDir, () => {
    const main = screen.getPrimaryDisplay();
    return [main, ...screen.getAllDisplays().filter(({ id }) => id !== main.id)].map(({ workArea }) => workArea);
  });

  const createWindow = (): StudioWindow => {
    const options = { ...windowOptions(join(app.getAppPath(), "dist-electron", "preload.cjs"), WINDOWS ? windowsFrame() : MAC_FRAME), ...places.next() };
    // Hidden, the window's timers run unthrottled. Its frames do not on Linux: a never-mapped
    // X11 window renders about one frame a second, so the e2e harness shows it on Linux CI.
    const drawn = (): void => (shows ? created.show() : undefined);
    const words = [...(played ? [PLAYS_WINDOWS] : []), ...(macSetup === undefined ? [] : [HAS_MAC_SETUP]), ...(ownTabs === undefined ? [] : [HAS_OWN_TABS]), ...(ownTabs !== undefined && mayKeepSignIns(app.isPackaged, process.platform) ? [HAS_KEPT_TABS] : [])];
    const created = createStudioWindow(words.length === 0 ? options : { ...options, webPreferences: { ...options.webPreferences, additionalArguments: words } }, drawn);
    if (!shows) created.webContents.setBackgroundThrottling(false);
    if (WINDOWS) followTheme(created);
    places.attend(created);
    floating?.attend(created);
    lockDown(created);
    addContextMenu(created.webContents, () => created);
    ownTabs?.attend(created);
    // ⌘W held down is one press: the rest of it, once the last tab closed, must not close the window too.
    created.webContents.on("before-input-event", (event, input) => {
      if (input.isAutoRepeat && (input.meta || input.control) && input.key.toLowerCase() === "w") event.preventDefault();
    });
    // Swipe between pages. `left` is macOS's own back (a positive deltaX, as in Apple's `swipeWithEvent:`).
    created.on("swipe", (_event, direction) => {
      if (direction !== "left" && direction !== "right") return;
      const way = direction === "left" ? "back" : "forward";
      // Over a page of the owner's it is the page's.
      if (ownTabs?.swipe(way) !== true) created.webContents.send(CHANNELS.historySwipe, way);
    });
    created.on("closed", () => {
      if (window === created) window = undefined;
      onScreen.forget();
      quitting.forget();
      voice.stop();
      quiet("stopped");
    });
    // A page that reloads or crashes has lost its End talk button, so the talk ends with it. It has lost the frame of a
    // browser task's page too, which would lie over whatever comes next.
    created.webContents.on("did-start-navigation", (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      quiet("stopped");
      onScreen.forget();
    });
    const load = (): void => void created.webContents.loadFile(join(app.getAppPath(), "dist", "index.html"));
    const reload = createWindowReload((fresh) => {
      if (created.isDestroyed() || created.webContents.isDestroyed()) return;
      if (fresh) load();
      else created.webContents.reload();
    });
    created.webContents.on("render-process-gone", (_event, { reason }) => {
      quiet("stopped");
      onScreen.forget();
      console.warn(`loomwright-studio: the window's page ended (${reason})`);
      reload.gone(reason);
    });
    created.on("focus", () => reload.focused());
    load();
    window = created;
    return created;
  };
  const showWindow = (): void => {
    keeper?.opened();
    if (window === undefined) createWindow();
    else if (shows) {
      // Windows shows a minimised window without opening it.
      if (WINDOWS && window.isMinimized()) window.restore();
      window.show();
    }
  };

  handleBridge(kernel, prefs, voice, microphone, talk, talkLimits, talkTone, approval, phrase, talkPhrases, onScreen, quitting, dataDir, setup, macSetup, kept ? (word) => askUpdate(keeperDir(), word) : macSetup === undefined ? undefined : async (word) => macUpdate(macSetup, word), ownTabs, () => (mayKeepSignIns(app.isPackaged, process.platform) ? signedIn : undefined), () => window);
  // Studio can't talk on Windows yet, so nothing floats there (D323).
  const floating = WINDOWS ? undefined : createFloating({ dir: voiceDir, page: join(app.getAppPath(), "dist", "floating.html"), preload: join(app.getAppPath(), "dist-electron", "floating-preload.cjs"), shows, studio: () => window, showStudio: showWindow, native: () => loadNative(nativeFile(app.isPackaged, process.resourcesPath, app.getAppPath())) });
  const links = registerDeepLinks({
    window: () => window,
    navigate: (route) => {
      showWindow();
      window?.webContents.send(CHANNELS.navigate, route);
    },
  });
  if (WINDOWS) {
    links.open(linkIn(process.argv));
    app.on("second-instance", (_event, argv) => {
      showWindow();
      links.open(linkIn(argv));
    });
  }

  await app.whenReady();
  void setup?.begin();
  void macSetup?.begin();
  // Every web permission stays refused, the microphone too: the listening helper hears a talk, never the window
  // (`talk.ts`). macOS's own question is asked by this process alone (`microphone.ts`), after the owner's press.
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, decide) => decide(false));
  // An explicit Edit menu, so ⌘C, ⌘V, ⌘X, ⌘A and ⌘Z work in every field and on every selection.
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(app.isPackaged, process.platform)));
  // The theme goes on before any window exists, so the first paint is already in the owner's theme.
  await prefs.load();
  void microphone.start();
  powerMonitor.on("shutdown", () => {
    keeper?.leave();
    quitting.pass();
  });
  powerMonitor.on("suspend", () => quiet("asleep"));
  powerMonitor.on("lock-screen", () => quiet("locked"));
  // A screen that turns off without locking. Electron has no event of its own for it.
  if (process.platform === "darwin") systemPreferences.subscribeWorkspaceNotification("NSWorkspaceScreensDidSleepNotification", () => quiet("dark"));
  // The sites the owner stays signed in to lock with the screen (D247).
  const wallet = setUpWallet(process.env, app.isPackaged);
  // The saved logins open and lock with them (D316, D328).
  const logins = setUpSavedLogins(app.isPackaged, wallet);
  if (ownTabs !== undefined) signedIn = setUpSignedIn(process.env, app.isPackaged, browser, ownTabs, wallet, vault, logins);
  if (mayKeepSignIns(app.isPackaged, process.platform)) signedIn?.onChange(() => {
    // Whether it is locked goes along: the names have to go from the window at once, not when the helper has answered.
    if (signedIn !== undefined) send(CHANNELS.keptTabsChanged, { locked: signedIn.locked(), waiting: signedIn.waiting() });
  });
  for (const away of ["suspend", "lock-screen"] as const) powerMonitor.on(away as "suspend", () => void signedIn?.lock());
  // Another person sits here now: the tabs don't come back by themselves either.
  powerMonitor.on("user-did-resign-active", () => void signedIn?.lock(true));
  createTray({ kernel, showWindow, showBrowser: () => {
      // The menu bar's sign is a task's, so it leads to Wright's tab.
      ownTabs?.act({ do: "wright" });
      links.deliver(BROWSER_ROUTE);
    }, windows: WINDOWS, floating });
  // D112: the kernel notices if this thread stops answering (a timer here is silent exactly when the app is hung).
  const heartbeat = startAppHeartbeat({ kernel, pid: process.pid, log: (line) => console.warn(`loomwright-studio: ${line}`), browserAsked: browserLink.wake });
  app.on("before-quit", (event) => {
    if (quitting.hold()) return event.preventDefault();
    floating?.end();
    keeper?.leave();
    browserLink.stop();
    ownTabs?.stop();
    void signedIn?.lock(true);
    voice.stop();
    quiet("stopped");
    void heartbeat.closing();
  });
  // A second start on Windows may have opened it while the preferences were read.
  if (window === undefined) createWindow();
  links.start();
  // Closing the window keeps the app and its tray running. On Windows only while the tray is there: without it nothing
  // would be left to open Studio with, or to quit it.
  app.on("activate", showWindow);
  app.on("window-all-closed", () => {
    if (process.platform === "darwin" || (WINDOWS && trayShown())) return;
    // The owner closed the last window, and here that ends Studio: there is nothing left to ask in.
    quitting.pass();
    app.quit();
  });
}

/** On Windows the app is also its own keeper, and the question its uninstaller asks. */
function begin(): Promise<void> {
  if (WINDOWS && isKeeperStart(process.argv)) return runKeeper();
  if (WINDOWS && isUninstallStart(process.argv)) return runUninstall();
  return main();
}

begin().catch((err: unknown) => {
  console.error(`loomwright-studio: could not start (${err instanceof Error ? err.name : "error"})`);
  app.quit();
});
