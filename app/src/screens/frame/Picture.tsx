// One picture Frame made (D340). The kernel sends it as data, so the page's own rules stay as they are. Where many show at
// once each is kept small, and is asked for only when it comes into sight.
import { useEffect, useRef, useState } from "react";
import type { FramePicture, StudioBridge } from "../../api/contract";
import { send } from "../loomwright/cockpit-api";

const SMALL_SIDE = 480;
const LARGE_SIDE = 1600;
const AT_ONCE = 3;
const MOST_KEPT = 400;
/** The small ones, by key: a new picture has a new key. */
const kept = new Map<string, string>();
let going = 0;
const waiting: (() => void)[] = [];

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (going >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  else going += 1;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next === undefined) going -= 1;
    else next();
  }
}

/** The same picture, smaller and standing still. */
async function shrunk(url: string, side: number): Promise<string> {
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const by = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * by));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * by));
    const to = canvas.getContext("2d");
    if (to === null) return url;
    to.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/webp", 0.85);
  } catch {
    return url;
  }
}

const lessMotion = (): boolean => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

async function load(api: StudioBridge, picture: string, small: boolean): Promise<string | null> {
  const before = small ? kept.get(picture) : undefined;
  if (before !== undefined) return before;
  const reply = await send<FramePicture>(api, { method: "GET", path: "/frame/picture/:key", params: { key: picture } });
  if (reply.kind !== "ok") return null;
  const { type, data } = reply.body;
  const url = `data:${type};base64,${data}`;
  if (!small) return type === "image/gif" && lessMotion() ? shrunk(url, LARGE_SIDE) : url;
  const little = await shrunk(url, SMALL_SIDE);
  kept.set(picture, little);
  const oldest = kept.keys().next().value;
  if (kept.size > MOST_KEPT && oldest !== undefined) kept.delete(oldest);
  return little;
}

/** Nothing until it is there, and nothing when it can't be shown: `onState` says which. */
export function Picture({ api, picture, alt, small = false, onState }: {
  readonly api: StudioBridge;
  readonly picture: string;
  readonly alt: string;
  readonly small?: boolean;
  readonly onState?: (picture: string, state: "shown" | "failed") => void;
}) {
  const spot = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(!small || typeof IntersectionObserver !== "function");
  const [got, setGot] = useState<{ readonly picture: string; readonly url: string } | null>(null);
  const tell = useRef(onState);
  tell.current = onState;
  useEffect(() => {
    if (near || spot.current === null) return undefined;
    const watch = new IntersectionObserver((seen) => {
      if (seen.some((s) => s.isIntersecting)) setNear(true);
    }, { rootMargin: "200px" });
    watch.observe(spot.current);
    return () => watch.disconnect();
  }, [near]);
  useEffect(() => {
    if (!near) return undefined;
    let live = true;
    void inTurn(async () => (live ? load(api, picture, small) : null)).then((url) => {
      if (!live) return;
      setGot(url === null ? null : { picture, url });
      if (url === null) tell.current?.(picture, "failed");
    });
    return () => {
      live = false;
    };
  }, [api, picture, small, near]);
  // The one before is never shown in the place of the one that is asked for.
  return got?.picture === picture ? <img src={got.url} alt={alt} draggable={false} onLoad={() => tell.current?.(picture, "shown")} onError={() => tell.current?.(picture, "failed")} /> : <span ref={spot} className="frame-spot" />;
}
