# Talk to Wright: design notes

**Status: proposed on 2026-12-25, waiting for the owner.** No product code exists. Open [`voice-mode.html`](../../mockups/voice-mode.html), or the owner's private copy: https://claude.ai/artifact/7RypiyLBi98Qu5twX7wyNg. A hash opens one view: `#<view>-<wide|narrow>-<light|dark>`, add `-spool` for the other character. Views: `walk0` to `walk9` (a talk), `vote0` to `vote3` (approving by voice), `listen`, `pause`, `work`, `speak`, `cutin`, `unsure`, `other`, `muted`, `quiet`, `call`, `but`, `halt`, `named`, `float`, `floatask`, `error`, `busy`, `first`, `mac`, `denied`, `none`, `access`, `prefs` and `chat`.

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

## The flowing talk

The owner's direction, 2026-12-25: a conversation with only Start and Stop, no Send. One button in the title bar (and ⌘J) starts and stops; the strip has no buttons. Mute is a click on the character in the strip.

| Part | Design | Evidence, read 2026-12-25 |
|---|---|---|
| End of a sentence | 0.7 s of quiet, then a "does it sound finished" check on the last 8 s of sound, on the Mac. Finished: send. Not finished: wait up to 4 s more | [Smart Turn](https://github.com/pipecat-ai/smart-turn): BSD 2-clause, about 8 MB, 23 languages, meant to run after a quiet detector. A [third-party Mac conversion](https://huggingface.co/aufklarer/Smart-Turn-v3.2-CoreML) reports 92.9% right on 1,000 clips, 8.5% called finished too early, about 4 ms on an M5 Pro. Not tried here |
| Quiet detector | Apple's, or a small open one | Apple's [`SpeechDetector`](https://developer.apple.com/documentation/speech/speechdetector) (macOS 26) works only beside a transcriber. A developer [could not compile it](https://developer.apple.com/forums/thread/797544) as documented: NEEDS VERIFICATION |
| Sent too early | If the owner goes on before Wright speaks, the turn is interrupted and both halves are sent as one. Nothing can have changed: the talk only looks and opens screens. A screen that opened stays open | Interrupting cleanly: NEEDS VERIFICATION |
| Cutting in | Sound lowers the voice, recognised words stop it, a short list ("mm-hm", "yeah") lets it go on | Design proposal |
| Own voice on speakers | The app plays the voice through the same audio engine as the microphone, with Apple's voice processing on, and drops heard words that match the sentence being spoken | Apple's voice processing also [turns other apps' sound down](https://developer.apple.com/videos/play/wwdc2023/10235/). Whether it removes a synthesised voice well enough for the transcriber, and how it behaves beside call apps: NEEDS VERIFICATION |
| Background talk | The talk model may answer nothing. Words it ignores are shown once and not stored. They were still sent to Claude | A judgement by the model, not a guarantee |
| Quiet talk | Nothing is sent while quiet. 2 min, soft sound at 15 s left, then end. 30 min longest, with a minute's notice. Both are proposals the owner can change | Stays under the 5-minute cache life |

"Stop" has fixed meanings, matched by the app and never by Wright: the button and "end the talk" end the talk; a spoken "stop" only quiets the voice or cancels a counting action. Pressing Stop during the 4 s also cancels the action. On screen the action's button says Cancel and sits on the card.

**No press-to-talk.** Nothing shows it is needed. The trial's bars below decide; failing on speakers means cutting in needs headphones, failing in noise means asking the owner about press-to-talk as a setting.

## Rules the build must keep

1. **The kernel owns the talk (invariant 2).** One session, input held open with the existing `closeInputOnResult: false`, closed by the owner, by the quiet limit or by the longest time. The quiet limit stays under the five-minute prompt cache life. Each turn's words are stored before it is answered. `kill -9` loses at most the current turn; a restart does not reopen the microphone.
2. **Its own small session, not a resume of the chat thread.** It starts with the screen, "Studio right now" and the last few chat messages. So it can run beside a busy Wright. Its turns are stored in Wright's chat, and the next typed turn is given them as text.
3. **It can only look and open screens.** `policy.onlyAllowedTools` lists the lookups and the open-screen tool. `kernel_loomwright_action` is not in it: in Auto mode that tool starts work at once. No tool decides an approval, in a talk or in chat.
4. **Wright never decides a card, and its session never carries an answer.** The only spoken path is the kernel's own ("Approving by voice" below), off by default. The merge card is today's `MergeApprovalCard` (D40), unchanged and press only.
5. **Opening a screen is navigation only.** A closed list of places plus an id the kernel knows. An unknown place is refused. Back returns. It never moves the screen while the owner is typing in a field.
6. **No silent access.** An unedited proposed tool list is upgraded by itself (`PAST_PROPOSED_TOOL_LISTS`). The open-screen tool must be left out of that upgrade and asked for once.
7. **Screen content is data.** The screen's name and ids are sent, not page text; Wright reads the item through its tools, marked as untrusted.
8. **No sound on disk or in logs.** Not in temporary files, crash reports or evidence. Tests use made-up audio.
9. **The microphone is on from Start to Stop, and the title bar says so on every screen.** Muting closes it, it is not a filter. The menu-bar menu gets Stop talk for when Studio is behind. Off when the talk ends, the Mac locks or sleeps, the kill switch or a pause is set. Waiting for a name is opt-in and shows in the strip the whole time.
10. **Limits.** The talk counts under Wright's tokens and sessions (D24), with a start reason of its own (D160). Screens show dollars only as "at API rates".
11. **Speech is a replaceable part** behind one small interface: words in, sentences out.

## Turn timing

Target: first spoken word within 2.5 s of the owner finishing, when no look-up is needed. That includes the 0.7 s wait. **Not measured.** What is known: a resumed session's one-word reply took 2.8 to 3.3 s, once 7.3 s, on Haiku without Studio's prompt ([evidence](../../../evidence/p17-resume-completed-session.md)), and the loop can add up to 1 s (`DEFAULT_TICK_MS`). So today's path misses the target. The design removes the start-up cost (session kept open), the tick (the talk is pushed directly) and the wait for the full reply (`includePartialMessages`, spoken a sentence at a time). A look-up gets a short line written by the kernel, such as "Looking at lane 34", not by the model.

Cutting in: the app cuts the sound first, then the kernel calls `interrupt()`. Whether a session answers cleanly after an interrupt needs a probe.

## Cost arithmetic (estimate)

Prices from the [Claude pricing page](https://platform.claude.com/docs/en/about-claude/pricing), read 2026-12-25, per million tokens, input / 5-minute cache write / cache read / output: Sonnet 5.6 $2 / 2.50 / 0.10 / 10; Opus 5.6 $4 / 5 / 0.20 / 20; Haiku 5.5 up to 100k $0.10 / 0.125 / 0.01 / 0.50.

Assumed: 3.5 turns a minute (3 real and 0.5 wasted on early answers or background talk), 1.4 model calls a turn, 2,000 new input and 400 output tokens a turn, everything cached, start size 25,000. "Tokens counted" is input, output and cache writes, not cache reads (D26). The history grows, so later minutes cost more: Sonnet is about $0.11 for one minute, $0.68 for ten and $2.93 for thirty. Haiku above 100k was not worked out. With a 65,000 start, Sonnet's first minute is about $0.21. The only measured first call is 63,246 tokens, for a coordinator, not Wright ([evidence](../../../evidence/d189-account-connectors-off.md)). A pause longer than the cache life pays the write again.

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
- Echo: see "The flowing talk". This now decides the first voice version, so it is tried before anything is built.

## The character

Wright's whale drawn larger, or a spool. The state is in the thread's shape first, so it reads without colour or motion. One gesture of at most 1.2 s on a state change, then nothing; none under reduced motion. In the mockup, `document.getAnimations()` reports 0 running after 3 s. That says nothing about a real window.

**Inside Studio (first):** the free foot of the sidebar, hidden when the sidebar is too short, and the strip during a talk. No new window or permission.

**Floating (last, opt-in):** a second, small window that hugs the drawing. What Electron offers, from its [docs](https://www.electronjs.org/docs/latest/api/browser-window) and from [Orca's public source](https://github.com/stablyai/orca/blob/main/src/main/window/pet/pet-window.ts), read as prior art, not to be copied: always on top at the `floating` level, `type: 'panel'` and `focusable: false` so it never takes the keyboard, `setVisibleOnAllWorkspaces` with `visibleOnFullScreen` left off by default. No macOS permission was found to be needed: NEEDS VERIFICATION on Studio's build. Also unverified: following Do Not Disturb, and keeping it out of screen sharing. Save the spot per display and clamp it into view when displays change; Orca [had to fix this](https://github.com/stablyai/orca/pull/79489). It hides while Studio is in front, and never shows Allow or Deny.

**Idle check:** 5 minutes still, Studio in the background, character on and then off. Compare CPU and memory of Studio's processes, and count painted frames with a performance trace (expected: 0). Proposed limits: under 0.1% of one core, under 60 MB more. The memory limit is a guess and may prove too tight for an Electron window.

| Others, read 2026-12-25 | Source |
|---|---|
| Orca: a pet inside the window, and one floating outside it (pull request closed 2026-12-23). Issues ask which session it means. No sign that you talk to it | [Pull request 78952](https://github.com/stablyai/orca/pull/78952), [issue 63681](https://github.com/stablyai/orca/issues/63681) |
| ChatGPT desktop: floating pets on Mac and Windows; running, needs input, ready, blocked; a voice button beside the pet; hide and resize | [OpenAI](https://learn.chatgpt.com/docs/pets) |
| Copilot's Mico: launched October 2025, removed from voice in August 2026 | [TechCrunch](https://techcrunch.com/2025/10/23/microsofts-mico-is-a-clippy-for-the-ai-era), [Engadget](https://www.engadget.com/2236741/mico-microsofts-weird-lil-ai-guy-has-been-demoted) |

## Approving by voice

Pattern: the messaging gateway (D77), a kernel feature with no LLM. Steps:

1. The kernel builds one sentence for the card from its typed fields (kind, project, lane, account), never from agent text. A field it can't say in full makes the card press only.
2. The owner has asked to go through the cards; the kernel never asks unprompted in a talk. The app reads the sentence and discards everything heard until a moment after it ends, then listens for 8 s. Words in this window go to the kernel only, not to the talk session. The window carries the approval id, a hash of what was read and a single-use token.
3. The kernel matches the final text only, with a fixed list. The **whole** answer must be a clear yes ("yes", "yes please", "go ahead", "do it", or the card's own verb, "wake it"). Extra words, a condition, a question, low confidence, two answers, or speech that began before the window: no answer. One more try, then the card stays open. "No" closes the window and leaves the card pending: denying can end an ask for good (the lane watchdog asks nothing more), so it stays a press.
4. It says what it will do, then waits 4 s. Any speech, Cancel on the card, Esc or Stop cancels. Only Stop also ends the talk. The wait is not stored, so a crash means nothing was done.
5. It checks again: still pending, same hash, voice approval still on, Mac unlocked, no pause or kill switch. Then `decideApproval` once, `decision: once`, `by: owner`, `client: voice`, with the words heard on `approval_decided`. The `status = 'pending'` guard settles a race with a press.

A phrase naming the action ("merge 612") proves which card was meant. It does not prove who spoke, and numbers are easily misheard. With one card per question, it adds little for everyday cards. It would be required for any future merge by voice.

| Card kind (`kernel/src/gateway/cards.ts`) | Voice |
|---|---|
| `lane_watchdog`, `run_stall`, `run_step_loop` | Yes, for the option that wakes or continues |
| `owner_question`, `lane_question`, `manager_escalation` | Only a single question whose recommended option passes the checks `standingRefusal` applies (owner-only by the catalog, stops or drops work, needs a reason: press). No readable catalog or no gate code: press |
| `cockpit_action` | Only actions marked as reading or checking in a new, pinned list. All others press |
| `rail_call` (push, pull request, comment, connector write, settings, hooks), including the merge request | Press |
| `playbook_enable`, `crew_grant`, `scope_hold`, `health_kill`, `disk_clean`, `run_login` | Press |
| `agent_request` (words written by an agent, including memory, skill and health proposals) | Press |
| `unknown`, and any new kind | Press. A pinned test must fail until a new kind is placed |

What it can't do: tell who is speaking. Open-air "yes" from a second person or a TV inside the 8 s counts. Speaker checks are no gate: a [2026 study](https://arxiv.org/pdf/2601.02914) found strong systems accepting cloned speech. Detecting other apps' sound or microphone use: NEEDS VERIFICATION; if it can't be done, voice approval should require headphones or stay unbuilt.

**Moving merge to voice** would need a per-project setting, the naming phrase, proof from the trial, and an amendment to D40. Not recommended.

## Starting with a name

"Wright" is a homophone of "right", so no spotter can separate them. "Hey Wright" still collides with ordinary speech. Proposed: "Hey Studio", with the owner's own phrase in Settings after a check for length and common words. Test "Hey Studio", "Hey Wright" and one phrase of the owner's.

Only a short rolling buffer in memory exists before the name; it is overwritten and never transcribed. The spotter stops when the Mac locks or another app takes the microphone. The orange dot is shown the whole time: Apple says the same for its [own feature](https://support.apple.com/guide/mac-help/mchlf4548bb6/mac).

| Option, read 2026-12-25 | Facts |
|---|---|
| [sherpa-onnx](https://k2-fsa.github.io/sherpa/onnx/kws/index.html) | Phrases are typed, no retraining. Code Apache 2.0 (GitHub). English model 3.3M parameters, about 5 MB in its small form. **Model licence, accuracy, CPU: not found** |
| [macOS Vocal Shortcuts](https://support.apple.com/guide/mac-help/mchlf4548bb6/mac) | Apple silicon, on the device, trained by repeating the phrase. Would open Studio through a shortcut and a deep link: NEEDS VERIFICATION. The owner sets it up, so Studio would hold no microphone while waiting |
| [openWakeWord](https://github.com/dscripka/openWakeWord) | Code Apache 2.0, ready-made models CC BY-NC-SA. English. Targets under 0.5 false starts an hour, under 5% missed. A new phrase needs training |
| [Picovoice Porcupine](https://picovoice.ai/docs/faq/general/) | For companies: "no dedicated free or paid plans for personal or non-commercial use". Accuracy figures are [its own](https://picovoice.ai/docs/benchmark/wake-word/). Price not confirmed |

No battery figure or accent test was found for any of them on a Mac.

**Trial, needs the owner's yes:** each name said 30 times, near and across the room, with and without background talk, then two hours of ordinary talk nearby. Counts only, no sound kept. Proposed bar: at most 1 miss in 20 and 1 false start in a working day, under 2% of one core. Also 20 answers to a made-up card, including "yes, but", "yeah no", a video saying "yes" and a second person.

## The speech trial (needs the owner's yes)

A small throwaway app outside Studio. The owner says about 20 sentences, half with product names, then talks freely with a canned voice for about 10 minutes, on speakers and on headphones, with thinking pauses, cutting in, and someone talking nearby. It records counts and times, never sound: words wrong, names wrong with and without the hint list, time from the last word to final text, time to first sound of the voice, memory, answers that came too early, waits that felt too long, cut-ins that failed, times the voice heard itself, and whether macOS asks again after a rebuild. **Go on with Apple if** at least 18 of 20 sentences keep their meaning, names are right 9 times in 10 after hints and corrections, and hearing plus voice start take under 0.7 s after the pause. **Go on with the flowing talk if** at most 1 answer in 20 comes too early, at least 9 cut-ins in 10 stop the voice within half a second, and the voice never answers itself. Otherwise repeat with Whisper. These bars are proposals. Separately, with no microphone: measure a real talk session's first call and first words, at a few cents of API spend.

## What it touches

| Existing rule | Change |
|---|---|
| D25, Chat is the one thread with Wright | Kept. Spoken turns land in it |
| D5, D22, no presets | Kept. No new crew member |
| D42, D24 | Kept. The talk model is a setting with a visible proposal |
| D160, start reasons | One more reason |
| Brand book: four state words only | Kept for Wright's state: the strip says "Working", not "Thinking". "Listening", "Speaking", "Stopped" and "Muted" describe the microphone and the voice. The brand book needs one line saying so |
| Shortcuts | ⌘J is new and works while Studio is in front. It is not in the app's registered list. It starts and stops the talk |

| D65, D77, approval gate | Voice approval adds one more owner-side client beside the messaging gateway. **Needs its own decision record** |
| D23, D192, avatars and motion | The character is the same whale. Its idle must rest: today's avatar idles are endless CSS animations, which the large one must not copy |

No decision was added; that waits for the owner's answer.

## Checked

Third version: every new or changed view was looked at in light and dark at 1180 wide, and a script opened every view in both themes and widths. Both walk-throughs were clicked, with ⌘J to stop and start, mute, cancelling a counting action three ways, and a check that the talk strip has no buttons. No script errors, no sideways page scroll. Not opened in the Studio app, and no microphone, voice, echo removal or sentence-end tool was run. Pictures: [explaining a card](walk3-wide-light.png), [a merge needs a press](walk7-wide-dark.png), [time to cancel](vote2-wide-light.png), [an unclear answer](but-wide-dark.png), [floating](floatask-wide-light.png), [first use](first-wide-light.png), [a thinking pause](pause-wide-light.png), [muted](muted-wide-dark.png), [in chat](chat-wide-dark.png).
