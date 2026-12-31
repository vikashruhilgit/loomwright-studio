// The floating window's bridge (D323), and all it has: what to draw comes in, and which button was pressed goes out. It has
// none of `preload.ts`: no kernel, no settings, no microphone and no words to send.
import { contextBridge, ipcRenderer } from "electron";
import type { IpcRendererEvent } from "electron";
import type { DragStep, FloatingButton, FloatingPage, FloatingView } from "../src/floating/shape";
import { FLOATING_CHANNELS } from "./channels";

const floating: FloatingPage = {
  onView(listener) {
    const wrapped = (_event: IpcRendererEvent, view: FloatingView): void => listener(view);
    ipcRenderer.on(FLOATING_CHANNELS.view, wrapped);
    return () => void ipcRenderer.removeListener(FLOATING_CHANNELS.view, wrapped);
  },
  press: (button: FloatingButton) => void ipcRenderer.invoke(FLOATING_CHANNELS.press, button).catch(() => undefined),
  drag: (step: DragStep) => void ipcRenderer.invoke(FLOATING_CHANNELS.drag, step).catch(() => undefined),
};

contextBridge.exposeInMainWorld("floating", floating);
