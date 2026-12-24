// When loaders may move. One attribute on the page's root, `data-loaders`, which Loader.css reads:
// - `play`: the window is in front;
// - `paused`: the window is hidden, or another app is in front, so every loader freezes where it is;
// - `still`: this Mac is overloaded, so loaders show their still picture.
// Nothing here polls or drives a frame: the window's own events, and the machine reading the Dock already makes.
import type { HealthSummary } from "../../api/contract";

/** Loomwright's own line for an overloaded machine (its machine-load.sh default): load per CPU, or critical memory pressure.
 * A copy of Loomwright's default, since the health summary carries no verdict: a line the owner customised in Loomwright is not followed here. It only decides whether a decorative loader moves. */
export const OVERLOADED_PER_CPU = 3;

export function isOverloaded(health: Pick<HealthSummary, "load1" | "cpus" | "pressure"> | undefined): boolean {
  if (health === undefined) return false;
  return health.pressure === "critical" || (health.load1 !== null && health.cpus > 0 && health.load1 / health.cpus >= OVERLOADED_PER_CPU);
}

let overloaded = false;

function apply(): void {
  const mode = overloaded ? "still" : document.visibilityState === "hidden" || !document.hasFocus() ? "paused" : "play";
  if (document.documentElement.dataset.loaders !== mode) document.documentElement.dataset.loaders = mode;
}

/** The newest machine reading, from whoever already makes it. */
export function reportMachineLoad(health: HealthSummary | undefined): void {
  overloaded = isOverloaded(health);
  apply();
}

/** Follows the window coming to the front and leaving it. Returns the undo. */
export function watchWindowForLoaders(): () => void {
  apply();
  window.addEventListener("focus", apply);
  window.addEventListener("blur", apply);
  document.addEventListener("visibilitychange", apply);
  return () => {
    window.removeEventListener("focus", apply);
    window.removeEventListener("blur", apply);
    document.removeEventListener("visibilitychange", apply);
  };
}
