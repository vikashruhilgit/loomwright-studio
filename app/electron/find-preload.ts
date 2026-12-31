// The bridge of Find's box (D315): what the owner looks for, and how much of it there is. Nothing of Studio's own bridge is here.
import { contextBridge, ipcRenderer } from "electron";
import type { IpcRendererEvent } from "electron";
import { FIND_BRIDGE, FIND_CHANNELS } from "../src/find/bridge";
import type { FindAction, FindBridge, FindState } from "../src/find/bridge";

const find: FindBridge = {
  act: (action: FindAction) => ipcRenderer.send(FIND_CHANNELS.act, action),
  onState: (listener) => {
    const hear = (_event: IpcRendererEvent, state: FindState): void => listener(state);
    ipcRenderer.on(FIND_CHANNELS.state, hear);
    // What was said before it could listen is said again.
    ipcRenderer.send(FIND_CHANNELS.ready);
    return () => void ipcRenderer.off(FIND_CHANNELS.state, hear);
  },
};
contextBridge.exposeInMainWorld(FIND_BRIDGE, find);
