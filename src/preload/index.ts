import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { AfiBridge, AgentEvent, Settings } from "../shared/types";

const bridge: AfiBridge = {
  send: (text) => ipcRenderer.invoke("afi:send", text),
  stop: () => ipcRenderer.invoke("afi:stop"),
  reset: () => ipcRenderer.invoke("afi:reset"),
  answerConfirm: (id, allow, always) => ipcRenderer.invoke("afi:confirm", id, allow, always),
  transcribe: (wav) => ipcRenderer.invoke("afi:transcribe", wav),
  getSettings: () => ipcRenderer.invoke("afi:settings:get"),
  saveSettings: (s: Partial<Settings>) => ipcRenderer.invoke("afi:settings:save", s),
  status: () => ipcRenderer.invoke("afi:status"),
  platform: process.platform,
  accessStatus: () => ipcRenderer.invoke("afi:access:status"),
  requestAccess: (kind) => ipcRenderer.invoke("afi:access:request", kind),
  hide: () => ipcRenderer.invoke("afi:hide"),
  saveApiKey: (key) => ipcRenderer.invoke("afi:apikey:save", key),
  clearApiKey: () => ipcRenderer.invoke("afi:apikey:clear"),
  openExternal: (url) => ipcRenderer.invoke("afi:open-external", url),
  togglePanel: () => ipcRenderer.invoke("afi:toggle-panel"),
  memoryGet: () => ipcRenderer.invoke("afi:memory:get"),
  memorySet: (text) => ipcRenderer.invoke("afi:memory:set", text),
  routines: () => ipcRenderer.invoke("afi:routines:list"),
  routineUpdate: (id, patch) => ipcRenderer.invoke("afi:routines:update", id, patch),
  routineRemove: (id) => ipcRenderer.invoke("afi:routines:remove", id),
  routineRun: (id) => ipcRenderer.invoke("afi:routines:run", id),
  orbDrag: (phase, x, y) => ipcRenderer.send("afi:orb:drag", phase, x, y),
  voices: () => ipcRenderer.invoke("afi:voices"),
  testVoice: (voice) => ipcRenderer.invoke("afi:voice:test", voice),
  onEvent(cb) {
    const h = (_e: IpcRendererEvent, ev: AgentEvent) => cb(ev);
    ipcRenderer.on("afi:event", h);
    return () => ipcRenderer.removeListener("afi:event", h);
  },
  onShown(cb) {
    const h = () => cb();
    ipcRenderer.on("afi:shown", h);
    return () => ipcRenderer.removeListener("afi:shown", h);
  },
};

contextBridge.exposeInMainWorld("afi", bridge);
