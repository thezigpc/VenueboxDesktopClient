// The settings window's only door into the app.

import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("venuebox", {
  state: () => ipcRenderer.invoke("state"),
  onState: (fn: (s: unknown) => void) => ipcRenderer.on("state", (_e, s) => fn(s)),
  testBox: (address: string) => ipcRenderer.invoke("box:test", address),
  setBox: (address: string) => ipcRenderer.invoke("box:set", address),
  discover: () => ipcRenderer.invoke("discover"),
  checkUpdate: () => ipcRenderer.invoke("update:check"),
  installUpdate: () => ipcRenderer.invoke("update:install"),
  updateLater: () => ipcRenderer.invoke("update:later"),
  chooseBox: (id: string) => ipcRenderer.invoke("box:choose", id),
  setName: (name: string) => ipcRenderer.invoke("name:set", name),
  unpair: () => ipcRenderer.invoke("unpair"),
  setStartAtLogin: (on: boolean) => ipcRenderer.invoke("login:set", on),
  setTouchMode: (on: boolean, bigKeyboard?: boolean) => ipcRenderer.invoke("touch:set", on, bigKeyboard),
  identify: (id: string) => ipcRenderer.invoke("identify", id),
  setLockdown: (on: boolean, pin?: string) => ipcRenderer.invoke("lockdown:set", on, pin),
  quit: () => ipcRenderer.invoke("quit"),
});
