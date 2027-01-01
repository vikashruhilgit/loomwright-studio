# Frame in Studio: the plan

**The owner chose start screen 1 on 2027-01-01 (D338), and the first pull request builds it. The Library and naming a project were drawn the same day. The owner approved them ("I'm good with the design"), and the second pull request builds them (D339). The third shows the pictures, and one thing with its versions and Approve (D340). Choosing a shape and a quality was drawn after that. The owner turned the first drawing down, and said "good for now" about the second on 2027-01-01. The fourth builds it for a still (D341).** The page is [`frame.html`](../../mockups/frame.html). Its projects are made up. Six of its pictures (the balloon, the boat, the street, Mira twice and Tomas) were made with Grok on 2027-01-01, with the owner's yes, through Frame's sending command. The others were drawn on a Mac by a small 3D program and are still to be replaced. Most of the pictures of the drawings below were taken before that.

## What the owner asked for

Everything happens inside Studio: pictures from an idea or from another picture, several to choose from, a mark on the picture for what is wrong or right, motion saved as a GIF or video, short reels, films and series. It must not depend on Grok alone.

The first two designs were turned down. The start screen was four flat boxes of text under a question, with no icons and no examples.

## The start screen: three ideas, and the first was chosen

| Idea | How it starts | For and against |
|---|---|---|
| [1. The frame](start-1-light.webp) ([dark](start-1-dark.webp), [series](start-1-series.webp)) | One big frame plays an example. Choosing still, moving, reel, film or series changes its shape. The owner's work is below | **Chosen.** It shows what each kind is without explaining it, and the newest work is still one click away |
| [2. The wall](start-2-light.webp) | The owner's own work fills the screen, with the idea bar over it | Best once there is a lot of work. Empty on the first day |
| [3. The doors](start-3-light.webp) | Five tall pictures. One opens, and the idea is typed in it | The boldest. The owner's work is a click further away |

Only the chosen example may move, and nothing moves when the Mac is set to reduce motion. The new examples are still pictures: their clips are still to be made.

As built: [Frame installed](built-start.webp), [Frame missing](built-install.webp), [a series in the dark](built-series-dark.webp). [The idea box](built-idea-dark.webp) came with making a still (D341). The other kinds say that they can't be made here yet.

## The Library, and keeping projects apart

The owner, by voice: a library to see everything and arrange it in folders, and a film or series that is named first, so that "two different project never collide".

- **[The Library](library.webp)** opens from a button on Frame's page. It shows everything, or one kind, or one of the owner's own folders. Things are dragged into a folder, and sorted by date or name.
- **A still, a moving picture or a reel needs no project.** It goes into the Library as soon as it is made.
- **[A film or a series is named first](name-a-film.webp).** A name that is taken is refused. Its characters, places, pictures, clips and sound stay in a folder of its own. Something from another project gets in only when the owner copies it.

As built: [the Library](built-library.webp), [in the dark](built-library-dark.webp), [naming a film](built-name.webp). What is different from the drawing:

- A thing without a picture shows its kind. A film or a series shows its newest picture, and opens to the things in it.
- A film that Frame made has no page yet, so it doesn't open: its steps are approved in another way.
- Each thing has its own list of the folders, so nobody has to drag.
- What was made is listed once Frame 0.5.0 is installed. Until then the Library shows the folders and the named films and series, and says why.
- Copying something from one film to another isn't built, so the page doesn't mention it.

**Selecting, moving and deleting several things, and their size (D342),** as built: [some selected](built-select.webp) ([dark](built-select-dark.webp), [narrow](built-select-narrow.webp)), [Move to](built-select-move.webp) ([dark](built-select-move-dark.webp)), [the one question before a delete](built-select-delete.webp) ([dark](built-select-delete-dark.webp), [for one thing](built-select-delete-one.webp)), [one that couldn't go](built-select-partly.webp), [inside a film](built-select-film.webp). It wasn't drawn first: the bar follows the floating row of the approved shape and quality drawing. In these pictures the kernel's own routes moved real folders in a scratch home with a Trash of its own, and a small script stood in for Frame.

| Studio's job | Frame's job |
|---|---|
| The Library, folders, names and order. One folder on disk for each film or series, and starting Frame inside it | Making, checking, fixing and recording approvals, inside the folder it was started in |

Tried on 2027-01-01 with Frame's own code: two films with the same name, each with a poster of the same name, in two folders. Each folder held only its own files. In one folder they could collide, since Frame keeps places and cameras (`previz/`) under names without the film's.

## Shape and quality

The owner, by voice: a choice of quality and of shape for a still, a moving picture, a reel, a film and a series, showing only what the chosen AI really offers. The first drawing was a box with rows of buttons, and the owner turned it down as plain and dated. In the second there is no box, and the owner said "good for now": approved on 2027-01-01. For a still it is built (D341). The frames hang in the shape and number chosen, the idea is a sentence whose parts can be changed, and the choices are one row below. Drawn: [before a still](before-a-still.webp), [before a clip](before-a-clip.webp), [naming a film](name-shape-quality.webp).

- **Only what the AI offers is shown.** Studio asks Frame (`frame makers --json`), which lists it for each job under `can`. A size or shape the AI can't make, such as full HD, is never shown or mentioned.

| `quality` in Frame's answer (0.6.0, not merged) | What the page shows |
|---|---|
| A list, such as `480p` and `720p` | Those choices |
| `[]`: nothing to choose | One short line that says so, and no control |
| `null`: it is chosen in that AI by hand | One line that says so |

| Grok through Frame, on 2027-01-01 | Shape | Quality |
|---|---|---|
| A new picture | 1:1, 16:9, 9:16, 3:2, 2:3 | No setting. Our six came out as 1248x832, 720x1280 and 1280x720 |
| A clip | The same, and 4:3 and 3:4 | 480p or 720p. 720p unless told otherwise, and nothing above it |

- **Naming a film or a series has this look too,** without a shape or a quality: Frame can't take them from here yet.
- **A shape is a small outline with its numbers,** and a screen reader hears its name too: Square 1:1, Wide 16:9, Upright 9:16. A reel starts on upright, a film or a series on wide.
- **A film, a series or a reel keeps one shape for all its shots,** because mixed shapes don't join. It is chosen with the name.
- **A film or a series sets its quality once, and one shot can differ.** Frame keeps the film's (`frame film quality NAME 720p`, read back as `film.quality` in `frame show`), and one clip can override it.
- **A clip starts from the approved picture** (`--start`), and Studio fills that in. An end picture is possible (`--end`) and hasn't been tried with the real service. The owner touches either only if they want to.

### Making a still, as built

[Before a still](built-before-a-still.webp), [a part being changed, in the dark](built-before-a-still-dark.webp), [a narrow window](built-before-a-still-narrow.webp), [being made](built-making.webp), [it may have counted](built-may-have-counted.webp), [nobody has looked yet](built-thing-unseen.webp), [too large to be looked at](built-thing-too-large.webp), [naming a film](built-name.webp). What is different from the drawing:

- The line above the row says what the press does: which AI, how many, and that a fresh Claude session looks at them.
- There is no "Start from a picture of yours": it isn't built.
- Behind the sentence are the idea's colours and no picture, because there is none yet.
- Other AIs can't be used by hand from here yet.
- What must not be there is on a smaller line under the sentence, which says that it is checked afterwards and not told to the AI. Naming a thing can bring it about.
- A part can be emptied, and then it is left out. At least two parts of the sentence have to stay, and it always says what kind of picture it is. One press puts everything back.
- A picture too large for the viewer is no dead end from Frame 0.7.0 on, which gives the viewer a smaller copy. With an older Frame the page says so, and the other pictures are still looked at.

The whole way was tried with Frame's own code, 0.5.0, 0.6.0 and 0.7.0, in a scratch folder. A small program stood in for Grok, and typed answers for both Claude sessions. **Nothing was sent to Grok, and no Claude session ran.** In these pictures the words of the sentence are typed too, and the mugs were drawn by the 3D program.

## The other screens

| Screen | What it does |
|---|---|
| Before it's made | Shows what the pictures will be checked against, their shape and quality, how many, and which AI. Nothing is sent before this press |
| [Choose](choose-light.webp) | One large picture, the versions under it, and what a fresh viewer saw |
| [Mark](mark-light.webp) | Drag over what should change and say how, or over what should stay. Then before and after, with a slider |
| [Move](move-dark.webp) | Mark what should move. Saved as a GIF or a video |
| [Reel](reel-light.webp) and [film](film-dark.webp) | Shots, words and sound on one timeline. A reel can show what Instagram's own buttons cover |
| [Series](series-light.webp) | Episodes, and the people and places that stay the same in all of them |
| [Which AI](ai-light.webp) | Grok is one of several. Any other AI works by hand: Studio gives the words and pictures, and takes the result back |

## One thing, as built

[One thing](built-thing.webp), [what a fresh viewer saw, in the dark](built-thing-seen-dark.webp), [a narrow window](built-thing-narrow.webp), [faults left](built-thing-faults.webp), [approved outside Studio](built-thing-outside-dark.webp). It follows the "Choose" drawing. What is different:

- There is no button for Mark, Compare, Move, Shape or More: they aren't built.
- A clip's first picture can be approved. Its clips can't be played or approved yet, and the page says so.
- A finished GIF plays. It stands still when the computer is set to reduce motion.
- After Approve, Studio has Frame make a still's finished file (D341). It doesn't yet for a clip or a GIF.

The things in these pictures were made in a scratch folder with Frame 0.5.0's own commands, and the page shows what Frame answered. The viewer's answers were typed in. The mugs, the cat and the street of the series were drawn by the 3D program, so "Made with Grok" isn't true of them.

Tried the same day with Frame's own code, 0.5.0 and 0.6.0: an approval went through with its fault named, and was refused without it. It was refused too when the file had been swapped for another picture.

## How it would work

| Question | Proposal |
|---|---|
| Menu | Its own entry, after Loomwright, with the number of projects that wait for the owner |
| Where projects live | One folder, `~/Frame`, with a folder in it for each film or series and one for everything else. The Library's own folders are Studio's record, so moving a picture in the Library never breaks a project. The kernel can read it, and so can a session. Studio's data folder would be closed to sessions (D235). Work in Documents, Desktop or Downloads has to be copied there, by the owner |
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
- **Recorded as** D338, D339, D340, D341 and D342. The `media-src` rule gets its own decision with the fifth pull request.

## Pull requests

1. The menu entry, the chosen start screen, and Install Frame.
2. The Library, folders, and naming a film or series (D339).
3. One thing: its pictures, versions, the viewer's answers, and Approve. The Library's pictures come with it (D340).
   Selecting several things, moving and deleting them, and their size came right after, because the owner asked (D342).
4. Make a still, and choose the AI, the shape and the quality (D341). It was fifth and moved up, because nothing can be seen until something can be made.
5. Clips, GIFs and films play.
6. Mark a spot, and before and after.
7. Motion, saved as a GIF or video.
8. Reels and films on a timeline.
9. Series.

## What Frame needs first

| For | Needed in Frame | On 2027-01-01 |
|---|---|---|
| 2 and 3 | `status` and `show` in JSON, and an approval that takes the file's fingerprint | All three are written (0.5.0), not merged. Studio uses them |
| 4 | One command that fills in a request: the list and the prompt | Missing. Studio writes Frame's two files itself |
| 5 | In `status`: the picture's fingerprint, and the finished file | Written (0.6.0), not merged. Studio checks its small pictures with the fingerprint where there is one. It doesn't show a finished GIF in the Library yet |
| 4 | The safe sending command, with Grok as one of several | Written, not merged. Tried with Grok: six pictures of six, 21 to 32 seconds each, nothing private sent, the words passed on unchanged. Changes and clips not tried |
| 6 | Asking an AI to change only the marked spot | A change made elsewhere can be checked and kept. Asking for it isn't there |
| 8 | A reel: several short upright clips with words and sound, without a film's ten steps | Missing. Frame has single clips and whole films |
| 9 | A series: episodes in one folder that share characters, places and a look, and a check that they still match | Missing. Episodes can share a folder, but each has its own list of characters |
| 9 | Recognising a face from shot to shot | Missing. It needs another tool |

Folders and names need nothing from Frame. The list of what was made needs `status`.

## Honest limits

- **Another program can still write "approved" into Frame's files.** Studio shows such an approval as not made in Studio.
- **Only Grok would be ready at the start.** Every other AI works by hand until it has been added, one at a time.
- **An AI can move more than the marked part.** Frame can check that and say so, but can't prevent it.
- **Serving clips from the app's own address is not tried yet.** That is the first thing to do in the fifth pull request.
- The parts that Instagram's buttons cover are drawn roughly here. They need real measurements.
