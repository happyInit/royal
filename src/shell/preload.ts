import { contextBridge, ipcRenderer, webUtils } from 'electron';

// The page gets three functions and nothing else from Node or Electron.
contextBridge.exposeInMainWorld('royal', {
  call: (method: string, params?: unknown): Promise<unknown> => ipcRenderer.invoke('royal:call', method, params),
  onEvent: (cb: (name: string, params: unknown) => void): void => {
    ipcRenderer.on('royal:event', (_e, name: string, params: unknown) => cb(name, params));
  },
  // Where a folder or file dropped on the page lives on this computer.
  pathOf: (file: File): string => webUtils.getPathForFile(file),
});
