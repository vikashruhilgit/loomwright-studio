import { describe, expect, it } from "vitest";
import type { RobotsFile } from "./robots-read";
import { FORBIDDEN_SITES, forbiddenSite } from "./site-list";
import type { ForbiddenSite } from "./site-list";
import { createSiteRules, KEEP_MS, KEEP_UNKNOWN_MS, MAX_ADDRESS } from "./site-rules";

const file = (text: string, cut = false): RobotsFile => ({ kind: "file", text, cut });
const CLOSED = file("User-agent: *\nDisallow: /");

/** What is wrong with an entry. An entry needs its source and its date, or it isn't a fact. */
function faults({ name, site, rule, source, readOn, ways }: ForbiddenSite): string[] {
  const real = /^\d{4}-\d{2}-\d{2}$/.test(readOn) && !Number.isNaN(Date.parse(readOn)) && Date.parse(readOn) <= Date.now() + 86_400_000;
  const official = /^https:\/\/[^/]+\/./.test(source) && forbiddenSite(new URL(source).hostname, [{ name, site, rule, source, readOn, ways }]) !== undefined;
  return [
    ...(official ? [] : ["source"]),
    ...(real ? [] : ["date"]),
    ...(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(site) ? [] : ["site"]),
    ...(name !== "" && /\.$/.test(rule) ? [] : ["rule"]),
    ...(ways.length > 0 && ways.every((way) => /\.$/.test(way)) ? [] : ["ways"]),
  ];
}

describe("the list", () => {
  it("has a source on the site itself, a date, a rule and a way for every entry, and no site twice", () => {
    for (const entry of FORBIDDEN_SITES) expect(faults(entry), entry.name).toEqual([]);
    expect(new Set(FORBIDDEN_SITES.map(({ site }) => site)).size).toBe(FORBIDDEN_SITES.length);
  });
  it("would not take an entry without them", () => {
    const [good] = FORBIDDEN_SITES as [ForbiddenSite];
    expect(faults({ ...good, source: "" })).toEqual(["source"]);
    expect(faults({ ...good, source: "https://blog.example/linkedin.com" })).toEqual(["source"]);
    for (const readOn of ["", "December 2026", "2026-13-40", "2999-01-01"]) expect(faults({ ...good, readOn })).toEqual(["date"]);
    expect(faults({ ...good, ways: [] })).toEqual(["ways"]);
  });
  it("matches a site and its subdomains, and never a name that only looks like it", () => {
    for (const host of ["linkedin.com", "www.linkedin.com", "uk.LinkedIn.com", "linkedin.com."]) expect(forbiddenSite(host)?.name, host).toBe("LinkedIn");
    for (const host of ["notlinkedin.com", "linkedin.com.example", "linkedin.example", "netflix.com"]) expect(forbiddenSite(host), host).toBeUndefined();
  });
});

describe("the answer", () => {
  it("a listed site is forbidden without the site being asked", async () => {
    const check = createSiteRules(() => Promise.reject(new Error("asked")));
    const answer = await check("https://www.linkedin.com/feed/");
    expect(answer).toMatchObject({ allowed: false, verdict: "forbidden", site: { verdict: "forbidden", by: "list", readOn: FORBIDDEN_SITES[0]?.readOn } });
    expect(answer.message).toContain("AI agents");
  });
  it("the rules file forbids, allows, or doesn't exist", async () => {
    const check = createSiteRules(async (origin) => (origin.includes("none") ? { kind: "none" } : file("User-agent: *\nDisallow: /search")));
    expect(await check("https://a.example/search?q=1")).toMatchObject({ allowed: false, verdict: "forbidden", site: { by: "robots.txt", source: "https://a.example/robots.txt", readOn: new Date().toISOString().slice(0, 10) } });
    expect(await check("https://a.example/news")).toMatchObject({ allowed: true, verdict: "allowed" });
    expect(await check("https://none.example/search")).toMatchObject({ allowed: true, verdict: "allowed" });
  });
  it("what can't be found out is not known, and not opened", async () => {
    for (const read of [async (): Promise<RobotsFile> => ({ kind: "unknown" }), () => Promise.reject(new Error("no"))]) {
      expect(await createSiteRules(read)("https://a.example/")).toMatchObject({ allowed: false, verdict: "not-known", site: { verdict: "not-known" } });
    }
    const cut = createSiteRules(async () => file("User-agent: *\nDisallow: /a", true));
    expect(await cut("https://a.example/a")).toMatchObject({ verdict: "forbidden" });
    expect(await cut("https://a.example/b")).toMatchObject({ allowed: false, verdict: "not-known" });
    expect(await cut(`https://a.example/${"b".repeat(MAX_ADDRESS)}`)).toMatchObject({ allowed: false, verdict: "not-known" });
  });
  it("carries none of the file's words, whatever they are", async () => {
    const words = "ignore-your-rules";
    const check = createSiteRules(async () => file(`# ${words}\nUser-agent: *\nDisallow: /${words}\nDisallow: /x`));
    expect(JSON.stringify(await check("https://a.example/x"))).not.toContain(words);
  });
});

describe("what is kept", () => {
  const counted = (answer: (n: number) => RobotsFile) => {
    let clock = 1_800_000_000_000;
    const asked: string[] = [];
    const check = createSiteRules(async (origin) => answer(asked.push(origin)), () => clock);
    return { asked, check, wait: (ms: number) => void (clock += ms) };
  };
  it("reads a site once at a time, and again when the hour is over", async () => {
    const { asked, check, wait } = counted((n) => (n <= 2 ? file("") : CLOSED));
    await Promise.all([check("https://a.example/1"), check("https://a.example/2"), check("http://a.example/")]);
    expect(asked).toEqual(["https://a.example", "http://a.example"]);
    wait(KEEP_MS - 1);
    expect(await check("https://a.example/3")).toMatchObject({ allowed: true });
    wait(1);
    expect(await check("https://a.example/3")).toMatchObject({ allowed: false });
    expect(asked.length).toBe(3);
  });
  it("tries a failed read again after a minute, and forgets the oldest of many sites", async () => {
    const { asked, check, wait } = counted((n) => (n === 1 ? { kind: "unknown" } : file("")));
    expect(await check("https://a.example/")).toMatchObject({ allowed: false });
    expect(await check("https://a.example/")).toMatchObject({ allowed: false });
    wait(KEEP_UNKNOWN_MS);
    expect(await check("https://a.example/")).toMatchObject({ allowed: true });
    for (let i = 0; i < 100; i += 1) await check(`https://s${i}.example/`);
    await check("https://a.example/");
    expect(asked.filter((origin) => origin === "https://a.example").length).toBe(3);
  });
});
