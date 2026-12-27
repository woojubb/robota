import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { dialog, Menu, type BrowserWindow, type IpcMainEvent } from 'electron';

import { sameRunningDaemon, type TDaemonStart } from './sidecar.js';
import { createIsolatedPrompt } from './isolated-prompt.js';
import {
  eligibleSkillSelection,
  personalSkillReview,
  readSkillDraft,
  type ISkillAccess,
  type ISkillDraft,
} from './personal-skill.js';

interface ISkillHost {
  access(): ISkillAccess;
  workspace(): string | undefined;
  daemon(): Promise<TDaemonStart> | null;
  status(): Promise<string | undefined>;
  isPlain(): Promise<boolean>;
  save(
    options: ISkillDraft & {
      cwd: string;
      isCurrent(): boolean;
      confirm: ReturnType<typeof personalSkillReview>;
    },
  ): Promise<{ success: boolean; message: string }>;
}

async function editSelection(
  parent: BrowserWindow,
  text: string,
  signal: AbortSignal,
): Promise<ISkillDraft | undefined> {
  const page = join(__dirname, 'skill', 'index.html');
  const editor = createIsolatedPrompt(parent, 'skill', { width: 540, height: 620 });
  if (editor.isDestroyed()) return;
  const contents = editor.webContents;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (draft?: ISkillDraft, error?: unknown): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', cancel);
      if (!editor.isDestroyed()) editor.destroy();
      if (error) reject(error);
      else resolve(draft);
    };
    const cancel = (): void => finish();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted || parent.isDestroyed()) return cancel();
    editor.once('closed', cancel);
    contents.once('render-process-gone', cancel);
    contents.once('will-navigate', cancel);
    contents.once('will-redirect', cancel);
    void editor
      .loadFile(page)
      .then(() => {
        if (settled || editor.isDestroyed()) return;
        const frame = contents.mainFrame;
        const valid = (): boolean =>
          !settled &&
          !contents.isDestroyed() &&
          contents.mainFrame === frame &&
          !frame.detached &&
          frame.url === pathToFileURL(page).href;
        if (!valid()) return cancel();
        contents.once('did-start-navigation', cancel);
        const own = (event: IpcMainEvent): boolean =>
          valid() && event.sender === contents && event.senderFrame === frame;
        // Listeners die with this modal. The chat window has no IPC handler for either action.
        contents.ipc.on('skill:cancel', (event) => {
          if (own(event)) cancel();
        });
        contents.ipc.on('skill:review', (event, value: unknown) => {
          if (own(event)) finish(readSkillDraft(value));
        });
        contents.send('skill:selection', text);
        editor.show();
      })
      .catch((error: unknown) => finish(undefined, error));
  });
}

/** Admit only a successful local daemon attachment on this exact load of the bundled page. */
export function registerPersonalSkillMenu(
  win: BrowserWindow,
  page: string,
  host: ISkillHost,
): () => void {
  const contents = win.webContents;
  const file = pathToFileURL(page).href;
  let documentOwner: { cwd: string; daemon: Promise<TDaemonStart> } | undefined;
  let review: AbortController | undefined;
  let running = false;
  const cancel = (): void => {
    review?.abort();
    review = undefined;
  };
  const detach = (): void => {
    documentOwner = undefined;
    cancel();
  };
  win.once('close', detach);
  win.once('closed', detach);
  contents.on('render-process-gone', detach);
  // The page can discard a selection on a session change. It can never approve one.
  contents.ipc.on('agent-gui:invalidate-selection', (event) => {
    if (event.senderFrame === contents.mainFrame) cancel();
  });
  contents.on('will-navigate', cancel);
  contents.on('did-start-navigation', (event) => {
    if (event.isMainFrame) detach();
  });
  contents.on('did-finish-load', () => {
    detach();
    const cwd = host.workspace();
    const daemon = host.daemon();
    if (
      cwd &&
      daemon &&
      host.access().attached &&
      !host.access().computer &&
      contents.mainFrame.url === file
    )
      documentOwner = { cwd, daemon };
  });
  contents.on('context-menu', (event, params) => {
    const owner = documentOwner;
    if (running || !owner) return;
    const frame = params.frame;
    const selected = (): string | undefined => {
      try {
        if (
          documentOwner !== owner ||
          win.isDestroyed() ||
          contents.isDestroyed() ||
          contents.isLoadingMainFrame() ||
          !frame ||
          frame.detached ||
          host.workspace() !== owner.cwd ||
          host.daemon() !== owner.daemon
        )
          return;
        return eligibleSkillSelection({
          file,
          mainFrame: contents.mainFrame,
          context: params,
          state: host.access(),
        });
      } catch {
        return;
      }
    };
    const text = selected();
    if (!text) return;
    event.preventDefault();
    cancel();
    const controller = new AbortController();
    review = controller;
    const isCurrent = (): boolean => !controller.signal.aborted && selected() === text;
    const verifyAttachment = async (): Promise<boolean> => {
      if (!isCurrent() || !(await host.isPlain()) || !isCurrent()) return false;
      const live = sameRunningDaemon(await owner.daemon, await host.status());
      if (!isCurrent()) return false;
      if (!live) {
        cancel();
        await dialog.showMessageBox(win, {
          type: 'warning',
          message: 'The connection changed. Reconnect and select the steps again.',
        });
      }
      return live;
    };
    const start = async (): Promise<void> => {
      if (running || !isCurrent()) return;
      running = true;
      try {
        if (!(await verifyAttachment()) || !isCurrent()) return;
        const draft = await editSelection(win, text, controller.signal);
        if (!draft || !(await verifyAttachment()) || !isCurrent()) return;
        let declined = false;
        const saved = await host.save({
          ...draft,
          cwd: owner.cwd,
          isCurrent,
          confirm: personalSkillReview(async (options) => {
            const answer = await dialog.showMessageBox(win, options);
            declined = answer.response !== 1;
            return !declined && (await verifyAttachment()) ? 1 : 0;
          }, isCurrent),
        });
        if (!declined && isCurrent())
          await dialog.showMessageBox(win, {
            type: saved.success ? 'info' : 'warning',
            message: saved.message,
          });
      } catch {
        if (isCurrent())
          dialog.showErrorBox(
            'Personal skill',
            'Could not save the skill. Check the workspace and try again.',
          );
      } finally {
        running = false;
        cancel();
      }
    };
    Menu.buildFromTemplate([
      { role: 'copy' },
      { type: 'separator' },
      {
        label: 'Save as personal skill…',
        click: () => {
          void start();
        },
      },
    ]).popup({ window: win });
  });
  return cancel;
}
