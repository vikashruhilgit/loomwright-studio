// The IPC channels between the preload bridge and the main process. The
// renderer never names a channel itself: it calls `window.api`.
export const CHANNELS = Object.freeze({
  connection: "studio:connection",
  request: "studio:request",
  feedSubscribe: "studio:feed:subscribe",
  feedUnsubscribe: "studio:feed:unsubscribe",
  /** Renderer -> main: open one allowlisted address in the system browser (`open-external.ts`). */
  openExternal: "studio:open-external",
  /** Renderer -> main: the app's own preferences (`settings.ts`). */
  prefsGet: "studio:prefs:get",
  /** Renderer -> main: a patch of the app's own preferences; the main process validates it. */
  prefsSet: "studio:prefs:set",
  /** Renderer -> main: Wright's voice (`voice.ts`): the voices on this Mac, the one chosen and its speed. */
  voiceGet: "studio:voice:get",
  /** Renderer -> main: change the voice or its speed; the main process validates it. */
  voiceSet: "studio:voice:set",
  /** Renderer -> main: speak the fixed sample. Carries no argument. */
  voicePlay: "studio:voice:play",
  /** Renderer -> main: end the sample. Carries no argument. */
  voiceStop: "studio:voice:stop",
  /** Renderer -> main: open the System Settings page where macOS downloads voices. Carries no argument. */
  voiceMore: "studio:voice:more",
  /** Renderer -> main: what macOS says about the microphone (`microphone.ts`). Reads only; carries no argument. */
  microphoneGet: "studio:microphone:get",
  /** Renderer -> main: show macOS's microphone question, if it was never answered. Carries no argument. */
  microphoneAsk: "studio:microphone:ask",
  /** Renderer -> main: open the microphone page of System Settings. Carries no argument. */
  microphoneSettings: "studio:microphone:settings",
  /** Renderer -> main: open the microphone for a talk (`talk.ts`). Carries no argument. */
  talkStart: "studio:talk:start",
  /** Renderer -> main: end the talk and close the microphone. Carries no argument. */
  talkStop: "studio:talk:stop",
  /** Renderer -> main: put the talk on hold, which closes the microphone. Carries no argument. */
  talkHold: "studio:talk:hold",
  /** `talk.mute()`: closes the microphone, and the talk goes on (D310). */
  talkMute: "studio:talk:mute",
  /** Renderer -> main: Wright above other apps (`floating.ts`, D323): the owner's choices, and a change of them, which the main process validates. */
  floatingGet: "studio:floating:get",
  floatingSet: "studio:floating:set",
  /** Renderer -> main: how much of a talk it wants to know. Carries no argument. */
  floatingWantsGet: "studio:floating:wants:get",
  /** Renderer -> main: one `FloatingShown`, or null; the main process validates it. */
  floatingTell: "studio:floating:tell",
  /** Main -> renderer: one `FloatingWants`. */
  floatingWants: "studio:floating:wants",
  /** Main -> renderer: one `FloatingPress`. */
  floatingPress: "studio:floating:press",
  /** Renderer -> main: when a talk goes on hold and ends (`talk-limits.ts`). Carries no argument. */
  talkLimitsGet: "studio:talk:limits:get",
  /** Renderer -> main: change that; the main process validates the patch. */
  talkLimitsSet: "studio:talk:limits:set",
  /** Renderer -> main: how much humour Wright has in a talk (`talk-tone.ts`). Carries no argument. */
  talkToneGet: "studio:talk:tone:get",
  /** Renderer -> main: change that; the main process validates it. */
  talkToneSet: "studio:talk:tone:set",
  /** Renderer -> main: a sentence of Wright's answer for the voice, or its end; the main process validates it. */
  talkSpeak: "studio:talk:speak",
  /** Renderer -> main: read these cards out (`voice-approval.ts`); the main process validates which. */
  talkCards: "studio:talk:cards",
  /** Renderer -> main: stop the card that is being read or answered. Carries no argument. */
  talkStopCard: "studio:talk:stop-card",
  /** Renderer -> main: whether approving by voice is on, and when its phrase was set. Carries no argument. */
  approvalGet: "studio:voice-approval:get",
  /** Renderer -> main: turn it off, or on again. */
  approvalSet: "studio:voice-approval:set",
  /** Renderer -> main: whether these words could be a phrase. */
  phraseWeakness: "studio:voice-approval:weakness",
  /** Renderer -> main: open the microphone to pick a phrase, or to try one. */
  phraseListen: "studio:voice-approval:listen",
  /** Renderer -> main: close it. Carries no argument. */
  phraseCancel: "studio:voice-approval:cancel",
  /** Renderer -> main: keep the phrase just tried. Carries no argument. */
  phraseSave: "studio:voice-approval:save",
  /** Renderer -> main: the owner's words to hold and end a talk (`talk-phrases.ts`). Carries no argument. */
  talkPhrasesGet: "studio:talk-phrases:get",
  /** Renderer -> main: whether these words could be one. */
  talkPhrasesCheck: "studio:talk-phrases:check",
  /** Renderer -> main: open the microphone to pick one, or to try one. */
  talkPhrasesListen: "studio:talk-phrases:listen",
  /** Renderer -> main: close it. Carries no argument. */
  talkPhrasesCancel: "studio:talk-phrases:cancel",
  /** Renderer -> main: keep the one just tried. Carries no argument. */
  talkPhrasesSave: "studio:talk-phrases:save",
  /** Renderer -> main: drop one of them. */
  talkPhrasesRemove: "studio:talk-phrases:remove",
  /** Renderer -> main: go back to the first ones. */
  talkPhrasesReset: "studio:talk-phrases:reset",
  /** Renderer -> main: open the main process's own resolved data dir in Finder. Carries no argument. */
  revealDataDir: "studio:reveal-data-dir",
  /** Renderer -> main: reveal the kernel service's own log in Finder. Carries no argument. */
  revealKernelLog: "studio:reveal-kernel-log",
  /** Renderer -> main: the owner's home folder, read-only, so paths can read `~/…`. Carries no argument. */
  homeDir: "studio:home-dir",
  /** Renderer -> main: the owner's folder picker (phase 8 item 18c); answers the chosen absolute path or `null`. Carries no argument. */
  chooseFolder: "studio:choose-folder",
  /** Renderer -> main: where the page of a browser task goes in the window, or null for the background; the main process validates it. */
  browserPlace: "studio:browser:place",
  /** Renderer -> main: where the first start on Windows is (`setup/`). Carries no argument. */
  setupGet: "studio:setup:get",
  /** Renderer -> main: one of `SETUP_ACTIONS`; the main process validates it. */
  setupPress: "studio:setup:press",
  /** Main -> renderer: one `SetupState`. */
  setupState: "studio:setup:state",
  /** Renderer -> main: how the kernel's update is (`update/`), the owner's yes to it, and "don't wait". None carries an argument. */
  kernelUpdateGet: "studio:kernel-update:get",
  kernelUpdateStart: "studio:kernel-update:start",
  kernelUpdateStop: "studio:kernel-update:stop",
  kernelUpdateKeep: "studio:kernel-update:keep",
  /** The same three for the first start on a Mac (`setup/mac-setup.ts`): where it is, one of `MAC_SETUP_ACTIONS`, and one `MacSetupState`. */
  macSetupGet: "studio:mac-setup:get",
  macSetupPress: "studio:mac-setup:press",
  macSetupState: "studio:mac-setup:state",
  /** Renderer -> main: the owner's own tabs (`browser/owner-browser.ts`). Carries no argument. */
  ownTabsGet: "studio:own-tabs:get",
  /** Renderer -> main: one `OwnTabsAction`; the main process validates it. */
  ownTabsAct: "studio:own-tabs:act",
  /** Renderer -> main: where the open tab's page goes in the window, and whether something lies over it; the main process validates it. */
  ownTabsPlace: "studio:own-tabs:place",
  /** The text of the page the owner has open, for "Ask Wright" (D299). */
  ownTabsRead: "studio:own-tabs:read",
  /** `ownTabs.still(tab, address)`: a picture of the open tab's page with its fields covered, and its parts. */
  ownTabsStill: "studio:own-tabs:still",
  /** Main -> renderer: one `OwnTabsState`. It goes to Studio's window and nowhere else. */
  ownTabsState: "studio:own-tabs:state",
  /** Renderer -> main: the sites the owner stays signed in to (`browser/signed-in.ts`). Carries no argument. */
  keptTabsGet: "studio:kept-tabs:get",
  /** Renderer -> main: one `KeptTabsAction`; the main process validates it. */
  keptTabsAct: "studio:kept-tabs:act",
  /** Main -> renderer: something of it changed. One `KeptTabsLock`; for the rest the window asks. */
  keptTabsChanged: "studio:kept-tabs:changed",
  /** Main -> renderer: one `FeedRelayFrame`. */
  feedFrame: "studio:feed:frame",
  /** Main -> renderer: an app route a deep link asked for (item 17). */
  navigate: "studio:navigate",
  /** Renderer -> main: whether this Studio may show that page at all. Carries no argument. */
  browserCan: "studio:browser:can",
  /** Renderer -> main: the owner's answer to the question on quit; anything unknown is Cancel. */
  quitAnswer: "studio:quit:answer",
  /** Main -> renderer: a browser task works, so ask before quitting. Carries nothing. */
  quitAsked: "studio:quit:asked",
  /** Renderer -> main: whether that question is waiting, for a window that has just opened. Carries no argument. */
  quitWaits: "studio:quit:waits",
  /** Main -> renderer: the address of that page while it is in the window, or null. Never its content. */
  browserShown: "studio:browser:shown",
  /** Main -> renderer: one `TalkEvent`: words and states, never sound. */
  talkEvent: "studio:talk:event",
  /** Main -> renderer: one `PhraseTry`, while a phrase is being picked. */
  phraseTry: "studio:voice-approval:try",
  /** Main -> renderer: one `PhraseTry`, while a talk phrase is being picked. */
  talkPhrasesTry: "studio:talk-phrases:try",
  /** main -> renderer: macOS's swipe between pages (`back` or `forward`). */
  historySwipe: "studio:history-swipe",
} as const);

/** The channels the renderer may invoke (the main process handles exactly these). */
export const INVOKE_CHANNELS: readonly string[] = [
  CHANNELS.connection,
  CHANNELS.request,
  CHANNELS.feedSubscribe,
  CHANNELS.feedUnsubscribe,
  CHANNELS.openExternal,
  CHANNELS.prefsGet,
  CHANNELS.prefsSet,
  CHANNELS.voiceGet,
  CHANNELS.voiceSet,
  CHANNELS.voicePlay,
  CHANNELS.voiceStop,
  CHANNELS.voiceMore,
  CHANNELS.microphoneGet,
  CHANNELS.microphoneAsk,
  CHANNELS.microphoneSettings,
  CHANNELS.talkStart,
  CHANNELS.talkStop,
  CHANNELS.talkHold,
  CHANNELS.talkMute,
  CHANNELS.floatingGet,
  CHANNELS.floatingSet,
  CHANNELS.floatingWantsGet,
  CHANNELS.floatingTell,
  CHANNELS.talkLimitsGet,
  CHANNELS.talkLimitsSet,
  CHANNELS.talkToneGet,
  CHANNELS.talkToneSet,
  CHANNELS.talkCards,
  CHANNELS.talkStopCard,
  CHANNELS.approvalGet,
  CHANNELS.approvalSet,
  CHANNELS.phraseWeakness,
  CHANNELS.phraseListen,
  CHANNELS.phraseCancel,
  CHANNELS.phraseSave,
  CHANNELS.talkPhrasesGet,
  CHANNELS.talkPhrasesCheck,
  CHANNELS.talkPhrasesListen,
  CHANNELS.talkPhrasesCancel,
  CHANNELS.talkPhrasesSave,
  CHANNELS.talkPhrasesRemove,
  CHANNELS.talkPhrasesReset,
  CHANNELS.revealDataDir,
  CHANNELS.revealKernelLog,
  CHANNELS.homeDir,
  CHANNELS.chooseFolder,
  CHANNELS.browserPlace,
  CHANNELS.browserCan,
  CHANNELS.quitAnswer,
  CHANNELS.quitWaits,
  CHANNELS.setupGet,
  CHANNELS.setupPress,
  CHANNELS.kernelUpdateGet,
  CHANNELS.kernelUpdateStart,
  CHANNELS.kernelUpdateStop,
  CHANNELS.kernelUpdateKeep,
  CHANNELS.macSetupGet,
  CHANNELS.macSetupPress,
  CHANNELS.ownTabsGet,
  CHANNELS.ownTabsAct,
  CHANNELS.ownTabsPlace,
  CHANNELS.ownTabsRead,
  CHANNELS.ownTabsStill,
  CHANNELS.keptTabsGet,
  CHANNELS.keptTabsAct,
];

/** The floating window's own (`floating-preload.ts`). The main process hears them from that window alone. */
export const FLOATING_CHANNELS = Object.freeze({
  /** Main -> the floating window: one `FloatingView`. */
  view: "studio:floating-window:view",
  /** The floating window -> main: one `FloatingButton`; the main process validates it. */
  press: "studio:floating-window:press",
  /** The floating window -> main: `start`, `move` or `end`. Where the pointer is, the main process asks the computer. */
  drag: "studio:floating-window:drag",
} as const);

/** A word the main process gives its own window in a test, so that the preload shows a Windows PC on any computer. */
export const PLAYS_WINDOWS = "--studio-plays-windows";

/** The same where Studio came from a DMG and brought its kernel. */
export const HAS_MAC_SETUP = "--studio-mac-setup";

/** A word the main process gives its own window where the owner's own tabs are on. */
export const HAS_OWN_TABS = "--studio-own-tabs";
/** The same where they can stay signed in to a site. */
export const HAS_KEPT_TABS = "--studio-kept-tabs";
