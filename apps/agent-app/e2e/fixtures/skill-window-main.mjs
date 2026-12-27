import { join } from 'node:path';
import { app, BrowserWindow, dialog, Menu } from 'electron';
import { saveDesktopPersonalSkill } from '@robota-sdk/agent-cli/desktop-host';
import { resolveProductConfig } from '@robota-sdk/product-config';
import skills from '../../dist/electron/skill-window.js';

app.setPath('userData', join(process.env.HOME, 'electron-user-data'));
app.whenReady().then(async () => {
  const page = join(import.meta.dirname, 'skill-window.html');
  const parent = new BrowserWindow({ webPreferences: { sandbox: true, nodeIntegration: false } });
  const daemon = {};
  const results = { menus: 0, reviews: [], saves: [] };
  const environment = { ...process.env };
  const config = resolveProductConfig({ environment });
  let answer = 0;
  let folder = process.env.TEST_WORKSPACE;
  let completion;

  // Exercise the native selection event. Only the OS menu click and approval response are scripted.
  Menu.prototype.popup = function () {
    results.menus++;
    const item = this.items.find((entry) => entry.label === 'Save as personal skill…');
    if (item && this.items.some((entry) => entry.role === 'copy')) item.click();
  };
  dialog.showMessageBox = async (_window, options) => {
    if (options.type === 'question') {
      results.reviews.push(options);
      return { response: answer };
    }
    return { response: 0 };
  };
  skills.registerPersonalSkillMenu(parent, page, {
    access: () => ({
      mode: 'plain',
      trusted: true,
      remote: false,
      pending: false,
      restricted: false,
      computer: false,
      attached: true,
    }),
    workspace: () => folder,
    daemon: () => daemon,
    isPlain: async () => true,
    save: async (request) => {
      const saved = await saveDesktopPersonalSkill({
        ...request,
        config,
        environment,
      });
      results.saves.push(saved);
      completion.resolve(saved);
      return saved;
    },
  });
  globalThis.skillWindowFixture = {
    results,
    armSave() {
      completion = Promise.withResolvers();
    },
    armSelection() {
      completion = Promise.withResolvers();
      parent.webContents.once('context-menu', () => completion.resolve());
    },
    done() {
      return completion.promise;
    },
    approve() {
      answer = 1;
    },
    switchFolder() {
      folder = join(folder, 'other');
    },
  };
  await parent.loadFile(page);
});
