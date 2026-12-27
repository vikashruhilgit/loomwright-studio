# Edit a crew member

The Team page's **Edit** (D198): one form, one save, for an existing crew member and for Wright. It replaces the inspector's Rename and Set a field. The kernel half is `kernel/src/agents/edit.ts`; the form is `app/src/screens/team/EditCrewMember.tsx`, with its model in `app/src/screens/team/edit.ts` and the fields it shares with New crew member in `app/src/screens/team/charter-fields.tsx`. The charter and every field's rule are on [agents](crew-agents.md).

## The two routes

| Route | Body | Answer |
|---|---|---|
| `GET /agents/:id/edit` | none | `200 {id, version, values, role: {state, file} or null, manages: [{path, repo}]}`. `values` is what the form opens with; Wright's holds only `model`, `effort` and `limits`. `role.state` is `written` (Studio's own text), `edited` (the owner's) or `missing` |
| `POST /agents/:id/edit` | `{version, changes, confirm?}` | `200 {id, fields, changed}`. `changes` holds only what changed; a null `effort` or limit clears it |

The save's refusals, each of which writes nothing:

| Refusal | When |
|---|---|
| `403 session_refused` | a session the kernel started made the request |
| `409 changed` | the settings file, `role.md`, the stored charter, the name or the avatar changed since `version`, or the member was turned on or off, archived or restored |
| `409 confirm_required` `{gains: [{field, text}], confirm}` | the change gives the member more, and `confirm` is missing or belongs to another change |
| `409 role_edited` | persona, duties or boundaries of a member whose `role.md` the owner edited |
| `409 manager_needs` | a project's Manager would lose that project's folder, or gain a setting its runs can't work with |
| `409 reserved` | for Wright, a crew member's other fields (name, avatar, wording, tools, mode, folders) |
| `409 model_unset` | Wright has no model yet and the change picks none |
| `400 invalid_input` with `field` | a value the charter's own rules refuse, or a field no edit takes (the id, `connectors`) |
| `409 settings_missing`, `settings_invalid` | the member's files can't be read; the form can't open either |
| `404 not_found`, `400 agent_id_invalid` | no such member |

## What the kernel decides, not the form

- **Only the owner saves.** An LLM never changes its own permissions or another member's (invariant 3). The API server refuses `POST /agents/:id/edit` to every kernel-started session, and since D198 `POST /agents/:id/set` too, which writes the same file. Wright still proposes a change with `kernel_agent_update`, held for the owner.
- **More access needs a second yes.** A gain is a wider permission mode (`plan`, `dontAsk`, `default`, `acceptEdits`, `auto`, narrow to wide), an added tool, an added Bash prefix, an entry taken off the never list, or an added folder. A model, an effort level, a limit and the wording are not: they change what the member spends or says, never what it may do. The refusal lists each gain in words. Its `confirm` value is a hash of the state (the row's last change time included), the result and the gains, so a yes to one change is never a yes to another, and works once. The form's "Gives Mason more" is a hint; the kernel's list is what the owner confirms.
- **Nothing is overwritten unseen.** The version is compared when the save arrives, and both files are compared again inside the transaction that replaces them. The form keeps the owner's changes, and **Load the new settings** lays them over what is there now: a list takes both sides' additions and removals, a value's row shows the new one it would replace, and wording changed on both sides is shown before the owner's text replaces it.
- **A hand-edited `role.md` is kept, byte for byte.** Studio knows its own text by rendering it again, in today's form and the earlier one. For any other text the form shows the file's path instead of the persona, duties and boundaries. A new name is then saved to the row only.
- **All or nothing, short of a crash.** The files are written as temporary siblings and renamed inside the transaction that writes the row and the event; a failure puts back what was there. It is the write step `set` and a Disconnect use too (`replaceTogether`, `kernel/src/agents/settings-write.ts`), so an agent's settings file has one.

The saved edit becomes the member's stored charter, so a file made again later is the edited one. One `agent_updated` event records the save: `{id, fields, by: "owner", confirmed?}`, `confirmed` holding the gains the owner accepted.

## What stays fixed

| Who | Fixed | Why |
|---|---|---|
| Everyone | the id | it names the member's folder, settings file and history |
| Wright | name, avatar, persona, tools, permission mode, workspaces | Wright drafts the rest of the crew, so what it may do is part of the safety kernel; the owner changes it by hand in `config/agents/wright.json` |
| A project's Manager | that project's folder, and `git_push`, `gh_pr_create`, `gh_pr_edit` and `gh_pr_comment` staying off the never list (`PAGE_RUN_NEEDS`) | its page-started runs work there, push, and open, edit and comment on the pull request (D56). Each of those is still held for the owner |

Connectors stay where they were, on the inspector, with their own confirm.

## When a change takes effect

The next session uses it. A running one keeps what it started with, and the form says so when there is one. A name or avatar shows at once. A playbook's run keeps the playbook's own model, so it takes neither the member's model nor its effort (D197).

## Honest limits

- A `kill -9` between the renames and the commit can leave the files ahead of the row and the event, the same window [`set` has](crew-agents.md#honest-limits). `role.md` may then read as the owner's own text, and the settings file, the last one renamed, may be live without its event.
- Two hand edits to `role.md` can't be told from Studio's own text, and a later wording or name save (or the first edit after a rename) replaces them: changing only the connector names in "What the kernel enforces", and adding or removing exactly the two sections older files end with.
- A symlinked settings file or `role.md` becomes a regular file on a save, as it does with `set`.
- `studio agents set` and `studio agents rename` stay. They are the owner's own commands in a terminal, change one field, and ask no second question.
- A gain is judged from the lists as written: a folder inside one the member already has still asks.
- The app can't open a file, so the form names `role.md`'s path and links to the Memory screen.
