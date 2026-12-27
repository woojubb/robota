import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('skillEditor', {
  onSelection: (show: (text: string) => void): void => {
    ipcRenderer.once('skill:selection', (_event, text: string) => show(text));
  },
  review: (name: string, description: string, steps: string): void => {
    ipcRenderer.send('skill:review', { name, description, steps });
  },
  cancel: (): void => {
    ipcRenderer.send('skill:cancel');
  },
});
