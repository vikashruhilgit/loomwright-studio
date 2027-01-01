# Frame in Studio: the plan

**Proposed 2027-01-01. Nothing is built, and it waits for the owner's yes.** The page is [`frame.html`](../../mockups/frame.html). Its pictures were made on a Mac by a small 3D program, not by an AI, and its projects are made up.

## What the owner asked for

Everything happens inside Studio: pictures from an idea or from another picture, several to choose from, a mark on the picture for what is wrong or right, motion saved as a GIF or video, short reels, films and series. It must not depend on Grok alone.

The first two designs were turned down. The start screen was four flat boxes of text under a question, with no icons and no examples.

## The start screen: three ideas, one to choose

| Idea | How it starts | For and against |
|---|---|---|
| [1. The frame](start-1-light.webp) ([dark](start-1-dark.webp), [series](start-1-series.webp)) | One big frame plays an example. Choosing still, moving, reel, film or series changes its shape. The owner's work is below | **Recommended.** It shows what each kind is without explaining it, and the newest work is still one click away |
| [2. The wall](start-2-light.webp) | The owner's own work fills the screen, with the idea bar over it | Best once there is a lot of work. Empty on the first day |
| [3. The doors](start-3-light.webp) | Five tall pictures. One opens, and the idea is typed in it | The boldest. The owner's work is a click further away |

Only the chosen example moves, and nothing moves when the Mac is set to reduce motion.

## The other screens

| Screen | What it does |
|---|---|
| Before it's made | Shows what the pictures will be checked against, how many, and which AI. Nothing is sent before this press |
| [Choose](choose-light.webp) | One large picture, the versions under it, and what a fresh viewer saw |
| [Mark](mark-light.webp) | Drag over what should change and say how, or over what should stay. Then before and after, with a slider |
| [Move](move-dark.webp) | Mark what should move. Saved as a GIF or a video |
| [Reel](reel-light.webp) and [film](film-dark.webp) | Shots, words and sound on one timeline. A reel can show what Instagram's own buttons cover |
| [Series](series-light.webp) | Episodes, and the people and places that stay the same in all of them |
| [Which AI](ai-light.webp) | Grok is one of several. Any other AI works by hand: Studio gives the words and pictures, and takes the result back |

## How it would work

| Question | Proposal |
|---|---|
| Menu | Its own entry, after Loomwright, with the number of projects that wait for the owner |
| Where projects live | One folder, `~/Frame`. The kernel can read it, and so can a session. Studio's data folder would be closed to sessions (D235). Work in Documents, Desktop or Downloads has to be copied there, by the owner |
| Finding Frame | `frame@…` in Claude's list of installed plugins, as for Loomwright (D32). The kernel runs its `bin/frame` with fixed arguments, no shell, inside `~/Frame` |
| Frame is missing | The screen offers **Install Frame**. It shows the two commands first and runs them on the owner's press (as D62 does for Loomwright) |
| Making a picture or clip | Studio calls Frame's own sending command and never an AI directly. Private files are kept out in that one place. Each press says which AI and how many |
| Turning an idea into the list of checks | One short Claude session on the owner's press (D199). It costs tokens, and real money on an API key (D42) |
| Reading the step | Frame answers in JSON, so the rule stays in one place |
| Approving | A route for the owner's app only. Wright gets no tool for it, and it isn't on the list for voice (D243). The press names the version and its fingerprint, so a file that changed in between isn't approved. Studio keeps its own record |
| Faults | With faults left, the button asks once more and names them |
| Pictures and GIFs | Shown as pictures, which the page rules already allow |
| Clips and films | The app's main process serves them from an address of its own, with one new `media-src` rule for that address only. Only files a project lists are served |

## Decisions it touches

- **Follows:** D9, D31, D32, D191, D199, D225, D243, D336.
- **Extends:** D62, to installing Frame.
- **Needs one new decision**, written once the owner has said yes: the menu entry, `~/Frame`, approval by the owner's press only, the install button, sending through Frame only, several AIs, and the new page rule.

## Pull requests

1. The menu entry, the chosen start screen with the owner's work, and the screens for missing and empty.
2. One project: versions, the viewer's answers, and Approve.
3. Clips, GIFs and films play.
4. Make pictures, and choose the AI.
5. Mark a spot, and before and after.
6. Motion, saved as a GIF or video.
7. Reels and films on a timeline.
8. Series.

## What Frame needs first

| For | Needed in Frame |
|---|---|
| 1 and 2 | `status` and `show` in JSON, and an approval that takes the file's fingerprint |
| 4 | The safe sending command, with Grok as one of several tools |
| 8 | A series: people, places and a look shared by episodes. Frame has nothing like it today |

## Honest limits

- **Another program can still write "approved" into Frame's files.** Studio shows such an approval as not made in Studio.
- **Only Grok would be ready at the start.** Every other AI works by hand until it has been added, one at a time.
- **An AI can move more than the marked part.** Frame can check that and say so, but can't prevent it.
- **Serving clips from the app's own address is not tried yet.** That is the first thing to do in the third pull request.
- The parts that Instagram's buttons cover are drawn roughly here. They need real measurements.
