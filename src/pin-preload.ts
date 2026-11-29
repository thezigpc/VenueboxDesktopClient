// The lock-down PIN pad's only door into the app: try a PIN, or give up.

import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("venueboxPin", {
  submit: (pin: string) => ipcRenderer.invoke("pin:submit", pin) as Promise<{ ok: boolean; waitMs: number }>,
  cancel: () => ipcRenderer.invoke("pin:cancel"),
});
