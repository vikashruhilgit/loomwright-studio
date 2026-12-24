# One file per decision: why, and the proof

On 2026-12-24, merging PR #597 put every other open PR in conflict. For #599, #600 and #601, `docs/DECISIONS.md` was the only conflicting file. It was one table; every new decision was a row added at the same place, so any two new rows clashed. 123 of the 176 merges to `main` in the 14 days before had touched it.

## Why not `merge=union`

`.gitattributes` with `merge=union` keeps both rows when git merges on a developer's machine. GitHub ignores it. Tested on 2026-12-24 in `vikashruhilgit/studio-sandbox`, with throwaway branches (since deleted) merged by GitHub's own `POST /repos/{owner}/{repo}/merges`:

| Two branches that each add | Local git | GitHub |
|---|---|---|
| a row at the end of the same table | conflict | 409 Merge conflict |
| the same, with `merge=union` on `main` | clean | 409 Merge conflict |
| their own file | clean | 201 Created |
| the same file name (the same decision number) | conflict | 409 Merge conflict |

This asked the merge endpoint, not a pull request's `mergeable` field.

## How a number is claimed

`scripts/decisions.sh new` creates `refs/decisions/D<n>` on GitHub, on condition that it does not exist yet. GitHub refuses the second of two claims (tested in the same sandbox), so two sessions can't get the same number. If someone picks a number by hand anyway, both branches add the same file and GitHub refuses the second merge: the last row of the table above.

## The proof that no text changed

[`convert.py`](convert.py) moved the table and stays here so that the move can be checked again. It rebuilds each table row from its new file and compares every character with the old table:

```
python3 docs/evidence/decisions-split/convert.py verify 97c8f5e0
```

That is `main` just before the conversion. The check works until the next decision is added; a decision added later is reported as "a file, not in the table". Two marks were changed because the text left a table and moved down one folder: `\|` became `|`, and a relative link gained `../`.

## A branch that still changed the old table

Merge `main`, take `main`'s `docs/DECISIONS.md`, and let the script move the rows the branch added or edited:

```
git fetch origin && git merge origin/main
git checkout --theirs docs/DECISIONS.md && git add docs/DECISIONS.md
python3 docs/evidence/decisions-split/convert.py rescue HEAD
```

Run `rescue HEAD` before committing the merge: `HEAD` is then still the branch's own commit. It stops at a row that changed on `main` too. Tried on 2026-12-24 on local merges of all six PRs then open (#599 to #604): each row came through word for word, the edits #599 made to D169 and #603 made to D170 and D193 included.
