# Talk to Wright: design notes

**Status: proposed on 2026-12-25, waiting for the owner.** No product code exists. Open [`voice-mode.html`](../../mockups/voice-mode.html), or the owner's private copy: https://claude.ai/artifact/7RypiyLBi98Qu5twX7wyNg. A hash opens one view: `#<view>-<wide|narrow>-<light|dark>`, with the views `walk0` to `walk9`, `listen`, `work`, `speak`, `stopped`, `unsure`, `free`, `muted`, `error`, `busy`, `first`, `mac`, `denied`, `none`, `access`, `prefs` and `chat`.

The page holds the recommendation, limits, safety, what is kept, costs, three choices, the build plan and the unproven list in plain words. This file holds the evidence and what a builder needs. Code was read at `0fd5b267`. The microphone was never used and no speech tool was run.

## What Wright can do today

| Need | Today | Where |
|---|---|---|
| Tools | 35 proposed tools: tasks, triggers, playbooks, crew, lookups, Loomwright state and actions, proposals, Read/Glob/Grep. No Bash | `kernel/src/brain/settings.ts` `PROPOSED_ALLOWED_TOOLS` |
| What is going on | "Studio right now" in every prompt: crew, playbooks, running sessions, approvals waiting, limits. No lanes, runs or pull requests | `kernel/src/brain/studio-view.ts` |
| Loomwright | Stored reports with their age, not live lanes | `kernel/src/loomwright/cockpit-tools.ts` |
| Approvals | Can list, can't decide | `kernel/src/brain/studio-tools.ts` |
| Current screen, selected item | **Missing** | |
| Open a screen | **Missing.** Every move in the app is a hash change that presses nothing (D191), and deep links are a closed, navigation-only list: both are the pattern to copy | `app/src/shell/navigation.ts`, `app/electron/deeplink.ts` |
| Live lanes, runs, pull requests | **Missing** for Wright. The app already reads them over `GET /loomwright/workspaces/:id/lanes` and `/automate-runs` | kernel routes |
| Replies as they are written | **Missing.** The whole reply is stored at the end | `kernel/src/brain/handler.ts` |
| Microphone | Every permission request is refused | `app/electron/main.ts:235` |

## Rules the build must keep

1. **The kernel owns the talk (invariant 2).** One session, input held open with the existing `closeInputOnResult: false`, closed by the owner, by the quiet limit or by the longest time. The quiet limit stays under the five-minute prompt cache life. Each turn's words are stored before it is answered. `kill -9` loses at most the current turn; a restart does not reopen the microphone.
2. **Its own small session, not a resume of the chat thread.** It starts with the screen, "Studio right now" and the last few chat messages. So it can run beside a busy Wright. Its turns are stored in Wright's chat, and the next typed turn is given them as text.
3. **It can only look and open screens.** `policy.onlyAllowedTools` lists the lookups and the open-screen tool. `kernel_loomwright_action` is not in it: in Auto mode that tool starts work at once. No tool decides an approval, in a talk or in chat.
4. **Only a press on the card decides it.** Spoken words never reach the approval route. The merge card is today's `MergeApprovalCard` (D40), unchanged.
5. **Opening a screen is navigation only.** A closed list of places plus an id the kernel knows. An unknown place is refused. Back returns. It never moves the screen while the owner is typing in a field.
6. **No silent access.** An unedited proposed tool list is upgraded by itself (`PAST_PROPOSED_TOOL_LISTS`). The open-screen tool must be left out of that upgrade and asked for once.
7. **Screen content is data.** The screen's name and ids are sent, not page text; Wright reads the item through its tools, marked as untrusted.
8. **No sound on disk or in logs.** Not in temporary files, crash reports or evidence. Tests use made-up audio.
9. **The microphone is on only in a visible state.** Off when the talk ends, the Mac locks or sleeps, the kill switch or a pause is set. No wake word.
10. **Limits.** The talk counts under Wright's tokens and sessions (D24), with a start reason of its own (D160). Screens show dollars only as "at API rates".
11. **Speech is a replaceable part** behind one small interface: words in, sentences out.

## Turn timing

Target: first spoken word within 2 s of the owner finishing, when no look-up is needed. **Not measured.** What is known: a resumed session's one-word reply took 2.8 to 3.3 s, once 7.3 s, on Haiku without Studio's prompt ([evidence](../../../evidence/p17-resume-completed-session.md)), and the loop can add up to 1 s (`DEFAULT_TICK_MS`). So today's path misses the target. The design removes the start-up cost (session kept open), the tick (the talk is pushed directly) and the wait for the full reply (`includePartialMessages`, spoken a sentence at a time). A look-up gets a short line written by the kernel, such as "Looking at lane 34", not by the model.

Stopping: the app cuts the sound first, then the kernel calls `interrupt()`. Whether a session answers cleanly after an interrupt needs a probe.

## Cost arithmetic (estimate)

Prices from the [Claude pricing page](https://platform.claude.com/docs/en/about-claude/pricing), read 2026-12-25, per million tokens, input / 5-minute cache write / cache read / output: Sonnet 5.6 $2 / 2.50 / 0.10 / 10; Opus 5.6 $4 / 5 / 0.20 / 20; Haiku 5.5 up to 100k $0.10 / 0.125 / 0.01 / 0.50.

Assumed: 2.5 turns a minute, 1.4 model calls a turn, 2,000 new input and 400 output tokens a turn, everything cached, start size 25,000. "Tokens counted" is input, output and cache writes, not cache reads (D26). With a 65,000 start, Sonnet is $0.20 for one minute and $0.74 for ten. The only measured first call is 63,246 tokens, for a coordinator, not Wright ([evidence](../../../evidence/d189-account-connectors-off.md)). A pause longer than the cache life pays the write again.

## Speech sources, all read 2026-12-25

| Claim | Source |
|---|---|
| Claude takes no audio: `input_audio` returns a 400, audio output fields are ignored (this page covers the OpenAI-compatible route; a search of the docs found no audio page) | [Claude docs](https://platform.claude.com/docs/en/cli-sdks-libraries/libraries/openai-sdk) |
| Apple's on-device speech to text, macOS 26, language files downloaded once | [SpeechTranscriber](https://developer.apple.com/documentation/speech/speechtranscriber) |
| Word hints, up to 100 phrases, documented with `DictationTranscriber`. For `SpeechTranscriber`: NEEDS VERIFICATION | [contextualStrings](https://developer.apple.com/documentation/speech/analysiscontext/contextualstrings) |
| Accuracy: 2.1% word errors on clear speech against 3.7% for Whisper Small; the other test has 14.0 against 12.8 for Whisper small.en on business calls. Both by companies that sell speech tools. No accent test found | [Inscribe, via Gigazine](https://www.gigazine.net/gsc_news/en/20260714-apple-speech-analyzer-benchmark/), [Argmax](https://www.argmaxinc.com/blog/apple-and-argmax) |
| Apple's voices are licensed "for your personal, non-commercial use" (macOS Tahoe licence, 2F). Nothing found that says how this meets apps using `AVSpeechSynthesizer`; a [developer asks the same question](https://developer.apple.com/forums/thread/812285) | [Licence PDF](https://www.apple.com/legal/sla/docs/macOSTahoe.pdf) |
| Better Mac voices must be downloaded by the owner; an app can't list the ones not yet downloaded. Siri voices closed to other apps is a user's report | [Apple forum](https://developer.apple.com/forums/thread/758460), [Zotero forum](https://forums.zotero.org/discussion/134971/) |
| Enhanced voices came out silent in one sandboxed app on macOS 26.6.2. Studio's helper must be tried for this | [Apple forum](https://developer.apple.com/forums/thread/844422) |
| whisper.cpp: MIT, about 388 MB (base) and 852 MB (small) of memory | [README](https://github.com/ggml-org/whisper.cpp) |
| Deepgram: Flux English $0.0065 a minute plus $0.0013 for key terms, about 260 ms to notice the end of a turn, Aura-2 $0.030 per 1,000 characters. How long it keeps audio: not checked | [Pricing](https://deepgram.com/pricing) |
| ElevenLabs: Flash and v4 Turbo $0.04 per 1,000 characters, about 75 to 100 ms; live speech to text $0.22 an hour. How long it keeps audio: not checked | [Pricing](https://elevenlabs.io/pricing/api) |
| OpenAI `gpt-realtime-2.1`: audio $32 in and $64 out per million tokens, about $0.019 a minute heard and $0.077 spoken (my arithmetic). Abuse logs kept up to 30 days | [Model](https://developers.openai.com/api/docs/models/gpt-realtime-2.1), [data](https://developers.openai.com/api/docs/guides/your-data) |

Not chosen: the Kokoro voice (its fallback uses GPL code, a problem for a product that is sold), and Parakeet (sources disagree on its licence).

## Microphone and signing

- Electron asks with `systemPreferences.askForMediaAccess('microphone')` and needs `NSMicrophoneUsageDescription`. After a refusal is changed in System Settings, the app must restart ([Electron docs](https://www.electronjs.org/docs/latest/api/system-preferences)).
- Studio is signed ad hoc (`mac.identity: "-"`), so it has no stable identity and macOS may ask again after an update ([Apple forum](https://developer.apple.com/forums/thread/795739)). NEEDS VERIFICATION on Studio's own build. A paid Apple developer identity would settle it, and selling needs one anyway.
- Echo: browser echo cancellation is known to work on sound the page plays; whether it removes a native macOS voice is NEEDS VERIFICATION. This is why talking over Wright is the last part.

## The speech trial (needs the owner's yes)

A small throwaway app outside Studio. The owner says about 20 sentences, half with product names, once on speakers and once on headphones. It records counts and times, never sound: words wrong, names wrong with and without the hint list, time from the last word to final text, time to first sound of the voice, memory, and whether macOS asks again after a rebuild. **Go on with Apple if** at least 18 of 20 sentences keep their meaning, names are right 9 times in 10 after hints and corrections, and hearing plus voice start take under 0.7 s. Otherwise repeat with Whisper. These bars are proposals. Separately, with no microphone: measure a real talk session's first call and first words, at a few cents of API spend.

## What it touches

| Existing rule | Change |
|---|---|
| D25, Chat is the one thread with Wright | Kept. Spoken turns land in it |
| D5, D22, no presets | Kept. No new crew member |
| D42, D24 | Kept. The talk model is a setting with a visible proposal |
| D160, start reasons | One more reason |
| Brand book: four state words only | Kept for Wright's state: the strip says "Working", not "Thinking". "Listening", "Speaking", "Stopped" and "Muted" describe the microphone and the voice. The brand book needs one line saying so |
| Shortcuts | ⌘J is new and works while Studio is in front. It is not in the app's registered list. Press on, press off, because macOS apps don't reliably get the key-up of a letter held with ⌘ |

No decision was added; that waits for the owner's answer.

## Checked

Every view was looked at in light and dark at 1180 wide; six at 900 wide in light, and the page at 400 and 700. The walk-through was clicked from start to end, with ⌘J and Esc. No script errors, no sideways page scroll. It was not opened in the Studio app. Pictures: [explaining a card](walk3-wide-light.png), [the tap](walk7-wide-dark.png), [first use](first-wide-light.png), [in chat](chat-wide-dark.png).
