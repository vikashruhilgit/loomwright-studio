// What of Gmail's own words about a failed send may be kept for the owner (D240 as amended).
import { describe, expect, it } from "vitest";
import { FAILURE_WORDS_MAX, failureWords } from "../src/integrations/email/failure-words.js";
import type { EmailDraft } from "../src/integrations/email/gmail.js";

const EMAIL = { from: "owner@example.test", to: ["Ana Lopez <ana@example.test>"], cc: [], bcc: [], subject: "Lunch plans for Friday", body: "Shall we meet at the blue cafe near the station?", html: "<p>Shall we <b>meet</b> at the blue cafe</p>" } as unknown as EmailDraft;
const words = (said: string | undefined, email = EMAIL) => failureWords(said, email, "r-55501");

describe("Gmail's words about a failed send", () => {
  it.each([
    ["the reason itself stays", "Request had insufficient authentication scopes.", "Request had insufficient authentication scopes."],
    ["a permission's name stays", "Needs https://www.googleapis.com/auth/gmail.compose (403).", "Needs https://www.googleapis.com/auth/gmail.compose (403)."],
    ["JSON is read for its message", '{"error":{"code":403,"message":"Permission denied"}}', "Permission denied"],
    ["an address", "No access for ana@example.test or bo%40example.test", "No access for [address] or [address]"],
    ["the draft's id", "Draft r-55501 failed", "Draft [hidden] failed"],
    ["an id, a key, a project number", "Failed 19b2c3d4e5f6a7b8 in project 123456789012 with ya29.a0AfH6SMBxxxxxxxxxxxxxxxxxxxx1", "Failed [hidden] in project [hidden] with ya29.[hidden]"],
    ["what follows a link's path", "See https://console.cloud.test/apis?project=my-own-project now", "See https://console.cloud.test/apis now"],
    ["the email's own text", "Blocked: Shall we meet at the blue cafe near. Try later", "Blocked: [email text]. Try later"],
    ["a quoted subject", 'The message "Lunch plans" was refused', "The message [email text] was refused"],
    ["a person's name", "Recipient Ana Lopez was refused", "Recipient [email text] was refused"],
    ["the start of an address", "Recipient ana was refused", "Recipient [email text] was refused"],
    ["an address in quotes, or encoded twice", 'No access for "ana lopez"@example.test or ana%2540example.test', "No access for [address] or [address]"],
    ["the email's text with other things between its words", "Blocked Shall/we/meet/at or Shall%20we%20meet or Shallwemeetatthebluecafe now", "Blocked [email text] or [email text] or [email text] now"],
    ["a quote after an apostrophe", 'Can\'t parse "the station" here', "Can't parse [email text] here"],
    ["the email's text as HTML", "Invalid HTML: <p>Shall <b>we</b> <i>meet</i></p> and at&nbsp;the&#32;blue&#x20;cafe", "Invalid HTML: [email text] and [email text]"],
    ["an address with an apostrophe, and a long run of letters", "No mary.o'brien@corp.test, token abcdefghijklmnopqrstuvw", "No [address], token [hidden]"],
    ["short ids and keys", "Bad a1b2c3d4e5 and 123456 and GOCSPX-abcdEFghIJ-klmnOPqrSTuvw in 2026", "Bad [hidden] and [hidden] and [hidden] in 2026"],
    ["Google's names for errors stay", "PERMISSION_DENIED: insufficientPermissions, HTTP 403", "PERMISSION_DENIED: insufficientPermissions, HTTP 403"],
    ["lines and hidden characters", "One\r\ntwo\u202e \u200bthree\u0007 \u{e0041}four", "One two three four"],
  ])("%s", (_n, said, kept) => expect(words(said)).toBe(kept));

  it("an email in a script without spaces, and people's names and domains", () => {
    const email = { ...EMAIL, to: ["ana.lopez@acme-corp.test"], body: "明日の会議は中止です。詳細は後で連絡します。" } as EmailDraft;
    expect(words("Blocked text 明日の会議は中止", email)).toBe("Blocked text [email text]");
    expect(words("550 The account ana.lopez does not exist at acme-corp.test", email)).toBe("550 The account [email text] does not exist [email text]");
  });

  it("a large, odd email is compared quickly", () => {
    const start = performance.now();
    words("no way ".repeat(5_000), { ...EMAIL, html: "<".repeat(190_000), body: "word ".repeat(38_000), to: ["x".repeat(60_000)] } as EmailDraft);
    words("abcdefg hijk ".repeat(400), { ...EMAIL, body: Array.from({ length: 30_000 }, (_, i) => `w${i}`).join(" ") } as EmailDraft);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("nothing is kept when nothing is left, and a long text is cut", () => {
    for (const said of [undefined, "", " \n", "ana@example.test", "\u202e\u200b", "Lunch plans for Friday"]) expect(words(said)).toBeUndefined();
    const long = words("no way ".repeat(5_000)) as string;
    expect([...long].length).toBeLessThanOrEqual(FAILURE_WORDS_MAX + 1);
    expect(long.endsWith("…")).toBe(true);
  });
});
