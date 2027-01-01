// The first start, wired to the app: on a Windows PC, and on a Mac with a Studio from a DMG.
import { setTimeout as sleep } from "node:timers/promises";
import { app, shell } from "electron";
import { SETUP_ACTIONS } from "../../src/api/contract";
import type { SetupAction, SetupState } from "../../src/api/contract";
import { MAC_SETUP_ACTIONS } from "../../src/api/mac-setup";
import type { MacSetupAction, MacSetupState } from "../../src/api/mac-setup";
import { cameWith, macSteps } from "./mac";
import { createMacSetup } from "./mac-setup";
import { playedMac, playedMacFile } from "./mac-stand-in";
import type { MacSetup } from "./mac-setup";
import { createSetup } from "./setup";
import type { Setup } from "./setup";
import { playedPc, playedPcFile } from "./stand-in";
import { windowsPc } from "./windows";

export { playedPcFile } from "./stand-in";
export type { MacSetup } from "./mac-setup";
export type { Setup } from "./setup";

export const isSetupAction = (value: unknown): value is SetupAction => (SETUP_ACTIONS as readonly unknown[]).includes(value);

export const isMacSetupAction = (value: unknown): value is MacSetupAction => (MAC_SETUP_ACTIONS as readonly unknown[]).includes(value);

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

/** An unpackaged run has no Resources of its own. The test on GitHub's Mac says where the DMG's are. */
export const MAC_RESOURCES_ENV = "STUDIO_APP_MAC_RESOURCES";

/** The first start on a Mac. Only for a Studio that brought its kernel (D344); without one everything is as it was. */
export async function setUpMac(deps: {
  readonly tell: (state: MacSetupState) => void;
  readonly log: (line: string) => void;
  readonly kernelRuns: () => Promise<boolean>;
  readonly sessions: () => Promise<number | undefined>;
}): Promise<MacSetup | undefined> {
  const played = playedMacFile(process.env, app.isPackaged);
  const from = app.isPackaged ? process.resourcesPath : process.env[MAC_RESOURCES_ENV];
  const came = from === undefined ? undefined : await cameWith(from);
  if (came === undefined && played === undefined) return undefined;
  const mac = came === undefined ? await playedMac(played as string) : macSteps({
    came,
    userData: app.getPath("userData"),
    program: process.execPath,
    inApplications: !app.isPackaged || app.isInApplicationsFolder(),
    macos: process.getSystemVersion(),
    openExternal: (url) => shell.openExternal(url),
    kernelRuns: deps.kernelRuns,
    sessions: deps.sessions,
  });
  return createMacSetup({ mac, tell: deps.tell, log: deps.log, quit: () => app.quit(), sleep: (ms) => sleep(ms), now: Date.now });
}
