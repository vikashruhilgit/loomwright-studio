// The public browser's part (D230, step 6): the page of a running task, what it did, and Stop. Nothing yet.
import type { BrowserPart } from "./part";

export const taskPart: BrowserPart = { shows: () => false, Component: () => null };
