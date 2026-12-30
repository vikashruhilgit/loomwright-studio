import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BaseWindow } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WINDOW_PLACE_FILE, createWindowPlaces, placeOn } from "./window-place";

vi.mock("electron", () => ({}));

const MAIN = { x: 0, y: 25, width: 1440, height: 875 };
const SIDE = { x: 1440, y: 0, width: 2560, height: 1440 };

describe("where the next window opens", () => {
  it("is where the last one was, on any connected screen", () => {
    const last = { x: 1700, y: 100, width: 1300, height: 900 };
    expect(placeOn(last, [MAIN, SIDE])).toEqual(last);
    expect(placeOn(undefined, [MAIN])).toEqual({ width: 1180, height: 760 });
  });

  it("keeps only the size when that screen is gone, or the title bar would be out of reach, and never a size larger than the screen", () => {
    expect(placeOn({ x: 1700, y: 100, width: 1300, height: 900 }, [MAIN])).toEqual({ width: 1300, height: 875 });
    expect(placeOn({ x: 1400, y: 100, width: 1000, height: 700 }, [MAIN])).toEqual({ width: 1000, height: 700 });
    expect(placeOn({ x: 100, y: -400, width: 1000, height: 700 }, [MAIN])).toEqual({ width: 1000, height: 700 });
    expect(placeOn({ x: 100, y: 100, width: 10, height: 10 }, [MAIN])).toEqual({ width: 900, height: 560 });
    expect(placeOn({ x: 0, y: 25, width: 5000, height: 5000 }, [MAIN])).toEqual({ x: 0, y: 25, width: 1440, height: 875 });
  });
});

describe("the kept place", () => {
  let dir = "";
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "studio-place-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is written as the window closes, so the next one opens there", () => {
    const places = createWindowPlaces(() => join(dir, "new"), () => [MAIN]);
    const at = { x: 60, y: 80, width: 1000, height: 640 };
    const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, getNormalBounds: () => at });
    places.attend(window as unknown as BaseWindow);
    window.emit("move");
    window.emit("resize");
    window.emit("close");
    expect(places.next()).toEqual(at);
  });

  it("is ignored when the file can't be read as one", () => {
    const places = createWindowPlaces(() => dir, () => [MAIN]);
    for (const text of ["", "null", "[]", '{"x":1}', '{"x":0,"y":30,"width":"1","height":600}', '{"x":0,"y":30,"width":1e400,"height":600}']) {
      writeFileSync(join(dir, WINDOW_PLACE_FILE), text);
      expect(places.next(), text).toEqual({ width: 1180, height: 760 });
    }
  });
});
