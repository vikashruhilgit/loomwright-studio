#!/usr/bin/env python3
"""Move the decisions table in docs/DECISIONS.md into one file per decision, and prove it.

  convert.py run              write docs/decisions/D<n>.md, the short docs/DECISIONS.md, and
                              point each [D<n>](...DECISIONS.md) link at that decision's file
  convert.py verify <ref>     rebuild the table from the files and compare it with <ref>'s table
  convert.py rescue <ref>     for a branch that still changes the old table: move each row it added
                              or edited into that decision's file (<ref> is the branch's own commit;
                              HEAD while its merge of main is not committed yet)

No word changes. Two marks do, because the text moves out of a table and down one folder:
a pipe's table escape (`\\|` becomes `|`) and a relative link's path (`](x)` becomes `](../x)`).
`verify` undoes exactly the second, compares every character, and treats `\\|` and `|` as the same.
"""
import os
import re
import subprocess
import sys

ROOT = subprocess.check_output(["git", "rev-parse", "--show-toplevel"], text=True).strip()
TABLE = "docs/DECISIONS.md"
FOLDER = "docs/decisions"
ROW = re.compile(r"\| (D\d+) \|")
NOTE = "_Later decisions may amend this one: `bash scripts/decisions.sh {0}` shows them._"
HEADS = ["Why", "Rejected"]
# A bare pipe between two code spans, in a sentence, not a column.
ONE_CELL = {"D99"}

STUB = """# Decisions

These are the owner's settled decisions, starting with the founding design session (2026-09-26 → 28). Each one records what was decided, why, and what was rejected. **Each decision is its own file in [`decisions/`](decisions/)**, for example [D31](decisions/D31.md).

Don't reopen a decision without new evidence. If you have it, add a new decision that supersedes the old one; don't edit the old one.

## Read them

- Every decision, one line each: `bash scripts/decisions.sh`. It marks only the amendments written in the line form shown under "Add one".
- One decision, then every later one that amends it, then every later one that mentions it: `bash scripts/decisions.sh D135`. Before 2026-12-24 an amendment was written only in the text, so read the ones that mention it too.
- By word: search `docs/decisions/`.

Read the list first, then the ones your work touches.

## Add one

1. `bash scripts/decisions.sh new "The decision in one sentence."` claims the next free number and writes the file. Never pick a number yourself.
2. Fill in the text, **Why** and **Rejected**.
3. If it changes an older decision, leave the older file alone. Put one line for each in the new file, and the script above shows it with the older decision:
   - `- Amends D135: the tab is first, and holds the Backlog tab's rows.`
   - `- Supersedes D36: the App may write.`

There is no list to update here. A list that every pull request edits puts all the open ones in conflict each time one merges.
"""


def git_show(ref, path):
    return subprocess.check_output(["git", "-C", ROOT, "show", f"{ref}:{path}"], text=True)


def read(path):
    with open(os.path.join(ROOT, path), encoding="utf-8", newline="") as f:
        return f.read()


def write(path, text):
    with open(os.path.join(ROOT, path), "w", encoding="utf-8", newline="") as f:
        f.write(text)


def cells(row, number):
    """The cells after the number. A pipe in a code span or escaped is text."""
    body = row[row.index("|", 1) + 1 :]
    if number in ONE_CELL:
        return [body.rstrip()[:-1].strip()]
    out, cur, code, i = [], "", False, 0
    while i < len(body):
        c = body[i]
        if body.startswith("\\|", i):
            cur += "\\|"
            i += 2
            continue
        if c == "`":
            code = not code
        if c == "|" and not code:
            out.append(cur)
            cur = ""
        else:
            cur += c
        i += 1
    if cur.strip() or not 1 <= len(out) <= 3:
        sys.exit(f"{number}: cannot tell its columns apart ({len(out)} found); look at it by hand")
    return [c.strip() for c in out]


def rows(table):
    found = {}
    for line in table.split("\n"):
        m = ROW.match(line)
        if m:
            if m[1] in found:
                sys.exit(f"{m[1]} is in the table twice")
            found[m[1]] = line
    return found


LINK = re.compile(r"\]\((?!https?:|mailto:|#)([^)]+)\)")


def file_text(number, row):
    parts = cells(row, number)
    out = f"# {number}\n\n{NOTE.format(number)}\n\n{parts[0]}\n"
    for head, text in zip(HEADS, parts[1:]):
        out += f"\n## {head}\n\n{text}\n"
    return LINK.sub(r"](../\1)", out.replace("\\|", "|"))


def rebuilt_row(number, text):
    """The table row a file came from, with `|` never escaped."""
    top = f"# {number}\n\n{NOTE.format(number)}\n\n"
    if not (text.startswith(top) and text.endswith("\n")):
        sys.exit(f"{number}: its file does not start or end as the conversion writes it")
    body = text[len(top) : -1]
    for head in HEADS:
        body = body.replace(f"\n\n## {head}\n\n", " | ", 1)
    return f"| {number} | {body.replace('](../', '](')} |"


def verify(ref):
    old = rows(git_show(ref, TABLE))
    names = {n[:-3] for n in os.listdir(os.path.join(ROOT, FOLDER))}
    bad = [f"{n}: in the table, no file" for n in old if n not in names]
    bad += [f"{n}: a file, not in the table" for n in names if n not in old]
    size = 0
    for n, row in old.items():
        if n in names:
            size += len(row)
            if rebuilt_row(n, read(f"{FOLDER}/{n}.md")) != row.replace("\\|", "|"):
                bad.append(f"{n}: the text differs")
    if bad or not old:
        sys.exit("\n".join(bad) or "no rows found")
    print(f"verify: OK. {len(old)} decisions, {size} characters, all the same as {ref}")


def run():
    old = rows(read(TABLE))
    if not old:
        sys.exit("docs/DECISIONS.md has no rows: already converted?")
    os.makedirs(os.path.join(ROOT, FOLDER), exist_ok=True)
    for n, row in old.items():
        write(f"{FOLDER}/{n}.md", file_text(n, row))
    write(TABLE, STUB)
    tracked = subprocess.check_output(["git", "-C", ROOT, "ls-files", "-z", "*.md"], text=True)
    links = 0
    for path in filter(None, tracked.split("\0")):
        if path == TABLE or not os.path.isfile(os.path.join(ROOT, path)):
            continue
        text = read(path)
        new, count = re.subn(
            r"\[(D\d+)\]\(((?:\.\./|docs/)*)DECISIONS\.md\)",
            lambda m: f"[{m[1]}]({m[2]}decisions/{m[1]}.md)" if m[1] in old else m[0],
            text,
        )
        if count:
            write(path, new)
            links += count
    print(f"run: {len(old)} files written, {links} links pointed at them")
    print("rows with fewer than three columns:", " ".join(f"{n}({len(cells(r, n))})" for n, r in old.items() if len(cells(r, n)) < 3))


def rescue(ref):
    """Three-way, row by row: the branch's table, the table where it left main, the files here."""
    base_ref = subprocess.check_output(["git", "-C", ROOT, "merge-base", ref, "origin/main"], text=True).strip()
    base = rows(git_show(base_ref, TABLE))
    theirs = rows(git_show(ref, TABLE))
    if not theirs:
        sys.exit(f"{ref} has no table rows: name your branch's own commit from before the merge")
    plain = lambda row: row.replace("\\|", "|")
    done, failed = 0, 0
    for n, row in theirs.items():
        if row == base.get(n):
            continue  # not this branch's change
        path = f"{FOLDER}/{n}.md"
        here = rebuilt_row(n, read(path)) if os.path.exists(os.path.join(ROOT, path)) else None
        if here == plain(row):
            print(f"{path}: already has this branch's text")
        elif here is None or (n in base and here == plain(base[n])):
            write(path, file_text(n, row))
            if rebuilt_row(n, read(path)) != plain(row):
                sys.exit(f"{path}: what was written differs from the row")
            print(f"{path}: {'new decision' if here is None else 'edited row'} moved, word for word")
            done += 1
        else:
            print(f"{path}: NOT moved; it changed on main too, or the number is taken. Settle it by hand")
            failed += 1
    gone = [n for n in base if n not in theirs]
    if gone:
        print("rows this branch deleted, left as they are:", " ".join(gone))
    print(f"rescue: {done} moved, {failed} not moved")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    args = sys.argv[1:]
    if args == ["run"]:
        run()
    elif len(args) == 2 and args[0] in ("verify", "rescue"):
        {"verify": verify, "rescue": rescue}[args[0]](args[1])
    else:
        sys.exit(__doc__)
