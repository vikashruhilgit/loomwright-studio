// The first start on a Windows PC, wired to the app. On the Mac there is none.
import { setTimeout as sleep } from "node:timers/promises";
import { app, shell } from "electron";
import { SETUP_ACTIONS } from "../../src/api/contract";
import type { SetupAction, SetupState } from "../../src/api/contract";
import { createSetup } from "./setup";
import type { Setup } from "./setup";
import { playedPc, playedPcFile } from "./stand-in";
import { windowsPc } from "./windows";

export { playedPcFile } from "./stand-in";
export type { Setup } from "./setup";

export const isSetupAction = (value: unknown): value is SetupAction => (SETUP_ACTIONS as readonly unknown[]).includes(value);

export function setUpWindows(deps: { readonly tell: (state: SetupState) => void; readonly log: (line: string) => void; readonly startKernel: () => void; readonly kernelRuns: () => Promise<boolean> }): Setup {
  const played = playedPcFile(process.env, app.isPackaged);
  const playing = played === undefined ? undefined : playedPc(played);
  const pc =
    playing ??
    windowsPc({
      resources: process.resourcesPath,
      program: app.isPackaged ? process.execPath : undefined,
      emulated: app.runningUnderARM64Translation,
      openExternal: (url) => shell.openExternal(url),
      startKernel: deps.startKernel,
      kernelRuns: deps.kernelRuns,
    });
  return createSetup({ pc, tell: deps.tell, log: deps.log, quit: () => app.quit(), sleep: (ms) => sleep(ms), now: playing?.now ?? Date.now });
}
