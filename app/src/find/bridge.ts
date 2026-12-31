// What the box of Find and the main process say to each other. The box knows nothing else: no tab, no address, no kernel.
export interface FindState {
  /** Goes up each time the owner asks for Find: its words are then there to be typed over. */
  readonly asked: number;
  /** Which search this is. The box comes up empty for each. */
  readonly search: number;
  /** Which one the page shows, and how many there are. Missing while nothing is looked for or no answer is there yet. */
  readonly found?: { readonly at: number; readonly of: number };
}
export type FindAction = { readonly do: "words"; readonly words: string } | { readonly do: "next" | "back" | "end" };
export interface FindBridge {
  act(action: FindAction): void;
  onState(listener: (state: FindState) => void): () => void;
}
/** What the main process cuts at, too. */
export const LONGEST_FIND = 200;
/** Its name in the box's page. Not `find`: every page has a function of that name, and Electron puts nothing in its place. */
export const FIND_BRIDGE = "studioFind";
export const FIND_CHANNELS = Object.freeze({ act: "studio:find:act", state: "studio:find:state", ready: "studio:find:ready" });
