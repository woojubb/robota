import { join } from 'node:path';

import { BrowserWindow } from 'electron';

/** Neither prompt shares its preload or renderer authority with the chat window. */
export function createIsolatedPrompt(
  parent: BrowserWindow,
  kind: 'secret' | 'skill',
  size: { width: number; height: number },
): BrowserWindow {
  const prompt = new BrowserWindow({
    parent,
    modal: true,
    show: false,
    ...size,
    resizable: false,
    minimizable: false,
    maximizable: false,
    webPreferences: {
      preload: join(__dirname, kind + '-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: false,
    },
  });
  if (!prompt.isDestroyed()) {
    prompt.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    prompt.webContents.on('will-navigate', (event) => event.preventDefault());
    prompt.webContents.on('will-redirect', (event) => event.preventDefault());
  }
  return prompt;
}
