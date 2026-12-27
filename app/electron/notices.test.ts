// @vitest-environment jsdom
// A Windows notification: its press is a link Studio already opens, the words of others stay words, and nothing Windows
// would refuse the whole of is sent.
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import type { Notification } from "electron";
import { describe, expect, it, vi } from "vitest";
import { parseDeepLink } from "../src/screens/menubar/state";
import { APP_USER_MODEL_ID, noticeXml, postNotice } from "./notices";

const read = (xml: string): Document => new DOMParser().parseFromString(xml, "application/xml");
const texts = (xml: string): (string | null)[] => [...read(xml).querySelectorAll("text")].map((t) => t.textContent);

describe("a notification on Windows", () => {
  it("carries the packaged app's id, so Windows shows the app's own name", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { build: { appId: string } };
    expect(APP_USER_MODEL_ID).toBe(pkg.build.appId);
  });

  it("opens the card it is about", () => {
    const toast = read(noticeXml({ id: 7, title: "Approval 7", body: "Send the note?" })).documentElement;
    expect(toast.getAttribute("activationType")).toBe("protocol");
    expect(parseDeepLink(toast.getAttribute("launch") ?? "")).toEqual(parseDeepLink("loomwright-studio://notifications/7"));
    expect(toast.getAttribute("launch")).toBe("loomwright-studio://notifications/7");
    for (const id of [0, -1, 1.5, Number.NaN]) expect(() => noticeXml({ id, title: "a", body: "" })).toThrow(TypeError);
  });

  it("keeps anybody's words as words", () => {
    const title = `<b>"A" & 'B'</b>`;
    const body = `</text></binding></visual><actions><action content="Yes" arguments="https://example.com"/></actions>`;
    const xml = noticeXml({ id: 1, title, body });
    expect(texts(xml)).toEqual([title, body]);
    expect(read(xml).querySelector("actions")).toBeNull();
  });

  it("drops what XML can't hold, and shortens a long text without cutting a character", () => {
    expect(texts(noticeXml({ id: 1, title: "a\u0000\u0007b\ud800c", body: "line\nnext 🎉" }))).toEqual(["abc", "line\nnext 🎉"]);
    const long = texts(noticeXml({ id: 1, title: "t", body: "🎉".repeat(4000) }))[1] ?? "";
    expect(long).toBe(`${"🎉".repeat(299)}…`);
  });

  it("says whether Windows took it", async () => {
    const posting = (event: "show" | "failed" | "throw") =>
      class extends EventEmitter {
        show(): void {
          if (event === "throw") throw new Error("no");
          this.emit(event);
        }
      } as unknown as new () => Notification;
    const notice = { id: 1, title: "t", body: "" };
    expect(await postNotice(notice, posting("show"))).toBe(true);
    expect(await postNotice(notice, posting("failed"))).toBe(false);
    expect(await postNotice(notice, posting("throw"))).toBe(false);
    vi.useFakeTimers();
    const silent = postNotice(notice, class extends EventEmitter { show(): void {} } as unknown as new () => Notification);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await silent).toBe(false);
    vi.useRealTimers();
  });
});
