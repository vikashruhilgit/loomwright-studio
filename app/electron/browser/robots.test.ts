import { describe, expect, it } from "vitest";
import { MAX_STEPS, parseRobots, robotsAllow, ROBOTS_NAME } from "./robots";

const may = (text: string, path: string): boolean | undefined => robotsAllow(parseRobots(text), new URL(path, "https://site.example"));
const all = (rules: string) => `User-agent: *\n${rules}`;

describe("which group applies", () => {
  it("the one that names Studio, in any case, all of them together, and only then *", () => {
    const text = `User-agent: *\nDisallow: /\n\nUser-agent: ${ROBOTS_NAME.toUpperCase()}/1.0\nDisallow: /a\n\nUser-agent: other\nUser-agent: ${ROBOTS_NAME}\nDisallow: /b`;
    expect([may(text, "/"), may(text, "/a"), may(text, "/b")]).toEqual([true, false, false]);
  });
  it("others' rules, rules before any group, and a file with no rules say nothing about Studio", () => {
    for (const text of ["User-agent: OtherBot\nDisallow: /", "Disallow: /", "", "User-agent: *\nDisallow:", `User-agent: ${ROBOTS_NAME}x\nDisallow: /`, "<!doctype html><title>Home</title>"]) expect(may(text, "/x"), text).toBe(true);
  });
  it("a site that turns away Claude reading for a person turns away Studio, unless it names Studio", () => {
    const claude = "User-agent: *\nAllow: /\n\nUser-agent: Claude-User\nDisallow: /";
    expect(may(claude, "/")).toBe(false);
    expect(may(`${claude}\n\nUser-agent: ${ROBOTS_NAME}\nAllow: /`, "/")).toBe(true);
    // It only adds: being let in as Claude does not lift a refusal to everybody.
    expect(may("User-agent: *\nDisallow: /\n\nUser-agent: Claude-User\nAllow: /", "/")).toBe(false);
    // Turning away a training crawler says nothing about a person's request.
    expect(may("User-agent: ClaudeBot\nDisallow: /", "/")).toBe(true);
  });
  it("other lines, comments, odd line ends and a byte order mark don't break a group", () => {
    expect(may("\uFEFFuser-agent : * # all\rSitemap: https://site.example/s.xml\r\nCrawl-delay: 5\n\nnonsense\n  DISALLOW :/x # no", "/x/1")).toBe(false);
  });
});

describe("which rule applies", () => {
  it.each([
    ["Allow: /p\nDisallow: /", "/page", true],
    ["Allow: /folder\nDisallow: /folder", "/folder/page", true],
    ["Allow: /page\nDisallow: /*.htm", "/page.htm", false],
    ["Allow: /example/page/\nDisallow: /example/page/disallowed.gif", "/example/page/disallowed.gif", false],
    ["Disallow: *.gif$", "/a/b.gif", false],
    ["Disallow: /*.gif$", "/a/b.gif?x", true],
    ["Disallow: /fish$", "/fish", false],
    ["Disallow: /fish$", "/fishes", true],
    ["Disallow: /a*b*c$", "/a-b-b-c", false],
    ["Disallow: /ab*ba$", "/aba", true],
    ["Disallow: /Fish", "/fish", true],
    ["Disallow: /*?sort=", "/list?x=1", true],
    ["Disallow: /*?sort=", "/list?sort=1", false],
    ["Disallow: private", "/private/1", false],
    ["Disallow: /", "/robots.txt", true],
  ])("%j on %s: %s", (rules, path, expected) => expect(may(all(rules), path)).toBe(expected));

  it.each([
    ["/foo/bar?baz=https://foo.bar", "/foo/bar?baz=https%3A%2F%2Ffoo.bar"],
    ["/foo/bar?baz=https%3A%2F%2Ffoo.bar", "/foo/bar?baz=https://foo.bar"],
    ["/foo/bar/ツ", "/foo/bar/%e3%83%84"],
    ["/foo/bar/%62%61%7A", "/foo/bar/baz"],
    ["/path/file-with-a-%2A.html", "/path/file-with-a-*.html"],
    ["/path/foo-%24", "/path/foo-$"],
    ["/K\u017F", "/K\u017F"],
  ])("a rule for %s covers %s, however it is spelled", (rule, path) => expect(may(all(`Disallow: ${rule}`), path)).toBe(false));
});

/** Counted in steps, not seconds, so a slow machine can't change the outcome. */
describe("a rules file made to be heavy", () => {
  const SIZE = 512 * 1024;
  const fill = (line: string) => line.repeat(Math.floor(SIZE / line.length));
  const address = new URL(`https://site.example/${"a".repeat(3_900)}`);

  it.each([8, 40, 1_900])("gets no answer once the steps run out, and never a yes (parts of %i)", (length) => {
    const steps = { left: MAX_STEPS };
    expect(robotsAllow(parseRobots(all(fill(`Disallow: /*${"a".repeat(length)}b\n`))), address, steps)).toBeUndefined();
    // It stops where it is: at most one more comparison.
    expect(steps.left).toBeGreaterThan(-address.href.length);
  });
  it("takes no more room than its own rules, however often it repeats a name", () => {
    const [group, ...others] = parseRobots(`${"User-agent: *\n".repeat(1_000)}User-agent: other\n${"Disallow: /b\n".repeat(1_000)}`);
    expect([group?.length, others.length]).toEqual([1_000, 0]);
  });
  it("a long, ordinary file is far inside the limit", () => {
    const rules = Array.from({ length: 5_000 }, (_, i) => `Disallow: /folder-${i}/\nDisallow: /*?sort=${i}&\n`).join("");
    const steps = { left: MAX_STEPS };
    expect(robotsAllow(parseRobots(all(rules)), new URL("https://site.example/news/2026/12/a-long-headline-about-nothing-much?from=front&section=world"), steps)).toBe(true);
    expect(MAX_STEPS - steps.left).toBeLessThan(MAX_STEPS / 4);
  });
});
