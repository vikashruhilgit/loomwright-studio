// D104: the owner's words for where Studio reads an updated Loomwright version's cockpit from. They are the same
// words, character for character, as the kernel's `cockpitLine` (`kernel/src/loomwright/plugin-update.ts`), which the
// notification uses. Both sides pin the nine lines in `kernel/test/fixtures/loomwright/cockpit-lines-d104.json`: this
// side in `./cockpit-text.test.ts`, the kernel in `kernel/test/d104-update-cockpit-status.test.ts`. Pure, with no imports.

/** Where Studio reads an install's cockpit from: its command effects, and its reports, actions, setup and signals. */
export interface CockpitSource {
  readonly effects: "declared" | "pinned" | "unread";
  readonly sections: "declared" | "pinned" | "unchecked";
}

/**
 * Every pair of `effects` and `sections` has its own words. Only `unread` effects say every command counts as outward,
 * and only `unchecked` sections say project pages fall back to Catch up.
 */
export function cockpitText(version: string, c: CockpitSource): string {
  if (c.effects === "declared" && c.sections === "declared") return `Loomwright ${version} declares its own command effects and cockpit, so Studio reads them from its contract (no pin is needed).`;
  if (c.effects === "pinned" && c.sections === "pinned") return `Studio has a cockpit pin for Loomwright ${version}.`;
  if (c.effects === "unread" && c.sections === "unchecked") return `Studio has no cockpit pin for Loomwright ${version}, and its contract declares no command effects: project pages fall back to Catch up, and every Loomwright command counts as outward until one is written.`;
  const effects =
    c.effects === "declared"
      ? `Loomwright ${version} declares its own command effects, so Studio reads them from its contract`
      : c.effects === "pinned"
        ? `Studio has a cockpit pin for Loomwright ${version}'s command effects`
        : `Studio has no cockpit pin for Loomwright ${version}'s command effects, and its contract declares none, so every Loomwright command counts as outward until one is written`;
  const sections =
    c.sections === "declared"
      ? "its reports, actions and signals come from its contract"
      : c.sections === "pinned"
        ? "its reports, actions and signals come from Studio's pin"
        : "it declares no reports, actions or signals and Studio pins none, so project pages fall back to Catch up";
  return `${effects}; ${sections}.`;
}
