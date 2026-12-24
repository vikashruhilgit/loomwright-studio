# Requirements tab: talk a requirement through with Loomwright's `/product-owner` (D135)

Status: built in this PR. Amended by D187 (2026-12-24): the tab is the first one, it holds the Backlog tab's rows, and a file
changed in the checkout is one row, not a second one under Drafts. Owner request of 2026-12-18: each Loomwright project in Studio gets a place to discuss and
create requirements with Loomwright's `/product-owner`. The owner has been doing this in a terminal session. Until now
Studio offered `/product-owner` only as a generic card on the Actions tab, which runs it once with its args and allows
no back-and-forth.

## 1. What the tab shows

`#/loomwright/<id>/requirements`, a tab after Backlog. Three lists and the conversations:

| List | Read from | State shown |
|---|---|---|
| **Requirements** | the project's meta branch (`.supervisor/requirements/**/*.md`, not under `proposed/`), through the kernel's existing mirror read (`metaReadOf`, 28r). In a project not in branch mode, the checkout's own folder | the `/backlog` board's word for the file (the Backlog tab's report, whose board is the authority on state), else "not on the board". Studio derives no state |
| **Drafts** | the checkout's `.supervisor/requirements/**/*.md` files that the meta branch lacks, or whose content differs from its copy (compared by git blob id) | `draft` (only here) or `changed here` (differs from the published copy) |
| **Proposed** | `.supervisor/requirements/proposed/*.md` on the meta branch, and in the checkout | as Requirements |
| **Conversations** | Studio's own record of each requirements conversation (below) | running, waiting on you (a pending question or publish card), or idle |

Plan docs (`_BACKLOG-*.md`) are plans, not items, and are listed under their own heading, as the Backlog tab treats them.
Any file opens as a rendered markdown preview. Each value is untrusted text, rendered as text (a small renderer that
builds React elements and never sets HTML).

## 2. A conversation

**New requirement** opens a composer: what the owner wants, in their own words, and a `Brainstorm first` switch (on by
default, the flag the owner asked for; Wright proposes nothing here). **Start** makes one conversation row and starts
one kernel session:

```
/loomwright:product-owner feature: "<the owner's words>" --brainstorm
```

The session runs under exactly the policy a cockpit start of `product-owner` gets (`cockpitStartPolicy` over the
installed declaration, `effect: outward`), as agent `wright`, on Wright's model and permission mode, on the run
provider, in the workspace checkout. So the session manager's admission, budget, rail, Stop, Kill and kill switch all
apply, and its tokens count against Wright (D24, D42).

- **Questions.** The product-owner asks with `AskUserQuestion`. The kernel already holds each as an owner-question
  approval (28o). The thread shows every pending approval whose requesting session is one of the conversation's
  sessions, drawn with the chat's own `ApprovalCard` (the Approvals screen's `QuestionCard` inside it). Nothing new is
  built for questions.
- **Replies.** When the session ends its turn, its final message is the product-owner's reply. The owner answers in the
  composer, and the kernel starts a new session that continues the same SDK conversation (`continueFrom`, the brain
  threads' mechanism) with the owner's words as its prompt. One turn runs at a time; the composer waits while one does.
- **Publish.** Loomwright's product-owner writes its stories into the checkout and then publishes them with
  `automate-helpers.sh meta-publish`. That subcommand is on the kernel's fixed refused list (28j: it pushes the
  metadata branch), and that refusal fires before any hold, so Loomwright's declared approval step alone never raises a
  card for it: the first live run was refused `bash_prefix_not_allowed` on every try. The conversation's policy
  therefore releases exactly that one subcommand, and only as a held step (`ToolPolicy.releasedLoomwrightSubcommands`,
  set by the kernel in `publishHeld`, never by a charter or the brain). The session manager refuses a policy whose
  release its own `heldLoomwrightSteps` do not hold, and the rail admits the release only at the first argument. Every
  other refused subcommand stays refused. So each publish is one approval card. It sits in the thread under the draft's
  preview, so the owner reads exactly what will be pushed and then allows it once or declines it.
  Studio never writes the meta branch: Loomwright's own `meta-publish` does, only after the owner's approval (invariants
  3, 4). Declining leaves the files in the checkout as drafts. The owner can keep discussing and say "publish" again.
- **A decision continues the conversation.** A held step is refused to the session that asked, which ends its turn. The
  owner's decision on the card then belongs to that conversation, not to Wright's chat: the kernel records it
  (`requirement_relays`) and the brain's message handler starts nothing for it. An approval becomes the conversation's
  next turn, which continues the same session under the same policy and tells it to run the approved command again
  unchanged. The approval's one-shot grant then lets exactly that payload through. A denial is told in the owner's next
  message.
- **Files of this conversation.** At its start the kernel notes each checkout requirement file's blob id. The thread
  lists every file created or changed since then, each marked `draft` or `published` (its content matches the meta
  branch), with its preview.
- **Refine.** A draft or a requirement has **Discuss**, which opens a new conversation whose first prompt names that file:
  `feature: "Refine the existing requirement <path>: <the owner's words>"`. What the product-owner then writes, and in
  which format, is Loomwright's.
- **End.** Stop stops the running turn (the session manager's Stop). Close marks the conversation done. It is kept, and
  its files stay where Loomwright put them.

After each turn ends, the kernel fetches the meta mirror again, so a publish shows up in the lists without a manual
refresh.

## 3. Ownership and limits

- **Lifecycle (invariant 2).** The kernel starts each turn's session, records its end on the turn row, and never lets a
  session start the next turn. A kernel that stops mid-turn leaves the turn `running`. On the next read, the kernel
  closes the turn from its session's row and says the reply was lost. The owner then starts a new conversation, because
  an `interrupted` session cannot be continued (`CONTINUABLE_STATUSES`).
- **Policy (invariants 1, 9).** Model, permission mode and limits are Wright's, the owner's in Settings, exactly as for
  a cockpit `product-owner` start. No requirements-specific default ships.
- **Format (invariant 4).** Studio reads the folder and the board. It writes no requirement file, adds no status line and
  defines no state.
- **Kill switch.** No turn starts while it is engaged (`kill_switch`).

## 4. Rejected

- **Reusing the Actions card with a longer ARGS.** It stays a one-shot run: no follow-up, and its questions show only on
  the Approvals screen.
- **Studio publishing the draft itself** (`meta-sync.sh push` from the kernel). That would put the meta branch's writer
  outside Loomwright and outside the approval gate.
- **A Studio "publish" button that runs `meta-publish` directly.** The same objection. The owner asks the product-owner
  to publish, and the call is held as one card.
- **Releasing `meta-publish` without a hold, or lifting the fixed refusal for every session.** Either would let a
  session push the metadata branch unasked. The release is one subcommand, for this conversation's policy only, and
  only where the same policy holds it.
- **Drafts in a Studio store.** The product-owner already writes drafts into the checkout. A second copy would drift.

## 5. Known limits (checked live, see the PR)

- `automate-helpers.sh` is one declared approval step except `backlog` and `item-state`. So the product-owner's
  `plan-waves --lint` and `right-size` calls are held as cards too, not only `meta-publish`. Narrowing that is
  Loomwright's declaration to change. Studio can only add holds, never remove one (invariant 3).
- A conversation's drafts are the files that changed in the checkout since it started. Two conversations open at once
  in one project each see the other's new files.
