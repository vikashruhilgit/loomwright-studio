// D135: a requirement file's rendered preview. The text is untrusted (a session or another person wrote it), so this
// builds React elements only: never `dangerouslySetInnerHTML`, never an `href` or `src` from the text. A markdown link
// shows its words with its target beside them as text; an image shows its alt text. The subset is what Loomwright's
// requirement files use: headings, paragraphs, bullet and numbered lists (task boxes shown as read-only checkboxes),
// quotes, fenced code, rules and pipe tables, with `code`, **bold** and *emphasis* inline. A `<details><summary>…`
// block (Loomwright's reports fold their detail so) is drawn as a collapsible this module builds, its summary as text
// and its body as this same subset; no other tag is read. Anything else is text.
import type { ReactNode } from "react";

/** The most lines rendered; past it the preview says how many it left out (the text is still the file's). */
export const MAX_PREVIEW_LINES = 4000;

type Block =
  | { readonly kind: "heading"; readonly level: number; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | {
      readonly kind: "list";
      readonly ordered: boolean;
      readonly items: readonly {
        readonly text: string;
        readonly task: boolean | null;
        readonly depth: number;
      }[];
    }
  | { readonly kind: "quote"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "rule" }
  | {
      readonly kind: "details";
      readonly summary: string;
      readonly blocks: readonly Block[];
    }
  | {
      readonly kind: "table";
      readonly head: readonly string[];
      readonly rows: readonly (readonly string[])[];
    };

const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function cells(line: string): string[] {
  const t = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return t.split("|").map((c) => c.trim());
}

/** A `<details>` opening line, with its `<summary>` on the same line or the next: the summary's text. */
const DETAILS_OPEN = /^\s*<details>\s*(?:<summary>(.*?)<\/summary>)?\s*$/i;
const SUMMARY_LINE = /^\s*<summary>(.*?)<\/summary>\s*$/i;
const DETAILS_CLOSE = /^\s*<\/details>\s*$/i;

/** The blocks of `text`, line by line. Pure. */
export function parseBlocks(text: string): Block[] {
  return parseLines(
    text.replace(/\r\n?/g, "\n").split("\n").slice(0, MAX_PREVIEW_LINES),
  );
}

function parseLines(lines: readonly string[]): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] as string;
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    const open = DETAILS_OPEN.exec(line);
    if (open !== null) {
      // To the first `</details>` (one level; an inner one closes it), or to the end.
      let summary = open[1];
      let j = i + 1;
      if (
        summary === undefined &&
        j < lines.length &&
        SUMMARY_LINE.test(lines[j] as string)
      )
        summary = SUMMARY_LINE.exec(lines[j++] as string)?.[1];
      const body: string[] = [];
      while (j < lines.length && !DETAILS_CLOSE.test(lines[j] as string))
        body.push(lines[j++] as string);
      out.push({
        kind: "details",
        summary: (summary ?? "").trim() || "Details",
        blocks: parseLines(body),
      });
      i = j + 1;
      continue;
    }
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence !== null) {
      const body: string[] = [];
      i += 1;
      while (
        i < lines.length &&
        !(lines[i] as string).trim().startsWith(fence[1] as string)
      )
        body.push(lines[i++] as string);
      i += 1;
      out.push({ kind: "code", text: body.join("\n") });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading !== null) {
      out.push({
        kind: "heading",
        level: (heading[1] as string).length,
        text: heading[2] as string,
      });
      i += 1;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push({ kind: "rule" });
      i += 1;
      continue;
    }
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      TABLE_RULE.test(lines[i + 1] as string)
    ) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (
        i < lines.length &&
        (lines[i] as string).includes("|") &&
        (lines[i] as string).trim() !== ""
      )
        rows.push(cells(lines[i++] as string));
      out.push({ kind: "table", head, rows });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i] as string))
        body.push((lines[i++] as string).replace(/^\s*>\s?/, ""));
      out.push({ kind: "quote", text: body.join("\n") });
      continue;
    }
    const first = LIST_ITEM.exec(line);
    if (first !== null) {
      const ordered = /\d/.test(first[2] as string);
      const items: { text: string; task: boolean | null; depth: number }[] = [];
      while (i < lines.length) {
        const m = LIST_ITEM.exec(lines[i] as string);
        if (m !== null) {
          const task = TASK.exec(m[3] as string);
          items.push({
            text: task === null ? (m[3] as string) : (task[2] as string),
            task: task === null ? null : task[1] !== " ",
            depth: Math.min(
              3,
              Math.floor((m[1] as string).replace(/\t/g, "  ").length / 2),
            ),
          });
          i += 1;
        } else if (/^\s{2,}\S/.test(lines[i] as string) && items.length > 0) {
          const last = items[items.length - 1] as { text: string };
          last.text = `${last.text} ${(lines[i] as string).trim()}`;
          i += 1;
        } else break;
      }
      out.push({ kind: "list", ordered, items });
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      (lines[i] as string).trim() !== "" &&
      !/^(#{1,6}\s|\s*```|\s*~~~|\s*>|\s*<\/?details>)/i.test(
        lines[i] as string,
      ) &&
      LIST_ITEM.exec(lines[i] as string) === null
    )
      para.push((lines[i++] as string).trim());
    out.push({ kind: "paragraph", text: para.join(" ") });
  }
  return out;
}

// An underscore inside a word (`claim_lost, claim_unreadable`) is part of the word: `_` marks emphasis only where no
// letter, digit or underscore touches its outer side.
const INLINE =
  /(``[^\n]+?``|`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(!?\[[^\]\n]*\]\([^)\n]*\))|(\*[^*\s][^*\n]*\*)|((?<![\p{L}\p{N}_])_[^_\s][^_\n]*_(?![\p{L}\p{N}_]))/gu;

/** `text`'s inline marks as React nodes: code, bold, emphasis; a link or image as its words, its target as text. */
export function renderInline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const match of text.matchAll(INLINE)) {
    const at = match.index;
    if (at > last) out.push(text.slice(last, at));
    const token = match[0];
    const k = `${key}-${n++}`;
    if (match[1] !== undefined)
      out.push(
        <code key={k}>
          {token.startsWith("``")
            ? token.slice(2, -2).replace(/^ (.*) $/s, "$1")
            : token.slice(1, -1)}
        </code>,
      );
    else if (match[2] !== undefined)
      out.push(<strong key={k}>{renderInline(token.slice(2, -2), k)}</strong>);
    else if (match[3] !== undefined) {
      const link = /^(!?)\[([^\]]*)\]\(([^)]*)\)$/.exec(token);
      const words = link?.[2] ?? token;
      const target = link?.[3] ?? "";
      out.push(
        <span key={k} className="lw-md-link">
          {link?.[1] === "!" ? `[image: ${words}]` : words}
          {target === "" || link?.[1] === "!" ? null : (
            <span className="lw-md-target">{` (${target})`}</span>
          )}
        </span>,
      );
    } else out.push(<em key={k}>{token.slice(1, -1)}</em>);
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function headingOf(
  level: number,
  children: ReactNode[],
  key: string,
): ReactNode {
  // The preview sits under the page's own headings, so its levels start at h3.
  const shown = Math.min(6, level + 2);
  if (shown === 3) return <h3 key={key}>{children}</h3>;
  if (shown === 4) return <h4 key={key}>{children}</h4>;
  if (shown === 5) return <h5 key={key}>{children}</h5>;
  return <h6 key={key}>{children}</h6>;
}

/** A rendered requirement file. */
export function Markdown({
  text,
  testId,
}: {
  readonly text: string;
  readonly testId?: string;
}) {
  const total = text.split("\n").length;
  return (
    <div className="lw-md" data-testid={testId}>
      {renderBlocks(parseBlocks(text), "b")}
      {total > MAX_PREVIEW_LINES ? (
        <p className="loomwright-quiet">{`${total - MAX_PREVIEW_LINES} more lines are not shown here.`}</p>
      ) : null}
    </div>
  );
}

function renderBlocks(blocks: readonly Block[], prefix: string): ReactNode[] {
  return blocks.map((b, i) => {
    const key = `${prefix}${i}`;
    switch (b.kind) {
      case "details":
        return (
          <details key={key} className="lw-md-details">
            <summary>{renderInline(b.summary, `${key}s`)}</summary>
            {renderBlocks(b.blocks, `${key}d`)}
          </details>
        );
      case "heading":
        return headingOf(b.level, renderInline(b.text, key), key);
      case "paragraph":
        return <p key={key}>{renderInline(b.text, key)}</p>;
      case "quote":
        return <blockquote key={key}>{renderInline(b.text, key)}</blockquote>;
      case "code":
        return (
          <pre key={key}>
            <code>{b.text}</code>
          </pre>
        );
      case "rule":
        return <hr key={key} />;
      case "table":
        return (
          <div key={key} className="lw-md-table-wrap">
            <table>
              <thead>
                <tr>
                  {b.head.map((h, j) => (
                    <th key={j} scope="col">
                      {renderInline(h, `${key}h${j}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((c, j) => (
                      <td key={j}>{renderInline(c, `${key}r${r}c${j}`)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "list": {
        const items = b.items.map((item, j) => (
          <li
            key={j}
            data-depth={item.depth === 0 ? undefined : item.depth}
            className={item.task === null ? undefined : "lw-md-task"}
          >
            {item.task === null ? null : (
              <input
                type="checkbox"
                checked={item.task}
                readOnly
                disabled
                aria-label={item.task ? "done" : "not done"}
              />
            )}
            <span>{renderInline(item.text, `${key}i${j}`)}</span>
          </li>
        ));
        return b.ordered ? (
          <ol key={key}>{items}</ol>
        ) : (
          <ul key={key}>{items}</ul>
        );
      }
    }
  });
}
