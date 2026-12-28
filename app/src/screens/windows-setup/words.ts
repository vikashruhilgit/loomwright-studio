// What the first start on a Windows PC says for each step (docs/design/evidence/windows-first-start). Facts in, words out.
import { PC_NEEDS } from "../../api/contract";
import type { SetupBlock, SetupFailure, SetupStop, WindowsPc } from "../../api/contract";
import { type FailureReport, safeWords } from "../../components/Failure/failure-model";

export type Mark = "ok" | "attention" | "bad" | "now" | "next";

export interface Row {
  readonly mark: Mark;
  readonly title: string;
  readonly note?: string;
  readonly value?: string;
}

const UNKNOWN = "Windows didn't say";
/** Windows 11 begins at build 22000 and still calls itself 10 inside. */
const windowsName = (build: number): string => (build >= 22_000 ? "Windows 11" : "Windows 10 or older");
const LINUX_VALUE: Readonly<Record<WindowsPc["linux"], string>> = { on: "On", off: "Off", old: "Too old", not_allowed: "Not allowed", unknown: UNKNOWN };

/** The PC, row by row, with what stands in the way (`why`) marked. */
export function pcRows(pc: WindowsPc, why?: SetupBlock): readonly Row[] {
  const mark = (blocks: boolean, known = true): Mark => (blocks ? "bad" : known ? "ok" : "attention");
  const linuxFits = pc.linux === "on";
  return [
    { mark: mark(why === "windows_old"), title: "Windows", value: windowsName(pc.build) },
    { mark: mark(why === "chip" || why === "memory", pc.memory_gb !== null), title: "Processor and memory", value: pc.memory_gb === null ? UNKNOWN : `${pc.chip_fits ? "Ready" : "Doesn't fit"}, ${pc.memory_gb} GB` },
    ...(why === "virtualization" || pc.virtualization === "unknown" ? [{ mark: mark(why === "virtualization", false), title: "Virtualization", value: why === "virtualization" ? "Off" : UNKNOWN } as const] : []),
    {
      mark: mark(why === "space", pc.free_gb !== null),
      title: "Free space",
      note: "Studio starts with about 2 GB and grows with your projects.",
      value: pc.free_gb === null ? UNKNOWN : `${pc.free_gb} GB on ${pc.drive}`,
    },
    // What isn't known to matter yet is left out while something else stands in the way.
    ...(why === undefined || why === "not_allowed" || why === "unknown"
      ? [{ mark: why === "not_allowed" ? "bad" : linuxFits ? "ok" : "attention", title: "Linux on Windows", note: "A part of Windows itself, from Microsoft. Also called WSL.", value: LINUX_VALUE[pc.linux] } as const]
      : []),
  ];
}

export interface BlockWords {
  readonly title: string;
  readonly lead: string;
  readonly how?: { readonly title: string; readonly steps: readonly string[] };
  /** The button that opens Windows' own page for it. */
  readonly help?: string;
}

export function blockWords(why: SetupBlock, pc: WindowsPc | null): BlockWords {
  switch (why) {
    case "virtualization":
      return {
        title: "One setting of the PC is off",
        lead: "Linux needs a setting called virtualization. It belongs to the PC itself and not to Windows, so only you can turn it on.",
        // `*…*` is what the owner looks for on the screen.
        how: {
          title: "How to turn it on",
          steps: [
            "In Windows Settings, under *Recovery*, choose *Advanced startup, Restart now*.",
            "Choose *Troubleshoot, Advanced options, UEFI Firmware Settings*.",
            "Look for *Virtualization*, *Intel VT-x* or *SVM*, turn it on, and save.",
          ],
        },
        help: "Open Recovery settings",
      };
    case "windows_old":
      return { title: "This Windows is too old", lead: "Studio needs Windows 11.", help: "Open Windows Update" };
    case "chip":
      return { title: "This Studio is for another kind of PC", lead: "This PC has an ARM processor, and this copy of Studio is made for Intel and AMD. Install the Studio for ARM." };
    case "memory":
      return { title: "Not enough memory", lead: `Studio needs ${PC_NEEDS.memory_gb} GB. This PC has ${pc?.memory_gb ?? "less"}${pc?.memory_gb == null ? "" : " GB"}.` };
    case "space":
      return { title: "Not enough free space", lead: `Studio needs ${PC_NEEDS.free_gb} GB free on ${pc?.drive ?? "the drive"}. There ${pc?.free_gb === 1 ? "is" : "are"} ${pc?.free_gb ?? "less"}${pc?.free_gb == null ? "" : " GB"}.`, help: "Open Storage settings" };
    case "not_allowed":
      return { title: "Your company has turned Linux off", lead: "Ask the people who look after this PC to allow WSL. That is Windows' own name for Linux on Windows." };
    case "unknown":
      return { title: "Studio couldn't look at this PC", lead: "Windows didn't answer, so Studio can't tell yet whether everything it needs is there. Try once more. If it stays like this, restart the PC." };
  }
}

const RESTART = "Restart the PC, then try again.";
const STOPS: Readonly<Record<SetupStop, { readonly what: string; readonly todo: string }>> = {
  space: { what: "There wasn't enough free space.", todo: `Make room until ${PC_NEEDS.free_gb} GB are free, then try again.` },
  virtualization: { what: "Windows couldn't start Linux.", todo: "The PC's virtualization setting may be off. Turn it on in the PC's own settings, then try again." },
  no_file: { what: "This copy of Studio has no Linux in it.", todo: "Install Studio again, then open it." },
  name_taken: { what: "Another Linux on this PC, one that isn't finished, already has the name LoomwrightStudio.", todo: "Studio left it as it is. Remove or rename it, then try again." },
  unknown_disk: { what: "There is an older Linux of Studio's that Windows no longer knows.", todo: "Your projects may be in it, so Studio left it as it is. It is in your AppData\\Local\\LoomwrightStudio folder. Move it somewhere safe, then try again." },
  busy: { what: "The copy stopped, and Windows still holds on to its half-copied files.", todo: RESTART },
  no_answer: { what: "Windows didn't answer.", todo: "Try again. If it stays like this, restart the PC." },
  windows: { what: "Windows stopped before it was done.", todo: "Try again. If it stays like this, restart the PC." },
  kernel: { what: "Wright's kernel didn't start.", todo: "Studio's Linux is in and stays in. Try again. If it stays like this, restart the PC." },
};
/** Stops of the copy itself, after which Studio has seen that nothing of it is left. */
const CLEARED: ReadonlySet<SetupStop> = new Set<SetupStop>(["space", "virtualization", "windows"]);

export interface StopWords {
  readonly title: string;
  readonly what: string;
  readonly todo: string;
  readonly report: FailureReport;
}

export function stopWords({ at, why, when, code, said }: SetupFailure): StopWords {
  const { what, todo } = STOPS[why];
  const cleared = at === "linux" && CLEARED.has(why);
  const words = said === undefined || said === "" ? undefined : safeWords(said);
  return {
    title: { turn_on: "Linux on Windows isn't on yet", linux: "Studio's Linux isn't in yet", kernel: "Studio isn't running yet" }[at],
    what,
    todo: cleared ? `Nothing half-copied is left. ${todo}` : todo,
    report: {
      action: { turn_on: "Turn on Linux on Windows", linux: "Put in Studio's Linux", kernel: "Start the kernel" }[at],
      happened: at === "turn_on" ? "unknown" : "no",
      ...(cleared ? { result: "Nothing half-copied is left" } : {}),
      at: when,
      code,
      ...(words === undefined ? {} : { said: words }),
    },
  };
}
