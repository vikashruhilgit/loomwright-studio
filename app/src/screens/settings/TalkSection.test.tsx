// Settings, Talk (D221): what the page says, that a choice reaches the main process, and that leaving ends the sample.
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioBridge, VoicePatch, VoicePlayed, VoiceSettings } from "../../api/contract";
import { TalkNotYet, TalkSection, voiceGroups } from "./TalkSection";

afterEach(cleanup);

const AMAN = "Aman (English (India))";
const START: VoiceSettings = { voices: [{ name: "Daniel", region: "GB" }, { name: AMAN, region: "IN" }, { name: "Rishi", region: "IN" }], voice: "Rishi", wordsPerMinute: 200, gone: null };

function bridge(start: VoiceSettings = START) {
  let state = start;
  let end = (_: VoicePlayed): void => undefined;
  const voice = {
    get: vi.fn(async () => state),
    set: vi.fn(async (patch: VoicePatch) => (state = { ...state, ...patch })),
    play: vi.fn(() => new Promise<VoicePlayed>((resolve) => (end = resolve))),
    stop: vi.fn(async () => end("stopped")),
    more: vi.fn(async () => true),
  };
  return { voice, api: { voice } as unknown as StudioBridge, end: (how: VoicePlayed) => end(how) };
}
const show = async (api: StudioBridge) => {
  const view = render(<TalkSection api={api} active />);
  await screen.findByRole("combobox", { name: "Voice" });
  return view;
};
const picker = () => screen.getByRole("combobox", { name: "Voice" }) as HTMLSelectElement;
const slider = () => screen.getByRole("slider", { name: "Speed" }) as HTMLInputElement;

describe("Settings, Talk", () => {
  it("says where a talk starts and that Wright answers in writing, and shows only what works", async () => {
    await show(bridge().api);
    expect(screen.getByText(/Press Start talk at the top of any screen/)).toBeTruthy();
    expect(picker().value).toBe("Rishi");
    expect(slider().value).toBe("200");
    expect(screen.getByText("200 words a minute, the normal speed")).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Play sample", "Get more voices"]);
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("groups the voices by country and sends macOS's full name", async () => {
    expect(voiceGroups(START.voices).map(([region, list]) => [region, list.length])).toEqual([["UK", 1], ["India", 2]]);
    const { api, voice } = bridge();
    await show(api);
    expect(screen.getByRole("option", { name: "Aman" })).toBeTruthy();
    fireEvent.change(picker(), { target: { value: AMAN } });
    expect(voice.set).toHaveBeenCalledWith({ voice: AMAN });
    await waitFor(() => expect(picker().value).toBe(AMAN));
  });

  it("moves with the slider at once, and says that it can't tell when a change gets no answer", async () => {
    const { api, voice } = bridge();
    await show(api);
    fireEvent.change(slider(), { target: { value: "225" } });
    expect(screen.getByText("225 words a minute")).toBeTruthy();
    await waitFor(() => expect(voice.set).toHaveBeenCalledWith({ wordsPerMinute: 225 }));
    voice.set.mockRejectedValueOnce(new Error("ipc"));
    fireEvent.change(slider(), { target: { value: "300" } });
    expect((await screen.findByRole("alert")).textContent).toBe("Studio can't tell if that change was saved. Open this page again to see.");
    expect(slider().value).toBe("225");
    fireEvent.click(screen.getByTestId("failure-info"));
    expect(screen.getByTestId("failure-details").textContent).toMatch(/Studio can't tell if it was done.*no_answer/);
  });

  it("shows the voice that is kept, not the one that couldn't be saved, with the actual error", async () => {
    const { api, voice } = bridge();
    await show(api);
    voice.set.mockResolvedValueOnce({ ...START, unsaved: "ENOSPC" });
    fireEvent.change(picker(), { target: { value: AMAN } });
    expect((await screen.findByRole("alert")).textContent).toBe("That change wasn't saved. Try again.");
    expect(picker().value).toBe("Rishi");
    fireEvent.click(screen.getByTestId("failure-info"));
    expect(screen.getByTestId("failure-details").textContent).toMatch(/Nothing was done.*not_saved.*ENOSPC/);
    fireEvent.change(picker(), { target: { value: AMAN } });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(picker().value).toBe(AMAN);
  });

  it("says that the list couldn't be read, not that there is no English voice", async () => {
    render(<TalkSection api={bridge({ voices: [], voice: null, wordsPerMinute: 200, gone: null, unread: "ENOENT" }).api} active />);
    const said = (await screen.findByRole("alert")).textContent;
    expect(said).toMatch(/couldn't read the list of voices/);
    expect(said).not.toMatch(/English voice/);
    cleanup();
    const lost = bridge();
    lost.voice.get.mockRejectedValueOnce(new Error("ipc"));
    render(<TalkSection api={lost.api} active />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't read the list of voices/);
  });

  it("plays, stops, and says when a sample didn't play", async () => {
    const { api, voice, end } = bridge();
    await show(api);
    fireEvent.click(screen.getByRole("button", { name: "Play sample" }));
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect(voice.stop).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByRole("button", { name: "Play sample" }));
    end("failed");
    expect((await screen.findByRole("alert")).textContent).toMatch(/didn't play/);
    expect(screen.getByRole("button", { name: "Play sample" })).toBeTruthy();
  });

  it("asks for nothing until it is opened, and leaving it ends the sample", async () => {
    const { api, voice } = bridge();
    const view = render(<TalkSection api={api} active={false} />);
    expect(voice.get).not.toHaveBeenCalled();
    view.rerender(<TalkSection api={api} active />);
    await screen.findByRole("combobox", { name: "Voice" });
    view.rerender(<TalkSection api={api} active={false} />);
    expect(voice.stop).toHaveBeenCalledTimes(1);
  });

  it("says in one line that a computer can't talk yet, with no control", () => {
    render(<TalkNotYet />);
    expect(screen.getByRole("listitem").textContent).toMatch(/^Not available yet/);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("names a chosen voice that has gone, and says so when there is none at all", async () => {
    await show(bridge({ ...START, gone: AMAN }).api);
    expect(screen.getByText("Aman is no longer on this Mac, so Wright uses Rishi.")).toBeTruthy();
    cleanup();
    render(<TalkSection api={bridge({ voices: [], voice: null, wordsPerMinute: 200, gone: null }).api} active />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't find an English voice/);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Get more voices"]);
  });

  it("opens System Settings for more voices, says when it can't, and shows a new voice on coming back", async () => {
    const { api, voice } = bridge();
    await show(api);
    fireEvent.focus(window);
    expect(voice.get).toHaveBeenCalledTimes(1);
    voice.more.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "Get more voices" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't open System Settings.*Accessibility, Read & Speak/);
    fireEvent.click(screen.getByRole("button", { name: "Get more voices" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    voice.get.mockResolvedValueOnce({ ...START, voices: [...START.voices, { name: "Isha (Enhanced)", region: "IN" }] });
    fireEvent.focus(window);
    expect(await screen.findByRole("option", { name: "Isha (Enhanced)" })).toBeTruthy();
  });
});
