# Answers as they're written: what was checked

The third part of [talking to Wright](../voice-mode/README.md) ([D216](../../../decisions/D216.md)), and the base for speaking an answer later. It has no sound.

**What it does.** When the owner writes to Wright, the answer appears in Chat as Wright writes it. If Wright says something, looks something up and then answers, the answer replaces the first words. The finished reply then takes the same place.

**How.** The kernel asks the Agent SDK for the pieces of text and passes them to the open windows on the live feed ([feed.md](../../../architecture/feed.md#a-reply-being-written)). They are kept in memory only. The reply on the message's row is still written once, at the end.

| Checked | How |
|---|---|
| The real CLI sends the words one by one, and asks the model for nothing more | [probe 26](../../../evidence/p26-partial-messages.md), against a stub on this Mac: no account, no cost |
| Only the session's own text is passed on: no thinking, tool input or subagent's text. The budget and the session's record never see a piece. A failure to show text never stops the session | `kernel/test/live-replies.test.ts` |
| Only answers in Wright's own chat are shown this way, never one to another agent. Nothing is stored early, and nothing is left after a reply or a failure | `kernel/test/brain.test.ts` |
| Each window gets every piece once and in order; one opened halfway gets the text so far | `kernel/test/api-feed.test.ts` |
| Only the bubble draws again as words arrive. A lost connection drops the text until the kernel sends it again | `app/src/store/store.test.ts` |
| Text from the model stays text; a failed message shows why, not its unfinished words | `app/src/screens/chat/thread.test.tsx` |
| In the real window: the words grow, the end stays in view, scrolling up is left alone, and the reply takes the bubble's place | `app/e2e/chat-as-written.spec.ts` |

**Limits.**

- How soon the first words of a real answer show isn't measured. That costs tokens and needs the owner's yes.
- It hasn't run end to end with a real answer: the CLI, the kernel and the window were each checked against a stand-in for the next.
- The answer reads "streaming" until the session has closed, a moment after the last word.
- If Wright is stopped halfway, the unfinished words go and the message says why.
- Bold and code show their marks until the closing mark arrives.
- A crew member's answers still appear whole. The plan covers Wright's.
- A card waiting for the owner sits at the end of the chat, as before, so a new answer can be above it.

| | Light | Dark |
|---|---|---|
| Being written, wide | [light](being-written-wide-light.png) | [dark](being-written-wide-dark.png) |
| Being written, narrow | [light](being-written-narrow-light.png) | [dark](being-written-narrow-dark.png) |
| Finished, wide | [light](finished-wide-light.png) | [dark](finished-wide-dark.png) |
| Finished, narrow | [light](finished-narrow-light.png) | [dark](finished-narrow-dark.png) |

To take them again: `npm run build`, then `STUDIO_EVIDENCE=1 npx playwright test e2e/chat-as-written.spec.ts` in `app/`.
