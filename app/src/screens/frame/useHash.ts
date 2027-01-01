import { useEffect, useState } from "react";

/** Frame's Library has an address of its own, so Back leaves it. */
export const LIBRARY_HASH = "#/frame/library";
export const FRAME_HASH = "#/frame";
const MAKE = `${FRAME_HASH}/make/`;
const NAME = `${FRAME_HASH}/name/`;
const PROJECT = `${LIBRARY_HASH}/project/`;
const THING = `${LIBRARY_HASH}/thing/`;

export const projectHash = (id: number | string): string => `${PROJECT}${id}`;
export const thingHash = (item: string): string => `${THING}${encodeURIComponent(item)}`;

export const makeHash = (id: number): string => `${MAKE}${id}`;
export const nameHash = (kind: "film" | "series"): string => `${NAME}${kind}`;
/** The idea an address names, or the film or series to name. */
export const roomIn = (hash: string): { readonly make?: string; readonly name?: "film" | "series" } =>
  hash.startsWith(MAKE) ? { make: hash.slice(MAKE.length) } : hash === nameHash("film") ? { name: "film" } : hash === nameHash("series") ? { name: "series" } : {};

/** What of the Library an address names: one film or series, one thing Frame made, or all of it. */
export function openIn(hash: string): { readonly project?: string; readonly thing?: string } {
  if (hash.startsWith(PROJECT)) return { project: hash.slice(PROJECT.length) };
  if (!hash.startsWith(THING)) return {};
  try {
    return { thing: decodeURIComponent(hash.slice(THING.length)) };
  } catch {
    return {};
  }
}

/** The window's address, and again each time it changes. */
export function useHash(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = (): void => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return hash;
}
