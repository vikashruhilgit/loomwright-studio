import { useEffect, useState } from "react";

/** Frame's Library has an address of its own, so Back leaves it. */
export const LIBRARY_HASH = "#/frame/library";
export const FRAME_HASH = "#/frame";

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
