# Frame in Studio: the plan

**Proposed 2027-01-01. Nothing is built, and it waits for the owner's yes.** The page is [`frame.html`](../../mockups/frame.html). Its pictures and names are drawn and made up.

## The plan

| Question | Proposal |
|---|---|
| Menu | Its own entry, after Loomwright. It is always there, and shows how many projects wait for the owner |
| Where projects live | One folder, `~/Frame`, with Frame's own `frame-work/` and `stories/` inside. The kernel can read it, and so can a session. Studio's data folder would be closed to sessions (D235). Work in Documents, Desktop or Downloads has to be copied there, by the owner |
| Finding Frame | `frame@…` in Claude's list of installed plugins, as for Loomwright (D32). The kernel runs its `bin/frame` with fixed arguments, no shell, inside `~/Frame` |
| Frame is missing | The screen says so and offers **Install Frame…**. It shows the two commands first and runs them on the owner's press (as D62 does for Loomwright) |
| Something Frame needs is missing | The screen names it, from `frame doctor`. Projects can still be looked at |
| Reading the step | Frame gets one command that answers in JSON. Studio doesn't work the step out from Frame's files, so the rule stays in one place |
| Approving | A route for the owner's app only. Wright gets no tool for it, and it isn't on the list for voice (D243). The press names the version and its fingerprint, so a file that changed in between isn't approved. Studio keeps its own record of the press |
| Faults | With faults left, the button asks once more and names them. Only then does Studio pass Frame's `--even-so` |
| Pictures and GIFs | Shown as pictures, which the page rules already allow |
| Clips and films | The app's main process serves them from an address of its own, and `app/index.html` gets one new rule, `media-src`, for that address only. The kernel gives out only files a project lists, checks that they really are in its folder and are pictures or video, and never an address from outside. Nothing plays by itself |

## Decisions it touches

- **Follows:** D9 (mockup first), D31 (protected folders), D32 (ask the tool, don't parse its files), D191 (one way back), D225 (what was seen is what is approved), D243 (no voice), D336 (full width).
- **Extends:** D62, whose press covers Loomwright only, to installing Frame.
- **Needs one new decision:** the menu entry, `~/Frame`, that only the owner's press approves, the install button and the one new page rule. It is written once the owner has said yes.

## Pull requests

1. The menu entry, the list, and the screens for missing and empty. The JSON command goes into Frame first, in its own repository.
2. One project, with its versions side by side, the viewer's answers and Approve. Films get their ten steps.
3. Clips, GIFs and films play.
4. Later: "Make a picture". It waits for Frame's safe command.

## What was tried

Frame 0.2.0 ran on two drawn test pictures in an empty folder. It took the words "Approved by a press in Studio" as a yes, and refused a version with a fault left.

## Honest limits

- **Another program can still write "approved" into Frame's files.** Studio can't stop that. It shows such an approval as not made in Studio.
- **Studio can't start a project yet.** That comes with the fourth step.
- **Serving clips from the app's own address is not tried yet.** That is the first thing to do in the third pull request.

## Pictures

| | Light | Dark |
|---|---|---|
| The list | [light](list-light.png) | [dark](list-dark.png) |
| Choose a picture | [light](mug-light.png) | [dark](mug-dark.png) |
| A clip | [light](boat-light.png) | [dark](boat-dark.png) |
| A film | [light](film-light.png) | [dark](film-dark.png) |
