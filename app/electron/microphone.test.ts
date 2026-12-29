// The microphone permission: what each of macOS's words becomes, when the question may be asked, and that only two fixed
// pages can be opened. macOS is a stand-in throughout: nothing here asks, opens or records.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MICROPHONE_CALLS_FILENAME, MICROPHONE_FAKE_FILENAME, SETTINGS_PAGES, createMicrophone, fakeMicrophone, hasMicrophone, macMicrophone } from "./microphone";
import type { MicrophoneOs } from "./microphone";

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

function setup(status: string, answer = "granted", found: boolean | Error = true) {
  const mac = { status, answer, found };
  const os = {
    status: vi.fn(() => mac.status),
    ask: vi.fn(async () => void (mac.status = mac.answer)),
    hasMicrophone: vi.fn(async () => {
      if (mac.found instanceof Error) throw mac.found;
      return mac.found;
    }),
    open: vi.fn(async () => undefined),
  } satisfies MicrophoneOs;
  return { mac, os, microphone: createMicrophone(os) };
}

describe("what macOS says", () => {
  it.each([
    ["not-determined", "ask"],
    ["granted", "allowed"],
    ["denied", "refused"],
    ["restricted", "blocked"],
    ["unknown", "unknown"],
    ["something new", "unknown"],
  ])("%s is %s, and reading never asks", async (status, state) => {
    const { microphone, os } = setup(status);
    expect(await microphone.get()).toBe(state);
    expect(os.ask).not.toHaveBeenCalled();
    expect(os.open).not.toHaveBeenCalled();
  });

  it("says there is no microphone, but only when it knows, and a refusal comes first", async () => {
    expect(await setup("not-determined", "granted", false).microphone.get()).toBe("none");
    expect(await setup("granted", "granted", false).microphone.get()).toBe("none");
    expect(await setup("denied", "granted", false).microphone.get()).toBe("refused");
    expect(await setup("granted", "granted", new Error("no list")).microphone.get()).toBe("allowed");
  });

  it("answers unknown when macOS can't be read", async () => {
    const { microphone, os } = setup("granted");
    os.status.mockImplementation(() => {
      throw new Error("gone");
    });
    expect(await microphone.get()).toBe("unknown");
  });
});

describe("the question", () => {
  it("is asked once for two presses at once, and answers what macOS then says", async () => {
    const { microphone, os } = setup("not-determined");
    expect(await Promise.all([microphone.ask(), microphone.ask()])).toEqual(["allowed", "allowed"]);
    expect(os.ask).toHaveBeenCalledTimes(1);
    const refused = setup("not-determined", "denied");
    expect(await refused.microphone.ask()).toBe("refused");
  });

  it.each(["granted", "denied", "restricted", "unknown"])("is never asked when macOS says %s", async (status) => {
    const { microphone, os } = setup(status);
    await microphone.ask();
    expect(os.ask).not.toHaveBeenCalled();
  });

  it("is not asked with no microphone, and stays unasked when macOS fails to answer", async () => {
    const none = setup("not-determined", "granted", false);
    expect(await none.microphone.ask()).toBe("none");
    expect(none.os.ask).not.toHaveBeenCalled();
    const { microphone, os } = setup("not-determined");
    os.ask.mockRejectedValueOnce(new Error("failed"));
    expect(await microphone.ask()).toBe("ask");
    expect(await microphone.ask()).toBe("allowed");
  });
});

describe("a refusal changed in System Settings", () => {
  it("needs a restart in the run that saw the refusal, and not in the next one", async () => {
    const { mac, microphone, os } = setup("not-determined", "denied");
    expect(await microphone.ask()).toBe("refused");
    mac.status = "granted";
    expect(await microphone.get()).toBe("restart");
    expect(await createMicrophone(os).get()).toBe("allowed");
  });

  it("counts a refusal read as Studio started, before the page was opened", async () => {
    const { mac, microphone } = setup("denied");
    await microphone.start();
    mac.status = "granted";
    expect(await microphone.get()).toBe("restart");
  });

  it("allowed and then turned off is refused", async () => {
    const { mac, microphone } = setup("granted");
    expect(await microphone.get()).toBe("allowed");
    mac.status = "denied";
    expect(await microphone.get()).toBe("refused");
  });
});

describe("macOS's list of sound devices", () => {
  const list = (...items: unknown[]): string => JSON.stringify({ SPAudioDataType: [{ _name: "coreaudio_device", _items: items }] });
  it("counts a real device that takes sound in, not speakers or an app's made-up one", () => {
    const speakers = { _name: "Speakers", coreaudio_device_output: 2, coreaudio_device_transport: "coreaudio_device_type_builtin" };
    const app = { _name: "Call app", coreaudio_device_input: 1, coreaudio_device_transport: "coreaudio_device_type_virtual" };
    expect(hasMicrophone(list(speakers, app))).toBe(false);
    expect(hasMicrophone(list())).toBe(false);
    expect(hasMicrophone(list(speakers, app, { coreaudio_device_input: 1, coreaudio_device_transport: "coreaudio_device_type_usb" }))).toBe(true);
    for (const text of ["", "{}", "[]", '{"SPAudioDataType":{}}']) expect(() => hasMicrophone(text), text).toThrow();
  });
});

describe("the real one, with macOS's parts passed in", () => {
  const parts = (platform: NodeJS.Platform) => ({
    platform,
    getMediaAccessStatus: vi.fn(() => "granted"),
    askForMediaAccess: vi.fn(async () => true),
    openExternal: vi.fn(async (_url: string) => undefined),
  });

  it("asks for the microphone only, and opens only its two pages", async () => {
    const mac = parts("darwin");
    const os = macMicrophone(mac);
    expect(await os.status()).toBe("granted");
    await os.ask();
    expect(mac.getMediaAccessStatus).toHaveBeenCalledWith("microphone");
    expect(mac.askForMediaAccess.mock.calls).toEqual([["microphone"]]);
    await os.open("microphone");
    await os.open("voices");
    expect(mac.openExternal.mock.calls.flat()).toEqual([SETTINGS_PAGES.microphone, SETTINGS_PAGES.voices]);
    for (const url of Object.values(SETTINGS_PAGES)) expect(url).toMatch(/^x-apple\.systempreferences:com\.apple\./);
  });

  it("does nothing anywhere but a Mac", async () => {
    const other = parts("linux");
    const microphone = createMicrophone(macMicrophone(other));
    expect(await microphone.get()).toBe("unknown");
    expect(await microphone.ask()).toBe("unknown");
    expect(await microphone.openSettings("microphone")).toBe(false);
    for (const call of [other.getMediaAccessStatus, other.askForMediaAccess, other.openExternal]) expect(call).not.toHaveBeenCalled();
  });
});

it("the stand-in records what was asked and opened, and takes its answers from a file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-mic-"));
  try {
    writeFileSync(join(dir, MICROPHONE_FAKE_FILENAME), JSON.stringify({ answer: "denied" }));
    const microphone = createMicrophone(fakeMicrophone(() => dir));
    expect(await microphone.get()).toBe("ask");
    expect(await microphone.ask()).toBe("refused");
    expect(await microphone.openSettings("microphone")).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, MICROPHONE_CALLS_FILENAME), "utf8"))).toEqual(["ask", "open microphone"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("the packaged app tells macOS why it asks, without promising more than is true", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { build: { mac: { extendInfo: Record<string, string> } } };
  expect(pkg.build.mac.extendInfo).toEqual({
    NSMicrophoneUsageDescription: "Studio listens only while you talk to Wright or try a phrase in Settings. Your voice is turned into words on this Mac, and no sound is saved.",
    NSSpeechRecognitionUsageDescription: "Studio turns what you say to Wright into words on this Mac. No sound is saved or sent.",
  });
});
