# Probe 27: which signs the Mac's voices speak (D243)

**Question.** Which letters and signs does the Mac's own voice speak, and which does it drop without a word? A card may be approved by voice only when all of it can be heard.

**Run.** 2026-12-28, macOS 26.6.2, [`probes/p27-spoken-signs.mjs`](../../probes/p27-spoken-signs.mjs), with the built-in voices Daniel (British) and Karen (Australian). `say` wrote each sentence to a file: nothing was played, and no microphone was used. A sign counts as dropped when the sentence with it lasts as long as the one without it.

| | Both voices |
|---|---|
| The 178 accented letters that `SPOKEN` in `kernel/src/approvals/voice.ts` lets through | spoken, each one |
| `& % + = @ € $ £ ₹ • – — … [ ] ( ) -` before a number | spoken, or heard as a pause |
| `/` between two numbers | spoken |
| `/` between words, or before a number | **dropped** |
| `*`, `#`, `_`, a hidden character, a letter past U+017E, Chinese | **dropped** |

**What Studio builds on.** Text with a dropped sign needs a press. A `/` is allowed only between two numbers.

**Not measured:** how well a sign is understood by ear, the voices an owner can download, and other macOS versions. A longer sentence shows that something was added, not what was said.
