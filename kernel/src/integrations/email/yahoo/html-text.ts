// An email that has no plain version, as text (D320). Gmail makes that version itself; for Yahoo Studio has to. Only a
// reading aid: tags become line breaks or nothing, scripts and styles go, and links are not followed. It runs over text a
// stranger wrote, so every step reads the text once, from left to right.
const ENTITIES: Readonly<Record<string, string>> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", euro: "€", copy: "©", reg: "®", bull: "•", middot: "·" };
const BREAKS = new Set(["br", "p", "div", "tr", "li", "table", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "hr", "section", "article", "header", "footer"]);
const DROPPED = new Set(["script", "style", "head", "title", "template", "noscript"]);

export function textOfHtml(html: string): string {
  // Letters of tags only: a letter such as `İ` gets longer in lower case, and every position after it would be off.
  const lower = html.replace(/[A-Z]+/g, (s) => s.toLowerCase());
  let out = "";
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open === -1) {
      out += html.slice(at);
      break;
    }
    out += html.slice(at, open);
    if (lower.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      if (end === -1) break;
      at = end + 3;
      continue;
    }
    const name = /^\/?([a-z][a-z0-9]{0,15})/.exec(lower.slice(open + 1, open + 20));
    if (name === null) {
      if (!/^[!?/]/.test(lower.slice(open + 1, open + 2))) {
        out += "<";
        at = open + 1;
        continue;
      }
    }
    const close = html.indexOf(">", open);
    if (close === -1) break;
    at = close + 1;
    const tag = name?.[1] ?? "";
    if (BREAKS.has(tag)) out += "\n";
    else if (tag === "td" || tag === "th") out += " ";
    else if (DROPPED.has(tag) && lower[open + 1] !== "/") {
      const end = lower.indexOf(`</${tag}`, at);
      if (end === -1) break;
      at = end;
    }
  }
  const words = out.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/gi, (whole, decimal?: string, hex?: string, named?: string) => {
    if (named !== undefined) return ENTITIES[named.toLowerCase()] ?? whole;
    const code = decimal === undefined ? Number.parseInt(hex ?? "", 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
  const lines = words.split("\n").map((l) => l.replace(/[ \t\r\u00a0]+/g, " ").trim());
  return lines.filter((l, i) => l !== "" || (i > 0 && lines[i - 1] !== "")).join("\n").trim();
}
