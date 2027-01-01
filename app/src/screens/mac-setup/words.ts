// What the first start on a Mac says (docs/design/mockups/mac-first-start.html). Facts in, words out.
import { MAC_NEEDS_GB } from "../../api/mac-setup";
import type { MacFailure, MacReading, MacStop } from "../../api/mac-setup";
import { type FailureReport, safeWords } from "../../components/Failure/failure-model";
import type { Row } from "../windows-setup/words";

export const COPY = "Copy the background part";
export const START = "Start it";

export const macRows = (mac: MacReading, space: boolean): readonly Row[] => [
  { mark: "ok", title: "macOS", value: `macOS ${mac.macos}` },
  { mark: "ok", title: "Processor", value: "Apple chip" },
  {
    mark: !space ? "bad" : mac.free_gb === null ? "attention" : "ok",
    title: "Free space",
    note: `Studio needs ${MAC_NEEDS_GB} GB to set itself up, and grows with your projects.`,
    value: mac.free_gb === null ? "macOS didn't say" : `${mac.free_gb} GB`,
  },
];

const STOPS: Readonly<Record<MacStop, { readonly title: string; readonly lead: string; readonly todo: string }>> = {
  damaged: { title: "This copy of Studio is damaged", lead: "So nothing was set up.", todo: "Quit Studio, and drag it onto Applications again from the disk file." },
  space: { title: "The Mac ran out of space", lead: "Nothing half-copied is left.", todo: "Make some room, then try again." },
  copy: { title: "The background part couldn't be copied", lead: "Nothing half-copied is left.", todo: "Try again. If it fails twice, the details say why." },
  start: { title: "Studio's background part didn't start", lead: "So Studio isn't set up on this Mac yet.", todo: "Try again. If it fails twice, the details say what it wrote while it started." },
};

export function stopWords({ why, when, code, said }: MacFailure): { readonly title: string; readonly lead: string; readonly todo: string; readonly report: FailureReport } {
  return {
    ...STOPS[why],
    report: {
      action: "Set up Studio",
      happened: "no",
      at: when,
      code,
      ...(said === undefined || said === "" ? {} : { said: safeWords(said) }),
    },
  };
}
