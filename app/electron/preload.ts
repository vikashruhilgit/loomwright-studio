// The preload: the renderer's ONLY way to the kernel. It runs sandboxed and
// context-isolated, and exposes exactly one key, `api`, on `window`. Every
// method forwards to the main process over IPC; the main process makes the
// API call with the Keychain token, which never crosses this bridge. Nothing
// here hands the renderer `ipcRenderer`, a channel name, or any Node API.
import { contextBridge, ipcRenderer, webFrame } from "electron";
import type { IpcRendererEvent } from "electron";
import type {
  ApiRequest,
  ApiResult,
  AppPreferences,
  AppPreferencesPatch,
  FeedRelayFrame,
  FloatingPress,
  FloatingSettings,
  FloatingShown,
  FloatingWants,
  KernelConnectionState,
  KernelLogReveal,
  KernelUpdate,
  KernelUpdateBridge,
  MicrophoneState,
  KeptTabsAction,
  KeptTabsAnswer,
  KeptTabsLock,
  KeptTabsState,
  OwnTabsAction,
  OwnPageStill,
  OwnPageText,
  OwnTabsState,
  PageCover,
  SetupAction,
  SetupState,
  StudioBridge,
  PhraseHeard,
  PhraseTry,
  PhraseWeakness,
  TalkCards,
  TalkEvent,
  TalkLimits,
  TalkPhraseKind,
  TalkPhraseProblem,
  TalkPhraseTried,
  TalkPhrases,
  TalkSpeak,
  TalkStart, TalkTone,
  VoiceApprovalState,
  VoicePatch,
  VoicePlayed,
  VoiceSettings,
  WindowPlace,
} from "../src/api/contract";
import type { MacSetupAction, MacSetupState } from "../src/api/mac-setup";
import { CHANNELS, HAS_KEPT_TABS, HAS_MAC_SETUP, HAS_OWN_TABS, PLAYS_WINDOWS } from "./channels";

/** Subscribe to a main -> renderer channel; the listener gets only the payload, never the IPC event. */
function listen<T>(channel: string, listener: (value: T) => void): () => void {
  const wrapped = (_event: IpcRendererEvent, value: T): void => listener(value);
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

/** Talking uses parts only a Mac has. Without them the window shows no control for it, and Settings says so. */
const talking: Pick<StudioBridge, "voice" | "microphone" | "talk" | "floating" | "voiceApproval" | "talkPhrases"> = {
  voice: {
    get: () => ipcRenderer.invoke(CHANNELS.voiceGet) as Promise<VoiceSettings>,
    set: (patch: VoicePatch) => ipcRenderer.invoke(CHANNELS.voiceSet, patch) as Promise<VoiceSettings>,
    // No argument: the main process speaks its own fixed sample, never words from here.
    play: () => ipcRenderer.invoke(CHANNELS.voicePlay) as Promise<VoicePlayed>,
    stop: () => ipcRenderer.invoke(CHANNELS.voiceStop) as Promise<void>,
    // No argument: the main process opens a page of System Settings it names itself.
    more: () => ipcRenderer.invoke(CHANNELS.voiceMore) as Promise<boolean>,
  },
  // No arguments: the window learns a state and can ask for macOS's question. It gets no sound and no web permission.
  microphone: {
    get: () => ipcRenderer.invoke(CHANNELS.microphoneGet) as Promise<MicrophoneState>,
    ask: () => ipcRenderer.invoke(CHANNELS.microphoneAsk) as Promise<MicrophoneState>,
    openSettings: () => ipcRenderer.invoke(CHANNELS.microphoneSettings) as Promise<boolean>,
  },
  // Words and states only: the sound stays in the listening helper, and the window gets no web permission.
  talk: {
    start: () => ipcRenderer.invoke(CHANNELS.talkStart) as Promise<TalkStart>,
    stop: () => ipcRenderer.invoke(CHANNELS.talkStop) as Promise<void>,
    hold: () => ipcRenderer.invoke(CHANNELS.talkHold) as Promise<void>,
    mute: () => ipcRenderer.invoke(CHANNELS.talkMute) as Promise<boolean>,
    limits: () => ipcRenderer.invoke(CHANNELS.talkLimitsGet) as Promise<TalkLimits>,
    tone: () => ipcRenderer.invoke(CHANNELS.talkToneGet) as Promise<TalkTone>,
    setTone: (tone: TalkTone) => ipcRenderer.invoke(CHANNELS.talkToneSet, tone) as Promise<TalkTone>,
    setLimits: (patch: Partial<TalkLimits>) => ipcRenderer.invoke(CHANNELS.talkLimitsSet, patch) as Promise<TalkLimits>,
    // Wright's own sentences: the main process checks them, and speaks them only during a talk.
    speak: (part: TalkSpeak) => ipcRenderer.invoke(CHANNELS.talkSpeak, part) as Promise<void>,
    cards: (which: TalkCards) => ipcRenderer.invoke(CHANNELS.talkCards, which) as Promise<boolean>,
    stopCard: () => ipcRenderer.invoke(CHANNELS.talkStopCard) as Promise<void>,
    onEvent: (listener: (event: TalkEvent) => void) => listen(CHANNELS.talkEvent, listener),
  },
  floating: {
    get: () => ipcRenderer.invoke(CHANNELS.floatingGet) as Promise<FloatingSettings | null>,
    set: (patch: Partial<FloatingSettings>) => ipcRenderer.invoke(CHANNELS.floatingSet, patch) as Promise<FloatingSettings>,
    wants: () => ipcRenderer.invoke(CHANNELS.floatingWantsGet) as Promise<FloatingWants>,
    onWants: (listener: (wants: FloatingWants) => void) => listen(CHANNELS.floatingWants, listener),
    tell: (shown: FloatingShown | null) => ipcRenderer.invoke(CHANNELS.floatingTell, shown) as Promise<void>,
    onPress: (listener: (press: FloatingPress) => void) => listen(CHANNELS.floatingPress, listener),
  },
  // The phrase goes in while the owner picks it, and never comes back.
  voiceApproval: {
    get: () => ipcRenderer.invoke(CHANNELS.approvalGet) as Promise<VoiceApprovalState>,
    set: (on: boolean) => ipcRenderer.invoke(CHANNELS.approvalSet, on) as Promise<VoiceApprovalState>,
    weakness: (text: string) => ipcRenderer.invoke(CHANNELS.phraseWeakness, text) as Promise<PhraseWeakness | null>,
    listen: (text: string | null) => ipcRenderer.invoke(CHANNELS.phraseListen, text) as Promise<PhraseHeard>,
    onTry: (listener: (heard: PhraseTry) => void) => listen(CHANNELS.phraseTry, listener),
    cancel: () => ipcRenderer.invoke(CHANNELS.phraseCancel) as Promise<void>,
    save: () => ipcRenderer.invoke(CHANNELS.phraseSave) as Promise<VoiceApprovalState>,
  },
  talkPhrases: {
    get: () => ipcRenderer.invoke(CHANNELS.talkPhrasesGet) as Promise<TalkPhrases>,
    check: (kind: TalkPhraseKind, text: string) => ipcRenderer.invoke(CHANNELS.talkPhrasesCheck, kind, text) as Promise<TalkPhraseProblem | null>,
    listen: (kind: TalkPhraseKind, text: string | null) => ipcRenderer.invoke(CHANNELS.talkPhrasesListen, kind, text) as Promise<TalkPhraseTried>,
    onTry: (listener: (heard: PhraseTry) => void) => listen(CHANNELS.talkPhrasesTry, listener),
    cancel: () => ipcRenderer.invoke(CHANNELS.talkPhrasesCancel) as Promise<void>,
    save: () => ipcRenderer.invoke(CHANNELS.talkPhrasesSave) as Promise<TalkPhrases>,
    remove: (kind: TalkPhraseKind, text: string) => ipcRenderer.invoke(CHANNELS.talkPhrasesRemove, kind, text) as Promise<TalkPhrases>,
    reset: (kind: TalkPhraseKind) => ipcRenderer.invoke(CHANNELS.talkPhrasesReset, kind) as Promise<TalkPhrases>,
  },
};

/** The main process adds the second one, and only when it plays a Windows PC for a test (`setup/stand-in.ts`). */
const WINDOWS = process.platform === "win32" || process.argv.includes(PLAYS_WINDOWS);

/** The first start on a Windows PC, and the kernel's update there. An action is a word from a fixed list, never a command or a path. */
const windows: Pick<StudioBridge, "setup" | "kernelUpdate"> = {
  setup: {
    get: () => ipcRenderer.invoke(CHANNELS.setupGet) as Promise<SetupState>,
    press: (action: SetupAction) => ipcRenderer.invoke(CHANNELS.setupPress, action) as Promise<void>,
    onState: (listener: (state: SetupState) => void) => listen(CHANNELS.setupState, listener),
  },
  kernelUpdate: {
    get: () => ipcRenderer.invoke(CHANNELS.kernelUpdateGet) as Promise<KernelUpdate>,
    start: () => ipcRenderer.invoke(CHANNELS.kernelUpdateStart) as Promise<KernelUpdate>,
    stop: () => ipcRenderer.invoke(CHANNELS.kernelUpdateStop) as Promise<KernelUpdate>,
  },
};

/** The first start on a Mac from a DMG, and a later DMG (D344). */
const mac: Pick<StudioBridge, "macSetup" | "kernelUpdate"> = {
  macSetup: {
    get: () => ipcRenderer.invoke(CHANNELS.macSetupGet) as Promise<MacSetupState>,
    press: (action: MacSetupAction) => ipcRenderer.invoke(CHANNELS.macSetupPress, action) as Promise<void>,
    onState: (listener: (state: MacSetupState) => void) => listen(CHANNELS.macSetupState, listener),
  },
  kernelUpdate: {
    ...(windows.kernelUpdate as KernelUpdateBridge),
    keep: () => ipcRenderer.invoke(CHANNELS.kernelUpdateKeep) as Promise<KernelUpdate>,
  },
};

/** The sites the owner stays signed in to (D283), where the main process says they are on. */
const keptTabs: Pick<StudioBridge, "keptTabs"> = {
  keptTabs: {
    get: () => ipcRenderer.invoke(CHANNELS.keptTabsGet) as Promise<KeptTabsState>,
    act: (action: KeptTabsAction) => ipcRenderer.invoke(CHANNELS.keptTabsAct, action) as Promise<KeptTabsAnswer>,
    onChange: (listener: (now: KeptTabsLock) => void) => listen(CHANNELS.keptTabsChanged, listener),
  },
};
/** The owner's own tabs (D263), where the main process says they are on. */
const ownTabs: Pick<StudioBridge, "ownTabs"> = {
  ownTabs: {
    get: () => ipcRenderer.invoke(CHANNELS.ownTabsGet) as Promise<OwnTabsState>,
    act: (action: OwnTabsAction) => ipcRenderer.invoke(CHANNELS.ownTabsAct, action) as Promise<void>,
    place: (place: WindowPlace | null, cover: PageCover, corner?: true, findFree?: boolean) => ipcRenderer.invoke(CHANNELS.ownTabsPlace, place, cover, corner, findFree) as Promise<boolean>,
    read: (tab: number, address: string) => ipcRenderer.invoke(CHANNELS.ownTabsRead, tab, address) as Promise<OwnPageText>,
    still: (tab: number, address: string) => ipcRenderer.invoke(CHANNELS.ownTabsStill, tab, address) as Promise<OwnPageStill>,
    zoom: () => webFrame.getZoomFactor(),
    onState: (listener: (state: OwnTabsState) => void) => listen(CHANNELS.ownTabsState, listener),
  },
};

const api: StudioBridge = {
  // The computer's name and nothing more. Anything but Windows reads as the Mac, so a Linux test run shows the Mac's screens.
  platform: WINDOWS ? "windows" : "mac",
  connection: () => ipcRenderer.invoke(CHANNELS.connection) as Promise<KernelConnectionState>,
  request: <R>(request: ApiRequest) => ipcRenderer.invoke(CHANNELS.request, request) as Promise<ApiResult<R>>,
  feed: {
    subscribe: (after: number) => ipcRenderer.invoke(CHANNELS.feedSubscribe, after) as Promise<KernelConnectionState>,
    unsubscribe: () => ipcRenderer.invoke(CHANNELS.feedUnsubscribe) as Promise<void>,
    onFrame: (listener: (frame: FeedRelayFrame) => void) => listen(CHANNELS.feedFrame, listener),
  },
  openExternal: (url: string) => ipcRenderer.invoke(CHANNELS.openExternal, url) as Promise<boolean>,
  // No argument: the main process answers its own home folder.
  homeDir: () => ipcRenderer.invoke(CHANNELS.homeDir) as Promise<string>,
  // No argument: the main process opens the folder picker and answers the chosen path (or null).
  chooseFolder: () => ipcRenderer.invoke(CHANNELS.chooseFolder) as Promise<string | null>,
  // No argument: the main process reveals its own log, never a path from here.
  revealKernelLog: () => ipcRenderer.invoke(CHANNELS.revealKernelLog) as Promise<KernelLogReveal>,
  onNavigate: (listener: (route: string) => void) => listen(CHANNELS.navigate, listener),
  onHistorySwipe: (listener: (direction: "back" | "forward") => void) => listen(CHANNELS.historySwipe, listener),
  prefs: {
    get: () => ipcRenderer.invoke(CHANNELS.prefsGet) as Promise<AppPreferences>,
    set: (patch: AppPreferencesPatch) => ipcRenderer.invoke(CHANNELS.prefsSet, patch) as Promise<AppPreferences>,
    // No argument: the main process opens its own data dir, never a path from here.
    revealDataDir: () => ipcRenderer.invoke(CHANNELS.revealDataDir) as Promise<boolean>,
  },
  browser: {
    can: () => ipcRenderer.invoke(CHANNELS.browserCan) as Promise<boolean>,
    place: (place: WindowPlace | null) => ipcRenderer.invoke(CHANNELS.browserPlace, place) as Promise<boolean>,
    onShown: (listener: (address: string | null) => void) => listen(CHANNELS.browserShown, listener),
  },
  quit: {
    waits: () => ipcRenderer.invoke(CHANNELS.quitWaits) as Promise<boolean>,
    onAsked: (listener: () => void) => listen(CHANNELS.quitAsked, () => listener()),
    answer: (how: "close" | "quit" | "cancel") => ipcRenderer.invoke(CHANNELS.quitAnswer, how) as Promise<void>,
  },
  ...(WINDOWS ? windows : talking),
  ...(process.argv.includes(HAS_MAC_SETUP) ? mac : {}),
  ...(process.argv.includes(HAS_OWN_TABS) ? ownTabs : {}),
  ...(process.argv.includes(HAS_KEPT_TABS) ? keptTabs : {}),
};

contextBridge.exposeInMainWorld("api", api);
