// Which computer Studio runs on: the one place a screen asks. The preload gives the name (`StudioBridge.platform`) and
// nothing more. Keys follow it in `keys.ts`.
import type { StudioPlatform } from "../api/contract";

/** The computer's name. A bridge that gives none (a test's stand-in, the component gallery) reads as the Mac. */
export function platform(): StudioPlatform {
  if (typeof window === "undefined") return "mac";
  const { api } = window as { readonly api?: { readonly platform?: StudioPlatform } };
  return api?.platform === "windows" ? "windows" : "mac";
}
